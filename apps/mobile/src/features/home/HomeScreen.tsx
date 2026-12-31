import {
  createListedThreadGroupsCache,
  createThreadGroupDestinationsCache,
} from "@t3tools/client-runtime/state/thread-groups";
import {
  THREAD_LIST_SETTLED_INITIAL_COUNT,
  THREAD_LIST_SETTLED_PAGE_COUNT,
  threadGroupHeadingPermissions,
  threadListRowsAreEqual,
} from "@t3tools/client-runtime/state/thread-list";
import { useGT, useMessages } from "gt-react-native";

import { useContentTopInset } from "../../components/ui/useBarInset";
import { usePaneRole } from "../../components/ui/Pane";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { RecentSearchList } from "./RecentSearchList";
import { useActiveNewTask } from "../../state/active-new-task";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import type { ThreadMoveDestination } from "../threads/threadOrder";
import type { LegendListRef, LegendListState } from "@legendapp/list/react-native";
import { AnimatedLegendList } from "@legendapp/list/reanimated";
import { THREAD_LIST_ROW_LAYOUT } from "../threads/threadListAnimations";
import {
  type EnvironmentProject,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { pickableProjectGroups } from "@t3tools/client-runtime/state/project-grouping";
import { threadSearchMatchKey } from "@t3tools/client-runtime/state/thread-search";
import type { ThreadSelectionState } from "@t3tools/client-runtime/state/thread-selection";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import type { ProjectIconOverride } from "@t3tools/contracts/project";
import type { SidebarProjectGroupingMode } from "@t3tools/contracts/settings";
import { useAtomValue } from "@effect/atom-react";
import { planGroupMemberReorder } from "@t3tools/client-runtime/state/thread-sort";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import {
  use,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import {
  Alert,
  BackHandler,
  Platform,
  ScrollView,
  useWindowDimensions,
  View,
  type ScrollViewProps,
  type GestureResponderEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { NativeScrollViewMarker as ScrollViewMarker } from "../../native/NativeScrollViewMarker";
import { GestureDetector, useNativeGesture } from "react-native-gesture-handler";
import type { SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { cn } from "../../lib/cn";
import {
  ANDROID_READING_MAX_WIDTH,
  deriveCenteredContentHorizontalPadding,
} from "../../lib/layout";
import { EmptyState } from "../../components/ui/EmptyState";
import { FloatingActionButton } from "../../components/ui/FloatingActionButton";
import type { WorkspaceEnvironment, WorkspaceState } from "../../state/workspaceModel";
import { useSavedEnvironmentLabels } from "../../state/use-remote-environment-registry";
import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import {
  NativePrimaryColumnContext,
  NativeWorkspaceTabActivityContext,
} from "../../native/v5-workspace-context";
import {
  useNativeColumnLayoutMetrics,
  useNativeLayoutMetrics,
} from "../../native/native-layout-metrics";
import { useWorkspaceListEmptyTopInset } from "../layout/workspace/workspace-list-insets";
import { useNativeWorkspaceColumnsSupported } from "../../native/NativeWorkspaceColumns";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import { useThreadListSearchMatches } from "../threads/useThreadListSearchMatches";
import {
  useThreadListProjectFolders,
  useThreadList,
  useThreadListSnoozePresets,
} from "../threads/useThreadList";
import { useSidebarRowThreadKey } from "../threads/useSidebarRowThreadKey";
import { useThreadListNow } from "../threads/use-thread-list-now";
import { useSearchScrollRestoration } from "../layout/workspace/useSearchScrollRestoration";
import { ThreadJumpHintBadge } from "../keyboard/ThreadJumpHintBadge";
import { useThreadJumpShortcuts } from "../keyboard/threadKeyboardShortcuts";
import { usePendingThreadOrder } from "../../state/thread-order";
import { relayEnvironmentDiscovery } from "../../state/relay";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import { threadRowPermissionsAtom } from "../../state/thread-row-permissions-atom";
import { DEFAULT_THREAD_ROW_PERMISSIONS } from "../../state/thread-row-permissions";
import type { PendingNewTask } from "../../state/use-pending-new-tasks";
import { useQueuedThreadKeys } from "../../state/use-thread-outbox";
import { showMoreOlderSettled } from "../../state/olderSettledShelf";
import { useThreadRowLayout, useThreadSwipes } from "../threads/thread-row-layout";
import {
  renderThreadListProjectFolderRow,
  ThreadListGroupHeader,
  ThreadListPendingRow,
  ThreadListRow,
  ThreadListSectionDivider,
  ThreadListSettledShelfHeader,
  ThreadListShowMoreRow,
  ThreadListSnoozedShelfHeader,
  ThreadListWorkingShelfHeader,
} from "../threads/thread-list-items";
import { useThreadRowProviderInstanceResolver } from "../threads/thread-provider-instance";
import { useOpenThreadPullRequests } from "../threads/use-open-thread-pull-requests";
import type { ThreadPrPresentation } from "../../state/thread-pr-presentation";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import { isThreadListRowItem } from "../threads/threadList";
import {
  insertThreadListShelfSpacer,
  ThreadListShelfSpacer,
  useThreadListShelfAnchor,
  type ThreadListShelfSpacerItem,
} from "../threads/thread-list-shelf-anchor";
import { useThreadListScrollAnchor } from "../threads/thread-list-scroll-anchor";
import { useThreadListShelfPreferences } from "../threads/use-thread-list-shelf-preferences";
import type { HomeListFilterMenuEnvironment } from "./home-list-filter-menu";
import { ShiftRows } from "./ShiftRows";
import {
  buildHomeProjectScopes,
  homeProjectDisplayNamesByKey,
  homeProjectIconFallbacksByKey,
  findHomeProjectScope,
  type HomeProjectSortOrder,
  sortHomeProjectScopes,
} from "./homeThreadList";
import { createSwipeRowActivation } from "./swipe-row-activation";
import { SwipeableScrollGateProvider, useSwipeableScrollGate } from "./thread-swipe-actions";
import { FabTopContext, useFabScroll } from "./FabScrollContext";
import { useAndroidFloatingTabs } from "../settings/appearance/AppearancePreferencesProvider";
import { holdLaunchSplashForHomeRows, settleLaunchSplashHomeRows } from "./home-launch-splash";
import {
  useWorkspaceTabControls,
  useWorkspaceTabsSelector,
} from "../layout/workspace/WorkspaceTabsContext";
import {
  ProjectFilterChips,
  ThreadListFilters,
  type ProjectChipIndicator,
} from "./ThreadListFilters";
import { deriveHomeEmptyState } from "./home-empty-state";
import { HomeArrangeRow } from "./HomeArrangeRow";
import { HomeGroupRow } from "./HomeGroupRow";
import { HomeProjectHeader } from "./HomeProjectHeader";
import {
  buildHomeProjectSections,
  homeListItemsAreEqual,
  mergeArrangedKeys,
  moveKey,
  projectDragSlot,
  type HomeListItem,
} from "./homeProjectSections";
import { ListFilterChip } from "../layout/workspace/ListFilterMenu";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { homeArrangesInPlaceAtom, threadArrangementOpenAtom } from "../../state/thread-order";
import { environmentThreadGroups, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import type { OpenThread } from "./HostPressurePill";
import { ThreadUndoNotice } from "./ThreadUndoNotice";
import {
  useThreadListSelection,
  type BulkThreadListHandlers,
} from "../threads/ThreadListSelectionBar";

/** A drag handle in Edit mode, and the offset of the row being dragged. */
interface ArrangeStamp {
  readonly handle: true;
  readonly liftOffset?: number;
}
type ListItem = (HomeListItem | ThreadListShelfSpacerItem) & { readonly arrange?: ArrangeStamp };
const NO_ARRANGE: Partial<ArrangeStamp> = {};

interface HomeScreenProps {
  /** Whether this list is the one on screen; see `useHomeRouteVisible`. */
  readonly visible: boolean;
  readonly selection: ThreadSelectionState;
  readonly onSelectionChange: (
    next: ThreadSelectionState | ((current: ThreadSelectionState) => ThreadSelectionState),
  ) => void;
  readonly onHasSelectableThreadsChange?: (hasSelectableThreads: boolean) => void;
  readonly bulkActions: BulkThreadListHandlers;
  readonly onOpenThread: OpenThread;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly pendingTasks: ReadonlyArray<PendingNewTask>;
  readonly catalogState: WorkspaceState;
  readonly environments: ReadonlyArray<
    HomeListFilterMenuEnvironment & Pick<WorkspaceEnvironment, "connectionState">
  >;
  readonly searchActive?: boolean;
  readonly searchQuery: string;
  readonly selectedEnvironmentId: EnvironmentId | null;
  readonly selectedProjectKey: string | null;
  readonly projectSortOrder: HomeProjectSortOrder;
  readonly projectGroupingMode: SidebarProjectGroupingMode;
  readonly onSearchQueryChange: (query: string) => void;
  readonly onEnvironmentChange: (environmentId: EnvironmentId | null) => void;
  readonly onProjectChange: (projectKey: string | null) => void;
  readonly onAddConnection: () => void;
  readonly onOpenSettings: () => void;
  readonly onStartNewTask: () => void;
  readonly onSelectThread: (thread: EnvironmentThreadShell) => void;
  readonly onOpenShift: (environmentId: EnvironmentId, threadId: ThreadId) => void;
  readonly onArchiveThread: (thread: EnvironmentThreadShell) => void;
  readonly onDeleteThread: (thread: EnvironmentThreadShell) => void;
  readonly onSettleThread: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly onSnoozeThread: (
    thread: EnvironmentThreadShell,
    snoozedUntil: string,
  ) => Promise<boolean>;
  readonly onUnsnoozeThread: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly onUnsettleThread: (thread: EnvironmentThreadShell) => void;
  readonly onPinThread: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly onUnpinThread: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly onSetThreadAutoSettle: (
    thread: EnvironmentThreadShell,
    enabled: boolean,
  ) => Promise<boolean>;
  readonly onMoveThread: (
    thread: EnvironmentThreadShell,
    direction: ThreadMoveDestination,
  ) => Promise<boolean>;
  readonly onRenameThread: (thread: EnvironmentThreadShell) => void;
  readonly onRegenerateThreadTitle: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly onSelectPendingTask: (pendingTask: PendingNewTask) => void;
  readonly onDeletePendingTask: (pendingTask: PendingNewTask) => void;
  readonly onNewThreadOnBranch: (thread: EnvironmentThreadShell) => void;
  readonly onNewThreadInProject: (project: EnvironmentProject) => void;
  readonly onNewThreadInGroup: (group: ThreadGroup, projectRef: ScopedProjectRef) => void;
}

const ESTIMATED_THREAD_LIST_ROW_HEIGHT = 72;

// Rows away from the viewport skip their swipe actions (see
// swipe-row-activation), so render further ahead: a fast fling then reaches
// rows that are already built instead of rows still being rebuilt.
const THREAD_LIST_DRAW_DISTANCE = 1_000;

interface ListScrollTarget {
  readonly index: number;
  readonly viewOffset: number;
}

const ANDROID_LIST_TOP_SPACER_HEIGHT = 16;

/** The row at the top of the list and how far it sits from the viewport's top edge. */
function createListScrollAnchor() {
  let anchor: { readonly key: string; readonly viewOffset: number } | null = null;
  return {
    record: (state: LegendListState | undefined) => {
      const row = state?.data[state.start] as { readonly key: string } | undefined;
      if (!state || !row) return;
      // Row positions exclude the list header (the spacer below); the scroll offset includes it.
      const top = state.positionAtIndex(state.start) + ANDROID_LIST_TOP_SPACER_HEIGHT;
      anchor = { key: row.key, viewOffset: top - state.scroll };
    },
    resolve: (rows: ReadonlyArray<{ readonly key: string }>): ListScrollTarget | undefined => {
      if (!anchor) return undefined;
      const key = anchor.key;
      const index = rows.findIndex((row) => row.key === key);
      return index < 0 ? undefined : { index, viewOffset: anchor.viewOffset };
    },
  };
}

function HomeTopContentSpacer() {
  return <View style={{ height: ANDROID_LIST_TOP_SPACER_HEIGHT }} />;
}

function HomeScrollView(props: ComponentProps<typeof ScrollView>) {
  const primaryColumn = use(NativePrimaryColumnContext);
  const sidebarSurface = usePaneRole() === "sidebar" && primaryColumn !== null;
  if (Platform.OS !== "ios") return <ScrollView {...props} />;

  // Register the scroll view explicitly; layout and header siblings hide it from UIKit.
  return (
    <ScrollViewMarker style={{ flex: 1 }}>
      <ScrollView
        {...props}
        // UIKit's scroll-edge material needs the scroll view's own surface color.
        className={cn(props.className, sidebarSurface ? "bg-drawer" : "bg-screen")}
      />
    </ScrollViewMarker>
  );
}

function renderHomeScrollView(props: ScrollViewProps) {
  // The list passes its content and ref in these props; keep the marker inside the real ScrollView.
  return <HomeScrollView {...props} />;
}

export function HomeScreen(props: HomeScreenProps) {
  const gt = useGT();
  const rowLayout = useThreadRowLayout();
  const threadSwipes = useThreadSwipes();
  const m = useMessages();
  const usesNativeWorkspaceColumns = useNativeWorkspaceColumnsSupported();
  const workspace = useWorkspaceTabControls();
  const threadsTab = useWorkspaceTabsSelector((state) => state.tabs.threads);
  const [initialScrollOffset] = useState(() => workspace?.getScrollOffset("threads") ?? 0);
  const [scrollAnchor] = useState(createListScrollAnchor);
  const primaryColumn = use(NativePrimaryColumnContext);
  const sidebarSurface = usePaneRole() === "sidebar" && primaryColumn !== null;
  const contentBackground = sidebarSurface ? "bg-drawer" : "bg-screen";
  const containerClassName = cn(
    "flex-1",
    Platform.OS === "android" ? "bg-header" : contentBackground,
  );
  const columnMetrics = useNativeColumnLayoutMetrics();
  const tabActive = use(NativeWorkspaceTabActivityContext)?.active ?? true;
  const activeNewTask = useActiveNewTask();
  const sidebarRowThreadKey = useSidebarRowThreadKey(primaryColumn?.selectedThreadKey ?? null);
  const selectedThreadKey = activeNewTask ? null : sidebarRowThreadKey;
  const fullSwipeWidth = primaryColumn && columnMetrics ? columnMetrics.width - 20 : undefined;
  const queuedThreadKeys = useQueuedThreadKeys();
  const openSwipeableRef = useRef<SwipeableMethods | null>(null);
  const homeScrollGesture = useNativeGesture();
  const insets = useSafeAreaInsets();
  const contentTopInset = useContentTopInset();
  const emptyTopInset = useWorkspaceListEmptyTopInset();
  const fabTop = use(FabTopContext);
  const floatingTabsEnabled = useAndroidFloatingTabs();
  const screenMetrics = useNativeLayoutMetrics();
  const contentSideInsets = usesNativeWorkspaceColumns
    ? (columnMetrics ?? screenMetrics)?.safeArea
    : undefined;
  // Wide Android lists need reading-width gutters to clear edges and camera cutouts.
  const { width: windowWidth } = useWindowDimensions();
  const androidListGutter =
    Platform.OS === "android"
      ? deriveCenteredContentHorizontalPadding({
          viewportWidth: windowWidth,
          maxContentWidth: ANDROID_READING_MAX_WIDTH,
          minimumPadding: 0,
        })
      : 0;
  const iosBottomClearance = Math.max(
    columnMetrics?.safeArea.bottom ?? insets.bottom,
    24,
    workspace?.bottomClearance ?? 0,
  );
  const searchEnvironmentIds =
    props.selectedEnvironmentId === null
      ? props.environments
          .filter((environment) => environment.connectionState === "connected")
          .map((environment) => environment.environmentId)
      : props.environments.some(
            (environment) =>
              environment.environmentId === props.selectedEnvironmentId &&
              environment.connectionState === "connected",
          )
        ? [props.selectedEnvironmentId]
        : [];
  const handleSwipeableWillOpen = (methods: SwipeableMethods) => {
    if (openSwipeableRef.current !== methods) {
      openSwipeableRef.current?.close();
      openSwipeableRef.current = methods;
    }
  };

  const handleSwipeableClose = (methods: SwipeableMethods) => {
    if (openSwipeableRef.current === methods) {
      openSwipeableRef.current = null;
    }
  };

  const handleScrollBeginDrag = () => {
    openSwipeableRef.current?.close();
  };
  const openThreadPullRequests = useOpenThreadPullRequests();
  const handleOpenThreadPullRequests = (
    thread: EnvironmentThreadShell,
    pr: ThreadPrPresentation,
  ) => {
    openSwipeableRef.current?.close();
    openThreadPullRequests(thread, pr);
  };
  const onFabScroll = useFabScroll();
  const listRef = useRef<LegendListRef>(null);
  const searchMode = threadsTab?.searchMode;
  const restoredOffset = threadsTab?.scrollOffset;
  useSearchScrollRestoration(searchMode, () => {
    if (restoredOffset === undefined) return;
    void listRef.current?.scrollToOffset({
      offset: restoredOffset - contentTopInset,
      animated: false,
    });
  });
  const swipeRowActivation = createSwipeRowActivation();
  const activateVisibleRows = (rows: ReadonlyArray<{ readonly key: string }>) => {
    const state = listRef.current?.getState();
    if (state === undefined || !(state.end >= 0)) return;
    swipeRowActivation.activate(
      rows.slice(Math.max(0, state.start - 2), state.end + 3).map((row) => row.key),
    );
  };
  // Status-bar, accessibility and programmatic scrolls bypass the gate; activate visible rows after settling.
  const activationTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the row activation timer on unmount
  useEffect(() => () => clearTimeout(activationTimerRef.current), []);
  const hasSearchQuery = props.searchQuery.trim().length > 0;
  const handleListScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    onFabScroll?.(event);
    // A shrinking result list clamps the offset; keep the pre-search position for the list's remount.
    if (!hasSearchQuery) {
      workspace?.recordScrollOffset(
        "threads",
        Math.max(0, event.nativeEvent.contentOffset.y + contentTopInset),
      );
      if (Platform.OS === "android") scrollAnchor.record(listRef.current?.getState());
    }
    clearTimeout(activationTimerRef.current);
    activationTimerRef.current = setTimeout(
      () => activateVisibleRows(listRef.current?.getState().data ?? []),
      200,
    );
  };
  const trackListTouches = (event: GestureResponderEvent, started: boolean) => {
    const { changedTouches, touches } = event.nativeEvent;
    swipeRowActivation.trackTouches(
      started ? changedTouches.map((touch) => String(touch.identifier)) : [],
      touches.map((touch) => String(touch.identifier)),
    );
  };
  const { swipeEnabled, scrollGateHandlers } = useSwipeableScrollGate({
    onScroll: handleListScroll,
    onScrollBeginDrag: handleScrollBeginDrag,
  });

  const { projects, selectedEnvironmentId, projectGroupingMode } = props;
  const projectScopes = useMemo(
    () =>
      buildHomeProjectScopes(
        {
          projects,
          environmentId: selectedEnvironmentId,
          projectGroupingMode,
        },
        m,
      ),
    [projects, selectedEnvironmentId, projectGroupingMode, m],
  );
  const projectIconFallbacksByKey = useMemo(
    () => homeProjectIconFallbacksByKey(projectScopes),
    [projectScopes],
  );
  const projectByKey = (() => {
    const map = new Map<string, EnvironmentProject>();
    for (const project of props.projects) {
      map.set(scopedProjectKey(project.environmentId, project.id), project);
    }
    return map;
  })();

  const projectScopeKey = props.selectedProjectKey;
  // An archived project's filter reads as all projects, matching the filter menu.
  const scopedProjectGroup = findHomeProjectScope(
    pickableProjectGroups(projectScopes),
    projectScopeKey,
  );
  const projectDisplayNameByKey = useMemo(
    () => homeProjectDisplayNamesByKey(projects, projectScopes),
    [projects, projectScopes],
  );
  const environmentLabelsById = useSavedEnvironmentLabels();
  const {
    search: threadSearch,
    searchMatches: threadSearchMatchByKey,
    projectTitleByKey: searchProjectTitleByKey,
    environmentLabelById: searchEnvironmentLabelById,
  } = useThreadListSearchMatches({
    threads: props.threads,
    projects: props.projects,
    projectDisplayNameByKey,
    environmentLabelsById,
    environmentIds: searchEnvironmentIds,
    projectRefs: scopedProjectGroup?.projectRefs ?? null,
    query: props.searchQuery,
    selectedThreadKey,
  });
  const handleSettleThread = props.onSettleThread;
  const handleSnoozeThread = props.onSnoozeThread;
  const handleUnsnoozeThread = props.onUnsnoozeThread;
  const handlePinThread = props.onPinThread;
  // In project sections, Move up/down steps through the project's rows (groups
  // included) in the device-local row order; see `moveRowRef` below.
  const moveRowRef = useRef<
    ((thread: EnvironmentThreadShell, direction: "up" | "down") => boolean) | null
  >(null);
  const handleMoveThread = (thread: EnvironmentThreadShell, direction: ThreadMoveDestination) => {
    if (typeof direction === "string" && moveRowRef.current?.(thread, direction)) {
      return Promise.resolve(true);
    }
    return props.onMoveThread(thread, direction);
  };
  const handleUnpinThread = props.onUnpinThread;
  const handleSetThreadAutoSettle = props.onSetThreadAutoSettle;
  const handleRegenerateThreadTitle = props.onRegenerateThreadTitle;
  const handleRenameThread = props.onRenameThread;
  const handleDeleteThread = props.onDeleteThread;
  const handleUnsettleThread = props.onUnsettleThread;
  const [noticeClearance, setNoticeClearance] = useState(0);
  const [settledVisibleCount, setSettledVisibleCount] = useState(THREAD_LIST_SETTLED_INITIAL_COUNT);
  const settledResetKey = `${props.selectedEnvironmentId ?? "all"}:${projectScopeKey ?? "all"}:${props.searchQuery.trim()}`;
  const [lastSettledResetKey, setLastSettledResetKey] = useState(settledResetKey);
  if (lastSettledResetKey !== settledResetKey) {
    setLastSettledResetKey(settledResetKey);
    setSettledVisibleCount(THREAD_LIST_SETTLED_INITIAL_COUNT);
  }
  const showMoreSettled = () =>
    setSettledVisibleCount((count) => count + THREAD_LIST_SETTLED_PAGE_COUNT);
  const {
    loaded: shelfPreferencesLoaded,
    settledShelfExpanded,
    snoozedShelfExpanded,
    workingShelfEnabled: workingShelfPreferred,
    workingShelfExpanded,
    boringSidebarEnabled,
    collapsedProjectFolderKeys,
    toggledGroupKeys,
    toggleThreadGroup,
    toggleSettledShelf,
    toggleSnoozedShelf,
    toggleWorkingShelf,
    toggleProjectFolder,
    byProject: byProjectPreferred,
  } = useThreadListShelfPreferences();
  // Labs' boring sidebar folders replace Ctrl's project sections while it is on.
  const byProject = byProjectPreferred && !boringSidebarEnabled;
  // Project sections keep working threads under their project, like folder groups on web.
  const workingShelfEnabled = workingShelfPreferred && !byProject;
  const [readListedThreadGroups] = useState(createListedThreadGroupsCache);
  const listedThreadGroups = readListedThreadGroups(props.threads);
  const {
    projectFolders,
    scopeByKey: folderScopeByKey,
    preferredProjectKey: preferredFolderProjectKey,
    toggleShowAll: toggleProjectFolderShowAll,
    resolveNewThreadProject,
  } = useThreadListProjectFolders({
    enabled: boringSidebarEnabled,
    projectScopes,
    threads: props.threads,
    filterScope: scopedProjectGroup,
    collapsedKeys: collapsedProjectFolderKeys,
    selectedThreadKey,
  });
  const now = useThreadListNow(props.threads);
  const listEnvironments = useAtomValue(threadListEnvironmentsAtom);
  const {
    providersByEnvironmentId,
    machineByEnvironmentId,
    settlementEnvironmentIds,
    snoozeEnvironmentIds,
    snoozePresetsByEnvironmentId,
    pinningEnvironmentIds,
    autoSettleOptOutEnvironmentIds,
    pinReorderEnvironmentIds,
    activeReorderEnvironmentIds,
    titleRegenerationEnvironmentIds,
  } = listEnvironments;
  const rowPermissionsByEnvironmentId = useAtomValue(threadRowPermissionsAtom);
  const [readGroupDestinations] = useState(createThreadGroupDestinationsCache);
  const groupDestinationsOf = readGroupDestinations({
    threads: props.threads,
    projectLabel: (projectRef) => {
      const key = scopedProjectKey(projectRef.environmentId, projectRef.projectId);
      const project = projectByKey.get(key);
      return project &&
        project.archivedAt == null &&
        props.environments.some(
          (environment) =>
            environment.environmentId === projectRef.environmentId &&
            environment.connectionState === "connected",
        ) &&
        rowPermissionsByEnvironmentId.get(projectRef.environmentId)?.canGroupThreads === true
        ? (projectDisplayNameByKey.get(key) ?? project.title)
        : null;
    },
    environmentLabel: (environmentId) => environmentLabelsById.get(environmentId) ?? null,
  });
  const {
    locale: snoozeMenuLocale,
    minute: snoozePresetMinute,
    presetsByEnvironment: resolvedSnoozePresets,
  } = useThreadListSnoozePresets(snoozePresetsByEnvironmentId, now);
  const resolveProviderInstance = useThreadRowProviderInstanceResolver(providersByEnvironmentId);
  const pendingOrder = usePendingThreadOrder();
  const {
    layout: threadListLayout,
    items: threadListItems,
    contentOnlyThreadKeys,
    olderSettledShelf,
    olderSettledFailed,
  } = useThreadList({
    threads: props.threads,
    pendingTasks: props.pendingTasks,
    environmentId: props.selectedEnvironmentId,
    projectRefs: scopedProjectGroup === null ? null : scopedProjectGroup.projectRefs,
    searchQuery: props.searchQuery,
    searchMatches: threadSearchMatchByKey,
    projectTitleByKey: searchProjectTitleByKey,
    ...(searchEnvironmentLabelById === undefined
      ? {}
      : { environmentLabelById: searchEnvironmentLabelById }),
    settlementEnvironmentIds,
    pinReorderEnvironmentIds,
    activeReorderEnvironmentIds,
    queuedThreadKeys,
    settledLimit: settledVisibleCount,
    now,
    pendingOrder,
    shelfPreferencesLoaded,
    workingShelfEnabled,
    workingShelfExpanded,
    projectFolders,
    snoozedShelfExpanded,
    settledShelfExpanded,
    selectedThreadKey,
    toggledGroupKeys,
  });
  const threadGroups = useAtomValue(environmentThreadGroups.threadGroupsAtom);
  const groupByThreadKey = new Map<
    string,
    {
      readonly key: string;
      readonly title: string;
      readonly icon: ProjectIconOverride | null;
      readonly index: number;
    }
  >();
  for (const group of threadGroups) {
    if (!group.visible) continue;
    const key = `${group.environmentId}:${group.id}`;
    for (const [index, threadId] of group.threadIds.entries()) {
      groupByThreadKey.set(scopedThreadKey(group.environmentId, threadId), {
        key,
        title: group.title,
        icon: group.icon,
        index,
      });
    }
  }
  const projectScopeByKey = new Map(projectScopes.map((scope) => [scope.key, scope]));
  const projectScopeByProjectKey = new Map(
    projectScopes.flatMap((scope) =>
      scope.projectRefs.map(
        (projectRef) =>
          [
            scopedProjectKey(projectRef.environmentId, projectRef.projectId),
            { key: scope.key, title: scope.title },
          ] as const,
      ),
    ),
  );
  const [expandedGroupKeys, setExpandedGroupKeys] = useState<ReadonlySet<string>>(() => new Set());
  const toggleGroup = (groupKey: string) =>
    setExpandedGroupKeys((current) => {
      const next = new Set(current);
      if (!next.delete(groupKey)) next.add(groupKey);
      return next;
    });
  const openGroupKey =
    selectedThreadKey === null ? undefined : groupByThreadKey.get(selectedThreadKey)?.key;
  // Search results stay one flat list ranked by match.
  const sectionedByProject = byProject && !hasSearchQuery;
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const projectOrder = AsyncResult.isSuccess(preferencesResult)
    ? preferencesResult.value.threadListProjectOrder
    : undefined;
  const rowOrder = AsyncResult.isSuccess(preferencesResult)
    ? preferencesResult.value.threadListRowOrder
    : undefined;
  const collapsedProjectKeys = new Set(
    AsyncResult.isSuccess(preferencesResult)
      ? (preferencesResult.value.threadListCollapsedProjects ?? [])
      : [],
  );
  // Builds from the stored list, not this render's: the list keeps unchanged
  // headers (and their callbacks) from earlier renders.
  const toggleProject = (projectKey: string) =>
    savePreferences({
      transform: (current) => {
        const next = new Set(current.threadListCollapsedProjects ?? []);
        if (!next.delete(projectKey)) next.add(projectKey);
        return { threadListCollapsedProjects: [...next] };
      },
    });

  // Called as `props.onSelectThread(...)`, the compiler would cache this handler on the whole
  // props object, which is new on every render of Home's parent.
  const { onSelectThread, onNewThreadInProject } = props;
  // A row listed for a message match opens the thread at that message, by
  // tap or by shortcut.
  const selectThread = (thread: EnvironmentThreadShell) => {
    const key = threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id });
    const messageId = contentOnlyThreadKeys.has(key)
      ? threadSearchMatchByKey.get(key)?.messageId
      : undefined;
    if (messageId) {
      requestThreadMessageJump(scopedThreadKey(thread.environmentId, thread.id), messageId);
    }
    onSelectThread(thread);
  };

  // Edit mode: drag handles on projects, groups, chats and threads, each moving
  // among its siblings. Dragging a project folds every project until release.
  const [editRequested, setArrangeMode] = useState(false);
  // Edit mode only exists while the list is grouped by project.
  const arrangeMode = editRequested && sectionedByProject;
  const [projectDrag, setProjectDrag] = useState<{
    readonly key: string;
    readonly order: ReadonlyArray<string>;
    readonly from: number;
    readonly translation: number;
  } | null>(null);
  // Kept out of state: a header growing its handle must not redraw the whole list.
  const [projectHeaderHeight] = useState(() => ({ value: 40 }));
  const projectDragLayout =
    projectDrag === null
      ? null
      : projectDragSlot({ ...projectDrag, headerHeight: projectHeaderHeight.value });
  // Row heights vary, so a dragged row's slot comes from measured heights.
  const [rowHeights] = useState(() => new Map<string, number>());
  const [rowDrag, setRowDrag] = useState<{
    readonly key: string;
    readonly siblings: string;
    readonly keys: ReadonlyArray<string>;
    readonly translation: number;
  } | null>(null);
  const rowDragLayout = (() => {
    if (rowDrag === null) return null;
    const height = (key: string) => rowHeights.get(key) ?? 72;
    const from = rowDrag.keys.indexOf(rowDrag.key);
    const oldTop = rowDrag.keys.slice(0, from).reduce((sum, key) => sum + height(key), 0);
    const center = oldTop + rowDrag.translation + height(rowDrag.key) / 2;
    const rest = rowDrag.keys.filter((key) => key !== rowDrag.key);
    let target = rest.length;
    let top = 0;
    for (const [index, key] of rest.entries()) {
      if (center < top + height(key) / 2) {
        target = index;
        break;
      }
      top += height(key);
    }
    const newTop = rest.slice(0, target).reduce((sum, key) => sum + height(key), 0);
    const order = [...rest];
    order.splice(target, 0, rowDrag.key);
    return { order, target, liftOffset: oldTop + rowDrag.translation - newTop };
  })();
  const projectOrderInput = projectDragLayout?.order ?? projectOrder;
  const homeSections = sectionedByProject
    ? buildHomeProjectSections(
        {
          items: threadListItems,
          showProjectHeaders: scopedProjectGroup === null,
          // The Working shelf is off in project sections, so its return order applies here instead.
          newestReturnFirst: workingShelfPreferred,
          projectOf: (thread) =>
            projectScopeByProjectKey.get(
              scopedProjectKey(thread.environmentId, thread.projectId),
            ) ?? null,
          groupOf: (thread) =>
            groupByThreadKey.get(scopedThreadKey(thread.environmentId, thread.id)) ?? null,
          // Groups fold while a project's rows are dragged so its rows sit together;
          // otherwise the group holding the open chat (iPad split view) stays open.
          expandedGroupKeys: rowDrag?.siblings.startsWith("rows:")
            ? new Set<string>()
            : openGroupKey === undefined
              ? expandedGroupKeys
              : new Set([...expandedGroupKeys, openGroupKey]),
          collapsedProjectKeys: projectDrag ? new Set(projectDrag.order) : collapsedProjectKeys,
          ...(projectOrderInput ? { projectOrder: projectOrderInput } : {}),
          ...(rowOrder ? { rowOrder } : {}),
          ...(rowDrag && rowDragLayout
            ? { liveOrder: { siblings: rowDrag.siblings, order: rowDragLayout.order } }
            : {}),
        },
        m,
      )
    : null;
  // Edit and drag state ride on the items: the list only redraws rows whose item changed.
  // Upstream's shelf spacer keeps the shelves in place as the list above them changes.
  const flatListItems = insertThreadListShelfSpacer(threadListItems);
  const homeListItems: ReadonlyArray<ListItem> = (() => {
    const base: ReadonlyArray<ListItem> = homeSections
      ? insertThreadListShelfSpacer(homeSections.items)
      : flatListItems;
    if (homeSections === null || (!arrangeMode && projectDrag === null && rowDrag === null)) {
      return base;
    }
    const projectHandles =
      projectDrag !== null || (arrangeMode && homeSections.projects.length > 1);
    return base.map((item): ListItem => {
      if (item.type === "home-section") {
        if (item.projectKey === undefined || !projectHandles) return item;
        return {
          ...item,
          arrange:
            projectDrag?.key === item.projectKey
              ? { handle: true, liftOffset: projectDragLayout?.liftOffset ?? 0 }
              : { handle: true },
        };
      }
      if (!arrangeMode || !homeSections.siblings.has(item.key)) return item;
      return {
        ...item,
        arrange:
          rowDrag?.key === item.key
            ? { handle: true, liftOffset: rowDragLayout?.liftOffset ?? 0 }
            : { handle: true },
      };
    });
  })();
  const threadByItemKey = new Map<string, EnvironmentThreadShell>();
  for (const item of homeListItems) {
    if (item.type === "list-thread") threadByItemKey.set(item.key, item.item.thread);
  }

  // Gesture callbacks fire outside render, so they read the latest state from
  // here; the effect keeps these out of render for the compiler.
  const latest = useRef({
    projectDrag,
    projectDragLayout,
    projectOrder,
    projectKeys: [] as ReadonlyArray<string>,
    rowDrag,
    rowDragLayout,
    rowOrder,
    threadByItemKey,
    homeSections,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors committed drag and order state into the ref that native gesture callbacks read
  useEffect(() => {
    latest.current = {
      projectDrag,
      projectDragLayout,
      projectOrder,
      // The project order a drag starts from is frozen until it ends.
      projectKeys: projectDrag
        ? latest.current.projectKeys
        : (homeSections?.projects.map((project) => project.key) ?? []),
      rowDrag,
      rowDragLayout,
      rowOrder,
      threadByItemKey,
      homeSections,
    };
    moveRowRef.current = (thread, direction) => {
      const key = `list-thread:${thread.environmentId}:${thread.id}`;
      const set = homeSections?.siblings.get(key);
      if (set === undefined || !set.id.startsWith("rows:")) return false;
      const next = moveKey(set.keys, key, direction);
      if (next !== null) {
        savePreferences({ threadListRowOrder: mergeArrangedKeys(rowOrder ?? [], set.keys, next) });
      }
      return true;
    };
  });
  const projectDragHandlers = {
    onStart: (key: string) => {
      const order = latest.current.projectKeys;
      const from = order.indexOf(key);
      if (from < 0) return;
      setProjectDrag({ key, order, from, translation: 0 });
    },
    onMove: (translation: number) =>
      setProjectDrag((current) => (current === null ? null : { ...current, translation })),
    onEnd: (cancelled: boolean) => {
      const { projectDrag: current, projectDragLayout: layout } = latest.current;
      setProjectDrag(null);
      if (
        current === null ||
        cancelled ||
        layout === null ||
        !layout.order.some((key, index) => key !== current.order[index])
      ) {
        return;
      }
      savePreferences({
        threadListProjectOrder: mergeArrangedKeys(
          latest.current.projectOrder ?? [],
          current.order,
          layout.order,
        ),
      });
    },
  };

  const reorderGroupMember = useAtomCommand(threadEnvironment.reorderGroup, {
    reportFailure: false,
  });
  const reorderChats = async (
    members: ReadonlyArray<EnvironmentThreadShell>,
    order: ReadonlyArray<string>,
    movedId: string,
  ) => {
    const assignments = planGroupMemberReorder({
      orderedIds: order,
      keysById: new Map(
        members.map((thread) => [
          scopedThreadKey(thread.environmentId, thread.id),
          thread.groupOrderKey,
        ]),
      ),
      movedId,
    });
    const byKey = new Map(
      members.map((thread) => [scopedThreadKey(thread.environmentId, thread.id), thread]),
    );
    // Writes run bottom-up (see planGroupMemberReorder); stop on the first failure.
    for (const assignment of assignments) {
      const thread = byKey.get(assignment.id);
      if (thread === undefined) continue;
      const result = await reorderGroupMember({
        environmentId: thread.environmentId,
        input: { threadId: thread.id, orderKey: assignment.orderKey },
      });
      if (result._tag === "Failure") {
        Alert.alert(
          gt`Could not reorder chats`,
          gt`Update the T3 Code server for this environment to arrange a group's chats.`,
        );
        return;
      }
    }
  };
  const arrangeHandlers = {
    onHeight: (key: string, height: number) => rowHeights.set(key, height),
    onStart: (key: string) => {
      const siblings = latest.current.homeSections?.siblings.get(key);
      if (siblings === undefined) return;
      setRowDrag({ key, siblings: siblings.id, keys: siblings.keys, translation: 0 });
    },
    onMove: (translation: number) =>
      setRowDrag((current) => (current === null ? null : { ...current, translation })),
    onEnd: (cancelled: boolean) => {
      const { rowDrag: current, rowDragLayout: layout, threadByItemKey: threads } = latest.current;
      setRowDrag(null);
      if (current === null || cancelled || layout === null) return;
      const { order, target } = layout;
      if (!order.some((key, index) => key !== current.keys[index])) return;
      if (current.siblings.startsWith("rows:")) {
        savePreferences({
          threadListRowOrder: mergeArrangedKeys(latest.current.rowOrder ?? [], current.keys, order),
        });
        return;
      }
      const members = order.flatMap((key) => {
        const thread = threads.get(key);
        return thread ? [thread] : [];
      });
      const moved = threads.get(current.key);
      if (moved === undefined || members.length !== order.length) return;
      if (current.siblings.startsWith("chats:")) {
        void reorderChats(
          members,
          members.map((thread) => scopedThreadKey(thread.environmentId, thread.id)),
          scopedThreadKey(moved.environmentId, moved.id),
        );
        return;
      }
      // Pinned: place it next to its new neighbour in the server's pin order.
      const neighbor = target < members.length - 1 ? members[target + 1] : members[target - 1];
      if (neighbor !== undefined) {
        void props.onMoveThread(moved, {
          targetId: scopedThreadKey(neighbor.environmentId, neighbor.id),
          placement: target < members.length - 1 ? "before" : "after",
        });
      }
    },
  };
  const enterArrangeMode = () => setArrangeMode(true);
  const exitArrangeMode = () => {
    setRowDrag(null);
    setProjectDrag(null);
    setArrangeMode(false);
  };
  // The thread menu's Arrange threads opens Edit mode while the list is grouped.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes Home's mount state to an app-wide atom and clears it on unmount.
  useEffect(() => {
    appAtomRegistry.set(homeArrangesInPlaceAtom, sectionedByProject);
    return () => appAtomRegistry.set(homeArrangesInPlaceAtom, false);
  }, [sectionedByProject]);
  const arrangeRequested = useAtomValue(threadArrangementOpenAtom) && sectionedByProject;
  if (arrangeRequested && !editRequested) setArrangeMode(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- consumes a one-shot request from another screen's menu after render picks it up.
  useEffect(() => {
    if (arrangeRequested) appAtomRegistry.set(threadArrangementOpenAtom, false);
  }, [arrangeRequested]);
  // Android back leaves Edit mode, like Done.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the hardware back button only while editing.
  useEffect(() => {
    if (!arrangeMode || Platform.OS !== "android") return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      setRowDrag(null);
      setProjectDrag(null);
      setArrangeMode(false);
      return true;
    });
    return () => subscription.remove();
  }, [arrangeMode]);

  // Chips list projects with unsettled work, plus the selected one so it can be cleared.
  const liveProjectKeys = new Set<string>();
  // A chip dot says a project has a thread waiting on the user, or else one working.
  const projectIndicators = new Map<string, ProjectChipIndicator>();
  for (const thread of props.threads) {
    if (thread.archivedAt !== null || thread.lineage.relationshipToParent === "subagent") continue;
    const scopeKey = projectScopeByProjectKey.get(
      scopedProjectKey(thread.environmentId, thread.projectId),
    )?.key;
    if (scopeKey === undefined) continue;
    if (thread.settledOverride !== "settled") liveProjectKeys.add(scopeKey);
    if (projectIndicators.get(scopeKey) === "attention") continue;
    const status = resolveThreadListStatus(thread);
    if (status === "approval" || status === "input") projectIndicators.set(scopeKey, "attention");
    else if (status === "working") projectIndicators.set(scopeKey, "working");
  }
  // Archived projects stay out of the filters, as in the filter menu.
  const chipProjects = pickableProjectGroups(
    sortHomeProjectScopes({
      scopes: projectScopes,
      threads: props.threads,
      pendingTasks: [],
      projectSortOrder: "updated_at",
    }),
  )
    .filter((scope) => liveProjectKeys.has(scope.key) || scope.key === props.selectedProjectKey)
    .map((scope) => ({ key: scope.key, label: scope.title }));

  const visibleThreads = homeListItems.flatMap((item) =>
    item.type === "list-thread" ? [item.item.thread] : [],
  );
  const hasVisibleThreads = visibleThreads.length > 0;
  const { onHasSelectableThreadsChange } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors filtered visible thread availability up to HomeRouteScreen's Android header filter menu
  useEffect(() => {
    onHasSelectableThreadsChange?.(hasVisibleThreads);
  }, [hasVisibleThreads, onHasSelectableThreadsChange]);
  const {
    selectionMode,
    selectedThreadKeys,
    startSelection,
    toggleSelection,
    cancelSelection,
    selectionBar,
  } = useThreadListSelection({
    selection: props.selection,
    onSelectionChange: props.onSelectionChange,
    visibleThreads,
    active: props.visible,
    now,
    listEnvironments,
    rowPermissionsByEnvironmentId,
    resolvedSnoozePresets,
    queuedThreadKeys,
    actions: props.bulkActions,
    onBeforeEnterSelection: () => openSwipeableRef.current?.close(),
  });
  const hasAnyThreads =
    props.threads.some((thread) => thread.archivedAt === null) ||
    props.pendingTasks.length > 0 ||
    threadListLayout.settledCount > 0 ||
    (boringSidebarEnabled &&
      (props.projects.some((project) => project.pinnedAt != null && project.archivedAt == null) ||
        scopedProjectGroup !== null ||
        (threadListLayout.projectFolders?.length ?? 0) > 0));
  const listPaddingBottom = Math.max(
    noticeClearance,
    Platform.OS === "ios"
      ? iosBottomClearance
      : floatingTabsEnabled && workspace
        ? workspace.bottomClearance
        : Math.max(insets.bottom, 16, (fabTop ?? 0) + 12),
  );
  const listMounted = hasAnyThreads && (Platform.OS !== "android" || threadListItems.length > 0);
  // Android unmounts the list for an empty search. A remount measures rows afresh, so a pixel
  // offset drifts; anchor on the row that was at the top when returning to the unfiltered list.
  const [lastListMounted, setLastListMounted] = useState(listMounted);
  const [remountScrollIndex, setRemountScrollIndex] = useState<ListScrollTarget | undefined>();
  if (lastListMounted !== listMounted) {
    setLastListMounted(listMounted);
    setRemountScrollIndex(
      listMounted && Platform.OS === "android" && !hasSearchQuery
        ? scrollAnchor.resolve(homeListItems)
        : undefined,
    );
  }
  const shelfAnchor = useThreadListShelfAnchor({
    listRef,
    listMounted,
    estimatedItemSize: ESTIMATED_THREAD_LIST_ROW_HEIGHT,
    nativeTopInset: Platform.OS === "ios" ? contentTopInset : 0,
    paddingBottom: listPaddingBottom,
    hasShelves: flatListItems !== threadListItems,
  });
  // Ctrl's project sections are not a flat insertion list, so they skip the anchor.
  const { bindContainer, maintainVisibleContentPosition: flatListAnchor } =
    useThreadListScrollAnchor(
      flatListItems,
      !sectionedByProject &&
        props.visible &&
        !hasSearchQuery &&
        (searchMode === undefined || searchMode === "resting") &&
        pendingOrder === null &&
        activeNewTask === null &&
        shelfPreferencesLoaded,
      props.selectedEnvironmentId,
      scopedProjectGroup?.key ?? null,
      () => listRef.current?.getState(),
    );
  // Section and group rows exist only in project sections, where the anchor is off.
  type FlatListItem = (typeof flatListItems)[number];
  const maintainVisibleContentPosition = {
    ...flatListAnchor,
    shouldRestorePosition: (item: ListItem, index: number, data: ReadonlyArray<ListItem>) =>
      !sectionedByProject &&
      flatListAnchor.shouldRestorePosition(
        item as FlatListItem,
        index,
        data as ReadonlyArray<FlatListItem>,
      ),
  };
  // Jumps follow the rows as shown, which in project sections is not the flat list's order.
  const shortcutItems = homeListItems.filter(isThreadListRowItem);
  const jumpHintByKey = useThreadJumpShortcuts(
    shortcutItems,
    props.visible && tabActive,
    selectThread,
    props.onSelectPendingTask,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the list's visible range after commit to enable swipe gestures on those rows
  useEffect(() => {
    if (swipeEnabled) activateVisibleRows(homeListItems);
  }, [activateVisibleRows, swipeEnabled, homeListItems]);

  const withArrangeHandle = (
    arrange: ArrangeStamp | undefined,
    key: string,
    label: string,
    row: ReactNode,
    interactive = false,
  ) => (
    <HomeArrangeRow
      itemKey={key}
      label={label}
      interactive={interactive}
      {...(arrange === undefined ? {} : { handlers: arrangeHandlers })}
      {...(arrange?.liftOffset === undefined ? {} : { liftOffset: arrange.liftOffset })}
    >
      {row}
    </HomeArrangeRow>
  );

  const renderItem = ({ item }: { readonly item: ListItem }) => {
    // Pending rows place their own hint, below the section divider they may start with.
    const jumpHint = item.type === "list-pending" ? undefined : jumpHintByKey?.get(item.key);
    // Always a fragment, so the hint coming and going never remounts the row under it.
    return (
      <>
        {renderRow(item)}
        {jumpHint ? <ThreadJumpHintBadge label={jumpHint} /> : null}
      </>
    );
  };
  const renderRow = (item: ListItem) => {
    if (item.type === "list-shelf-spacer") {
      return <ThreadListShelfSpacer store={shelfAnchor.store} />;
    }
    if (item.type === "home-section") {
      const divider = (
        <ThreadListSectionDivider
          label={item.label}
          tone={item.tone}
          pane={primaryColumn ? "sidebar" : "screen"}
        />
      );
      if (item.projectKey === undefined) return divider;
      const scope = projectScopeByKey.get(item.projectKey);
      return (
        <HomeProjectHeader
          projectKey={item.projectKey}
          label={item.label}
          project={scope?.representative ?? null}
          collapsed={item.collapsed === true}
          count={item.count ?? 0}
          pane={primaryColumn ? "sidebar" : "screen"}
          onToggle={toggleProject}
          onHeight={(height) => {
            projectHeaderHeight.value = height;
          }}
          {...(item.arrange ? { drag: projectDragHandlers } : {})}
          {...(item.arrange?.liftOffset === undefined
            ? {}
            : { liftOffset: item.arrange.liftOffset })}
        />
      );
    }
    if (item.type === "home-group") {
      const groupRow = (
        <HomeGroupRow
          groupKey={item.groupKey}
          title={item.title}
          icon={item.icon}
          threads={item.threads}
          workingCount={item.workingCount}
          expanded={item.expanded}
          showTrailingDivider={item.showTrailingDivider}
          pane={primaryColumn ? "sidebar" : "screen"}
          onToggle={toggleGroup}
          onArrange={enterArrangeMode}
        />
      );
      return withArrangeHandle(item.arrange, item.key, item.title, groupRow, true);
    }
    if (item.type === "list-pending") {
      const pendingScopeKey = scopedProjectKey(
        item.pendingTask.environmentId,
        item.pendingTask.projectId,
      );
      return (
        <ThreadListPendingRow
          pane={sidebarSurface ? "sidebar" : "screen"}
          pendingTask={item.pendingTask}
          rowLayout={rowLayout}
          selected={
            activeNewTask?.pendingKey === item.pendingTask.key ||
            (item.pendingTask.kind === "pending" &&
              scopedThreadKey(item.pendingTask.environmentId, item.pendingTask.message.threadId) ===
                selectedThreadKey)
          }
          project={projectByKey.get(pendingScopeKey) ?? null}
          projectDisplayName={projectDisplayNameByKey.get(pendingScopeKey) ?? null}
          projectIconFallbacks={projectIconFallbacksByKey.get(pendingScopeKey)}
          environmentLabel={
            environmentLabelsById.size > 1
              ? (environmentLabelsById.get(item.pendingTask.environmentId) ?? null)
              : null
          }
          environmentMachine={machineByEnvironmentId.get(item.pendingTask.environmentId)}
          showPendingDivider={item.showPendingDivider}
          jumpHint={jumpHintByKey?.get(item.key)}
          showTrailingDivider={item.showTrailingDivider}
          onSelectPendingTask={props.onSelectPendingTask}
          onDeletePendingTask={props.onDeletePendingTask}
          fullSwipeWidth={fullSwipeWidth}
          onSwipeableClose={handleSwipeableClose}
          onSwipeableWillOpen={handleSwipeableWillOpen}
          simultaneousSwipeGesture={homeScrollGesture}
          activationKey={item.key}
        />
      );
    }
    if (item.type === "list-group") {
      return (
        <ThreadListGroupHeader
          heading={item.heading}
          sharedWakeLabelText={item.sharedWakeLabelText}
          {...threadGroupHeadingPermissions({
            heading: item.heading,
            canOperate: (id) => rowPermissionsByEnvironmentId.get(id)?.canOperateThread === true,
            canTriage: (id) => {
              const permissions = rowPermissionsByEnvironmentId.get(id);
              return permissions?.canOperateThread === true || permissions?.triageOnly === true;
            },
            pinningEnvironmentIds,
            settlementEnvironmentIds,
            snoozeEnvironmentIds,
          })}
          snoozePresets={resolvedSnoozePresets.get(item.heading.environmentIds[0]!)}
          snoozePresetSettings={snoozePresetsByEnvironmentId.get(item.heading.environmentIds[0]!)}
          actions={props.bulkActions}
          newThreadDestinations={groupDestinationsOf(item.heading.group.id)}
          onNewThreadInGroup={props.onNewThreadInGroup}
          onToggle={toggleThreadGroup}
          pane={sidebarSurface ? "sidebar" : "screen"}
        />
      );
    }
    if (item.type === "list-project-folder" || item.type === "list-project-folder-more") {
      return renderThreadListProjectFolderRow({
        item,
        scopeByKey: folderScopeByKey,
        resolveNewThreadProject: (scope) =>
          resolveNewThreadProject(
            scope,
            (id) => rowPermissionsByEnvironmentId.get(id)?.canOperateThread ?? false,
          ),
        onNewThreadInProject,
        onToggle: toggleProjectFolder,
        onToggleShowAll: toggleProjectFolderShowAll,
        pane: sidebarSurface ? "sidebar" : "screen",
      });
    }
    if (item.type === "list-working-shelf") {
      return (
        <ThreadListWorkingShelfHeader
          count={item.count}
          disabled={item.disabled}
          expanded={item.expanded}
          onToggle={toggleWorkingShelf}
          pane={sidebarSurface ? "sidebar" : "screen"}
        />
      );
    }
    if (item.type === "list-snoozed-shelf") {
      return (
        <ThreadListSnoozedShelfHeader
          count={item.count}
          disabled={item.disabled}
          expanded={item.expanded}
          onToggle={toggleSnoozedShelf}
          pane={sidebarSurface ? "sidebar" : "screen"}
        />
      );
    }
    if (item.type === "list-settled-shelf") {
      return (
        <ThreadListSettledShelfHeader
          count={item.count}
          disabled={item.disabled}
          expanded={item.expanded}
          onToggle={toggleSettledShelf}
          pane={sidebarSurface ? "sidebar" : "screen"}
        />
      );
    }
    const thread = item.item.thread;
    const threadKey = scopedThreadKey(thread.environmentId, thread.id);
    const searchMatchKey = threadSearchMatchKey({
      environmentId: thread.environmentId,
      threadId: thread.id,
    });
    // Only rows listed for their messages show one and open at it.
    const searchMatch = contentOnlyThreadKeys.has(searchMatchKey)
      ? threadSearchMatchByKey.get(searchMatchKey)
      : undefined;
    const rowPermissions =
      rowPermissionsByEnvironmentId.get(thread.environmentId) ?? DEFAULT_THREAD_ROW_PERMISSIONS;
    const row = (
      <ThreadListRow
        threadSwipes={threadSwipes}
        rowLayout={rowLayout}
        pane={sidebarSurface ? "sidebar" : "screen"}
        selected={threadKey === selectedThreadKey}
        selectionMode={selectionMode}
        multiSelected={selectedThreadKeys.has(threadKey)}
        onStartMultiSelect={startSelection}
        onToggleMultiSelect={toggleSelection}
        fullSwipeWidth={fullSwipeWidth}
        onNewThreadOnBranch={props.onNewThreadOnBranch}
        thread={thread}
        variant={item.item.variant}
        outline={item.item.outline}
        groupEnd={item.item.groupEnd}
        groupActive={item.item.groupActive}
        canGroupThreads={rowPermissions.canGroupThreads}
        threadGroups={listedThreadGroups}
        hasQueuedMessages={item.hasQueuedMessages}
        snoozed={item.item.snoozed}
        pinned={item.item.pinned}
        wokeAt={item.item.wokeAt}
        snoozePresetMinute={snoozePresetMinute}
        resolvedSnoozePresets={resolvedSnoozePresets.get(thread.environmentId)}
        snoozeWakeLabelText={item.snoozeWakeLabelText}
        timeLabel={item.timeLabel}
        showTrailingDivider={item.showTrailingDivider}
        project={projectByKey.get(scopedProjectKey(thread.environmentId, thread.projectId)) ?? null}
        hideProject={"underProject" in item}
        projectDisplayName={
          projectDisplayNameByKey.get(scopedProjectKey(thread.environmentId, thread.projectId)) ??
          null
        }
        projectIconFallbacks={projectIconFallbacksByKey.get(
          scopedProjectKey(thread.environmentId, thread.projectId),
        )}
        providerInstance={resolveProviderInstance(thread)}
        providers={providersByEnvironmentId.get(thread.environmentId)}
        environmentLabel={
          environmentLabelsById.size > 1
            ? (environmentLabelsById.get(thread.environmentId) ?? null)
            : null
        }
        environmentMachine={machineByEnvironmentId.get(thread.environmentId)}
        searchMatch={searchMatch}
        // Only rows that show the query get it, so a new one does not render the others.
        searchQuery={searchMatch ? threadSearch.query : ""}
        onSelectThread={selectThread}
        onOpenThreadPullRequests={handleOpenThreadPullRequests}
        onDeleteThread={handleDeleteThread}
        onArchiveThread={props.onArchiveThread}
        onRenameThread={handleRenameThread}
        onRegenerateThreadTitle={handleRegenerateThreadTitle}
        titleRegenerationSupported={titleRegenerationEnvironmentIds.has(thread.environmentId)}
        canOperateThread={rowPermissions.canOperateThread}
        triageOnly={rowPermissions.triageOnly}
        canShareWithGuest={rowPermissions.canShareWithGuest}
        canMoveThreads={rowPermissions.canMoveThreads}
        settlementSupported={settlementEnvironmentIds.has(thread.environmentId)}
        onSettleThread={handleSettleThread}
        snoozeSupported={snoozeEnvironmentIds.has(thread.environmentId)}
        snoozePresets={snoozePresetsByEnvironmentId.get(thread.environmentId)}
        pinningSupported={pinningEnvironmentIds.has(thread.environmentId)}
        autoSettleOptOutSupported={autoSettleOptOutEnvironmentIds.has(thread.environmentId)}
        reorderSupported={item.reorderSupported}
        canMoveUp={item.canMoveUp}
        canMoveDown={item.canMoveDown}
        onSnoozeThread={handleSnoozeThread}
        onUnsnoozeThread={handleUnsnoozeThread}
        onUnsettleThread={handleUnsettleThread}
        onPinThread={handlePinThread}
        onUnpinThread={handleUnpinThread}
        onSetThreadAutoSettle={handleSetThreadAutoSettle}
        onMoveThread={handleMoveThread}
        onSwipeableClose={handleSwipeableClose}
        onSwipeableWillOpen={handleSwipeableWillOpen}
        simultaneousSwipeGesture={homeScrollGesture}
        activationKey={item.key}
      />
    );
    const handled = withArrangeHandle(item.arrange, item.key, thread.title, row);
    // Chats of an expanded group sit under its row, one step in.
    return "groupMember" in item ? <View className="pl-4">{handled}</View> : handled;
  };
  const keyExtractor = (item: ListItem) => item.key;
  const homeItemsAreEqual = (previous: ListItem, item: ListItem) => {
    if (previous.type === "list-shelf-spacer" || item.type === "list-shelf-spacer") {
      return previous.type === item.type;
    }
    const before = previous.arrange ?? NO_ARRANGE;
    const after = item.arrange ?? NO_ARRANGE;
    return (
      before.handle === after.handle &&
      before.liftOffset === after.liftOffset &&
      homeListItemsAreEqual(previous, item, threadListRowsAreEqual)
    );
  };

  // extraData changes invalidate every visible row; keep reorder support on items and the snooze minute in rows to limit updates.
  const extraData = {
    jumpHintByKey,
    listedThreadGroups,
    snoozeMenuLocale,
    activeNewTask,
    projectByKey,
    projectIconFallbacksByKey,
    projectDisplayNameByKey,
    providersByEnvironmentId,
    machineByEnvironmentId,
    settlementEnvironmentIds,
    snoozeEnvironmentIds,
    pinningEnvironmentIds,
    autoSettleOptOutEnvironmentIds,
    titleRegenerationEnvironmentIds,
    snoozePresetsByEnvironmentId,
    rowPermissionsByEnvironmentId,
    environmentLabelsById,
    searchQuery: props.searchQuery,
    selectedThreadKey,
    selectionMode,
    selectedThreadKeys,
    preferredFolderProjectKey,
    folderScopeByKey,
    threadSearchMatchByKey,
    rowLayout,
    threadSwipes,
  };

  // A hidden list gets no layout, so it never reports its rows as laid out.
  const hasRowsToLayOut = props.visible && hasAnyThreads && homeListItems.length > 0;
  // Until the sidebar column measures itself, Home lays out with the screen's insets (the unfolded
  // Duo's bar edge), then jumps. The column reports presented only after that, so check the tab.
  const awaitsColumnInsets =
    sidebarSurface && tabActive && usesNativeWorkspaceColumns && columnMetrics === null;
  const holdsLaunchSplash = hasRowsToLayOut || awaitsColumnInsets;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the native launch splash, which is outside React, until the rows are gone or this list unmounts; a layout effect runs before the splash hides in this commit
  useLayoutEffect(() => {
    return holdsLaunchSplash ? holdLaunchSplashForHomeRows() : undefined;
  }, [holdsLaunchSplash]);
  const selectedEnvironmentLabel =
    props.selectedEnvironmentId === null
      ? null
      : (environmentLabelsById.get(props.selectedEnvironmentId) ?? "this environment");
  const discovering = useAtomValue(
    relayEnvironmentDiscovery.stateValueAtom,
    (state) => !props.catalogState.hasConnections && state.refreshing,
  );
  const emptyState = deriveHomeEmptyState(
    discovering ? { ...props.catalogState, isLoadingConnections: true } : props.catalogState,
    props.projects.length,
    m,
  );
  const bottomNotice = (
    <ThreadUndoNotice
      visible={props.visible}
      onOpenThread={props.onOpenThread}
      onClearanceChange={setNoticeClearance}
      selectionBar={selectionBar}
    />
  );

  const recentSearchesOverlay = (
    <RecentSearchList
      active={Boolean(props.searchActive) && !hasSearchQuery}
      onSelect={props.onSearchQueryChange}
      surface={sidebarSurface ? "drawer" : "screen"}
      contentInsetAdjustmentBehavior="never"
      contentInset={Platform.OS === "ios" ? { top: contentTopInset } : undefined}
      contentContainerStyle={{
        paddingTop: 8,
        paddingBottom: listPaddingBottom,
        paddingLeft: contentSideInsets?.left ?? 0,
        paddingRight: contentSideInsets?.right ?? 0,
      }}
    />
  );

  if (!hasAnyThreads) {
    return (
      <View className={containerClassName}>
        <ScreenContent surface={sidebarSurface ? "drawer" : "screen"}>
          <View className="flex-1">
            <View
              className={cn(
                "flex-1 items-center justify-center px-8",
                Platform.OS !== "android" && contentBackground,
              )}
              style={{
                paddingBottom:
                  Platform.OS === "ios" ? iosBottomClearance : Math.max(insets.bottom, 24),
                paddingTop: emptyTopInset,
                paddingLeft: 32 + (contentSideInsets?.left ?? 0),
                paddingRight: 32 + (contentSideInsets?.right ?? 0),
              }}
            >
              <View className="w-full max-w-[430px]">
                <EmptyState
                  title={emptyState.title}
                  detail={emptyState.detail}
                  actionLabel={emptyState.showsAddEnvironment ? gt`Add environment` : undefined}
                  onAction={emptyState.showsAddEnvironment ? props.onAddConnection : undefined}
                  action={
                    Platform.OS === "android" && emptyState.showsAddEnvironment ? (
                      <FloatingActionButton
                        label={gt`Add environment`}
                        icon="plus"
                        variant="extended"
                        tone="primary"
                        onPress={props.onAddConnection}
                      />
                    ) : undefined
                  }
                  variant="plain"
                />
                {emptyState.loading ? (
                  <View className="mt-4 items-center">
                    <AppActivityIndicator colorClassName="accent-icon-muted" />
                  </View>
                ) : null}
              </View>
            </View>
            {recentSearchesOverlay}
          </View>
        </ScreenContent>
        {bottomNotice}
      </View>
    );
  }

  const topSpacer = Platform.OS === "ios" ? undefined : <HomeTopContentSpacer />;

  const editButton = sectionedByProject ? (
    <ListFilterChip
      label={arrangeMode ? gt`Done` : gt({ context: "verb, starts arranging the list" })`Edit`}
      accessibilityLabel={
        arrangeMode ? gt`Done arranging` : gt`Arrange projects, groups and threads`
      }
      active={arrangeMode}
      onPress={arrangeMode ? exitArrangeMode : enterArrangeMode}
    />
  ) : null;
  // Shift sits above everything while the list is unfiltered, like the desktop sidebar.
  const shiftMachines =
    hasSearchQuery || scopedProjectGroup !== null
      ? []
      : props.environments.filter(
          (environment) =>
            environment.connectionState === "connected" &&
            (props.selectedEnvironmentId === null ||
              environment.environmentId === props.selectedEnvironmentId),
        );
  const listHeader = (
    <>
      {topSpacer}
      <ShiftRows machines={shiftMachines} onOpen={props.onOpenShift} />
      {Platform.OS === "ios" && workspace ? (
        <ThreadListFilters
          gutter={sidebarSurface ? 8 : 0}
          environments={props.environments}
          projects={chipProjects}
          selectedEnvironmentId={props.selectedEnvironmentId}
          selectedProjectKey={props.selectedProjectKey}
          onEnvironmentChange={props.onEnvironmentChange}
          onProjectChange={props.onProjectChange}
          indicatorByProjectKey={projectIndicators}
          trailing={editButton}
          selectionActive={selectionMode}
          onToggleSelectionMode={
            visibleThreads.length > 0 || selectionMode
              ? () => (selectionMode ? cancelSelection() : startSelection())
              : undefined
          }
        />
      ) : (
        <ProjectFilterChips
          projects={chipProjects}
          selectedProjectKey={props.selectedProjectKey}
          onProjectChange={props.onProjectChange}
          indicatorByProjectKey={projectIndicators}
          trailing={editButton}
        />
      )}
    </>
  );

  const listEmpty =
    hasSearchQuery && threadSearch.isPending ? (
      <EmptyState
        title={gt`Searching thread messages…`}
        detail={gt`Looking for "${{ query: props.searchQuery }}" in messages.`}
        variant={Platform.OS === "android" ? "plain" : undefined}
      />
    ) : hasSearchQuery && threadSearch.failed ? (
      <EmptyState
        title={gt`Search failed`}
        detail={gt`Couldn't search messages for "${{ query: props.searchQuery }}". Change the search to try again.`}
        variant={Platform.OS === "android" ? "plain" : undefined}
      />
    ) : hasSearchQuery ? (
      <EmptyState
        title={gt`No results`}
        detail={gt`No threads matching "${{ query: props.searchQuery }}".`}
        variant={Platform.OS === "android" ? "plain" : undefined}
      />
    ) : scopedProjectGroup !== null ? (
      <EmptyState
        title={gt`No threads in ${{ name: scopedProjectGroup.title }}`}
        detail={gt`Choose another project or create a new task.`}
        variant={Platform.OS === "android" ? "plain" : undefined}
      />
    ) : selectedEnvironmentLabel ? (
      <EmptyState
        title={gt`No threads in ${{ name: selectedEnvironmentLabel }}`}
        detail={gt`Choose another environment or create a new task.`}
        variant={Platform.OS === "android" ? "plain" : undefined}
      />
    ) : (
      <EmptyState
        title={gt`No threads yet`}
        detail={gt`Create a task to start a new coding session.`}
        variant={Platform.OS === "android" ? "plain" : undefined}
      />
    );

  if (Platform.OS === "android" && homeListItems.length === 0) {
    return (
      <View className={containerClassName}>
        <ScreenContent surface="screen">
          <View className="flex-1">
            <View
              className="flex-1 items-center justify-center px-4"
              style={{ paddingBottom: insets.bottom }}
            >
              {listEmpty}
            </View>
            {recentSearchesOverlay}
          </View>
        </ScreenContent>
        {bottomNotice}
      </View>
    );
  }

  return (
    <View className={containerClassName}>
      <ScreenContent surface="screen">
        <View
          ref={bindContainer}
          className={cn("flex-1", Platform.OS !== "android" && contentBackground)}
        >
          <SwipeableScrollGateProvider enabled={swipeEnabled} activation={swipeRowActivation}>
            <GestureDetector gesture={homeScrollGesture}>
              <AnimatedLegendList
                itemLayoutAnimation={THREAD_LIST_ROW_LAYOUT}
                ref={listRef}
                onLayout={shelfAnchor.sync}
                onLoad={() => {
                  settleLaunchSplashHomeRows();
                  shelfAnchor.sync();
                  activateVisibleRows(homeListItems);
                }}
                onTouchStart={(event) => {
                  threadSearch.holdOrder?.();
                  trackListTouches(event, true);
                }}
                onTouchEnd={(event) => trackListTouches(event, false)}
                onTouchCancel={(event) => trackListTouches(event, false)}
                renderScrollComponent={Platform.OS === "ios" ? renderHomeScrollView : undefined}
                scrollEnabled={projectDrag === null && rowDrag === null}
                data={homeListItems}
                renderItem={renderItem}
                keyExtractor={keyExtractor}
                getItemType={(item) =>
                  "groupMember" in item
                    ? "list-thread-member"
                    : item.type === "list-thread"
                      ? `list-thread:${item.item.variant}`
                      : item.type
                }
                itemsAreEqual={homeItemsAreEqual}
                estimatedItemSize={ESTIMATED_THREAD_LIST_ROW_HEIGHT}
                drawDistance={THREAD_LIST_DRAW_DISTANCE}
                maintainVisibleContentPosition={maintainVisibleContentPosition}
                // LegendList keys its cells by item when this is off, so toggling it
                // with Edit mode remounted every rendered row.
                recycleItems
                extraData={extraData}
                ListHeaderComponent={listHeader}
                // Lifted above the rows so an iOS filter menu's dismissal morph is not covered.
                ListHeaderComponentStyle={{ zIndex: 1 }}
                ListFooterComponent={
                  settledShelfExpanded && threadListLayout.hiddenSettledCount > 0 ? (
                    <ThreadListShowMoreRow
                      pane={sidebarSurface ? "sidebar" : "screen"}
                      hiddenCount={threadListLayout.hiddenSettledCount}
                      {...(olderSettledShelf.loading
                        ? { state: "loading" as const }
                        : olderSettledFailed
                          ? { state: "failed" as const }
                          : {})}
                      onPress={() =>
                        showMoreOlderSettled(olderSettledShelf, olderSettledFailed, showMoreSettled)
                      }
                    />
                  ) : null
                }
                // Rows inset their own content, so the card needs the same inset to clear the edges.
                ListEmptyComponent={
                  <View className={sidebarSurface ? "px-3" : "px-5"}>{listEmpty}</View>
                }
                style={{ flex: 1 }}
                automaticallyAdjustsScrollIndicatorInsets={Platform.OS === "ios"}
                contentInsetAdjustmentBehavior="never"
                contentInset={Platform.OS === "ios" ? { top: contentTopInset } : undefined}
                initialScrollIndex={remountScrollIndex}
                initialScrollOffset={
                  remountScrollIndex === undefined && initialScrollOffset > 0
                    ? initialScrollOffset - contentTopInset
                    : undefined
                }
                showsVerticalScrollIndicator={false}
                keyboardDismissMode="on-drag"
                keyboardShouldPersistTaps="handled"
                {...scrollGateHandlers}
                scrollEventThrottle={16}
                contentContainerStyle={{
                  paddingLeft:
                    (contentSideInsets?.left ?? 0) + (sidebarSurface ? 8 : 0) + androidListGutter,
                  paddingRight:
                    (contentSideInsets?.right ?? 0) + (sidebarSurface ? 8 : 0) + androidListGutter,
                  paddingBottom: listPaddingBottom,
                }}
              />
            </GestureDetector>
          </SwipeableScrollGateProvider>
          {recentSearchesOverlay}
        </View>
      </ScreenContent>
      {bottomNotice}
    </View>
  );
}
