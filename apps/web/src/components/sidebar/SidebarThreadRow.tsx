import { EnvironmentAccentEdge } from "../EnvironmentAccent";
import { ThreadLabelChips, ThreadLabelLine, ThreadLabelMarks } from "./SidebarThreadLabels";
import { scratchThreadFolder } from "@weave/client-runtime/state/projects";
import { fileBasename } from "@weave/shared/path";
import { ThreadGlyph } from "../ThreadGlyph";
import { WorkStatusMark, workStatusTextClass } from "../WorkStatusMark";
import { goalReason, isLastKnown } from "@weave/client-runtime/goals";
import { threadRequest } from "@weave/client-runtime/waiting-attention";
import { withThreadActivity } from "@weave/client-runtime/thread-activity";
import { useThreadActivity } from "../../state/threadStandings";
import { threadWorkStatus, WORK_STATUS } from "@weave/client-runtime/work-status";
import { useLiveShellEnvironments } from "../initiative/state";
import { useOpenGoals } from "./useOpenGoals";
import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { asLaunchingThread } from "@weave/client-runtime/state/thread-inbox";
import { ThreadHoverCard, ThreadHoverCardPopup } from "../ThreadHoverCard";
import { ThreadTerminalStatusButton } from "../ThreadStatusIndicators";
import { discardComposerDraft } from "../../lib/discardComposerDraft";
import { requestCustomSnooze } from "../CustomSnoozeDialog";
import { useSupportsMultiplePullRequests } from "~/hooks/useSupportsMultiplePullRequests";
import { useDeadlinePassed } from "~/hooks/useDeadline";
import { resolveThreadCurrentPullRequestLink } from "@weave/client-runtime/thread-pull-requests";
import { useDraggable } from "@dnd-kit/core";
import { useSortable } from "@dnd-kit/sortable";
import {
  canSnooze,
  hasQueuedTurnStart,
  QUEUED_TURN_START_GRACE_MS,
  CUT_OFF_TEXT,
  hasUnseenRestartCut,
} from "@weave/client-runtime/state/thread-settled";
import { formatDiffCount } from "@weave/client-runtime/diff-count";
import {
  resolveSettledThreadTimestamp,
  resolveThreadActivityTimestamp,
} from "@weave/client-runtime/state/thread-sort";
import { type EnvironmentThreadSearchMatch } from "@weave/client-runtime/state/thread-search";
import { resolveThreadProviderStack } from "@weave/client-runtime/state/models";
import { scopeThreadRef, scopedThreadKey } from "@weave/client-runtime/environment";
import { minuteTickMs } from "@weave/client-runtime/clock";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type EnvironmentMachineKind,
  type ScopedThreadRef,
} from "@weave/contracts";

import type { TimestampFormat } from "@weave/contracts/settings";
import {
  AlarmClockIcon,
  AlarmClockOffIcon,
  ArrowRightLeftIcon,
  BotIcon,
  CheckIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDotDashedIcon,
  ClockIcon,
  GitBranchIcon,
  PinIcon,
  PinOffIcon,
  SquarePenIcon,
  TerminalIcon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import {
  memo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import type { SidebarGroupDropStore } from "./SidebarThreadGroupHeader";

import { useRightPanelStore } from "../../rightPanelStore";
import { useOpenPrLink } from "../../lib/openPullRequestLink";
import { useUiStateStore } from "../../uiStateStore";
import { useThreadSelectionStore } from "../../threadSelectionStore";
import { useNowMinute } from "../../hooks/useNowMinute";
import { vcsEnvironment, vcsBranchRevalidation } from "../../state/vcs";
import { useEnvironmentQuery } from "../../state/query";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import {
  formatFullTimestamp,
  formatRelativeTimeLabel,
  parseTimestampDate,
} from "../../timestampFormat";
import type { SidebarThreadSummary } from "../../types";
import type { EnvironmentProject } from "@weave/client-runtime/state/shell";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { ComputerArrow, ComputerSymbol } from "../ComputerMark";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import {
  SidebarComputerLocalityIcon,
  sidebarComputerLocalityLabel,
} from "./SidebarComputerLocalityIcon";
import {
  animateSidebarLayoutChanges,
  hasUnseenCompletion,
  resolveSidebarRowAccessibility,
  type SidebarDropVerb,
  resolveSidebarRowStatus,
  sidebarRowNeedsDecision,
  resolveThreadLastVisitedAt,
  shouldRecedeSidebarThread,
  resolveWorkingStartedAt,
  useRetainedValue,
  withoutRemovedCheckout,
  useSidebarRowSubscriptionLease,
  setFileDragActive,
} from "../Sidebar.logic";
import { resolveLocalCheckoutBranchMismatch } from "../BranchToolbar.logic";
import {
  ThreadPullRequestBadgeControl,
  ThreadPullRequestsMiniList,
  ThreadWorktreeIndicator,
  prStatusIndicator,
  resolveThreadPullRequestBadge,
  resolveThreadPullRequestBadgePresentation,
  terminalStatusFromRunningIds,
  type TerminalStatusIndicator,
  useLinkedThreadPullRequest,
  ThreadSearchPullRequestNumber,
} from "../ThreadStatusIndicators";
import { pickSnoozePreset, resolveSnoozePresets, type SnoozePreset } from "../Sidebar.snooze";
import { useThreadShell, useWorkingChildAgentCount } from "../../state/entities";
import { useThreadWait } from "./useThreadWait";
import { useClientSettings } from "../../hooks/useSettings";
import {
  checkoutDiffAtom,
  NO_CHECKOUT_DIFF_ATOM,
} from "@weave/client-runtime/state/sidebar-row-items";
import { ProjectFavicon } from "../ProjectFavicon";
import { ThreadSearchMatchExcerpt } from "../ThreadSearchMatch";
import { makeWorkspaceFileDropHandlers } from "../chat/workspaceFileDrop";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { getTriggerDisplayModelName } from "../chat/providerIconUtils";
import { shouldShowInstanceBadge, type ProviderInstanceEntry } from "../../providerInstances";
import { useThreadRunningTerminalIds } from "../../state/terminalSessions";
import { InlineButton } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { Menu, MenuItem, MenuItemDetail, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "../ui/tooltip";
import { SidebarAutomationMarker } from "./SidebarAutomationMarker";
import { useThreadInitiatives } from "./useThreadInitiatives";
import { SidebarNeedLine } from "./SidebarArcs";
import { sidebarNeedKinds, sidebarThreadNeed } from "./sidebarArcs.logic";
import {
  activeThreadBorder,
  draftPenClassName,
  draftSurfaceClassName,
  ROW_HOVER_DELAY_MS,
  SIDEBAR_ARC_LINE,
  type SidebarFolderDepth,
  sidebarFolderEdge,
  SIDEBAR_SORTABLE_DRAG_DISABLED,
} from "./sidebarRowStyles";
import { SidebarArcChoice } from "./SidebarArcChoice";
import { ArcRing } from "./SidebarHeadingMarks";
import { SidebarCutOffSign, SidebarNeedSigns } from "./SidebarNeedSigns";
import { RowFilterSymbol } from "./RowFilterSymbol";
import { RowSymbol } from "./RowSymbol";
import { OTHER_COMPUTERS, THIS_COMPUTER } from "@weave/client-runtime/state/sidebar-filters";
import { rowPillButtonClass, SidebarRowPill } from "./SidebarRowPill";
import type { ThreadArc } from "@weave/client-runtime/state/thread-standings";
import { useThreadIntentPrefetch } from "./useThreadIntentPrefetch";
import { useThreadHasUnsentDraft } from "../../composerDraftStore";
import type { SidebarFields } from "./sidebarFields";
import { useHeldRowLine } from "./sidebarRowHold";

// The fields thread rows show. Provider status pushes refresh `checkedAt`,
// status and auth on every provider; leaving those out keeps each
// environment's map, and every memoized row, stable across them.
export type SidebarProviderEntry = Pick<
  ProviderInstanceEntry,
  | "instanceId"
  | "driverKind"
  | "enabled"
  | "displayName"
  | "accentColor"
  | "acpRegistryAgentId"
  | "acpRegistryIconUrl"
  | "models"
>;
function compactSidebarTimeLabel(label: string): string {
  if (label === "just now") return "now";
  return label.endsWith(" ago") ? label.slice(0, -4) : label;
}

// Subscribes to the minute tick itself, so only the label re-renders each
// minute. The minute is passed as the clock so it is the formatter's input.
function RelativeTimeLabel(props: { timestamp: string | null }) {
  const nowMinute = useNowMinute();
  return props.timestamp === null
    ? null
    : compactSidebarTimeLabel(formatRelativeTimeLabel(props.timestamp, minuteTickMs(nowMinute)));
}

function JumpHintBadge(props: { label: string }) {
  return (
    <Kbd aria-hidden data-jump-hint>
      {props.label}
    </Kbd>
  );
}

function terminalProcessLabel(count: number): string {
  return `${count} terminal ${count === 1 ? "process" : "processes"} running`;
}

function SidebarProviderStack(props: {
  stack: ReturnType<typeof resolveThreadProviderStack>;
  providerEntryByInstanceId: ReadonlyMap<string, SidebarProviderEntry>;
}) {
  const { stack } = props;
  const currentInstanceId = stack[stack.length - 1]!;
  const currentEntry = props.providerEntryByInstanceId.get(currentInstanceId) ?? null;
  if (currentEntry === null) return null;
  const showInstanceBadge = shouldShowInstanceBadge(
    currentEntry,
    props.providerEntryByInstanceId.values(),
  );
  const current = (
    <ProviderInstanceIcon
      driverKind={currentEntry.driverKind}
      displayName={currentEntry.displayName}
      accentColor={currentEntry.accentColor}
      acpRegistryAgentId={currentEntry.acpRegistryAgentId}
      acpRegistryIconUrl={currentEntry.acpRegistryIconUrl}
      showBadge={showInstanceBadge}
      size="compact"
      iconClassName="opacity-60"
    />
  );
  if (stack.length === 1) {
    return <span className="inline-flex shrink-0 items-center">{current}</span>;
  }
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5">
      {stack.slice(0, -1).map((instanceId) => {
        const entry = props.providerEntryByInstanceId.get(instanceId);
        if (entry === undefined) return null;
        return (
          <ProviderInstanceIcon
            key={instanceId}
            driverKind={entry.driverKind}
            displayName={entry.displayName}
            acpRegistryAgentId={entry.acpRegistryAgentId}
            acpRegistryIconUrl={entry.acpRegistryIconUrl}
            iconClassName="size-3 opacity-35 grayscale"
          />
        );
      })}
      <span className="relative z-10 inline-flex items-center">{current}</span>
    </span>
  );
}

function SidebarThreadTooltip({
  thread,
  project,
  projectDisplayName,
  environmentLabel,
  environmentMachine,
  providerEntry,
  providerEntryByInstanceId,
  showInstanceBadge,
  modelInstanceId,
  modelLabel,
  branchMismatch,
  terminalStatus,
  terminalProcessCount,
  waitDetail,
  arcs,
  timestampFormat,
}: {
  thread: SidebarThreadSummary;
  project: EnvironmentProject | null;
  projectDisplayName: string | null;
  environmentLabel: string | null;
  environmentMachine: EnvironmentMachineKind;
  providerEntry: SidebarProviderEntry | null;
  providerEntryByInstanceId: ReadonlyMap<string, SidebarProviderEntry>;
  showInstanceBadge: boolean;
  modelInstanceId: string;
  modelLabel: string;
  branchMismatch: {
    threadBranch: string;
    currentBranch: string;
  } | null;
  terminalStatus: TerminalStatusIndicator | null;
  terminalProcessCount: number;
  /** What a waiting thread waits on. */
  waitDetail?: string | null;
  arcs?: readonly ThreadArc[] | undefined;
  timestampFormat: TimestampFormat;
}) {
  const scratchFolder = scratchThreadFolder(project, thread.worktreePath);
  const projectLabel = scratchFolder ?? projectDisplayName;
  const driverKind = providerEntry?.driverKind ?? null;
  const previousProviderNames = thread.providerInstanceHistory
    .filter((instanceId) => instanceId !== modelInstanceId)
    .map((instanceId) => providerEntryByInstanceId.get(instanceId)?.displayName ?? instanceId);
  const supportsMultiplePullRequests = useSupportsMultiplePullRequests(thread.environmentId);
  return (
    // Clear of the buttons that reach past the row.
    <ThreadHoverCardPopup side="right" align="start" sideOffset={32}>
      <ThreadHoverCard
        title={thread.title}
        wrapTitle
        footer={
          supportsMultiplePullRequests && thread.pullRequests.length > 0 ? (
            <div className="border-t border-border/60 pt-2 pl-0.5 text-xs text-muted-foreground">
              <ThreadPullRequestsMiniList pullRequests={thread.pullRequests} />
            </div>
          ) : null
        }
      >
        {projectLabel ? (
          <div className="flex min-w-0 items-center gap-2">
            {project ? <ProjectFavicon project={project} className="size-3 shrink-0" /> : null}
            <div className="min-w-0 wrap-anywhere text-foreground/75">{projectLabel}</div>
          </div>
        ) : null}
        {arcs?.map((arc) => (
          <div key={arc.id} className="flex min-w-0 items-center gap-2">
            <ArcRing goals={arc.goals} lastKnown={isLastKnown(arc)} className="size-3" />
            <div className="min-w-0 wrap-anywhere text-foreground/75">{arc.name}</div>
          </div>
        ))}
        <div>
          Created{" "}
          <time dateTime={thread.createdAt}>
            {formatFullTimestamp(thread.createdAt, timestampFormat)}
          </time>
        </div>
        <div>
          Last edited{" "}
          <time dateTime={thread.updatedAt}>
            {formatFullTimestamp(thread.updatedAt, timestampFormat)}
          </time>
        </div>
        {thread.tags?.length ? <ThreadLabelChips labels={thread.tags} /> : null}
        {environmentLabel ? (
          <div className="flex min-w-0 items-center gap-2">
            <EnvironmentMachineIcon
              kind={environmentMachine}
              className="size-3 shrink-0 stroke-muted-foreground"
            />
            <div className="min-w-0 wrap-anywhere text-foreground/75">{environmentLabel}</div>
          </div>
        ) : null}
        {thread.branch ? (
          <div className="flex min-w-0 items-center gap-2">
            <GitBranchIcon className="size-3 shrink-0 stroke-muted-foreground" />
            <span className="min-w-0 wrap-anywhere">{thread.branch}</span>
          </div>
        ) : null}
        {branchMismatch ? (
          <div className="flex min-w-0 items-start gap-2 text-warning">
            <CircleAlertIcon aria-hidden className="mt-0.5 size-3 shrink-0 stroke-current" />
            <div className="min-w-0 flex-1 wrap-break-word">
              You're currently checked out on another branch.
            </div>
          </div>
        ) : null}
        {driverKind ? (
          <div className="flex min-w-0 items-center gap-2">
            <ProviderInstanceIcon
              driverKind={driverKind}
              displayName={
                providerEntry?.displayName ?? thread.runtime?.providerName ?? modelInstanceId
              }
              accentColor={providerEntry?.accentColor}
              acpRegistryAgentId={providerEntry?.acpRegistryAgentId}
              acpRegistryIconUrl={providerEntry?.acpRegistryIconUrl}
              showBadge={showInstanceBadge && providerEntry?.accentColor !== undefined}
              badgeContent="none"
              badgeClassName="h-2 min-w-2 px-0"
              iconClassName="size-3 shrink-0 grayscale opacity-60"
            />
            <div className="min-w-0 wrap-anywhere text-foreground/75">
              {showInstanceBadge && providerEntry
                ? `${modelLabel} · ${providerEntry.displayName}`
                : modelLabel}
            </div>
          </div>
        ) : null}
        {previousProviderNames.length > 0 ? (
          <div className="flex min-w-0 items-center gap-2">
            <ArrowRightLeftIcon className="size-3 shrink-0 stroke-muted-foreground" />
            <div className="min-w-0 wrap-anywhere text-foreground/75">
              Handed off from {previousProviderNames.join(", ")}
            </div>
          </div>
        ) : null}
        {terminalStatus ? (
          <div className="flex min-w-0 items-center gap-2">
            <TerminalIcon
              aria-hidden
              className={cn("size-3 shrink-0", terminalStatus.colorClass)}
            />
            <div className="min-w-0 wrap-anywhere text-foreground/75">
              {terminalProcessLabel(terminalProcessCount)}
            </div>
          </div>
        ) : null}
        {waitDetail ? (
          <div className="flex min-w-0 items-center gap-2">
            <CircleDotDashedIcon aria-hidden className="size-3 shrink-0 stroke-muted-foreground" />
            <div className="min-w-0 wrap-anywhere text-foreground/75">{waitDetail}</div>
          </div>
        ) : null}
        {thread.runtime?.lastError ? (
          <div
            className={cn(
              "flex min-w-0 items-center gap-2",
              thread.runtime.lastErrorClass === "usage_limit" ? "text-warning" : "text-error",
            )}
          >
            <CircleAlertIcon className="size-3 shrink-0 stroke-current" />
            <div className="min-w-0 wrap-anywhere">
              {thread.runtime.lastErrorClass === "usage_limit"
                ? "Usage limit reached"
                : "Error occurred"}
            </div>
          </div>
        ) : null}
      </ThreadHoverCard>
    </ThreadHoverCardPopup>
  );
}

function SnoozeMenuButton(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSnooze: (preset: Pick<SnoozePreset, "snoozedUntil">) => void;
  timestampFormat: TimestampFormat;
  environmentId: EnvironmentId;
}) {
  const { open, onOpenChange, onSnooze, timestampFormat, environmentId } = props;
  const presets = open
    ? // oxlint-disable-next-line react/purity -- Presets are resolved only while the menu is open, so each opening reads a fresh time.
      resolveSnoozePresets(new Date(), timestampFormat, environmentId)
    : [];
  return (
    <Menu open={open} onOpenChange={onOpenChange}>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <button
                  type="button"
                  aria-label="Snooze thread"
                  onClick={(event) => event.stopPropagation()}
                  onDoubleClick={(event) => event.stopPropagation()}
                  className={rowPillButtonClass(false)}
                />
              }
            />
          }
        >
          <ClockIcon className="size-3" />
        </TooltipTrigger>
        <TooltipPopup>Snooze thread</TooltipPopup>
      </Tooltip>
      <MenuPopup side="bottom" align="end">
        {presets.map((preset) => (
          <MenuItem
            key={preset.id}
            onClick={(event) => {
              event.stopPropagation();
              const picked = pickSnoozePreset(presets, preset.id, timestampFormat, environmentId);
              if (picked) onSnooze(picked);
            }}
          >
            {preset.label}
            <MenuItemDetail>{preset.whenLabel}</MenuItemDetail>
          </MenuItem>
        ))}
        {presets.length > 0 ? <MenuSeparator /> : null}
        <MenuItem
          onClick={async (event) => {
            event.stopPropagation();
            const choice = await requestCustomSnooze();
            if (choice) onSnooze(choice);
          }}
        >
          Custom…
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

type SortableThreadRowBag = Pick<ReturnType<typeof useSortable>, "listeners" | "setNodeRef">;

// useSortable memoizes on its `disabled` object, so a fresh one per render
// re-renders every row and marker on each sidebar update.
const SIDEBAR_SORTABLE_DRAG_ENABLED = { draggable: false } as const;

// Takes the row's props rather than a render function: a closure from the
// sidebar body is new on every sidebar render, which rebuilt the bag and
// re-rendered every memoized row with it.
export function SortableThreadRow(
  props: Omit<SidebarThreadRowProps, "sortable" | "dropVerb"> & {
    sortableId: string;
    sortableDisabled: boolean;
    /** The held row reads its Pin or Settle badge from it. */
    shelfDropStore: SidebarGroupDropStore;
  },
) {
  const { sortableId, sortableDisabled, shelfDropStore, ...rowProps } = props;
  const canOperateThread = useEnvironmentScope(
    rowProps.thread.environmentId,
    AuthOrchestrationOperateScope,
  );
  const { listeners, setNodeRef, isDragging } = useSortable({
    id: sortableId,
    data: {
      threadKey: scopedThreadKey(scopeThreadRef(rowProps.thread.environmentId, rowProps.thread.id)),
      membershipGroupId: rowProps.membershipGroupId,
      title: rowProps.thread.title,
    },
    disabled:
      sortableDisabled || !canOperateThread
        ? SIDEBAR_SORTABLE_DRAG_DISABLED
        : SIDEBAR_SORTABLE_DRAG_ENABLED,
    animateLayoutChanges: animateSidebarLayoutChanges,
  });
  // dnd-kit memoizes each field but not the bag, so the memoized row would
  // rerender on every shell update without this.
  const bag = { listeners, setNodeRef };
  // The sidebar arranges rows from quiet shells, which hold still while a
  // thread streams; reading the live shell here re-renders only this row.
  const liveThread = useThreadShell(
    scopeThreadRef(rowProps.thread.environmentId, rowProps.thread.id),
  );
  // A runtime on the arranged copy but not the run-less live shell is the list's launch overlay.
  const thread =
    liveThread === null
      ? rowProps.thread
      : rowProps.thread.runtime !== null
        ? asLaunchingThread(liveThread)
        : liveThread;
  const shelfVerb = useSyncExternalStore(shelfDropStore.subscribe, () =>
    isDragging ? (shelfDropStore.shelf()?.verb ?? null) : null,
  );
  return <SidebarThreadRow {...rowProps} dropVerb={shelfVerb} thread={thread} sortable={bag} />;
}
export type SidebarSweepAction = "settle" | "unsettle" | "unsnooze";
const dropVerbBadge: Record<SidebarDropVerb, ReactNode> = {
  pin: (
    <>
      <PinIcon aria-hidden className="size-3" />
      Pin
    </>
  ),
  unpin: (
    <>
      <PinOffIcon aria-hidden className="size-3" />
      Unpin
    </>
  ),
  settle: (
    <>
      <CircleCheckIcon aria-hidden className="size-3" />
      Settle
    </>
  ),
  unsettle: (
    <>
      <Undo2Icon aria-hidden className="size-3" />
      Un-settle
    </>
  ),
  wake: (
    <>
      <AlarmClockOffIcon aria-hidden className="size-3" />
      Wake
    </>
  ),
};

type SidebarThreadRowProps = {
  thread: SidebarThreadSummary;
  /** How many open folders it is in. */
  folderDepth: SidebarFolderDepth;
  /** Set where the list groups by label: the one this row is listed under, null for none. */
  labelHeading?: string | null | undefined;
  /** What the row shows. */
  fields: SidebarFields;
  /** One short line, with the details beside the title instead of under it. */
  compact: boolean;
  /** The arc the row sits under, so it can name and reach its others. */
  homeArcId?: string | undefined;
  onChooseArc?: ((threadKey: string, arcId: string) => void) | undefined;
  canBeMainArc: (threadKey: string, arcId: string) => boolean;
  onGoToArc?: ((arcId: string) => void) | undefined;
  /** No heading names the thread's arc, so the row does. */
  namesArc?: boolean | undefined;
  /** The project differs from the rows around it. */
  marksProject?: boolean | undefined;
  /** The list has threads on this computer and on another. */
  showsLocality?: boolean | undefined;
  navigationParent?: string | undefined;
  membershipGroupId?: string | undefined;
  familyDepth?: number | undefined;
  variantAction: SidebarSweepAction;
  settlementSupported: boolean;
  snoozeSupported: boolean;
  pinningSupported: boolean;
  isPinned: boolean;
  sortable?: SortableThreadRowBag | undefined;
  dropVerb: SidebarDropVerb | null;
  sweepAction: SidebarSweepAction | null;
  snoozeWakeLabelText: string | null;
  wokeAt: string | null;
  isActive: boolean;
  activeOutlineColor?: "green" | "yellow" | undefined;
  // Set on the active row only; scrolls it into view when a reveal is owed.
  revealRef?: ((row: HTMLElement, threadKey: string) => (() => void) | undefined) | undefined;
  // Unlike isActive, never true for the ancestor standing in for an open
  // subagent: drafts and PR clicks care about which composer is on screen.
  isRouteThread: boolean;
  // Read at click time; a prop would re-render every row on entering or leaving a thread route.
  readOpensPullRequestsInRightPanel: () => boolean;
  jumpLabel: string | null;
  /** The row's jump number, shown at all times when the user turns thread numbers on. */
  positionLabel: string | null;
  onThisComputer: boolean | null;
  environmentLabel: string | null;
  environmentMachine: EnvironmentMachineKind;
  /** What tells its server from this app's own of the same name; empty while no name is shared. */
  environmentDistinction: string;
  /** How long its server has not answered, once that is hours; null otherwise. */
  environmentSilentFor: string | null;
  scratchMachineLabel: string | null;
  /** The thread's environment has agent questions on. */
  waitingCardsEnabled: boolean;
  project: EnvironmentProject | null;
  projectDisplayName: string | null;
  /** What the project filter knows its project by; null where it does not offer it. */
  projectFilterId: string | null;
  providerEntryByInstanceId: ReadonlyMap<string, SidebarProviderEntry>;
  timestampFormat: TimestampFormat;
  onThreadClick: (event: ReactMouseEvent, threadRef: ScopedThreadRef) => void;
  onThreadActivate: (threadRef: ScopedThreadRef) => void;
  onStartRename: (threadRef: ScopedThreadRef, title: string) => void;
  onRenameTitleChange: (title: string) => void;
  onCommitRename: (threadRef: ScopedThreadRef, title: string) => void;
  onCancelRename: () => void;
  isRenaming: boolean;
  renamingTitle: string;
  onContextMenu: (
    threadRef: ScopedThreadRef,
    position: { x: number; y: number },
    membershipGroupId?: string,
  ) => void;
  onSettle: (threadRef: ScopedThreadRef) => void;
  onActionSweepStart: (
    threadRef: ScopedThreadRef,
    action: SidebarSweepAction,
    event: PointerEvent,
  ) => void;
  onUnsettle: (threadRef: ScopedThreadRef) => void;
  onSnooze: (threadRef: ScopedThreadRef, preset: Pick<SnoozePreset, "snoozedUntil">) => void;
  onUnsnooze: (threadRef: ScopedThreadRef) => void;
  onUnpin: (threadRef: ScopedThreadRef) => void;
  onAcknowledgeWoke: (threadRef: ScopedThreadRef, visitedAt: string) => void;
  onFileDropThreads?: ((threadRef: ScopedThreadRef, files: File[]) => void) | undefined;
};

// Mounted only while renaming, so each rename starts uncommitted.
function ThreadRenameInput(props: {
  title: string;
  onTitleChange: (title: string) => void;
  onCommit: () => void;
  onCancel: () => void;
}) {
  // Enter and Escape blur the input as it unmounts; that blur must not commit again.
  const settledRef = useRef(false);
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      settledRef.current = true;
      props.onCommit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      settledRef.current = true;
      props.onCancel();
    }
  };
  return (
    <input
      autoFocus
      value={props.title}
      dir="auto"
      aria-label="Thread title"
      onChange={(event) => props.onTitleChange(event.target.value)}
      onFocus={(event) => event.currentTarget.select()}
      onKeyDown={handleKeyDown}
      onBlur={() => {
        if (!settledRef.current) props.onCommit();
      }}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      className="-mx-1 min-w-0 flex-1 rounded-sm bg-card px-1 text-sm font-medium text-card-foreground outline-none ring-1 ring-inset ring-input focus:ring-foreground"
    />
  );
}

// Glyph, a short title, the pull request icon and the time, with their gaps and padding.
const ROW_MIN_WIDTH = 156;
/** Takes only the room the project and the symbols leave. A shrinking text would cut the project too. */
const LEFTOVER_ROOM = "min-w-0 max-w-max grow basis-0";

const SidebarThreadRow = memo(function SidebarThreadRow(props: SidebarThreadRowProps) {
  const {
    isRenaming,
    onCancelRename,
    onCommitRename,
    onContextMenu,
    onAcknowledgeWoke,
    onFileDropThreads,
    onRenameTitleChange,
    onSettle,
    onActionSweepStart,
    onSnooze,
    onStartRename,
    onThreadActivate,
    onThreadClick,
    onUnsettle,
    onUnsnooze,
    onUnpin,
    readOpensPullRequestsInRightPanel,
    renamingTitle,
    thread,
    variantAction,
    fields,
    compact,
  } = props;
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  const threadKey = scopedThreadKey(threadRef);
  const intentPrefetch = useThreadIntentPrefetch(threadRef);
  const canOperateThread = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  const { leaseLiveStatus, rowRef: leaseRowRef } = useSidebarRowSubscriptionLease(props.isActive);
  const { revealRef } = props;
  const rowRef = (row: HTMLElement | null) => {
    const stopReveal = row === null ? undefined : revealRef?.(row, threadKey);
    const releaseLease = leaseRowRef(row);
    if (!stopReveal) return releaseLease;
    return () => {
      stopReveal();
      releaseLease?.();
    };
  };
  const isRegeneratingTitle = thread.titleRegeneration != null;
  const localLastVisitedAt = useUiStateStore((state) => state.threadLastVisitedAtById[threadKey]);
  const lastVisitedAt = resolveThreadLastVisitedAt(thread.lastVisitedAt, localLastVisitedAt);
  const isSelected = useThreadSelectionStore((state) => state.selectedThreadKeys.has(threadKey));
  const openPrLink = useOpenPrLink();
  const runningTerminalIds = useThreadRunningTerminalIds({
    environmentId: thread.environmentId,
    threadId: thread.id,
  });
  const terminalStatus = terminalStatusFromRunningIds(runningTerminalIds);
  const terminalProcessCount = runningTerminalIds.length;
  const hasUnsentDraft = useThreadHasUnsentDraft(threadRef) && !props.isRouteThread;
  const initiatives = useThreadInitiatives(thread);
  const workingAgentCount = useWorkingChildAgentCount(fields.agents ? threadRef : null);
  const handleDiscardDraftClick = (event: ReactMouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    discardComposerDraft(threadRef);
  };

  const gitCwd = thread.worktreePath ?? props.project?.workspaceRoot ?? null;
  const linkedPullRequestStatus = useLinkedThreadPullRequest(
    thread.environmentId,
    thread.linkedPullRequest,
    leaseLiveStatus,
    thread.pullRequests,
    thread.branchPullRequest,
  );
  const branchTarget =
    leaseLiveStatus && (thread.branch != null || thread.worktreePath !== null) && gitCwd !== null
      ? { environmentId: thread.environmentId, cwd: gitCwd }
      : null;
  const gitStatus = useEnvironmentQuery(
    branchTarget === null
      ? null
      : vcsEnvironment.branch({
          environmentId: branchTarget.environmentId,
          input: { cwd: branchTarget.cwd },
        }),
  );
  useAtomMount(vcsBranchRevalidation(branchTarget));
  const visibleGitStatus = useRetainedValue(
    JSON.stringify([thread.environmentId, gitCwd]),
    gitStatus.data,
  );
  const checkoutThread = withoutRemovedCheckout(thread, visibleGitStatus);
  // Only a thread with its own worktree owns its checkout's changes; others share one.
  const diff = useAtomValue(
    fields.changes && leaseLiveStatus && checkoutThread.worktreePath !== null
      ? checkoutDiffAtom(
          vcsEnvironment.status({
            environmentId: thread.environmentId,
            input: { cwd: checkoutThread.worktreePath, includeRemote: false },
          }),
        )
      : NO_CHECKOUT_DIFF_ATOM,
  );
  const pr = linkedPullRequestStatus?.pr ?? null;
  const supportsMultiplePullRequests = useSupportsMultiplePullRequests(thread.environmentId);
  const currentLinkedPr = supportsMultiplePullRequests
    ? resolveThreadCurrentPullRequestLink(thread.pullRequests)
    : null;

  const isUnread = hasUnseenCompletion({ ...thread, lastVisitedAt });
  const activity = useThreadActivity(thread);
  const status = withThreadActivity(
    resolveSidebarRowStatus({ ...thread, lastVisitedAt }),
    activity,
  );
  const wait = useThreadWait(thread);
  const waitDetail = status === "waiting" ? (wait?.detail ?? null) : null;
  const lastVisitedDate = lastVisitedAt === undefined ? null : parseTimestampDate(lastVisitedAt);
  const wokeAtDate = props.wokeAt === null ? null : parseTimestampDate(props.wokeAt);
  const isWoke =
    wokeAtDate !== null &&
    (lastVisitedDate === null || lastVisitedDate < wokeAtDate) &&
    thread.settledOverride !== "settled";
  const waitingCounts = props.waitingCardsEnabled ? thread.waitingCounts : undefined;
  const live = useLiveShellEnvironments().has(thread.environmentId);
  // What a computer out of reach last asked may be answered by now.
  const needsDecision =
    live &&
    sidebarRowNeedsDecision({
      status,
      isWoke,
      openQuestionCount: waitingCounts?.question ?? 0,
    });
  const shouldRecede =
    !needsDecision &&
    shouldRecedeSidebarThread({
      status,
      isUnread,
      isWoke,
      isActive: props.isActive,
      isSelected,
    });
  const lastNeed = sidebarThreadNeed(
    { ...thread, lastVisitedAt },
    status,
    props.waitingCardsEnabled,
  );
  const need = live ? lastNeed : null;
  const needKinds =
    need === null
      ? []
      : sidebarNeedKinds({ ...thread, lastVisitedAt }, status, props.waitingCardsEnabled);
  // An agent can ask and work on; what it asks takes the ring's place, but nothing else stops.
  const asksWhileRunning =
    status === "input" &&
    thread.runtime?.status === "running" &&
    thread.source.pendingRuntimeRequest?.blocking === false;
  const isBusy = status === "preparing" || status === "working" || asksWhileRunning;
  const goals = useOpenGoals(thread);
  const mark = threadWorkStatus({
    needsYou: lastNeed !== null,
    activity: isBusy ? "working" : activity,
    // Its waiting chip says what the user owes, so a finished turn reads nothing more.
    finished: status === "ready" && !needsDecision && isUnread,
    goals,
    live,
  });
  const halted =
    mark === "blocked" || mark === "paused"
      ? (goals.find((goal) => goal.status === mark && !isLastKnown(goal)) ??
        goals.find((goal) => goal.status === mark) ??
        null)
      : null;
  const haltReason = halted && (goalReason(halted)?.reason ?? null);
  const showsWoke =
    isWoke && status === "ready" && need === null && (mark === null || mark === "new reply");
  const cutOff =
    status === "ready" && mark === null && hasUnseenRestartCut({ ...thread, lastVisitedAt });
  const statusLabel =
    mark === "open"
      ? "State unknown"
      : status === "preparing"
        ? "Setting up"
        : status === "working"
          ? thread.goal?.status === "active"
            ? "Goal"
            : "Working"
          : status === "waiting"
            ? (wait?.label ?? "Waiting")
            : status === "approval"
              ? "Approval"
              : status === "input"
                ? "Input"
                : status === "limited"
                  ? "Limited"
                  : status === "failed"
                    ? "Failed"
                    : showsWoke
                      ? "Woke"
                      : mark === "new reply"
                        ? WORK_STATUS[mark].word
                        : cutOff
                          ? CUT_OFF_TEXT
                          : null;
  const showsMark =
    mark !== null &&
    mark !== "new reply" &&
    (variantAction !== "unsnooze" || mark === "needs you" || mark === "blocked");
  // Shows beside every other mark, or a question left open would hide each reply after it.
  const endedUnread = isUnread && thread.latestRun?.status !== "failed";
  const hasNewReply =
    live &&
    (endedUnread || thread.unreadEarlierReply !== undefined) &&
    variantAction !== "unsnooze";
  const newReplyLine =
    (hasNewReply && (endedUnread ? thread.unreadReplyLine : thread.unreadEarlierReply)) || null;
  const replyText = useHeldRowLine(variantAction !== "unsettle" ? newReplyLine : null);
  const replyLine = fields.reply && need === null && !haltReason ? replyText : null;
  const markText =
    mark === null
      ? undefined
      : halted
        ? [WORK_STATUS[mark].word, haltReason].filter(Boolean).join(": ") +
          (isLastKnown(halted) ? " (last known)" : "")
        : need
          ? `${WORK_STATUS[mark].word}: ${need.text}`
          : mark === "open"
            ? "State unknown, its computer is offline"
            : (waitDetail ?? statusLabel ?? undefined);

  const branchMismatch = resolveLocalCheckoutBranchMismatch({
    effectiveEnvMode: thread.worktreePath === null ? "local" : "worktree",
    activeWorktreePath: thread.worktreePath,
    activeThreadBranch: thread.branch,
    currentGitBranch: visibleGitStatus?.refName ?? null,
  });
  const prStatus = prStatusIndicator(pr, linkedPullRequestStatus?.sourceControlProvider);

  const modelInstanceId = thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId;
  const providerEntry = props.providerEntryByInstanceId.get(modelInstanceId) ?? null;
  const showInstanceBadge =
    providerEntry !== null &&
    shouldShowInstanceBadge(providerEntry, props.providerEntryByInstanceId.values());
  const selectedModel = providerEntry?.models.find(
    (model) => model.slug === thread.modelSelection.model,
  );
  const modelLabel = selectedModel
    ? getTriggerDisplayModelName(selectedModel, providerEntry?.driverKind)
    : thread.modelSelection.model;

  const localityLabel = sidebarComputerLocalityLabel(props.onThisComputer, props.environmentLabel);
  const scratchFolder = scratchThreadFolder(props.project, thread.worktreePath);
  const projectDisplayName =
    scratchFolder === null ? props.projectDisplayName : fileBasename(scratchFolder);
  const showsScratchMachine = !checkoutThread.branch && props.scratchMachineLabel !== null;

  const detailsTooltip = (
    <SidebarThreadTooltip
      thread={checkoutThread}
      project={props.project}
      projectDisplayName={props.projectDisplayName}
      environmentLabel={props.environmentLabel}
      environmentMachine={props.environmentMachine}
      providerEntry={providerEntry}
      providerEntryByInstanceId={props.providerEntryByInstanceId}
      showInstanceBadge={showInstanceBadge}
      modelInstanceId={modelInstanceId}
      modelLabel={modelLabel}
      branchMismatch={branchMismatch}
      terminalStatus={terminalStatus}
      waitDetail={waitDetail}
      arcs={initiatives}
      terminalProcessCount={terminalProcessCount}
      timestampFormat={props.timestampFormat}
    />
  );

  const handleClick = (event: ReactMouseEvent) => {
    onThreadClick(event, threadRef);
  };
  const handleAcknowledgeWokeClick = (event: ReactMouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (props.wokeAt === null) return;
    onAcknowledgeWoke(threadRef, props.wokeAt);
  };
  const handleContextMenu = (event: ReactMouseEvent) => {
    event.preventDefault();
    onContextMenu(threadRef, { x: event.clientX, y: event.clientY }, props.membershipGroupId);
  };
  const handleKeyDown = (event: ReactKeyboardEvent) => {
    if (event.target !== event.currentTarget) return;
    if (
      event.key === "F2" &&
      !isRenaming &&
      readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)
    ) {
      event.preventDefault();
      onStartRename(threadRef, thread.title);
      return;
    }
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    onThreadActivate(threadRef);
  };
  const handleDoubleClick = (event: ReactMouseEvent) => {
    if (
      !readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope) ||
      isRenaming ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    if ((event.target as HTMLElement).closest("button, a, input")) return;
    event.preventDefault();
    onStartRename(threadRef, thread.title);
  };
  const [isFileDragOver, setIsFileDragOver] = useState(false);
  const fileDropHandlers = onFileDropThreads
    ? makeWorkspaceFileDropHandlers({
        setDragActive: (active) => setFileDragActive(setIsFileDragOver, active),
        addFiles: (files) => {
          onFileDropThreads(threadRef, files);
        },
        addFolders: () => {},
      })
    : null;
  const handleSettleClick = (event: ReactMouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    onSettle(threadRef);
  };
  const handleActionPointerDown = (event: ReactPointerEvent) => {
    if (!event.isPrimary || event.button !== 0) return;
    event.stopPropagation();
    onActionSweepStart(threadRef, variantAction, event.nativeEvent);
  };
  const handleUnsettleClick = (event: ReactMouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    onUnsettle(threadRef);
  };
  const handleUnsnoozeClick = (event: ReactMouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    onUnsnooze(threadRef);
  };
  const handleUnpinClick = (event: ReactMouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    onUnpin(threadRef);
  };
  const handleSnoozePreset = (preset: Pick<SnoozePreset, "snoozedUntil">) => {
    onSnooze(threadRef, preset);
  };
  const [arcMenuOpen, setArcMenuOpen] = useState(false);
  const [snoozeMenuOpenRaw, setSnoozeMenuOpen] = useState(false);
  // The React Compiler caches render results on their inputs, so a clock read
  // here would stay frozen until `thread` changes and a queued-turn gate would
  // never reopen. The gate's clock is state, reset with the thread.
  const [snoozeGateClock, setSnoozeGateClock] = useState(() => ({
    thread,
    now: new Date().toISOString(),
  }));
  if (snoozeGateClock.thread !== thread) {
    // oxlint-disable-next-line react/purity -- Reseeds the snooze gate clock only in the render-phase adjustment that runs when the thread changes.
    setSnoozeGateClock({ thread, now: new Date().toISOString() });
  }
  const snoozeGateNow = snoozeGateClock.now;
  const snoozeGateExpiryMs = hasQueuedTurnStart(thread, { now: snoozeGateNow })
    ? Date.parse(thread.latestUserMessageAt ?? "") + QUEUED_TURN_START_GRACE_MS
    : Number.NaN;
  // A gate still closed past its expiry is held by runtime status, not time,
  // so no clock tick can open it.
  const snoozeGateOpensAt =
    Number.isFinite(snoozeGateExpiryMs) && snoozeGateExpiryMs > Date.parse(snoozeGateNow)
      ? snoozeGateExpiryMs + 50
      : null;
  const snoozeGateOpened = useDeadlinePassed(snoozeGateOpensAt);
  if (snoozeGateOpened && snoozeGateOpensAt !== null) {
    setSnoozeGateClock({ thread, now: new Date(snoozeGateOpensAt).toISOString() });
  }
  const showSnoozeButton =
    variantAction === "settle" &&
    canOperateThread &&
    props.snoozeSupported &&
    canSnooze(thread, { now: snoozeGateNow });
  // Closing here, not just masking, keeps the menu from reopening when the button returns.
  if (snoozeMenuOpenRaw && !showSnoozeButton) setSnoozeMenuOpen(false);
  const snoozeMenuOpen = snoozeMenuOpenRaw && showSnoozeButton;
  const jumpHintLabel = snoozeMenuOpen ? null : props.jumpLabel;
  const handlePrClick = (event: ReactMouseEvent<HTMLElement>, targetUrl?: string) => {
    const url = targetUrl ?? pr?.url ?? currentLinkedPr?.url;
    if (!url) return;
    const showInRightPanel = targetUrl !== undefined || readOpensPullRequestsInRightPanel();
    const openedInRightPanel = openPrLink(event, url, showInRightPanel ? threadRef : undefined);
    if (openedInRightPanel && showInRightPanel && !props.isRouteThread) {
      onThreadActivate(threadRef);
    }
  };

  const rowHasSelectedFill = props.isActive || isSelected || props.sweepAction !== null;
  const rowSurfaceClassName = cn(
    "group/sidebar-row relative w-full cursor-pointer overflow-hidden rounded-md text-left outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
    props.isActive
      ? "bg-sidebar-row-active text-sidebar-foreground"
      : isSelected || props.sweepAction !== null
        ? "bg-sidebar-row-selected text-sidebar-foreground"
        : hasUnsentDraft
          ? cn(draftSurfaceClassName, "text-sidebar-foreground")
          : shouldRecede
            ? "text-sidebar-muted-foreground/75 hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
            : "text-sidebar-foreground hover:bg-sidebar-row-hover",
    shouldRecede &&
      (status === "preparing" || status === "working") &&
      "opacity-70 transition-opacity hover:opacity-100 focus-within:opacity-100 motion-reduce:transition-none",
    rowHasSelectedFill && "ring-1 ring-inset ring-sidebar-border/70",
    activeThreadBorder(props.activeOutlineColor),
    isFileDragOver && "ring-1 ring-inset ring-primary/70",
    isFileDragOver && !props.isActive && !isSelected && "bg-sidebar-row-hover",
  );
  const sortable = props.sortable;
  // SortableThreadRow writes the drag position to the node; React never sets it.
  const sortableRootProps = sortable ? { ref: sortable.setNodeRef, ...sortable.listeners } : {};
  // A group drag keeps its row in place, so the row shows the shelf it would drop on too.
  const showsDropVerb = props.dropVerb !== null;
  const destinationVerb = showsDropVerb
    ? props.dropVerb
    : props.sweepAction === "unsnooze"
      ? "wake"
      : props.sweepAction;
  const dragDestination =
    destinationVerb !== null ? (
      <span
        role="status"
        className="pointer-events-none ml-auto inline-flex h-5 shrink-0 items-center gap-1 rounded-sm border border-primary/40 bg-primary/10 px-1.5 text-2xs font-medium text-primary"
      >
        {dropVerbBadge[destinationVerb]}
      </span>
    ) : null;

  const accessibility = resolveSidebarRowAccessibility({
    title: thread.title,
    statusLabel:
      [
        (halted ? markText : waitDetail) ?? statusLabel,
        hasNewReply && statusLabel !== WORK_STATUS["new reply"].word
          ? WORK_STATUS["new reply"].word
          : null,
      ]
        .filter(Boolean)
        .join(", ") || null,
    projectDisplayName: props.projectDisplayName,
    isActive: props.isActive,
    localityLabel,
    labels: thread.tags,
  });

  const prBadgeShape = supportsMultiplePullRequests
    ? resolveThreadPullRequestBadge(thread.pullRequests)
    : null;
  const handlePrListClick = () => {
    useRightPanelStore.getState().open(threadRef, "pull-requests");
    if (!props.isRouteThread) onThreadActivate(threadRef);
  };
  const prPresentation =
    prBadgeShape?.kind === "stack" || pr || currentLinkedPr
      ? resolveThreadPullRequestBadgePresentation({
          badge: prBadgeShape,
          number: pr?.number ?? currentLinkedPr?.number,
          url: pr?.url ?? currentLinkedPr?.url,
          status: prStatus,
        })
      : null;
  const prBadge =
    prBadgeShape?.kind === "stack" || pr || currentLinkedPr ? (
      <ThreadPullRequestBadgeControl
        presentation={
          prPresentation && fields.extraSmall
            ? {
                ...prPresentation,
                toneClassName: cn(prPresentation.toneClassName, "text-2xs"),
              }
            : prPresentation
        }
        render={<InlineButton />}
        badge={prBadgeShape}
        pullRequests={thread.pullRequests}
        number={pr?.number ?? currentLinkedPr?.number}
        url={pr?.url ?? currentLinkedPr?.url}
        status={prStatus}
        onOpenList={handlePrListClick}
        onOpenPullRequest={handlePrClick}
      />
    ) : null;
  const terminalStatusIcon = (
    <ThreadTerminalStatusButton
      threadRef={threadRef}
      terminalIds={runningTerminalIds}
      onThreadActivate={onThreadActivate}
    />
  );
  const draftIndicator = hasUnsentDraft ? (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label="Discard draft"
            data-testid={`sidebar-draft-indicator-${thread.id}`}
            onClick={handleDiscardDraftClick}
            className="group/draft inline-flex shrink-0 cursor-pointer items-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          />
        }
      >
        <SquarePenIcon
          aria-hidden
          className={cn(
            draftPenClassName,
            "group-hover/draft:hidden group-focus-visible/draft:hidden",
          )}
        />
        <XIcon
          aria-hidden
          className="hidden size-3 text-muted-foreground group-hover/draft:block group-focus-visible/draft:block"
        />
      </TooltipTrigger>
      <TooltipPopup side="top">Unsent draft. Click to discard it</TooltipPopup>
    </Tooltip>
  ) : null;
  const automationMarker = thread.automationTaskId ? (
    <SidebarAutomationMarker
      environmentId={thread.environmentId}
      taskId={thread.automationTaskId}
    />
  ) : null;
  const showPin = props.isPinned;
  const pinIndicator = showPin ? (
    props.pinningSupported && canOperateThread ? (
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label="Unpin thread"
              onClick={handleUnpinClick}
              className="group/unpin inline-flex cursor-pointer items-center rounded-sm text-muted-foreground/65 outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            />
          }
        >
          <PinIcon
            aria-hidden
            className="size-3 shrink-0 group-hover/unpin:hidden group-focus-visible/unpin:hidden"
          />
          <PinOffIcon
            aria-hidden
            className="hidden size-3 shrink-0 group-hover/unpin:block group-focus-visible/unpin:block"
          />
        </TooltipTrigger>
        <TooltipPopup>Unpin thread</TooltipPopup>
      </Tooltip>
    ) : (
      <PinIcon
        aria-label="Pinned"
        role="img"
        className="size-3 shrink-0 text-muted-foreground/65"
      />
    )
  ) : null;

  const branchItem = checkoutThread.branch ? (
    <span className="flex min-w-0 flex-1 items-center gap-1.5">
      <ThreadWorktreeIndicator thread={checkoutThread} />
      <span className="min-w-0 flex-1 truncate">{checkoutThread.branch}</span>
    </span>
  ) : showsScratchMachine ? (
    <span className="flex min-w-0 flex-1 items-center gap-1.5">
      <EnvironmentMachineIcon
        aria-hidden
        kind={props.environmentMachine}
        className="size-3 shrink-0"
      />
      <span className="min-w-0 flex-1 truncate">{props.scratchMachineLabel}</span>
    </span>
  ) : null;
  const wakeLabel = variantAction === "unsnooze" ? props.snoozeWakeLabelText : null;
  const activityTimestamp =
    variantAction === "unsettle"
      ? resolveSettledThreadTimestamp(thread)
      : resolveThreadActivityTimestamp(thread);
  const action =
    variantAction === "unsnooze"
      ? {
          supported: props.snoozeSupported,
          label: "Wake thread now",
          Icon: AlarmClockOffIcon,
          click: handleUnsnoozeClick,
        }
      : variantAction === "unsettle"
        ? {
            supported: props.settlementSupported,
            label: "Un-settle thread",
            Icon: Undo2Icon,
            click: handleUnsettleClick,
          }
        : {
            supported: props.settlementSupported,
            label: "Settle thread",
            Icon: CheckIcon,
            click: handleSettleClick,
          };
  const actions =
    !showsDropVerb &&
    !isRenaming &&
    props.sweepAction === null &&
    (action.supported || showSnoozeButton) ? (
      <SidebarRowPill held={snoozeMenuOpen}>
        {action.supported ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={action.label}
                  onClick={action.click}
                  onPointerDown={handleActionPointerDown}
                  className={rowPillButtonClass(true)}
                />
              }
            >
              <action.Icon className="size-3.5" />
            </TooltipTrigger>
            <TooltipPopup>{action.label}</TooltipPopup>
          </Tooltip>
        ) : null}
        {showSnoozeButton ? (
          <SnoozeMenuButton
            open={snoozeMenuOpen}
            onOpenChange={setSnoozeMenuOpen}
            onSnooze={handleSnoozePreset}
            timestampFormat={props.timestampFormat}
            environmentId={thread.environmentId}
          />
        ) : null}
      </SidebarRowPill>
    ) : null;

  const underArc = props.homeArcId !== undefined;
  const smallGlyph = underArc || compact || fields.extraSmall;
  // What stands beside or under a title is never larger than it.
  const detailText = fields.extraSmall ? "text-2xs" : "text-xs";
  // The lines under the title start where the title does, past the icon and its gap.
  const textIndent = "ps-6";
  // Busy threads are what the user looks for, so only threads at rest step back.
  const quiet =
    props.environmentSilentFor !== null ||
    (need === null && mark !== "blocked" && shouldRecede && !isBusy);
  const arcs = initiatives ?? [];
  // The heading already says the label a row is listed under.
  const otherLabels = (thread.tags ?? []).filter((label) => label !== props.labelHeading);
  // A list grouped by label always shows the others, so a row says why it is under one of them.
  const shownLabels = fields.labels || props.labelHeading !== undefined ? otherLabels : [];
  const arcChoice = (shows: "name" | "ring" | "count") =>
    props.homeArcId !== undefined &&
    props.onChooseArc &&
    props.onGoToArc &&
    arcs.some(({ id, status }) => id !== props.homeArcId && status !== "dropped") ? (
      <SidebarArcChoice
        arcs={arcs}
        homeId={props.homeArcId}
        threadTitle={thread.title}
        shows={shows}
        onOpenChange={setArcMenuOpen}
        canBeMain={(arcId) => props.canBeMainArc(threadKey, arcId)}
        onChoose={(arcId) => props.onChooseArc?.(threadKey, arcId)}
        onGoTo={props.onGoToArc}
      />
    ) : null;
  const namedArc = props.namesArc ? arcs[0] : undefined;
  const otherArcNames = arcs.slice(1).map(({ name }) => name);
  const namedArcText =
    `Arc: ${namedArc?.name}` +
    (otherArcNames.length > 0 ? `, also in ${otherArcNames.join(", ")}` : "");
  const arcNames =
    !fields.arc || compact ? null : namedArc ? (
      <RowFilterSymbol
        kind="arc"
        value={namedArc.id}
        name={namedArcText}
        className="min-w-0 shrink gap-1"
      >
        <ArcRing goals={namedArc.goals} lastKnown={isLastKnown(namedArc)} className="size-3" />
        <span className="truncate">{namedArc.name}</span>
        {arcs.length > 1 ? <span className="shrink-0">+{arcs.length - 1}</span> : null}
      </RowFilterSymbol>
    ) : (
      arcChoice("name")
    );
  const arcRing =
    !fields.arc || !compact ? null : namedArc ? (
      <RowFilterSymbol
        kind="arc"
        value={namedArc.id}
        name={namedArcText}
        className="gap-0.5 text-2xs text-sidebar-muted-foreground"
      >
        <ArcRing goals={namedArc.goals} lastKnown={isLastKnown(namedArc)} className="size-3" />
        {arcs.length > 1 ? <span>+{arcs.length - 1}</span> : null}
      </RowFilterSymbol>
    ) : (
      arcChoice("ring")
    );
  // Its place stays free while it hides, so it covers and moves nothing.
  const arcCount =
    arcNames === null && arcRing === null && arcChoice("count") ? (
      <span className="opacity-0 focus-within:opacity-100 has-[[data-popup-open]]:opacity-100 group-any-hover/sidebar-row:opacity-100">
        {arcChoice("count")}
      </span>
    ) : null;
  const lineLabels = compact ? [] : shownLabels;
  const thirdLine = useHeldRowLine(
    lineLabels.length > 0 || arcNames !== null ? lineLabels.join("\n") : null,
  );
  const thirdLineLabels = thirdLine ? thirdLine.split("\n") : [];
  // Outside a project, the folder is the only thing that says where a thread works. The one that all
  // new threads share says nothing.
  const showsProject =
    scratchFolder !== null ||
    (props.project !== null &&
      props.project.isScratch !== true &&
      (fields.project || props.marksProject));
  const showsArrow =
    fields.locality && props.showsLocality === true && props.onThisComputer !== null;
  // First in its line and as wide in every row, so the arrows stand under each other.
  const computerMark =
    fields.machine || showsArrow ? (
      <span className="flex shrink-0 gap-0.5">
        {fields.machine ? (
          <RowFilterSymbol
            kind="computer"
            value={thread.environmentId}
            name={`Computer: ${props.environmentLabel ?? "unknown"}`}
            className={showsArrow ? "-me-0.25 pe-0.25" : undefined}
          >
            <ComputerSymbol
              machine={props.environmentMachine}
              onThisComputer={props.onThisComputer}
            />
          </RowFilterSymbol>
        ) : null}
        {showsArrow && props.onThisComputer !== null ? (
          // It filters by every other computer, so it names none of them.
          <RowFilterSymbol
            kind="computer"
            value={props.onThisComputer ? THIS_COMPUTER : OTHER_COMPUTERS}
            name={sidebarComputerLocalityLabel(props.onThisComputer)}
            className={fields.machine ? "-ms-0.25 ps-0.25" : undefined}
          >
            <ComputerArrow onThisComputer={props.onThisComputer} />
          </RowFilterSymbol>
        ) : null}
      </span>
    ) : null;
  const projectMark = (named: boolean) => {
    if (!showsProject || !props.project) return null;
    const name = `Project: ${props.projectDisplayName ?? props.project.title}`;
    const mark = (
      <>
        <ProjectFavicon project={props.project} className="size-3.5 shrink-0" />
        {named ? (
          <span className="truncate @max-[11rem]/thread-list:hidden">{projectDisplayName}</span>
        ) : null}
      </>
    );
    return props.projectFilterId === null ? (
      <RowSymbol
        name={name}
        className={named ? "min-w-3.5 shrink gap-1 overflow-hidden" : undefined}
      >
        {mark}
      </RowSymbol>
    ) : (
      <RowFilterSymbol
        kind="project"
        value={props.projectFilterId}
        name={name}
        className={named ? "min-w-5 shrink gap-1 overflow-hidden" : undefined}
      >
        {mark}
      </RowFilterSymbol>
    );
  };
  const icons = (
    <>
      {arcRing}
      {arcCount}
      {compact && shownLabels.length > 0 ? <ThreadLabelMarks labels={shownLabels} /> : null}
      {fields.provider && providerEntry ? (
        <RowFilterSymbol
          kind="provider"
          value={providerEntry.driverKind}
          name={`Provider: ${providerEntry.displayName} · ${modelLabel}`}
        >
          <SidebarProviderStack
            stack={resolveThreadProviderStack(thread)}
            providerEntryByInstanceId={props.providerEntryByInstanceId}
          />
        </RowFilterSymbol>
      ) : null}
      {fields.automation ? automationMarker : null}
      {fields.terminal && runningTerminalIds.length > 0 ? terminalStatusIcon : null}
      {fields.pullRequests ? prBadge : null}
      {workingAgentCount > 0 ? <SidebarWorkingAgents count={workingAgentCount} /> : null}
      {diff === null ? null : (
        <Tooltip>
          <TooltipTrigger render={<span className="shrink-0 font-mono" />}>
            <span className="text-diff-addition-foreground">
              +{formatDiffCount(diff.insertions)}
            </span>{" "}
            <span className="text-diff-deletion-foreground">
              −{formatDiffCount(diff.deletions)}
            </span>
          </TooltipTrigger>
          <TooltipPopup side="top">
            {diff.insertions} lines added, {diff.deletions} removed
          </TooltipPopup>
        </Tooltip>
      )}
    </>
  );
  // The default branch says nothing about a thread, so the row names only one of its own.
  const ownBranch =
    !fields.branch || /^(main|master)$/.test(checkoutThread.branch ?? "") ? null : compact &&
      branchItem ? (
      <span className="flex max-w-1/3 min-w-0 shrink">{branchItem}</span>
    ) : (
      branchItem
    );
  const inlineDetails = (
    <span className={cn("flex h-5 min-w-0 shrink-0 items-center gap-1.5 empty:hidden", detailText)}>
      {ownBranch}
      {projectMark(false)}
      {icons}
    </span>
  );
  const silence =
    props.environmentSilentFor !== null && !(compact && props.environmentDistinction)
      ? `No answer for ${props.environmentSilentFor}`
      : null;
  const timeText =
    wakeLabel !== null ? (
      <span className="inline-flex items-center gap-1 text-info-foreground group-data-row-pill/sidebar-row:opacity-0">
        {/* The clock tells a wake time from an age at a glance. */}
        <AlarmClockIcon aria-hidden className="size-3" />
        {wakeLabel}
      </span>
    ) : silence !== null || fields.time ? (
      <span
        className={cn(
          "min-w-5.5 text-end @max-[11rem]/thread-list:hidden",
          // The pill covers a time whole, but only the end of longer words.
          silence === null && "group-data-row-pill/sidebar-row:opacity-0",
          isBusy ? workStatusTextClass("working") : "text-sidebar-muted-foreground",
        )}
      >
        {silence ?? (
          <RelativeTimeLabel
            timestamp={
              isBusy ? (resolveWorkingStartedAt(thread) ?? activityTimestamp) : activityTimestamp
            }
          />
        )}
      </span>
    ) : null;
  const timeSlot = (
    <span
      className={cn(
        "flex h-5 shrink-0 items-center justify-end tabular-nums",
        detailText,
        // With no time to cover, what stands at the end makes room for the pill only while it shows.
        timeText === null
          ? "-ms-1.5 group-data-row-pill/sidebar-row:w-7"
          : "@max-[11rem]/thread-list:group-data-row-pill/sidebar-row:w-7",
      )}
    >
      {timeText}
      {actions}
    </span>
  );
  const markSign =
    showsMark && need !== null ? (
      <SidebarNeedSigns
        kinds={needKinds}
        detail={need.text}
        asked={
          threadRequest(thread)?.kind === "input" ? (threadRequest(thread)?.text ?? null) : null
        }
        error={thread.runtime?.lastError ?? null}
        threadRef={threadRef}
        waiting={thread.waiting ?? []}
      />
    ) : showsMark ? (
      <WorkStatusMark
        status={mark}
        text={markText}
        lastKnown={halted !== null && isLastKnown(halted)}
      />
    ) : showsWoke ? (
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label="Dismiss Woke notification"
              onClick={handleAcknowledgeWokeClick}
              className="inline-flex shrink-0 cursor-pointer items-center rounded-sm text-info-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            />
          }
        >
          <span role="status" className="sr-only">
            Woke
          </span>
          <AlarmClockIcon aria-hidden className="size-3.5" />
        </TooltipTrigger>
        <TooltipPopup side="top">Back from snooze. Click to clear this mark</TooltipPopup>
      </Tooltip>
    ) : cutOff ? (
      <SidebarCutOffSign />
    ) : null;
  const secondLine = (
    <>
      {compact ? null : computerMark}
      {compact ? null : projectMark(true)}
      {props.environmentDistinction ? (
        <>
          <span className={cn(LEFTOVER_ROOM, "truncate")}>{props.environmentDistinction}</span>
          {/* This line is there anyway, so the title keeps its room. */}
          {compact && props.environmentSilentFor !== null ? (
            <span className="shrink-0">No answer for {props.environmentSilentFor}</span>
          ) : null}
        </>
      ) : null}
      {compact ? null : (
        <>
          {ownBranch ? (
            <span
              className={cn(
                LEFTOVER_ROOM,
                "flex overflow-hidden",
                showsProject && "@max-[14rem]/thread-list:hidden",
              )}
            >
              {ownBranch}
            </span>
          ) : null}
          <span className="ms-auto flex shrink-0 items-center gap-1.5">
            {icons}
            {timeSlot}
          </span>
        </>
      )}
    </>
  );
  // One cap for every row, so a narrow sidebar flattens deep forks evenly instead of leaving any
  // row too narrow for its title and markers.
  const familyIndent = `min(${Math.min(props.familyDepth ?? 0, 4) * 12}px, max(0px, 100% - ${ROW_MIN_WIDTH}px))`;
  return (
    <li
      data-thread-item={threadKey}
      data-thread-group={props.membershipGroupId}
      data-sidebar-needs={need ? JSON.stringify([threadKey]) : undefined}
      {...sortableRootProps}
      // Padding, so the folder edges beside a fork stay in line.
      style={{ paddingInlineStart: underArc ? undefined : familyIndent }}
      {...(fileDropHandlers ?? {})}
      className={cn(
        "relative list-none",
        sidebarFolderEdge(props.folderDepth),
        underArc && SIDEBAR_ARC_LINE,
      )}
    >
      {/* A group of its own, or the card of one row would open the next one's at once. */}
      <TooltipProvider delay={ROW_HOVER_DELAY_MS} closeDelay={0}>
        <Tooltip disabled={isRenaming || snoozeMenuOpen || arcMenuOpen}>
          <TooltipTrigger
            render={
              <div
                ref={rowRef}
                role="button"
                tabIndex={0}
                data-sidebar-row={threadKey}
                data-sidebar-parent={props.navigationParent}
                aria-label={accessibility.label}
                aria-description={need?.text ?? newReplyLine ?? scratchFolder ?? undefined}
                aria-current={accessibility.current}
                data-testid="sidebar-row-quiet"
                aria-busy={isRegeneratingTitle || undefined}
                className={cn(
                  rowSurfaceClassName,
                  "scroll-my-12 pe-2 opacity-100",
                  underArc ? "ps-3" : "ps-2",
                  compact
                    ? fields.extraSmall
                      ? "py-px"
                      : "py-0.5"
                    : fields.extraSmall
                      ? "py-1"
                      : "py-1.5",
                )}
                onClick={handleClick}
                {...intentPrefetch}
                onDoubleClick={handleDoubleClick}
                onKeyDown={handleKeyDown}
                onContextMenu={handleContextMenu}
              />
            }
          >
            {/* Once one symbol has said its name, the next in this row does so at once. */}
            <TooltipProvider delay={ROW_HOVER_DELAY_MS} closeDelay={0}>
              <EnvironmentAccentEdge
                environmentId={thread.environmentId}
                selected={rowHasSelectedFill}
              />
              <div
                className={cn(
                  "flex min-w-0 gap-1.5",
                  fields.extraSmall ? "min-h-4.5" : "min-h-5",
                  fields.wrap
                    ? "items-start"
                    : fields.extraSmall
                      ? "h-4.5 items-center"
                      : "h-5 items-center",
                )}
              >
                <ThreadGlyph
                  threadId={thread.id}
                  seed={thread.glyphSeed}
                  working={isBusy}
                  className={cn(
                    smallGlyph ? "mx-px size-4" : "size-4.5",
                    quiet && "opacity-75",
                    fields.wrap && "mt-0.5",
                  )}
                />
                {compact ? computerMark : null}
                {props.positionLabel !== null ? (
                  <span
                    aria-hidden
                    data-thread-position
                    className={cn(
                      "shrink-0 tabular-nums text-sidebar-muted-foreground",
                      detailText,
                    )}
                  >
                    {props.positionLabel}
                  </span>
                ) : null}
                {draftIndicator}
                {isRegeneratingTitle ? (
                  <span role="status" className="sr-only">
                    Regenerating title
                  </span>
                ) : null}
                {isRenaming ? (
                  <ThreadRenameInput
                    title={renamingTitle}
                    onTitleChange={onRenameTitleChange}
                    onCommit={() => onCommitRename(threadRef, renamingTitle)}
                    onCancel={onCancelRename}
                  />
                ) : (
                  <span
                    dir={textDirection(thread.title)}
                    className={cn(
                      "min-w-0 flex-1",
                      fields.extraSmall
                        ? "text-2xs leading-4.5"
                        : fields.small
                          ? "text-xs leading-5"
                          : "text-sm leading-5",
                      fields.wrap ? "line-clamp-3 wrap-break-word" : "truncate",
                      quiet && !props.isActive
                        ? "text-sidebar-muted-foreground group-hover/sidebar-row:text-sidebar-foreground"
                        : "font-medium text-sidebar-foreground",
                      isRegeneratingTitle && "opacity-55",
                    )}
                  >
                    {thread.title}
                  </span>
                )}
                {showsDropVerb || props.sweepAction !== null ? (
                  dragDestination
                ) : jumpHintLabel ? (
                  <JumpHintBadge label={jumpHintLabel} />
                ) : null}
                {pinIndicator}
                {compact ? inlineDetails : null}
                {markSign}
                {hasNewReply ? (
                  <RowSymbol
                    name={WORK_STATUS["new reply"].word}
                    {...(newReplyLine !== null && { detail: newReplyLine })}
                  >
                    <WorkStatusMark status="new reply" decorative />
                  </RowSymbol>
                ) : null}
                {compact ? timeSlot : null}
              </div>
              <div
                className={cn(
                  // Everything stands at the start, and the names give way before a symbol does.
                  "flex h-5 min-w-0 items-center whitespace-nowrap gap-1.5 overflow-hidden text-sidebar-muted-foreground empty:hidden",
                  detailText,
                  fields.extraSmall ? "-my-1" : "-my-0.5",
                  // As tall as the lines are apart, so none reaches into the line below.
                  fields.extraSmall ? "**:data-row-filter:h-4" : "**:data-row-filter:h-4.5",
                  textIndent,
                )}
              >
                {secondLine}
              </div>
              {thirdLine === null ? null : (
                <div
                  className={cn(
                    "flex h-5 min-w-0 items-center gap-1.5 whitespace-nowrap text-2xs text-sidebar-muted-foreground",
                    fields.extraSmall ? "**:data-row-filter:h-4" : "**:data-row-filter:h-4.5",
                    thirdLineLabels.length === 0 && "-my-0.5",
                    textIndent,
                  )}
                >
                  {/* A narrow list has room for one of the two; the details card still names the arc. */}
                  {arcNames ? (
                    <span
                      className={cn(
                        "flex min-w-0",
                        thirdLineLabels.length > 0 &&
                          "max-w-1/2 shrink-0 @max-[14rem]/thread-list:hidden",
                      )}
                    >
                      {arcNames}
                    </span>
                  ) : null}
                  {thirdLineLabels.length > 0 ? <ThreadLabelLine labels={thirdLineLabels} /> : null}
                </div>
              )}
              {need && fields.need ? (
                // The signs count what waits, so the line does not.
                <SidebarNeedLine need={{ ...need, more: 0 }} className={textIndent} />
              ) : null}
              {replyLine ? (
                <span
                  dir={textDirection(replyLine)}
                  className={cn(
                    "flex min-w-0 leading-4 text-sidebar-muted-foreground",
                    detailText,
                    textIndent,
                  )}
                >
                  <span className="min-w-0 truncate">{replyLine}</span>
                </span>
              ) : null}
              {haltReason && fields.need ? (
                <span
                  className={cn(
                    "flex leading-4 text-sidebar-muted-foreground",
                    detailText,
                    textIndent,
                  )}
                >
                  <span className="min-w-0 truncate">{haltReason}</span>
                </span>
              ) : null}
            </TooltipProvider>
          </TooltipTrigger>
          {detailsTooltip}
        </Tooltip>
      </TooltipProvider>
    </li>
  );
});

function SidebarWorkingAgents(props: { count: number }) {
  const label = `${props.count} ${props.count === 1 ? "agent" : "agents"} working`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            role="img"
            aria-label={label}
            className="inline-flex shrink-0 items-center gap-0.5 text-muted-foreground tabular-nums"
          />
        }
      >
        <BotIcon aria-hidden className="size-3.5" />
        {props.count}
      </TooltipTrigger>
      <TooltipPopup side="top">{label}</TooltipPopup>
    </Tooltip>
  );
}

// Attached only to the highlighted result, so React calls it each time the
// highlight lands on a different row: a new query, late rows replacing the first
// result, or arrow keys moving past the scrolled edge.
const scrollHighlightedResultIntoView = (node: HTMLLIElement | null) => {
  node?.scrollIntoView({ block: "nearest" });
};

export const SidebarSearchResultRow = memo(function SidebarSearchResultRow(props: {
  isSettled: boolean;
  showProjectIcon?: boolean;
  thread: SidebarThreadSummary;
  project: EnvironmentProject | null;
  projectDisplayName: string | null;
  environmentLabel: string | null;
  onThisComputer: boolean | null;
  environmentMachine: EnvironmentMachineKind;
  providerEntryByInstanceId: ReadonlyMap<string, SidebarProviderEntry>;
  isHighlighted: boolean;
  isRouteActive: boolean;
  activeOutlineColor?: "green" | "yellow" | undefined;
  resultId: string;
  searchMatch: EnvironmentThreadSearchMatch | null;
  searchQuery: string;
  /** The query `searchMatch` was found for, which lags `searchQuery` while a search runs. */
  searchMatchQuery?: string;
  onHighlight: () => void;
  onSelect: (event: ReactMouseEvent) => void;
  onFileDropThreads: (threadRef: ScopedThreadRef, files: File[]) => void;
}) {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const thread =
    useThreadShell(scopeThreadRef(props.thread.environmentId, props.thread.id)) ?? props.thread;
  const localityLabel = sidebarComputerLocalityLabel(props.onThisComputer, props.environmentLabel);
  const accessibility = resolveSidebarRowAccessibility({
    title: thread.title,
    statusLabel: null,
    projectDisplayName: props.projectDisplayName,
    isActive: props.isRouteActive,
    localityLabel,
    labels: thread.tags,
  });
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  // Results only drag out as chat context; the row keeps its own listbox attributes.
  const { listeners: dragListeners, setNodeRef: setDragNodeRef } = useDraggable({
    id: scopedThreadKey(threadRef),
  });
  const { leaseLiveStatus, rowRef: leaseRowRef } = useSidebarRowSubscriptionLease(
    props.isHighlighted || props.isRouteActive,
  );
  const rowRef = (row: HTMLElement | null) => {
    setDragNodeRef(row);
    return leaseRowRef(row);
  };
  const gitCwd = thread.worktreePath ?? props.project?.workspaceRoot ?? null;
  const branchTarget =
    leaseLiveStatus && (thread.branch != null || thread.worktreePath !== null) && gitCwd !== null
      ? { environmentId: thread.environmentId, cwd: gitCwd }
      : null;
  const gitStatus = useEnvironmentQuery(
    branchTarget === null
      ? null
      : vcsEnvironment.branch({
          environmentId: branchTarget.environmentId,
          input: { cwd: branchTarget.cwd },
        }),
  );
  useAtomMount(vcsBranchRevalidation(branchTarget));
  const visibleGitStatus = useRetainedValue(
    JSON.stringify([thread.environmentId, gitCwd]),
    gitStatus.data,
  );
  const checkoutThread = withoutRemovedCheckout(thread, visibleGitStatus);
  const branchMismatch = resolveLocalCheckoutBranchMismatch({
    effectiveEnvMode: thread.worktreePath === null ? "local" : "worktree",
    activeWorktreePath: thread.worktreePath,
    activeThreadBranch: thread.branch,
    currentGitBranch: visibleGitStatus?.refName ?? null,
  });
  const modelInstanceId = thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId;
  const providerEntry = props.providerEntryByInstanceId.get(modelInstanceId) ?? null;
  const showInstanceBadge =
    providerEntry !== null &&
    shouldShowInstanceBadge(providerEntry, props.providerEntryByInstanceId.values());
  const selectedModel = providerEntry?.models.find(
    (model) => model.slug === thread.modelSelection.model,
  );
  const modelLabel = selectedModel
    ? getTriggerDisplayModelName(selectedModel, providerEntry?.driverKind)
    : thread.modelSelection.model;
  const runningTerminalIds = useThreadRunningTerminalIds({
    environmentId: thread.environmentId,
    threadId: thread.id,
  });
  const terminalStatus = terminalStatusFromRunningIds(runningTerminalIds);
  const [isFileDragOver, setIsFileDragOver] = useState(false);
  const onFileDropThreads = props.onFileDropThreads;
  const fileDropHandlers = makeWorkspaceFileDropHandlers({
    setDragActive: (active) => setFileDragActive(setIsFileDragOver, active),
    addFiles: (files) => {
      onFileDropThreads(threadRef, files);
    },
    addFolders: () => {},
  });
  return (
    <li
      ref={props.isHighlighted ? scrollHighlightedResultIntoView : undefined}
      role="presentation"
      className="list-none"
      {...fileDropHandlers}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              ref={rowRef}
              id={props.resultId}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={props.isHighlighted}
              aria-current={accessibility.current}
              aria-describedby={`${props.resultId}-pr`}
              aria-label={accessibility.label}
              {...dragListeners}
              onMouseMove={props.onHighlight}
              // Focus stays in the search box, as for Enter. A focused result would lose focus as
              // the results close, and its recovery scrolls the list away from the opened thread.
              // dnd-kit ignores a prevented press, so the drag listener runs first.
              onPointerDown={(event) => {
                dragListeners?.onPointerDown?.(event);
                event.preventDefault();
              }}
              onClick={props.onSelect}
              className={cn(
                "group/sidebar-row group/v2-row relative flex min-h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1 text-left text-sm outline-none",
                props.isHighlighted || props.isRouteActive
                  ? "bg-sidebar-row-active text-sidebar-foreground"
                  : "text-sidebar-muted-foreground/75 hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                activeThreadBorder(props.activeOutlineColor),
                isFileDragOver && "ring-1 ring-inset ring-primary/70",
                isFileDragOver && !props.isRouteActive && "bg-sidebar-row-hover",
              )}
            />
          }
        >
          <EnvironmentAccentEdge
            environmentId={thread.environmentId}
            selected={props.isHighlighted || props.isRouteActive}
          />
          {props.showProjectIcon !== false && props.project && !props.project.isScratch ? (
            <ProjectFavicon project={props.project} className="size-4 shrink-0" />
          ) : null}
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex min-w-0 items-center gap-2.5">
              <span
                className={cn(
                  "min-w-0 flex-1 truncate",
                  props.isSettled
                    ? "font-normal text-secondary-label/70 group-hover/sidebar-row:text-foreground"
                    : "font-medium text-foreground",
                  (props.isHighlighted || props.isRouteActive) && "text-foreground",
                  thread.titleRegeneration != null && "opacity-55",
                )}
              >
                {thread.title}
              </span>
              <span id={`${props.resultId}-pr`} className="contents">
                <ThreadSearchPullRequestNumber
                  thread={thread}
                  query={props.searchQuery}
                  enabled={leaseLiveStatus}
                  settled={props.isSettled}
                />
              </span>
              <SidebarComputerLocalityIcon
                onThisComputer={props.onThisComputer}
                label={localityLabel}
              />
              <span className="w-8 shrink-0 text-right text-xs text-muted-foreground/55 tabular-nums">
                <RelativeTimeLabel timestamp={resolveThreadActivityTimestamp(thread)} />
              </span>
            </span>
            {props.searchMatch ? (
              <ThreadSearchMatchExcerpt
                match={{
                  source: props.searchMatch.source,
                  snippet: props.searchMatch.snippet,
                  query: props.searchMatchQuery ?? props.searchQuery,
                }}
              />
            ) : null}
            {thread.tags?.length ? <ThreadLabelChips labels={thread.tags} /> : null}
          </span>
        </TooltipTrigger>
        <SidebarThreadTooltip
          thread={checkoutThread}
          project={props.project}
          projectDisplayName={props.projectDisplayName}
          environmentLabel={props.environmentLabel}
          environmentMachine={props.environmentMachine}
          providerEntry={providerEntry}
          providerEntryByInstanceId={props.providerEntryByInstanceId}
          showInstanceBadge={showInstanceBadge}
          modelInstanceId={modelInstanceId}
          modelLabel={modelLabel}
          branchMismatch={branchMismatch}
          terminalStatus={terminalStatus}
          terminalProcessCount={runningTerminalIds.length}
          timestampFormat={timestampFormat}
        />
      </Tooltip>
    </li>
  );
});
