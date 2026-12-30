import {
  presentThreadGroup,
  presentThreadShell,
  type EnvironmentThreadGroup,
} from "@t3tools/client-runtime/state/models";
import { threadKey, threadGroupKey } from "@t3tools/client-runtime/state/entities";
import {
  isThreadWorking as isSidebarThreadWorking,
  sortInboxThreadsByReturn,
} from "@t3tools/client-runtime/state/thread-inbox";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import { resolveThreadListSection } from "@t3tools/client-runtime/state/thread-list";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { mSource } from "gt-react";
import {
  hasUnseenCompletion,
  resolveThreadListStatus,
  shouldRecedeThreadListRow,
} from "@t3tools/client-runtime/state/thread-status";
import {
  shouldCreateNewThreadInCurrentProject,
  resolveScopedNewThreadProjectRef,
  deleteSelectedThreadEntries,
  getFallbackThreadIdAfterDelete,
  pinOrderKeyBetween,
  resolveSidebarSweepKeys,
  resolveThreadStatusPill,
  resolveSidebarDropTarget,
  planGroupMemberReorder,
  planSidebarThreadDrop,
  applySidebarThreadDrop,
  resolveSidebarReorderableThreadKeys,
  sortPinnedThreadsForSidebar,
  shouldNavigateAfterThreadPark,
  type SidebarListItem,
  type SidebarListMarker,
  type SidebarSection,
  resolveSidebarDropVerb,
  groupSidebarThreadsByProject,
  withoutRemovedCheckout,
  buildSidebarActiveTree,
  mergeSidebarOrder,
  pruneSidebarUnitOrder,
  resolveSidebarArrangement,
  partitionThreadsByGroup,
  resolveForcedOpenGroupKey,
  resolveSidebarGroupExpanded,
  groupSettleStampMs,
  resolveSidebarGroupSection,
  resolveThreadGroupStatus,
  sidebarActivityMs,
  type SidebarTreeEntry,
  withoutHomeThread,
  resolveSidebarEnvironmentScope,
} from "./Sidebar.logic";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  activeThreadSortKey,
  sortActiveThreadsByOrderKey,
  sortPinnedThreadsByOrderKey,
} from "@t3tools/client-runtime/state/thread-sort";
import {
  EnvironmentId,
  ProjectId,
  RunId,
  ThreadGroupId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

import { DEFAULT_INTERACTION_MODE, DEFAULT_RUNTIME_MODE, type Thread } from "../types";
import { makeThreadFixture, type ThreadFixtureOverrides } from "../test-fixtures";
import { resolveSidebarRouteReveal } from "./sidebar/routeReveal";

const localEnvironmentId = EnvironmentId.make("environment-local");

describe("deleteSelectedThreadEntries", () => {
  const entries = [{ threadKey: "one" }, { threadKey: "two" }, { threadKey: "three" }] as const;
  const success = AsyncResult.success(undefined);

  it("waits for each delete and excludes only earlier successes from worktree checks", async () => {
    let resolveDelete!: (result: typeof success) => void;
    const pendingDelete = new Promise<typeof success>((resolve) => {
      resolveDelete = resolve;
    });
    const worktreeChecks: { threadKey: string; deletedThreadKeys: string[] }[] = [];
    const deletion = deleteSelectedThreadEntries({
      entries,
      delete: async ({ threadKey }, deletedThreadKeys) => {
        worktreeChecks.push({ threadKey, deletedThreadKeys: [...deletedThreadKeys] });
        return threadKey === "one" ? pendingDelete : success;
      },
    });

    expect(worktreeChecks).toEqual([{ threadKey: "one", deletedThreadKeys: [] }]);
    resolveDelete(success);
    const outcome = await deletion;

    expect(worktreeChecks).toEqual([
      { threadKey: "one", deletedThreadKeys: [] },
      { threadKey: "two", deletedThreadKeys: ["one"] },
      { threadKey: "three", deletedThreadKeys: ["one", "two"] },
    ]);
    expect(outcome).toEqual({
      deletedThreadKeys: new Set(["one", "two", "three"]),
      firstFailure: null,
    });
  });
});

describe("withoutHomeThread", () => {
  it("hides only the current Home thread, which has its own row", () => {
    const environmentId = EnvironmentId.make("environment-primary");
    const otherEnvironmentId = EnvironmentId.make("environment-remote");
    const homeThreadId = ThreadId.make("home:current");
    const current = makeThreadFixture({ id: homeThreadId, environmentId });
    const older = makeThreadFixture({ id: ThreadId.make("home:older"), environmentId });
    const sameIdElsewhere = makeThreadFixture({
      id: homeThreadId,
      environmentId: otherEnvironmentId,
    });

    expect(
      withoutHomeThread([current, older, sameIdElsewhere], {
        environmentId,
        threadId: homeThreadId,
      }).map((thread) => `${thread.environmentId}:${thread.id}`),
    ).toEqual([`${environmentId}:home:older`, `${otherEnvironmentId}:${homeThreadId}`]);
  });
});

function makeLatestRun(overrides?: {
  completedAt?: string | null;
  startedAt?: string | null;
}): NonNullable<Thread["latestRun"]> {
  return {
    runId: "turn-1" as never,
    status: "completed",
    assistantMessageId: null,
    requestedAt: "2026-03-09T10:00:00.000Z",
    startedAt:
      overrides?.startedAt !== undefined ? overrides.startedAt : "2026-03-09T10:00:00.000Z",
    completedAt:
      overrides?.completedAt !== undefined ? overrides.completedAt : "2026-03-09T10:05:00.000Z",
  };
}

describe("withoutRemovedCheckout", () => {
  const worktree = { branch: "t3/task", worktreePath: "/worktrees/task" };
  const removed = { branch: null, worktreePath: null };

  it.each([
    { why: "a live checkout", thread: worktree, isRepo: true, project: null, to: worktree },
    { why: "a removed worktree", thread: worktree, isRepo: false, project: null, to: removed },
  ])("$why", ({ thread, isRepo, project, to }) => {
    expect(withoutRemovedCheckout(thread, { isRepo }, project)).toEqual(to);
  });
});

describe("resolveThreadStatusPill", () => {
  const baseThread = {
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "plan" as const,
    latestRun: null,
    lastVisitedAt: undefined,
    runtime: {
      status: "running" as const,
      providerName: "Codex",
      providerInstanceId: ProviderInstanceId.make("codex"),
      activeRunId: "turn-1" as never,
      lastError: null,
      updatedAt: "2026-03-09T10:00:00.000Z",
    },
  };

  it.each([
    ["connecting", "connecting", "Connecting"],
    ["reconnecting", "reconnecting", "Reconnecting"],
    ["offline", "offline", "Offline"],
    ["connected", "working", "Working"],
  ] as const)(
    "presents cached running work with connection phase %s",
    (connectionPhase, status, label) => {
      const thread = { ...baseThread, connectionPhase };
      expect(resolveThreadListStatus(thread)).toBe(status);
      expect(resolveThreadStatusPill({ thread })).toMatchObject({
        label,
        pulse: status === "working",
      });
      expect(thread.runtime.status).toBe("running");
    },
  );

  it("keeps cached requests and terminal outcomes when the connection is lost", () => {
    const thread = { ...baseThread, connectionPhase: "reconnecting" as const };
    expect(
      resolveThreadStatusPill({ thread: { ...thread, hasPendingApprovals: true } })?.label,
    ).toBe("Pending Approval");
    expect(
      resolveThreadStatusPill({ thread: { ...thread, hasPendingUserInput: true } })?.label,
    ).toBe("Awaiting Input");
    for (const status of ["failed", "completed", "cancelled", "interrupted", "idle"] as const) {
      const online = {
        ...baseThread,
        runtime: { ...baseThread.runtime, status, activeRunId: null },
      };
      const disconnected = { ...online, connectionPhase: "reconnecting" as const };
      expect(resolveThreadListStatus(disconnected)).toBe(resolveThreadListStatus(online));
      expect(resolveThreadStatusPill({ thread: disconnected })).toEqual(
        resolveThreadStatusPill({ thread: online }),
      );
    }
  });

  it("shows plan ready when a settled plan turn has a proposed plan ready for follow-up", () => {
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          hasActionableProposedPlan: true,
          latestRun: makeLatestRun(),
          runtime: {
            ...baseThread.runtime,
            status: "completed",
            activeRunId: null,
          },
        },
      }),
    ).toMatchObject({ label: "Plan Ready", pulse: false });
  });

  it("shows completed when there is an unseen completion and no active blocker", () => {
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          interactionMode: "default",
          latestRun: makeLatestRun(),
          lastVisitedAt: "2026-03-09T10:04:00.000Z",
          runtime: {
            ...baseThread.runtime,
            status: "completed",
            activeRunId: null,
          },
        },
      }),
    ).toMatchObject({ label: "Completed", pulse: false });
  });

  it("shows failed, not completed, when the unseen run failed", () => {
    const failed = {
      ...baseThread,
      interactionMode: "default" as const,
      latestRun: { ...makeLatestRun(), status: "failed" as const },
      lastVisitedAt: "2026-03-09T10:04:00.000Z",
      runtime: {
        ...baseThread.runtime,
        status: "failed" as const,
        activeRunId: null,
        lastError: "Provider turn failed.",
      },
    };
    expect(resolveThreadStatusPill({ thread: failed })).toMatchObject({
      label: "Failed",
      pulse: false,
    });
    // The failure sends the thread to the inbox, so its pill must not say it is still waiting.
    const watching = {
      ...failed,
      pendingBackgroundTasks: [
        {
          taskId: "pr-watch",
          description: "Watching pull request #7",
          kind: "monitor" as const,
          awaited: true as const,
        },
      ],
    };
    expect(isSidebarThreadWorking(watching)).toBe(false);
    expect(resolveThreadStatusPill({ thread: watching })).toMatchObject({ label: "Failed" });
    // A run blocked on another thread is still waiting, as its sidebar row says.
    const blocked = {
      ...watching,
      runtime: { ...failed.runtime, status: "running" as const },
      blockedOnThreadWait: true,
    };
    expect(resolveThreadListStatus(blocked)).toBe("waiting");
    expect(resolveThreadStatusPill({ thread: blocked })).toMatchObject({ label: "Waiting" });
    // Opening the thread clears a failure, but a usage limit still holds, as its sidebar row says.
    const opened = { ...failed, lastVisitedAt: "2026-03-09T10:06:00.000Z" };
    expect(resolveThreadStatusPill({ thread: opened })).toBeNull();
    const limited = {
      ...opened,
      runtime: { ...failed.runtime, lastErrorClass: "usage_limit" as const },
    };
    expect(resolveThreadListStatus(limited)).toBe("limited");
    expect(mSource(resolveThreadStatusPill({ thread: limited })?.label)).toBe("Limited");
  });
});

function makeThread(overrides: ThreadFixtureOverrides = {}): Thread {
  return makeThreadFixture({
    id: ThreadId.make("thread-1"),
    environmentId: localEnvironmentId,
    projectId: ProjectId.make("project-1"),
    title: "Thread",
    modelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
      ...overrides?.modelSelection,
    },
    runtimeMode: DEFAULT_RUNTIME_MODE,
    interactionMode: DEFAULT_INTERACTION_MODE,
    runtime: null,
    messages: [],
    proposedPlans: [],
    createdAt: "2026-03-09T10:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
    updatedAt: "2026-03-09T10:00:00.000Z",
    latestRun: null,
    branch: null,
    worktreePath: null,
    ...overrides,
  });
}

describe("getFallbackThreadIdAfterDelete", () => {
  it("skips other threads being deleted in the same action", () => {
    const fallbackThreadId = getFallbackThreadIdAfterDelete({
      threads: [
        makeThread({
          id: ThreadId.make("thread-active"),
          projectId: ProjectId.make("project-1"),
          createdAt: "2026-03-09T10:05:00.000Z",
          messages: [],
        }),
        makeThread({
          id: ThreadId.make("thread-newest"),
          projectId: ProjectId.make("project-1"),
          createdAt: "2026-03-09T10:10:00.000Z",
          messages: [],
        }),
        makeThread({
          id: ThreadId.make("thread-next"),
          projectId: ProjectId.make("project-1"),
          createdAt: "2026-03-09T10:07:00.000Z",
          messages: [],
        }),
      ],
      deletedThreadId: ThreadId.make("thread-active"),
      deletedThreadIds: new Set([ThreadId.make("thread-active"), ThreadId.make("thread-newest")]),
      sortOrder: "created_at",
      now: "2026-03-09T10:10:00.000Z",
      delegatedUnderParent: new Set(),
    });

    expect(fallbackThreadId).toBe(ThreadId.make("thread-next"));
  });

  it.each([
    ["settled", { settledOverride: "settled", settledAt: "2026-03-09T10:06:00.000Z" }],
    [
      "subagent",
      {
        lineage: {
          rootThreadId: ThreadId.make("thread-visible"),
          parentThreadId: ThreadId.make("thread-visible"),
          relationshipToParent: "subagent",
        },
      },
    ],
  ] as const)("skips a %s thread the sidebar does not list", (_state, parked) => {
    const fallbackThreadId = getFallbackThreadIdAfterDelete({
      threads: [
        makeThread({
          id: ThreadId.make("thread-visible"),
          createdAt: "2026-03-09T10:01:00.000Z",
          updatedAt: "2026-03-09T10:01:00.000Z",
        }),
        makeThread({
          id: ThreadId.make("thread-parked"),
          createdAt: "2026-03-09T10:02:00.000Z",
          updatedAt: "2026-03-09T10:06:00.000Z",
          ...parked,
        }),
        makeThread({
          id: ThreadId.make("thread-active"),
          createdAt: "2026-03-09T10:03:00.000Z",
          updatedAt: "2026-03-09T10:03:00.000Z",
        }),
      ],
      deletedThreadId: ThreadId.make("thread-active"),
      sortOrder: "created_at",
      now: "2026-03-09T10:10:00.000Z",
      delegatedUnderParent: new Set([
        threadKey({
          environmentId: localEnvironmentId,
          threadId: ThreadId.make("thread-delegated"),
        }),
      ]),
    });

    expect(fallbackThreadId).toBe(ThreadId.make("thread-visible"));
  });
});

describe("pinOrderKeyBetween", () => {
  it("stays strictly ordered under repeated top insertion", () => {
    let head: string | null = null;
    const keys: string[] = [];
    for (let i = 0; i < 100; i += 1) {
      const key: string = pinOrderKeyBetween(null, head)!;
      expect(key).not.toBeNull();
      if (head !== null) expect(key < head).toBe(true);
      keys.push(key);
      head = key;
    }
    expect(new Set(keys).size).toBe(100);
  });

  it("stays strictly ordered under repeated middle insertion", () => {
    let low = pinOrderKeyBetween(null, null)!;
    let high = pinOrderKeyBetween(low, null)!;
    for (let i = 0; i < 100; i += 1) {
      const key: string = pinOrderKeyBetween(low, high)!;
      expect(low < key && key < high).toBe(true);
      if (i % 2 === 0) low = key;
      else high = key;
    }
  });
});

describe("sortPinnedThreadsForSidebar", () => {
  const pinnable = (input: { id: string; createdAt: string; pinOrderKey?: string | null }) => ({
    id: input.id,
    createdAt: input.createdAt,
    pinOrderKey: input.pinOrderKey ?? null,
  });

  it("sorts keyed threads by key ahead of keyless threads in creation order", () => {
    const sorted = sortPinnedThreadsForSidebar([
      pinnable({ id: "keyless-old", createdAt: "2026-03-09T08:00:00.000Z" }),
      pinnable({ id: "second", createdAt: "2026-03-09T09:00:00.000Z", pinOrderKey: "t" }),
      pinnable({ id: "keyless-new", createdAt: "2026-03-09T12:00:00.000Z" }),
      pinnable({ id: "first", createdAt: "2026-03-09T07:00:00.000Z", pinOrderKey: "g" }),
    ]);

    expect(sorted.map((thread) => thread.id)).toEqual([
      "first",
      "second",
      "keyless-new",
      "keyless-old",
    ]);
  });
});

describe("resolveSidebarSweepKeys", () => {
  const ordered = ["a", "b", "c", "d", "blocked"];
  const canSettle = (key: string) => key !== "blocked";

  it("leaves out rows that cannot settle and rows that left the list", () => {
    expect(resolveSidebarSweepKeys(ordered, "c", "blocked", canSettle)).toEqual(["c", "d"]);
    expect(resolveSidebarSweepKeys(ordered, "gone", "a", canSettle)).toEqual([]);
  });
});

describe("navigation after parking a thread", () => {
  it.each([
    ["settle", "settled", null, "thread", true],
    ["settle", "settled", null, "other-thread", false],
    ["snooze", null, "2099-01-01T00:00:00.000Z", "thread", true],
  ] as const)(
    "%s with state %s / %s on %s navigates: %s",
    (
      action,
      settledOverride,
      snoozedUntil,
      currentThreadKey,
      expected,
      hasPendingApprovals: boolean = false,
    ) => {
      expect(
        shouldNavigateAfterThreadPark({
          threadKey: "thread",
          currentThreadKey,
          action,
          now: "2026-09-12T10:00:00.000Z",
          thread: {
            settledOverride,
            snoozedUntil,
            snoozedAt: null,
            session: null,
            latestTurn: null,
            hasPendingApprovals,
            hasPendingUserInput: false,
          },
        }),
      ).toBe(expected);
    },
  );
});

describe("unseen completion with background work", () => {
  it.each([
    {
      roster: "dev server",
      task: { kind: "command" },
      status: "ready",
      receded: false,
      pill: "Completed",
    },
    {
      roster: "awaited command",
      task: { kind: "command", awaited: true },
      status: "waiting",
      receded: true,
      pill: "Waiting",
    },
  ] as const)("presents a completed thread with a $roster roster", (expected) => {
    const thread = presentThreadShell(localEnvironmentId, {
      ...makeThreadFixture().source,
      latestRunId: RunId.make("run-background-completion"),
      status: "completed",
      latestRunCompletedAt: DateTime.makeUnsafe("2026-06-20T01:00:00.000Z"),
      lastVisitedAt: DateTime.makeUnsafe("2026-06-20T00:59:00.000Z"),
      pendingBackgroundTasks: [{ taskId: "background-work", ...expected.task }],
    });
    const status = resolveThreadListStatus(thread);
    const isUnread = hasUnseenCompletion(thread);

    expect(isUnread).toBe(true);
    expect(status).toBe(expected.status);
    expect(
      shouldRecedeThreadListRow({
        status,
        isUnread,
        isWoke: false,
        isActive: false,
        isSelected: false,
      }),
    ).toBe(expected.receded);
    expect(isSidebarThreadWorking(thread)).toBe(expected.receded);
    expect(resolveThreadStatusPill({ thread })).toMatchObject({ label: expected.pill });
  });
});

describe("Working shelf (beta)", () => {
  const runtime = {
    status: "running" as const,
    activeRunId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: "Codex",
    lastError: null,
    updatedAt: "2026-03-09T10:00:00.000Z",
  };
  const backgroundTask = {
    taskId: "bg-1",
    description: "Watch build",
    kind: "monitor" as const,
    awaited: true as const,
  };
  const idle = {
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "default" as const,
    latestRun: makeLatestRun(),
    runtime: null,
  };
  const waiting = {
    ...idle,
    runtime: { ...runtime, status: "idle" as const },
    pendingBackgroundTasks: [backgroundTask],
  };

  it("folds away running threads and threads waiting on background work only", () => {
    expect(isSidebarThreadWorking({ ...idle, runtime })).toBe(true);
    expect(isSidebarThreadWorking(waiting)).toBe(true);
    expect(isSidebarThreadWorking(idle)).toBe(false);
    expect(isSidebarThreadWorking({ ...idle, runtime, hasPendingApprovals: true })).toBe(false);
    expect(isSidebarThreadWorking({ ...idle, runtime, hasPendingUserInput: true })).toBe(false);
    expect(
      isSidebarThreadWorking({
        ...waiting,
        runtime: { ...runtime, status: "failed" as const, lastError: "boom" },
      }),
    ).toBe(false);
  });

  describe("sortInboxThreadsByReturn", () => {
    const thread = (
      id: string,
      input: { createdAt: string; completedAt?: string | null; unsettledAt?: string },
    ) => ({
      id: ThreadId.make(id),
      environmentId: localEnvironmentId,
      createdAt: input.createdAt,
      unsettledAt: input.unsettledAt ?? null,
      latestRun:
        input.completedAt === undefined
          ? null
          : { ...makeLatestRun({ completedAt: input.completedAt }), requestedAt: input.createdAt },
    });

    it("puts the thread that finished last on top, whatever its age", () => {
      const sorted = sortInboxThreadsByReturn([
        thread("new", { createdAt: "2026-03-09T11:00:00.000Z" }),
        thread("old-finished-now", {
          createdAt: "2026-03-01T09:00:00.000Z",
          completedAt: "2026-03-09T12:00:00.000Z",
        }),
        thread("reopened", {
          createdAt: "2026-03-02T09:00:00.000Z",
          unsettledAt: "2026-03-09T11:30:00.000Z",
        }),
      ]);
      expect(sorted.map((entry) => entry.id)).toEqual(["old-finished-now", "reopened", "new"]);
    });
  });

  describe("dragging", () => {
    const marker = (name: SidebarListMarker): SidebarListItem => ({ kind: "marker", marker: name });
    const row = (key: string, section: SidebarSection): SidebarListItem => ({
      kind: "thread",
      key,
      section,
    });
    const items: readonly SidebarListItem[] = [
      marker("pinned-header"),
      row("p1", "pinned"),
      marker("pinned-divider"),
      row("a1", "active"),
      row("a2", "active"),
      marker("working-header"),
      row("w1", "working"),
      marker("settled-header"),
      row("s1", "settled"),
    ];

    it("never drops into the Working shelf, and keeps it out of the inbox order", () => {
      expect(resolveSidebarDropTarget(items, "a1", "w1")).toBeNull();
      expect(resolveSidebarDropTarget(items, "p1", "a2")).toEqual({
        section: "active",
        pinnedOrder: [],
        activeOrder: ["a1", "a2", "p1"],
      });
      expect(resolveSidebarDropVerb("active", "working")).toBeNull();
    });

    it("resolves a drop over a project heading to its section, without ordering headings or groups", () => {
      // Pinned p1 | Active [heading] a1 [group] g-member
      const tree: readonly SidebarListItem[] = [
        marker("pinned-header"),
        row("p1", "pinned"),
        marker("pinned-divider"),
        { kind: "project-heading", key: "project-a" },
        row("a1", "active"),
        { kind: "group", key: "g1", section: "active" },
        { kind: "thread", key: "g-member", section: "active", groupKey: "g1" },
        marker("settled-header"),
        row("s1", "settled"),
      ];
      expect(resolveSidebarDropTarget(tree, "p1", "sidebar-project-project-a")).toEqual({
        section: "active",
        pinnedOrder: [],
        activeOrder: ["p1", "a1"],
      });
      expect(resolveSidebarDropTarget(tree, "s1", "sidebar-group-g1")).toEqual({
        section: "active",
        pinnedOrder: ["p1"],
        activeOrder: ["a1", "s1"],
      });
    });

    describe("reordering with cached offline configuration", () => {
      const onlineEnvironmentId = EnvironmentId.make("online");
      const offlineEnvironmentId = EnvironmentId.make("offline");
      const serverConfigs = new Set([onlineEnvironmentId, offlineEnvironmentId]);
      const thread = (
        id: string,
        environmentId = onlineEnvironmentId,
        key: string | null = null,
      ) => ({
        id: ThreadId.make(id),
        environmentId,
        createdAt: `2026-03-09T${id === "offline" ? "12" : id === "online" ? "11" : "10"}:00:00.000Z`,
        activeOrderKey: key,
        pinOrderKey: key,
      });
      const keyOf = (entry: ReturnType<typeof thread>) =>
        scopedThreadKey(scopeThreadRef(entry.environmentId, entry.id));
      const planDrop = (input: {
        section: "active" | "pinned";
        rows: ReturnType<typeof thread>[];
        moved: ReturnType<typeof thread>;
        order: ReturnType<typeof thread>[];
        from?: "active" | "pinned";
        connectedEnvironmentIds?: EnvironmentId[];
      }) => {
        const writable = resolveSidebarReorderableThreadKeys({
          threads: input.rows,
          serverConfigs,
          connectedEnvironmentIds: input.connectedEnvironmentIds ?? [onlineEnvironmentId],
        });
        const sort = (rows: typeof input.rows) =>
          input.section === "active"
            ? sortActiveThreadsByOrderKey(rows)
            : sortPinnedThreadsByOrderKey(rows);
        const originalOrder = sort(input.rows).map(keyOf);
        const targetOrder = input.order.map(keyOf);
        const keysById = new Map(
          input.rows.map((entry) => [
            keyOf(entry),
            input.section === "active" ? activeThreadSortKey(entry) : entry.pinOrderKey,
          ]),
        );
        const plan = planSidebarThreadDrop({
          activeKey: keyOf(input.moved),
          activeSection: input.from ?? input.section,
          target: { section: input.section, pinnedOrder: targetOrder, activeOrder: targetOrder },
          pinnedOrder: originalOrder,
          activeOrder: originalOrder,
          pinnedKeysById: keysById,
          activeKeysById: keysById,
          reorderableKeys: writable,
        });
        const assignments =
          plan.kind === "move-active" || plan.kind === "reorder-pinned"
            ? plan.assignments
            : plan.kind === "pin"
              ? [
                  ...plan.extraAssignments,
                  ...(plan.orderKey === undefined
                    ? []
                    : [{ id: keyOf(input.moved), orderKey: plan.orderKey }]),
                ]
              : [];
        const assignedKeys = new Map(assignments.map(({ id, orderKey }) => [id, orderKey]));
        const actualOrder = sort(
          input.rows.map((entry) => ({
            ...entry,
            activeOrderKey: assignedKeys.get(keyOf(entry)) ?? entry.activeOrderKey,
            pinOrderKey: assignedKeys.get(keyOf(entry)) ?? entry.pinOrderKey,
          })),
        ).map(keyOf);

        return { plan, assignments, actualOrder, targetOrder };
      };

      it.each(["active", "pinned"] as const)("preserves a keyed offline bound in %s", (section) => {
        const bound = thread("offline", offlineEnvironmentId, "m");
        const moved = thread("online", onlineEnvironmentId, "t");
        const result = planDrop({ section, rows: [bound, moved], moved, order: [moved, bound] });

        expect(result.plan.kind).toBe(section === "active" ? "move-active" : "reorder-pinned");
        expect(result.assignments.map(({ id }) => id)).toEqual([keyOf(moved)]);
        expect(result.actualOrder).toEqual(result.targetOrder);
      });

      it("splits matching pin keys without writing to the offline environment", () => {
        const offline = thread("a", offlineEnvironmentId, "m");
        const online = thread("b", onlineEnvironmentId, "m");
        const moved = thread("c", onlineEnvironmentId, "z");
        const result = planDrop({
          section: "pinned",
          rows: [offline, online, moved],
          moved,
          order: [offline, moved, online],
        });
        expect(result.assignments.map(({ id }) => id)).toEqual([keyOf(moved), keyOf(online)]);
        expect(result.actualOrder).toEqual(result.targetOrder);
      });
    });
  });
});

function makeGroup(
  overrides: Partial<Omit<EnvironmentThreadGroup, "threadIds" | "source">> & {
    readonly threadIds?: ReadonlyArray<ThreadId>;
  } = {},
): EnvironmentThreadGroup {
  const {
    environmentId = localEnvironmentId,
    threadIds = [],
    visible = threadIds.length >= 2,
    ...shellOverrides
  } = overrides;
  const group = presentThreadGroup(
    environmentId,
    {
      id: ThreadGroupId.make("group-1"),
      projectId: ProjectId.make("project-1"),
      title: "Auth refactor",
      goal: null,
      branch: null,
      worktreePath: null,
      pullRequest: null,
      lastHandoff: null,
      pinnedAt: null,
      snoozedUntil: null,
      settledAt: null,
      manualResources: [],
      links: [],
      icon: null,
      createdAt: "2026-03-09T10:00:00.000Z",
      updatedAt: "2026-03-09T10:00:00.000Z",
      ...shellOverrides,
    },
    [],
  );
  return { ...group, threadIds, visible };
}

describe("sidebarActivityMs", () => {
  it("uses the latest user message", () => {
    expect(
      sidebarActivityMs({
        createdAt: "2026-03-09T10:00:00.000Z",
        latestUserMessageAt: "2026-03-09T11:00:00.000Z",
      }),
    ).toBe(Date.parse("2026-03-09T11:00:00.000Z"));
  });

  it("falls back to creation time", () => {
    expect(
      sidebarActivityMs({ createdAt: "2026-03-09T10:00:00.000Z", latestUserMessageAt: null }),
    ).toBe(Date.parse("2026-03-09T10:00:00.000Z"));
  });

  it("lets a later unsettle win", () => {
    expect(
      sidebarActivityMs({
        createdAt: "2026-03-09T10:00:00.000Z",
        latestUserMessageAt: "2026-03-09T11:00:00.000Z",
        unsettledAt: "2026-03-09T12:00:00.000Z",
      }),
    ).toBe(Date.parse("2026-03-09T12:00:00.000Z"));
  });

  it("ignores a newer updatedAt, which renames and group moves bump", () => {
    const thread = makeThread({ createdAt: "2026-03-09T10:00:00.000Z" });
    const bumped = { ...thread, updatedAt: "2026-03-10T10:00:00.000Z" };
    expect(sidebarActivityMs(bumped)).toBe(sidebarActivityMs(thread));
  });
});

describe("resolveThreadGroupStatus", () => {
  const idle = { hasPendingApprovals: false, hasPendingUserInput: false, runtime: null };
  const working = makeThread({
    runtime: { ...makeThread().runtime!, status: "running" },
  });
  const failed = makeThread({
    runtime: { ...makeThread().runtime!, status: "failed", lastErrorClass: null },
  });

  it("lets an approval beat a working member", () => {
    expect(resolveThreadGroupStatus([working, { ...idle, hasPendingApprovals: true }])).toBe(
      "approval",
    );
  });

  it("lets a failure beat a working member", () => {
    expect(resolveThreadGroupStatus([working, failed])).toBe("failed");
  });

  it("has no status without members", () => {
    expect(resolveThreadGroupStatus([])).toBeNull();
  });
});

describe("resolveSidebarGroupSection", () => {
  const now = "2026-03-09T12:00:00.000Z";
  const shell = { pinnedAt: null, snoozedUntil: null, settledAt: null };
  const activity = { createdAt: "2026-03-09T09:00:00.000Z", latestUserMessageAt: null };
  const active = { ...activity, settledOverride: null };
  const settled = { ...activity, settledOverride: "settled" as const };

  it("lets a future snooze beat settled and pinned", () => {
    expect(
      resolveSidebarGroupSection({
        group: {
          pinnedAt: "2026-03-09T09:00:00.000Z",
          snoozedUntil: "2026-03-09T13:00:00.000Z",
          settledAt: "2026-03-09T10:00:00.000Z",
        },
        members: [settled],
        now,
      }),
    ).toBe("snoozed");
  });

  it("ignores a snooze that has passed", () => {
    expect(
      resolveSidebarGroupSection({
        group: { ...shell, snoozedUntil: "2026-03-09T11:00:00.000Z" },
        members: [active],
        now,
      }),
    ).toBe("active");
  });

  it("settles a stamped group", () => {
    expect(
      resolveSidebarGroupSection({
        group: { ...shell, settledAt: "2026-03-09T10:00:00.000Z" },
        members: [active],
        now,
      }),
    ).toBe("settled");
  });

  it("drops a settle stamp that a later use outlived, for labels and sorting too", () => {
    const group = { settledAt: "2026-03-09T10:00:00.000Z" };
    expect(groupSettleStampMs(group, [settled])).toBe(Date.parse("2026-03-09T10:00:00.000Z"));
    expect(
      groupSettleStampMs(group, [{ ...settled, unsettledAt: "2026-03-09T11:00:00.000Z" }]),
    ).toBeNull();
    expect(groupSettleStampMs({ settledAt: null }, [settled])).toBeNull();
  });

  it("brings a stamped group back when a member is used or unsettled after the stamp", () => {
    const group = { ...shell, settledAt: "2026-03-09T10:00:00.000Z" };
    expect(
      resolveSidebarGroupSection({
        group,
        members: [settled, { ...active, latestUserMessageAt: "2026-03-09T10:30:00.000Z" }],
        now,
      }),
    ).toBe("active");
    expect(
      resolveSidebarGroupSection({
        group,
        members: [{ ...active, unsettledAt: "2026-03-09T10:05:00.000Z" }],
        now,
      }),
    ).toBe("active");
    expect(
      resolveSidebarGroupSection({
        group,
        members: [{ ...settled, settledOverride: "active" }],
        now,
      }),
    ).toBe("active");
  });

  it("settles a group whose members are all settled, unless one is active", () => {
    expect(resolveSidebarGroupSection({ group: shell, members: [settled, settled], now })).toBe(
      "settled",
    );
    expect(resolveSidebarGroupSection({ group: shell, members: [settled, active], now })).toBe(
      "active",
    );
  });

  it("keeps a group with no members and no stamp active", () => {
    expect(resolveSidebarGroupSection({ group: shell, members: [], now })).toBe("active");
  });

  it("pins a pinned group", () => {
    expect(
      resolveSidebarGroupSection({
        group: { ...shell, pinnedAt: "2026-03-09T10:00:00.000Z" },
        members: [active],
        now,
      }),
    ).toBe("pinned");
  });
});

describe("partitionThreadsByGroup", () => {
  const groupId = ThreadGroupId.make("group-1");
  const otherEnvironmentId = EnvironmentId.make("environment-other");

  it("leaves a chat whose group is unknown ungrouped", () => {
    const thread = makeThread({ groupId: ThreadGroupId.make("missing") });
    const result = partitionThreadsByGroup({ threads: [thread], groups: new Map() });
    expect(result.ungrouped).toEqual([thread]);
    expect(result.byGroup.size).toBe(0);
  });

  it("keeps the same group id in two environments apart", () => {
    const local = makeThread({ id: ThreadId.make("local"), groupId });
    const remote = makeThread({
      id: ThreadId.make("remote"),
      environmentId: otherEnvironmentId,
      groupId,
    });
    const localKey = threadGroupKey({ environmentId: localEnvironmentId, groupId });
    const remoteKey = threadGroupKey({ environmentId: otherEnvironmentId, groupId });
    const result = partitionThreadsByGroup({
      threads: [local, remote],
      groups: new Map([
        [localKey, makeGroup({ threadIds: [local.id], visible: true })],
        [
          remoteKey,
          makeGroup({ environmentId: otherEnvironmentId, threadIds: [remote.id], visible: true }),
        ],
      ]),
    });
    expect(result.byGroup.get(localKey)).toEqual([local]);
    expect(result.byGroup.get(remoteKey)).toEqual([remote]);
  });

  it("moves an individually settled member out of its group and restores it when reopened", () => {
    const active = makeThread({ id: ThreadId.make("active-member"), groupId });
    const settled = makeThread({
      id: ThreadId.make("settled-member"),
      groupId,
      settledOverride: "settled",
    });
    const key = threadGroupKey({ environmentId: localEnvironmentId, groupId });
    const groups = new Map([
      [key, makeGroup({ threadIds: [active.id, settled.id], visible: true })],
    ]);
    const result = partitionThreadsByGroup({ threads: [active, settled], groups });
    expect(result.byGroup.get(key)).toEqual([active]);
    expect(result.ungrouped).toEqual([settled]);
    const reopened = { ...settled, settledOverride: "active" as const };
    expect(
      partitionThreadsByGroup({ threads: [active, reopened], groups }).byGroup.get(key),
    ).toEqual([active, reopened]);
    expect(partitionThreadsByGroup({ threads: [settled], groups }).byGroup.size).toBe(0);
  });

  it("keeps an explicitly settled group together in the settled shelf", () => {
    const member = makeThread({ groupId, settledOverride: "settled" });
    const key = threadGroupKey({ environmentId: localEnvironmentId, groupId });
    const group = makeGroup({
      threadIds: [member.id],
      visible: true,
      settledAt: "2026-03-09T10:00:00.000Z",
    });
    const result = partitionThreadsByGroup({ threads: [member], groups: new Map([[key, group]]) });
    expect(result.byGroup.get(key)).toEqual([member]);
    expect(result.ungrouped).toEqual([]);
  });

  it("shows a singleton group when enabled without losing its member", () => {
    const lone = makeThread({ groupId });
    const key = threadGroupKey({ environmentId: localEnvironmentId, groupId });
    const groups = new Map([[key, makeGroup({ threadIds: [lone.id] })]]);
    const shown = partitionThreadsByGroup({
      threads: [lone],
      groups,
      showSingleThreadGroups: true,
    });
    expect(shown.byGroup.get(key)).toEqual([lone]);
    expect(shown.ungrouped).toEqual([]);
    const hidden = partitionThreadsByGroup({
      threads: [lone],
      groups,
      showSingleThreadGroups: false,
    });
    expect(hidden.ungrouped).toEqual([lone]);
    expect(hidden.byGroup.size).toBe(0);
  });

  it("renders a hidden group's lone chat ungrouped, in the chat's own section", () => {
    const lone = makeThread({ groupId, pinnedAt: null });
    const key = threadGroupKey({ environmentId: localEnvironmentId, groupId });
    // The server clears a hidden group's pin; a stale one still never places the chat.
    const hidden = makeGroup({ threadIds: [lone.id], pinnedAt: "2026-03-09T10:00:00.000Z" });
    expect(hidden.visible).toBe(false);
    const result = partitionThreadsByGroup({ threads: [lone], groups: new Map([[key, hidden]]) });
    expect(result.ungrouped).toEqual([lone]);
    expect(result.byGroup.size).toBe(0);
    expect(
      resolveThreadListSection({
        snoozed: false,
        settled: false,
        pinned: lone.pinnedAt != null,
      }),
    ).toBe("active");
  });

  it("leaves a chat whose group belongs to another project ungrouped", () => {
    const stray = makeThread({ projectId: ProjectId.make("project-2"), groupId });
    const result = partitionThreadsByGroup({
      threads: [stray],
      groups: new Map([
        [
          threadGroupKey({ environmentId: localEnvironmentId, groupId }),
          makeGroup({ threadIds: [stray.id] }),
        ],
      ]),
    });
    expect(result.ungrouped).toEqual([stray]);
    expect(result.byGroup.size).toBe(0);
  });

  it("orders members by the group's threadIds", () => {
    const first = makeThread({ id: ThreadId.make("first"), groupId });
    const second = makeThread({ id: ThreadId.make("second"), groupId });
    const key = threadGroupKey({ environmentId: localEnvironmentId, groupId });
    const result = partitionThreadsByGroup({
      threads: [second, first],
      groups: new Map([[key, makeGroup({ threadIds: [first.id, second.id] })]]),
    });
    expect(result.byGroup.get(key)).toEqual([first, second]);
  });
});

describe("buildSidebarActiveTree", () => {
  type Item = { readonly id: string; readonly project: string } & Parameters<
    typeof sidebarActivityMs
  >[0];
  const item = (id: string, project: string, at: string): Item => ({
    id,
    project,
    createdAt: at,
    latestUserMessageAt: null,
  });
  const group = (id: string, project: string) =>
    makeGroup({ id: ThreadGroupId.make(id), projectId: ProjectId.make(project) });
  const projectKeyOf = (entry: Item | EnvironmentThreadGroup) =>
    "project" in entry ? entry.project : entry.projectId;
  const base = { projectKeyOf, threadKeyOf: (thread: Item) => thread.id };
  const describeTree = (entries: ReadonlyArray<SidebarTreeEntry<Item>>) =>
    entries.map((entry) =>
      entry.kind === "project-heading"
        ? `project:${entry.projectKey}${entry.collapsed ? " (collapsed)" : ""}`
        : entry.kind === "group"
          ? `group:${entry.groupKey}`
          : `thread:${entry.thread.id}${entry.groupKey === null ? "" : `@${entry.groupKey}`}${
              entry.soloGroupKey ? ` solo:${entry.soloGroupKey}` : ""
            }`,
    );
  const pair = [
    item("first", "a", "2026-03-09T10:00:00.000Z"),
    item("second", "a", "2026-03-09T12:00:00.000Z"),
  ];

  it("keeps projects in manual order regardless of activity", () => {
    const tree = buildSidebarActiveTree({
      ...base,
      ungrouped: [
        item("old", "a", "2026-03-09T10:00:00.000Z"),
        item("new", "b", "2026-03-09T11:00:00.000Z"),
      ],
      groups: [],
      projectOrder: ["a", "b"],
      isExpanded: () => false,
    });
    expect(describeTree(tree)).toEqual(["project:a", "thread:old", "project:b", "thread:new"]);
  });

  it("puts unplaced rows on top by activity, above rows the user placed", () => {
    const tree = buildSidebarActiveTree({
      ...base,
      ungrouped: [
        item("placed", "a", "2026-03-09T13:00:00.000Z"),
        item("older", "a", "2026-03-09T10:00:00.000Z"),
      ],
      groups: [{ key: "g1", group: group("g1", "a"), members: pair }],
      unitOrder: ["placed"],
      isExpanded: () => false,
    });
    expect(describeTree(tree)).toEqual(["project:a", "group:g1", "thread:older", "thread:placed"]);
  });

  it("keeps the group's member order and emits members only when expanded", () => {
    const input = {
      ...base,
      ungrouped: [item("loose", "a", "2026-03-09T11:00:00.000Z")],
      groups: [{ key: "g1", group: group("g1", "a"), members: pair }],
    };
    expect(describeTree(buildSidebarActiveTree({ ...input, isExpanded: () => true }))).toEqual([
      "project:a",
      "group:g1",
      "thread:first@g1",
      "thread:second@g1",
      "thread:loose",
    ]);
    expect(describeTree(buildSidebarActiveTree({ ...input, isExpanded: () => false }))).toEqual([
      "project:a",
      "group:g1",
      "thread:loose",
    ]);
  });

  it("shows a one-chat group as that chat's row", () => {
    const tree = buildSidebarActiveTree({
      ...base,
      ungrouped: [],
      groups: [
        { key: "g1", group: group("g1", "a"), members: [item("one", "a", "2026-03-09T10:00:00Z")] },
      ],
      isExpanded: () => true,
    });
    expect(describeTree(tree)).toEqual(["project:a", "thread:one solo:g1"]);
  });

  it("keeps manual positions when a member chats", () => {
    const input = {
      ...base,
      ungrouped: [item("b", "b", "2026-03-09T10:00:00.000Z")],
      groups: [
        { key: "g1", group: group("g1", "a"), members: pair },
        {
          key: "g2",
          group: group("g2", "a"),
          members: [
            item("two", "a", "2026-03-09T12:00:00.000Z"),
            item("three", "a", "2026-03-09T12:00:00.000Z"),
          ],
        },
      ],
      projectOrder: ["b", "a"],
      unitOrder: ["g1", "g2"],
      isExpanded: () => false,
    };
    const before = describeTree(buildSidebarActiveTree(input));
    input.groups[1]!.members[0] = {
      ...input.groups[1]!.members[0]!,
      latestUserMessageAt: "2026-03-10T12:00:00.000Z",
    };
    expect(describeTree(buildSidebarActiveTree(input))).toEqual(before);
    expect(before).toEqual(["project:b", "thread:b", "project:a", "group:g1", "group:g2"]);
  });

  it("keeps a chat's place when its row becomes or stops being a group", () => {
    const later = item("later", "a", "2026-03-09T09:00:00.000Z");
    const lone = item("lone", "a", "2026-03-09T08:00:00.000Z");
    const fresh = item("fresh", "a", "2026-03-09T12:00:00.000Z");
    // Placed as a lone chat, then "+" made it a group: the group takes its spot.
    const grouped = buildSidebarActiveTree({
      ...base,
      ungrouped: [later, fresh],
      groups: [{ key: "g1", group: group("g1", "a"), members: [lone] }],
      unitOrder: ["lone", "later"],
      isExpanded: () => true,
    });
    expect(describeTree(grouped)).toEqual([
      "project:a",
      "thread:fresh",
      "thread:lone solo:g1",
      "thread:later",
    ]);
    // Placed as a group, then the group hid: the chat takes the group's spot.
    const hidden = buildSidebarActiveTree({
      ...base,
      groupKeyOf: (thread) => (thread.id === "lone" ? "g1" : null),
      ungrouped: [later, lone, fresh],
      groups: [],
      unitOrder: ["g1", "later"],
      isExpanded: () => true,
    });
    expect(describeTree(hidden)).toEqual([
      "project:a",
      "thread:fresh",
      "thread:lone",
      "thread:later",
    ]);
  });

  it("emits only the heading of a collapsed project", () => {
    const tree = buildSidebarActiveTree({
      ...base,
      ungrouped: [item("x", "a", "2026-03-09T10:00:00.000Z")],
      groups: [],
      isExpanded: () => true,
      isProjectCollapsed: (key) => key === "a",
    });
    expect(describeTree(tree)).toEqual(["project:a (collapsed)"]);
  });

  it("emits nothing for a group with no members", () => {
    const tree = buildSidebarActiveTree({
      ...base,
      ungrouped: [],
      groups: [{ key: "g1", group: group("g1", "a"), members: [] }],
      isExpanded: () => true,
    });
    expect(tree).toEqual([]);
  });
});

describe("resolveSidebarArrangement", () => {
  const heading = (key: string): SidebarListItem => ({ kind: "project-heading", key });
  const row = (key: string, groupKey: string | null = null): SidebarListItem => ({
    kind: "thread",
    key,
    section: "active",
    groupKey,
  });
  const groupRow = (key: string): SidebarListItem => ({ kind: "group", key, section: "active" });
  const items: SidebarListItem[] = [
    { kind: "marker", marker: "pinned-header" },
    { kind: "thread", key: "pinned", section: "pinned" },
    { kind: "marker", marker: "pinned-divider" },
    { kind: "marker", marker: "active-placeholder" },
    heading("a"),
    groupRow("g1"),
    row("m1", "g1"),
    row("m2", "g1"),
    row("loose"),
    heading("b"),
    row("b1"),
    { kind: "marker", marker: "settled-header" },
  ];
  const arrange = (activeId: string, overId: string) =>
    resolveSidebarArrangement({ items, activeId, overId });

  it("moves a project with its rows, the line below the last project", () => {
    expect(arrange("sidebar-project-a", "b1")).toMatchObject({
      kind: "project",
      order: ["b", "a"],
      line: { afterId: "b1" },
    });
  });

  it("moves a group with its chats inside its project, clamped to it", () => {
    expect(arrange("sidebar-group-g1", "b1")).toMatchObject({
      kind: "unit",
      scopeKey: "a",
      order: ["loose", "g1"],
      changed: true,
      line: { afterId: "loose" },
    });
  });

  it("keeps a lone chat in its project, even over Pinned", () => {
    expect(arrange("loose", "sidebar-group-g1")).toMatchObject({
      order: ["loose", "g1"],
      line: { beforeId: "sidebar-group-g1" },
    });
    expect(arrange("loose", "pinned")?.order).toEqual(["loose", "g1"]);
  });

  it("moves a group's chat among its group's chats", () => {
    expect(arrange("m2", "m1")).toMatchObject({
      kind: "member",
      scopeKey: "g1",
      order: ["m2", "m1"],
      line: { beforeId: "m1" },
    });
  });

  it("draws no line when the row stays put, and leaves pinned chats to lifecycle drops", () => {
    expect(arrange("loose", "loose")).toMatchObject({ changed: false, line: null });
    expect(arrange("pinned", "loose")).toBeNull();
  });
});

describe("mergeSidebarOrder", () => {
  it("moves the shown keys as a block and keeps the others in place", () => {
    expect(mergeSidebarOrder(["x", "a", "y", "b"], ["b", "a", "new"])).toEqual([
      "x",
      "b",
      "a",
      "new",
      "y",
    ]);
    expect(mergeSidebarOrder([], ["a"])).toEqual(["a"]);
  });
});

describe("resolveSidebarGroupExpanded", () => {
  const base = {
    groupKey: "g",
    parked: false,
    persisted: true,
    parkedOverride: undefined,
    routeGroupKey: null,
  };
  it("follows the persisted choice outside the parked shelves", () => {
    expect(resolveSidebarGroupExpanded(base)).toBe(true);
    expect(resolveSidebarGroupExpanded({ ...base, persisted: false, routeGroupKey: "g" })).toBe(
      false,
    );
  });
  it("shows a parked group collapsed unless it holds the open chat", () => {
    expect(resolveSidebarGroupExpanded({ ...base, parked: true })).toBe(false);
    expect(resolveSidebarGroupExpanded({ ...base, parked: true, routeGroupKey: "g" })).toBe(true);
  });
  it("lets a toggle in a parked shelf win for the session", () => {
    expect(resolveSidebarGroupExpanded({ ...base, parked: true, parkedOverride: true })).toBe(true);
    expect(
      resolveSidebarGroupExpanded({
        ...base,
        parked: true,
        routeGroupKey: "g",
        parkedOverride: false,
      }),
    ).toBe(false);
  });
});

describe("resolveForcedOpenGroupKey", () => {
  const groupKeyByThreadKey = new Map([["env:member", "env:group"]]);

  it("opens the group holding the routed chat", () => {
    expect(resolveForcedOpenGroupKey({ routeThreadKey: "env:member", groupKeyByThreadKey })).toBe(
      "env:group",
    );
  });

  it("opens nothing for an ungrouped route", () => {
    expect(
      resolveForcedOpenGroupKey({ routeThreadKey: "env:loose", groupKeyByThreadKey }),
    ).toBeNull();
    expect(resolveForcedOpenGroupKey({ routeThreadKey: null, groupKeyByThreadKey })).toBeNull();
  });
});

describe("planGroupMemberReorder", () => {
  it("spreads keys over the whole group in its new order when members are keyless", () => {
    const assignments = planGroupMemberReorder({
      orderedIds: ["c", "a", "b"],
      keysById: new Map([
        ["a", null],
        ["b", null],
        ["c", null],
      ]),
      movedId: "c",
    });
    // Keyless chats sort above keyed ones, so writes run bottom-up: each one
    // lands in its planned place and a partial failure keeps the asked-for order.
    expect(assignments.map(({ id }) => id)).toEqual(["b", "a", "c"]);
    const keys = assignments.map(({ orderKey }) => orderKey);
    expect(keys.toSorted().toReversed()).toEqual(keys);
  });

  it("writes one key between keyed neighbors", () => {
    const first = pinOrderKeyBetween(null, null)!;
    const second = pinOrderKeyBetween(first, null)!;
    const keysById = new Map([
      ["a", first],
      ["b", second],
      ["c", pinOrderKeyBetween(second, null)!],
    ]);
    const assignments = planGroupMemberReorder({
      orderedIds: ["a", "c", "b"],
      keysById,
      movedId: "c",
    });
    expect(assignments).toHaveLength(1);
    expect(assignments[0]!.id).toBe("c");
    expect(assignments[0]!.orderKey > first && assignments[0]!.orderKey < second).toBe(true);
  });
});

describe("resolveSidebarEnvironmentScope", () => {
  const work = { environmentId: EnvironmentId.make("environment-work") };
  const home = { environmentId: EnvironmentId.make("environment-home") };

  it("limits the sidebar to a saved machine", () => {
    expect(resolveSidebarEnvironmentScope([work, home], "environment-work")).toBe(
      work.environmentId,
    );
  });

  it("shows every machine when the saved one is gone or there is only one", () => {
    expect(resolveSidebarEnvironmentScope([work, home], "environment-removed")).toBeNull();
    expect(resolveSidebarEnvironmentScope([work], "environment-work")).toBeNull();
    expect(resolveSidebarEnvironmentScope([work, home], null)).toBeNull();
  });
});

describe("pruneSidebarUnitOrder", () => {
  it("drops gone keys and the placed row's other key", () => {
    expect(
      pruneSidebarUnitOrder({
        // "chat" was placed alone, then its group "g" was dragged.
        order: ["chat", "x", "g", "gone"],
        placed: ["x", "g"],
        liveKeys: new Set(["chat", "x", "g"]),
        chatGroupKeys: [["chat", "g"]],
      }),
    ).toEqual(["x", "g"]);
  });

  it("keeps the group's key until a drop places the chat on its own", () => {
    const base = { liveKeys: new Set(["chat", "g"]), chatGroupKeys: [["chat", "g"]] as const };
    expect(pruneSidebarUnitOrder({ ...base, order: ["g", "chat"], placed: ["chat"] })).toEqual([
      "chat",
    ]);
  });
});

describe("resolveSidebarRouteReveal", () => {
  const scopedProjectKeys = new Set(["environment-test:project-scoped"]);
  const hidden = makeThreadFixture({ projectId: ProjectId.make("project-other") });
  const hiddenKey = "environment-test:thread-test";
  const findThread = (key: string) => (key === hiddenKey ? hidden : undefined);

  it("widens the scope for a newly opened thread the scope hides", () => {
    expect(
      resolveSidebarRouteReveal({
        reveal: { observedKey: "environment-test:other", pendingKey: null },
        routeKey: hiddenKey,
        routeKeyInPlace: false,
        isSearching: false,
        scopedProjectKeys,
        delegatedUnderParent: new Set(),
        findThread,
      }),
    ).toEqual({ pendingKey: hiddenKey, hiddenThread: hidden });
  });
});

describe("groupSidebarThreadsByProject", () => {
  it("puts each thread in its project's folder and drops empty projects unless kept", () => {
    const remoteEnvironmentId = EnvironmentId.make("environment-remote");
    const t3code = ProjectId.make("t3code");
    const t3codeRemote = ProjectId.make("t3code-remote");
    const fleet = ProjectId.make("fleet");
    const thread = (id: string, environmentId: EnvironmentId, projectId: ProjectId) => ({
      id,
      environmentId,
      projectId,
    });
    const groups = [
      {
        projectKey: "t3code",
        memberProjectRefs: [
          { environmentId: localEnvironmentId, projectId: t3code },
          { environmentId: remoteEnvironmentId, projectId: t3codeRemote },
        ],
      },
      {
        projectKey: "fleet",
        memberProjectRefs: [{ environmentId: localEnvironmentId, projectId: fleet }],
      },
      {
        projectKey: "notes",
        memberProjectRefs: [
          { environmentId: localEnvironmentId, projectId: ProjectId.make("notes") },
        ],
      },
    ];

    const threads = [
      thread("a", localEnvironmentId, t3code),
      thread("orphan", localEnvironmentId, ProjectId.make("deleted")),
      thread("b", remoteEnvironmentId, t3codeRemote),
    ];
    const summarize = (keepEmpty: (group: (typeof groups)[number]) => boolean) =>
      groupSidebarThreadsByProject(groups, threads, keepEmpty).map((folder) => ({
        projectKey: folder.group.projectKey,
        threads: folder.threads.map((entry) => entry.id),
      }));

    expect(summarize(() => true)).toEqual([
      { projectKey: "t3code", threads: ["a", "b"] },
      { projectKey: "fleet", threads: [] },
      { projectKey: "notes", threads: [] },
    ]);
    expect(summarize(() => false)).toEqual([{ projectKey: "t3code", threads: ["a", "b"] }]);
    // A pinned project keeps its empty folder while other empty projects drop out.
    expect(summarize((group) => group.projectKey === "fleet")).toEqual([
      { projectKey: "t3code", threads: ["a", "b"] },
      { projectKey: "fleet", threads: [] },
    ]);
  });
});

describe("shouldCreateNewThreadInCurrentProject", () => {
  it("opens the picker when several projects are open, or only archived ones exist", () => {
    expect(shouldCreateNewThreadInCurrentProject(false, 2, 3)).toBe(false);
    expect(shouldCreateNewThreadInCurrentProject(false, 0, 2)).toBe(false);
    expect(shouldCreateNewThreadInCurrentProject(false, 1, 3)).toBe(true);
    expect(shouldCreateNewThreadInCurrentProject(false, 0, 0)).toBe(true);
    expect(shouldCreateNewThreadInCurrentProject(true, 0, 0)).toBe(false);
  });
});

describe("resolveScopedNewThreadProjectRef", () => {
  const local = { environmentId: "env-local", projectId: "api" };
  const remote = { environmentId: "env-remote", projectId: "api-remote" };
  const api = { environmentId: "env-local", id: "api", memberProjectRefs: [local, remote] };
  const viewedWeb = { environmentId: "env-local", projectId: "web" };

  it("starts in the one scoped project even while another project's thread is open", () => {
    expect(
      resolveScopedNewThreadProjectRef({
        shiftKey: false,
        scopedProjectGroups: [api],
        viewed: viewedWeb,
      }),
    ).toBe(local);
    expect(
      resolveScopedNewThreadProjectRef({
        shiftKey: false,
        scopedProjectGroups: [api],
        viewed: null,
      }),
    ).toBe(local);
  });

  it("keeps the viewed thread's environment when that thread is in the scoped project", () => {
    expect(
      resolveScopedNewThreadProjectRef({
        shiftKey: false,
        scopedProjectGroups: [api],
        viewed: { environmentId: "env-remote", projectId: "api-remote" },
      }),
    ).toBe(remote);
  });
});

describe("applySidebarThreadDrop", () => {
  it("settling a group origin dragged below another group keeps the group below it", () => {
    const groupA = { id: "a", name: "A" };
    const groupB = { id: "b", name: "B" };
    const lifecycle = {
      pinnedAt: null,
      pinOrderKey: null,
      activeOrderKey: null,
      snoozedAt: null,
      snoozedUntil: null,
      settledAt: null,
      settledOverride: null,
      unsettledAt: null,
    };
    const b1 = { ...lifecycle, id: "b1", createdAt: "2026-06-02T09:00:00.000Z", group: groupB };
    // Reopened after B formed, then its heading was dragged below B.
    const a1 = {
      ...lifecycle,
      id: "a1",
      createdAt: "2026-06-01T09:00:00.000Z",
      settledOverride: "active" as const,
      unsettledAt: "2026-06-03T09:00:00.000Z",
      activeOrderKey: pinOrderKeyBetween(activeThreadSortKey(b1), null)!,
      activeOrderAt: "2026-06-04T09:00:00.000Z",
      group: groupA,
    };
    const a2 = { ...lifecycle, id: "a2", createdAt: "2026-06-05T09:00:00.000Z", group: groupA };
    expect(sortActiveThreadsByOrderKey([a1, b1, a2]).map((thread) => thread.id)).toEqual([
      "b1",
      "a1",
      "a2",
    ]);

    const settled = applySidebarThreadDrop(a1, "settled", "2026-06-06T09:00:00.000Z");
    expect(
      sortActiveThreadsByOrderKey([b1, a2], undefined, [settled, b1, a2]).map(
        (thread) => thread.id,
      ),
    ).toEqual(["b1", "a2"]);
  });
});
