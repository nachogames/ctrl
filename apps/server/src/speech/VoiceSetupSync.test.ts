import { assert, describe, it } from "@effect/vitest";
import type { AuthMcpClientAccess } from "@t3tools/contracts/auth";
import { AuthSessionId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PeerLinkVoiceSetup } from "@t3tools/contracts/peerLink";
import type { ServerSettings as ServerSettingsValue } from "@t3tools/contracts/settings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CloudVoice from "./CloudVoice.ts";
import * as Speech from "./Speech.ts";
import { mergeVoiceSetup } from "./voiceSetupMerge.ts";
import * as VoiceSetupSync from "./VoiceSetupSync.ts";

const OTHER = EnvironmentId.make("environment-b");

const linkCaller = (access: AuthMcpClientAccess = "full-access", peerLink = true) => ({
  sessionId: AuthSessionId.make("link-session"),
  label: "T3 Code · A",
  access,
  peerLink,
});

const key = (
  provider: PeerLinkVoiceSetup["keys"][number]["provider"],
  value: string | null,
  updatedAt: number,
) => ({ provider, key: value === null ? null : Redacted.make(value), updatedAt });

describe("mergeVoiceSetup", () => {
  it("takes the newer side of each part and leaves ties alone", () => {
    const local: PeerLinkVoiceSetup = {
      settings: { provider: "openai", voice: "af_heart", cloudVoice: "nova", updatedAt: 5 },
      keys: [key("openai", "local-openai", 10), key("xai", "local-xai", 3), key("google", "g", 4)],
    };
    const incoming: PeerLinkVoiceSetup = {
      settings: { provider: "xai", voice: "af_heart", cloudVoice: "", updatedAt: 7 },
      keys: [key("openai", "old-openai", 2), key("xai", null, 9), key("google", "g2", 4)],
    };
    const { apply, reply } = mergeVoiceSetup(local, incoming);
    assert.strictEqual(apply.settings?.provider, "xai");
    // A newer removal wins over an older key; the tie on google changes nothing.
    assert.deepStrictEqual(
      apply.keys.map((item) => [item.provider, item.key]),
      [["xai", null]],
    );
    assert.strictEqual(reply.settings, undefined);
    assert.deepStrictEqual(
      reply.keys.map((item) => item.provider),
      ["openai"],
    );
  });

  it("sends every part the other side has never had", () => {
    const { apply, reply } = mergeVoiceSetup(
      { keys: [] },
      {
        settings: { provider: "gemini", voice: "mac", cloudVoice: "", updatedAt: 1 },
        keys: [key("gemini", "k", 1)],
      },
    );
    assert.strictEqual(apply.settings?.provider, "gemini");
    assert.strictEqual(apply.keys.length, 1);
    assert.deepStrictEqual(reply, { keys: [] });
  });
});

/** Server settings whose changes are heard, as the real service's are. */
const layerSettings = Layer.effect(
  ServerSettings.ServerSettingsService,
  Effect.gen(function* () {
    const base = yield* ServerSettings.ServerSettingsService;
    const changes = yield* PubSub.unbounded<ServerSettingsValue>();
    return {
      ...base,
      updateSettings: (patch) =>
        base.updateSettings(patch).pipe(Effect.tap((next) => PubSub.publish(changes, next))),
      subscribeChanges: PubSub.subscribe(changes).pipe(Effect.map(Stream.fromSubscription)),
    } satisfies ServerSettings.ServerSettingsService["Service"];
  }),
).pipe(Layer.provide(ServerSettings.layerTest()));

const layerSecrets = Layer.effect(
  ServerSecretStore.ServerSecretStore,
  Effect.gen(function* () {
    const store = yield* Ref.make(new Map<string, Uint8Array>());
    return ServerSecretStore.ServerSecretStore.of({
      get: (name) => Ref.get(store).pipe(Effect.map((map) => Option.fromNullishOr(map.get(name)))),
      set: (name, value) => Ref.update(store, (map) => new Map(map).set(name, value)),
      create: (name, value) => Ref.update(store, (map) => new Map(map).set(name, value)),
      getOrCreateRandom: () => Effect.die("unused"),
      remove: (name) =>
        Ref.update(store, (map) => {
          const next = new Map(map);
          next.delete(name);
          return next;
        }),
    });
  }),
);

/** Spoken replies saving keys the way the real service does: in this machine's cloud voice store. */
const layerSpeech = Layer.effect(
  Speech.Speech,
  Effect.gen(function* () {
    const cloud = yield* CloudVoice.CloudVoice;
    return Speech.Speech.of({
      state: Effect.die("unused"),
      stateStream: Stream.empty,
      install: Effect.die("unused"),
      remove: Effect.die("unused"),
      synthesize: () => Effect.die("unused"),
      setCloudKey: (provider, value) =>
        provider === "local" ? Effect.void : cloud.setKey(provider, value),
      cloudVoiceAccess: Effect.die("unused"),
    });
  }),
);

interface Machine {
  readonly sync: VoiceSetupSync.VoiceSetupSync["Service"];
  readonly cloud: CloudVoice.CloudVoice["Service"];
  readonly settings: ServerSettings.ServerSettingsService["Service"];
}

/** One environment, sharing with `peers`, on its own settings and secret store. */
const machine = (peers: VoiceSetupSync.VoiceSetupPeers["Service"]) =>
  Layer.build(
    VoiceSetupSync.layer.pipe(
      Layer.provide(Layer.succeed(VoiceSetupSync.VoiceSetupPeers, peers)),
      Layer.provideMerge(layerSpeech),
      Layer.provideMerge(CloudVoice.layer),
      Layer.provideMerge(Layer.mergeAll(layerSettings, layerSecrets)),
      Layer.fresh,
    ),
  ).pipe(
    Effect.map((context): Machine => ({
      sync: Context.get(context, VoiceSetupSync.VoiceSetupSync),
      cloud: Context.get(context, CloudVoice.CloudVoice),
      settings: Context.get(context, ServerSettings.ServerSettingsService),
    })),
  );

/**
 * A links to B. B shares with no one; A's exchanges call B's `receive` as its link, and each
 * finished exchange lands on `exchanged`.
 */
const linkedPair = (options: { readonly linkedFromStart: boolean }) =>
  Effect.gen(function* () {
    const b = yield* machine({
      targets: Effect.succeed([]),
      linked: Stream.never,
      exchange: () => Effect.succeedNone,
    });
    const targets = yield* Ref.make<ReadonlyArray<EnvironmentId>>(
      options.linkedFromStart ? [OTHER] : [],
    );
    const newLinks = yield* Queue.unbounded<EnvironmentId>();
    const exchanged = yield* Queue.unbounded<void>();
    const a = yield* machine({
      targets: Ref.get(targets),
      linked: Stream.fromQueue(newLinks),
      exchange: (_environmentId, setup) =>
        b.sync
          .receive(linkCaller(), setup)
          .pipe(Effect.option, Effect.ensuring(Queue.offer(exchanged, undefined))),
    });
    // A start shares with every link it already has.
    if (options.linkedFromStart) yield* Queue.take(exchanged);
    return {
      a,
      b,
      link: Ref.set(targets, [OTHER]).pipe(Effect.andThen(Queue.offer(newLinks, OTHER))),
      exchanged: Queue.take(exchanged),
    };
  });

describe("VoiceSetupSync", () => {
  it.effect("pushes a saved key, its removal and a voice change to linked environments", () =>
    Effect.gen(function* () {
      const { a, b, exchanged } = yield* linkedPair({ linkedFromStart: true });

      yield* a.sync.setCloudKey("openai", "sk-from-a");
      yield* exchanged;
      assert.deepStrictEqual(yield* b.cloud.getKey("openai"), Option.some("sk-from-a"));

      yield* a.sync.setCloudKey("openai", null);
      yield* exchanged;
      assert.deepStrictEqual(yield* b.cloud.getKey("openai"), Option.none());

      yield* a.settings.updateSettings({ speech: { provider: "xai", cloudVoice: "Ara" } });
      yield* exchanged;
      const there = (yield* b.settings.getSettings).speech;
      assert.strictEqual(there.provider, "xai");
      assert.strictEqual(there.cloudVoice, "Ara");
    }).pipe(Effect.scoped),
  );

  it.effect("a new link gets the setup, and keeps a part it changed later", () =>
    Effect.gen(function* () {
      const { a, b, link, exchanged } = yield* linkedPair({ linkedFromStart: false });
      yield* TestClock.setTime(1_000);
      yield* a.sync.setCloudKey("openai", "older-on-a");
      yield* a.sync.setCloudKey("elevenlabs", "only-on-a");
      yield* TestClock.setTime(2_000);
      yield* b.sync.setCloudKey("openai", "newer-on-b");

      yield* link;
      yield* exchanged;

      assert.deepStrictEqual(yield* b.cloud.getKey("elevenlabs"), Option.some("only-on-a"));
      assert.deepStrictEqual(yield* b.cloud.getKey("openai"), Option.some("newer-on-b"));
      // B's newer key came back in its answer.
      assert.deepStrictEqual(yield* a.cloud.getKey("openai"), Option.some("newer-on-b"));
    }).pipe(Effect.scoped),
  );

  it.effect("shares a key saved before sharing existed", () =>
    Effect.gen(function* () {
      const { a, b, link, exchanged } = yield* linkedPair({ linkedFromStart: false });
      yield* a.cloud.setKey("cartesia", "saved-long-ago");

      yield* link;
      yield* exchanged;

      assert.deepStrictEqual(yield* b.cloud.getKey("cartesia"), Option.some("saved-long-ago"));
    }).pipe(Effect.scoped),
  );

  it.effect("takes a setup only from a full-access link", () =>
    Effect.gen(function* () {
      const { b } = yield* linkedPair({ linkedFromStart: false });
      const setup: PeerLinkVoiceSetup = { keys: [key("openai", "sk", 5)] };
      // Below full access a link may not read this machine's keys or change its settings.
      for (const caller of [
        linkCaller("read-only"),
        linkCaller("approval-required"),
        linkCaller("full-access", false),
      ]) {
        const refused = yield* b.sync.receive(caller, setup).pipe(Effect.flip);
        assert.strictEqual(refused._tag, "VoiceSetupRefused");
      }
      assert.deepStrictEqual(yield* b.cloud.getKey("openai"), Option.none());
    }).pipe(Effect.scoped),
  );
});
