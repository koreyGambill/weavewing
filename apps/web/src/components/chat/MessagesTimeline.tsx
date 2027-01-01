import type { FinishedRunTimes } from "@weave/client-runtime/state/thread-execution";
import { localQuestionAnswers } from "../questions/questionPlacement.logic";
import { flushSync } from "react-dom";

import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import type { ToolCallDiffTarget } from "../../diffPanelStore";
import { AudioPreviewUnmountContext } from "../files/AudioPreview";
import { ThreadFindTimelineContext } from "./ThreadFindProvider";
import { MarkdownFindContext } from "./markdownFindContext";
import { useChatCanvas } from "./ChatCanvasContext";
import { WorkLogBlock } from "./WorkLog";
import { TimelinePendingApprovalRow } from "./TimelinePendingApprovalRow";
import type { WorktreeSetupSnapshot } from "@weave/contracts";
import { groupContextArchiveEntries, type ContextArchiveRange } from "./contextArchiveEntries";
import {
  deriveTimelineMinimapItems,
  insertInlineSideChatMinimapItems,
  mergeUnloadedUserTurns,
  timelineMinimapItemTimes,
  type InlineSideChatMarker,
} from "./timelineMinimapItems";
import {
  type AssistantCitation,
  type MessageFollowUp,
  type SideChatAnchor,
  type EnvironmentId,
  MessageId,
  type OrchestrationV2TurnItem,
  type RunAttemptId,
  type ServerProviderSkill,
  type RunId,
  type ScopedThreadRef,
  ThreadId,
  type ThreadUserTurn,
  type TrackedAsk,
  trackedAnswerCitationSource,
} from "@weave/contracts";
import type { ContextChipGoToTarget } from "../contextChipParts";
import { parseScopedThreadKey } from "@weave/client-runtime/environment";
import {
  compactionCommandOutcome,
  contextCompactionExplanation,
} from "@weave/client-runtime/work-log/presentation";
import { resolveWorkGroupScrollAnchor } from "@weave/client-runtime/work-log/scroll-anchor";
import type { WorkflowOpening } from "@weave/client-runtime/state/subagentRuntime";
import { observeResize } from "~/lib/observeResize";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useRecordRelocatedRows, useRelocationPulse } from "~/hooks/useRelocationPulse";

const NOOP_USE_ARTIFACT_TEMPLATE = () => {};
const EMPTY_CONTEXT_ARCHIVE_IDS = new Set<ThreadId>();
const EMPTY_PENDING_APPROVALS: ReadonlyArray<PendingApproval> = [];
const NO_APPROVAL_STATUSES: TimelineRowSharedState["approvalStatuses"] = new Map();
const EMPTY_RESPONDING_REQUEST_IDS: TimelineRowSharedState["respondingRequestIds"] = [];

const NOOP_OPEN_ATTACHMENT = (_attachment: ChatFileAttachment) => {};

import { resolveChatListAnchoredEndSpace } from "@weave/shared/chatList";
import { observeVisibleAnimation } from "../../lib/visibleAnimation";
import {
  Component,
  Fragment,
  memo,
  use,
  useContext,
  useLayoutEffect,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
  type SyntheticEvent,
} from "react";
import {
  LegendList,
  type LegendListRef,
  type MaintainScrollAtEndOptions,
} from "@legendapp/list/react";
import { type PendingApproval, type TimelineEntry } from "../../session-logic";
import type { CodexArtifactTemplate } from "@weave/shared/codexArtifactTemplates";
import { type ChatFileAttachment, type TurnDiffSummary } from "../../types";
import {
  BotIcon,
  CircleAlertIcon,
  MessagesSquareIcon,
  Minimize2Icon,
  ChevronDownIcon,
  ChevronRightIcon,
} from "lucide-react";
import { Skeleton } from "../ui/skeleton";
import { ExpandedImagePreview } from "./ExpandedImagePreview";
import {
  CHAT_TIMELINE_ANCHOR_OFFSET,
  readTimelinePosition,
  type RememberedTimelinePosition,
  rememberTimelinePosition,
  resolveDisclosureRevealScrollDelta,
  userMessageAtOrBefore,
} from "./timelineScrollAnchoring";
import { AssistantSelectionToolbar } from "./AssistantSelectionToolbar";
import { CommentComposer } from "./comments/CommentComposer";
import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
import { type AssistantCitationRequest } from "./AssistantCitationSource";
import { useAssistantCitationTarget } from "./useAssistantCitationTarget";
import { worktreeSetupAgentStarted } from "@weave/client-runtime/worktree-setup";
import { resolveCitationPhase, type CitedHistory } from "./citationProcedure";
import {
  resolveTimelineIsAtEnd,
  resolveTimelineMinimapHasPersistentGutter,
  resolveTimelineMinimapCurrentIndex,
  isTimelineMinimapTurnVisible,
  resolveTimelineMinimapVisibleRange,
  resolveTimelineMinimapHitStripWidth,
  TIMELINE_MINIMAP_TARGET_OFFSET,
  deferredWorkHolding,
  timelineRowShowsEntry,
  timelineTurnFoldRunIdsByEntryId,
  matchVisibleAnswerPassages,
  LIVE_ACTIVITY_ROW_ID,
  nextLiveLinePlace,
  liveAnswerPreview,
  locateApproval,
  timelineRowHoldsApproval,
  type LiveLinePlace,
  type MessagesTimelineRow,
  type TimelineLatestRun,
} from "./MessagesTimeline.logic";
import { type ThreadFindMatch } from "@weave/client-runtime/state/thread-find";
import { useThreadFindNavigation } from "./useThreadFindNavigation";
import { toastManager } from "../ui/toast";
import { THREAD_FIND_BAR_RESERVED_HEIGHT } from "./ThreadFindBar";
import { leaveThreadFindMatch } from "./threadFindStore";
import { TimelineHistoryJump } from "./TimelineHistoryJump";
import type { ThreadHistoryJump } from "@weave/client-runtime/state/threads";
import { TooltipScrollDismissArea } from "../ui/tooltip";
import { WorktreeSetupCard } from "./WorktreeSetupCard";
import { useOpenPrLink } from "~/lib/openPullRequestLink";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { cn } from "~/lib/utils";
import { environmentThreadDetails } from "~/state/threads";
import { useAtomValue } from "@effect/atom-react";
import { formatChatTimestampTooltip, formatShortTimestamp } from "~/timestampFormat";
import { InlineButton } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { type TimestampFormat } from "@weave/contracts/settings";
import { type HandoffTimelineRun } from "./V2LifecycleRow";
import { TimelineSystemDivider } from "./TimelineSystemDivider";

import { forwardWheelToTimeline } from "./timelineMinimapWheel";
import { TimelineMinimap } from "./TimelineMinimap";
import { BookmarkRail } from "./BookmarkRail";
import { QuestionDismissedTimelineRow } from "../questions/QuestionDismissedTimelineRow";
import { ThreadQuestionsTimelineRow } from "../questions/ThreadQuestionsTimelineRow";
import { questionCorrectionChains } from "@weave/client-runtime/state/thread-questions";
import { useThreadQuestionsWorkspace } from "../../state/threadQuestions";
import { DecisionTimelineRow } from "../decisions/DecisionTimelineRow";
import { ThreadTasksTimelineRow } from "../tasks/ThreadTasksTimelineRow";
import { useQuestionReveal } from "../questions/useQuestionReveal";
import {
  answeredApprovalReveal,
  approvalRevealId,
  requestQuestionReveal,
  parseAnswerReveal,
  pendingApprovalElementId,
  revealTaskInChat,
  taskRevealRef,
  threadQuestionElementId,
} from "../questions/questionReveal";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { prepareAssistantMarkdownReferences } from "../ChatMarkdown";
import { shouldPreserveAssistantLineBreaks } from "@weave/shared/markdownPipeline";
import { parseAssistantReactions } from "@weave/shared/messageReactions";
import { splitMarkdownBlocks } from "./markdownStreamBlocks";
import type { AnswerPassage } from "@weave/shared/answerPassages";
import { ThreadAnswerReply } from "../answers/ThreadAnswerCard";
import { useTrackedAsks } from "../answers/trackedAnswers-web-state";
import { readThreadShell, useQuietThreadVisibleTurnItems } from "~/state/entities";
import { useStartedThreadRef } from "~/state/startedThread";
import { toggleAnswerDiscussion, useTrackedAnswerDraft } from "../answers/trackedAnswerDraft";
import { focusNearestComposer } from "../waiting/waitingItemComposer";
import {
  revealInFlowRow,
  revealItemReference,
  scrollQuestionReferenceIntoRow,
  useQuestionReferenceReveal,
} from "./questionReferenceReveal";
import {
  type TimelineHistorySearchRequest,
  useTimelineHistorySearch,
} from "./useTimelineHistorySearch";
import { orderBookmarks } from "../reviews/bookmarks.logic";
import { useMessageBookmarksSupported, useThreadFollowUpList } from "../reviews/FollowUps";
import {
  type TimelineRowSharedState,
  type TimelineRowActivityState,
  TimelineRowCtx,
  TimelineRowActivityCtx,
  type WorkGroupViewState,
  type TimelineRow,
} from "./timelineRowContext";
import { TimelineRowTimestamp, ActivityShimmerOverlay } from "./TimelineRowParts";
import {
  WorkGroupSection,
  WorkingTimelineRow,
  ThinkingLine,
  LIVE_LINE_MAX_KEPT_HEIGHT,
  LiveLineFrame,
  LiveWorkEntryTimelineRow,
  WorkGroupToggleTimelineRow,
} from "./TimelineWorkGroupRows";
import { ViewedImagesTimelineRow } from "./TimelineWorkEntryRow";
import { UserMessageRow } from "./TimelineUserMessageRow";
import {
  AssistantTimelineRow,
  AssistantMetaTimelineRow,
  ProposedPlanTimelineRow,
  HtmlRenderTimelineRow,
  SentMessageTimelineRow,
  McpAppTimelineRow,
} from "./TimelineAssistantRows";
import { V2EventTimelineRow } from "./TimelineV2EventRow";
import {
  ensureTimelineOpensAtEnd,
  startTimelinePositionRestore,
} from "./useTimelinePositionRestore";
import { useRememberedRowHistory } from "./useRememberedRowHistory";
import {
  attachTimelineViewport,
  nextListOpening,
  type TimelineListOpening,
  type TimelineViewport,
} from "./timelineViewport";
import { useThreadFindPositionReader } from "./useThreadFindPositionReader";
import { ThreadActivityAnnouncer } from "./ThreadActivityAnnouncer";
import {
  useStableHandoffRuns,
  useIncrementalTimelineRows,
  useStableRows,
  useWaitingReferences,
} from "./useTimelineRows";
import { useClientSettings } from "../../hooks/useSettings";
import { openQuestionCard, openWaitingTile } from "../questions/openThreadQuestions";

function retryEachFrame(attempt: () => boolean, frames: number) {
  requestAnimationFrame(() => {
    if (!attempt() && frames > 1) retryEachFrame(attempt, frames - 1);
  });
}

function timelineListStateFor(
  identity: string,
  positionKey: string,
): {
  readonly identity: string;
  readonly rememberedPosition: RememberedTimelinePosition | undefined;
  readonly workGroupViewState: WorkGroupViewState;
} {
  const rememberedPosition = readTimelinePosition(positionKey);
  return {
    identity,
    rememberedPosition,
    workGroupViewState: rememberedPosition?.disclosures?.workGroupState ?? {
      scrollPositions: new Map(),
      expandedEntries: new Set(),
    },
  };
}

const TIMELINE_LIST_HEADER = <div className="h-3 sm:h-4" />;
const TIMELINE_LIST_FADE_HEADER = (
  <div className="h-[var(--workspace-titlebar-scroll-fade-height)]" />
);
// Holds the end of the chat still while an answer above it glides, on the chat's own surface.
const TIMELINE_LIST_FOOTER_IN_PLACE = {
  position: "sticky",
  bottom: 0,
  background: "var(--background)",
} as const satisfies CSSProperties;
// A taller end would cover the answer, so it moves along with it.
const TIMELINE_FOOTER_IN_PLACE_MAX_SHARE = 1 / 3;

function TimelineListFooter({
  composerInset,
  onGrow,
  onFitsChange,
  syncStatus,
  children,
}: {
  readonly composerInset: number;
  readonly syncStatus: ReactNode;
  readonly onGrow: (() => void) | undefined;
  /** Whether it has content that can stay in place: not too tall, and on an opaque surface. */
  readonly onFitsChange: (fits: boolean) => void;
  readonly children?: ReactNode;
}) {
  const contentRef = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- measures the footer against the view, which only layout knows
  useLayoutEffect(() => {
    const content = contentRef.current;
    const view = content?.closest<HTMLElement>(".messages-timeline-scroll");
    if (!content || !view) return;
    const measure = () => {
      const height = content.offsetHeight;
      const room = view.clientHeight - composerInset;
      const surface = view.closest(".bg-background");
      // A theme can make the surface translucent, and the answer would show through the footer.
      const translucent = surface && /rgba|\//.test(getComputedStyle(surface).backgroundColor);
      onFitsChange(
        height > 0 && height <= room * TIMELINE_FOOTER_IN_PLACE_MAX_SHARE && !translucent,
      );
    };
    measure();
    return observeResize([content, view], measure);
  }, [composerInset, onFitsChange]);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- reports growth of the footer's content, which the list does not follow
  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content || !onGrow) return;
    const last = { height: content.offsetHeight };
    return observeResize(content, () => {
      const next = content.offsetHeight;
      if (next > last.height) onGrow();
      last.height = next;
    });
  }, [onGrow]);
  return (
    <div>
      <div ref={contentRef}>{children}</div>
      {/* Comes and goes within a second, so it lies over the space kept for the composer. */}
      <div className="relative">
        <div className="absolute inset-x-0 top-0">{syncStatus}</div>
      </div>
      <div aria-hidden style={{ height: composerInset }} />
      <div aria-hidden className="h-3 sm:h-4" />
    </div>
  );
}

type TimelineTransitionElement = HTMLElement & {
  startViewTransition?: (options: { types: string[]; update: () => void }) => ViewTransition;
};

const EMPTY_TIMELINE_SKILLS: ReadonlyArray<ServerProviderSkill> = [];
const TIMELINE_MAINTAIN_SCROLL_AT_END = {
  animated: false,
  on: {
    dataChange: true,
    footerLayout: false,
    itemLayout: true,
    layout: true,
  },
} as const satisfies MaintainScrollAtEndOptions;
const EMPTY_RUN_IDS: ReadonlySet<RunId> = new Set();
const FIND_PREMEASURED_ROWS = 8;
const EMPTY_TIMELINE_ENTRIES: ReadonlyArray<TimelineEntry> = [];
const TIMELINE_MAINTAIN_SCROLL_AT_END_SMOOTH = {
  ...TIMELINE_MAINTAIN_SCROLL_AT_END,
  animated: true,
} as const satisfies MaintainScrollAtEndOptions;

const CITED_HISTORY_LOADING: CitedHistory = { _tag: "loading" };

export interface MessagesTimelineHistoryControls {
  readonly hasMoreHistory: boolean;
  readonly historyCursor: string | null;
  readonly loading: boolean;
  readonly error: string | null;
  /** The entry it loads history for, while it does. */
  readonly jump?: ThreadHistoryJump | undefined;
  readonly onStopJump: (throughEntryId: string) => void;
  readonly onLoadEarlier: (throughEntryId?: string) => Promise<unknown>;
}

interface MessagesTimelineProps {
  pendingApprovals?: ReadonlyArray<PendingApproval>;
  approvalStatuses?: TimelineRowSharedState["approvalStatuses"];
  discussingApproval?: PendingApproval | null;
  heldApprovalRequestIds?: ReadonlySet<string> | undefined;
  respondingRequestIds?: TimelineRowSharedState["respondingRequestIds"];
  canOperateThread?: boolean;
  onRespondToApproval?: TimelineRowSharedState["onRespondToApproval"];
  /** Inline branches take their height from their rows and scroll with the parent timeline. */
  inFlow?: boolean;
  citationRequest?: AssistantCitationRequest | null;
  citationHistory?: CitedHistory;
  onBranchAssistantText?: ((anchor: SideChatAnchor) => Promise<boolean>) | undefined;
  stableSideChatRunIds?: ReadonlySet<RunId> | undefined;
  commentsEnabled?: boolean | undefined;
  inlineSideChats?: TimelineRowSharedState["inlineSideChats"];
  inlineBranchHeader?: ReactNode;
  branchOriginMessageIds?: ReadonlySet<string> | undefined;
  inlineSideChatMarkers?: ReadonlyArray<InlineSideChatMarker>;
  onCiteAssistantText?: (
    citation: AssistantCitation,
    sourceAnchor: AssistantCitationSourceAnchor,
  ) => boolean;
  onReplyToResponse?: TimelineRowSharedState["onReplyToResponse"];
  isWorking: boolean;
  runlessWorkActive?: boolean;
  activeTurnStartedAt?: string | null;
  /** Replaces "Thinking" while the active run's provider has not started a turn. */
  providerStartingLabel?: string | null;
  worktreeSetup?: WorktreeSetupSnapshot | null;
  onCancelWorktreeSetup?: () => void;
  retryableWorkspacePreparationRunIds?: ReadonlySet<RunId>;
  onRetryWorkspacePreparation?: (runId: RunId) => void;
  onWorktreeSetupWorkLocally?: () => void;
  onOpenWorktreeSetupTerminal?: (terminalId: string) => void;
  isPreparingWorktree?: boolean;
  isCompacting?: boolean;
  awaitingUser?: "approval" | "input" | null;
  /** Whether what waits for the user holds up the running turn. */
  turnBlockedOnUser?: boolean;
  /** Which request is waiting, so a second one of the same kind is announced too. */
  awaitingRequestId?: string | null;
  footer?: ReactNode;
  /** A sync line after everything else, which must not move the rows as it comes and goes. */
  syncStatus?: ReactNode;

  listRef: React.RefObject<LegendListRef | null>;
  timelineEntries: ReadonlyArray<TimelineEntry>;
  archiveImportedHistory?: boolean;
  contextArchives?: ReadonlyArray<ContextArchiveRange> | undefined;
  renderContextArchive?:
    | ((
        row: Extract<TimelineEntry, { kind: "context-archive" }>,
        onToggle: () => void,
      ) => ReactNode)
    | undefined;
  latestRun: TimelineLatestRun | null;
  runTimes?: FinishedRunTimes | undefined;
  /** The run the screen reader announcer follows; see announcedRun. */
  announcedRun?: { readonly runId: RunId; readonly status: TimelineLatestRun["status"] } | null;
  /** See isDetailBehindShell. */
  detailBehindShell?: boolean;
  announcedRunReactionOnly?: boolean;
  runningRunId?: RunId | null;
  turnDiffSummaries: ReadonlyArray<TurnDiffSummary>;
  routeThreadKey: string;
  displayThreadKey?: string;
  scrollPositionKey?: string | undefined;
  /** Off where another region already speaks the thread's status, like a subagent's bar. */
  announceTurnStatus?: boolean;
  onOpenToolDiff?: (target: ToolCallDiffTarget) => void;
  onOpenTurnDiff?: (runId: RunId, filePath?: string) => void;
  onOpenThread: (
    threadId: OrchestrationV2TurnItem["threadId"],
    environmentId?: EnvironmentId,
    relation?: "subagent",
  ) => void;
  renderHtmlRender?: TimelineRowSharedState["renderHtmlRender"];
  turnItemSource?: TimelineRowSharedState["turnItemSource"];
  /**
   * The thread this one is a subagent or side chat of; `open` is absent when it cannot be
   * opened from here.
   */
  parentThreadLink?: {
    readonly title: string;
    /** A side chat's inherited rows collapse into this link. */
    readonly sideChat?: boolean;
    /** Where it runs, when that is another environment. */
    readonly environmentLabel?: string;
    readonly open?: () => void;
    readonly actionLabel?: string;
  } | null;
  workflowOpening?: WorkflowOpening | null;
  onForkFromRun?: (input: {
    readonly sourceThreadId: ThreadId;
    readonly runId: RunId;
  }) => Promise<void>;
  rewindToReply?: TimelineRowSharedState["rewindToReply"];
  supportsConversationRollback: boolean;
  threadStartCheckpointAvailable?: boolean;
  availableRevertTurnCounts?: ReadonlySet<number> | undefined;
  onRevertToTurnCount: (targetTurnCount: number, messageId: MessageId) => void;
  onUseArtifactTemplate?: (template: CodexArtifactTemplate) => void;
  onSendAppMessage?: (text: string) => Promise<void>;
  onRunShellCommand?: (command: string) => void;
  isRevertingCheckpoint: boolean;
  onImageExpand: (preview: ExpandedImagePreview) => void;
  onFileOpen?: (attachment: ChatFileAttachment) => void;
  onFileDownload?: (attachment: ChatFileAttachment) => void;
  activeThreadEnvironmentId: EnvironmentId;
  markdownCwd: string | undefined;
  resolvedTheme: "light" | "dark";
  timestampFormat: TimestampFormat;
  workspaceRoot: string | undefined;
  skills?: ReadonlyArray<ServerProviderSkill>;
  runs: ReadonlyArray<HandoffTimelineRun>;
  anchorMessageId: MessageId | null;
  onAnchorReady: (messageId: MessageId, anchorIndex: number) => void;
  onAnchorSizeChanged: (messageId: MessageId, size: number) => void;
  contentInsetEndAdjustment: number;
  onIsAtEndChange: (isAtEnd: boolean) => void;
  /** Disable while reading history to prevent LegendList re-pinning near the bottom. */
  liveFollowEnabled: boolean;
  /** Receives the list's viewport when it mounts; the returned cleanup runs when it goes away. */
  onViewportAttach?: (viewport: TimelineViewport) => () => void;
  /** The footer's content grew, such as a new queued turn or status line. */
  onFooterGrow?: () => void;
  findOpen?: boolean;
  hideEmptyPlaceholder?: boolean;
  /** Composer space to center the empty state against; held steady through collapse. */
  emptyPlaceholderInset: number;
  topFadeEnabled?: boolean;
  historyControls?: MessagesTimelineHistoryControls | undefined;
  /** The entries are the end of what the thread last showed, until it has loaded again. */
  entriesFromMemory?: boolean;
  /** The thread's computer cannot be reached now. */
  unreachable?: boolean;
  /** The user's own turns from the server, so the turn rail reaches past the loaded rows. */
  userTurns?: ReadonlyArray<ThreadUserTurn>;
  onRevealMessage?: (messageId: MessageId) => void;
  /** Unset hides the bookmark rail, as in the guest view. */
  onRevealBookmark?: ((bookmark: MessageFollowUp) => void) | undefined;
  findExpanded?: boolean;
  findQuery?: string;
  activeFindMatch?: ThreadFindMatch | null;
  findNavigationId?: number;
}

export function MessagesTimeline(props: MessagesTimelineProps) {
  const find = useContext(ThreadFindTimelineContext);
  const findOpen = find?.findOpen ?? props.findOpen;
  return (
    <ConversationTimeline
      {...props}
      {...find}
      liveFollowEnabled={!findOpen && props.liveFollowEnabled}
    />
  );
}

const NO_TURN_TIMES: ReadonlyArray<number | null> = [];

function useTimelineQuestions(threadRef: ScopedThreadRef | null, enabled: boolean) {
  const { workspace, loading } = useThreadQuestionsWorkspace(threadRef, enabled);
  return { workspace, loading, corrections: questionCorrectionChains(workspace?.questions ?? []) };
}

const ConversationTimeline = memo(function ConversationTimeline({
  pendingApprovals = EMPTY_PENDING_APPROVALS,
  approvalStatuses = NO_APPROVAL_STATUSES,
  discussingApproval = null,
  heldApprovalRequestIds,
  respondingRequestIds = EMPTY_RESPONDING_REQUEST_IDS,
  canOperateThread = false,
  onRespondToApproval,
  inFlow = false,
  citationRequest = null,
  citationHistory = CITED_HISTORY_LOADING,
  onCiteAssistantText,
  onBranchAssistantText,
  stableSideChatRunIds,
  commentsEnabled,
  inlineSideChats,
  inlineBranchHeader,
  branchOriginMessageIds,
  inlineSideChatMarkers,
  onReplyToResponse,
  isWorking,
  runlessWorkActive = false,
  activeTurnStartedAt = null,
  providerStartingLabel = null,
  worktreeSetup = null,
  footer = null,
  syncStatus = null,
  onCancelWorktreeSetup,
  retryableWorkspacePreparationRunIds = EMPTY_RUN_IDS,
  onRetryWorkspacePreparation,
  onWorktreeSetupWorkLocally,
  onOpenWorktreeSetupTerminal,
  isPreparingWorktree = false,
  isCompacting = false,
  awaitingUser = null,
  turnBlockedOnUser = false,
  awaitingRequestId = null,
  listRef,
  timelineEntries: ungroupedEntries,
  contextArchives,
  archiveImportedHistory = false,
  renderContextArchive,
  findOpen = false,
  findExpanded = false,
  findQuery = "",
  activeFindMatch = null,
  findNavigationId = 0,
  latestRun,
  announcedRun = null,
  announcedRunReactionOnly = false,
  detailBehindShell = false,
  runningRunId = null,
  turnDiffSummaries,
  routeThreadKey,
  displayThreadKey,
  scrollPositionKey,
  announceTurnStatus = true,
  onOpenToolDiff,
  onOpenTurnDiff,
  onOpenThread,
  renderHtmlRender,
  turnItemSource,
  parentThreadLink = null,
  workflowOpening = null,
  onForkFromRun,
  rewindToReply,
  supportsConversationRollback,
  threadStartCheckpointAvailable = false,
  availableRevertTurnCounts,
  onRevertToTurnCount,
  onUseArtifactTemplate = NOOP_USE_ARTIFACT_TEMPLATE,
  onSendAppMessage,
  onRunShellCommand,
  isRevertingCheckpoint,
  onImageExpand,
  onFileOpen = NOOP_OPEN_ATTACHMENT,
  onFileDownload = NOOP_OPEN_ATTACHMENT,
  activeThreadEnvironmentId,
  markdownCwd,
  resolvedTheme,
  timestampFormat,
  workspaceRoot,
  skills = EMPTY_TIMELINE_SKILLS,
  runs: runsProp,
  runTimes,
  anchorMessageId,
  onAnchorReady,
  onAnchorSizeChanged,
  contentInsetEndAdjustment,
  onIsAtEndChange,
  liveFollowEnabled,
  onViewportAttach,
  onFooterGrow,
  hideEmptyPlaceholder = false,
  emptyPlaceholderInset,
  topFadeEnabled = false,
  historyControls,
  entriesFromMemory = false,
  unreachable = false,
  userTurns,
  onRevealMessage,
  onRevealBookmark,
}: MessagesTimelineProps) {
  const listIdentityKey = displayThreadKey ?? routeThreadKey;
  const positionKey = scrollPositionKey ?? listIdentityKey;
  // Snapshot restore positions on identity changes; ongoing scroll writes must not move them.
  // Find open at the opening is part of the snapshot: opening find later
  // announces its own navigation (threadFindStore's announceOpening).
  const [listState, setListState] = useState(() => ({
    ...timelineListStateFor(listIdentityKey, positionKey),
    findOpenAtOpening: findOpen,
    findActiveAtOpening: findExpanded,
  }));
  const [expandedRunIds, setExpandedRunIds] = useState<ReadonlySet<RunId>>(
    () => listState.rememberedPosition?.disclosures?.runs ?? new Set(),
  );
  const [expandedWorkGroupIds, setExpandedWorkGroupIds] = useState<ReadonlySet<string>>(
    () => listState.rememberedPosition?.disclosures?.workGroups ?? new Set(),
  );
  const [expandedAttemptIds, setExpandedAttemptIds] = useState<ReadonlySet<RunAttemptId>>(
    () => listState.rememberedPosition?.disclosures?.attempts ?? new Set(),
  );
  // A list that opens on a thread with find open takes the opening step below,
  // so the restore runs and releases follow once for find.
  const [positionedThreadKey, setPositionedThreadKey] = useState<string | null>(() =>
    listState.rememberedPosition?.atEnd === false || findOpen ? null : listIdentityKey,
  );
  const restoringThreadPosition = positionedThreadKey !== listIdentityKey;
  const prefersReducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const [settlingListIdentity, setSettlingListIdentity] = useState<string | null>(listIdentityKey);
  const [playingAudioRows, setPlayingAudioRows] = useState<ReadonlyMap<HTMLAudioElement, string>>(
    () => new Map(),
  );
  const [fullscreenAppRowId, setFullscreenAppRowId] = useState<string | null>(null);
  const [footerFitsInPlace, setFooterFitsInPlace] = useState(false);
  let paintedExpandedRunIds = expandedRunIds;
  let paintedExpandedWorkGroupIds = expandedWorkGroupIds;
  let paintedExpandedAttemptIds = expandedAttemptIds;
  const identityChanged = listState.identity !== listIdentityKey;
  const { rememberedPosition, workGroupViewState } = identityChanged
    ? timelineListStateFor(listIdentityKey, positionKey)
    : listState;
  if (identityChanged) {
    setPlayingAudioRows(new Map());
    setListState({
      identity: listIdentityKey,
      rememberedPosition,
      workGroupViewState,
      findOpenAtOpening: findOpen,
      findActiveAtOpening: findExpanded,
    });
    setPositionedThreadKey(null);
    setSettlingListIdentity(listIdentityKey);
    // A viewer pinned in another thread must not keep live follow off here,
    // nor when that thread comes back.
    setFullscreenAppRowId(null);
    paintedExpandedRunIds = rememberedPosition?.disclosures?.runs ?? new Set();
    paintedExpandedWorkGroupIds = rememberedPosition?.disclosures?.workGroups ?? new Set();
    paintedExpandedAttemptIds = rememberedPosition?.disclosures?.attempts ?? new Set();
    setExpandedRunIds(paintedExpandedRunIds);
    setExpandedWorkGroupIds(paintedExpandedWorkGroupIds);
    setExpandedAttemptIds(paintedExpandedAttemptIds);
  }
  const citationThreadRef = parseScopedThreadKey(routeThreadKey);
  const openPullRequest = useOpenPrLink(citationThreadRef ?? undefined);
  const [minimapStripMap] = useState(() => new Map<string, HTMLSpanElement>());
  const normalizedFindQuery = findQuery.trim();
  const findActive = findExpanded;
  const runs = useStableHandoffRuns(runsProp);
  const archiveRevealKey = `${citationRequest?.key ?? ""}:${findNavigationId}:${listIdentityKey}`;
  const [archiveDisclosures, setArchiveDisclosures] = useState({
    threadKey: listIdentityKey,
    expanded: EMPTY_CONTEXT_ARCHIVE_IDS,
    closed: EMPTY_CONTEXT_ARCHIVE_IDS,
    revealKey: archiveRevealKey,
  });
  const expandedArchives =
    archiveDisclosures.threadKey === listIdentityKey
      ? archiveDisclosures.expanded
      : EMPTY_CONTEXT_ARCHIVE_IDS;
  const closedArchives =
    archiveDisclosures.revealKey === archiveRevealKey
      ? archiveDisclosures.closed
      : EMPTY_CONTEXT_ARCHIVE_IDS;
  const citedMessageId = citationRequest?.citation.messageId;
  const deferredWorkItemId = deferredWorkHolding(ungroupedEntries, activeFindMatch);
  const openableFindMatch = findActive && deferredWorkItemId === null ? activeFindMatch : null;
  const foundEntryId = openableFindMatch?.entryId;
  const rememberedRowId =
    rememberedPosition?.atEnd === false ? rememberedPosition.rowId : undefined;
  const timelineEntries = groupContextArchiveEntries({
    entries: ungroupedEntries,
    archives: contextArchives,
    archiveImportedHistory,
    runs,
    expanded: expandedArchives,
    closed: closedArchives,
    revealEntryIds: [citedMessageId, foundEntryId, rememberedRowId],
  });
  const toggleArchive = (archive: Extract<TimelineEntry, { kind: "context-archive" }>) => {
    const { threadId } = archive;
    const expanded = new Set(expandedArchives);
    const closed = new Set(
      archiveDisclosures.revealKey === archiveRevealKey
        ? archiveDisclosures.closed
        : EMPTY_CONTEXT_ARCHIVE_IDS,
    );
    if (archive.expanded) {
      expanded.delete(threadId);
      closed.add(threadId);
    } else {
      expanded.add(threadId);
      closed.delete(threadId);
      if (
        !archive.hasLoadedEntries &&
        historyControls?.hasMoreHistory &&
        !historyControls.loading
      ) {
        void historyControls.onLoadEarlier();
      }
    }
    setArchiveDisclosures({
      threadKey: listIdentityKey,
      expanded,
      closed,
      revealKey: archiveRevealKey,
    });
  };

  const disclosureRevealRef = useRef<{
    key: string;
    identity: string;
    entryId: string | undefined;
    contentKey: string | undefined;
    ready: boolean;
  } | null>(null);
  const disclosureRevealFrameRef = useRef<number | null>(null);
  const disclosureTransition = useRef<ViewTransition | null>(null);
  const readListIdentity = useStableCallback(() => listIdentityKey);

  // Anchoring keeps the toggled row still, so content that expands below it
  // near the bottom would otherwise land under the composer.
  const revealExpandedDisclosure = useStableCallback(() => {
    const pending = disclosureRevealRef.current;
    if (!pending || pending.identity !== listIdentityKey) return;
    const state = listRef.current?.getState();
    const element = listRef.current?.getScrollableNode();
    const index = state?.indexByKey(pending.key);
    const row = index === undefined ? undefined : state?.elementAtIndex(index);
    if (!element || !(row instanceof HTMLElement)) return;
    const viewport = element.getBoundingClientRect();
    const entry = pending.entryId
      ? row.querySelector<HTMLElement>(`[data-work-entry-id="${CSS.escape(pending.entryId)}"]`)
      : null;
    const contentIndex = pending.contentKey ? state?.indexByKey(pending.contentKey) : undefined;
    const content = contentIndex === undefined ? null : state?.elementAtIndex(contentIndex);
    const bounds = (entry ?? row).getBoundingClientRect();
    const delta = resolveDisclosureRevealScrollDelta({
      rowTop: bounds.top,
      rowBottom: content?.getBoundingClientRect().bottom ?? bounds.bottom,
      viewportTop: viewport.top,
      viewportBottom: viewport.bottom,
      composerOverlayHeight: contentInsetEndAdjustment,
      anchorOffset: CHAT_TIMELINE_ANCHOR_OFFSET,
    });
    // Nested lists can finish measuring before their height reaches the outer scroller.
    if (pending.ready && element.scrollTop + delta <= element.scrollHeight - element.clientHeight) {
      disclosureRevealRef.current = null;
    }
    if (delta > 0) {
      element.scrollBy({ top: delta, behavior: prefersReducedMotion ? "auto" : "smooth" });
    }
  });
  const scheduleDisclosureReveal = () => {
    if (disclosureRevealFrameRef.current !== null) {
      cancelAnimationFrame(disclosureRevealFrameRef.current);
    }
    disclosureRevealFrameRef.current = requestAnimationFrame(() => {
      disclosureRevealFrameRef.current = null;
      revealExpandedDisclosure();
    });
  };

  // The thread whose list holds a row in place instead of following its end.
  const rowHoldRef = useRef<{ readonly thread: string; readonly closed: boolean } | null>(null);
  const rowHoldFrameRef = useRef<number | null>(null);
  const endRowHold = () => {
    rowHoldRef.current = null;
    onIsAtEndChange(true);
    void listRef.current?.scrollToEnd({ animated: false });
  };
  const endRowHoldAtEnd = useStableCallback(() => {
    const hold = rowHoldRef.current;
    const state = listRef.current?.getState();
    if (hold?.thread !== listIdentityKey || !state) return;
    // A row that opened by a few pixels must stay put, so only a closed one gets the usual leeway.
    // Asks the list, because the page is still taller for some frames after a row shrinks.
    const atEnd = hold.closed ? resolveTimelineIsAtEnd(state) : state.distanceFromEnd <= 1;
    if (atEnd) endRowHold();
  });
  const endRowHoldCheck = () => {
    if (rowHoldFrameRef.current !== null) cancelAnimationFrame(rowHoldFrameRef.current);
    rowHoldFrameRef.current = null;
  };
  /** Runs `check` two frames on, when a click has taken effect, unless another click comes first. */
  const scheduleRowHoldCheck = (check: () => void) => {
    endRowHoldCheck();
    rowHoldFrameRef.current = requestAnimationFrame(() => {
      rowHoldFrameRef.current = requestAnimationFrame(() => {
        rowHoldFrameRef.current = null;
        check();
      });
    });
  };
  /** Opening never does this: a group's content can come later and would drag the reader along. */
  const followAgainAfterClosing = () => {
    rowHoldRef.current = { thread: listIdentityKey, closed: true };
    scheduleRowHoldCheck(endRowHoldAtEnd);
  };
  const preserveDisclosurePosition = (
    anchorKey: string,
    reveal?: { readonly entryId?: string | undefined; readonly contentKey?: string | undefined },
  ) => {
    const list = listRef.current;
    disclosureRevealRef.current = null;
    rowHoldRef.current = null;
    endRowHoldCheck();
    // An anchor ends end-follow until the reader scrolls, so a streaming turn keeps the live end.
    if (!list || (isWorking && list.getState().isFollowingEnd)) return;
    if (reveal) {
      disclosureRevealRef.current = {
        key: anchorKey,
        identity: listIdentityKey,
        entryId: reveal.entryId,
        contentKey: reveal.contentKey,
        ready: false,
      };
    }
    list.cancelScroll();
    list.anchorVisibleContent({ key: anchorKey });
  };

  const toggleDisclosure = (anchorKey: string, closing: boolean, update: () => void) => {
    const toggle = () => {
      preserveDisclosurePosition(anchorKey);
      update();
      if (closing) followAgainAfterClosing();
    };
    const list = listRef.current;
    const viewport = list?.getScrollableNode();
    const scope = viewport?.closest<TimelineTransitionElement>("[data-timeline-transition-scope]");
    if (!closing || prefersReducedMotion || !viewport || !scope?.startViewTransition) {
      toggle();
      return;
    }
    const state = list?.getState();
    const index = state?.indexByKey(anchorKey);
    const row = index === undefined ? undefined : state?.elementAtIndex(index);
    const bounds = row?.getBoundingClientRect();
    const visible = viewport.getBoundingClientRect();
    if (
      !bounds ||
      bounds.bottom <= visible.top + CHAT_TIMELINE_ANCHOR_OFFSET ||
      bounds.top >= visible.bottom - contentInsetEndAdjustment
    ) {
      toggle();
      return;
    }
    // The scroll fade masks the scroller, so the transition needs its unmasked parent.
    const transition = scope.startViewTransition({
      types: ["timeline-collapse"],
      update: () => {
        if (listRef.current === list && readListIdentity() === listIdentityKey) flushSync(toggle);
      },
    });
    disclosureTransition.current = transition;
    void transition.ready.catch(() => {});
    const clearTransition = () => {
      if (disclosureTransition.current === transition) disclosureTransition.current = null;
    };
    void transition.finished.then(clearTransition, clearTransition);
  };

  const onToggleTurnFold = (runId: RunId) => {
    const closing = expandedRunIds.has(runId);
    toggleDisclosure(`turn-fold:${runId}`, closing, () => {
      setExpandedRunIds((existing) => {
        const next = new Set(existing);
        if (closing) next.delete(runId);
        else next.add(runId);
        return next;
      });
    });
  };
  const onToggleWorkGroup = (groupId: string, anchorKey: string) => {
    const closing = expandedWorkGroupIds.has(groupId);
    const update = () => {
      setExpandedWorkGroupIds((existing) => {
        const next = new Set(existing);
        if (closing) next.delete(groupId);
        else next.add(groupId);
        return next;
      });
    };
    if (closing) {
      toggleDisclosure(anchorKey, true, update);
    } else {
      preserveDisclosurePosition(anchorKey, { contentKey: `${groupId}:details` });
      update();
    }
  };
  const onToggleAttemptFold = (attemptId: RunAttemptId) => {
    const closing = expandedAttemptIds.has(attemptId);
    toggleDisclosure(`attempt-fold:${attemptId}`, closing, () => {
      setExpandedAttemptIds((existing) => {
        const next = new Set(existing);
        if (closing) next.delete(attemptId);
        else next.add(attemptId);
        return next;
      });
    });
  };

  const [observedLatestRun, setObservedLatestRun] = useState({
    identity: listIdentityKey,
    runId: latestRun?.runId,
    status: latestRun?.status,
  });
  if (
    observedLatestRun.identity !== listIdentityKey ||
    observedLatestRun.runId !== latestRun?.runId ||
    observedLatestRun.status !== latestRun?.status
  ) {
    setObservedLatestRun({
      identity: listIdentityKey,
      runId: latestRun?.runId,
      status: latestRun?.status,
    });
    if (
      observedLatestRun.identity === listIdentityKey &&
      latestRun &&
      latestRun.runId === observedLatestRun.runId &&
      observedLatestRun.status === "running" &&
      latestRun.status === "interrupted"
    ) {
      setExpandedRunIds((existing) => new Set(existing).add(latestRun.runId));
    }
  }

  const preferredToolCallVisibility = useClientSettings((settings) => settings.toolCallVisibility);
  const screenReaderAnnouncements = useClientSettings(
    (settings) => settings.screenReaderAnnouncements,
  );
  const toolCallVisibility =
    findActive && preferredToolCallVisibility === "zen" ? "hideAll" : preferredToolCallVisibility;
  const revealedMessageId = citationRequest?.citation.messageId ?? null;
  // Imported turns and post-steer work fold under synthetic keys, not the entries' run ids.
  const findFoldRunIds = findActive
    ? timelineTurnFoldRunIdsByEntryId({
        timelineEntries,
        latestRun,
        runningRunId,
        isWorking,
        runlessWorkActive,
        toolCallVisibility,
        revealedMessageId,
      })
    : null;
  const activeFindRunId =
    foundEntryId === undefined ? undefined : findFoldRunIds?.get(foundEntryId);
  const [expandedFindRunId, setExpandedFindRunId] = useState<RunId | undefined>();
  if (expandedFindRunId !== activeFindRunId) {
    setExpandedFindRunId(activeFindRunId);
    if (activeFindRunId) {
      setExpandedRunIds((previous) =>
        previous.has(activeFindRunId) ? previous : new Set(previous).add(activeFindRunId),
      );
    }
  }
  // A cited response folded inside a turn opens its fold once per activation;
  // the user can fold it again. Only a citation that can still land opens one.
  // The marker stops the O(entries) fold lookup once the entry is found, since
  // the href stays in the URL after the citation settles.
  const [citationExpandedFor, setCitationExpandedFor] = useState<string | null>(null);
  // Back/Forward can restore an earlier activation key, so the marker clears
  // between activations and a revisit opens the fold again.
  if (!citationRequest && citationExpandedFor !== null) setCitationExpandedFor(null);
  const citedEntry =
    citationRequest &&
    citationExpandedFor !== citationRequest.key &&
    citationHistory._tag !== "failed"
      ? timelineEntries.find(
          (entry) =>
            (entry.kind === "message" &&
              entry.message.role !== "system" &&
              entry.message.id === citationRequest.citation.messageId) ||
            (entry.kind === "sent-message" && entry.id === citationRequest.citation.messageId),
        )
      : undefined;
  if (citationRequest && citedEntry) {
    const citedRunId = (
      findFoldRunIds ??
      timelineTurnFoldRunIdsByEntryId({
        timelineEntries,
        latestRun,
        runningRunId,
        isWorking,
        runlessWorkActive,
        toolCallVisibility,
        revealedMessageId,
      })
    ).get(citedEntry.id);
    setCitationExpandedFor(citationRequest.key);
    if (citedRunId) {
      setExpandedRunIds((previous) =>
        previous.has(citedRunId) ? previous : new Set(previous).add(citedRunId),
      );
    }
    const citedAttempt = citedEntry.attempt;
    if (citedAttempt?.status === "superseded") {
      setExpandedAttemptIds((previous) =>
        previous.has(citedAttempt.id) ? previous : new Set(previous).add(citedAttempt.id),
      );
    }
  }
  const visibleExpandedRunIds =
    !activeFindRunId || paintedExpandedRunIds.has(activeFindRunId)
      ? paintedExpandedRunIds
      : new Set(paintedExpandedRunIds).add(activeFindRunId);

  const activeFindAttemptId = foundEntryId
    ? timelineEntries.find((entry) => entry.id === foundEntryId)?.attempt?.id
    : undefined;
  const [expandedFindAttemptId, setExpandedFindAttemptId] = useState<RunAttemptId | undefined>();
  if (expandedFindAttemptId !== activeFindAttemptId) {
    setExpandedFindAttemptId(activeFindAttemptId);
    if (activeFindAttemptId) {
      setExpandedAttemptIds((previous) =>
        previous.has(activeFindAttemptId) ? previous : new Set(previous).add(activeFindAttemptId),
      );
    }
  }
  const visibleExpandedAttemptIds =
    activeFindAttemptId && !paintedExpandedAttemptIds.has(activeFindAttemptId)
      ? new Set(paintedExpandedAttemptIds).add(activeFindAttemptId)
      : paintedExpandedAttemptIds;

  const isVisiblePendingApproval = (approval: PendingApproval) =>
    !heldApprovalRequestIds?.has(approval.requestId);
  const pendingApprovalRequestIds = new Set(
    pendingApprovals.filter(isVisiblePendingApproval).map((approval) => approval.requestId),
  );
  const {
    workspace: questionsWorkspace,
    loading: questionsLoading,
    corrections,
  } = useTimelineQuestions(
    citationThreadRef,
    timelineEntries.some(
      (entry) =>
        entry.kind === "thread-questions" ||
        (entry.kind === "message" &&
          citationThreadRef !== null &&
          citationThreadRef.environmentId === activeThreadEnvironmentId &&
          localQuestionAnswers(entry, citationThreadRef.threadId).length > 0),
    ),
  );
  const wokenQuestionAt = new Map(
    (questionsWorkspace?.questions ?? []).flatMap((question) =>
      // A woken card snoozed again stays where it woke.
      !corrections.has(question.id) &&
      (question.state === "open" || question.state === "deferred") &&
      question.wokenAt !== undefined
        ? [[question.id, question.wokenAt] as const]
        : [],
    ),
  );
  const findRevealKey = foundEntryId ? `${findNavigationId}:${foundEntryId}` : null;
  const [openedFindGroupFor, setOpenedFindGroupFor] = useState<string | null>(null);
  const revealWorkEntryId = openedFindGroupFor === findRevealKey ? undefined : foundEntryId;
  // The live line's place outlasts its turn, until the reader has scrolled away from it.
  const [liveLine, setLiveLine] = useState<LiveLinePlace | null>(null);
  const nextLiveLine = inFlow
    ? null
    : nextLiveLinePlace(liveLine, { list: listIdentityKey, isWorking, runId: runningRunId });
  if (nextLiveLine !== liveLine) setLiveLine(nextLiveLine);
  const rawRows = useIncrementalTimelineRows(`${listIdentityKey}\0${workspaceRoot ?? ""}`, {
    timelineEntries,
    pendingApprovalRequestIds,
    discussingApprovalRequestId: discussingApproval?.requestId ?? null,
    latestRun,
    runTimes,
    runningRunId,
    expandedRunIds: visibleExpandedRunIds,
    expandedAttemptIds: visibleExpandedAttemptIds,
    expandedWorkGroupIds,
    revealWorkEntryId,
    isWorking,
    keepsLiveLine: liveLine !== null,
    runlessWorkActive,
    activeTurnStartedAt,
    turnDiffSummaries,
    supportsConversationRollback,
    threadStartCheckpointAvailable,
    availableRevertTurnCounts,
    worktreeSetup,
    toolCallVisibility,
    revealedMessageId,
    wokenQuestionAt,
  });
  const visibleRows = useStableRows(rawRows, listIdentityKey);
  const foundGroup = revealWorkEntryId
    ? visibleRows.find(
        (row) =>
          row.kind === "work" &&
          row.isExpandedToolGroup &&
          timelineRowShowsEntry(row, revealWorkEntryId),
      )
    : undefined;
  if (foundGroup) {
    // From here the group is one the reader opened, so they can close it again.
    setOpenedFindGroupFor(findRevealKey);
    setExpandedWorkGroupIds((previous) =>
      new Set(previous).add(foundGroup.id.slice(0, -":details".length)),
    );
  }
  const trackedAsks = useTrackedAsks(useStartedThreadRef(citationThreadRef));
  const mathEnabled = useClientSettings((settings) => settings.mathRenderingEnabled);
  const answerPassages = citationThreadRef
    ? matchVisibleAnswerPassages(visibleRows, trackedAsks, citationThreadRef.threadId)
    : [];
  const rows = citationThreadRef
    ? placeTimelineAnswers(
        visibleRows,
        answerPassages,
        citationThreadRef.threadId,
        inlineSideChats,
        mathEnabled,
      )
    : visibleRows;
  const waitingReferences = useWaitingReferences(rows);
  // A list read before its questions loaded is a different list, so their first placement on
  // opening a thread is not taken for a move.
  useRecordRelocatedRows(
    rows,
    rowPlacement,
    `${listIdentityKey}\0${questionsWorkspace ? "questions" : ""}`,
  );
  const matchedApprovalRequestIds = new Set<string>();
  for (const row of pendingApprovalRequestIds.size > 0 ? rows : []) {
    const entries =
      row.kind === "work" ? row.groupedEntries : row.kind === "work-live" ? [row.entry] : [];
    for (const entry of entries) {
      const item = entry.projectedItem?.item;
      if (item?.type === "approval_request") matchedApprovalRequestIds.add(item.requestId);
    }
  }
  const unmatchedPendingApprovals = pendingApprovals.filter(
    (approval) =>
      isVisiblePendingApproval(approval) && !matchedApprovalRequestIds.has(approval.requestId),
  );
  const minimapItems = insertInlineSideChatMinimapItems(
    mergeUnloadedUserTurns(deriveTimelineMinimapItems(rows), userTurns),
    rows,
    inlineSideChatMarkers,
  );
  const markedMinimapItems = branchOriginMessageIds?.size
    ? minimapItems.map((item) => ({
        ...item,
        branchOrigin: item.branchOrigin || branchOriginMessageIds.has(item.id),
      }))
    : minimapItems;
  const minimapRowIndices = minimapItems.map((item) => item.rowIndex);
  const bookmarksSupported = useMessageBookmarksSupported(citationThreadRef?.environmentId ?? null);
  const railBookmarks = orderBookmarks(
    useThreadFollowUpList(
      onRevealBookmark && bookmarksSupported && !inFlow ? citationThreadRef : null,
    ).filter((bookmark) => bookmark.sourceGone !== true),
  );
  // Only a thread with bookmarks pays for placing them.
  const minimapTurnTimes =
    railBookmarks.length > 0
      ? timelineMinimapItemTimes(markedMinimapItems, rows, userTurns)
      : NO_TURN_TIMES;
  const restoreRowIndex =
    restoringThreadPosition && rememberedPosition?.atEnd === false
      ? rows.findIndex((row) => row.id === rememberedPosition.rowId)
      : -1;
  const restoringAlwaysRender =
    restoringThreadPosition && restoreRowIndex >= 0 ? { indices: [restoreRowIndex] } : undefined;
  const showsEmptyState =
    rows.length === 0 &&
    unmatchedPendingApprovals.length === 0 &&
    !isWorking &&
    parentThreadLink === null &&
    historyControls === undefined &&
    footer === null &&
    syncStatus === null;
  const [findListReady, setFindListReady] = useState(false);
  const [listOpening, setListOpening] = useState<TimelineListOpening>(() =>
    nextListOpening({ mounted: false }, !showsEmptyState, listIdentityKey),
  );
  const nextOpening = nextListOpening(listOpening, !showsEmptyState, listIdentityKey);
  if (nextOpening !== listOpening) setListOpening(nextOpening);
  const listOpenedOn = nextOpening.mounted ? nextOpening.identity : null;
  const viewportRef = useRef<TimelineViewport | null>(null);
  // An in-flow timeline, such as an inline side chat, has no list of its own to scroll.
  const inFlowTranscriptRef = useRef<HTMLDivElement | null>(null);
  const navigateTimeline = () => viewportRef.current?.navigate({ releasesFollow: true });
  const revealRow = (index: number, request: TimelineHistorySearchRequest<MessagesTimelineRow>) => {
    const { afterScroll, jumpIfUnbuffered } = request;
    if (index < 0) return false;
    if (inFlow) {
      const shown = revealInFlowRow(
        inFlowTranscriptRef.current,
        rows[index]!.id,
        null,
        TIMELINE_MINIMAP_TARGET_OFFSET,
      );
      if (shown) afterScroll?.(rows[index]!);
      return shown;
    }
    // A list that is not mounted cannot show the row, so the reveal reports failure.
    const list = listRef.current;
    if (!list) return false;
    const { startBuffered, endBuffered } = list.getState();
    const jump = jumpIfUnbuffered && (index < startBuffered || index > endBuffered);
    navigateTimeline();
    const row = rows[index]!;
    const rowId = row.id;
    let navigatedAway = false;
    const stopListening = viewportRef.current?.subscribe(() => {
      navigatedAway = true;
    });
    void list
      .scrollToIndex({
        index,
        animated: !jump && !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
        viewOffset: TIMELINE_MINIMAP_TARGET_OFFSET,
      })
      .then(() => {
        stopListening?.();
        // Holds the row while cards above it fill in, unless a later move has replaced this one.
        if (!navigatedAway) list.anchorVisibleContent({ key: rowId });
        afterScroll?.(row);
      });
    return true;
  };
  const stopHistoryJump = () => {
    if (loadingRememberedRow) abandonPosition(listIdentityKey);
    const entryId = historyControls?.jump?.throughEntryId;
    if (entryId === undefined) return;
    if (activeFindMatch?.entryId === entryId) leaveThreadFindMatch(listIdentityKey);
    historyControls?.onStopJump(entryId);
  };
  const historySearch = useTimelineHistorySearch({
    key: routeThreadKey,
    rows,
    history: inFlow ? undefined : historyControls,
    reveal: revealRow,
  });
  const awaitsEntries = entriesFromMemory || (rows.length === 0 && hideEmptyPlaceholder);
  const cannotLoad = awaitsEntries && unreachable;
  const revealOrSearch = (
    request: TimelineHistorySearchRequest<MessagesTimelineRow>,
    search = true,
  ) => {
    const index = request.locate(rows);
    if (index >= 0) {
      historySearch.cancel();
      return revealRow(index, request);
    }
    if (!search || !cannotLoad) return search && historySearch.start(request);
    toastManager.add({
      type: "warning",
      title: "This can't be loaded right now",
      description: "The computer this chat runs on can't be reached. Try again once it is back.",
    });
    return true;
  };
  const revealReady =
    !questionsLoading && (!awaitsEntries || cannotLoad) && !historyControls?.loading;
  const revealCount = revealReady ? rows.length + pendingApprovals.length : null;
  const revealListReady =
    inFlow === true ||
    cannotLoad ||
    (showsEmptyState
      ? !hideEmptyPlaceholder
      : findListReady && !restoringThreadPosition && !entriesFromMemory);
  useQuestionReveal(routeThreadKey, revealCount, revealListReady, (target, notFound, search) => {
    const approvalId = approvalRevealId(target);
    if (approvalId !== null) {
      if (!pendingApprovals.some(({ requestId }) => requestId === approvalId)) {
        // The thread's summary can know of an approval before its details arrive.
        const ref = parseScopedThreadKey(routeThreadKey);
        const waiting = ref && readThreadShell(ref)?.source.pendingRuntimeRequest?.id;
        if (waiting === approvalId) return false;
        notFound();
        return true;
      }
      const focusCard = () =>
        document
          .getElementById(pendingApprovalElementId(approvalId))
          ?.focus({ preventScroll: false });
      const locate = (list: ReadonlyArray<MessagesTimelineRow>) =>
        list.findIndex((row) => timelineRowHoldsApproval(row, approvalId));
      if (unmatchedPendingApprovals.some(({ requestId }) => requestId === approvalId)) {
        // Its card sits below the last row, which the end of the list brings into view.
        navigateTimeline();
        void listRef.current?.scrollToEnd({ animated: false }).then(focusCard);
        return true;
      }
      return revealOrSearch({ notFound, jumpIfUnbuffered: true, locate, afterScroll: focusCard });
    }
    const answered = answeredApprovalReveal(target);
    if (answered !== null) {
      const { requestId, itemId } = answered;
      const locate = (list: ReadonlyArray<MessagesTimelineRow>) => locateApproval(list, requestId);
      const askAgain = () => requestQuestionReveal(routeThreadKey, target, notFound);
      const closed = rows[locate(rows)];
      // A folded turn can hold a closed group of calls, so each opens before the next is looked for.
      if (
        closed?.kind === "turn-fold" ||
        closed?.kind === "work-toggle" ||
        closed?.kind === "work-live"
      ) {
        if (closed.kind === "turn-fold")
          setExpandedRunIds((existing) => new Set(existing).add(closed.runId));
        else setExpandedWorkGroupIds((existing) => new Set(existing).add(closed.groupId));
        requestAnimationFrame(askAgain);
        return true;
      }
      const found = revealOrSearch({
        notFound,
        jumpIfUnbuffered: true,
        throughEntryId: itemId ?? undefined,
        locate,
        afterScroll: (row) => {
          if (row.kind !== "work") {
            askAgain();
            return;
          }
          // The list did not know the height of a row that had just opened.
          requestAnimationFrame(() =>
            listRef.current
              ?.getScrollableNode()
              ?.querySelector(`[data-work-entry-id="${CSS.escape(itemId ?? "")}"]`)
              ?.scrollIntoView({ block: "center" }),
          );
        },
      });
      if (!found) notFound();
      return true;
    }
    const answer = parseAnswerReveal(target);
    const taskRef = taskRevealRef(target);
    const questionId = corrections.get(target)?.prior[0]?.id ?? target;
    return revealOrSearch(
      {
        notFound,
        jumpIfUnbuffered: answer === null && taskRef === null,
        throughEntryId: answer?.kind === "message" ? answer.id : undefined,
        locate: (list) =>
          list.findIndex((row) =>
            answer?.kind === "page"
              ? row.kind === "html-render" && row.htmlRender.attachmentId === answer.id
              : answer?.kind === "answer"
                ? row.kind === "thread-answer"
                  ? row.answerRef.id === answer.id && row.answerRef.n === answer.n
                  : row.kind === "message" &&
                    row.inlineAnswers?.passages.some(
                      (passage) => passage.id === answer.id && passage.n === answer.n,
                    ) === true
                : answer?.kind === "message"
                  ? row.kind === "message" && row.message.id === answer.id
                  : taskRef !== null
                    ? row.kind === "thread-tasks" && row.taskRefs.includes(taskRef)
                    : row.kind === "thread-questions" && row.questionIds.includes(questionId),
          ),
        ...(answer?.kind === "answer"
          ? {
              afterScroll: () => {
                const source = trackedAnswerCitationSource(answer.id, answer.n);
                const root = inFlowTranscriptRef.current ?? listRef.current?.getScrollableNode();
                root
                  ?.querySelector(
                    `[data-tracked-answer-reference="${CSS.escape(source)}"][data-answer-thread="${CSS.escape(routeThreadKey)}"]`,
                  )
                  ?.scrollIntoView({ block: "nearest", inline: "nearest" });
              },
            }
          : {
              // The scroll shows the row's first card; the asked one can sit further down in it.
              afterScroll: (row) => {
                if (row.kind !== "thread-questions" || row.questionIds.indexOf(questionId) < 1)
                  return;
                const root = inFlowTranscriptRef.current ?? listRef.current?.getScrollableNode();
                root
                  ?.querySelector(`#${CSS.escape(threadQuestionElementId(questionId))}`)
                  ?.scrollIntoView({ block: "center" });
              },
            }),
      },
      search,
    );
  });
  const loadedRowCount = awaitsEntries && !cannotLoad ? null : rows.length;
  useQuestionReferenceReveal(routeThreadKey, loadedRowCount, (target, notFound) => {
    const locate = (list: ReadonlyArray<MessagesTimelineRow>) =>
      list.findIndex((row) => row.kind === "message" && row.message.id === target.messageId);
    if (inFlow) {
      const index = locate(rows);
      return (
        index >= 0 &&
        revealInFlowRow(
          inFlowTranscriptRef.current,
          rows[index]!.id,
          target,
          TIMELINE_MINIMAP_TARGET_OFFSET,
        )
      );
    }
    return revealOrSearch({
      locate,
      notFound,
      throughEntryId: target.messageId,
      afterScroll: () =>
        scrollQuestionReferenceIntoRow(listRef.current, target, TIMELINE_MINIMAP_TARGET_OFFSET),
    });
  });
  // A thread whose search for the place ended before the reader saw it. Until they move in it,
  // where it stands is no place they chose.
  const unchosenPlaceRef = useRef<string | null>(null);
  const abandonPosition = useStableCallback((identity: string) => {
    if (viewportRef.current?.hasBeenSeen() === false) unchosenPlaceRef.current = identity;
    setPositionedThreadKey(identity);
  });
  const awaitFirstView = useStableCallback((identity: string) => {
    // Without a placeholder, an empty thread is one whose messages are still loading.
    viewportRef.current?.awaitFirstView(identity, rows.length > 0 || hideEmptyPlaceholder);
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- tells the scroll node, which every thread here shares, that it shows another one
  useLayoutEffect(() => {
    unchosenPlaceRef.current = null;
    awaitFirstView(listIdentityKey);
  }, [awaitFirstView, listIdentityKey]);
  const loadingRememberedRow = useRememberedRowHistory({
    identity: listIdentityKey,
    position:
      restoringThreadPosition && rememberedPosition?.atEnd === false && citationRequest === null
        ? rememberedPosition
        : undefined,
    rows,
    history: inFlow ? undefined : historyControls,
    viewportRef,
    onAbandoned: abandonPosition,
  });
  // Until the row is there the chat shows its end, and stays there when the reader ends the wait.
  const [endShownFor, setEndShownFor] = useState<string | null>(null);
  if (loadingRememberedRow) {
    if (endShownFor !== listIdentityKey) setEndShownFor(listIdentityKey);
  } else if (endShownFor !== null && restoreRowIndex >= 0) {
    setEndShownFor(null);
  }
  const historyJump =
    historyControls?.jump ??
    (loadingRememberedRow
      ? {
          throughEntryId: rememberedPosition?.throughEntryId ?? "",
          turnsAway: null,
          turnsLeft: null,
        }
      : undefined);
  const restoreReady = restoringThreadPosition && rows.length > 0;
  // Z: syncs LegendList's scroll position with which thread it shows. The list
  // is not keyed per thread and reports no "new data" event, and the restore
  // must land before paint, after LegendList's own layout effects applied the
  // new data. A citation request that arrives mid-restore takes over.
  const { findOpenAtOpening, findActiveAtOpening } = identityChanged
    ? { findOpenAtOpening: findOpen, findActiveAtOpening: findExpanded }
    : listState;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- restores LegendList's scroll position for the shown thread before paint, after the list's own layout
  useLayoutEffect(() => {
    const list = listRef.current;
    const viewport = viewportRef.current;
    if (!restoreReady || !list || !viewport) return;
    return startTimelinePositionRestore({
      list,
      viewport,
      listIdentityKey,
      listOpenedOn,
      rememberedPosition: loadingRememberedRow ? undefined : rememberedPosition,
      citationPending: citationRequest !== null,
      releaseForFind: findOpenAtOpening && !loadingRememberedRow,
      onPositioned: (identity) => {
        if (loadingRememberedRow) return;
        // The row may be missing here, or go again with the loaded entries.
        if (entriesFromMemory && rememberedPosition?.atEnd === false) return;
        setPositionedThreadKey(identity);
      },
      onAbandoned: abandonPosition,
    });
  }, [
    abandonPosition,
    citationRequest,
    entriesFromMemory,
    findOpenAtOpening,
    listIdentityKey,
    listOpenedOn,
    listRef,
    loadingRememberedRow,
    rememberedPosition,
    restoreReady,
    viewportRef,
  ]);

  const [timelineViewportElement, setTimelineViewportElement] = useState<HTMLDivElement | null>(
    null,
  );
  const {
    target: readyCitationRequest,
    positioning: citationPositioning,
    onListLoad: onCitationListLoad,
    alwaysRender: citationAlwaysRender,
  } = useAssistantCitationTarget({
    request: citationRequest,
    phase: citationRequest
      ? resolveCitationPhase({
          history: citationHistory,
          messageId: citationRequest.citation.messageId,
          entries: timelineEntries,
          rows,
        })
      : null,
    viewport: timelineViewportElement,
    inFlow,
    onManualNavigation: () => {
      navigateTimeline();
      // Scroll reports are ignored during a jump, and none may follow once it has landed.
      if (resolveTimelineIsAtEnd(listRef.current?.getState()) === false) onIsAtEndChange(false);
    },
  });
  const handleListLoad = () => {
    onCitationListLoad();
    setFindListReady(true);
  };
  const [minimapHasPersistentGutter, setMinimapHasPersistentGutter] = useState(false);
  // Every full-screen viewer reports false when it unmounts, so a row that leaves the list
  // while full screen releases its pin too.
  const onAppFullscreenChange = (rowId: string, fullscreen: boolean) => {
    setFullscreenAppRowId((current) => (fullscreen ? rowId : current === rowId ? null : current));
  };
  const selectedRowIds = useSelectedTimelineRowIds(timelineViewportElement);
  const findRowIndex = foundEntryId
    ? rows.findIndex((row) => timelineRowShowsEntry(row, foundEntryId))
    : -1;
  // Find measures a work row and the rows just above it before it scrolls, so it lands once.
  const foundWorkRows =
    rows[findRowIndex]?.kind === "work"
      ? rows.slice(Math.max(0, findRowIndex - FIND_PREMEASURED_ROWS), findRowIndex + 1)
      : [];
  const alwaysRenderIndices = [
    ...(restoringAlwaysRender?.indices ?? []),
    ...timelineRowSpanIndices(rows, selectedRowIds),
  ];
  // Screen readers can only reach headings in the DOM. Keeping the first and
  // last messages mounted lets heading navigation wrap to either end.
  const firstMessageRow = rows.find(isMessageRow);
  const lastMessageRow = rows.findLast(isMessageRow);
  const alwaysRenderKeys = [
    ...(firstMessageRow ? [firstMessageRow.id] : []),
    ...(lastMessageRow && lastMessageRow !== firstMessageRow ? [lastMessageRow.id] : []),
    ...(citationAlwaysRender?.keys ?? []),
    ...foundWorkRows.map((row) => row.id),
    ...(fullscreenAppRowId === null ? [] : [fullscreenAppRowId]),
    ...new Set(
      [...playingAudioRows].filter(([audio]) => audio.isConnected).map(([, rowId]) => rowId),
    ),
  ];
  const alwaysRender =
    alwaysRenderIndices.length === 0 && alwaysRenderKeys.length === 0
      ? undefined
      : {
          ...(alwaysRenderIndices.length === 0 ? {} : { indices: alwaysRenderIndices }),
          ...(alwaysRenderKeys.length === 0 ? {} : { keys: alwaysRenderKeys }),
        };
  const [minimapHitStripWidth, setMinimapHitStripWidth] = useState(0);
  const [minimapCurrentIndex, setMinimapCurrentIndex] = useState<number | null>(null);
  const [minimapAtEnd, setMinimapAtEnd] = useState(false);
  const handleAnchorReady = (info: { anchorIndex: number | undefined }) => {
    if (anchorMessageId !== null && info.anchorIndex !== undefined) {
      onAnchorReady(anchorMessageId, info.anchorIndex);
    }
  };
  const handleAnchorSizeChanged = (size: number) => {
    if (anchorMessageId !== null) {
      onAnchorSizeChanged(anchorMessageId, size);
    }
  };
  const anchoredEndSpaceConfig = resolveChatListAnchoredEndSpace(
    rows,
    anchorMessageId,
    (row) => (row.kind === "message" && row.message.role === "user" ? row.message.id : null),
    { anchorOffset: CHAT_TIMELINE_ANCHOR_OFFSET },
  );
  const anchoredEndSpace = anchoredEndSpaceConfig
    ? {
        ...anchoredEndSpaceConfig,
        onReady: handleAnchorReady,
        onSizeChanged: handleAnchorSizeChanged,
      }
    : undefined;
  const followsEndNow = useStableCallback(
    () =>
      liveFollowEnabled && !restoringThreadPosition && !citationPositioning && !anchoredEndSpace,
  );
  const describeOpening = useStableCallback(() => ({
    rows: rows.length,
    listLoaded: findListReady,
    remembered:
      rememberedPosition === undefined
        ? ("nothing" as const)
        : rememberedPosition.atEnd
          ? ("end" as const)
          : ("place" as const),
    rememberedOffset: Math.round(rememberedPosition?.scrollOffset ?? 0),
    rememberedRowFound: rows.some((row) => row.id === rememberedPosition?.rowId),
    restoring: restoringThreadPosition,
    following: liveFollowEnabled,
    find: findOpen === true,
    citation: citationRequest !== null,
    working: isWorking,
    moreHistory: historyControls?.hasMoreHistory === true,
  }));
  const hasRows = rows.length > 0;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- checks with timers that LegendList's opening scroll reached the thread's end
  useEffect(() => {
    const list = listRef.current;
    const viewport = viewportRef.current;
    if (inFlow || !hasRows || !list || !viewport) return;
    return ensureTimelineOpensAtEnd(list, viewport, followsEndNow, describeOpening);
  }, [
    describeOpening,
    followsEndNow,
    hasRows,
    inFlow,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Each thread the list shows opens anew.
    listIdentityKey,
    listRef,
    viewportRef,
  ]);
  const maintainVisibleContentPosition = {
    data: true,
    size: true,
  };

  const refreshMinimap = useStableCallback(() => {
    const state = listRef.current?.getState?.();
    if (restoringThreadPosition || state?.data !== rows) return;
    if (!state || minimapItems.length === 0) {
      return;
    }

    const firstBufferedIndex = state.startBuffered;
    const firstBufferedRow: HTMLElement | undefined =
      firstBufferedIndex == null ? undefined : state.elementAtIndex(firstBufferedIndex);
    const firstBufferedTop =
      firstBufferedIndex == null ? undefined : state.positionAtIndex(firstBufferedIndex);
    const viewport = listRef.current?.getScrollableNode() ?? undefined;
    // Cached row positions exclude the header and pending scroll adjustments.
    const scroll =
      firstBufferedRow && viewport && firstBufferedTop !== undefined
        ? firstBufferedTop +
          viewport.getBoundingClientRect().top -
          firstBufferedRow.getBoundingClientRect().top
        : state.scroll;
    const visibleRange = resolveTimelineMinimapVisibleRange({ ...state, scroll });
    for (const [index, item] of minimapItems.entries()) {
      const strip = minimapStripMap.get(item.id);
      const inView = isTimelineMinimapTurnVisible(
        item.rowIndex,
        minimapItems[index + 1]?.rowIndex,
        visibleRange.start,
        visibleRange.end,
      );
      const next = inView ? "true" : "false";
      // Avoid dirtying style state on every scroll tick for unchanged strips.
      if (strip && strip.dataset.inView !== next) {
        strip.dataset.inView = next;
      }
    }
    // Ignore rows ending within the offset minimap navigation leaves above its target, or
    // Next turn keeps retargeting the same row. 1px absorbs device-pixel scroll rounding.
    const currentInset = TIMELINE_MINIMAP_TARGET_OFFSET + 1;
    const currentRange = resolveTimelineMinimapVisibleRange({
      ...state,
      scroll: scroll + currentInset,
      scrollLength: state.scrollLength - currentInset,
    });
    const nextCurrentIndex = resolveTimelineMinimapCurrentIndex({
      visibleStart: currentRange.start,
      visibleEnd: currentRange.end,
      rowIndices: minimapRowIndices,
    });
    setMinimapCurrentIndex((current) =>
      current === nextCurrentIndex ? current : nextCurrentIndex,
    );
    // The exact bottom, not the follow re-arm zone: Next can still scroll inside that zone.
    setMinimapAtEnd(
      viewport !== undefined &&
        viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 1,
    );
  });

  const minimapRefreshFrameRef = useRef<number | null>(null);
  const scheduleMinimapRefresh = useStableCallback(() => {
    if (minimapRefreshFrameRef.current !== null) return;
    // LegendList recycles row containers before React commits their positions.
    minimapRefreshFrameRef.current = requestAnimationFrame(() => {
      minimapRefreshFrameRef.current = null;
      refreshMinimap();
    });
  });

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the minimap skips refreshes until the restore commits, and the restore can land without a scroll event
  useLayoutEffect(() => {
    if (!restoringThreadPosition) scheduleMinimapRefresh();
  }, [restoringThreadPosition, scheduleMinimapRefresh]);

  // The measurement the last remember wrote, so a follow release can rewrite
  // it without reading render state from a listener.
  const lastRememberedRef = useRef<{
    readonly data: unknown;
    readonly threadKey: string;
    readonly position: Parameters<typeof rememberTimelinePosition>[1];
  } | null>(null);
  const rememberPosition = (followingEnd: boolean) => {
    const state = listRef.current?.getState?.();
    if (restoringThreadPosition || state?.data !== rows) return;
    const isAtEnd = resolveTimelineIsAtEnd(state);
    let remembered = true;
    if (unchosenPlaceRef.current === listIdentityKey) return { isAtEnd, remembered };
    const position = state.data.length ? resolveWorkGroupScrollAnchor(state) : undefined;
    if (position && isAtEnd !== undefined) {
      const index = state.indexByKey(position.rowId);
      const row = index === undefined ? undefined : state.elementAtIndex(index);
      remembered = row != null;
      const element = listRef.current?.getScrollableNode();
      if (row && element) {
        const measured = {
          ...position,
          rowCreatedAt: rows[index!]?.createdAt ?? undefined,
          throughEntryId: userMessageAtOrBefore(rows, index!),
          offsetWithinRow: element.getBoundingClientRect().top - row.getBoundingClientRect().top,
          scrollOffset: element.scrollTop,
          atEnd: isAtEnd,
          disclosures: {
            runs: paintedExpandedRunIds,
            workGroups: paintedExpandedWorkGroupIds,
            attempts: paintedExpandedAttemptIds,
            workGroupState: workGroupViewState,
          },
        };
        lastRememberedRef.current = { data: rows, threadKey: positionKey, position: measured };
        rememberTimelinePosition(positionKey, measured, followingEnd);
      }
    }
    return { isAtEnd, remembered };
  };
  // A follow release without a scroll after it would leave the position
  // remembered as following.
  const rememberReleasedPosition = () => {
    const last = lastRememberedRef.current;
    if (last && listRef.current?.getState().data === last.data) {
      rememberTimelinePosition(last.threadKey, last.position, false);
    }
  };

  const rememberDrawnPlace = useStableCallback(
    () => rememberPosition(liveFollowEnabled && !anchoredEndSpace)?.remembered !== false,
  );
  const releaseLiveLine = useStableCallback(() => {
    const view = listRef.current?.getScrollableNode();
    if (
      liveLine !== null &&
      !isWorking &&
      !liveFollowEnabled &&
      view &&
      view.scrollHeight - view.clientHeight - view.scrollTop > LIVE_LINE_MAX_KEPT_HEIGHT
    ) {
      setLiveLine(null);
    }
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- a turn can end while the reader is scrolled away, and no scroll follows
  useLayoutEffect(releaseLiveLine, [isWorking, releaseLiveLine]);
  const handleScroll = () => {
    if (viewportRef.current?.scrollbarHeld() && viewportRef.current.hasBeenSeen()) {
      unchosenPlaceRef.current = null;
    }
    if (restoringThreadPosition || listRef.current?.getState?.().data !== rows) return;
    const place = rememberPosition(liveFollowEnabled && !anchoredEndSpace);
    if (place?.isAtEnd !== undefined && !citationPositioning) {
      onIsAtEndChange(place.isAtEnd);
    }
    // A jump gets to its place before the rows there are drawn, and may be the last scroll.
    if (place?.remembered === false) retryEachFrame(rememberDrawnPlace, 10);
    scheduleMinimapRefresh();
    releaseLiveLine();
  };

  const pendingHistoryRequest = useRef<{ readonly threadKey: string } | null>(null);
  const historyCursor = historyControls?.historyCursor;
  const historyLoading = historyControls?.loading;
  const historyError = historyControls?.error;
  const syncHistoryScroll = useEffectEvent(
    (snapshot: {
      readonly threadKey: string;
      readonly loading: boolean | undefined;
      readonly cursor: string | null | undefined;
      readonly error: string | null | undefined;
      readonly restoring: boolean;
    }) => {
      if (
        snapshot.loading !== true ||
        pendingHistoryRequest.current?.threadKey !== snapshot.threadKey
      ) {
        pendingHistoryRequest.current = null;
      }
      viewportRef.current?.resetUserScrollIntent();
    },
  );
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- inputs from before a restore or page transition must not drive its scroll corrections
  useLayoutEffect(() => {
    syncHistoryScroll({
      threadKey: listIdentityKey,
      loading: historyLoading,
      cursor: historyCursor,
      error: historyError,
      restoring: restoringThreadPosition,
    });
  }, [historyCursor, historyError, historyLoading, listIdentityKey, restoringThreadPosition]);
  const prefetchEarlierHistory = useStableCallback((scrollNode: HTMLElement) => {
    if (
      pendingHistoryRequest.current !== null ||
      !historyControls?.hasMoreHistory ||
      historyControls.loading ||
      historyControls.error !== null ||
      historyControls.historyCursor === null ||
      restoringThreadPosition ||
      !findListReady ||
      findActive ||
      citationPositioning ||
      listRef.current?.getState().data !== rows ||
      scrollNode.scrollTop > scrollNode.clientHeight / 2
    ) {
      return;
    }
    const request = { threadKey: listIdentityKey };
    pendingHistoryRequest.current = request;
    viewportRef.current?.resetUserScrollIntent();
    const settle = () => {
      if (pendingHistoryRequest.current !== request) return;
      pendingHistoryRequest.current = null;
      viewportRef.current?.resetUserScrollIntent();
    };
    void historyControls.onLoadEarlier().then(settle, settle);
  });
  const measureTimelineGutter = (viewportElement: HTMLElement) => {
    const viewportWidth = viewportElement.getBoundingClientRect().width;
    const contentWidth =
      viewportElement.querySelector<HTMLElement>("[data-timeline-root]")?.getBoundingClientRect()
        .width ?? viewportWidth;
    const nextHasPersistentGutter = resolveTimelineMinimapHasPersistentGutter(
      viewportWidth,
      contentWidth,
    );
    setMinimapHasPersistentGutter((current) =>
      current === nextHasPersistentGutter ? current : nextHasPersistentGutter,
    );
    setMinimapHitStripWidth(resolveTimelineMinimapHitStripWidth(viewportWidth, contentWidth));
  };
  // Rows added, removed or rewrapped (chat width) change the content size,
  // which moves the scroll position, the overflow, and the content lane width.
  const handleContentSizeChanged = useStableCallback((laidOutData: unknown) => {
    // The first laid-out content of a newly shown thread ends its settling; a
    // frame the previous thread scheduled laid out the previous thread's rows.
    if (laidOutData === rows) {
      setSettlingListIdentity((current) => (current === listIdentityKey ? null : current));
    }
    handleScroll();
  });
  // The content lane only changes width with the viewport or the chat width
  // setting, never with streamed content; measuring per content frame would
  // force a layout on every chunk.
  const measuredLaneWidthRef = useRef<number | null>(null);
  const observeLaneWidth = (lane: HTMLDivElement | null) => {
    if (!lane || inFlow) return;
    return observeResize(lane, (entries) => {
      const width = entries.at(-1)?.contentRect.width;
      if (width === undefined || width === measuredLaneWidthRef.current) return;
      measuredLaneWidthRef.current = width;
      const viewportElement = lane.closest<HTMLElement>("[data-assistant-citation-viewport]");
      if (viewportElement) measureTimelineGutter(viewportElement);
    });
  };
  const attachTimelineViewportElement = (viewportElement: HTMLDivElement | null) => {
    setTimelineViewportElement(viewportElement);
    if (!viewportElement) return;
    if (inFlow) return () => setTimelineViewportElement(null);
    const stopObserving = observeResize(viewportElement, () => {
      measureTimelineGutter(viewportElement);
      scheduleMinimapRefresh();
    });
    return () => {
      stopObserving();
      setTimelineViewportElement(null);
    };
  };

  // Built from props after the last hook so the compiler can memoize the row context; a map
  // made before a hook would rebuild it, and re-render every row, on each streamed update.
  const pendingApprovalsByRequestId = new Map(
    pendingApprovals
      .filter(isVisiblePendingApproval)
      .map((approval) => [approval.requestId, approval]),
  );
  const sharedState: TimelineRowSharedState = {
    pendingApprovals: pendingApprovalsByRequestId,
    approvalStatuses,
    discussingApproval,
    respondingRequestIds,
    canOperateThread,
    onRespondToApproval,
    citationRequest: readyCitationRequest,
    onReplyToResponse,
    inlineSideChats,
    stableSideChatRunIds,
    commentsEnabled,
    listRef,
    timestampFormat,
    routeThreadKey,
    threadRef: citationThreadRef,
    questionCorrections: corrections,
    markdownCwd,
    resolvedTheme,
    workspaceRoot,
    skills,
    runs,
    activeThreadEnvironmentId,
    onRevertToTurnCount,
    onRunShellCommand,
    findActive,
    onImageExpand,
    onFileOpen,
    onUseArtifactTemplate,
    onSendAppMessage,
    onAppFullscreenChange,
    onFileDownload,
    openPullRequest,
    onOpenToolDiff,
    onOpenTurnDiff,
    onOpenThread,
    renderHtmlRender,
    turnItemSource,
    workflowOpening,
    onForkFromRun,
    rewindToReply,
    onToggleTurnFold,
    onToggleAttemptFold,
    onToggleWorkGroup,
    onToggleWorkEntry: (anchorKey, collapsed, entryId) => {
      preserveDisclosurePosition(anchorKey, collapsed ? undefined : { entryId });
      if (collapsed) followAgainAfterClosing();
    },
    onWorkEntryContentReady: (anchorKey, entryId) => {
      const pending = disclosureRevealRef.current;
      if (
        !pending ||
        pending.identity !== listIdentityKey ||
        (pending.contentKey === undefined
          ? pending.key !== anchorKey || pending.entryId !== entryId
          : pending.contentKey !== anchorKey)
      )
        return;
      pending.ready = pending.contentKey === undefined;
      scheduleDisclosureReveal();
    },
    onCancelWorktreeSetup: onCancelWorktreeSetup ?? null,
    retryableWorkspacePreparationRunIds,
    onRetryWorkspacePreparation: onRetryWorkspacePreparation ?? null,
    onWorktreeSetupWorkLocally: onWorktreeSetupWorkLocally ?? null,
    onOpenWorktreeSetupTerminal: onOpenWorktreeSetupTerminal ?? null,
    workGroupViewState,
    foundWorkEntry: foundEntryId
      ? { entryId: foundEntryId, navigationId: findNavigationId }
      : undefined,
    waitingReferences,
  };
  const compactionAwaitingRow =
    isCompacting &&
    !rows.some(
      (row) =>
        (row.kind === "context-compaction" && row.active) ||
        (row.kind === "working" && row.compacting),
    );
  const backgroundWorktreeSetup =
    worktreeSetup !== null &&
    worktreeSetup.phase === "running" &&
    worktreeSetupAgentStarted(worktreeSetup) &&
    latestRun?.startedAt != null
      ? worktreeSetup
      : null;
  const activityState: TimelineRowActivityState = {
    liveLineTurn: liveLine?.turn ?? null,
    isWorking,
    isCompacting: compactionAwaitingRow,
    isRevertingCheckpoint,
    backgroundWorktreeSetup,
    awaitingUser: awaitingUser !== null,
    turnBlockedOnUser,
    isPreparingWorktree,
    providerStartingLabel,
    latestRunId: latestRun?.runId ?? null,
    liveAnswerPreview:
      isWorking && toolCallVisibility === "zen" ? liveAnswerPreview(timelineEntries) : null,
  };
  // Mounted in both the empty and filled timeline so a thread's first turn
  // starts from a baseline instead of a fresh, silent region.
  const activityAnnouncer = (
    <ThreadActivityAnnouncer
      threadKey={announceTurnStatus ? listIdentityKey : null}
      status={awaitingUser ?? (isWorking ? "working" : "idle")}
      requestId={awaitingRequestId}
      runId={announcedRun?.runId ?? null}
      runStatus={announcedRun?.status ?? null}
      reactionOnly={announcedRunReactionOnly}
      detailBehind={detailBehindShell}
      level={screenReaderAnnouncements}
      entries={screenReaderAnnouncements === "status" ? EMPTY_TIMELINE_ENTRIES : timelineEntries}
      workspaceRoot={workspaceRoot}
    />
  );
  const listHeaderLeadingContent = inFlow ? null : parentThreadLink === null ? (
    topFadeEnabled ? (
      TIMELINE_LIST_FADE_HEADER
    ) : (
      TIMELINE_LIST_HEADER
    )
  ) : (
    <div className="messages-timeline-row-frame">
      <div className="chat-content-lane pt-1 sm:pt-2">
        <TimelineSystemDivider
          label={parentThreadLink.sideChat ? "Context from" : "Subagent of"}
          detail={
            parentThreadLink.environmentLabel === undefined
              ? parentThreadLink.title
              : `${parentThreadLink.title} on ${parentThreadLink.environmentLabel}`
          }
          icon={parentThreadLink.sideChat ? MessagesSquareIcon : BotIcon}
          {...(parentThreadLink.open === undefined
            ? {}
            : {
                actionLabel: parentThreadLink.actionLabel ?? "Open parent thread",
                onAction: parentThreadLink.open,
              })}
        />
      </div>
    </div>
  );
  const listHeader = (
    <>
      {findOpen ? <div style={{ height: THREAD_FIND_BAR_RESERVED_HEIGHT }} /> : null}
      {parentThreadLink === null ? listHeaderLeadingContent : null}
      {historyControls ? <TimelineHistoryControl {...historyControls} /> : null}
      {parentThreadLink !== null ? listHeaderLeadingContent : null}
      {inlineBranchHeader ? (
        <div className="messages-timeline-row-frame">
          <div className="chat-content-lane">{inlineBranchHeader}</div>
        </div>
      ) : null}
    </>
  );

  // Rows keep some folds to themselves, such as "Show full message". Hold the row before one opens
  // or closes, or a list at its end follows the new end and drags the reader along. The hold lasts
  // only while the row keeps the reader away from the end.
  const holdRowOfDisclosure = useStableCallback((event: MouseEvent) => {
    const control =
      event.target instanceof Element
        ? event.target.closest("[aria-expanded]:not([aria-haspopup]), summary")
        : null;
    const row = control?.closest<HTMLElement>("[data-timeline-row-id]");
    if (!row?.dataset.timelineRowId) return;
    const viewport: HTMLElement | null = listRef.current?.getScrollableNode() ?? null;
    if (!viewport) return;
    const fromEnd = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
    const heightBefore = row.getBoundingClientRect().height;
    preserveDisclosurePosition(row.dataset.timelineRowId);
    // Judging by the row alone, an answer that has grown meanwhile does not count as the reader
    // being away from the end.
    scheduleRowHoldCheck(() => {
      if (readListIdentity() !== listIdentityKey) return;
      const grown = row.getBoundingClientRect().height - heightBefore;
      if (fromEnd + grown > 1) rowHoldRef.current = { thread: listIdentityKey, closed: false };
      else endRowHold();
    });
  });
  const canvas = useChatCanvas();
  const registerTimeline = canvas?.registerTimeline;
  // Stable so the list attaches once per mount, not on every render.
  const setTimelineList = useStableCallback((list: LegendListRef | null) => {
    listRef.current = list;
    const scrollNode: HTMLElement | null = list?.getScrollableNode() ?? null;
    registerTimeline?.(scrollNode);
    const viewport = scrollNode
      ? attachTimelineViewport(
          scrollNode,
          (frame) => {
            const rowId =
              frame.closest<HTMLElement>("[data-timeline-row-id]")?.dataset.timelineRowId;
            if (rowId && list) {
              list.cancelScroll();
              list.anchorVisibleContent({ key: rowId });
            }
          },
          () => prefetchEarlierHistory(scrollNode),
        )
      : null;
    viewportRef.current = viewport;
    awaitFirstView(listIdentityKey);
    // Subscribed first, so a movement that ends a search is not taken for one after it.
    viewport?.subscribe(() => {
      unchosenPlaceRef.current = null;
    });
    const detachViewport = viewport ? onViewportAttach?.(viewport) : undefined;
    const stopRememberingRelease = viewport?.onFollowReleased(rememberReleasedPosition);
    const stopDisclosureNavigation = viewport?.subscribe(() => {
      disclosureRevealRef.current = null;
      disclosureTransition.current?.skipTransition();
    });
    // Capturing, so it runs before the control's own handler changes the row.
    scrollNode?.addEventListener("click", holdRowOfDisclosure, true);
    // LegendList lays rows out from layout effects; the next frame sees them settled.
    const contentSize: { frame: number | null; data: unknown } = { frame: null, data: null };
    const scheduleContentSizeChanged = () => {
      if (!list) return;
      const laidOutData = list.getState().data;
      if (contentSize.frame !== null) {
        if (contentSize.data === laidOutData) return;
        cancelAnimationFrame(contentSize.frame);
      }
      contentSize.data = laidOutData;
      contentSize.frame = requestAnimationFrame(() => {
        contentSize.frame = null;
        handleContentSizeChanged(laidOutData);
        revealExpandedDisclosure();
        endRowHoldAtEnd();
      });
    };
    const stopListeningToContentSize = list
      ?.getState()
      .listen("totalSize", () => scheduleContentSizeChanged());
    scheduleContentSizeChanged();
    return () => {
      scrollNode?.removeEventListener("click", holdRowOfDisclosure, true);
      endRowHoldCheck();
      stopListeningToContentSize?.();
      stopRememberingRelease?.();
      stopDisclosureNavigation?.();
      disclosureTransition.current?.skipTransition();
      if (contentSize.frame !== null) cancelAnimationFrame(contentSize.frame);
      if (disclosureRevealFrameRef.current !== null) {
        cancelAnimationFrame(disclosureRevealFrameRef.current);
        disclosureRevealFrameRef.current = null;
      }
      detachViewport?.();
      viewport?.dispose();
      if (viewportRef.current === viewport) viewportRef.current = null;
      if (minimapRefreshFrameRef.current !== null) {
        cancelAnimationFrame(minimapRefreshFrameRef.current);
        minimapRefreshFrameRef.current = null;
      }
      listRef.current = null;
      registerTimeline?.(null);
    };
  });

  useThreadFindPositionReader({
    threadKey: listIdentityKey,
    navigate: navigateTimeline,
    timelineViewportElement,
    findFoldRunIds,
    timelineEntries,
    latestRun,
    runningRunId,
    isWorking,
    runlessWorkActive,
    toolCallVisibility,
    rows,
    contentInsetEndAdjustment,
  });

  const loadWork = useAtomCommand(threadEnvironment.loadEarlierHistory, { reportFailure: false });
  const loadDeferredWork = async (workAnchorId: string) =>
    citationThreadRef &&
    loadWork({
      environmentId: citationThreadRef.environmentId,
      input: { threadId: citationThreadRef.threadId, workAnchorId },
    });
  useThreadFindNavigation({
    threadKey: routeThreadKey,
    // Find reveals its match only after the opening restore settles; both
    // scroll the list directly, so the restore would otherwise pull it back.
    listReady: findListReady && !restoringThreadPosition,
    historyControls,
    entries: timelineEntries,
    container: timelineViewportElement,
    query: normalizedFindQuery,
    match: activeFindMatch,
    navigationId: findNavigationId,
    rowIndex: findRowIndex,
    premeasured: foundWorkRows.length > 0,
    deferredWorkItemId,
    loadDeferredWork,
    listRef,
    contentInsetEndAdjustment,
  });

  // LegendList moves rows one commit late; per-row providers prevent thread context leaks.
  const onAudioPlaybackChange = (rowId: string, event: SyntheticEvent) => {
    const audio = event.target;
    if (!(audio instanceof HTMLAudioElement)) return;
    setPlayingAudioRows((current) => {
      const playing = !audio.paused && !audio.ended;
      if (playing === current.has(audio)) return current;
      const next = new Map(current);
      if (playing) next.set(audio, rowId);
      else next.delete(audio);
      return next;
    });
  };
  const onAudioUnmount = useStableCallback((audio: HTMLAudioElement) => {
    setPlayingAudioRows((current) => {
      if (!current.has(audio)) return current;
      const next = new Map(current);
      next.delete(audio);
      return next;
    });
  });
  const renderItem = ({ item }: { item: MessagesTimelineRow }) => (
    <TimelineRowCtx value={sharedState}>
      <div
        className="messages-timeline-row-frame"
        onPlayCapture={(event) => onAudioPlaybackChange(item.id, event)}
        onPauseCapture={(event) => onAudioPlaybackChange(item.id, event)}
        onEndedCapture={(event) => onAudioPlaybackChange(item.id, event)}
      >
        <div
          ref={observeLaneWidth}
          className="chat-content-lane overflow-x-clip"
          data-timeline-root="true"
        >
          <AudioPreviewUnmountContext value={onAudioUnmount}>
            {item.kind === "context-archive" ? (
              <div data-timeline-row-id={item.id}>
                {renderContextArchive?.(item, () => toggleArchive(item))}
              </div>
            ) : (
              <TimelineRowContent row={item} />
            )}
          </AudioPreviewUnmountContext>
        </div>
      </div>
    </TimelineRowCtx>
  );
  const listExtraData = { identity: listIdentityKey, rowCount: rows.length, sharedState };
  const timelineListFooter = (
    <TimelineListFooter
      composerInset={anchoredEndSpace ? 0 : contentInsetEndAdjustment}
      onGrow={inFlow ? undefined : onFooterGrow}
      onFitsChange={setFooterFitsInPlace}
      syncStatus={syncStatus}
    >
      {footer}
      {unmatchedPendingApprovals.length > 0 ? (
        <TimelineRowCtx value={sharedState}>
          <div className="messages-timeline-row-frame">
            <div className="chat-content-lane overflow-x-clip" data-timeline-root="true">
              <WorkLogBlock>
                {unmatchedPendingApprovals.map((approval) => (
                  <TimelinePendingApprovalRow
                    key={approval.requestId}
                    approval={approval}
                    status="waiting"
                  />
                ))}
              </WorkLogBlock>
            </div>
          </div>
        </TimelineRowCtx>
      ) : null}
    </TimelineListFooter>
  );

  const maintainScrollAtEnd =
    citationPositioning ||
    (restoringThreadPosition && rememberedPosition?.atEnd === false && !loadingRememberedRow) ||
    anchoredEndSpace ||
    !liveFollowEnabled ||
    fullscreenAppRowId !== null
      ? false
      : isWorking && !prefersReducedMotion && settlingListIdentity === null
        ? TIMELINE_MAINTAIN_SCROLL_AT_END_SMOOTH
        : TIMELINE_MAINTAIN_SCROLL_AT_END;

  const forwardMinimapWheel = (event: WheelEvent) => {
    const scrollNode = listRef.current?.getScrollableNode();
    if (scrollNode) forwardWheelToTimeline(event, scrollNode);
  };

  if (showsEmptyState) {
    if (inFlow) return activityAnnouncer;
    if (hideEmptyPlaceholder) {
      return (
        <>
          {activityAnnouncer}
          <div className="h-full min-h-0 bg-background" data-timeline-loading="true" />
        </>
      );
    }
    return (
      <>
        {activityAnnouncer}
        <div
          className="flex h-full items-center justify-center ps-(--chat-lane-inset-start) pe-(--chat-lane-inset-end)"
          style={{ paddingBottom: emptyPlaceholderInset }}
        >
          <p className="text-sm text-muted-foreground">Send a message to start the conversation.</p>
        </div>
      </>
    );
  }

  return (
    <>
      {activityAnnouncer}
      <MarkdownFindContext value={findActive}>
        <TimelineRowActivityCtx value={activityState}>
          <TooltipScrollDismissArea
            ref={attachTimelineViewportElement}
            className={inFlow ? "relative min-w-0" : "relative h-full min-h-0"}
            data-timeline-transition-scope={inFlow ? undefined : ""}
            data-assistant-citation-viewport="true"
          >
            {onCiteAssistantText && citationThreadRef ? (
              <AssistantSelectionToolbar
                viewport={timelineViewportElement}
                inFlow={inFlow}
                threadRef={citationThreadRef}
                onCite={onCiteAssistantText}
                onBranch={commentsEnabled ? undefined : onBranchAssistantText}
                commentsEnabled={commentsEnabled === true}
              />
            ) : null}
            {commentsEnabled && citationThreadRef ? (
              <CommentComposer threadRef={citationThreadRef} />
            ) : null}
            {historyJump ? (
              <TimelineHistoryJump
                jump={historyJump}
                showAtOnce={loadingRememberedRow}
                viewportRef={viewportRef}
                top={findOpen ? THREAD_FIND_BAR_RESERVED_HEIGHT + 12 : 12}
                onStop={stopHistoryJump}
              />
            ) : null}
            {inFlow ? (
              <div data-inline-side-chat-transcript ref={inFlowTranscriptRef}>
                {listHeader}
                {rows.map((item) => (
                  <Fragment key={item.id}>{renderItem({ item })}</Fragment>
                ))}
                {timelineListFooter}
              </div>
            ) : (
              <QuestionRelocationAnchor
                identity={listIdentityKey}
                rows={rows}
                listRef={listRef}
                enabled={!findActive && !citationPositioning && !restoringThreadPosition}
              >
                <LegendList<MessagesTimelineRow>
                  ref={setTimelineList}
                  data={rows}
                  extraData={listExtraData}
                  keyExtractor={keyExtractor}
                  getItemType={getItemType}
                  renderItem={renderItem}
                  // Close to the average row. A lower guess mounts more rows before the first paint.
                  estimatedItemSize={rememberedPosition?.atEnd === false ? 90 : 190}
                  // A change later would scroll back to where the list opened, so find's first step
                  // must not make one.
                  initialScrollAtEnd={
                    !findActiveAtOpening &&
                    citationRequest === null &&
                    (rememberedPosition?.atEnd !== false || endShownFor === listIdentityKey)
                  }
                  // Legend needs a data refresh to mount new pins without a scroll event.
                  dataVersion={`${readyCitationRequest?.key ?? listIdentityKey}:${alwaysRenderKeys.join(",")}`}
                  {...(alwaysRender ? { alwaysRender } : {})}
                  onLoad={handleListLoad}
                  {...(anchoredEndSpace ? { anchoredEndSpace } : {})}
                  contentInsetEndAdjustment={anchoredEndSpace ? contentInsetEndAdjustment : 0}
                  maintainScrollAtEnd={maintainScrollAtEnd}
                  maintainVisibleContentPosition={
                    findActive ||
                    citationPositioning ||
                    (restoringThreadPosition && rememberedPosition?.atEnd === false)
                      ? false
                      : maintainVisibleContentPosition
                  }
                  maintainScrollAtEndThreshold={1}
                  onScroll={handleScroll}
                  onItemSizeChanged={scheduleMinimapRefresh}
                  onMetricsChange={scheduleMinimapRefresh}
                  // Keyboard scrolling only moves the focused element; F6 and clicks land here.
                  tabIndex={-1}
                  data-workspace-focus-default
                  className={cn(
                    "messages-timeline-scroll scrollbar-gutter-both h-full min-h-0 overflow-x-hidden overscroll-y-contain [overflow-anchor:none]",
                    topFadeEnabled && "topbar-scroll-fade",
                  )}
                  ListHeaderComponent={listHeader}
                  ListFooterComponent={timelineListFooter}
                  ListFooterComponentStyle={
                    maintainScrollAtEnd === TIMELINE_MAINTAIN_SCROLL_AT_END_SMOOTH &&
                    footerFitsInPlace
                      ? TIMELINE_LIST_FOOTER_IN_PLACE
                      : undefined
                  }
                />
                <TimelineMinimap
                  items={markedMinimapItems}
                  hasPersistentGutter={minimapHasPersistentGutter}
                  hitStripWidth={minimapHitStripWidth}
                  currentIndex={minimapCurrentIndex}
                  atEnd={minimapAtEnd}
                  stripMap={minimapStripMap}
                  onWheel={forwardMinimapWheel}
                  onSelect={(item) => {
                    if (item.rowIndex < 0) {
                      onRevealMessage?.(item.revealMessageId ?? MessageId.make(item.id));
                      return;
                    }
                    navigateTimeline();
                    void listRef.current?.scrollToIndex({
                      index: item.rowIndex,
                      animated: !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
                      viewOffset: TIMELINE_MINIMAP_TARGET_OFFSET,
                    });
                  }}
                />
                {onRevealBookmark && citationThreadRef && railBookmarks.length > 0 ? (
                  <BookmarkRail
                    threadKey={routeThreadKey}
                    environmentId={citationThreadRef.environmentId}
                    bookmarks={railBookmarks}
                    turnTimes={minimapTurnTimes}
                    onJump={(bookmark) => {
                      navigateTimeline();
                      onRevealBookmark(bookmark);
                    }}
                  />
                ) : null}
              </QuestionRelocationAnchor>
            )}
          </TooltipScrollDismissArea>
        </TimelineRowActivityCtx>
      </MarkdownFindContext>
    </>
  );
});

interface QuestionRelocationAnchorProps {
  identity: string;
  rows: ReadonlyArray<MessagesTimelineRow>;
  listRef: React.RefObject<LegendListRef | null>;
  enabled: boolean;
  children: ReactNode;
}

interface QuestionRelocationSnapshot {
  index: number;
  offset: number;
}

class QuestionRelocationAnchor extends Component<
  QuestionRelocationAnchorProps,
  Record<string, never>,
  QuestionRelocationSnapshot | null
> {
  override getSnapshotBeforeUpdate(previous: QuestionRelocationAnchorProps) {
    const { rows, listRef, enabled } = this.props;
    const viewport = listRef.current?.getScrollableNode();
    if (
      !enabled ||
      previous.identity !== this.props.identity ||
      rows === previous.rows ||
      !viewport
    )
      return null;
    if (viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 1) return null;

    const nextPositions = new Map(
      rows.flatMap((row, index) =>
        rowPlacement(row) === null ? [] : [[row.id, { row, index }] as const],
      ),
    );
    if (nextPositions.size === 0) return null;
    const bounds = viewport.getBoundingClientRect();
    for (const node of viewport.querySelectorAll<HTMLElement>("[data-timeline-row-id]")) {
      const id = node.dataset.timelineRowId;
      const next = id === undefined ? undefined : nextPositions.get(id);
      if (!next) continue;
      const prior = previous.rows.find((row) => row.id === id);
      if (!prior || rowPlacement(prior) === rowPlacement(next.row)) continue;
      const card = node.getBoundingClientRect();
      if (card.bottom <= bounds.top || card.top >= bounds.bottom) continue;
      return { index: next.index, offset: card.top - bounds.top };
    }
    return null;
  }

  override componentDidUpdate(
    _previous: QuestionRelocationAnchorProps,
    _state: Record<string, never>,
    snapshot: QuestionRelocationSnapshot | null,
  ) {
    if (snapshot) {
      void this.props.listRef.current?.scrollToIndex({
        index: snapshot.index,
        viewOffset: snapshot.offset,
        animated: false,
      });
    }
  }

  override render() {
    return this.props.children;
  }
}

function TimelineHistoryControl(props: MessagesTimelineHistoryControls) {
  if (!props.hasMoreHistory && props.error === null) {
    return null;
  }
  return (
    <div className="messages-timeline-row-frame">
      <div className="chat-content-lane flex flex-col gap-1.5 pb-2">
        {props.hasMoreHistory ? (
          <button
            type="button"
            disabled={props.loading}
            aria-label="Load earlier"
            onClick={() => void props.onLoadEarlier()}
            className="flex w-full cursor-pointer items-center gap-3 py-1.5 text-muted-foreground text-xs hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default"
          >
            <span aria-hidden="true" className="h-px flex-1 bg-border/70" />
            <span className="shrink-0">{props.loading ? "Loading earlier…" : "Load earlier"}</span>
            <span aria-hidden="true" className="h-px flex-1 bg-border/70" />
          </button>
        ) : null}
        {props.error !== null ? (
          <p role="status" className="text-center text-muted-foreground text-xs">
            {props.error}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function isMessageRow(row: MessagesTimelineRow) {
  return row.kind === "message" && row.message.role !== "system";
}

// LegendList recycles a row's container once it leaves the draw buffer, which
// moves a native selection's ends onto other rows. Pin the selected rows.
function useSelectedTimelineRowIds(viewport: HTMLElement | null) {
  const [rowIds, setRowIds] = useState<ReadonlyArray<string>>([]);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- subscribes to document selectionchange to track which timeline rows a native selection covers
  useEffect(() => {
    if (!viewport) return;
    const update = () => {
      const selection = document.getSelection();
      const range =
        selection && !selection.isCollapsed && selection.rangeCount > 0
          ? selection.getRangeAt(0)
          : null;
      const next: string[] = [];
      if (range?.intersectsNode(viewport)) {
        for (const row of viewport.querySelectorAll<HTMLElement>("[data-timeline-row-id]")) {
          const rowId = row.dataset.timelineRowId;
          if (rowId && range.intersectsNode(row)) next.push(rowId);
        }
      }
      setRowIds((current) =>
        current.length === next.length && current.every((id, i) => id === next[i]) ? current : next,
      );
    };
    document.addEventListener("selectionchange", update);
    return () => {
      document.removeEventListener("selectionchange", update);
      setRowIds([]);
    };
  }, [viewport]);
  return rowIds;
}

// Rows between the selected ones are covered too, even if not mounted right now.
function timelineRowSpanIndices(
  rows: ReadonlyArray<MessagesTimelineRow>,
  rowIds: ReadonlyArray<string>,
): number[] {
  if (rowIds.length === 0) return [];
  const selected = new Set(rowIds);
  const first = rows.findIndex((row) => selected.has(row.id));
  const last = rows.findLastIndex((row) => selected.has(row.id));
  if (first < 0) return [];
  return Array.from({ length: last - first + 1 }, (_, i) => first + i);
}

function QuestionDismissedRow(props: { questionId: string; questionRef: string; title: string }) {
  const ctx = use(TimelineRowCtx);
  return ctx.threadRef ? (
    <QuestionDismissedTimelineRow threadRef={ctx.threadRef} {...props} />
  ) : null;
}

function rowPlacement(row: MessagesTimelineRow) {
  return row.kind === "thread-questions" ? (row.relocated ?? null) : null;
}

function ThreadQuestionsRow({
  rowId,
  questionIds,
  placement,
}: {
  rowId: string;
  questionIds: ReadonlyArray<string>;
  placement: string | null;
}) {
  const ctx = use(TimelineRowCtx);
  const pulseRef = useRelocationPulse<HTMLDivElement>(rowId, placement);
  return ctx.threadRef ? (
    <ThreadQuestionsTimelineRow
      ref={pulseRef}
      threadRef={ctx.threadRef}
      questionIds={questionIds}
    />
  ) : null;
}

function ThreadDecisionRow({ decisionId }: { decisionId: string }) {
  const ctx = use(TimelineRowCtx);
  return ctx.threadRef ? (
    <DecisionTimelineRow threadRef={ctx.threadRef} decisionId={decisionId} />
  ) : null;
}

function ThreadTasksRow({ taskRefs }: { taskRefs: ReadonlyArray<string> }) {
  const ctx = use(TimelineRowCtx);
  return ctx.threadRef ? (
    <ThreadTasksTimelineRow threadRef={ctx.threadRef} taskRefs={taskRefs} />
  ) : null;
}

function aboutGoTo(
  threadRef: ScopedThreadRef,
  key: string,
  about: NonNullable<TrackedAsk["about"]>,
): ContextChipGoToTarget {
  return {
    label: `Go to ${about.ref}`,
    onSelect: () =>
      about.kind === "question"
        ? openQuestionCard(threadRef, about.ref)
        : revealTaskInChat(key, about.ref, () => openWaitingTile(threadRef, "tasks")),
  };
}

function ThreadAnswerRow({
  answerRef,
  inline = false,
}: {
  answerRef: { id: string; n: number };
  inline?: boolean;
}) {
  const ctx = use(TimelineRowCtx);
  const { threadRef } = ctx;
  const key = threadRef ? scopedThreadKey(threadRef) : "";
  const ask = useTrackedAsks(threadRef).find((entry) => entry.id === answerRef.id);
  const asked = useQuietThreadVisibleTurnItems(threadRef).find(
    ({ item }) => item.type === "user_message" && item.messageId === ask?.askedInMessageId,
  )?.item;
  const draft = useTrackedAnswerDraft(threadRef);
  if (!threadRef) return null;
  const answer = ask?.answers.find((entry) => entry.n === answerRef.n);
  if (!ask || !answer)
    return (
      <p className="px-1 py-0.5 text-xs text-muted-foreground" role="status">
        {answerRef.id}'s answer is no longer available.
      </p>
    );
  const discuss = draft.discuss.some((entry) => entry.id === ask.id);
  return (
    <ThreadAnswerReply
      ask={ask}
      answer={answer}
      threadRef={threadRef}
      askedMessage={
        asked?.type === "user_message" && asked.text.length > 0
          ? { text: asked.text, context: asked.context }
          : null
      }
      {...(ctx.markdownCwd === undefined ? {} : { cwd: ctx.markdownCwd })}
      inline={inline}
      discussInComposer={discuss}
      onDiscuss={(from) => {
        toggleAnswerDiscussion(threadRef, ask);
        if (!discuss) focusNearestComposer(from);
      }}
      goTo={[
        ...(ask.withdrawnBecause === "rollback"
          ? []
          : [
              {
                label: "Go to question",
                onSelect: () =>
                  revealItemReference(threadRef, {
                    label: ask.id,
                    messageId: ask.askedInMessageId,
                  }),
              },
            ]),
        ...(ask.about === undefined ? [] : [aboutGoTo(threadRef, key, ask.about)]),
      ]}
    />
  );
}

type AnswerMessageRow = Extract<MessagesTimelineRow, { kind: "message" }>;
const preparedAnswerRows = new WeakMap<AnswerMessageRow, { key: string; row: AnswerMessageRow }>();

function placeTimelineAnswers(
  rows: ReadonlyArray<MessagesTimelineRow>,
  passages: ReadonlyArray<AnswerPassage>,
  threadId: ThreadId,
  inlineSideChats: TimelineRowSharedState["inlineSideChats"],
  mathEnabled: boolean,
) {
  if (passages.length === 0) return rows;

  const annotatedRows = new Map<string, MessagesTimelineRow>();
  const placedAnswers = new Set<string>();
  for (const row of rows) {
    if (
      row.kind !== "message" ||
      !row.answerPassageCandidate ||
      row.projectedItem?.sourceThreadId !== threadId ||
      row.projectedItem.visibility !== "local"
    )
      continue;
    const matches = passages.filter((passage) => passage.messageId === row.message.id);
    if (matches.length === 0) continue;
    const anchored = Boolean(inlineSideChats?.(row.message.id).some((chat) => chat.anchor));
    const key = JSON.stringify([anchored, mathEnabled, matches]);
    const cached = preparedAnswerRows.get(row);
    if (cached?.key === key && cached.row.inlineAnswers) {
      annotatedRows.set(row.id, cached.row);
      for (const passage of cached.row.inlineAnswers.passages) {
        placedAnswers.add(trackedAnswerCitationSource(passage.id, passage.n));
      }
      continue;
    }
    const text = parseAssistantReactions(row.message.text).body;
    const split = anchored ? splitMarkdownBlocks(text) : null;
    const preparedBlocks = new Map<number, ReactElement>();
    const placedPassages: AnswerPassage[] = [];
    let offset = 0;
    for (const [index, source] of (split ?? [text]).entries()) {
      const start = offset;
      offset += source.length;
      const references = matches
        .filter((passage) => passage.start >= start && passage.end <= offset)
        .map((passage) => ({
          start: passage.start - start,
          end: passage.end - start,
          key: passage.end,
        }));
      if (references.length === 0) continue;
      const { element, placed } = prepareAssistantMarkdownReferences(source, references, {
        mathEnabled,
        lineBreaks: shouldPreserveAssistantLineBreaks(text),
        renderInsights: true,
      });
      if (!placed.size) continue;
      preparedBlocks.set(index, element);
      for (const passage of matches) {
        if (!placed.has(passage.end)) continue;
        placedPassages.push(passage);
        placedAnswers.add(trackedAnswerCitationSource(passage.id, passage.n));
      }
    }
    if (placedPassages.length > 0) {
      const annotated = {
        ...row,
        inlineAnswers: { blocks: preparedBlocks, passages: placedPassages },
      };
      preparedAnswerRows.set(row, { key, row: annotated });
      annotatedRows.set(row.id, annotated);
    }
  }
  if (placedAnswers.size === 0) return rows;
  return rows.flatMap((row) =>
    row.kind === "thread-answer" &&
    placedAnswers.has(trackedAnswerCitationSource(row.answerRef.id, row.answerRef.n))
      ? []
      : [annotatedRows.get(row.id) ?? row],
  );
}

function keyExtractor(item: MessagesTimelineRow) {
  return item.id;
}

// LegendList estimates unmeasured rows from their type's average. Long messages of equal length
// can differ in height by orders of magnitude, so each gets its own type to avoid nested-update loops.
function getItemType(item: MessagesTimelineRow) {
  if (item.kind !== "message") return item.kind;
  const lengthBucket = Math.max(0, Math.floor(Math.log2(item.message.text.length / 1000)));
  return lengthBucket < 2
    ? `message:${item.message.role}:${lengthBucket}`
    : `message:${item.message.id}`;
}

const TimelineRowContent = memo(function TimelineRowContent({ row }: { row: TimelineRow }) {
  const threadRef = parseScopedThreadKey(use(TimelineRowCtx).routeThreadKey);
  const inlineAnswers = row.kind === "message" ? row.inlineAnswers : undefined;
  const isExpandedToolGroup = row.kind === "work" && row.isExpandedToolGroup;
  const isSubagentGroup = row.kind === "event" && row.projectedItem.item.type === "subagent";
  const isWorkLogRow =
    row.kind === "work" ||
    row.kind === "work-live" ||
    row.kind === "work-toggle" ||
    row.kind === "thinking";
  const isExpandedToolGroupHeader =
    (row.kind === "work-toggle" || row.kind === "work-live") && row.expanded;
  const workLog =
    isWorkLogRow && !(row.kind === "thinking" && row.empty) ? (
      <WorkLogBlock
        continues={row.continuesWorkLog}
        layout={
          isExpandedToolGroup
            ? "group-content"
            : isExpandedToolGroupHeader
              ? "group-header"
              : "standalone"
        }
      >
        {row.kind === "work" ? (
          <WorkGroupSection
            anchorKey={row.id}
            groupedEntries={row.groupedEntries}
            isExpandedToolGroup={row.isExpandedToolGroup}
            displayLabel={row.displayLabel}
          />
        ) : null}
        {row.kind === "work-live" ? <LiveWorkEntryTimelineRow row={row} /> : null}
        {row.kind === "work-toggle" ? <WorkGroupToggleTimelineRow row={row} /> : null}
        {row.kind === "thinking" ? <ThinkingLine label={row.label} /> : null}
      </WorkLogBlock>
    ) : null;

  return (
    <div
      className={cn(
        isWorkLogRow || isSubagentGroup
          ? undefined
          : row.kind === "turn-fold" || row.kind === "working"
            ? "pb-1.5"
            : row.kind === "message" && row.groupedWithNext
              ? "pb-1"
              : (row.kind === "message" &&
                    row.message.role === "assistant" &&
                    !row.showAssistantMeta) ||
                  row.kind === "worktree-setup" ||
                  row.kind === "event" ||
                  row.kind === "attempt-fold" ||
                  row.kind === "html-render" ||
                  row.kind === "sent-message" ||
                  row.kind === "thread-questions" ||
                  row.kind === "thread-tasks" ||
                  row.kind === "question-dismissed" ||
                  row.kind === "mcp-app" ||
                  row.kind === "viewed-images"
                ? "pb-2"
                : "pb-4",
        (row.kind === "message" && row.message.role === "assistant") ||
          row.kind === "assistant-meta"
          ? "group/assistant"
          : null,
      )}
      data-timeline-row-id={row.id}
      data-timeline-row-kind={row.kind}
      data-message-id={
        row.kind === "message" || row.kind === "assistant-meta" ? row.message.id : undefined
      }
      data-message-role={row.kind === "message" ? row.message.role : undefined}
    >
      {row.id === LIVE_ACTIVITY_ROW_ID && !isExpandedToolGroupHeader ? (
        <LiveLineFrame lastMessageId={row.lastMessageId}>{workLog}</LiveLineFrame>
      ) : (
        workLog
      )}
      {row.kind === "turn-fold" ? <TurnFoldTimelineRow key={row.id} row={row} /> : null}
      {row.kind === "attempt-fold" ? <AttemptFoldTimelineRow row={row} /> : null}
      {row.kind === "context-compaction" ? (
        row.commandRunId === undefined || threadRef === null ? (
          <ContextCompactionTimelineRow row={row} />
        ) : (
          <CompactionCommandTimelineRow row={row} runId={row.commandRunId} threadRef={threadRef} />
        )
      ) : null}
      {row.kind === "message" && row.message.role === "user" ? <UserMessageRow row={row} /> : null}
      {row.kind === "message" && row.message.role === "assistant" ? (
        <AssistantTimelineRow
          row={row}
          preparedBlocks={inlineAnswers?.blocks}
          inlineReferences={
            inlineAnswers
              ? new Map(
                  inlineAnswers.passages.map((passage) => [
                    passage.end,
                    <ThreadAnswerRow
                      key={trackedAnswerCitationSource(passage.id, passage.n)}
                      answerRef={passage}
                      inline
                    />,
                  ]),
                )
              : undefined
          }
        />
      ) : null}
      {row.kind === "assistant-meta" ? <AssistantMetaTimelineRow row={row} /> : null}
      {row.kind === "proposed-plan" ? <ProposedPlanTimelineRow row={row} /> : null}
      {row.kind === "html-render" ? <HtmlRenderTimelineRow row={row} /> : null}
      {row.kind === "sent-message" ? <SentMessageTimelineRow row={row} /> : null}
      {row.kind === "thread-questions" ? (
        <ThreadQuestionsRow
          rowId={row.id}
          questionIds={row.questionIds}
          placement={row.relocated ?? null}
        />
      ) : null}
      {row.kind === "thread-tasks" ? <ThreadTasksRow taskRefs={row.taskRefs} /> : null}
      {row.kind === "thread-answer" ? <ThreadAnswerRow answerRef={row.answerRef} /> : null}
      {row.kind === "thread-decision" ? <ThreadDecisionRow decisionId={row.decisionId} /> : null}
      {row.kind === "question-dismissed" ? (
        <QuestionDismissedRow
          questionId={row.questionId}
          questionRef={row.questionRef}
          title={row.title}
        />
      ) : null}
      {row.kind === "viewed-images" ? <ViewedImagesTimelineRow row={row} /> : null}
      {row.kind === "mcp-app" ? <McpAppTimelineRow row={row} /> : null}
      {row.kind === "working" ? <WorkingTimelineRow row={row} /> : null}
      {row.kind === "worktree-setup" ? <WorktreeSetupTimelineRow row={row} /> : null}
      {row.kind === "event" ? <V2EventTimelineRow row={row} /> : null}
    </div>
  );
});

function WorktreeSetupTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "worktree-setup" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const terminalId = row.snapshot.setupScript?.terminalId ?? null;
  const openTerminal = ctx.onOpenWorktreeSetupTerminal;
  const onOpenTerminal = openTerminal && terminalId ? () => openTerminal(terminalId) : null;
  return (
    <WorktreeSetupCard
      snapshot={row.snapshot}
      embedded={row.embedded}
      onCancel={row.embedded ? null : ctx.onCancelWorktreeSetup}
      onWorkLocally={
        !row.embedded && row.snapshot.phase === "running" ? ctx.onWorktreeSetupWorkLocally : null
      }
      onOpenTerminal={onOpenTerminal}
    />
  );
}

function CompactionCommandTimelineRow({
  row,
  runId,
  threadRef,
}: {
  row: Extract<TimelineRow, { kind: "context-compaction" }>;
  runId: RunId;
  threadRef: ScopedThreadRef;
}) {
  const run = useAtomValue(environmentThreadDetails.threadAtom(threadRef))?.projection?.runs.find(
    (candidate) => candidate.id === runId,
  );
  return <ContextCompactionTimelineRow row={{ ...row, ...compactionCommandOutcome(run) }} />;
}

function ContextCompactionTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "context-compaction" }>;
}) {
  const { timestampFormat } = use(TimelineRowCtx);
  const label =
    row.title && row.label.startsWith("Context compacted")
      ? row.title + row.label.slice("Context compacted".length)
      : row.label;
  if (row.finishedAt !== undefined) {
    const explanation = contextCompactionExplanation(row.finishedAt, (iso) =>
      formatShortTimestamp(iso, timestampFormat),
    );
    return (
      <div className="@container/compaction mx-auto flex w-full max-w-(--chat-content-max-width) items-center gap-3 py-1 text-xs text-muted-foreground [--inline-button-white-space:normal]">
        <span role="separator" className="h-px min-w-2 flex-1 bg-border/70" />
        <div className="min-w-0">
          <Popover>
            <PopoverTrigger
              openOnHover
              render={<InlineButton tone="inherit" aria-label={explanation.full} />}
            >
              <span className="text-balance">
                <Minimize2Icon aria-hidden="true" className="me-1.5 inline size-3 align-[-1px]" />
                <span className="hidden @2xl/compaction:inline">{explanation.full}</span>
                <span className="@2xl/compaction:hidden">{explanation.short}</span>
              </span>
            </PopoverTrigger>
            <PopoverPopup side="top" padding="compact" aria-label="Compaction details">
              <p className="text-xs">{label}</p>
              <p className="text-xs text-muted-foreground">
                {formatChatTimestampTooltip(row.finishedAt, timestampFormat)}
              </p>
            </PopoverPopup>
          </Popover>
        </div>
        <span aria-hidden="true" className="h-px min-w-2 flex-1 bg-border/70" />
      </div>
    );
  }
  const content = (
    <span className="flex min-w-0 items-center gap-1.5">
      {row.failed ? (
        <CircleAlertIcon aria-hidden="true" className="size-3 shrink-0" />
      ) : (
        <Minimize2Icon aria-hidden="true" className="size-3" />
      )}
      {label}
      {row.failure ? (
        <span className="min-w-0 truncate opacity-80">&middot; {row.failure}</span>
      ) : null}
    </span>
  );
  return (
    <div
      role="separator"
      aria-label={row.failure ? `${label}: ${row.failure}` : label}
      className={cn(
        "mx-auto flex w-full max-w-(--chat-content-max-width) items-center gap-3 py-1 text-xs",
        row.failed ? "text-destructive" : "text-muted-foreground",
      )}
    >
      <span className={cn("h-px flex-1", row.failed ? "bg-destructive/30" : "bg-border/70")} />
      <span
        ref={row.active ? observeVisibleAnimation : undefined}
        className="relative min-w-0 overflow-hidden"
      >
        {content}
        {row.active ? <ActivityShimmerOverlay>{content}</ActivityShimmerOverlay> : null}
      </span>
      <span className={cn("h-px flex-1", row.failed ? "bg-destructive/30" : "bg-border/70")} />
    </div>
  );
}

function useDeferredWorkLoading(
  row: { expanded: boolean; deferredWorkItemIds?: ReadonlyArray<string> },
  onToggle: () => void,
) {
  const ctx = use(TimelineRowCtx);
  const loadWork = useAtomCommand(threadEnvironment.loadEarlierHistory, { reportFailure: false });
  const ref = parseScopedThreadKey(ctx.routeThreadKey);
  const environmentId = ref?.environmentId;
  const threadId = ref?.threadId;
  const anchorsKey = row.deferredWorkItemIds?.join("\n") ?? "";
  const [failed, setFailed] = useState(false);
  const load = () => {
    if (!anchorsKey || environmentId === undefined || threadId === undefined) return;
    void Promise.all(
      anchorsKey
        .split("\n")
        .map((workAnchorId) => loadWork({ environmentId, input: { threadId, workAnchorId } })),
    ).then((results) =>
      setFailed(
        results.some((result) => result._tag === "Failure" || result.value._tag === "error"),
      ),
    );
  };
  const loadOnExpand = useEffectEvent(load);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- Restored expanded folds load their deferred server history on mount.
  useEffect(() => {
    if (row.expanded && anchorsKey && environmentId && threadId) loadOnExpand();
  }, [row.expanded, anchorsKey, environmentId, threadId]);
  const error = anchorsKey && failed ? "Couldn't load work. Click to retry." : null;
  const loading = ref !== null && row.expanded && anchorsKey !== "" && !failed;
  const toggle = () => {
    setFailed(false);
    if (error && row.expanded) load();
    else onToggle();
  };

  return { loading, error, toggle };
}

function WorkHistorySkeleton() {
  return (
    <div role="status" aria-label="Loading work history" className="space-y-2 px-1 pb-1 pt-3">
      {[0, 1, 2].map((index) => (
        <div key={index} className="flex items-center gap-2" aria-hidden="true">
          <Skeleton className="size-3 shrink-0" />
          <Skeleton
            shape="pill"
            className={index === 0 ? "h-2.5 w-2/5" : index === 1 ? "h-2.5 w-3/5" : "h-2.5 w-1/3"}
          />
        </div>
      ))}
    </div>
  );
}

function TurnFoldTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "turn-fold" }> }) {
  const ctx = use(TimelineRowCtx);
  const { loading, error, toggle } = useDeferredWorkLoading(row, () =>
    ctx.onToggleTurnFold(row.runId),
  );

  return (
    <div className="group/timeline-row border-b border-border/60 pb-2 pe-0.5 pt-1">
      <div className="relative flex items-center gap-1">
        <button
          type="button"
          aria-expanded={row.expanded}
          data-scroll-anchor-ignore
          onClick={toggle}
          aria-busy={loading}
          className="flex cursor-pointer select-none items-center gap-1 rounded-md px-1 text-sm leading-relaxed text-muted-foreground tabular-nums transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
        >
          <span>
            {row.label}
            {error ? ` · ${error}` : ""}
          </span>
          {row.expanded ? (
            <ChevronDownIcon className="size-3.5" />
          ) : (
            <ChevronRightIcon className="size-3.5" />
          )}
        </button>
        <TimelineRowTimestamp
          createdAt={row.createdAt}
          timestampFormat={ctx.timestampFormat}
          className="ms-auto"
        />
      </div>
      {loading ? <WorkHistorySkeleton /> : null}
    </div>
  );
}

function AttemptFoldTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "attempt-fold" }> }) {
  const ctx = use(TimelineRowCtx);
  const { loading, error, toggle } = useDeferredWorkLoading(row, () =>
    ctx.onToggleAttemptFold(row.attemptId),
  );

  return (
    <div>
      <button
        type="button"
        aria-expanded={row.expanded}
        data-scroll-anchor-ignore
        data-superseded-attempt-id={row.attemptId}
        onClick={toggle}
        aria-busy={loading}
        className="flex w-full cursor-pointer select-none items-center gap-2 rounded-md border border-border/60 bg-muted/20 px-2.5 py-2 text-left transition-colors hover:bg-muted/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
      >
        {row.expanded ? (
          <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
        )}
        <span className="text-xs font-medium text-foreground/80">
          {row.label}
          {error ? ` · ${error}` : ""}
        </span>
        <span className="text-2xs text-muted-foreground">Cut off by a steer</span>
      </button>
      {loading ? <WorkHistorySkeleton /> : null}
    </div>
  );
}
