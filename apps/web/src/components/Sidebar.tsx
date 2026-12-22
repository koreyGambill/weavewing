import { openThreadHandoff, readCanHandoffThread } from "../state/peerLinks";
import { openChangeThreadFolder } from "./chat/changeThreadFolderDialogState";
import { nextThreadGlyphSeed } from "@weave/client-runtime/thread-glyphs";
import { resolveEnvironmentAccent } from "@weave/client-runtime/environment-accents";
import { attachSidebarTree } from "../lib/sidebarTree";
import {
  type EnvironmentId,
  type Group,
  type GroupProjection,
  type ScopedProjectRef,
} from "@weave/contracts";
import type { SidebarOrder } from "@weave/contracts/settings";
import type { EnvironmentServerConfig } from "@weave/client-runtime/connection";
import {
  dropThreadContext,
  endThreadContextDrag,
  moveThreadContextDrag as moveThreadContextDragGhost,
} from "./chat/threadContextDrag";
import { discardComposerDraft } from "../lib/discardComposerDraft";
import {
  sectionSidebarThreadLabels,
  sidebarThreadLabels,
} from "@weave/client-runtime/state/sidebar-grouping";
import { ThreadLabelDot } from "./sidebar/threadLabelAccent";
import { ThreadLabelsDialog } from "./sidebar/ThreadLabelsDialog";
import { requestCustomSnooze } from "./CustomSnoozeDialog";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import {
  DndContext,
  useSensor,
  useSensors,
  type AutoScrollOptions,
  type CollisionDetection,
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
} from "@weave/client-runtime/state/thread-settled";
import { asLaunchingThread } from "@weave/client-runtime/state/thread-inbox";
import {
  sortActiveThreadsByEntry,
  sortSettledThreads,
} from "@weave/client-runtime/state/thread-sort";
import {
  nextShownOrder,
  threadSearchMatchKey,
  threadSearchSubject,
  type ShownOrder,
} from "@weave/client-runtime/state/thread-search";
import { foldSearchQuery, rankMessageMatches } from "@weave/shared/paletteSearch";
import { findForMessageMatch, openThreadFindOnQuery } from "./chat/threadFindStore";
import {
  threadRuntimeCanArchive,
  type EnvironmentThreadShell,
} from "@weave/client-runtime/state/models";
import {
  parseScopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@weave/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  ProjectId,
  type ScopedThreadRef,
  type ThreadId,
} from "@weave/contracts";
import {
  resolveListedAncestorThreadRef,
  type OlderSettledScope,
} from "@weave/client-runtime/state/threads";

import {
  CheckIcon,
  ChevronDownIcon,
  FolderIcon,
  EyeIcon,
  ListFilterIcon,
  PlusIcon,
  SettingsIcon,
  SlidersHorizontalIcon,
  TargetIcon,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { type AnyRouter, useRouter } from "@tanstack/react-router";

import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@weave/client-runtime/state/runtime";
import {
  resolveShortcutCommand,
  shortcutLabelForCommand,
  threadJumpCommandForIndex,
  threadJumpIndexFromCommand,
  threadTraversalDirectionFromCommand,
} from "../keybindings";
import { isModelPickerOpen } from "../modelPickerVisibility";
import { isMacPlatform } from "~/lib/utils";
import { readLocalApi } from "../localApi";
import { configuredHostedAppUrl } from "../hostedPairing";
import { useSidebarPendingFileDropStore } from "../sidebarPendingFileDropStore";
import {
  pickableProjectGroups,
  selectProjectGroupingSettings,
} from "@weave/client-runtime/state/project-grouping";
import {
  applyProjectGroupPresentation,
  buildSidebarProjectPresentationByRef,
  projectGroupsSpanEnvironments,
  resolveSidebarProjectScopeKeys,
  getSidebarProjectSettingsKey,
  type SidebarProjectSnapshot,
} from "../sidebarProjectGrouping";
import { resolveProjectExpanded, useUiStateStore } from "../uiStateStore";
import { PROJECT_FOLDER_DRAG_TYPE } from "./sidebar/sidebarFolderDrag";
import {
  getThreadKeysToDeselectAfterDelete,
  useThreadSelectionStore,
} from "../threadSelectionStore";
import { useAcknowledgeThreadWoke, useThreadActions } from "../hooks/useThreadActions";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useOrderWhileOpen } from "../hooks/useOrderWhileOpen";
import { useProjectPin } from "../hooks/useProjectGroupUpdate";
import { useSidebarProjectGroups } from "../hooks/useSidebarProjectGroups";
import { isCommandPaletteOpen, openCommandPalette } from "../commandPaletteBus";
import { registerSettleAndAdvance } from "../settleAndAdvance";
import { resolveThreadActionProjectRef, startNewThreadFromContext } from "../lib/chatThreadActions";
import { useClientSettings } from "../hooks/useSettings";
import { waitingCardsEnvironmentIdsAtom } from "../state/threadQuestions";
import { WaitingOnYouRow } from "./waiting/threadList/WaitingOnYouRow";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { initiativesByThread } from "@weave/client-runtime/goals";
import { GroupNameDialog, type GroupCreationTarget } from "./sidebar/GroupNameDialog";
import {
  isSidebarGroupSection,
  isSidebarGroupVisible,
  useServerThreadGroups,
} from "./sidebar/useServerThreadGroups";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useSidebarGrouping } from "../hooks/useSidebarGrouping";
import {
  DENSE_PROJECT_ICONS_KEY,
  SIDEBAR_ORDERS,
  SIDEBAR_VIEWS,
  THREAD_NUMBERS_KEY,
  useSidebarView,
} from "../hooks/useSidebarView";
import {
  layoutSidebarArcs,
  moveSidebarEntry,
  type SidebarArc,
  type SidebarArcLayout,
} from "./sidebar/sidebarArcs.logic";
import {
  SidebarArcHeading,
  type SidebarArcLinkGroup,
  SidebarArcLinks,
  SidebarAreaHeading,
  SidebarHiddenNeeds,
  type SidebarTrail,
} from "./sidebar/SidebarArcs";
import { SidebarCustomize } from "./sidebar/SidebarCustomize";
import { useQuietRowOptions } from "../hooks/useQuietRowOptions";
import { openInitiative } from "./initiative/openInitiative";
import { openThreadQuestions } from "./questions/openThreadQuestions";
import { useNowMinute } from "../hooks/useNowMinute";
import {
  useEnvironmentIdentities,
  useConnectedEnvironmentIds,
  useEnvironmentMachines,
  usePrimaryEnvironmentId,
} from "../state/environments";
import { readCanSettleDelegates, useSettleFinishedDelegates } from "../state/delegateSettlement";
import { projectSettleTargets } from "../state/delegateSettlement.logic";
import { canHaveDelegates } from "@weave/client-runtime/state/thread-settled";
import {
  readThreadShell,
  readThreadShells,
  useAllEnvironmentProjectSnapshotsReady,
  useDelegatedUnderParent,
  useProjects,
  useServerConfigs,
  useQuietThreadShells,
} from "../state/entities";
import { environmentPresentations } from "../state/presentation";
import { primaryServerKeybindingsAtom } from "../state/server";
import { environmentProjects } from "../state/projects";
import { threadEnvironment } from "../state/threads";
import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "../state/olderSettledShelf";
import { useThreadSearch } from "../state/queries";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { readEnvironmentScope, useEnvironmentScope } from "../state/session";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  buildThreadRouteParams,
  resolveActiveThreadRouteRef,
  resolveThreadRouteTarget,
} from "../threadRoutes";
import type { SidebarThreadSummary } from "../types";
import {
  deriveEnvironmentHomeDirectory,
  isScratchProject,
} from "@weave/client-runtime/state/projects";
import { cn, randomUUID } from "~/lib/utils";
import { ProjectEnvironmentBadge } from "./ProjectEnvironmentBadge";
import { SidebarFilterPills } from "./sidebar/SidebarFilterPills";
import { ProjectRowActions } from "./ProjectComboboxRow";
import {
  buildDraftActionMenuItems,
  buildThreadActionMenuItems,
  threadActionRequiresOperate,
} from "./threadActionMenu.logic";
import { canOpenThreadInWorkmap, openThreadInWorkmap } from "../views/workmap/openInWorkmap";
import {
  applySidebarThreadDrop,
  isSidebarAutomationThreadShown,
  isSidebarRemoteSubagentThreadShown,
  isSidebarV2VisibleThread,
  SidebarAutomationThreadFilter,
  SidebarRemoteSubagentFilter,
  groupSidebarThreadsByProject,
  moveSidebarFolders,
  groupSidebarThreadFamilies,
  sidebarFolderExpansionKeys,
  buildBulkTitleRegenerationContextMenuItem,
  buildBulkUnpinContextMenuItem,
  deleteSelectedThreadEntries,
  filterSidebarProjectScopeItems,
  firstValidTimestampMs,
  isSidebarNestedLinkClick,
  isTrailingDoubleClick,
  orderItemsByPreferredIds,
  planSidebarThreadDrop,
  reduceSidebarProjectScopeMenuState,
  resolveAdjacentThreadId,
  resolveSidebarSweepKeys,
  resolveSidebarDropTarget,
  resolveSidebarDropVerb,
  resolveSidebarThreadSection,
  resolveSidebarReorderableThreadKeys,
  searchSidebarThreads,
  shouldNavigateAfterThreadPark,
  sidebarListItemId,
  sidebarMarkerId,
  sidebarThreadKeyAtY,
  sortPinnedThreadsForSidebar,
  sortWorkingThreadsBySend,
  useSnoozeWakeClock,
  threadShortcutContext,
  useThreadJumpHintsVisible,
  type SidebarListItem,
  type SidebarSection,
} from "./Sidebar.logic";
import {
  createSidebarCollisionDetection,
  createSidebarSortingStrategy,
  restrictBelowSidebarLabel,
} from "./Sidebar.drag";
import { SidebarPointerSensor } from "./Sidebar.pointer";
import { createSidebarListMotion } from "./Sidebar.motion";
import { createSidebarShiftGuard } from "./Sidebar.shiftGuard";
import {
  pickSnoozePreset,
  resolveSnoozePresets,
  snoozeWakeLabel,
  type SnoozePreset,
} from "./Sidebar.snooze";
import { ProjectFavicon } from "./ProjectFavicon";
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
import { threadChipCopyTarget } from "@weave/client-runtime/thread-reference";
import { Button } from "./ui/button";
import { isProjectPinShortcut, ProjectPinButton } from "./ProjectPinButton";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxSearchInput,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxTrigger,
  useComboboxFilter,
} from "./ui/combobox";
import { SidebarContent, SidebarGroup, useSidebar } from "./ui/sidebar";
import { SidebarHeaderIconButton, SidebarThreadHeader } from "./sidebar/SidebarThreadHeader";
import { readScratchProjectActions, useDefaultPlace } from "../hooks/useScratchProject";
import { useCatalogEnvironmentIds, useEnvironments } from "../state/environments";
import { settingsScopeEnvironmentLabel } from "./settings/settingsScopeAxis";
import { isEnvironmentOnThisComputer } from "../connection/desktopLocal";
import { EnvironmentAccentDot } from "./EnvironmentAccent";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";
import {
  SidebarComputerLocalityIcon,
  sidebarComputerLocalityLabel,
} from "./sidebar/SidebarComputerLocalityIcon";
import { CheckboxMark } from "./ui/checkbox";
import {
  groupSidebarComputers,
  isSidebarComputerThreadShown,
  pruneSidebarComputerScope,
  resolveSidebarComputerScope,
  toggleSidebarComputerScope,
} from "./sidebar/sidebarComputerFilter.logic";
import { TooltipProvider } from "./ui/tooltip";
import { Toggle, ToggleGroup } from "./ui/toggle-group";
import {
  composerDraftHasUserContent,
  DraftId,
  useComposerDraftStore,
  usePromotingDraftThreadKeys,
} from "../composerDraftStore";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import {
  SidebarSearchResultRow,
  SortableThreadRow,
  type SidebarProviderEntry,
  type SidebarSweepAction,
} from "./sidebar/SidebarThreadRow";
import { SidebarDraftBlock } from "./sidebar/SidebarDraftBlock";
import { isSidebarDraftInScope } from "./sidebar/SidebarDraftBlock.logic";
import {
  createSidebarGroupDropStore,
  SidebarGroupDropIndicator,
  SidebarThreadGroupEnd,
  SidebarThreadGroupHeader,
  sidebarThreadGroupRowId,
  type SidebarGroupGeometry,
  type SidebarShelfDrop,
} from "./sidebar/SidebarThreadGroupHeader";
import {
  addSidebarThreadGroup,
  arrangeSidebarThreadGroups,
  deleteSidebarThreadGroup,
  EMPTY_SIDEBAR_THREAD_GROUPS,
  isUnnamedSidebarThreadGroup,
  NEW_SIDEBAR_THREAD_GROUP_NAME,
  moveSidebarThreadGroup,
  canMoveSidebarThreadGroup,
  DEFAULT_UNGROUPED_NAME,
  hasSidebarManualThreadOrder,
  placeSidebarFolderThreads,
  placeSidebarThreads,
  sidebarThreadGroupsForOrder,
  renameSidebarThreadGroup,
  setSidebarUngroupedHeader,
  sidebarGroupHoldsThread,
  resolveSidebarFolderDrop,
  resolveSidebarGroupDrop,
  resolveSidebarGroupHit,
  resolveSidebarShelfHit,
  SidebarThreadGroups,
  stepSidebarFolderThread,
  stepSidebarThread,
  toggleSidebarThreadGroup,
  type SidebarGroupHitRow,
  type SidebarThreadGroupArrangement,
} from "./sidebar/sidebarThreadGroups.logic";
import {
  SIDEBAR_GROUP_BY_LABEL,
  SIDEBAR_THREAD_ORDER_LABEL,
  SidebarThreadOrder,
  sectionSidebarFamilies,
} from "./sidebar/sidebarGroupBy.logic";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from "./ui/menu";
import { getTriggerDisplayModelName } from "./chat/providerIconUtils";
import {
  SidebarProjectFolderHeader,
  sidebarFolderRowId,
} from "./sidebar/SidebarProjectFolderHeader";
import {
  SidebarDragBoundary,
  SidebarSectionHeader,
  SidebarSectionPlaceholder,
} from "./sidebar/SidebarListMarkers";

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
const sidebarProviderEntriesAtom = Atom.make((get) => {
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

const EMPTY_PROVIDER_ENTRIES: ReadonlyMap<string, SidebarProviderEntry> = new Map();
const EMPTY_THREADS: readonly EnvironmentThreadShell[] = [];

const SETTLED_TAIL_INITIAL_COUNT = 10;
const SETTLED_TAIL_PAGE_COUNT = 25;
const SETTLED_SHELF_EXPANDED_KEY = "weave:sidebar:settled-expanded";
const SNOOZED_SHELF_EXPANDED_KEY = "weave:sidebar:snoozed-expanded";
// Entries are `${groupBy}:${section key}`, so each grouping remembers its own closed sections.
const GROUP_BY_COLLAPSED_KEY = "weave:sidebar:group-by-collapsed";
const THREAD_ORDER_KEY = "weave:sidebar:thread-order";
const isSidebarThreadOrder = Schema.is(SidebarThreadOrder);
const CollapsedGroupBySections = Schema.Array(Schema.String);
// Group ids are UUIDs, so this never names a real group.
const UNGROUPED_RENAME_ID = "ungrouped";
const LABEL_FILTER_KEY = "weave:sidebar:label-filter";
const INITIATIVE_FILTER_KEY = "weave:sidebar:initiative-filter";
const SidebarLabelFilter = Schema.NullOr(Schema.String);
const AUTOMATION_THREAD_FILTER_KEY = "weave:sidebar:automation-threads";
const AUTOMATION_FILTER_SUFFIX: Record<SidebarAutomationThreadFilter, string> = {
  show: "",
  hide: " (automation threads hidden)",
  only: " (automation threads only)",
};
const REMOTE_SUBAGENT_FILTER_KEY = "weave:sidebar:remote-subagents";
const REMOTE_SUBAGENT_FILTER_SUFFIX: Record<SidebarRemoteSubagentFilter, string> = {
  hide: "",
  show: " (remote subagents shown)",
  only: " (remote subagents only)",
};
const EMPTY_DELEGATED_UNDER_PARENT: ReadonlySet<string> = new Set();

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

interface SidebarThreadPartitionInput {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  /** Tasks linked environments run for a listed thread; they show under it. */
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly serverConfigs: ReadonlyMap<EnvironmentId, EnvironmentServerConfig>;
  readonly connectedEnvironmentIds: readonly EnvironmentId[];
  readonly optimisticDrop: SidebarOptimisticDrop | null;
  // Snooze wakes need a second-precise tick as well as the minute clock.
  readonly clockKey: string;
  readonly automationFilter: SidebarAutomationThreadFilter;
  readonly remoteSubagentFilter: SidebarRemoteSubagentFilter;
  readonly labelFilter: string | null;
  /** The threads of the initiative chosen in the filter, or null for every thread. */
  readonly initiativeThreadKeys: ReadonlySet<string> | null;
  readonly routeRowThreadKey: string | null;
  /** The servers chosen in the filter, or null for every server. */
  readonly environmentScope: ReadonlySet<string> | null;
  readonly threadOrder: SidebarThreadOrder;
}

const ARC_ORDER_KEY = "weave:sidebar:arc-order";
const ARC_COLLAPSED_KEY = "weave:sidebar:arcs-collapsed";
const ARC_CHOICES_KEY = "weave:sidebar:arc-choices";
const ArcChoices = Schema.Record(Schema.String, Schema.String);
const NO_ARC_CHOICES: Readonly<Record<string, string>> = {};
const ARC_DRAG_TYPE = "application/x-weave-sidebar-arc";
const ARC_HOLD_IDLE_MS = 4_000;
const ARC_FOCUS_DELAY_MS = 200;
const ROW_MARK_MS = 1_800;
// Pinned is empty until something is in it, so half of the first row takes the drop too.
const ARC_PIN_REACH_PX = 14;
const LOOSE_THREADS_ID = "loose";
// Prefixed, so a drag never takes the arc for a group whose stored members it should change.
const arcDropId = (arcId: string) => `arc:${arcId}`;
const NO_GROUP_ARRANGEMENT: SidebarThreadGroupArrangement = {
  groups: [],
  ungrouped: [],
  ungroupedAt: 0,
  freshAtEnd: true,
};
const SidebarIdList = Schema.Array(Schema.String);

/** Every row the arcs show, in order, so the list motion runs only when one moves. */
function arcRowKeys(
  layout: SidebarArcLayout<EnvironmentThreadShell>,
  loose: readonly EnvironmentThreadShell[],
  collapsed: readonly string[],
) {
  const arcKey = (arc: SidebarArc<EnvironmentThreadShell>) =>
    `${arc.id}:${arc.threads.map(threadShellKey).join(",")}`;
  return [
    ...layout.entries.map((entry) =>
      entry.kind === "arc"
        ? arcKey(entry)
        : [entry.id, ...entry.arcs.map(arcKey), ...entry.threads.map(threadShellKey)].join(";"),
    ),
    ...loose.map(threadShellKey),
    ...collapsed,
  ].join("\n");
}

/**
 * Whether an arc is closed. One that mostly points at rows listed elsewhere starts closed, so its
 * opening is what gets remembered, apart from the closing of an arc that starts open.
 */
function arcFold(
  arc: Pick<SidebarArc<unknown>, "id" | "threads" | "elsewhere">,
  saved: ReadonlySet<string>,
) {
  const startsClosed = arc.elsewhere.length > arc.threads.length;
  const key = startsClosed ? `open:${arc.id}` : arc.id;
  return { key, closed: saved.has(key) !== startsClosed };
}

interface ArcRowMarks {
  readonly projectId: string | null;
  readonly environmentId: string | null;
}

/** The project and machine most of the threads share, so only a row that differs names its own. */
function commonThreadPlace(threads: readonly EnvironmentThreadShell[]): ArcRowMarks {
  const most = (values: readonly string[]) => {
    const counts = new Map<string, number>();
    for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
    return [...counts].toSorted((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  };
  return {
    projectId: most(threads.map((thread) => thread.projectId)),
    environmentId: most(threads.map((thread) => thread.environmentId)),
  };
}

function scrollSidebarToTop(content: HTMLElement | null) {
  content?.closest("[data-slot=scroll-area-viewport]")?.scrollTo({ top: 0 });
}

function threadShellKey(thread: Pick<SidebarThreadSummary, "environmentId" | "id">): string {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

// One array for every move: a new empty one would change dnd-kit's context and re-render each row.
const NO_COLLISION_LIST: ReturnType<CollisionDetection> = [];
const NO_COLLISIONS: CollisionDetection = () => NO_COLLISION_LIST;
const NO_DRAGGED_ORDER: readonly string[] = [];
const NO_DRAGGED_ORDERS: {
  readonly settledOrder: readonly string[];
  readonly activeOrder: readonly string[] | undefined;
} = { settledOrder: NO_DRAGGED_ORDER, activeOrder: undefined };

function resolveDraggedOrders(input: {
  readonly drag: { readonly activeKey: string; readonly occurredAt: string };
  readonly threadByKey: ReadonlyMap<string, EnvironmentThreadShell>;
  readonly settledThreads: readonly EnvironmentThreadShell[];
  readonly activeThreads: readonly EnvironmentThreadShell[];
  readonly threadOrder: SidebarThreadOrder;
}): typeof NO_DRAGGED_ORDERS {
  const { drag, threadByKey, settledThreads, activeThreads } = input;
  const thread = threadByKey.get(drag.activeKey);
  if (thread === undefined) return NO_DRAGGED_ORDERS;
  const others = (list: readonly EnvironmentThreadShell[]) =>
    list.filter((candidate) => threadShellKey(candidate) !== drag.activeKey);
  return {
    settledOrder: sortSettledThreads([
      ...others(settledThreads),
      applySidebarThreadDrop(thread, "settled", drag.occurredAt),
    ]).map(threadShellKey),
    activeOrder: groupSidebarThreadFamilies(
      sortActiveThreads(
        [...others(activeThreads), applySidebarThreadDrop(thread, "active", drag.occurredAt)],
        input.threadOrder,
      ),
    ).map(({ thread }) => threadShellKey(thread)),
  };
}

function sortActiveThreads(
  threads: readonly EnvironmentThreadShell[],
  order: SidebarThreadOrder,
): EnvironmentThreadShell[] {
  return order === "fixed" ? sortActiveThreadsByEntry(threads) : sortWorkingThreadsBySend(threads);
}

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
  readonly serverConfigs: ReadonlyMap<EnvironmentId, EnvironmentServerConfig>;
  readonly connectedEnvironmentIds: readonly EnvironmentId[];
  readonly optimisticDrop: SidebarOptimisticDrop | null;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly routeRowThreadKey: string | null;
  readonly automationFilter: SidebarAutomationThreadFilter;
  readonly remoteSubagentFilter: SidebarRemoteSubagentFilter;
  readonly labelFilter: string | null;
  readonly initiativeThreadKeys: ReadonlySet<string> | null;
  // Set in boring mode: the project groups to fold active threads into, in order.
  readonly folderGroups: readonly SidebarProjectSnapshot[] | null;
  // Keeps folders with no active threads, so a project the user filtered to or pinned can start one.
  readonly keepEmptyFolders: (group: SidebarProjectSnapshot) => boolean;
  // The user's own groups for active threads; null when folders own the active area.
  readonly threadGroups: SidebarThreadGroups | null;
  // Set when folders or Group by sections keep a manual thread order: the shared fixed order they sort by.
  readonly fixedThreadOrder: readonly string[] | null;
  readonly renamingGroupId: string | null;
  readonly groupByLabel: boolean;
  // Set when Group by is a thread property: sections active threads by it instead of groups.
  readonly derivedGrouping: {
    readonly sectionOf:
      | ((thread: EnvironmentThreadShell) => {
          readonly key: string;
          readonly label: string;
        })
      | undefined;
    readonly collapsedKeys: ReadonlySet<string>;
  } | null;
  readonly environmentScope: ReadonlySet<string> | null;
  readonly threadOrder: SidebarThreadOrder;
  // Set in the designed views, which list active threads under their arcs.
  readonly arcs: {
    readonly projections: readonly GroupProjection[];
    readonly order: SidebarOrder;
    readonly manualOrder: readonly string[];
    readonly heldOrder: readonly string[] | null;
    readonly chosenArcs: Readonly<Record<string, string>>;
    readonly runStartsMove: boolean;
    readonly collapsedIds: ReadonlySet<string>;
  } | null;
}) {
  const {
    projectScopeKey,
    scopedProjectKeys,
    serverConfigs,
    connectedEnvironmentIds,
    optimisticDrop,
    threads,
    delegatedUnderParent,
    routeRowThreadKey,
    folderGroups,
    keepEmptyFolders: keepEmpty,
    fixedThreadOrder,
    automationFilter,
    remoteSubagentFilter,
    labelFilter,
    initiativeThreadKeys,
    groupByLabel,
    renamingGroupId,
    derivedGrouping,
    environmentScope,
    threadOrder,
  } = input;
  const nowMinute = useNowMinute();
  // Minute-quantized clocks would delay second-precise snooze wakes by up to a minute.
  const snoozeWakeClock = useSnoozeWakeClock(threads);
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
  // Shared with the old per-project sidebar, so folders keep their open state.
  const projectExpandedById = useUiStateStore((store) => store.projectExpandedById);
  const setProjectExpanded = useUiStateStore((store) => store.setProjectExpanded);
  const [settledTail, setSettledTail] = useState({
    scopeKey: projectScopeKey,
    count: SETTLED_TAIL_INITIAL_COUNT,
  });
  if (settledTail.scopeKey !== projectScopeKey) {
    setSettledTail({ scopeKey: projectScopeKey, count: SETTLED_TAIL_INITIAL_COUNT });
  }
  const settledVisibleCount =
    settledTail.scopeKey === projectScopeKey ? settledTail.count : SETTLED_TAIL_INITIAL_COUNT;

  const partition = partitionSidebarThreads({
    threads,
    scopedProjectKeys,
    delegatedUnderParent,
    serverConfigs,
    connectedEnvironmentIds,
    optimisticDrop,
    clockKey: `${nowMinute}:${snoozeWakeClock}`,
    automationFilter,
    remoteSubagentFilter,
    labelFilter,
    initiativeThreadKeys,
    routeRowThreadKey,
    environmentScope,
    threadOrder,
  });

  const { pinnedThreads, activeThreads, snoozedThreads, settledThreads } = partition;
  // Older settled threads load in pages; the shelf lists them only as far as they are loaded.
  const olderSettledShelf = useOlderSettledShelf({
    scopes: olderSettledScopes(
      [...serverConfigs.keys()].filter(
        (id) => environmentScope === null || environmentScope.has(id),
      ),
      scopedProjectKeys,
    ),
    expanded: settledShelfExpanded,
    visibleCount: settledVisibleCount,
  });
  const listedSettledThreads = settledThreads.filter(olderSettledShelf.isListed);
  useOlderSettledShelfGrowth(olderSettledShelf, listedSettledThreads);
  const settledCount =
    settledThreads.length + olderSettledShelf.unloadedCount(partition.visibleThreads);
  const visibleSettledThreads = (() => {
    const visible = listedSettledThreads.slice(0, settledVisibleCount);
    if (
      routeRowThreadKey !== null &&
      !visible.some((thread) => threadShellKey(thread) === routeRowThreadKey)
    ) {
      const routeThread = settledThreads.find(
        (thread) => threadShellKey(thread) === routeRowThreadKey,
      );
      if (routeThread !== undefined) visible.push(routeThread);
    }
    return visible.length === settledThreads.length ? settledThreads : visible;
  })();
  const renderedSettledThreads = settledShelfExpanded
    ? visibleSettledThreads
    : routeThreadOnly(visibleSettledThreads, routeRowThreadKey);
  const visibleSnoozedThreads = snoozedShelfExpanded
    ? snoozedThreads
    : routeThreadOnly(snoozedThreads, routeRowThreadKey);
  const activeDepths = groupSidebarThreadFamilies(activeThreads);
  const activeFamilies = activeDepths.reduce<EnvironmentThreadShell[][]>(
    (families, { thread, depth }) => {
      if (depth === 0 || families.length === 0) families.push([thread]);
      else families.at(-1)!.push(thread);
      return families;
    },
    [],
  );
  const activeKeyFamilies = activeFamilies.map((family) => family.map(threadShellKey));
  const fixedActiveFamilies =
    fixedThreadOrder === null
      ? activeFamilies
      : (() => {
          const threadByActiveKey = new Map(
            activeThreads.map((thread) => [threadShellKey(thread), thread] as const),
          );
          return arrangeSidebarThreadGroups(
            { ...EMPTY_SIDEBAR_THREAD_GROUPS, ungroupedOrder: fixedThreadOrder },
            activeKeyFamilies,
            { hideEmptyGroups: false, threadOrder: "fixed" },
          ).ungrouped.map((family) => family.map((key) => threadByActiveKey.get(key)!));
        })();
  const projectFolders =
    folderGroups === null
      ? null
      : groupSidebarThreadsByProject(folderGroups, fixedActiveFamilies.flat(), keepEmpty).map(
          (folder) => {
            const collapsed = !resolveProjectExpanded(
              projectExpandedById,
              sidebarFolderExpansionKeys(folder.group),
            );
            return {
              group: folder.group,
              collapsed,
              // A closed folder hides every row, the open thread's too; its header stands in.
              threads: collapsed ? EMPTY_THREADS : folder.threads,
              hiddenThreads: collapsed ? folder.threads : EMPTY_THREADS,
            };
          },
        );
  const arcLayout =
    input.arcs === null
      ? null
      : layoutSidebarArcs({
          ...input.arcs,
          threads: activeThreads,
          listedElsewhere: [...pinnedThreads, ...snoozedThreads],
        });
  const looseThreads =
    arcLayout === null
      ? EMPTY_THREADS
      : groupSidebarThreadFamilies(arcLayout.loose).map(({ thread }) => thread);
  const arcSections =
    arcLayout === null
      ? null
      : (() => {
          const closed = input.arcs!.collapsedIds;
          const section = (threads: readonly EnvironmentThreadShell[], collapsed: boolean) => ({
            collapsed,
            threads: collapsed ? EMPTY_THREADS : threads,
            hiddenThreads: collapsed ? threads : EMPTY_THREADS,
          });
          return [
            ...arcLayout.entries.flatMap((entry) =>
              entry.kind === "arc"
                ? [section(entry.threads, arcFold(entry, closed).closed)]
                : [
                    ...entry.arcs.map((arc) =>
                      section(arc.threads, closed.has(entry.id) || arcFold(arc, closed).closed),
                    ),
                    section(entry.threads, closed.has(entry.id)),
                  ],
            ),
            section(looseThreads, false),
          ];
        })();
  const threadGroups = input.threadGroups;
  const threadGroupArrangement: SidebarThreadGroupArrangement | null =
    threadGroups === null || !hasSidebarManualThreadOrder(threadGroups, threadOrder)
      ? null
      : arrangeSidebarThreadGroups(
          threadGroups,
          activeKeyFamilies,
          // A filter would otherwise leave a column of empty headers.
          {
            hideEmptyGroups:
              scopedProjectKeys !== null ||
              automationFilter === "only" ||
              remoteSubagentFilter === "only" ||
              environmentScope !== null,
            keepGroupId: renamingGroupId,
            threadOrder,
          },
        );
  const threadGroupSections =
    threadGroups === null || threadGroupArrangement === null
      ? null
      : (() => {
          const threadByActiveKey = new Map(
            activeThreads.map((thread) => [threadShellKey(thread), thread] as const),
          );
          const section = (
            groupId: string | null,
            name: string,
            collapsed: boolean,
            families: readonly (readonly string[])[],
          ) => {
            const all = families.flat().map((key) => threadByActiveKey.get(key)!);
            return {
              groupId,
              name,
              collapsed,
              count: all.length,
              // A closed group hides every row, the open thread's too; its header stands in.
              threads: collapsed ? EMPTY_THREADS : all,
              hiddenThreads: collapsed ? all : EMPTY_THREADS,
            };
          };
          const sections = threadGroupArrangement.groups.map(({ group, families }) => ({
            ...section(group.id, group.name, group.collapsed, families),
            headerless: false,
          }));
          const headerless =
            threadGroups.ungroupedName === null || threadGroups.groups.length === 0;
          sections.splice(threadGroupArrangement.ungroupedAt, 0, {
            ...section(
              null,
              threadGroups.ungroupedName ?? DEFAULT_UNGROUPED_NAME,
              !headerless && threadGroups.ungroupedCollapsed,
              threadGroupArrangement.ungrouped,
            ),
            headerless,
          });
          return sections;
        })();
  const derivedSectionItems = groupByLabel
    ? sectionSidebarThreadLabels(fixedActiveFamilies.flat(), (thread) => thread.tags)
    : derivedGrouping?.sectionOf === undefined
      ? null
      : sectionSidebarFamilies(fixedActiveFamilies, derivedGrouping.sectionOf);
  const derivedSections =
    derivedSectionItems?.map(({ key, label, items }) => {
      const collapsed = derivedGrouping?.collapsedKeys.has(key) ?? false;
      return {
        key,
        label,
        collapsed,
        count: items.length,
        threads: collapsed ? EMPTY_THREADS : items,
        hiddenThreads: collapsed ? items : EMPTY_THREADS,
      };
    }) ?? null;
  const familyKeys = (threads: readonly EnvironmentThreadShell[]) =>
    groupSidebarThreadFamilies(threads).reduce<string[][]>((families, { thread, depth }) => {
      const key = threadShellKey(thread);
      if (depth === 0 || families.length === 0) families.push([key]);
      else families.at(-1)!.push(key);
      return families;
    }, []);
  const sectionContainer = (
    id: string,
    collapsed: boolean,
    threads: readonly EnvironmentThreadShell[],
  ) => ({
    group: { id, name: "", collapsed, threadKeys: [] },
    families: familyKeys(threads),
  });
  // Folders and Group by sections under fixed order: a thread reorders only within its own one.
  const fixedSectionArrangement: SidebarThreadGroupArrangement | null =
    fixedThreadOrder === null ||
    (projectFolders === null && derivedSections === null && arcLayout === null)
      ? null
      : {
          groups: projectFolders?.map((folder) =>
            sectionContainer(
              sidebarFolderRowId(folder.group.projectKey),
              folder.collapsed,
              folder.threads,
            ),
          ) ??
            derivedSections?.map((section) =>
              sectionContainer(section.key, section.collapsed, section.threads),
            ) ?? [
              ...arcLayout!.entries
                .flatMap((entry) => (entry.kind === "arc" ? [entry] : entry.arcs))
                .map((arc) => ({
                  group: { id: arcDropId(arc.id), name: "", collapsed: false, threadKeys: [] },
                  families: arc.threads.map((thread) => [threadShellKey(thread)]),
                })),
              sectionContainer(LOOSE_THREADS_ID, false, looseThreads),
            ],
          ungrouped: [],
          ungroupedAt: 0,
          freshAtEnd: true,
        };
  const activeSections: ReadonlyArray<{
    readonly collapsed: boolean;
    readonly threads: readonly EnvironmentThreadShell[];
    readonly hiddenThreads: readonly EnvironmentThreadShell[];
  }> | null = arcSections ?? threadGroupSections ?? derivedSections ?? projectFolders;
  const displayedActiveThreads =
    activeSections === null ? activeThreads : activeSections.flatMap((section) => section.threads);
  const orderedThreads = [
    ...pinnedThreads,
    ...displayedActiveThreads,
    ...visibleSnoozedThreads,
    ...renderedSettledThreads,
  ];
  // Next and previous thread step out of a closed group from where its open thread sits.
  const traversalThreads =
    activeSections === null
      ? orderedThreads
      : [
          ...pinnedThreads,
          ...activeSections.flatMap((section) =>
            section.collapsed
              ? routeThreadOnly(section.hiddenThreads, routeRowThreadKey)
              : section.threads,
          ),
          ...visibleSnoozedThreads,
          ...renderedSettledThreads,
        ];
  const sectionByThreadKey = new Map<string, SidebarSection>();
  for (const [list, section] of [
    [pinnedThreads, "pinned"],
    [activeThreads, "active"],
    [snoozedThreads, "snoozed"],
    [settledThreads, "settled"],
  ] as const) {
    for (const thread of list) sectionByThreadKey.set(threadShellKey(thread), section);
  }
  return {
    ...partition,
    threads,
    searchableThreads: [...pinnedThreads, ...activeThreads, ...snoozedThreads, ...settledThreads],
    settledVisibleCount,
    settledCount,
    olderSettledShelf,
    hiddenSettledCount: Math.max(0, settledCount - visibleSettledThreads.length),
    showMoreSettled: () =>
      setSettledTail((current) => ({
        scopeKey: current.scopeKey,
        count: current.count + SETTLED_TAIL_PAGE_COUNT,
      })),
    settledShelfExpanded,
    toggleSettledShelf: () => setSettledShelfExpanded((value) => !value),
    snoozedShelfExpanded,
    toggleSnoozedShelf: () => setSnoozedShelfExpanded((value) => !value),
    projectFolders,
    fixedSectionArrangement,
    threadGroupArrangement,
    threadGroupSections,
    threadGroupsView: threadGroups,
    arcLayout,
    looseThreads,
    derivedSections,
    toggleProjectFolder: (group: SidebarProjectSnapshot) => {
      const keys = sidebarFolderExpansionKeys(group);
      setProjectExpanded(keys, !resolveProjectExpanded(projectExpandedById, keys));
    },
    renderedSettledThreads,
    visibleSnoozedThreads,
    familyDepthByKey: new Map(
      [
        pinnedThreads,
        arcLayout !== null
          ? looseThreads
          : threadGroupSections !== null || projectFolders === null
            ? activeThreads
            : projectFolders.flatMap((folder) => folder.threads),
        visibleSnoozedThreads,
        renderedSettledThreads,
      ].flatMap((list) =>
        groupSidebarThreadFamilies(list).map(
          ({ thread, depth }) => [threadShellKey(thread), depth] as const,
        ),
      ),
    ),
    orderedThreadKeys: [...new Set(orderedThreads.map(threadShellKey))],
    traversalThreadKeys: [...new Set(traversalThreads.map(threadShellKey))],
    threadByKey: new Map(
      traversalThreads.map((thread) => [threadShellKey(thread), thread] as const),
    ),
    settledThreadKeys: new Set(settledThreads.map(threadShellKey)),
    snoozedThreadKeys: new Set(snoozedThreads.map(threadShellKey)),
    sectionByThreadKey,
    pinnedKeys: pinnedThreads.map(threadShellKey),
    activeKeys: activeThreads.map(threadShellKey),
    pinnedKeysById: new Map(
      threads.map((thread) => [threadShellKey(thread), thread.pinOrderKey ?? null] as const),
    ),
    activeKeysById: new Map(
      threads.map((thread) => [threadShellKey(thread), thread.activeOrderKey ?? null] as const),
    ),
  };
}

function partitionSidebarThreads(input: SidebarThreadPartitionInput) {
  const { threads, scopedProjectKeys, delegatedUnderParent, serverConfigs, optimisticDrop } = input;
  const preciseNow = new Date().toISOString();
  const effectiveDelegatedUnderParent =
    input.remoteSubagentFilter === "hide" ? delegatedUnderParent : EMPTY_DELEGATED_UNDER_PARENT;
  // One pass over every thread: project scope, automation, remote subagent and computer filters together.
  const visible = threads.filter(
    (thread) =>
      isSidebarV2VisibleThread(thread, scopedProjectKeys, effectiveDelegatedUnderParent) &&
      (input.labelFilter === null || thread.tags?.includes(input.labelFilter) === true) &&
      (input.initiativeThreadKeys === null ||
        input.initiativeThreadKeys.has(threadShellKey(thread))) &&
      isSidebarAutomationThreadShown(thread, input.automationFilter, input.routeRowThreadKey) &&
      isSidebarRemoteSubagentThreadShown(
        thread,
        input.remoteSubagentFilter,
        input.routeRowThreadKey,
      ) &&
      isSidebarComputerThreadShown(thread, input.environmentScope, input.routeRowThreadKey),
  );
  const pinned: EnvironmentThreadShell[] = [];
  const active: EnvironmentThreadShell[] = [];
  const snoozed: EnvironmentThreadShell[] = [];
  const settled: EnvironmentThreadShell[] = [];
  const { draggableThreadKeys, activeReorderableThreadKeys } = resolveSidebarReorderableThreadKeys({
    threads: visible,
    serverConfigs,
    connectedEnvironmentIds: input.connectedEnvironmentIds,
  });
  for (const thread of visible) {
    const configLoaded = serverConfigs.has(thread.environmentId);
    const threadKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    if (optimisticDrop?.key === threadKey) {
      const projected = applySidebarThreadDrop(
        thread,
        optimisticDrop.section,
        optimisticDrop.occurredAt,
        optimisticDrop.assignedKeys.get(threadKey),
      );
      (optimisticDrop.section === "pinned"
        ? pinned
        : optimisticDrop.section === "settled"
          ? settled
          : active
      ).push(
        optimisticDrop.clearsSnooze
          ? projected
          : { ...projected, snoozedAt: thread.snoozedAt, snoozedUntil: thread.snoozedUntil },
      );
    } else {
      const section = resolveSidebarThreadSection({
        snoozed: configLoaded && effectiveSnoozed(thread, { now: preciseNow }),
        settled: configLoaded && thread.settledOverride === "settled",
        pinned: thread.pinnedAt != null,
      });
      (section === "snoozed"
        ? snoozed
        : section === "settled"
          ? settled
          : section === "pinned"
            ? pinned
            : active
      ).push(thread);
    }
  }
  // Availability gates dragging only; sorting must stay consistent across clients.
  const sortedPinned = groupSidebarThreadFamilies(sortPinnedThreadsForSidebar(pinned)).map(
    ({ thread }) => thread,
  );
  const sortedActive = groupSidebarThreadFamilies(sortActiveThreads(active, input.threadOrder)).map(
    ({ thread }) => thread,
  );
  return {
    pinnedThreads:
      optimisticDrop?.section !== "pinned" || optimisticDrop.order === null
        ? sortedPinned
        : orderItemsByPreferredIds({
            items: sortedPinned,
            preferredIds: optimisticDrop.order,
            getId: (thread) => scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
          }),
    draggableThreadKeys,
    activeReorderableThreadKeys,
    activeThreads: sortedActive,
    snoozedThreads: groupSidebarThreadFamilies(
      snoozed.toSorted(
        (left, right) =>
          firstValidTimestampMs(left.snoozedUntil ?? null) -
          firstValidTimestampMs(right.snoozedUntil ?? null),
      ),
    ).map(({ thread }) => thread),
    settledThreads: groupSidebarThreadFamilies(sortSettledThreads(settled)).map(
      ({ thread }) => thread,
    ),
    visibleThreads: visible,
    snoozeNow: preciseNow,
  };
}

/** The sidebar's scope per environment: the scoped projects there, or every project. */
function olderSettledScopes(
  environmentIds: ReadonlyArray<EnvironmentId>,
  scopedProjectKeys: ReadonlySet<string> | null,
): ReadonlyArray<OlderSettledScope> {
  if (scopedProjectKeys === null) {
    return environmentIds.map((environmentId) => ({ environmentId, projectIds: null }));
  }
  return environmentIds.flatMap((environmentId) => {
    const prefix = `${environmentId}:`;
    const projectIds = [...scopedProjectKeys].flatMap((key) =>
      key.startsWith(prefix) ? [ProjectId.make(key.slice(prefix.length))] : [],
    );
    return projectIds.length === 0 ? [] : [{ environmentId, projectIds }];
  });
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

// Build maps in a hook so the compiler can prove they are frozen and cache them.
function useSidebarLookups(fixedProjectOrder: boolean) {
  const projects = useProjects();
  const environments = useEnvironmentIdentities();
  const serverConfigs = useServerConfigs();
  const providerEntriesByEnvironment = useAtomValue(sidebarProviderEntriesAtom);
  const projectGroups = useSidebarProjectGroups({ fixedOrder: fixedProjectOrder });
  const environmentLabelById = new Map(
    environments.map((environment) => [environment.environmentId, environment.label] as const),
  );
  const projectByKey = new Map(
    projects.map((project) => [`${project.environmentId}:${project.id}`, project] as const),
  );
  const projectPresentationByKey = buildSidebarProjectPresentationByRef(projectGroups);
  const presentedProjectByKey = new Map(
    projects.map((project) => {
      const key = `${project.environmentId}:${project.id}` as const;
      return [
        key,
        applyProjectGroupPresentation(project, projectPresentationByKey.get(key)),
      ] as const;
    }),
  );
  const projectDisplayNameByKey = new Map(
    projectGroups.flatMap((group) =>
      group.memberProjects.map(
        (project) => [`${project.environmentId}:${project.id}`, group.displayName] as const,
      ),
    ),
  );
  const projectGroupByScopeKey = new Map(
    projectGroups.map((project) => [project.projectKey, project] as const),
  );
  const projectScopeItems = [
    { value: "all", label: "All projects" },
    ...pickableProjectGroups(projectGroups).map((project) => ({
      value: project.projectKey,
      label: project.displayName,
    })),
  ];
  return {
    projects,
    serverConfigs,
    projectGroups,
    environmentLabelById,
    providerEntriesByEnvironment,
    projectByKey,
    presentedProjectByKey,
    projectDisplayNameByKey,
    projectGroupByScopeKey,
    projectScopeItems,
  };
}

function ProjectScopeRowIcon(props: { isSelected: boolean; children: ReactNode }) {
  return (
    <span className="relative flex shrink-0">
      {props.children}
      {props.isSelected ? (
        <span className="pointer-events-none absolute -right-1 -bottom-1 grid size-3 place-items-center rounded-full bg-primary ring-2 ring-popover">
          <CheckIcon className="size-2 text-primary-foreground" strokeWidth={4} aria-hidden />
        </span>
      ) : null}
    </span>
  );
}

function canOperateThreads(
  threads: ReadonlyArray<Pick<SidebarThreadSummary, "environmentId">>,
): boolean {
  return threads.every((thread) =>
    readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
  );
}

function checkThreadOperations(
  threads: ReadonlyArray<Pick<SidebarThreadSummary, "environmentId">>,
): boolean {
  if (canOperateThreads(threads)) return true;
  toastManager.add({
    type: "error",
    title: "Thread action unavailable",
    description: "This connection cannot change one or more selected threads.",
  });
  return false;
}

const SIDEBAR_DRAG_DISTANCE = 6;

// dnd-kit's 20% edge zone at full speed runs the list away while the pointer rests near the bottom.
const SIDEBAR_AUTO_SCROLL: AutoScrollOptions = { threshold: { x: 0, y: 0.05 }, acceleration: 3 };

const SIDEBAR_DRAG_LABEL_HEIGHT = 24;

const threadSearchResultId = (index: number) => `sidebar-thread-search-result-${index}`;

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
  const viewMenuTriggerRef = useRef<HTMLButtonElement>(null);
  const environmentAccents = useClientSettings((settings) => settings.environmentAccents);
  const { view, order: sidebarOrder, setView, setOrder } = useSidebarView();
  const designedView = view !== "custom";
  const compactView = view === "compact";
  const [customGroupBy] = useSidebarGrouping();
  const groupBy = designedView ? "none" : customGroupBy;
  // Recent is one list by recency, so the order choice belongs to the views with arcs.
  const arcOrder: SidebarOrder = view === "recent" ? "recency" : sidebarOrder;
  const [arcManualOrder, setArcManualOrder] = useLocalStorage(ARC_ORDER_KEY, [], SidebarIdList);
  const [collapsedArcIds, setCollapsedArcIds] = useLocalStorage(
    ARC_COLLAPSED_KEY,
    [],
    SidebarIdList,
  );
  const [chosenArcs, setChosenArcs] = useLocalStorage(ARC_CHOICES_KEY, NO_ARC_CHOICES, ArcChoices);
  const [heldArcOrder, setHeldArcOrder] = useState<readonly string[] | null>(null);
  const [labelFilter, setLabelFilter] = useLocalStorage(LABEL_FILTER_KEY, null, SidebarLabelFilter);
  const [groupCreation, setGroupCreation] = useState<GroupCreationTarget | null>(null);
  const [labelEditorThread, setLabelEditorThread] = useState<ScopedThreadRef | null>(null);
  const boringSidebarEnabled = groupBy === "project";
  const [customThreadOrder, setThreadOrder] = useLocalStorage(
    THREAD_ORDER_KEY,
    "fixed",
    SidebarThreadOrder,
  );
  const threadOrder = !designedView
    ? customThreadOrder
    : arcOrder === "manual"
      ? "fixed"
      : "recency";
  // Fixed order holds project folders where the user dragged them, not where activity puts them.
  const fixedProjectOrder = boringSidebarEnabled && threadOrder === "fixed";
  const {
    projects,
    serverConfigs,
    projectGroups,
    environmentLabelById,
    providerEntriesByEnvironment,
    projectByKey,
    presentedProjectByKey,
    projectDisplayNameByKey,
    projectGroupByScopeKey,
    projectScopeItems: lookupProjectScopeItems,
  } = useSidebarLookups(fixedProjectOrder);
  const delegatedUnderParent = useDelegatedUnderParent();
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebar();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const confirmThreadDelete = useClientSettings((s) => s.confirmThreadDelete);
  const confirmThreadArchive = useClientSettings((s) => s.confirmThreadArchive);
  const timestampFormat = useClientSettings((s) => s.timestampFormat);
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const {
    settleThread,
    unsettleThread,
    snoozeThread,
    unsnoozeThread,
    pinThread,
    unpinThread,
    confirmAndUnpinThread,
    setThreadAutoSettle,
    reorderPinnedThread,
    reorderActiveThread,
    markThreadUnread,
    archiveThread,
    deleteThread,
  } = useThreadActions();
  const settleFinishedDelegates = useSettleFinishedDelegates();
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
          title: "Failed to copy path",
          description: error instanceof Error ? error.message : "An error occurred.",
        }),
      );
    },
  });
  const { copyToClipboard: copyBranchToClipboard } = useCopyToClipboard<{ branch: string }>({
    target: "branch name",
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Failed to copy branch",
          description: error instanceof Error ? error.message : "An error occurred.",
        }),
      );
    },
  });
  const { copyToClipboard: copyThreadIdToClipboard } = useCopyToClipboard<{ threadId: ThreadId }>({
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Failed to copy thread ID",
          description: error instanceof Error ? error.message : "An error occurred.",
        }),
      );
    },
  });
  const denseRows = useClientSettings((settings) => settings.sidebarThreadDenseRows ?? false);
  const [showProjectIcons] = useLocalStorage(DENSE_PROJECT_ICONS_KEY, true, Schema.Boolean);
  const [quietOptions] = useQuietRowOptions();
  const [customThreadNumbers] = useLocalStorage(THREAD_NUMBERS_KEY, false, Schema.Boolean);
  const threadNumbers = designedView ? quietOptions.numbers : customThreadNumbers;
  const [collapsedGroupBySections, setCollapsedGroupBySections] = useLocalStorage(
    GROUP_BY_COLLAPSED_KEY,
    [],
    CollapsedGroupBySections,
  );
  const newThreadContext = useHandleNewThread();
  // Row callbacks capture only the handler; the rest of the context changes with the route.
  const { handleNewThread } = newThreadContext;
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const clearSelection = useThreadSelectionStore((s) => s.clearSelection);
  const setSelectionAnchor = useThreadSelectionStore((s) => s.setAnchor);
  const toggleThreadSelection = useThreadSelectionStore((s) => s.toggleThread);
  const rangeSelectTo = useThreadSelectionStore((s) => s.rangeSelectTo);
  const acknowledgeWoke = useAcknowledgeThreadWoke();
  // A Settings or Usage modal keeps the thread behind it current.
  const routeTarget = useShownThreadRouteTarget().shownTarget;
  const routeDraftThread = useComposerDraftStore((store) =>
    routeTarget?.kind === "draft" ? store.getDraftSession(routeTarget.draftId) : null,
  );
  const routeDraftRedirect = useComposerDraftStore((store) =>
    routeTarget?.kind === "draft" ? store.getPromotedDraftRedirect(routeTarget.draftId) : null,
  );
  const environmentMachineById = useEnvironmentMachines();
  const waitingCardsEnvironmentIds = useAtomValue(waitingCardsEnvironmentIdsAtom);
  const waitingCardsEnvironments = new Set<string>(waitingCardsEnvironmentIds);
  const projectGroupsRef = useRef(projectGroups);
  const persistedProjectScopeKeys = useUiStateStore((store) => store.sidebarProjectScopeKeys);
  const setPersistedProjectScopeKeys = useUiStateStore((store) => store.setSidebarProjectScopeKeys);
  const persistedEnvironmentScopeIds = useUiStateStore((store) => store.sidebarEnvironmentScopeIds);
  const setPersistedEnvironmentScopeIds = useUiStateStore(
    (store) => store.setSidebarEnvironmentScopeIds,
  );
  const { environments: filterEnvironments } = useEnvironments();
  // The catalog, not its presentations, says whether a server still exists.
  const { ids: catalogEnvironmentIds, ready: environmentCatalogReady } = useCatalogEnvironmentIds();
  const environmentScope = resolveSidebarComputerScope({
    storedIds: persistedEnvironmentScopeIds,
    knownIds: catalogEnvironmentIds,
    ready: environmentCatalogReady,
  });
  const prunedEnvironmentScopeIds = pruneSidebarComputerScope({
    storedIds: persistedEnvironmentScopeIds,
    knownIds: catalogEnvironmentIds,
    ready: environmentCatalogReady,
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- servers leave the catalog from settings, sign-out and other windows, so the stored filter follows the catalog here
  useEffect(() => {
    if (prunedEnvironmentScopeIds !== null) {
      setPersistedEnvironmentScopeIds(prunedEnvironmentScopeIds);
    }
  }, [prunedEnvironmentScopeIds, setPersistedEnvironmentScopeIds]);
  const computerFilterServers = filterEnvironments.map((environment) => ({
    environmentId: environment.environmentId,
    label: settingsScopeEnvironmentLabel(environment, filterEnvironments),
    computer: serverConfigs.get(environment.environmentId)?.hostname ?? null,
    onThisComputer:
      window.desktopBridge === undefined
        ? null
        : isEnvironmentOnThisComputer(environment.entry.target, true),
  }));
  const computerLocalityById = new Map(
    computerFilterServers.map((server) => [server.environmentId, server.onThisComputer]),
  );
  const [projectScopeMenuState, dispatchProjectScopeMenu] = useReducer(
    reduceSidebarProjectScopeMenuState,
    { open: false, query: "" },
  );
  const projectScopeFilter = useComboboxFilter();
  const [automationFilter, setAutomationFilter] = useLocalStorage(
    AUTOMATION_THREAD_FILTER_KEY,
    "show",
    SidebarAutomationThreadFilter,
  );
  const [remoteSubagentFilter, setRemoteSubagentFilter] = useLocalStorage(
    REMOTE_SUBAGENT_FILTER_KEY,
    "hide",
    SidebarRemoteSubagentFilter,
  );
  const allProjectSnapshotsReady = useAllEnvironmentProjectSnapshotsReady();
  const allProjectConfigsReady = useAtomValue(environmentProjects.projectConfigsReadyAtom);
  // Safari may click after Ctrl+click opens settings; suppress that selection until the picker reopens.
  const suppressNextScopeChangeRef = useRef(false);
  const highlightedProjectScopeKeyRef = useRef<string | null>(null);
  // Hold dropped rows until server placement is confirmed; block another pickup from replacing the hold.
  const [optimisticDrop, setOptimisticDrop] = useState<SidebarOptimisticDrop | null>(null);
  const threadSearchInputRef = useRef<HTMLInputElement>(null);
  const [threadSearchQuery, setThreadSearchQuery] = useState("");
  const [searchHighlightKey, setSearchHighlightKey] = useState<string | null>(null);
  const [activeOutlineColor, setActiveOutlineColor] = useState<"green" | "yellow" | null>(null);
  const connectedEnvironmentIds = useConnectedEnvironmentIds();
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
  const [renamingTitle, setRenamingTitle] = useState("");
  const renamingOriginalTitleRef = useRef("");
  const settlingThreadKeysRef = useRef(new Set<string>());
  const threadListRef = useRef<HTMLUListElement | null>(null);
  const searchResultsListRef = useRef<HTMLUListElement | null>(null);
  const sidebarContentRef = useRef<HTMLDivElement | null>(null);
  const dragLabelOffsetRef = useRef(0);
  const listMotionRef = useRef<ReturnType<typeof createSidebarListMotion> | null>(null);
  const shiftGuardRef = useRef<ReturnType<typeof createSidebarShiftGuard> | null>(null);
  const [dragState, setDragState] = useState<{
    readonly activeKey: string;
    readonly activeSection: SidebarSection;
    readonly occurredAt: string;
    readonly activationY: number | null;
    readonly targetSection: SidebarSection | null;
    readonly contextDrag: boolean;
  } | null>(null);
  const dragSensorRef = useRef<SidebarPointerSensor | null>(null);
  const contextDragKeyRef = useRef<string | null>(null);
  const draggedGroupIdRef = useRef<string | null>(null);
  const dragScrollRef = useRef<{ readonly viewport: Element; readonly top: number } | null>(null);
  const [actionSweep, setActionSweep] = useState<{
    action: SidebarSweepAction;
    keys: ReadonlySet<string>;
  } | null>(null);
  const snoozingThreadKeysRef = useRef(new Set<string>());
  const removeFromSelection = useThreadSelectionStore((s) => s.removeFromSelection);
  const openAddProjectCommandPalette = () => openCommandPalette({ open: "add-project" });
  const routeThreadRef = resolveActiveThreadRouteRef(
    routeTarget,
    routeDraftThread,
    routeDraftRedirect,
  );
  const routeThreadKey = routeThreadRef ? scopedThreadKey(routeThreadRef) : null;

  // A selection made under one scope can hold threads the next scope hides.
  // The viewport outlives the scope and does not anchor, so a new list starts at the top.
  const setProjectScopeKeys = (keys: readonly string[]) => {
    clearSelection();
    setPersistedProjectScopeKeys(keys);
    scrollSidebarToTop(sidebarContentRef.current);
  };
  const setEnvironmentScopeIds = (ids: readonly string[]) => {
    clearSelection();
    setPersistedEnvironmentScopeIds(ids);
    scrollSidebarToTop(sidebarContentRef.current);
  };
  // Starts from the servers still listed, so a removed server leaves the stored filter too.
  const toggleEnvironmentScopeId = (id: string) =>
    setEnvironmentScopeIds(
      toggleSidebarComputerScope(environmentScope === null ? [] : [...environmentScope], id),
    );
  // A scope whose project is gone reads as all projects once every snapshot has
  // loaded. The stored keys are left alone, so the scope returns with its project.
  // An archived project's scope reads as all projects, matching the menu.
  const scopeGroups = pickableProjectGroups(projectGroups);
  const archivedProjectKeys = new Set(
    projectGroups.filter((project) => project.archived).map((project) => project.projectKey),
  );
  const chosenProjectScopeKeys = resolveSidebarProjectScopeKeys({
    groups: projectGroups,
    keys: persistedProjectScopeKeys,
    settings: projectGroupingSettings,
    canClearMissingScope: allProjectSnapshotsReady && allProjectConfigsReady,
  }).filter((key) => !archivedProjectKeys.has(key));
  const chosenProjectGroups = scopeGroups.filter((project) =>
    chosenProjectScopeKeys.includes(project.projectKey),
  );
  const chosenScopeProjectKeys =
    chosenProjectGroups.length === 0
      ? null
      : new Set(
          chosenProjectGroups.flatMap((project) =>
            project.memberProjectRefs.map(
              (projectRef) => `${projectRef.environmentId}:${projectRef.projectId}`,
            ),
          ),
        );
  const threads = useQuietThreadShells();
  const labels = sidebarThreadLabels(threads);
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
  const isSearchingThreads = threadSearchQuery.trim().length > 0;
  // The open draft's first send names its thread in place; a finalized draft reached by
  // navigation resolves through its redirect instead, and still reveals.
  const routeKeyInPlace = routeDraftThread?.promotedTo != null;

  // History, the palette and links can open a thread the scope hides or the list
  // scrolled away; a remount starts at the top, so each mount scrolls to the open
  // thread once. Render decides the widening, so the first frame of the new route
  // already lists the row; the active row's ref callback scrolls to it.
  const { widensScope: revealWidensScope } = resolveSidebarRouteReveal({
    reveal: routeReveal,
    routeKey: routeRowThreadKey,
    routeKeyInPlace,
    isSearching: isSearchingThreads,
    scopedProjectKeys: chosenScopeProjectKeys,
    delegatedUnderParent:
      remoteSubagentFilter === "hide" ? delegatedUnderParent : EMPTY_DELEGATED_UNDER_PARENT,
    findThread: (key) =>
      threads.find(
        (candidate) =>
          threadShellKey(candidate) === key &&
          isSidebarRemoteSubagentThreadShown(candidate, remoteSubagentFilter, routeRowThreadKey),
      ),
  });
  const projectScopeKeys = revealWidensScope ? [] : chosenProjectScopeKeys;
  const projectScopeKey = projectScopeKeys.length === 0 ? null : projectScopeKeys.join("\n");
  const toggleProjectScopeKey = (key: string) =>
    setProjectScopeKeys(
      projectScopeKeys.includes(key)
        ? projectScopeKeys.filter((candidate) => candidate !== key)
        : [...projectScopeKeys, key],
    );
  // The widened scope outlives the reveal, so it is written back to the persisted
  // scope. Route changes arrive from history, links and the palette, and only this
  // component holds the project groups that decide a widening, so no single
  // navigation handler can make the write.
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- writes a route reveal's widened project scope back to the persisted sidebar scope and clears selection
  useEffect(() => {
    if (!revealWidensScope) return;
    clearSelection();
    setPersistedProjectScopeKeys([]);
  }, [clearSelection, revealWidensScope, setPersistedProjectScopeKeys]);
  const revealActiveRow = useActiveRowReveal(routeReveal, routeRowThreadKey, routeKeyInPlace);
  const holdsOpenThread = (threads: readonly EnvironmentThreadShell[]) =>
    routeRowThreadKey !== null &&
    threads.some((thread) => threadShellKey(thread) === routeRowThreadKey);
  // A closed group that hides the open thread wears its selection and takes its reveal.
  const openThreadHeaderProps = (holds: boolean) =>
    !holds || routeRowThreadKey === null
      ? {}
      : {
          openThreadOutline: activeOutlineColor ?? "green",
          revealOpenThread: (row: HTMLElement) => revealActiveRow(row, routeRowThreadKey),
        };
  const showProjectEnvironments = projectGroupsSpanEnvironments(projectGroups);
  const scratchMachineLabelFor = (
    thread: Pick<SidebarThreadSummary, "environmentId" | "projectId">,
  ) => {
    if (!showProjectEnvironments) return null;
    const project = projectByKey.get(`${thread.environmentId}:${thread.projectId}`);
    if (!project || !isScratchProject(project, serverConfigs.get(thread.environmentId))) {
      return null;
    }
    return environmentLabelById.get(thread.environmentId) ?? null;
  };
  // Pinning from a row keeps rows in place while the menu is open.
  const projectScopeItems = useOrderWhileOpen(
    lookupProjectScopeItems,
    (item) => item.value,
    projectScopeMenuState.open,
  );
  const selectedProjectScopeItem =
    projectScopeKeys.length > 1
      ? null
      : (projectScopeItems.find((item) => item.value === (projectScopeKeys[0] ?? "all")) ??
        projectScopeItems[0]!);
  const filteredProjectScopeItems = filterSidebarProjectScopeItems({
    items: projectScopeItems,
    query: projectScopeMenuState.query,
    matches: (item, query) =>
      projectScopeFilter.contains(item, query, (candidate) => candidate.label),
  });
  const scopedProjectGroups = revealWidensScope ? [] : chosenProjectGroups;
  const scopedProjectRefs = scopedProjectGroups.flatMap((project) => project.memberProjectRefs);
  const scopedProjectKeys = revealWidensScope ? null : chosenScopeProjectKeys;
  const threadSearch = useThreadSearch(
    environmentScope === null
      ? connectedEnvironmentIds
      : connectedEnvironmentIds.filter((id) => environmentScope.has(id)),
    threadSearchQuery,
    scopedProjectGroups.length === 0
      ? {}
      : { projectIds: scopedProjectRefs.map((projectRef) => projectRef.projectId) },
  );
  const routeDraftIdForRows = routeTarget?.kind === "draft" ? routeTarget.draftId : null;
  const visibleDraftSessionCount = useComposerDraftStore((store) => {
    let count = 0;
    for (const [draftKey, session] of Object.entries(store.draftThreadsByThreadKey)) {
      if (session.promotedTo != null) {
        continue;
      }
      if (
        draftKey !== routeDraftIdForRows &&
        !session.terminalUsed &&
        !composerDraftHasUserContent(store.draftsByThreadKey[draftKey])
      ) {
        continue;
      }
      if (
        !isSidebarDraftInScope({
          session,
          isOpen: draftKey === routeDraftIdForRows,
          scopedProjectKeys,
          environmentScope,
        })
      ) {
        continue;
      }
      count += 1;
    }
    return count;
  });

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
            (environmentId) => deriveEnvironmentHomeDirectory(serverConfigs.get(environmentId)),
          ),
        },
      });
    },
  );
  const {
    canPinProjectGroup: canPinProject,
    setProjectGroupPinned,
    toggleProjectGroupPin,
  } = useProjectPin();
  const handleProjectSettings = useStableCallback(
    (
      event: ReactMouseEvent<HTMLElement> | ReactKeyboardEvent<HTMLInputElement>,
      projectGroup: SidebarProjectSnapshot,
    ) => {
      event.preventDefault();
      event.stopPropagation();
      suppressNextScopeChangeRef.current = true;
      dispatchProjectScopeMenu({ type: "project-settings-opened" });
      openProjectSettings(projectGroup);
    },
  );
  const startThreadInProjectFolder = useStableCallback((group: SidebarProjectSnapshot) => {
    if (isMobile) setOpenMobile(false);
    void handleNewThread(scopeProjectRef(group.environmentId, group.id));
  });
  const initiativesEnabled = useClientSettings((settings) => settings.initiativesEnabled);
  const serverGroups = useServerThreadGroups(threads, projects, initiativesEnabled);
  const groupRecords = Array.from(serverGroups.projections.values()).flatMap(
    (projection) => projection.groups,
  );
  const groupRecordsById = new Map<string, Group>(groupRecords.map((group) => [group.id, group]));
  const visibleGroupRecordsById = new Map<string, Group>(
    serverGroups.visibleRecords.map((group) => [group.id, group]),
  );
  const shellsByKey = new Map(threads.map((thread) => [threadShellKey(thread), thread]));
  const [storedInitiativeFilter, setInitiativeFilter] = useLocalStorage(
    INITIATIVE_FILTER_KEY,
    null,
    SidebarLabelFilter,
  );
  const filterableInitiatives = initiativesEnabled
    ? groupRecords
        .filter((group) => group.kind === "initiative" && group.status !== "done")
        .toSorted((left, right) => left.order - right.order)
    : [];
  const initiativeFilter =
    filterableInitiatives.find((group) => group.id === storedInitiativeFilter) ?? null;
  const initiativeFilterThreadKeys =
    initiativeFilter === null
      ? null
      : new Set(
          [...serverGroups.projections.values()].flatMap((projection) =>
            [...initiativesByThread(projection)].flatMap(([key, list]) =>
              list.includes(initiativeFilter) ? [key] : [],
            ),
          ),
        );
  const toggleInitiativeFilter = useStableCallback((groupId: string) =>
    setInitiativeFilter(storedInitiativeFilter === groupId ? null : groupId),
  );
  const projectsByGroup = new Map(
    groupRecords
      .filter((group) => !initiativesEnabled || group.kind === "group")
      .map((group) => [
        group.id,
        new Set([`${group.homeProject.environmentId}:${group.homeProject.projectId}`]),
      ]),
  );
  for (const projection of serverGroups.projections.values()) {
    for (const membership of projection.memberships) {
      if (membership.relation !== "member") continue;
      const thread = shellsByKey.get(scopedThreadKey(membership.thread));
      if (!thread) continue;
      const projectKey = `${thread.environmentId}:${thread.projectId}`;
      projectsByGroup.get(membership.groupId)?.add(projectKey);
      const parentId = groupRecordsById.get(membership.groupId)?.parentId;
      if (parentId) projectsByGroup.get(parentId)?.add(projectKey);
    }
  }
  for (const group of serverGroups.visibleRecords.toReversed()) {
    if (!group.parentId) continue;
    for (const project of projectsByGroup.get(group.id) ?? []) {
      projectsByGroup.get(group.parentId)?.add(project);
    }
  }
  // The Custom view names arcs on their threads' rows, so a group holding arcs says how many it has.
  const arcThreadCountByGroup = new Map<string, number>();
  for (const projection of serverGroups.projections.values()) {
    const held = new Map<string, Set<string>>();
    const hold = (arcId: string, key: string) => {
      const arc = groupRecordsById.get(arcId);
      const thread = shellsByKey.get(key);
      if (arc?.kind !== "initiative" || arc.parentId === null) return;
      if (!thread || thread.archivedAt !== null || thread.settledOverride === "settled") return;
      const keys = held.get(arc.parentId) ?? new Set<string>();
      held.set(arc.parentId, keys.add(key));
    };
    for (const { groupId, relation, thread } of projection.memberships) {
      if (relation === "member") hold(groupId, scopedThreadKey(thread));
    }
    for (const [groupId, keys] of held) arcThreadCountByGroup.set(groupId, keys.size);
  }
  const groupProjectKeys = new Set(
    [...projectsByGroup.values()].flatMap((projects) => [...projects]),
  );
  const handleProjectFolderContextMenu = useStableCallback(
    (group: SidebarProjectSnapshot, position: { x: number; y: number }) => {
      const api = readLocalApi();
      if (!api) return;
      const delegateTargets = projectSettleTargets(
        group.memberProjectRefs,
        readThreadShells(),
        readCanSettleDelegates,
      );
      void (async () => {
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            [
              { id: "new-thread", label: "New thread" },
              ...(serverGroups.writable.has(group.environmentId)
                ? [
                    { id: "new-group", label: "New group" },
                    ...(initiativesEnabled ? [{ id: "new-initiative", label: "New arc" }] : []),
                  ]
                : []),
              { id: "copy-path", label: "Copy path" },
              ...(canPinProject(group)
                ? [
                    group.pinned
                      ? { id: "unpin", label: "Unpin project", icon: "pin-off" }
                      : { id: "pin", label: "Pin project", icon: "pin" },
                  ]
                : []),
              ...(delegateTargets.length > 0
                ? [
                    {
                      id: "settle-delegates",
                      label: "Settle finished delegates",
                      icon: "circle-check",
                    },
                  ]
                : []),
              { id: "project-settings", label: "Project settings", icon: "settings" },
            ],
            position,
          ),
        );
        if (clicked._tag === "Failure") return;
        switch (clicked.value) {
          case "settle-delegates":
            void settleFinishedDelegates(delegateTargets, "project");
            return;
          case "new-thread":
            startThreadInProjectFolder(group);
            return;
          case "new-group":
          case "new-initiative": {
            const kind = clicked.value === "new-group" ? "group" : "initiative";
            setGroupCreation({ kind, project: scopeProjectRef(group.environmentId, group.id) });
            return;
          }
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

  const [renamingGroupId, setRenamingGroupId] = useState<string | null>(null);
  const [newThreadGroup, setNewThreadGroup] = useState<{
    readonly id: string;
    readonly threadKey?: string;
  } | null>(null);
  const storedThreadGroups = sidebarThreadGroupsForOrder(serverGroups.value, threadOrder);
  const threadGroups =
    newThreadGroup === null
      ? storedThreadGroups
      : addSidebarThreadGroup(storedThreadGroups, {
          ...newThreadGroup,
          name: NEW_SIDEBAR_THREAD_GROUP_NAME,
        });
  const [groupDropStore] = useState(createSidebarGroupDropStore);
  const {
    pinnedThreads,
    draggableThreadKeys,
    activeReorderableThreadKeys,
    activeThreads,
    snoozedThreads,
    settledThreads,
    snoozeNow,
    searchableThreads,
    settledVisibleCount,
    settledCount,
    olderSettledShelf,
    hiddenSettledCount,
    showMoreSettled,
    settledShelfExpanded,
    toggleSettledShelf,
    snoozedShelfExpanded,
    toggleSnoozedShelf,
    projectFolders,
    fixedSectionArrangement,
    threadGroupArrangement,
    threadGroupSections,
    threadGroupsView,
    arcLayout,
    looseThreads,
    derivedSections,
    toggleProjectFolder,
    renderedSettledThreads,
    visibleSnoozedThreads,
    familyDepthByKey,
    orderedThreadKeys,
    traversalThreadKeys,
    threadByKey,
    settledThreadKeys,
    snoozedThreadKeys,
    sectionByThreadKey,
    pinnedKeys,
    activeKeys,
    pinnedKeysById,
    activeKeysById,
  } = useSidebarThreads({
    projectScopeKey,
    scopedProjectKeys,
    serverConfigs,
    connectedEnvironmentIds,
    optimisticDrop,
    threads: listedThreads,
    delegatedUnderParent,
    routeRowThreadKey,
    automationFilter,
    remoteSubagentFilter,
    labelFilter,
    initiativeThreadKeys: initiativeFilterThreadKeys,
    groupByLabel: groupBy === "label",
    environmentScope,
    threadOrder,
    folderGroups: boringSidebarEnabled
      ? scopedProjectGroups.length === 0
        ? // An archived project keeps a folder for its active threads, below the rest.
          [...scopeGroups, ...projectGroups.filter((project) => project.archived)]
        : scopedProjectGroups
      : null,
    keepEmptyFolders: (group) =>
      scopedProjectGroups.length > 0 ||
      (group.pinned && !group.archived) ||
      group.memberProjectRefs.some((ref) =>
        groupProjectKeys.has(`${ref.environmentId}:${ref.projectId}`),
      ),
    threadGroups:
      groupBy === "named"
        ? threadGroups
        : // Ungrouped under fixed order is Named's Ungrouped without the groups.
          !designedView && groupBy === "none" && threadOrder === "fixed"
          ? { ...threadGroups, groups: [] }
          : null,
    fixedThreadOrder:
      threadOrder === "fixed" && (designedView || (groupBy !== "named" && groupBy !== "none"))
        ? threadGroups.ungroupedOrder
        : null,
    arcs: designedView
      ? {
          projections:
            view === "recent" || !initiativesEnabled ? [] : [...serverGroups.projections.values()],
          order: arcOrder,
          manualOrder: [...arcManualOrder, ...threadGroups.ungroupedOrder],
          heldOrder: heldArcOrder,
          chosenArcs,
          runStartsMove: view === "recent",
          collapsedIds: new Set(collapsedArcIds),
        }
      : null,
    renamingGroupId,
    derivedGrouping:
      groupBy === "computer" || groupBy === "provider" || groupBy === "model" || groupBy === "label"
        ? {
            sectionOf:
              groupBy === "label"
                ? undefined
                : (thread) => {
                    if (groupBy === "computer") {
                      const server = computerFilterServers.find(
                        (candidate) => candidate.environmentId === thread.environmentId,
                      );
                      const label = server?.computer ?? server?.label ?? thread.environmentId;
                      return { key: label, label };
                    }
                    const instanceId =
                      thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId;
                    const entry = providerEntriesByEnvironment
                      .get(thread.environmentId)
                      ?.get(instanceId);
                    if (groupBy === "provider") {
                      const label = entry?.displayName ?? instanceId;
                      return { key: label, label };
                    }
                    const model = entry?.models.find(
                      (candidate) => candidate.slug === thread.modelSelection.model,
                    );
                    const label = model
                      ? getTriggerDisplayModelName(model, entry?.driverKind)
                      : thread.modelSelection.model;
                    return { key: label, label };
                  },
            collapsedKeys: new Set(
              collapsedGroupBySections
                .filter((entry) => entry.startsWith(`${groupBy}:`))
                .map((entry) => entry.slice(groupBy.length + 1)),
            ),
          }
        : null,
  });
  const collapsedArcs = new Set(collapsedArcIds);
  const isArcClosed = (arc: SidebarArc<EnvironmentThreadShell>) =>
    arcFold(arc, collapsedArcs).closed;
  const toggleArc = useStableCallback((id: string) => {
    const arc = arcLayout?.entries
      .flatMap((entry) => (entry.kind === "arc" ? [entry] : entry.arcs))
      .find((candidate) => candidate.id === id);
    const key = arc ? arcFold(arc, collapsedArcs).key : id;
    setCollapsedArcIds((current) =>
      current.includes(key) ? current.filter((candidate) => candidate !== key) : [...current, key],
    );
  });
  // Opens the group and arc that close a thread in, then shows its row and marks it for a moment.
  const revealThreadRow = useStableCallback((threadKey: string) => {
    for (const entry of arcLayout?.entries ?? []) {
      const arcs = entry.kind === "arc" ? [entry] : entry.arcs;
      const arc = arcs.find(({ threads }) => threads.some((t) => threadShellKey(t) === threadKey));
      const inArea =
        entry.kind === "area" &&
        (arc !== undefined || entry.threads.some((t) => threadShellKey(t) === threadKey));
      if (inArea && collapsedArcs.has(entry.id)) toggleArc(entry.id);
      if (arc && isArcClosed(arc)) toggleArc(arc.id);
    }
    setTimeout(() => {
      const row = threadListRef.current?.querySelector<HTMLElement>(
        `li[data-thread-item="${CSS.escape(threadKey)}"]`,
      );
      row?.scrollIntoView({ block: "center" });
      row
        ?.querySelector<HTMLElement>("[data-sidebar-row]")
        ?.animate(
          [
            { boxShadow: "inset 0 0 0 2px var(--warning)" },
            { boxShadow: "inset 0 0 0 2px transparent" },
          ],
          { duration: ROW_MARK_MS, easing: "ease-in" },
        );
    }, ARC_FOCUS_DELAY_MS);
  });
  const chooseArc = useStableCallback((threadKey: string, arcId: string) =>
    setChosenArcs((current) => ({ ...current, [threadKey]: arcId })),
  );
  const goToArc = useStableCallback((arcId: string) => {
    const area = arcLayout?.entries.find(
      (entry) => entry.kind === "area" && entry.arcs.some(({ id }) => id === arcId),
    );
    if (area && collapsedArcIds.includes(area.id)) toggleArc(area.id);
    // The closing menu returns focus to its row, and an opened group has to draw first.
    setTimeout(() => {
      const heading = threadListRef.current?.querySelector<HTMLElement>(
        `[data-sidebar-row="group:${CSS.escape(arcId)}"]`,
      );
      heading?.scrollIntoView({ block: "center" });
      heading?.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
    }, ARC_FOCUS_DELAY_MS);
  });
  const shownArcIds = (arcLayout?.entries ?? []).flatMap((entry) =>
    entry.kind === "arc" ? [entry.id] : [entry.id, ...entry.arcs.map((arc) => arc.id)],
  );
  const holdReleaseRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const releaseArcOrder = useStableCallback(() => {
    clearTimeout(holdReleaseRef.current);
    if (heldArcOrder !== null) setHeldArcOrder(null);
  });
  // Rows keep their places while the pointer moves over them; a resting pointer lets go.
  const holdArcOrder = useStableCallback(() => {
    if (!designedView) return;
    clearTimeout(holdReleaseRef.current);
    holdReleaseRef.current = setTimeout(releaseArcOrder, ARC_HOLD_IDLE_MS);
    if (heldArcOrder === null) {
      setHeldArcOrder([...shownArcIds, ...looseThreads.map(threadShellKey)]);
    }
  });
  const [customizing, setCustomizing] = useState(false);
  const chooseOrder = (value: unknown) => {
    if (!designedView) {
      if (!isSidebarThreadOrder(value)) return;
      if (value === "fixed" && !fixedProjectOrder && boringSidebarEnabled) freezeProjectOrder();
      setThreadOrder(value);
      return;
    }
    const next = SIDEBAR_ORDERS.find(({ id }) => id === value);
    if (!next) return;
    // By hand starts from the order on screen, so choosing it moves nothing.
    if (next.id === "manual" && arcManualOrder.length === 0) setArcManualOrder(shownArcIds);
    setHeldArcOrder(null);
    setOrder(next.id);
  };
  const [arcDrop, setArcDrop] = useState<{
    readonly id: string;
    readonly side: "before" | "after";
  } | null>(null);
  const draggedArcRef = useRef<string | null>(null);
  const endArcDrag = useStableCallback(() => {
    draggedArcRef.current = null;
    setArcDrop(null);
  });
  const placeArc = (id: string, target: string, side: "before" | "after") => {
    setHeldArcOrder(null);
    setArcManualOrder(moveSidebarEntry(shownArcIds, id, target, side));
  };
  const startArcDrag = useStableCallback((id: string, event: DragEvent) => {
    draggedArcRef.current = id;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(ARC_DRAG_TYPE, id);
  });
  const overArc = useStableCallback((id: string, side: "before" | "after") => {
    if (draggedArcRef.current === null || draggedArcRef.current === id) return;
    if (arcDrop?.id !== id || arcDrop.side !== side) setArcDrop({ id, side });
  });
  const dropArc = useStableCallback((id: string, side: "before" | "after") => {
    const dragged = draggedArcRef.current;
    endArcDrag();
    if (dragged !== null && dragged !== id) placeArc(dragged, id, side);
  });
  const arcReorder =
    designedView && arcOrder === "manual"
      ? { onDragStart: startArcDrag, onDragOver: overArc, onDrop: dropArc, onDragEnd: endArcDrag }
      : null;
  const toggleGroupBySection = useStableCallback((key: string | null) => {
    if (key === null) return;
    const entry = `${groupBy}:${key}`;
    setCollapsedGroupBySections((current) =>
      current.includes(entry)
        ? current.filter((candidate) => candidate !== entry)
        : [...current, entry],
    );
  });
  // Edits apply to what the user sees, server-recorded groups included; membership changes go
  // back to each thread's server so other machines group it the same way. Stable so a menu
  // that resolves later edits the latest groups.
  const settingProjectSortOrder = useClientSettings((s) => s.sidebarProjectSortOrder);
  const foldersReorderable =
    boringSidebarEnabled && (fixedProjectOrder || settingProjectSortOrder === "manual");
  const setProjectOrder = useUiStateStore((store) => store.setProjectOrder);
  const [selectedFolderKeys, setSelectedFolderKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [folderDrop, setFolderDrop] = useState<{
    readonly key: string;
    readonly side: "before" | "after";
  } | null>(null);
  const folderSelectAnchorRef = useRef<string | null>(null);
  const draggedFolderKeysRef = useRef<ReadonlySet<string> | null>(null);
  const projectGroupMemberKeys = (keys: readonly string[]) => {
    const groupByKey = new Map(projectGroups.map((group) => [group.projectKey, group] as const));
    return keys.flatMap(
      (key) => groupByKey.get(key)?.memberProjects.map((member) => member.physicalProjectKey) ?? [],
    );
  };
  // Freezes the order on screen, so switching to Fixed never reshuffles the folders.
  const freezeProjectOrder = () =>
    setProjectOrder(projectGroupMemberKeys(projectGroups.map((group) => group.projectKey)));
  const selectProjectFolder = useStableCallback(
    (group: SidebarProjectSnapshot, mode: "toggle" | "range" | "clear") => {
      const key = group.projectKey;
      if (mode === "clear") {
        folderSelectAnchorRef.current = null;
        if (selectedFolderKeys.size > 0) setSelectedFolderKeys(new Set());
        return;
      }
      const anchor = folderSelectAnchorRef.current;
      const shown = (projectFolders ?? []).map((folder) => folder.group.projectKey);
      if (mode === "range" && anchor !== null && shown.includes(anchor)) {
        const [from, to] = [shown.indexOf(anchor), shown.indexOf(key)].toSorted((a, b) => a - b);
        setSelectedFolderKeys(new Set(shown.slice(from, to! + 1)));
        return;
      }
      folderSelectAnchorRef.current = key;
      const next = new Set(selectedFolderKeys);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      setSelectedFolderKeys(next);
    },
  );
  const startProjectFolderDrag = useStableCallback(
    (group: SidebarProjectSnapshot, event: DragEvent<HTMLElement>) => {
      const keys = selectedFolderKeys.has(group.projectKey)
        ? selectedFolderKeys
        : new Set([group.projectKey]);
      draggedFolderKeysRef.current = keys;
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData(PROJECT_FOLDER_DRAG_TYPE, [...keys].join("\n"));
    },
  );
  const overProjectFolder = useStableCallback(
    (group: SidebarProjectSnapshot, side: "before" | "after") => {
      const dragged = draggedFolderKeysRef.current;
      const next = dragged === null || dragged.has(group.projectKey) ? null : group.projectKey;
      if (folderDrop?.key === next && (next === null || folderDrop.side === side)) return;
      setFolderDrop(next === null ? null : { key: next, side });
    },
  );
  const endProjectFolderDrag = useStableCallback(() => {
    draggedFolderKeysRef.current = null;
    setFolderDrop(null);
  });
  const dropOnProjectFolder = useStableCallback(
    (group: SidebarProjectSnapshot, side: "before" | "after") => {
      const dragged = draggedFolderKeysRef.current;
      endProjectFolderDrag();
      if (dragged === null) return;
      const next = moveSidebarFolders(
        projectGroups.map((candidate) => candidate.projectKey),
        dragged,
        group.projectKey,
        side === "after",
      );
      if (next === null) return;
      setProjectOrder(projectGroupMemberKeys(next));
      setSelectedFolderKeys(new Set());
    },
  );
  const projectFolderReorder = foldersReorderable
    ? {
        onSelect: selectProjectFolder,
        onDragStart: startProjectFolderDrag,
        onDragOver: overProjectFolder,
        onDrop: dropOnProjectFolder,
        onDragEnd: endProjectFolderDrag,
      }
    : null;
  const setThreadGroups = useStableCallback(
    (update: (current: SidebarThreadGroups) => SidebarThreadGroups) => {
      serverGroups.update(storedThreadGroups, update(storedThreadGroups), threadOrder);
    },
  );
  // Stable for drag sensor options, which must keep their identity, yet reads the latest layout.
  const readThreadGroupArrangement = useStableCallback(() => threadGroupArrangement);
  const readFolderArrangement = useStableCallback(() => fixedSectionArrangement);
  const readArcDrag = useStableCallback(() => arcLayout !== null);
  const readSectionByThreadKey = useStableCallback(() => sectionByThreadKey);
  const toggleThreadGroup = useStableCallback((groupId: string | null) =>
    setThreadGroups((current) => toggleSidebarThreadGroup(current, groupId)),
  );
  const commitThreadGroupRename = useStableCallback((groupId: string | null, name: string) => {
    setRenamingGroupId(null);
    setNewThreadGroup(null);
    if (newThreadGroup !== null && newThreadGroup.id === groupId) {
      if (isUnnamedSidebarThreadGroup(name)) return;
      setThreadGroups((current) => {
        const next = addSidebarThreadGroup(current, { ...newThreadGroup, name: name.trim() });
        return { ...next, groups: [...current.groups, next.groups.at(-1)!] };
      });
      return;
    }
    setThreadGroups((current) => renameSidebarThreadGroup(current, groupId, name));
  });
  const cancelThreadGroupRename = useStableCallback(() => {
    setRenamingGroupId(null);
    setNewThreadGroup(null);
  });
  const createThreadGroup = (threadKey?: string) => {
    if (serverGroups.writable.size === 0 || renamingGroupId !== null) return;
    const id = randomUUID();
    setNewThreadGroup({ id, ...(threadKey === undefined ? {} : { threadKey }) });
    setRenamingGroupId(id);
  };
  const steppedThreadGroups = (
    current: SidebarThreadGroups,
    threadKey: string,
    delta: -1 | 1,
    membershipGroupId?: string,
  ): SidebarThreadGroups | null => {
    const source = groupRecordsById.get(membershipGroupId ?? "");
    const folders = readFolderArrangement();
    if (source === undefined && folders !== null)
      return stepSidebarFolderThread(current, folders, threadKey, delta, membershipGroupId);
    const arrangement = readThreadGroupArrangement() ?? projectGroupsForDrag();
    return arrangement === null
      ? null
      : stepSidebarThread(current, arrangement, threadKey, delta, source?.id);
  };
  const stepThread = (threadKey: string, delta: -1 | 1, groupRow?: string) => {
    setThreadGroups(
      (current) => steppedThreadGroups(current, threadKey, delta, groupRow) ?? current,
    );
  };
  const openThreadListContextMenu = (position: { x: number; y: number }) => {
    const api = readLocalApi();
    if (!api || serverGroups.writable.size === 0) return;
    void (async () => {
      const clicked = await settlePromise(() =>
        api.contextMenu.show(
          [{ id: "new-group", label: "New group", icon: "folder-plus" }],
          position,
        ),
      );
      if (clicked._tag === "Success" && clicked.value === "new-group") createThreadGroup();
    })();
  };
  const handleThreadGroupContextMenu = useStableCallback(
    (groupId: string | null, position: { x: number; y: number }) => {
      const api = readLocalApi();
      const record = groupRecords.find((group) => group.id === groupId);
      if (!api) return;
      const canEdit = !record || serverGroups.writable.has(record.homeProject.environmentId);
      if (!canEdit) return;
      void (async () => {
        const hasChildren = groupRecords.some((group) => group.parentId === groupId);
        const parentChoices =
          record && !hasChildren
            ? groupRecords.filter(
                (candidate) =>
                  candidate.id !== record.id &&
                  isSidebarGroupSection(candidate, initiativesEnabled) &&
                  candidate.parentId === null &&
                  candidate.homeProject.environmentId === record.homeProject.environmentId &&
                  candidate.homeProject.projectId === record.homeProject.projectId,
              )
            : [];
        const siblings = record
          ? groupRecords
              .filter(
                (group) =>
                  group.parentId === record.parentId &&
                  group.homeProject.projectId === record.homeProject.projectId &&
                  group.homeProject.environmentId === record.homeProject.environmentId &&
                  isSidebarGroupSection(group, initiativesEnabled),
              )
              .toSorted((left, right) => left.order - right.order)
          : [];
        const siblingIndex = siblings.findIndex((group) => group.id === groupId);
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            [
              ...(record &&
              initiativesEnabled &&
              record.kind === "group" &&
              record.parentId === null
                ? [{ id: "initiative", label: "Mark as arc" }]
                : []),
              ...(record?.kind === "group" && (parentChoices.length > 0 || record.parentId !== null)
                ? [
                    {
                      id: "nest",
                      label: "Move under…",
                      children: [
                        { id: "nest:root", label: "Project root" },
                        ...parentChoices.map((parent) => ({
                          id: `nest:${parent.id}`,
                          label: parent.name,
                        })),
                      ],
                    },
                  ]
                : []),
              { id: "rename", label: "Rename group", icon: "pencil" },
              {
                id: "move-up",
                label: "Move group up",
                disabled: record
                  ? siblingIndex <= 0
                  : !canMoveSidebarThreadGroup(threadGroupsView ?? threadGroups, groupId, -1),
              },
              {
                id: "move-down",
                label: "Move group down",
                disabled: record
                  ? siblingIndex === -1 || siblingIndex >= siblings.length - 1
                  : !canMoveSidebarThreadGroup(threadGroupsView ?? threadGroups, groupId, 1),
              },
              {
                id: "new-group",
                label: "New group",
                icon: "folder-plus",
                separatorBefore: true,
              },
              groupId === null
                ? {
                    id: "hide-header",
                    label: "Remove header",
                    detail: "Ungrouped threads sit above the groups",
                    separatorBefore: true,
                  }
                : {
                    id: "delete",
                    label: "Delete group",
                    detail: "Its threads keep their other group memberships.",
                    icon: "trash",
                    destructive: true,
                    separatorBefore: true,
                  },
            ],
            position,
          ),
        );
        if (clicked._tag === "Failure" || clicked.value === null) return;
        if (record) {
          const environmentId = record.homeProject.environmentId;
          const groupId = record.id;
          const choice = clicked.value;
          if (choice === "initiative") {
            void serverGroups.send(environmentId, [
              { type: "group.set-kind", groupId, kind: "initiative" },
            ]);
            return;
          }
          if (choice.startsWith("nest:")) {
            const parentId =
              parentChoices.find((parent) => `nest:${parent.id}` === choice)?.id ?? null;
            void serverGroups.send(environmentId, [
              {
                type: "group.move",
                groupId,
                parentId,
                order: groupRecords.filter((group) => group.parentId === parentId).length,
              },
            ]);
            return;
          }
        }
        switch (clicked.value) {
          case "new-group":
            if (record) setGroupCreation({ kind: "group", project: record.homeProject });
            else createThreadGroup();
            return;
          case "rename":
            setRenamingGroupId(groupId ?? UNGROUPED_RENAME_ID);
            return;
          case "move-up":
          case "move-down": {
            const delta = clicked.value === "move-up" ? -1 : 1;
            if (record) {
              const sibling = siblings[siblingIndex + delta];
              if (sibling)
                void serverGroups.send(record.homeProject.environmentId, [
                  {
                    type: "group.move",
                    groupId: record.id,
                    parentId: record.parentId,
                    order: sibling.order,
                  },
                ]);
            } else {
              setThreadGroups((current) => moveSidebarThreadGroup(current, null, delta));
            }
            return;
          }
          case "hide-header":
            setThreadGroups((current) => setSidebarUngroupedHeader(current, false));
            return;
          case "delete":
            if (groupId !== null)
              setThreadGroups((current) => deleteSidebarThreadGroup(current, groupId));
            return;
        }
      })();
    },
  );

  // Ranked across environments as the palette ranks them, so one
  // environment's list does not sit above another's better matches; rows
  // already shown keep their places while slower environments answer.
  const threadByMatchKey =
    threadSearch.matches.length === 0
      ? null
      : new Map(
          searchableThreads.map((thread) => [
            threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
            thread,
          ]),
        );
  const rankedServerMatches =
    threadByMatchKey === null
      ? []
      : rankMessageMatches(
          threadSearch.matches,
          (match) => {
            const thread = threadByMatchKey.get(threadSearchMatchKey(match));
            return thread ? threadSearchSubject(thread, null) : undefined;
          },
          foldSearchQuery(threadSearchQuery),
          // oxlint-disable-next-line react/purity -- Recency ranking samples the clock when the search matches change; the compiler recomputes it only then.
          Date.now(),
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
  );
  if (messageOrder !== shownMessageOrder) setShownMessageOrder(messageOrder);
  const { titleMatches: threadTitleResults, contentMatches: threadContentResults } =
    searchSidebarThreads(searchableThreads, threadSearchQuery, new Set(messageOrder.keys));
  const threadSearchResults = [...threadTitleResults, ...threadContentResults];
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
  const threadSearchResultKeys = threadSearchResults.map((thread) =>
    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
  );

  // The highlight follows its thread, so rows that arrive late do not move
  // it under Enter; a new query starts at the top.
  const activeSearchResultIndex = Math.max(
    0,
    searchHighlightKey === null ? 0 : threadSearchResultKeys.indexOf(searchHighlightKey),
  );
  const setActiveSearchResultIndex = (index: number | ((index: number) => number)) =>
    setSearchHighlightKey(
      threadSearchResultKeys[
        typeof index === "function" ? index(activeSearchResultIndex) : index
      ] ?? null,
    );
  const moveSearchHighlight = (step: 1 | -1) => {
    const count = threadSearchResults.length;
    setActiveSearchResultIndex((activeSearchResultIndex + step + count) % count);
  };

  const orderedThreadKeysRef = useRef(orderedThreadKeys);
  const traversalThreadKeysRef = useRef(traversalThreadKeys);
  // Read changing maps/sets through refs so streamed events preserve row callbacks.
  const threadByKeyRef = useRef(threadByKey);
  const settledThreadKeysRef = useRef(settledThreadKeys);
  const snoozedThreadKeysRef = useRef(snoozedThreadKeys);

  const { jumpLabelByKey, positionLabelByKey } = (() => {
    const labels = new Map<string, string>();
    const positions = new Map<string, string>();
    for (const [index, threadKey] of orderedThreadKeys.entries()) {
      const jumpCommand = threadJumpCommandForIndex(index);
      if (!jumpCommand) break;
      positions.set(threadKey, String(index + 1));
      const label = shortcutLabelForCommand(keybindings, jumpCommand);
      if (label) labels.set(threadKey, label);
    }
    return { jumpLabelByKey: labels, positionLabelByKey: positions };
  })();

  const navigateToThread = (threadRef: ScopedThreadRef) => {
    if (useThreadSelectionStore.getState().selectedThreadKeys.size > 0) {
      clearSelection();
    }
    setSelectionAnchor(scopedThreadKey(threadRef));
    if (isMobile) {
      setOpenMobile(false);
    }
    return router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(threadRef),
    });
  };

  const handleThreadFileDrop = async (threadRef: ScopedThreadRef, files: File[]) => {
    const dropId = queuePendingFileDrop({ threadRef, files });
    const landedBefore =
      router.buildLocation({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(threadRef),
      }).pathname === router.state.location.pathname;
    if (landedBefore) return;

    try {
      await navigateToThread(threadRef);
      const landed =
        router.buildLocation({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(threadRef),
        }).pathname === router.state.location.pathname;
      if (!landed) clearPendingFileDrop(dropId);
    } catch {
      clearPendingFileDrop(dropId);
    }
  };

  const navigateToDraft = (draftId: DraftId) => {
    clearSelection();
    if (isMobile) {
      setOpenMobile(false);
    }
    void router.navigate({ to: "/draft/$draftId", params: { draftId } });
  };

  const clearThreadSearch = () => {
    setThreadSearchQuery("");
    setSearchHighlightKey(null);
  };
  const advanceOutlineOnClick = (event: ReactMouseEvent) => {
    if (
      event.detail === 1 &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey
    ) {
      setActiveOutlineColor((color) => (color === "green" ? "yellow" : "green"));
    }
  };
  const selectThreadSearchResult = (thread: EnvironmentThreadShell, event?: ReactMouseEvent) => {
    if (event) advanceOutlineOnClick(event);
    const ref = scopeThreadRef(thread.environmentId, thread.id);
    // A row listed for a message match opens find on it, as the palette does.
    const match = threadSearchMatchByKey.get(
      threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
    );
    const query = threadSearch.query;
    clearThreadSearch();
    navigateToThread(ref);
    if (match) openThreadFindOnQuery(scopedThreadKey(ref), findForMessageMatch(match, query));
  };
  const handleThreadSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape" && isSearchingThreads) {
      event.preventDefault();
      event.stopPropagation();
      clearThreadSearch();
      return;
    }
    if (threadSearchResults.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveSearchHighlight(1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      moveSearchHighlight(-1);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const result = threadSearchResults[activeSearchResultIndex];
      if (result) selectThreadSearchResult(result);
    }
  };

  // The ref write stops the compiler memoizing this, and every row receives it.
  const startThreadRename = useStableCallback((threadRef: ScopedThreadRef, title: string) => {
    if (!readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)) return;
    setRenamingThreadRef(threadRef);
    setRenamingTitle(title);
    renamingOriginalTitleRef.current = title;
  });
  const openArcThread = useStableCallback((thread: EnvironmentThreadShell) =>
    navigateToThread(scopeThreadRef(thread.environmentId, thread.id)),
  );
  const openArcNeed = useStableCallback((thread: EnvironmentThreadShell) => {
    openArcThread(thread);
    if ((thread.waitingCounts?.question ?? 0) > 0) {
      openThreadQuestions(scopeThreadRef(thread.environmentId, thread.id), true);
    }
  });
  const handleArcContextMenu = useStableCallback(
    (arc: SidebarArc<EnvironmentThreadShell>, position: { x: number; y: number }) => {
      const api = readLocalApi();
      if (!api) return;
      const siblings =
        arcLayout?.entries.some((entry) => entry.id === arc.id) === true
          ? arcLayout.entries.map((entry) => entry.id)
          : (arcLayout?.entries.flatMap((entry) =>
              entry.kind === "area" && entry.arcs.some(({ id }) => id === arc.id)
                ? entry.arcs.map(({ id }) => id)
                : [],
            ) ?? []);
      const index = siblings.indexOf(arc.id);
      void (async () => {
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            [
              { id: "open", label: "Open arc" },
              { id: "only", label: "Show only this arc" },
              ...(arcReorder === null
                ? []
                : [
                    { id: "up", label: "Move up", disabled: index <= 0, separatorBefore: true },
                    { id: "down", label: "Move down", disabled: index >= siblings.length - 1 },
                  ]),
            ],
            position,
          ),
        );
        if (clicked._tag === "Failure") return;
        switch (clicked.value) {
          case "open":
            openInitiative(arc.group.homeProject.environmentId, arc.id);
            return;
          case "only":
            setInitiativeFilter(arc.id);
            return;
          case "up":
            placeArc(arc.id, siblings[index - 1]!, "before");
            return;
          case "down":
            placeArc(arc.id, siblings[index + 1]!, "after");
            return;
        }
      })();
    },
  );
  const cancelThreadRename = () => setRenamingThreadRef(null);
  const commitThreadRename = (threadRef: ScopedThreadRef, title: string) => {
    const originalTitle = renamingOriginalTitleRef.current;
    void (async () => {
      if (!readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)) return;
      const trimmed = title.trim();
      setRenamingThreadRef(null);
      if (trimmed.length === 0) {
        toastManager.add({ type: "warning", title: "Thread title cannot be empty" });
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
            title: "Failed to rename thread",
            description: error instanceof Error ? error.message : "An error occurred.",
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
    if (isModClick) {
      event.preventDefault();
      toggleThreadSelection(threadKey);
      return;
    }
    if (event.shiftKey) {
      event.preventDefault();
      rangeSelectTo(threadKey, orderedThreadKeysRef.current);
      return;
    }
    if (isTrailingDoubleClick(event.detail)) {
      return;
    }
    advanceOutlineOnClick(event);
    navigateToThread(threadRef);
  };
  const handleThreadClickStable = useStableCallback(handleThreadClick);

  // Snapshot navigation before partition mutation; background parks use a null plan.
  const planForwardNavigation = (
    threadKey: string,
    coParkingKeys?: ReadonlySet<string>,
  ): (() => void) | null => {
    if (readRouteThreadKey(router) !== threadKey) return null;
    const shell = threadByKeyRef.current.get(threadKey);
    const orderedKeys = traversalThreadKeysRef.current;
    const settledKeys = settledThreadKeysRef.current;
    const snoozedKeys = snoozedThreadKeysRef.current;
    const currentIndex = orderedKeys.indexOf(threadKey);
    const nextCardKey =
      currentIndex === -1
        ? null
        : ([...orderedKeys.slice(currentIndex + 1), ...orderedKeys.slice(0, currentIndex)].find(
            (key) => !settledKeys.has(key) && !snoozedKeys.has(key) && !coParkingKeys?.has(key),
          ) ?? null);
    const nextThread = nextCardKey ? threadByKeyRef.current.get(nextCardKey) : null;
    return nextThread
      ? () => navigateToThread(scopeThreadRef(nextThread.environmentId, nextThread.id))
      : shell
        ? () => void handleNewThread(scopeProjectRef(shell.environmentId, shell.projectId))
        : () => void router.navigate({ to: "/" });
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
      const result = await settleThread(threadRef);
      settlingThreadKeysRef.current.delete(threadKey);
      if (result._tag === "Failure") {
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: "Failed to settle thread",
              description: error instanceof Error ? error.message : "An error occurred.",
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
      }
    })();
  };
  const attemptSettleStable = useStableCallback(attemptSettle);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- registers this sidebar's settle handler in the module-level settleAndAdvance registry
  useEffect(() => registerSettleAndAdvance(attemptSettleStable), [attemptSettleStable]);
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
            title: "Failed to un-settle thread",
            description: error instanceof Error ? error.message : "An error occurred.",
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
            title: "Failed to wake thread",
            description: error instanceof Error ? error.message : "An error occurred.",
          }),
        );
      }
    })();
  };
  const restrictBelowPins: Modifier = (args) =>
    restrictBelowSidebarLabel(args, dragLabelOffsetRef.current);
  const dndModifiers = [
    restrictToVerticalAxis,
    restrictBelowPins,
    restrictToFirstScrollableAncestor,
  ];
  const attachListMotionRef = (node: HTMLUListElement) => {
    threadListRef.current = node;
    const motion = createSidebarListMotion(node);
    listMotionRef.current = motion;
    motion.update(false);
    const shiftGuard = createSidebarShiftGuard(node);
    shiftGuardRef.current = shiftGuard;
    return () => {
      // Search can remove the list while Sidebar stays mounted. Cancel the active drag when its rows disappear.
      dragSensorRef.current?.cancel();
      motion.dispose();
      shiftGuard.dispose();
      if (listMotionRef.current === motion) listMotionRef.current = null;
      if (shiftGuardRef.current === shiftGuard) shiftGuardRef.current = null;
      if (threadListRef.current === node) threadListRef.current = null;
    };
  };

  const attachTreeRef = useStableCallback((node: HTMLUListElement) => {
    const detachMotion = attachListMotionRef(node);
    const detachTree = attachSidebarTree(node);
    return () => {
      detachTree?.();
      detachMotion();
    };
  });

  // Folder and group rows hold still; a drop indicator shows where they land. Folder rows only
  // reorder under fixed order, and otherwise just drag out to the composer.
  const projectGroupArrangement =
    projectFolders === null || threadGroups.groups.length === 0
      ? null
      : arrangeSidebarThreadGroups(
          threadGroups,
          activeThreads.map((thread) => [threadShellKey(thread)]),
          {
            hideEmptyGroups: false,
          },
        );
  const projectGroupsForDrag = useStableCallback(() => projectGroupArrangement);
  const isGroupDrag =
    threadGroupSections !== null ||
    fixedSectionArrangement !== null ||
    arcLayout !== null ||
    projectGroupArrangement !== null;
  const isContextDrag =
    projectFolders !== null ||
    derivedSections !== null ||
    isGroupDrag ||
    dragState?.contextDrag === true ||
    dragState?.activeSection === "working";
  const dragTargetSection = isContextDrag ? null : (dragState?.targetSection ?? null);
  const finishThreadDrag = (started: boolean) => {
    dragSensorRef.current = null;
    contextDragKeyRef.current = null;
    draggedGroupIdRef.current = null;
    dragScrollRef.current = null;
    endThreadContextDrag();
    if (started) {
      listMotionRef.current?.release();
      setDragState(null);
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
    const selected = useThreadSelectionStore.getState().selectedThreadKeys;
    const keys = selected.has(key) ? [...selected] : [key];
    return keys.flatMap((candidate) => {
      const ref = parseScopedThreadKey(candidate);
      return ref ? [ref] : [];
    });
  };
  const pointerOutsideThreadList = (point: { x: number; y: number }) => {
    // Search results replace the thread list, so only one of them is mounted.
    const bounds = (threadListRef.current ?? searchResultsListRef.current)?.getBoundingClientRect();
    return bounds !== undefined && (point.x < bounds.left || point.x > bounds.right);
  };
  // The path out of the list often crosses dnd-kit's edge zone, which autoscrolls the sidebar.
  const restoreDragScroll = () => {
    const scroll = dragScrollRef.current;
    if (scroll && scroll.viewport.scrollTop !== scroll.top) scroll.viewport.scrollTop = scroll.top;
  };
  // Row offsets within the list change only when it re-renders, which clears this cache, so a
  // drag reads the DOM once instead of every row on every move.
  const measureGroupGeometry = (
    list: HTMLElement,
    arrangement: SidebarThreadGroupArrangement,
  ): SidebarGroupGeometry => {
    const listTop = list.getBoundingClientRect().top;
    const grouped = new Set(
      [...arrangement.groups.flatMap((entry) => entry.families), ...arrangement.ungrouped].flat(),
    );
    const sections = readSectionByThreadKey();
    const rows: SidebarGroupHitRow[] = [];
    const pinnedRows: Array<{ key: string; top: number; bottom: number }> = [];
    for (const element of list.querySelectorAll<HTMLElement>(
      "li[data-sidebar-group-header], li[data-thread-item], li[data-sidebar-group-end]",
    )) {
      const bounds = element.getBoundingClientRect();
      const top = bounds.top - listTop;
      const bottom = bounds.bottom - listTop;
      const { sidebarGroupHeader, sidebarGroupEnd, threadItem, threadGroup } = element.dataset;
      const group = arrangement.groups.find(({ group }) => group.id === threadGroup);
      const membership = group?.group.id ?? null;
      if (threadItem !== undefined) {
        if (grouped.has(threadItem))
          rows.push({ kind: "thread", key: threadItem, groupId: membership, top, bottom });
        else if (sections.get(threadItem) === "pinned")
          pinnedRows.push({ key: threadItem, top, bottom });
        continue;
      }
      const id = sidebarGroupHeader ?? sidebarGroupEnd ?? "";
      rows.push({
        kind: sidebarGroupHeader !== undefined ? "header" : "end",
        groupId: id === "" ? null : id,
        top,
        bottom,
      });
    }
    const settled = list.querySelector('[data-testid="sidebar-settled-header"]');
    const arcsStart = list.querySelector("[data-sidebar-arcs-start]");
    return {
      rows,
      pinnedRows,
      activeTop:
        arcsStart === null
          ? (rows.find((row) => row.kind === "header")?.top ?? Number.POSITIVE_INFINITY)
          : arcsStart.getBoundingClientRect().top - listTop + ARC_PIN_REACH_PX,
      settledTop: settled === null ? null : settled.getBoundingClientRect().top - listTop,
    };
  };
  // Outside the groups the pointer may be over Pinned or Settled; dnd-kit gets no target there
  // either, since its target changing re-renders every row.
  const readShelfDrop = (
    geometry: SidebarGroupGeometry,
    listY: number,
    draggedKey: string,
  ): SidebarShelfDrop | null => {
    const hit = resolveSidebarShelfHit({
      y: listY,
      listTop: 0,
      firstGroupTop: geometry.activeTop,
      pinnedRows: geometry.pinnedRows,
      pinnedHeaderId: sidebarMarkerId("pinned-header"),
      settledTop: geometry.settledTop,
      settledHeaderId: sidebarMarkerId("settled-header"),
    });
    const from = readSectionByThreadKey().get(draggedKey);
    if (hit === null) {
      // Arcs place threads themselves, so anywhere among them only brings one back to Active.
      return readArcDrag() && from !== undefined && from !== "active" && listY >= geometry.activeTop
        ? {
            section: "active",
            overId: sidebarMarkerId("active-placeholder"),
            verb: resolveSidebarDropVerb(from, "active"),
          }
        : null;
    }
    return { ...hit, verb: from === undefined ? null : resolveSidebarDropVerb(from, hit.section) };
  };
  const updateGroupDrop = (y: number) => {
    groupDropStore.setPointerY(y);
    const list = threadListRef.current;
    const folders = readFolderArrangement();
    const projectGroups = projectGroupsForDrag();
    const namedGroups = readThreadGroupArrangement();
    const arrangement =
      namedGroups ?? projectGroups ?? folders ?? (readArcDrag() ? NO_GROUP_ARRANGEMENT : null);
    const draggedKey = contextDragKeyRef.current;
    if (list === null || arrangement === null || draggedKey === null) {
      groupDropStore.set(null);
      groupDropStore.setShelf(null);
      return;
    }
    let geometry = groupDropStore.geometry();
    if (geometry === null) {
      geometry = measureGroupGeometry(list, arrangement);
      groupDropStore.setGeometry(geometry);
    }
    const listY = y - list.getBoundingClientRect().top;
    // Among arcs, a thread from another section only comes back to Active, and the top is Pinned's.
    const inArcs =
      !readArcDrag() ||
      (readSectionByThreadKey().get(draggedKey) === "active" && listY >= geometry.activeTop);
    const hit = inArcs ? resolveSidebarGroupHit(geometry.rows, listY) : null;
    // Folders take no shelf drops: pinning or settling from them is left to the menu.
    groupDropStore.setShelf(
      hit === null && (folders === null || readArcDrag())
        ? readShelfDrop(geometry, listY, draggedKey)
        : null,
    );
    const groupHit =
      projectGroups !== null &&
      hit?.groupId &&
      projectGroups.groups.some(({ group }) => group.id === hit.groupId);
    const target =
      hit === null
        ? null
        : groupHit || namedGroups !== null || folders === null
          ? resolveSidebarGroupDrop(arrangement, draggedKey, hit, draggedGroupIdRef.current)
          : resolveSidebarFolderDrop(folders, draggedKey, hit, draggedGroupIdRef.current);
    const anchor =
      target === null
        ? undefined
        : (geometry.rows.find(
            (row) =>
              row.kind === "thread" &&
              row.key === target.beforeKey &&
              (row.groupId === target.groupId ||
                // Folder rows name no section, or a named group; a label's second copy names its own.
                (!groupHit &&
                  folders !== null &&
                  !folders.groups.some(({ group }) => group.id === row.groupId))),
          ) ?? geometry.rows.find((row) => row.kind === "end" && row.groupId === target.groupId));
    if (target === null || anchor === undefined) {
      groupDropStore.set(null);
      return;
    }
    // Rows sit 1px apart, so the line centres in the gap above the anchor.
    groupDropStore.set({ top: anchor.top - 0.5, target });
  };
  const followGroupDropOnScroll = useStableCallback(() => {
    const y = groupDropStore.pointerY();
    if (y !== null) updateGroupDrop(y);
  });
  const isDraggingThread = dragState !== null;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- a wheel scroll moves rows under a still pointer, so a group drag recomputes its drop on scroll too
  useEffect(() => {
    if (!isGroupDrag || !isDraggingThread) return;
    const viewport = threadListRef.current?.closest('[data-slot="scroll-area-viewport"]');
    if (!viewport) return;
    viewport.addEventListener("scroll", followGroupDropOnScroll, { passive: true });
    return () => viewport.removeEventListener("scroll", followGroupDropOnScroll);
  }, [isGroupDrag, isDraggingThread, followGroupDropOnScroll]);
  const moveThreadContextDrag = (point: { x: number; y: number }) => {
    // Search results cannot reorder, so their context preview starts inside the list.
    const contextDrag = searchResultsListRef.current !== null || pointerOutsideThreadList(point);
    setDragState((current) =>
      current === null || current.contextDrag === contextDrag
        ? current
        : { ...current, contextDrag },
    );
    if (!contextDrag) {
      endThreadContextDrag();
      updateGroupDrop(point.y);
      return false;
    }
    groupDropStore.set(null);
    groupDropStore.setShelf(null);
    groupDropStore.setPointerY(null);
    restoreDragScroll();
    const threads = contextDragThreads();
    const threadRef = parseScopedThreadKey(contextDragKeyRef.current ?? "");
    const title = (threadRef && readThreadShell(threadRef)?.title.trim()) || "Thread";
    moveThreadContextDragGhost(point, { title, count: threads.length }, threads);
    return true;
  };
  const dropThreadContextDrag = (point: { x: number; y: number }) => {
    if (!pointerOutsideThreadList(point)) return false;
    restoreDragScroll();
    dropThreadContext(point, contextDragThreads());
    return true;
  };
  // useSensor memoizes options identity; fresh options rebuild DndContext and every sortable row.
  const onSensorAttach = useStableCallback(attachDragSensor);
  const onSensorFinish = useStableCallback(finishThreadDrag);
  const onSensorMove = useStableCallback(moveThreadContextDrag);
  const onSensorDrop = useStableCallback(dropThreadContextDrag);
  const pointerSensorOptions = {
    distance: SIDEBAR_DRAG_DISTANCE,
    onAttach: onSensorAttach,
    onFinish: onSensorFinish,
    onMove: onSensorMove,
    onDrop: onSensorDrop,
  };
  const dndSensors = useSensors(useSensor(SidebarPointerSensor, pointerSensorOptions));
  const sectionByThreadKeyRef = useRef(sectionByThreadKey);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- publishes committed list data to refs read by stable drag and sweep callbacks
  useLayoutEffect(() => {
    projectGroupsRef.current = projectGroups;
    orderedThreadKeysRef.current = orderedThreadKeys;
    traversalThreadKeysRef.current = traversalThreadKeys;
    threadByKeyRef.current = threadByKey;
    settledThreadKeysRef.current = settledThreadKeys;
    snoozedThreadKeysRef.current = snoozedThreadKeys;
    sectionByThreadKeyRef.current = sectionByThreadKey;
  });
  const startActionSweep = useStableCallback(
    (threadRef: ScopedThreadRef, action: SidebarSweepAction, event: PointerEvent) => {
      const originKey = scopedThreadKey(threadRef);
      const originSection = sectionByThreadKeyRef.current.get(originKey);
      const canApply = (key: string) => {
        const thread = threadByKeyRef.current.get(key);
        return (
          thread !== undefined &&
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
  const attemptPin = (threadRef: ScopedThreadRef) => {
    void (async () => {
      const result = await pinThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Failed to pin thread",
            description: error instanceof Error ? error.message : "An error occurred.",
          }),
        );
      }
    })();
  };
  const attemptUnpin = (threadRef: ScopedThreadRef) => {
    void (async () => {
      const result = await confirmAndUnpinThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Failed to unpin thread",
            description: error instanceof Error ? error.message : "An error occurred.",
          }),
        );
      }
    })();
  };

  const handleThreadDragStart = (event: DragStartEvent) => {
    groupDropStore.set(null);
    groupDropStore.setPointerY(null);
    groupDropStore.setGeometry(null);
    groupDropStore.setShelf(null);
    const draggedThreadKey: unknown = event.active.data.current?.threadKey;
    const activeKey =
      typeof draggedThreadKey === "string" ? draggedThreadKey : String(event.active.id);
    contextDragKeyRef.current = activeKey;
    const sourceId: unknown = event.active.data.current?.membershipGroupId;
    draggedGroupIdRef.current = typeof sourceId === "string" ? sourceId : null;
    const activeSection = sectionByThreadKey.get(activeKey);
    if (activeSection === undefined) return;
    listMotionRef.current?.suspend();
    const list = threadListRef.current;
    const viewport = list?.closest('[data-slot="scroll-area-viewport"]');
    dragScrollRef.current = viewport ? { viewport, top: viewport.scrollTop } : null;
    const header = list?.querySelector<HTMLElement>('[data-testid="sidebar-pinned-header"]');
    if (list && header) {
      const listRect = list.getBoundingClientRect();
      const scale = list.offsetWidth > 0 ? listRect.width / list.offsetWidth : 1;
      dragLabelOffsetRef.current =
        header.getBoundingClientRect().top - listRect.top + SIDEBAR_DRAG_LABEL_HEIGHT * scale;
    } else {
      dragLabelOffsetRef.current = 0;
    }
    setDragState({
      activeKey,
      activeSection,
      targetSection: activeSection,
      contextDrag: false,
      occurredAt: new Date().toISOString(),
      activationY:
        event.activatorEvent instanceof PointerEvent ? event.activatorEvent.clientY : null,
    });
  };
  const commonPlace = commonThreadPlace(
    threads.filter((thread) => activeKeys.includes(threadShellKey(thread))),
  );
  const hasProjectFolders = projectFolders !== null && projectFolders.length > 0;
  const sidebarListItemsFresh = ((): readonly SidebarListItem[] => {
    const rowsOf = (
      list: readonly EnvironmentThreadShell[],
      section: SidebarSection,
    ): SidebarListItem[] =>
      list.map((thread) => {
        const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
        return { kind: "thread", key, section };
      });
    // Boring mode keeps a pinned open project or one the user filtered to, so it can start a thread.
    if (
      !hasProjectFolders &&
      pinnedThreads.length + activeThreads.length + snoozedThreads.length + settledCount === 0
    ) {
      return [];
    }
    const items: SidebarListItem[] = [{ kind: "marker", marker: "pinned-header" }];
    const pinnedRows = rowsOf(pinnedThreads, "pinned");
    items.push(...pinnedRows);
    items.push({ kind: "marker", marker: "pinned-divider" });
    const activeRows = rowsOf(activeThreads, "active");
    items.push({ kind: "marker", marker: "active-placeholder" });
    items.push(...activeRows);
    if (snoozedThreads.length > 0) {
      items.push({ kind: "marker", marker: "snoozed-header" });
      items.push(...rowsOf(visibleSnoozedThreads, "snoozed"));
    }
    items.push({ kind: "marker", marker: "settled-header" });
    const settledRows = rowsOf(renderedSettledThreads, "settled");
    items.push({ kind: "marker", marker: "settled-placeholder" });
    items.push(...settledRows);
    return items;
  })();
  // Preserve the list while streamed updates leave order unchanged to retain row memoization.
  const sidebarListItemsKey = sidebarListItemsFresh
    .map((item) => (item.kind === "thread" ? item.section + ":" + item.key : item.marker))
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
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- cancels the dnd-kit drag sensor when the dragged row leaves the list
  useEffect(() => {
    if (
      dragState !== null &&
      !sidebarListItems.some((item) => item.kind === "thread" && item.key === dragState.activeKey)
    ) {
      cancelThreadDrag();
    }
  }, [cancelThreadDrag, dragState, sidebarListItems]);
  // Only order, section, or draft changes need layout reads and motion.
  const listMotionLayoutKey = [
    sidebarListItemsKey,
    projectFolders
      ?.map((folder) => `${folder.group.projectKey}:${folder.threads.length}`)
      .join("\n") ?? "",
    threadGroupSections
      ?.map((group) => `${group.groupId}:${group.threads.map(threadShellKey).join(",")}`)
      .join("\n") ?? "",
    arcLayout === null ? "" : arcRowKeys(arcLayout, looseThreads, collapsedArcIds),
    derivedSections
      ?.map((section) => `${section.key}:${section.threads.map(threadShellKey).join(",")}`)
      .join("\n") ?? "",
    visibleDraftSessionCount,
    routeDraftIdForRows ?? "",
  ].join("\0");
  const listMotionAnimate =
    dragState === null && sidebarListItems.length + visibleDraftSessionCount > 0;
  // Cache on both fields so layout-key changes trigger the effect even when animate is unchanged.
  const listMotionPass = { layoutKey: listMotionLayoutKey, animate: listMotionAnimate };
  const shelfExpansionKey = [snoozedShelfExpanded, settledShelfExpanded].join(":");
  const previousShelfExpansionKeyRef = useRef(shelfExpansionKey);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- records moved rows and updates list motion after each layout-affecting commit
  useLayoutEffect(() => {
    shiftGuardRef.current?.update();
    groupDropStore.setGeometry(null);
    // Shelf rows would travel over stationary headers below the bottom-anchored shelf.
    const shelvesUnchanged = previousShelfExpansionKeyRef.current === shelfExpansionKey;
    previousShelfExpansionKeyRef.current = shelfExpansionKey;
    listMotionRef.current?.update(listMotionPass.animate && shelvesUnchanged);
  }, [listMotionPass, shelfExpansionKey, groupDropStore]);
  const handleThreadDragOver = (event: DragOverEvent) => {
    if (isGroupDrag) return;
    const target = event.over
      ? resolveSidebarDropTarget(sidebarListItems, String(event.active.id), String(event.over.id))
      : null;
    setDragState((current) =>
      current === null || current.activeKey !== String(event.active.id)
        ? current
        : { ...current, targetSection: target?.section ?? null },
    );
  };
  const sortableIds = sidebarListItems.map(sidebarListItemId);
  // Keep non-drag orders constant to preserve sorting strategy and row identity during streaming.
  const { settledOrder: draggedSettledOrder, activeOrder: draggedActiveOrder } =
    dragState === null
      ? NO_DRAGGED_ORDERS
      : resolveDraggedOrders({
          drag: dragState,
          threadByKey,
          settledThreads,
          activeThreads,
          threadOrder,
        });
  const sidebarSortingStrategy = createSidebarSortingStrategy({
    items: sidebarListItems,
    enabled: !isContextDrag,
    boundaryLabelHeight: SIDEBAR_DRAG_LABEL_HEIGHT,
    settledOrder: draggedSettledOrder,
    ...(draggedActiveOrder === undefined ? {} : { activeOrder: draggedActiveOrder }),
    settledExpanded: settledShelfExpanded,
    settledVisibleCount,
    routeThreadKey: routeRowThreadKey,
    snoozedThreadCount: snoozedThreads.length,
  });
  const draggedThreadKey = dragState?.activeKey;
  const draggedFromSection = dragState?.activeSection;
  const dragActivationY = dragState?.activationY;
  const dndCollisionDetection = (() => {
    // Group drags find their drop from the pointer, so dnd-kit's target never changes.
    if (isGroupDrag) return NO_COLLISIONS;
    if (draggedThreadKey === undefined || draggedFromSection === undefined)
      return createSidebarCollisionDetection(() => true);
    const source = threadByKey.get(draggedThreadKey);
    if (source === undefined) return createSidebarCollisionDetection(() => false);
    return createSidebarCollisionDetection(
      (id) => {
        const target = resolveSidebarDropTarget(sidebarListItems, draggedThreadKey, id);
        if (target === null) return false;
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
            reorderableKeys: draggableThreadKeys,
            activeOrder: activeKeys,
            activeKeysById,
            activeReorderableKeys: activeReorderableThreadKeys,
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
    const eventThreadKey: unknown = event.active.data.current?.threadKey;
    const eventGroupId: unknown = event.active.data.current?.membershipGroupId;
    const draggedThreadKey =
      typeof eventThreadKey === "string" ? eventThreadKey : String(event.active.id);
    let overId = event.over === null ? null : String(event.over.id);
    let placedInGroups = false;
    if (isGroupDrag) {
      const drop = groupDropStore.get();
      overId = groupDropStore.shelf()?.overId ?? null;
      groupDropStore.set(null);
      groupDropStore.setShelf(null);
      const arrangement = threadGroupArrangement ?? projectGroupArrangement;
      const folder =
        drop === null
          ? undefined
          : fixedSectionArrangement?.groups.find((entry) => entry.group.id === drop.target.groupId);
      if (drop !== null && folder !== undefined) {
        const key = draggedThreadKey;
        const heads = new Set(folder.families.map((family) => family[0]!));
        const selected = useThreadSelectionStore.getState().selectedThreadKeys;
        // Selected threads in the same folder move with it as one block.
        const keys = selected.has(key)
          ? orderedThreadKeys.filter(
              (candidate) => candidate === key || (selected.has(candidate) && heads.has(candidate)),
            )
          : [key];
        setHeldArcOrder(null);
        setThreadGroups((current) =>
          placeSidebarFolderThreads(current, folder.families, keys, drop.target.beforeKey),
        );
        return;
      }
      if (
        drop !== null &&
        arrangement !== null &&
        (threadGroupArrangement !== null || drop.target.groupId !== null)
      ) {
        const key = draggedThreadKey;
        // A drag that starts on a selected Active thread carries the other selected Active ones.
        const selected = useThreadSelectionStore.getState().selectedThreadKeys;
        const keys = selected.has(key)
          ? orderedThreadKeys.filter(
              (candidate) =>
                candidate === key ||
                (selected.has(candidate) &&
                  sectionByThreadKey.get(candidate) === "active" &&
                  // A fork moves with its family's head, never on its own.
                  (familyDepthByKey.get(candidate) ?? 0) === 0),
            )
          : [key];
        const destination = groupRecords.find((group) => group.id === drop.target.groupId);
        const draggedRef = parseScopedThreadKey(key);
        const sourceGroupId = typeof eventGroupId === "string" ? eventGroupId : null;
        const adding = event.activatorEvent instanceof MouseEvent && event.activatorEvent.altKey;
        const leaving = adding ? null : sourceGroupId;
        // Ungrouped to Ungrouped changes only this browser's order, so it needs no group grant.
        const localMove = drop.target.groupId === null && leaving === null;
        if (
          !draggedRef ||
          (!localMove &&
            (!serverGroups.writable.has(draggedRef.environmentId) ||
              (destination && destination.homeProject.environmentId !== draggedRef.environmentId)))
        )
          return;
        setThreadGroups((current) =>
          placeSidebarThreads(
            current,
            arrangement,
            localMove
              ? keys
              : keys.filter(
                  (candidate) =>
                    parseScopedThreadKey(candidate)?.environmentId === draggedRef.environmentId,
                ),
            drop.target,
            leaving,
          ),
        );
        if (sectionByThreadKey.get(key) === "active") return;
        placedInGroups = true;
      }
    }
    if (projectFolders !== null || derivedSections !== null) return;
    const activeKey = draggedThreadKey;
    const activeSection = sectionByThreadKey.get(activeKey);
    // A thread placed into the groups from another section still has to join Active.
    const target = placedInGroups
      ? { section: "active" as const, pinnedOrder: pinnedKeys, activeOrder: activeKeys }
      : overId === null
        ? null
        : resolveSidebarDropTarget(sidebarListItems, activeKey, overId);
    const activeThread = threadByKey.get(activeKey);
    if (activeSection === undefined || target === null || activeThread === undefined) return;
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
      reorderableKeys: draggableThreadKeys,
      activeOrder: activeKeys,
      activeKeysById,
      activeReorderableKeys: activeReorderableThreadKeys,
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
      keysAtDrop: target.section === "active" ? activeKeysById : pinnedKeysById,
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
              description: error instanceof Error ? error.message : "An error occurred.",
            }),
          );
        }
        return false;
      };
      switch (plan.kind) {
        case "settle": {
          settlingThreadKeysRef.current.add(activeKey);
          const navigateAfterSettle = planForwardNavigation(activeKey);
          const settled = await run(settleThread(threadRef), "Failed to settle thread").finally(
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
          return;
        }
        case "move-active":
          if (plan.unpin && !(await run(unpinThread(threadRef), "Failed to unpin thread"))) return;
          if (
            plan.unsettle &&
            !(await run(unsettleThread(threadRef), "Failed to un-settle thread"))
          )
            return;
          if (plan.unsnooze && !(await run(unsnoozeThread(threadRef), "Failed to wake thread")))
            return;
          break;
        case "pin":
          if (
            !(await run(
              pinThread(threadRef, plan.orderKey === undefined ? {} : { orderKey: plan.orderKey }),
              "Failed to pin thread",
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
              ? "Failed to reorder active threads"
              : "Failed to reorder pinned threads",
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
    const result = await snoozeThread(threadRef, preset.snoozedUntil);
    snoozingThreadKeysRef.current.delete(threadKey);
    if (result._tag === "Failure") {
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
              title: "Failed to snooze thread",
              description:
                outcome.error instanceof Error ? outcome.error.message : "An error occurred.",
            }),
          );
          return;
        }
      })();
    },
  );

  const handleMultiSelectContextMenu = useStableCallback(
    async (position: { x: number; y: number }) => {
      const api = readLocalApi();
      if (!api) return;
      const selectedThreadKeys = [...useThreadSelectionStore.getState().selectedThreadKeys];
      const threadKeys = selectedThreadKeys.filter((threadKey) =>
        threadByKeyRef.current.has(threadKey),
      );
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
      const titleRegenerationMenuItem = buildBulkTitleRegenerationContextMenuItem({
        supportedCount: titleRegenerationThreads.length,
        actionableCount: regeneratableTitleThreads.length,
      });
      const pinnedSelectedThreads = selectedThreads.filter(
        (thread) => serverConfigs.has(thread.environmentId) && thread.pinnedAt != null,
      );
      const unpinMenuItem = buildBulkUnpinContextMenuItem({
        pinnedCount: pinnedSelectedThreads.length,
      });
      // Presets sync across environments, so the first selected thread's stand for all.
      const menuOpenedAt = new Date();
      const snoozePresets = resolveSnoozePresets(
        menuOpenedAt,
        timestampFormat,
        selectedThreads[0]!.environmentId,
      );
      const clicked = await settlePromise(() =>
        api.contextMenu.show(
          [
            ...(unpinMenuItem
              ? [{ ...unpinMenuItem, disabled: !canOperateThreads(pinnedSelectedThreads) }]
              : []),
            {
              id: "settle",
              label: `Settle (${count})`,
              disabled: settlingThreads.length === 0 || !canOperateThreads(settlingThreads),
            },
            ...(canSnoozeSelection
              ? [
                  {
                    id: "snooze",
                    label: `Snooze (${count})`,
                    disabled: !canOperateThreads(selectedThreads),
                    children: [
                      ...snoozePresets.map((preset) => ({
                        id: `snooze:${preset.id}`,
                        label: preset.label,
                        detail: preset.whenLabel,
                        disabled: !canOperateThreads(selectedThreads),
                      })),
                      {
                        id: "snooze:custom",
                        label: "Custom…",
                        separatorBefore: snoozePresets.length > 0,
                        disabled: !canOperateThreads(selectedThreads),
                      },
                    ],
                  },
                ]
              : []),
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
            { id: "mark-unread", label: `Mark unread (${count})` },
            {
              id: "delete",
              label: `Delete (${count})`,
              destructive: true,
              disabled: !canOperateThreads(selectedThreads),
            },
          ],
          position,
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
      if (clicked.value !== "mark-unread" && !checkThreadOperations(actionTargets)) return;
      if (clicked.value?.startsWith("snooze:")) {
        const preset =
          clicked.value === "snooze:custom"
            ? await requestCustomSnooze()
            : pickSnoozePreset(
                snoozePresets,
                clicked.value.slice("snooze:".length),
                timestampFormat,
                selectedThreads[0]!.environmentId,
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
                    ? `Failed to snooze ${failures.length} thread${failures.length === 1 ? "" : "s"}`
                    : "Failed to snooze threads",
                description:
                  firstError instanceof Error ? firstError.message : "An error occurred.",
              }),
            );
          }
        }
        return;
      }
      if (clicked.value === "unpin") {
        for (const thread of pinnedSelectedThreads) {
          attemptUnpin(scopeThreadRef(thread.environmentId, thread.id));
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
        for (const threadKey of threadKeys) {
          const thread = threadByKeyRef.current.get(threadKey);
          if (thread) markThreadUnread(scopeThreadRef(thread.environmentId, thread.id));
        }
        clearSelection();
        return;
      }
      if (clicked.value !== "delete") return;
      if (confirmThreadDelete) {
        const confirmed = await settlePromise(() =>
          api.dialogs.confirm(
            [
              `Delete ${count} thread${count === 1 ? "" : "s"}?`,
              "This permanently clears conversation history for these threads.",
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
            title: "Failed to delete threads",
            description: firstError instanceof Error ? firstError.message : "An error occurred.",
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
    (draftId: DraftId, position: { x: number; y: number }) => {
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
            buildDraftActionMenuItems({
              hasPath: Boolean(workspacePath),
              hasBranch: Boolean(session.branch),
              hasProject: projectGroup != null,
            }),
            position,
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
    (threadRef: ScopedThreadRef, position: { x: number; y: number }, groupRow?: string) => {
      void (async () => {
        const api = readLocalApi();
        if (!api) return;
        const threadKey = scopedThreadKey(threadRef);
        const selectionState = useThreadSelectionStore.getState();
        if (selectionState.hasSelection() && selectionState.selectedThreadKeys.has(threadKey)) {
          await handleMultiSelectContextMenu(position);
          return;
        }
        const thread = threadByKeyRef.current.get(threadKey);
        if (!thread) return;
        const threadWorkspacePath =
          thread.worktreePath ??
          projectByKey.get(`${thread.environmentId}:${thread.projectId}`)?.workspaceRoot ??
          null;
        const configLoaded = serverConfigs.has(thread.environmentId);
        const supportsAutoSettleOptOut =
          serverConfigs.get(thread.environmentId)?.environment.capabilities
            .threadAutoSettleOptOut === true;
        const isRegeneratingTitle = thread.titleRegeneration != null;
        const isSettled = settledThreadKeysRef.current.has(threadKey);
        const isSnoozed = snoozedThreadKeysRef.current.has(threadKey);
        const isPinned = thread.pinnedAt != null;
        const snoozePresets = resolveSnoozePresets(
          new Date(),
          timestampFormat,
          thread.environmentId,
        );
        const threadProjectGroup =
          projectGroupsRef.current.find((project) =>
            project.memberProjectRefs.some(
              (projectRef) =>
                projectRef.environmentId === thread.environmentId &&
                projectRef.projectId === thread.projectId,
            ),
          ) ?? null;
        const availableGroups = serverGroups.writable.has(thread.environmentId)
          ? groupRecords.filter(
              (group) =>
                group.kind !== "goal" && group.homeProject.environmentId === thread.environmentId,
            )
          : [];
        const membershipIds = new Set(
          serverGroups.projections
            .get(thread.environmentId)
            ?.memberships.filter(
              (member) => member.thread.threadId === thread.id && member.relation === "member",
            )
            .map((member) => member.groupId),
        );
        const additions = availableGroups.filter(
          (group) =>
            isSidebarGroupVisible(group, initiativesEnabled) && !membershipIds.has(group.id),
        );
        const removals = availableGroups.filter((group) => membershipIds.has(group.id));
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            [
              ...buildThreadActionMenuItems({
                canHandoffThread:
                  thread.archivedAt === null && readCanHandoffThread(threadRef.environmentId),
                canSettleDelegates:
                  readCanSettleDelegates(threadRef.environmentId) && canHaveDelegates(thread),
                canOperate: readEnvironmentScope(
                  threadRef.environmentId,
                  AuthOrchestrationOperateScope,
                ),
                branch: thread.branch ?? null,
                canOpenInWorkmap: canOpenThreadInWorkmap(thread),
                // An archived project is not a filter choice.
                projectFilter:
                  threadProjectGroup && !threadProjectGroup.archived
                    ? {
                        label: threadProjectGroup.displayName,
                        isActive: projectScopeKeys.includes(threadProjectGroup.projectKey),
                      }
                    : null,
                isPinned,
                isSettled,
                autoSettleEnabled: thread.autoSettleDisabledAt == null,
                isSnoozed,
                canSnoozeNow: canSnooze(thread, { now: new Date().toISOString() }),
                isRegeneratingTitle,
                isRunning: !threadRuntimeCanArchive(thread.runtime),
                canChangeFolder: true,
                order:
                  sectionByThreadKeyRef.current.get(threadKey) !== "active" ||
                  (threadGroupArrangement ?? fixedSectionArrangement ?? projectGroupArrangement) ===
                    null
                    ? null
                    : {
                        canMoveUp:
                          steppedThreadGroups(
                            threadGroupsView ?? threadGroups,
                            threadKey,
                            -1,
                            groupRow,
                          ) !== null,
                        canMoveDown:
                          steppedThreadGroups(
                            threadGroupsView ?? threadGroups,
                            threadKey,
                            1,
                            groupRow,
                          ) !== null,
                      },
                supports: {
                  settlement: configLoaded,
                  autoSettleOptOut: supportsAutoSettleOptOut,
                  snooze: configLoaded,
                  pinning: configLoaded,
                  titleRegeneration: configLoaded,
                },
                snoozePresets,
              }),
              ...(additions.length > 0
                ? ([
                    {
                      id: "group-add",
                      label: "Add to group…",
                      children: additions.map((group) => ({
                        id: `group-add:${group.id}` as const,
                        label: group.name,
                      })),
                    },
                  ] as const)
                : []),
              ...(removals.length > 0
                ? ([
                    {
                      id: "group-remove",
                      label: "Remove from group",
                      children: removals.map((group) => ({
                        id: `group-remove:${group.id}` as const,
                        label: group.name,
                      })),
                    },
                  ] as const)
                : []),
            ],
            position,
          ),
        );
        if (clicked._tag === "Failure" || clicked.value === null) return;
        const choice = clicked.value;
        const add = additions.find((group) => `group-add:${group.id}` === choice);
        const remove = removals.find((group) => `group-remove:${group.id}` === choice);
        if (add || remove) {
          const group = add ?? remove;
          if (group)
            void serverGroups.send(thread.environmentId, [
              {
                type: add ? "membership.add" : "membership.remove",
                groupId: group.id,
                threadId: thread.id,
              },
            ]);
          return;
        }
        if (
          choice === "group-add" ||
          choice === "group-remove" ||
          choice.startsWith("group-add:") ||
          choice.startsWith("group-remove:")
        )
          return;
        if (
          threadActionRequiresOperate(
            choice as Parameters<typeof threadActionRequiresOperate>[0],
          ) &&
          !checkThreadOperations([thread])
        )
          return;
        if (clicked.value?.startsWith("snooze:")) {
          const preset =
            clicked.value === "snooze:custom"
              ? await requestCustomSnooze()
              : pickSnoozePreset(
                  snoozePresets,
                  clicked.value.slice("snooze:".length),
                  timestampFormat,
                  thread.environmentId,
                );
          if (preset) attemptSnooze(threadRef, preset);
          return;
        }
        switch (clicked.value) {
          case "open-in-workmap":
            openThreadInWorkmap(threadRef);
            return;
          case "filter-by-project":
            if (threadProjectGroup) {
              setProjectScopeKeys(
                projectScopeKeys.includes(threadProjectGroup.projectKey)
                  ? []
                  : [threadProjectGroup.projectKey],
              );
            }
            return;
          case "project-settings":
            if (threadProjectGroup)
              openProjectSettings(threadProjectGroup, {
                environmentId: threadRef.environmentId,
                projectId: thread.projectId,
              });
            return;
          case "new-thread-on-branch": {
            const result = await settlePromise(() =>
              handleNewThread(scopeProjectRef(thread.environmentId, thread.projectId), {
                branch: thread.branch,
                worktreePath: thread.worktreePath,
                envMode: thread.worktreePath ? "worktree" : "local",
                startFromOrigin: false,
              }),
            );
            if (result._tag === "Failure") {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: "Could not create thread",
                  description: error instanceof Error ? error.message : "An error occurred.",
                }),
              );
            }
            return;
          }
          case "settle":
            attemptSettle(threadRef);
            return;
          case "unsettle":
            attemptUnsettle(threadRef);
            return;
          case "settle-delegates":
            void settleFinishedDelegates([threadRef], "thread");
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
          case "change-folder":
            openChangeThreadFolder(threadRef);
            return;
          case "group-new":
            createThreadGroup(threadKey);
            return;
          case "move-up":
          case "move-down":
            stepThread(threadKey, clicked.value === "move-up" ? -1 : 1, groupRow);
            return;
          case "auto-settle:enabled":
          case "auto-settle:disabled": {
            const result = await setThreadAutoSettle(
              threadRef,
              clicked.value === "auto-settle:enabled",
            );
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: "Failed to update auto-settle",
                  description: error instanceof Error ? error.message : "An error occurred.",
                }),
              );
            }
            return;
          }
          case "reroll-glyph": {
            const result = await updateThreadMetadata({
              environmentId: threadRef.environmentId,
              input: {
                threadId: threadRef.threadId,
                glyphSeed: nextThreadGlyphSeed(thread.id, thread.glyphSeed),
              },
            });
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              toastManager.add({ type: "error", title: "Could not reroll glyph" });
            }
            return;
          }
          case "edit-labels":
            setLabelEditorThread(threadRef);
            return;
          case "rename":
            startThreadRename(threadRef, thread.title);
            return;
          case "regenerate-title": {
            if (isRegeneratingTitle) return;
            const toast = titleRegenerationToast([
              await regenerateThreadTitle({
                environmentId: threadRef.environmentId,
                input: { threadId: threadRef.threadId },
              }),
            ]);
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
                  title: "Path unavailable",
                  description: "This thread does not have a workspace path to copy.",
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
              threadChipCopyTarget(threadRef, thread.title, configuredHostedAppUrl()),
            );
            return;
          case "copy-thread-id":
            copyThreadIdToClipboard(thread.id, { threadId: thread.id });
            return;
          case "handoff-thread":
            openThreadHandoff(threadRef);
            return;
          case "archive": {
            if (confirmThreadArchive) {
              const confirmed = await settlePromise(() =>
                api.dialogs.confirm(`Archive thread "${thread.title}"?`),
              );
              if (confirmed._tag === "Failure" || !confirmed.value) return;
            }
            const archive = { done: false };
            const result = await archiveThread(threadRef, {
              onArchived: () => {
                archive.done = true;
              },
            });
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: archive.done
                    ? "Thread archived, but navigation failed"
                    : "Failed to archive thread",
                  description: error instanceof Error ? error.message : "An error occurred.",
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
                    `Delete thread "${thread.title}"?`,
                    "This permanently clears conversation history for this thread.",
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
                  title: "Failed to delete thread",
                  description: error instanceof Error ? error.message : "An error occurred.",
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

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- subscribes to window keydown for thread navigation shortcuts using the current thread list
  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || isCommandPaletteOpen() || isModelPickerOpen()) {
        return;
      }
      const command = resolveShortcutCommand(event, keybindings, {
        platform: navigator.platform,
        matchCommand: (candidate) =>
          threadTraversalDirectionFromCommand(candidate) !== null ||
          threadJumpIndexFromCommand(candidate) !== null,
        readContext: () => threadShortcutContext(routeThreadRef),
      });
      const navigateToThreadKey = (targetThreadKey: string | null) => {
        if (!targetThreadKey) return false;
        const targetThread = threadByKey.get(targetThreadKey);
        if (!targetThread) return false;
        event.preventDefault();
        event.stopPropagation();
        navigateToThread(scopeThreadRef(targetThread.environmentId, targetThread.id));
        return true;
      };
      const traversalDirection = threadTraversalDirectionFromCommand(command);
      if (traversalDirection !== null) {
        navigateToThreadKey(
          resolveAdjacentThreadId({
            threadIds: traversalThreadKeys,
            currentThreadId: routeRowThreadKey,
            direction: traversalDirection,
          }),
        );
        return;
      }
      const jumpIndex = threadJumpIndexFromCommand(command ?? "");
      if (jumpIndex === null) return;
      navigateToThreadKey(orderedThreadKeys[jumpIndex] ?? null);
    };
    window.addEventListener("keydown", onWindowKeyDown);
    return () => window.removeEventListener("keydown", onWindowKeyDown);
  }, [
    keybindings,
    navigateToThread,
    orderedThreadKeys,
    routeRowThreadKey,
    routeThreadRef,
    threadByKey,
    traversalThreadKeys,
  ]);

  const showJumpHints = useThreadJumpHintsVisible(keybindings, routeThreadRef);

  const startDefaultPlace = () =>
    void readScratchProjectActions(appAtomRegistry, handleNewThread).startDefaultPlace();

  const currentProjectContext = {
    activeDraftThread: newThreadContext.activeDraftThread,
    activeThread: newThreadContext.activeThread ?? undefined,
    defaultProjectRef: null,
    handleNewThread,
  };
  const handleNewThreadInProjectClick = () => {
    if (isMobile) setOpenMobile(false);
    // Without a current thread or draft, this is New thread in the default place.
    void startNewThreadFromContext(currentProjectContext).then((started) => {
      if (!started) startDefaultPlace();
    });
  };
  const handleNewThreadClick = (event?: ReactMouseEvent) => {
    if (event?.shiftKey) {
      handleNewThreadInProjectClick();
      return;
    }
    if (isMobile) setOpenMobile(false);
    startDefaultPlace();
  };
  const currentProjectRef = resolveThreadActionProjectRef(currentProjectContext);

  const newThreadShortcutLabel = shortcutLabelForCommand(keybindings, "chat.new");
  const newThreadInProjectShortcutLabel = shortcutLabelForCommand(keybindings, "chat.newLocal");
  const defaultPlace = useDefaultPlace();
  return (
    <>
      {groupCreation ? (
        <GroupNameDialog target={groupCreation} onClose={() => setGroupCreation(null)} />
      ) : null}
      {labelEditorThread === null ? null : (
        <ThreadLabelsDialog
          threadRef={labelEditorThread}
          labels={labels}
          onClose={() => setLabelEditorThread(null)}
        />
      )}
      <SidebarContent
        ref={sidebarContentRef}
        className="@container/thread-list min-h-full"
        fixedHeader={
          <SidebarGroup className="z-[1]">
            <SidebarThreadHeader
              hasProjects={projectGroups.length > 0}
              projectScope={
                <Combobox
                  items={projectScopeItems}
                  filteredItems={filteredProjectScopeItems}
                  autoHighlight
                  itemToStringLabel={(item) => item.label}
                  isItemEqualToValue={(a, b) => a.value === b.value}
                  open={projectScopeMenuState.open}
                  onOpenChange={(open, eventDetails) => {
                    if (eventDetails.isCanceled) return;
                    if (open) suppressNextScopeChangeRef.current = false;
                    dispatchProjectScopeMenu({ type: "open-changed", open });
                  }}
                  onItemHighlighted={(item) => {
                    highlightedProjectScopeKeyRef.current = item?.value ?? null;
                  }}
                  value={selectedProjectScopeItem}
                  onValueChange={(item, eventDetails) => {
                    if (suppressNextScopeChangeRef.current) {
                      suppressNextScopeChangeRef.current = false;
                      return;
                    }
                    if (!item) return;
                    if (item.value === "all") {
                      setProjectScopeKeys([]);
                    } else if (
                      eventDetails.event instanceof MouseEvent &&
                      eventDetails.event.shiftKey
                    ) {
                      // Canceling skips Base UI's commit, which would freeze the search query, and its close.
                      eventDetails.cancel();
                      toggleProjectScopeKey(item.value);
                    } else {
                      setProjectScopeKeys([item.value]);
                    }
                  }}
                >
                  <ComboboxTrigger
                    render={
                      <SidebarHeaderIconButton
                        label={`${
                          scopedProjectGroups.length > 0
                            ? `Filter threads by project: ${scopedProjectGroups.map((project) => project.displayName).join(", ")}`
                            : "Filter threads by project"
                        }${
                          environmentScope === null
                            ? ""
                            : `; computers: ${computerFilterServers
                                .filter((server) => environmentScope.has(server.environmentId))
                                .map((server) => server.label)
                                .join(", ")}`
                        }${AUTOMATION_FILTER_SUFFIX[automationFilter]}${REMOTE_SUBAGENT_FILTER_SUFFIX[remoteSubagentFilter]}${labelFilter === null ? "" : `; label: ${labelFilter}`}${initiativeFilter === null ? "" : `; arc: ${initiativeFilter.name}`}`}
                      />
                    }
                  >
                    {scopedProjectGroups.length > 1 ? (
                      <span className="flex shrink-0">
                        {scopedProjectGroups.slice(0, 2).map((project, index) => (
                          <span
                            key={project.projectKey}
                            className={
                              index === 0
                                ? "flex"
                                : "-ml-1 flex rounded-[25%] bg-sidebar ring-2 ring-sidebar"
                            }
                          >
                            <ProjectFavicon project={project} className="size-3.5" />
                          </span>
                        ))}
                      </span>
                    ) : scopedProjectGroups[0] ? (
                      <span className="flex shrink-0">
                        <ProjectFavicon project={scopedProjectGroups[0]} className="size-4" />
                      </span>
                    ) : (
                      <ListFilterIcon className="size-4" />
                    )}
                    {automationFilter === "show" &&
                    remoteSubagentFilter === "hide" &&
                    environmentScope === null &&
                    labelFilter === null &&
                    initiativeFilter === null ? null : (
                      <span
                        aria-hidden
                        className="pointer-events-none absolute top-1 right-1 size-1.5 rounded-full bg-primary"
                      />
                    )}
                  </ComboboxTrigger>
                  {/* Refocusing the trigger after a pointer close shows its focus ring and opens its tooltip. */}
                  <ComboboxPopup
                    anchor={viewMenuTriggerRef}
                    side="right"
                    align="start"
                    sideOffset={12}
                    collisionAvoidance={{ side: "flip", align: "shift" }}
                    className="w-[min(18rem,var(--available-width))] overflow-hidden"
                    finalFocus={(closeType) => closeType === "keyboard"}
                  >
                    <ComboboxSearchInput
                      aria-label="Search projects"
                      placeholder="Search projects..."
                      value={projectScopeMenuState.query}
                      onKeyDown={(event) => {
                        if (
                          event.defaultPrevented ||
                          event.nativeEvent.isComposing ||
                          event.keyCode === 229
                        ) {
                          return;
                        }
                        const scopeKey = highlightedProjectScopeKeyRef.current;
                        const project = scopeKey ? projectGroupByScopeKey.get(scopeKey) : null;
                        // The thread pin shortcut pins the highlighted project here.
                        if (
                          project &&
                          canPinProject(project) &&
                          isProjectPinShortcut(event, keybindings)
                        ) {
                          event.preventDefault();
                          event.stopPropagation();
                          toggleProjectGroupPin(project);
                          return;
                        }
                        if (event.ctrlKey || event.altKey || event.metaKey) return;
                        if (event.shiftKey && event.key === "Enter") {
                          if (!project) return;
                          event.preventDefault();
                          toggleProjectScopeKey(project.projectKey);
                          return;
                        }
                        if (
                          event.key !== "ContextMenu" &&
                          !(event.shiftKey && event.key === "F10")
                        ) {
                          return;
                        }
                        if (project) handleProjectSettings(event, project);
                      }}
                      onChange={(event) =>
                        dispatchProjectScopeMenu({
                          type: "query-changed",
                          query: event.target.value,
                        })
                      }
                    />
                    <ComboboxEmpty>No matching projects.</ComboboxEmpty>
                    <ComboboxList aria-multiselectable>
                      {(item: (typeof projectScopeItems)[number]) => {
                        const project = projectGroupByScopeKey.get(item.value) ?? null;
                        const isSelected = project
                          ? projectScopeKeys.includes(item.value)
                          : projectScopeKeys.length === 0;
                        return (
                          <ComboboxItem
                            key={item.value}
                            hideIndicator
                            value={item}
                            aria-selected={isSelected}
                            // The icon badge marks selection; Base UI's single value would shade one row.
                            data-selected={undefined}
                            onContextMenu={(event) => {
                              if (project) handleProjectSettings(event, project);
                            }}
                          >
                            <ProjectScopeRowIcon isSelected={isSelected}>
                              {project ? (
                                <ProjectFavicon project={project} className="size-4 shrink-0" />
                              ) : (
                                <FolderIcon className="size-4 shrink-0" />
                              )}
                            </ProjectScopeRowIcon>
                            <span className="min-w-0 truncate text-sm">{item.label}</span>
                            {project && showProjectEnvironments ? (
                              <ProjectEnvironmentBadge
                                group={project}
                                primaryEnvironmentId={primaryEnvironmentId}
                                machineByEnvironmentId={environmentMachineById}
                              />
                            ) : null}
                            {project ? (
                              <ProjectRowActions
                                pin={
                                  canPinProject(project) ? (
                                    <ProjectPinButton
                                      name={project.displayName}
                                      pinned={project.pinned}
                                      shortcutLabel={shortcutLabelForCommand(
                                        keybindings,
                                        "thread.pin",
                                      )}
                                      onToggle={() => toggleProjectGroupPin(project)}
                                    />
                                  ) : null
                                }
                                settings={
                                  <Button
                                    size="icon-xs"
                                    variant="ghost-muted"
                                    tabIndex={-1}
                                    aria-hidden="true"
                                    title={`Project settings for ${project.displayName}`}
                                    onPointerDown={(event) => event.stopPropagation()}
                                    onClick={(event) => {
                                      void handleProjectSettings(event, project);
                                    }}
                                  >
                                    <SettingsIcon className="size-3.5" />
                                  </Button>
                                }
                              />
                            ) : (
                              // Keeps "All projects" as tall as the project rows.
                              <span className="ml-auto size-7 shrink-0 sm:size-6" />
                            )}
                          </ComboboxItem>
                        );
                      }}
                    </ComboboxList>
                    {computerFilterServers.length > 1 ? (
                      <div
                        role="group"
                        aria-labelledby="sidebar-computer-filter-label"
                        className="border-t px-1 py-1"
                      >
                        <div className="flex h-7 items-center justify-between gap-2 px-1.5">
                          <span
                            id="sidebar-computer-filter-label"
                            className="text-xs text-muted-foreground"
                          >
                            Computers
                          </span>
                          {environmentScope === null ? null : (
                            <Button
                              size="xs"
                              variant="ghost"
                              onClick={() => setEnvironmentScopeIds([])}
                            >
                              Show all
                            </Button>
                          )}
                        </div>
                        {groupSidebarComputers(computerFilterServers).map((computer) => (
                          <div key={computer.computer ?? ""}>
                            <div className="truncate px-1.5 pt-1 pb-0.5 text-2xs text-muted-foreground">
                              {computer.computer ?? "Other servers"}
                            </div>
                            {computer.servers.map((server) => {
                              const chosen = environmentScope?.has(server.environmentId) ?? false;
                              const accent = resolveEnvironmentAccent(
                                environmentAccents,
                                server.environmentId,
                              );
                              const localityLabel = sidebarComputerLocalityLabel(
                                server.onThisComputer,
                              );
                              return (
                                <button
                                  key={server.environmentId}
                                  type="button"
                                  aria-pressed={chosen}
                                  aria-label={server.label}
                                  aria-description={localityLabel}
                                  onClick={() => toggleEnvironmentScopeId(server.environmentId)}
                                  className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-sm px-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                                >
                                  <CheckboxMark checked={chosen} />
                                  <EnvironmentMachineIcon
                                    aria-hidden
                                    kind={
                                      environmentMachineById.get(server.environmentId) ?? "server"
                                    }
                                    className="size-3.5 shrink-0 text-muted-foreground"
                                  />
                                  <span className="min-w-0 flex-1 truncate">{server.label}</span>
                                  {accent ? <EnvironmentAccentDot accent={accent} /> : null}
                                  <SidebarComputerLocalityIcon
                                    onThisComputer={server.onThisComputer}
                                    label={localityLabel}
                                  />
                                </button>
                              );
                            })}
                          </div>
                        ))}
                      </div>
                    ) : null}
                    {labels.length === 0 && labelFilter === null ? null : (
                      <div role="group" aria-label="Labels" className="border-t px-1 py-1">
                        <div className="flex min-h-7 items-center justify-between gap-2 px-1.5">
                          <span className="text-xs text-muted-foreground">Labels</span>
                          {labelFilter === null ? null : (
                            <Button size="xs" variant="ghost" onClick={() => setLabelFilter(null)}>
                              Clear label filter
                            </Button>
                          )}
                        </div>
                        <div className="max-h-32 overflow-y-auto">
                          {labels.map((label) => (
                            <button
                              key={label}
                              type="button"
                              aria-pressed={labelFilter === label}
                              onClick={() => setLabelFilter(labelFilter === label ? null : label)}
                              className="flex min-h-7 w-full cursor-pointer items-center gap-2 rounded-sm px-1.5 py-0.5 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                            >
                              <CheckboxMark checked={labelFilter === label} />
                              <ThreadLabelDot label={label} />
                              <span className="min-w-0 wrap-anywhere">{label}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    {filterableInitiatives.length === 0 ? null : (
                      <div role="group" aria-label="Arcs" className="border-t px-1 py-1">
                        <div className="flex min-h-7 items-center justify-between gap-2 px-1.5">
                          <span className="text-xs text-muted-foreground">Arcs</span>
                          {initiativeFilter === null ? null : (
                            <Button
                              size="xs"
                              variant="ghost"
                              onClick={() => setInitiativeFilter(null)}
                            >
                              Clear arc filter
                            </Button>
                          )}
                        </div>
                        <div className="max-h-32 overflow-y-auto">
                          {filterableInitiatives.map((initiative) => (
                            <button
                              key={initiative.id}
                              type="button"
                              aria-pressed={initiativeFilter === initiative}
                              onClick={() => toggleInitiativeFilter(initiative.id)}
                              className="flex min-h-7 w-full cursor-pointer items-center gap-2 rounded-sm px-1.5 py-0.5 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                            >
                              <CheckboxMark checked={initiativeFilter === initiative} />
                              <TargetIcon aria-hidden className="size-3.5 shrink-0" />
                              <span className="min-w-0 wrap-anywhere">{initiative.name}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-2 border-t px-2.5 py-2">
                      <span
                        id="sidebar-automation-filter-label"
                        className="text-xs text-muted-foreground"
                      >
                        Automation threads
                      </span>
                      <ToggleGroup
                        aria-labelledby="sidebar-automation-filter-label"
                        size="segmented-compact"
                        value={[automationFilter]}
                        onValueChange={(value) => {
                          const next = value[0];
                          if (next === "show" || next === "hide" || next === "only") {
                            setAutomationFilter(next);
                          }
                        }}
                      >
                        <Toggle value="show">Show</Toggle>
                        <Toggle value="hide">Hide</Toggle>
                        <Toggle value="only">Only</Toggle>
                      </ToggleGroup>
                    </div>
                    <div className="flex items-center justify-between gap-2 border-t px-2.5 py-2">
                      <span
                        id="sidebar-remote-subagent-filter-label"
                        className="text-xs text-muted-foreground"
                      >
                        Remote subagents
                      </span>
                      <ToggleGroup
                        aria-labelledby="sidebar-remote-subagent-filter-label"
                        size="segmented-compact"
                        value={[remoteSubagentFilter]}
                        onValueChange={(value) => {
                          const next = value[0];
                          if (next === "show" || next === "hide" || next === "only") {
                            setRemoteSubagentFilter(next);
                          }
                        }}
                      >
                        <Toggle value="show">Show</Toggle>
                        <Toggle value="hide">Hide</Toggle>
                        <Toggle value="only">Only</Toggle>
                      </ToggleGroup>
                    </div>
                  </ComboboxPopup>
                </Combobox>
              }
              onNewThread={handleNewThreadClick}
              onNewThreadInProject={handleNewThreadInProjectClick}
              viewMenu={
                <Menu>
                  <MenuTrigger
                    ref={viewMenuTriggerRef}
                    render={
                      <SidebarHeaderIconButton
                        label={
                          designedView
                            ? `View: ${SIDEBAR_VIEWS.find(({ id }) => id === view)!.label}`
                            : `View: Custom, ${SIDEBAR_GROUP_BY_LABEL[groupBy].toLowerCase()}`
                        }
                      />
                    }
                  >
                    <EyeIcon className="size-4" />
                  </MenuTrigger>
                  <MenuPopup side="right" align="start" sideOffset={12} className="w-64">
                    <MenuGroup>
                      <MenuGroupLabel>View</MenuGroupLabel>
                      <MenuRadioGroup
                        value={view}
                        onValueChange={(value) => {
                          const next = SIDEBAR_VIEWS.find(({ id }) => id === value);
                          if (next) setView(next.id);
                        }}
                      >
                        {SIDEBAR_VIEWS.map(({ id, label, detail }) => (
                          <MenuRadioItem key={id} value={id} closeOnClick>
                            <span className="flex items-center justify-between gap-2">
                              <span className="min-w-0">
                                <span className="block">{label}</span>
                                <span className="block text-xs text-muted-foreground">
                                  {detail}
                                </span>
                              </span>
                              <MenuRadioItemIndicator />
                            </span>
                          </MenuRadioItem>
                        ))}
                      </MenuRadioGroup>
                    </MenuGroup>
                    {view === "recent" ? null : (
                      <>
                        <MenuSeparator />
                        <MenuGroup>
                          <MenuGroupLabel>Order</MenuGroupLabel>
                          {designedView ? (
                            <MenuRadioGroup value={sidebarOrder} onValueChange={chooseOrder}>
                              {SIDEBAR_ORDERS.map(({ id, label }) => (
                                <MenuRadioItem key={id} value={id} closeOnClick>
                                  <span className="flex items-center justify-between gap-2">
                                    {label}
                                    <MenuRadioItemIndicator />
                                  </span>
                                </MenuRadioItem>
                              ))}
                            </MenuRadioGroup>
                          ) : (
                            <MenuRadioGroup value={threadOrder} onValueChange={chooseOrder}>
                              {SidebarThreadOrder.literals.map((option) => (
                                <MenuRadioItem key={option} value={option} closeOnClick>
                                  <span className="flex items-center justify-between gap-2">
                                    {SIDEBAR_THREAD_ORDER_LABEL[option]}
                                    <MenuRadioItemIndicator />
                                  </span>
                                </MenuRadioItem>
                              ))}
                            </MenuRadioGroup>
                          )}
                        </MenuGroup>
                      </>
                    )}
                    <MenuSeparator />
                    {groupBy === "named" ? (
                      <MenuItem
                        disabled={serverGroups.writable.size === 0}
                        onClick={() => createThreadGroup()}
                      >
                        <PlusIcon />
                        New group
                      </MenuItem>
                    ) : null}
                    <MenuItem onClick={() => setCustomizing(true)}>
                      <SlidersHorizontalIcon />
                      Customize
                    </MenuItem>
                  </MenuPopup>
                  <SidebarCustomize
                    open={customizing}
                    onClose={() => setCustomizing(false)}
                    anchor={viewMenuTriggerRef}
                    view={view}
                    onView={setView}
                    order={designedView ? sidebarOrder : threadOrder}
                    orders={
                      view === "recent"
                        ? []
                        : designedView
                          ? SIDEBAR_ORDERS
                          : SidebarThreadOrder.literals.map((id) => ({
                              id,
                              label: SIDEBAR_THREAD_ORDER_LABEL[id],
                            }))
                    }
                    onOrder={chooseOrder}
                  />
                </Menu>
              }
              newThreadDisabled={projects.length === 0 && defaultPlace.place.kind === "none"}
              newThreadShortcutLabel={newThreadShortcutLabel}
              newThreadInProjectShortcutLabel={newThreadInProjectShortcutLabel}
              defaultPlaceLabel={defaultPlace.label}
              currentProjectLabel={
                currentProjectRef === null
                  ? null
                  : (projectDisplayNameByKey.get(
                      `${currentProjectRef.environmentId}:${currentProjectRef.projectId}`,
                    ) ?? null)
              }
              searchInputRef={threadSearchInputRef}
              searchQuery={threadSearchQuery}
              onSearchQueryChange={(value) => {
                setThreadSearchQuery(value);
                setSearchHighlightKey(null);
              }}
              onSearchKeyDown={handleThreadSearchKeyDown}
              isSearching={isSearchingThreads}
              searchResultCount={threadSearchResults.length}
              activeSearchResultIndex={activeSearchResultIndex}
              onClearSearch={clearThreadSearch}
            />
            <SidebarFilterPills
              filters={[
                initiativeFilter && {
                  kind: "Arc",
                  name: initiativeFilter.name,
                  onClear: () => setInitiativeFilter(null),
                },
                labelFilter === null
                  ? null
                  : { kind: "Label", name: labelFilter, onClear: () => setLabelFilter(null) },
              ]}
            />
            <WaitingOnYouRow />
          </SidebarGroup>
        }
      >
        <SidebarGroup
          className="flex-1"
          role="presentation"
          onContextMenu={(event) => {
            // Only the list's own empty space; rows, headers and controls have their own menus.
            const target = event.target;
            if (
              event.defaultPrevented ||
              groupBy !== "named" ||
              isSearchingThreads ||
              (target !== event.currentTarget && target !== threadListRef.current)
            ) {
              return;
            }
            event.preventDefault();
            openThreadListContextMenu({ x: event.clientX, y: event.clientY });
          }}
        >
          {isSearchingThreads ? (
            threadSearchResults.length > 0 ? (
              <TooltipProvider
                key="sidebar-thread-search-tooltips-150"
                delay={150}
                closeDelay={0}
                timeout={400}
              >
                <DndContext
                  sensors={dndSensors}
                  autoScroll={false}
                  onDragStart={(event) => {
                    contextDragKeyRef.current = String(event.active.id);
                  }}
                >
                  <ul
                    ref={searchResultsListRef}
                    id="sidebar-thread-search-results"
                    role="listbox"
                    aria-label="Thread search results"
                    className="flex flex-col gap-px"
                  >
                    {threadSearchResults.map((thread, index) => {
                      const threadKey = scopedThreadKey(
                        scopeThreadRef(thread.environmentId, thread.id),
                      );
                      return (
                        <SidebarSearchResultRow
                          showProjectIcon={showProjectIcons}
                          isSettled={settledThreadKeys.has(threadKey)}
                          key={threadKey}
                          thread={thread}
                          project={
                            presentedProjectByKey.get(
                              `${thread.environmentId}:${thread.projectId}`,
                            ) ?? null
                          }
                          projectDisplayName={
                            projectDisplayNameByKey.get(
                              `${thread.environmentId}:${thread.projectId}`,
                            ) ?? null
                          }
                          environmentLabel={environmentLabelById.get(thread.environmentId) ?? null}
                          onThisComputer={computerLocalityById.get(thread.environmentId) ?? null}
                          environmentMachine={
                            environmentMachineById.get(thread.environmentId) ?? "server"
                          }
                          providerEntryByInstanceId={
                            providerEntriesByEnvironment.get(thread.environmentId) ??
                            EMPTY_PROVIDER_ENTRIES
                          }
                          isHighlighted={activeSearchResultIndex === index}
                          isRouteActive={routeRowThreadKey === threadKey}
                          activeOutlineColor={
                            routeRowThreadKey === threadKey
                              ? (activeOutlineColor ?? "green")
                              : undefined
                          }
                          resultId={threadSearchResultId(index)}
                          searchMatch={
                            threadSearchMatchByKey.get(
                              threadSearchMatchKey({
                                environmentId: thread.environmentId,
                                threadId: thread.id,
                              }),
                            ) ?? null
                          }
                          searchQuery={threadSearchQuery}
                          searchMatchQuery={threadSearch.query}
                          onHighlight={() => setActiveSearchResultIndex(index)}
                          onSelect={(event) => selectThreadSearchResult(thread, event)}
                          onFileDropThreads={handleThreadFileDrop}
                        />
                      );
                    })}
                  </ul>
                </DndContext>
              </TooltipProvider>
            ) : (
              <p
                role="status"
                className="px-2 py-6 text-center text-xs text-sidebar-muted-foreground"
              >
                {threadSearch.isPending ? "Searching thread messages…" : "No threads found"}
              </p>
            )
          ) : null}
          {/* A scope can hide every active thread; say so even when its project still has settled ones. */}
          {!isSearchingThreads &&
          !hasProjectFolders &&
          visibleDraftSessionCount === 0 &&
          pinnedThreads.length + activeThreads.length + snoozedThreads.length === 0 &&
          (settledCount === 0 || scopedProjectGroups.length > 0) ? (
            <div className="flex flex-col items-center gap-2 px-2 py-6 text-center text-xs text-muted-foreground/60">
              {projects.length === 0 ? (
                <>
                  <span>No projects yet</span>
                  <button
                    type="button"
                    onClick={openAddProjectCommandPalette}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  >
                    <PlusIcon className="-mx-0.5 size-3" />
                    Add project
                  </button>
                </>
              ) : scopedProjectGroups.length > 0 ? (
                <>
                  <span>
                    {`No ${settledCount > 0 ? "active threads" : "threads"} in ${
                      scopedProjectGroups.length > 1
                        ? "these projects"
                        : scopedProjectGroups[0]!.displayName
                    }${settledCount > 0 ? "" : " yet"}`}
                  </span>
                  <button
                    type="button"
                    onClick={() => setProjectScopeKeys([])}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  >
                    Show all projects
                  </button>
                </>
              ) : (
                "No threads yet"
              )}
            </div>
          ) : null}
          {!isSearchingThreads ? (
            <TooltipProvider
              key="sidebar-thread-tooltips-150"
              delay={150}
              closeDelay={0}
              timeout={400}
            >
              <DndContext
                sensors={dndSensors}
                autoScroll={isContextDrag && !isGroupDrag ? false : SIDEBAR_AUTO_SCROLL}
                collisionDetection={dndCollisionDetection}
                modifiers={dndModifiers}
                onDragStart={handleThreadDragStart}
                onDragOver={handleThreadDragOver}
                onDragEnd={handleThreadDragEnd}
                onDragCancel={() => {
                  groupDropStore.set(null);
                  groupDropStore.setShelf(null);
                }}
              >
                <SortableContext items={sortableIds} strategy={sidebarSortingStrategy}>
                  {designedView ? (
                    <SidebarHiddenNeeds listRef={threadListRef} onReveal={revealThreadRow} />
                  ) : null}
                  <ul
                    ref={attachTreeRef}
                    onPointerMove={holdArcOrder}
                    onPointerLeave={releaseArcOrder}
                    // Presentation flattens VoiceOver's list interaction boundary while preserving descendant
                    // controls.
                    role="presentation"
                    className={cn(
                      "relative flex flex-col gap-px",
                      sidebarListItems.length > 0 && "flex-1",
                      actionSweep !== null && "**:pointer-events-none",
                      // Projected rows (two boundary labels, two hints) extend the scroll range; a range that
                      // shrinks as the target changes clamps scrollTop and flips the target under a still pointer.
                      dragState !== null &&
                        "after:pointer-events-none after:absolute after:inset-x-0 after:-bottom-30 after:h-px after:content-['']",
                    )}
                  >
                    {(() => {
                      const renderedThreads = new Set<string>();
                      const renderThreadRow = (
                        thread: EnvironmentThreadShell,
                        section: SidebarSection,
                        // The tree row of the project folder this row sits in.
                        folderRow?: string,
                        groupRow?: string,
                        membershipGroupId?: string,
                        trail: SidebarTrail | null = null,
                        marks: ArcRowMarks = commonPlace,
                        homeArcId?: string,
                      ) => {
                        const threadKey = scopedThreadKey(
                          scopeThreadRef(thread.environmentId, thread.id),
                        );
                        const inLabelSection = groupBy === "label" && groupRow !== undefined;
                        const firstCopy = !renderedThreads.has(threadKey);
                        renderedThreads.add(threadKey);
                        const rowId = firstCopy ? threadKey : JSON.stringify([groupRow, threadKey]);
                        const familyDepth = inLabelSection
                          ? 0
                          : (familyDepthByKey.get(threadKey) ?? 0);
                        const familyParent =
                          familyDepth > 0 && thread.lineage.parentThreadId !== null
                            ? scopedThreadKey(
                                scopeThreadRef(thread.environmentId, thread.lineage.parentThreadId),
                              )
                            : undefined;
                        const rowVariant = designedView
                          ? "quiet"
                          : groupBy !== "project" &&
                              denseRows &&
                              (section === "active" || section === "pinned")
                            ? "dense"
                            : "card";
                        return (
                          <SortableThreadRow
                            key={rowId}
                            navigationRowId={rowId}
                            membershipGroupId={membershipGroupId}
                            shelfDropStore={isGroupDrag ? groupDropStore : undefined}
                            sortableId={rowId}
                            contextDrag={isContextDrag}
                            sortableDisabled={
                              renamingThreadKey === threadKey ||
                              !draggableThreadKeys.has(threadKey) ||
                              optimisticDrop !== null
                            }
                            thread={thread}
                            familyDepth={familyDepth}
                            variant={rowVariant}
                            trail={trail}
                            compact={compactView}
                            homeArcId={homeArcId}
                            onChooseArc={chooseArc}
                            onGoToArc={goToArc}
                            namesArc={view === "recent" || section === "pinned"}
                            marksProject={
                              quietOptions.project || thread.projectId !== marks.projectId
                            }
                            marksMachine={thread.environmentId !== marks.environmentId}
                            navigationParent={
                              groupRow ??
                              familyParent ??
                              folderRow ??
                              (section === "working" ||
                              section === "snoozed" ||
                              section === "settled"
                                ? `shelf:${section}`
                                : undefined)
                            }
                            variantAction={
                              section === "snoozed"
                                ? "unsnooze"
                                : section === "settled"
                                  ? "unsettle"
                                  : "settle"
                            }
                            settlementSupported={serverConfigs.has(thread.environmentId)}
                            snoozeSupported={serverConfigs.has(thread.environmentId)}
                            pinningSupported={serverConfigs.has(thread.environmentId)}
                            isPinned={thread.pinnedAt != null}
                            dropVerb={
                              dragState?.activeKey === threadKey
                                ? resolveSidebarDropVerb(dragState.activeSection, dragTargetSection)
                                : null
                            }
                            dragOverPinned={
                              dragState?.activeKey === threadKey && dragTargetSection === "pinned"
                            }
                            sweepAction={
                              actionSweep?.keys.has(threadKey) ? actionSweep.action : null
                            }
                            snoozeWakeLabelText={
                              section === "snoozed" && thread.snoozedUntil != null
                                ? snoozeWakeLabel(thread.snoozedUntil, {
                                    now: new Date().toISOString(),
                                  })
                                : null
                            }
                            wokeAt={threadWokeAt(thread, { now: snoozeNow })}
                            isActive={routeRowThreadKey === threadKey}
                            activeOutlineColor={
                              routeRowThreadKey === threadKey
                                ? (activeOutlineColor ?? "green")
                                : undefined
                            }
                            revealRef={
                              routeRowThreadKey === threadKey && firstCopy
                                ? revealActiveRow
                                : undefined
                            }
                            isRouteThread={routeThreadKey === threadKey}
                            readOpensPullRequestsInRightPanel={readOpensPullRequestsInRightPanel}
                            jumpLabel={
                              showJumpHints ? (jumpLabelByKey.get(threadKey) ?? null) : null
                            }
                            positionLabel={
                              threadNumbers ? (positionLabelByKey.get(threadKey) ?? null) : null
                            }
                            showPositionGutter={threadNumbers}
                            showProjectIcon={showProjectIcons}
                            onThisComputer={computerLocalityById.get(thread.environmentId) ?? null}
                            environmentLabel={
                              environmentLabelById.get(thread.environmentId) ?? null
                            }
                            environmentMachine={
                              environmentMachineById.get(thread.environmentId) ?? "server"
                            }
                            scratchMachineLabel={scratchMachineLabelFor(thread)}
                            waitingCardsEnabled={waitingCardsEnvironmentIds.includes(
                              thread.environmentId,
                            )}
                            project={
                              presentedProjectByKey.get(
                                `${thread.environmentId}:${thread.projectId}`,
                              ) ?? null
                            }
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
                            isRenaming={renamingThreadKey === threadKey && firstCopy}
                            renamingTitle={renamingThreadKey === threadKey ? renamingTitle : ""}
                            onContextMenu={handleThreadContextMenu}
                            onSettle={attemptSettleStable}
                            onActionSweepStart={startActionSweep}
                            onUnsettle={attemptUnsettle}
                            onSnooze={attemptSnooze}
                            onUnsnooze={attemptUnsnooze}
                            onUnpin={attemptUnpin}
                            onAcknowledgeWoke={acknowledgeWoke}
                            onFileDropThreads={handleThreadFileDrop}
                            onInitiativeFilter={toggleInitiativeFilter}
                            activeInitiativeId={initiativeFilter?.id}
                          />
                        );
                      };
                      const renderArc = (
                        arc: SidebarArc<EnvironmentThreadShell>,
                        parentRow?: string,
                      ) => {
                        const closed = isArcClosed(arc);
                        items.push(
                          <SidebarArcHeading
                            key={`arc:${arc.id}`}
                            arc={arc}
                            collapsed={closed}
                            compact={compactView}
                            waitingCards={waitingCardsEnvironments}
                            {...openThreadHeaderProps(closed && holdsOpenThread(arc.threads))}
                            onToggle={toggleArc}
                            onOpenThread={openArcThread}
                            onOpenNeed={openArcNeed}
                            dropGroup={
                              fixedSectionArrangement === null ? undefined : arcDropId(arc.id)
                            }
                            onContextMenu={handleArcContextMenu}
                            reorder={arcReorder}
                            dropSide={arcDrop?.id === arc.id ? arcDrop.side : null}
                          />,
                        );
                        if (closed) return;
                        const place = commonThreadPlace(arc.threads);
                        const row = `group:${arc.id}`;
                        const links = new Map<string, SidebarArcLinkGroup>();
                        for (const thread of arc.elsewhere) {
                          const key = threadShellKey(thread);
                          const section = sectionByThreadKey.get(key);
                          const homeId =
                            section === "active" ? arcLayout?.homes.get(key) : undefined;
                          const home = homeId ? groupRecordsById.get(homeId) : undefined;
                          const place =
                            home?.name ?? (section === "snoozed" ? "Snoozed" : "Pinned");
                          links.set(place, {
                            place,
                            threads: [...(links.get(place)?.threads ?? []), thread],
                            onGoToPlace: home ? () => goToArc(home.id) : undefined,
                          });
                        }
                        arc.threads.forEach((thread, index) => {
                          const last = index === arc.threads.length - 1 && links.size === 0;
                          items.push(
                            renderThreadRow(
                              thread,
                              "active",
                              parentRow,
                              row,
                              fixedSectionArrangement === null ? undefined : arcDropId(arc.id),
                              last ? "last" : "member",
                              place,
                              arc.id,
                            ),
                          );
                        });
                        if (fixedSectionArrangement !== null) {
                          items.push(
                            <SidebarThreadGroupEnd
                              key={`arc-end:${arc.id}`}
                              groupId={arcDropId(arc.id)}
                            />,
                          );
                        }
                        if (links.size > 0) {
                          items.push(
                            <SidebarArcLinks
                              key={`arc-links:${arc.id}`}
                              groups={[...links.values()]}
                              parentRow={row}
                              waitingCards={waitingCardsEnvironments}
                              onOpenThread={openArcThread}
                            />,
                          );
                        }
                      };
                      const from = isContextDrag ? null : (dragState?.activeSection ?? null);
                      const items: ReactNode[] = [
                        <SidebarDraftBlock
                          key="draft-sessions"
                          projectByKey={presentedProjectByKey}
                          projectDisplayNameByKey={projectDisplayNameByKey}
                          scopedProjectKeys={scopedProjectKeys}
                          environmentScope={environmentScope}
                          routeDraftId={routeDraftIdForRows}
                          onNavigateToDraft={navigateToDraft}
                          onDraftContextMenu={handleDraftContextMenu}
                        />,
                      ];
                      for (const item of sidebarListItems) {
                        if (item.kind === "thread") {
                          // Folders and groups draw active rows in their own place below.
                          if (
                            (projectFolders !== null ||
                              threadGroupSections !== null ||
                              arcLayout !== null ||
                              derivedSections !== null) &&
                            item.section === "active"
                          )
                            continue;
                          items.push(renderThreadRow(threadByKey.get(item.key)!, item.section));
                          continue;
                        }
                        if (arcLayout !== null && item.marker === "active-placeholder") {
                          items.push(
                            <li
                              key="arcs-start"
                              aria-hidden
                              data-sidebar-arcs-start=""
                              className="pointer-events-none h-0 list-none"
                            />,
                          );
                          for (const entry of arcLayout.entries) {
                            if (entry.kind === "arc") {
                              renderArc(entry);
                              continue;
                            }
                            const closed = collapsedArcIds.includes(entry.id);
                            const held = [
                              ...entry.arcs.flatMap((arc) => arc.threads),
                              ...entry.threads,
                            ];
                            items.push(
                              <SidebarAreaHeading
                                key={`area:${entry.id}`}
                                area={entry}
                                collapsed={closed}
                                waitingCards={waitingCardsEnvironments}
                                {...openThreadHeaderProps(closed && holdsOpenThread(held))}
                                onOpenNeed={openArcNeed}
                                onToggle={toggleArc}
                                reorder={arcReorder}
                                dropSide={arcDrop?.id === entry.id ? arcDrop.side : null}
                              />,
                            );
                            if (closed) continue;
                            for (const arc of entry.arcs) renderArc(arc, `group:${entry.id}`);
                            for (const thread of entry.threads) {
                              items.push(
                                renderThreadRow(thread, "active", undefined, `group:${entry.id}`),
                              );
                            }
                          }
                          if (looseThreads.length > 0 && arcLayout.entries.length > 0) {
                            items.push(
                              <li
                                key="arc-loose-rule"
                                aria-hidden
                                className="mx-2 mt-2.5 mb-1.5 h-px list-none bg-sidebar-border"
                              />,
                            );
                          }
                          if (fixedSectionArrangement !== null) {
                            items.push(
                              <li
                                key="arc-loose-start"
                                aria-hidden
                                data-sidebar-group-header={LOOSE_THREADS_ID}
                                className="pointer-events-none h-0 list-none"
                              />,
                            );
                          }
                          for (const thread of looseThreads) {
                            items.push(
                              renderThreadRow(
                                thread,
                                "active",
                                undefined,
                                undefined,
                                fixedSectionArrangement === null ? undefined : LOOSE_THREADS_ID,
                              ),
                            );
                          }
                          if (fixedSectionArrangement !== null) {
                            items.push(
                              <SidebarThreadGroupEnd
                                key="arc-loose-end"
                                groupId={LOOSE_THREADS_ID}
                              />,
                            );
                          }
                          continue;
                        }
                        if (threadGroupSections !== null && item.marker === "active-placeholder") {
                          const collapsedGroups = new Set<string>();
                          const openThreadGroupKeys = threadGroupSections
                            .filter(
                              (group) =>
                                holdsOpenThread(group.threads) ||
                                holdsOpenThread(group.hiddenThreads),
                            )
                            .map((group) => group.groupId ?? "ungrouped");
                          for (const group of threadGroupSections) {
                            const groupKey = group.groupId ?? "ungrouped";
                            const record = visibleGroupRecordsById.get(groupKey);
                            const hidden =
                              record?.parentId != null && collapsedGroups.has(record.parentId);
                            if (hidden || group.collapsed) collapsedGroups.add(groupKey);
                            if (hidden) continue;
                            const inArcs = arcThreadCountByGroup.get(groupKey) ?? 0;
                            items.push(
                              group.headerless ? (
                                // Marks where Ungrouped starts for drops; its margin matches a group
                                // header's, which leaves room above it to drop onto Pinned.
                                <li
                                  key={`thread-group:${groupKey}`}
                                  aria-hidden
                                  data-sidebar-group-header=""
                                  className="pointer-events-none mt-2 h-0 list-none @max-[15rem]/thread-list:mt-1"
                                />
                              ) : (
                                <SidebarThreadGroupHeader
                                  key={`thread-group:${groupKey}`}
                                  groupId={group.groupId}
                                  name={group.name}
                                  count={group.count + inArcs}
                                  nested={record?.parentId != null}
                                  {...(record?.parentId
                                    ? { navigationParent: sidebarThreadGroupRowId(record.parentId) }
                                    : {})}
                                  collapsed={group.collapsed}
                                  renaming={
                                    renamingGroupId !== null &&
                                    renamingGroupId === (group.groupId ?? UNGROUPED_RENAME_ID)
                                  }
                                  hiddenThreads={group.hiddenThreads}
                                  {...openThreadHeaderProps(
                                    group.collapsed &&
                                      sidebarGroupHoldsThread(
                                        groupKey,
                                        openThreadGroupKeys,
                                        (id) => visibleGroupRecordsById.get(id)?.parentId,
                                      ),
                                  )}
                                  onToggle={toggleThreadGroup}
                                  onContextMenu={handleThreadGroupContextMenu}
                                  onCommitRename={commitThreadGroupRename}
                                  onCancelRename={cancelThreadGroupRename}
                                />
                              ),
                            );
                            if (group.groupId !== null && group.count === 0 && !group.collapsed) {
                              items.push(
                                <li
                                  key={`thread-group-empty:${groupKey}`}
                                  className="list-none px-7 pb-1 text-xs text-sidebar-muted-foreground/70"
                                >
                                  {inArcs === 0
                                    ? "Drag threads here"
                                    : `${inArcs} ${inArcs === 1 ? "thread" : "threads"} in its arcs`}
                                </li>,
                              );
                            }
                            for (const thread of group.threads) {
                              items.push(
                                renderThreadRow(
                                  thread,
                                  "active",
                                  undefined,
                                  group.headerless
                                    ? undefined
                                    : sidebarThreadGroupRowId(group.groupId),
                                  group.groupId ?? undefined,
                                ),
                              );
                            }
                            items.push(
                              <SidebarThreadGroupEnd
                                key={`thread-group-end:${groupKey}`}
                                groupId={group.groupId}
                              />,
                            );
                          }
                          continue;
                        }
                        if (derivedSections !== null && item.marker === "active-placeholder") {
                          for (const section of derivedSections) {
                            items.push(
                              <SidebarThreadGroupHeader
                                key={`group-by:${section.key}`}
                                groupId={section.key}
                                name={section.label}
                                count={section.count}
                                labelAccent={groupBy === "label" && section.key !== "unlabeled"}
                                collapsed={section.collapsed}
                                renaming={false}
                                hiddenThreads={section.hiddenThreads}
                                {...openThreadHeaderProps(holdsOpenThread(section.hiddenThreads))}
                                onToggle={toggleGroupBySection}
                              />,
                            );
                            for (const thread of section.threads) {
                              items.push(
                                renderThreadRow(
                                  thread,
                                  "active",
                                  undefined,
                                  sidebarThreadGroupRowId(section.key),
                                  // A labelled thread shows in each of its labels; drops stay in the one dragged from.
                                  fixedSectionArrangement === null ? undefined : section.key,
                                ),
                              );
                            }
                            if (fixedSectionArrangement !== null) {
                              items.push(
                                <SidebarThreadGroupEnd
                                  key={`group-by-end:${section.key}`}
                                  groupId={section.key}
                                />,
                              );
                            }
                          }
                          continue;
                        }
                        if (projectFolders !== null && item.marker === "active-placeholder") {
                          for (const folder of projectFolders) {
                            items.push(
                              <SidebarProjectFolderHeader
                                key={`project-folder:${folder.group.projectKey}`}
                                group={folder.group}
                                collapsed={folder.collapsed}
                                hiddenThreads={folder.hiddenThreads}
                                {...openThreadHeaderProps(holdsOpenThread(folder.hiddenThreads))}
                                onToggle={toggleProjectFolder}
                                onNewThread={startThreadInProjectFolder}
                                onContextMenu={handleProjectFolderContextMenu}
                                reorder={projectFolderReorder}
                                selected={selectedFolderKeys.has(folder.group.projectKey)}
                                dropSide={
                                  folderDrop?.key === folder.group.projectKey
                                    ? folderDrop.side
                                    : null
                                }
                              />,
                            );
                            const projectThreads = new Map(
                              folder.threads.map((thread) => [threadShellKey(thread), thread]),
                            );
                            const folderGroups = serverGroups.visibleRecords;
                            const groupedKeys = new Set<string>();
                            const openThreadGroupIds =
                              routeRowThreadKey !== null && projectThreads.has(routeRowThreadKey)
                                ? threadGroups.groups
                                    .filter((entry) => entry.threadKeys.includes(routeRowThreadKey))
                                    .map((entry) => entry.id)
                                : [];
                            const renderGroup = (group: Group, ancestorCollapsed: boolean) => {
                              const localGroup = threadGroups.groups.find(
                                (entry) => entry.id === group.id,
                              );
                              if (!localGroup) return;
                              const members = localGroup.threadKeys.flatMap((key) => {
                                const thread = projectThreads.get(key);
                                if (!thread) return [];
                                groupedKeys.add(key);
                                return [thread];
                              });
                              const children = folderGroups.filter(
                                (entry) => entry.parentId === group.id,
                              );
                              if (ancestorCollapsed) {
                                for (const child of children) renderGroup(child, true);
                                return;
                              }
                              const key = `${folder.group.projectKey}:${group.id}`;
                              const collapsed = localGroup.collapsed || folder.collapsed;
                              const groupRow = sidebarThreadGroupRowId(key);
                              const parentRow =
                                group.parentId === null
                                  ? sidebarFolderRowId(folder.group.projectKey)
                                  : sidebarThreadGroupRowId(
                                      `${folder.group.projectKey}:${group.parentId}`,
                                    );
                              items.push(
                                <SidebarThreadGroupHeader
                                  key={key}
                                  groupId={group.id}
                                  name={group.name}
                                  count={members.length}
                                  collapsed={collapsed}
                                  renaming={renamingGroupId === group.id}
                                  hiddenThreads={collapsed ? members : EMPTY_THREADS}
                                  {...openThreadHeaderProps(
                                    collapsed &&
                                      sidebarGroupHoldsThread(
                                        group.id,
                                        openThreadGroupIds,
                                        (id) => visibleGroupRecordsById.get(id)?.parentId,
                                      ),
                                  )}
                                  onToggle={toggleThreadGroup}
                                  onContextMenu={handleThreadGroupContextMenu}
                                  onCommitRename={commitThreadGroupRename}
                                  onCancelRename={cancelThreadGroupRename}
                                  nested={group.parentId !== null}
                                  navigationRowId={groupRow}
                                  navigationParent={parentRow}
                                />,
                              );
                              if (!collapsed) {
                                for (const thread of members) {
                                  items.push(
                                    renderThreadRow(
                                      thread,
                                      "active",
                                      sidebarFolderRowId(folder.group.projectKey),
                                      groupRow,
                                      group.id,
                                    ),
                                  );
                                }
                              }
                              items.push(
                                <SidebarThreadGroupEnd key={`${key}:end`} groupId={group.id} />,
                              );
                              for (const child of children) renderGroup(child, collapsed);
                            };
                            if (!folder.collapsed) {
                              for (const group of folderGroups.filter(
                                (entry) => entry.parentId === null,
                              )) {
                                const groupProjects = projectsByGroup.get(group.id);
                                if (
                                  folder.group.memberProjectRefs.some((ref) =>
                                    groupProjects?.has(`${ref.environmentId}:${ref.projectId}`),
                                  )
                                )
                                  renderGroup(group, false);
                              }
                            }
                            for (const thread of folder.threads) {
                              if (groupedKeys.has(threadShellKey(thread))) continue;
                              items.push(
                                renderThreadRow(
                                  thread,
                                  "active",
                                  sidebarFolderRowId(folder.group.projectKey),
                                ),
                              );
                            }
                            if (fixedSectionArrangement !== null) {
                              items.push(
                                <SidebarThreadGroupEnd
                                  key={`project-folder-end:${folder.group.projectKey}`}
                                  groupId={sidebarFolderRowId(folder.group.projectKey)}
                                />,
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
                                label="Pinned"
                                visible={from !== null}
                                isDropTarget={dragTargetSection === "pinned"}
                              />,
                            );
                            break;
                          case "pinned-divider":
                            items.push(
                              <SidebarDragBoundary
                                key="pinned-divider"
                                marker="pinned-divider"
                                label="Active"
                                visible={from !== null}
                                isDropTarget={dragTargetSection === "active"}
                              />,
                            );
                            break;
                          case "active-placeholder":
                            items.push(
                              <SidebarSectionPlaceholder
                                key="active-placeholder"
                                marker="active-placeholder"
                                label="Active"
                                showHint={
                                  from !== null &&
                                  (activeThreads.length === 0 ||
                                    (from === "active" &&
                                      activeThreads.length === 1 &&
                                      dragTargetSection !== null &&
                                      dragTargetSection !== "active"))
                                }
                                isDropTarget={dragTargetSection === "active"}
                              />,
                            );
                            break;
                          case "working-header":
                            break;
                          case "snoozed-header":
                            items.push(
                              <SidebarSectionHeader
                                key="snoozed-shelf-header"
                                marker="snoozed-header"
                                className="mt-auto"
                                label="Snoozed"
                                count={snoozedThreads.length}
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
                                className={cn(snoozedThreads.length === 0 && "mt-auto")}
                                label="Settled"
                                count={settledCount}
                                dragging={from !== null}
                                isDropTarget={dragTargetSection === "settled"}
                                dropTargetStore={isGroupDrag ? groupDropStore : undefined}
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
                                label="Settled"
                                showHint={
                                  from !== null &&
                                  (renderedSettledThreads.length === 0 ||
                                    (from === "settled" &&
                                      renderedSettledThreads.length === 1 &&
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
                    {isGroupDrag ? <SidebarGroupDropIndicator store={groupDropStore} /> : null}
                    {settledShelfExpanded && hiddenSettledCount > 0 ? (
                      <li className="list-none">
                        <button
                          type="button"
                          data-sidebar-row="settled:more"
                          data-sidebar-parent="shelf:settled"
                          aria-disabled={olderSettledShelf.loading}
                          onClick={() => {
                            if (olderSettledShelf.loading) return;
                            olderSettledShelf.retry();
                            showMoreSettled();
                          }}
                          className="flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-left text-sm text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground aria-disabled:cursor-default"
                        >
                          {/* Plus means "add", so revealing more uses a chevron. */}
                          <ChevronDownIcon aria-hidden className="size-4 shrink-0" />
                          {olderSettledShelf.loading
                            ? "Loading"
                            : olderSettledShelf.failed
                              ? "Could not load older threads. Retry"
                              : `Show ${Math.min(hiddenSettledCount, SETTLED_TAIL_PAGE_COUNT)} more`}
                        </button>
                      </li>
                    ) : null}
                  </ul>
                </SortableContext>
              </DndContext>
            </TooltipProvider>
          ) : null}
        </SidebarGroup>
      </SidebarContent>
    </>
  );
}
