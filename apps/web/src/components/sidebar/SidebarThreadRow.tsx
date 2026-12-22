import { EnvironmentAccentEdge } from "../EnvironmentAccent";
import { ThreadLabelDot, threadLabelStyle } from "./threadLabelAccent";
import { Badge } from "../ui/badge";
import { scratchThreadFolder } from "@weave/client-runtime/state/projects";
import { fileBasename } from "@weave/shared/path";
import { ThreadGlyph } from "../ThreadGlyph";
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
import { CSS } from "@dnd-kit/utilities";
import {
  canSnooze,
  hasQueuedTurnStart,
  QUEUED_TURN_START_GRACE_MS,
} from "@weave/client-runtime/state/thread-settled";
import { formatDiffCount } from "@weave/client-runtime/diff-count";
import {
  resolveSettledThreadTimestamp,
  resolveThreadActivityTimestamp,
} from "@weave/client-runtime/state/thread-sort";
import { type EnvironmentThreadSearchMatch } from "@weave/client-runtime/state/thread-search";
import {
  formatWorkingDurationLabel,
  resolveThreadProviderStack,
} from "@weave/client-runtime/state/models";
import { scopeThreadRef, scopedThreadKey } from "@weave/client-runtime/environment";
import { minuteTickMs, toServerClock } from "@weave/client-runtime/clock";
import {
  threadWaitingAttention,
  waitingAttentionParts,
} from "@weave/client-runtime/waiting-attention";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type EnvironmentMachineKind,
  type ScopedThreadRef,
} from "@weave/contracts";

import { isIndefiniteThreadSnooze } from "@weave/contracts";
import type { TimestampFormat } from "@weave/contracts/settings";
import {
  AlarmClockIcon,
  AlarmClockOffIcon,
  ArrowRightLeftIcon,
  BotIcon,
  CheckIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotDashedIcon,
  ClockIcon,
  GitBranchIcon,
  MessageCircleQuestionIcon,
  PinIcon,
  PinOffIcon,
  ShieldQuestionIcon,
  SquarePenIcon,
  TerminalIcon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import {
  memo,
  useLayoutEffect,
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
import { useNowSecond } from "../../hooks/useNowSecond";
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
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import {
  SidebarComputerLocalityIcon,
  sidebarComputerLocalityLabel,
} from "./SidebarComputerLocalityIcon";
import {
  animateSidebarLayoutChanges,
  hasUnseenCompletion,
  isThreadGlyphWorking,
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
import { ThreadWaitingCountChip } from "../waiting/ThreadWaitingCountChip";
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
import { resolveSidebarRowLayout } from "./sidebarRowItems";
import {
  checkoutDiffAtom,
  NO_CHECKOUT_DIFF_ATOM,
  type ThreadRowItemId as SidebarRowItemId,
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
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SidebarAutomationMarker } from "./SidebarAutomationMarker";
import { ThreadInitiativeChips, useThreadInitiatives } from "./ThreadInitiativeChips";
import { SidebarArcTrail, SidebarNeedLine, type SidebarTrail } from "./SidebarArcs";
import { sidebarThreadNeed } from "./sidebarArcs.logic";
import {
  activeThreadBorder,
  draftPenClassName,
  draftSurfaceClassName,
  SIDEBAR_NEED_CLASS_NAME,
  SIDEBAR_SORTABLE_DRAG_DISABLED,
} from "./sidebarRowStyles";
import { SidebarArcChoice } from "./SidebarArcChoice";
import { useThreadIntentPrefetch } from "./useThreadIntentPrefetch";
import { useThreadHasUnsentDraft } from "../../composerDraftStore";
import {
  SIDEBAR_FIELDS,
  type SidebarFieldId,
  type SidebarFields,
} from "../../hooks/useSidebarList";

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

const JUMP_HINT_SLOT_CLASS_NAME =
  "[&>:not([data-jump-hint])]:invisible [&>:not([data-jump-hint])]:absolute";

function WorkingDuration(props: { environmentId: EnvironmentId; startedAt: string | null }) {
  const startedMs = props.startedAt !== null ? Date.parse(props.startedAt) : Number.NaN;
  if (Number.isNaN(startedMs)) return null;
  return <WorkingDurationLabel environmentId={props.environmentId} startedMs={startedMs} />;
}

// Self-ticking so only this span re-renders each second, not the whole row;
// the shared tick lands every working row's update in the same frame.
function WorkingDurationLabel(props: { environmentId: EnvironmentId; startedMs: number }) {
  const nowMs = useNowSecond();
  return (
    <span className="tabular-nums">
      {formatWorkingDurationLabel(toServerClock(props.environmentId, nowMs) - props.startedMs)}
    </span>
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

function ThreadLabelChips({
  labels,
  children,
}: {
  readonly labels: readonly string[];
  readonly children?: ReactNode;
}) {
  return (
    <span className="mt-1 flex min-w-0 flex-wrap gap-1">
      {children}
      {labels.map((label) => (
        <span key={label} className="min-w-0 max-w-full">
          <Badge size="sm" variant="label" style={threadLabelStyle(label)}>
            <ThreadLabelDot label={label} />
            <span className="max-w-40 truncate">{label}</span>
          </Badge>
        </span>
      ))}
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
  arcNames,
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
  arcNames?: readonly string[] | undefined;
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
    <ThreadHoverCardPopup side="right" align="start" sideOffset={4}>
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
        {arcNames?.length ? (
          <div className="min-w-0 wrap-anywhere text-foreground/75">{arcNames.join(", ")}</div>
        ) : null}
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
        {thread.tags?.length ? (
          <div className="min-w-0 wrap-anywhere text-foreground/75">{thread.tags.join(", ")}</div>
        ) : null}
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
                  className="inline-flex h-full cursor-pointer items-center gap-0.5 rounded-md bg-transparent px-1.5 text-xs text-muted-foreground hover:text-foreground"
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

type SortableThreadRowBag = Pick<
  ReturnType<typeof useSortable>,
  "listeners" | "setNodeRef" | "isDragging"
>;

const subscribeToNothing = () => () => {};

function writeDragStyle(
  node: { readonly current: HTMLElement | null },
  transform: string,
  transition: string,
  visibility: string,
) {
  const style = node.current?.style;
  if (style === undefined) return;
  style.transform = transform;
  style.transition = transition;
  style.visibility = visibility;
}

// useSortable memoizes on its `disabled` object, so a fresh one per render
// re-renders every row and marker on each sidebar update.
const SIDEBAR_SORTABLE_DRAG_ENABLED = { draggable: false } as const;

// Takes the row's props rather than a render function: a closure from the
// sidebar body is new on every sidebar render, which rebuilt the bag and
// re-rendered every memoized row with it.
export function SortableThreadRow(
  props: Omit<SidebarThreadRowProps, "sortable"> & {
    sortableId: string;
    sortableDisabled: boolean;
    contextDrag: boolean;
    // Set during group drags; the held row reads its Pin or Settle badge from it.
    shelfDropStore?: SidebarGroupDropStore | undefined;
  },
) {
  const { sortableId, sortableDisabled, contextDrag, shelfDropStore, ...rowProps } = props;
  const canOperateThread = useEnvironmentScope(
    rowProps.thread.environmentId,
    AuthOrchestrationOperateScope,
  );
  const { listeners, setNodeRef, node, transform, transition, isDragging } = useSortable({
    id: sortableId,
    data: {
      threadKey: scopedThreadKey(scopeThreadRef(rowProps.thread.environmentId, rowProps.thread.id)),
      membershipGroupId: rowProps.membershipGroupId,
    },
    disabled:
      sortableDisabled || !canOperateThread
        ? SIDEBAR_SORTABLE_DRAG_DISABLED
        : SIDEBAR_SORTABLE_DRAG_ENABLED,
    animateLayoutChanges: animateSidebarLayoutChanges,
  });
  // dnd-kit memoizes each field but not the bag, so the memoized row would
  // rerender on every shell update without this.
  const bag = { listeners, setNodeRef, isDragging: isDragging && !contextDrag };
  const translate = (contextDrag ? null : CSS.Translate.toString(transform)) ?? "";
  const shownTransition =
    (contextDrag && isDragging ? "transform 150ms ease-out" : transition) ?? "";
  // A zero-height boundary also makes dnd-kit scale the source to zero. Only
  // projected peers use scaleY as a visibility sentinel.
  const visibility = !bag.isDragging && !contextDrag && transform?.scaleY === 0 ? "hidden" : "";
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- writes dnd-kit's per-move position to the row node, since a prop would re-render every row the drag preview shifts
  useLayoutEffect(() => {
    writeDragStyle(node, translate, shownTransition, visibility);
  }, [node, translate, shownTransition, visibility]);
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
  // Keyed by variant so a card/slim switch remounts the row.
  const shelfVerb = useSyncExternalStore(shelfDropStore?.subscribe ?? subscribeToNothing, () =>
    isDragging ? (shelfDropStore?.shelf()?.verb ?? null) : null,
  );
  return (
    <SidebarThreadRow
      key={rowProps.variant}
      {...rowProps}
      dropVerb={rowProps.dropVerb ?? shelfVerb}
      thread={thread}
      sortable={bag}
    />
  );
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

const TOP_STATUS_ICONS = {
  working: CircleDashedIcon,
  waiting: CircleDotDashedIcon,
  input: MessageCircleQuestionIcon,
  approval: ShieldQuestionIcon,
  failed: CircleAlertIcon,
  done: CircleCheckIcon,
  woke: AlarmClockIcon,
} as const;

function TopStatusIcon(props: { icon: keyof typeof TOP_STATUS_ICONS; className: string }) {
  const Icon = TOP_STATUS_ICONS[props.icon];
  return <Icon aria-hidden className={cn("shrink-0", props.className)} />;
}

type SidebarThreadRowProps = {
  navigationRowId?: string;
  thread: SidebarThreadSummary;
  variant: "card" | "slim" | "dense" | "quiet";
  /** Quiet rows only: where the row sits on its arc's trail; null outside an arc. */
  trail?: SidebarTrail | null | undefined;
  /** Quiet rows only: what the row shows. */
  fields?: SidebarFields | undefined;
  /** Quiet rows only: one short line, with a need named beside the title instead of under it. */
  compact?: boolean | undefined;
  /** Quiet rows only: the arc the row sits under, so it can name and reach its others. */
  homeArcId?: string | undefined;
  onChooseArc?: ((threadKey: string, arcId: string) => void) | undefined;
  onGoToArc?: ((arcId: string) => void) | undefined;
  /** Quiet rows only: no heading names the thread's arc, so the row does. */
  namesArc?: boolean | undefined;
  /** Quiet rows only: the project or machine differs from the rows around it. */
  marksProject?: boolean | undefined;
  marksMachine?: boolean | undefined;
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
  dragOverPinned: boolean;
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
  /** True while thread numbers are visible, so unnumbered rows share the same left gutter. */
  showPositionGutter?: boolean | undefined;
  /** Dense rows only; other variants place the project icon on their own. */
  showProjectIcon?: boolean | undefined;
  onThisComputer: boolean | null;
  environmentLabel: string | null;
  environmentMachine: EnvironmentMachineKind;
  scratchMachineLabel: string | null;
  /** The thread's environment has agent questions on. */
  waitingCardsEnabled: boolean;
  project: EnvironmentProject | null;
  projectDisplayName: string | null;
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
  onInitiativeFilter?: ((groupId: string) => void) | undefined;
  activeInitiativeId?: string | undefined;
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

const NO_FIELDS = Object.fromEntries(SIDEBAR_FIELDS.map(({ id }) => [id, false])) as SidebarFields;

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
    variant,
    variantAction,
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
  const fields = props.fields ?? NO_FIELDS;
  const rowLayout = useClientSettings(resolveSidebarRowLayout);
  const rowVisibility = useClientSettings((settings) => settings.sidebarRowItems);
  const smallText = useClientSettings((settings) => settings.sidebarThreadSmallText);
  const hideLabels = useClientSettings((settings) => settings.sidebarThreadHideLabels);
  const initiatives = useThreadInitiatives(thread);
  const wrapTitle = useClientSettings((settings) => settings.sidebarThreadTitleWrap);
  const titleFit = wrapTitle
    ? cn("whitespace-normal break-words", variant !== "card" && "leading-6")
    : "truncate";
  const showsAgents =
    variant === "quiet"
      ? fields.agents
      : rowLayout.title.includes("agents") || rowLayout.details.includes("agents");
  const workingAgentCount = useWorkingChildAgentCount(showsAgents ? threadRef : null);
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
  const showsChanges =
    variant === "quiet"
      ? fields.changes
      : rowLayout.title.includes("changes") || rowLayout.details.includes("changes");
  const diff = useAtomValue(
    showsChanges && leaseLiveStatus && checkoutThread.worktreePath !== null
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
  const status = resolveSidebarRowStatus({ ...thread, lastVisitedAt });
  const wait = useThreadWait(thread);
  const waitDetail = status === "waiting" ? (wait?.detail ?? null) : null;
  const needsAttention =
    isUnread ||
    status === "input" ||
    status === "approval" ||
    status === "failed" ||
    status === "limited";
  const lastVisitedDate = lastVisitedAt === undefined ? null : parseTimestampDate(lastVisitedAt);
  const wokeAtDate = props.wokeAt === null ? null : parseTimestampDate(props.wokeAt);
  const isWoke =
    wokeAtDate !== null &&
    (lastVisitedDate === null || lastVisitedDate < wokeAtDate) &&
    thread.settledOverride !== "settled";
  const waitingCounts = props.waitingCardsEnabled ? thread.waitingCounts : undefined;
  const needsDecision = sidebarRowNeedsDecision({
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
  const attention = threadWaitingAttention(thread, props.waitingCardsEnabled);
  const waitingChip =
    attention.total > 0 ? (
      <ThreadWaitingCountChip
        attention={attention}
        counts={waitingCounts}
        waiting={thread.waiting}
        answers={thread.waitingAnswers}
        threadRef={threadRef}
      />
    ) : null;
  const topStatus =
    status === "preparing" || status === "working"
      ? {
          label:
            status === "preparing"
              ? "Setting up"
              : thread.goal?.status === "active"
                ? "Goal"
                : "Working",
          icon: "working" as const,
          className: "text-info-foreground",
        }
      : status === "waiting"
        ? {
            label: wait?.label ?? "Waiting",
            icon: "waiting" as const,
            className: "text-muted-foreground",
          }
        : status === "approval"
          ? {
              label: "Approval",
              icon: "approval" as const,
              className: "text-warning-foreground",
            }
          : status === "input"
            ? {
                label: "Input",
                icon: "input" as const,
                className: "text-indigo-600 dark:text-indigo-300",
              }
            : status === "limited"
              ? {
                  label: "Limited",
                  icon: "failed" as const,
                  className: "text-warning-foreground",
                }
              : status === "failed"
                ? {
                    label: "Failed",
                    icon: "failed" as const,
                    className: "text-error-foreground",
                  }
                : isWoke
                  ? {
                      label: "Woke",
                      icon: "woke" as const,
                      className: "text-warning-foreground",
                    }
                  : // Its waiting chip says what the user owes, so a finished turn reads no Done.
                    !needsDecision && isUnread
                    ? {
                        label: "Done",
                        icon: "done" as const,
                        className: "text-success-foreground",
                      }
                    : null;
  const isWokeStatus = topStatus?.icon === "woke";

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
      arcNames={variant === "quiet" ? initiatives?.map(({ name }) => name) : undefined}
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
    props.sortable?.isDragging &&
      "bg-sidebar bg-linear-to-b from-sidebar-row-active to-sidebar-row-active text-sidebar-foreground opacity-100 shadow-lg",
  );
  const sortable = props.sortable;
  // SortableThreadRow writes the drag position to the node; React never sets it.
  const sortableRootProps = sortable ? { ref: sortable.setNodeRef, ...sortable.listeners } : {};
  // A group drag keeps its row in place, so the row shows the shelf it would drop on too.
  const showsDropVerb = sortable?.isDragging === true || props.dropVerb !== null;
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
    statusLabel: waitDetail ?? topStatus?.label ?? null,
    projectDisplayName: props.projectDisplayName,
    isActive: props.isActive,
    localityLabel,
  });

  const title = isRenaming ? (
    <ThreadRenameInput
      title={renamingTitle}
      onTitleChange={onRenameTitleChange}
      onCommit={() => onCommitRename(threadRef, renamingTitle)}
      onCancel={onCancelRename}
    />
  ) : (
    <span
      className={cn(
        "min-w-0 flex-1 text-start transition-opacity motion-reduce:transition-none",
        smallText ? "text-xs" : "text-sm",
        variant === "card" && "min-w-12",
        // At the narrowest sidebar the title gives way first, so the time and markers stay inside.
        "@max-[15rem]/thread-list:min-w-16 @max-[11rem]/thread-list:min-w-8",
        shouldRecede ? "font-normal" : "font-medium",
        variant !== "slim"
          ? cn(
              titleFit,
              shouldRecede
                ? "text-foreground/75 group-hover/sidebar-row:text-foreground group-focus-visible/sidebar-row:text-foreground"
                : status === "failed" && !isUnread && !isWoke
                  ? "text-foreground/95"
                  : "text-foreground",
            )
          : cn(
              titleFit,
              "group-focus-within/sidebar-row:text-foreground group-hover/sidebar-row:text-foreground",
              shouldRecede
                ? "text-secondary-label"
                : props.isActive || isWoke || status === "input"
                  ? "text-foreground"
                  : isUnread
                    ? "text-muted-foreground"
                    : "text-secondary-label/70",
            ),
        isRegeneratingTitle && "opacity-55",
      )}
      dir={textDirection(thread.title)}
    >
      {thread.title}
    </span>
  );

  const prBadgeShape = supportsMultiplePullRequests
    ? resolveThreadPullRequestBadge(thread.pullRequests)
    : null;
  const handlePrListClick = () => {
    useRightPanelStore.getState().open(threadRef, "pull-requests");
    if (!props.isRouteThread) onThreadActivate(threadRef);
  };
  const providerStack = resolveThreadProviderStack(thread);
  const hasTerminal = runningTerminalIds.length > 0;
  const prPresentation =
    prBadgeShape?.kind === "stack" || pr || currentLinkedPr
      ? resolveThreadPullRequestBadgePresentation({
          badge: prBadgeShape,
          number: pr?.number ?? currentLinkedPr?.number,
          url: pr?.url ?? currentLinkedPr?.url,
          status: prStatus,
        })
      : null;
  const cardTitleLine =
    variant === "card"
      ? resolveCardTitleLineLayout({
          prText:
            prPresentation === null || !rowLayout.title.includes("pullRequests")
              ? null
              : String(prPresentation.text),
          hasTerminal: hasTerminal && rowLayout.title.includes("terminal"),
          hasAutomation: Boolean(thread.automationTaskId) && rowLayout.title.includes("automation"),
          providerCount: rowLayout.title.includes("provider") ? providerStack.length : 0,
          hasMachine: rowLayout.title.includes("machine"),
        })
      : null;
  const prBadge =
    prBadgeShape?.kind === "stack" || pr || currentLinkedPr ? (
      <ThreadPullRequestBadgeControl
        presentation={prPresentation}
        numberCollapse={cardTitleLine?.prNumber}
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
          <span
            role="img"
            aria-label="Unsent draft"
            data-testid={`sidebar-draft-indicator-${thread.id}`}
            className="inline-flex shrink-0 items-center"
          />
        }
      >
        <SquarePenIcon aria-hidden className={draftPenClassName} />
      </TooltipTrigger>
      <TooltipPopup side="top">Unsent draft</TooltipPopup>
    </Tooltip>
  ) : null;
  const automationMarker = thread.automationTaskId ? (
    <SidebarAutomationMarker
      environmentId={thread.environmentId}
      taskId={thread.automationTaskId}
    />
  ) : null;
  const showPin =
    props.isPinned && (!sortable?.isDragging || (props.dragOverPinned && props.dropVerb === null));
  const pinIndicator = showPin ? (
    props.pinningSupported && canOperateThread && !sortable?.isDragging ? (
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

  const machineIcon = (
    <span className="inline-flex shrink-0 items-center text-sidebar-muted-foreground/70">
      <EnvironmentMachineIcon aria-hidden kind={props.environmentMachine} className="size-3.5" />
    </span>
  );
  const computerLocalityIcon = (
    <SidebarComputerLocalityIcon onThisComputer={props.onThisComputer} label={localityLabel} />
  );
  // The 2px padding, cancelled by the margin, keeps focus outlines inside the clip.
  const clippedIndicators = (children: ReactNode, className?: string) => (
    <span
      className={cn(
        "-m-0.5 flex min-w-0 shrink items-center gap-1.5 overflow-hidden p-0.5",
        className,
      )}
    >
      {children}
    </span>
  );
  const branchItem = checkoutThread.branch ? (
    <span key="branch" className="flex min-w-0 flex-1 items-center gap-1.5">
      <ThreadWorktreeIndicator thread={checkoutThread} />
      <span className={cn("min-w-0 flex-1", wrapTitle ? "wrap-anywhere" : "truncate")}>
        {checkoutThread.branch}
      </span>
    </span>
  ) : showsScratchMachine ? (
    <span key="branch" className="flex min-w-0 flex-1 items-center gap-1.5">
      <EnvironmentMachineIcon
        aria-hidden
        kind={props.environmentMachine}
        className="size-3 shrink-0"
      />
      <span className="min-w-0 flex-1 truncate">{props.scratchMachineLabel}</span>
    </span>
  ) : null;
  // Each item as it renders on a line, or null when the thread has nothing to show for it. The
  // card title line hides some by width, so those take their breakpoint class there.
  const rowItem = (id: SidebarRowItemId, line: "title" | "details"): ReactNode => {
    switch (id) {
      case "pullRequests":
        return prBadge === null ? null : (
          <span key={id} className={cn("contents", line === "title" && cardTitleLine?.pr)}>
            {prBadge}
          </span>
        );
      case "agents":
        return workingAgentCount === 0 ? null : (
          <SidebarWorkingAgents key={id} count={workingAgentCount} />
        );
      case "changes":
        return diff === null ? null : (
          <span key={id} className="shrink-0 font-mono text-xs">
            <span className="text-diff-addition-foreground">
              +{formatDiffCount(diff.insertions)}
            </span>{" "}
            <span className="text-diff-deletion-foreground">
              −{formatDiffCount(diff.deletions)}
            </span>
          </span>
        );
      case "branch":
        return line === "details" || branchItem === null ? (
          branchItem
        ) : (
          <span key={id} className="flex min-w-0 max-w-1/3 shrink text-secondary-label text-xs">
            {branchItem}
          </span>
        );
      case "terminal":
        return hasTerminal ? (
          <span key={id} className={cn("contents", line === "title" && cardTitleLine?.terminal)}>
            {terminalStatusIcon}
          </span>
        ) : null;
      case "provider":
        return (
          <span
            key={id}
            aria-hidden
            className={cn(
              "pointer-events-none inline-flex shrink-0 items-center",
              line === "title" &&
                (variant === "card"
                  ? cardTitleLine?.decoration
                  : "@max-[15rem]/thread-list:hidden"),
            )}
          >
            <SidebarProviderStack
              stack={providerStack}
              providerEntryByInstanceId={props.providerEntryByInstanceId}
            />
          </span>
        );
      case "machine":
        // A scratch row's branch item already names its machine.
        return showsScratchMachine && rowLayout.details.includes("branch") ? null : (
          <span
            key={id}
            aria-hidden
            className={cn(
              "pointer-events-none inline-flex shrink-0 items-center",
              line === "title" &&
                (variant === "card"
                  ? cardTitleLine?.decoration
                  : "@max-[15rem]/thread-list:hidden"),
            )}
          >
            {machineIcon}
          </span>
        );
      case "automation":
      case "waiting":
        return null;
    }
  };
  const rowItems = (line: "title" | "details") =>
    rowLayout[line].map((id) => rowItem(id, line)).filter((node) => node !== null);
  const metadataIds =
    variant === "card" ? rowLayout.title.filter((id) => rowVisibility[id] !== "title") : [];
  const branchUnderTitle = wrapTitle && rowLayout.title.includes("branch");
  const titleIds = rowLayout.title.filter(
    (id) => !metadataIds.includes(id) && !(branchUnderTitle && id === "branch"),
  );
  const titleItems = titleIds.map((id) => rowItem(id, "title")).filter((node) => node !== null);
  const metadataItems = metadataIds
    .filter((id) => !(branchUnderTitle && id === "branch"))
    .map((id) => rowItem(id, "details"))
    .filter((node) => node !== null);
  const detailsItems = branchUnderTitle
    ? [branchItem, ...rowItems("details")].filter((item) => item !== null)
    : rowItems("details");
  const titleAutomation = titleIds.includes("automation") ? automationMarker : null;
  // Several icons compete with the project name and status on a card's metadata line.
  const waitingOnTitle =
    metadataIds.includes("waiting") &&
    attention.total >= 3 &&
    waitingAttentionParts(attention).length >= 3;
  const titleWaiting = titleIds.includes("waiting") || waitingOnTitle ? waitingChip : null;
  const titleLocality = titleIds.includes("machine") ? computerLocalityIcon : null;
  const detailsAutomation = rowLayout.details.includes("automation") ? automationMarker : null;
  const detailsWaiting = rowLayout.details.includes("waiting") ? waitingChip : null;
  const detailsLocality = rowLayout.details.includes("machine") ? computerLocalityIcon : null;
  const wakeLabel = variantAction === "unsnooze" ? props.snoozeWakeLabelText : null;
  const indefiniteWakeLabel = isIndefiniteThreadSnooze(thread.snoozedUntil) ? wakeLabel : null;
  const timedWakeLabel =
    wakeLabel !== null && indefiniteWakeLabel === null ? (
      <span className="inline-flex items-center gap-1 text-xs text-info-foreground tabular-nums">
        {/* The clock tells a wake time from an age at a glance. */}
        <AlarmClockIcon aria-hidden className="size-3" />
        {wakeLabel}
      </span>
    ) : null;
  const activityTimestamp =
    variantAction === "unsettle"
      ? resolveSettledThreadTimestamp(thread)
      : resolveThreadActivityTimestamp(thread);
  const detailsLine =
    detailsItems.length === 0 &&
    detailsAutomation === null &&
    detailsWaiting === null &&
    detailsLocality === null &&
    indefiniteWakeLabel === null ? null : (
      <div className="mt-0.5 flex min-h-4 min-w-0 items-center gap-1.5 text-secondary-label text-xs">
        {indefiniteWakeLabel !== null ? (
          <span className="inline-flex min-w-0 shrink-0 items-center gap-1 text-info-foreground">
            <AlarmClockIcon aria-hidden className="size-3 shrink-0" />
            {indefiniteWakeLabel}
          </span>
        ) : null}
        <span className="-m-0.5 flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-0.5 p-0.5">
          {detailsItems}
        </span>
        {detailsWaiting}
        {detailsAutomation}
        {detailsLocality}
      </div>
    );

  const labels = hideLabels ? [] : (thread.tags ?? []);
  const labelsLine =
    labels.length > 0 || initiatives?.length ? (
      <ThreadLabelChips labels={labels}>
        {initiatives?.length ? (
          <ThreadInitiativeChips
            initiatives={initiatives}
            onFilter={props.onInitiativeFilter}
            activeId={props.activeInitiativeId}
          />
        ) : null}
      </ThreadLabelChips>
    ) : null;

  // One cap for every row, so a narrow sidebar flattens deep forks evenly instead of leaving
  // any row too narrow for its title minimum, PR icon and markers.
  const familyIndent = `min(${Math.min(props.familyDepth ?? 0, 4) * 12}px, max(0px, 100% - ${ROW_MIN_WIDTH}px))`;

  if (variant === "slim" || variant === "dense") {
    const dense = variant === "dense";
    const multiline = !dense && (detailsLine !== null || labelsLine !== null);
    const hasPositionGutter = props.showPositionGutter === true || props.positionLabel !== null;
    return (
      <li
        data-thread-item={threadKey}
        data-thread-group={props.membershipGroupId}
        {...sortableRootProps}
        style={{ marginInlineStart: familyIndent }}
        {...(fileDropHandlers ?? {})}
        className={cn(
          "list-none [content-visibility:auto] [contain-intrinsic-size:auto_--spacing(9)] @max-[15rem]/thread-list:[contain-intrinsic-size:auto_--spacing(8)]",
          multiline &&
            "[contain-intrinsic-size:auto_--spacing(13.5)] @max-[15rem]/thread-list:[contain-intrinsic-size:auto_--spacing(12)]",
          sortable?.isDragging && "relative z-20",
        )}
      >
        <Tooltip disabled={isRenaming || sortable?.isDragging}>
          <TooltipTrigger
            render={
              <div
                ref={rowRef}
                role="button"
                tabIndex={0}
                data-sidebar-row={props.navigationRowId ?? threadKey}
                data-sidebar-parent={props.navigationParent}
                aria-label={accessibility.label}
                aria-description={scratchFolder ?? undefined}
                aria-current={accessibility.current}
                data-testid={dense ? "sidebar-row-folder" : "sidebar-row-slim"}
                aria-busy={isRegeneratingTitle || undefined}
                className={cn(
                  rowSurfaceClassName,
                  multiline || wrapTitle
                    ? "flex flex-col justify-center px-2.5 py-1.5 @max-[15rem]/thread-list:px-1.5 @max-[15rem]/thread-list:py-1"
                    : "flex h-9 items-center gap-1 px-2.5 @max-[15rem]/thread-list:h-8 @max-[15rem]/thread-list:px-1.5",
                  // Reserve the same gutter for numbered and unnumbered rows.
                  hasPositionGutter && "ps-6 @max-[15rem]/thread-list:ps-4",
                )}
                onClick={handleClick}
                {...intentPrefetch}
                onDoubleClick={handleDoubleClick}
                onKeyDown={handleKeyDown}
                onContextMenu={handleContextMenu}
              />
            }
          >
            <EnvironmentAccentEdge
              environmentId={thread.environmentId}
              selected={rowHasSelectedFill}
            />
            {/* `contents` keeps one-line rows a single flex row. */}
            <div
              className={
                wrapTitle
                  ? "flex min-h-6 min-w-0 items-start gap-2.5 @max-[15rem]/thread-list:gap-1.5"
                  : multiline
                    ? "flex h-6 min-w-0 items-center gap-2.5 @max-[15rem]/thread-list:h-5 @max-[15rem]/thread-list:gap-1.5"
                    : "contents"
              }
            >
              {props.positionLabel !== null ? (
                <span
                  aria-hidden
                  data-thread-position
                  className={cn(
                    "pointer-events-none absolute start-0 flex w-6 items-center justify-center font-medium text-muted-foreground text-xs tabular-nums @max-[15rem]/thread-list:w-4",
                    multiline || wrapTitle
                      ? "top-1.5 h-6 @max-[15rem]/thread-list:top-1 @max-[15rem]/thread-list:h-5"
                      : "inset-y-0",
                  )}
                >
                  {props.positionLabel}
                </span>
              ) : null}
              {rowVisibility.glyph !== "hidden" ? (
                <ThreadGlyph
                  threadId={thread.id}
                  seed={thread.glyphSeed}
                  working={isThreadGlyphWorking(thread)}
                  attention={needsAttention}
                  className={cn(
                    "size-5 shrink-0 @max-[15rem]/thread-list:size-4",
                    wrapTitle && "mt-0.5",
                  )}
                />
              ) : null}
              {props.showProjectIcon && props.project ? (
                <ProjectFavicon project={props.project} className="size-4 shrink-0" />
              ) : null}
              {draftIndicator}
              {title}
              {clippedIndicators(
                <>
                  {rowVisibility.project !== "hidden" &&
                  projectDisplayName &&
                  (scratchFolder !== null || dense) ? (
                    <span className="min-w-0 shrink truncate text-secondary-label text-xs">
                      {projectDisplayName}
                    </span>
                  ) : null}
                  {titleItems}
                  {titleAutomation}
                  {pinIndicator}
                </>,
                dense ? "max-w-[18%] empty:hidden @max-[19rem]/thread-list:max-w-[14%]" : undefined,
              )}
              {isRegeneratingTitle ? (
                <span role="status" className="sr-only">
                  Regenerating title
                </span>
              ) : null}
              {showsDropVerb ? (
                dragDestination
              ) : (
                <span
                  className={cn(
                    "relative ml-auto flex h-6 min-w-8 shrink-0 items-center justify-end @max-[15rem]/thread-list:min-w-0",
                    props.sweepAction !== null && "hidden",
                    jumpHintLabel && JUMP_HINT_SLOT_CLASS_NAME,
                  )}
                >
                  <span
                    className={cn(
                      "inline-flex justify-end tabular-nums text-secondary-label transition-opacity",
                      !isWoke && "group-any-hover/sidebar-row:opacity-0",
                    )}
                  >
                    {indefiniteWakeLabel !== null ? null : timedWakeLabel !== null ? (
                      timedWakeLabel
                    ) : (dense ? isWokeStatus : isWoke) ? (
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <button
                              type="button"
                              aria-label="Dismiss Woke notification"
                              onClick={handleAcknowledgeWokeClick}
                              className="inline-flex cursor-pointer items-center gap-1 rounded-sm text-xs font-medium text-warning-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                            >
                              <AlarmClockIcon aria-hidden className="size-3" />
                              <span role="status">Woke</span>
                            </button>
                          }
                        />
                        <TooltipPopup side="top">Dismiss Woke notification</TooltipPopup>
                      </Tooltip>
                    ) : dense && topStatus ? (
                      // Dense rows have no status line, so the status takes the time slot.
                      <span
                        className={cn(
                          "inline-flex items-center gap-1 text-xs font-medium",
                          topStatus.className,
                        )}
                      >
                        <TopStatusIcon icon={topStatus.icon} className="size-3" />
                        {/* The narrowest sidebar keeps the icon; the word stays for screen readers. */}
                        <span className="@max-[11rem]/thread-list:sr-only">{topStatus.label}</span>
                      </span>
                    ) : rowVisibility.activityTime !== "hidden" ? (
                      <span className="text-xs">
                        <RelativeTimeLabel timestamp={activityTimestamp} />
                      </span>
                    ) : null}
                  </span>
                  {variantAction === "unsnooze" ? (
                    !props.snoozeSupported ? null : (
                      <button
                        type="button"
                        aria-label="Wake thread now"
                        onClick={handleUnsnoozeClick}
                        onPointerDown={handleActionPointerDown}
                        className={cn(
                          "pointer-events-none absolute inset-y-0 right-0 -mr-1 inline-flex cursor-pointer items-center gap-1 rounded-md bg-transparent px-1.5 text-xs text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 group-any-hover/sidebar-row:pointer-events-auto group-any-hover/sidebar-row:opacity-100",
                          isWoke && "group-any-hover/sidebar-row:static",
                        )}
                      >
                        <AlarmClockOffIcon className="mb-px size-3" />
                      </button>
                    )
                  ) : !props.settlementSupported ? null : variantAction === "unsettle" ? (
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <button
                            type="button"
                            aria-label="Un-settle thread"
                            onClick={handleUnsettleClick}
                            onPointerDown={handleActionPointerDown}
                            className={cn(
                              "pointer-events-none absolute inset-y-0 right-0 -mr-1 inline-flex cursor-pointer items-center gap-1 rounded-md bg-transparent px-1.5 text-xs text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 group-any-hover/sidebar-row:pointer-events-auto group-any-hover/sidebar-row:opacity-100",
                              isWoke && "group-any-hover/sidebar-row:static",
                            )}
                          />
                        }
                      >
                        <Undo2Icon className="mb-px size-3.5" />
                      </TooltipTrigger>
                      <TooltipPopup side="top">Un-settle thread</TooltipPopup>
                    </Tooltip>
                  ) : (
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <button
                            type="button"
                            aria-label="Settle thread"
                            onClick={handleSettleClick}
                            onPointerDown={handleActionPointerDown}
                            className={cn(
                              "pointer-events-none absolute inset-y-0 right-0 -mr-2 inline-flex cursor-pointer items-center gap-1 rounded-md bg-transparent px-2 text-xs text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 group-any-hover/sidebar-row:pointer-events-auto group-any-hover/sidebar-row:opacity-100",
                              isWoke && "group-any-hover/sidebar-row:static",
                            )}
                          />
                        }
                      >
                        <CheckIcon className="size-3" />
                      </TooltipTrigger>
                      <TooltipPopup side="top">Settle thread</TooltipPopup>
                    </Tooltip>
                  )}
                  {jumpHintLabel ? <JumpHintBadge label={jumpHintLabel} /> : null}
                </span>
              )}
              {showsDropVerb ? null : titleWaiting}
              {props.sweepAction !== null ? dragDestination : null}
              {/* Last on the line, so the locality marker never moves as the status changes. */}
              {titleLocality}
            </div>
            {dense ? null : detailsLine}
            {dense ? null : labelsLine}
          </TooltipTrigger>
          {detailsTooltip}
        </Tooltip>
      </li>
    );
  }

  const cardAction =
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
  const rowActions = (className: string, before?: ReactNode) =>
    !showsDropVerb &&
    !isRenaming &&
    props.sweepAction === null &&
    (cardAction.supported || showSnoozeButton || hasUnsentDraft) ? (
      <span
        className={cn(
          // Mouse clicks leave Settle focused; focus-within would pin controls over
          // the title after the pointer leaves. Use focus-visible instead.
          "pointer-events-none absolute z-10 flex items-stretch rounded-md opacity-0 has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:opacity-100 has-[[data-popup-open]]:pointer-events-auto has-[[data-popup-open]]:opacity-100 group-any-hover/sidebar-row:pointer-events-auto group-any-hover/sidebar-row:opacity-100",
          className,
          snoozeMenuOpen && "pointer-events-auto opacity-100",
        )}
      >
        {before}
        {hasUnsentDraft ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label="Discard draft"
                  onClick={handleDiscardDraftClick}
                  className="inline-flex cursor-pointer items-center rounded-md bg-transparent px-1.5 text-xs text-muted-foreground hover:text-foreground"
                />
              }
            >
              <XIcon className="size-3.5" />
            </TooltipTrigger>
            <TooltipPopup side="top">Discard draft</TooltipPopup>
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
        {cardAction.supported ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={cardAction.label}
                  onClick={cardAction.click}
                  onPointerDown={handleActionPointerDown}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-transparent px-1.5 text-xs text-muted-foreground hover:text-foreground"
                />
              }
            >
              <cardAction.Icon className="size-3.5" />
              {variantAction === "settle" && variant === "card" ? "Settle" : null}
            </TooltipTrigger>
            <TooltipPopup>{cardAction.label}</TooltipPopup>
          </Tooltip>
        ) : null}
      </span>
    ) : null;

  if (variant === "quiet") {
    const compact = props.compact === true;
    const trail = props.trail ?? null;
    const branch = trail !== null;
    const need = sidebarThreadNeed(thread, status, props.waitingCardsEnabled);
    // Busy threads are what the user looks for, so only threads at rest step back.
    const quiet = need === null && shouldRecede && status !== "working" && status !== "preparing";
    const line = compact ? "title" : "details";
    const item = (id: SidebarRowItemId) =>
      fields[id as SidebarFieldId] ? rowItem(id, line) : null;
    const arcName = fields.arc && props.namesArc ? initiatives?.[0]?.name : undefined;
    const labels = fields.labels && thread.tags?.length ? thread.tags.join(", ") : undefined;
    const names = [arcName, labels].filter(Boolean).join(" · ");
    const showsProject = (fields.project || props.marksProject) && props.project !== null;
    const showsMachine = fields.machine || props.marksMachine;
    const icons = (
      <>
        {item("agents")}
        {item("changes")}
        {item("pullRequests")}
        {item("terminal")}
        {fields.automation ? automationMarker : null}
        {showsMachine ? machineIcon : null}
        {item("provider")}
      </>
    );
    // The default branch says nothing about a thread, so the row names only one of its own.
    const ownBranch = /^(main|master)$/.test(checkoutThread.branch ?? "") ? null : item("branch");
    const inlineDetails = (
      <span className="flex h-5 min-w-0 shrink-0 items-center gap-1.5 empty:hidden">
        {ownBranch}
        {showsProject && props.project ? (
          <ProjectFavicon project={props.project} className="size-3.5 shrink-0" />
        ) : null}
        {icons}
      </span>
    );
    // Detailed always has its second line, so its rows keep one height; Compact only for names.
    const secondLine = compact ? (
      names ? (
        <span className="truncate">{names}</span>
      ) : null
    ) : (
      <>
        {showsProject && props.project ? (
          <span className="flex max-w-1/2 min-w-0 shrink-0 items-center gap-1">
            <ProjectFavicon project={props.project} className="size-3.5 shrink-0" />
            <span className="truncate">{projectDisplayName}</span>
          </span>
        ) : null}
        {names ? <span className="min-w-0 shrink-2 truncate">{names}</span> : null}
        {ownBranch ? (
          <span className="flex min-w-14 flex-1">{ownBranch}</span>
        ) : (
          <span className="flex-1" />
        )}
        {icons}
      </>
    );
    return (
      <li
        data-thread-item={threadKey}
        data-thread-group={props.membershipGroupId}
        data-sidebar-needs={need ? JSON.stringify([threadKey]) : undefined}
        {...sortableRootProps}
        style={{ marginInlineStart: trail === null ? familyIndent : undefined }}
        {...(fileDropHandlers ?? {})}
        className={cn("relative list-none", branch && "ps-6", sortable?.isDragging && "z-20")}
      >
        {trail === null ? null : <SidebarArcTrail place={trail} short={compact} />}
        <Tooltip disabled={isRenaming || snoozeMenuOpen || sortable?.isDragging}>
          <TooltipTrigger
            render={
              <div
                ref={rowRef}
                role="button"
                tabIndex={0}
                data-sidebar-row={props.navigationRowId ?? threadKey}
                data-sidebar-parent={props.navigationParent}
                aria-label={accessibility.label}
                aria-description={need?.text}
                aria-current={accessibility.current}
                data-testid="sidebar-row-quiet"
                aria-busy={isRegeneratingTitle || undefined}
                className={cn(
                  rowSurfaceClassName,
                  "scroll-my-12 opacity-100",
                  compact ? "py-0.5" : "py-1.5",
                  branch ? "ps-1.5 pe-2" : "px-2",
                )}
                onClick={handleClick}
                {...intentPrefetch}
                onDoubleClick={handleDoubleClick}
                onKeyDown={handleKeyDown}
                onContextMenu={handleContextMenu}
              />
            }
          >
            <EnvironmentAccentEdge
              environmentId={thread.environmentId}
              selected={rowHasSelectedFill}
            />
            <div
              className={cn(
                "flex min-h-5 min-w-0 gap-1.5",
                fields.wrap ? "items-start" : "h-5 items-center",
              )}
            >
              <ThreadGlyph
                threadId={thread.id}
                seed={thread.glyphSeed}
                working={isThreadGlyphWorking(thread)}
                className={cn(
                  branch || compact ? "size-4" : "size-4.5",
                  quiet && "opacity-75",
                  fields.wrap && "mt-0.5",
                )}
              />
              {props.positionLabel !== null ? (
                <span
                  aria-hidden
                  data-thread-position
                  className="shrink-0 text-xs leading-5 tabular-nums text-sidebar-muted-foreground"
                >
                  {props.positionLabel}
                </span>
              ) : null}
              {draftIndicator}
              {isRenaming ? (
                title
              ) : (
                <span
                  dir={textDirection(thread.title)}
                  className={cn(
                    "min-w-0 flex-1 leading-5",
                    fields.small ? "text-xs" : "text-sm",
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
              {pinIndicator}
              {compact ? inlineDetails : null}
              {showsDropVerb || props.sweepAction !== null ? (
                dragDestination
              ) : (
                <span
                  className={cn(
                    "relative flex h-5 shrink-0 items-center justify-end gap-1 text-xs tabular-nums @max-[11rem]/thread-list:-ms-1.5",
                    jumpHintLabel && JUMP_HINT_SLOT_CLASS_NAME,
                    !fields.need && need
                      ? SIDEBAR_NEED_CLASS_NAME[need.tone]
                      : topStatus && need === null
                        ? topStatus.className
                        : "text-sidebar-muted-foreground",
                  )}
                >
                  {!fields.need && need ? (
                    <CircleAlertIcon aria-hidden className="size-3.5" />
                  ) : topStatus && need === null ? (
                    <>
                      <span className="sr-only">{topStatus.label}</span>
                      {/* The turning icon already says working, so the slot keeps only how long. */}
                      {status === "working" || status === "preparing" ? (
                        <span
                          className={cn(
                            "@max-[11rem]/thread-list:hidden",
                            !fields.time && "hidden",
                          )}
                        >
                          <RelativeTimeLabel timestamp={resolveWorkingStartedAt(thread)} />
                        </span>
                      ) : (
                        <TopStatusIcon icon={topStatus.icon} className="size-3.5" />
                      )}
                    </>
                  ) : (
                    <span
                      className={cn("@max-[11rem]/thread-list:hidden", !fields.time && "hidden")}
                    >
                      <RelativeTimeLabel timestamp={activityTimestamp} />
                    </span>
                  )}
                  {jumpHintLabel ? <JumpHintBadge label={jumpHintLabel} /> : null}
                </span>
              )}
            </div>
            {secondLine ? (
              <div
                className={cn(
                  "flex h-4 min-w-0 items-center gap-1.5 overflow-hidden text-xs text-sidebar-muted-foreground",
                  branch || compact ? "ps-5.5" : "ps-6",
                )}
              >
                {secondLine}
              </div>
            ) : null}
            {need && fields.need ? (
              <SidebarNeedLine need={need} className={branch || compact ? "ps-5.5" : "ps-6"} />
            ) : null}
            {rowActions(
              cn("end-1 h-5 bg-sidebar", compact ? "top-0.5" : "top-1.5"),
              props.homeArcId !== undefined && props.onChooseArc && props.onGoToArc ? (
                <SidebarArcChoice
                  arcs={initiatives ?? []}
                  homeId={props.homeArcId}
                  threadTitle={thread.title}
                  onChoose={(arcId) => props.onChooseArc?.(threadKey, arcId)}
                  onGoTo={props.onGoToArc}
                />
              ) : null,
            )}
          </TooltipTrigger>
          {detailsTooltip}
        </Tooltip>
      </li>
    );
  }

  return (
    <li
      data-thread-item={threadKey}
      data-thread-group={props.membershipGroupId}
      {...sortableRootProps}
      style={{ marginInlineStart: familyIndent }}
      {...(fileDropHandlers ?? {})}
      // The hint is the rendered height inside py-0.5. Revealing the open thread measures rows
      // that have not rendered yet, so a hint off by a pixel lands it a pixel short per row above.
      className={cn(
        "list-none py-0.5 [content-visibility:auto]",
        detailsLine === null && labelsLine === null
          ? "[contain-intrinsic-size:auto_60px] @max-[15rem]/thread-list:[contain-intrinsic-size:auto_54px]"
          : "[contain-intrinsic-size:auto_78px] @max-[15rem]/thread-list:[contain-intrinsic-size:auto_72px]",
        sortable?.isDragging && "relative z-20",
      )}
    >
      <Tooltip disabled={isRenaming || snoozeMenuOpen || sortable?.isDragging}>
        <TooltipTrigger
          render={
            <div
              ref={rowRef}
              role="button"
              tabIndex={0}
              data-sidebar-row={props.navigationRowId ?? threadKey}
              data-sidebar-parent={props.navigationParent}
              aria-label={accessibility.label}
              aria-description={scratchFolder ?? undefined}
              aria-current={accessibility.current}
              data-testid="sidebar-row-card"
              aria-busy={isRegeneratingTitle || undefined}
              className={rowSurfaceClassName}
              onClick={handleClick}
              {...intentPrefetch}
              onDoubleClick={handleDoubleClick}
              onKeyDown={handleKeyDown}
              onContextMenu={handleContextMenu}
            />
          }
        >
          <EnvironmentAccentEdge
            environmentId={thread.environmentId}
            selected={rowHasSelectedFill}
          />
          <div className="relative z-10 ps-1.5 pe-(--sidebar-row-content-inset) py-(--sidebar-content-inset) @max-[15rem]/thread-list:pe-1.5 @max-[15rem]/thread-list:py-1.5">
            <div
              className={cn(
                "@container/title-line flex min-w-0 gap-1.5 @max-[15rem]/thread-list:gap-1",
                // Wrapped titles keep the glyph and markers beside their first line.
                wrapTitle ? "items-start" : "items-center",
              )}
            >
              {rowVisibility.glyph !== "hidden" ? (
                <ThreadGlyph
                  threadId={thread.id}
                  seed={thread.glyphSeed}
                  working={isThreadGlyphWorking(thread)}
                  attention={needsAttention}
                  className="size-5 shrink-0 @max-[15rem]/thread-list:size-4"
                />
              ) : null}
              {title}
              {isRegeneratingTitle ? (
                <span role="status" className="sr-only">
                  Regenerating title
                </span>
              ) : null}
              {/* The breakpoints only choose what hides first; this group clips whatever they
                  miss, so the title minimum and the markers after it always fit. */}
              {titleItems.length > 0 ? clippedIndicators(titleItems) : null}
              {titleAutomation}
              {titleWaiting}
              {titleLocality}
            </div>
            <div className="mt-0.5 flex h-5 min-w-0 items-center gap-1.5 @max-[15rem]/thread-list:gap-1">
              {props.positionLabel !== null ? (
                <span
                  aria-hidden
                  data-thread-position
                  className="shrink-0 font-medium text-muted-foreground text-xs tabular-nums"
                >
                  {props.positionLabel}
                </span>
              ) : null}
              {draftIndicator}
              {props.showProjectIcon && props.project ? (
                <ProjectFavicon project={props.project} className="size-4 shrink-0" />
              ) : null}
              {/* Left of the status slot, the pin would slide when hover swaps the
                label for the wider row controls. */}
              {pinIndicator}
              {rowVisibility.project !== "hidden" && projectDisplayName ? (
                // The minimum keeps a few characters; the status slot shrinks before a lone letter.
                <span className="min-w-12 flex-1 truncate font-normal text-secondary-label text-xs">
                  {projectDisplayName}
                </span>
              ) : (
                <span className="flex-1" />
              )}
              {metadataItems.length > 0 ? (
                // Wrapping drops an icon that does not fit onto a hidden second line, so each
                // shows whole or not at all; a branch's zero basis keeps it on the first line.
                // The empty, full-height lead item lets even the first icon wrap away; its negative margin
                // cancels the gap after it.
                <span className="-m-0.5 flex h-5 min-w-0 shrink flex-wrap items-center gap-x-1.5 gap-y-2 overflow-hidden p-0.5">
                  <span aria-hidden className="-me-1.5 h-4" />
                  {metadataItems}
                </span>
              ) : null}
              {metadataIds.includes("automation") ? automationMarker : null}
              {metadataIds.includes("machine") ? computerLocalityIcon : null}
              {showsDropVerb ? (
                dragDestination
              ) : (
                <span
                  className={cn(
                    "relative ml-auto flex h-5 min-w-8 shrink-0 items-stretch justify-end overflow-hidden text-xs",
                    props.sweepAction !== null && "hidden",
                    jumpHintLabel && JUMP_HINT_SLOT_CLASS_NAME,
                  )}
                >
                  <span className="flex min-w-0 items-center self-center justify-self-end tabular-nums text-secondary-label">
                    {indefiniteWakeLabel !== null ? null : timedWakeLabel !== null ? (
                      timedWakeLabel
                    ) : topStatus && variantAction !== "unsettle" ? (
                      isWokeStatus ? (
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <button
                                type="button"
                                aria-label="Dismiss Woke notification"
                                onClick={handleAcknowledgeWokeClick}
                                className={cn(
                                  "inline-flex cursor-pointer items-center gap-1 rounded-sm font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                                  topStatus.className,
                                )}
                              >
                                <AlarmClockIcon aria-hidden className="size-4 shrink-0" />
                                <span role="status">{topStatus.label}</span>
                              </button>
                            }
                          />
                          <TooltipPopup side="top">Dismiss Woke notification</TooltipPopup>
                        </Tooltip>
                      ) : (
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <span
                                className={cn(
                                  "inline-flex min-w-0 items-center gap-1 font-medium",
                                  topStatus.className,
                                )}
                              >
                                <TopStatusIcon icon={topStatus.icon} className="size-4 shrink-0" />
                                {/* Not a live region: a collapsed sidebar is inert, so
                                  BackgroundThreadAnnouncer and the open thread's
                                  timeline speak status changes instead. */}
                                {/* A narrow list keeps the icon; the label stays for screen readers and in the tooltip. */}
                                <span className="max-w-28 truncate @max-[14rem]/thread-list:sr-only">
                                  {topStatus.label}
                                </span>
                                {status === "preparing" || status === "working" ? (
                                  <span aria-hidden>
                                    <WorkingDuration
                                      environmentId={thread.environmentId}
                                      startedAt={resolveWorkingStartedAt(thread)}
                                    />
                                  </span>
                                ) : status === "waiting" ? (
                                  <span aria-hidden>
                                    <WorkingDuration
                                      environmentId={thread.environmentId}
                                      startedAt={thread.latestRun?.completedAt ?? null}
                                    />
                                  </span>
                                ) : null}
                              </span>
                            }
                          />
                          <TooltipPopup side="top">{topStatus.label}</TooltipPopup>
                        </Tooltip>
                      )
                    ) : rowVisibility.activityTime !== "hidden" ? (
                      <RelativeTimeLabel timestamp={activityTimestamp} />
                    ) : null}
                  </span>
                  {jumpHintLabel ? <JumpHintBadge label={jumpHintLabel} /> : null}
                </span>
              )}
              {showsDropVerb || waitingOnTitle || !metadataIds.includes("waiting")
                ? null
                : waitingChip}
              {props.sweepAction !== null ? dragDestination : null}
            </div>
            {rowActions(
              "end-(--sidebar-row-content-inset) top-(--sidebar-content-inset) h-5 @max-[15rem]/thread-list:end-1.5 @max-[15rem]/thread-list:top-1.5 @max-[15rem]/thread-list:h-4 bg-sidebar",
            )}
            {detailsLine}
            {labelsLine}
          </div>
        </TooltipTrigger>
        {detailsTooltip}
      </Tooltip>
    </li>
  );
});

// Glyph, 3rem title, PR icon, automation button and locality arrow with their gaps, plus a card's
// 10px content inset on each side.
const ROW_MIN_WIDTH = 136 + 20;

// Half-rem steps from 6rem to 18rem; Tailwind needs each class written out.
const CARD_TITLE_LINE_BREAKPOINTS = [
  "@max-[6rem]/title-line:hidden",
  "@max-[6.5rem]/title-line:hidden",
  "@max-[7rem]/title-line:hidden",
  "@max-[7.5rem]/title-line:hidden",
  "@max-[8rem]/title-line:hidden",
  "@max-[8.5rem]/title-line:hidden",
  "@max-[9rem]/title-line:hidden",
  "@max-[9.5rem]/title-line:hidden",
  "@max-[10rem]/title-line:hidden",
  "@max-[10.5rem]/title-line:hidden",
  "@max-[11rem]/title-line:hidden",
  "@max-[11.5rem]/title-line:hidden",
  "@max-[12rem]/title-line:hidden",
  "@max-[12.5rem]/title-line:hidden",
  "@max-[13rem]/title-line:hidden",
  "@max-[13.5rem]/title-line:hidden",
  "@max-[14rem]/title-line:hidden",
  "@max-[14.5rem]/title-line:hidden",
  "@max-[15rem]/title-line:hidden",
  "@max-[15.5rem]/title-line:hidden",
  "@max-[16rem]/title-line:hidden",
  "@max-[16.5rem]/title-line:hidden",
  "@max-[17rem]/title-line:hidden",
  "@max-[17.5rem]/title-line:hidden",
  "@max-[18rem]/title-line:hidden",
] as const;

function cardTitleLineBreakpoint(width: number) {
  const index = Math.ceil(width / 8) - 12;
  return CARD_TITLE_LINE_BREAKPOINTS[
    Math.min(Math.max(index, 0), CARD_TITLE_LINE_BREAKPOINTS.length - 1)
  ];
}

// Widths in px of what the card title line renders, from its icon sizes and a tabular digit width.
// Each breakpoint is where an indicator stops fitting beside the 3rem title. They hide the machine
// and provider icons, the PR label, the terminal, then the PR icon; misses, and items without a
// breakpoint, only clip the group.
function resolveCardTitleLineLayout(input: {
  prText: string | null;
  hasTerminal: boolean;
  hasAutomation: boolean;
  providerCount: number;
  hasMachine: boolean;
}) {
  const gap = 6;
  const fixed =
    20 + gap + 48 + (input.hasAutomation ? gap + 14 : 0) + (input.hasMachine ? gap + 14 : 0);
  const group = (...items: ReadonlyArray<number | null>) => {
    const present = items.filter((item) => item !== null);
    if (present.length === 0) return 0;
    return gap + present.reduce((sum, item) => sum + item, 0) + gap * (present.length - 1);
  };
  const terminal = input.hasTerminal ? 14 : null;
  const prIcon = input.prText === null ? null : 12;
  const prFull = input.prText === null ? null : 12 + 2 + 8 * input.prText.length;
  const machine = input.hasMachine ? 14 : null;
  const provider = input.providerCount === 0 ? null : 14 + 18 * (input.providerCount - 1);
  return {
    decoration: cardTitleLineBreakpoint(fixed + group(terminal, prFull, machine, provider)),
    prNumber: cardTitleLineBreakpoint(fixed + group(terminal, prFull)),
    terminal: cardTitleLineBreakpoint(fixed + group(terminal, prIcon)),
    pr: cardTitleLineBreakpoint(fixed + group(prIcon)),
  };
}

function SidebarWorkingAgents(props: { count: number }) {
  const label = `${props.count} ${props.count === 1 ? "agent" : "agents"} working`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            role="img"
            aria-label={label}
            className="inline-flex shrink-0 items-center gap-0.5 text-xs text-muted-foreground tabular-nums"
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

/** The open thread's outline; a closed group header that hides the thread wears it too. */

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
  const rowVisibility = useClientSettings((settings) => settings.sidebarRowItems);
  const hideLabels = useClientSettings((settings) => settings.sidebarThreadHideLabels);
  const thread =
    useThreadShell(scopeThreadRef(props.thread.environmentId, props.thread.id)) ?? props.thread;
  const localityLabel = sidebarComputerLocalityLabel(props.onThisComputer, props.environmentLabel);
  const accessibility = resolveSidebarRowAccessibility({
    title: thread.title,
    statusLabel: null,
    projectDisplayName: props.projectDisplayName,
    isActive: props.isRouteActive,
    localityLabel,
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
          {props.showProjectIcon !== false && props.project ? (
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
              {rowVisibility.pullRequests !== "hidden" ? (
                <span id={`${props.resultId}-pr`} className="contents">
                  <ThreadSearchPullRequestNumber
                    thread={thread}
                    query={props.searchQuery}
                    enabled={leaseLiveStatus}
                    settled={props.isSettled}
                  />
                </span>
              ) : null}
              {rowVisibility.machine !== "hidden" ? (
                <SidebarComputerLocalityIcon
                  onThisComputer={props.onThisComputer}
                  label={localityLabel}
                />
              ) : null}
              {rowVisibility.activityTime !== "hidden" ? (
                <span className="w-8 shrink-0 text-right text-xs text-muted-foreground/55 tabular-nums">
                  <RelativeTimeLabel timestamp={resolveThreadActivityTimestamp(thread)} />
                </span>
              ) : null}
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
            {!hideLabels && thread.tags?.length ? <ThreadLabelChips labels={thread.tags} /> : null}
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
