import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { mSource, msg } from "gt-react";

import {
  isTailscaleHttpsEndpoint,
  resolveAdvertisedEndpointPairingUrl,
  resolveCurrentOriginPairingUrl,
  resolveDirectPairingUrl,
  resolveHostedPairingUrl,
  selectPairingEndpoint,
} from "@t3tools/client-runtime/environment-access";
import { getPairingTokenFromUrl } from "@t3tools/shared/remote";
import { configuredHostedAppUrl, readHostedPairingRequest } from "../../hostedPairing";
import type { MessageResolver } from "../../i18n/messages";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import type { AuthClientMetadata, ServerAuthPolicy } from "@t3tools/contracts/auth";
import type {
  DesktopBridge,
  DesktopServerExposureState,
  DesktopSshEnvironmentTarget,
  DesktopUpdateState,
  DesktopWslState,
} from "@t3tools/contracts/ipc";
import type { AdvertisedEndpoint } from "@t3tools/contracts/remoteAccess";
import type { ServerDirectEndpoint } from "@t3tools/contracts/server";
import {
  getDesktopUpdateDownloadedVersion,
  resolveDesktopUpdateButtonAction,
} from "../desktopUpdate.logic";

// Ctrl's own code imports this from here; the helper itself lives in client-runtime now.
export { isTailscaleHttpsEndpoint };

type WslEnableBridge = Pick<DesktopBridge, "setWslBackendEnabled" | "setWslDistro" | "setWslOnly">;

/**
 * The switch shows the saved Serve setting, so unreachable Serve can still be turned off; Serve
 * that answers is working however it was set up. Detection is skipped while Network access and
 * Serve are off (macOS prompts), so a missing endpoint still offers the switch.
 */
export function resolveTailscaleHttpsRow(
  input: {
    readonly state: Pick<DesktopServerExposureState, "mode" | "tailscaleServeEnabled"> | null;
    readonly endpoints: ReadonlyArray<AdvertisedEndpoint>;
  },
  resolve: MessageResolver = mSource,
): {
  readonly description: string;
  readonly status: string | null;
  readonly switchChecked: boolean | null;
  readonly working: boolean;
} {
  const { state, endpoints } = input;
  const endpoint = endpoints.find(isTailscaleHttpsEndpoint) ?? null;
  const working = endpoint?.status === "available";
  const missingDescription = endpoints.some((candidate) => candidate.id.startsWith("tailscale-ip:"))
    ? resolve(
        msg(
          "Tailscale is running, but its MagicDNS name could not be read. Make sure the tailscale command is installed and MagicDNS is on.",
        ),
      )
    : resolve(msg("Start Tailscale to set up HTTPS access through MagicDNS."));
  if (state?.tailscaleServeEnabled) {
    return {
      description: endpoint?.httpBaseUrl ?? missingDescription,
      status:
        endpoint !== null && !working
          ? resolve(msg("This URL does not reach this backend yet, so pairing links leave it out."))
          : null,
      switchChecked: true,
      working,
    };
  }
  if (working) {
    return { description: endpoint.httpBaseUrl, status: null, switchChecked: false, working };
  }
  if (endpoint !== null || (state !== null && state.mode !== "network-accessible")) {
    return {
      description: resolve(
        msg("Off. Turn it on to reach this machine from your other devices on Tailscale."),
      ),
      status: null,
      switchChecked: false,
      working,
    };
  }
  return { description: missingDescription, status: null, switchChecked: null, working };
}

/** Desktop skips Tailscale probing until network/Serve is enabled to avoid macOS prompts; a missing
 * endpoint then means unchecked, not unavailable. */
export function isTailscaleDetectionSkipped(
  state: Pick<DesktopServerExposureState, "mode" | "tailscaleServeEnabled"> | null,
): boolean {
  return state !== null && state.mode !== "network-accessible" && !state.tailscaleServeEnabled;
}

export function resolveTailscaleServeBaseUrl(
  endpoint: Pick<AdvertisedEndpoint, "httpBaseUrl"> | null,
  port: number,
  isPortValid: boolean,
): string | null {
  if (!endpoint) return null;
  if (!isPortValid) return endpoint.httpBaseUrl;
  try {
    const url = new URL(endpoint.httpBaseUrl);
    url.port = String(port);
    return url.toString().replace(/\/$/u, "");
  } catch {
    return endpoint.httpBaseUrl;
  }
}

export function isWslSettingsRowVisible(input: {
  readonly state: DesktopWslState | null;
  readonly error: string | null;
}): boolean {
  const { state, error } = input;
  return state ? state.available || state.enabled || state.wslOnly : error !== null;
}

/**
 * Once client/server versions match, this passive Version label follows the sidebar update action,
 * including retryable failures. Rechecks retain downloaded-update labels; `state` is null outside desktop.
 */
export function resolveLocalVersionStatusLabel(
  state: DesktopUpdateState | null,
  resolve: MessageResolver = mSource,
): string {
  if (!state) return resolve(msg("Up to date"));
  if (state.status === "downloading") {
    return state.availableVersion
      ? resolve(msg`Downloading update ${{ version: state.availableVersion }}`)
      : resolve(msg("Downloading update"));
  }
  const action = resolveDesktopUpdateButtonAction(state);
  if (
    action === "install" ||
    state.status === "downloaded" ||
    (state.status === "checking" && state.downloadedVersion !== null)
  ) {
    const version = getDesktopUpdateDownloadedVersion(state);
    return version
      ? resolve(msg`Update ${{ version }} downloaded`)
      : resolve(msg("Update downloaded"));
  }
  if (action === "download" || state.status === "manual") {
    return state.availableVersion
      ? resolve(msg`Update ${{ version: state.availableVersion }} available`)
      : resolve(msg("Update available"));
  }
  if (state.status === "error") {
    return state.errorContext === "check"
      ? resolve(msg("Could not check for updates"))
      : resolve(msg("Update failed"));
  }
  return resolve(msg("Up to date"));
}

export async function applyWslEnableSelection(input: {
  readonly bridge: WslEnableBridge;
  readonly mode: "both" | "wsl-only";
  readonly nextDistro: string | null;
  readonly persistedDistro: string | null;
}): Promise<DesktopWslState> {
  const { bridge, mode, nextDistro, persistedDistro } = input;

  // Stage preferences before enabling; only the final call should relaunch WSL with the complete selection.
  await bridge.setWslOnly(mode === "wsl-only");
  if (persistedDistro !== nextDistro) {
    await bridge.setWslDistro(nextDistro);
  }
  return await bridge.setWslBackendEnabled(true);
}

const SIGN_OUT_NOTICE_MS = 7 * 24 * 60 * 60 * 1000;
const signOutDayFormatter = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const signOutTimeFormatter = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });

/**
 * "Signs out Nov 18" for a device within a week of being signed out for going unused. A
 * connected device renews while it stays connected, so it gets none.
 */
export function clientSignOutNotice(
  session: {
    readonly subject: string;
    readonly method: string;
    readonly expiresAt: string;
    readonly connected: boolean;
    readonly current: boolean;
  },
  nowMs: number,
  resolve: MessageResolver = mSource,
): string | null {
  // Only link-paired devices lapse for going unused; others renew their own short tokens.
  const renewable =
    session.subject === "one-time-token" &&
    (session.method === "bearer-access-token" ||
      session.method === "dpop-access-token" ||
      session.method === "browser-session-cookie");
  if (!renewable || session.connected || session.current) return null;
  const expiresAtMs = new Date(session.expiresAt).getTime();
  if (Number.isNaN(expiresAtMs) || expiresAtMs - nowMs > SIGN_OUT_NOTICE_MS) return null;
  const expires = new Date(expiresAtMs);
  return expiresAtMs - nowMs < 24 * 60 * 60 * 1000
    ? resolve(msg`Signs out at ${{ time: signOutTimeFormatter.format(expires) }}`)
    : resolve(msg`Signs out ${{ day: signOutDayFormatter.format(expires) }}`);
}

export function formatAccessTimestamp(value: string, timestampFormat: TimestampFormat): string {
  return formatDateTimeTimestamp(value, timestampFormat) || value;
}

function decodeSshUriUsername(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function parseManualDesktopSshTarget(
  input: {
    readonly host: string;
    readonly username: string;
    readonly port: string;
  },
  resolve: MessageResolver = mSource,
): DesktopSshEnvironmentTarget {
  const rawHost = input.host.trim();
  if (rawHost.length === 0) {
    throw new Error(resolve(msg("SSH host or alias is required.")));
  }

  // `ssh` also accepts its URI form, ssh://[user@]host[:port][/], with a percent-encoded user.
  const sshUri = /^ssh:\/\/(.*?)\/?$/iu.exec(rawHost);
  let hostname = sshUri ? sshUri[1]! : rawHost;
  let username = input.username.trim() || null;
  let port: number | null = null;

  const atIndex = hostname.lastIndexOf("@");
  if (atIndex > 0) {
    const inlineUsername = hostname.slice(0, atIndex).trim();
    hostname = hostname.slice(atIndex + 1).trim();
    if (!username && inlineUsername.length > 0) {
      username = sshUri ? decodeSshUriUsername(inlineUsername) : inlineUsername;
    }
  }

  const bracketedHostMatch = /^\[([^\]]+)\](?::(\d+))?$/u.exec(hostname);
  if (bracketedHostMatch) {
    hostname = bracketedHostMatch[1]!.trim();
    if (bracketedHostMatch[2]) {
      port = Number.parseInt(bracketedHostMatch[2], 10);
    }
  } else {
    const colonSegments = hostname.split(":");
    if (colonSegments.length === 2 && /^\d+$/u.test(colonSegments[1] ?? "")) {
      hostname = colonSegments[0]!.trim();
      port = Number.parseInt(colonSegments[1]!, 10);
    }
  }

  const rawPort = input.port.trim();
  if (rawPort.length > 0) {
    port = /^\d+$/u.test(rawPort) ? Number.parseInt(rawPort, 10) : Number.NaN;
  }

  if (hostname.length === 0) {
    throw new Error(resolve(msg("SSH host or alias is required.")));
  }

  if (port !== null && (!Number.isInteger(port) || port <= 0 || port > 65_535)) {
    throw new Error(resolve(msg("SSH port must be between 1 and 65535.")));
  }

  return {
    alias: hostname,
    hostname,
    username,
    port,
  };
}

export function parsePairingUrlFields(
  input: string,
): { readonly host: string; readonly pairingCode: string } | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  try {
    const urlLikeInput =
      /^[a-zA-Z][a-zA-Z\d+.-]*:\/\//u.test(trimmed) || trimmed.startsWith("//")
        ? trimmed
        : `https://${trimmed}`;
    const url = new URL(urlLikeInput, window.location.origin);
    const hostedPairingRequest = readHostedPairingRequest(url);
    if (hostedPairingRequest) {
      return {
        host: hostedPairingRequest.host,
        pairingCode: hostedPairingRequest.token,
      };
    }

    const pairingCode = getPairingTokenFromUrl(url);
    if (!pairingCode) return null;
    return {
      host: url.origin,
      pairingCode,
    };
  } catch {
    return null;
  }
}

export function parseRemotePairingFields(
  input: {
    readonly host: string;
    readonly pairingCode: string;
  },
  resolve: MessageResolver = mSource,
): {
  readonly host: string;
  readonly pairingCode: string;
} {
  const parsedPairingUrl = parsePairingUrlFields(input.host);
  if (parsedPairingUrl) return parsedPairingUrl;

  const host = input.host.trim();
  const pairingCode = input.pairingCode.trim();
  if (!host) {
    throw new Error(resolve(msg("Enter a backend host.")));
  }
  if (!pairingCode) {
    throw new Error(resolve(msg("Enter a pairing code.")));
  }
  return { host, pairingCode };
}

export function formatDesktopSshConnectionError(
  error: unknown,
  resolve: MessageResolver = mSource,
): string {
  const fallback = resolve(msg("Failed to connect SSH host."));
  const rawMessage =
    error instanceof Error ? (thrownErrorMessage(error, resolve) ?? error.message) : fallback;
  const withoutIpcPrefix = rawMessage.replace(
    /^Error invoking remote method 'desktop:ensure-ssh-environment':\s*/u,
    "",
  );
  const withoutTaggedErrorPrefix = withoutIpcPrefix.replace(/^Ssh[A-Za-z]+Error:\s*/u, "");
  return withoutTaggedErrorPrefix.trim() || fallback;
}

/** A loopback server advertises a direct endpoint only once its Tailscale Serve URL answers. */
export function isServerNetworkAccessible(input: {
  readonly authPolicy: ServerAuthPolicy | null;
  readonly directEndpoints: ReadonlyArray<ServerDirectEndpoint> | undefined;
}): boolean {
  if (input.authPolicy === "remote-reachable") return true;
  return input.authPolicy === "loopback-browser" && (input.directEndpoints?.length ?? 0) > 0;
}

/**
 * The pairing URL another device can open or scan, or null when this machine has no address
 * another device can reach. The URL carries the address, so the other side types nothing else.
 */
export function resolveShareablePairingUrl(input: {
  readonly credential: string;
  readonly endpointUrl: string | null | undefined;
  readonly endpoints: ReadonlyArray<AdvertisedEndpoint>;
  readonly defaultEndpointKey: string | null;
  readonly servedByEnvironment: boolean;
  /** The page's own address, which names this machine when the page is served by it. */
  readonly currentHref: string;
}): string | null {
  const hostedAppUrl = configuredHostedAppUrl();
  const endpoint = selectPairingEndpoint(input.endpoints, input.defaultEndpointKey);
  if (endpoint) {
    return resolveAdvertisedEndpointPairingUrl(endpoint, input.credential, hostedAppUrl);
  }
  if (input.endpointUrl != null && input.endpointUrl !== "") {
    return (
      resolveHostedPairingUrl(input.endpointUrl, input.credential, hostedAppUrl) ??
      resolveDirectPairingUrl(input.endpointUrl, input.credential)
    );
  }
  if (!input.servedByEnvironment) return null;
  return resolveCurrentOriginPairingUrl(input.credential, input.currentHref);
}

export interface PairingIntent {
  /** The machine shows up in the other device's sidebar. */
  readonly chats: boolean;
  /** Agents on the other device may run work on this machine. */
  readonly agents: boolean;
}

const PAIRING_INTENT_PARAMS = { chats: "chats", agents: "agents" } as const;

/** Records the Add a device switches in the link's fragment; both default on, so only "off" is written. */
export function withPairingIntent(pairingUrl: string, intent: PairingIntent): string {
  const url = new URL(pairingUrl);
  const hash = new URLSearchParams(url.hash.startsWith("#") ? url.hash.slice(1) : url.hash);
  for (const key of Object.keys(PAIRING_INTENT_PARAMS) as Array<keyof PairingIntent>) {
    if (intent[key]) hash.delete(PAIRING_INTENT_PARAMS[key]);
    else hash.set(PAIRING_INTENT_PARAMS[key], "0");
  }
  url.hash = hash.toString();
  return url.toString();
}

/** The switches a pasted link asks for; a bare code, or a link without them, asks for both. */
export function readPairingIntent(value: string): PairingIntent {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return { chats: true, agents: true };
  }
  const hash = new URLSearchParams(url.hash.startsWith("#") ? url.hash.slice(1) : url.hash);
  return {
    chats: hash.get(PAIRING_INTENT_PARAMS.chats) !== "0",
    agents: hash.get(PAIRING_INTENT_PARAMS.agents) !== "0",
  };
}

/** How a T3 Connect device describes itself. It can say anything, so the code is what to trust. */
export function describeConnectDeviceClient(
  {
    client,
  }: {
    readonly client?: AuthClientMetadata | undefined;
  },
  resolve: MessageResolver = mSource,
): string {
  const bits = [client?.label, client?.os, client?.browser, client?.ipAddress].filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
  return bits.length > 0 ? [...new Set(bits)].join(" · ") : resolve(msg("Unknown device"));
}
