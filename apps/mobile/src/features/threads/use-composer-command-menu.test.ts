import { describe, expect, it, vi } from "vite-plus/test";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";

vi.mock("react-native", () => ({ Alert: { alert: vi.fn() } }));

vi.mock("../../state/queries", () => ({
  useComposerPathSearch: () => ({ entries: [], isPending: false }),
  useComposerPullRequestSearch: () => ({ entries: [], isPending: false, error: null }),
}));
vi.mock("../../state/use-composer-drafts", () => ({
  getComposerDraftSnapshot: vi.fn(),
  composerContextImportsAtom: undefined,
  setComposerContextImporting: vi.fn(),
  setComposerDraftContext: vi.fn(),
  useComposerDraftSelection: vi.fn(),
}));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "context-id" }));
vi.mock("../../state/projects", () => ({ projectEnvironment: { readFile: vi.fn() } }));
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    providersValueAtom: vi.fn(),
    refreshProviders: Symbol("refreshProviders"),
  },
}));

import type { ModelOption } from "../../lib/modelOptions";
import {
  buildComposerModelItems,
  buildComposerSlashCommandItems,
  detectComposerMenuTrigger,
  resolveComposerCommandSelection,
} from "./use-composer-command-menu";

describe("detectComposerMenuTrigger", () => {
  it.each([
    { text: "`see #4 more`", cursor: 7, suppressed: true },
    { text: "see #4 more", cursor: 6, suppressed: false },
    { text: "```c\n#4", cursor: 7, suppressed: true },
  ])("suppresses triggers inside code in $text", ({ text, cursor, suppressed }) => {
    const trigger = detectComposerMenuTrigger(text, cursor);
    expect(trigger === null).toBe(suppressed);
    if (!suppressed) expect(trigger).toMatchObject({ kind: "pull-request", query: "4" });
  });
});

describe("mobile slash commands", () => {
  it("keeps a provider's native /plan", () => {
    const items = buildComposerSlashCommandItems({
      query: "pl",
      atMessageStart: true,
      hasThread: true,
      selectedProviderStatus: {
        driver: ProviderDriverKind.make("antigravity"),
        slashCommands: [{ name: "plan", description: "Plan with Antigravity" }],
      },
    });

    expect(items).toHaveLength(1);
    expect(items[0]?.type).toBe("provider-slash-command");
    const item = items[0];
    if (!item) throw new Error("Expected the native plan command");
    expect(
      resolveComposerCommandSelection({
        draftMessage: "/pl",
        trigger: { rangeStart: 0, rangeEnd: 3 },
        item,
      }),
    ).toEqual({ text: "/plan ", cursor: 6 });
  });

  it("offers T3's /clear in place of the provider's, only at the message start", () => {
    const claude = {
      driver: ProviderDriverKind.make("claudeAgent"),
      slashCommands: [{ name: "clear", description: "Clear conversation history" }],
    };
    const build = (offersFreshSession: boolean, atMessageStart = true) =>
      buildComposerSlashCommandItems({
        query: "cle",
        atMessageStart,
        hasThread: true,
        offersFreshSession,
        selectedProviderStatus: claude,
      }).map((item) => item.id);
    expect(build(true)).toEqual(["cmd:clear"]);
    expect(build(false)).toEqual(["pcmd:clear"]);
    expect(build(true, false)).toEqual([]);
  });

  it("lists a native command inside the message as literal text with a hint", () => {
    const items = buildComposerSlashCommandItems({
      query: "plan",
      atMessageStart: false,
      hasThread: false,
      selectedProviderStatus: {
        driver: ProviderDriverKind.make("antigravity"),
        slashCommands: [{ name: "plan", description: "Plan with Antigravity" }],
      },
    });
    expect(items.map((item) => [item.label, item.description])).toEqual([
      ["/plan", "Plan with Antigravity · Works at the start of a message"],
    ]);
    const item = items[0];
    if (!item) throw new Error("Expected the native plan command");
    expect(
      resolveComposerCommandSelection({
        draftMessage: "first /pl",
        trigger: { rangeStart: 6, rangeEnd: 9 },
        item,
      }).text,
    ).toBe("first /plan ");
  });

  it("puts skill commands first mid-message and inserts them as $ mentions", () => {
    const items = buildComposerSlashCommandItems({
      query: "",
      atMessageStart: false,
      hasThread: true,
      hasCompactableConversation: true,
      selectedProviderStatus: {
        driver: ProviderDriverKind.make("claudeAgent"),
        slashCommands: [
          { name: "compact", description: "Compact" },
          { name: "simplify", description: "Clean up the diff", skill: true },
        ],
      },
    });
    expect(items.map((item) => item.label)).toEqual(["/simplify", "/model", "/compact"]);
    const simplify = items[0];
    if (!simplify) throw new Error("Expected the simplify skill");
    expect(
      resolveComposerCommandSelection({
        draftMessage: "tidy up /sim",
        trigger: { rangeStart: 8, rangeEnd: 12 },
        item: simplify,
      }).text,
    ).toBe("tidy up $simplify ");
  });
});

describe("mobile model mentions", () => {
  const provider = (
    instanceId: string,
    overrides: Partial<ServerProvider> = {},
  ): ServerProvider => ({
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  });
  const option = (key: string, overrides: Partial<ModelOption> = {}): ModelOption => {
    const [instanceId = "", model = ""] = key.split(":");
    return {
      key,
      slug: model,
      label: "GPT-6.1",
      subtitle: "",
      providerKey: instanceId,
      providerLabel: "Traex",
      providerDriver: "codex",
      isDefault: false,
      isLegacy: false,
      capabilities: null,
      selection: { instanceId: ProviderInstanceId.make(instanceId), model },
      ...overrides,
    };
  };

  it("offers current, visible models labelled with their provider", () => {
    const items = buildComposerModelItems(
      [
        option("traex:gpt-6.1"),
        option("opencode:traex/gpt-6.1", {
          subtitle: "Traex",
          providerLabel: "OpenCode",
          providerDriver: "opencode",
        }),
        option("hidden:gpt-6.1", { isHidden: true }),
        option("gone:gpt-6.1", { isUnavailable: true }),
        option("old:gpt-5", { label: "GPT-5", isLegacy: true }),
      ],
      "gpt",
      ["traex", "opencode", "hidden", "gone", "old"].map((id) => provider(id)),
    );
    expect(items.map((item) => [item.id, item.description]).toSorted()).toEqual([
      ["model:opencode:traex/gpt-6.1", "OpenCode · Traex"],
      ["model:traex:gpt-6.1", "Traex"],
    ]);
  });

  it("finds a catalog slug even when the saved selection uses its default alias", () => {
    const instanceId = ProviderInstanceId.make("opencode");
    const slug = "moonshotai/kimi-k2.5";
    const saved = option(`opencode:${slug}`, {
      label: "Kimi K2.5",
      selection: { instanceId, model: "default" },
    });
    const items = buildComposerModelItems([saved], slug, [provider(instanceId)]);

    expect(items.map((item) => item.id)).toEqual([`model:${saved.key}`]);
  });

  it.each([
    ["missing", []],
    ["signed out", [provider("traex", { auth: { status: "unauthenticated" } })]],
  ] as const)("does not suggest a preserved selection whose provider is %s", (_, providers) => {
    expect(buildComposerModelItems([option("traex:gpt-6.1")], "gpt", providers)).toEqual([]);
  });
});
