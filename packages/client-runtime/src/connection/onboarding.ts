import { msg } from "gt-i18n";
import { detailFromError, translatableDetail } from "../errors/translatable.ts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import type { DesktopSshEnvironmentTarget } from "@t3tools/contracts/ipc";
import type { TailnetPeerEnvironment } from "@t3tools/contracts/tailnet";
import { resolveRemotePairingTarget } from "@t3tools/shared/remote";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as HttpClient from "effect/http/HttpClient";

import {
  bootstrapRemoteBearerSession,
  exchangeRemoteDpopAccessToken,
} from "../authorization/remote.ts";
import * as RemoteEnvironmentAuthorization from "../authorization/service.ts";
import {
  deriveWsBaseUrl,
  environmentEndpointUrl,
  normalizeHttpBaseUrl,
} from "../environment/endpoint.ts";
import { fetchRemoteEnvironmentDescriptor } from "../environment/descriptor.ts";
import * as ClientCapabilities from "../platform/capabilities.ts";
import * as ManagedRelay from "../relay/managedRelay.ts";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  type ConnectionCatalogEntry,
  type ConnectionCredential,
  DpopConnectionCredential,
  SshConnectionProfile,
  SshConnectionRegistration,
  TailnetConnectionCredential,
  TailnetConnectionRegistration,
} from "./catalog.ts";
import * as ConnectionCredentialStore from "./credentialStore.ts";
import { mapRemoteDpopEnvironmentError, mapRemoteEnvironmentError } from "./errors.ts";
import {
  BearerConnectionTarget,
  ConnectionBlockedError,
  ConnectionTransientError,
  SshConnectionTarget,
  type ConnectionAttemptError,
} from "./model.ts";
import * as Persistence from "../platform/persistence.ts";
import * as EnvironmentRegistry from "./registry.ts";
import * as EnvironmentSupervisor from "./supervisor.ts";
import { executeConnectedEnvironmentHttpRequest } from "../state/environmentHttpAuth.ts";
import { orchestrationProtocolCompatibilityError } from "./compatibility.ts";
import {
  connectionRouteId,
  connectionRoutes,
  isRelayLearnedRoute,
  routeEntry,
  routeHttpBaseUrl,
  signsInThroughConnect,
  sshTargetKey,
} from "./routes.ts";
import {
  machinesToAdd,
  supportsTailnetSignIn,
  TAILNET_SIGN_IN_PORT,
  tailnetSignInBaseUrl,
} from "./tailnet.ts";

export interface PairingConnectionInput {
  readonly pairingUrl?: string;
  readonly host?: string;
  readonly pairingCode?: string;
  readonly expectedEnvironmentId?: EnvironmentId;
  /** Names this device in the host's list of who can use it, such as this machine's own name. */
  readonly clientLabel?: string;
}

export interface SshConnectionInput {
  readonly target: DesktopSshEnvironmentTarget;
  readonly label?: string;
  readonly expectedEnvironmentId?: EnvironmentId;
}

export interface PairAgainInput {
  readonly environmentId: EnvironmentId;
  /** A pairing code, or a whole pairing link from the same machine. */
  readonly code: string;
}

export interface TailnetConnectionInput {
  /** `studio`, `studio.tailnet.ts.net`, `100.x.y.z`, or the `t3 up` QR's plain URL. */
  readonly address: string;
  /** Adds the address as a route to this saved environment. */
  readonly expectedEnvironmentId?: EnvironmentId;
}

/** What one pass over machines found on the tailnet did. */
export interface TailnetDiscoveryResult {
  readonly added: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly label: string }>;
  /** A saved environment answered at an address it was not saved with. */
  readonly conflicts: ReadonlyArray<{ readonly label: string; readonly address: string }>;
}

export interface DirectPairingInput {
  readonly environmentId: EnvironmentId;
  /** A route T3 Connect found (`isRelayLearnedRoute`). */
  readonly routeId: string;
}

export interface BearerConnectionUpdateInput {
  readonly environmentId: EnvironmentId;
  readonly httpBaseUrl: string;
}

export class ConnectionOnboarding extends Context.Service<
  ConnectionOnboarding,
  {
    readonly registerPairing: (
      input: PairingConnectionInput,
    ) => Effect.Effect<
      EnvironmentId,
      ConnectionAttemptError | Persistence.ConnectionPersistenceError
    >;
    /**
     * Signs in through Tailscale with no code. None when the machine does not
     * offer Tailscale sign-in, so the caller asks for a pairing code.
     */
    readonly registerTailnet: (
      input: TailnetConnectionInput,
    ) => Effect.Effect<
      Option.Option<EnvironmentId>,
      ConnectionAttemptError | Persistence.ConnectionPersistenceError
    >;
    /** Adds found machines that offer Tailscale sign-in, skipping removed and saved ones. */
    readonly addDiscoveredTailnetMachines: (
      machines: ReadonlyArray<TailnetPeerEnvironment>,
    ) => Effect.Effect<TailnetDiscoveryResult>;
    readonly registerSsh: (
      input: SshConnectionInput,
    ) => Effect.Effect<
      EnvironmentId,
      ConnectionAttemptError | Persistence.ConnectionPersistenceError
    >;
    /**
     * Pairs this device with an address T3 Connect found, using a code the host mints over the
     * live Connect session and binds to this device's key. The host lists the new session like
     * any paired device; a T3 Connect sign-out removes it from this device.
     */
    readonly pairDirectly: (
      input: DirectPairingInput,
    ) => Effect.Effect<void, ConnectionAttemptError | Persistence.ConnectionPersistenceError>;
    readonly updateBearer: (
      input: BearerConnectionUpdateInput,
    ) => Effect.Effect<void, ConnectionAttemptError | Persistence.ConnectionPersistenceError>;
    /** Signs a saved environment in again where it stands: same routes, no Remove and Add. */
    readonly pairAgain: (
      input: PairAgainInput,
    ) => Effect.Effect<void, ConnectionAttemptError | Persistence.ConnectionPersistenceError>;
    /** Whether `host` answers this device as `environmentId`. Nothing is sent but the question. */
    readonly reaches: (input: {
      readonly host: string;
      readonly environmentId: EnvironmentId;
    }) => Effect.Effect<boolean>;
  }
>()("@t3tools/client-runtime/connection/onboarding/ConnectionOnboarding") {}

const resolvePairingTarget = Effect.fn("clientRuntime.connection.onboarding.resolvePairingTarget")(
  function* (input: PairingConnectionInput) {
    // A code is a secret, so its address resolves as it always has; an address alone means
    // Tailscale sign-in, which goes through `registerTailnet`, not here.
    return yield* Effect.try({
      try: () => resolveRemotePairingTarget(input),
      catch: (cause) =>
        new ConnectionBlockedError({
          reason: "configuration",
          ...(cause instanceof Error
            ? detailFromError(cause)
            : translatableDetail(msg("The pairing details are invalid."))),
        }),
    });
  },
);

function bearerConnectionId(environmentId: EnvironmentId, httpBaseUrl: string): string {
  return `bearer:${environmentId}:${new URL(httpBaseUrl).origin}`;
}

function differentMachineError(label: string) {
  return new ConnectionBlockedError({
    reason: "configuration",
    ...translatableDetail(
      msg`That address reaches ${{ host: label }}, a different machine. Add it as its own environment instead.`,
    ),
  });
}

const preparePairingRegistration = Effect.fn(
  "clientRuntime.connection.onboarding.preparePairingRegistration",
)(function* (input: PairingConnectionInput) {
  const target = yield* resolvePairingTarget(input);
  const presentation = yield* ClientCapabilities.ClientPresentation;
  const descriptor = yield* fetchRemoteEnvironmentDescriptor({
    httpBaseUrl: target.httpBaseUrl,
  }).pipe(Effect.mapError(mapRemoteEnvironmentError));
  // Checked before redeeming the one-time code, so a wrong link is not spent.
  if (
    input.expectedEnvironmentId !== undefined &&
    descriptor.environmentId !== input.expectedEnvironmentId
  ) {
    return yield* differentMachineError(descriptor.label);
  }
  const connectionId = bearerConnectionId(descriptor.environmentId, target.httpBaseUrl);
  const route = {
    target: new BearerConnectionTarget({
      environmentId: descriptor.environmentId,
      label: descriptor.label,
      connectionId,
    }),
    profile: new BearerConnectionProfile({
      connectionId,
      environmentId: descriptor.environmentId,
      label: descriptor.label,
      httpBaseUrl: target.httpBaseUrl,
      wsBaseUrl: target.wsBaseUrl,
    }),
  };
  // The registry checks again under its lease; this early check keeps a refused code unspent.
  if (input.expectedEnvironmentId === undefined) {
    const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
    yield* registry.assertKnownAddress({ ...route, profile: Option.some(route.profile) });
  }
  const compatibilityError = orchestrationProtocolCompatibilityError(descriptor);
  // An outdated server is still saved so it can be updated from this client.
  if (compatibilityError !== null && compatibilityError.serverUpdateRequired !== true) {
    return yield* compatibilityError;
  }
  const clientLabel = input.clientLabel?.trim();
  const clientMetadata = clientLabel
    ? { ...presentation.metadata, label: clientLabel }
    : presentation.metadata;
  // A key-bound session renews itself, but only on a host that can renew it. The proof is made
  // before the one-time code is sent, so a device that cannot sign keeps the code for bearer.
  const signer = yield* Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner);
  const dpopProof =
    descriptor.capabilities.accessTokenRenewal === true && Option.isSome(signer)
      ? yield* signer.value
          .createProof({
            method: "POST",
            url: environmentEndpointUrl(target.httpBaseUrl, "/oauth/token"),
          })
          .pipe(Effect.option)
      : Option.none<string>();
  if (Option.isSome(dpopProof)) {
    const access = yield* exchangeRemoteDpopAccessToken({
      httpBaseUrl: target.httpBaseUrl,
      credential: target.credential,
      clientMetadata,
      dpopProof: dpopProof.value,
    }).pipe(
      // A rejected pairing code carries no DPoP reason; only a reported DPoP failure gets its hint.
      Effect.mapError((error) =>
        error._tag === "EnvironmentAuthInvalidError" && error.dpopFailureReason !== undefined
          ? mapRemoteDpopEnvironmentError(error, "direct")
          : mapRemoteEnvironmentError(error),
      ),
    );
    return new BearerConnectionRegistration({
      ...route,
      credential: new DpopConnectionCredential({
        accessToken: access.access_token,
        expiresAtEpochMs: (yield* Clock.currentTimeMillis) + access.expires_in * 1_000,
      }),
    });
  }
  const access = yield* bootstrapRemoteBearerSession({
    httpBaseUrl: target.httpBaseUrl,
    credential: target.credential,
    clientMetadata,
  }).pipe(Effect.mapError(mapRemoteEnvironmentError));

  return new BearerConnectionRegistration({
    ...route,
    credential: new BearerConnectionCredential({
      token: access.access_token,
    }),
  });
});

const registerPairingConnection = Effect.fn(
  "clientRuntime.connection.onboarding.registerPairingConnection",
)(function* (input: PairingConnectionInput) {
  const registration = yield* preparePairingRegistration(input);
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  const knownAddressOnly = input.expectedEnvironmentId === undefined;
  if (!(yield* registry.register(registration, { knownAddressOnly }))) {
    return registration.target.environmentId;
  }
  yield* registry.setCompatibility(registration.target.environmentId, null);
  yield* registry
    .setEnabled(registration.target.environmentId, true)
    .pipe(Effect.catchTags({ EnvironmentNotRegisteredError: () => Effect.void }));
  return registration.target.environmentId;
});

/** Direct routes the user paired, each holding its own copy of the environment's login. */
function pairedDirectRoutes(entry: ConnectionCatalogEntry) {
  return connectionRoutes(entry).filter((route) => {
    const profile = Option.getOrNull(route.profile);
    return (
      route.target._tag === "BearerConnectionTarget" &&
      profile?._tag === "BearerConnectionProfile" &&
      profile.learned !== true &&
      profile.authorization !== "t3-connect"
    );
  });
}

const pairAgainConnection = Effect.fn("clientRuntime.connection.onboarding.pairAgain")(function* (
  input: PairAgainInput,
) {
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  const credentials = yield* ConnectionCredentialStore.ConnectionCredentialStore;
  const saved = (yield* SubscriptionRef.get(registry.entries)).get(input.environmentId);
  const direct = saved === undefined ? [] : pairedDirectRoutes(saved);
  const preferred = direct[0];
  const preferredBaseUrl = preferred === undefined ? null : routeHttpBaseUrl(preferred);
  const code = input.code.trim();
  const isLink = /^[a-z][a-z0-9+.-]*:\/\//i.test(code);
  if (!isLink && preferredBaseUrl === null) {
    return yield* new ConnectionBlockedError({
      reason: "configuration",
      ...translatableDetail(
        msg("This environment has no saved address to pair again. Paste a pairing link instead."),
      ),
    });
  }
  const registration = yield* preparePairingRegistration({
    ...(isLink ? { pairingUrl: code } : { host: preferredBaseUrl ?? "", pairingCode: code }),
    expectedEnvironmentId: input.environmentId,
  });
  // The host accepts one login on every address it answers, so every paired address gets the
  // new one; an address left on the lapsed login would be refused again.
  const pairedId = registration.target.connectionId;
  yield* Effect.forEach(
    direct.filter((route) => connectionRouteId(route.target) !== pairedId),
    (route) => credentials.put(connectionRouteId(route.target), registration.credential),
    { discard: true },
  );
  yield* registry.register(registration);
  yield* registry.setCompatibility(input.environmentId, null);
  yield* registry
    .setEnabled(input.environmentId, true)
    .pipe(Effect.catchTags({ EnvironmentNotRegisteredError: () => Effect.void }));
});

const isTailnetCredential = Schema.is(TailnetConnectionCredential);

const DIRECT_PAIRING_REQUEST_TIMEOUT_MS = 8_000;

/** Whether a host can bind a pairing code to this device's key and renew what it redeems. */
export function supportsDirectPairing(
  descriptor: Pick<ExecutionEnvironmentDescriptor, "capabilities"> | undefined,
): boolean {
  return (
    descriptor?.capabilities.sessionKeyPairing === true &&
    descriptor.capabilities.accessTokenRenewal === true
  );
}

const directPairingError = (detail: string) =>
  new ConnectionBlockedError({ reason: "configuration", ...translatableDetail(detail) });

const pairDirectlyConnection = Effect.fn("clientRuntime.connection.onboarding.pairDirectly")(
  function* (input: DirectPairingInput) {
    const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
    const generation = yield* registry.relayGeneration;
    const saved = (yield* SubscriptionRef.get(registry.entries)).get(input.environmentId);
    const savedRoutes = saved === undefined ? [] : connectionRoutes(saved);
    const route = savedRoutes.find(
      (candidate) => connectionRouteId(candidate.target) === input.routeId,
    );
    const learned = route === undefined ? null : Option.getOrNull(route.profile);
    if (
      route === undefined ||
      !isRelayLearnedRoute(route) ||
      learned?._tag !== "BearerConnectionProfile"
    ) {
      return yield* directPairingError(
        msg("Only an address T3 Connect found can be paired directly."),
      );
    }
    const mintCode = Effect.gen(function* () {
      const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
      const prepared = Option.getOrNull(yield* SubscriptionRef.get(supervisor.prepared));
      if (prepared === null) {
        return yield* new ConnectionTransientError({
          reason: "endpoint-unavailable",
          ...translatableDetail(msg("Connect to this environment before pairing directly.")),
        });
      }
      const active = savedRoutes.find(
        (candidate) => connectionRouteId(candidate.target) === connectionRouteId(prepared.target),
      );
      if (!signsInThroughConnect(active)) {
        return yield* directPairingError(
          msg("Connect to this environment through T3 Connect before pairing directly."),
        );
      }
      if (!supportsDirectPairing(prepared.descriptor)) {
        return yield* directPairingError(
          msg("Update T3 Code on this environment to pair directly."),
        );
      }
      return yield* executeConnectedEnvironmentHttpRequest({
        group: "auth",
        method: "POST",
        url: (urls) => urls.pairingCredential(),
        timeoutMs: DIRECT_PAIRING_REQUEST_TIMEOUT_MS,
        request: ({ client, headers }) =>
          client.pairingCredential({ headers, payload: { bindToSessionKey: true } }),
      }).pipe(
        Effect.mapError(
          (cause) =>
            new ConnectionTransientError({
              reason: "remote-unavailable",
              ...translatableDetail(
                msg`The environment could not issue a pairing code: ${{ cause: cause.message }}`,
              ),
            }),
        ),
      );
    });
    const issued = yield* registry.run(input.environmentId, mintCode).pipe(
      Effect.catchTags({
        EnvironmentNotRegisteredError: () =>
          Effect.fail(directPairingError(msg("This environment is no longer saved."))),
      }),
    );
    const revokeUnusedCode = registry
      .run(
        input.environmentId,
        executeConnectedEnvironmentHttpRequest({
          group: "auth",
          method: "POST",
          url: (urls) => urls.revokePairingLink(),
          timeoutMs: DIRECT_PAIRING_REQUEST_TIMEOUT_MS,
          request: ({ client, headers }) =>
            client.revokePairingLink({ headers, payload: { id: issued.id } }),
        }),
      )
      .pipe(Effect.ignore);
    // The code is redeemed only after the address answers as this environment.
    const paired = yield* preparePairingRegistration({
      host: learned.httpBaseUrl,
      pairingCode: issued.credential,
      expectedEnvironmentId: input.environmentId,
    }).pipe(Effect.tapError(() => revokeUnusedCode));
    if (paired.credential._tag !== "DpopConnectionCredential") {
      return yield* directPairingError(msg("This device could not sign the pairing request."));
    }
    const registration = new BearerConnectionRegistration({
      target: paired.target,
      credential: paired.credential,
      profile: new BearerConnectionProfile({
        ...paired.profile,
        ...(learned.network === undefined ? {} : { network: learned.network }),
        pairedOver: "t3-connect",
      }),
    });
    const directPairing = { generation, routeId: input.routeId };
    if (!(yield* registry.register(registration, { directPairing }))) {
      return yield* directPairingError(msg("You signed out of T3 Connect while pairing."));
    }
  },
);

const REACHABILITY_TIMEOUT_MS = 6_000;

const reachesEnvironment = Effect.fn("clientRuntime.connection.onboarding.reachesEnvironment")(
  function* (input: { readonly host: string; readonly environmentId: EnvironmentId }) {
    const httpBaseUrl = yield* Effect.try({
      try: () => normalizeHttpBaseUrl(input.host),
      catch: () =>
        new ConnectionBlockedError({
          reason: "configuration",
          ...translatableDetail(msg("The environment URL is invalid.")),
        }),
    });
    const descriptor = yield* fetchRemoteEnvironmentDescriptor({
      httpBaseUrl,
      timeoutMs: REACHABILITY_TIMEOUT_MS,
    });
    return descriptor.environmentId === input.environmentId;
  },
  Effect.orElseSucceed(() => false),
);

const isBearerProfile = Schema.is(BearerConnectionProfile);

// URL drops a default port, so `http://host:80/` and `http://host/` are one address.
const sameAddress = (a: string, b: string) => normalizeHttpBaseUrl(a) === normalizeHttpBaseUrl(b);

const updateBearerConnection = Effect.fn(
  "clientRuntime.connection.onboarding.updateBearerConnection",
)(function* (input: BearerConnectionUpdateInput) {
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  const credentials = yield* ConnectionCredentialStore.ConnectionCredentialStore;
  const saved = (yield* SubscriptionRef.get(registry.entries)).get(input.environmentId);
  const route =
    saved === undefined
      ? undefined
      : connectionRoutes(saved).find(
          (candidate) => candidate.target._tag === "BearerConnectionTarget",
        );
  const entry = saved === undefined || route === undefined ? saved : routeEntry(saved, route);
  const credential =
    entry?.target._tag === "BearerConnectionTarget"
      ? yield* credentials.get(entry.target.connectionId)
      : Option.none();
  // A Tailscale session is pinned to where it signed in, so a new address signs in again.
  const signInBaseUrl = Option.exists(credential, isTailnetCredential)
    ? tailnetSignInBaseUrl(input.httpBaseUrl)
    : null;
  const savedHttpBaseUrl = entry === undefined ? null : routeHttpBaseUrl(entry);
  const signedIn =
    signInBaseUrl === null ||
    savedHttpBaseUrl === null ||
    sameAddress(signInBaseUrl, savedHttpBaseUrl)
      ? Option.none<TailnetConnectionRegistration>()
      : yield* prepareTailnetRegistration({
          httpBaseUrl: signInBaseUrl,
          expectedEnvironmentId: input.environmentId,
          joinsRoutes: true,
        });
  const registration = yield* prepareBearerConnectionUpdate({
    input: Option.match(signedIn, {
      onNone: () => (signInBaseUrl === null ? input : { ...input, httpBaseUrl: signInBaseUrl }),
      onSome: (fresh) => ({ ...input, httpBaseUrl: fresh.profile.httpBaseUrl }),
    }),
    entry: Option.fromUndefinedOr(entry),
    credential: Option.match(signedIn, {
      onNone: () => credential,
      onSome: (fresh) => Option.some<ConnectionCredential>(fresh.credential),
    }),
  });
  yield* registry.register(registration);
});

const DISCOVERY_PROBE_TIMEOUT_MS = 3_000;
const DISCOVERY_CONCURRENCY = 4;

export const prepareTailnetRegistration = Effect.fn(
  "clientRuntime.connection.onboarding.prepareTailnetRegistration",
)(function* (input: {
  readonly httpBaseUrl: string;
  readonly expectedEnvironmentId?: EnvironmentId;
  /** Only when the user picked the saved environment this address joins. */
  readonly joinsRoutes?: boolean;
  readonly timeoutMs?: number;
}) {
  const descriptor = yield* fetchRemoteEnvironmentDescriptor({
    httpBaseUrl: input.httpBaseUrl,
    ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
  }).pipe(Effect.mapError(mapRemoteEnvironmentError));
  if (
    input.expectedEnvironmentId !== undefined &&
    descriptor.environmentId !== input.expectedEnvironmentId
  ) {
    return yield* differentMachineError(descriptor.label);
  }
  if (descriptor.capabilities.tailnetSignIn !== true) {
    return Option.none<TailnetConnectionRegistration>();
  }
  const connectionId = `tailnet:${descriptor.environmentId}:${new URL(input.httpBaseUrl).origin}`;
  const route = {
    target: new BearerConnectionTarget({
      environmentId: descriptor.environmentId,
      label: descriptor.label,
      connectionId,
    }),
    profile: new BearerConnectionProfile({
      connectionId,
      environmentId: descriptor.environmentId,
      label: descriptor.label,
      httpBaseUrl: input.httpBaseUrl,
      wsBaseUrl: deriveWsBaseUrl(input.httpBaseUrl),
      authorization: "tailnet",
      network: "tailscale",
    }),
  };
  if (input.joinsRoutes !== true) {
    const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
    yield* registry.assertKnownAddress({ ...route, profile: Option.some(route.profile) });
  }
  const compatibilityError = orchestrationProtocolCompatibilityError(descriptor);
  if (compatibilityError !== null && compatibilityError.serverUpdateRequired !== true) {
    return yield* compatibilityError;
  }
  const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
  const credential = yield* remote.signInTailnet({ httpBaseUrl: input.httpBaseUrl });
  return Option.some(new TailnetConnectionRegistration({ ...route, credential }));
});

const saveTailnetRegistration = Effect.fn(
  "clientRuntime.connection.onboarding.saveTailnetRegistration",
)(function* (registration: TailnetConnectionRegistration, joinsRoutes: boolean) {
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  const environmentId = registration.target.environmentId;
  // A found or typed address joins a saved environment only when the user picked it.
  if (!(yield* registry.register(registration, { knownAddressOnly: !joinsRoutes }))) {
    return environmentId;
  }
  yield* registry.setCompatibility(environmentId, null);
  yield* registry
    .setEnabled(environmentId, true)
    .pipe(Effect.catchTags({ EnvironmentNotRegisteredError: () => Effect.void }));
  return environmentId;
});

const registerTailnetConnection = Effect.fn(
  "clientRuntime.connection.onboarding.registerTailnetConnection",
)(function* (input: TailnetConnectionInput) {
  const presentation = yield* ClientCapabilities.ClientPresentation;
  const httpBaseUrl = tailnetSignInBaseUrl(input.address);
  if (httpBaseUrl === null || !supportsTailnetSignIn(presentation.metadata)) {
    return Option.none<EnvironmentId>();
  }
  const joinsRoutes = input.expectedEnvironmentId !== undefined;
  const registration = yield* prepareTailnetRegistration({
    httpBaseUrl,
    joinsRoutes,
    ...(input.expectedEnvironmentId === undefined
      ? {}
      : { expectedEnvironmentId: input.expectedEnvironmentId }),
  });
  if (Option.isNone(registration)) return Option.none<EnvironmentId>();
  return Option.some(yield* saveTailnetRegistration(registration.value, joinsRoutes));
});

const addDiscoveredTailnetMachines = Effect.fn(
  "clientRuntime.connection.onboarding.addDiscoveredTailnetMachines",
)(function* (machines: ReadonlyArray<TailnetPeerEnvironment>, unsaveable: Set<EnvironmentId>) {
  const presentation = yield* ClientCapabilities.ClientPresentation;
  if (!supportsTailnetSignIn(presentation.metadata)) return { added: [], conflicts: [] };
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  const { add, conflicts } = machinesToAdd({
    machines,
    entries: yield* SubscriptionRef.get(registry.entries),
    dismissed: yield* SubscriptionRef.get(registry.dismissedEnvironmentIds),
  });
  const added = yield* Effect.forEach(
    add.filter((machine) => !unsaveable.has(machine.environmentId)),
    (machine) =>
      prepareTailnetRegistration({
        httpBaseUrl: `http://${machine.tailnetIpv4}:${TAILNET_SIGN_IN_PORT}/`,
        expectedEnvironmentId: machine.environmentId,
        timeoutMs: DISCOVERY_PROBE_TIMEOUT_MS,
      }).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.succeed([]),
            onSome: (registration) =>
              saveTailnetRegistration(registration, false).pipe(
                // Every try signs in again and leaves a session behind on the host.
                Effect.tapError(() => Effect.sync(() => unsaveable.add(machine.environmentId))),
                Effect.as([
                  { environmentId: machine.environmentId, label: registration.target.label },
                ]),
              ),
          }),
        ),
        Effect.catch((error) =>
          Effect.logInfo("Could not add a machine found on the tailnet.", {
            environmentId: machine.environmentId,
            error,
          }).pipe(Effect.as([])),
        ),
      ),
    { concurrency: DISCOVERY_CONCURRENCY },
  );
  return {
    added: added.flat(),
    conflicts: conflicts.map(({ machine, label }) => ({ label, address: machine.tailnetIpv4 })),
  } satisfies TailnetDiscoveryResult;
});

export const prepareBearerConnectionUpdate = Effect.fn(
  "clientRuntime.connection.onboarding.prepareBearerConnectionUpdate",
)(function* (options: {
  readonly input: BearerConnectionUpdateInput;
  readonly entry: Option.Option<ConnectionCatalogEntry>;
  readonly credential: Option.Option<ConnectionCredential>;
}) {
  const entry = Option.getOrNull(options.entry);
  const saved = entry === null ? null : Option.getOrNull(entry.profile);
  if (entry === null || entry.target._tag !== "BearerConnectionTarget" || !isBearerProfile(saved)) {
    return yield* new ConnectionBlockedError({
      reason: "configuration",
      ...translatableDetail(msg("Only saved bearer environments can be edited.")),
    });
  }

  const credential = Option.getOrUndefined(options.credential);
  if (credential === undefined) {
    return yield* new ConnectionBlockedError({
      reason: "authentication",
      ...translatableDetail(msg("The saved bearer credential is unavailable.")),
    });
  }

  // The server names itself, so a new address keeps the saved name.
  const label = entry.target.label;
  const httpBaseUrl = yield* Effect.try({
    try: () => normalizeHttpBaseUrl(options.input.httpBaseUrl),
    catch: (cause) =>
      new ConnectionBlockedError({
        reason: "configuration",
        ...(cause instanceof Error
          ? detailFromError(cause)
          : translatableDetail(msg("The environment URL is invalid."))),
      }),
  });
  const connectionId = entry.target.connectionId;
  const target = new BearerConnectionTarget({
    environmentId: options.input.environmentId,
    label,
    connectionId,
  });
  if (!isTailnetCredential(credential)) {
    return new BearerConnectionRegistration({
      target,
      profile: new BearerConnectionProfile({
        connectionId,
        environmentId: options.input.environmentId,
        label,
        httpBaseUrl,
        wsBaseUrl: deriveWsBaseUrl(httpBaseUrl),
        ...(saved.pairedOver === undefined ? {} : { pairedOver: saved.pairedOver }),
      }),
      credential,
    });
  }
  const moved = !sameAddress(httpBaseUrl, saved.httpBaseUrl);
  // A Tailscale session works only at the address it signed in at.
  if (moved && !sameAddress(httpBaseUrl, credential.signInBaseUrl)) {
    return yield* new ConnectionBlockedError({
      reason: "configuration",
      ...translatableDetail(
        msg("A Tailscale machine's address must be its Tailscale name or 100.x address."),
      ),
    });
  }
  return new TailnetConnectionRegistration({
    target,
    profile: new BearerConnectionProfile({
      connectionId,
      environmentId: options.input.environmentId,
      label,
      // The saved form keeps an explicit `:80`, which a bare Tailscale address would read as 3774.
      httpBaseUrl: moved ? credential.signInBaseUrl : saved.httpBaseUrl,
      wsBaseUrl: moved ? deriveWsBaseUrl(httpBaseUrl) : saved.wsBaseUrl,
      ...(moved
        ? { authorization: "tailnet" as const, network: "tailscale" as const }
        : {
            ...(saved.authorization === undefined ? {} : { authorization: saved.authorization }),
            ...(saved.network === undefined ? {} : { network: saved.network }),
          }),
      ...(saved.pairedOver === undefined ? {} : { pairedOver: saved.pairedOver }),
    }),
    credential,
  });
});

const provisionSshRegistration = Effect.fn(
  "clientRuntime.connection.onboarding.prepareSshRegistration",
)(function* (input: SshConnectionInput) {
  const gateway = yield* ClientCapabilities.SshEnvironmentGateway;
  const provisioned = yield* gateway.provision(input.target, input.expectedEnvironmentId);
  const connectionId = `ssh:${provisioned.environmentId}:${sshTargetKey(provisioned.bootstrap.target)}`;
  const label = input.label?.trim() || provisioned.label || provisioned.bootstrap.target.alias;

  const registration = new SshConnectionRegistration({
    target: new SshConnectionTarget({
      environmentId: provisioned.environmentId,
      label,
      connectionId,
    }),
    profile: new SshConnectionProfile({
      connectionId,
      environmentId: provisioned.environmentId,
      label,
      target: provisioned.bootstrap.target,
    }),
    credential: new BearerConnectionCredential({ token: provisioned.bearerToken }),
  });
  return {
    registration,
    finishTunnelClaim: provisioned.finishTunnelClaim,
    sshTunnelClaim: provisioned.bootstrap.tunnelClaim,
  };
});

const registerSshConnection = Effect.fn(
  "clientRuntime.connection.onboarding.registerSshConnection",
)(function* (input: SshConnectionInput) {
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  return yield* Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const { registration, finishTunnelClaim, sshTunnelClaim } = yield* restore(
        provisionSshRegistration(input),
      );
      const { environmentId, label } = registration.target;
      // Once the write starts, its outcome must decide whether the tunnel is retained.
      const registered = yield* Effect.gen(function* () {
        if (
          input.expectedEnvironmentId !== undefined &&
          environmentId !== input.expectedEnvironmentId
        ) {
          return yield* differentMachineError(label);
        }
        return yield* registry.register(registration, {
          knownAddressOnly: input.expectedEnvironmentId === undefined,
          ...(sshTunnelClaim === undefined ? {} : { sshTunnelClaim }),
        });
      }).pipe(
        Effect.onExit(
          (exit) => finishTunnelClaim?.(Exit.isSuccess(exit) && exit.value) ?? Effect.void,
        ),
      );
      if (registered) {
        yield* registry.setCompatibility(environmentId, null);
        yield* registry
          .setEnabled(environmentId, true)
          .pipe(Effect.catchTags({ EnvironmentNotRegisteredError: () => Effect.void }));
      }
      return environmentId;
    }),
  );
});

/** @public */
export const make = Effect.gen(function* () {
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  const presentation = yield* ClientCapabilities.ClientPresentation;
  const httpClient = yield* HttpClient.HttpClient;
  const ssh = yield* ClientCapabilities.SshEnvironmentGateway;
  const credentials = yield* ConnectionCredentialStore.ConnectionCredentialStore;
  const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
  // Found machines that signed in but could not be saved, skipped until the app restarts.
  const unsaveable = new Set<EnvironmentId>();
  const withTailnetServices = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(EnvironmentRegistry.EnvironmentRegistry, registry),
      Effect.provideService(ClientCapabilities.ClientPresentation, presentation),
      Effect.provideService(HttpClient.HttpClient, httpClient),
      Effect.provideService(RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization, remote),
    );

  // Provisioning retains the delegated onboarding operation spans.
  return ConnectionOnboarding.of({
    registerTailnet: Effect.fnUntraced(function* (input) {
      return yield* withTailnetServices(registerTailnetConnection(input));
    }),
    addDiscoveredTailnetMachines: Effect.fnUntraced(function* (machines) {
      return yield* withTailnetServices(addDiscoveredTailnetMachines(machines, unsaveable));
    }),
    registerPairing: Effect.fnUntraced(
      function* (input) {
        return yield* registerPairingConnection(input);
      },
      Effect.provideService(EnvironmentRegistry.EnvironmentRegistry, registry),
      Effect.provideService(ClientCapabilities.ClientPresentation, presentation),
      Effect.provideService(HttpClient.HttpClient, httpClient),
    ),
    pairDirectly: Effect.fnUntraced(
      function* (input) {
        return yield* pairDirectlyConnection(input);
      },
      Effect.provideService(EnvironmentRegistry.EnvironmentRegistry, registry),
      Effect.provideService(ClientCapabilities.ClientPresentation, presentation),
      Effect.provideService(HttpClient.HttpClient, httpClient),
    ),
    registerSsh: Effect.fnUntraced(
      function* (input) {
        return yield* registerSshConnection(input);
      },
      Effect.provideService(EnvironmentRegistry.EnvironmentRegistry, registry),
      Effect.provideService(ClientCapabilities.SshEnvironmentGateway, ssh),
    ),
    pairAgain: Effect.fnUntraced(
      function* (input) {
        return yield* pairAgainConnection(input);
      },
      Effect.provideService(EnvironmentRegistry.EnvironmentRegistry, registry),
      Effect.provideService(ConnectionCredentialStore.ConnectionCredentialStore, credentials),
      Effect.provideService(ClientCapabilities.ClientPresentation, presentation),
      Effect.provideService(HttpClient.HttpClient, httpClient),
    ),
    updateBearer: Effect.fnUntraced(
      function* (input) {
        return yield* withTailnetServices(updateBearerConnection(input));
      },
      Effect.provideService(ConnectionCredentialStore.ConnectionCredentialStore, credentials),
    ),
    reaches: Effect.fnUntraced(
      function* (input) {
        return yield* reachesEnvironment(input);
      },
      Effect.provideService(HttpClient.HttpClient, httpClient),
    ),
  });
});

export const layer = Layer.effect(ConnectionOnboarding, make);
