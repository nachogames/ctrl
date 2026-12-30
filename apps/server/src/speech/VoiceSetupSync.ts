/**
 * Ctrl: one spoken-reply voice setup across linked environments. Each keeps its own copy, so its
 * voice works while the others are off; conflicts resolve per part, last write wins by wall clock.
 */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import { managedCapabilityDenial } from "@t3tools/contracts/managedPolicy";
import type { PeerLinkVoiceSetup } from "@t3tools/contracts/peerLink";
import {
  CLOUD_VOICE_PROVIDERS,
  type SpeechProvider,
  type SpeechSettings,
  SpeechError,
} from "@t3tools/contracts/speech";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiClient from "effect/http-api/HttpApiClient";

import type * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CloudVoice from "./CloudVoice.ts";
import * as Speech from "./Speech.ts";
import { mergeVoiceSetup } from "./voiceSetupMerge.ts";

/** When each part last changed, by a user on some machine. Holds no key. */
const STAMPS_SECRET = "speech-voice-sync-stamps";
/** A part set before sharing existed: older than any change, newer than nothing. */
const BEFORE_SHARING = 1;

const Stamps = Schema.Struct({
  settings: Schema.optionalKey(Schema.Number),
  keys: Schema.Record(Schema.String, Schema.Number),
});
type Stamps = typeof Stamps.Type;
const decodeStamps = Schema.decodeUnknownOption(Schema.fromJsonString(Stamps));

type VoiceChoice = Pick<SpeechSettings, "provider" | "voice" | "cloudVoice">;
const voiceOf = (speech: VoiceChoice): VoiceChoice => ({
  provider: speech.provider,
  voice: speech.voice,
  cloudVoice: speech.cloudVoice,
});
const sameVoice = (a: VoiceChoice, b: VoiceChoice) =>
  a.provider === b.provider && a.voice === b.voice && a.cloudVoice === b.cloudVoice;
const DEFAULT_VOICE: VoiceChoice = { provider: "local", voice: "af_heart", cloudVoice: "" };

export class VoiceSetupRefused extends Schema.TaggedError<VoiceSetupRefused>()(
  "VoiceSetupRefused",
  { message: Schema.String },
) {}

/** The environments the setup is shared with, and the exchange with one of them. */
export class VoiceSetupPeers extends Context.Service<
  VoiceSetupPeers,
  {
    /** Unexpired links that may write here and there: not read-only. */
    readonly targets: Effect.Effect<ReadonlyArray<EnvironmentId>>;
    readonly linked: Stream.Stream<EnvironmentId>;
    /** The peer's newer parts; none when it cannot take the setup or does not answer. */
    readonly exchange: (
      environmentId: EnvironmentId,
      setup: PeerLinkVoiceSetup,
    ) => Effect.Effect<Option.Option<PeerLinkVoiceSetup>>;
  }
>()("t3/speech/VoiceSetupSync/VoiceSetupPeers") {}

export class VoiceSetupSync extends Context.Service<
  VoiceSetupSync,
  {
    /** Saves or removes a cloud voice key here, then shares it with linked environments. */
    readonly setCloudKey: (
      provider: SpeechProvider,
      key: string | null,
    ) => Effect.Effect<void, SpeechError>;
    /** A linked environment's setup: saves its newer parts and answers with this side's newer ones. */
    readonly receive: (
      caller: EnvironmentAuth.McpClientSession,
      setup: PeerLinkVoiceSetup,
    ) => Effect.Effect<PeerLinkVoiceSetup, VoiceSetupRefused>;
  }
>()("t3/speech/VoiceSetupSync") {}

const make = Effect.gen(function* () {
  const scope = yield* Effect.scope;
  const speech = yield* Speech.Speech;
  const cloud = yield* CloudVoice.CloudVoice;
  const settings = yield* ServerSettings.ServerSettingsService;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const peers = yield* VoiceSetupPeers;
  // Reads, saves and stamps take turns, so a part is never stamped for a value it does not hold.
  const lock = yield* Semaphore.make(1);

  const readVoice = settings.getSettings.pipe(
    Effect.map((current) => voiceOf(current.speech)),
    Effect.orElseSucceed(() => DEFAULT_VOICE),
  );
  const readStamps = secrets.get(STAMPS_SECRET).pipe(
    Effect.map((bytes) =>
      Option.flatMap(bytes, (value) => decodeStamps(new TextDecoder().decode(value))),
    ),
    Effect.orElseSucceed(() => Option.none<Stamps>()),
    Effect.map(Option.getOrElse((): Stamps => ({ keys: {} }))),
  );
  const writeStamps = (stamps: Stamps) =>
    secrets
      .set(STAMPS_SECRET, new TextEncoder().encode(JSON.stringify(stamps)))
      .pipe(Effect.catch(() => Effect.logWarning("Could not save when the voice setup changed.")));
  /** A user's change here: later than any part it replaces, even if the clock runs behind. */
  const changeStamp = (previous: number | undefined) =>
    Clock.currentTimeMillis.pipe(
      Effect.map((now) => Math.max(now, (previous ?? 0) + 1, BEFORE_SHARING + 1)),
    );

  /** The last voice choice seen here, so a change that sharing saved is not stamped again. */
  let lastSeen = yield* readVoice;

  const snapshot = Effect.gen(function* () {
    const stamps = yield* readStamps;
    const voice = yield* readVoice;
    const settingsAt = stamps.settings ?? (sameVoice(voice, DEFAULT_VOICE) ? 0 : BEFORE_SHARING);
    const keys = yield* Effect.forEach(CLOUD_VOICE_PROVIDERS, (provider) =>
      cloud.getKey(provider).pipe(
        Effect.map((key) => {
          const updatedAt = stamps.keys[provider] ?? (Option.isSome(key) ? BEFORE_SHARING : 0);
          return updatedAt === 0
            ? []
            : [
                {
                  provider,
                  key: Option.isSome(key) ? Redacted.make(key.value) : null,
                  updatedAt,
                },
              ];
        }),
      ),
    );
    return {
      ...(settingsAt === 0 ? {} : { settings: { ...voice, updatedAt: settingsAt } }),
      keys: keys.flat(),
    } satisfies PeerLinkVoiceSetup;
  });

  const save = Effect.fn("VoiceSetupSync.save")(function* (parts: PeerLinkVoiceSetup) {
    if (parts.settings === undefined && parts.keys.length === 0) return;
    const stamps = yield* readStamps;
    const keyStamps = { ...stamps.keys };
    let settingsAt = stamps.settings;
    if (parts.settings !== undefined) {
      const { updatedAt, ...voice } = parts.settings;
      lastSeen = voice;
      const saved = yield* settings.updateSettings({ speech: voice }).pipe(Effect.option);
      if (Option.isSome(saved)) settingsAt = updatedAt;
    }
    for (const item of parts.keys) {
      const saved = yield* speech
        .setCloudKey(item.provider, item.key === null ? null : Redacted.value(item.key))
        .pipe(Effect.option);
      if (Option.isSome(saved)) keyStamps[item.provider] = item.updatedAt;
    }
    yield* writeStamps({
      ...(settingsAt === undefined ? {} : { settings: settingsAt }),
      keys: keyStamps,
    });
  });

  const exchangeWith = Effect.fn("VoiceSetupSync.exchangeWith")(function* (
    environmentId: EnvironmentId,
  ) {
    const local = yield* lock.withPermit(snapshot);
    const answer = yield* peers.exchange(environmentId, local);
    if (Option.isNone(answer)) return;
    // Merged against this side as it is now: it may have changed while the peer answered.
    yield* lock.withPermit(
      snapshot.pipe(
        Effect.flatMap((current) => save(mergeVoiceSetup(current, answer.value).apply)),
      ),
    );
  });

  const shareInBackground = peers.targets.pipe(
    Effect.flatMap((targets) =>
      Effect.forEach(targets, exchangeWith, { concurrency: "unbounded", discard: true }),
    ),
    Effect.forkIn(scope),
    Effect.asVoid,
  );

  const setCloudKey: VoiceSetupSync["Service"]["setCloudKey"] = Effect.fn(
    "VoiceSetupSync.setCloudKey",
  )(function* (provider, key) {
    yield* lock.withPermit(
      Effect.gen(function* () {
        yield* speech.setCloudKey(provider, key);
        const stamps = yield* readStamps;
        const at = yield* changeStamp(stamps.keys[provider]);
        yield* writeStamps({ ...stamps, keys: { ...stamps.keys, [provider]: at } });
      }),
    );
    yield* shareInBackground;
  });

  const linksDisabled = managedCapabilityDenial(settings.managedPolicy, "linkedEnvironments");

  const receive: VoiceSetupSync["Service"]["receive"] = Effect.fn("VoiceSetupSync.receive")(
    function* (caller, setup) {
      if (!caller.peerLink) {
        return yield* new VoiceSetupRefused({
          message: "Only a linked environment may share a voice setup.",
        });
      }
      // The setup carries plaintext API keys and settings, which only full access may touch.
      if (caller.access !== "full-access") {
        return yield* new VoiceSetupRefused({
          message: "Only a full-access link can share the voice setup here.",
        });
      }
      if (linksDisabled !== undefined) {
        return yield* new VoiceSetupRefused({ message: linksDisabled });
      }
      return yield* lock.withPermit(
        Effect.gen(function* () {
          const { apply, reply } = mergeVoiceSetup(yield* snapshot, setup);
          yield* save(apply);
          return reply;
        }),
      );
    },
  );

  // A provider or voice change made here, through any client, is stamped and shared.
  const settingsChanges = yield* settings.subscribeChanges;
  yield* settingsChanges.pipe(
    Stream.runForEach((next) =>
      lock
        .withPermit(
          Effect.gen(function* () {
            const voice = voiceOf(next.speech);
            if (sameVoice(voice, lastSeen)) return false;
            lastSeen = voice;
            const stamps = yield* readStamps;
            yield* writeStamps({ ...stamps, settings: yield* changeStamp(stamps.settings) });
            return true;
          }),
        )
        .pipe(Effect.flatMap((changed) => (changed ? shareInBackground : Effect.void))),
    ),
    Effect.forkIn(scope),
  );
  yield* peers.linked.pipe(
    Stream.runForEach((environmentId) => exchangeWith(environmentId)),
    Effect.forkIn(scope),
  );
  // Catches up with whatever changed while this machine was off.
  yield* shareInBackground;

  return VoiceSetupSync.of({ setCloudKey, receive });
});

export const layer = Layer.effect(VoiceSetupSync, make);

const PeerVoiceApi = HttpApi.make(EnvironmentHttpApi.identifier)
  .add(EnvironmentHttpApi.groups.peerLink)
  .annotateMerge(EnvironmentHttpApi.annotations);

/** Shares over each link's own session, only with a peer that says it takes the setup. */
export const layerPeers = Layer.effect(
  VoiceSetupPeers,
  Effect.gen(function* () {
    const links = yield* PeerLinks.PeerLinks;
    const httpClient = yield* HttpClient.HttpClient;
    const targets = Effect.gen(function* () {
      if (links.disabled !== undefined) return [];
      const names = yield* links.names;
      const writable = yield* Effect.forEach(names, (name) =>
        links
          .get(name.environmentId)
          .pipe(
            Effect.map((link) =>
              Option.isSome(link) && link.value.access === "full-access"
                ? [name.environmentId]
                : [],
            ),
          ),
      );
      return writable.flat();
    }).pipe(Effect.orElseSucceed((): ReadonlyArray<EnvironmentId> => []));

    // No cause is logged: the request carries API keys.
    const skipped = (environmentId: EnvironmentId, why: string) =>
      Effect.logDebug("Did not share the voice setup with a linked environment", {
        environmentId,
        why,
      }).pipe(Effect.as(Option.none<PeerLinkVoiceSetup>()));

    const exchange: VoiceSetupPeers["Service"]["exchange"] = Effect.fn("VoiceSetupPeers.exchange")(
      function* (environmentId, setup) {
        const resolved = yield* links.resolve(environmentId).pipe(Effect.option);
        if (Option.isNone(resolved)) return yield* skipped(environmentId, "unreachable");
        const peer = resolved.value;
        if (peer.link.access !== "full-access")
          return yield* skipped(environmentId, "not full access");
        if (peer.capabilities.linkVoiceSetup !== true)
          return yield* skipped(environmentId, "version");
        const api = yield* HttpApiClient.make(PeerVoiceApi, { baseUrl: peer.url }).pipe(
          Effect.provideService(HttpClient.HttpClient, httpClient),
        );
        return yield* api.peerLink
          .voiceSetup({ headers: { authorization: `Bearer ${peer.token}` }, payload: setup })
          .pipe(
            Effect.timeout(PeerLinks.probeTimeout(peer.url)),
            Effect.asSome,
            Effect.catchCause(() => skipped(environmentId, "refused or did not answer")),
          );
      },
    );

    return VoiceSetupPeers.of({ targets, linked: links.linked, exchange });
  }),
);
