import { useListStillComing } from "../hooks/useListStillComing";
import { isListedThreadLineage, type Profile } from "@weave/contracts";
import { useDeletionQuestion } from "../hooks/useDeletionQuestion";
import { erasesThreads } from "../state/threadErasure";
import {
  type HitCount,
  OTHER_HITS,
  OtherHitsRow,
  useOpenedHits,
  useOtherHits,
} from "../profiles/otherHits";
import { useProfiles } from "../profiles/profiles";
import { homeOf, isShownIn, onlyProfileOn, scopeIn, threadsIn } from "../profiles/profiles.logic";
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
  type GroupCommand,
  PROVIDER_DISPLAY_NAMES,
  ProviderDriverKind,
} from "@weave/contracts";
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
import { ThreadLabelDot, useKeepThreadLabelColors } from "./sidebar/threadLabelAccent";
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
  type CollisionDetection,
  type Active,
  type DragEndEvent,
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
import { findForMessageMatch } from "@weave/client-runtime/state/thread-find";
import { openThreadFindOnQuery } from "./chat/threadFindStore";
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
  ArrowDownLeftIcon,
  ArrowUpRightIcon,
  ChevronDownIcon,
  RotateCwIcon,
  SettingsIcon,
  TargetIcon,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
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
import { ensureLocalApi, readLocalApi } from "../localApi";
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
import { openAskThreads } from "./AskThreadsDialog";
import { askCandidates } from "./askThreads.logic";
import { useAcknowledgeThreadWoke, useThreadActions } from "../hooks/useThreadActions";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useProjectPin } from "../hooks/useProjectGroupUpdate";
import { isCommandPaletteOpen } from "../commandPaletteBus";
import { useSortedProjectGroups, useUnsortedProjectGroups } from "../hooks/useSidebarProjectGroups";
import { registerSettleAndAdvance } from "../settleAndAdvance";
import { registerCommands } from "../shortcuts/dispatcher";
import { useLiveShellEnvironments } from "./initiative/state";
import { registerNextWaiting } from "./waiting/threadList/nextWaitingCommand";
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
import { useProfileStorage } from "../profiles/useProfileStorage";
import {
  claimSidebarSort,
  forgetSidebarSort,
  saveSidebarOrders,
  updateSidebarSetting,
  useSidebarList,
} from "../hooks/useSidebarList";
import { showThreadUndoNotice } from "../hooks/showThreadUndoNotice";
import { AsyncResult } from "effect/reactivity";
import { registerSidebarSort } from "./sidebar/sidebarSort";
import { type SidebarSortScope, sortSidebarByRecency } from "./sidebar/sortSidebar.logic";
import {
  layoutSidebarArcs,
  planSidebarFiling,
  projectionsAfter,
  type SidebarGroupChange,
  sidebarRowPlaces,
  moveSidebarEntries,
  nextNeedingKey,
  placeShownEntries,
  resolveSidebarEntryDrop,
  sidebarArcsOf,
  sidebarAreasOf,
  sidebarEntryThreads,
  sidebarThreadNeed,
  type SidebarArc,
  type SidebarDropBlock,
  type SidebarEntry,
  type SidebarEntryDrop,
  type SidebarArcArea,
} from "./sidebar/sidebarArcs.logic";
import { registerShownArc } from "./sidebar/shownArc";
import {
  SidebarArcHeading,
  type SidebarArcLinkGroup,
  SidebarArcLinks,
  SidebarAreaEnd,
  SidebarAreaHeading,
  SidebarHiddenNeeds,
} from "./sidebar/SidebarArcs";
import {
  OPEN_THREAD_OUTLINE_COLOR,
  ROW_HOVER_DELAY_MS,
  type SidebarFolderDepth,
  sidebarFolderEdge,
} from "./sidebar/sidebarRowStyles";
import { SidebarCustomize } from "./sidebar/SidebarCustomize";
import { openInitiative } from "./initiative/openInitiative";
import { sideAreaOpenRequests, takeSideAreaFocusRequest } from "../toolSidebarStore";
import { openThreadQuestions } from "./questions/openThreadQuestions";
import { isTypingMessage } from "./questions/questionComposer";
import { focusOpenQuestionCard } from "./questions/waitingToolState";
import { useNowMinute } from "../hooks/useNowMinute";
import {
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
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import type { SidebarFilters } from "@weave/contracts/settings";
import { ProjectEnvironmentBadge } from "./ProjectEnvironmentBadge";
import { SidebarFilterPanel, type SidebarFilterKind } from "./sidebar/SidebarFilterPanel";
import { SidebarFilteredNeeds, SidebarFilterPills } from "./sidebar/SidebarFilterPills";
import {
  type ThreadMenuItem,
  buildDraftActionMenuItems,
  buildThreadActionMenuItems,
  type ThreadFilterValue,
  threadFilterItemId,
  threadActionRequiresOperate,
} from "./threadActionMenu.logic";
import { showThreadMenu } from "./ThreadMenu";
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
  firstValidTimestampMs,
  isSidebarNestedLinkClick,
  isTrailingDoubleClick,
  orderItemsByPreferredIds,
  planSidebarThreadDrop,
  resolveAdjacentThreadId,
  resolveSidebarSweepKeys,
  resolveSidebarDropTarget,
  resolveSidebarDropVerb,
  resolveSidebarThreadSection,
  resolveSidebarReorderableThreadKeys,
  searchSidebarThreads,
  neighbourAfterThreadPark,
  shouldNavigateAfterThreadPark,
  sidebarListItemId,
  sidebarMarkerId,
  sidebarThreadKeyAtY,
  sortPinnedThreadsForSidebar,
  sortSidebarV2ProjectGroups,
  sortWorkingThreadsBySend,
  useSnoozeWakeClock,
  resolveSidebarRowStatus,
  resolveThreadLastVisitedAt,
  threadShortcutContext,
  useThreadJumpHintsVisible,
  type SidebarListItem,
  type SidebarSection,
} from "./Sidebar.logic";
import { restrictBelowSidebarLabel } from "./Sidebar.drag";
import { SidebarPointerSensor } from "./Sidebar.pointer";
import { createSidebarListMotion } from "./Sidebar.motion";
import { createSidebarShiftGuard } from "./Sidebar.shiftGuard";
import { holdSidebarRowsInUse } from "./sidebar/sidebarRowHold";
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
import { leaveSavedSidebarFilter, NO_SIDEBAR_FILTERS } from "../hooks/useSavedSidebarViews";
import { ProjectRowActions } from "./ProjectComboboxRow";
import { isProjectPinShortcut, ProjectPinButton } from "./ProjectPinButton";
import { SavedListNote } from "./sidebar/SavedListNote";
import { SidebarContent, SidebarGroup, useSidebar } from "./ui/sidebar";
import { SidebarThreadHeader } from "./sidebar/SidebarThreadHeader";
import { readScratchProjectActions, useDefaultPlace } from "../hooks/useScratchProject";
import { useStartNewThread } from "../hooks/useStartNewThread";
import { StartNewThread } from "./StartNewThread";
import { useCatalogEnvironmentIds, useEnvironments } from "../state/environments";
import { useLongSilences } from "../state/silentEnvironments";
import { useRemoveEnvironment } from "./settings/environments/useRemoveEnvironment";
import { distinctEnvironmentLabels } from "@weave/client-runtime/environment-labels";
import { isEnvironmentOnThisComputer } from "../connection/desktopLocal";
import { EnvironmentAccentDot } from "./EnvironmentAccent";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";
import {
  SidebarComputerLocalityIcon,
  sidebarComputerLocalityLabel,
} from "./sidebar/SidebarComputerLocalityIcon";
import {
  groupSidebarComputers,
  isSidebarComputerThreadShown,
  pruneSidebarComputerScope,
  resolveSidebarComputerScope,
} from "./sidebar/sidebarComputerFilter.logic";
import {
  COMPUTER_LOCALITIES,
  computerFilterValues,
  filterChoicesOf,
  filtersOf,
  HiddenFilterValues,
  NOTHING_HIDDEN,
  OTHER_COMPUTERS,
  passesFilter,
  type SidebarFilterChoices,
  type SidebarFilterKindId,
  sidebarFilterMode,
  type SidebarFilterMode,
  StoredFilterIds,
  storedFilterIds,
  THIS_COMPUTER,
  toggleFilterChoice,
} from "@weave/client-runtime/state/sidebar-filters";
import { pressedFilterMode } from "./sidebar/pressedFilterMode";
import {
  SidebarSelectionBar,
  SidebarSelectionRoom,
  type SidebarSelectionMenu,
} from "./sidebar/SidebarSelectionBar";
import { SidebarFilterProvider } from "./sidebar/SidebarFilterContext";
import { createSidebarRowPlace } from "./sidebar/sidebarRowPlace";
import { ProviderInstanceIcon } from "./chat/ProviderInstanceIcon";
import { TooltipProvider } from "./ui/tooltip";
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
import { useUnaskedDraft } from "../lib/unaskedDraft";
import { SidebarDraftBlock } from "./sidebar/SidebarDraftBlock";
import { isSidebarDraftInScope } from "./sidebar/SidebarDraftBlock.logic";
import {
  createSidebarGroupDropStore,
  SidebarGroupDropIndicator,
  SidebarThreadGroupEnd,
  SidebarThreadGroupHeader,
  sidebarThreadGroupRowId,
  type SidebarDropPlaces,
  type SidebarDropPlan,
  type SidebarGroupDropState,
  type SidebarGroupGeometry,
  type SidebarShelfDrop,
} from "./sidebar/SidebarThreadGroupHeader";
import { createSidebarEdgeScroll } from "./sidebar/sidebarEdgeScroll";
import {
  EMPTY_SIDEBAR_THREAD_GROUPS,
  placeSidebarFolderThreads,
  resolveSidebarFolderDrop,
  resolveSidebarGroupHit,
  resolveSidebarShelfHit,
  stepSidebarFolderThread,
  type SidebarGroupHitRow,
  type SidebarThreadGroupArrangement,
} from "./sidebar/sidebarThreadGroups.logic";
import {
  type SidebarGroupBy,
  SidebarThreadOrder,
  sectionSidebarFamilies,
} from "./sidebar/sidebarGroupBy.logic";
import { getTriggerDisplayModelName } from "./chat/providerIconUtils";
import {
  SidebarProjectFolderHeader,
  sidebarFolderRowId,
} from "./sidebar/SidebarProjectFolderHeader";
import { SidebarListPosition, SidebarSectionHeader } from "./sidebar/SidebarListMarkers";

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
const CollapsedGroupBySections = Schema.Array(Schema.String);
const LABEL_FILTER_KEY = "weave:sidebar:label-filter";
const PROVIDER_FILTER_KEY = "weave:sidebar:provider-filter";
const HIDDEN_FILTER_KEY = "weave:sidebar:hidden-filter";
const INITIATIVE_FILTER_KEY = "weave:sidebar:initiative-filter";
const SidebarProviderFilter = Schema.Array(Schema.String);
const LOCALITY_VALUES = [
  {
    id: THIS_COMPUTER,
    label: "This computer",
    icon: <ArrowDownLeftIcon aria-hidden className="size-3.5 shrink-0 text-success-foreground" />,
  },
  {
    id: OTHER_COMPUTERS,
    label: "Other computers",
    icon: <ArrowUpRightIcon aria-hidden className="size-3.5 shrink-0 text-warning-foreground" />,
  },
].map((value) => ({ ...value, section: "Where it runs" }));
const AUTOMATION_THREAD_FILTER_KEY = "weave:sidebar:automation-threads";
const REMOTE_SUBAGENT_FILTER_KEY = "weave:sidebar:remote-subagents";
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

interface ValueFilter {
  readonly only: readonly string[];
  readonly hide: readonly string[];
}

const NO_VALUE_FILTER: ValueFilter = { only: [], hide: [] };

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
  readonly labelFilter: ValueFilter;
  readonly providerFilter: ValueFilter;
  readonly providerOf: (thread: EnvironmentThreadShell) => string;
  /** The threads of the initiatives chosen in the filter, or null for every thread. */
  readonly initiativeThreadKeys: ReadonlySet<string> | null;
  readonly routeRowThreadKey: string | null;
  /** The servers the filter lets through, or null for every server. */
  readonly environmentScope: ReadonlySet<string> | null;
  /** The servers left out by name, which leaves out the open thread too. */
  readonly hiddenEnvironmentIds: ReadonlySet<string>;
  readonly threadOrder: SidebarThreadOrder;
}

const NO_IDS: readonly string[] = [];
const NO_ARC_HOMES: Readonly<Record<string, string>> = {};
const ARC_DRAG_TYPE = "application/x-weave-sidebar-arc";
const ARC_HOLD_IDLE_MS = 4_000;
const ARC_FOCUS_DELAY_MS = 200;
const ROW_MARK_MS = 1_800;
// Pinned is empty until something is in it, so half of the first row takes the drop too.
const PIN_REACH_PX = 14;
const LOOSE_THREADS_ID = "loose";
// Each heading's rows are one container for a drag. Its id is not a stored group's id.
const arcDropId = (arcId: string) => `arc:${arcId}`;
const placedDropId = (threadKey: string) => `placed:${threadKey}`;
const folderDropId = (folderId: string | null) =>
  folderId === null ? LOOSE_THREADS_ID : `in-folder:${folderId}`;

const activatorY = ({ activatorEvent }: DragStartEvent) =>
  activatorEvent instanceof PointerEvent ? activatorEvent.clientY : 0;
const draggedTitle = (active: Active) => {
  const title: unknown = active.data.current?.title;
  return typeof title === "string" ? title : "the thread";
};
// dnd-kit would read out ids, and finds no target since the list works out the drop itself.
const DRAG_ACCESSIBILITY = {
  announcements: {
    onDragStart: ({ active }: { active: Active }) => `Picked up ${draggedTitle(active)}.`,
    onDragOver: () => undefined,
    onDragEnd: ({ active }: { active: Active }) => `Let go of ${draggedTitle(active)}.`,
    onDragCancel: ({ active }: { active: Active }) => `${draggedTitle(active)} stays where it was.`,
  },
};

const OUTSIDE_FOLDERS_MIN_HEIGHT = 28;

/** Measures what a drag among arcs and folders can land beside or in, in list coordinates. */
function measureDropPlaces(
  list: HTMLElement,
  entries: ReadonlyArray<SidebarEntry<EnvironmentThreadShell>>,
  closedIds: readonly string[],
  /** The threads below a level's entries, each with its forks. */
  familiesBelow: (folderId: string | null) => ReadonlyArray<readonly string[]>,
): SidebarDropPlaces {
  const items = [...list.children].filter(
    (item): item is HTMLElement => item instanceof HTMLElement,
  );
  // Where a row settles, not where it is while the list still slides it there.
  const bottomOf = (item: HTMLElement) => item.offsetTop + item.offsetHeight;
  const startOf = (id: string) =>
    items.findIndex(
      ({ dataset }) => dataset.sidebarGroupHeader === id || dataset.threadGroup === id,
    );
  const headingId = (entry: SidebarEntry<EnvironmentThreadShell>) =>
    entry.kind === "arc"
      ? arcDropId(entry.id)
      : entry.kind === "thread"
        ? placedDropId(entry.id)
        : folderDropId(entry.id);
  // An entry runs until the next one, or whatever closes its level.
  const ends = (item: HTMLElement, id: string) =>
    item.dataset.sidebarGroupHeader !== undefined ||
    item.dataset.sidebarEntryEnd !== undefined ||
    (item.dataset.threadGroup?.startsWith("placed:") === true && item.dataset.threadGroup !== id) ||
    item.dataset.threadGroup?.startsWith("in-folder:") === true;
  const measureBelow = (folderId: string | null) =>
    familiesBelow(folderId).flatMap((family): SidebarDropBlock[] => {
      const rows = items.filter(
        ({ dataset }) =>
          dataset.threadGroup === folderDropId(folderId) &&
          family.includes(dataset.threadItem ?? ""),
      );
      const [head] = rows;
      if (head === undefined) return [];
      const bottom = bottomOf(rows.at(-1)!);
      return [
        {
          id: family[0]!,
          kind: "thread",
          folderId,
          top: head.offsetTop,
          headingBottom: bottom,
          bottom,
          entriesBottom: bottom,
          collapsed: false,
        },
      ];
    });
  const measure = (
    entry: SidebarEntry<EnvironmentThreadShell>,
    folderId: string | null,
  ): SidebarDropBlock[] => {
    const start = startOf(headingId(entry));
    const heading = items[start];
    if (heading === undefined) return [];
    const top = heading.offsetTop;
    const headingBottom = bottomOf(heading);
    const base = { id: entry.id, kind: entry.kind, folderId, top, headingBottom };
    if (entry.kind !== "area") {
      const next = items.findIndex((item, index) => index > start && ends(item, headingId(entry)));
      const bottom = bottomOf(items[(next === -1 ? items.length : next) - 1]!);
      return [{ ...base, bottom, entriesBottom: bottom, collapsed: false }];
    }
    if (closedIds.includes(entry.id)) {
      const hidden = entry.entries.map((inner) => ({
        ...base,
        id: inner.id,
        kind: inner.kind,
        folderId: entry.id,
        top: headingBottom,
        bottom: headingBottom,
        entriesBottom: headingBottom,
        collapsed: false,
      }));
      return [
        { ...base, bottom: headingBottom, entriesBottom: headingBottom, collapsed: true },
        ...hidden,
      ];
    }
    const inside = [
      ...entry.entries.flatMap((inner) => measure(inner, entry.id)),
      ...measureBelow(entry.id),
    ];
    const end = items.find(({ dataset }) => dataset.sidebarEntryEnd === entry.id);
    const last = inside.findLast((block) => block.folderId === entry.id);
    return [
      {
        ...base,
        bottom: bottomOf(end ?? heading),
        entriesBottom: last?.bottom ?? headingBottom,
        collapsed: false,
      },
      ...inside,
    ];
  };
  const blocks = [...entries.flatMap((entry) => measure(entry, null)), ...measureBelow(null)];
  const first = items.findIndex(({ dataset }) => dataset.sidebarActiveStart !== undefined) + 1;
  const end = items.findIndex(({ dataset }) => dataset.sidebarGroupEnd === LOOSE_THREADS_ID);
  // An outer folder comes before the one in it, whose region is the more precise.
  const regions = new Map<string | null, ReadonlyArray<{ top: number; height: number }>>(
    blocks.flatMap(({ id, kind, top, bottom }) =>
      kind === "area" && bottom > top ? [[id, [{ top, height: bottom - top }]] as const] : [],
    ),
  );
  const inFolder = (item: HTMLElement) =>
    [...regions.values()].some(
      ([part]) => item.offsetTop >= part!.top && item.offsetTop < part!.top + part!.height,
    );
  const outside: Array<{ top: number; height: number }> = [];
  let isOutside = false;
  for (const item of items.slice(first, end)) {
    if (item.offsetHeight === 0) continue;
    const wasOutside = isOutside;
    isOutside = !inFolder(item);
    if (!isOutside) continue;
    const part = wasOutside ? outside.at(-1) : undefined;
    if (part === undefined) outside.push({ top: item.offsetTop, height: item.offsetHeight });
    else part.height = bottomOf(item) - part.top;
  }
  // With everything in folders, the space under the last one still leads out of them.
  if (outside.length === 0) {
    outside.push({ top: items[end]?.offsetTop ?? 0, height: OUTSIDE_FOLDERS_MIN_HEIGHT });
  }
  regions.set(null, outside);
  const shelf = items.find(
    ({ dataset }) =>
      dataset.testid === "sidebar-snoozed-header" || dataset.testid === "sidebar-settled-header",
  );
  return {
    blocks,
    regions,
    top: items[first - 1]?.offsetTop ?? 0,
    bottom: shelf?.offsetTop ?? list.offsetHeight,
  };
}

/** The folder at `y`, null outside every folder, or undefined outside the threads and arcs. */
function folderAt({ regions, top, bottom }: SidebarDropPlaces, y: number) {
  if (y < top || y >= bottom) return undefined;
  const holding = [...regions].filter(
    ([folderId, parts]) =>
      folderId !== null && parts.some((part) => y >= part.top && y < part.top + part.height),
  );
  return holding.at(-1)?.[0] ?? null;
}

/** Where a thread from elsewhere lands when dropped on the threads below the arcs. */
function belowEntriesDrop(
  arrangement: SidebarThreadGroupArrangement,
  hit: NonNullable<ReturnType<typeof resolveSidebarGroupHit>>,
) {
  const families = arrangement.groups.find(({ group }) => group.id === hit.groupId)?.families;
  if (families === undefined || hit.groupId == null) return null;
  const heads = families.map((family) => family[0]!);
  if (hit.kind === "header") return { groupId: hit.groupId, beforeKey: heads[0] ?? null };
  const index = families.findIndex((family) => family.includes(hit.key));
  return {
    groupId: hit.groupId,
    beforeKey: hit.after ? (heads[index + 1] ?? null) : heads[index]!,
  };
}

interface MovingThread {
  readonly key: string;
  /** Dragged without its parent, beside which it otherwise stays. */
  readonly fork: boolean;
  /** The rows it was dragged from; null for one from Pinned, Snoozed or Settled. */
  readonly containerId: string | null;
}

/** Rows that share a heading: an arc's, a section's, or a folder's own. */
interface SidebarContainer {
  readonly id: string;
  readonly folderId: string | null;
  readonly collapsed: boolean;
  readonly threads: readonly EnvironmentThreadShell[];
  /** The threads a closed container hides. */
  readonly hiddenThreads: readonly EnvironmentThreadShell[];
}

/** Names a chosen filter value that is archived, done or gone. */
const unavailable = (name: string | undefined, kind: string) =>
  name === undefined ? `Unavailable ${kind}` : `${name} (unavailable)`;

const threadFamilies = (threads: readonly EnvironmentThreadShell[]) =>
  groupSidebarThreadFamilies(threads).reduce<EnvironmentThreadShell[][]>(
    (families, { thread, depth }) => {
      if (depth === 0 || families.length === 0) families.push([thread]);
      else families.at(-1)!.push(thread);
      return families;
    },
    [],
  );
/** Under an arc a fork is a row like any other. */
const containerFamilies = (id: string, threads: readonly EnvironmentThreadShell[]) =>
  id.startsWith("arc:") ? threads.map((thread) => [thread]) : threadFamilies(threads);

const foldThreads = (collapsed: boolean, all: readonly EnvironmentThreadShell[]) => ({
  collapsed,
  count: all.length,
  // A closed container hides every row, the open thread's too; its heading stands in.
  threads: collapsed ? EMPTY_THREADS : all,
  hiddenThreads: collapsed ? all : EMPTY_THREADS,
});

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
}

/** The project most of the threads share, so only a row that differs names its own. */
function commonThreadPlace(threads: readonly EnvironmentThreadShell[]): ArcRowMarks {
  const most = (values: readonly string[]) => {
    const counts = new Map<string, number>();
    for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
    return [...counts].toSorted((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  };
  return {
    projectId: most(threads.map((thread) => thread.projectId)),
  };
}

function scrollSidebarToTop(content: HTMLElement | null) {
  content?.closest("[data-slot=scroll-area-viewport]")?.scrollTo({ top: 0 });
}

function threadShellKey(thread: Pick<SidebarThreadSummary, "environmentId" | "id">): string {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

// A drag finds its drop from the pointer. One array for every move: a new empty one would change dnd-kit's context and re-render each row.
const NO_COLLISION_LIST: ReturnType<CollisionDetection> = [];
const NO_COLLISIONS: CollisionDetection = () => NO_COLLISION_LIST;
// Rows hold still during a drag; an indicator shows where they land.
const NO_SORTING = () => null;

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
  readonly labelFilter: ValueFilter;
  readonly providerFilter: ValueFilter;
  readonly providerOf: (thread: EnvironmentThreadShell) => string;
  readonly hiddenEnvironmentIds: ReadonlySet<string>;
  readonly initiativeThreadKeys: ReadonlySet<string> | null;
  // Set when the list groups by project: the projects to section threads by, in order.
  readonly projectSections: readonly SidebarProjectSnapshot[] | null;
  // Keeps projects with no active threads, so one the user filtered to or pinned can start one.
  readonly keepEmptyProjects: (group: SidebarProjectSnapshot) => boolean;
  // Set when the list groups by label: the labels to use as headings, in order.
  readonly labelHeadings: readonly string[] | null;
  // Set when the list groups by another thread property.
  readonly sectionOf:
    | ((thread: EnvironmentThreadShell) => { readonly key: string; readonly label: string })
    | null;
  readonly closedSections: ReadonlySet<string>;
  readonly environmentScope: ReadonlySet<string> | null;
  readonly threadOrder: SidebarThreadOrder;
  readonly layout: {
    readonly projections: readonly GroupProjection[];
    readonly byArc: boolean;
    readonly folders: "hidden" | "with-threads" | "all";
    // Where Fixed puts a thread it has no place for yet.
    readonly newThreads: "top" | "bottom";
    readonly manualOrder: readonly string[];
    readonly entryOrder: readonly string[];
    readonly placesThreads: boolean;
    // Fixed holds only the headings, and the threads follow recency around them.
    readonly threadsByRecency: boolean;
    readonly heldOrder: readonly string[] | null;
    readonly chosenArcs: Readonly<Record<string, string>>;
    readonly runStartsMove: boolean;
    readonly closedIds: ReadonlySet<string>;
  };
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
    projectSections,
    keepEmptyProjects,
    automationFilter,
    remoteSubagentFilter,
    labelFilter,
    providerFilter,
    providerOf,
    hiddenEnvironmentIds,
    initiativeThreadKeys,
    labelHeadings,
    sectionOf,
    closedSections,
    environmentScope,
    threadOrder,
  } = input;
  const nowMinute = useNowMinute();
  // Minute-quantized clocks would delay second-precise snooze wakes by up to a minute.
  const snoozeWakeClock = useSnoozeWakeClock(threads);
  const [settledShelfExpanded, setSettledShelfExpanded] = useProfileStorage(
    SETTLED_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  const [snoozedShelfExpanded, setSnoozedShelfExpanded] = useProfileStorage(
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
    providerFilter,
    providerOf,
    hiddenEnvironmentIds,
    initiativeThreadKeys,
    routeRowThreadKey,
    environmentScope,
    threadOrder,
  });

  const { pinnedThreads, activeThreads, snoozedThreads, settledThreads } = partition;
  const { open: openProfile } = useProfiles();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  // Older settled threads load in pages; the shelf lists them only as far as they are loaded.
  const olderSettledShelf = useOlderSettledShelf({
    scopes: olderSettledScopes(
      [...serverConfigs.keys()].filter(
        (id) => environmentScope === null || environmentScope.has(id),
      ),
      scopedProjectKeys,
    ).flatMap((scope) => scopeIn(scope, openProfile, primaryEnvironmentId)),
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
  const { closedIds } = input.layout;
  const byHand = {
    ...input.layout,
    order: threadOrder,
    threads: activeThreads,
    listedElsewhere: [...pinnedThreads, ...snoozedThreads],
  };
  const followed = input.layout.threadsByRecency
    ? sortSidebarByRecency({
        layout: byHand,
        sectionOf,
        threadOrder: byHand.manualOrder,
        scope: "threads",
      })
    : null;
  const layout = layoutSidebarArcs(
    followed === null
      ? byHand
      : { ...byHand, manualOrder: followed.threadOrder, entryOrder: followed.entryOrder },
  );
  // What the list shows under a folder, or outside every folder, that no arc lists.
  const bodyOf = (folderId: string | null, threads: readonly EnvironmentThreadShell[]) => {
    const scope = folderId === null ? "" : `${folderId}/`;
    const families = threadFamilies(threads);
    const flat = families.flat();
    const projects =
      projectSections === null
        ? null
        : groupSidebarThreadsByProject(
            projectSections,
            flat,
            folderId === null ? keepEmptyProjects : () => false,
          ).map(({ group, threads }) => {
            const id = scope + sidebarFolderRowId(group.projectKey);
            // Outside folders, a project keeps the open state it has across the app.
            const collapsed =
              folderId === null
                ? !resolveProjectExpanded(projectExpandedById, sidebarFolderExpansionKeys(group))
                : closedSections.has(id);
            return { id, group, ...foldThreads(collapsed, threads) };
          });
    const derived =
      labelHeadings !== null
        ? sectionSidebarThreadLabels(flat, (thread) => thread.tags, labelHeadings)
        : sectionOf === null
          ? null
          : sectionSidebarFamilies(families, sectionOf).map((section) => ({
              ...section,
              heading: undefined,
            }));
    const sections =
      derived?.map(({ key, label, heading, items }) => ({
        id: scope + key,
        label,
        heading,
        ...foldThreads(closedSections.has(scope + key), items),
      })) ?? [];
    return {
      projects: projects ?? [],
      sections,
      threads: projects === null && derived === null ? flat : EMPTY_THREADS,
    };
  };
  const looseBody = bodyOf(null, layout.loose);
  const folders = sidebarAreasOf(layout.entries);
  const folderBodies = new Map(
    folders.map(({ id, threads }) => [id, bodyOf(id, threads)] as const),
  );
  // A closed folder hides the folders in it too.
  const hidingFolders = new Set(
    folders
      .filter(({ id }) => closedIds.has(id))
      .flatMap((folder) => [folder.id, ...sidebarAreasOf(folder.entries).map(({ id }) => id)]),
  );
  const arcContainer = (
    arc: SidebarArc<EnvironmentThreadShell>,
    folderId: string | null,
  ): SidebarContainer => ({
    id: arcDropId(arc.id),
    folderId,
    ...foldThreads(
      arcFold(arc, closedIds).closed || (folderId !== null && hidingFolders.has(folderId)),
      arc.threads,
    ),
  });
  const bodyContainers = (
    folderId: string | null,
    body: ReturnType<typeof bodyOf>,
  ): SidebarContainer[] => {
    const closed = folderId !== null && hidingFolders.has(folderId);
    return [
      ...[...body.projects, ...body.sections].map((section) => ({
        id: section.id,
        folderId,
        ...foldThreads(closed || section.collapsed, [...section.threads, ...section.hiddenThreads]),
      })),
      { id: folderDropId(folderId), folderId, ...foldThreads(closed, body.threads) },
    ];
  };
  const entryContainers = (
    entry: SidebarEntry<EnvironmentThreadShell>,
    folderId: string | null,
  ): SidebarContainer[] => {
    if (entry.kind === "arc") return [arcContainer(entry, folderId)];
    if (entry.kind === "thread") {
      const closed = folderId !== null && hidingFolders.has(folderId);
      return [
        {
          id: placedDropId(entry.id),
          folderId,
          ...foldThreads(closed, sidebarEntryThreads([entry])),
        },
      ];
    }
    return [
      ...entry.entries.flatMap((inner) => entryContainers(inner, entry.id)),
      ...bodyContainers(entry.id, folderBodies.get(entry.id)!),
    ];
  };
  // In the order the list shows them.
  const containers: readonly SidebarContainer[] = [
    ...layout.entries.flatMap((entry) => entryContainers(entry, null)),
    ...bodyContainers(null, looseBody),
  ];
  const dragArrangement: SidebarThreadGroupArrangement = {
    groups: containers.map(({ id, collapsed, threads }) => ({
      group: { id, name: "", collapsed, threadKeys: [] },
      families: containerFamilies(id, threads).map((family) => family.map(threadShellKey)),
    })),
    ungrouped: [],
    ungroupedAt: 0,
    freshAtEnd: true,
  };
  const displayedActiveThreads = containers.flatMap(({ threads }) => threads);
  const orderedThreads = [
    ...pinnedThreads,
    ...displayedActiveThreads,
    ...visibleSnoozedThreads,
    ...renderedSettledThreads,
  ];
  // Next and previous thread step out of a closed group from where its open thread sits.
  const traversalThreads = [
    ...pinnedThreads,
    ...containers.flatMap(({ collapsed, hiddenThreads, threads }) =>
      collapsed ? routeThreadOnly(hiddenThreads, routeRowThreadKey) : threads,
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
    layout,
    /** Whose place in the hand order an entry on screen has. */
    handPlaceOf: (id: string) => followed?.placeOf.get(id) ?? id,
    /** The hand orders after sorting once by recency, along with what a filter hides. */
    sortedByRecency: (
      scope: SidebarSortScope,
      showsFolders: boolean,
      handOrder: readonly string[],
    ) => {
      const unfiltered = partitionSidebarThreads({
        ...input,
        clockKey: "",
        optimisticDrop: null,
        scopedProjectKeys: null,
        automationFilter: "show",
        remoteSubagentFilter: remoteSubagentFilter === "only" ? "show" : remoteSubagentFilter,
        labelFilter: NO_VALUE_FILTER,
        providerFilter: NO_VALUE_FILTER,
        hiddenEnvironmentIds: new Set(),
        initiativeThreadKeys: null,
        environmentScope: null,
      });
      return sortSidebarByRecency({
        layout: {
          ...input.layout,
          folders: showsFolders ? "all" : "hidden",
          order: "fixed",
          threads: unfiltered.activeThreads,
          listedElsewhere: [...unfiltered.pinnedThreads, ...unfiltered.snoozedThreads],
        },
        sectionOf,
        threadOrder: handOrder,
        scope,
      });
    },
    /** Where rows are after a change, with one dragged from a shelf back among the active. */
    placesAfter: (change: SidebarGroupChange | null, draggedKey: string) => {
      const isDragged = (thread: EnvironmentThreadShell) => threadShellKey(thread) === draggedKey;
      const back = activeThreads.some(isDragged) ? [] : threads.filter(isDragged);
      if (change === null && back.length === 0) return sidebarRowPlaces(layout);
      const { projections } = input.layout;
      return sidebarRowPlaces(
        layoutSidebarArcs({
          ...input.layout,
          projections: change === null ? projections : projectionsAfter(projections, change),
          order: threadOrder,
          threads: [...activeThreads, ...back],
          listedElsewhere: [...pinnedThreads, ...snoozedThreads].filter(
            (thread) => !isDragged(thread),
          ),
        }),
      );
    },
    looseBody,
    folderBodies,
    containers,
    dragArrangement,
    toggleProjectSection: (group: SidebarProjectSnapshot) => {
      const keys = sidebarFolderExpansionKeys(group);
      setProjectExpanded(keys, !resolveProjectExpanded(projectExpandedById, keys));
    },
    renderedSettledThreads,
    visibleSnoozedThreads,
    familyDepthByKey: new Map(
      [
        pinnedThreads,
        ...containers.flatMap(({ id, threads }) => (id.startsWith("arc:") ? [] : [threads])),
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
    // Closed groups count too, where they sit. Snoozed and settled threads are put away.
    needOrder: [
      ...new Map(
        [
          ...pinnedThreads,
          ...containers.flatMap(({ hiddenThreads, threads }) => [...threads, ...hiddenThreads]),
        ].map((thread) => [threadShellKey(thread), thread] as const),
      ),
    ],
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
  const visible: EnvironmentThreadShell[] = [];
  const filteredOut: EnvironmentThreadShell[] = [];
  for (const thread of threads) {
    const isShown =
      isSidebarV2VisibleThread(thread, scopedProjectKeys, effectiveDelegatedUnderParent) &&
      passesFilter(input.labelFilter.only, input.labelFilter.hide, thread.tags ?? NO_IDS) &&
      passesFilter(input.providerFilter.only, input.providerFilter.hide, [
        input.providerOf(thread),
      ]) &&
      !input.hiddenEnvironmentIds.has(thread.environmentId) &&
      (input.initiativeThreadKeys === null ||
        input.initiativeThreadKeys.has(threadShellKey(thread))) &&
      isSidebarAutomationThreadShown(thread, input.automationFilter, input.routeRowThreadKey) &&
      isSidebarRemoteSubagentThreadShown(
        thread,
        input.remoteSubagentFilter,
        input.routeRowThreadKey,
      ) &&
      isSidebarComputerThreadShown(thread, input.environmentScope, input.routeRowThreadKey);
    (isShown ? visible : filteredOut).push(thread);
  }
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
    filteredOutThreads: filteredOut,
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
  const serverConfigs = useServerConfigs();
  const providerEntriesByEnvironment = useAtomValue(sidebarProviderEntriesAtom);
  // Rows read from the unsorted ones: what they show of a project must not change with its place.
  const unsortedGroups = useUnsortedProjectGroups({ fixedOrder: fixedProjectOrder });
  const projectGroups = useSortedProjectGroups(unsortedGroups, { fixedOrder: fixedProjectOrder });
  const projectByKey = new Map(
    projects.map((project) => [`${project.environmentId}:${project.id}`, project] as const),
  );
  const projectPresentationByKey = buildSidebarProjectPresentationByRef(unsortedGroups);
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
    unsortedGroups.flatMap((group) =>
      group.memberProjects.map(
        (project) => [`${project.environmentId}:${project.id}`, group.displayName] as const,
      ),
    ),
  );
  return {
    projects,
    serverConfigs,
    projectGroups,
    providerEntriesByEnvironment,
    projectByKey,
    presentedProjectByKey,
    projectDisplayNameByKey,
  };
}

/** The open thread, when it can collect the replies to a message for several threads. */
function readAskCollector(
  openThread: ScopedThreadRef | null,
  serverConfigs: ReturnType<typeof useServerConfigs>,
): ScopedThreadRef | null {
  return openThread !== null &&
    serverConfigs.get(openThread.environmentId)?.environment.capabilities.threadAskSeveral ===
      true &&
    readThreadShell(openThread) !== null
    ? openThread
    : null;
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

const SIDEBAR_DRAG_LABEL_HEIGHT = 24;

type SidebarSearchEntry =
  | { readonly thread: EnvironmentThreadShell }
  | { readonly profile: Profile; readonly count: HitCount };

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
  const environmentAccents = useClientSettings((settings) => settings.environmentAccents);
  const viewMenuTriggerRef = useRef<HTMLButtonElement>(null);
  const filterTriggerRef = useRef<HTMLButtonElement>(null);
  const { list, fields } = useSidebarList();
  // Arcs and None share one layout; None is that layout with no arcs in it.
  const arcView = list.group === "arcs" || list.group === "none";
  const groupBy: SidebarGroupBy =
    list.group === "arcs" || list.group === "none" ? "none" : list.group;
  const compactView = list.density === "compact";
  const threadOrder = list.order;
  const threadsByRecency = threadOrder === "fixed" && list.threadsByRecency === true;
  const placesThreadsByHand = threadOrder === "fixed" && !threadsByRecency;
  const threadHandOrder = useClientSettings((settings) => settings.sidebarThreadOrder) ?? NO_IDS;
  const arcManualOrder = useClientSettings((settings) => settings.sidebarArcOrder) ?? NO_IDS;
  const collapsedArcIds = useClientSettings((settings) => settings.sidebarClosedArcs) ?? NO_IDS;
  const chosenArcs = useClientSettings((settings) => settings.sidebarArcHomes) ?? NO_ARC_HOMES;
  const [heldArcOrder, setHeldArcOrder] = useState<readonly string[] | null>(null);
  const [storedLabelFilter, setLabelFilter] = useProfileStorage(
    LABEL_FILTER_KEY,
    null,
    StoredFilterIds,
  );
  const [providerFilter, setProviderFilter] = useProfileStorage(
    PROVIDER_FILTER_KEY,
    NO_IDS,
    SidebarProviderFilter,
  );
  const [hiddenFilter, setHiddenFilter] = useProfileStorage(
    HIDDEN_FILTER_KEY,
    NOTHING_HIDDEN,
    HiddenFilterValues,
  );
  const [groupCreation, setGroupCreation] = useState<GroupCreationTarget | null>(null);
  const [labelEditorThreads, setLabelEditorThreads] = useState<readonly ScopedThreadRef[] | null>(
    null,
  );
  const byProject = groupBy === "project";
  // Fixed order holds project folders where the user dragged them, not where activity puts them.
  const fixedProjectOrder = byProject && threadOrder === "fixed";
  const {
    projects,
    serverConfigs,
    projectGroups,
    providerEntriesByEnvironment,
    projectByKey,
    presentedProjectByKey,
    projectDisplayNameByKey,
  } = useSidebarLookups(fixedProjectOrder);
  const delegatedUnderParent = useDelegatedUnderParent();
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebar();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const confirmThreadDelete = useClientSettings((s) => s.confirmThreadDelete);
  const describeDeletion = useDeletionQuestion();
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
  const [collapsedGroupBySections, setCollapsedGroupBySections] = useProfileStorage(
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
  const knowsThisComputer = window.desktopBridge !== undefined;
  const knownComputerIds = knowsThisComputer
    ? [...catalogEnvironmentIds, ...COMPUTER_LOCALITIES]
    : catalogEnvironmentIds;
  const computersIn = (storedIds: readonly string[]): readonly string[] => [
    ...(resolveSidebarComputerScope({
      storedIds,
      knownIds: knownComputerIds,
      ready: environmentCatalogReady,
    }) ?? NO_IDS),
  ];
  const computerFilter = {
    only: computersIn(persistedEnvironmentScopeIds),
    hide: computersIn(hiddenFilter.computer),
  };
  const prunedEnvironmentScopeIds = pruneSidebarComputerScope({
    storedIds: persistedEnvironmentScopeIds,
    knownIds: knownComputerIds,
    ready: environmentCatalogReady,
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- servers leave the catalog from settings, sign-out and other windows, so the stored filter follows the catalog here
  useEffect(() => {
    if (prunedEnvironmentScopeIds !== null) {
      setPersistedEnvironmentScopeIds(prunedEnvironmentScopeIds);
    }
  }, [prunedEnvironmentScopeIds, setPersistedEnvironmentScopeIds]);
  const computerFilterServers = filterEnvironments.map((environment) => {
    const { primary, secondary, short } = distinctEnvironmentLabels(
      environment,
      filterEnvironments,
    );
    return {
      environmentId: environment.environmentId,
      label: secondary ? `${primary} · ${secondary}` : primary,
      /** What tells it from a server with the same name; empty while its name is its own. */
      distinction: short,
      computer: serverConfigs.get(environment.environmentId)?.hostname ?? null,
      onThisComputer:
        window.desktopBridge === undefined
          ? null
          : isEnvironmentOnThisComputer(environment.entry.target, true),
    };
  });
  const isComputerHidden = ({ environmentId, onThisComputer }: (typeof computerFilterServers)[0]) =>
    !passesFilter(NO_IDS, computerFilter.hide, computerFilterValues(environmentId, onThisComputer));
  const hiddenEnvironmentIds = new Set<string>(
    computerFilterServers
      .filter(isComputerHidden)
      .map(({ environmentId }): string => environmentId),
  );
  const environmentScope: ReadonlySet<string> | null =
    computerFilter.only.length + computerFilter.hide.length === 0
      ? null
      : new Set<string>([
          // A server chosen before the server list has loaded.
          ...computerFilter.only.filter((id) => !hiddenEnvironmentIds.has(id)),
          ...computerFilterServers
            .filter(({ environmentId, onThisComputer }) =>
              passesFilter(
                computerFilter.only,
                computerFilter.hide,
                computerFilterValues(environmentId, onThisComputer),
              ),
            )
            .map(({ environmentId }): string => environmentId),
        ]);
  const environmentLabelById = new Map(
    computerFilterServers.map((server) => [server.environmentId, server.label]),
  );
  const environmentDistinctionById = new Map(
    // Threads of this app's own server need no telling apart; those that look like them do.
    computerFilterServers.map((server) => [
      server.environmentId,
      server.environmentId === primaryEnvironmentId ? "" : server.distinction,
    ]),
  );
  const environmentSilences = useLongSilences();
  const { requestRemove: requestRemoveEnvironment } = useRemoveEnvironment();
  const computerLocalityById = new Map(
    computerFilterServers.map((server) => [server.environmentId, server.onThisComputer]),
  );
  // An arrow that is the same in every row says nothing.
  const localityDiffers = new Set(computerLocalityById.values()).size > 1;
  const [automationFilter, setAutomationFilter] = useProfileStorage(
    AUTOMATION_THREAD_FILTER_KEY,
    "show",
    SidebarAutomationThreadFilter,
  );
  const [remoteSubagentFilter, setRemoteSubagentFilter] = useProfileStorage(
    REMOTE_SUBAGENT_FILTER_KEY,
    "hide",
    SidebarRemoteSubagentFilter,
  );
  const allProjectSnapshotsReady = useAllEnvironmentProjectSnapshotsReady();
  const allProjectConfigsReady = useAtomValue(environmentProjects.projectConfigsReadyAtom);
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
  const [{ attachSpace, attachRoom, hold: holdRow, place: placeHeldRow }] =
    useState(createSidebarRowPlace);
  const [dragState, setDragState] = useState<{
    readonly activeKey: string;
    readonly activeSection: SidebarSection;
    readonly occurredAt: string;
    readonly activationY: number | null;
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
  const routeThreadRef = resolveActiveThreadRouteRef(
    routeTarget,
    routeDraftThread,
    routeDraftRedirect,
  );
  const routeThreadKey = routeThreadRef ? scopedThreadKey(routeThreadRef) : null;

  // A scope whose project is gone reads as all projects once every snapshot has
  // loaded. The stored keys are left alone, so the scope returns with its project.
  // An archived project's scope reads as all projects, matching the menu.
  const scopeGroups = pickableProjectGroups(projectGroups);
  const projectFilterIdByKey = new Map(
    scopeGroups.flatMap((group) =>
      group.memberProjectRefs.map(
        ({ environmentId, projectId }) =>
          [`${environmentId}:${projectId}`, group.projectKey] as const,
      ),
    ),
  );
  const archivedProjectKeys = new Set(
    projectGroups.filter((project) => project.archived).map((project) => project.projectKey),
  );
  const chosenProjectScopeKeys = resolveSidebarProjectScopeKeys({
    groups: projectGroups,
    keys: persistedProjectScopeKeys,
    settings: projectGroupingSettings,
    canClearMissingScope: allProjectSnapshotsReady && allProjectConfigsReady,
  }).filter((key) => !archivedProjectKeys.has(key));
  // A chosen project that is gone or archived filters nothing, so the filters say it is unavailable.
  const missingProjectKeys =
    allProjectSnapshotsReady && allProjectConfigsReady
      ? persistedProjectScopeKeys.filter((key) =>
          resolveSidebarProjectScopeKeys({
            groups: projectGroups,
            keys: [key],
            settings: projectGroupingSettings,
            canClearMissingScope: true,
          }).every((resolved) => archivedProjectKeys.has(resolved)),
        )
      : NO_IDS;
  const chosenProjectGroups = scopeGroups.filter((project) =>
    chosenProjectScopeKeys.includes(project.projectKey),
  );
  const everyThread = useQuietThreadShells();
  const { profiles, open: openProfile } = useProfiles();
  const threads = threadsIn(everyThread, openProfile, profiles);
  const hiddenProjectGroups = projectGroups.filter(({ projectKey }) =>
    resolveSidebarProjectScopeKeys({
      groups: projectGroups,
      keys: hiddenFilter.project,
      settings: projectGroupingSettings,
      canClearMissingScope: allProjectSnapshotsReady && allProjectConfigsReady,
    }).includes(projectKey),
  );
  const refKeysOf = (groups: readonly SidebarProjectSnapshot[]) =>
    groups.flatMap((project) =>
      project.memberProjectRefs.map(
        ({ environmentId, projectId }) => `${environmentId}:${projectId}`,
      ),
    );
  const chosenScopeProjectKeys = (() => {
    if (chosenProjectGroups.length + hiddenProjectGroups.length === 0) return null;
    const keys = new Set(
      chosenProjectGroups.length > 0
        ? refKeysOf(chosenProjectGroups)
        : [
            ...refKeysOf(projectGroups),
            ...threads.map(({ environmentId, projectId }) => `${environmentId}:${projectId}`),
          ],
    );
    for (const key of refKeysOf(hiddenProjectGroups)) keys.delete(key);
    return keys;
  })();
  const labels = sidebarThreadLabels(threads);
  useKeepThreadLabelColors(labels);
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
  const hiddenProjects = revealWidensScope
    ? NO_IDS
    : hiddenProjectGroups.map(({ projectKey }) => projectKey);
  const projectScopeKey =
    projectScopeKeys.length + hiddenProjects.length === 0
      ? null
      : [...projectScopeKeys, "", ...hiddenProjects].join("\n");
  const chosenProjects = [...projectScopeKeys, ...missingProjectKeys];
  // The widened scope outlives the reveal, so it is written back to the persisted
  // scope. Route changes arrive from history, links and the palette, and only this
  // component holds the project groups that decide a widening, so no single
  // navigation handler can make the write.
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- writes a route reveal's widened project scope back to the persisted sidebar scope and clears selection
  useEffect(() => {
    if (!revealWidensScope) return;
    clearSelection();
    setPersistedProjectScopeKeys([]);
    setHiddenFilter((current) => ({ ...current, project: [] }));
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The storage setter is a new function on each render and always writes the same item.
  }, [clearSelection, revealWidensScope, setPersistedProjectScopeKeys]);
  const revealActiveRow = useActiveRowReveal(routeReveal, routeRowThreadKey, routeKeyInPlace);
  const holdsOpenThread = (threads: readonly EnvironmentThreadShell[]) =>
    routeRowThreadKey !== null &&
    threads.some((thread) => threadShellKey(thread) === routeRowThreadKey);
  // A closed group that hides the open thread wears its selection and takes its reveal.
  const revealOpenThread = (row: HTMLElement) =>
    routeRowThreadKey === null ? undefined : revealActiveRow(row, routeRowThreadKey);
  const openThreadHeaderProps = (holds: boolean) =>
    !holds || routeRowThreadKey === null
      ? {}
      : { openThreadOutline: activeOutlineColor ?? "green", revealOpenThread };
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
  const scopedProjectGroups = revealWidensScope ? [] : chosenProjectGroups;
  const scopedProjectKeys = revealWidensScope ? null : chosenScopeProjectKeys;
  const threadSearch = useThreadSearch(
    environmentScope === null
      ? connectedEnvironmentIds
      : connectedEnvironmentIds.filter((id) => environmentScope.has(id)),
    threadSearchQuery,
    scopedProjectKeys === null
      ? {}
      : {
          projectIds: olderSettledScopes(connectedEnvironmentIds, scopedProjectKeys).flatMap(
            ({ projectIds }) => projectIds ?? [],
          ),
        },
  );
  const routeDraftIdForRows = routeTarget?.kind === "draft" ? routeTarget.draftId : null;
  const unaskedDraftId = useUnaskedDraft((state) => state.draftId);
  const visibleDraftSessionCount = useComposerDraftStore((store) => {
    let count = 0;
    for (const [draftKey, session] of Object.entries(store.draftThreadsByThreadKey)) {
      if (session.promotedTo != null || draftKey === unaskedDraftId) {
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
          inProfile: { profiles, open: openProfile },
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
  const startThreadInProjectFolder = useStableCallback((group: SidebarProjectSnapshot) => {
    if (isMobile) setOpenMobile(false);
    void handleNewThread(scopeProjectRef(group.environmentId, group.id));
  });
  const initiativesEnabled = useClientSettings((settings) => settings.initiativesEnabled);
  const serverGroups = useServerThreadGroups(projects);
  const groupRecords = Array.from(serverGroups.projections.values()).flatMap(
    (projection) => projection.groups,
  );
  const groupRecordsById = new Map<string, Group>(
    // The first with an id counts, as it does in the list.
    groupRecords.toReversed().map((group) => [group.id, group]),
  );
  const [storedInitiativeFilter, setInitiativeFilter] = useProfileStorage(
    INITIATIVE_FILTER_KEY,
    null,
    StoredFilterIds,
  );
  const storedArcIds = storedFilterIds(storedInitiativeFilter);
  const filterableInitiatives = initiativesEnabled
    ? groupRecords
        .filter((group) => group.kind === "initiative" && group.status !== "done")
        .toSorted((left, right) => left.order - right.order)
    : [];
  const chosenArcIds = storedArcIds.filter((id) =>
    filterableInitiatives.some((group) => group.id === id),
  );
  const missingArcIds =
    initiativesEnabled && serverGroups.projections.size > 0
      ? storedArcIds.filter((id) => !chosenArcIds.includes(id))
      : NO_IDS;
  const filterChoices: SidebarFilterChoices = {
    only: {
      project: chosenProjects,
      computer: computerFilter.only,
      provider: providerFilter,
      label: storedFilterIds(storedLabelFilter),
      arc: [...chosenArcIds, ...missingArcIds],
    },
    hide: {
      project: hiddenProjects,
      computer: computerFilter.hide,
      provider: hiddenFilter.provider,
      label: hiddenFilter.label,
      arc: NO_IDS,
    },
  };
  const isFilteredBeyondProjects =
    automationFilter !== "show" ||
    remoteSubagentFilter !== "hide" ||
    chosenArcIds.length > 0 ||
    hiddenProjects.length > 0 ||
    [filterChoices.only, filterChoices.hide].some(
      ({ computer, provider, label }) => computer.length + provider.length + label.length > 0,
    );
  const isFiltered =
    scopedProjectGroups.length > 0 ||
    isFilteredBeyondProjects ||
    missingProjectKeys.length > 0 ||
    missingArcIds.length > 0;
  const filters = filtersOf(filterChoices, {
    automation: automationFilter,
    remoteSubagents: remoteSubagentFilter,
  });
  const applyFilterChoices = ({ only, hide }: SidebarFilterChoices) => {
    clearSelection();
    setPersistedProjectScopeKeys(only.project);
    setPersistedEnvironmentScopeIds(only.computer);
    setProviderFilter(only.provider);
    setLabelFilter(only.label);
    setInitiativeFilter(only.arc);
    const { project, computer, provider, label } = hide;
    setHiddenFilter({ project, computer, provider, label });
  };
  const applyFilters = (next: SidebarFilters) => {
    applyFilterChoices(filterChoicesOf(next));
    setAutomationFilter(next.automation);
    setRemoteSubagentFilter(next.remoteSubagents);
    scrollSidebarToTop(sidebarContentRef.current);
  };
  const toggleSidebarFilter = useStableCallback(
    (kind: SidebarFilterKindId, id: string, mode: SidebarFilterMode, from?: Element | null) => {
      const held = holdRow(from ?? null);
      // A filter changes the order by recency too. Kept, the old one would give way seconds later.
      setHeldArcOrder(null);
      applyFilterChoices(toggleFilterChoice(filterChoices, kind, id, mode));
      if (!held) scrollSidebarToTop(sidebarContentRef.current);
    },
  );
  const providerOf = (thread: EnvironmentThreadShell): string => {
    const instanceId = thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId;
    return (
      providerEntriesByEnvironment.get(thread.environmentId)?.get(instanceId)?.driverKind ??
      instanceId
    );
  };
  const clearFilters = () => {
    applyFilters(NO_SIDEBAR_FILTERS);
    leaveSavedSidebarFilter();
  };
  const providerIds = new Set([
    ...threads.map(providerOf),
    ...filterChoices.only.provider,
    ...filterChoices.hide.provider,
  ]);
  const providerValues = [...providerIds]
    .map((id) => {
      const driverKind = ProviderDriverKind.make(id);
      const label = PROVIDER_DISPLAY_NAMES[driverKind] ?? id;
      return {
        id,
        label,
        icon: (
          <ProviderInstanceIcon
            driverKind={driverKind}
            displayName={label}
            className="size-3.5"
            iconClassName="size-3.5"
          />
        ),
      };
    })
    .toSorted((a, b) => a.label.localeCompare(b.label));
  const filterKinds: SidebarFilterKind[] = [
    {
      id: "project",
      label: "Projects",
      needsChoice: true,
      values: [
        ...scopeGroups.map((project) => ({
          id: project.projectKey,
          label: project.displayName,
          icon: <ProjectFavicon project={project} className="size-3.5 shrink-0" />,
          detail: showProjectEnvironments ? (
            <ProjectEnvironmentBadge
              group={project}
              primaryEnvironmentId={primaryEnvironmentId}
              machineByEnvironmentId={environmentMachineById}
            />
          ) : null,
          renderActions: () => (
            <ProjectRowActions
              pin={
                canPinProject(project) ? (
                  <ProjectPinButton
                    name={project.displayName}
                    pinned={project.pinned}
                    shortcutLabel={shortcutLabelForCommand(keybindings, "thread.pin")}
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
                  onClick={(event) => {
                    event.stopPropagation();
                    openProjectSettings(project);
                  }}
                >
                  <SettingsIcon className="size-3.5" />
                </Button>
              }
            />
          ),
        })),
        ...missingProjectKeys.map((id) => {
          const archived = projectGroups.find(({ projectKey }) => projectKey === id);
          return { id, label: unavailable(archived?.displayName, "project") };
        }),
      ],
      onRowKeyDown: (event, key) => {
        const project = scopeGroups.find(({ projectKey }) => projectKey === key);
        if (!project) return;
        const pins = canPinProject(project) && isProjectPinShortcut(event, keybindings);
        const opensMenu = event.key === "ContextMenu" || (event.shiftKey && event.key === "F10");
        if (!pins && !opensMenu) return;
        event.preventDefault();
        event.stopPropagation();
        if (pins) toggleProjectGroupPin(project);
        else openProjectSettings(project);
      },
      readValues: () => {
        return (thread) => {
          const id = projectFilterIdByKey.get(`${thread.environmentId}:${thread.projectId}`);
          return id === undefined ? NO_IDS : [id];
        };
      },
    },
    {
      id: "computer",
      label: "Computers",
      needsChoice: true,
      values: [
        ...(knowsThisComputer && computerFilterServers.length > 1 ? LOCALITY_VALUES : []),
        ...groupSidebarComputers(computerFilterServers).flatMap(({ computer, servers }) =>
          servers.map((server) => {
            const accent = resolveEnvironmentAccent(environmentAccents, server.environmentId);
            const locality = sidebarComputerLocalityLabel(server.onThisComputer);
            return {
              id: server.environmentId,
              label: server.label,
              section: computer ?? "Other servers",
              description: locality,
              icon: (
                <>
                  <EnvironmentMachineIcon
                    aria-hidden
                    kind={environmentMachineById.get(server.environmentId) ?? "server"}
                    className="size-3.5 shrink-0"
                  />
                  {accent ? <EnvironmentAccentDot accent={accent} /> : null}
                </>
              ),
              detail: (
                <SidebarComputerLocalityIcon
                  onThisComputer={server.onThisComputer}
                  label={locality}
                />
              ),
            };
          }),
        ),
      ],
      readValues: () => (thread) => [thread.environmentId],
    },
    {
      id: "provider",
      label: "Providers",
      needsChoice: true,
      values: providerValues,
      readValues: () => (thread) => [providerOf(thread)],
    },
    {
      id: "arc",
      label: "Arcs",
      values: [
        ...filterableInitiatives.map(({ id, name }) => ({
          id: id as string,
          label: name,
          icon: <TargetIcon aria-hidden className="size-3.5 shrink-0" />,
        })),
        ...missingArcIds.map((id) => ({
          id,
          label: unavailable(groupRecordsById.get(id)?.name, "arc"),
        })),
      ],
      readValues: () => {
        const ids = new Map(
          [...serverGroups.projections.values()].flatMap((projection) =>
            [...initiativesByThread(projection)].map(
              ([key, arcs]) => [key, arcs.map(({ id }) => id as string)] as const,
            ),
          ),
        );
        return (thread) => ids.get(threadShellKey(thread)) ?? NO_IDS;
      },
    },
    {
      id: "label",
      label: "Labels",
      values: [
        ...[...filterChoices.only.label, ...filterChoices.hide.label].filter(
          (label) => !labels.includes(label),
        ),
        ...labels,
      ].map((label) => ({ id: label, label, icon: <ThreadLabelDot label={label} /> })),
      readValues: () => (thread) => thread.tags ?? NO_IDS,
    },
  ];
  const initiativeFilterThreadKeys =
    chosenArcIds.length === 0
      ? null
      : new Set(
          [...serverGroups.projections.values()].flatMap((projection) =>
            [...initiativesByThread(projection)].flatMap(([key, list]) =>
              list.some(({ id }) => chosenArcIds.includes(id)) ? [key] : [],
            ),
          ),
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
                    { id: "new-group", label: "New folder" },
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

  // One at a time, as they open in the same place.
  const [openPanel, setOpenPanel] = useState<"filters" | "options" | null>(null);
  const setPanelOpen = (panel: "filters" | "options") => (open: boolean) =>
    setOpenPanel((current) => (open ? panel : current === panel ? null : current));
  const [renamingGroupId, setRenamingGroupId] = useState<string | null>(null);
  /** Whether a thread has a row of its own with no filter on, which remote agents have on request. */
  const isListed = (thread: EnvironmentThreadShell) =>
    isSidebarV2VisibleThread(
      thread,
      null,
      remoteSubagentFilter === "hide" ? delegatedUnderParent : EMPTY_DELEGATED_UNDER_PARENT,
    ) &&
    (remoteSubagentFilter !== "hide" ||
      isSidebarRemoteSubagentThreadShown(thread, "hide", routeRowThreadKey));
  const isSettledHere = (thread: EnvironmentThreadShell) =>
    serverConfigs.has(thread.environmentId) && thread.settledOverride === "settled";
  const openThreadCount =
    openPanel === "filters"
      ? threads.filter((thread) => isListed(thread) && !isSettledHere(thread)).length
      : 0;
  const filterLabel = [
    "Filter threads",
    ...filterKinds.flatMap(({ id: kind, label, values }) =>
      (["only", "hide"] as const).flatMap((mode) => {
        const on = values.filter(({ id }) => filterChoices[mode][kind].includes(id));
        const names = on.map((value) => value.label).join(", ");
        return names === ""
          ? []
          : [`${mode === "hide" ? "without " : ""}${label.toLowerCase()}: ${names}`];
      }),
    ),
    ...(automationFilter === "show" ? [] : [`automations: ${automationFilter}`]),
    ...(remoteSubagentFilter === "hide" ? [] : [`remote agents: ${remoteSubagentFilter}`]),
  ].join("; ");
  const plainGroups = groupRecords.filter((group) =>
    isSidebarGroupSection(group, initiativesEnabled),
  );
  const projections = [...serverGroups.projections.values()];
  // With arcs off, an arc is a folder like any other.
  const folderProjections = initiativesEnabled
    ? projections
    : projections.map((projection) => ({
        ...projection,
        groups: projection.groups.map((group) =>
          group.kind === "initiative" ? { ...group, kind: "group" as const } : group,
        ),
      }));
  // Until the user places a thread by hand, Fixed follows the order each folder was given.
  const memberOrder = projections.flatMap(({ memberships }) =>
    memberships
      .toSorted((left, right) => left.order - right.order)
      .map(({ thread }) => scopedThreadKey(thread)),
  );
  const [groupDropStore] = useState(createSidebarGroupDropStore);
  const {
    pinnedThreads,
    draggableThreadKeys,
    activeReorderableThreadKeys,
    activeThreads,
    snoozedThreads,
    snoozeNow,
    searchableThreads,
    settledCount,
    olderSettledShelf,
    hiddenSettledCount,
    showMoreSettled,
    settledShelfExpanded,
    toggleSettledShelf,
    snoozedShelfExpanded,
    toggleSnoozedShelf,
    layout: listLayout,
    handPlaceOf,
    sortedByRecency,
    filteredOutThreads,
    placesAfter,
    looseBody,
    folderBodies,
    containers,
    dragArrangement,
    toggleProjectSection,
    renderedSettledThreads,
    visibleSnoozedThreads,
    familyDepthByKey,
    orderedThreadKeys,
    traversalThreadKeys,
    needOrder,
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
    labelFilter: { only: filterChoices.only.label, hide: filterChoices.hide.label },
    providerFilter: { only: filterChoices.only.provider, hide: filterChoices.hide.provider },
    providerOf,
    hiddenEnvironmentIds,
    initiativeThreadKeys: initiativeFilterThreadKeys,
    labelHeadings: groupBy === "label" ? (list.labelHeadings ?? NO_IDS) : null,
    environmentScope,
    threadOrder,
    projectSections: byProject
      ? scopedProjectGroups.length === 0
        ? // An archived project keeps a section for its active threads, below the rest.
          [...scopeGroups, ...projectGroups.filter((project) => project.archived)].filter(
            ({ projectKey }) => !hiddenProjects.includes(projectKey),
          )
        : scopedProjectGroups
      : null,
    keepEmptyProjects: (group) =>
      scopedProjectGroups.length > 0 || (group.pinned && !group.archived),
    closedSections: new Set(
      collapsedGroupBySections
        .filter((entry) => entry.startsWith(`${groupBy}:`))
        .map((entry) => entry.slice(groupBy.length + 1)),
    ),
    sectionOf:
      groupBy !== "computer" && groupBy !== "provider" && groupBy !== "model"
        ? null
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
            const entry = providerEntriesByEnvironment.get(thread.environmentId)?.get(instanceId);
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
    layout: {
      projections: folderProjections,
      byArc: list.group === "arcs" && initiativesEnabled,
      // A filter would otherwise leave a column of empty folders.
      folders: !list.folders ? "hidden" : isFiltered ? "with-threads" : "all",
      newThreads: list.newThreads,
      // Threads the user never placed by hand keep their folder's order, unless new ones go first.
      manualOrder:
        threadHandOrder.length > 0 && list.newThreads === "top"
          ? threadHandOrder
          : [...new Set([...threadHandOrder, ...memberOrder])],
      entryOrder: arcManualOrder,
      placesThreads: arcView,
      threadsByRecency,
      heldOrder: heldArcOrder,
      chosenArcs,
      runStartsMove: list.group !== "arcs",
      closedIds: new Set(collapsedArcIds),
    },
  });
  const shownArcOf = useStableCallback((threadKey: string) =>
    list.group === "arcs" && initiativesEnabled ? listLayout.homes.get(threadKey) : undefined,
  );
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- registers this sidebar's layout in the module-level shownArc registry
  useEffect(() => registerShownArc(shownArcOf), [shownArcOf]);
  const shownFolders = sidebarAreasOf(listLayout.entries);
  const folderOfEntry = (id: string) =>
    shownFolders.find((folder) => folder.entries.some((inner) => inner.id === id))?.id ?? null;
  const isNested = (folderId: string | null) =>
    folderId !== null && folderOfEntry(folderId) !== null;
  const collapsedArcs = new Set(collapsedArcIds);
  const isArcClosed = (arc: SidebarArc<EnvironmentThreadShell>) =>
    arcFold(arc, collapsedArcs).closed;
  const toggleArc = useStableCallback((id: string) => {
    const arc = sidebarArcsOf(listLayout.entries).find((candidate) => candidate.id === id);
    const key = arc ? arcFold(arc, collapsedArcs).key : id;
    updateSidebarSetting("sidebarClosedArcs", (current = NO_IDS) =>
      current.includes(key) ? current.filter((candidate) => candidate !== key) : [...current, key],
    );
  });
  const toggleGroupBySection = useStableCallback((key: string | null) => {
    if (key === null) return;
    const entry = `${groupBy}:${key}`;
    setCollapsedGroupBySections((current) =>
      current.includes(entry)
        ? current.filter((candidate) => candidate !== entry)
        : [...current, entry],
    );
  });
  /** Opens a folder and the one around it. */
  const openFolder = (folderId: string | null) => {
    if (folderId === null) return;
    openFolder(folderOfEntry(folderId));
    if (collapsedArcs.has(folderId)) toggleArc(folderId);
  };
  // Opens the group and arc that close a thread in, then shows its row and marks it for a moment.
  const revealThreadRow = useStableCallback((threadKey: string) => {
    const container = containers.find(({ hiddenThreads }) =>
      hiddenThreads.some((thread) => threadShellKey(thread) === threadKey),
    );
    if (container) {
      const { folderId, id } = container;
      openFolder(folderId);
      const arc = sidebarArcsOf(listLayout.entries).find(
        (candidate) => arcDropId(candidate.id) === id,
      );
      if (arc && isArcClosed(arc)) toggleArc(arc.id);
      const project = looseBody.projects.find((section) => section.id === id);
      if (project) toggleProjectSection(project.group);
      else if (collapsedGroupBySections.includes(`${groupBy}:${id}`)) toggleGroupBySection(id);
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
    updateSidebarSetting("sidebarArcHomes", (current) => ({ ...current, [threadKey]: arcId })),
  );
  const goToArc = useStableCallback((arcId: string) => {
    openFolder(folderOfEntry(arcId));
    // The closing menu returns focus to its row, and an opened group has to draw first.
    setTimeout(() => {
      const heading = threadListRef.current?.querySelector<HTMLElement>(
        `[data-sidebar-row="group:${CSS.escape(arcId)}"]`,
      );
      heading?.scrollIntoView({ block: "center" });
      heading?.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
    }, ARC_FOCUS_DELAY_MS);
  });
  /** The row a filter hides for a thread: its own, or for a helper the one it is listed under. */
  const filteredOutRowOf = (thread: EnvironmentThreadShell) => {
    const key = isListed(thread)
      ? threadShellKey(thread)
      : scopedThreadKey(
          resolveListedAncestorThreadRef(scopeThreadRef(thread.environmentId, thread.id), threads),
        );
    const row = filteredOutThreads.find((candidate) => threadShellKey(candidate) === key);
    // A settled or snoozed thread is out of the way by the user's own choice, so it does not count.
    return row !== undefined &&
      isListed(row) &&
      ![thread, row].some(
        (each) => isSettledHere(each) || effectiveSnoozed(each, { now: snoozeNow }),
      )
      ? row
      : null;
  };
  const levels = [listLayout.entries, ...shownFolders.map(({ entries }) => entries)].map(
    (entries) => entries.map(({ id }) => id),
  );
  const shownArcIds = levels.flat();
  const holdReleaseRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const releaseArcOrder = useStableCallback(() => {
    clearTimeout(holdReleaseRef.current);
    if (heldArcOrder !== null) setHeldArcOrder(null);
  });
  // Rows keep their places while the pointer moves over them; a resting pointer lets go.
  const holdArcOrder = useStableCallback(() => {
    clearTimeout(holdReleaseRef.current);
    holdReleaseRef.current = setTimeout(releaseArcOrder, ARC_HOLD_IDLE_MS);
    if (heldArcOrder === null) {
      setHeldArcOrder([
        ...shownArcIds,
        ...containers.flatMap(({ id, threads }) =>
          id.startsWith("arc:") || id.startsWith("placed:") ? [] : threads.map(threadShellKey),
        ),
      ]);
    }
  });
  // Entries are ordered among their neighbours, so each level is placed on its own.
  const placedEntryOrder = (current: readonly string[] = NO_IDS) =>
    levels.map((ids) => ids.map(handPlaceOf)).reduce(placeShownEntries, [...current]);
  // Fixed starts from what is on screen, so choosing it, or where new threads go, moves nothing.
  const keepShownOrder = () => {
    const shown = containers.map(({ hiddenThreads, threads }) =>
      [...threads, ...hiddenThreads].map(threadShellKey),
    );
    updateSidebarSetting("sidebarThreadOrder", (current = NO_IDS) =>
      [...shown, activeKeys].reduce(placeShownEntries, [...current]),
    );
    updateSidebarSetting("sidebarArcOrder", placedEntryOrder);
    if (byProject && !fixedProjectOrder) freezeProjectOrder();
    setHeldArcOrder(null);
  };
  const levelEntries = (folderId: string | null) =>
    folderId === null
      ? listLayout.entries
      : (shownFolders.find(({ id }) => id === folderId)?.entries ?? []);
  const familiesBelow = (folderId: string | null) =>
    dragArrangement.groups.find(({ group }) => group.id === folderDropId(folderId))?.families ?? [];
  /** What a level lists, in order: its entries, then the threads below them. */
  const levelIds = (folderId: string | null) => ({
    entries: levelEntries(folderId).map(({ id }) => id),
    below: familiesBelow(folderId).map((family) => family[0]!),
  });
  /** Gives entries a place in a folder's hand order, together and in the order given. */
  const placeEntries = (
    ids: readonly string[],
    folderId: string | null,
    beside: SidebarEntryDrop["beside"],
  ) => {
    setHeldArcOrder(null);
    const { entries, below } = levelIds(folderId);
    updateSidebarSetting("sidebarArcOrder", (current) =>
      moveSidebarEntries(
        placedEntryOrder(current),
        ids,
        beside && { ...beside, id: handPlaceOf(beside.id) },
        { entries: entries.map(handPlaceOf), below: below.map(handPlaceOf) },
      ),
    );
  };
  /** Puts threads below the arcs of their folder again. */
  const unplaceThreads = (keys: readonly string[]) =>
    updateSidebarSetting("sidebarArcOrder", (current = NO_IDS) =>
      current.filter((id) => !keys.includes(id)),
    );
  /** Gives threads a place among those of one heading. */
  const placeThreads = (
    families: ReadonlyArray<readonly string[]>,
    keys: readonly string[],
    beforeKey: string | null,
  ) =>
    updateSidebarSetting(
      "sidebarThreadOrder",
      (current = NO_IDS) =>
        placeSidebarFolderThreads(
          { ...EMPTY_SIDEBAR_THREAD_GROUPS, ungroupedOrder: current },
          families,
          keys,
          beforeKey,
        ).ungroupedOrder,
    );
  const plainFolder = (folderId: string | null) =>
    plainGroups.find((group) => group.id === folderId) ?? null;
  /** Whether the user may move an arc to a folder on the arc's own server. */
  const canMoveArc = (arc: Group, folderId: string | null) => {
    const { environmentId } = arc.homeProject;
    const folder = plainFolder(folderId);
    return (
      serverGroups.writable.has(environmentId) &&
      (folderId === null || folder?.homeProject.environmentId === environmentId)
    );
  };
  const arcFolderChange = (group: Group, folderId: string | null) => ({
    environmentId: group.homeProject.environmentId,
    commands: [
      {
        type: "group.move" as const,
        groupId: group.id,
        parentId: plainFolder(folderId)?.id ?? null,
        order: groupRecords.filter((candidate) => candidate.parentId === folderId).length,
      },
    ],
  });
  const moveToFolder = (group: Group, folderId: string | null) =>
    commitDrop({ move: arcFolderChange(group, folderId), save: null });
  const commitDrop = async ({ move, save }: SidebarDropPlan) => {
    setHeldArcOrder(null);
    if (move !== null) {
      const result = await serverGroups.send(move.environmentId, move.commands);
      // A refused move changes nothing here either.
      if (result?._tag !== "Success") return;
    }
    save?.();
  };
  const dropPlaces = (list: HTMLElement) => {
    const measured = groupDropStore.places();
    if (measured !== null) return measured;
    const places = measureDropPlaces(list, listLayout.entries, collapsedArcIds, familiesBelow);
    groupDropStore.setPlaces(places);
    return places;
  };
  /** Highlights a folder, where a drop chooses it but not a place in it. */
  const folderMark = (places: SidebarDropPlaces, folderId: string | null) => {
    const regions = places.regions.get(folderId);
    return { top: regions?.[0]?.top ?? 0, regions };
  };
  const [edgeScroll] = useState(createSidebarEdgeScroll);
  const listViewport = () =>
    threadListRef.current?.closest('[data-slot="scroll-area-viewport"]') ?? null;
  const draggedHeadingRef = useRef<string | null>(null);
  const [isDraggingHeading, setIsDraggingHeading] = useState(false);
  const endHeadingDrag = useStableCallback(() => {
    draggedHeadingRef.current = null;
    setIsDraggingHeading(false);
    groupDropStore.setPointerY(null);
    groupDropStore.setGeometry(null);
    groupDropStore.set(null);
  });
  // The pointer can leave the list at the top or bottom, and the list still has to scroll.
  const scrollForHeading = useStableCallback((event: globalThis.DragEvent) => {
    const bounds = listViewport()?.getBoundingClientRect();
    const beside =
      bounds === undefined || event.clientX < bounds.left || event.clientX > bounds.right;
    edgeScroll.move(beside ? null : event.clientY);
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- follows a native drag over the whole document while it lasts
  useEffect(() => {
    if (!isDraggingHeading) return;
    document.addEventListener("dragover", scrollForHeading);
    return () => {
      document.removeEventListener("dragover", scrollForHeading);
      edgeScroll.stop();
    };
  }, [edgeScroll, isDraggingHeading, scrollForHeading]);
  const headingDropAt = (id: string, y: number): SidebarGroupDropState | null => {
    const list = threadListRef.current;
    const group = groupRecordsById.get(id);
    if (list === null || group === undefined) return null;
    const places = dropPlaces(list);
    const listY = y - list.getBoundingClientRect().top;
    const from = folderOfEntry(id);
    const moveTo = (folderId: string | null) =>
      folderId === from ? null : arcFolderChange(group, folderId);
    const isFolder = shownFolders.some((folder) => folder.id === id);
    // One level of folders, so one that holds another stays outside.
    const nests = isFolder && !plainGroups.some(({ parentId }) => parentId === id);
    if (threadOrder !== "fixed") {
      const over = folderAt(places, listY);
      if (over === id || (isFolder && !nests)) return null;
      const folderId = isFolder && over ? (folderOfEntry(over) ?? over) : over;
      return folderId === undefined || folderId === from || !canMoveArc(group, folderId)
        ? null
        : { ...folderMark(places, folderId), plan: { move: moveTo(folderId), save: null } };
    }
    if (listY >= places.bottom) return null;
    const drop = resolveSidebarEntryDrop(
      places.blocks,
      { id, kind: isFolder ? "area" : "arc", nests },
      listY,
    );
    if (drop === null || (drop.folderId !== from && !canMoveArc(group, drop.folderId))) return null;
    const { folderId, beside, top } = drop;
    const hidden = beside === null || (folderId !== null && collapsedArcIds.includes(folderId));
    return {
      ...(hidden ? folderMark(places, folderId) : { top, nested: isNested(folderId) }),
      plan: { move: moveTo(folderId), save: () => placeEntries([id], folderId, beside) },
    };
  };
  const updateHeadingDrop = useStableCallback((y: number) => {
    const id = draggedHeadingRef.current;
    groupDropStore.setPointerY(y);
    if (id !== null) groupDropStore.set(headingDropAt(id, y));
  });
  const startHeadingDrag = useStableCallback((id: string, event: DragEvent) => {
    draggedHeadingRef.current = id;
    groupDropStore.setGeometry(null);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(ARC_DRAG_TYPE, id);
    setIsDraggingHeading(true);
    const viewport = listViewport();
    if (viewport) edgeScroll.start(viewport, event.clientY, updateHeadingDrop);
  });
  // An arc or folder can be dropped anywhere in the list, not only on a heading.
  const headingDropTarget = {
    onDragOver: (event: DragEvent) => {
      if (draggedHeadingRef.current === null) return;
      event.preventDefault();
      updateHeadingDrop(event.clientY);
      event.dataTransfer.dropEffect = groupDropStore.get() === null ? "none" : "move";
    },
    onDragLeave: (event: DragEvent) => {
      if (draggedHeadingRef.current === null) return;
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
      groupDropStore.set(null);
      groupDropStore.setPointerY(null);
    },
    onDrop: (event: DragEvent) => {
      if (draggedHeadingRef.current === null) return;
      event.preventDefault();
      groupDropStore.setGeometry(null);
      updateHeadingDrop(event.clientY);
      const drop = groupDropStore.get();
      endHeadingDrag();
      if (drop !== null) void commitDrop(drop.plan);
    },
  };
  const headingDrag = { onDragStart: startHeadingDrag, onDragEnd: endHeadingDrag };
  // Edits apply to what the user sees, server-recorded groups included; membership changes go
  // back to each thread's server so other machines group it the same way. Stable so a menu
  // that resolves later edits the latest groups.
  const settingProjectSortOrder = useClientSettings((s) => s.sidebarProjectSortOrder);
  const foldersReorderable =
    byProject && (fixedProjectOrder || settingProjectSortOrder === "manual");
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
  const sortSidebar = useStableCallback((scope: SidebarSortScope) => {
    const before = {
      sidebarThreadOrder: threadHandOrder,
      sidebarArcOrder: arcManualOrder,
    };
    const projectOrder = useUiStateStore.getState().projectOrder;
    const { threadOrder, entryOrder } = sortedByRecency(scope, list.folders, threadHandOrder);
    setHeldArcOrder(null);
    saveSidebarOrders({ sidebarThreadOrder: threadOrder, sidebarArcOrder: entryOrder });
    if (scope === "everything" && byProject) {
      const recent = sortSidebarV2ProjectGroups(
        projectGroups,
        threads,
        settingProjectSortOrder,
        delegatedUnderParent,
      );
      setProjectOrder(projectGroupMemberKeys(recent.map((group) => group.projectKey)));
    }
    showThreadUndoNotice({
      action: "Sorted",
      claim: claimSidebarSort(),
      failureTitle: "Failed to restore the order",
      undo: () => {
        setHeldArcOrder(null);
        saveSidebarOrders(before);
        setProjectOrder(projectOrder);
        return Promise.resolve(AsyncResult.success(undefined));
      },
    });
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- offers this list's sort to the command palette while Fixed is on
  useEffect(
    () => (placesThreadsByHand ? registerSidebarSort(sortSidebar) : undefined),
    [sortSidebar, placesThreadsByHand],
  );
  const selectProjectFolder = useStableCallback(
    (group: SidebarProjectSnapshot, mode: "toggle" | "range" | "clear") => {
      const key = group.projectKey;
      if (mode === "clear") {
        folderSelectAnchorRef.current = null;
        if (selectedFolderKeys.size > 0) setSelectedFolderKeys(new Set());
        return;
      }
      const anchor = folderSelectAnchorRef.current;
      const shown = looseBody.projects.map((section) => section.group.projectKey);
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
      forgetSidebarSort();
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
  // Stable for drag sensor options, which must keep their identity, yet reads the latest layout.
  const readSectionByThreadKey = useStableCallback(() => sectionByThreadKey);
  /** Moves a thread one place, among the arcs too; null at either end. */
  const threadStep = (threadKey: string, delta: -1 | 1, containerId?: string) => {
    if (!placesThreadsByHand) return null;
    const container = containers.find(({ id }) => id === containerId);
    const siblings = levelEntries(container?.folderId ?? null).map(({ id }) => id);
    const plain = dragArrangement.groups.find(
      ({ group }) => group.id === folderDropId(container?.folderId ?? null),
    );
    if (container?.id === placedDropId(threadKey)) {
      const beside = siblings[siblings.indexOf(threadKey) + delta];
      if (beside !== undefined) {
        const side = delta === -1 ? ("before" as const) : ("after" as const);
        return () => placeEntries([threadKey], container.folderId, { id: beside, side });
      }
      const first = plain?.families[0]?.[0];
      return delta === -1 || first === undefined
        ? null
        : () => {
            unplaceThreads([threadKey]);
            placeThreads(familiesBelow(container.folderId), [threadKey], first);
          };
    }
    const next = stepSidebarFolderThread(
      { ...EMPTY_SIDEBAR_THREAD_GROUPS, ungroupedOrder: threadHandOrder },
      dragArrangement,
      threadKey,
      delta,
      containerId,
    );
    if (next !== null) {
      return () => updateSidebarSetting("sidebarThreadOrder", () => next.ungroupedOrder);
    }
    const last = siblings.at(-1);
    return arcView &&
      delta === -1 &&
      last !== undefined &&
      container?.id === plain?.group.id &&
      plain?.families[0]?.[0] === threadKey
      ? () => placeEntries([threadKey], container?.folderId ?? null, { id: last, side: "after" })
      : null;
  };
  /** The folder a thread was put in, rather than one it shows in because its arc is there. */
  const isInFolder = (threadKey: string, folder: Group) =>
    serverGroups.projections
      .get(folder.homeProject.environmentId)
      ?.memberships.some(
        ({ groupId, relation, thread }) =>
          groupId === folder.id && relation === "member" && scopedThreadKey(thread) === threadKey,
      ) === true;
  /** The arcs that can list a thread's row: those it is in, within its own folder if it has one. */
  const mainArcChoices = (threadKey: string) => {
    const own = shownFolders.find(({ group }) => isInFolder(threadKey, group))?.id ?? null;
    return sidebarArcsOf(listLayout.entries).filter(
      (arc) =>
        [...arc.threads, ...arc.elsewhere].some((thread) => threadShellKey(thread) === threadKey) &&
        (own === null || folderOfEntry(arc.id) === own),
    );
  };
  const canBeMainArc = useStableCallback((threadKey: string, arcId: string) =>
    mainArcChoices(threadKey).some(({ id }) => id === arcId),
  );
  /** What takes threads out of their folders and puts them in this one; null unless all can go. */
  const fileThreads = (keys: readonly string[], toId: string | null) => {
    const environmentId = parseScopedThreadKey(keys[0]!)?.environmentId;
    const to = plainFolder(toId);
    if (
      environmentId === undefined ||
      !serverGroups.writable.has(environmentId) ||
      (to !== null && to.homeProject.environmentId !== environmentId)
    )
      return null;
    const commands: GroupCommand[] = [];
    for (const key of keys) {
      const ref = parseScopedThreadKey(key);
      if (ref?.environmentId !== environmentId) continue;
      const { threadId } = ref;
      const own = plainGroups.filter((folder) => isInFolder(key, folder));
      const from = own.filter(({ id }) => id !== toId);
      // The row shows in one of them, so a drag would take it out of others the user cannot see.
      if (from.length > 1) return null;
      for (const { id } of from)
        commands.push({ type: "membership.remove", groupId: id, threadId });
      if (to !== null && !own.includes(to))
        commands.push({ type: "membership.add", groupId: to.id, threadId });
    }
    return { environmentId, commands };
  };
  const planFiling = (draggedKey: string, keys: readonly string[], toId: string | null) =>
    groupDropStore.filing(toId, () =>
      planSidebarFiling({
        keys,
        toId,
        threads,
        file: fileThreads,
        placesAfter: (change) => placesAfter(change, draggedKey),
      }),
    );
  /**
   * The dragged thread, or the whole selection when it is part of it, in the order shown. A
   * selection moves whole or not at all, so it is null for one with a row from another section.
   */
  const movingThreads = (draggedKey: string): MovingThread[] | null => {
    if (sectionByThreadKey.get(draggedKey) !== "active")
      return [{ key: draggedKey, fork: false, containerId: null }];
    const { selectedThreadKeys } = useThreadSelectionStore.getState();
    const selected = selectedThreadKeys.has(draggedKey)
      ? selectedThreadKeys
      : new Set([draggedKey]);
    if ([...selected].some((key) => (sectionByThreadKey.get(key) ?? "active") !== "active"))
      return null;
    const source = draggedGroupIdRef.current;
    const seen = new Set<string>();
    return containers.flatMap(({ id, threads, hiddenThreads }) =>
      containerFamilies(id, [...threads, ...hiddenThreads]).flatMap((family) => {
        const [head, ...others] = family.map(threadShellKey);
        return [head!, ...others].flatMap((key): MovingThread[] => {
          const fork = key !== head;
          const elsewhere = key === draggedKey && source !== null && id !== source;
          // A selected fork goes along with its selected parent.
          if (!selected.has(key) || elsewhere || (fork && selected.has(head!)) || seen.has(key))
            return [];
          seen.add(key);
          return [{ key, fork, containerId: id }];
        });
      }),
    );
  };
  const commitFolderRename = useStableCallback((folderId: string, name: string) => {
    setRenamingGroupId(null);
    const folder = plainFolder(folderId);
    if (folder === null || !name.trim() || name.trim() === folder.name) return;
    void serverGroups.send(folder.homeProject.environmentId, [
      { type: "group.rename", groupId: folder.id, name: name.trim() },
    ]);
  });
  const cancelFolderRename = useStableCallback(() => setRenamingGroupId(null));
  const routeRowThread = threads.find((thread) => threadShellKey(thread) === routeRowThreadKey);
  const newFolderProject = [
    routeRowThread && scopeProjectRef(routeRowThread.environmentId, routeRowThread.projectId),
    ...projects.map((project) => scopeProjectRef(project.environmentId, project.id)),
  ].find(
    (ref) =>
      ref != null &&
      serverGroups.writable.has(ref.environmentId) &&
      onlyProfileOn(ref.environmentId, primaryEnvironmentId, { profiles, open: openProfile }) ===
        null,
  );
  const createFolder = () => {
    if (newFolderProject) setGroupCreation({ kind: "group", project: newFolderProject });
  };
  const openThreadListContextMenu = (position: { x: number; y: number }) => {
    const api = readLocalApi();
    if (!api || !newFolderProject) return;
    void (async () => {
      const clicked = await settlePromise(() =>
        api.contextMenu.show(
          [{ id: "new-group", label: "New folder", icon: "folder-plus" }],
          position,
        ),
      );
      if (clicked._tag === "Success" && clicked.value === "new-group") createFolder();
    })();
  };
  const handleFolderContextMenu = useStableCallback(
    (groupId: string, position: { x: number; y: number }) => {
      const api = readLocalApi();
      const record = groupRecords.find((group) => group.id === groupId);
      if (!api || !record || !serverGroups.writable.has(record.homeProject.environmentId)) return;
      void (async () => {
        // One level of folders, so one that holds others stays outside.
        const parentChoices = plainGroups.some((group) => group.parentId === groupId)
          ? []
          : plainGroups.filter(
              (candidate) =>
                candidate.id !== record.id &&
                candidate.parentId === null &&
                canMoveArc(record, candidate.id),
            );
        const parentId = folderOfEntry(record.id);
        const level = levelIds(parentId);
        const siblings = [...level.entries, ...level.below];
        const siblingIndex = siblings.indexOf(record.id);
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            [
              ...(initiativesEnabled && record.kind === "group" && record.parentId === null
                ? [{ id: "initiative", label: "Mark as arc" }]
                : []),
              ...(record.kind === "group" && (parentChoices.length > 0 || record.parentId !== null)
                ? [
                    {
                      id: "nest",
                      label: "Move to folder…",
                      children: [
                        { id: "nest:root", label: "No folder", checked: record.parentId === null },
                        ...parentChoices.map((parent) => ({
                          id: `nest:${parent.id}`,
                          label: parent.name,
                          checked: parent.id === record.parentId,
                        })),
                      ],
                    },
                  ]
                : []),
              { id: "rename", label: "Rename folder", icon: "pencil" },
              ...(threadOrder !== "fixed"
                ? []
                : [
                    { id: "move-up", label: "Move folder up", disabled: siblingIndex <= 0 },
                    {
                      id: "move-down",
                      label: "Move folder down",
                      disabled: siblingIndex >= siblings.length - 1,
                    },
                  ]),
              {
                id: "new-group",
                label: "New folder",
                icon: "folder-plus",
                separatorBefore: true,
              },
              {
                id: "delete",
                label: "Delete folder",
                detail: "Its threads and arcs stay in the list.",
                icon: "trash",
                destructive: true,
                separatorBefore: true,
              },
            ],
            position,
          ),
        );
        if (clicked._tag === "Failure" || clicked.value === null) return;
        const { environmentId } = record.homeProject;
        const choice = clicked.value;
        if (choice === "initiative") {
          void serverGroups.send(environmentId, [
            { type: "group.set-kind", groupId: record.id, kind: "initiative" },
          ]);
          return;
        }
        if (choice.startsWith("nest:")) {
          const chosen = parentChoices.find((parent) => `nest:${parent.id}` === choice)?.id ?? null;
          if (chosen !== record.parentId) moveToFolder(record, chosen);
          return;
        }
        switch (choice) {
          case "new-group":
            setGroupCreation({ kind: "group", project: record.homeProject });
            return;
          case "rename":
            setRenamingGroupId(record.id);
            return;
          case "move-up":
          case "move-down": {
            const up = choice === "move-up";
            const sibling = siblings[siblingIndex + (up ? -1 : 1)];
            if (sibling)
              placeEntries([record.id], parentId, { id: sibling, side: up ? "before" : "after" });
            return;
          }
          case "delete":
            void serverGroups.send(environmentId, [{ type: "group.delete", groupId: record.id }]);
            return;
        }
      })();
    },
  );

  // Ranked across environments as the palette ranks them, so one
  // environment's list does not sit above another's better matches; rows
  // already shown keep their places while slower environments answer.
  const otherSearchableThreads =
    openProfile === null || !isSearchingThreads
      ? []
      : everyThread.filter(
          (thread) =>
            !isShownIn(thread, openProfile, profiles) &&
            thread.archivedAt === null &&
            isListedThreadLineage(thread.lineage) &&
            (environmentScope === null || environmentScope.has(thread.environmentId)) &&
            (scopedProjectKeys === null ||
              scopedProjectKeys.has(`${thread.environmentId}:${thread.projectId}`)),
        );
  const threadByMatchKey =
    threadSearch.matches.length === 0
      ? null
      : new Map(
          [...searchableThreads, ...otherSearchableThreads].map((thread) => [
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
  const openedHits = useOpenedHits(threadSearchQuery);
  const otherSearchResults = profiles
    .filter(({ id }) => isSearchingThreads && id !== openProfile?.id)
    .map((profile) => ({
      profile,
      ...searchSidebarThreads(
        otherSearchableThreads.filter((thread) => homeOf(thread, profiles)?.id === profile.id),
        threadSearchQuery,
        new Set(messageOrder.keys),
      ),
    }));
  const shownHits = useOtherHits(
    threadSearchQuery,
    threadSearch,
    Object.fromEntries(
      otherSearchResults.map(({ profile, titleMatches, contentMatches }) => [
        profile.id,
        [...titleMatches, ...contentMatches].map(({ id }) => id),
      ]),
    ),
  );
  /** What the arrow keys go through: threads, and for each other profile its line. */
  const searchEntries: ReadonlyArray<SidebarSearchEntry> = [
    ...threadSearchResults.map((thread) => ({ thread })),
    ...otherSearchResults.flatMap(({ profile, titleMatches, contentMatches }) => {
      const shown = shownHits(profile);
      if (shown === null) return [];
      const hits = openedHits.isOpen(profile)
        ? [...titleMatches, ...contentMatches].filter(({ id }) => shown.includes(id))
        : [];
      return [{ profile, count: shown.count }, ...hits.map((thread) => ({ thread }))];
    }),
  ];
  // Only rows listed for their messages show one, and open find on it.
  const threadSearchMatchByKey = new Map(
    [
      ...threadContentResults,
      ...otherSearchResults.flatMap(({ contentMatches }) => contentMatches),
    ].flatMap((thread) => {
      const key = threadSearchMatchKey({
        environmentId: thread.environmentId,
        threadId: thread.id,
      });
      const match = serverMatchByKey.get(key);
      return match ? [[key, match] as const] : [];
    }),
  );
  const threadSearchResultKeys = searchEntries.map((entry) =>
    "thread" in entry
      ? scopedThreadKey(scopeThreadRef(entry.thread.environmentId, entry.thread.id))
      : `${OTHER_HITS}${entry.profile.id}`,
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
    const count = searchEntries.length;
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
    if (searchEntries.length === 0) return;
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
      const entry = searchEntries[activeSearchResultIndex];
      if (entry === undefined) return;
      if ("thread" in entry) selectThreadSearchResult(entry.thread);
      else if (entry.count !== "looking") openedHits.toggle(entry.profile);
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
  const liveEnvironments = useLiveShellEnvironments();
  /** Opens the thread with its first question ready to answer from the keyboard. */
  const openNeedToAnswer = (thread: EnvironmentThreadShell) => {
    const typing = isTypingMessage();
    openArcNeed(thread);
    if ((thread.waitingCounts?.question ?? 0) === 0) return;
    // The question takes the keyboard instead of the panel's heading, unless the user is typing a
    // message: then the message box keeps it.
    takeSideAreaFocusRequest(sideAreaOpenRequests());
    if (!typing) focusOpenQuestionCard(scopeThreadRef(thread.environmentId, thread.id));
  };
  const openNextNeed = useStableCallback(() => {
    const visited = useUiStateStore.getState().threadLastVisitedAtById;
    const threadsInOrder = new Map(needOrder);
    const key = nextNeedingKey(
      [...threadsInOrder.keys()],
      readRouteThreadKey(router),
      (candidate) => {
        const thread = threadsInOrder.get(candidate)!;
        const seen = {
          ...thread,
          lastVisitedAt: resolveThreadLastVisitedAt(thread.lastVisitedAt, visited[candidate]),
        };
        return (
          liveEnvironments.has(thread.environmentId) &&
          sidebarThreadNeed(
            seen,
            resolveSidebarRowStatus(seen),
            waitingCardsEnvironments.has(thread.environmentId),
          ) !== null
        );
      },
    );
    if (key === null || key === readRouteThreadKey(router)) {
      toastManager.add({
        type: "info",
        title:
          key !== null
            ? "Only this thread needs you"
            : isFiltered
              ? "Nothing in this filtered list needs you"
              : "Nothing needs you right now",
        timeout: 2000,
      });
      if (isMobile) setOpenMobile(false);
      const here = key === null ? undefined : threadsInOrder.get(key);
      if (here && (here.waitingCounts?.question ?? 0) > 0) openNeedToAnswer(here);
      return;
    }
    openNeedToAnswer(threadsInOrder.get(key)!);
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- registers this list's step to the next thread in need for the shortcut and the command palette
  useEffect(() => {
    const stopStep = registerNextWaiting(openNextNeed);
    const stopCommand = registerCommands({
      "waiting.next": (event) => {
        event.preventDefault();
        event.stopPropagation();
        // Held, it would run through every thread.
        if (!event.repeat) openNextNeed();
      },
    });
    return () => {
      stopStep();
      stopCommand();
    };
  }, [openNextNeed]);
  const openArc = useStableCallback((arc: SidebarArc<EnvironmentThreadShell>) => {
    if (isMobile) setOpenMobile(false);
    openInitiative(arc.group.homeProject.environmentId, arc.id);
  });
  const handleArcContextMenu = useStableCallback(
    (arc: SidebarArc<EnvironmentThreadShell>, position: { x: number; y: number }) => {
      const api = readLocalApi();
      if (!api) return;
      const folderId = folderOfEntry(arc.id);
      const level = levelIds(folderId);
      const siblings = [...level.entries, ...level.below];
      const folderChoices = plainGroups.filter((folder) => canMoveArc(arc.group, folder.id));
      const { environmentId } = arc.group.homeProject;
      const index = siblings.indexOf(arc.id);
      void (async () => {
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            [
              { id: "open", label: "Open arc" },
              { id: "only", label: "Show only this arc" },
              ...(serverGroups.writable.has(environmentId)
                ? [
                    {
                      id: "folder",
                      label: "Move to folder…",
                      children: [
                        { id: "folder:none", label: "No folder", checked: folderId === null },
                        ...folderChoices.map((folder) => ({
                          id: `folder:${folder.id}`,
                          label: folder.name,
                          checked: folder.id === folderId,
                        })),
                        {
                          id: "folder:new",
                          label: "New folder…",
                          icon: "folder-plus",
                          separatorBefore: true,
                        },
                      ],
                    },
                  ]
                : []),
              ...(threadOrder !== "fixed"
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
        if (clicked.value === "folder:new") {
          setGroupCreation({ kind: "group", project: arc.group.homeProject, arcId: arc.group.id });
          return;
        }
        if (clicked.value?.startsWith("folder:")) {
          const chosen = folderChoices.find((folder) => `folder:${folder.id}` === clicked.value);
          if ((chosen?.id ?? null) !== folderId) moveToFolder(arc.group, chosen?.id ?? null);
          return;
        }
        switch (clicked.value) {
          case "open":
            openArc(arc);
            return;
          case "only":
            setInitiativeFilter([arc.id]);
            return;
          case "up":
            placeEntries([arc.id], folderId, { id: siblings[index - 1]!, side: "before" });
            return;
          case "down":
            placeEntries([arc.id], folderId, { id: siblings[index + 1]!, side: "after" });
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
  const readReplyCollector = useStableCallback(() =>
    readAskCollector(routeThreadRef, serverConfigs),
  );
  const handleThreadClick = (event: ReactMouseEvent, threadRef: ScopedThreadRef) => {
    const isMac = isMacPlatform(navigator.platform);
    const isModClick = isMac ? event.metaKey : event.ctrlKey;
    // While threads are selected, the keys that select reach every part of a row.
    const isSelecting =
      (isModClick || event.shiftKey) && useThreadSelectionStore.getState().hasSelection();
    if (isSidebarNestedLinkClick(event.target) && !isSelecting) return;
    const threadKey = scopedThreadKey(threadRef);
    if (isModClick) {
      event.preventDefault();
      const openKey = routeThreadRef && scopedThreadKey(routeThreadRef);
      // As in lists of files or mail, the open one is the first of a new selection.
      if (
        openKey !== null &&
        openKey !== threadKey &&
        !useThreadSelectionStore.getState().hasSelection() &&
        orderedThreadKeysRef.current.includes(openKey) &&
        // Threads of two sections could not be dragged together.
        sectionByThreadKey.get(openKey) === sectionByThreadKey.get(threadKey)
      ) {
        toggleThreadSelection(openKey);
      }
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
    const nextKey = neighbourAfterThreadPark(
      traversalThreadKeysRef.current,
      threadKey,
      (key) =>
        !settledThreadKeysRef.current.has(key) &&
        !snoozedThreadKeysRef.current.has(key) &&
        !coParkingKeys?.has(key) &&
        // A thread nobody has written in yet holds nothing to go on with.
        threadByKeyRef.current.get(key)?.visibleItemCount !== 0,
    );
    const nextThread = nextKey === null ? undefined : threadByKeyRef.current.get(nextKey);
    return nextThread
      ? () => void navigateToThread(scopeThreadRef(nextThread.environmentId, nextThread.id))
      : null;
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
    const stopHolding = holdSidebarRowsInUse(node);
    shiftGuardRef.current = shiftGuard;
    return () => {
      // Search can remove the list while Sidebar stays mounted. Cancel the active drag when its rows disappear.
      dragSensorRef.current?.cancel();
      motion.dispose();
      shiftGuard.dispose();
      stopHolding();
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

  const finishThreadDrag = (started: boolean) => {
    dragSensorRef.current = null;
    contextDragKeyRef.current = null;
    draggedGroupIdRef.current = null;
    dragScrollRef.current = null;
    edgeScroll.stop();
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
    const activeStart = list.querySelector("[data-sidebar-active-start]");
    return {
      rows,
      pinnedRows,
      activeTop:
        activeStart === null
          ? Number.POSITIVE_INFINITY
          : activeStart.getBoundingClientRect().top -
            listTop +
            // Fixed takes drops above the first row, so there Pinned keeps to its own space.
            (placesThreadsByHand ? 0 : PIN_REACH_PX),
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
      // The list places threads itself, so anywhere in it only brings one back to Active.
      return from !== undefined && from !== "active" && listY >= geometry.activeTop
        ? {
            section: "active",
            overId: sidebarMarkerId("active-placeholder"),
            verb: resolveSidebarDropVerb(from, "active"),
          }
        : null;
    }
    return { ...hit, verb: from === undefined ? null : resolveSidebarDropVerb(from, hit.section) };
  };
  /** What dropping the dragged threads here does, and the mark that says so. */
  const threadDropAt = (
    list: HTMLElement,
    draggedKey: string,
    listY: number,
    geometry: SidebarGroupGeometry,
  ): SidebarGroupDropState | null => {
    const places = dropPlaces(list);
    if (listY < geometry.activeTop || listY >= places.bottom) return null;
    const moving = movingThreads(draggedKey);
    if (moving === null || moving.length === 0) return null;
    const keys = moving.map(({ key }) => key);
    const chooseFolder = (toId: string | null) => {
      const filing = planFiling(draggedKey, keys, toId);
      if (filing === null || filing.change === null) return null;
      const save = threadOrder === "fixed" ? () => unplaceThreads(keys) : null;
      return { ...folderMark(places, filing.folderId), plan: { move: filing.change, save } };
    };
    // Only a row that would be among the threads no arc lists has a place of its own there.
    const placeIn = (
      toId: string | null,
      mark: Pick<SidebarGroupDropState, "top" | "nested" | "regions">,
      save: () => void,
    ) => {
      const filing = arcView ? planFiling(draggedKey, keys, toId) : null;
      const takesPlace =
        filing?.folderId === toId &&
        keys.every((key) => {
          const place = filing.places.get(key);
          return place?.arcId === null && !place.follows;
        });
      return takesPlace ? { ...mark, plan: { move: filing.change, save } } : chooseFolder(toId);
    };
    // Recency decides the place, so a drop only chooses the folder.
    if (!placesThreadsByHand) {
      const folderId = folderAt(places, listY);
      return folderId === undefined ? null : chooseFolder(folderId);
    }

    const hit = resolveSidebarGroupHit(geometry.rows, listY);
    const over = hit?.groupId ?? null;
    if (hit === null || over === null) return null;
    const readContainer = (containerId: string) => containers.find(({ id }) => id === containerId);
    const lineAbove = (beforeKey: string | null) => {
      const anchor =
        geometry.rows.find(
          (row) => row.kind === "thread" && row.key === beforeKey && row.groupId === over,
        ) ?? geometry.rows.find((row) => row.kind === "end" && row.groupId === over);
      // Rows sit 1px apart, so the line centres in the gap above the anchor.
      return anchor === undefined
        ? null
        : { top: anchor.top - 0.5, nested: isNested(readContainer(over)?.folderId ?? null) };
    };
    const onFolder = hit.kind === "header" && over.startsWith("in-folder:");
    const within = !onFolder && moving.every(({ containerId }) => containerId === over);
    if (within) {
      const target = moving.some(({ fork }) => fork)
        ? null
        : resolveSidebarFolderDrop(dragArrangement, draggedKey, hit, over);
      const line = target && lineAbove(target.beforeKey);
      const families = dragArrangement.groups.find(({ group }) => group.id === over)?.families;
      if (!target || !line || !families) return null;
      const save = () => placeThreads(families, keys, target.beforeKey);
      return { ...line, plan: { move: null, save } };
    }

    const container = readContainer(over);
    const isBelow = container !== undefined && over === folderDropId(container.folderId);
    if (arcView && !(isBelow && (hit.kind === "thread" || over === LOOSE_THREADS_ID))) {
      const drop = resolveSidebarEntryDrop(
        places.blocks,
        { id: draggedKey, kind: "thread" },
        listY,
      );
      const { beside = null } = drop ?? {};
      // Beside a thread below the arcs, it joins the threads there.
      if (drop && beside && !levelIds(drop.folderId).below.includes(beside.id)) {
        const { folderId, top } = drop;
        const closed = folderId !== null && collapsedArcIds.includes(folderId);
        return placeIn(
          folderId,
          closed ? folderMark(places, folderId) : { top, nested: isNested(folderId) },
          () => placeEntries(keys, folderId, beside),
        );
      }
    }
    if (container === undefined) return null;
    const { folderId } = container;
    if (isBelow) {
      const target = belowEntriesDrop(dragArrangement, hit);
      const line = target && lineAbove(target.beforeKey);
      const families = familiesBelow(folderId);
      // An empty or closed folder shows no row to land beside.
      if (target && line && !(onFolder && target.beforeKey === null)) {
        return placeIn(folderId, line, () => {
          unplaceThreads(keys);
          placeThreads(families, keys, target.beforeKey);
        });
      }
    }
    return chooseFolder(folderId);
  };
  const updateGroupDrop = (y: number) => {
    groupDropStore.setPointerY(y);
    const list = threadListRef.current;
    const draggedKey = contextDragKeyRef.current;
    if (list === null || draggedKey === null) {
      groupDropStore.set(null);
      groupDropStore.setShelf(null);
      return;
    }
    let geometry = groupDropStore.geometry();
    if (geometry === null) {
      geometry = measureGroupGeometry(list, dragArrangement);
      groupDropStore.setGeometry(geometry);
    }
    const listY = y - list.getBoundingClientRect().top;
    const shelf = readShelfDrop(geometry, listY, draggedKey);
    groupDropStore.setShelf(shelf);
    // One back from a shelf lands where it is dropped, like any other.
    groupDropStore.set(
      shelf === null || shelf.section === "active"
        ? threadDropAt(list, draggedKey, listY, geometry)
        : null,
    );
  };
  const followGroupDropOnScroll = useStableCallback(() => {
    const y = groupDropStore.pointerY();
    if (y !== null) updateGroupDrop(y);
  });
  const isDraggingThread = dragState !== null;
  // A row can grow or shrink while the drag is held, which moves the ones below it.
  const followListResize = useStableCallback(() => {
    groupDropStore.setGeometry(null);
    const y = groupDropStore.pointerY();
    if (y === null) return;
    if (isDraggingThread) updateGroupDrop(y);
    else updateHeadingDrop(y);
    edgeScroll.move(y);
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- a wheel scroll moves rows under a still pointer, so a group drag recomputes its drop on scroll too
  useEffect(() => {
    if (!isDraggingThread) return;
    const viewport = threadListRef.current?.closest('[data-slot="scroll-area-viewport"]');
    if (!viewport) return;
    viewport.addEventListener("scroll", followGroupDropOnScroll, { passive: true });
    return () => viewport.removeEventListener("scroll", followGroupDropOnScroll);
  }, [isDraggingThread, followGroupDropOnScroll, threadListRef]);
  const moveThreadContextDrag = (point: { x: number; y: number }) => {
    // Search results cannot reorder, so their context preview starts inside the list.
    const contextDrag = searchResultsListRef.current !== null || pointerOutsideThreadList(point);
    if (!contextDrag) {
      endThreadContextDrag();
      updateGroupDrop(point.y);
      if (searchResultsListRef.current === null) edgeScroll.move(point.y);
      return false;
    }
    groupDropStore.set(null);
    groupDropStore.setShelf(null);
    groupDropStore.setPointerY(null);
    edgeScroll.move(null);
    restoreDragScroll();
    const threads = contextDragThreads();
    const threadRef = parseScopedThreadKey(contextDragKeyRef.current ?? "");
    const title = (threadRef && readThreadShell(threadRef)?.title.trim()) || "Thread";
    moveThreadContextDragGhost(point, { title, count: threads.length }, threads);
    return true;
  };
  const dropThreadContextDrag = (point: { x: number; y: number }) => {
    if (!pointerOutsideThreadList(point)) {
      groupDropStore.setGeometry(null);
      updateGroupDrop(point.y);
      return false;
    }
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
    // Scrolling moves the rows, which already works the drop out again.
    if (viewport) edgeScroll.start(viewport, activatorY(event), () => undefined);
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
      occurredAt: new Date().toISOString(),
      activationY:
        event.activatorEvent instanceof PointerEvent ? event.activatorEvent.clientY : null,
    });
  };
  const commonPlace = commonThreadPlace(
    threads.filter((thread) => activeKeys.includes(threadShellKey(thread))),
  );
  const hasHeadings = listLayout.entries.length > 0 || looseBody.projects.length > 0;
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
      !hasHeadings &&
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
    if (dragState === null) return;
    const source = draggedGroupIdRef.current;
    const isDragged = (key: string) => key === dragState.activeKey;
    const shown =
      source === null
        ? sidebarListItems.some((item) => item.kind === "thread" && isDragged(item.key))
        : containers.some(
            ({ id, threads }) =>
              id === source && threads.some((thread) => isDragged(threadShellKey(thread))),
          );
    if (!shown) cancelThreadDrag();
  }, [cancelThreadDrag, containers, dragState, sidebarListItems]);
  // Only order, section, or draft changes need layout reads and motion.
  const listMotionLayoutKey = [
    sidebarListItemsKey,
    containers
      .map(({ id, collapsed, threads }) =>
        [id, collapsed, ...threads.map(threadShellKey)].join(","),
      )
      .join("\n"),
    visibleDraftSessionCount,
    routeDraftIdForRows ?? "",
  ].join("\0");
  const filterSignature = JSON.stringify(filterChoices);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- puts the row whose symbol was pressed back under the pointer before paint, once the filtered rows are drawn
  useLayoutEffect(() => {
    if (placeHeldRow(threadListRef.current, () => shiftGuardRef.current?.movedAll()))
      listMotionRef.current?.update(false);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Other filters mean other rows around the held one.
  }, [filterSignature, placeHeldRow, threadListRef]);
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
    // A drop planned for the old rows is worked out again; a heading's next move does its own.
    if (draggedHeadingRef.current === null) followGroupDropOnScroll();
    else groupDropStore.set(null);
    // Shelf rows would travel over stationary headers below the bottom-anchored shelf.
    const shelvesUnchanged = previousShelfExpansionKeyRef.current === shelfExpansionKey;
    previousShelfExpansionKeyRef.current = shelfExpansionKey;
    listMotionRef.current?.update(listMotionPass.animate && shelvesUnchanged);
  }, [listMotionPass, shelfExpansionKey, groupDropStore, followGroupDropOnScroll]);
  // The list itself can keep its height, as it fills the sidebar, so this watches its rows.
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- measures the drop places again when a row changes height during a drag
  useEffect(() => {
    const list = threadListRef.current;
    if (list === null || !(isDraggingThread || isDraggingHeading)) return;
    return observeResize([...list.children], followListResize);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Another layout has other rows to watch.
  }, [followListResize, isDraggingHeading, isDraggingThread, listMotionLayoutKey, threadListRef]);
  const sortableIds = sidebarListItems.map(sidebarListItemId);
  const handleThreadDragEnd = (event: DragEndEvent) => {
    const eventThreadKey: unknown = event.active.data.current?.threadKey;
    const activeKey = typeof eventThreadKey === "string" ? eventThreadKey : String(event.active.id);
    const placed = groupDropStore.get();
    const overId = groupDropStore.shelf()?.overId ?? null;
    groupDropStore.set(null);
    groupDropStore.setShelf(null);
    groupDropStore.setPointerY(null);
    if (overId === null) {
      if (placed !== null) void commitDrop(placed.plan);
      return;
    }
    const activeSection = sectionByThreadKey.get(activeKey);
    const target = resolveSidebarDropTarget(sidebarListItems, activeKey, overId);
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
      if (plan.kind === "move-active" && placed !== null) await commitDrop(placed.plan);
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

  /** What can be done with the selected threads, for their menu and the bar below the list. */
  const readSelectionMenu = useStableCallback((): SidebarSelectionMenu | null => {
    const selectedThreadKeys = [...useThreadSelectionStore.getState().selectedThreadKeys];
    const threadKeys = selectedThreadKeys.filter((threadKey) =>
      threadByKeyRef.current.has(threadKey),
    );
    if (threadKeys.length === 0) return null;
    const count = threadKeys.length;
    const countOf = (some: number) => (some === count ? `${count}` : `${some} of ${count}`);
    const selectionNow = new Date();
    const selectedThreads = threadKeys.flatMap((threadKey) => {
      const thread = threadByKeyRef.current.get(threadKey);
      return thread ? [thread] : [];
    });
    const settlingThreads = selectedThreads.filter(
      (thread) => thread.settledOverride !== "settled",
    );
    const snoozableThreads = selectedThreads.filter(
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
    const collector = readReplyCollector();
    const askable = collector === null ? [] : askCandidates(selectedThreads, collector).reachable;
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
    const canSnoozeAny = canOperateThreads(snoozableThreads);
    const items: ThreadMenuItem[] = [
      {
        id: "edit-labels",
        label: "Labels",
        icon: "tag",
        inRow: true,
        labelsOf: selectedThreads.map((thread) => scopeThreadRef(thread.environmentId, thread.id)),
      },
      {
        id: "settle",
        label: `Settle (${countOf(settlingThreads.length)})`,
        icon: "check",
        inRow: true,
        disabled: settlingThreads.length === 0 || !canOperateThreads(settlingThreads),
      },
      {
        id: "snooze",
        label: `Snooze (${countOf(snoozableThreads.length)})`,
        icon: "clock",
        inRow: true,
        disabled: snoozableThreads.length === 0 || !canSnoozeAny,
        children: [
          ...snoozePresets.map((preset) => ({
            id: `snooze:${preset.id}`,
            label: preset.label,
            detail: preset.whenLabel,
          })),
          { id: "snooze:custom", label: "Custom…", separatorBefore: snoozePresets.length > 0 },
        ],
      },
      { id: "mark-unread", label: `Mark unread (${count})`, icon: "mail", inRow: true },
      {
        id: "delete",
        label: `Delete (${count})`,
        icon: "trash",
        inRow: true,
        destructive: true,
        disabled: !canOperateThreads(selectedThreads),
      },
      {
        id: "ask",
        label:
          collector === null
            ? "Message: open a thread"
            : askable.length === 0
              ? "Message…"
              : `Message (${askable.length})…`,
        icon: "message-square",
        disabled: askable.length === 0 || !canOperateThreads(askable),
      },
      ...(titleRegenerationMenuItem
        ? [
            {
              ...titleRegenerationMenuItem,
              icon: "refresh-cw",
              disabled:
                titleRegenerationMenuItem.disabled || !canOperateThreads(regeneratableTitleThreads),
            },
          ]
        : []),
      ...(unpinMenuItem
        ? [
            {
              ...unpinMenuItem,
              icon: "pin-off",
              disabled: !canOperateThreads(pinnedSelectedThreads),
            },
          ]
        : []),
    ];
    const choose = async (choice: string) => {
      if (choice === "edit-labels") {
        setLabelEditorThreads(
          selectedThreads.map((thread) => scopeThreadRef(thread.environmentId, thread.id)),
        );
        return;
      }
      if (choice === "ask") {
        if (collector !== null)
          openAskThreads({ collector, threads: selectedThreads, picked: true });
        return;
      }
      const actionTargets =
        choice === "unpin"
          ? pinnedSelectedThreads
          : choice === "regenerate-title"
            ? regeneratableTitleThreads
            : choice === "settle"
              ? settlingThreads.flatMap((thread) => {
                  const current = threadByKeyRef.current.get(
                    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
                  );
                  return current && current.settledOverride !== "settled" ? [current] : [];
                })
              : choice.startsWith("snooze:")
                ? snoozableThreads
                : selectedThreads;
      if (choice === "settle" && actionTargets.length === 0) return;
      if (choice !== "mark-unread" && !checkThreadOperations(actionTargets)) return;
      if (choice.startsWith("snooze:")) {
        const preset =
          choice === "snooze:custom"
            ? await requestCustomSnooze()
            : pickSnoozePreset(
                snoozePresets,
                choice.slice("snooze:".length),
                timestampFormat,
                selectedThreads[0]!.environmentId,
              );
        if (preset) {
          const coSnoozingKeys = new Set(
            snoozableThreads.map((thread) =>
              scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
            ),
          );
          clearSelection();
          const outcomes = await Promise.all(
            snoozableThreads.map(async (thread) => {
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
      if (choice === "unpin") {
        for (const thread of pinnedSelectedThreads) {
          attemptUnpin(scopeThreadRef(thread.environmentId, thread.id));
        }
        clearSelection();
        return;
      }
      if (choice === "regenerate-title") {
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
      if (choice === "settle") {
        settleThreads(
          actionTargets.map((thread) =>
            scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
          ),
        );
        clearSelection();
        return;
      }
      if (choice === "mark-unread") {
        for (const threadKey of threadKeys) {
          const thread = threadByKeyRef.current.get(threadKey);
          if (thread) markThreadUnread(scopeThreadRef(thread.environmentId, thread.id));
        }
        clearSelection();
        return;
      }
      if (choice !== "delete") return;
      const erases = actionTargets.map((thread) => erasesThreads(thread.environmentId));
      if (confirmThreadDelete || erases.includes(true)) {
        const question = await describeDeletion({
          what: "thread",
          threads: actionTargets.map((thread) => ({
            environmentId: thread.environmentId,
            threadId: thread.id,
          })),
          ...(actionTargets.length === 1 ? { title: actionTargets[0]!.title } : {}),
        });
        const confirmed = await settlePromise(() =>
          ensureLocalApi().dialogs.confirm(question.message, question.options),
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
        // As the question said, whatever a computer can do by now.
        entries: actionTargets.map((thread, index) => {
          const ref = scopeThreadRef(thread.environmentId, thread.id);
          return { threadKey: scopedThreadKey(ref), ref, erase: erases[index]! };
        }),
        delete: async ({ threadKey, ref, erase }, deletedThreadKeys) =>
          threadByKeyRef.current.has(threadKey)
            ? deleteThread(ref, { deletedThreadKeys, erase })
            : null,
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
    };
    return { items, choose };
  });
  const openSelectionMenu = useStableCallback(async (position: { x: number; y: number }) => {
    const menu = readSelectionMenu();
    const clicked = menu && (await showThreadMenu(menu.items, position));
    if (clicked) await menu.choose(clicked.id);
  });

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
          await openSelectionMenu(position);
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
        const mainArcId = listLayout.homes.get(threadKey);
        const mainArcs = mainArcId === undefined ? [] : mainArcChoices(threadKey);
        const environmentName = environmentLabelById.get(thread.environmentId) ?? "this server";
        const filters: ThreadFilterValue[] = filterKinds.flatMap(
          ({ id: kind, values, needsChoice, readValues }) => {
            const ids = readValues()(thread);
            return values.flatMap(({ id, label }) => {
              const mode = sidebarFilterMode(filterChoices, kind, id);
              // As in the panel: filtering by the only computer or provider would change nothing.
              const offered = mode !== null || values.length > (needsChoice ? 1 : 0);
              return offered && ids.includes(id) ? [{ kind, id, label, mode }] : [];
            });
          },
        );
        const groupItems = [
          ...(serverGroups.writable.has(thread.environmentId)
            ? [
                ...[...removals, ...additions].map((group) => ({
                  id: `${membershipIds.has(group.id) ? "group-remove" : "group-add"}:${group.id}` as const,
                  label: group.name,
                  checked: membershipIds.has(group.id),
                })),
                {
                  id: "group-new" as const,
                  label: "New thread folder…",
                  icon: "folder-plus",
                  separatorBefore: true,
                },
              ]
            : []),
          ...(mainArcs.length > 1
            ? [
                {
                  id: "main-arc" as const,
                  label: "Main arc",
                  header: true,
                  separatorBefore: true,
                },
                ...mainArcs.map((arc) => ({
                  id: `main-arc:${arc.id}` as const,
                  label: arc.group.name,
                  checked: arc.id === mainArcId,
                })),
              ]
            : []),
        ];
        const items = buildThreadActionMenuItems(
          {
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
            filters,
            labelsOf: threadRef,
            isPinned,
            isSettled,
            autoSettleEnabled: thread.autoSettleDisabledAt == null,
            isSnoozed,
            canSnoozeNow: canSnooze(thread, { now: new Date().toISOString() }),
            isRegeneratingTitle,
            isRunning: !threadRuntimeCanArchive(thread.runtime),
            canChangeFolder: true,
            order:
              sectionByThreadKeyRef.current.get(threadKey) !== "active" || !placesThreadsByHand
                ? null
                : {
                    canMoveUp: threadStep(threadKey, -1, groupRow) !== null,
                    canMoveDown: threadStep(threadKey, 1, groupRow) !== null,
                  },
            supports: {
              settlement: configLoaded,
              autoSettleOptOut: supportsAutoSettleOptOut,
              snooze: configLoaded,
              pinning: configLoaded,
              titleRegeneration: configLoaded,
            },
            snoozePresets,
          },
          {
            ...(groupItems.length > 0 ? { groups: groupItems } : {}),
            ...(environmentSilences.has(thread.environmentId)
              ? {
                  removeEnvironment: {
                    id: "remove-environment" as const,
                    label: `Remove ${environmentName} from this device…`,
                    icon: "monitor-x",
                  },
                }
              : {}),
          },
        );
        const clicked = await showThreadMenu(items, position);
        if (clicked === null) return;
        const choice = clicked.id;
        const filter = filters.find((value) => threadFilterItemId(value) === choice);
        if (filter) {
          const row = document.querySelector(`[data-sidebar-row="${CSS.escape(threadKey)}"]`);
          toggleSidebarFilter(filter.kind, filter.id, pressedFilterMode(clicked.event), row);
          return;
        }
        if (choice === "remove-environment") {
          await requestRemoveEnvironment(thread.environmentId, environmentName);
          return;
        }
        const mainArc = mainArcs.find(({ id }) => `main-arc:${id}` === choice);
        if (mainArc) {
          chooseArc(threadKey, mainArc.id);
          return;
        }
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
          choice === "main-arc" ||
          choice.startsWith("main-arc:") ||
          choice === "group-add" ||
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
        if (choice.startsWith("snooze:")) {
          const preset =
            choice === "snooze:custom"
              ? await requestCustomSnooze()
              : pickSnoozePreset(
                  snoozePresets,
                  choice.slice("snooze:".length),
                  timestampFormat,
                  thread.environmentId,
                );
          if (preset) attemptSnooze(threadRef, preset);
          return;
        }
        switch (choice) {
          case "open-in-workmap":
            openThreadInWorkmap(threadRef);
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
            setGroupCreation({
              kind: "group",
              project: scopeProjectRef(thread.environmentId, thread.projectId),
              threadId: thread.id,
            });
            return;
          case "move-up":
          case "move-down":
            threadStep(threadKey, choice === "move-up" ? -1 : 1, groupRow)?.();
            return;
          case "auto-settle:enabled":
          case "auto-settle:disabled": {
            const result = await setThreadAutoSettle(threadRef, choice === "auto-settle:enabled");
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
            setLabelEditorThreads([threadRef]);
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
            // Always asked here, whatever the setting says: the symbol is one careless click away.
            const erase = erasesThreads(threadRef.environmentId);
            const question = await describeDeletion({
              what: "thread",
              title: thread.title,
              threads: [threadRef],
            });
            const confirmed = await settlePromise(() =>
              api.dialogs.confirm(question.message, question.options),
            );
            if (confirmed._tag === "Failure" || !confirmed.value) return;
            const result = await deleteThread(threadRef, { erase });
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
    void readScratchProjectActions(appAtomRegistry, handleNewThread, router).startDefaultPlace();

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
  const currentProjectKey =
    currentProjectRef &&
    (`${currentProjectRef.environmentId}:${currentProjectRef.projectId}` as const);
  const currentProject =
    currentProjectKey === null ? undefined : projectByKey.get(currentProjectKey);
  // The shared folder's project has a name that only the app uses, so its folder names it.
  const currentProjectLabel =
    currentProjectKey === null
      ? null
      : currentProject &&
          isScratchProject(currentProject, serverConfigs.get(currentProject.environmentId))
        ? (defaultPlace.folderLabelFor(currentProject.environmentId) ?? "the default folder")
        : (projectDisplayNameByKey.get(currentProjectKey) ?? null);
  const newThread = useStartNewThread();
  const { isComing: listIsComing } = useListStillComing();
  const sidebar = (
    <>
      {groupCreation ? (
        <GroupNameDialog target={groupCreation} onClose={() => setGroupCreation(null)} />
      ) : null}
      {labelEditorThreads === null ? null : (
        <ThreadLabelsDialog
          threadRefs={labelEditorThreads}
          onClose={() => setLabelEditorThreads(null)}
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
                <SidebarFilterPanel
                  triggerRef={filterTriggerRef}
                  anchorRef={viewMenuTriggerRef}
                  label={filterLabel}
                  icon={
                    scopedProjectGroups.length === 0 ? null : (
                      <span className="flex shrink-0">
                        {scopedProjectGroups.slice(0, 2).map((project, index) => (
                          <span
                            key={project.projectKey}
                            className={cn(
                              "flex",
                              index > 0 && "-ml-1 rounded-[25%] bg-sidebar ring-2 ring-sidebar",
                            )}
                          >
                            <ProjectFavicon project={project} className="size-3.5" />
                          </span>
                        ))}
                      </span>
                    )
                  }
                  isFiltered={isFiltered}
                  open={openPanel === "filters"}
                  onOpenChange={setPanelOpen("filters")}
                  filters={filters}
                  onFilters={applyFilters}
                  onClear={clearFilters}
                  kinds={filterKinds}
                  choices={filterChoices}
                  onToggle={toggleSidebarFilter}
                  threads={threads}
                  count={{
                    shown: pinnedThreads.length + activeThreads.length + snoozedThreads.length,
                    total: openThreadCount,
                  }}
                />
              }
              onNewThread={handleNewThreadClick}
              onNewThreadInProject={handleNewThreadInProjectClick}
              viewMenu={
                <SidebarCustomize
                  triggerRef={viewMenuTriggerRef}
                  open={openPanel === "options"}
                  onOpenChange={setPanelOpen("options")}
                  onKeepOrder={keepShownOrder}
                  onSort={sortSidebar}
                  onChooseFixed={() => {
                    if (arcManualOrder.length + threadHandOrder.length === 0) keepShownOrder();
                  }}
                  onNewFolder={newFolderProject ? createFolder : undefined}
                  labels={labels}
                />
              }
              newThreadDisabled={projects.length === 0 && defaultPlace.place.kind === "none"}
              newThreadShortcutLabel={newThreadShortcutLabel}
              newThreadInProjectShortcutLabel={newThreadInProjectShortcutLabel}
              defaultPlaceLabel={defaultPlace.label}
              currentProjectLabel={currentProjectLabel}
              searchInputRef={threadSearchInputRef}
              searchQuery={threadSearchQuery}
              onSearchQueryChange={(value) => {
                setThreadSearchQuery(value);
                setSearchHighlightKey(null);
              }}
              onSearchKeyDown={handleThreadSearchKeyDown}
              isSearching={isSearchingThreads}
              searchResultCount={searchEntries.length}
              activeSearchResultIndex={activeSearchResultIndex}
              onClearSearch={clearThreadSearch}
            />
            <SidebarFilterPills
              onMore={() => setOpenPanel("filters")}
              focusRef={filterTriggerRef}
              filters={[
                ...filterKinds.flatMap(({ id: kind, label, values }) =>
                  values.flatMap((value) => {
                    const mode = sidebarFilterMode(filterChoices, kind, value.id);
                    return mode === null
                      ? []
                      : [
                          {
                            kind: label.slice(0, -1),
                            name: value.label,
                            icon: value.icon,
                            isHidden: mode === "hide",
                            onClear: () => toggleSidebarFilter(kind, value.id, mode),
                          },
                        ];
                  }),
                ),
                automationFilter === "show"
                  ? null
                  : {
                      kind: "Automations",
                      name: automationFilter === "only" ? "Only automations" : "No automations",
                      onClear: () => setAutomationFilter("show"),
                    },
                remoteSubagentFilter === "hide"
                  ? null
                  : {
                      kind: "Remote agents",
                      name:
                        remoteSubagentFilter === "only"
                          ? "Only remote agents"
                          : "Remote agents too",
                      onClear: () => setRemoteSubagentFilter("hide"),
                    },
              ]}
            />
            {isFiltered ? (
              <SidebarFilteredNeeds
                threads={filteredOutThreads}
                rowOf={filteredOutRowOf}
                waitingCards={waitingCardsEnvironments}
                onShow={(thread) => {
                  clearThreadSearch();
                  clearFilters();
                  if (thread.delegatedFrom != null) setRemoteSubagentFilter("show");
                  // The list shows it again only once it has drawn without the filters.
                  setTimeout(() => revealThreadRow(threadShellKey(thread)));
                }}
              />
            ) : null}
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
              !list.folders ||
              isSearchingThreads ||
              (target !== event.currentTarget && target !== threadListRef.current)
            ) {
              return;
            }
            event.preventDefault();
            openThreadListContextMenu({ x: event.clientX, y: event.clientY });
          }}
        >
          <div aria-hidden ref={attachSpace} className="h-0 shrink-0" />
          {isSearchingThreads ? (
            searchEntries.length > 0 ? (
              <TooltipProvider
                key="sidebar-thread-search-tooltips-150"
                delay={150}
                closeDelay={0}
                timeout={400}
              >
                <DndContext
                  sensors={dndSensors}
                  autoScroll={false}
                  accessibility={DRAG_ACCESSIBILITY}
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
                    {threadSearchResults.length === 0 && openProfile ? (
                      <li
                        role="presentation"
                        className="px-2 py-3 text-center text-xs text-sidebar-muted-foreground"
                      >
                        {threadSearch.isPending
                          ? "Searching thread messages…"
                          : `Nothing in ${openProfile.name}`}
                      </li>
                    ) : null}
                    {searchEntries.map((entry, index) => {
                      if (!("thread" in entry)) {
                        return (
                          <OtherHitsRow
                            key={`${OTHER_HITS}${entry.profile.id}`}
                            id={threadSearchResultId(index)}
                            profile={entry.profile}
                            count={entry.count}
                            isOpen={openedHits.isOpen(entry.profile)}
                            isHighlighted={activeSearchResultIndex === index}
                            onHighlight={() => setActiveSearchResultIndex(index)}
                            onToggle={() => {
                              if (entry.count !== "looking") openedHits.toggle(entry.profile);
                            }}
                          />
                        );
                      }
                      const { thread } = entry;
                      const threadKey = scopedThreadKey(
                        scopeThreadRef(thread.environmentId, thread.id),
                      );
                      return (
                        <SidebarSearchResultRow
                          showProjectIcon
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
                {threadSearch.isPending
                  ? "Searching thread messages…"
                  : threadSearch.failed
                    ? "No matching titles"
                    : "No threads found"}
              </p>
            )
          ) : null}
          {isSearchingThreads && threadSearch.failed ? (
            <button
              type="button"
              onClick={threadSearch.retry}
              className="flex min-h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1 text-left text-sm text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
            >
              <RotateCwIcon aria-hidden className="size-4 shrink-0" />
              Could not search all messages. Retry
            </button>
          ) : null}
          {/* A scope can hide every active thread; say so even when its project still has settled ones. */}
          {!isSearchingThreads &&
          !hasHeadings &&
          visibleDraftSessionCount === 0 &&
          pinnedThreads.length + activeThreads.length + snoozedThreads.length === 0 &&
          (settledCount === 0 || isFiltered) ? (
            <div className="flex flex-col items-center gap-2 px-2 py-6 text-center text-xs text-muted-foreground/60">
              {projects.length === 0 ||
              (!isFilteredBeyondProjects && scopedProjectGroups.length === 0) ? (
                listIsComing ? null : (
                  <>
                    <span>No threads yet</span>
                    <StartNewThread
                      readiness={newThread.readiness}
                      onStart={() => {
                        if (isMobile) setOpenMobile(false);
                        newThread.start();
                      }}
                      offersFolder={projects.every((project) => project.isScratch === true)}
                    />
                  </>
                )
              ) : isFilteredBeyondProjects ? (
                <>
                  <span>No open threads match the filters</span>
                  <button
                    type="button"
                    onClick={clearFilters}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  >
                    Clear filters
                  </button>
                </>
              ) : (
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
                    onClick={clearFilters}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  >
                    Show all projects
                  </button>
                </>
              )}
            </div>
          ) : null}
          {!isSearchingThreads ? (
            <TooltipProvider
              key="sidebar-thread-tooltips-500"
              delay={ROW_HOVER_DELAY_MS}
              closeDelay={0}
              timeout={400}
            >
              <DndContext
                sensors={dndSensors}
                // The list scrolls itself, the same way for threads, arcs and folders.
                autoScroll={false}
                collisionDetection={NO_COLLISIONS}
                modifiers={dndModifiers}
                accessibility={DRAG_ACCESSIBILITY}
                onDragStart={handleThreadDragStart}
                onDragEnd={handleThreadDragEnd}
                onDragCancel={() => {
                  groupDropStore.setPointerY(null);
                  groupDropStore.set(null);
                  groupDropStore.setShelf(null);
                }}
              >
                <SortableContext items={sortableIds} strategy={NO_SORTING}>
                  <SidebarHiddenNeeds
                    listRef={threadListRef}
                    dragging={dragState !== null || isDraggingHeading}
                    onReveal={revealThreadRow}
                  />
                  <ul
                    {...headingDropTarget}
                    ref={attachTreeRef}
                    onPointerMove={holdArcOrder}
                    onPointerLeave={releaseArcOrder}
                    // Presentation flattens VoiceOver's list interaction boundary while preserving descendant
                    // controls.
                    role="presentation"
                    className={cn(
                      "relative isolate flex flex-col gap-px",
                      OPEN_THREAD_OUTLINE_COLOR[activeOutlineColor ?? "green"],
                      sidebarListItems.length > 0 && "flex-1",
                      actionSweep !== null && "**:pointer-events-none",
                      // A drag reads the pointer itself. Rows would only open their tooltips, which stalls it.
                      isDraggingThread && "**:pointer-events-none!",
                      // Projected rows (two boundary labels, two hints) extend the scroll range; a range that
                      // shrinks as the target changes clamps scrollTop and flips the target under a still pointer.
                      dragState !== null &&
                        "after:pointer-events-none after:absolute after:inset-x-0 after:-bottom-30 after:h-px after:content-['']",
                    )}
                  >
                    {(() => {
                      const renderThreadRow = (
                        thread: EnvironmentThreadShell,
                        section: SidebarSection,
                        // The tree row of the project folder this row sits in.
                        folderRow?: string,
                        groupRow?: string,
                        membershipGroupId?: string,
                        marks: ArcRowMarks = commonPlace,
                        homeArcId?: string,
                        folderDepth: SidebarFolderDepth = 0,
                        labelHeading?: string | null,
                      ) => {
                        const threadKey = scopedThreadKey(
                          scopeThreadRef(thread.environmentId, thread.id),
                        );
                        const inLabelSection = groupBy === "label" && groupRow !== undefined;
                        const familyDepth = inLabelSection
                          ? 0
                          : (familyDepthByKey.get(threadKey) ?? 0);
                        const familyParent =
                          familyDepth > 0 && thread.lineage.parentThreadId !== null
                            ? scopedThreadKey(
                                scopeThreadRef(thread.environmentId, thread.lineage.parentThreadId),
                              )
                            : undefined;
                        return (
                          <SortableThreadRow
                            key={threadKey}
                            membershipGroupId={membershipGroupId}
                            shelfDropStore={groupDropStore}
                            sortableId={threadKey}
                            sortableDisabled={
                              renamingThreadKey === threadKey ||
                              !draggableThreadKeys.has(threadKey) ||
                              optimisticDrop !== null
                            }
                            thread={thread}
                            familyDepth={familyDepth}
                            fields={fields}
                            folderDepth={folderDepth}
                            labelHeading={labelHeading}
                            compact={compactView}
                            homeArcId={homeArcId}
                            onChooseArc={chooseArc}
                            canBeMainArc={canBeMainArc}
                            onGoToArc={goToArc}
                            namesArc={list.group !== "arcs" || section === "pinned"}
                            marksProject={thread.projectId !== marks.projectId}
                            showsLocality={localityDiffers}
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
                              routeRowThreadKey === threadKey ? revealActiveRow : undefined
                            }
                            isRouteThread={routeThreadKey === threadKey}
                            readOpensPullRequestsInRightPanel={readOpensPullRequestsInRightPanel}
                            jumpLabel={
                              showJumpHints ? (jumpLabelByKey.get(threadKey) ?? null) : null
                            }
                            positionLabel={
                              fields.numbers ? (positionLabelByKey.get(threadKey) ?? null) : null
                            }
                            onThisComputer={computerLocalityById.get(thread.environmentId) ?? null}
                            environmentLabel={
                              environmentLabelById.get(thread.environmentId) ?? null
                            }
                            environmentMachine={
                              environmentMachineById.get(thread.environmentId) ?? "server"
                            }
                            environmentDistinction={
                              environmentDistinctionById.get(thread.environmentId) ?? ""
                            }
                            environmentSilentFor={
                              environmentSilences.get(thread.environmentId) ?? null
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
                            projectFilterId={
                              projectFilterIdByKey.get(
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
                            onUnsnooze={attemptUnsnooze}
                            onUnpin={attemptUnpin}
                            onAcknowledgeWoke={acknowledgeWoke}
                            onFileDropThreads={handleThreadFileDrop}
                          />
                        );
                      };
                      const depthIn = (folderId: string | null): SidebarFolderDepth =>
                        folderId === null ? 0 : isNested(folderId) ? 2 : 1;
                      const renderArc = (
                        arc: SidebarArc<EnvironmentThreadShell>,
                        folderId: string | null,
                      ) => {
                        const depth = depthIn(folderId);
                        const parentRow = folderId === null ? undefined : `group:${folderId}`;
                        const closed = isArcClosed(arc);
                        items.push(
                          <SidebarArcHeading
                            key={`arc:${arc.id}`}
                            arc={arc}
                            collapsed={closed}
                            fields={fields}
                            parentRow={parentRow}
                            depth={depth}
                            waitingCards={waitingCardsEnvironments}
                            {...openThreadHeaderProps(closed && holdsOpenThread(arc.threads))}
                            onToggle={toggleArc}
                            onOpen={openArc}
                            onOpenThread={openArcThread}
                            dropGroup={arcDropId(arc.id)}
                            onContextMenu={handleArcContextMenu}
                            drag={headingDrag}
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
                            section === "active" ? listLayout.homes.get(key) : undefined;
                          const home = homeId ? groupRecordsById.get(homeId) : undefined;
                          const own = plainGroups.find((folder) => isInFolder(key, folder));
                          const place =
                            home?.name ??
                            (section === "active"
                              ? (own?.name ?? "another list")
                              : section === "snoozed"
                                ? "Snoozed"
                                : "Pinned");
                          const id = home?.id ?? place;
                          links.set(id, {
                            id,
                            place,
                            threads: [...(links.get(id)?.threads ?? []), thread],
                            onGoToPlace: home ? () => goToArc(home.id) : undefined,
                          });
                        }
                        for (const thread of arc.threads) {
                          items.push(
                            renderThreadRow(
                              thread,
                              "active",
                              parentRow,
                              row,
                              arcDropId(arc.id),
                              place,
                              arc.id,
                              depth,
                            ),
                          );
                        }
                        items.push(
                          <SidebarThreadGroupEnd
                            key={`arc-end:${arc.id}`}
                            groupId={arcDropId(arc.id)}
                          />,
                        );
                        if (links.size > 0) {
                          items.push(
                            <SidebarArcLinks
                              key={`arc-links:${arc.id}`}
                              groups={[...links.values()]}
                              depth={depth}
                              parentRow={row}
                              waitingCards={waitingCardsEnvironments}
                              onOpenThread={openArcThread}
                            />,
                          );
                        }
                      };
                      const renderEntry = (
                        entry: SidebarEntry<EnvironmentThreadShell>,
                        folderId: string | null,
                        previous: SidebarEntry<EnvironmentThreadShell> | undefined,
                      ) => {
                        if (entry.kind === "area") {
                          renderFolder(entry, folderId);
                          return;
                        }
                        if (entry.kind === "arc") {
                          renderArc(entry, folderId);
                          return;
                        }
                        const parentRow = folderId === null ? undefined : `group:${folderId}`;
                        const depth = depthIn(folderId);
                        const follows =
                          previous?.kind === "arc" ||
                          (previous?.kind === "area" && collapsedArcIds.includes(previous.id));
                        if (follows) {
                          items.push(
                            // Keeps the row clear of the arc above, which it is not part of.
                            <li
                              key={`placed-gap:${entry.id}`}
                              aria-hidden
                              data-sidebar-entry-end=""
                              className={cn(
                                "pointer-events-none relative h-1.5 list-none",
                                sidebarFolderEdge(depth),
                              )}
                            />,
                          );
                        }
                        for (const thread of [entry.thread, ...entry.forks]) {
                          items.push(
                            renderThreadRow(
                              thread,
                              "active",
                              undefined,
                              parentRow,
                              placedDropId(entry.id),
                              commonPlace,
                              undefined,
                              depth,
                            ),
                          );
                        }
                      };
                      const renderBody = (folderId: string | null, body: typeof looseBody) => {
                        const inArea = folderId !== null;
                        const depth = depthIn(folderId);
                        const folderRow = folderId === null ? undefined : `group:${folderId}`;
                        const heading = sidebarFolderEdge(
                          depth,
                          "before:-top-3.5 @max-[15rem]/thread-list:before:-top-2.5",
                        );
                        const renderRows = (
                          threads: readonly EnvironmentThreadShell[],
                          containerId: string,
                          parentRow: string | undefined,
                          labelHeading?: string | null,
                        ) => {
                          const place = commonThreadPlace(threads);
                          for (const thread of threads) {
                            items.push(
                              renderThreadRow(
                                thread,
                                "active",
                                undefined,
                                parentRow,
                                containerId,
                                place,
                                undefined,
                                depth,
                                labelHeading,
                              ),
                            );
                          }
                          items.push(
                            <SidebarThreadGroupEnd
                              key={`end:${containerId}`}
                              groupId={containerId}
                            />,
                          );
                        };
                        for (const section of body.projects) {
                          items.push(
                            <SidebarProjectFolderHeader
                              key={`section:${section.id}`}
                              rowId={section.id}
                              navigationParent={folderRow}
                              className={heading}
                              group={section.group}
                              collapsed={section.collapsed}
                              hiddenThreads={section.hiddenThreads}
                              waitingCards={waitingCardsEnvironments}
                              {...openThreadHeaderProps(holdsOpenThread(section.hiddenThreads))}
                              onToggle={
                                inArea
                                  ? () => toggleGroupBySection(section.id)
                                  : toggleProjectSection
                              }
                              onNewThread={startThreadInProjectFolder}
                              onContextMenu={handleProjectFolderContextMenu}
                              reorder={inArea ? null : projectFolderReorder}
                              selected={!inArea && selectedFolderKeys.has(section.group.projectKey)}
                              dropSide={
                                !inArea && folderDrop?.key === section.group.projectKey
                                  ? folderDrop.side
                                  : null
                              }
                            />,
                          );
                          renderRows(section.threads, section.id, section.id);
                        }
                        for (const section of body.sections) {
                          items.push(
                            <SidebarThreadGroupHeader
                              key={`section:${section.id}`}
                              groupId={section.id}
                              className={heading}
                              name={section.label}
                              count={section.count}
                              labelAccent={section.heading != null}
                              collapsed={section.collapsed}
                              hiddenThreads={section.hiddenThreads}
                              waitingCards={waitingCardsEnvironments}
                              navigationParent={folderRow}
                              {...openThreadHeaderProps(holdsOpenThread(section.hiddenThreads))}
                              onToggle={toggleGroupBySection}
                            />,
                          );
                          renderRows(
                            section.threads,
                            section.id,
                            sidebarThreadGroupRowId(section.id),
                            section.heading,
                          );
                        }
                        renderRows(body.threads, folderDropId(folderId), folderRow);
                      };
                      const renderFolder = (
                        folder: SidebarArcArea<EnvironmentThreadShell>,
                        parentId: string | null,
                      ) => {
                        const { id, group, entries, threads } = folder;
                        const closed = collapsedArcIds.includes(id);
                        const held = [...sidebarEntryThreads(entries), ...threads];
                        items.push(
                          <SidebarAreaHeading
                            key={`area:${id}`}
                            area={folder}
                            depth={depthIn(parentId)}
                            parentRow={parentId === null ? undefined : `group:${parentId}`}
                            collapsed={closed}
                            fields={fields}
                            waitingCards={waitingCardsEnvironments}
                            {...openThreadHeaderProps(closed && holdsOpenThread(held))}
                            dropGroup={folderDropId(id)}
                            renaming={renamingGroupId === id}
                            onCommitRename={commitFolderRename}
                            onCancelRename={cancelFolderRename}
                            onContextMenu={
                              serverGroups.writable.has(group.homeProject.environmentId)
                                ? handleFolderContextMenu
                                : undefined
                            }
                            onOpenThread={openArcThread}
                            onOpenNeed={openArcNeed}
                            onToggle={toggleArc}
                            drag={headingDrag}
                          />,
                        );
                        if (closed) return;
                        for (const [index, inner] of entries.entries())
                          renderEntry(inner, id, entries[index - 1]);
                        if (entries.length + threads.length === 0) {
                          items.push(
                            <li
                              key={`folder-empty:${id}`}
                              className={cn(
                                "relative list-none px-2 pb-1 text-center text-xs text-sidebar-muted-foreground",
                                sidebarFolderEdge(depthIn(id)),
                              )}
                            >
                              Drag threads here
                            </li>,
                          );
                        }
                        renderBody(id, folderBodies.get(id)!);
                        items.push(
                          <SidebarAreaEnd
                            key={`area-end:${id}`}
                            id={id}
                            nested={parentId !== null}
                          />,
                        );
                      };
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
                          // Headings draw active rows in their own place below.
                          if (item.section === "active") continue;
                          items.push(renderThreadRow(threadByKey.get(item.key)!, item.section));
                          continue;
                        }
                        if (item.marker === "active-placeholder") {
                          items.push(
                            <li
                              key="active-start"
                              aria-hidden
                              data-sidebar-active-start=""
                              className="pointer-events-none h-0 list-none"
                            />,
                          );
                          for (const [index, entry] of listLayout.entries.entries()) {
                            renderEntry(entry, null, listLayout.entries[index - 1]);
                          }
                          const lastEntry = listLayout.entries.at(-1);
                          // The end of an open group already sets the loose threads apart.
                          const needsRule =
                            lastEntry?.kind === "arc" ||
                            (lastEntry?.kind === "area" && collapsedArcIds.includes(lastEntry.id));
                          if (looseBody.threads.length > 0 && needsRule) {
                            items.push(
                              <li
                                key="arc-loose-rule"
                                aria-hidden
                                data-sidebar-entry-end=""
                                className="mx-2 mt-2.5 mb-1.5 h-px list-none bg-sidebar-border"
                              />,
                            );
                          }
                          items.push(
                            <li
                              key="loose-start"
                              aria-hidden
                              data-sidebar-group-header={LOOSE_THREADS_ID}
                              className="pointer-events-none h-0 list-none"
                            />,
                          );
                          renderBody(null, looseBody);
                          continue;
                        }
                        switch (item.marker) {
                          case "pinned-header":
                            items.push(
                              <SidebarListPosition key="pinned-header" marker="pinned-header" />,
                            );
                            break;
                          case "pinned-divider":
                            items.push(
                              <SidebarListPosition key="pinned-divider" marker="pinned-divider" />,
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
                                dropTargetStore={groupDropStore}
                                toggle={{
                                  expanded: settledShelfExpanded,
                                  onToggle: toggleSettledShelf,
                                }}
                              />,
                            );
                            break;
                          case "settled-placeholder":
                            items.push(
                              <SidebarListPosition
                                key="settled-placeholder"
                                marker="settled-placeholder"
                              />,
                            );
                            break;
                        }
                      }
                      return items;
                    })()}
                    <SidebarGroupDropIndicator store={groupDropStore} />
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
          <div aria-hidden ref={attachRoom} className="h-0 shrink-0" />
          <SidebarSelectionRoom listed={threadByKey} />
        </SidebarGroup>
      </SidebarContent>
      <SidebarSelectionBar
        listed={threadByKey}
        readMenu={readSelectionMenu}
        openMenu={(position) => void openSelectionMenu(position)}
      />
      <SavedListNote rows={threadByKey} />
    </>
  );
  return (
    <SidebarFilterProvider choices={filterChoices} toggleSidebarFilter={toggleSidebarFilter}>
      {sidebar}
    </SidebarFilterProvider>
  );
}
