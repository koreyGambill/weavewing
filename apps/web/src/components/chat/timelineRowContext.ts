import type { RewindToReply } from "./useTimelineRewind";
import type { ToolCallDiffTarget } from "../../diffPanelStore";
import type {
  ProviderApprovalDecision,
  ResponseContextRecord,
  QuestionCorrectionChain,
  RuntimeRequestId,
  SideChatAnchor,
  WorktreeSetupSnapshot,
} from "@weave/contracts";
import {
  type EnvironmentId,
  type ProviderInstanceId,
  type MessageId,
  type OrchestrationV2TurnItem,
  type RunAttemptId,
  type ScopedThreadRef,
  type ServerProviderSkill,
  type RunId,
  ThreadId,
  type TurnItemId,
} from "@weave/contracts";
import type { AsyncResult, Atom } from "effect/reactivity";
import type { ItemReference } from "@weave/client-runtime/state/waiting-item-references";
import type { CommandOutputView } from "@weave/client-runtime/state/command-output";
import type { WorkflowOpening } from "@weave/client-runtime/state/subagentRuntime";
import type { ThreadApprovalStatus } from "@weave/client-runtime/state/thread-requests";
import type { AtomCommandResult } from "@weave/client-runtime/state/runtime";
import { useEffect, useRef, createContext, use, type MouseEvent, type ReactNode } from "react";
import { type LegendListRef } from "@legendapp/list/react";
import type { CodexArtifactTemplate } from "@weave/shared/codexArtifactTemplates";
import type { PendingApproval } from "../../session-logic";
import { type ChatFileAttachment } from "../../types";
import { type ExpandedImageItem, ExpandedImagePreview } from "./ExpandedImagePreview";
import { type AssistantCitationTarget } from "./AssistantCitationSource";
import { type MessagesTimelineRow, type WorkGroupScrollAnchor } from "./MessagesTimeline.logic";
import { type TimestampFormat } from "@weave/contracts/settings";
import type { TurnItemDetailSource } from "../../state/queries";
import { type HandoffTimelineRun } from "./V2LifecycleRow";

/** Where an expanded row reads an item's detail and a command's output, when not the environment. */
export interface TurnItemSource {
  readonly detail: TurnItemDetailSource;
  readonly commandOutput: (target: {
    readonly threadId: ThreadId;
    readonly itemId: TurnItemId;
  }) => Atom.Atom<AsyncResult.AsyncResult<CommandOutputView, unknown>>;
}

export interface InlineSideChatEntry {
  readonly id: ThreadId;
  /** Unset for a branch from the whole reply, which shows after it. */
  readonly anchor: SideChatAnchor | undefined;
  readonly node: ReactNode;
}

export interface TimelineRowSharedState {
  pendingApprovals: ReadonlyMap<RuntimeRequestId, PendingApproval>;
  /** Every approval's status, for the chip on rows that no longer wait. */
  approvalStatuses: ReadonlyMap<RuntimeRequestId, ThreadApprovalStatus>;
  /** The discussed approval whose card stays open while the agent explains it. */
  discussingApproval: PendingApproval | null;
  respondingRequestIds: ReadonlyArray<RuntimeRequestId>;
  canOperateThread: boolean;
  onRespondToApproval:
    | ((
        requestId: RuntimeRequestId,
        decision: ProviderApprovalDecision,
        feedback?: string,
        repeat?: boolean,
      ) => Promise<AtomCommandResult<unknown, unknown> | undefined>)
    | undefined;
  citationRequest: AssistantCitationTarget | null;
  /** Absent hides "Reply", as in the guest view. */
  onReplyToResponse: ((response: ResponseContextRecord) => boolean) | undefined;
  inlineSideChats?: ((messageId: MessageId) => ReadonlyArray<InlineSideChatEntry>) | undefined;
  stableSideChatRunIds?: ReadonlySet<RunId> | undefined;
  /** Completed messages take comments: a main thread on an environment that answers them. */
  commentsEnabled?: boolean | undefined;
  listRef: React.RefObject<LegendListRef | null>;
  timestampFormat: TimestampFormat;
  routeThreadKey: string;
  threadRef: ScopedThreadRef | null;
  questionCorrections?: ReadonlyMap<string, QuestionCorrectionChain>;
  markdownCwd: string | undefined;
  resolvedTheme: "light" | "dark";
  workspaceRoot: string | undefined;
  skills: ReadonlyArray<ServerProviderSkill>;
  runs: ReadonlyArray<HandoffTimelineRun>;
  activeThreadEnvironmentId: EnvironmentId;
  onRevertToTurnCount: (targetTurnCount: number, messageId: MessageId) => void;
  onUseArtifactTemplate: (template: CodexArtifactTemplate) => void;
  onSendAppMessage: ((text: string) => Promise<void>) | undefined;
  onAppFullscreenChange: (rowId: string, fullscreen: boolean) => void;
  onRunShellCommand: ((command: string) => void) | undefined;
  findActive: boolean;
  onImageExpand: (preview: ExpandedImagePreview) => void;
  displayThreadKey?: string;
  onOpenToolDiff: ((target: ToolCallDiffTarget) => void) | undefined;
  /** Unset where there is no diff to open, so the timeline shows no "Open diff" button. */
  onOpenTurnDiff: ((runId: RunId, filePath?: string) => void) | undefined;
  /**
   * Draws a published HTML visual. Unset, the row loads it from the environment.
   */
  renderHtmlRender: ((row: Extract<TimelineRow, { kind: "html-render" }>) => ReactNode) | undefined;
  /** Unset, expanded rows read detail and command output from the environment. */
  turnItemSource: TurnItemSource | undefined;
  onOpenThread: (
    threadId: OrchestrationV2TurnItem["threadId"],
    environmentId?: EnvironmentId,
    relation?: "subagent",
  ) => void;
  workflowOpening: WorkflowOpening | null;
  /** Absent hides "Fork from this response", as in the guest view. */
  onForkFromRun:
    | ((input: { readonly sourceThreadId: ThreadId; readonly runId: RunId }) => Promise<void>)
    | undefined;
  rewindToReply?: RewindToReply | undefined;
  onToggleTurnFold: (runId: RunId) => void;
  onToggleAttemptFold: (attemptId: RunAttemptId) => void;
  onFileOpen: (attachment: ChatFileAttachment) => void;
  onFileDownload: (attachment: ChatFileAttachment) => void;
  openPullRequest: (event: MouseEvent<HTMLElement>, url: string) => void;
  onToggleWorkGroup: (groupId: string, anchorKey: string) => void;
  onToggleWorkEntry: (anchorKey: string, collapsed: boolean, entryId?: string) => void;
  onWorkEntryContentReady?: (anchorKey: string, entryId: string) => void;
  onCancelWorktreeSetup: (() => void) | null;
  retryableWorkspacePreparationRunIds: ReadonlySet<RunId>;
  onRetryWorkspacePreparation: ((runId: RunId) => void) | null;
  /** Opens an agent's settings; absent hides the button, as in the guest view. */
  onOpenProviderSetup?: ((instanceId: ProviderInstanceId) => void) | undefined;
  onWorktreeSetupWorkLocally: (() => void) | null;
  onOpenWorktreeSetupTerminal: ((terminalId: string) => void) | null;
  workGroupViewState: WorkGroupViewState;
  /** The entry find went to; an open work group scrolls to it once per navigation. */
  foundWorkEntry?: { readonly entryId: string; readonly navigationId: number } | undefined;
  /** Which loaded user messages speak about each waiting item, for a card's Next reference. */
  waitingReferences?: WaitingReferences | undefined;
}

/** The user messages the timeline holds, indexed by the waiting items they speak about. */
export interface WaitingReferences {
  readonly index: ReadonlyMap<string, ReadonlyArray<ItemReference>>;
  /** Each loaded user message's place in the timeline. */
  readonly messageOrder: ReadonlyMap<string, number>;
}

export interface TimelineRowActivityState {
  /** Counts the turns whose live line holds its place at the end. */
  liveLineTurn: number | null;
  isWorking: boolean;
  isCompacting: boolean;
  isRevertingCheckpoint: boolean;
  awaitingUser: boolean;
  /** The running turn cannot go on until the user answers it. */
  turnBlockedOnUser: boolean;
  isPreparingWorktree: boolean;
  providerStartingLabel: string | null;
  latestRunId: RunId | null;
  backgroundWorktreeSetup: WorktreeSetupSnapshot | null;
  liveAnswerPreview: string | null;
}

export const TimelineRowCtx = createContext<TimelineRowSharedState>(null!);

/** What a user message's references need to show and open themselves outside a timeline. */
export const MessageReferenceCtx = createContext<Pick<
  TimelineRowSharedState,
  | "threadRef"
  | "activeThreadEnvironmentId"
  | "workspaceRoot"
  | "resolvedTheme"
  | "skills"
  | "openPullRequest"
  | "onImageExpand"
> | null>(null);

export function useMessageReferences() {
  const row = use(TimelineRowCtx);
  return use(MessageReferenceCtx) ?? row;
}

export const TimelineRowActivityCtx = createContext<TimelineRowActivityState>(null!);

export interface WorkGroupViewState {
  scrollPositions: Map<string, WorkGroupScrollAnchor>;
  expandedEntries: Set<string>;
}

/** One image the group's agent viewed; `item` is null until its URL resolves. */
export interface WorkGroupViewedImage {
  readonly path: string;
  readonly item: ExpandedImageItem | null;
}

export const WorkGroupViewCtx = createContext<{
  state: WorkGroupViewState;
  viewedImages: ReadonlyArray<WorkGroupViewedImage>;
  onToggleEntry: (collapsed: boolean, entryId: string) => void;
  onContentReady?: ((entryId: string) => void) | undefined;
} | null>(null);

export type TimelineWorkEntry = Extract<
  MessagesTimelineRow,
  { kind: "work" }
>["groupedEntries"][number];

export type TimelineRow = MessagesTimelineRow;

export function useInitialOutputReady(pending: boolean, onReady: (() => void) | undefined) {
  const notified = useRef(false);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- reveals a disclosure after its first async output commits
  useEffect(() => {
    if (!pending && !notified.current) {
      notified.current = true;
      onReady?.();
    }
  }, [pending, onReady]);
}
