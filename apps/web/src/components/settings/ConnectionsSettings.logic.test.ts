import type { DesktopUpdateState } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import type { ServerClientSessionRecord } from "~/environments/primary";
import {
  isServerNetworkAccessible,
  resolveCurrentOriginPairingUrl,
  resolveLocalVersionStatusLabel,
  selectQrEndpointOption,
  sortDesktopClientSessions,
  summarizeAuthorizedClients,
  togglePairingScopeSelection,
  withPairingIntent,
  readPairingIntent,
  resolveTailscaleHttpsRow,
} from "./ConnectionsSettings.logic";
import { type AdvertisedEndpoint, EnvironmentId } from "@t3tools/contracts";
import { createAdvertisedEndpoint } from "@t3tools/shared/advertisedEndpoint";
import { matchMachineSessions } from "./AuthorizedClientsSettings";

describe("togglePairingScopeSelection", () => {
  it.each([
    {
      label: "adds terminal:read when terminal:operate is selected",
      current: ["orchestration:read"],
      scope: "terminal:operate",
      checked: true,
      expected: ["orchestration:read", "terminal:operate", "terminal:read"],
    },
    {
      label: "drops terminal:operate when terminal:read is cleared",
      current: ["terminal:read", "terminal:operate", "relay:read"],
      scope: "terminal:read",
      checked: false,
      expected: ["relay:read"],
    },
    {
      label: "toggles unrelated scopes on their own",
      current: ["terminal:read"],
      scope: "filesystem:read",
      checked: true,
      expected: ["terminal:read", "filesystem:read"],
    },
  ] as const)("$label", ({ current, scope, checked, expected }) => {
    expect(togglePairingScopeSelection(current, scope, checked)).toEqual(expected);
  });
});

describe("resolveCurrentOriginPairingUrl", () => {
  it.each([
    ["t3code://app/settings/connections", null],
    ["http://127.0.0.1:3774/settings", null],
    ["http://127.0.0.2:3773/settings", null],
    ["http://[::ffff:127.0.0.1]:3773/settings", null],
    ["http://0.0.0.0:3773/settings", null],
    ["http://[::]:3773/settings", null],
    ["http://[::ffff:0.0.0.0]:3773/settings", null],
    ["http://t3.localhost:3773/settings/connections", null],
    ["http://t3.localhost.:3773/settings", null],
    ["https://host.example.ts.net/settings", "https://host.example.ts.net/pair#token=abc"],
  ])("from %s", (href, expected) => {
    expect(resolveCurrentOriginPairingUrl("abc", href)).toBe(expected);
  });
});

describe("selectQrEndpointOption", () => {
  const options = [
    {
      id: "desktop-loopback:4780",
      preferenceKey: "desktop-core:loopback:http",
      qrShareable: false,
    },
    {
      id: "tailscale-ip:http://100.84.12.7:4780",
      preferenceKey: "tailscale:ip:http",
      qrShareable: true,
    },
    {
      id: "tailscale-ip:http://100.84.12.8:4780",
      preferenceKey: "tailscale:ip:http",
      qrShareable: true,
    },
    {
      id: "desktop-lan:http://192.168.1.42:4780",
      preferenceKey: "desktop-core:lan:http",
      qrShareable: true,
    },
  ];

  it("skips non-QR-shareable options in the fallback so the panel never opens on loopback", () => {
    expect(selectQrEndpointOption(options, "tailscale-ip:gone", "nope")?.id).toBe(
      "tailscale-ip:http://100.84.12.7:4780",
    );
  });
});

describe("pairing intent in a pairing link", () => {
  const link = "https://box.tailnet.ts.net:8444/pair#token=ABCD1234";

  it.each([
    { chats: true, agents: true },
    { chats: true, agents: false },
    { chats: false, agents: true },
    { chats: false, agents: false },
  ])("carries chats=$chats agents=$agents from Add a device to Add a machine", (intent) => {
    const shared = withPairingIntent(link, intent);
    expect(readPairingIntent(shared)).toEqual(intent);
    // The receiving side still finds the token and address it pairs with.
    expect(new URLSearchParams(new URL(shared).hash.slice(1)).get("token")).toBe("ABCD1234");
  });

  it("asks for both from a bare code or a link from an older machine", () => {
    expect(readPairingIntent("ABCD1234")).toEqual({ chats: true, agents: true });
    expect(readPairingIntent(link)).toEqual({ chats: true, agents: true });
  });
});

describe("resolveTailscaleHttpsRow", () => {
  const provider = {
    id: "tailscale",
    label: "Tailscale",
    kind: "private-network",
    isAddon: true,
  } as const;
  const httpsEndpoint = (status: AdvertisedEndpoint["status"]) =>
    createAdvertisedEndpoint({
      id: "tailscale-magicdns:https://desktop.tail.ts.net/",
      label: "Tailscale HTTPS",
      provider,
      httpBaseUrl: "https://desktop.tail.ts.net/",
      reachability: "private-network",
      source: "desktop-addon",
      status,
    });
  const tailscaleIp = createAdvertisedEndpoint({
    id: "tailscale-ip:http://100.84.12.7:3773",
    label: "Tailscale IP",
    provider,
    httpBaseUrl: "http://100.84.12.7:3773",
    reachability: "private-network",
    source: "desktop-addon",
  });
  const SERVE = "Off. Turn it on to reach this machine from your other devices on Tailscale.";
  const START = "Start Tailscale to set up HTTPS access through MagicDNS.";
  const NO_MAGIC_DNS =
    "Tailscale is running, but its MagicDNS name could not be read. Make sure the tailscale command is installed and MagicDNS is on.";
  const UNREACHABLE = "This URL does not reach this backend yet, so pairing links leave it out.";

  it.each([
    {
      label: "keeps saved Serve on and shows the failed probe separately",
      state: { mode: "network-accessible", tailscaleServeEnabled: true },
      endpoints: [httpsEndpoint("unavailable")],
      expected: {
        description: "https://desktop.tail.ts.net/",
        status: UNREACHABLE,
        switchChecked: true,
        working: false,
      },
    },
    {
      label: "keeps saved Serve disableable when its endpoint disappears",
      state: { mode: "local-only", tailscaleServeEnabled: true },
      endpoints: [],
      expected: { description: START, status: null, switchChecked: true, working: false },
    },
    {
      label: "shows Serve set up outside the app as working, with the switch at the setting",
      state: { mode: "network-accessible", tailscaleServeEnabled: false },
      endpoints: [httpsEndpoint("available")],
      expected: {
        description: "https://desktop.tail.ts.net/",
        status: null,
        switchChecked: false,
        working: true,
      },
    },
    {
      label: "offers Serve while Network access is off and detection was skipped",
      state: { mode: "local-only", tailscaleServeEnabled: false },
      endpoints: [],
      expected: { description: SERVE, status: null, switchChecked: false, working: false },
    },
    {
      label: "does not ask to start Tailscale when its adapter is up without MagicDNS",
      state: { mode: "network-accessible", tailscaleServeEnabled: false },
      endpoints: [tailscaleIp],
      expected: { description: NO_MAGIC_DNS, status: null, switchChecked: null, working: false },
    },
    {
      label: "asks to start Tailscale when network access found none",
      state: { mode: "network-accessible", tailscaleServeEnabled: false },
      endpoints: [],
      expected: { description: START, status: null, switchChecked: null, working: false },
    },
    {
      label: "hides the switch while the exposure state is unknown",
      state: null,
      endpoints: [],
      expected: { description: START, status: null, switchChecked: null, working: false },
    },
  ] as const)("$label", ({ state, endpoints, expected }) => {
    expect(resolveTailscaleHttpsRow({ state, endpoints })).toEqual(expected);
  });
});

describe("matchMachineSessions", () => {
  const laptop = EnvironmentId.make("laptop");
  const vps = EnvironmentId.make("vps");
  const session = (label: string | undefined, current = false) => ({
    current,
    client: label === undefined ? {} : { label },
  });

  it("puts a machine's sign-in here on its row and leaves phones and unnamed devices out", () => {
    const sessions = [
      session("Work Laptop"),
      session("work laptop"),
      session("Pixel 7"),
      session(undefined),
      session("This Mac", true),
    ];
    const matched = matchMachineSessions(
      [
        { environmentId: laptop, label: "Work Laptop" },
        { environmentId: vps, label: "VPS" },
        { environmentId: EnvironmentId.make("self"), label: "This Mac" },
      ],
      sessions,
    );
    // The first (newest) of two same-named sessions wins; this device's own session never matches.
    expect([...matched]).toEqual([[laptop, sessions[0]]]);
  });
});

describe("isServerNetworkAccessible", () => {
  const served = [{ kind: "tailnet", httpBaseUrl: "https://host.example.ts.net:8443/" }] as const;
  it.each([
    { authPolicy: "remote-reachable", directEndpoints: undefined, expected: true },
    { authPolicy: "loopback-browser", directEndpoints: undefined, expected: false },
    { authPolicy: "loopback-browser", directEndpoints: served, expected: true },
  ] as const)("$authPolicy with $directEndpoints.length endpoints", (row) => {
    expect(isServerNetworkAccessible(row)).toBe(row.expected);
  });
});

describe("resolveLocalVersionStatusLabel", () => {
  const baseState: DesktopUpdateState = {
    enabled: true,
    channel: "latest",
    status: "up-to-date",
    currentVersion: "0.1.16",
    hostArch: "arm64",
    appArch: "arm64",
    runningUnderArm64Translation: false,
    availableVersion: null,
    downloadedVersion: null,
    downloadPercent: null,
    checkedAt: "2026-12-17T00:00:00.000Z",
    message: null,
    errorContext: null,
    canRetry: false,
    releaseNotes: [],
    omittedReleaseCount: 0,
  };

  it.each([
    { errorContext: "check", availableVersion: null, expected: "Could not check for updates" },
    { errorContext: "download", availableVersion: null, expected: "Update failed" },
    { errorContext: "download", availableVersion: "0.1.17", expected: "Update 0.1.17 available" },
  ] as const)("labels a failed $errorContext with $availableVersion", (row) => {
    expect(
      resolveLocalVersionStatusLabel({
        ...baseState,
        status: "error",
        errorContext: row.errorContext,
        availableVersion: row.availableVersion,
        canRetry: row.availableVersion !== null,
      }),
    ).toBe(row.expected);
  });
});

describe("sortDesktopClientSessions", () => {
  it("puts the current session first, then connected ones, then newest issued", () => {
    const session = (sessionId: string, issuedAt: string, current = false, connected = false) =>
      ({ sessionId, issuedAt, current, connected }) as unknown as ServerClientSessionRecord;
    const sorted = sortDesktopClientSessions([
      session("old", "2026-01-01T00:00:00.000Z"),
      session("connected", "2026-01-02T00:00:00.000Z", false, true),
      session("new", "2026-01-03T00:00:00.000Z"),
      session("current", "2025-12-01T00:00:00.000Z", true),
    ]);
    expect(sorted.map((entry) => entry.sessionId)).toEqual(["current", "connected", "new", "old"]);
  });
});

describe("summarizeAuthorizedClients", () => {
  it("shows loading, not zero clients, until the access snapshot arrives", () => {
    expect(summarizeAuthorizedClients(null, true)).toBe("Loading…");
    expect(summarizeAuthorizedClients(null, false)).toBeNull();
    expect(summarizeAuthorizedClients({ sessions: [], links: [] }, false)).toBe("0 devices");
  });
});
