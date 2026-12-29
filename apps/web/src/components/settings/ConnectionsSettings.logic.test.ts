import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import { describe, expect, it } from "vite-plus/test";
import {
  isServerNetworkAccessible,
  resolveLocalVersionStatusLabel,
  withPairingIntent,
  readPairingIntent,
  resolveTailscaleHttpsRow,
} from "./ConnectionsSettings.logic";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { AdvertisedEndpoint } from "@t3tools/contracts/remoteAccess";
import { createAdvertisedEndpoint } from "@t3tools/shared/advertisedEndpoint";
import { matchMachineSessions } from "./AuthorizedClientsSettings";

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
