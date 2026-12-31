import { ENVIRONMENT_PICKER_JUMP_KEYBINDING_COMMANDS } from "@t3tools/contracts/keybindings";
import { EnvironmentBatteryIndicator } from "./EnvironmentBatteryIndicator";
import { isEditableFocused } from "../lib/editableFocus";
import { isScopedSelectAllEvent } from "../lib/selectAll";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { type M, msg, T, useGT, useMessages, plural, part, type Msg } from "gt-react";
import { useSearchQueryHistoryStore } from "../searchQueryHistoryStore";
import { attachSidebarTree } from "../lib/sidebarTree";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ContextMenuSource } from "@t3tools/contracts/ipc";
import {
  dropThreadContext,
  endThreadContextDrag,
  moveThreadContextDrag as moveThreadContextDragGhost,
} from "./chat/threadContextDrag";
import { discardComposerDraft } from "../lib/discardComposerDraft";
import { requestCustomSnooze } from "./customSnoozeDialogStore";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";
import {
  DndContext,
  useSensor,
  useSensors,
  type AutoScrollOptions,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type Modifier,
} from "@dnd-kit/core";
import { SortableContext } from "@dnd-kit/sortable";
import { restrictToFirstScrollableAncestor, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  canSnooze,
  effectiveSnoozed,
  threadWokeAt,
} from "@t3tools/client-runtime/state/thread-settled";
import {
  asLaunchingThread,
  createInboxReturnTracker,
  inboxThreadSortKey,
  isThreadWorking,
  sortWorkingThreadsBySend,
} from "@t3tools/client-runtime/state/thread-inbox";
import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import {
  createMemoizedSettledThreadSorter,
  deriveThreadListShelves,
  filterVisibleThreadListThreads,
  partitionThreadList,
  PROJECT_FOLDER_PREVIEW_COUNT,
  resolveOlderSettledScopes,
  canLeadThreadList,
  searchThreadList,
  THREAD_LIST_SETTLED_INITIAL_COUNT,
  THREAD_LIST_SETTLED_PAGE_COUNT,
} from "@t3tools/client-runtime/state/thread-list";
import { availableSelectedKeys } from "@t3tools/client-runtime/state/thread-selection";
import { activeThreadSortKey, sortSettledThreads } from "@t3tools/client-runtime/state/thread-sort";
import {
  filterSearchableThreads,
  groupProjectIdsByEnvironment,
  leadFor,
  nextShownOrder,
  threadSearchMatchKey,
  threadSearchSubject,
  type ShownOrder,
} from "@t3tools/client-runtime/state/thread-search";
import { foldSearchQuery, rankMessageMatches } from "@t3tools/shared/paletteSearch";
import { findForMessageMatch, openThreadFindOnQuery } from "./chat/threadFindStore";
import {
  threadRuntimeCanArchive,
  type EnvironmentThreadGroup,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  parseScopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import { resolveListedAncestorThreadRef } from "@t3tools/client-runtime/state/threads";

import {
  ChevronDownIcon,
  CircleDashedIcon,
  LayersIcon,
  ListFilterIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";
import {
  AlarmClockFilledIcon,
  CircleAlertFilledIcon,
  CircleCheckFilledIcon,
  CircleHelpFilledIcon,
  ShieldAlertFilledIcon,
  UserAlertFilledIcon,
  UserFilledIcon,
} from "./Icons";
import {
  lazy,
  memo,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { useStore } from "zustand";
import { type AnyRouter, type HistoryState, useMatches, useRouter } from "@tanstack/react-router";

import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { isElectron } from "../env";
import {
  resolveShortcutCommand,
  shortcutLabelForCommand,
  threadJumpCommandForIndex,
  threadJumpIndexFromCommand,
  threadTraversalDirectionFromCommand,
} from "../keybindings";
import { isTerminalFocused } from "../lib/terminalFocus";
import { isModelPickerOpen } from "../modelPickerVisibility";
import { isMacPlatform } from "~/lib/utils";
import { readLocalApi } from "../localApi";
import { configuredHostedAppUrl } from "../hostedPairing";
import { useSidebarPendingFileDropStore } from "../sidebarPendingFileDropStore";
import { SidebarFolderDrop } from "./sidebar/SidebarFolderDrop";
import {
  getProjectOrderKey,
  pickableProjectGroups,
  projectDisplayNamesByKey,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import {
  buildSidebarProjectSnapshots,
  buildSidebarProjectPickerEntries,
  projectGroupsSpanEnvironments,
  resolveSidebarProjectScope,
  filterSidebarProjectScopeKeysByEnvironment,
  resolveSidebarProjectScopeKey,
  getSidebarProjectSettingsKey,
  type SidebarProjectSnapshot,
} from "../sidebarProjectGrouping";
import { resolveGroupExpanded, resolveProjectExpanded, useUiStateStore } from "../uiStateStore";
import {
  getThreadKeysToDeselectAfterDelete,
  useThreadSelectionStore,
} from "../threadSelectionStore";
import {
  canTurnThreadIntoProject,
  useMarkThreadVisited,
  useThreadActions,
} from "../hooks/useThreadActions";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { newThreadOnBranch } from "../hooks/useThreadActionMenu";
import { useProjectPin } from "../hooks/useProjectGroupUpdate";
import { orderSidebarProjects } from "../hooks/useSidebarProjectGroups";
import { isCommandPaletteOpen, openCommandPalette } from "../commandPaletteBus";
import { registerAdvanceToNextThread } from "../advanceToNextThread";
import { registerSettleAndAdvance, registerSnoozeAndAdvance } from "../settleAndAdvance";
import {
  resolveThreadActionProjectRef,
  scopeThreadActionContext,
  startNewThreadFromContext,
} from "../lib/chatThreadActions";
import { readNewThreadProjectRef } from "../lib/newThreadProject";
import { useClientSettings } from "../hooks/useSettings";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { useLocalStorage } from "../hooks/useLocalStorage";
import {
  useEnvironmentIdentities,
  useConnectedEnvironmentIds,
  useEnvironmentMachines,
  usePrimaryEnvironmentId,
} from "../state/environments";
import {
  readThreadShell,
  readThreadShells,
  useAllEnvironmentProjectSnapshotsReady,
  useDelegatedUnderParent,
  useProjects,
  useServerConfigEnvironmentIds,
  useServerConfigs,
  useQuietThreadShells,
  useThreadShell,
} from "../state/entities";
import { environmentDisplayLabel } from "@t3tools/client-runtime/state/presentation";
import { usePagePanelRef } from "../state/pagePanel";
import { environmentPresentations } from "../state/presentation";
import { shiftEnvironmentIdAtom, shiftThreadIdAtom } from "../state/shiftEnvironment";
import { primaryServerConfigAtom, primaryServerKeybindingsAtom } from "../state/server";
import { environmentProjects, projectIconFallbacksByKeyAtom } from "../state/projects";
import { threadEnvironment } from "../state/threads";
import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "../state/olderSettledShelf";
import { useThreadSearch } from "../state/queries";
import { threadTriagePermitted, useOrchestrationCommand } from "../state/use-orchestration-command";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentsWithScope,
} from "../state/session";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { canShareWithGuestAtom } from "./chat/guestShareAvailability";
import { openGuestShareDialog } from "./chat/guestShareDialogState";
import { threadCanStartHandoff } from "@t3tools/client-runtime/state/peerLinks";
import { canMoveThreadWorkspace, openThreadWorkspaceDialog } from "../state/threadWorkspace";
import { openThreadHandoffDialog, readCanMoveThreads } from "../state/threadHandoff";
import {
  buildThreadRouteParams,
  resolveActiveThreadRouteRef,
  resolveThreadRouteTarget,
} from "../threadRoutes";
import type { SidebarThreadSummary } from "../types";
import { threadGroupKey } from "@t3tools/client-runtime/state/entities";
import { isHomeProject } from "@t3tools/client-runtime/state/projects";
import { resolveSidebarRowLayout } from "./sidebar/sidebarRowLayout";
import { cn } from "~/lib/utils";
import {
  buildDraftActionMenuItems,
  buildSidebarThreadMenuItems,
  canMarkLatestRunUnread,
  joinMenuGroups,
  isThreadTriageAction,
  threadActionRequiresOperate,
} from "./threadActionMenu.logic";
import { parseMoveToGroupTarget } from "./moveToGroupMenu.logic";
import {
  buildThreadGroupMenuItems,
  isThreadGroupSnoozed,
  type ThreadGroupMenuId,
} from "./threadGroupMenu.logic";
import { SidebarGroupDraftRow, SidebarGroupRow } from "./sidebar/SidebarGroupRow";
import { SidebarProjectHeading } from "./sidebar/SidebarProjectHeading";
import { indexThreadGroups, readThreadGroups, useThreadGroups } from "../state/threadGroups";
import { readMoveToGroupState, useThreadGroupActions } from "../hooks/useThreadGroupActions";
import { moveToProjectCandidates, useMoveChatsToProject } from "../hooks/useMoveChatsToProject";
import { useScratchProject } from "../hooks/useScratchProject";
import { parseMoveToProjectTarget } from "./moveToProjectMenu.logic";
import { resolveGroupThreadsTarget } from "./moveToGroupMenu.logic";
import { closeThreadPopout, isThreadPoppedOut, threadPopoutsSupported } from "../threadPopoutStore";
import { popOutThread } from "../threadPopoutActions";
import {
  applySidebarThreadDrop,
  buildSidebarActiveTree,
  partitionThreadsByGroup,
  resolveForcedOpenGroupKey,
  resolveSidebarEnvironmentScope,
  withoutHomeThread,
  resolveSidebarGroupExpanded,
  groupSettleStampMs,
  resolveSidebarGroupSection,
  sidebarActivityMs,
  type SidebarGroupSection,
  type SidebarTreeEntry,
  groupSidebarThreadsByProject,
  sidebarFolderExpansionKeys,
  buildBulkTitleRegenerationContextMenuItem,
  buildBulkUnpinContextMenuItem,
  deleteSelectedThreadEntries,
  isSidebarNestedLinkClick,
  isTrailingDoubleClick,
  orderItemsByPreferredIds,
  planSidebarThreadDrop,
  resolveAdjacentThreadId,
  resolveSidebarSweepKeys,
  resolveSidebarDropTarget,
  mergeSidebarOrder,
  pruneSidebarUnitOrder,
  resolveSidebarArrangement,
  type SidebarArrangement,
  planGroupMemberReorder,
  resolveSidebarDropVerb,
  resolveSidebarReorderableThreadKeys,
  resolveThreadLastVisitedAt,
  shouldCreateNewThreadInCurrentProject,
  resolveScopedNewThreadProjectRef,
  shouldNavigateAfterThreadPark,
  sidebarListItemId,
  sidebarThreadKeyAtY,
  useSnoozeWakeClock,
  threadShortcutContext,
  useThreadJumpHintsVisible,
  type SidebarListItem,
  type SidebarSection,
  firstValidTimestampMs,
  resolveSidebarThreadStatus,
  type SidebarTopStatusKind,
} from "./Sidebar.logic";
import { ShiftKeyIcon } from "./home/ShiftKeyIcon";
import { ShiftVoiceButton, useShiftVoice } from "./home/ShiftVoiceButton";
import {
  createSidebarCollisionDetection,
  createSidebarSortingStrategy,
  restrictBelowSidebarLabel,
  restrictCarriedRowsToScrollContent,
} from "./Sidebar.drag";
import { SidebarPointerSensor } from "./Sidebar.pointer";
import { createSidebarListMotion } from "./Sidebar.motion";
import { createSidebarShiftGuard } from "./Sidebar.shiftGuard";
import { pickSnoozePreset, resolveSnoozePresets, type SnoozePreset } from "./Sidebar.snooze";
import { deriveProviderEntriesByEnvironment } from "../providerInstances";
import { useStableCallback } from "../hooks/useStableCallback";
import {
  resolveSidebarRouteReveal,
  type SidebarRouteReveal,
  useActiveRowReveal,
} from "./sidebar/routeReveal";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { titleRegenerationToast } from "./threadTitleRegenerationToast";
import { copyThreadReference } from "../lib/copyThreadReference";
import { threadChipCopyTarget } from "@t3tools/client-runtime/thread-reference";
import { blockConfirmationShortcut, isInsideKeybindingCapture } from "../shortcuts/dispatcher";
import { Button } from "./ui/button";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { SidebarContent, SidebarGroup, useSidebarMobile } from "./ui/sidebar";
import { SidebarChromeFooter, SidebarChromeHeader } from "./sidebar/SidebarChrome";
import { isSidebarUtilityPage } from "./sidebar/mainAppLocation";
import { onNavigationBlocked } from "../lib/navigationBlockers";
import { restoreFocusOnThreadReenter } from "../lib/terminalFocus";
import { SidebarHeaderIconButton, SidebarThreadHeader } from "./sidebar/SidebarThreadHeader";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuShortcut,
  MenuTrigger,
} from "./ui/menu";
import { SidebarProjectScopeMenu } from "./sidebar/SidebarProjectScopeMenu";
import {
  composerDraftHasUserContent,
  DraftId,
  useComposerDraftStore,
  usePromotingDraftThreadKeys,
} from "../composerDraftStore";
import { useComposerHandleContext } from "../composerHandleContext";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import {
  activeSearchResultIndex,
  createSearchHighlight,
  SidebarRecentSearches,
  SidebarThreadSearchResults,
} from "./sidebar/SidebarSearchResults";
import {
  SortableThreadRow,
  type SidebarProviderEntry,
  type SidebarSweepAction,
} from "./sidebar/SidebarThreadRow";
import {
  draftTerminalLabel,
  SidebarDraftBlock,
  useDraftTerminalLabels,
  useSidebarDrafts,
} from "./sidebar/SidebarDraftBlock";
import {
  SidebarProjectFolderHeader,
  sidebarFolderRowId,
} from "./sidebar/SidebarProjectFolderHeader";
import {
  SidebarDragBoundary,
  SidebarSectionHeader,
  SidebarSectionPlaceholder,
} from "./sidebar/SidebarListMarkers";

declare module "@tanstack/react-router" {
  interface HistoryState {
    sidebarFileDropId?: string;
  }
}

let nextFileDropNavigationId = 0;

function sameSidebarProviderEntries(
  left: ReadonlyMap<string, SidebarProviderEntry>,
  right: ReadonlyMap<string, SidebarProviderEntry>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [instanceId, entry] of right) {
    const other = left.get(instanceId);
    if (
      other === undefined ||
      other.driverKind !== entry.driverKind ||
      other.enabled !== entry.enabled ||
      other.displayName !== entry.displayName ||
      other.accentColor !== entry.accentColor ||
      other.acpRegistryAgentId !== entry.acpRegistryAgentId ||
      other.acpRegistryIconUrl !== entry.acpRegistryIconUrl ||
      other.models !== entry.models
    ) {
      return false;
    }
  }
  return true;
}

// Resolve providers per environment because default instance ids collide across environments.
export const sidebarProviderEntriesAtom = Atom.make((get) => {
  const providersByEnvironment = get(environmentPresentations.providersByEnvironmentAtom);
  const derived = deriveProviderEntriesByEnvironment(
    [...get(environmentPresentations.serverConfigsAtom)].map(
      ([environmentId, config]) =>
        [environmentId, providersByEnvironment.get(environmentId) ?? [], config.settings] as const,
    ),
  );
  const previous = Option.getOrNull(
    get.self<ReadonlyMap<string, ReadonlyMap<string, SidebarProviderEntry>>>(),
  );
  const next = new Map<string, ReadonlyMap<string, SidebarProviderEntry>>();
  let changed = previous === null || previous.size !== derived.size;
  for (const [environmentId, entries] of derived) {
    const prior = previous?.get(environmentId);
    if (prior !== undefined && sameSidebarProviderEntries(prior, entries)) {
      next.set(environmentId, prior);
    } else {
      next.set(environmentId, entries);
      changed = true;
    }
  }
  return !changed && previous !== null ? previous : next;
}).pipe(Atom.withLabel("sidebar-provider-entries"));

// Most sidebar renders, such as each environment's reconnect, leave a row's props unchanged.
const MemoSortableThreadRow = memo(SortableThreadRow);

const EMPTY_PROVIDER_ENTRIES: ReadonlyMap<string, SidebarProviderEntry> = new Map();
const EMPTY_THREADS: readonly EnvironmentThreadShell[] = [];
const EMPTY_DRAFT_IDS: readonly DraftId[] = [];

const REVEAL_ROW_CLASS_NAME =
  "flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-left text-sm text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground aria-disabled:cursor-default";
const SETTLED_SHELF_EXPANDED_KEY = "t3code:sidebar:settled-expanded";
const SNOOZED_SHELF_EXPANDED_KEY = "t3code:sidebar:snoozed-expanded";
const WORKING_SHELF_EXPANDED_KEY = "t3code:sidebar:working-expanded";

const inboxReturns = createInboxReturnTracker();
const sortSettled = createMemoizedSettledThreadSorter<EnvironmentThreadShell>();

type SidebarOptimisticDrop = {
  readonly key: string;
  readonly sourceSection: SidebarSection;
  readonly section: "pinned" | "active" | "settled";
  readonly occurredAt: string;
  readonly clearsSnooze: boolean;
  readonly order: readonly string[] | null;
  readonly keysAtDrop: ReadonlyMap<string, string | null>;
  readonly assignedKeys: ReadonlyMap<string, string>;
};

/** Keeps a group's chats in their dropped order while the order-key writes land. */
type SidebarOptimisticGroupOrder = {
  readonly groupKey: string;
  /** Member thread keys in the dropped order. */
  readonly order: readonly string[];
  readonly assignedKeys: ReadonlyMap<string, string>;
};

/** Stays in the section its rename began in, so a run or a settle does not take the typed title. */
interface SidebarRenamingRow {
  readonly key: string;
  readonly section: SidebarSection;
}

/** A group placed in a sidebar section, with its visible members in group order. */
interface SidebarGroupEntry {
  readonly key: string;
  readonly group: EnvironmentThreadGroup;
  readonly members: ReadonlyArray<EnvironmentThreadShell>;
  readonly section: SidebarGroupSection;
}

interface SidebarThreadPartitionInput {
  readonly threads: readonly EnvironmentThreadShell[];
  // Returns are tracked across every machine so a machine filter flip does
  // not read hidden threads as gone.
  readonly allThreads: readonly EnvironmentThreadShell[];
  readonly threadGroupByKey: ReadonlyMap<string, EnvironmentThreadGroup>;
  readonly soloGroupsEnabled: boolean;
  readonly optimisticGroupOrder: SidebarOptimisticGroupOrder | null;
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  /** Tasks linked environments run for a listed thread; they show under it. */
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly serverConfigs: ReadonlySet<EnvironmentId>;
  readonly connectedEnvironmentIds: readonly EnvironmentId[];
  readonly optimisticDrop: SidebarOptimisticDrop | null;
  readonly renamingRow: SidebarRenamingRow | null;
  readonly workingShelfEnabled: boolean;
  /** Boring mode: folders list active threads by the user's latest message. */
  readonly sortActiveBySend: boolean;
  // The current Home thread, which has its own fixed row instead of a list row.
  readonly homeThreadRef: ScopedThreadRef | null;
  // Snooze wakes and the Working shelf's exit grace depend on the clock, so the
  // precise snooze-wake tick and the inbox tracker's expiry version are inputs:
  // a new key repartitions without waking the root on every wall-clock minute.
  readonly clockKey: string;
}

const EMPTY_ORDER_KEYS: ReadonlyMap<string, string | null> = new Map();
const EMPTY_REORDERABLE_KEYS: ReadonlySet<string> = new Set();

function deriveSidebarReorderKeys(input: {
  readonly enabled: boolean;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly activeThreads: readonly EnvironmentThreadShell[];
  readonly workingShelfEnabled: boolean;
  readonly inboxReturnAt: (thread: EnvironmentThreadShell) => number | undefined;
  readonly draggableThreadKeys: ReadonlySet<string>;
  readonly threadByKey: ReadonlyMap<string, EnvironmentThreadShell>;
  readonly operableEnvironments: ReadonlySet<EnvironmentId>;
}) {
  if (!input.enabled) {
    return {
      pinnedKeysById: EMPTY_ORDER_KEYS,
      activeKeysById: EMPTY_ORDER_KEYS,
      reorderableKeys: EMPTY_REORDERABLE_KEYS,
    };
  }
  const pinnedKeysById = new Map(
    input.threads.map((thread) => [threadShellKey(thread), thread.pinOrderKey ?? null] as const),
  );
  const activeKeysById = new Map<string, string | null>(
    input.threads.map((thread) => [threadShellKey(thread), thread.activeOrderKey ?? null] as const),
  );
  // Hidden and filtered threads keep their keys. Reserve those slots without
  // including the rows in the visible drop order or writing to them.
  for (const thread of input.activeThreads) {
    activeKeysById.set(
      threadShellKey(thread),
      input.workingShelfEnabled
        ? inboxThreadSortKey(thread, input.inboxReturnAt(thread))
        : activeThreadSortKey(thread),
    );
  }
  const reorderableKeys = new Set<string>();
  for (const key of input.draggableThreadKeys) {
    const thread = input.threadByKey.get(key);
    if (thread && input.operableEnvironments.has(thread.environmentId)) {
      reorderableKeys.add(key);
    }
  }
  return { pinnedKeysById, activeKeysById, reorderableKeys };
}

// The Home row's status, in the same hues and filled icons as the thread rows.
const HOME_ROW_STATUS: Record<
  SidebarTopStatusKind | "action",
  {
    label: string | Msg;
    Icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }> | null;
    className: string;
  }
> = {
  working: {
    label: msg({ context: "thread status" })`Working`,
    Icon: CircleDashedIcon,
    className: "text-info",
  },
  waiting: {
    label: msg({ context: "thread status" })`Waiting`,
    Icon: null,
    className: "text-muted-foreground",
  },
  approval: {
    label: msg({ context: "thread status" })`Approval`,
    Icon: ShieldAlertFilledIcon,
    className: "text-warning-foreground",
  },
  input: {
    label: msg({ context: "thread status: waiting for the user's answer" })`Input`,
    Icon: CircleHelpFilledIcon,
    className: "text-indigo-600 dark:text-indigo-300",
  },
  action: {
    label: msg({
      context: "thread status: the agent waits until the user does something outside the thread",
    })`Needs you`,
    Icon: UserAlertFilledIcon,
    className: "text-indigo-600 dark:text-indigo-300",
  },
  request: {
    label: msg({ context: "thread status" })`Request`,
    Icon: UserFilledIcon,
    className: "text-info",
  },
  limited: {
    label: msg({ context: "thread status" })`Limited`,
    Icon: CircleAlertFilledIcon,
    className: "text-warning",
  },
  failed: {
    label: msg({ context: "thread status" })`Failed`,
    Icon: CircleAlertFilledIcon,
    className: "text-error",
  },
  woke: {
    label: msg({ context: "thread status" })`Woke`,
    Icon: AlarmClockFilledIcon,
    className: "text-info-foreground",
  },
  done: {
    label: msg({ context: "thread status" })`Done`,
    Icon: CircleCheckFilledIcon,
    className: "text-success",
  },
};

const loadProjectIconPicker = () => import("./settings/ProjectIconPickerDialog");
const ProjectIconPickerDialog = lazy(() =>
  loadProjectIconPicker().then((module) => ({ default: module.ProjectIconPickerDialog })),
);

/**
 * The fixed row for the current Home thread, above every other row. Home has
 * no project, settle, or pin affordances, so it shows its status and voice.
 */
const SidebarHomeRow = memo(function SidebarHomeRow(props: {
  threadRef: ScopedThreadRef;
  /** Shift runs on a machine other than this one; the row names it. */
  onAnotherMachine: boolean;
  isActive: boolean;
  onActivate: (threadRef: ScopedThreadRef) => void;
}) {
  const { isActive, onActivate, threadRef } = props;
  const presentation = useAtomValue(
    environmentPresentations.presentationAtom(threadRef.environmentId),
  );
  const machine =
    props.onAnotherMachine && presentation ? environmentDisplayLabel(presentation) : null;
  const thread = useThreadShell(threadRef);
  const localLastVisitedAt = useUiStateStore(
    (state) => state.threadLastVisitedAtById[scopedThreadKey(threadRef)],
  );
  const status = thread === null ? null : resolveSidebarThreadStatus(thread);
  const topStatusKind: SidebarTopStatusKind | "action" | null =
    thread === null ||
    status === null ||
    status === "connecting" ||
    status === "reconnecting" ||
    status === "offline"
      ? null
      : status === "preparing"
        ? "working"
        : status !== "ready"
          ? status
          : hasUnseenCompletion({
                ...thread,
                lastVisitedAt: resolveThreadLastVisitedAt(thread.lastVisitedAt, localLastVisitedAt),
              })
            ? "done"
            : null;
  const messages = useMessages();
  const topStatusEntry = topStatusKind === null ? null : HOME_ROW_STATUS[topStatusKind];
  const topStatus =
    topStatusEntry === null ? null : { ...topStatusEntry, label: messages(topStatusEntry.label) };
  const voice = useShiftVoice(threadRef);
  const activate = () => onActivate(threadRef);
  return (
    <li className="list-none">
      <div
        role="button"
        tabIndex={0}
        aria-label={[machine ? `Shift on ${machine}` : "Shift", topStatus?.label]
          .filter(Boolean)
          .join(", ")}
        aria-current={isActive ? "page" : undefined}
        data-testid="sidebar-home-row"
        className={cn(
          "flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-left text-sm font-medium outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          isActive
            ? "bg-sidebar-row-active text-sidebar-foreground"
            : "text-sidebar-foreground hover:bg-sidebar-row-hover",
        )}
        onClick={activate}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          activate();
        }}
      >
        <ShiftKeyIcon aria-hidden className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate">
          Shift
          {machine ? <span className="ms-1.5 text-muted-foreground">{machine}</span> : null}
        </span>
        {topStatus ? (
          <span
            className={cn(
              "inline-flex shrink-0 items-center gap-1 text-xs font-medium",
              topStatus.className,
            )}
          >
            {topStatus.Icon ? <topStatus.Icon aria-hidden className="size-3.5 shrink-0" /> : null}
            <span role="status">{topStatus.label}</span>
          </span>
        ) : null}
        <ShiftVoiceButton voice={voice} />
      </div>
    </li>
  );
});

function scrollSidebarToTop(content: HTMLElement | null) {
  content?.closest("[data-slot=scroll-area-viewport]")?.scrollTo({ top: 0 });
}

function threadShellKey(thread: Pick<SidebarThreadSummary, "environmentId" | "id">): string {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

/** A selected thread can lose its row, as in a collapsed group. Bulk actions must leave it alone. */
function selectedListedThreadKeys(listedThreadKeys: readonly string[]): string[] {
  const { selectedThreadKeys } = useThreadSelectionStore.getState();
  return [...availableSelectedKeys(selectedThreadKeys, new Set(listedThreadKeys))];
}

const NO_DRAGGED_ORDER: readonly string[] = [];
const NO_DRAGGED_ORDERS: {
  readonly settledOrder: readonly string[];
  readonly activeOrder: readonly string[] | undefined;
} = { settledOrder: NO_DRAGGED_ORDER, activeOrder: undefined };

// Where the dragged row would sort if dropped on the settled shelf or into the
// Active tree; the strategy previews those slots. Chats use activity order, so
// the Active preview is the tree rebuilt with the lifted row, not the slot under
// the pointer. Ids may include a project heading the drop would create.
function resolveDraggedOrders(input: {
  readonly drag: { readonly activeKey: string; readonly occurredAt: string };
  readonly threadByKey: ReadonlyMap<string, EnvironmentThreadShell>;
  readonly settledThreads: readonly EnvironmentThreadShell[];
  readonly activeThreads: readonly EnvironmentThreadShell[];
  readonly buildActiveTree: (
    ungrouped: readonly EnvironmentThreadShell[],
  ) => ReadonlyArray<SidebarTreeEntry<EnvironmentThreadShell>>;
}): typeof NO_DRAGGED_ORDERS {
  const { drag, threadByKey, settledThreads, activeThreads, buildActiveTree } = input;
  const thread = threadByKey.get(drag.activeKey);
  if (thread === undefined) return NO_DRAGGED_ORDERS;
  const others = (list: readonly EnvironmentThreadShell[]) =>
    list.filter((candidate) => threadShellKey(candidate) !== drag.activeKey);
  return {
    settledOrder: sortSettledThreads([
      ...others(settledThreads),
      applySidebarThreadDrop(thread, "settled", drag.occurredAt),
    ]).map(threadShellKey),
    activeOrder: buildActiveTree([
      ...others(activeThreads),
      applySidebarThreadDrop(thread, "active", drag.occurredAt),
    ]).map((entry) => sidebarListItemId(sidebarTreeEntryItem(entry))),
  };
}

function sidebarTreeEntryItem(entry: SidebarTreeEntry<EnvironmentThreadShell>): SidebarListItem {
  switch (entry.kind) {
    case "project-heading":
      return { kind: "project-heading", key: entry.projectKey };
    case "group":
      return { kind: "group", key: entry.groupKey, section: "active" };
    case "thread":
      return {
        kind: "thread",
        key: threadShellKey(entry.thread),
        section: "active",
        groupKey: entry.groupKey,
        soloGroupKey: entry.soloGroupKey ?? null,
      };
  }
}

const sidebarThreadGroupKeyOf = (thread: EnvironmentThreadShell) =>
  thread.groupId === null
    ? null
    : threadGroupKey({ environmentId: thread.environmentId, groupId: thread.groupId });
/**
 * The drop line's spot in the list, from the rows at rest (they hold still
 * during an in-place rearrange). It starts where the target row's content does.
 */
function measureArrangeLine(
  list: HTMLElement | null,
  line: NonNullable<SidebarArrangement["line"]>,
): { readonly top: number; readonly left: number } | null {
  const id = "beforeId" in line ? line.beforeId : line.afterId;
  const row = list?.querySelector<HTMLElement>(
    `[data-sidebar-item="${globalThis.CSS.escape(id)}"]`,
  );
  if (!list || !row) return null;
  const listRect = list.getBoundingClientRect();
  const rowRect = row.getBoundingClientRect();
  const scale = list.offsetWidth > 0 ? listRect.width / list.offsetWidth : 1;
  const edge = "beforeId" in line ? rowRect.top : rowRect.bottom;
  const inset = Number(row.dataset.sidebarItemInset ?? 0);
  return { top: (edge - listRect.top) / scale, left: inset };
}

// Its own namespace in projectExpandedById, apart from the legacy sidebar's keys.
const activeTreeProjectExpansionKey = (projectKey: string) => `active-tree:${projectKey}`;

function routeThreadOnly(
  threads: readonly EnvironmentThreadShell[],
  routeThreadKey: string | null,
): readonly EnvironmentThreadShell[] {
  if (routeThreadKey === null) return EMPTY_THREADS;
  const routeThread = threads.find((thread) => threadShellKey(thread) === routeThreadKey);
  return routeThread === undefined ? EMPTY_THREADS : [routeThread];
}

// Separate hooks cache maps independently of later Sidebar hooks and preserve dnd-kit inputs.
function useSidebarThreads(input: {
  readonly projectScopeKey: string | null;
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly serverConfigs: ReadonlySet<EnvironmentId>;
  readonly connectedEnvironmentIds: readonly EnvironmentId[];
  readonly optimisticDrop: SidebarOptimisticDrop | null;
  readonly optimisticGroupOrder: SidebarOptimisticGroupOrder | null;
  readonly renamingRow: SidebarRenamingRow | null;
  /** The open draft's project, so a collapsed project opens for it too. */
  readonly routeDraftProject: { readonly environmentId: string; readonly projectId: string } | null;
  readonly environmentScopeId: EnvironmentId | null;
  readonly projectGroups: readonly SidebarProjectSnapshot[];
  /** Threads on the filtered machine; `allThreads` ignores the machine filter. */
  readonly threads: readonly EnvironmentThreadShell[];
  readonly allThreads: readonly EnvironmentThreadShell[];
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly routeRowThreadKey: string | null;
  readonly departingThreadKey: string | null;
  // Set in boring mode: the project groups to fold active threads into, in order.
  readonly folderGroups: readonly SidebarProjectSnapshot[] | null;
  // Keeps folders with no active threads, so a project the user filtered to or pinned can start one.
  readonly keepEmptyFolders: (group: SidebarProjectSnapshot) => boolean;
  readonly homeThreadRef: ScopedThreadRef | null;
}) {
  const {
    homeThreadRef,
    projectScopeKey,
    scopedProjectKeys,
    serverConfigs,
    connectedEnvironmentIds,
    optimisticDrop,
    optimisticGroupOrder,
    renamingRow,
    routeDraftProject,
    environmentScopeId,
    projectGroups,
    threads,
    allThreads,
    delegatedUnderParent,
    routeRowThreadKey,
    departingThreadKey,
    folderGroups,
    keepEmptyFolders: keepEmpty,
  } = input;
  const allThreadGroups = useThreadGroups();
  // The machine filter hides other machines' groups as well as their threads.
  const threadGroupByKey = indexThreadGroups(
    environmentScopeId === null
      ? allThreadGroups
      : allThreadGroups.filter((group) => group.environmentId === environmentScopeId),
  );
  const shelfRouteThreadKey = routeRowThreadKey === departingThreadKey ? null : routeRowThreadKey;
  // Folders already separate the work, so boring mode has no Working shelf.
  const workingShelfEnabled =
    useClientSettings((s) => s.sidebarWorkingShelfEnabled) && folderGroups === null;
  const soloGroupsEnabled = useClientSettings((s) => s.sidebarSoloGroupsEnabled);
  const groupOrder = useUiStateStore((store) => store.groupOrder);
  const inboxReturnsVersion = useSyncExternalStore(
    inboxReturns.subscribe,
    inboxReturns.getSnapshot,
  );
  // Minute-quantized clocks would delay second-precise snooze wakes by up to a minute.
  // Snoozed groups wake on the same tick as snoozed chats.
  const snoozeWakeClock = useSnoozeWakeClock([...threads, ...threadGroupByKey.values()]);
  const [settledShelfExpanded, setSettledShelfExpanded] = useLocalStorage(
    SETTLED_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  const [snoozedShelfExpanded, setSnoozedShelfExpanded] = useLocalStorage(
    SNOOZED_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  const [workingShelfExpanded, setWorkingShelfExpanded] = useLocalStorage(
    WORKING_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  // The settled tail restarts whenever the machine or project scope changes.
  const settledScopeKey = `${environmentScopeId ?? "all"}|${projectScopeKey ?? "all"}`;
  // Shared with the old per-project sidebar, so folders keep their open state.
  const projectExpandedById = useUiStateStore((store) => store.projectExpandedById);
  const setProjectExpanded = useUiStateStore((store) => store.setProjectExpanded);
  const [showAllFolderKeys, setShowAllFolderKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [settledTail, setSettledTail] = useState({
    scopeKey: settledScopeKey,
    count: THREAD_LIST_SETTLED_INITIAL_COUNT,
  });
  if (settledTail.scopeKey !== settledScopeKey) {
    setSettledTail({ scopeKey: settledScopeKey, count: THREAD_LIST_SETTLED_INITIAL_COUNT });
  }
  const settledVisibleCount =
    settledTail.scopeKey === settledScopeKey
      ? settledTail.count
      : THREAD_LIST_SETTLED_INITIAL_COUNT;

  const partition = partitionSidebarThreads({
    threads,
    allThreads,
    threadGroupByKey,
    soloGroupsEnabled,
    optimisticGroupOrder,
    scopedProjectKeys,
    delegatedUnderParent,
    serverConfigs,
    connectedEnvironmentIds,
    optimisticDrop,
    renamingRow,
    workingShelfEnabled,
    sortActiveBySend: folderGroups !== null,
    homeThreadRef,
    clockKey: `${snoozeWakeClock}:${inboxReturnsVersion}`,
  });

  const {
    pinnedThreads,
    activeThreads,
    workingThreads,
    snoozedThreads,
    settledThreads,
    pinnedGroups,
    activeGroups,
    snoozedGroups,
    settledGroups,
    groupedThreads,
    groupKeyByThreadKey,
  } = partition;
  // Older settled threads load in pages; the shelf lists them only as far as they are loaded.
  const olderSettledShelf = useOlderSettledShelf({
    scopes: resolveOlderSettledScopes({
      environmentIds: [...serverConfigs.keys()],
      scopedProjectKeys,
    }),
    expanded: settledShelfExpanded,
    visibleCount: settledVisibleCount,
  });
  const shelves = deriveThreadListShelves({
    workingThreads,
    snoozedThreads,
    settledThreads,
    workingShelfExpanded,
    snoozedShelfExpanded,
    settledShelfExpanded,
    workingRouteThreadKey: routeRowThreadKey,
    parkedRouteThreadKey: shelfRouteThreadKey,
    settledLimit: settledVisibleCount,
    isListedSettled: olderSettledShelf.isListed,
    unloadedSettledCount: olderSettledShelf.unloadedCount(partition.visibleThreads),
  });
  const olderSettledFailed = useOlderSettledShelfGrowth(
    olderSettledShelf,
    shelves.listedSettledThreads,
  );
  const {
    settledCount,
    hiddenSettledCount,
    renderedSettledThreads,
    visibleSnoozedThreads,
    visibleWorkingThreads,
  } = shelves;
  // Groups: expansion persists per group. Navigating into a group's chat
  // opens the group once (written to the preference), so the user can still
  // collapse it afterwards.
  const groupExpandedById = useUiStateStore((store) => store.groupExpandedById);
  const setGroupExpanded = useUiStateStore((store) => store.setGroupExpanded);
  const routeGroupKey = resolveForcedOpenGroupKey({
    routeThreadKey: routeRowThreadKey,
    groupKeyByThreadKey,
  });
  const lastRouteGroupKeyRef = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the router: entering a group's chat persists that group open once, and the user can still collapse it
  useLayoutEffect(() => {
    if (routeGroupKey !== null && routeGroupKey !== lastRouteGroupKeyRef.current) {
      setGroupExpanded(routeGroupKey, true);
    }
    lastRouteGroupKeyRef.current = routeGroupKey;
  }, [lastRouteGroupKeyRef, routeGroupKey, setGroupExpanded]);
  // Snoozed and Settled groups start collapsed; toggles there are
  // session-only so the persisted Active choice is never overwritten.
  const parkedGroupKeys = new Set([...snoozedGroups, ...settledGroups].map((entry) => entry.key));
  const [parkedGroupExpanded, setParkedGroupExpanded] = useState<ReadonlyMap<string, boolean>>(
    () => new Map(),
  );
  const isGroupExpanded = (groupKey: string) =>
    resolveSidebarGroupExpanded({
      groupKey,
      parked: parkedGroupKeys.has(groupKey),
      persisted: resolveGroupExpanded(groupExpandedById, groupKey, { forced: false }),
      parkedOverride: parkedGroupExpanded.get(groupKey),
      routeGroupKey,
    });
  const toggleGroupExpanded = (groupKey: string, expanded: boolean) => {
    if (parkedGroupKeys.has(groupKey)) {
      setParkedGroupExpanded((current) => new Map(current).set(groupKey, expanded));
    } else {
      setGroupExpanded(groupKey, expanded);
    }
  };
  // Tree headings name logical projects, the same keys the project scope uses.
  const logicalProjectKeyByPhysicalKey = new Map<string, string>(
    projectGroups.flatMap((group) =>
      group.memberProjects.map(
        (project) => [`${project.environmentId}:${project.id}`, group.projectKey] as const,
      ),
    ),
  );
  const treeProjectKeyOf = (item: {
    readonly environmentId: string;
    readonly projectId: string;
  }) => {
    const physicalKey = `${item.environmentId}:${item.projectId}`;
    return logicalProjectKeyByPhysicalKey.get(physicalKey) ?? physicalKey;
  };
  const isProjectCollapsed = (projectKey: string) =>
    projectExpandedById[activeTreeProjectExpansionKey(projectKey)] === false;
  const toggleProjectCollapsed = (projectKey: string, collapsed: boolean) =>
    setProjectExpanded(activeTreeProjectExpansionKey(projectKey), !collapsed);
  // Opening a chat or draft in a collapsed project opens the project once.
  const routeThread =
    routeRowThreadKey === null
      ? undefined
      : threads.find((thread) => threadShellKey(thread) === routeRowThreadKey);
  const routeProjectKey =
    routeThread !== undefined
      ? treeProjectKeyOf(routeThread)
      : routeDraftProject === null
        ? null
        : treeProjectKeyOf(routeDraftProject);
  const lastRouteProjectKeyRef = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the router: opening a chat in a collapsed project persists the project open once
  useLayoutEffect(() => {
    if (routeProjectKey !== null && routeProjectKey !== lastRouteProjectKeyRef.current) {
      setProjectExpanded(activeTreeProjectExpansionKey(routeProjectKey), true);
    }
    lastRouteProjectKeyRef.current = routeProjectKey;
  }, [lastRouteProjectKeyRef, routeProjectKey, setProjectExpanded]);
  const projectOrder = projectGroups.map((project) => project.projectKey);
  const buildActiveTree = (ungrouped: readonly EnvironmentThreadShell[]) =>
    buildSidebarActiveTree({
      ungrouped,
      groups: activeGroups,
      projectOrder,
      unitOrder: groupOrder,
      projectKeyOf: treeProjectKeyOf,
      threadKeyOf: threadShellKey,
      groupKeyOf: sidebarThreadGroupKeyOf,
      isExpanded: isGroupExpanded,
      isProjectCollapsed,
    });
  const activeTree = buildActiveTree(activeThreads);
  // Rendered thread rows of the Active tree, in tree order.
  const activeTreeThreads = activeTree.flatMap((entry) =>
    entry.kind === "thread" ? [entry.thread] : [],
  );
  // Group rows of the parked sections. A collapsed shelf hides its groups,
  // except the one holding the open chat, like its thread rows.
  const shownGroups = (entries: readonly SidebarGroupEntry[], shelfExpanded: boolean) =>
    entries
      .filter((entry) => shelfExpanded || entry.key === routeGroupKey)
      .map((entry) => ({
        entry,
        renderedMembers: isGroupExpanded(entry.key) ? entry.members : EMPTY_THREADS,
      }));
  const shownGroupsBySection = {
    pinned: shownGroups(pinnedGroups, true),
    snoozed: shownGroups(snoozedGroups, snoozedShelfExpanded),
    settled: shownGroups(settledGroups, settledShelfExpanded),
  };
  // Only rendered thread rows, in render order: jump hints, traversal and
  // shift-select all walk this list.
  const projectFolders =
    folderGroups === null
      ? null
      : groupSidebarThreadsByProject(
          folderGroups,
          // Folders have no group rows, so active groups' chats sit in their folders as threads.
          sortWorkingThreadsBySend([
            ...activeThreads,
            ...activeGroups.flatMap((entry) => entry.members),
          ]),
          keepEmpty,
        ).map((folder) => {
          const collapsed = !resolveProjectExpanded(
            projectExpandedById,
            sidebarFolderExpansionKeys(folder.group),
          );
          const showAll = !collapsed && showAllFolderKeys.has(folder.group.projectKey);
          // A closed folder previews nothing; either way the open thread stays listed.
          const previewCount = collapsed ? 0 : PROJECT_FOLDER_PREVIEW_COUNT;
          const tail = folder.threads.slice(previewCount);
          const hidden = tail.filter((thread) => threadShellKey(thread) !== routeRowThreadKey);
          const listsAll = showAll || hidden.length === 0;
          return {
            group: folder.group,
            collapsed,
            threads: listsAll
              ? folder.threads
              : [
                  ...folder.threads.slice(0, previewCount),
                  ...routeThreadOnly(tail, routeRowThreadKey),
                ],
            hiddenThreads: listsAll ? EMPTY_THREADS : hidden,
            canShowLess: showAll && hidden.length > 0,
          };
        });
  const orderedThreads = [
    ...shownGroupsBySection.pinned.flatMap((shown) => shown.renderedMembers),
    ...pinnedThreads,
    ...(projectFolders === null
      ? activeTreeThreads
      : projectFolders.flatMap((folder) => folder.threads)),
    ...visibleWorkingThreads,
    ...shownGroupsBySection.snoozed.flatMap((shown) => shown.renderedMembers),
    ...visibleSnoozedThreads,
    ...shownGroupsBySection.settled.flatMap((shown) => shown.renderedMembers),
    ...renderedSettledThreads,
  ];
  const sectionByThreadKey = new Map<string, SidebarSection>();
  for (const [list, section] of [
    [pinnedThreads, "pinned"],
    [activeThreads, "active"],
    [workingThreads, "working"],
    [snoozedThreads, "snoozed"],
    [settledThreads, "settled"],
  ] as const) {
    for (const thread of list) sectionByThreadKey.set(threadShellKey(thread), section);
  }
  return {
    ...partition,
    workingShelfEnabled,
    threads,
    threadGroupByKey,
    soloGroupsEnabled,
    groupExpandedById,
    setGroupExpanded,
    searchableThreads: [
      ...pinnedThreads,
      ...activeThreads,
      ...workingThreads,
      ...snoozedThreads,
      ...settledThreads,
      ...groupedThreads,
    ],
    sidebarThreadCount:
      pinnedThreads.length +
      activeThreads.length +
      workingThreads.length +
      snoozedThreads.length +
      settledCount +
      groupedThreads.length,
    settledVisibleCount,
    settledCount,
    olderSettledShelf,
    olderSettledFailed,
    hiddenSettledCount,
    showMoreSettled: () =>
      setSettledTail((current) => ({
        scopeKey: current.scopeKey,
        count: current.count + THREAD_LIST_SETTLED_PAGE_COUNT,
      })),
    settledShelfExpanded,
    toggleSettledShelf: () => setSettledShelfExpanded((value) => !value),
    snoozedShelfExpanded,
    toggleSnoozedShelf: () => setSnoozedShelfExpanded((value) => !value),
    workingShelfExpanded,
    toggleWorkingShelf: () => setWorkingShelfExpanded((value) => !value),
    projectFolders,
    toggleProjectFolder: (group: SidebarProjectSnapshot) => {
      const keys = sidebarFolderExpansionKeys(group);
      setProjectExpanded(keys, !resolveProjectExpanded(projectExpandedById, keys));
    },
    toggleProjectFolderShowAll: (projectKey: string) =>
      setShowAllFolderKeys((current) => {
        const next = new Set(current);
        if (!next.delete(projectKey)) next.add(projectKey);
        return next;
      }),
    renderedSettledThreads,
    visibleSnoozedThreads,
    visibleWorkingThreads,
    isGroupExpanded,
    toggleGroupExpanded,
    isProjectCollapsed,
    toggleProjectCollapsed,
    treeProjectKeyOf,
    buildActiveTree,
    activeTree,
    shownGroupsBySection,
    groupEntryByKey: new Map(
      [...pinnedGroups, ...activeGroups, ...snoozedGroups, ...settledGroups].map(
        (entry) => [entry.key, entry] as const,
      ),
    ),
    orderedThreadKeys: orderedThreads.map(threadShellKey),
    threadByKey: new Map(orderedThreads.map((thread) => [threadShellKey(thread), thread] as const)),
    settledThreadKeys: new Set(settledThreads.map(threadShellKey)),
    snoozedThreadKeys: new Set(snoozedThreads.map(threadShellKey)),
    sectionByThreadKey,
    pinnedKeys: pinnedThreads.map(threadShellKey),
    activeKeys: activeThreads.map(threadShellKey),
  };
}

function partitionSidebarThreads(input: SidebarThreadPartitionInput) {
  const {
    threads,
    allThreads,
    threadGroupByKey,
    soloGroupsEnabled,
    optimisticGroupOrder,
    scopedProjectKeys,
    delegatedUnderParent,
    serverConfigs,
    optimisticDrop,
    renamingRow,
    workingShelfEnabled,
    sortActiveBySend,
    homeThreadRef,
  } = input;
  const preciseNow = new Date().toISOString();
  const visible = withoutHomeThread(
    filterVisibleThreadListThreads(threads, { scopedProjectKeys, delegatedUnderParent }),
    homeThreadRef,
  );
  // Membership wins: a chat in a known group renders under its group, and
  // only the group's own pin/snooze/settle place it.
  const { ungrouped, byGroup } = partitionThreadsByGroup({
    threads: visible,
    groups: threadGroupByKey,
    showSingleThreadGroups: soloGroupsEnabled,
  });
  const inboxObservation = inboxReturns.observe(workingShelfEnabled ? allThreads : null);
  // Availability gates dragging only; sorting stays consistent across clients.
  const partition = partitionThreadList({
    threads: ungrouped,
    now: preciseNow,
    workingShelfEnabled,
    sortActiveBySend,
    isWorking: inboxObservation.isWorking,
    inboxReturnAt: inboxObservation.returnedAt,
    sortSettled,
    heldRow: renamingRow,
    overrideThread:
      optimisticDrop === null
        ? undefined
        : (thread, threadKey) => {
            if (optimisticDrop.key !== threadKey) return null;
            const projected = applySidebarThreadDrop(
              thread,
              optimisticDrop.section,
              optimisticDrop.occurredAt,
              optimisticDrop.assignedKeys.get(threadKey),
            );
            const section: SidebarSection =
              optimisticDrop.section === "pinned"
                ? "pinned"
                : optimisticDrop.section === "settled"
                  ? "settled"
                  : workingShelfEnabled && isThreadWorking(projected)
                    ? "working"
                    : "active";
            return {
              section,
              thread: optimisticDrop.clearsSnooze
                ? projected
                : { ...projected, snoozedAt: thread.snoozedAt, snoozedUntil: thread.snoozedUntil },
            };
          },
  });
  // Chats use activity order inside their project or group, so they have no manual slot.
  const draggableThreadKeys = resolveSidebarReorderableThreadKeys({
    threads: partition.visibleThreads,
    serverConfigs,
    connectedEnvironmentIds: input.connectedEnvironmentIds,
  });
  const sectionGroups: Record<SidebarGroupSection, SidebarGroupEntry[]> = {
    pinned: [],
    active: [],
    snoozed: [],
    settled: [],
  };
  const groupedThreads: EnvironmentThreadShell[] = [];
  const groupKeyByThreadKey = new Map<string, string>();
  for (const [key, canonicalMembers] of byGroup) {
    const group = threadGroupByKey.get(key)!;
    const members =
      optimisticGroupOrder?.groupKey === key
        ? orderItemsByPreferredIds({
            items: canonicalMembers,
            preferredIds: optimisticGroupOrder.order,
            getId: threadShellKey,
          })
        : canonicalMembers;
    const section = resolveSidebarGroupSection({ group, members, now: preciseNow });
    sectionGroups[section].push({ key, group, members, section });
    for (const member of members) {
      groupedThreads.push(member);
      groupKeyByThreadKey.set(threadShellKey(member), key);
    }
  }
  const newestMemberMs = (entry: SidebarGroupEntry) =>
    Math.max(...entry.members.map(sidebarActivityMs));
  return {
    pinnedThreads:
      optimisticDrop?.section !== "pinned" || optimisticDrop.order === null
        ? partition.pinnedThreads
        : orderItemsByPreferredIds({
            items: partition.pinnedThreads,
            preferredIds: optimisticDrop.order,
            getId: threadShellKey,
          }),
    draggableThreadKeys,
    activeThreads:
      optimisticDrop?.section !== "active" || optimisticDrop.order === null
        ? partition.activeThreads
        : orderItemsByPreferredIds({
            items: partition.activeThreads,
            preferredIds: optimisticDrop.order,
            getId: threadShellKey,
          }),
    workingThreads: partition.workingThreads,
    snoozedThreads: partition.snoozedThreads,
    settledThreads: partition.settledThreads,
    // Grouped chats count as visible too.
    visibleThreads: visible,
    snoozeNow: preciseNow,
    // Groups have no pin order key: newest pin first, above keyed chats.
    pinnedGroups: sectionGroups.pinned.toSorted(
      (left, right) =>
        firstValidTimestampMs(right.group.pinnedAt) - firstValidTimestampMs(left.group.pinnedAt),
    ),
    activeGroups: sectionGroups.active,
    snoozedGroups: sectionGroups.snoozed.toSorted(
      (left, right) =>
        firstValidTimestampMs(left.group.snoozedUntil) -
        firstValidTimestampMs(right.group.snoozedUntil),
    ),
    settledGroups: sectionGroups.settled
      .map((entry) => ({
        entry,
        at: groupSettleStampMs(entry.group, entry.members) ?? newestMemberMs(entry),
      }))
      .toSorted((left, right) => right.at - left.at)
      .map(({ entry }) => entry),
    groupedThreads,
    groupKeyByThreadKey,
    inboxReturnAt: inboxObservation.returnedAt,
  };
}

function isOptimisticDropReleased(input: {
  readonly optimisticDrop: SidebarOptimisticDrop;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly pinnedKeys: readonly string[];
  readonly activeKeys: readonly string[];
  readonly now: string;
}): boolean {
  const { optimisticDrop, threads, pinnedKeys, activeKeys, now } = input;
  const canonicalByKey = new Map(
    threads.map((thread) => [
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      thread,
    ]),
  );
  const thread = canonicalByKey.get(optimisticDrop.key);
  if (thread === undefined || thread.archivedAt !== null) {
    return true;
  }
  const canonicalSection = effectiveSnoozed(thread, { now })
    ? "snoozed"
    : thread.settledOverride === "settled"
      ? "settled"
      : thread.pinnedAt != null
        ? "pinned"
        : "active";
  if (
    canonicalSection !== optimisticDrop.sourceSection &&
    canonicalSection !== optimisticDrop.section
  ) {
    return true;
  }
  if (optimisticDrop.order === null) {
    // Settle emits unpin/unsnooze too; hold projected fields and sort times until the whole move completes.
    if (
      canonicalSection === optimisticDrop.section &&
      thread.pinnedAt == null &&
      (!optimisticDrop.clearsSnooze || thread.snoozedUntil == null)
    ) {
      return true;
    }
    return false;
  }
  if (canonicalSection !== optimisticDrop.section) return false;
  if (optimisticDrop.clearsSnooze && thread.snoozedUntil != null) return false;
  const destinationKeys = optimisticDrop.section === "pinned" ? pinnedKeys : activeKeys;
  const canonicalDestination = destinationKeys.flatMap((key) => {
    const canonical = canonicalByKey.get(key);
    return canonical === undefined ? [] : [canonical];
  });
  const keyByThread = new Map(
    canonicalDestination.map((thread) => [
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      (optimisticDrop.section === "pinned" ? thread.pinOrderKey : thread.activeOrderKey) ?? null,
    ]),
  );
  const heldOrder = optimisticDrop.order;
  const heldKeys = new Set(heldOrder);
  const membershipChanged =
    destinationKeys.length !== heldOrder.length ||
    destinationKeys.some((key) => !heldKeys.has(key));
  const foreignKeyLanded = destinationKeys.some((threadKey) => {
    const currentKey = keyByThread.get(threadKey) ?? null;
    if (currentKey === (optimisticDrop.keysAtDrop.get(threadKey) ?? null)) return false;
    return currentKey !== optimisticDrop.assignedKeys.get(threadKey);
  });
  const allAssignmentsLanded = [...optimisticDrop.assignedKeys].every(
    ([threadKey, orderKey]) => keyByThread.get(threadKey) === orderKey,
  );
  return membershipChanged || foreignKeyLanded || allAssignmentsLanded;
}

// The group order hold ends once its members change or every key write lands.
function isOptimisticGroupOrderReleased(input: {
  readonly optimisticGroupOrder: SidebarOptimisticGroupOrder;
  readonly groupEntryByKey: ReadonlyMap<string, SidebarGroupEntry>;
  readonly threads: readonly EnvironmentThreadShell[];
}): boolean {
  const { optimisticGroupOrder, groupEntryByKey, threads } = input;
  const members = groupEntryByKey.get(optimisticGroupOrder.groupKey)?.members;
  const memberKeys = new Set((members ?? []).map(threadShellKey));
  const membershipChanged =
    memberKeys.size !== optimisticGroupOrder.order.length ||
    optimisticGroupOrder.order.some((key) => !memberKeys.has(key));
  const groupOrderKeyByThread = new Map(
    threads.map((thread) => [threadShellKey(thread), thread.groupOrderKey ?? null]),
  );
  const allAssignmentsLanded = [...optimisticGroupOrder.assignedKeys].every(
    ([threadKey, orderKey]) => groupOrderKeyByThread.get(threadKey) === orderKey,
  );
  return membershipChanged || allAssignmentsLanded;
}

// Sidebar() is large enough that the compiler cannot prove its local maps stay
// unmutated; built inside a hook they reach it frozen and cached.
function useSidebarLookups(
  environmentScopeId: EnvironmentId | null,
  excludedEnvironmentIds: ReadonlySet<EnvironmentId>,
) {
  const messages = useMessages();
  const allProjects = useProjects();
  const projectOrder = useUiStateStore((store) => store.projectOrder);
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environments = useEnvironmentIdentities();
  const allServerConfigs = useServerConfigEnvironmentIds();
  // Ctrl reads group capabilities and Home's folder per machine.
  const serverConfigById = useServerConfigs();
  const serverConfigs =
    excludedEnvironmentIds.size === 0
      ? allServerConfigs
      : new Set([...allServerConfigs].filter((id) => !excludedEnvironmentIds.has(id)));
  const providerEntriesByEnvironment = useAtomValue(sidebarProviderEntriesAtom);
  const homeWorkspaceRoot = useAtomValue(
    primaryServerConfigAtom,
    (config) => config?.homeWorkspaceRoot ?? null,
  );
  // Ctrl's machine picker and upstream's environment filter both narrow the list.
  const projects = allProjects.filter(
    (project) =>
      (environmentScopeId === null || project.environmentId === environmentScopeId) &&
      !excludedEnvironmentIds.has(project.environmentId),
  );
  const projectIconFallbacksByKey = useAtomValue(
    projectIconFallbacksByKeyAtom(projectGroupingSettings),
  );
  const environmentLabelById = new Map(
    environments.map((environment) => [environment.environmentId, environment.label] as const),
  );
  // Ctrl's sidebar always follows the manual project order, scoped to the
  // filtered machine; New thread defaults to its top project.
  const orderedProjects = orderSidebarProjects(projects, projectOrder);
  const projectGroups = buildSidebarProjectSnapshots(
    {
      projects: orderedProjects,
      groupScratchProjects: true,
      settings: projectGroupingSettings,
      primaryEnvironmentId,
      resolveEnvironmentLabel: (environmentId) => environmentLabelById.get(environmentId) ?? null,
    },
    messages,
  );
  const projectByKey = new Map(
    projects.map((project) => [`${project.environmentId}:${project.id}`, project] as const),
  );
  const projectDisplayNameByKey = projectDisplayNamesByKey(
    projects,
    projectGroups.map((group) => ({
      key: group.projectKey,
      label: group.displayName,
      memberProjectRefs: group.memberProjectRefs,
    })),
  );
  const projectGroupByScopeKey = new Map(
    projectGroups.map((project) => [project.projectKey, project] as const),
  );
  // Home's folder is not a project to scope to.
  const scopeMenuGroups = pickableProjectGroups(projectGroups).filter(
    (project) =>
      homeWorkspaceRoot === null ||
      !project.memberProjects.some(
        (member) =>
          member.environmentId === primaryEnvironmentId && isHomeProject(member, homeWorkspaceRoot),
      ),
  );
  return {
    environments,
    projects,
    orderedProjects,
    serverConfigs,
    serverConfigById,
    projectGroups,
    environmentLabelById,
    providerEntriesByEnvironment,
    projectByKey,
    projectDisplayNameByKey,
    projectGroupByScopeKey,
    projectIconFallbacksByKey,
    scopeMenuGroups,
  };
}

function canOperateThreads(
  threads: ReadonlyArray<Pick<SidebarThreadSummary, "environmentId">>,
  triage = false,
): boolean {
  return threads.every((thread) =>
    triage
      ? threadTriagePermitted(thread.environmentId)
      : readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
  );
}

function checkThreadOperations(
  threads: ReadonlyArray<Pick<SidebarThreadSummary, "environmentId">>,
  triage = false,
  m: M,
): boolean {
  if (canOperateThreads(threads, triage)) return true;
  toastManager.add({
    type: "error",
    title: m(msg("Thread action unavailable")),
    description: m(msg("This connection cannot change one or more selected threads.")),
  });
  return false;
}

const SIDEBAR_DRAG_DISTANCE = 6;

// dnd-kit's 20% edge zone at full speed runs the list away while the pointer rests near the bottom.
const SIDEBAR_AUTO_SCROLL: AutoScrollOptions = { threshold: { x: 0, y: 0.05 }, acceleration: 3 };

const SIDEBAR_DRAG_LABEL_HEIGHT = 24;

// Continuations that outlive a render read the open thread from the router.
function readRouteThreadKey(router: AnyRouter): string | null {
  const target = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
  const draft =
    target?.kind === "draft"
      ? useComposerDraftStore.getState().getDraftSession(target.draftId)
      : null;
  const ref = resolveActiveThreadRouteRef(target, draft);
  return ref === null ? null : scopedThreadKey(ref);
}

export default function Sidebar({ routeReveal }: { routeReveal: SidebarRouteReveal }) {
  const gt = useGT();
  const messages = useMessages();
  const environments = useEnvironmentIdentities();
  const storedEnvironmentScopeId = useUiStateStore((store) => store.sidebarEnvironmentScopeId);
  const setStoredEnvironmentScopeId = useUiStateStore(
    (store) => store.setSidebarEnvironmentScopeId,
  );
  const environmentScopeId = resolveSidebarEnvironmentScope(environments, storedEnvironmentScopeId);
  const excludedIds = useUiStateStore((store) => store.sidebarExcludedEnvironmentIds);
  const excludedEnvironmentIds = new Set(excludedIds);
  const {
    projects,
    orderedProjects,
    serverConfigs,
    serverConfigById,
    projectGroups,
    environmentLabelById,
    providerEntriesByEnvironment,
    projectByKey,
    projectDisplayNameByKey,
    projectGroupByScopeKey,
    projectIconFallbacksByKey,
    scopeMenuGroups,
  } = useSidebarLookups(environmentScopeId, excludedEnvironmentIds);
  const delegatedUnderParent = useDelegatedUnderParent();
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const composerRef = useComposerHandleContext();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const confirmThreadDelete = useClientSettings((s) => s.confirmThreadDelete);
  const confirmThreadArchive = useClientSettings((s) => s.confirmThreadArchive);
  const timestampFormat = useClientSettings((s) => s.timestampFormat);
  const threadPopoutWindowsEnabled = useClientSettings((s) => s.threadPopoutWindowsEnabled);
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const {
    settleThread,
    unsettleThread,
    snoozeThread,
    unsnoozeThread,
    pinThread,
    unpinThread,
    confirmAndUnpinThread,
    requestThreadsUnpinConfirmation,
    turnThreadIntoProject,
    reorderPinnedThread,
    reorderActiveThread,
    markThreadUnread,
    archiveThread,
    deleteThread,
  } = useThreadActions();
  const groupActions = useThreadGroupActions();
  const moveChatsToProject = useMoveChatsToProject();
  const { scratchWorkspaceRootFor } = useScratchProject();
  const projectMoveTargets = (environmentId: EnvironmentId) =>
    moveToProjectCandidates({
      projects,
      environmentId,
      displayName: (project) =>
        projectDisplayNameByKey.get(`${project.environmentId}:${project.id}`) ?? project.title,
      scratchWorkspaceRoot: scratchWorkspaceRootFor(environmentId),
      homeWorkspaceRoot: serverConfigById.get(environmentId)?.homeWorkspaceRoot ?? null,
    });
  const reorderGroupThread = useOrchestrationCommand(threadEnvironment.reorderGroup, {
    reportFailure: false,
  });
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const regenerateThreadTitle = useOrchestrationCommand(threadEnvironment.regenerateTitle, {
    reportFailure: false,
  });
  const { copyToClipboard: copyPathToClipboard } = useCopyToClipboard<{ path: string }>({
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to copy path`,
          description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
        }),
      );
    },
  });
  const { copyToClipboard: copyBranchToClipboard } = useCopyToClipboard<{ branch: string }>({
    target: {
      target: "branch name",
      unavailableMessage: msg("Clipboard API is unavailable while copying branch name."),
      failureMessage: msg("Failed to copy branch name to the clipboard."),
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to copy branch`,
          description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
        }),
      );
    },
  });
  const { copyToClipboard: copyThreadIdToClipboard } = useCopyToClipboard<{ threadId: ThreadId }>({
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to copy thread ID`,
          description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
        }),
      );
    },
  });
  const boringSidebarEnabled = useClientSettings((settings) => settings.boringSidebarEnabled);
  const manualProjectOrder = useClientSettings(
    (settings) => settings.sidebarProjectSortOrder === "manual",
  );
  const folderRowsMultiline = useClientSettings((settings) => settings.boringSidebarMultilineRows);
  const storedRowLayout = useClientSettings((settings) => settings.sidebarRowLayout);
  const newThreadContext = useHandleNewThread();
  // Row callbacks capture only the handler; the rest of the context changes with the route.
  const { handleNewThread } = newThreadContext;
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  // The current Home thread of the machine this device uses Shift from gets its
  // own fixed row; older Home threads stay in the normal lists.
  const shiftEnvironmentId = useAtomValue(shiftEnvironmentIdAtom);
  const homeThreadId = useAtomValue(shiftThreadIdAtom);
  const homeThreadRef =
    shiftEnvironmentId !== null && homeThreadId !== null
      ? scopeThreadRef(shiftEnvironmentId, homeThreadId)
      : null;
  const clearSelection = useThreadSelectionStore((s) => s.clearSelection);
  // A machine filter flip drops the selection: rows selected under the old
  // filter may be hidden now, and bulk actions must never touch invisible rows.
  const setEnvironmentScopeId = (environmentId: string | null) => {
    clearSelection();
    setStoredEnvironmentScopeId(environmentId);
  };
  const toggleThreadSelection = useThreadSelectionStore((s) => s.toggleThread);
  const rangeSelectTo = useThreadSelectionStore((s) => s.rangeSelectTo);
  const acknowledgeWoke = useMarkThreadVisited();
  // A Settings or Usage modal keeps the thread behind it current.
  const routeTarget = useShownThreadRouteTarget().shownTarget;
  // Read matches, not location, so this agrees with the params routeTarget reads.
  const routeUtilityPathname = useMatches({
    select: (matches) =>
      matches.find((match) => isSidebarUtilityPage(match.pathname))?.pathname ?? null,
  });
  const routeDraftThread = useComposerDraftStore((store) =>
    routeTarget?.kind === "draft" ? store.getDraftSession(routeTarget.draftId) : null,
  );
  const routeDraftRedirect = useComposerDraftStore((store) =>
    routeTarget?.kind === "draft" ? store.getPromotedDraftRedirect(routeTarget.draftId) : null,
  );
  const environmentMachineById = useEnvironmentMachines();
  const [environmentPickerOpen, setEnvironmentPickerOpen] = useState(false);
  const environmentPickerShortcut = shortcutLabelForCommand(
    keybindings,
    "environmentPicker.toggle",
  );
  const environmentJumpLabel = (index: number) => {
    const command = ENVIRONMENT_PICKER_JUMP_KEYBINDING_COMMANDS[index];
    return command === undefined
      ? null
      : shortcutLabelForCommand(keybindings, command, {
          context: { environmentPickerOpen: true },
        });
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window keydown listener for the machine picker shortcuts while mounted
  useEffect(() => {
    if (environments.length <= 1) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || isCommandPaletteOpen() || isModelPickerOpen())
        return;
      const command = resolveShortcutCommand(event, keybindings, {
        context: { terminalFocus: isTerminalFocused(), environmentPickerOpen },
      });
      if (command === "environmentPicker.toggle") {
        event.preventDefault();
        event.stopImmediatePropagation();
        setEnvironmentPickerOpen((open) => !open);
        return;
      }
      if (!environmentPickerOpen) return;
      const index = ENVIRONMENT_PICKER_JUMP_KEYBINDING_COMMANDS.findIndex(
        (entry) => entry === command,
      );
      if (index < 0) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (index > 0 && environments[index - 1] === undefined) return;
      setEnvironmentScopeId(index === 0 ? null : environments[index - 1]!.environmentId);
      setEnvironmentPickerOpen(false);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [environmentPickerOpen, environments, keybindings, setEnvironmentScopeId]);
  // Read at click time by New thread, which defaults to the top project of
  // the filtered machine in the same manual order the shortcut uses.
  const orderedProjectsRef = useRef(orderedProjects);
  const projectGroupsRef = useRef(projectGroups);
  const persistedProjectScopeKeys = useUiStateStore((store) => store.sidebarProjectScopeKeys);
  const setPersistedProjectScopeKeys = useUiStateStore((store) => store.setSidebarProjectScopeKeys);
  const allProjectSnapshotsReady = useAllEnvironmentProjectSnapshotsReady();
  const allProjectConfigsReady = useAtomValue(environmentProjects.projectConfigsReadyAtom);
  // Hold dropped rows until server placement is confirmed; block another pickup from replacing the hold.
  const [optimisticDrop, setOptimisticDrop] = useState<SidebarOptimisticDrop | null>(null);
  const [optimisticGroupOrder, setOptimisticGroupOrder] =
    useState<SidebarOptimisticGroupOrder | null>(null);
  const threadSearchInputRef = useRef<HTMLInputElement>(null);
  const clearSearchHistoryRef = useRef<HTMLButtonElement>(null);
  const projectScopeTriggerRef = useRef<HTMLButtonElement>(null);
  const [searchFocused, setSearchFocused] = useState(false);
  const [threadSearchQuery, setThreadSearchQuery] = useState("");
  const recentSearches = useSearchQueryHistoryStore((state) => state.queries);
  const [searchHighlight] = useState(createSearchHighlight);
  const isSearchHighlightMoved = useStore(searchHighlight, ({ key }) => key !== null);
  const [lostSearchHighlightKey, setLostSearchHighlightKey] = useState<string | null>(null);
  const clearSearchHighlight = () => searchHighlight.setState({ key: null, scrollIntoView: true });
  const connectedEnvironmentIds = useConnectedEnvironmentIds().filter(
    (id) => !excludedEnvironmentIds.has(id),
  );
  const searchEnvironmentIds =
    environmentScopeId === null
      ? connectedEnvironmentIds
      : connectedEnvironmentIds.filter((environmentId) => environmentId === environmentScopeId);
  const queuePendingFileDrop = useSidebarPendingFileDropStore((s) => s.queuePendingFileDrop);
  const clearPendingFileDrop = useSidebarPendingFileDropStore((s) => s.clearPendingFileDrop);
  const [renamingThreadRef, setRenamingThreadRef] = useState<ScopedThreadRef | null>(null);
  const canOperateRenamingThread = useEnvironmentScope(
    renamingThreadRef?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  // Losing operate access cancels the rename without committing the title, so
  // the editor does not return and take focus when access comes back.
  if (renamingThreadRef !== null && !canOperateRenamingThread) setRenamingThreadRef(null);
  const renamingThreadKey =
    renamingThreadRef !== null && canOperateRenamingThread
      ? scopedThreadKey(renamingThreadRef)
      : null;
  const [renamingSection, setRenamingSection] = useState<SidebarSection>("active");
  const [renamingTitle, setRenamingTitle] = useState("");
  const renamingOriginalTitleRef = useRef("");
  const settlingThreadKeysRef = useRef(new Set<string>());
  const threadListRef = useRef<HTMLUListElement | null>(null);
  const searchResultsListRef = useRef<HTMLUListElement | null>(null);
  const sidebarContentRef = useRef<HTMLDivElement | null>(null);
  const dragLabelOffsetRef = useRef(0);
  const dragCarriedRef = useRef<{ height: number; contentHeight: number } | null>(null);
  const listMotionRef = useRef<ReturnType<typeof createSidebarListMotion> | null>(null);
  const shiftGuardRef = useRef<ReturnType<typeof createSidebarShiftGuard> | null>(null);
  const [dragState, setDragState] = useState<{
    readonly activeKey: string;
    readonly activeSection: SidebarSection;
    readonly occurredAt: string;
    readonly activationY: number | null;
    readonly targetSection: SidebarSection | null;
    readonly contextDrag: boolean;
    /** The drag rearranges rows in place; see resolveSidebarArrangement. */
    readonly arranging: boolean;
    /** The pointer is on a project folder the thread can move to. */
    readonly overFolder: boolean;
    /** How far drop hints and a row turning into a card can reach past the list end. */
    readonly reach: number;
  } | null>(null);
  // Where an in-place rearrange would land, in list coordinates.
  const [projectMoveDropKey, setProjectMoveDropKey] = useState<string | null>(null);
  const [arrangeLine, setArrangeLine] = useState<{
    readonly top: number;
    readonly left: number;
  } | null>(null);
  const dragSensorRef = useRef<SidebarPointerSensor | null>(null);
  const contextDragKeyRef = useRef<string | null>(null);
  const folderMoveRowRef = useRef<HTMLElement | null>(null);
  const dragScrollRef = useRef<{
    readonly viewport: Element;
    readonly top: number;
    readonly labelHeight: number;
    outside: boolean;
  } | null>(null);
  const [actionSweep, setActionSweep] = useState<{
    action: SidebarSweepAction;
    keys: ReadonlySet<string>;
  } | null>(null);
  const snoozingThreadKeysRef = useRef(new Set<string>());
  const removeFromSelection = useThreadSelectionStore((s) => s.removeFromSelection);
  const openAddProjectCommandPalette = useStableCallback(() => {
    if (isMobile) setOpenMobile(false);
    openCommandPalette({ open: "add-project" });
  });
  const routeThreadRef = resolveActiveThreadRouteRef(
    routeTarget,
    routeDraftThread,
    routeDraftRedirect,
  );
  const routeThreadKey = routeThreadRef ? scopedThreadKey(routeThreadRef) : null;
  const pagePanelRef = usePagePanelRef();
  const shortcutPanelRef = routeThreadRef ?? pagePanelRef;

  // A selection made under one scope can hold threads the next scope hides.
  // The viewport outlives the scope and does not anchor, so a new list starts at the top.
  const setProjectScopeKeys = useStableCallback((keys: readonly string[]) => {
    clearSelection();
    setPersistedProjectScopeKeys(keys);
    scrollSidebarToTop(sidebarContentRef.current);
  });
  // A scope whose project is gone reads as all projects once every snapshot has
  // loaded. The stored keys are left alone, so the scope returns with its project.
  // An archived project's scope reads as all projects, matching the menu.
  const scopeGroups = pickableProjectGroups(projectGroups);
  const resolveProjectScope = (keys: readonly string[]) =>
    resolveSidebarProjectScope({
      groups: projectGroups,
      keys,
      settings: projectGroupingSettings,
      // Under a machine filter the project may just live on another machine, so
      // the scope only goes inactive there and is checked again under All.
      canClearMissingScope:
        environmentScopeId === null && allProjectSnapshotsReady && allProjectConfigsReady,
    });
  const chosenProjectScope = resolveProjectScope(persistedProjectScopeKeys);
  const isSearchingThreads = threadSearchQuery.trim().length > 0;
  const showRecentSearches = searchFocused && !isSearchingThreads && recentSearches.length > 0;
  const showThreadList = !isSearchingThreads && !showRecentSearches;
  const allThreads = useQuietThreadShells(isSearchingThreads);
  // The machine picker and the environment filter hide other machines' threads entirely.
  const threads =
    environmentScopeId === null && excludedEnvironmentIds.size === 0
      ? allThreads
      : allThreads.filter(
          (thread) =>
            (environmentScopeId === null || thread.environmentId === environmentScopeId) &&
            !excludedEnvironmentIds.has(thread.environmentId),
        );
  const promotingDraftThreadKeys = usePromotingDraftThreadKeys();
  const listedThreads =
    promotingDraftThreadKeys.length === 0
      ? threads
      : threads.map((thread) =>
          promotingDraftThreadKeys.includes(threadShellKey(thread))
            ? asLaunchingThread(thread)
            : thread,
        );
  const routeRowThreadKey =
    routeThreadRef === null
      ? null
      : scopedThreadKey(resolveListedAncestorThreadRef(routeThreadRef, threads));
  // The open draft's first send names its thread in place; a finalized draft reached by
  // navigation resolves through its redirect instead, and still reveals.
  const routeKeyInPlace = routeDraftThread?.promotedTo != null;
  // An unsent draft or a utility page such as Pull Requests lists no row but is
  // still a route, so returning to the previous thread counts as a new route;
  // null is left for Settings' gap.
  const routeRevealKey =
    routeRowThreadKey ??
    (routeTarget?.kind === "draft"
      ? `draft:${routeTarget.draftId}`
      : routeUtilityPathname === null
        ? null
        : `page:${routeUtilityPathname}`);

  // History, the palette and links can open a thread the scope hides or the list
  // scrolled away; a remount starts at the top, so each mount scrolls to the open
  // thread once. Render decides the widening, so the first frame of the new route
  // already lists the row; the active row's ref callback scrolls to it.
  const { hiddenThread: revealHiddenThread } = resolveSidebarRouteReveal({
    reveal: routeReveal,
    routeKey: routeRevealKey,
    routeKeyInPlace,
    isSearching: !showThreadList,
    scopedProjectKeys: chosenProjectScope.scopedProjectKeys,
    delegatedUnderParent,
    // An unsent draft's key names no thread, so it never scans the list.
    findThread: (key) =>
      key === routeRowThreadKey
        ? threads.find((candidate) => threadShellKey(candidate) === key)
        : undefined,
  });
  const revealProjectGroup =
    revealHiddenThread === null
      ? undefined
      : scopeGroups.find((group) =>
          group.memberProjectRefs.some(
            (ref) =>
              ref.environmentId === revealHiddenThread.environmentId &&
              ref.projectId === revealHiddenThread.projectId,
          ),
        );
  // A thread of an archived or missing project has no scope to add, so all projects show.
  const widenedProjectScopeKeys =
    revealHiddenThread === null
      ? null
      : revealProjectGroup === undefined
        ? []
        : [...persistedProjectScopeKeys, revealProjectGroup.projectKey];
  const {
    projectScopeKeys,
    projectGroups: scopedProjectGroups,
    scopedProjectKeys,
  } = widenedProjectScopeKeys === null
    ? chosenProjectScope
    : resolveProjectScope(widenedProjectScopeKeys);
  const projectScopeKey = JSON.stringify([projectScopeKeys, excludedIds]);
  const changeEnvironmentFilter = useStableCallback((next: ReadonlySet<EnvironmentId>) => {
    const keys = filterSidebarProjectScopeKeysByEnvironment({
      groups: projectGroups,
      environmentIds: environments.map((environment) => environment.environmentId),
      keys: persistedProjectScopeKeys,
      settings: projectGroupingSettings,
      excludedEnvironmentIds: next,
    });
    clearSelection();
    clearSearchHighlight();
    scrollSidebarToTop(sidebarContentRef.current);
    useUiStateStore.setState({
      sidebarExcludedEnvironmentIds: [...next],
      sidebarProjectScopeKeys: [...keys],
    });
  });
  const toggleProjectScopeKey = useStableCallback((key: string) =>
    setProjectScopeKeys(
      projectScopeKeys.includes(key)
        ? persistedProjectScopeKeys.filter(
            (candidate) =>
              resolveSidebarProjectScopeKey({
                groups: projectGroups,
                key: candidate,
                settings: projectGroupingSettings,
              }) !== key,
          )
        : [...persistedProjectScopeKeys, key],
    ),
  );
  // The widened scope outlives the reveal, so it is written back to the persisted
  // scope. Route changes arrive from history, links and the palette, and only this
  // component holds the project groups that decide a widening, so no single
  // navigation handler can make the write.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes a route reveal's widened project scope back to the persisted sidebar scope and clears selection
  useEffect(() => {
    if (widenedProjectScopeKeys === null) return;
    clearSelection();
    setPersistedProjectScopeKeys(widenedProjectScopeKeys);
  }, [clearSelection, widenedProjectScopeKeys, setPersistedProjectScopeKeys]);
  const revealActiveRow = useActiveRowReveal(routeReveal, routeRevealKey, routeKeyInPlace);
  const [departingThreadKey, setDepartingThreadKey] = useState<string | null>(null);
  if (departingThreadKey !== null && departingThreadKey !== routeThreadKey) {
    setDepartingThreadKey(null);
  }
  const departRouteThread = (threadKey: string) => setDepartingThreadKey(threadKey);
  const stayOnRouteThread = (threadKey: string) =>
    setDepartingThreadKey((current) => (current === threadKey ? null : current));
  const showProjectEnvironments = projectGroupsSpanEnvironments(projectGroups);
  const rowLayout = resolveSidebarRowLayout(storedRowLayout);
  const scopedProjectRefs = scopedProjectGroups.flatMap((project) => project.memberProjectRefs);
  const searchEnvironmentLabels =
    environmentLabelById.size > 1
      ? Object.fromEntries(
          searchEnvironmentIds.flatMap((environmentId) => {
            const label = environmentLabelById.get(environmentId);
            return label === undefined ? [] : [[environmentId, label]];
          }),
        )
      : undefined;
  const threadSearch = useThreadSearch(searchEnvironmentIds, threadSearchQuery, {
    ...(scopedProjectGroups.length === 0
      ? {}
      : { projectIdsByEnvironment: groupProjectIdsByEnvironment(scopedProjectRefs) }),
    ...(searchEnvironmentLabels === undefined
      ? {}
      : { environmentLabels: searchEnvironmentLabels }),
  });
  const routeDraftIdForRows = routeTarget?.kind === "draft" ? routeTarget.draftId : null;
  // The open draft's group, from "+ New chat in group".
  const routeDraftGroupKey =
    routeDraftIdForRows !== null &&
    routeDraftThread != null &&
    routeDraftThread.promotedTo == null &&
    routeDraftThread.groupId
      ? threadGroupKey({
          environmentId: routeDraftThread.environmentId,
          groupId: routeDraftThread.groupId,
        })
      : null;
  const draftTerminalLabels = useDraftTerminalLabels();

  const openProjectSettings = useStableCallback(
    (projectGroup: SidebarProjectSnapshot, projectRef?: ScopedProjectRef) => {
      if (isMobile) {
        setOpenMobile(false);
      }
      void router.navigate({
        to: "/projects/$projectKey",
        params: {
          projectKey: getSidebarProjectSettingsKey(
            projectGroup,
            projectGroupingSettings,
            projects,
            projectRef,
          ),
        },
      });
    },
  );
  const { canPinProjectGroup: canPinProject, setProjectGroupPinned } = useProjectPin();
  const [draggedProjectKey, setDraggedProjectKey] = useState<string | null>(null);
  const draggedProject =
    draggedProjectKey === null
      ? undefined
      : projectGroups.find((group) => group.projectKey === draggedProjectKey);
  const dropProject = useStableCallback((target: SidebarProjectSnapshot) => {
    if (!draggedProject) return;
    useUiStateStore
      .getState()
      .reorderProjects(
        projectGroups,
        projectGroups.indexOf(draggedProject),
        projectGroups.indexOf(target),
      );
    setDraggedProjectKey(null);
  });
  const startThreadInProjectFolder = useStableCallback((group: SidebarProjectSnapshot) => {
    if (isMobile) setOpenMobile(false);
    const [entry] = buildSidebarProjectPickerEntries({
      groups: [group],
      preferredProjectRef: resolveThreadActionProjectRef({
        ...newThreadContext,
        activeThread: newThreadContext.activeThread ?? undefined,
      }),
    });
    const target = entry?.targetProject ?? group;
    void handleNewThread(readNewThreadProjectRef(scopeProjectRef(target.environmentId, target.id)));
  });
  const handleProjectFolderContextMenu = useStableCallback(
    (
      group: SidebarProjectSnapshot,
      position: { x: number; y: number },
      source: ContextMenuSource,
    ) => {
      const api = readLocalApi();
      if (!api) return;
      void (async () => {
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            [
              { id: "new-thread", label: gt`New thread` },
              { id: "copy-path", label: gt`Copy path` },
              ...(canPinProject(group)
                ? [
                    group.pinned
                      ? { id: "unpin", label: gt`Unpin project`, icon: "pin-off" }
                      : { id: "pin", label: gt`Pin project`, icon: "pin" },
                  ]
                : []),
              { id: "project-settings", label: gt`Project settings`, icon: "settings" },
            ],
            position,
            source,
          ),
        );
        if (clicked._tag === "Failure") return;
        switch (clicked.value) {
          case "new-thread":
            startThreadInProjectFolder(group);
            return;
          case "copy-path":
            copyPathToClipboard(group.workspaceRoot, { path: group.workspaceRoot });
            return;
          case "pin":
          case "unpin":
            setProjectGroupPinned(group, clicked.value === "pin");
            return;
          case "project-settings":
            openProjectSettings(group);
            return;
        }
      })();
    },
  );

  const {
    pinnedThreads,
    draggableThreadKeys,
    activeThreads,
    workingThreads,
    snoozedThreads,
    settledThreads,
    inboxReturnAt,
    workingShelfEnabled,
    snoozeNow,
    searchableThreads,
    settledVisibleCount,
    settledCount,
    olderSettledShelf,
    olderSettledFailed,
    hiddenSettledCount,
    showMoreSettled,
    settledShelfExpanded,
    toggleSettledShelf,
    snoozedShelfExpanded,
    toggleSnoozedShelf,
    workingShelfExpanded,
    toggleWorkingShelf,
    projectFolders,
    toggleProjectFolder,
    toggleProjectFolderShowAll,
    renderedSettledThreads,
    visibleSnoozedThreads,
    visibleWorkingThreads,
    orderedThreadKeys,
    threadByKey,
    settledThreadKeys,
    snoozedThreadKeys,
    sectionByThreadKey,
    pinnedKeys,
    activeKeys,
    threadGroupByKey,
    soloGroupsEnabled,
    activeGroups,
    snoozedGroups,
    settledGroups,
    groupKeyByThreadKey,
    sidebarThreadCount,
    isGroupExpanded,
    toggleGroupExpanded,
    isProjectCollapsed,
    toggleProjectCollapsed,
    buildActiveTree,
    activeTree,
    shownGroupsBySection,
    groupEntryByKey,
  } = useSidebarThreads({
    projectScopeKey,
    scopedProjectKeys,
    serverConfigs,
    connectedEnvironmentIds,
    optimisticDrop,
    optimisticGroupOrder,
    routeDraftProject: routeDraftThread ?? null,
    environmentScopeId,
    projectGroups,
    renamingRow:
      renamingThreadKey === null ? null : { key: renamingThreadKey, section: renamingSection },
    threads: listedThreads,
    allThreads,
    delegatedUnderParent,
    routeRowThreadKey,
    homeThreadRef,
    departingThreadKey,
    folderGroups: boringSidebarEnabled
      ? scopedProjectGroups.length === 0
        ? // An archived project keeps a folder for its active threads, below the rest.
          [...scopeGroups, ...projectGroups.filter((project) => project.archived)]
        : scopedProjectGroups
      : null,
    keepEmptyFolders: (group) =>
      scopedProjectGroups.length > 0 || (group.pinned && !group.archived),
  });

  // An archived, deleted or filtered row takes its editor along without a blur. End the rename, or
  // the editor would take focus when the row returns.
  if (renamingThreadKey !== null && !orderedThreadKeys.includes(renamingThreadKey)) {
    setRenamingThreadRef(null);
  }
  // Ranked across environments as the palette ranks them, so one
  // environment's list does not sit above another's better matches; rows
  // lock in place once multi-environment responses settle or the user navigates.
  const searchCandidates = isSearchingThreads
    ? filterSearchableThreads(searchableThreads)
    : searchableThreads;
  const searchProjectTitleOf = (thread: EnvironmentThreadShell) => {
    const key = `${thread.environmentId}:${thread.projectId}` as const;
    const project = projectByKey.get(key);
    return project && !project.isScratch
      ? (projectDisplayNameByKey.get(key) ?? project.title)
      : null;
  };
  const searchEnvironmentLabelOf =
    environmentLabelById.size > 1
      ? (thread: EnvironmentThreadShell) => environmentLabelById.get(thread.environmentId) ?? null
      : undefined;
  const threadByMatchKey =
    threadSearch.matches.length === 0
      ? null
      : new Map(
          searchCandidates.map((thread) => [
            threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
            thread,
          ]),
        );
  const searchSubjectOf = (key: string) => {
    const thread = threadByMatchKey?.get(key);
    return thread
      ? threadSearchSubject(
          thread,
          searchProjectTitleOf(thread),
          searchEnvironmentLabelOf?.(thread),
        )
      : undefined;
  };
  // oxlint-disable-next-line react/purity -- Recency ranking samples the clock when the search matches change; the compiler recomputes it only then.
  const searchRankedAt = Date.now();
  const rankedServerMatches =
    threadByMatchKey === null
      ? []
      : rankMessageMatches(
          threadSearch.matches,
          (match) => searchSubjectOf(threadSearchMatchKey(match)),
          foldSearchQuery(threadSearchQuery),
          searchRankedAt,
          // A list filter, as on mobile: a pick would move rows unexplained.
          { picks: false },
        );
  const serverMatchByKey = new Map(
    rankedServerMatches.map((match) => [threadSearchMatchKey(match), match] as const),
  );
  const [shownMessageOrder, setShownMessageOrder] = useState<ShownOrder | null>(null);
  const messageOrder = nextShownOrder(
    shownMessageOrder,
    threadSearch.query,
    [...serverMatchByKey.keys()],
    Number.POSITIVE_INFINITY,
    {
      locked: isSearchHighlightMoved || threadSearch.isSettled,
      canLead: (key) =>
        canLeadThreadList({
          match: serverMatchByKey.get(key),
          subject: searchSubjectOf(key),
          openThreadKey: routeRowThreadKey,
          query: threadSearch.query,
          now: searchRankedAt,
        }),
    },
  );
  if (messageOrder !== shownMessageOrder) setShownMessageOrder(messageOrder);
  const leadKey = leadFor(messageOrder, threadSearchQuery);
  const { results: threadSearchResults, contentMatches: threadContentResults } = searchThreadList(
    searchCandidates,
    threadSearchQuery,
    new Map(messageOrder.keys.map((key) => [key, { leads: key === leadKey }])),
    undefined,
    {
      projectTitleOf: searchProjectTitleOf,
      ...(searchEnvironmentLabelOf === undefined
        ? {}
        : { environmentLabelOf: searchEnvironmentLabelOf }),
      // Keep the unvirtualized sidebar search list bounded when a query matches a large project name.
      titleLimit: 50,
    },
  );
  // Only rows listed for their messages show one, and open find on it.
  const threadSearchMatchByKey = new Map(
    threadContentResults.flatMap((thread) => {
      const key = threadSearchMatchKey({
        environmentId: thread.environmentId,
        threadId: thread.id,
      });
      const match = serverMatchByKey.get(key);
      return match ? [[key, match] as const] : [];
    }),
  );
  const searchResultKeys = showRecentSearches
    ? recentSearches
    : threadSearchResults.map((thread) =>
        scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      );

  // Reads the highlight without following it, so a move does not render the sidebar.
  const missingSearchHighlightKey = useStore(searchHighlight, ({ key }) =>
    key === null || searchResultKeys.includes(key) ? null : key,
  );
  if (missingSearchHighlightKey !== null && missingSearchHighlightKey !== lostSearchHighlightKey) {
    setLostSearchHighlightKey(missingSearchHighlightKey);
  }
  const readActiveSearchResultIndex = () =>
    activeSearchResultIndex(searchResultKeys, searchHighlight.getState().key, showRecentSearches);
  const highlightSearchResult = (index: number, isKeyboard: boolean) => {
    // Setting the same null again can still render the sidebar once.
    if (lostSearchHighlightKey !== null) setLostSearchHighlightKey(null);
    searchHighlight.setState({
      key: searchResultKeys[index] ?? null,
      isKeyboard,
      scrollIntoView: isKeyboard,
    });
  };
  const highlightHoveredSearchResult = useStableCallback((index: number) => {
    if (readActiveSearchResultIndex() !== index) highlightSearchResult(index, false);
  });

  const orderedThreadKeysRef = useRef(orderedThreadKeys);
  // Read changing maps/sets through refs so streamed events preserve row callbacks.
  const threadByKeyRef = useRef(threadByKey);
  const settledThreadKeysRef = useRef(settledThreadKeys);
  const snoozedThreadKeysRef = useRef(snoozedThreadKeys);
  const groupEntryByKeyRef = useRef(groupEntryByKey);
  const groupKeyByThreadKeyRef = useRef(groupKeyByThreadKey);

  const { draftIds, routeDraftComposer } = useSidebarDrafts(
    scopedProjectKeys,
    environmentScopeId,
    routeDraftIdForRows,
    draftTerminalLabels,
    excludedEnvironmentIds,
  );
  // Draft rows sit above the threads, so jumps and traversal reach them first.
  // Search hides them, so they drop out while it is open.
  const listedDraftIds = showThreadList ? draftIds : EMPTY_DRAFT_IDS;
  const draftIdByRowKey = new Map<string, DraftId>(listedDraftIds.map((id) => [`draft:${id}`, id]));
  const orderedRowKeys = [...draftIdByRowKey.keys(), ...orderedThreadKeys];
  const routeDraftRowKey = `draft:${routeDraftIdForRows}`;
  const routeRowKey = draftIdByRowKey.has(routeDraftRowKey) ? routeDraftRowKey : routeRowThreadKey;

  const jumpLabelByKey = (() => {
    const mapping = new Map<string, string>();
    for (const [index, rowKey] of orderedRowKeys.entries()) {
      const jumpCommand = threadJumpCommandForIndex(index);
      if (!jumpCommand) break;
      const label = shortcutLabelForCommand(keybindings, jumpCommand);
      if (label) mapping.set(rowKey, label);
    }
    return mapping;
  })();

  const navigateToThread = (threadRef: ScopedThreadRef, state?: HistoryState) => {
    if (useThreadSelectionStore.getState().selectedThreadKeys.size > 0) {
      clearSelection();
    }
    if (isMobile) {
      setOpenMobile(false);
    }
    return router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(threadRef),
      ...(state ? { state } : {}),
    });
  };

  const navigateToDraft = (draftId: DraftId, state?: HistoryState) => {
    clearSelection();
    if (isMobile) {
      setOpenMobile(false);
    }
    return router.navigate({
      to: "/draft/$draftId",
      params: { draftId },
      ...(state ? { state } : {}),
    });
  };

  const handleFileDrop = async (target: ScopedThreadRef | DraftId, files: File[]) => {
    const location =
      typeof target === "string"
        ? ({ to: "/draft/$draftId", params: { draftId: target } } as const)
        : ({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(target) } as const);
    const landedBefore = router.buildLocation(location).pathname === router.state.location.pathname;
    if (landedBefore) {
      queuePendingFileDrop({ target, files });
      return;
    }

    // Hand files to the composer only once this drop's own history entry commits. Wait on that
    // entry, not navigate: TanStack leaves navigate pending when a blocker declines the push,
    // and settles it early when a later navigation starts.
    const navigationId = `sidebar-file-drop-${(nextFileDropNavigationId += 1)}`;
    const settled = Promise.withResolvers<void>();
    let queuedId: string | null = null;
    const unsubscribeCommit = router.history.subscribe(({ location }) => {
      if (location.state.sidebarFileDropId !== navigationId) return;
      if (queuedId === null) queuedId = queuePendingFileDrop({ target, files });
      settled.resolve();
    });
    const unsubscribeBlocked = onNavigationBlocked(router.history, (state) => {
      if (state.sidebarFileDropId === navigationId) settled.resolve();
    });
    const state = { sidebarFileDropId: navigationId };
    const navigation =
      typeof target === "string" ? navigateToDraft(target, state) : navigateToThread(target, state);
    navigation.catch(() => {
      if (queuedId !== null) clearPendingFileDrop(queuedId);
      settled.resolve();
    });
    await settled.promise;
    unsubscribeCommit();
    unsubscribeBlocked();
  };

  const changeThreadSearch = (query: string) => {
    setThreadSearchQuery(query);
    searchHighlight.setState({ key: null, isKeyboard: false, scrollIntoView: true });
  };
  const clearThreadSearch = () => {
    useSearchQueryHistoryStore.getState().remember(threadSearchQuery);
    changeThreadSearch("");
  };
  const selectThreadSearchResult = useStableCallback((thread: EnvironmentThreadShell) => {
    useSearchQueryHistoryStore.getState().remember(threadSearchQuery);
    const ref = scopeThreadRef(thread.environmentId, thread.id);
    // A row listed for a message match opens find on it, as the palette does.
    const match = threadSearchMatchByKey.get(
      threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
    );
    const query = threadSearch.query;
    navigateToThread(ref);
    if (match) openThreadFindOnQuery(scopedThreadKey(ref), findForMessageMatch(match, query));
  });
  const handleThreadSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      if (event.key === "Escape") event.stopPropagation();
      return;
    }
    if (event.key === "Escape") {
      const hasQuery = threadSearchQuery.length > 0;
      const isModified = event.metaKey || event.ctrlKey || event.altKey || event.shiftKey;
      // After a held Escape clears the field, its repeats must not close the sheet or page behind it.
      if (showThreadList && !hasQuery && (isModified || !event.repeat)) return;
      event.stopPropagation();
      if (isModified) return;
      event.preventDefault();
      if (event.repeat) return;
      if (hasQuery) clearThreadSearch();
      else event.currentTarget.blur();
      return;
    }
    const count = searchResultKeys.length;
    if (count === 0) {
      if (event.key === "Enter" && isSearchingThreads)
        useSearchQueryHistoryStore.getState().remember(threadSearchQuery);
      return;
    }
    const activeIndex = readActiveSearchResultIndex();
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      const from = activeIndex < 0 && step < 0 ? 0 : activeIndex;
      highlightSearchResult((from + step + count) % count, true);
      return;
    }
    if (event.key === "Enter" && activeIndex >= 0) {
      event.preventDefault();
      if (showRecentSearches) {
        changeThreadSearch(recentSearches[activeIndex]!);
        return;
      }
      const result = threadSearchResults[activeIndex];
      if (result) selectThreadSearchResult(result);
    }
  };

  // The ref write stops the compiler memoizing this, and every row receives it.
  const startThreadRename = useStableCallback((threadRef: ScopedThreadRef, title: string) => {
    if (!readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)) return;
    setRenamingThreadRef(threadRef);
    setRenamingSection(sectionByThreadKey.get(scopedThreadKey(threadRef)) ?? "active");
    setRenamingTitle(title);
    renamingOriginalTitleRef.current = title;
  });
  const cancelThreadRename = () => setRenamingThreadRef(null);
  const commitThreadRename = (threadRef: ScopedThreadRef, title: string) => {
    const originalTitle = renamingOriginalTitleRef.current;
    void (async () => {
      if (!readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)) return;
      const trimmed = title.trim();
      setRenamingThreadRef(null);
      if (trimmed.length === 0) {
        toastManager.add({ type: "warning", title: gt`Thread title cannot be empty` });
        return;
      }
      if (trimmed === originalTitle) return;
      const result = await updateThreadMetadata({
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId, title: trimmed },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to rename thread`,
            description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };

  const readOpensPullRequestsInRightPanel = useStableCallback(() => routeThreadRef !== null);
  const handleThreadClick = (event: ReactMouseEvent, threadRef: ScopedThreadRef) => {
    if (isSidebarNestedLinkClick(event.target)) return;
    const isMac = isMacPlatform(navigator.platform);
    const isModClick = isMac ? event.metaKey : event.ctrlKey;
    const threadKey = scopedThreadKey(threadRef);
    const openThreadKey =
      routeRowThreadKey !== null && orderedThreadKeysRef.current.includes(routeRowThreadKey)
        ? routeRowThreadKey
        : null;
    if (isModClick) {
      event.preventDefault();
      toggleThreadSelection(threadKey, openThreadKey);
      return;
    }
    if (event.shiftKey) {
      event.preventDefault();
      rangeSelectTo(threadKey, orderedThreadKeysRef.current, openThreadKey);
      return;
    }
    // macOS keeps counting quick clicks across rows, so only the open row's trailing click is a double-click.
    if (routeThreadKey === threadKey) {
      if (isTrailingDoubleClick(event.detail)) return;
      // Staying on the same route skips the usual thread-entry focus effect.
      if (event.detail === 1 && !isMobile && !window.matchMedia("(pointer: coarse)").matches) {
        const { terminalOpen } = selectThreadTerminalUiState(
          useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
          threadRef,
        );
        if (!terminalOpen) composerRef?.current?.focusAtEnd();
      }
    }
    navigateToThread(threadRef);
    if (routeThreadKey !== threadKey) return;
    const doc = event.currentTarget.ownerDocument;
    restoreFocusOnThreadReenter(threadRef, doc);
    if (renamingThreadKey === threadKey) return;
    // Focus left the row, so its own F2 rename cannot see the key; honour F2 as the next key.
    const disarm = () => {
      doc.removeEventListener("keydown", onNextKey, true);
      doc.removeEventListener("pointerdown", disarm, true);
    };
    const onNextKey = (keyEvent: KeyboardEvent) => {
      disarm();
      const thread = threadByKeyRef.current.get(threadKey);
      if (
        keyEvent.key !== "F2" ||
        keyEvent.defaultPrevented ||
        keyEvent.isComposing ||
        keyEvent.metaKey ||
        keyEvent.ctrlKey ||
        keyEvent.altKey ||
        keyEvent.shiftKey ||
        !thread
      ) {
        return;
      }
      // Focus may be back in a terminal, which must not also send F2 to its program.
      keyEvent.preventDefault();
      keyEvent.stopPropagation();
      startThreadRename(threadRef, thread.title);
    };
    doc.addEventListener("keydown", onNextKey, true);
    doc.addEventListener("pointerdown", disarm, true);
  };
  const handleThreadClickStable = useStableCallback(handleThreadClick);

  // Snapshot navigation before partition mutation; background parks use a null plan.
  const planForwardNavigation = (
    threadKey: string,
    coParkingKeys?: ReadonlySet<string>,
    wrap = true,
  ): (() => void) | null => {
    if (readRouteThreadKey(router) !== threadKey) return null;
    const shell = threadByKeyRef.current.get(threadKey);
    const orderedKeys = orderedThreadKeysRef.current;
    const settledKeys = settledThreadKeysRef.current;
    const snoozedKeys = snoozedThreadKeysRef.current;
    const anchorKey = routeThreadKey === threadKey ? routeRowThreadKey : null;
    const currentIndex = orderedKeys.indexOf(anchorKey ?? threadKey);
    const nextCardRefs =
      currentIndex === -1
        ? []
        : [
            ...orderedKeys.slice(currentIndex + 1),
            ...(wrap ? orderedKeys.slice(0, currentIndex) : []),
          ].flatMap((key) => {
            const thread = threadByKeyRef.current.get(key);
            return thread &&
              !settledKeys.has(key) &&
              !snoozedKeys.has(key) &&
              !coParkingKeys?.has(key)
              ? [scopeThreadRef(thread.environmentId, thread.id)]
              : [];
          });
    return () => {
      // Another client can delete, settle or snooze a candidate while the park is pending.
      const now = new Date().toISOString();
      const nextRef = nextCardRefs.find((ref) => {
        const thread = readThreadShell(ref);
        return (
          thread !== null &&
          thread.settledOverride !== "settled" &&
          !effectiveSnoozed(thread, { now })
        );
      });
      if (nextRef) navigateToThread(nextRef);
      else if (shell) {
        void handleNewThread(
          readNewThreadProjectRef(scopeProjectRef(shell.environmentId, shell.projectId)),
        );
      } else void router.navigate({ to: "/" });
    };
  };

  const attemptSettle = (
    threadRef: ScopedThreadRef,
    opts: { coSettlingKeys?: ReadonlySet<string> } = {},
  ) => {
    void (async () => {
      const threadKey = scopedThreadKey(threadRef);
      if (settlingThreadKeysRef.current.has(threadKey)) return;
      settlingThreadKeysRef.current.add(threadKey);
      const navigateAfterSettle = planForwardNavigation(threadKey, opts.coSettlingKeys);
      if (navigateAfterSettle) departRouteThread(threadKey);
      const result = await settleThread(threadRef);
      settlingThreadKeysRef.current.delete(threadKey);
      if (result._tag === "Failure") {
        stayOnRouteThread(threadKey);
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Failed to settle thread`,
              description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
            }),
          );
        }
        return;
      }
      if (
        shouldNavigateAfterThreadPark({
          threadKey,
          currentThreadKey: readRouteThreadKey(router),
          action: "settle",
          now: new Date().toISOString(),
          thread: readThreadShell(threadRef),
        })
      ) {
        navigateAfterSettle?.();
      } else {
        stayOnRouteThread(threadKey);
      }
    })();
  };
  const attemptSettleStable = useStableCallback(attemptSettle);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this sidebar's settle handler in the module-level settleAndAdvance registry
  useEffect(() => registerSettleAndAdvance(attemptSettleStable), [attemptSettleStable]);
  // Send-and-next stops at the end of the list (new thread) instead of wrapping to the top.
  const planNextThreadStable = useStableCallback(
    (threadRef: ScopedThreadRef) =>
      planForwardNavigation(scopedThreadKey(threadRef), undefined, false) ?? (() => {}),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this sidebar's list order in the module-level advanceToNextThread registry
  useEffect(() => registerAdvanceToNextThread(planNextThreadStable), [planNextThreadStable]);
  const settleThreads = (threadKeys: readonly string[]) => {
    const coSettlingKeys = new Set(threadKeys);
    for (const threadKey of threadKeys) {
      const thread = threadByKeyRef.current.get(threadKey);
      if (!thread || thread.settledOverride === "settled") continue;
      attemptSettle(scopeThreadRef(thread.environmentId, thread.id), { coSettlingKeys });
    }
  };
  const attemptUnsettle = (threadRef: ScopedThreadRef) => {
    void (async () => {
      const result = await unsettleThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to un-settle thread`,
            description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };
  const attemptUnsnooze = (threadRef: ScopedThreadRef) => {
    void (async () => {
      const result = await unsnoozeThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to wake thread`,
            description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };
  const restrictBelowPins: Modifier = (args) =>
    restrictBelowSidebarLabel(args, dragLabelOffsetRef.current);
  const restrictCarriedRows: Modifier = (args) =>
    restrictCarriedRowsToScrollContent(args, dragCarriedRef.current);
  const dndModifiers = [
    restrictToVerticalAxis,
    restrictBelowPins,
    restrictToFirstScrollableAncestor,
    // Last: keeping the heading on screen must not push its members past the content end.
    restrictCarriedRows,
  ];
  const attachListMotionRef = (node: HTMLUListElement) => {
    threadListRef.current = node;
    const motion = createSidebarListMotion(node);
    listMotionRef.current = motion;
    motion.update(false);
    const shiftGuard = createSidebarShiftGuard(node);
    shiftGuardRef.current = shiftGuard;
    return () => {
      // Search replaces this list while the Sidebar stays mounted, and a drag
      // whose rows are gone can never drop. The compiler memoizes this callback
      // with no deps (it reads only refs), so the cleanup runs only on unmount.
      dragSensorRef.current?.cancel();
      motion.dispose();
      shiftGuard.dispose();
      if (listMotionRef.current === motion) listMotionRef.current = null;
      if (shiftGuardRef.current === shiftGuard) shiftGuardRef.current = null;
      if (threadListRef.current === node) threadListRef.current = null;
    };
  };

  const attachTreeRef = (node: HTMLUListElement) => {
    const detachMotion = attachListMotionRef(node);
    const detachTree = attachSidebarTree(node);
    return () => {
      detachTree?.();
      detachMotion();
    };
  };

  // Folder rows drag out to the composer or onto another project's folder. Folders own their
  // order, so only Pinned sorts in the list.
  const isContextDrag =
    (projectFolders !== null && dragState?.activeSection !== "pinned") ||
    dragState?.contextDrag === true ||
    dragState?.activeSection === "working";
  // Over a folder that takes the thread, the lifted row goes home so it does not cover the folder.
  // The section labels stay, or the folder would move away from the pointer.
  const rowsAtRest = isContextDrag || dragState?.overFolder === true;
  const dragTargetSection = rowsAtRest ? null : (dragState?.targetSection ?? null);
  const finishThreadDrag = (started: boolean) => {
    dragSensorRef.current = null;
    contextDragKeyRef.current = null;
    const scroll = dragScrollRef.current;
    dragScrollRef.current = null;
    endThreadContextDrag();
    showFolderMoveTarget(null);
    if (started) {
      listMotionRef.current?.release(scroll && !scroll.outside ? scroll.labelHeight : 0);
      setDragState(null);
      setArrangeLine(null);
    }
  };
  const attachDragSensor = (sensor: SidebarPointerSensor) => {
    dragSensorRef.current = sensor;
  };
  const cancelThreadDrag = () => {
    dragSensorRef.current?.cancel();
  };
  const contextDragThreads = (): ReadonlyArray<ScopedThreadRef> => {
    const key = contextDragKeyRef.current;
    if (key === null) return [];
    const listed = orderedThreadKeysRef.current;
    // A search result can be a selected thread the list hides; it then drags alone.
    const dragsSelection =
      useThreadSelectionStore.getState().selectedThreadKeys.has(key) && listed.includes(key);
    const keys = dragsSelection ? selectedListedThreadKeys(listed) : [key];
    return keys.flatMap((candidate) => {
      const ref = parseScopedThreadKey(candidate);
      return ref ? [ref] : [];
    });
  };
  // The folder a lone thread would move to, opened in the menu's "Move to project" dialog.
  const resolveFolderMove = (point: { x: number; y: number }) => {
    const key = contextDragKeyRef.current;
    const thread = key === null ? undefined : threadByKeyRef.current.get(key);
    if (
      !thread ||
      contextDragThreads().length !== 1 ||
      !canMoveThreadWorkspace(thread) ||
      !threadRuntimeCanArchive(thread.runtime)
    ) {
      return null;
    }
    // A lifted pinned row lies between the pointer and the folder.
    const row = document
      .elementsFromPoint(point.x, point.y)
      .find((element) => element.closest("[data-project-folder]"))
      ?.closest<HTMLElement>("[data-project-folder]");
    const group = row
      ? projectGroupsRef.current.find((group) => group.projectKey === row.dataset.projectFolder)
      : undefined;
    const members = group?.memberProjects.filter(
      (member) => member.environmentId === thread.environmentId,
    );
    if (!row || !members || members.some((member) => member.id === thread.projectId)) return null;
    const project = members.find((member) => !member.archivedAt && !member.isScratch);
    return project ? { row, thread, projectId: project.id } : null;
  };
  const showFolderMoveTarget = (row: HTMLElement | null) => {
    if (folderMoveRowRef.current === row) return;
    folderMoveRowRef.current?.removeAttribute("data-thread-move-over");
    row?.setAttribute("data-thread-move-over", "");
    folderMoveRowRef.current = row;
  };
  const pointerOutsideThreadList = (point: { x: number; y: number }) => {
    // Search results replace the thread list, so only one of them is mounted.
    const bounds = (threadListRef.current ?? searchResultsListRef.current)?.getBoundingClientRect();
    return bounds !== undefined && (point.x < bounds.left || point.x > bounds.right);
  };
  // The path out of the list often crosses dnd-kit's edge zone, which autoscrolls the sidebar.
  const restoreDragScroll = () => {
    const scroll = dragScrollRef.current;
    if (!scroll) return;
    scroll.outside = true;
    if (scroll.viewport.scrollTop !== scroll.top) scroll.viewport.scrollTop = scroll.top;
  };
  const moveThreadContextDrag = (point: { x: number; y: number }) => {
    // Search results cannot reorder, so their context preview starts inside the list.
    const contextDrag =
      contextDragKeyRef.current !== null &&
      (searchResultsListRef.current !== null || pointerOutsideThreadList(point));
    const folderMove = contextDrag ? null : resolveFolderMove(point);
    const overFolder = folderMove !== null;
    const scroll = dragScrollRef.current;
    const updateDragState = () =>
      setDragState((current) =>
        current === null ||
        (current.contextDrag === contextDrag && current.overFolder === overFolder)
          ? current
          : { ...current, contextDrag, overFolder },
      );
    // The list regains the labels' room before the scroll back, or a short list clamps it.
    if (!contextDrag && scroll?.outside) flushSync(updateDragState);
    else updateDragState();
    showFolderMoveTarget(folderMove?.row ?? null);
    if (!contextDrag) {
      if (scroll?.outside) {
        scroll.outside = false;
        scroll.viewport.scrollTop = scroll.top + scroll.labelHeight;
      }
      if (folderMove === null) {
        endThreadContextDrag();
        return false;
      }
      moveThreadContextDragGhost(point, {
        title: folderMove.thread.title.trim() || gt`Thread`,
        count: 1,
      });
      return true;
    }
    restoreDragScroll();
    const threads = contextDragThreads();
    const threadRef = parseScopedThreadKey(contextDragKeyRef.current ?? "");
    const title = (threadRef && readThreadShell(threadRef)?.title.trim()) || gt`Thread`;
    moveThreadContextDragGhost(point, { title, count: threads.length });
    return true;
  };
  const dropThreadContextDrag = (point: { x: number; y: number }) => {
    const folderMove = resolveFolderMove(point);
    if (folderMove) {
      const { thread, projectId } = folderMove;
      openThreadWorkspaceDialog(
        scopeThreadRef(thread.environmentId, thread.id),
        "project",
        projectId,
      );
      return true;
    }
    if (contextDragKeyRef.current === null || !pointerOutsideThreadList(point)) return false;
    restoreDragScroll();
    dropThreadContext(point, contextDragThreads());
    return true;
  };
  // useSensor memoizes options identity; fresh options rebuild DndContext and every sortable row.
  const pointerSensorOptions = {
    distance: SIDEBAR_DRAG_DISTANCE,
    onAttach: attachDragSensor,
    onFinish: finishThreadDrag,
    onMove: moveThreadContextDrag,
    onDrop: dropThreadContextDrag,
    commitReleasePosition: true,
  };
  const dndSensors = useSensors(useSensor(SidebarPointerSensor, pointerSensorOptions));
  const sectionByThreadKeyRef = useRef(sectionByThreadKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes committed list data to refs read by stable drag and sweep callbacks
  useLayoutEffect(() => {
    projectGroupsRef.current = projectGroups;
    orderedThreadKeysRef.current = orderedThreadKeys;
    threadByKeyRef.current = threadByKey;
    settledThreadKeysRef.current = settledThreadKeys;
    snoozedThreadKeysRef.current = snoozedThreadKeys;
    sectionByThreadKeyRef.current = sectionByThreadKey;
    groupEntryByKeyRef.current = groupEntryByKey;
    groupKeyByThreadKeyRef.current = groupKeyByThreadKey;
    orderedProjectsRef.current = orderedProjects;
  });
  const startActionSweep = useStableCallback(
    (threadRef: ScopedThreadRef, action: SidebarSweepAction, event: PointerEvent) => {
      const originKey = scopedThreadKey(threadRef);
      const originSection = sectionByThreadKeyRef.current.get(originKey);
      const canApply = (key: string) => {
        const thread = threadByKeyRef.current.get(key);
        return (
          thread !== undefined &&
          // Grouped rows have no section of their own and are never swept.
          originSection !== undefined &&
          sectionByThreadKeyRef.current.get(key) === originSection &&
          serverConfigs.has(thread.environmentId)
        );
      };
      let targetKey: string | null = null;
      let sweptKeys: string[] = [];
      const sweepTo = (key: string | null) => {
        if (key === null || key === targetKey) return;
        targetKey = key;
        sweptKeys = resolveSidebarSweepKeys(orderedThreadKeysRef.current, originKey, key, canApply);
        setActionSweep({ action, keys: new Set(sweptKeys) });
      };
      dragSensorRef.current = new SidebarPointerSensor({
        active: originKey,
        event,
        options: {
          distance: SIDEBAR_DRAG_DISTANCE,
          onAttach: () => {},
          onFinish: () => {
            dragSensorRef.current = null;
            setActionSweep(null);
          },
          // Leaving the list backs out of the press: show no sweep, and a release there applies nothing.
          onMove: (point) => {
            if (!pointerOutsideThreadList(point)) return false;
            targetKey = null;
            sweptKeys = [];
            setActionSweep(null);
            return true;
          },
          onDrop: pointerOutsideThreadList,
        },
        onPending: () => {},
        onStart: () => sweepTo(originKey),
        onMove: ({ y }) =>
          sweepTo(threadListRef.current && sidebarThreadKeyAtY(threadListRef.current, y)),
        onEnd: () => {
          const keys = sweptKeys.filter(canApply);
          if (action === "settle") {
            settleThreads(keys);
            return;
          }
          for (const key of keys) {
            const ref = parseScopedThreadKey(key);
            if (ref === null) continue;
            if (action === "unsettle") attemptUnsettle(ref);
            else attemptUnsnooze(ref);
          }
        },
        onCancel: () => {},
        onAbort: () => {},
      });
    },
  );
  // Release during render when server state catches up so canonical order appears in the same frame.
  if (
    optimisticDrop !== null &&
    isOptimisticDropReleased({
      optimisticDrop,
      threads,
      pinnedKeys,
      activeKeys,
      now: snoozeNow,
    })
  ) {
    setOptimisticDrop(null);
  }
  if (
    optimisticGroupOrder !== null &&
    isOptimisticGroupOrderReleased({ optimisticGroupOrder, groupEntryByKey, threads })
  ) {
    setOptimisticGroupOrder(null);
  }
  const attemptPin = (threadRef: ScopedThreadRef) => {
    void (async () => {
      const result = await pinThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to pin thread`,
            description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };
  const attemptUnpin = (
    threadRef: ScopedThreadRef,
    confirmation?: ReturnType<typeof requestThreadsUnpinConfirmation>,
  ) => {
    void (async () => {
      const result = await confirmAndUnpinThread(threadRef, confirmation);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to unpin thread`,
            description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };

  const handleThreadDragStart = (event: DragStartEvent) => {
    const activeKey = String(event.active.id);
    const isThread = threadByKeyRef.current.has(activeKey);
    // Headings and group rows only rearrange the Active tree; they never
    // drag out as context.
    contextDragKeyRef.current = isThread ? activeKey : null;
    // A grouped chat sits in its group's section.
    const activeGroupKey = groupKeyByThreadKeyRef.current.get(activeKey);
    const activeSection = isThread
      ? (sectionByThreadKey.get(activeKey) ??
        (activeGroupKey === undefined
          ? undefined
          : groupEntryByKeyRef.current.get(activeGroupKey)?.section))
      : "active";
    if (activeSection === undefined) return;
    // Active-tree rows and group chats only rearrange where they are: no
    // section labels open, and the lifted row stays below Pinned.
    const arranging = !isThread || activeSection === "active" || activeGroupKey !== undefined;
    listMotionRef.current?.suspend();
    const list = threadListRef.current;
    const viewport = list?.closest('[data-slot="scroll-area-viewport"]');
    // The labels are sized in rem, and the interface font size setting changes the root size.
    const labelHeight = arranging
      ? 0
      : (SIDEBAR_DRAG_LABEL_HEIGHT *
          Number.parseFloat(getComputedStyle(document.documentElement).fontSize)) /
        16;
    // dnd-kit compensates for the headers above the lifted row once, on pickup.
    dragScrollRef.current =
      viewport &&
      (projectFolders === null || activeSection === "pinned") &&
      activeSection !== "working"
        ? {
            viewport,
            top: viewport.scrollTop,
            labelHeight: labelHeight * (activeSection === "pinned" ? 1 : 2),
            outside: false,
          }
        : null;
    // Active rows stay below Pinned; a pinned group's chats stay in Pinned.
    const belowPinned = arranging && activeSection === "active";
    const header = list?.querySelector<HTMLElement>(
      belowPinned
        ? '[data-testid="sidebar-pinned-divider"]'
        : '[data-testid="sidebar-pinned-header"]',
    );
    if (list && header) {
      const listRect = list.getBoundingClientRect();
      const scale = list.offsetWidth > 0 ? listRect.width / list.offsetWidth : 1;
      dragLabelOffsetRef.current =
        header.getBoundingClientRect().top - listRect.top + labelHeight * scale;
    } else {
      dragLabelOffsetRef.current = 0;
    }
    // Ctrl draws no upstream thread groups, so no drag carries rows with it.
    dragCarriedRef.current = null;
    const firstShelf = list?.querySelector(
      '[data-testid="sidebar-working-header"], [data-testid="sidebar-snoozed-header"], [data-testid="sidebar-settled-header"]',
    );
    const scale = labelHeight / SIDEBAR_DRAG_LABEL_HEIGHT;
    // Match the sorting strategy's measured card height and fallback when the list has only slim rows.
    const cardGrowth =
      activeSection === "settled" || activeSection === "snoozed"
        ? (list
            ?.querySelector('[data-testid="sidebar-row-card"]')
            ?.closest("li")
            ?.getBoundingClientRect().height ?? 82 * scale) -
          36 * scale
        : 0;
    const hints =
      Number(
        activeThreads.length === 0 || (activeSection === "active" && activeThreads.length === 1),
      ) +
      Number(
        renderedSettledThreads.length === 0 ||
          (activeSection === "settled" && renderedSettledThreads.length === 1),
      );
    setDragState({
      activeKey,
      activeSection,
      arranging,
      targetSection: activeSection,
      contextDrag: false,
      overFolder: false,
      // Two labels, the hints, and a slim row turning into a card, less the space above the shelves
      // and the room the list gains for the labels.
      reach:
        2 * labelHeight +
        hints * (36 * scale + 1) +
        cardGrowth -
        (firstShelf ? Number.parseFloat(getComputedStyle(firstShelf).marginTop) : 0) -
        (viewport && dragScrollRef.current
          ? Math.max(
              0,
              viewport.clientHeight + dragScrollRef.current.labelHeight - viewport.scrollHeight,
            )
          : 0),
      occurredAt: new Date().toISOString(),
      activationY:
        event.activatorEvent instanceof PointerEvent ? event.activatorEvent.clientY : null,
    });
  };
  const hasProjectFolders = projectFolders !== null && projectFolders.length > 0;
  // Subscribe to draft content only when an otherwise empty sidebar could toggle its empty state.
  const canShowEmptyState =
    showThreadList &&
    draftIds.length === 0 &&
    !hasProjectFolders &&
    // Grouped chats count; sidebarThreadCount includes them.
    sidebarThreadCount - settledCount === 0 &&
    (settledCount === 0 || scopedProjectGroups.length > 0);
  const showEmptyState = useComposerDraftStore(
    (store) =>
      canShowEmptyState &&
      !Object.entries(store.draftThreadsByThreadKey).some(
        ([draftKey, session]) =>
          session.promotedTo == null &&
          !excludedEnvironmentIds.has(session.environmentId) &&
          (scopedProjectKeys === null ||
            scopedProjectKeys.has(`${session.environmentId}:${session.projectId}`)) &&
          (environmentScopeId === null || session.environmentId === environmentScopeId) &&
          (draftTerminalLabel(session, draftTerminalLabels) !== null ||
            composerDraftHasUserContent(store.draftsByThreadKey[draftKey])),
      ),
  );
  const sidebarListItemsFresh = ((): readonly SidebarListItem[] => {
    const rowsOf = (
      list: readonly EnvironmentThreadShell[],
      section: SidebarSection,
    ): SidebarListItem[] =>
      list.map((thread) => {
        const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
        return { kind: "thread", key, section };
      });
    // Each group row is followed by its rendered members.
    const groupRowsOf = (
      shown: ReadonlyArray<{
        readonly entry: SidebarGroupEntry;
        readonly renderedMembers: readonly EnvironmentThreadShell[];
      }>,
      section: "pinned" | "snoozed" | "settled",
    ): SidebarListItem[] =>
      shown.flatMap(({ entry, renderedMembers }) => [
        { kind: "group", key: entry.key, section },
        ...renderedMembers.map((thread): SidebarListItem => ({
          kind: "thread",
          key: threadShellKey(thread),
          section,
          groupKey: entry.key,
        })),
      ]);
    // Boring mode keeps a pinned open project or one the user filtered to, so it can start a thread.
    if (!hasProjectFolders && sidebarThreadCount === 0) {
      return [];
    }
    const items: SidebarListItem[] = [{ kind: "marker", marker: "pinned-header" }];
    items.push(...groupRowsOf(shownGroupsBySection.pinned, "pinned"));
    items.push(...rowsOf(pinnedThreads, "pinned"));
    items.push({ kind: "marker", marker: "pinned-divider" });
    items.push({ kind: "marker", marker: "active-placeholder" });
    // Boring mode draws active rows inside its project folders instead.
    if (projectFolders === null) items.push(...activeTree.map(sidebarTreeEntryItem));
    if (workingThreads.length > 0) {
      items.push({ kind: "marker", marker: "working-header" });
      items.push(...rowsOf(visibleWorkingThreads, "working"));
    }
    if (snoozedThreads.length + snoozedGroups.length > 0) {
      items.push({ kind: "marker", marker: "snoozed-header" });
      items.push(...groupRowsOf(shownGroupsBySection.snoozed, "snoozed"));
      items.push(...rowsOf(visibleSnoozedThreads, "snoozed"));
    }
    items.push({ kind: "marker", marker: "settled-header" });
    items.push({ kind: "marker", marker: "settled-placeholder" });
    items.push(...groupRowsOf(shownGroupsBySection.settled, "settled"));
    items.push(...rowsOf(renderedSettledThreads, "settled"));
    return items;
  })();
  // Preserve the list while streamed updates leave order unchanged to retain row memoization.
  const sidebarListItemsKey = sidebarListItemsFresh
    .map((item) =>
      item.kind === "marker"
        ? item.marker
        : item.kind === "thread"
          ? `${item.section}:${item.key}:${item.groupKey ?? ""}`
          : `${sidebarListItemId(item)}:${"section" in item ? item.section : ""}`,
    )
    .join("\n");
  const [sidebarListItemsState, setSidebarListItems] = useState(sidebarListItemsFresh);
  const [sidebarListItemsKeyState, setSidebarListItemsKeyState] = useState(sidebarListItemsKey);
  let sidebarListItems = sidebarListItemsState;
  if (sidebarListItemsKeyState !== sidebarListItemsKey) {
    setSidebarListItemsKeyState(sidebarListItemsKey);
    setSidebarListItems(sidebarListItemsFresh);
    // Update the local list too; threadByKey already omits rows moved into collapsed shelves.
    sidebarListItems = sidebarListItemsFresh;
  }
  // Nothing below Pinned takes a drop between folders, and the sorting strategy has no place for
  // folder headers, so those rows stay out of it.
  const sortableListItems =
    projectFolders !== null && dragState?.activeSection === "pinned"
      ? sidebarListItems.slice(
          0,
          sidebarListItems.findIndex(
            (item) => item.kind === "marker" && item.marker === "pinned-divider",
          ) + 1,
        )
      : sidebarListItems;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels the dnd-kit drag sensor when the dragged row leaves the list
  useEffect(() => {
    if (
      dragState !== null &&
      !sidebarListItems.some((item) => sidebarListItemId(item) === dragState.activeKey)
    ) {
      cancelThreadDrag();
    }
  }, [cancelThreadDrag, dragState, sidebarListItems]);
  // Only order, section, or draft changes need layout reads and motion.
  const listMotionLayoutKey = [
    sidebarListItemsKey,
    projectFolders
      ?.map(
        (folder) =>
          `${folder.group.projectKey}:${folder.canShowLess}:${folder.threads.map(threadShellKey).join(",")}`,
      )
      .join("\n") ?? "",
    draftIds.join("\n"),
  ].join("\0");
  const listMotionAnimate = dragState === null && sidebarListItems.length + draftIds.length > 0;
  // Cache on both fields so layout-key changes trigger the effect even when animate is unchanged.
  const listMotionPass = { layoutKey: listMotionLayoutKey, animate: listMotionAnimate };
  const shelfLayoutKey = [
    workingShelfExpanded,
    snoozedShelfExpanded,
    settledShelfExpanded,
    showEmptyState,
  ].join(":");
  const previousShelfLayoutKeyRef = useRef(shelfLayoutKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records moved rows and updates list motion after each layout-affecting commit
  useLayoutEffect(() => {
    shiftGuardRef.current?.update();
    // Expanding a shelf or hiding the empty state shifts offsets even for stationary rows.
    const shelvesUnchanged = previousShelfLayoutKeyRef.current === shelfLayoutKey;
    previousShelfLayoutKeyRef.current = shelfLayoutKey;
    listMotionRef.current?.update(listMotionPass.animate && shelvesUnchanged);
  }, [listMotionPass, shelfLayoutKey]);
  // A drag that rearranges rows in place: projects, the groups and lone
  // chats inside a project, and the chats inside a group.
  // A chat or group dropped on another project's heading moves to that project on its machine.
  const resolveProjectMoveDrop = (activeId: string, overId: string) => {
    const headingPrefix = "sidebar-project-";
    if (!overId.startsWith(headingPrefix)) return null;
    const heading = projectGroupByScopeKey.get(overId.slice(headingPrefix.length));
    const groupPrefix = "sidebar-group-";
    const groupEntry = activeId.startsWith(groupPrefix)
      ? groupEntryByKey.get(activeId.slice(groupPrefix.length))
      : undefined;
    const thread = groupEntry === undefined ? threadByKey.get(activeId) : undefined;
    const source = groupEntry?.group ?? thread;
    if (heading === undefined || source === undefined) return null;
    if (thread !== undefined && !canMoveThreadWorkspace(thread)) return null;
    const onMachine = (ref: { readonly environmentId: EnvironmentId }) =>
      ref.environmentId === source.environmentId;
    if (
      heading.memberProjectRefs.some((ref) => onMachine(ref) && ref.projectId === source.projectId)
    )
      return null;
    const member = heading.memberProjectRefs.find(onMachine);
    const project =
      member === undefined
        ? undefined
        : projectMoveTargets(source.environmentId).find(
            (candidate) => candidate.id === member.projectId,
          );
    if (project === undefined) return null;
    return {
      headingKey: heading.projectKey,
      environmentId: source.environmentId,
      target:
        groupEntry === undefined
          ? { threadId: thread!.id, title: thread!.title }
          : { groupId: groupEntry.group.id, title: groupEntry.group.title },
      project,
    };
  };
  const resolveArrangement = (activeId: string, overId: string) => {
    if (resolveProjectMoveDrop(activeId, overId) !== null) return null;
    const arrangement = resolveSidebarArrangement({ items: sidebarListItems, activeId, overId });
    if (arrangement?.kind !== "member") return arrangement;
    // A group's chat order lives on the server, which must be able to store it.
    const thread = threadByKey.get(activeId);
    return thread !== undefined &&
      serverConfigById.get(thread.environmentId)?.environment.capabilities.threadGroupReorder ===
        true
      ? arrangement
      : null;
  };
  // Order is per device, like project order: the drop writes the full order
  // of what it rearranged and leaves everything else in place.
  const commitArrangement = (arrangement: SidebarArrangement) => {
    const store = useUiStateStore.getState();
    if (arrangement.kind === "unit") {
      const shells = readThreadShells();
      store.setGroupOrder(
        pruneSidebarUnitOrder({
          order: mergeSidebarOrder(store.groupOrder, arrangement.order),
          placed: arrangement.order,
          liveKeys: new Set([
            ...shells.map(threadShellKey),
            ...indexThreadGroups(readThreadGroups()).keys(),
          ]),
          chatGroupKeys: shells.flatMap((thread) => {
            const groupKey = sidebarThreadGroupKeyOf(thread);
            return groupKey === null ? [] : [[threadShellKey(thread), groupKey] as const];
          }),
        }),
      );
      return;
    }
    const logicalOrder = mergeSidebarOrder(
      projectGroups.map((project) => project.projectKey),
      arrangement.order,
    );
    const physicalOrder = logicalOrder.flatMap(
      (projectKey) =>
        projectGroupByScopeKey.get(projectKey)?.memberProjects.map(getProjectOrderKey) ?? [],
    );
    const placed = new Set(physicalOrder);
    store.setProjectOrder([
      ...physicalOrder,
      ...orderedProjects.map(getProjectOrderKey).filter((key) => !placed.has(key)),
    ]);
  };
  const handleThreadDragOver = (event: DragOverEvent) => {
    const activeKey = String(event.active.id);
    const overId = event.over ? String(event.over.id) : null;
    const projectMove = overId === null ? null : resolveProjectMoveDrop(activeKey, overId);
    setProjectMoveDropKey(projectMove?.headingKey ?? null);
    const arrangement = overId === null ? null : resolveArrangement(activeKey, overId);
    // Rearranging changes no section, so no section reads as the target;
    // nor does any hover of a grouped chat, which only reorders its group.
    const target =
      overId === null ||
      projectMove !== null ||
      arrangement !== null ||
      groupKeyByThreadKey.has(activeKey)
        ? null
        : resolveSidebarDropTarget(sidebarListItems, activeKey, overId);
    setDragState((current) =>
      current === null ||
      current.activeKey !== activeKey ||
      current.targetSection === (target?.section ?? null)
        ? current
        : { ...current, targetSection: target?.section ?? null },
    );
    const line = arrangement?.line ?? null;
    setArrangeLine(line === null ? null : measureArrangeLine(threadListRef.current, line));
  };
  // Keep non-drag orders constant to preserve sorting strategy and row identity during streaming.
  const { settledOrder: draggedSettledOrder, activeOrder: draggedActiveOrder } =
    dragState === null
      ? NO_DRAGGED_ORDERS
      : resolveDraggedOrders({
          drag: dragState,
          threadByKey,
          settledThreads,
          activeThreads,
          buildActiveTree,
        });
  const sortableIds = sortableListItems.map(sidebarListItemId);
  const sidebarSortingStrategy = createSidebarSortingStrategy({
    items: sortableListItems,
    enabled: !rowsAtRest,
    settledOrder: draggedSettledOrder,
    ...(draggedActiveOrder === undefined ? {} : { activeOrder: draggedActiveOrder }),
    settledExpanded: settledShelfExpanded,
    settledVisibleCount,
    routeThreadKey: routeRowThreadKey,
    snoozedThreadCount: snoozedThreads.length + snoozedGroups.length,
    // Every hover of a grouped chat leaves the list in place.
    holdsLayout: (activeId) => groupKeyByThreadKey.has(activeId),
    arranges: (activeId, overId) => resolveArrangement(activeId, overId) !== null,
  });
  const operableEnvironments = useEnvironmentsWithScope(
    connectedEnvironmentIds.map((environmentId) => ({ environmentId })),
    AuthOrchestrationOperateScope,
  );
  const { pinnedKeysById, activeKeysById, reorderableKeys } = deriveSidebarReorderKeys({
    enabled: dragState !== null,
    threads: listedThreads,
    activeThreads,
    workingShelfEnabled,
    inboxReturnAt,
    draggableThreadKeys,
    threadByKey,
    operableEnvironments,
  });
  const draggedThreadKey = dragState?.activeKey;
  const draggedFromSection = dragState?.activeSection;
  const dragActivationY = dragState?.activationY;
  const dndCollisionDetection = (() => {
    if (draggedThreadKey === undefined || draggedFromSection === undefined)
      return createSidebarCollisionDetection(() => true);
    const source = threadByKey.get(draggedThreadKey);
    if (source === undefined) {
      return createSidebarCollisionDetection(
        (id) =>
          resolveArrangement(draggedThreadKey, id) !== null ||
          resolveProjectMoveDrop(draggedThreadKey, id) !== null,
      );
    }
    return createSidebarCollisionDetection(
      (id) => {
        if (resolveArrangement(draggedThreadKey, id) !== null) return true;
        if (resolveProjectMoveDrop(draggedThreadKey, id) !== null) return true;
        // A grouped chat's own pin and settle state no longer place it.
        if (groupKeyByThreadKey.has(draggedThreadKey)) return false;
        const target = resolveSidebarDropTarget(sidebarListItems, draggedThreadKey, id);
        if (target === null) return false;
        // Between folders, only a drag within Pinned changes the list.
        if (
          projectFolders !== null &&
          (draggedFromSection !== "pinned" || target.section !== "pinned")
        )
          return false;
        return (
          planSidebarThreadDrop({
            activeKey: draggedThreadKey,
            activeSection: draggedFromSection,
            activePinned: source.pinnedAt != null,
            activeSettled: source.settledOverride === "settled",
            supportsSettlement: serverConfigs.has(source.environmentId),
            target,
            pinnedOrder: pinnedKeys,
            pinnedKeysById,
            reorderableKeys,
            activeOrder: activeKeys,
            activeKeysById,
            activeTimeOrdered: true,
          }).kind !== "none"
        );
      },
      {
        items: sidebarListItems,
        activationY: dragActivationY ?? null,
      },
    );
  })();
  const handleThreadDragEnd = (event: DragEndEvent) => {
    setProjectMoveDropKey(null);
    const activeKey = String(event.active.id);
    // Between folders, only a drag within Pinned changes the list.
    if (projectFolders !== null && sectionByThreadKey.get(activeKey) !== "pinned") return;
    const projectMove =
      event.over === null ? null : resolveProjectMoveDrop(activeKey, String(event.over.id));
    if (projectMove !== null) {
      const moved =
        "groupId" in projectMove.target
          ? groupEntryByKey.get(activeKey.slice("sidebar-group-".length))?.members
          : [threadByKey.get(activeKey)];
      if (
        !checkThreadOperations(
          (moved ?? []).filter((thread) => thread !== undefined),
          undefined,
          messages,
        )
      )
        return;
      void moveChatsToProject(projectMove.environmentId, projectMove.target, projectMove.project);
      return;
    }
    const arrangement =
      event.over === null ? null : resolveArrangement(activeKey, String(event.over.id));
    if (arrangement !== null && arrangement.kind !== "member") {
      if (arrangement.changed) commitArrangement(arrangement);
      return;
    }
    if (arrangement !== null) {
      const reorderGroupKey = arrangement.scopeKey;
      if (!arrangement.changed || reorderGroupKey === null) return;
      const members = groupEntryByKey.get(reorderGroupKey)?.members ?? [];
      const order = arrangement.order;
      const assignments = planGroupMemberReorder({
        orderedIds: order,
        keysById: new Map(members.map((thread) => [threadShellKey(thread), thread.groupOrderKey])),
        movedId: activeKey,
      });
      if (assignments.length === 0 || !checkThreadOperations(members, undefined, messages)) return;
      const groupDrop = {
        groupKey: reorderGroupKey,
        order,
        assignedKeys: new Map(assignments.map(({ id, orderKey }) => [id, orderKey])),
      };
      setOptimisticGroupOrder(groupDrop);
      void (async () => {
        // Writes run bottom-up (see planGroupMemberReorder); stop on failure so the
        // keys already written keep their planned order.
        for (const assignment of assignments) {
          const thread = threadByKey.get(assignment.id);
          if (thread === undefined) continue;
          const result = await reorderGroupThread({
            environmentId: thread.environmentId,
            input: { threadId: thread.id, orderKey: assignment.orderKey },
          });
          if (result._tag === "Success") continue;
          // A late failure must not cancel a newer drag's preview.
          setOptimisticGroupOrder((current) => (current === groupDrop ? null : current));
          if (!isAtomCommandInterrupted(result)) {
            const error = squashAtomCommandFailure(result);
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title: messages(msg("Failed to reorder chats")),
                description:
                  error instanceof Error ? error.message : messages(msg("An error occurred.")),
              }),
            );
          }
          return;
        }
      })();
      return;
    }
    // Grouped chats otherwise move only between groups.
    if (groupKeyByThreadKey.has(activeKey)) return;
    const activeSection = sectionByThreadKey.get(activeKey);
    // dnd-kit publishes `over` in an effect, one commit behind the measured collisions.
    const overId = event.collisions?.[0]?.id ?? event.over?.id;
    const target =
      overId === undefined
        ? null
        : resolveSidebarDropTarget(sidebarListItems, activeKey, String(overId));
    const activeThread = threadByKey.get(activeKey);
    if (activeSection === undefined || target === null || activeThread === undefined) return;
    if (projectFolders !== null && target.section !== "pinned") return;
    const threadRef = scopeThreadRef(activeThread.environmentId, activeThread.id);
    const plan = planSidebarThreadDrop({
      activeKey,
      activeSection,
      activePinned: activeThread.pinnedAt != null,
      activeSettled: activeThread.settledOverride === "settled",
      supportsSettlement: serverConfigs.has(activeThread.environmentId),
      target,
      pinnedOrder: pinnedKeys,
      pinnedKeysById,
      reorderableKeys,
      activeOrder: activeKeys,
      activeKeysById,
      // Chat drops change lifecycle; project and group placement stays fixed.
      activeTimeOrdered: true,
    });
    if (plan.kind === "none") return;
    if (plan.kind === "settle" && settlingThreadKeysRef.current.has(activeKey)) return;
    const assignments =
      plan.kind === "pin"
        ? [
            ...(plan.orderKey === undefined ? [] : [{ id: activeKey, orderKey: plan.orderKey }]),
            ...plan.extraAssignments,
          ]
        : plan.kind === "reorder-pinned" || plan.kind === "move-active"
          ? plan.assignments
          : [];
    if (
      !checkThreadOperations(
        [activeKey, ...assignments.map(({ id }) => id)].flatMap((key) => {
          const thread = threadByKey.get(key);
          return thread ? [thread] : [];
        }),
        undefined,
        messages,
      )
    )
      return;
    const drop = {
      key: activeKey,
      sourceSection: activeSection,
      section: target.section,
      occurredAt: new Date().toISOString(),
      clearsSnooze:
        plan.kind === "pin" ||
        plan.kind === "settle" ||
        (plan.kind === "move-active" && plan.unsnooze),
      order: plan.kind === "settle" ? null : plan.order,
      // Stored keys, not sort keys: an unpinned row gaining its implied key is not a foreign write.
      keysAtDrop:
        target.section === "active"
          ? new Map([...threadByKey].map(([key, thread]) => [key, thread.activeOrderKey ?? null]))
          : pinnedKeysById,
      assignedKeys: new Map(assignments.map(({ id, orderKey }) => [id, orderKey])),
    };
    setOptimisticDrop(drop);
    void (async () => {
      const run = async (
        operation: Promise<AtomCommandResult<unknown, unknown>>,
        title: string,
      ) => {
        const result = await operation;
        if (result._tag === "Success") return true;
        setOptimisticDrop((current) => (current === drop ? null : current));
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title,
              description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
            }),
          );
        }
        return false;
      };
      switch (plan.kind) {
        case "settle": {
          settlingThreadKeysRef.current.add(activeKey);
          const navigateAfterSettle = planForwardNavigation(activeKey);
          if (navigateAfterSettle) departRouteThread(activeKey);
          const settled = await run(settleThread(threadRef), gt`Failed to settle thread`).finally(
            () => settlingThreadKeysRef.current.delete(activeKey),
          );
          if (
            settled &&
            shouldNavigateAfterThreadPark({
              threadKey: activeKey,
              currentThreadKey: readRouteThreadKey(router),
              action: "settle",
              now: new Date().toISOString(),
              thread: readThreadShell(threadRef),
            })
          )
            navigateAfterSettle?.();
          else stayOnRouteThread(activeKey);
          return;
        }
        case "move-active":
          if (plan.unpin && !(await run(unpinThread(threadRef), gt`Failed to unpin thread`)))
            return;
          if (
            plan.unsettle &&
            !(await run(unsettleThread(threadRef), gt`Failed to un-settle thread`))
          )
            return;
          if (plan.unsnooze && !(await run(unsnoozeThread(threadRef), gt`Failed to wake thread`)))
            return;
          break;
        case "pin":
          if (
            !(await run(
              pinThread(threadRef, plan.orderKey === undefined ? {} : { orderKey: plan.orderKey }),
              gt`Failed to pin thread`,
            ))
          )
            return;
          break;
        case "reorder-pinned":
          break;
      }
      const keyWrites = plan.kind === "pin" ? plan.extraAssignments : plan.assignments;
      for (const assignment of keyWrites) {
        const thread = threadByKey.get(assignment.id);
        if (thread === undefined) continue;
        if (
          !(await run(
            (plan.kind === "move-active" ? reorderActiveThread : reorderPinnedThread)(
              scopeThreadRef(thread.environmentId, thread.id),
              assignment.orderKey,
            ),
            plan.kind === "move-active"
              ? gt`Failed to reorder active threads`
              : gt`Failed to reorder pinned threads`,
          ))
        )
          return;
      }
    })();
  };
  const performSnooze = async (
    threadRef: ScopedThreadRef,
    preset: Pick<SnoozePreset, "snoozedUntil">,
    opts: { coSnoozingKeys?: ReadonlySet<string> } = {},
  ) => {
    const threadKey = scopedThreadKey(threadRef);
    if (snoozingThreadKeysRef.current.has(threadKey)) {
      return { status: "skipped" } as const;
    }
    snoozingThreadKeysRef.current.add(threadKey);
    const navigateAfterSnooze = planForwardNavigation(threadKey, opts.coSnoozingKeys);
    if (navigateAfterSnooze) departRouteThread(threadKey);
    const result = await snoozeThread(threadRef, preset.snoozedUntil);
    snoozingThreadKeysRef.current.delete(threadKey);
    if (result._tag === "Failure") {
      stayOnRouteThread(threadKey);
      return isAtomCommandInterrupted(result)
        ? ({ status: "interrupted" } as const)
        : ({ status: "failure", error: squashAtomCommandFailure(result) } as const);
    }
    if (
      shouldNavigateAfterThreadPark({
        threadKey,
        currentThreadKey: readRouteThreadKey(router),
        action: "snooze",
        now: new Date().toISOString(),
        thread: readThreadShell(threadRef),
      })
    ) {
      navigateAfterSnooze?.();
    } else {
      stayOnRouteThread(threadKey);
    }
    return { status: "success" } as const;
  };
  const attemptSnooze = useStableCallback(
    (
      threadRef: ScopedThreadRef,
      preset: Pick<SnoozePreset, "snoozedUntil">,
      opts: { coSnoozingKeys?: ReadonlySet<string> } = {},
    ) => {
      void (async () => {
        const outcome = await performSnooze(threadRef, preset, opts);
        if (outcome.status === "failure") {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Failed to snooze thread`,
              description: thrownErrorMessage(outcome.error, messages) ?? gt`An error occurred.`,
            }),
          );
          return;
        }
      })();
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this sidebar's snooze handler in the module-level snoozeAndAdvance registry
  useEffect(() => registerSnoozeAndAdvance(attemptSnooze), [attemptSnooze]);

  const handleMultiSelectContextMenu = useStableCallback(
    async (position: { x: number; y: number }, source: ContextMenuSource) => {
      const api = readLocalApi();
      if (!api) return;
      const selectedThreadKeys = [...useThreadSelectionStore.getState().selectedThreadKeys];
      const threadKeys = selectedListedThreadKeys(orderedThreadKeysRef.current);
      if (threadKeys.length === 0) return;
      const count = threadKeys.length;
      const selectionNow = new Date();
      const selectedThreads = threadKeys.flatMap((threadKey) => {
        const thread = threadByKeyRef.current.get(threadKey);
        return thread ? [thread] : [];
      });
      const settlingThreads = selectedThreads.filter(
        (thread) => thread.settledOverride !== "settled",
      );
      const canSnoozeSelection = selectedThreads.every(
        (thread) =>
          serverConfigs.has(thread.environmentId) &&
          canSnooze(thread, { now: selectionNow.toISOString() }),
      );
      const titleRegenerationThreads = selectedThreads.filter((thread) =>
        serverConfigs.has(thread.environmentId),
      );
      const regeneratableTitleThreads = titleRegenerationThreads.filter(
        (thread) => thread.titleRegeneration == null,
      );
      const titleRegenerationMenuItem = buildBulkTitleRegenerationContextMenuItem(
        {
          supportedCount: titleRegenerationThreads.length,
          actionableCount: regeneratableTitleThreads.length,
        },
        messages,
      );
      const pinnedSelectedThreads = selectedThreads.filter(
        (thread) => serverConfigs.has(thread.environmentId) && thread.pinnedAt != null,
      );
      const unpinMenuItem = buildBulkUnpinContextMenuItem(
        {
          pinnedCount: pinnedSelectedThreads.length,
        },
        messages,
      );
      // Same rule as the single-thread menu: only a settled, completed run can be marked unread.
      const markUnreadThreads = selectedThreads.filter(
        (thread) =>
          canMarkLatestRunUnread(thread.latestRun, thread.source) &&
          threadRuntimeCanArchive(thread.runtime),
      );
      // Presets sync across environments, so the first selected thread's stand for all.
      const menuOpenedAt = new Date();
      const snoozePresets = resolveSnoozePresets(
        menuOpenedAt,
        timestampFormat,
        selectedThreads[0]!.environmentId,
        messages,
      );
      // The open chat anchors a grouping: the others join its group.
      const groupAnchor =
        selectedThreads.find(
          (thread) =>
            scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) ===
            readRouteThreadKey(router),
        ) ?? selectedThreads[0];
      const groupTarget =
        groupAnchor === undefined ||
        serverConfigById.get(groupAnchor.environmentId)?.environment.capabilities.threadGroups !==
          true
          ? null
          : resolveGroupThreadsTarget(selectedThreads, groupAnchor);
      const groupTargetTitle =
        groupTarget?.groupId == null || groupAnchor === undefined
          ? null
          : (threadGroupByKey.get(
              threadGroupKey({
                environmentId: groupAnchor.environmentId,
                groupId: groupTarget.groupId,
              }),
            )?.title ?? null);
      const clicked = await settlePromise(() =>
        api.contextMenu.show(
          // Same groups as the single-thread menu: status, edit and organize, remove.
          joinMenuGroups([
            [
              ...(unpinMenuItem
                ? [{ ...unpinMenuItem, disabled: !canOperateThreads(pinnedSelectedThreads) }]
                : []),
              ...(canSnoozeSelection
                ? [
                    {
                      id: "snooze",
                      label: gt`Snooze (${{ count }})`,
                      disabled: !canOperateThreads(selectedThreads, true),
                      children: [
                        ...snoozePresets.map((preset) => ({
                          id: `snooze:${preset.id}`,
                          label: preset.label,
                          detail: preset.whenLabel,
                          disabled: !canOperateThreads(selectedThreads, true),
                        })),
                        {
                          id: "snooze:custom",
                          label: gt`Custom…`,
                          separatorBefore: snoozePresets.length > 0,
                          disabled: !canOperateThreads(selectedThreads, true),
                        },
                      ],
                    },
                  ]
                : []),
              {
                id: "settle",
                label: gt`Settle (${{ count: settlingThreads.length }})`,
                disabled: settlingThreads.length === 0 || !canOperateThreads(settlingThreads, true),
              },
              ...(markUnreadThreads.length > 0
                ? [
                    {
                      id: "mark-unread",
                      label: gt`Mark unread (${{ count: markUnreadThreads.length }})`,
                    },
                  ]
                : []),
            ],
            [
              ...(titleRegenerationMenuItem
                ? [
                    {
                      ...titleRegenerationMenuItem,
                      disabled:
                        titleRegenerationMenuItem.disabled ||
                        !canOperateThreads(regeneratableTitleThreads),
                    },
                  ]
                : []),
              ...(groupTarget !== null
                ? [
                    {
                      id: "group",
                      label:
                        groupTargetTitle === null
                          ? messages(msg`Group chats (${{ count }})`)
                          : messages(
                              msg`Move to “${{ group: groupTargetTitle }}” (${{ count: groupTarget.moving }})`,
                            ),
                      disabled: !canOperateThreads(selectedThreads),
                    },
                  ]
                : []),
            ],
            [
              {
                id: "delete",
                label: gt`Delete (${{ count }})`,
                destructive: true,
                disabled: !canOperateThreads(selectedThreads),
              },
            ],
          ]),
          position,
          source,
        ),
      );
      if (clicked._tag === "Failure" || clicked.value === null) return;
      const actionTargets =
        clicked.value === "unpin"
          ? pinnedSelectedThreads
          : clicked.value === "regenerate-title"
            ? regeneratableTitleThreads
            : clicked.value === "settle"
              ? settlingThreads.flatMap((thread) => {
                  const current = threadByKeyRef.current.get(
                    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
                  );
                  return current && current.settledOverride !== "settled" ? [current] : [];
                })
              : selectedThreads;
      if (clicked.value === "settle" && actionTargets.length === 0) return;
      if (
        clicked.value !== "mark-unread" &&
        !checkThreadOperations(actionTargets, isThreadTriageAction(clicked.value), messages)
      )
        return;
      if (clicked.value === "group") {
        if (groupAnchor === undefined) return;
        clearSelection();
        await groupActions.groupThreads(selectedThreads, groupAnchor);
        return;
      }
      if (clicked.value?.startsWith("snooze:")) {
        const preset =
          clicked.value === "snooze:custom"
            ? await requestCustomSnooze()
            : pickSnoozePreset(
                snoozePresets,
                clicked.value.slice("snooze:".length),
                timestampFormat,
                selectedThreads[0]!.environmentId,
                messages,
              );
        if (preset) {
          const coSnoozingKeys = new Set(threadKeys);
          clearSelection();
          const outcomes = await Promise.all(
            selectedThreads.map(async (thread) => {
              const threadRef = scopeThreadRef(thread.environmentId, thread.id);
              const outcome = await performSnooze(threadRef, preset, { coSnoozingKeys });
              return { outcome, threadRef };
            }),
          );
          const snoozedThreadRefs = outcomes.flatMap(({ outcome, threadRef }) =>
            outcome.status === "success" ? [threadRef] : [],
          );
          const failures = outcomes.flatMap(({ outcome }) =>
            outcome.status === "failure" ? [outcome.error] : [],
          );

          if (failures.length > 0) {
            const firstError = failures[0];
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title:
                  snoozedThreadRefs.length > 0
                    ? gt`${plural(
                        { count: failures.length },
                        {
                          one: part`Failed to snooze ${{ count: failures.length }} thread`,
                          other: part`Failed to snooze ${{ count: failures.length }} threads`,
                        },
                      )}`
                    : gt`Failed to snooze threads`,
                description: thrownErrorMessage(firstError, messages) ?? gt`An error occurred.`,
              }),
            );
          }
        }
        return;
      }
      if (clicked.value === "unpin") {
        const confirmation =
          pinnedSelectedThreads.length > 1
            ? requestThreadsUnpinConfirmation(pinnedSelectedThreads.length)
            : undefined;
        for (const thread of pinnedSelectedThreads) {
          attemptUnpin(scopeThreadRef(thread.environmentId, thread.id), confirmation);
        }
        clearSelection();
        return;
      }
      if (clicked.value === "regenerate-title") {
        clearSelection();
        const toast = titleRegenerationToast(
          await Promise.all(
            regeneratableTitleThreads.map((thread) =>
              regenerateThreadTitle({
                environmentId: thread.environmentId,
                input: { threadId: thread.id },
              }),
            ),
          ),
          messages,
        );
        if (toast) toastManager.add(toast);
        return;
      }
      if (clicked.value === "settle") {
        settleThreads(
          actionTargets.map((thread) =>
            scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
          ),
        );
        clearSelection();
        return;
      }
      if (clicked.value === "mark-unread") {
        for (const thread of markUnreadThreads) {
          markThreadUnread(scopeThreadRef(thread.environmentId, thread.id));
        }
        clearSelection();
        return;
      }
      if (clicked.value !== "delete") return;
      if (confirmThreadDelete) {
        const confirmed = await settlePromise(() =>
          api.dialogs.confirm(
            [
              gt`${plural(
                { count },
                {
                  one: part`Delete ${{ count }} thread?`,
                  other: part`Delete ${{ count }} threads?`,
                },
              )}`,
              gt`This permanently clears conversation history for these threads.`,
            ].join("\n"),
            { variant: "destructive" },
          ),
        );
        if (confirmed._tag === "Failure" || !confirmed.value) return;
      }
      if (
        !checkThreadOperations(
          threadKeys.flatMap((threadKey) => {
            const thread = threadByKeyRef.current.get(threadKey);
            return thread ? [thread] : [];
          }),
          undefined,
          messages,
        )
      )
        return;
      const { deletedThreadKeys, firstFailure } = await deleteSelectedThreadEntries({
        entries: threadKeys.map((threadKey) => ({ threadKey })),
        delete: async ({ threadKey }, deletedThreadKeys) => {
          const thread = threadByKeyRef.current.get(threadKey);
          if (!thread) return null;
          return deleteThread(scopeThreadRef(thread.environmentId, thread.id), {
            deletedThreadKeys,
          });
        },
      });
      if (firstFailure !== null) {
        const firstError = squashAtomCommandFailure(firstFailure);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to delete threads`,
            description: thrownErrorMessage(firstError, messages) ?? gt`An error occurred.`,
          }),
        );
      }
      removeFromSelection(
        getThreadKeysToDeselectAfterDelete(selectedThreadKeys, deletedThreadKeys, (threadKey) => {
          const threadRef = parseScopedThreadKey(threadKey);
          return threadRef !== null && readThreadShell(threadRef) !== null;
        }),
      );
    },
  );

  const handleDraftContextMenu = useStableCallback(
    (draftId: DraftId, position: { x: number; y: number }, source: ContextMenuSource) => {
      void (async () => {
        const api = readLocalApi();
        const session = useComposerDraftStore.getState().getDraftSession(draftId);
        if (!api || !session || session.promotedTo) return;
        const projectGroup = projectGroupsRef.current.find((group) =>
          group.memberProjectRefs.some(
            (ref) =>
              ref.environmentId === session.environmentId && ref.projectId === session.projectId,
          ),
        );
        const workspacePath =
          session.worktreePath ??
          projectByKey.get(`${session.environmentId}:${session.projectId}`)?.workspaceRoot;
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            buildDraftActionMenuItems(
              {
                hasPath: Boolean(workspacePath),
                hasBranch: Boolean(session.branch),
                hasProject: projectGroup != null,
              },
              messages,
            ),
            position,
            source,
          ),
        );
        if (clicked._tag === "Failure") return;
        switch (clicked.value) {
          case "project-settings":
            if (projectGroup)
              openProjectSettings(projectGroup, {
                environmentId: session.environmentId,
                projectId: session.projectId,
              });
            return;
          case "copy-path":
            if (workspacePath) copyPathToClipboard(workspacePath, { path: workspacePath });
            return;
          case "copy-branch":
            if (session.branch) copyBranchToClipboard(session.branch, { branch: session.branch });
            return;
          case "discard": {
            // The menu may outlive draft promotion; discarding then would strand the send.
            const current = useComposerDraftStore.getState().getDraftSession(draftId);
            if (current && !current.promotedTo) discardComposerDraft(draftId);
            return;
          }
        }
      })();
    },
  );

  const handleThreadContextMenu = useStableCallback(
    (
      threadRef: ScopedThreadRef,
      position: { x: number; y: number },
      source: ContextMenuSource,
      fromSearch = false,
    ) => {
      void (async () => {
        const api = readLocalApi();
        if (!api) return;
        const threadKey = scopedThreadKey(threadRef);
        const selectionState = useThreadSelectionStore.getState();
        // Search results are not selectable rows, so they always act on their own thread.
        if (
          !fromSearch &&
          selectionState.hasSelection() &&
          selectionState.selectedThreadKeys.has(threadKey)
        ) {
          await handleMultiSelectContextMenu(position, source);
          return;
        }
        // Search results also reach threads in collapsed shelves, which are not rendered rows.
        const thread =
          threadByKeyRef.current.get(threadKey) ??
          searchableThreads.find((candidate) => threadShellKey(candidate) === threadKey);
        if (!thread) return;
        const threadWorkspacePath =
          thread.worktreePath ??
          projectByKey.get(`${thread.environmentId}:${thread.projectId}`)?.workspaceRoot ??
          null;
        const configLoaded = serverConfigs.has(thread.environmentId);
        const supportsThreadGroups =
          serverConfigById.get(thread.environmentId)?.environment.capabilities.threadGroups ===
          true;
        const isRegeneratingTitle = thread.titleRegeneration != null;
        // A grouped chat's shelf is its group's: its own settle state still
        // shows, while Pin and Snooze act on the group.
        const groupKey = groupKeyByThreadKeyRef.current.get(threadKey);
        const groupEntry =
          groupKey === undefined ? undefined : groupEntryByKeyRef.current.get(groupKey);
        const isSettled = groupEntry
          ? configLoaded && thread.settledOverride === "settled"
          : settledThreadKeysRef.current.has(threadKey);
        // A grouped chat sits on its group's shelf, but keeps any snooze of its own.
        const isSnoozed = groupEntry
          ? configLoaded && effectiveSnoozed(thread, { now: new Date().toISOString() })
          : snoozedThreadKeysRef.current.has(threadKey);
        const isPinned = thread.pinnedAt != null;
        const snoozePresets = resolveSnoozePresets(
          new Date(),
          timestampFormat,
          thread.environmentId,
          messages,
        );
        const canOperate = readEnvironmentScope(
          threadRef.environmentId,
          AuthOrchestrationOperateScope,
        );
        const lastVisitedAt = resolveThreadLastVisitedAt(
          thread.lastVisitedAt,
          useUiStateStore.getState().threadLastVisitedAtById[threadKey],
        );
        const canToggleUnread =
          !hasUnseenCompletion({ ...thread, lastVisitedAt }) &&
          (thread.lastVisitedAt === undefined || canOperate);
        // The menu item the user reads decides the action, also when the pop-out closes meanwhile.
        const wasPoppedOut = isThreadPoppedOut(threadRef);
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            buildSidebarThreadMenuItems(
              {
                canOperate,
                canTriage: threadTriagePermitted(threadRef.environmentId),
                branch: thread.branch ?? null,
                isPinned,
                isSettled,
                isSnoozed,
                canSnoozeNow: canSnooze(thread, { now: new Date().toISOString() }),
                isRegeneratingTitle,
                isRunning: !threadRuntimeCanArchive(thread.runtime),
                isSubagent: thread.lineage.relationshipToParent === "subagent",
                hasCompletedRun: canMarkLatestRunUnread(thread.latestRun, thread.source),
                canToggleUnread,
                canShareWithGuest: appAtomRegistry.get(
                  canShareWithGuestAtom(threadRef.environmentId),
                ),
                canMoveWorkspace: canMoveThreadWorkspace(thread),
                canContinueElsewhere:
                  threadCanStartHandoff(thread.handoff) &&
                  readCanMoveThreads(threadRef.environmentId),
                canTurnIntoProject: canTurnThreadIntoProject(threadRef),
                canRename: !fromSearch,
                // With Labs off, an open window still offers its way back.
                canPopout: threadPopoutsSupported && (threadPopoutWindowsEnabled || wasPoppedOut),
                isPoppedOut: wasPoppedOut,
                ...(threadKey === routeThreadKey
                  ? { shortcutLabel: (command) => shortcutLabelForCommand(keybindings, command) }
                  : {}),
                supports: {
                  settlement: configLoaded,
                  snooze: configLoaded,
                  pinning: configLoaded,
                  titleRegeneration: configLoaded,
                  threadGroups: supportsThreadGroups,
                },
                snoozePresets,
                group: groupEntry
                  ? {
                      isPinned: groupEntry.group.pinnedAt !== null,
                      isSnoozed: groupEntry.section === "snoozed",
                    }
                  : null,
                moveToGroup: readMoveToGroupState(thread),
                confirmsDelete: confirmThreadDelete,
              },
              messages,
            ),
            position,
            source,
            { minWidth: 176 },
          ),
        );
        if (clicked._tag === "Failure" || clicked.value === null) return;
        if (
          threadActionRequiresOperate(clicked.value) &&
          !checkThreadOperations([thread], isThreadTriageAction(clicked.value), messages)
        )
          return;
        if (groupEntry && clicked.value.startsWith("snooze-group:")) {
          const preset =
            clicked.value === "snooze-group:custom"
              ? await requestCustomSnooze()
              : snoozePresets.find((candidate) => `snooze-group:${candidate.id}` === clicked.value);
          if (preset) await groupActions.snoozeGroup(groupEntry.group, preset.snoozedUntil);
          return;
        }
        if (clicked.value?.startsWith("snooze:")) {
          const preset =
            clicked.value === "snooze:custom"
              ? await requestCustomSnooze()
              : pickSnoozePreset(
                  snoozePresets,
                  clicked.value.slice("snooze:".length),
                  timestampFormat,
                  thread.environmentId,
                  messages,
                );
          if (preset) attemptSnooze(threadRef, preset);
          return;
        }
        const moveTarget = parseMoveToGroupTarget(clicked.value);
        if (moveTarget !== null) {
          await groupActions.moveThreadToGroupId(thread, moveTarget);
          return;
        }
        switch (clicked.value) {
          case "new-thread-on-branch":
            if (isMobile) setOpenMobile(false);
            return newThreadOnBranch(thread, handleNewThread, messages);
          case "popout":
            if (wasPoppedOut) closeThreadPopout(threadRef);
            else popOutThread(threadRef, messages);
            return;
          case "settle":
            attemptSettle(threadRef);
            return;
          case "unsettle":
            attemptUnsettle(threadRef);
            return;
          case "unsnooze":
            attemptUnsnooze(threadRef);
            return;
          case "pin":
            attemptPin(threadRef);
            return;
          case "unpin":
            attemptUnpin(threadRef);
            return;
          case "pin-group":
            if (groupEntry) await groupActions.pinGroup(groupEntry.group);
            return;
          case "unpin-group":
            if (groupEntry) await groupActions.unpinGroup(groupEntry.group);
            return;
          case "unsnooze-group":
            if (groupEntry) await groupActions.unsnoozeGroup(groupEntry.group);
            return;
          case "open-group-panel":
            if (groupEntry) groupActions.openGroupPanel(groupEntry.group, thread.id);
            return;
          case "handoff":
            await groupActions.handOffThread(thread);
            return;
          case "remove-from-group":
            await groupActions.removeThreadFromGroup(thread);
            return;
          case "turn-into-project": {
            const result = await turnThreadIntoProject(threadRef);
            if (result._tag === "Success") {
              toastManager.add({
                type: "success",
                title: gt`Project created`,
                description: thread.title,
              });
            } else if (!isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Could not turn thread into a project`,
                  description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
                }),
              );
            }
            return;
          }
          case "rename":
            startThreadRename(threadRef, thread.title);
            return;
          case "share-guest":
            openGuestShareDialog(threadRef);
            return;
          case "move-workspace":
            openThreadWorkspaceDialog(threadRef, "project");
            return;
          case "continue-elsewhere":
            openThreadHandoffDialog(threadRef);
            return;
          case "regenerate-title": {
            if (isRegeneratingTitle) return;
            const toast = titleRegenerationToast(
              [
                await regenerateThreadTitle({
                  environmentId: threadRef.environmentId,
                  input: { threadId: threadRef.threadId },
                }),
              ],
              messages,
            );
            if (toast) toastManager.add(toast);
            return;
          }
          case "mark-unread":
            markThreadUnread(threadRef);
            return;
          case "copy-path":
            if (!threadWorkspacePath) {
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Path unavailable`,
                  description: gt`This thread does not have a workspace path to copy.`,
                }),
              );
              return;
            }
            copyPathToClipboard(threadWorkspacePath, { path: threadWorkspacePath });
            return;
          case "copy-branch":
            if (thread.branch) {
              copyBranchToClipboard(thread.branch, { branch: thread.branch });
            }
            return;
          case "copy-thread":
            void copyThreadReference(
              threadChipCopyTarget(threadRef, thread.title, configuredHostedAppUrl(), messages),
            );
            return;
          case "copy-thread-id":
            copyThreadIdToClipboard(thread.id, { threadId: thread.id });
            return;
          case "archive": {
            if (confirmThreadArchive) {
              const confirmed = await settlePromise(() =>
                api.dialogs.confirm(gt`Archive thread "${{ title: thread.title }}"?`),
              );
              if (confirmed._tag === "Failure" || !confirmed.value) return;
            }
            let didArchive = false;
            const result = await archiveThread(threadRef, {
              onArchived: () => {
                didArchive = true;
              },
            });
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: didArchive
                    ? gt`Thread archived, but navigation failed`
                    : gt`Failed to archive thread`,
                  description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
                }),
              );
              return;
            }
            return;
          }
          case "delete": {
            if (confirmThreadDelete) {
              const confirmed = await settlePromise(() =>
                api.dialogs.confirm(
                  [
                    gt`Delete thread "${{ title: thread.title }}"?`,
                    gt`This permanently clears conversation history for this thread.`,
                  ].join("\n"),
                  { variant: "destructive" },
                ),
              );
              if (confirmed._tag === "Failure" || !confirmed.value) return;
            }
            const result = await deleteThread(threadRef);
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Failed to delete thread`,
                  description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
                }),
              );
              return;
            }
            return;
          }
          default:
            return;
        }
      })();
    },
  );
  const handleSearchResultContextMenu = useStableCallback(
    (threadRef: ScopedThreadRef, position: { x: number; y: number }, source: ContextMenuSource) =>
      handleThreadContextMenu(threadRef, position, source, true),
  );

  const [renamingGroupKey, setRenamingGroupKey] = useState<string | null>(null);
  const [iconGroupKey, setIconGroupKey] = useState<string | null>(null);
  const iconGroup = iconGroupKey === null ? undefined : groupEntryByKey.get(iconGroupKey)?.group;
  const cancelGroupRename = useStableCallback(() => setRenamingGroupKey(null));
  const commitGroupRename = useStableCallback((groupKey: string, title: string) => {
    setRenamingGroupKey(null);
    const entry = groupEntryByKeyRef.current.get(groupKey);
    if (entry) void groupActions.renameGroup(entry.group, title);
  });
  // A group row's click opens its first chat; the caret alone expands and collapses.
  const handleOpenGroup = useStableCallback((groupKey: string) => {
    const first = groupEntryByKeyRef.current.get(groupKey)?.members[0];
    if (first) void navigateToThread(scopeThreadRef(first.environmentId, first.id));
  });
  const handleNewChatInGroup = useStableCallback((groupKey: string) => {
    const entry = groupEntryByKeyRef.current.get(groupKey);
    if (entry) void groupActions.newChatInGroup(entry.group);
  });
  const handleNewChatWithThread = useStableCallback((threadRef: ScopedThreadRef) => {
    const thread = threadByKeyRef.current.get(scopedThreadKey(threadRef));
    if (thread) void groupActions.newChatWithThread(thread);
  });
  const handleGroupContextMenu = useStableCallback(
    (groupKey: string, position: { x: number; y: number }) => {
      void (async () => {
        const api = readLocalApi();
        const entry = groupEntryByKeyRef.current.get(groupKey);
        if (!api || !entry) return;
        const { group, members, section } = entry;
        const capabilities = serverConfigById.get(group.environmentId)?.environment.capabilities;
        const snoozePresets = resolveSnoozePresets(
          new Date(),
          timestampFormat,
          group.environmentId,
        );
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            buildThreadGroupMenuItems({
              canOperate: readEnvironmentScope(group.environmentId, AuthOrchestrationOperateScope),
              isPinned: group.pinnedAt !== null,
              isSnoozed: isThreadGroupSnoozed(group, Date.now()),
              isSettled: section === "settled",
              supports: {
                settlement: capabilities?.threadSettlement === true,
                snooze: capabilities?.threadSnooze === true,
                threadGroups: capabilities?.threadGroups === true,
              },
              snoozePresets,
              moveToProject: {
                projects: projectMoveTargets(group.environmentId),
                currentProjectId: group.projectId,
                running: members.some((member) => !threadRuntimeCanArchive(member.runtime)),
              },
            }),
            position,
          ),
        );
        if (clicked._tag === "Failure" || clicked.value === null) return;
        const action: ThreadGroupMenuId = clicked.value;
        if (action !== "open-group-panel" && !checkThreadOperations([group], undefined, messages))
          return;
        const projectTarget = parseMoveToProjectTarget(action);
        if (projectTarget !== null) {
          const target = projectMoveTargets(group.environmentId).find(
            (project) => project.id === projectTarget,
          );
          if (target)
            await moveChatsToProject(
              group.environmentId,
              { groupId: group.id, title: group.title },
              target,
            );
          return;
        }
        if (action.startsWith("snooze-group:")) {
          const preset =
            action === "snooze-group:custom"
              ? await requestCustomSnooze()
              : snoozePresets.find((candidate) => `snooze-group:${candidate.id}` === action);
          if (preset) await groupActions.snoozeGroup(group, preset.snoozedUntil);
          return;
        }
        switch (action) {
          case "new-chat-in-group":
            await groupActions.newChatInGroup(group);
            return;
          case "rename-group":
            setRenamingGroupKey(groupKey);
            return;
          case "change-group-icon":
            // A dialog that mounts while the menu is still closing dismisses itself; load it first.
            await loadProjectIconPicker();
            setIconGroupKey(groupKey);
            return;
          case "pin-group":
            await groupActions.pinGroup(group);
            return;
          case "unpin-group":
            await groupActions.unpinGroup(group);
            return;
          case "unsnooze-group":
            await groupActions.unsnoozeGroup(group);
            return;
          case "settle-group":
            await groupActions.settleGroup(group);
            return;
          case "unsettle-group":
            await groupActions.unsettleGroup(group);
            return;
          case "open-group-panel": {
            // Stay on the open chat when it is one of the group's.
            const routeMember = members.find(
              (member) => threadShellKey(member) === readRouteThreadKey(router),
            );
            groupActions.openGroupPanel(group, routeMember?.id);
            return;
          }
          case "ungroup":
            await groupActions.ungroup(group);
            return;
          default:
            return;
        }
      })();
    },
  );
  const handleProjectHeadingContextMenu = useStableCallback(
    (projectKey: string, position: { x: number; y: number }) => {
      void (async () => {
        const api = readLocalApi();
        const project = projectGroupByScopeKey.get(projectKey);
        if (!api || !project) return;
        const isScoped = projectScopeKeys.includes(projectKey);
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            [
              {
                id: "filter-by-project" as const,
                label: isScoped
                  ? messages(msg("Show all projects"))
                  : messages(msg`Filter by ${{ project: project.displayName }}`),
                icon: "folder-tree",
              },
            ],
            position,
          ),
        );
        if (clicked._tag === "Success" && clicked.value === "filter-by-project") {
          setProjectScopeKeys(isScoped ? [] : [projectKey]);
        }
      })();
    },
  );

  // The heading's "+": a new chat in that project, on the scoped machine when one is picked.
  const handleProjectHeadingNewChat = useStableCallback((projectKey: string) => {
    const project = projectGroupByScopeKey.get(projectKey);
    if (!project) return;
    const target =
      (environmentScopeId === null
        ? null
        : project.memberProjects.find((member) => member.environmentId === environmentScopeId)) ??
      project;
    if (isMobile) setOpenMobile(false);
    void handleNewThread(scopeProjectRef(target.environmentId, target.id));
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to window keydown for thread navigation shortcuts using the current thread list
  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent, capture: boolean) => {
      if (event.defaultPrevented || event.repeat || isCommandPaletteOpen() || isModelPickerOpen()) {
        return;
      }
      // An input method commits its open word after this keydown, so switching now would move the word.
      if (event.isComposing || event.keyCode === 229) return;
      if (isInsideKeybindingCapture(event.target)) return;
      const command = resolveShortcutCommand(event, keybindings, {
        platform: navigator.platform,
        matchCommand: (candidate) =>
          capture
            ? threadTraversalDirectionFromCommand(candidate) !== null
            : threadJumpIndexFromCommand(candidate) !== null,
        readContext: () => threadShortcutContext(shortcutPanelRef),
      });
      const navigateToRowKey = (targetRowKey: string | null) => {
        if (!targetRowKey) return false;
        const targetDraftId = draftIdByRowKey.get(targetRowKey);
        const targetThread = threadByKey.get(targetRowKey);
        if (targetDraftId === undefined && !targetThread) return false;
        event.preventDefault();
        event.stopPropagation();
        if (targetDraftId !== undefined) navigateToDraft(targetDraftId);
        else if (targetThread)
          navigateToThread(scopeThreadRef(targetThread.environmentId, targetThread.id));
        return true;
      };
      // Traversal runs before a focused editor can consume the key. Jumps wait for the
      // bubble phase, because focused widgets (the SSH host suggestions) claim them.
      const traversalDirection = capture ? threadTraversalDirectionFromCommand(command) : null;
      const jumpIndex = capture ? null : threadJumpIndexFromCommand(command ?? "");
      if (traversalDirection === null && jumpIndex === null) return;
      if (blockConfirmationShortcut(event)) return;
      if (traversalDirection !== null) {
        navigateToRowKey(
          resolveAdjacentThreadId({
            threadIds: orderedRowKeys,
            currentThreadId: routeRowKey,
            direction: traversalDirection,
          }),
        );
        return;
      }
      if (jumpIndex === null) return;
      navigateToRowKey(orderedRowKeys[jumpIndex] ?? null);
    };
    const onCaptureKeyDown = (event: KeyboardEvent) => onWindowKeyDown(event, true);
    const onBubbleKeyDown = (event: KeyboardEvent) => onWindowKeyDown(event, false);
    window.addEventListener("keydown", onCaptureKeyDown, true);
    window.addEventListener("keydown", onBubbleKeyDown);
    return () => {
      window.removeEventListener("keydown", onCaptureKeyDown, true);
      window.removeEventListener("keydown", onBubbleKeyDown);
    };
  }, [
    draftIdByRowKey,
    keybindings,
    navigateToDraft,
    navigateToThread,
    orderedRowKeys,
    routeRowKey,
    shortcutPanelRef,
    threadByKey,
  ]);

  const showJumpHints = useThreadJumpHintsVisible(keybindings, shortcutPanelRef, {
    environmentPickerOpen,
  });
  const draftJumpLabelById = showJumpHints
    ? new Map(
        listedDraftIds.flatMap((id) => {
          const label = jumpLabelByKey.get(`draft:${id}`);
          return label ? [[id, label] as const] : [];
        }),
      )
    : null;

  const viewed = newThreadContext.activeThread ?? newThreadContext.activeDraftThread;
  const hasEnvironmentFilter = excludedEnvironmentIds.size > 0;
  const canReuseCurrentProject = shouldCreateNewThreadInCurrentProject(
    hasEnvironmentFilter,
    scopeGroups.length,
    projectGroups.length,
  );
  const handleNewThreadClick = (event?: ReactMouseEvent) => {
    const scopedProjectRef = resolveScopedNewThreadProjectRef({
      shiftKey: event?.shiftKey ?? false,
      scopedProjectGroups:
        hasEnvironmentFilter && scopeGroups.length === 1
          ? scopeGroups
          : boringSidebarEnabled
            ? []
            : scopedProjectGroups,
      viewed,
    });
    if (scopedProjectRef) {
      if (isMobile) setOpenMobile(false);
      void handleNewThread(readNewThreadProjectRef(scopedProjectRef));
      return;
    }
    if (event?.shiftKey || canReuseCurrentProject) {
      if (isMobile) setOpenMobile(false);
      const scopedDefaultProject = orderedProjectsRef.current[0];
      // With no current or open project, such as when every project is archived, pick one.
      void startNewThreadFromContext(
        scopeThreadActionContext(
          {
            activeDraftThread: newThreadContext.activeDraftThread,
            activeThread: newThreadContext.activeThread ?? undefined,
            defaultProjectRef: newThreadContext.defaultProjectRef,
            // The machine filter pins new threads to its machine; otherwise pick one with a usable provider.
            handleNewThread:
              environmentScopeId === null
                ? (ref, options) => handleNewThread(readNewThreadProjectRef(ref), options)
                : handleNewThread,
          },
          environmentScopeId,
          scopedDefaultProject
            ? scopeProjectRef(scopedDefaultProject.environmentId, scopedDefaultProject.id)
            : null,
        ),
      ).then((started) => {
        if (!started) openCommandPalette({ open: "new-thread-in" });
      });
      return;
    }
    if (isMobile) setOpenMobile(false);
    openCommandPalette({ open: "new-thread-in" });
  };

  const newThreadShortcutLabel =
    shortcutLabelForCommand(keybindings, "chat.new") ??
    (canReuseCurrentProject ? shortcutLabelForCommand(keybindings, "chat.newLocal") : undefined);
  const newThreadInProjectShortcutLabel = shortcutLabelForCommand(keybindings, "chat.newLocal");
  return (
    <SidebarFolderDrop>
      <SidebarChromeHeader isElectron={isElectron} />
      <SidebarContent
        ref={sidebarContentRef}
        className={cn(
          "min-h-full",
          // dnd-kit scrolls by the labels that open above the lifted row; a short list must have that room.
          dragState !== null &&
            !isContextDrag &&
            !dragState.arranging &&
            (dragState.activeSection === "pinned"
              ? "min-h-[calc(100%+1.5rem)]"
              : "min-h-[calc(100%+3rem)]"),
        )}
        fixedHeader={
          <SidebarGroup
            className="z-[1]"
            onBlur={(event) => {
              const next = event.relatedTarget;
              if (
                next &&
                (event.currentTarget.contains(next) || next === clearSearchHistoryRef.current)
              ) {
                return;
              }
              setSearchFocused(false);
              if (showRecentSearches) clearSearchHighlight();
            }}
          >
            <SidebarThreadHeader
              hasProjects={projectGroups.length > 0 || excludedIds.length > 0}
              machineScope={
                environments.length > 1 ? (
                  <Menu open={environmentPickerOpen} onOpenChange={setEnvironmentPickerOpen}>
                    <MenuTrigger
                      render={
                        <SidebarHeaderIconButton
                          label={`${
                            environmentScopeId === null
                              ? "Show threads from: All machines"
                              : `Show threads from: ${environmentLabelById.get(environmentScopeId) ?? "Machine"}`
                          }${environmentPickerShortcut ? ` · ${environmentPickerShortcut}` : ""}`}
                        />
                      }
                    >
                      {environmentScopeId === null ? (
                        <LayersIcon />
                      ) : (
                        <EnvironmentMachineIcon
                          kind={environmentMachineById.get(environmentScopeId) ?? "server"}
                        />
                      )}
                    </MenuTrigger>
                    <MenuPopup align="end" side="bottom">
                      <MenuRadioGroup
                        value={environmentScopeId ?? ""}
                        onValueChange={(value) => setEnvironmentScopeId(value || null)}
                      >
                        <MenuRadioItem value="">
                          <span className="flex min-w-0 items-center justify-between gap-4">
                            <span>{messages(msg("All machines"))}</span>
                            <MenuShortcut>{environmentJumpLabel(0)}</MenuShortcut>
                          </span>
                        </MenuRadioItem>
                        {environments.map((environment, index) => (
                          <MenuRadioItem
                            key={environment.environmentId}
                            value={environment.environmentId}
                          >
                            <span className="flex flex-1 items-center justify-between gap-3">
                              <span>{environment.label}</span>
                              <EnvironmentBatteryIndicator
                                environmentId={environment.environmentId}
                              />
                              <MenuShortcut>{environmentJumpLabel(index + 1)}</MenuShortcut>
                            </span>
                          </MenuRadioItem>
                        ))}
                      </MenuRadioGroup>
                    </MenuPopup>
                  </Menu>
                ) : null
              }
              projectScope={
                <SidebarProjectScopeMenu
                  triggerRef={projectScopeTriggerRef}
                  environments={environments}
                  excludedEnvironmentIds={excludedEnvironmentIds}
                  onChangeEnvironmentFilter={changeEnvironmentFilter}
                  scopeGroups={scopeMenuGroups}
                  scopedProjectGroups={scopedProjectGroups}
                  projectScopeKeys={projectScopeKeys}
                  showProjectEnvironments={showProjectEnvironments}
                  primaryEnvironmentId={primaryEnvironmentId}
                  environmentMachineById={environmentMachineById}
                  keybindings={keybindings}
                  onSetProjectScopeKeys={setProjectScopeKeys}
                  onToggleProjectScopeKey={toggleProjectScopeKey}
                  onOpenProjectSettings={openProjectSettings}
                  onOpenAddProject={openAddProjectCommandPalette}
                />
              }
              onNewThread={handleNewThreadClick}
              newThreadDisabled={projects.length === 0}
              newThreadShortcutLabel={newThreadShortcutLabel}
              newThreadInProjectShortcutLabel={newThreadInProjectShortcutLabel}
              showNewThreadInProjectHint={!canReuseCurrentProject}
              searchInputRef={threadSearchInputRef}
              searchQuery={threadSearchQuery}
              onSearchQueryChange={changeThreadSearch}
              onSearchFocus={() => setSearchFocused(true)}
              onSearchKeyDown={handleThreadSearchKeyDown}
              isSearching={isSearchingThreads}
              searchResultKeys={searchResultKeys}
              searchHighlight={searchHighlight}
              onClearSearch={clearThreadSearch}
            />
            {scopedProjectGroups.length > 0 && !showEmptyState ? (
              <div className="mt-1 flex px-2">
                <SharedTooltipTrigger
                  label={<T>Show all projects</T>}
                  render={
                    <Button
                      variant="outline"
                      size="xs"
                      className="max-w-full"
                      onClick={(event) => {
                        setProjectScopeKeys([]);
                        // Clearing unmounts this button; keyboard clicks (detail 0) keep focus in the header.
                        if (event.detail === 0) projectScopeTriggerRef.current?.focus();
                      }}
                    />
                  }
                >
                  <span className="sr-only">
                    <T>Show all projects</T>
                  </span>
                  <ListFilterIcon aria-hidden />
                  <span className="truncate" dir="auto">
                    {scopedProjectGroups.map((project) => project.displayName).join(", ")}
                  </span>
                  <XIcon aria-hidden />
                </SharedTooltipTrigger>
              </div>
            ) : null}
          </SidebarGroup>
        }
      >
        <SidebarGroup className="flex-1" role="presentation">
          {showRecentSearches ? (
            <>
              <SidebarRecentSearches
                queries={recentSearches}
                highlight={searchHighlight}
                onHighlight={highlightHoveredSearchResult}
                onSelect={(query) => {
                  changeThreadSearch(query);
                  threadSearchInputRef.current?.focus();
                }}
              />
              <div className="mt-2 pl-0.5">
                <Button
                  ref={clearSearchHistoryRef}
                  size="xs-multiline"
                  variant="ghost-muted"
                  onPointerDown={(event) => event.preventDefault()}
                  onBlur={() => {
                    setSearchFocused(false);
                    clearSearchHighlight();
                  }}
                  onClick={() => {
                    changeThreadSearch("");
                    useSearchQueryHistoryStore.getState().clear();
                    threadSearchInputRef.current?.focus();
                  }}
                >
                  <span className="text-xs font-normal opacity-75">{gt`Clear search history`}</span>
                </Button>
              </div>
            </>
          ) : null}
          {isSearchingThreads ? (
            threadSearchResults.length > 0 ? (
              <DndContext
                sensors={dndSensors}
                autoScroll={false}
                onDragStart={(event) => {
                  contextDragKeyRef.current = String(event.active.id);
                }}
              >
                <SidebarThreadSearchResults
                  listRef={searchResultsListRef}
                  results={threadSearchResults}
                  resultKeys={searchResultKeys}
                  highlight={searchHighlight}
                  lostHighlightKey={lostSearchHighlightKey}
                  routeThreadKey={routeRowThreadKey}
                  settledThreadKeys={settledThreadKeys}
                  projectByKey={projectByKey}
                  projectIconFallbacksByKey={projectIconFallbacksByKey}
                  projectDisplayNameByKey={projectDisplayNameByKey}
                  environmentLabelById={environmentLabelById}
                  environmentMachineById={environmentMachineById}
                  providerEntriesByEnvironment={providerEntriesByEnvironment}
                  matchByKey={threadSearchMatchByKey}
                  searchQuery={threadSearchQuery}
                  searchMatchQuery={threadSearch.query}
                  onInteract={threadSearch.holdOrder}
                  onHighlight={highlightHoveredSearchResult}
                  onSelect={selectThreadSearchResult}
                  onContextMenu={handleSearchResultContextMenu}
                  onFileDropThreads={handleFileDrop}
                />
              </DndContext>
            ) : (
              <p
                role="status"
                className="px-2 py-6 text-center text-xs text-sidebar-muted-foreground"
              >
                {threadSearch.isPending
                  ? gt`Searching thread messages…`
                  : threadSearch.failed
                    ? gt`Couldn't search thread messages`
                    : gt`No threads found`}
              </p>
            )
          ) : null}
          {/* A scope can hide every active thread; say so even when its project still has settled ones. */}
          {showEmptyState ? (
            <div className="flex flex-col items-center gap-2 px-2 py-6 text-center text-xs text-muted-foreground/60">
              {projects.length === 0 && environmentScopeId !== null ? (
                <>
                  <span>
                    {messages(
                      msg`No projects on ${{
                        machine:
                          environmentLabelById.get(environmentScopeId) ??
                          messages(msg("this machine")),
                      }}`,
                    )}
                  </span>
                  <button
                    type="button"
                    onClick={() => setEnvironmentScopeId(null)}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  >
                    <T>Show all machines</T>
                  </button>
                </>
              ) : projects.length === 0 ? (
                <>
                  <span>
                    <T>No projects yet</T>
                  </span>
                  <button
                    type="button"
                    onClick={openAddProjectCommandPalette}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  >
                    <PlusIcon className="-mx-0.5 size-3" />
                    <T>Add project</T>
                  </button>
                </>
              ) : scopedProjectGroups.length > 0 ? (
                <>
                  <span>
                    {settledCount > 0
                      ? scopedProjectGroups.length > 1
                        ? gt`No active threads in these projects`
                        : gt`No active threads in ${{ project: scopedProjectGroups[0]!.displayName }}`
                      : scopedProjectGroups.length > 1
                        ? gt`No threads in these projects yet`
                        : gt`No threads in ${{ project: scopedProjectGroups[0]!.displayName }} yet`}
                  </span>
                  <button
                    type="button"
                    onClick={() => setProjectScopeKeys([])}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  >
                    <T>Show all projects</T>
                  </button>
                </>
              ) : hasEnvironmentFilter ? (
                <>
                  <span>
                    <T>No threads in the selected environments</T>
                  </span>
                  <button
                    type="button"
                    onClick={() => changeEnvironmentFilter(new Set())}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  >
                    <T>Show all environments</T>
                  </button>
                </>
              ) : (
                <T>No threads yet</T>
              )}
            </div>
          ) : null}
          {showThreadList ? (
            <DndContext
              sensors={dndSensors}
              autoScroll={rowsAtRest ? false : SIDEBAR_AUTO_SCROLL}
              collisionDetection={dndCollisionDetection}
              modifiers={dndModifiers}
              onDragStart={handleThreadDragStart}
              onDragOver={handleThreadDragOver}
              onDragEnd={handleThreadDragEnd}
              onDragCancel={() => setProjectMoveDropKey(null)}
            >
              <SortableContext items={sortableIds} strategy={sidebarSortingStrategy}>
                <ul
                  ref={attachTreeRef}
                  onKeyDown={(event) => {
                    // The browser would select the transcript even with focus on a sidebar row.
                    if (isScopedSelectAllEvent(event) && !isEditableFocused(event.target)) {
                      event.preventDefault();
                    }
                  }}
                  // Presentation flattens VoiceOver's list interaction boundary while preserving descendant
                  // controls.
                  role="presentation"
                  className={cn(
                    "relative flex flex-col gap-px",
                    sidebarListItems.length > 0 && "flex-1",
                    actionSweep !== null && "**:pointer-events-none",
                    // Projected rows (two boundary labels, two hints) extend the scroll range; a range that
                    // shrinks as the target changes clamps scrollTop and flips the target under a still pointer.
                    // A group drag projects none.
                    dragState !== null &&
                      !isContextDrag &&
                      !dragState.arranging &&
                      "after:pointer-events-none after:absolute after:inset-x-0 after:-bottom-(--sidebar-drag-reach) after:h-px after:content-['']",
                  )}
                  style={
                    dragState === null
                      ? undefined
                      : ({ "--sidebar-drag-reach": `${dragState.reach}px` } as CSSProperties)
                  }
                >
                  {(() => {
                    const renderThreadRow = (
                      thread: EnvironmentThreadShell,
                      section: SidebarSection,
                      groupKey: string | null,
                      // The tree row of the project folder this row sits in.
                      folderRow?: string,
                    ) => {
                      const threadKey = scopedThreadKey(
                        scopeThreadRef(thread.environmentId, thread.id),
                      );
                      // Ungrouped pinned chats and the Working shelf stay cards so
                      // their live status shows. The Active tree, group members and
                      // parked shelves are single-line rows.
                      const isCard =
                        folderRow === undefined &&
                        !soloGroupsEnabled &&
                        groupKey === null &&
                        (section === "pinned" || section === "working");
                      const rowVariant = folderRow
                        ? folderRowsMultiline
                          ? "folder-multiline"
                          : "folder"
                        : isCard
                          ? "card"
                          : "slim";
                      // With groups of one on, a lone chat is its group's row.
                      const solo =
                        folderRow === undefined &&
                        soloGroupsEnabled &&
                        groupKey === null &&
                        section !== "settled" &&
                        section !== "working";
                      const tree =
                        folderRow !== undefined
                          ? undefined
                          : solo
                            ? "solo"
                            : groupKey !== null
                              ? "member"
                              : section === "active"
                                ? "root"
                                : undefined;
                      return (
                        <MemoSortableThreadRow
                          key={threadKey}
                          sortableId={threadKey}
                          contextDrag={rowsAtRest}
                          sortableDisabled={
                            renamingThreadKey === threadKey ||
                            // Active-tree rows always rearrange; elsewhere a drop
                            // needs the pin-order capability.
                            (groupKey === null &&
                              section !== "active" &&
                              !draggableThreadKeys.has(threadKey)) ||
                            // Grouped chats drag only to reorder their group.
                            (groupKey !== null &&
                              serverConfigById.get(thread.environmentId)?.environment.capabilities
                                .threadGroupReorder !== true) ||
                            optimisticDrop !== null
                          }
                          thread={thread}
                          variant={rowVariant}
                          tree={tree}
                          // A new group starts unpinned and awake, so "+"
                          // on a pinned or snoozed chat would move it to Active.
                          onNewChatInGroup={
                            solo &&
                            section === "active" &&
                            serverConfigById.get(thread.environmentId)?.environment.capabilities
                              .threadGroups === true
                              ? handleNewChatWithThread
                              : undefined
                          }
                          layout={rowLayout}
                          section={section}
                          navigationParent={
                            folderRow ??
                            (section === "working" || section === "snoozed" || section === "settled"
                              ? `shelf:${section}`
                              : undefined)
                          }
                          // Snoozed rows wake, settled rows un-settle, and cards
                          // settle. A group member acts on its own settle state.
                          variantAction={
                            groupKey !== null
                              ? thread.settledOverride === "settled"
                                ? "unsettle"
                                : "settle"
                              : section === "snoozed"
                                ? "unsnooze"
                                : section === "settled"
                                  ? "unsettle"
                                  : "settle"
                          }
                          settlementSupported={serverConfigs.has(thread.environmentId)}
                          snoozeSupported={serverConfigs.has(thread.environmentId)}
                          pinningSupported={serverConfigs.has(thread.environmentId)}
                          multiplePullRequestsSupported={serverConfigs.has(thread.environmentId)}
                          // A grouped chat's own pin no longer places it.
                          isPinned={groupKey === null && thread.pinnedAt != null}
                          dropVerb={
                            dragState?.activeKey === threadKey
                              ? resolveSidebarDropVerb(dragState.activeSection, dragTargetSection)
                              : null
                          }
                          dragOverPinned={
                            dragState?.activeKey === threadKey && dragTargetSection === "pinned"
                          }
                          sweepAction={actionSweep?.keys.has(threadKey) ? actionSweep.action : null}
                          snoozedUntil={
                            groupKey === null && section === "snoozed"
                              ? (thread.snoozedUntil ?? null)
                              : null
                          }
                          wokeAt={threadWokeAt(thread, { now: snoozeNow })}
                          isActive={routeRowThreadKey === threadKey}
                          revealRef={routeRowThreadKey === threadKey ? revealActiveRow : undefined}
                          isRouteThread={routeThreadKey === threadKey}
                          readOpensPullRequestsInRightPanel={readOpensPullRequestsInRightPanel}
                          jumpLabel={showJumpHints ? (jumpLabelByKey.get(threadKey) ?? null) : null}
                          environmentLabel={environmentLabelById.get(thread.environmentId) ?? null}
                          environmentMachine={
                            environmentMachineById.get(thread.environmentId) ?? "server"
                          }
                          project={
                            projectByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null
                          }
                          projectIconFallbacks={projectIconFallbacksByKey.get(
                            `${thread.environmentId}:${thread.projectId}`,
                          )}
                          projectDisplayName={
                            projectDisplayNameByKey.get(
                              `${thread.environmentId}:${thread.projectId}`,
                            ) ?? null
                          }
                          providerEntryByInstanceId={
                            providerEntriesByEnvironment.get(thread.environmentId) ??
                            EMPTY_PROVIDER_ENTRIES
                          }
                          timestampFormat={timestampFormat}
                          onThreadClick={handleThreadClickStable}
                          onThreadActivate={navigateToThread}
                          onStartRename={startThreadRename}
                          onRenameTitleChange={setRenamingTitle}
                          onCommitRename={commitThreadRename}
                          onCancelRename={cancelThreadRename}
                          isRenaming={renamingThreadKey === threadKey}
                          renamingTitle={renamingThreadKey === threadKey ? renamingTitle : ""}
                          onContextMenu={handleThreadContextMenu}
                          onSettle={attemptSettleStable}
                          onActionSweepStart={startActionSweep}
                          onUnsettle={attemptUnsettle}
                          onSnooze={attemptSnooze}
                          onUnsnooze={attemptUnsnooze}
                          onUnpin={attemptUnpin}
                          onAcknowledgeWoke={acknowledgeWoke}
                          onFileDropThreads={handleFileDrop}
                        />
                      );
                    };
                    // In-place rearranges open no section labels or targets.
                    const from =
                      isContextDrag || dragState?.arranging
                        ? null
                        : (dragState?.activeSection ?? null);
                    // The open "+ New chat in group" draft shows as a row at
                    // the end of its group's block, so it reads as that group's.
                    const inDraftGroup = (item: SidebarListItem | undefined) =>
                      routeDraftGroupKey !== null &&
                      item !== undefined &&
                      ((item.kind === "group" && item.key === routeDraftGroupKey) ||
                        (item.kind === "thread" &&
                          (item.groupKey === routeDraftGroupKey ||
                            item.soloGroupKey === routeDraftGroupKey)));
                    const items: ReactNode[] = [
                      homeThreadRef === null ? null : (
                        <SidebarHomeRow
                          key="home"
                          threadRef={homeThreadRef}
                          onAnotherMachine={homeThreadRef.environmentId !== primaryEnvironmentId}
                          isActive={routeThreadKey === scopedThreadKey(homeThreadRef)}
                          onActivate={navigateToThread}
                        />
                      ),
                      <SidebarDraftBlock
                        key="draft-sessions"
                        draftIds={draftIds}
                        routeDraftComposer={routeDraftComposer}
                        terminalLabels={draftTerminalLabels}
                        jumpLabelByDraftId={draftJumpLabelById}
                        projectByKey={projectByKey}
                        projectIconFallbacksByKey={projectIconFallbacksByKey}
                        projectDisplayNameByKey={projectDisplayNameByKey}
                        routeDraftId={routeDraftIdForRows}
                        routeDraftShownInGroup={sidebarListItems.some(inDraftGroup)}
                        layout={rowLayout}
                        onNavigateToDraft={navigateToDraft}
                        onDraftContextMenu={handleDraftContextMenu}
                        onFileDropDraft={handleFileDrop}
                      />,
                    ];
                    for (const [index, item] of sidebarListItems.entries()) {
                      if (item.kind === "thread") {
                        const thread = threadByKey.get(item.key);
                        if (thread !== undefined) {
                          items.push(renderThreadRow(thread, item.section, item.groupKey ?? null));
                        }
                      } else if (item.kind === "group") {
                        const entry = groupEntryByKey.get(item.key);
                        if (entry) {
                          items.push(
                            <SidebarGroupRow
                              key={sidebarListItemId(item)}
                              sortableId={sidebarListItemId(item)}
                              groupKey={item.key}
                              group={entry.group}
                              members={entry.members}
                              section={item.section}
                              snoozeNow={snoozeNow}
                              expanded={isGroupExpanded(item.key)}
                              draggable={
                                item.section === "active" &&
                                optimisticDrop === null &&
                                renamingGroupKey !== item.key
                              }
                              isRenaming={renamingGroupKey === item.key}
                              onToggle={toggleGroupExpanded}
                              onOpen={handleOpenGroup}
                              onNewChat={handleNewChatInGroup}
                              onContextMenu={handleGroupContextMenu}
                              onCommitRename={commitGroupRename}
                              onCancelRename={cancelGroupRename}
                            />,
                          );
                        }
                      }
                      if (inDraftGroup(item) && !inDraftGroup(sidebarListItems[index + 1])) {
                        items.push(
                          <SidebarGroupDraftRow
                            key={`group-draft:${routeDraftGroupKey}`}
                            groupTitle={threadGroupByKey.get(routeDraftGroupKey!)?.title ?? "group"}
                          />,
                        );
                      }
                      if (item.kind === "thread" || item.kind === "group") continue;
                      if (item.kind === "project-heading") {
                        const project = projectGroupByScopeKey.get(item.key) ?? null;
                        items.push(
                          <SidebarProjectHeading
                            key={sidebarListItemId(item)}
                            sortableId={sidebarListItemId(item)}
                            projectKey={item.key}
                            project={project}
                            displayName={project?.displayName ?? "Project"}
                            collapsed={isProjectCollapsed(item.key)}
                            moveTarget={projectMoveDropKey === item.key}
                            draggable={optimisticDrop === null}
                            onToggleCollapsed={toggleProjectCollapsed}
                            onNewChat={handleProjectHeadingNewChat}
                            onContextMenu={handleProjectHeadingContextMenu}
                          />,
                        );
                        continue;
                      }
                      if (projectFolders !== null && item.marker === "active-placeholder") {
                        for (const folder of projectFolders) {
                          const folderRow = sidebarFolderRowId(folder.group.projectKey);
                          const showMore = !folder.collapsed && folder.hiddenThreads.length > 0;
                          items.push(
                            <SidebarProjectFolderHeader
                              key={`project-folder:${folder.group.projectKey}`}
                              group={folder.group}
                              collapsed={folder.collapsed}
                              hiddenThreads={folder.hiddenThreads}
                              onDragProject={manualProjectOrder ? setDraggedProjectKey : undefined}
                              draggedProject={draggedProject}
                              onDropProject={dropProject}
                              onToggle={toggleProjectFolder}
                              onNewThread={startThreadInProjectFolder}
                              onContextMenu={handleProjectFolderContextMenu}
                            />,
                          );
                          for (const thread of folder.threads) {
                            items.push(renderThreadRow(thread, "active", null, folderRow));
                          }
                          if (showMore || folder.canShowLess) {
                            items.push(
                              <li
                                key={`project-folder-more:${folder.group.projectKey}`}
                                className="list-none"
                              >
                                <button
                                  type="button"
                                  data-sidebar-row={`${folderRow}:more`}
                                  data-sidebar-parent={folderRow}
                                  onClick={() =>
                                    toggleProjectFolderShowAll(folder.group.projectKey)
                                  }
                                  className={REVEAL_ROW_CLASS_NAME}
                                >
                                  <ChevronDownIcon
                                    aria-hidden
                                    className={cn("size-4 shrink-0", !showMore && "rotate-180")}
                                  />
                                  {showMore
                                    ? gt`${plural(
                                        { count: folder.hiddenThreads.length },
                                        {
                                          one: part`Show ${{ count: folder.hiddenThreads.length }} more`,
                                          other: part`Show ${{ count: folder.hiddenThreads.length }} more`,
                                        },
                                      )}`
                                    : gt`Show less`}
                                </button>
                              </li>,
                            );
                          }
                        }
                        continue;
                      }
                      switch (item.marker) {
                        case "pinned-header":
                          items.push(
                            <SidebarDragBoundary
                              key="pinned-header"
                              marker="pinned-header"
                              label={gt({ context: "sidebar section" })`Pinned`}
                              visible={from !== null && !dragState?.arranging}
                              isDropTarget={dragTargetSection === "pinned"}
                            />,
                          );
                          break;
                        case "pinned-divider":
                          items.push(
                            <SidebarDragBoundary
                              key="pinned-divider"
                              marker="pinned-divider"
                              label={gt({ context: "sidebar section" })`Active`}
                              visible={from !== null && !dragState?.arranging}
                              isDropTarget={dragTargetSection === "active"}
                            />,
                          );
                          break;
                        case "active-placeholder":
                          items.push(
                            <SidebarSectionPlaceholder
                              key="active-placeholder"
                              marker="active-placeholder"
                              label={gt({ context: "sidebar section" })`Active`}
                              showHint={
                                from !== null &&
                                (activeThreads.length + activeGroups.length === 0 ||
                                  (from === "active" &&
                                    activeThreads.length + activeGroups.length === 1 &&
                                    dragTargetSection !== null &&
                                    dragTargetSection !== "active"))
                              }
                              isDropTarget={dragTargetSection === "active"}
                            />,
                          );
                          break;
                        case "working-header":
                          items.push(
                            <SidebarSectionHeader
                              key="working-shelf-header"
                              marker="working-header"
                              className="mt-auto"
                              label={gt({ context: "sidebar section" })`Working`}
                              count={workingThreads.length}
                              toggle={{
                                expanded: workingShelfExpanded,
                                onToggle: toggleWorkingShelf,
                              }}
                            />,
                          );
                          break;
                        case "snoozed-header":
                          items.push(
                            <SidebarSectionHeader
                              key="snoozed-shelf-header"
                              marker="snoozed-header"
                              className={cn(workingThreads.length === 0 && "mt-auto")}
                              label={gt({ context: "sidebar section" })`Snoozed`}
                              count={snoozedThreads.length + snoozedGroups.length}
                              toggle={{
                                expanded: snoozedShelfExpanded,
                                onToggle: toggleSnoozedShelf,
                              }}
                            />,
                          );
                          break;
                        case "settled-header":
                          items.push(
                            <SidebarSectionHeader
                              key="settled-shelf-header"
                              marker="settled-header"
                              className={cn(
                                workingThreads.length +
                                  snoozedThreads.length +
                                  snoozedGroups.length ===
                                  0 && "mt-auto",
                              )}
                              label={gt({ context: "sidebar section" })`Settled`}
                              count={settledCount + settledGroups.length}
                              dragging={from !== null && projectFolders === null}
                              isDropTarget={dragTargetSection === "settled"}
                              toggle={{
                                expanded: settledShelfExpanded,
                                onToggle: toggleSettledShelf,
                              }}
                            />,
                          );
                          break;
                        case "settled-placeholder":
                          items.push(
                            <SidebarSectionPlaceholder
                              key="settled-placeholder"
                              marker="settled-placeholder"
                              label={gt({ context: "sidebar section" })`Settled`}
                              showHint={
                                from !== null &&
                                projectFolders === null &&
                                (renderedSettledThreads.length +
                                  shownGroupsBySection.settled.length ===
                                  0 ||
                                  (from === "settled" &&
                                    renderedSettledThreads.length +
                                      shownGroupsBySection.settled.length ===
                                      1 &&
                                    dragTargetSection !== null &&
                                    dragTargetSection !== "settled"))
                              }
                              isDropTarget={dragTargetSection === "settled"}
                            />,
                          );
                          break;
                      }
                    }
                    return items;
                  })()}
                  {arrangeLine !== null ? (
                    <li
                      aria-hidden
                      className="pointer-events-none absolute right-1 z-30 h-0.5 -translate-y-1/2 list-none rounded-full bg-primary"
                      style={{ top: arrangeLine.top, left: arrangeLine.left }}
                    />
                  ) : null}
                  {settledShelfExpanded && hiddenSettledCount > 0 ? (
                    <li className="list-none" onContextMenu={(event) => event.preventDefault()}>
                      <button
                        type="button"
                        data-sidebar-row="settled:more"
                        data-sidebar-parent="shelf:settled"
                        aria-disabled={olderSettledShelf.loading}
                        onClick={() => {
                          if (olderSettledShelf.loading) return;
                          olderSettledShelf.retry();
                          // A failed page was already counted when it was first asked for.
                          if (!olderSettledFailed) showMoreSettled();
                        }}
                        className={REVEAL_ROW_CLASS_NAME}
                      >
                        {/* Plus means "add", so revealing more uses a chevron. */}
                        <ChevronDownIcon aria-hidden className="size-4 shrink-0" />
                        {olderSettledShelf.loading
                          ? gt`Loading`
                          : olderSettledFailed
                            ? gt`Could not load older threads. Retry`
                            : gt`${plural(
                                {
                                  count: Math.min(
                                    hiddenSettledCount,
                                    THREAD_LIST_SETTLED_PAGE_COUNT,
                                  ),
                                },
                                {
                                  one: part`Show ${{ count: Math.min(hiddenSettledCount, THREAD_LIST_SETTLED_PAGE_COUNT) }} more`,
                                  other: part`Show ${{ count: Math.min(hiddenSettledCount, THREAD_LIST_SETTLED_PAGE_COUNT) }} more`,
                                },
                              )}`}
                      </button>
                    </li>
                  ) : null}
                </ul>
              </SortableContext>
            </DndContext>
          ) : null}
        </SidebarGroup>
      </SidebarContent>
      <SidebarChromeFooter isElectron={isElectron} />
      {iconGroup ? (
        <Suspense fallback={null}>
          <ProjectIconPickerDialog
            open
            current={iconGroup.icon}
            projectName={iconGroup.title}
            title={gt`Choose group icon`}
            onOpenChange={(open) => {
              if (!open) setIconGroupKey(null);
            }}
            onSelect={(icon) => void groupActions.setGroupIcon(iconGroup, icon)}
            onRemove={() => void groupActions.setGroupIcon(iconGroup, null)}
          />
        </Suspense>
      ) : null}
    </SidebarFolderDrop>
  );
}
