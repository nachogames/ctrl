import { msg } from "gt-i18n";
import { translatableDetail } from "../errors/translatable.ts";
import type { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import { withRelayClientTracing } from "@t3tools/shared/relayTracing";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";

import {
  appendClientAnalyticsParams,
  currentClientAnalyticsParams,
  rpcSocketUrl,
} from "../authorization/remote.ts";
import * as RemoteEnvironmentAuthorization from "../authorization/service.ts";
import * as ClientCapabilities from "../platform/capabilities.ts";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  type ConnectionCatalogEntry,
  SshConnectionProfile,
  TailnetConnectionCredential,
} from "./catalog.ts";
import * as ConnectionCredentialStore from "./credentialStore.ts";
import {
  credentialMissingError,
  environmentMismatchError,
  mapRemoteEnvironmentError,
  profileMissingError,
} from "./errors.ts";
import {
  PullRequestRoutingPermissions,
  pullRequestRoutingConnectionKey,
} from "./pullRequestRoutingPermissions.ts";
import type {
  BearerConnectionTarget,
  ConnectionTarget,
  PreparedConnection,
  PrimaryConnectionTarget,
  RelayConnectionTarget,
  SshConnectionTarget,
} from "./model.ts";
import { ConnectionBlockedError, type ConnectionAttemptError } from "./model.ts";
import * as ConnectionProfileStore from "./profileStore.ts";
import {
  appendOrchestrationProtocol,
  orchestrationProtocolCompatibilityError,
} from "./compatibility.ts";
import { connectionRouteKind, credentialConnectionId } from "./routes.ts";
import { supportsTailnetSignIn } from "./tailnet.ts";
import { fetchRemoteEnvironmentDescriptor } from "../environment/descriptor.ts";

export class ConnectionResolver extends Context.Service<
  ConnectionResolver,
  {
    readonly prepare: (
      entry: ConnectionCatalogEntry,
    ) => Effect.Effect<PreparedSocket, ConnectionAttemptError>;
    /**
     * Authorizes a socket without the orchestration protocol gate, for hosts
     * too old to connect normally. Only update RPCs may run over it.
     */
    readonly prepareForUpdate: (entry: ConnectionCatalogEntry) => Effect.Effect<
      {
        readonly prepared: PreparedConnection;
        readonly descriptor: ExecutionEnvironmentDescriptor;
      },
      ConnectionAttemptError
    >;
  }
>()("@t3tools/client-runtime/connection/resolver/ConnectionResolver") {}

type HeadersOrTicketOr<A> = A | RemoteEnvironmentAuthorization.HeadersOrTicket<A>;
export type PreparedSocket = HeadersOrTicketOr<PreparedConnection>;

/** Prepares a socket the host is known to accept: its ticket request asks about the credential. */
export const withTicket = (socket: PreparedSocket) =>
  "withTicket" in socket ? socket.withTicket : Effect.succeed(socket);

const isBearerProfile = Schema.is(BearerConnectionProfile);
const isSshProfile = Schema.is(SshConnectionProfile);
const isBearerCredential = Schema.is(BearerConnectionCredential);
const isTailnetCredential = Schema.is(TailnetConnectionCredential);

const makePrimaryBroker = Effect.fn("clientRuntime.connection.broker.makePrimary")(function* () {
  const auth = yield* ClientCapabilities.PrimaryEnvironmentAuth;
  const presentation = yield* ClientCapabilities.ClientPresentation;
  const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;

  return Effect.fn("clientRuntime.connection.broker.primary")(function* (
    target: PrimaryConnectionTarget,
  ) {
    const bearerToken = yield* auth.bearerToken;
    if (Option.isNone(bearerToken)) {
      const url = rpcSocketUrl(target.wsBaseUrl);
      yield* appendClientAnalyticsParams(url, presentation.metadata, "direct");
      return {
        environmentId: target.environmentId,
        label: target.label,
        httpBaseUrl: target.httpBaseUrl,
        socketUrl: url.toString(),
        httpAuthorization: null,
        target,
      } satisfies PreparedConnection;
    }

    const authorized = yield* remote.authorizeBearer({
      expectedEnvironmentId: target.environmentId,
      httpBaseUrl: target.httpBaseUrl,
      wsBaseUrl: target.wsBaseUrl,
      bearerToken: bearerToken.value,
      connectionMethod: "direct",
    });
    return {
      ...authorized,
      target,
    } satisfies PreparedConnection;
  });
});

const makeBearerBroker = Effect.fn("clientRuntime.connection.broker.makeBearer")(function* () {
  const credentials = yield* ConnectionCredentialStore.ConnectionCredentialStore;
  const profiles = yield* ConnectionProfileStore.ConnectionProfileStore;
  const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
  const presentation = yield* ClientCapabilities.ClientPresentation;
  const httpClient = yield* HttpClient.HttpClient;

  // An upgrade saves its profile before it connects, so a connect that fails
  // after it leaves the caller holding the old profile.
  const savedTailnetProfile = Effect.fnUntraced(function* (profile: BearerConnectionProfile) {
    if (profile.authorization !== undefined) return profile;
    const stored = Option.getOrNull(yield* profiles.get(profile.connectionId));
    return stored !== null &&
      isBearerProfile(stored) &&
      stored.authorization === "tailnet" &&
      stored.httpBaseUrl === profile.httpBaseUrl
      ? stored
      : profile;
  });

  /**
   * A paired tailnet route whose session ended switches to Tailscale sign-in.
   * A Serve pairing switches at its host-reported direct route, where renewal
   * stays pinned. The registry picks up the profile after the next connect.
   */
  const upgradeToTailnet = Effect.fn("clientRuntime.connection.broker.upgradeToTailnet")(function* (
    target: BearerConnectionTarget,
    profile: BearerConnectionProfile,
    ended: ConnectionAttemptError,
  ) {
    // A bare 100.x route reads as "vpn" until the host reports it as Tailscale.
    const kind = connectionRouteKind({ target, profile: Option.some(profile) });
    const tailnetRoute =
      profile.learned === true
        ? profile.network === "tailscale"
        : kind === "tailnet" || kind === "vpn";
    const canUpgrade =
      ended._tag === "ConnectionBlockedError" &&
      ended.reason === "authentication" &&
      tailnetRoute &&
      profile.httpBaseUrl.startsWith("http:") &&
      supportsTailnetSignIn(presentation.metadata);
    if (!canUpgrade) return yield* ended;
    const descriptor = yield* fetchRemoteEnvironmentDescriptor({
      httpBaseUrl: profile.httpBaseUrl,
    }).pipe(
      Effect.mapError(mapRemoteEnvironmentError),
      Effect.provideService(HttpClient.HttpClient, httpClient),
    );
    if (
      descriptor.environmentId !== target.environmentId ||
      descriptor.capabilities.tailnetSignIn !== true
    ) {
      return yield* ended;
    }
    const credentialId = credentialConnectionId(target.connectionId);
    const session = yield* remote.signInTailnet({ httpBaseUrl: profile.httpBaseUrl });
    // Profile first: a Tailscale session under the old profile is refused on
    // every connect, while the old token under the new one signs in again.
    yield* profiles.put(
      new BearerConnectionProfile({
        connectionId: profile.connectionId,
        environmentId: profile.environmentId,
        label: profile.label,
        httpBaseUrl: profile.httpBaseUrl,
        wsBaseUrl: profile.wsBaseUrl,
        ...(profile.learned === undefined ? {} : { learned: profile.learned }),
        authorization: "tailnet",
        network: "tailscale",
      }),
    );
    yield* credentials.put(credentialId, session);
    return yield* remote.authorizeTailnet({
      expectedEnvironmentId: target.environmentId,
      credentialId,
      endpoint: { httpBaseUrl: profile.httpBaseUrl, wsBaseUrl: profile.wsBaseUrl },
    });
  });

  return Effect.fn("clientRuntime.connection.broker.bearer")(function* (
    entry: ConnectionCatalogEntry & { readonly target: BearerConnectionTarget },
  ) {
    const target = entry.target;
    const profile = yield* Effect.fromOption(entry.profile, () =>
      profileMissingError(target.connectionId),
    );
    if (!isBearerProfile(profile)) {
      return yield* new ConnectionBlockedError({
        reason: "configuration",
        ...translatableDetail(
          msg`Connection profile ${{ connectionId: target.connectionId }} is not a bearer connection.`,
        ),
      });
    }
    if (profile.environmentId !== target.environmentId) {
      return yield* environmentMismatchError({
        expected: target.environmentId,
        actual: profile.environmentId,
      });
    }
    if (profile.authorization === "t3-connect") {
      const authorized = yield* remote.authorizeDpop({
        expectedEnvironmentId: target.environmentId,
        directEndpoint: { httpBaseUrl: profile.httpBaseUrl, wsBaseUrl: profile.wsBaseUrl },
      });
      return authorized;
    }
    const credentialId = credentialConnectionId(target.connectionId);
    const credential = yield* credentials.get(credentialId).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(credentialMissingError(target.connectionId)),
          onSome: Effect.succeed,
        }),
      ),
    );
    if (isTailnetCredential(credential)) {
      const tailnetProfile = yield* savedTailnetProfile(profile);
      // A Tailscale session goes only to the host's tailnet and Serve routes.
      if (connectionRouteKind({ target, profile: Option.some(tailnetProfile) }) !== "tailnet") {
        return yield* new ConnectionBlockedError({
          reason: "configuration",
          ...translatableDetail(msg("A Tailscale sign-in is only used on Tailscale addresses.")),
          hop: "device",
        });
      }
      return yield* remote.authorizeTailnet({
        expectedEnvironmentId: target.environmentId,
        credentialId,
        endpoint: { httpBaseUrl: tailnetProfile.httpBaseUrl, wsBaseUrl: tailnetProfile.wsBaseUrl },
      });
    }
    const upgrade = (ended: ConnectionAttemptError) => upgradeToTailnet(target, profile, ended);
    const authorized = yield* (
      credential._tag === "DpopConnectionCredential"
        ? remote.authorizeDirectDpop({
            expectedEnvironmentId: target.environmentId,
            connectionId: credentialId,
            httpBaseUrl: profile.httpBaseUrl,
            wsBaseUrl: profile.wsBaseUrl,
          })
        : remote.authorizeBearer({
            expectedEnvironmentId: target.environmentId,
            httpBaseUrl: profile.httpBaseUrl,
            wsBaseUrl: profile.wsBaseUrl,
            bearerToken: credential.token,
            connectionMethod: "direct",
          })
    ).pipe(Effect.catch(upgrade));
    // A DPoP socket can still be refused when it opens, so both ways to open it can upgrade too.
    return "withTicket" in authorized
      ? {
          withHeaders: authorized.withHeaders.pipe(Effect.catch(upgrade)),
          withTicket: authorized.withTicket.pipe(Effect.catch(upgrade)),
        }
      : authorized;
  });
});

const makeRelayBroker = Effect.fn("clientRuntime.connection.broker.makeRelay")(function* () {
  const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;

  return Effect.fnUntraced(
    function* (target: RelayConnectionTarget) {
      return yield* remote.authorizeDpop({ expectedEnvironmentId: target.environmentId });
    },
    Effect.withSpan("clientRuntime.connection.broker.relay"),
    withRelayClientTracing,
  );
});

const makeSshBroker = Effect.fn("clientRuntime.connection.broker.makeSsh")(function* () {
  const profiles = yield* ConnectionProfileStore.ConnectionProfileStore;
  const credentials = yield* ConnectionCredentialStore.ConnectionCredentialStore;
  const ssh = yield* ClientCapabilities.SshEnvironmentGateway;
  const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;

  return Effect.fn("clientRuntime.connection.broker.ssh")(function* (
    entry: ConnectionCatalogEntry & { readonly target: SshConnectionTarget },
  ) {
    const target = entry.target;
    const profile = yield* Effect.fromOption(entry.profile, () =>
      profileMissingError(target.connectionId),
    );
    if (!isSshProfile(profile)) {
      return yield* new ConnectionBlockedError({
        reason: "configuration",
        ...translatableDetail(
          msg`Connection profile ${{ connectionId: target.connectionId }} is not an SSH connection.`,
        ),
      });
    }
    if (profile.environmentId !== target.environmentId) {
      return yield* environmentMismatchError({
        expected: target.environmentId,
        actual: profile.environmentId,
      });
    }
    // Each pairing adds a session on the host, so connects reuse the saved token.
    const saved = Option.getOrUndefined(yield* credentials.get(target.connectionId));
    const savedToken = saved !== undefined && isBearerCredential(saved) ? saved.token : undefined;
    const prepared = yield* ssh.prepare({
      connectionId: target.connectionId,
      expectedEnvironmentId: target.environmentId,
      target: profile.target,
      ...(savedToken === undefined ? {} : { bearerToken: savedToken }),
    });
    if (prepared.bearerToken !== savedToken) {
      yield* credentials.put(
        target.connectionId,
        new BearerConnectionCredential({ token: prepared.bearerToken }),
      );
    }
    const preparedProfile = new SshConnectionProfile({
      connectionId: profile.connectionId,
      environmentId: profile.environmentId,
      label: profile.label,
      target: prepared.bootstrap.target,
    });
    if (
      pullRequestRoutingConnectionKey(entry) !==
      pullRequestRoutingConnectionKey({ ...entry, profile: Option.some(preparedProfile) })
    ) {
      const permissions = yield* PullRequestRoutingPermissions;
      yield* permissions.forget(target.environmentId);
    }
    yield* profiles.put(preparedProfile);
    const authorized = yield* remote.authorizeBearer({
      expectedEnvironmentId: target.environmentId,
      httpBaseUrl: prepared.bootstrap.httpBaseUrl,
      wsBaseUrl: prepared.bootstrap.wsBaseUrl,
      bearerToken: prepared.bearerToken,
      connectionMethod: "ssh",
    });
    return {
      ...authorized,
      target,
    } satisfies PreparedConnection;
  });
});

/** @public */
export const make = Effect.gen(function* () {
  const primary = yield* makePrimaryBroker();
  const bearer = yield* makeBearerBroker();
  const relay = yield* makeRelayBroker();
  const ssh = yield* makeSshBroker();
  const httpClient = yield* HttpClient.HttpClient;

  const authorize = Effect.fn("clientRuntime.connection.broker.authorize")(function* (
    entry: ConnectionCatalogEntry,
  ): Effect.fn.Return<
    HeadersOrTicketOr<Omit<PreparedConnection, "target">>,
    ConnectionAttemptError
  > {
    const target: ConnectionTarget = entry.target;
    yield* Effect.annotateCurrentSpan({
      "connection.environment.id": target.environmentId,
      "connection.target.kind": target._tag,
    });
    return yield* (() => {
      switch (target._tag) {
        case "PrimaryConnectionTarget":
          return primary(target);
        case "BearerConnectionTarget":
          return bearer({ ...entry, target });
        case "RelayConnectionTarget":
          return relay(target);
        case "SshConnectionTarget":
          return ssh({ ...entry, target });
      }
    })();
  });

  const complete = Effect.fnUntraced(function* (
    target: ConnectionTarget,
    authorized: Omit<PreparedConnection, "target">,
  ) {
    const { descriptor: authorizedDescriptor, ...prepared } = authorized;
    const descriptor =
      authorizedDescriptor ??
      (yield* fetchRemoteEnvironmentDescriptor({
        httpBaseUrl: prepared.httpBaseUrl,
      }).pipe(
        Effect.mapError(mapRemoteEnvironmentError),
        Effect.provideService(HttpClient.HttpClient, httpClient),
      ));
    if (descriptor.environmentId !== target.environmentId) {
      return yield* environmentMismatchError({
        expected: target.environmentId,
        actual: descriptor.environmentId,
      });
    }
    // The descriptor fetch takes time, and the user can turn telemetry off during it.
    const socketUrl = yield* currentClientAnalyticsParams(prepared.socketUrl);
    return { prepared: { ...prepared, target, socketUrl }, descriptor };
  });

  const completeForOrchestration = Effect.fnUntraced(function* (
    target: ConnectionTarget,
    authorized: Omit<PreparedConnection, "target">,
  ) {
    const { prepared, descriptor } = yield* complete(target, authorized);
    const compatibilityError = orchestrationProtocolCompatibilityError(descriptor);
    if (compatibilityError !== null) {
      return yield* compatibilityError;
    }
    return {
      ...prepared,
      descriptor,
      socketUrl: appendOrchestrationProtocol(prepared.socketUrl),
    };
  });

  const prepare = Effect.fn("clientRuntime.connection.broker.prepare")(function* (
    entry: ConnectionCatalogEntry,
  ) {
    const authorized = yield* authorize(entry);
    const finish = (socket: Omit<PreparedConnection, "target">) =>
      completeForOrchestration(entry.target, socket);
    return "withTicket" in authorized
      ? {
          withHeaders: Effect.flatMap(authorized.withHeaders, finish),
          withTicket: Effect.flatMap(authorized.withTicket, finish),
        }
      : yield* finish(authorized);
  });

  return ConnectionResolver.of({
    prepare,
    // The updater opens one socket and has no second attempt for a refused upgrade.
    prepareForUpdate: Effect.fnUntraced(function* (entry) {
      const authorized = yield* authorize(entry);
      return yield* complete(
        entry.target,
        "withTicket" in authorized ? yield* authorized.withTicket : authorized,
      );
    }),
  });
});

export const layer = Layer.effect(ConnectionResolver, make);
