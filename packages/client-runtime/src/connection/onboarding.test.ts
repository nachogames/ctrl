import {
  AuthStandardClientScopes,
  EnvironmentId,
  type AuthEnvironmentScope,
  type DpopFailureReason,
  ORCHESTRATION_PROTOCOL_VERSION,
  TailnetIpv4,
} from "@t3tools/contracts";
import { assert, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as RpcHttp from "../rpc/http.ts";
import type * as RpcSession from "../rpc/session.ts";
import * as ClientCapabilities from "../platform/capabilities.ts";
import * as ManagedRelay from "../relay/managedRelay.ts";
import * as Persistence from "../platform/persistence.ts";
import { fetchRemoteSessionState } from "../authorization/remote.ts";
import * as RemoteEnvironmentAuthorization from "../authorization/service.ts";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  type ConnectionCatalogEntry,
  type ConnectionCredential,
  type ConnectionRegistration,
  PrimaryConnectionRegistration,
  TailnetConnectionCredential,
  TailnetConnectionRegistration,
} from "./catalog.ts";
import * as Connectivity from "./connectivity.ts";
import * as ConnectionCredentialStore from "./credentialStore.ts";
import * as ConnectionDriver from "./driver.ts";
import {
  AVAILABLE_CONNECTION_STATE,
  BearerConnectionTarget,
  ConnectionBlockedError,
  type ConnectionTarget,
  type NetworkStatus,
  type PreparedConnection,
  PrimaryConnectionTarget,
  RelayConnectionTarget,
} from "./model.ts";
import * as Onboarding from "./onboarding.ts";
import {
  prepareBearerConnectionUpdate,
  preparePairingRegistration,
  prepareTailnetRegistration,
} from "./onboarding.ts";
import * as EnvironmentRegistry from "./registry.ts";
import * as EnvironmentSupervisor from "./supervisor.ts";
import * as ConnectionProfileStore from "./profileStore.ts";
import { connectionRouteId, connectionRoutes, routeHttpBaseUrl } from "./routes.ts";
import * as ConnectionWakeups from "./wakeups.ts";

const TAILNET_SESSION = new TailnetConnectionCredential({
  signInBaseUrl: "http://100.88.1.2:3773/",
  accessToken: "tailnet-access-token",
  expiresAtEpochMs: 3_600_000,
  dpopThumbprint: "thumbprint-1",
});

const layerClientPresentation = Layer.succeed(
  ClientCapabilities.ClientPresentation,
  ClientCapabilities.ClientPresentation.of({
    metadata: {
      label: "T3 Code Test",
      deviceType: "desktop",
      os: "Test OS",
      surface: "desktop",
    },
  }),
);

function layerPairingHttp(
  calls: Array<{ readonly url: string; readonly init: RequestInit }>,
  options?: {
    readonly failDescriptor?: boolean;
    readonly failExchange?: boolean;
    readonly failExchangeDpopReason?: DpopFailureReason;
    readonly protocolVersion?: number;
    readonly selfUpdate?: boolean;
    readonly tailnetSignIn?: boolean;
    readonly grantScopes?: ReadonlyArray<AuthEnvironmentScope>;
    readonly exchangeGate?: { readonly reached: () => void; readonly release: Promise<void> };
    readonly accessTokenRenewal?: boolean;
  },
) {
  const grantScopes = options?.grantScopes ?? AuthStandardClientScopes;
  let sessionScopes: ReadonlyArray<string> = [];
  const fetchFn = ((input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });

    if (url.endsWith("/.well-known/t3/environment")) {
      if (options?.failDescriptor === true) {
        return Promise.resolve(
          Response.json({ message: "descriptor unavailable" }, { status: 503 }),
        );
      }
      return Promise.resolve(
        Response.json({
          environmentId: "environment-paired",
          label: "Paired environment",
          platform: {
            os: "linux",
            arch: "x64",
          },
          serverVersion: "0.0.0-test",
          orchestrationProtocolVersion: options?.protocolVersion ?? ORCHESTRATION_PROTOCOL_VERSION,
          capabilities: {
            repositoryIdentity: true,
            ...(options?.selfUpdate === true ? { serverSelfUpdate: "boot-service" } : {}),
            ...(options?.tailnetSignIn === true ? { tailnetSignIn: true } : {}),
            ...(options?.accessTokenRenewal === true ? { accessTokenRenewal: true } : {}),
          },
        }),
      );
    }

    if (url.endsWith("/oauth/token")) {
      if (options?.failExchange === true) {
        return Promise.resolve(
          Response.json(
            {
              _tag: "EnvironmentAuthInvalidError",
              code: "auth_invalid",
              reason: "invalid_credential",
              ...(options.failExchangeDpopReason !== undefined
                ? { dpopFailureReason: options.failExchangeDpopReason }
                : {}),
              traceId: "trace-pairing-test",
            },
            { status: 401 },
          ),
        );
      }
      const body =
        init.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : String(init.body);
      const requestedScope = new URLSearchParams(body).get("scope");
      sessionScopes = requestedScope === null ? grantScopes : requestedScope.split(" ");
      if (!sessionScopes.every((scope) => grantScopes.some((granted) => granted === scope))) {
        return Promise.resolve(
          Response.json(
            {
              _tag: "EnvironmentRequestInvalidError",
              code: "invalid_request",
              reason: "scope_not_granted",
              traceId: "pairing-scope-test",
            },
            { status: 400 },
          ),
        );
      }
      const dpop = new Headers(init.headers).has("dpop");
      const granted = Response.json({
        access_token: dpop ? "dpop-token" : "bearer-token",
        issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
        token_type: dpop ? "DPoP" : "Bearer",
        expires_in: 3600,
        scope: sessionScopes.join(" "),
      });
      const gate = options?.exchangeGate;
      if (gate === undefined) return Promise.resolve(granted);
      gate.reached();
      return gate.release.then(() => granted);
    }

    if (url.endsWith("/api/auth/session")) {
      return Promise.resolve(
        Response.json({
          authenticated: true,
          auth: {
            policy: "remote-reachable",
            bootstrapMethods: ["one-time-token"],
            sessionMethods: ["bearer-access-token"],
            sessionCookieName: "t3_session",
          },
          scopes: sessionScopes,
          sessionMethod: "bearer-access-token",
        }),
      );
    }

    return Promise.reject(new Error(`Unexpected request: ${url}`));
  }) satisfies typeof fetch;

  return RpcHttp.layerRemoteHttpClient(fetchFn);
}

function layerPairingOnboarding(
  options?: Parameters<typeof layerPairingHttp>[1] & {
    readonly savedCredential?: ConnectionCredential;
    /** Saving fails, as with no OS keyring for the catalog. */
    readonly saveFails?: boolean;
    /** Collects each Tailscale sign-in's address. */
    readonly signIns?: Array<string>;
  },
  calls: Array<{ readonly url: string; readonly init: RequestInit }> = [],
  credentialPuts: Array<readonly [string, ConnectionCredential]> = [],
  provision?: ClientCapabilities.SshEnvironmentGateway["Service"]["provision"],
  savedCredential?: BearerConnectionCredential,
) {
  const dependencies = Layer.mergeAll(
    layerClientPresentation,
    layerPairingHttp(calls, options),
    Layer.mock(Persistence.ConnectionTargetStore)({
      list: Effect.succeed([]),
      listDisabled: Effect.succeed([]),
      listDismissed: Effect.succeed([]),
      listPinned: Effect.succeed([]),
    }),
    Layer.mock(Persistence.ConnectionRegistrationStore)({
      register: () =>
        options?.saveFails === true
          ? Effect.fail(
              new Persistence.ConnectionPersistenceError({
                operation: "register-connection",
                message: "No secure storage.",
              }),
            )
          : Effect.void,
      setEnabled: () => Effect.void,
      setPinned: () => Effect.void,
    }),
    Layer.mock(Persistence.EnvironmentCacheStore)({}),
    Layer.mock(ConnectionProfileStore.ConnectionProfileStore)({}),
    Layer.mock(ConnectionCredentialStore.ConnectionCredentialStore)({
      get: () =>
        Effect.succeed(Option.fromUndefinedOr(options?.savedCredential ?? savedCredential)),
      put: (connectionId, credential) =>
        Effect.sync(() => {
          credentialPuts.push([connectionId, credential]);
        }),
    }),
    Layer.mock(ClientCapabilities.SshEnvironmentGateway)(provision ? { provision } : {}),
    Layer.succeed(
      Connectivity.Connectivity,
      Connectivity.Connectivity.of({ status: Effect.succeed("online"), changes: Stream.never }),
    ),
    Layer.mock(ConnectionDriver.ConnectionDriver)({ connect: () => Effect.never }),
    Layer.succeed(
      ConnectionWakeups.ConnectionWakeups,
      ConnectionWakeups.ConnectionWakeups.of({ changes: Stream.never }),
    ),
  );
  return Onboarding.layer.pipe(
    Layer.provideMerge(EnvironmentRegistry.layer.pipe(Layer.provideMerge(dependencies))),
    Layer.provideMerge(
      Layer.mock(RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization)({
        // A session is pinned to the address it signed in at.
        signInTailnet: (input) =>
          Effect.sync(() => options?.signIns?.push(input.httpBaseUrl)).pipe(
            Effect.as(
              new TailnetConnectionCredential({
                ...TAILNET_SESSION,
                signInBaseUrl: input.httpBaseUrl,
              }),
            ),
          ),
      }),
    ),
  );
}

const PAIRED_ENVIRONMENT_ID = EnvironmentId.make("environment-paired");
const PAIRING_INPUT = { host: "remote.example.test", pairingCode: "pairing-token" };
const PAIRED_PROFILE = new BearerConnectionProfile({
  connectionId: "bearer:environment-paired:https://remote.example.test",
  environmentId: PAIRED_ENVIRONMENT_ID,
  label: "Paired environment",
  httpBaseUrl: "https://remote.example.test/",
  wsBaseUrl: "wss://remote.example.test/",
});
const UNSUPPORTED_ERROR = new ConnectionBlockedError({
  reason: "unsupported",
  detail: "The saved server used an incompatible orchestration protocol.",
});

const registerSwitchedOffEnvironment = Effect.gen(function* () {
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  const registration = new BearerConnectionRegistration({
    target: new BearerConnectionTarget({
      environmentId: PAIRED_ENVIRONMENT_ID,
      connectionId: PAIRED_PROFILE.connectionId,
      label: "Old label",
    }),
    profile: new BearerConnectionProfile({ ...PAIRED_PROFILE, label: "Old label" }),
    credential: new BearerConnectionCredential({ token: "old-token" }),
  });
  yield* registry.register(registration);
  yield* registry.setEnabled(PAIRED_ENVIRONMENT_ID, false);
  yield* registry.setCompatibility(PAIRED_ENVIRONMENT_ID, UNSUPPORTED_ERROR);
  const entries = yield* SubscriptionRef.get(registry.entries);
  expect(entries.get(PAIRED_ENVIRONMENT_ID)).toEqual({
    target: registration.target,
    profile: Option.some(registration.profile),
    enabled: false,
    unsupportedReason: UNSUPPORTED_ERROR.message,
  });
  return entries;
});

describe("connection onboarding", () => {
  it.effect("prepares a persisted bearer registration from pairing details", () =>
    Effect.gen(function* () {
      const calls: Array<{ readonly url: string; readonly init: RequestInit }> = [];
      const registration = yield* preparePairingRegistration({
        host: "remote.example.test",
        pairingCode: "pairing-token",
      }).pipe(Effect.provide(layerPairingOnboarding(undefined, calls)));

      expect(registration).toMatchObject({
        _tag: "BearerConnectionRegistration",
        target: {
          environmentId: "environment-paired",
          label: "Paired environment",
          connectionId: "bearer:environment-paired:https://remote.example.test",
        },
        profile: {
          environmentId: "environment-paired",
          label: "Paired environment",
          connectionId: "bearer:environment-paired:https://remote.example.test",
          httpBaseUrl: "https://remote.example.test/",
          wsBaseUrl: "wss://remote.example.test/",
        },
        credential: {
          token: "bearer-token",
        },
      });
      expect(calls.map((call) => call.url)).toEqual([
        "https://remote.example.test/.well-known/t3/environment",
        "https://remote.example.test/oauth/token",
      ]);

      const tokenRequest = calls.find((call) => call.url.endsWith("/oauth/token"));
      const tokenBody =
        tokenRequest?.init.body instanceof Uint8Array
          ? new TextDecoder().decode(tokenRequest.init.body)
          : String(tokenRequest?.init.body);
      const tokenParams = new URLSearchParams(tokenBody);
      expect(tokenParams.get("subject_token")).toBe("pairing-token");
      const tailnet = yield* preparePairingRegistration({
        host: "100.88.1.2",
        pairingCode: "pairing-token",
      }).pipe(Effect.provide(layerPairingOnboarding()));
      // A code is a secret, so a bare address keeps the HTTPS default, tailnet or not.
      expect(tailnet.profile.httpBaseUrl).toBe("https://100.88.1.2/");
      const shortName = yield* preparePairingRegistration({
        host: "studio",
        pairingCode: "pairing-token",
      }).pipe(Effect.provide(layerPairingOnboarding()));
      expect(shortName.profile.httpBaseUrl).toBe("https://studio/");
      expect(tokenParams.has("scope")).toBe(false);
      expect(tokenParams.get("client_label")).toBe("T3 Code Test");
      expect(tokenParams.get("client_device_type")).toBe("desktop");
      expect(tokenParams.get("client_os")).toBe("Test OS");
    }),
  );

  it.effect("signs in with no code only when the machine offers Tailscale sign-in", () =>
    Effect.gen(function* () {
      const prepare = (tailnetSignIn: boolean) => {
        const calls: Array<{ readonly url: string; readonly init: RequestInit }> = [];
        return prepareTailnetRegistration({ httpBaseUrl: "http://100.88.1.2:3773/" }).pipe(
          Effect.provide(layerPairingOnboarding({ tailnetSignIn }, calls)),
          Effect.map((registration) => ({ registration, calls })),
        );
      };

      const pairing = yield* prepare(false);
      expect(pairing.registration).toEqual(Option.none());
      expect(pairing.calls.map((call) => new URL(call.url).pathname)).toEqual([
        "/.well-known/t3/environment",
      ]);

      const signedIn = yield* prepare(true);
      expect(Option.getOrThrow(signedIn.registration)).toMatchObject({
        _tag: "TailnetConnectionRegistration",
        target: { connectionId: "tailnet:environment-paired:http://100.88.1.2:3773" },
        profile: {
          httpBaseUrl: "http://100.88.1.2:3773/",
          wsBaseUrl: "ws://100.88.1.2:3773/",
          authorization: "tailnet",
          network: "tailscale",
        },
        credential: TAILNET_SESSION,
      });
    }),
  );

  it.effect(
    "turns a switched-off environment back on, with the server's name, when paired again",
    () =>
      Effect.gen(function* () {
        const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
        const onboarding = yield* Onboarding.ConnectionOnboarding;
        yield* registerSwitchedOffEnvironment;

        const environmentId = yield* onboarding.registerPairing(PAIRING_INPUT);

        expect(environmentId).toBe(PAIRED_ENVIRONMENT_ID);
        const entries = yield* SubscriptionRef.get(registry.entries);
        const entry = entries.get(environmentId);
        expect(entries.size).toBe(1);
        expect(entry?.enabled).toBe(true);
        expect(entry?.unsupportedReason).toBeUndefined();
        expect(entry?.profile).toEqual(Option.some(PAIRED_PROFILE));
        expect(entry?.target).toEqual(
          new BearerConnectionTarget({
            environmentId,
            connectionId: PAIRED_PROFILE.connectionId,
            label: "Paired environment",
          }),
        );
      }).pipe(Effect.provide(layerPairingOnboarding())),
  );

  it.effect("refuses a pairing link that claims a saved environment from a new address", () => {
    const calls: Array<{ readonly url: string; readonly init: RequestInit }> = [];
    return Effect.gen(function* () {
      const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
      const onboarding = yield* Onboarding.ConnectionOnboarding;
      const before = yield* registerSwitchedOffEnvironment;

      const error = yield* onboarding
        .registerPairing({ host: "attacker.example.test", pairingCode: "pairing-token" })
        .pipe(Effect.flip);

      expect(error).toMatchObject({ _tag: "ConnectionBlockedError", reason: "configuration" });
      expect(yield* SubscriptionRef.get(registry.entries)).toEqual(before);
      expect(calls.map((call) => call.url)).toEqual([
        "https://attacker.example.test/.well-known/t3/environment",
      ]);
    }).pipe(Effect.provide(layerPairingOnboarding(undefined, calls)));
  });

  it.effect(
    "refuses to add an SSH route to a saved environment during untargeted onboarding",
    () => {
      const target = {
        alias: "devbox",
        hostname: "devbox.example.test",
        username: "developer",
        port: 22,
      };
      return Effect.gen(function* () {
        const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
        const onboarding = yield* Onboarding.ConnectionOnboarding;
        const before = yield* registerSwitchedOffEnvironment;

        const result = yield* onboarding.registerSsh({ target }).pipe(Effect.result);

        expect(result).toMatchObject({
          _tag: "Failure",
          failure: { _tag: "ConnectionBlockedError", reason: "configuration" },
        });
        expect(yield* SubscriptionRef.get(registry.entries)).toEqual(before);
      }).pipe(
        Effect.provide(
          layerPairingOnboarding(undefined, [], [], () =>
            Effect.succeed({
              environmentId: PAIRED_ENVIRONMENT_ID,
              label: "Remote development box",
              bootstrap: {
                target,
                httpBaseUrl: "http://127.0.0.1:3201",
                wsBaseUrl: "ws://127.0.0.1:3201",
                pairingToken: "pairing-token",
              },
              bearerToken: "bearer-token",
            }),
          ),
        ),
      );
    },
  );

  it.effect("turns a switched-off environment back on when connected over SSH", () => {
    const target = {
      alias: "devbox",
      hostname: "devbox.example.test",
      username: "developer",
      port: 22,
    };
    const settlements: boolean[] = [];
    return Effect.gen(function* () {
      const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
      const onboarding = yield* Onboarding.ConnectionOnboarding;
      yield* registerSwitchedOffEnvironment;

      const environmentId = yield* onboarding.registerSsh({
        target,
        expectedEnvironmentId: PAIRED_ENVIRONMENT_ID,
      });

      expect(environmentId).toBe(PAIRED_ENVIRONMENT_ID);
      const entry = (yield* SubscriptionRef.get(registry.entries)).get(environmentId);
      expect(entry?.enabled).toBe(true);
      expect(entry?.unsupportedReason).toBeUndefined();
      expect(entry?.target.label).toBe("Remote development box");
      expect(settlements).toEqual([true]);
    }).pipe(
      Effect.provide(
        layerPairingOnboarding(undefined, [], [], () =>
          Effect.succeed({
            environmentId: PAIRED_ENVIRONMENT_ID,
            label: "Remote development box",
            bootstrap: {
              target,
              httpBaseUrl: "http://127.0.0.1:3201",
              wsBaseUrl: "ws://127.0.0.1:3201",
              pairingToken: "pairing-token",
            },
            bearerToken: "bearer-token",
            finishTunnelClaim: (retain) =>
              Effect.sync(() => {
                settlements.push(retain);
              }),
          }),
        ),
      ),
    );
  });

  it.effect("adds a new address as a route when pairing targets that environment", () =>
    Effect.gen(function* () {
      const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
      const onboarding = yield* Onboarding.ConnectionOnboarding;
      yield* registerSwitchedOffEnvironment;

      yield* onboarding.registerPairing({
        host: "lan.example.test",
        pairingCode: "pairing-token",
        expectedEnvironmentId: PAIRED_ENVIRONMENT_ID,
      });

      const entry = (yield* SubscriptionRef.get(registry.entries)).get(PAIRED_ENVIRONMENT_ID);
      expect(entry === undefined ? [] : connectionRoutes(entry).map(routeHttpBaseUrl)).toEqual(
        expect.arrayContaining(["https://remote.example.test/", "https://lan.example.test/"]),
      );
    }).pipe(Effect.provide(layerPairingOnboarding())),
  );

  it.effect("pairs a signed-out environment again in place and shares the login", () => {
    const calls: Array<{ readonly url: string; readonly init: RequestInit }> = [];
    const credentialPuts: Array<readonly [string, ConnectionCredential]> = [];
    return Effect.gen(function* () {
      const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
      const onboarding = yield* Onboarding.ConnectionOnboarding;
      yield* registerSwitchedOffEnvironment;
      yield* onboarding.registerPairing({
        host: "lan.example.test",
        pairingCode: "first-code",
        expectedEnvironmentId: PAIRED_ENVIRONMENT_ID,
      });
      const before = (yield* SubscriptionRef.get(registry.entries)).get(PAIRED_ENVIRONMENT_ID);
      const routeIds =
        before === undefined
          ? []
          : connectionRoutes(before).map((r) => connectionRouteId(r.target));
      expect(routeIds).toHaveLength(2);
      calls.length = 0;
      credentialPuts.length = 0;

      yield* onboarding.pairAgain({ environmentId: PAIRED_ENVIRONMENT_ID, code: " new-code " });

      const after = (yield* SubscriptionRef.get(registry.entries)).get(PAIRED_ENVIRONMENT_ID);
      // Same routes, same order: nothing removed or added.
      expect(
        after === undefined ? [] : connectionRoutes(after).map((r) => connectionRouteId(r.target)),
      ).toEqual(routeIds);
      expect(after?.enabled).toBe(true);
      // The code is redeemed at the preferred saved address.
      expect(calls.map((call) => new URL(call.url).host)).toContain(
        new URL(routeHttpBaseUrl(connectionRoutes(before!)[0]!)!).host,
      );
      // Every other paired address gets the new login instead of keeping the lapsed one.
      expect(credentialPuts).toEqual(
        routeIds
          .slice(1)
          .map((id) => [id, new BearerConnectionCredential({ token: "bearer-token" })]),
      );
    }).pipe(Effect.provide(layerPairingOnboarding(undefined, calls, credentialPuts)));
  });

  it.effect("refuses to pair again with a link from a different machine", () =>
    Effect.gen(function* () {
      const onboarding = yield* Onboarding.ConnectionOnboarding;
      yield* registerSwitchedOffEnvironment;
      const error = yield* onboarding
        .pairAgain({
          environmentId: EnvironmentId.make("another-environment"),
          code: "https://remote.example.test/pair#token=abc",
        })
        .pipe(Effect.flip);
      expect(error.message).toContain("different machine");
    }).pipe(Effect.provide(layerPairingOnboarding())),
  );

  it.effect(
    "re-pairs an outdated self-updatable environment so its connection can be rechecked",
    () =>
      Effect.gen(function* () {
        const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
        const onboarding = yield* Onboarding.ConnectionOnboarding;
        yield* registerSwitchedOffEnvironment;
        yield* registry.setCompatibility(
          PAIRED_ENVIRONMENT_ID,
          new ConnectionBlockedError({
            reason: "unsupported",
            detail: "The saved server needs an update.",
            serverUpdateRequired: true,
          }),
        );
        expect(
          (yield* SubscriptionRef.get(registry.entries)).get(PAIRED_ENVIRONMENT_ID),
        ).toMatchObject({
          enabled: false,
          serverUpdateRequired: true,
        });

        const environmentId = yield* onboarding.registerPairing(PAIRING_INPUT);

        expect(environmentId).toBe(PAIRED_ENVIRONMENT_ID);
        const entry = (yield* SubscriptionRef.get(registry.entries)).get(environmentId);
        expect(entry?.enabled).toBe(true);
        expect(entry?.unsupportedReason).toBeUndefined();
        expect(entry?.serverUpdateRequired).toBeUndefined();
        expect(entry?.profile).toEqual(Option.some(PAIRED_PROFILE));
      }).pipe(
        Effect.provide(
          layerPairingOnboarding({
            protocolVersion: ORCHESTRATION_PROTOCOL_VERSION - 1,
            selfUpdate: true,
          }),
        ),
      ),
  );

  it.effect.each([
    {
      kind: "primary",
      registration: new PrimaryConnectionRegistration({
        target: new PrimaryConnectionTarget({
          environmentId: PAIRED_ENVIRONMENT_ID,
          label: "Host environment",
          httpBaseUrl: "http://127.0.0.1:3773",
          wsBaseUrl: "ws://127.0.0.1:3773",
        }),
      }),
    },
  ] as const)(
    "leaves a platform-managed $kind environment untouched when its id is paired",
    ({ registration }) =>
      Effect.gen(function* () {
        const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
        const onboarding = yield* Onboarding.ConnectionOnboarding;
        yield* registry.reconcilePlatform([registration]);
        yield* registry.setCompatibility(PAIRED_ENVIRONMENT_ID, UNSUPPORTED_ERROR);
        const before = yield* SubscriptionRef.get(registry.entries);
        expect(before.get(PAIRED_ENVIRONMENT_ID)).toMatchObject({
          enabled: true,
          unsupportedReason: UNSUPPORTED_ERROR.message,
        });

        const environmentId = yield* onboarding.registerPairing(PAIRING_INPUT);

        expect(environmentId).toBe(PAIRED_ENVIRONMENT_ID);
        expect(yield* SubscriptionRef.get(registry.entries)).toEqual(before);
      }).pipe(Effect.provide(layerPairingOnboarding())),
  );

  it.effect("leaves a switched-off environment unchanged when the pairing exchange fails", () =>
    Effect.gen(function* () {
      const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
      const onboarding = yield* Onboarding.ConnectionOnboarding;
      const before = yield* registerSwitchedOffEnvironment;

      const error = yield* onboarding.registerPairing(PAIRING_INPUT).pipe(Effect.flip);

      expect(error).toMatchObject({
        _tag: "ConnectionBlockedError",
        reason: "authentication",
        traceId: "trace-pairing-test",
      });
      const after = yield* SubscriptionRef.get(registry.entries);
      expect(after).toEqual(before);
      expect(after.get(PAIRED_ENVIRONMENT_ID)?.enabled).toBe(false);
      expect(after.get(PAIRED_ENVIRONMENT_ID)?.unsupportedReason).toBe(UNSUPPORTED_ERROR.message);
    }).pipe(Effect.provide(layerPairingOnboarding({ failExchange: true }))),
  );

  it.effect("rejects an incompatible server without consuming the pairing credential", () =>
    Effect.gen(function* () {
      const calls: Array<{ readonly url: string; readonly init: RequestInit }> = [];
      const error = yield* preparePairingRegistration({
        host: "remote.example.test",
        pairingCode: "pairing-token",
      }).pipe(
        Effect.provide(
          layerPairingOnboarding({ protocolVersion: ORCHESTRATION_PROTOCOL_VERSION + 1 }, calls),
        ),
        Effect.flip,
      );
      expect(error).toMatchObject({ reason: "unsupported" });
      expect(calls.map((call) => call.url)).toEqual([
        "https://remote.example.test/.well-known/t3/environment",
      ]);
    }),
  );
  it.effect.each([{ label: "read-only", scopes: ["orchestration:read"] }] as const)(
    "preserves the $label grant when pairing a remote environment",
    ({ scopes }) =>
      Effect.gen(function* () {
        const registration = yield* preparePairingRegistration({
          host: "remote.example.test",
          pairingCode: "pairing-token",
        });

        assert(registration.credential._tag === "BearerConnectionCredential");
        const session = yield* fetchRemoteSessionState({
          httpBaseUrl: registration.profile.httpBaseUrl,
          bearerToken: registration.credential.token,
        });

        expect(session.authenticated).toBe(true);
        expect(session.scopes).toEqual(scopes);
      }).pipe(Effect.provide(layerPairingOnboarding({ grantScopes: scopes }))),
  );

  it.effect.each([
    { name: "a host that renews, with a device key", renews: true, signer: true, dpop: true },
    { name: "a host that renews, without a device key", renews: true, signer: false, dpop: false },
    { name: "an older host, with a device key", renews: false, signer: true, dpop: false },
  ])("pairs with $name as DPoP: $dpop", ({ renews, signer, dpop }) =>
    Effect.gen(function* () {
      const registration = yield* preparePairingRegistration({
        host: "remote.example.test",
        pairingCode: "pairing-token",
      });
      expect(registration.credential).toMatchObject(
        dpop
          ? { _tag: "DpopConnectionCredential", accessToken: "dpop-token" }
          : { _tag: "BearerConnectionCredential", token: "bearer-token" },
      );
    }).pipe(
      Effect.provide(
        Layer.merge(
          layerPairingOnboarding({ accessTokenRenewal: renews }),
          signer
            ? Layer.succeed(
                ManagedRelay.ManagedRelayDpopSigner,
                ManagedRelay.ManagedRelayDpopSigner.of({
                  thumbprint: Effect.succeed("device-key"),
                  createProof: (proof) => Effect.succeed(`proof:${proof.url}`),
                }),
              )
            : Layer.empty,
        ),
      ),
    ),
  );

  it.effect("refuses to add a route that reaches a different machine, keeping the code", () =>
    Effect.gen(function* () {
      const calls: Array<{ readonly url: string; readonly init: RequestInit }> = [];
      const error = yield* preparePairingRegistration({
        host: "remote.example.test",
        pairingCode: "pairing-token",
        expectedEnvironmentId: EnvironmentId.make("some-other-machine"),
      }).pipe(Effect.provide(layerPairingOnboarding(undefined, calls)), Effect.flip);
      expect(error).toMatchObject({ reason: "configuration" });
      expect(error.message).toContain("different machine");
      expect(calls.map((call) => call.url)).toEqual([
        "https://remote.example.test/.well-known/t3/environment",
      ]);
    }),
  );

  it.effect("updates a bearer address while preserving the name, credential and identity", () =>
    Effect.gen(function* () {
      const environmentId = EnvironmentId.make("environment-paired");
      const registration = yield* prepareBearerConnectionUpdate({
        input: {
          environmentId,
          httpBaseUrl: "http://100.65.180.100:3773/path",
        },
        entry: Option.some({
          target: new BearerConnectionTarget({
            environmentId,
            label: "Old label",
            connectionId: "bearer:environment-paired",
          }),
          profile: Option.some(
            new BearerConnectionProfile({
              connectionId: "bearer:environment-paired",
              environmentId,
              label: "Old label",
              httpBaseUrl: "http://old.example.test/",
              wsBaseUrl: "ws://old.example.test/",
            }),
          ),
          enabled: true,
        }),
        credential: Option.some(new BearerConnectionCredential({ token: "bearer-token" })),
      });

      expect(registration).toMatchObject({
        target: {
          environmentId,
          label: "Old label",
          connectionId: "bearer:environment-paired",
        },
        profile: {
          environmentId,
          label: "Old label",
          httpBaseUrl: "http://100.65.180.100:3773/",
          wsBaseUrl: "ws://100.65.180.100:3773/",
        },
        credential: { token: "bearer-token" },
      });
    }),
  );

  it.effect("renames a Tailscale machine and signs in again when its address moves", () =>
    Effect.gen(function* () {
      const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
      const onboarding = yield* Onboarding.ConnectionOnboarding;
      const connectionId = "tailnet:environment-paired:http://100.88.1.2:3774";
      yield* registry.register(
        new TailnetConnectionRegistration({
          target: new BearerConnectionTarget({
            environmentId: PAIRED_ENVIRONMENT_ID,
            label: "studio",
            connectionId,
          }),
          profile: new BearerConnectionProfile({
            connectionId,
            environmentId: PAIRED_ENVIRONMENT_ID,
            label: "studio",
            httpBaseUrl: "http://100.88.1.2:3774/",
            wsBaseUrl: "ws://100.88.1.2:3774/",
            authorization: "tailnet",
            network: "tailscale",
          }),
          credential: TAILNET_SESSION,
        }),
      );
      const savedProfile = SubscriptionRef.get(registry.entries).pipe(
        Effect.map((entries) => Option.getOrThrow(entries.get(PAIRED_ENVIRONMENT_ID)!.profile)),
      );

      // The saved address typed bare, as the add form accepts it.
      yield* onboarding.updateBearer({
        environmentId: PAIRED_ENVIRONMENT_ID,
        httpBaseUrl: "100.88.1.2",
      });
      expect(yield* savedProfile).toMatchObject({
        httpBaseUrl: "http://100.88.1.2:3774/",
        authorization: "tailnet",
        network: "tailscale",
      });

      // A LAN address hides who the device is, so the session cannot move there.
      const refused = yield* Effect.flip(
        onboarding.updateBearer({
          environmentId: PAIRED_ENVIRONMENT_ID,
          httpBaseUrl: "http://192.168.1.10:3773/",
        }),
      );
      expect(refused).toMatchObject({ _tag: "ConnectionBlockedError", reason: "configuration" });

      yield* onboarding.updateBearer({
        environmentId: PAIRED_ENVIRONMENT_ID,
        httpBaseUrl: "100.88.1.3",
      });
      expect(yield* savedProfile).toMatchObject({
        connectionId,
        httpBaseUrl: "http://100.88.1.3:3774/",
        authorization: "tailnet",
      });

      // A bare Tailscale address means port 3774, so a typed `:80` must stay in the saved URL.
      yield* onboarding.updateBearer({
        environmentId: PAIRED_ENVIRONMENT_ID,
        httpBaseUrl: "100.88.1.4:80",
      });
      yield* onboarding.updateBearer({
        environmentId: PAIRED_ENVIRONMENT_ID,
        httpBaseUrl: "http://100.88.1.4:80/",
      });
      expect(yield* savedProfile).toMatchObject({
        httpBaseUrl: "http://100.88.1.4:80/",
        authorization: "tailnet",
      });
    }).pipe(
      Effect.provide(
        layerPairingOnboarding({ tailnetSignIn: true, savedCredential: TAILNET_SESSION }),
      ),
    ),
  );

  it.effect("does not sign in again to a found machine it could not save", () => {
    const signIns: Array<string> = [];
    return Effect.gen(function* () {
      const onboarding = yield* Onboarding.ConnectionOnboarding;
      const found = [
        {
          name: "studio",
          magicDnsName: "studio.tail.ts.net",
          tailnetIpv4: TailnetIpv4.make("100.88.1.2"),
          environmentId: PAIRED_ENVIRONMENT_ID,
        },
      ];
      expect((yield* onboarding.addDiscoveredTailnetMachines(found)).added).toEqual([]);
      yield* onboarding.addDiscoveredTailnetMachines(found);
      // Each sign-in mints a session on the host, so a save that cannot work is not retried.
      expect(signIns).toEqual(["http://100.88.1.2:3774/"]);
    }).pipe(
      Effect.provide(layerPairingOnboarding({ tailnetSignIn: true, saveFails: true, signIns })),
    );
  });
});

describe("pairing directly over T3 Connect", () => {
  const RELAY = new RelayConnectionTarget({
    environmentId: PAIRED_ENVIRONMENT_ID,
    label: "Paired environment",
  });
  const LEARNED_ID = "learned:environment-paired:http://192.168.1.10:3773";
  const LEARNED = {
    target: new BearerConnectionTarget({
      environmentId: PAIRED_ENVIRONMENT_ID,
      label: "Paired environment",
      connectionId: LEARNED_ID,
    }),
    profile: Option.some(
      new BearerConnectionProfile({
        connectionId: LEARNED_ID,
        environmentId: PAIRED_ENVIRONMENT_ID,
        label: "Paired environment",
        httpBaseUrl: "http://192.168.1.10:3773/",
        wsBaseUrl: "ws://192.168.1.10:3773/",
        learned: true,
        authorization: "t3-connect",
      }),
    ),
  };
  // Paired by hand, so its session is not T3 Connect's to hand out.
  const MANUAL = {
    target: new BearerConnectionTarget({
      environmentId: PAIRED_ENVIRONMENT_ID,
      label: "Paired environment",
      connectionId: "bearer:manual",
    }),
    profile: Option.some(
      new BearerConnectionProfile({
        connectionId: "bearer:manual",
        environmentId: PAIRED_ENVIRONMENT_ID,
        label: "Paired environment",
        httpBaseUrl: "https://paired.example.test/",
        wsBaseUrl: "wss://paired.example.test/",
      }),
    ),
  };
  const descriptor = (environmentId: string, sessionKeyPairing: boolean) => ({
    environmentId: EnvironmentId.make(environmentId),
    label: "Paired environment",
    platform: { os: "linux" as const, arch: "x64" as const },
    serverVersion: "0.0.0-test",
    orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
    capabilities: {
      repositoryIdentity: true,
      accessTokenRenewal: true,
      ...(sessionKeyPairing ? { sessionKeyPairing: true } : {}),
    },
  });

  const run = (options: {
    readonly calls: Array<{ readonly url: string; readonly body: unknown }>;
    readonly registered: Array<ConnectionRegistration>;
    /** The environment the found address answers as. */
    readonly answersAs?: string;
    readonly sessionKeyPairing?: boolean;
    /** The route the live session uses; T3 Connect unless set. */
    readonly activeTarget?: ConnectionTarget;
  }) =>
    Effect.gen(function* () {
      const entries = yield* SubscriptionRef.make<
        ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>
      >(
        new Map([
          [
            PAIRED_ENVIRONMENT_ID,
            {
              target: RELAY,
              profile: Option.none(),
              alternateRoutes: [LEARNED, MANUAL],
              enabled: true,
            },
          ],
        ]),
      );
      const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
        target: RELAY,
        state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
        session: yield* SubscriptionRef.make(Option.none<RpcSession.RpcSession>()),
        prepared: yield* SubscriptionRef.make(
          Option.some<PreparedConnection>({
            environmentId: PAIRED_ENVIRONMENT_ID,
            label: "Paired environment",
            httpBaseUrl: "https://tunnel.example.test/",
            socketUrl: "wss://tunnel.example.test/ws",
            httpAuthorization: null,
            target: options.activeTarget ?? RELAY,
            descriptor: descriptor("environment-paired", options.sessionKeyPairing ?? true),
          }),
        ),
        connect: Effect.void,
        disconnect: Effect.void,
        retryNow: Effect.void,
      });
      const fetchFn = ((input, init = {}) => {
        const url = String(input);
        const text =
          init.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : init.body;
        const body =
          typeof text === "string" && text.startsWith("{") ? JSON.parse(text) : undefined;
        options.calls.push({ url, body });
        if (url.endsWith("/.well-known/t3/environment")) {
          return Promise.resolve(
            Response.json(descriptor(options.answersAs ?? "environment-paired", true)),
          );
        }
        if (url.endsWith("/api/auth/pairing-token")) {
          return Promise.resolve(
            Response.json({
              id: "link-1",
              credential: "bound-code",
              expiresAt: "2030-01-01T00:00:00.000Z",
            }),
          );
        }
        if (url.endsWith("/api/auth/pairing-links/revoke")) {
          return Promise.resolve(Response.json({ revoked: true }));
        }
        if (url.endsWith("/oauth/token")) {
          return Promise.resolve(
            Response.json({
              access_token: "direct-token",
              issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
              token_type: "DPoP",
              expires_in: 3600,
              scope: AuthStandardClientScopes.join(" "),
            }),
          );
        }
        return Promise.reject(new Error(`Unexpected request: ${url}`));
      }) satisfies typeof fetch;
      const layer = Onboarding.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            layerClientPresentation,
            RpcHttp.layerRemoteHttpClient(fetchFn),
            Layer.mock(EnvironmentRegistry.EnvironmentRegistry)({
              entries,
              networkStatus: yield* SubscriptionRef.make<NetworkStatus>("online"),
              dismissedEnvironmentIds: yield* SubscriptionRef.make<ReadonlySet<EnvironmentId>>(
                new Set(),
              ),
              run: (_environmentId, effect) =>
                effect.pipe(
                  Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
                ),
              relayGeneration: Effect.succeed(3),
              register: (registration, registerOptions) =>
                Effect.sync(() => {
                  expect(registerOptions?.directPairing).toEqual({
                    generation: 3,
                    routeId: LEARNED_ID,
                  });
                  options.registered.push(registration);
                  return true;
                }),
            }),
            Layer.mock(ClientCapabilities.SshEnvironmentGateway)({}),
            Layer.mock(ConnectionCredentialStore.ConnectionCredentialStore)({}),
            Layer.mock(RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization)({}),
          ),
        ),
        Layer.provideMerge(
          Layer.succeed(
            ManagedRelay.ManagedRelayDpopSigner,
            ManagedRelay.ManagedRelayDpopSigner.of({
              thumbprint: Effect.succeed("device-key"),
              createProof: (proof) => Effect.succeed(`proof:${proof.url}`),
            }),
          ),
        ),
      );
      return yield* Onboarding.ConnectionOnboarding.pipe(
        Effect.flatMap((onboarding) =>
          onboarding.pairDirectly({ environmentId: PAIRED_ENVIRONMENT_ID, routeId: LEARNED_ID }),
        ),
        Effect.provide(layer),
      );
    });

  it.effect("saves the found address with a key-bound code, marked as paired over Connect", () =>
    Effect.gen(function* () {
      const calls: Array<{ readonly url: string; readonly body: unknown }> = [];
      const registered: Array<ConnectionRegistration> = [];
      yield* run({ calls, registered });

      expect(calls.map((call) => call.url)).toEqual([
        "https://tunnel.example.test/api/auth/pairing-token",
        "http://192.168.1.10:3773/.well-known/t3/environment",
        "http://192.168.1.10:3773/oauth/token",
      ]);
      expect(calls[0]?.body).toEqual({ bindToSessionKey: true });
      expect(registered).toHaveLength(1);
      expect(registered[0]).toMatchObject({
        credential: { _tag: "DpopConnectionCredential", accessToken: "direct-token" },
        profile: { httpBaseUrl: "http://192.168.1.10:3773/", pairedOver: "t3-connect" },
      });
      const saved = registered[0];
      assert(saved?._tag === "BearerConnectionRegistration");
      expect(saved.profile).not.toHaveProperty("learned");
      expect(saved.profile).not.toHaveProperty("authorization");
    }),
  );

  it.effect("revokes the unspent code when the address answers as another machine", () =>
    Effect.gen(function* () {
      const calls: Array<{ readonly url: string; readonly body: unknown }> = [];
      const registered: Array<ConnectionRegistration> = [];
      const error = yield* run({ calls, registered, answersAs: "someone-else" }).pipe(Effect.flip);

      expect(error.message).toContain("different machine");
      expect(calls.map((call) => call.url)).toEqual([
        "https://tunnel.example.test/api/auth/pairing-token",
        "http://192.168.1.10:3773/.well-known/t3/environment",
        "https://tunnel.example.test/api/auth/pairing-links/revoke",
      ]);
      expect(calls[2]?.body).toEqual({ id: "link-1" });
      expect(registered).toEqual([]);
    }),
  );

  it.effect("mints nothing over a session T3 Connect did not issue", () =>
    Effect.gen(function* () {
      const calls: Array<{ readonly url: string; readonly body: unknown }> = [];
      const registered: Array<ConnectionRegistration> = [];
      const error = yield* run({ calls, registered, activeTarget: MANUAL.target }).pipe(
        Effect.flip,
      );

      expect(error.message).toContain("through T3 Connect");
      expect(calls).toEqual([]);
      expect(registered).toEqual([]);
    }),
  );

  it.effect("mints nothing on a host that cannot bind a code to this device", () =>
    Effect.gen(function* () {
      const calls: Array<{ readonly url: string; readonly body: unknown }> = [];
      const registered: Array<ConnectionRegistration> = [];
      const error = yield* run({ calls, registered, sessionKeyPairing: false }).pipe(Effect.flip);

      expect(error.message).toContain("Update T3 Code");
      expect(calls).toEqual([]);
      expect(registered).toEqual([]);
    }),
  );
});
