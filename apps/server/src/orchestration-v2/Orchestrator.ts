import { compactionConnectionGeneration } from "@weave/contracts/settings";
import type {
  OrchestrationV2ThreadLinkMetadata,
  OrchestrationV2SearchThreadInput,
  OrchestrationV2SearchThreadResult,
  OrchestrationV2ThreadHistoryPage,
  ProjectId,
} from "@weave/contracts";
import {
  latestExecutedRun,
  latestRootProviderFailure,
  orchestrationV2WorktreePending,
  runRanAfter,
  usageLimitBlockedRun,
} from "@weave/shared/orchestrationV2ThreadError";
import { canonicalizeGitCafePullRequestUrl } from "@weave/source-control-definitions/registry";
import { threadPullRequestsOf } from "../sourceControl/threadPullRequests.ts";
import {
  normalizeThreadPullRequestKey,
  visibleThreadPullRequests,
  threadPullRequestKeysEqual,
  legacyThreadPullRequestKey,
} from "../sourceControl/threadPullRequests.ts";
import {
  isIndefiniteThreadSnooze,
  ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
  compactionOverrideAtGeneration,
  approvalDiscussionMessageId,
  type ChatAttachment,
  CommandId,
  type EventId,
  isCompactionCommandMessage,
  isOrchestrationV2WorkActive,
  isProviderNativeSubagentThread,
  MessageId,
  type NodeId,
  type ModelSelection,
  OrchestrationV2Command,
  type OrchestrationV2InternalCommand,
  type OrchestrationV2LimitRecoveryUpdate,
  type OrchestrationV2Notification,
  type OrchestrationV2ServerCommand,
  type ThreadPullRequestLink,
  type ThreadPullRequestWatch,
  type OrchestrationV2AppThread,
  type OrchestrationV2ThreadForkSourcePoint,
  type OrchestrationV2DevelopmentEnvironmentCheckout,
  type OrchestrationV2ContextCarry,
  type OrchestrationV2ContextHandoff,
  type OrchestrationV2HandoffCarry,
  type OrchestrationV2ContextSourcePoint,
  type OrchestrationV2ContextTransfer,
  type OrchestrationV2ContextTransferResolution,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DelegatedCompletionCohort,
  type OrchestrationV2DelegatedCompletionDelivery,
  type OrchestrationV2ApprovedSwitch,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  providerThreadSurvivesContextSplit,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2RemoteTaskChild,
  type OrchestrationV2ModelSwitch,
  type OrchestrationV2Run,
  isStableForkRun,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ThreadShellSnapshot,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  latestProviderTurnForAttempt,
  parseGoalCommand,
  orchestrationV2RunWorkStartedAt,
  ProviderInstanceId,
  ProviderInteractionMode,
  isRuntimeModeAbove,
  RUNTIME_MODE_LABELS,
  resolveProviderInstanceEnabled,
  resolveProjectProviderInstanceEnabled,
  type ProviderSessionId,
  type ProviderThreadId,
  RunId,
  RuntimeMode,
  ThreadLinkedPullRequest,
  ThreadId,
  TurnItemId,
  TrimmedNonEmptyString,
  managedRuntimeModeCeilingMessage,
  WEAVE_MCP_SERVER_NAME,
  threadToolOverridesNotice,
  agentEnabledMcpServerNotice,
  sameWaitingCounts,
  sameWaitingItems,
  sameWaitingAnswers,
  sameWaitingFlags,
  waitingMirror,
  isWaitingItemState,
  waitingTotalWithAnswers,
} from "@weave/contracts";
import { claudeMcpServerRule } from "@weave/shared/mcpApp";
import { hasUnattachedComposerFileReference } from "@weave/shared/composerContextReferences";
import * as KeyedLock from "@weave/shared/KeyedLock";
import { modelSelectionsEqual } from "@weave/shared/model";
import { approvalAnswerRefusal, questionAnswerRefusal } from "./approvalAnswer.ts";
import { approvalDiscussMessage } from "./approvalDiscussMessage.ts";
import { modelSwitchSince } from "./modelSwitch.ts";
import {
  contextRewindSummaryModelText,
  contextRewindSummaryTitle,
  isContextRewindContinuation,
} from "./contextRewind.ts";
import { isPlaceholderThreadTitle } from "./placeholderThreadTitle.ts";
import { isGoalLookMessage, isGoalLookThread } from "./groups/goalLookThread.ts";
import { combinePullRequestWatchWakes, type PullRequestWatchWake } from "./pullRequestWatch.ts";
import { recordThreadOpen } from "@weave/shared/paletteSearch";
import { approvalSummary, waitingApprovals } from "@weave/shared/waitingApprovals";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import {
  backgroundWorkHoldsCompletion,
  derivePendingBackgroundWork,
  pendingBackgroundTurnItems,
} from "@weave/shared/orchestrationV2PendingBackgroundWork";
import * as Context from "effect/Context";
import { blockQuote, oneLine } from "@weave/provider-core/server/quotedText";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import { McpInvocationContext } from "../mcp/McpInvocationContext.ts";
import * as ProjectStore from "./ProjectStore.ts";
import {
  isCheckpointRestoreIsolated,
  SHARED_WORKSPACE_RESTORE_MESSAGE,
} from "./CheckpointRestoreSafety.ts";
import { CheckpointServiceV2 } from "./CheckpointService.ts";
import {
  CommandPolicyV2,
  followUpOwnerRun,
  goalCommandStopsActiveRun,
  isActiveRun,
  isNativeMaintenanceCommand,
  resolveMessageDispatchIntent,
} from "./CommandPolicy.ts";
import { incomingCardSummarySource, messageSummarySourceHash } from "./incomingCardSummary.ts";
import { CommandReceiptStoreV2, type CommandReceiptV2 } from "./CommandReceiptStore.ts";
import type { CorrectionPrompt, CurrentUserMessageOptions } from "./currentUserMessage.ts";
import {
  ContextHandoffServiceV2,
  HANDOFF_OUT_OF_REACH,
  handoffItemCarry,
  readForkHistoryItems,
  restoreArchivedRunsForFork,
  readInheritedHandoffItems,
  visibleConversationItems,
  visibleDeltaRunOrdinals,
} from "./ContextHandoffService.ts";
import { matchAdoptedHandoffs } from "./ApprovedSwitchAdoption.ts";
import { isReactionOnlyAssistantText } from "@weave/shared/messageReactions";
import {
  delegatedCompletionNotification,
  sharesReportIn,
  notificationTurnItem,
} from "@weave/provider-core/server/notification";
import {
  cancelledBeforeStart,
  continuationFailedBeforePrompt,
  continuationStartRetryDelayMs,
  delegatedTaskAwaitsWork,
  delegatedTaskResultRun,
  delegatedTaskRuns,
  originalTaskRuns,
  isRestartContinuationSource,
  serverStoppedTaskResult,
  runOutcome,
} from "./RestartBackgroundNote.ts";
import { contextBoundaryOrdinal as conversationBoundaryOrdinal } from "./contextBoundary.ts";
import { HELD_REPORT_LIMIT_MS, isStallCurrent, waitsForUser } from "./delegatedTaskStall.ts";
import { awaitsWake, completionGroupHeld, isTerminalDelegatedTaskStatus } from "./heldResults.ts";
import {
  isBufferedProviderNotification,
  isUndeliveredMailboxSteer,
  steeredInto,
} from "./NotificationMailbox.ts";
import { EventSinkV2 } from "./EventSink.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import { failedPreparationEvents, findRunPreparation } from "./failedPreparation.ts";
import { withCommandMetrics } from "../observability/Metrics.ts";
import type { OrchestrationEffectRequestV2, PendingOrchestrationEffectV2 } from "./EffectOutbox.ts";
import { commentEntryEventType, commentEventType, isCommentCheckMessage } from "@weave/contracts";
import {
  type CommentCommand,
  decideCommentCommand,
  isCommentDecisionError,
} from "../comments/commentDecisions.ts";
import { messageSender } from "@weave/provider-core/server/turnOriginText";
import * as IdAllocator from "@weave/provider-core/server/IdAllocator";
import { ActsFor, actingFor, isKeptToProfile, theServer } from "../profiles/callerHome.ts";
import type { DispatchedCommand } from "../profiles/wordsOf.ts";
import { BegunAt, CurrentReading, ThreadsMovedError } from "../profiles/moves.ts";
import { makeProfileWall } from "../profiles/ProfileWall.ts";
import { callerIsOutside, isOutsideThread } from "./StartedOutside.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import {
  DispatchModeLimit,
  exceededDispatchModeLimit,
  narrowToCeiling,
  type RuntimeModeCeiling,
  runtimeModeCeilingRefusal,
  threadsStartingWork,
} from "./DispatchModeLimit.ts";
import {
  applyToProjection,
  emptyProjection,
  threadShellFromProjection,
  ProjectionStoreV2,
  type ProjectionRecordField,
  type ProjectionTimelinePage,
  type ProjectionTimelinePageOptions,
  type ProjectionRecordFilter,
  type ProjectionRunOutline,
  type ProjectionRecords,
  type ProjectionCheckpointContext,
  type OlderSettledThreadsListing,
  type ActiveShellIndexEntry,
  type ActiveThreadListEntry,
  type OlderSettledThreadsQuery,
  type ShellSnapshotOptions,
  type ProjectionStoreV2Error,
  type ThreadWaitingEntry,
  WORKSPACE_PREPARATION_INPUT,
  ProjectionStoreThreadNotFoundError,
} from "./ProjectionStore.ts";
import { ProviderAdapterRegistryV2 } from "./ProviderAdapterRegistry.ts";
import * as ProviderContinuationRequests from "@weave/provider-core/server/ProviderContinuationRequests";
import { makeProviderFailure } from "@weave/provider-core/server/failure";
import * as RunExecutionService from "./RunExecutionService.ts";
import { ProviderSessionManagerV2 } from "./ProviderSessionManager.ts";
import {
  providerSessionHasBackgroundWork,
  providerSessionHasWorkBeyondStop,
} from "./providerBackgroundWork.ts";
import { ProviderSwitchServiceV2 } from "./ProviderSwitchService.ts";
import {
  followsCurrentConversation,
  isAutomaticCompletionRun,
  joinsMessages,
  queuedRunsInDeliveryOrder,
  resumeReleases,
} from "./QueuedRunOrder.ts";
import { isRuntimePolicyAboveCeilingError, RuntimePolicyV2 } from "./RuntimePolicy.ts";
import {
  endOrphanedNativeSubagent,
  endRunlessRootTurns,
  makeSubagentChildThread,
  subagentResultForRun,
  NO_TOOL_USE_NOTE,
  SUBAGENT_NEVER_STARTED,
  SUBAGENT_NO_RESULT,
  deliveredResultText,
  subagentEndedWithoutResult,
  subagentReportText,
  taskResultText,
  unawaitedJobsNote,
  withExecutedModelNote,
  delegatedTaskProgress,
  subagentHoldsCompletion,
  subagentThreadTitle,
} from "@weave/provider-core/server/subagentProjection";
import {
  forkableSourceRunStatusError,
  forkContextTransfer,
  isForkableSourceRunStatus,
  ThreadForkServiceV2,
  canForkFromBusySource,
} from "./ThreadForkService.ts";
import { planThreadDeletion } from "./ThreadDeletion.ts";
import { isOverrideSteer } from "./overrideSteer.ts";
import { threadHasUnfinishedWork, threadUnchangedSince } from "./threadWork.ts";
import type * as ProviderAdapter from "@weave/provider-core/server/ProviderAdapter";
import * as ServerSettings from "../serverSettings.ts";
import { answersAlreadySent } from "../threadWorkspace/questionDelivery.ts";

const isMessageQuestionAnswer = Schema.is(
  Schema.Union([TrimmedNonEmptyString, Schema.NonEmptyArray(TrimmedNonEmptyString)]),
);

export class OrchestratorDispatchError extends Schema.TaggedError<OrchestratorDispatchError>()(
  "OrchestratorDispatchError",
  {
    commandId: CommandId,
    commandType: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to dispatch orchestration command ${this.commandType} (${this.commandId}).`;
  }
}

/** Side chats came or went after the person was asked, so nobody confirmed erasing these. */
export class OrchestratorThreadsChangedError extends Schema.TaggedError<OrchestratorThreadsChangedError>()(
  "OrchestratorThreadsChangedError",
  { commandId: CommandId, threadId: ThreadId },
) {
  override get message(): string {
    return "The thread's side chats have changed since you were asked. Nothing was deleted.";
  }
}

export class OrchestratorThreadAlreadyExistsError extends Schema.TaggedError<OrchestratorThreadAlreadyExistsError>()(
  "OrchestratorThreadAlreadyExistsError",
  { commandId: CommandId, threadId: ThreadId },
) {
  override get message(): string {
    return `Thread ${this.threadId} already exists. Use a new thread id.`;
  }
}

export class OrchestratorCommandRejectedError extends Schema.TaggedError<OrchestratorCommandRejectedError>()(
  "OrchestratorCommandRejectedError",
  {
    commandId: CommandId,
    commandType: Schema.String,
    detail: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return (
      this.detail ??
      `Orchestration command ${this.commandType} (${this.commandId}) was rejected before commit.`
    );
  }
}

export const isOrchestratorCommandRejectedError = Schema.is(OrchestratorCommandRejectedError);

export class OrchestratorProjectionError extends Schema.TaggedError<OrchestratorProjectionError>()(
  "OrchestratorProjectionError",
  {
    threadId: ThreadId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to load orchestration projection for thread ${this.threadId}.`;
  }
}

const isOrchestratorProjectionError = Schema.is(OrchestratorProjectionError);

export class OrchestratorDomainEventStreamError extends Schema.TaggedError<OrchestratorDomainEventStreamError>()(
  "OrchestratorDomainEventStreamError",
  {
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return "Failed while streaming orchestration domain events.";
  }
}

export class OrchestratorProviderAdapterError extends Schema.TaggedError<OrchestratorProviderAdapterError>()(
  "OrchestratorProviderAdapterError",
  {
    commandId: CommandId,
    providerInstanceId: ProviderInstanceId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Provider adapter failed while dispatching orchestration command ${this.commandId}.`;
  }
}

export class OrchestratorSubagentThreadReadOnlyError extends Schema.TaggedError<OrchestratorSubagentThreadReadOnlyError>()(
  "OrchestratorSubagentThreadReadOnlyError",
  { commandId: CommandId, threadId: ThreadId },
) {
  override get message(): string {
    return "This subagent is run by its provider and cannot take messages. Message the parent thread instead.";
  }
}

export class OrchestratorGoalLookClosedError extends Schema.TaggedError<OrchestratorGoalLookClosedError>()(
  "OrchestratorGoalLookClosedError",
  { commandId: CommandId, threadId: ThreadId },
) {
  override get message(): string {
    return "This thread takes one look at a finished goal and takes no messages. Write on the goal instead.";
  }
}

/** Another message already carries these answers, often from the same user's other window. */
export class OrchestratorAnswersAlreadySentError extends Schema.TaggedError<OrchestratorAnswersAlreadySentError>()(
  "OrchestratorAnswersAlreadySentError",
  { commandId: CommandId, threadId: ThreadId, questionIds: Schema.Array(Schema.String) },
) {
  override get message(): string {
    const ids = this.questionIds.join(", ");
    return `${this.questionIds.length === 1 ? `Your answer to ${ids} is` : `Your answers to ${ids} are`} already in another message, so this one was not sent.`;
  }
}

export class OrchestratorAdvisorySkippedError extends Schema.TaggedError<OrchestratorAdvisorySkippedError>()(
  "OrchestratorAdvisorySkippedError",
  { threadId: ThreadId, reason: Schema.Literals(["idle", "unsupported", "unavailable"]) },
) {}

/** An `onlyWhenIdle` message found a turn running or queued, and changed nothing. */
export class OrchestratorThreadBusyError extends Schema.TaggedError<OrchestratorThreadBusyError>()(
  "OrchestratorThreadBusyError",
  { threadId: ThreadId },
) {
  override get message(): string {
    return "The thread has a turn running or queued.";
  }
}

export class OrchestratorIdleCheckinSkippedError extends Schema.TaggedError<OrchestratorIdleCheckinSkippedError>()(
  "OrchestratorIdleCheckinSkippedError",
  {
    threadId: ThreadId,
    reason: Schema.Literals([
      "unavailable",
      "child-thread",
      "busy",
      "human-input",
      "background-work",
      "worker-count",
    ]),
  },
) {
  override get message(): string {
    return "The scheduled check-in no longer meets its idle conditions.";
  }
}

export class OrchestratorThreadAboveModeLimitError extends Schema.TaggedError<OrchestratorThreadAboveModeLimitError>()(
  "OrchestratorThreadAboveModeLimitError",
  {
    commandId: CommandId,
    threadId: ThreadId,
    mode: Schema.Literals(["runtime", "interaction"]),
    runtimeMode: RuntimeMode,
    interactionMode: ProviderInteractionMode,
  },
) {
  override get message(): string {
    return `Thread ${this.threadId} now runs in ${this.runtimeMode}/${this.interactionMode} mode, above what this caller may change.`;
  }
}

/** Delivering the message now would close approvals the user has not answered. */
export class OrchestratorApprovalWaitingError extends Schema.TaggedError<OrchestratorApprovalWaitingError>()(
  "OrchestratorApprovalWaitingError",
  {
    commandId: CommandId,
    threadId: ThreadId,
    /** What the first approval asks for, such as "run a command: npm test". */
    action: Schema.String,
    count: Schema.Int,
  },
) {
  override get message(): string {
    const others = this.count - 1;
    return `The agent is waiting for the user to let it ${this.action}${others === 0 ? "" : ` (and ${others} more)`}. Sending this now would decline that. Nothing was sent or declined.`;
  }
}

export class OrchestratorProviderSelectionBusyError extends Schema.TaggedError<OrchestratorProviderSelectionBusyError>()(
  "OrchestratorProviderSelectionBusyError",
  { commandId: CommandId, threadId: ThreadId },
) {
  override get message(): string {
    return `Thread ${this.threadId} has an active turn. Wait for it to finish, then retry the provider selection change.`;
  }
}

export class OrchestratorThreadToolOverridesRejectedError extends Schema.TaggedError<OrchestratorThreadToolOverridesRejectedError>()(
  "OrchestratorThreadToolOverridesRejectedError",
  {
    commandId: CommandId,
    threadId: ThreadId,
    reason: Schema.Literals([
      "busy",
      "background-work",
      "unsupported-provider",
      "protected-mcp-server",
      "invalid-mcp-server",
    ]),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "busy":
        return "A turn is running. Stop it or wait for it to finish, then reload.";
      case "background-work":
        return "The current session is still running background agents or commands, and this change would end them. Wait for them to finish, or press Stop, then try again.";
      case "unsupported-provider":
        return "Per-thread tools are available only for Claude threads.";
      case "protected-mcp-server":
        return "Weavewing's own MCP server cannot be left out of a thread.";
      case "invalid-mcp-server":
        return "An MCP server name with a double underscore cannot be left out on its own.";
    }
  }
}

const isOrchestratorDispatchError = Schema.is(OrchestratorDispatchError);

/** The ceiling refusal under however many dispatch errors wrapped it on the way out. */
function runtimePolicyCeilingCause(error: unknown) {
  let current = error;
  while (isOrchestratorDispatchError(current)) current = current.cause;
  return isRuntimePolicyAboveCeilingError(current) ? current : undefined;
}

export class OrchestratorRuntimeModeAboveCeilingError extends Schema.TaggedError<OrchestratorRuntimeModeAboveCeilingError>()(
  "OrchestratorRuntimeModeAboveCeilingError",
  {
    commandId: CommandId,
    threadId: ThreadId,
    refused: Schema.Literals(["mode", "turn"]),
    runtimeMode: RuntimeMode,
    maxRuntimeMode: RuntimeMode,
    organization: Schema.String,
  },
) {
  override get message(): string {
    const limit = managedRuntimeModeCeilingMessage(this.organization, this.maxRuntimeMode);
    return this.refused === "turn" ? `${limit} Switch this thread's mode to continue.` : limit;
  }
}

export class OrchestratorCommandPreviouslyRejectedError extends Schema.TaggedError<OrchestratorCommandPreviouslyRejectedError>()(
  "OrchestratorCommandPreviouslyRejectedError",
  {
    commandId: CommandId,
    commandType: Schema.String,
    detail: Schema.String,
  },
) {
  override get message(): string {
    return `Command ${this.commandId} was previously rejected: ${this.detail}`;
  }
}

export class OrchestratorCommandIdConflictError extends Schema.TaggedError<OrchestratorCommandIdConflictError>()(
  "OrchestratorCommandIdConflictError",
  {
    commandId: CommandId,
    commandType: Schema.String,
    receiptThreadId: ThreadId,
    commandThreadId: ThreadId,
  },
) {
  override get message(): string {
    return `Command ${this.commandId} was already handled for thread ${this.receiptThreadId} and cannot be replayed for ${this.commandThreadId}.`;
  }
}

export class OrchestratorWorkspaceSelectionRejectedError extends Schema.TaggedError<OrchestratorWorkspaceSelectionRejectedError>()(
  "OrchestratorWorkspaceSelectionRejectedError",
  {
    commandId: CommandId,
    threadId: ThreadId,
    reason: Schema.Literals([
      "deleted",
      "project-missing",
      "workspace-changed",
      "work-in-progress",
    ]),
    /** The thread that was to move, when one that goes along with it is in the way. */
    alongWith: Schema.optional(ThreadId),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "deleted":
        return "This thread was deleted.";
      case "project-missing":
        return "The destination project no longer exists.";
      case "workspace-changed":
        return "This thread's checkout changed. Review the current checkout and try again.";
      case "work-in-progress":
        return "This thread still has work in progress: a turn, a request, a rollback, background agents, or a terminal command. Stop it or let it finish before changing checkout.";
    }
  }
}

export const STOPPED_TO_SEND_REASON = "Stopped to send a new message";

export const OrchestratorV2Error = Schema.Union([
  OrchestratorDispatchError,
  OrchestratorThreadAlreadyExistsError,
  OrchestratorCommandRejectedError,
  OrchestratorProjectionError,
  OrchestratorDomainEventStreamError,
  OrchestratorProviderAdapterError,
  OrchestratorCommandPreviouslyRejectedError,
  OrchestratorCommandIdConflictError,
  OrchestratorSubagentThreadReadOnlyError,
  OrchestratorGoalLookClosedError,
  OrchestratorAnswersAlreadySentError,
  OrchestratorThreadsChangedError,
  OrchestratorIdleCheckinSkippedError,
  OrchestratorAdvisorySkippedError,
  OrchestratorThreadBusyError,
  OrchestratorThreadAboveModeLimitError,
  OrchestratorApprovalWaitingError,
  OrchestratorProviderSelectionBusyError,
  OrchestratorRuntimeModeAboveCeilingError,
  OrchestratorWorkspaceSelectionRejectedError,
  OrchestratorThreadToolOverridesRejectedError,
]);
export type OrchestratorV2Error = typeof OrchestratorV2Error.Type;

export interface OrchestratorV2DispatchResult {
  readonly sequence: number;
  readonly storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>;
  /** The command id was already accepted; analytics skip it. */
  readonly replayed?: true;
}

/** Why the orchestrator refused an approved switch before writing anything. */
export class ApprovedSwitchRefused extends Schema.TaggedError<ApprovedSwitchRefused>()(
  "ApprovedSwitchRefused",
  { reason: Schema.Literals(["queued_run", "not_started", "not_adoptable"]) },
) {}

export interface ApprovedProviderSwitchAdoption {
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly handoffs: ReadonlyArray<OrchestrationV2ContextHandoff>;
  /** What the switch delivered, for its handoff row. */
  readonly carry?: OrchestrationV2HandoffCarry;
  /** Records preparation created itself rather than took from the send's plan. */
  readonly createdByPreparation?: ReadonlyArray<string>;
  /** The run the destination was prepared for; another run never adopts it. */
  readonly preparedRunId: RunId;
}

export interface ApprovedProviderSwitch {
  readonly planId: string;
  /** Returns what the run's turn start must find again before it sends. */
  readonly verify: (planned: {
    readonly runId: RunId;
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
  }) => Effect.Effect<
    {
      readonly binding: OrchestrationV2ApprovedSwitch;
      /** A destination prepared and injected before the send, recorded with it. */
      readonly adoption?: ApprovedProviderSwitchAdoption;
    },
    OrchestratorDispatchError
  >;
}

export interface OrchestratorV2Shape {
  readonly resumeQueuedRuns: Effect.Effect<number, OrchestratorV2Error>;
  readonly recoverDelegatedTasks: Effect.Effect<void>;
  readonly recoverDelegatedTask: (
    threadId: ThreadId,
    options?: {
      readonly sourceRunId?: RunId;
      readonly completedRunId?: RunId;
      /** A wake owed to the thread was just tried, so its task waits for no further one. */
      readonly wakeOffered?: boolean;
    },
  ) => Effect.Effect<void, OrchestratorProjectionError>;
  /** Commits cancellation with the child's Stop after descendants accept stopping. */
  readonly cancelDelegatedTask: <E, R>(input: {
    readonly parentThreadId: ThreadId;
    readonly taskId: NodeId;
    readonly command: Extract<OrchestrationV2ServerCommand, { readonly type: "thread.stop" }>;
    readonly stopDescendants: (
      dispatch: OrchestratorV2Shape["dispatch"],
    ) => Effect.Effect<void, E, R>;
  }) => Effect.Effect<void, E | OrchestratorV2Error, R>;
  /** The note a helper's report carries when its thread has no recorded tool use, or "". */
  readonly toolUseNote: (
    childThreadId: ThreadId,
    status: string,
    report: string,
  ) => Effect.Effect<string, ProjectionStoreV2Error>;
  readonly delegatedTaskResultPending: (
    childThreadId: ThreadId,
    taskId?: NodeId,
  ) => Effect.Effect<boolean, OrchestratorProjectionError>;
  readonly restartContinuationPending: (run: OrchestrationV2Run) => Effect.Effect<boolean>;
  /** Declined continuations emit no thread event; this still wakes waiters. */
  readonly awaitRestartContinuation: (run: OrchestrationV2Run) => Effect.Effect<void>;
  readonly dispatch: (
    command: DispatchedCommand,
  ) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>;
  /**
   * Sends a provider switch the user approved. `verify` runs under the thread lock with the
   * planned run before anything is written, and the commit consumes the switch's reservation.
   */
  readonly dispatchApprovedProviderSwitch: (
    command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
    approved: ApprovedProviderSwitch,
  ) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>;
  /**
   * Plans an immediate provider-switch send under the thread lock without committing anything.
   * Returns the run it would start and the events it would record, or null when the send would
   * not start a run that carries a switch record.
   */
  readonly planProviderSwitch: (
    command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
  ) => Effect.Effect<
    {
      readonly runId: RunId;
      readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
    } | null,
    OrchestratorV2Error
  >;
  readonly autoArmLimitRecovery: (input: {
    readonly commandId: CommandId;
    readonly threadId: ThreadId;
    readonly limitRecovery: OrchestrationV2LimitRecoveryUpdate;
  }) => Effect.Effect<void, OrchestratorV2Error>;
  readonly searchThreadStream: (
    input: OrchestrationV2SearchThreadInput,
  ) => Stream.Stream<OrchestrationV2SearchThreadResult, OrchestratorV2Error>;
  readonly searchThread: (
    input: OrchestrationV2SearchThreadInput,
  ) => Effect.Effect<OrchestrationV2SearchThreadResult, OrchestratorV2Error>;
  readonly getThreadHistoryPage: (
    threadId: ThreadId,
    cursor: string,
    throughEntryId?: string,
    conversationOnly?: boolean,
    workMode?: "deferred" | "work",
    wide?: boolean,
  ) => Effect.Effect<OrchestrationV2ThreadHistoryPage, OrchestratorV2Error>;
  readonly getTimelinePage: (
    threadId: ThreadId,
    options: ProjectionTimelinePageOptions,
  ) => Effect.Effect<ProjectionTimelinePage, OrchestratorProjectionError>;
  readonly getMessageCount: (threadId: ThreadId) => Effect.Effect<number, OrchestratorV2Error>;
  /** The user-authored input message of the thread's current run, or null. */
  readonly getCurrentUserMessageId: (
    threadId: ThreadId,
    options?: CurrentUserMessageOptions,
  ) => Effect.Effect<MessageId | null, OrchestratorV2Error>;
  readonly getCurrentCorrectionPrompt: (
    threadId: ThreadId,
  ) => Effect.Effect<CorrectionPrompt, OrchestratorV2Error>;
  /** How many prompts the user typed in the thread after each ISO time in `after`, capped. */
  readonly countUserPromptsAfter: (
    threadId: ThreadId,
    after: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<number>, OrchestratorV2Error>;
  readonly getMessagesById: (
    threadId: ThreadId,
    messageIds: ReadonlyArray<MessageId>,
  ) => Effect.Effect<
    ReadonlyMap<MessageId, OrchestrationV2ConversationMessage>,
    OrchestratorV2Error
  >;
  readonly getTranscriptByteFloor: (
    threadId: ThreadId,
    limit: number,
  ) => Effect.Effect<number, OrchestratorV2Error>;
  readonly getTurnItem: (input: {
    readonly threadId: ThreadId;
    readonly itemId: TurnItemId;
  }) => Effect.Effect<OrchestrationV2TurnItem | null, OrchestratorV2Error>;
  readonly getRunOutlines: (
    threadId: ThreadId,
  ) => Effect.Effect<ReadonlyArray<ProjectionRunOutline>, OrchestratorV2Error>;
  readonly getThreadRecords: <K extends ProjectionRecordField>(
    threadId: ThreadId,
    fields: ReadonlyArray<K>,
    filter?: ProjectionRecordFilter,
  ) => Effect.Effect<ProjectionRecords<K>, OrchestratorV2Error>;
  readonly listAppOwnedChildThreadIds: (
    threadId: ThreadId,
  ) => Effect.Effect<ReadonlyArray<ThreadId>, OrchestratorV2Error>;
  readonly getThreadProjection: (
    threadId: ThreadId,
  ) => Effect.Effect<OrchestrationV2ThreadProjection, OrchestratorV2Error>;
  readonly getCheckpointContext: (
    threadId: ThreadId,
  ) => Effect.Effect<ProjectionCheckpointContext, OrchestratorV2Error>;
  readonly getThreadSnapshot: (threadId: ThreadId) => Effect.Effect<
    {
      readonly schemaVersion: number;
      readonly snapshotSequence: number;
      readonly projection: OrchestrationV2ThreadProjection;
    },
    OrchestratorV2Error
  >;
  readonly getThreadSnapshotWindow: (
    threadId: ThreadId,
    options: Parameters<ProjectionStoreV2["Service"]["getThreadSnapshotWindow"]>[1],
  ) => Effect.Effect<
    {
      readonly schemaVersion: number;
      readonly snapshotSequence: number;
      readonly projection: OrchestrationV2ThreadProjection;
    },
    OrchestratorV2Error
  >;
  readonly getPullRequestSnapshot: (
    options: Parameters<ProjectionStoreV2["Service"]["getPullRequestSnapshot"]>[0],
  ) => Effect.Effect<
    Effect.Success<ReturnType<ProjectionStoreV2["Service"]["getPullRequestSnapshot"]>>,
    OrchestratorV2Error
  >;
  readonly getAgentAwarenessSnapshot: (
    threadId?: ThreadId,
  ) => Effect.Effect<
    Effect.Success<ReturnType<ProjectionStoreV2["Service"]["getAgentAwarenessSnapshot"]>>,
    OrchestratorV2Error
  >;
  readonly getShellSnapshot: (
    options?: ShellSnapshotOptions,
  ) => Effect.Effect<OrchestrationV2ThreadShellSnapshot, OrchestratorV2Error>;
  readonly listThreadWaiting: () => Effect.Effect<
    ReadonlyArray<ThreadWaitingEntry>,
    OrchestratorV2Error
  >;
  readonly listActiveSubagentThreadIds: () => Effect.Effect<
    ReadonlyArray<ThreadId>,
    OrchestratorV2Error
  >;
  readonly countThreads: () => Effect.Effect<number, OrchestratorV2Error>;
  readonly listActiveShellIndex: () => Effect.Effect<
    ReadonlyArray<ActiveShellIndexEntry>,
    OrchestratorV2Error
  >;
  readonly listActiveThreads: (
    projectId?: ProjectId,
  ) => Effect.Effect<ReadonlyArray<ActiveThreadListEntry>, OrchestratorV2Error>;
  readonly listOlderSettledThreads: (
    query: OlderSettledThreadsQuery,
  ) => Effect.Effect<OlderSettledThreadsListing, OrchestratorV2Error>;
  readonly readShellSnapshot: (
    options?: ShellSnapshotOptions,
  ) => Effect.Effect<
    Effect.Effect<OrchestrationV2ThreadShellSnapshot, OrchestratorV2Error>,
    OrchestratorV2Error
  >;
  readonly getThreadShell: (
    threadId: ThreadId,
  ) => Effect.Effect<OrchestrationV2ThreadShell | null, OrchestratorV2Error>;
  readonly canSettleDelegate: (
    threadId: ThreadId,
    projectId?: ProjectId,
  ) => Effect.Effect<boolean, OrchestratorV2Error>;
  /** Titles of the given threads that exist, archived ones included. */
  readonly getThreadLinkMetadata: (
    threadIds: ReadonlyArray<ThreadId>,
  ) => Effect.Effect<Record<ThreadId, OrchestrationV2ThreadLinkMetadata>, OrchestratorV2Error>;
  readonly getRemovableAttachmentIds: ProjectionStoreV2["Service"]["getRemovableAttachmentIds"];
  readonly getThreadTitles: (
    threadIds: ReadonlyArray<ThreadId>,
  ) => Effect.Effect<Record<ThreadId, string>, OrchestratorV2Error>;
  /** The labels on threads that are not archived, the most used first. */
  readonly listThreadLabels: Effect.Effect<ReadonlyArray<string>, OrchestratorV2Error>;
  readonly getThreadEventSequence: (
    threadId: ThreadId,
  ) => Effect.Effect<number, OrchestratorV2Error>;
  readonly streamStoredEvents: Stream.Stream<OrchestrationV2StoredEvent, OrchestratorV2Error>;
  /** Events arrive projected for the wire and shared by every subscriber; never mutate them. */
  readonly streamStoredEventsFrom: (input?: {
    readonly threadId?: ThreadId;
    readonly afterSequence?: number;
    readonly eventType?: OrchestrationV2DomainEvent["type"];
  }) => Stream.Stream<OrchestrationV2StoredEvent, OrchestratorV2Error>;
  readonly streamDomainEvents: Stream.Stream<OrchestrationV2DomainEvent, OrchestratorV2Error>;
  /** Unbounded, for workers that resume from a stored cursor. */
  readonly streamDomainEventsFrom: (input: {
    readonly eventType?: OrchestrationV2DomainEvent["type"];
    readonly afterSequence: number;
  }) => Stream.Stream<OrchestrationV2StoredEvent, OrchestratorV2Error>;
  readonly latestDomainEventSequence: Effect.Effect<number, OrchestratorV2Error>;
}

export class OrchestratorV2 extends Context.Service<OrchestratorV2, OrchestratorV2Shape>()(
  "weave/orchestration-v2/Orchestrator/OrchestratorV2",
) {}

/** Run ordinals can skip values: a queued run moves past newer runs when it starts. */
function nextRunOrdinal(projection: Pick<OrchestrationV2ThreadProjection, "runs">): number {
  return projection.runs.reduce((max, run) => Math.max(max, run.ordinal), 0) + 1;
}

/**
 * Whether a notification brings news of other threads, goals or pull requests. The thread may have
 * been done for hours by then, unlike one that waits for its own background work or helpers.
 */
function isNewsFromOutside(
  message: Pick<OrchestrationV2ConversationMessage, "notification" | "origin">,
): boolean {
  switch (message.notification?.source.kind) {
    case undefined:
    case "delegated_task":
    case "subagent":
    case "command":
    case "background_task":
    case "system":
      return false;
    case "monitor":
      // A provider's own monitor wakes the thread as its other background work does.
      return !(
        message.origin?.kind === "system" && message.origin.event === "background task continuation"
      );
    default:
      return true;
  }
}

/**
 * Stamp at wake start; queued prompts lack start times and delegated results jump the queue.
 * Auto-drained agent messages and outside news continue active work; explicit queue starts reset it.
 */
function wakeWorkStartedAt(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "subagents">,
  trigger: Pick<
    OrchestrationV2ConversationMessage,
    "createdBy" | "creationSource" | "senderThreadId" | "notification" | "origin"
  > & {
    readonly delegatedCompletion?: unknown;
    readonly restartContinuationOfRunId?: RunId | undefined;
  },
  delivery: "immediate" | "automatic-queue" | "explicit-queue" = "immediate",
): Pick<OrchestrationV2Run, "workStartedAt"> {
  const continuesByItself =
    trigger.notification !== undefined &&
    (delivery === "automatic-queue" || !isNewsFromOutside(trigger));
  if (
    !continuesByItself &&
    trigger.delegatedCompletion === undefined &&
    trigger.restartContinuationOfRunId === undefined &&
    !(
      trigger.createdBy === "agent" &&
      trigger.creationSource === "mcp" &&
      trigger.senderThreadId !== undefined &&
      (delivery === "automatic-queue" ||
        (delivery === "immediate" &&
          projection.subagents.some(
            (subagent) =>
              subagent.origin === "app_owned" && subagent.childThreadId === trigger.senderThreadId,
          )))
    )
  ) {
    return {};
  }
  const previous = projection.runs
    .flatMap((run) => (run.startedAt === null ? [] : [{ run, startedAt: run.startedAt }]))
    .toSorted(
      (left, right) =>
        DateTime.Order(right.startedAt, left.startedAt) || right.run.ordinal - left.run.ordinal,
    )[0]?.run;
  return previous === undefined ? {} : { workStartedAt: orchestrationV2RunWorkStartedAt(previous) };
}

const threadPullRequestLinksEqual = Schema.toEquivalence(Schema.NullOr(ThreadLinkedPullRequest));

function sameDevelopmentEnvironmentCheckout(
  left: OrchestrationV2DevelopmentEnvironmentCheckout | null,
  right: OrchestrationV2DevelopmentEnvironmentCheckout | null,
): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.xwingEnvironmentId === right.xwingEnvironmentId &&
    left.repositorySource === right.repositorySource &&
    left.checkoutPath === right.checkoutPath
  );
}

function commandThreadId(command: OrchestrationV2ServerCommand): ThreadId {
  switch (command.type) {
    case "thread.create":
    case "thread.archive":
    case "thread.unarchive":
    case "thread.delete":
    case "thread.waiting.sync":
    case "thread.record-drafts.sync":
    case "thread.pending-decisions.sync":
    case "thread.settle":
    case "thread.auto-settle":
    case "thread.delegate.settle":
    case "thread.settle-delegates":
    case "thread.unsettle":
    case "thread.snooze":
    case "thread.unsnooze":
    case "thread.auto-settle.set":
    case "thread.pin":
    case "thread.unpin":
    case "thread.pin.reorder":
    case "thread.active.reorder":
    case "thread.tag.set":
    case "thread.sidebar-group.set":
    case "thread.tool-overrides.set":
    case "thread.visit":
    case "thread.mark-unread":
    case "thread.metadata.update":
    case "thread.pull-request.link":
    case "thread.pull-request.unlink":
    case "thread.pull-request-link.sync":
    case "thread.pull-request.watch":
    case "thread.pull-request-watch.sync":
    case "thread.pull-request-watch.checks-reopen":
    case "thread.pull-request.sync":
    case "thread.title.regeneration.complete":
    case "thread.workspace.select":
    case "thread.runtime-mode.set":
    case "thread.runtime-mode.apply":
    case "thread.interaction-mode.set":
    case "thread.model-selection.set":
    case "provider-session.detach":
    case "message.dispatch":
    case "notification.delivery.accept":
    case "prepared-run.release":
    case "prepared-run.progress":
    case "prepared-run.fail":
    case "prepared-run.retry":
    case "subagent.stop":
    case "run.interrupt":
    case "queued-message.promote-to-steer":
    case "queued-run.start":
    case "queue.resume":
    case "queued-run.reorder":
    case "queued-run.cancel":
    case "queued-run.edit":
    case "runtime-request.respond":
    case "runtime-request.delivery.fail":
    case "thread.user-input.dismiss":
    case "checkpoint.rollback":
    case "checkpoint.rollback.fail":
    case "thread.background-work.settle":
    case "thread.interrupt.unresponsive":
    case "thread.stop":
    case "provider.switch":
      return command.threadId;
    case "delegated_task.request":
    case "delegated_task.remote.request":
    case "delegated_task.remote.complete":
    case "delegated_task.remote.stop":
    case "delegated_task.wake-policy":
    case "delegated_task.completion-delivery.acknowledge":
    case "delegated_task.completion-delivery.dispose":
    case "thread.created.record":
      return command.parentThreadId;
    case "secret_request.record":
    case "link_request.record":
    case "message.summary.set":
    case "comment.create":
    case "comment.reply":
    case "comment.resolve":
    case "comment.reopen":
    case "comment.check.retry":
    case "comment.pop-out":
    case "comment.entry.write":
    case "comment.check.update":
    case "comment.check.start":
    case "comment.check.settle":
    case "comment.verdict.record":
    case "comment.agent-post":
    case "comment-base.rebuild.retry":
    case "comment-base.rebuild.start":
    case "comment-base.rebuild.settle":
    case "comment-base.rebuild.complete":
      return command.threadId;
    case "thread.fork":
    case "thread.merge_back":
      return command.targetThreadId;
  }
}

/** Every thread the command reads from or writes to. */
const commandThreadIds = (command: OrchestrationV2ServerCommand): ReadonlyArray<ThreadId> => [
  commandThreadId(command),
  ...(command.type === "thread.fork" || command.type === "thread.merge_back"
    ? [command.sourceThreadId]
    : command.type === "thread.created.record"
      ? [command.targetThreadId]
      : command.type === "delegated_task.request" && command.contextSource !== undefined
        ? [command.contextSource.threadId]
        : []),
];

/**
 * The server's own copies of facts kept elsewhere, such as a pull request's state. An agent's
 * change can bring them to threads of any profile, and they carry nothing the agent wrote.
 */
const MIRROR_COMMANDS: ReadonlySet<OrchestrationV2ServerCommand["type"]> = new Set([
  "thread.waiting.sync",
  "thread.record-drafts.sync",
  "thread.pending-decisions.sync",
  "thread.pull-request-link.sync",
  "thread.pull-request-watch.sync",
  "thread.pull-request-watch.checks-reopen",
  "thread.pull-request.sync",
]);

const MOVED_MEANWHILE = "moved-meanwhile" as const;

/** All a parent learns of a helper that the user moved to another profile. */
const HELPER_IS_ELSEWHERE =
  "This helper was moved to another profile; its reports no longer arrive here.";

/** A message the server words itself, for an agent to read. */
const isServerMessage = (command: OrchestrationV2ServerCommand) =>
  (command.type === "message.dispatch" ||
    (command.type === "thread.create" && command.initialMessage !== undefined)) &&
  command.creationSource === "server";

/** The threads whose profile decides whether the command may run, the one it writes to first. */
const reachedThreadIds = (command: OrchestrationV2ServerCommand) =>
  MIRROR_COMMANDS.has(command.type) ? [] : commandThreadIds(command);

// Validate before resolving the request: adapters may otherwise coerce unusable answers.
const decodeUserInputAnswers = Schema.decodeUnknownEffect(
  Schema.Record(
    Schema.String,
    Schema.Union([
      Schema.String,
      Schema.Array(Schema.String),
      Schema.Struct({ answers: Schema.Array(Schema.String) }),
    ]),
  ),
);

function withoutSummary<T extends { readonly summary?: string | undefined }>(
  value: T,
): Omit<T, "summary"> {
  const { summary: _summary, ...rest } = value;
  return rest;
}

const MAX_LATER_TITLE_TRIES = 3;

function pendingThreadTitleGenerationEffect(
  commandId: CommandId,
  threadId: ThreadId,
  kind:
    | { readonly type: "initial"; readonly messageId: MessageId }
    | { readonly type: "regenerate" },
): PendingOrchestrationEffectV2 {
  return {
    id: `effect:${commandId}:thread-title.generate`,
    commandId,
    threadId,
    request: { type: "thread-title.generate", kind },
  };
}

// Clients seed a new thread with its first message, and empty threads start as "New thread" or
// an agent's placeholder. Any other title on a thread without messages was chosen on purpose.
// Forks and side chats are titled from their source history instead.
function hasTitleSetBeforeFirstMessage(
  thread: OrchestrationV2AppThread,
  titleSeed: string | undefined,
): boolean {
  const title = thread.title.trim();
  return (
    thread.forkedFrom === null &&
    thread.lineage.sideChat !== true &&
    title.length > 0 &&
    title !== "New thread" &&
    !isPlaceholderThreadTitle(title) &&
    title !== titleSeed?.trim()
  );
}

function delegatedTasksStopEffect(command: {
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly reason?: string | undefined;
  readonly byUserAt?: DateTime.Utc | undefined;
}): PendingOrchestrationEffectV2 {
  return {
    id: `effect:${command.commandId}:delegated-tasks.stop`,
    commandId: command.commandId,
    threadId: command.threadId,
    request: {
      type: "delegated-tasks.stop",
      ...(command.reason === undefined ? {} : { reason: command.reason }),
      ...(command.byUserAt === undefined ? {} : { byUserAt: command.byUserAt }),
    },
  };
}

/** The running item `prepared-run.release` completes once the run's checkout is ready. */
function workspacePreparationTurnItem(input: {
  readonly id: TurnItemId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly nodeId: NodeId;
  readonly providerThreadId: OrchestrationV2ProviderThread["id"];
  readonly ordinal: number;
  readonly now: DateTime.Utc;
}): OrchestrationV2TurnItem {
  return {
    id: input.id,
    threadId: input.threadId,
    runId: input.runId,
    nodeId: input.nodeId,
    providerThreadId: input.providerThreadId,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: input.ordinal,
    status: "running",
    title: WORKSPACE_PREPARATION_INPUT,
    startedAt: input.now,
    completedAt: null,
    updatedAt: input.now,
    type: "command_execution",
    input: WORKSPACE_PREPARATION_INPUT,
  };
}
const RUNTIME_REQUEST_DELIVERY_FAILED_MESSAGE =
  "Weavewing could not confirm that your answer reached the agent. If the run stays stuck, stop it and try again.";

function withoutPreparationResult(
  item: Extract<OrchestrationV2TurnItem, { readonly type: "command_execution" }>,
) {
  const { output: _output, exitCode: _exitCode, outputIndicatesFailure: _failure, ...rest } = item;
  return rest;
}

/** Stop ended this task, so its result is not delivered to the parent agent. */
function cancelledAppOwnedTask(
  task: OrchestrationV2Subagent,
  now: DateTime.Utc,
): OrchestrationV2Subagent {
  return {
    ...task,
    status: "cancelled",
    completedAt: now,
    updatedAt: now,
    completionDelivery: { state: "disposed", observedByRunId: null },
  };
}

function askedForLinkedMachine(
  card: Extract<OrchestrationV2TurnItem, { readonly type: "link_request" }>,
  linked: Extract<OrchestrationV2InternalCommand, { readonly type: "link_request.record" }>,
): boolean {
  if (card.requestedAccess !== linked.requestedAccess) return false;
  if (card.environmentId !== undefined) return card.environmentId === linked.linkedEnvironmentId;
  if (card.url !== undefined) return linked.url !== undefined && card.url === linked.url;
  const normalize = (text: string | undefined) => text?.trim().toLowerCase() ?? "";
  const hint = normalize(card.hint);
  return hint !== "" && hint === normalize(linked.hint) && hint === normalize(linked.linkedLabel);
}

// A workspace change detaches the session, which can settle the calling run at once. Queuing its
// follow-up in a later command would let a delegated task report its result before that exists.
function workspaceChangeContinuation(
  command: Extract<
    OrchestrationV2ServerCommand,
    { readonly type: "thread.metadata.update" | "thread.workspace.select" }
  >,
): Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }> | undefined {
  return command.continuation === undefined
    ? undefined
    : {
        type: "message.dispatch",
        origin: { kind: "system", event: "workspace continuation" },
        commandId: command.commandId,
        threadId: command.threadId,
        messageId: command.continuation.messageId,
        text: command.continuation.text,
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "mcp",
      };
}

// A later command for the first message would leave the new thread committed with no run,
// and every client would show it idle until that command landed.
function threadCreateInitialMessage(
  command: Extract<OrchestrationV2Command, { readonly type: "thread.create" }>,
): Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }> | undefined {
  if (command.initialMessage === undefined) return undefined;
  const { workspaceStrategy, ...message } = command.initialMessage;
  return {
    ...message,
    type: "message.dispatch",
    commandId: command.commandId,
    threadId: command.threadId,
    modelSelection: command.modelSelection,
    dispatchMode:
      workspaceStrategy === undefined
        ? { type: "start_immediately" }
        : { type: "defer_start", workspaceStrategy },
    createdBy: command.createdBy,
    creationSource: command.creationSource,
  };
}

// Provider wakes and child results can start follow-up work; monitor updates only report progress.
// Dispatch takes the parent's lock for follow-ups because intake writes the parent.
function mayStartSubagentFollowup(
  command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
): boolean {
  if (command.scheduledTaskId !== undefined || command.restartContinuationOfRunId !== undefined)
    return false;
  if (command.delegatedCompletion !== undefined) return true;
  if (command.notification !== undefined)
    return (
      command.notification.source.kind !== "monitor" || command.notification.outcome !== "updated"
    );
  return (
    command.createdBy === "user" ||
    command.creationSource === "mcp" ||
    command.usageLimitContinuationOfRunId !== undefined
  );
}

/** Waiting runs only drain post-terminal output; their agent turn is over and still needs a wake. */
function isLiveRun(run: OrchestrationV2Run): boolean {
  return run.status === "preparing" || run.status === "starting" || run.status === "running";
}

function hasLiveRun(projection: Pick<OrchestrationV2ThreadProjection, "runs">): boolean {
  return projection.runs.some(isLiveRun);
}

function withPullRequestWatch(
  link: ThreadPullRequestLink,
  watch: ThreadPullRequestWatch | undefined,
): ThreadPullRequestLink {
  const { watch: previous, endedWatch, ...rest } = link;
  if (watch !== undefined) return { ...rest, watch };
  const ended = previous ?? endedWatch;
  return ended === undefined ? rest : { ...rest, endedWatch: ended };
}

function syncedPullRequestWatch(
  existing: ThreadPullRequestWatch | undefined,
  command: {
    readonly watch: ThreadPullRequestWatch | null;
    readonly checksPendingBefore?: boolean | undefined;
  },
): ThreadPullRequestWatch | undefined {
  if (command.watch === null) return undefined;
  // A push cleared the answer while this read was in flight, so its answer is the old head's.
  if (command.checksPendingBefore === undefined || existing?.checksPending !== undefined) {
    return command.watch;
  }
  return withoutChecksAnswer(command.watch);
}

const withoutChecksAnswer = ({
  checksPending: _answer,
  ...watch
}: ThreadPullRequestWatch): ThreadPullRequestWatch => watch;

function legacyPullRequestLink(
  thread: OrchestrationV2AppThread,
  linked: ThreadLinkedPullRequest,
  now: DateTime.Utc,
): ThreadPullRequestLink {
  const key = legacyThreadPullRequestKey(linked);
  const existing = threadPullRequestsOf(thread).find((link) =>
    threadPullRequestKeysEqual(link, key),
  );
  return withPullRequestWatch(
    {
      ...key,
      url: canonicalizeGitCafePullRequestUrl(linked.url),
      source: "manual",
      linkedAt: DateTime.formatIso(now),
      snapshot: null,
      stack: null,
      ...(existing?.repositoryWebUrl !== undefined && {
        repositoryWebUrl: existing.repositoryWebUrl,
      }),
      ...(existing?.endedWatch && { endedWatch: existing.endedWatch }),
    },
    existing?.watch,
  );
}

const DELEGATED_RESULT_INLINE_BYTES = 16_000;

/** A task settled within this of its report needs no separate written time. */
const DELEGATED_REPORT_HELD_MS = 60_000;

const reportAgeMs = (writtenAt: DateTime.Utc, now: DateTime.Utc) =>
  DateTime.toEpochMillis(now) - DateTime.toEpochMillis(writtenAt);

/**
 * Whether a report that background work held back waits for the turn its helper is in now. That turn
 * often reads what the work produced, so the report would arrive outdated on its own.
 */
const heldReportWaitsForTurn = (
  runs: ReadonlyArray<OrchestrationV2Run>,
  reported: OrchestrationV2Run,
  now: DateTime.Utc,
) => {
  if (runOutcome(reported) !== "completed" || reported.completedAt === null) return false;
  const age = reportAgeMs(reported.completedAt, now);
  return (
    age > DELEGATED_REPORT_HELD_MS &&
    age < HELD_REPORT_LIMIT_MS &&
    runs.some((run) => run.id !== reported.id && isLiveRun(run))
  );
};

/**
 * The text of the message that gives a parent its finished tasks. Reports that share a message are
 * block quotes, so only Weave writes at the start of a line and no report can add another's label.
 * `helperReportsText` quotes a lone report for the agent.
 */
export function delegatedCompletionWakeDetail(
  taskIds: ReadonlyArray<string>,
  tasks: ReadonlyArray<
    Pick<
      OrchestrationV2Subagent,
      "id" | "title" | "status" | "completedAt" | "result" | "sharesReportOf"
    >
  >,
): string {
  let remainingBytes = DELEGATED_RESULT_INLINE_BYTES;
  const finishedAt = (task: (typeof tasks)[number] | undefined) =>
    task?.completedAt == null ? 0 : DateTime.toEpochMillis(task.completedAt);
  const entries = taskIds.map((taskId) => ({
    taskId,
    task: tasks.find((candidate) => candidate.id === taskId),
  }));
  const reportOf = ({ taskId, task }: (typeof entries)[number]) => task?.sharesReportOf ?? taskId;
  return entries
    .filter(
      (entry, index) => entries.findIndex((other) => reportOf(other) === reportOf(entry)) === index,
    )
    .toSorted((left, right) => finishedAt(right.task) - finishedAt(left.task))
    .map((entry) => {
      const { taskId, task } = entry;
      const answered = entries
        .filter((other) => reportOf(other) === reportOf(entry))
        .map((other) => other.taskId);
      const threadLabel = oneLine(task?.title?.trim() || "Untitled");
      const withoutResult =
        task !== undefined && subagentEndedWithoutResult(task.status, task.result);
      const outcome = withoutResult ? "ended without a result" : task?.status;
      const status = outcome === undefined ? " reached a terminal state" : ` [${outcome}]`;
      // Always present: how long this message will wait in the parent's queue is unknown here.
      const finished =
        task?.completedAt == null ? "" : `, finished ${DateTime.formatIso(task.completedAt)}`;
      const label = `${threadLabel} (${answered.join(", ")})${status}${finished}`;
      if (task?.result != null) {
        const report = subagentReportText(task.result, task.status);
        const detail = `${label}:\n${taskIds.length > 1 ? blockQuote(report) : report}`;
        const bytes = Buffer.byteLength(detail);
        if (bytes <= remainingBytes) {
          remainingBytes -= bytes;
          return detail;
        }
      }
      return withoutResult
        ? `${label}.`
        : `${label}. Use task_status with taskId ${taskId} to read the result.`;
    })
    .join("\n\n");
}

function delegatedTaskTerminalStatus(
  status: OrchestrationV2Run["status"],
): OrchestrationV2Subagent["status"] | null {
  switch (status) {
    case "completed":
    case "failed":
    case "cancelled":
    case "interrupted":
      return status;
    case "rolled_back":
      return "cancelled";
    case "preparing":
    case "queued":
    case "starting":
    case "running":
    case "waiting":
      return null;
  }
}

/** Failed worktree setup keeps the queue held so queued messages cannot start in the project checkout. */
function worktreeSetupPending(
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "runs">,
): boolean {
  return (
    projection.thread.worktreePath === null &&
    projection.runs.some(
      (run) =>
        (run.status === "failed" || run.status === "interrupted") &&
        run.workspacePreparation?.type === "worktree",
    )
  );
}

/** An edit from another device must not be sent, taken back or removed by someone who never saw it. */
const refuseEditedSince = (
  command: Extract<
    OrchestrationV2Command,
    { readonly type: "queued-message.promote-to-steer" | "queued-run.start" | "queued-run.cancel" }
  >,
  message: Pick<OrchestrationV2ConversationMessage, "updatedAt"> | undefined,
) =>
  command.expectedMessageUpdatedAt === undefined ||
  message === undefined ||
  DateTime.Equivalence(command.expectedMessageUpdatedAt, message.updatedAt)
    ? Effect.void
    : Effect.fail(
        new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "This message was edited in the meantime. Check the new text, then try again.",
        }),
      );

/**
 * The only way out of a hold. A message that the agent may have received would arrive twice, so
 * nothing but its own Send now lets it out.
 */
const releaseHolds = (
  runs: ReadonlyArray<OrchestrationV2Run>,
  sentNowRunId?: RunId,
): ReadonlyArray<OrchestrationV2Run> =>
  runs
    .filter((run) => run.id === sentNowRunId || run.queueHeld !== true || resumeReleases(run))
    .map(({ heldByRestart: _reason, ...run }) => ({ ...run, queueHeld: false }));

function nextQueuedRun(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
): OrchestrationV2Run | undefined {
  return queuedRunsInDeliveryOrder(projection).find((run) => run.queueHeld !== true);
}

function queuedRunModelSelection(
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "messages">,
  run: OrchestrationV2Run,
): ModelSelection {
  const message = projection.messages.find((candidate) => candidate.id === run.userMessageId);
  return followsCurrentConversation(message)
    ? projection.thread.modelSelection
    : run.modelSelection;
}

function queuedRunBatch(projection: OrchestrationV2ThreadProjection, first: OrchestrationV2Run) {
  const messages = new Map(projection.messages.map((message) => [message.id, message]));
  const transfers = new Set(projection.contextTransfers.map((transfer) => transfer.targetRunId));
  const previouslyDelivered = new Set(projection.turnItems.map((item) => item.runId));
  const batch = [first];
  let textBytes = 0;
  const canCombine = (run: OrchestrationV2Run) => {
    const message = messages.get(run.userMessageId);
    // Attachments and slash commands have provider-specific input/control semantics.
    return (
      run.queueHeld !== true &&
      run.startedAt === null &&
      !previouslyDelivered.has(run.id) &&
      run.rootNodeId !== null &&
      run.activeAttemptId !== null &&
      run.providerThreadId !== null &&
      run.inputMessageIds === undefined &&
      run.restartContinuationOfRunId === undefined &&
      run.manualContinuationOfRunId === undefined &&
      run.usageLimitContinuationOfRunId === undefined &&
      run.workspacePreparation === undefined &&
      run.freshContext !== true &&
      !transfers.has(run.id) &&
      message !== undefined &&
      // An automation's prompt keeps a run of its own, which its limit and history go by.
      message.scheduledTaskId === undefined &&
      // So does a comment check's, which its verdict and its slot go by.
      !isCommentCheckMessage(message) &&
      message.context?.sideChatRefresh === undefined &&
      batch.length < 20 &&
      textBytes + Buffer.byteLength(message.text, "utf8") <= 100_000 &&
      !isStalePullRequestWatchWake(projection, run) &&
      // Native wakes drain adapter-owned output without submitting a prompt.
      !(message.createdBy === "agent" && message.creationSource === "provider") &&
      // The adapter applies a context rewind only to the turn that sends its own continuation.
      !isContextRewindContinuation(message.origin) &&
      message.attachments.length === 0 &&
      !message.text.trimStart().startsWith("/")
    );
  };
  if (!canCombine(first)) return batch;
  textBytes = Buffer.byteLength(messages.get(first.userMessageId)!.text, "utf8");
  const ordered = queuedRunsInDeliveryOrder(projection);
  const selection = queuedRunModelSelection(projection, first);
  for (const run of ordered.slice(ordered.findIndex((run) => run.id === first.id) + 1)) {
    if (
      !canCombine(run) ||
      !modelSelectionsEqual(selection, queuedRunModelSelection(projection, run))
    )
      break;
    batch.push(run);
    textBytes += Buffer.byteLength(messages.get(run.userMessageId)!.text, "utf8");
  }
  return batch;
}

/** The selection the thread will be on once every queued run has started. */
function queueTailModelSelection(
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "runs" | "messages">,
): ModelSelection {
  return (
    queuedRunsInDeliveryOrder(projection).findLast(
      (run) =>
        !followsCurrentConversation(
          projection.messages.find((message) => message.id === run.userMessageId),
        ),
    )?.modelSelection ?? projection.thread.modelSelection
  );
}

/**
 * The provider's latest run stopped on its usage limit and nothing ran after it.
 * With `now` (automatic starts), a run on another provider since does not lift
 * a reported reset still in the future; an unknown reset is lifted, as transient 429s are.
 */
function usageLimitHoldsQueue(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "turnItems" | "providerSessions">,
  providerInstanceId: ModelSelection["instanceId"],
  now?: DateTime.Utc,
): boolean {
  let latestSession: OrchestrationV2ThreadProjection["providerSessions"][number] | undefined;
  for (const session of projection.providerSessions) {
    if (
      session.providerInstanceId === providerInstanceId &&
      (latestSession === undefined ||
        DateTime.isGreaterThan(session.updatedAt, latestSession.updatedAt))
    ) {
      latestSession = session;
    }
  }
  const limited = usageLimitBlockedRun(
    projection.runs.filter((run) => run.providerInstanceId === providerInstanceId),
    projection.turnItems,
    latestSession?.lastError ?? null,
  );
  if (limited === null) return false;
  if (latestExecutedRun(projection.runs)?.id === limited.id) return true;
  if (now === undefined) return false;
  const resetAt = latestRootProviderFailure(limited, projection.turnItems)?.resetAt;
  return resetAt != null && Date.parse(resetAt) > DateTime.toEpochMillis(now);
}

function pullRequestSnapshotEndsWatch(
  snapshot: ThreadPullRequestLink["snapshot"],
  watchStartedAt: ThreadPullRequestWatch["startedAt"],
): boolean {
  return (
    snapshot?.state === "merged" ||
    // A restarted watch can see a closed snapshot from before the PR reopened.
    (snapshot?.state === "closed" &&
      DateTime.isGreaterThanOrEqualTo(
        DateTime.makeUnsafe(snapshot.syncedAt),
        DateTime.makeUnsafe(watchStartedAt),
      ))
  );
}

type MonitorPullRequestStamp = NonNullable<
  Extract<OrchestrationV2Notification["source"], { readonly kind: "monitor" }>["pullRequest"]
>;

function monitorPullRequestStamps(
  source: OrchestrationV2Notification["source"] | undefined,
): ReadonlyArray<MonitorPullRequestStamp> {
  if (source?.kind !== "monitor" || source.pullRequest === undefined) return [];
  return [source.pullRequest, ...(source.otherPullRequests ?? [])];
}

function isStalePullRequestWatchStamp(
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "messages">,
  stamp: MonitorPullRequestStamp,
): boolean {
  const link = threadPullRequestsOf(projection.thread).find(
    (candidate) =>
      candidate.source !== "stack-dismissed" && threadPullRequestKeysEqual(candidate, stamp),
  );
  if (link === undefined) return true;
  if (stamp.watchEnded === true) {
    // The final notice outlives its watch, but a replacement watch supersedes it.
    const latestWatch = link.watch ?? link.endedWatch;
    return latestWatch?.startedAt !== stamp.watchStartedAt;
  }
  if (link.watch === undefined) {
    // A watch the server ended with a final notice still owes the wakes it queued before it.
    const endedWithNotice = projection.messages.some((message) =>
      monitorPullRequestStamps(message.notification?.source).some(
        (ending) =>
          ending.watchEnded === true &&
          ending.watchStartedAt === stamp.watchStartedAt &&
          threadPullRequestKeysEqual(ending, stamp),
      ),
    );
    return (
      !endedWithNotice ||
      link.endedWatch?.startedAt !== stamp.watchStartedAt ||
      pullRequestSnapshotEndsWatch(link.snapshot, stamp.watchStartedAt)
    );
  }
  return (
    link.watch.startedAt !== stamp.watchStartedAt ||
    (stamp.headSha !== null && link.watch.headSha !== stamp.headSha) ||
    pullRequestSnapshotEndsWatch(link.snapshot, link.watch.startedAt)
  );
}

function isStalePullRequestWatchWake(
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "messages">,
  run: OrchestrationV2Run,
): boolean {
  const stamps = monitorPullRequestStamps(
    projection.messages.find((message) => message.id === run.userMessageId)?.notification?.source,
  );
  return (
    stamps.length > 0 && stamps.every((stamp) => isStalePullRequestWatchStamp(projection, stamp))
  );
}

/**
 * A queued wake covering several pull requests, rebuilt from the ones still current, or
 * undefined when it needs no change.
 */
function currentPullRequestWatchWake(
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "messages">,
  run: OrchestrationV2Run,
): OrchestrationV2ConversationMessage | undefined {
  const message = projection.messages.find((candidate) => candidate.id === run.userMessageId);
  const stamps = monitorPullRequestStamps(message?.notification?.source);
  if (message === undefined || stamps.length < 2) return undefined;
  const current = stamps.filter((stamp) => !isStalePullRequestWatchStamp(projection, stamp));
  const [first, ...rest] = current;
  if (first === undefined || rest.length === stamps.length - 1) return undefined;
  const sections = current.flatMap(({ section }) => (section === undefined ? [] : [section]));
  if (sections.length !== current.length) return undefined;
  const wake = combinePullRequestWatchWakes(
    sections.map(({ text, outcome, summary }) => ({
      text,
      notification: { source: { kind: "monitor" }, outcome, summary },
    })) as [PullRequestWatchWake, ...Array<PullRequestWatchWake>],
  );
  return {
    ...message,
    text: wake.text,
    notification: {
      ...wake.notification,
      source: {
        kind: "monitor",
        pullRequest: rest.length === 0 ? withoutSection(first) : first,
        ...(rest.length === 0 ? {} : { otherPullRequests: rest }),
      },
    },
  };
}

function withoutSection({ section: _, ...stamp }: MonitorPullRequestStamp) {
  return stamp;
}

function queuedRunCancellationEvents(
  projection: Pick<OrchestrationV2ThreadProjection, "nodes" | "attempts">,
  run: OrchestrationV2Run,
  now: DateTime.Utc,
): ReadonlyArray<Omit<OrchestrationV2DomainEvent, "id">> {
  const rootNode = projection.nodes.find((node) => node.id === run.rootNodeId);
  const attempt = projection.attempts.find((candidate) => candidate.id === run.activeAttemptId);
  const events: Array<Omit<OrchestrationV2DomainEvent, "id">> = [
    {
      type: "run.updated",
      threadId: run.threadId,
      runId: run.id,
      ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: { ...run, status: "cancelled", queuePosition: null, completedAt: now },
    },
  ];
  if (attempt !== undefined && rootNode !== undefined) {
    events.push({
      type: "run-attempt.updated",
      threadId: run.threadId,
      runId: run.id,
      nodeId: rootNode.id,
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: { ...attempt, status: "cancelled", completedAt: now },
    });
  }
  if (rootNode !== undefined) {
    events.push({
      type: "node.updated",
      threadId: run.threadId,
      runId: run.id,
      nodeId: rootNode.id,
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: { ...rootNode, status: "cancelled", completedAt: now },
    });
  }
  return events;
}

function latestStableRun(
  projection: Pick<OrchestrationV2ThreadProjection, "runs">,
): OrchestrationV2Run | null {
  return (
    projection.runs
      .filter(isStableForkRun)
      .toSorted((left, right) => right.ordinal - left.ordinal)[0] ?? null
  );
}

export function runForSourcePoint(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "checkpoints">,
  sourcePoint: OrchestrationV2ThreadForkSourcePoint,
): OrchestrationV2Run | null {
  switch (sourcePoint.type) {
    case "latest_stable":
      return latestStableRun(projection);
    case "run":
      return projection.runs.find((run) => run.id === sourcePoint.runId) ?? null;
    case "checkpoint": {
      const checkpoint = projection.checkpoints.find(
        (candidate) => candidate.id === sourcePoint.checkpointId,
      );
      return checkpoint?.runId === null || checkpoint === undefined
        ? null
        : (projection.runs.find((run) => run.id === checkpoint.runId) ?? null);
    }
  }
}

function providerThreadForRun(
  projection: Pick<OrchestrationV2ThreadProjection, "providerThreads">,
  run: OrchestrationV2Run,
): OrchestrationV2ProviderThread | undefined {
  return run.providerThreadId === null
    ? undefined
    : projection.providerThreads.find((candidate) => candidate.id === run.providerThreadId);
}

function providerTurnForRun(
  projection: Pick<OrchestrationV2ThreadProjection, "providerTurns" | "attempts">,
  run: OrchestrationV2Run,
): OrchestrationV2ProviderTurn | undefined {
  if (run.activeAttemptId === null) {
    return undefined;
  }

  return (
    latestProviderTurnForAttempt(projection.providerTurns, run.activeAttemptId) ??
    projection.providerTurns.find((turn) => {
      const attempt = projection.attempts.find((candidate) => candidate.id === run.activeAttemptId);
      return attempt?.providerTurnId === turn.id;
    })
  );
}

function contextSourcePointForRun(
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "providerThreads" | "providerTurns" | "attempts"
  >,
  run: OrchestrationV2Run,
): OrchestrationV2ContextSourcePoint {
  const providerThread = providerThreadForRun(projection, run);
  const providerTurn = providerTurnForRun(projection, run);
  return {
    threadId: projection.thread.id,
    runId: run.id,
    ...(run.checkpointId === null ? {} : { checkpointId: run.checkpointId }),
    ...(providerThread?.nativeThreadRef === null || providerThread?.nativeThreadRef === undefined
      ? {}
      : { providerThreadRef: providerThread.nativeThreadRef }),
    ...(providerTurn?.nativeTurnRef === null || providerTurn?.nativeTurnRef === undefined
      ? {}
      : { providerTurnRef: providerTurn.nativeTurnRef }),
  };
}

function pendingForkTransferForThread(
  projection: Pick<OrchestrationV2ThreadProjection, "contextTransfers" | "thread">,
): OrchestrationV2ContextTransfer | undefined {
  return projection.contextTransfers.find(
    (transfer) =>
      transfer.type === "fork" &&
      transfer.targetThreadId === projection.thread.id &&
      transfer.status === "pending",
  );
}

/** Merge-backs stored before each one queued its own turn; the thread's next message takes them. */
function pendingMergeBackTransfersForThread(
  projection: Pick<OrchestrationV2ThreadProjection, "contextTransfers" | "thread">,
): ReadonlyArray<OrchestrationV2ContextTransfer> {
  return projection.contextTransfers.filter(
    (transfer) =>
      transfer.type === "merge_back" &&
      transfer.targetThreadId === projection.thread.id &&
      transfer.targetRunId === null &&
      transfer.status === "pending",
  );
}

function mergeBackTransferForRun(
  projection: Pick<OrchestrationV2ThreadProjection, "contextTransfers">,
  runId: RunId,
): OrchestrationV2ContextTransfer | undefined {
  return projection.contextTransfers.find(
    (transfer) =>
      transfer.type === "merge_back" &&
      transfer.targetRunId === runId &&
      transfer.status === "pending",
  );
}

/**
 * The newest source run that earlier merge-backs put into the target's conversation. A rolled
 * back target turn took its context with it, so it no longer counts.
 */
function mergeBackIncludedThroughOrdinal(input: {
  readonly target: Pick<OrchestrationV2ThreadProjection, "contextTransfers" | "runs" | "thread">;
  readonly sourceRuns: ReadonlyArray<OrchestrationV2Run>;
  readonly sourceThreadId: ThreadId;
  readonly countQueued: boolean;
}): number {
  return input.target.contextTransfers.reduce((through, transfer) => {
    if (
      transfer.type !== "merge_back" ||
      transfer.sourceThreadId !== input.sourceThreadId ||
      transfer.targetThreadId !== input.target.thread.id ||
      !(
        transfer.status === "consumed" ||
        (input.countQueued && transfer.status === "pending" && transfer.targetRunId !== null)
      ) ||
      input.target.runs.some(
        (run) => run.id === transfer.targetRunId && run.status === "rolled_back",
      )
    ) {
      return through;
    }
    const ordinal =
      input.sourceRuns.find((run) => run.id === transfer.sourcePoint.runId)?.ordinal ?? 0;
    return Math.max(through, ordinal);
  }, 0);
}

function latestContextTransfer(
  transfers: ReadonlyArray<OrchestrationV2ContextTransfer>,
): OrchestrationV2ContextTransfer | undefined {
  return transfers.reduce<OrchestrationV2ContextTransfer | undefined>((latest, transfer) => {
    if (latest === undefined) {
      return transfer;
    }
    return DateTime.toEpochMillis(transfer.updatedAt) >= DateTime.toEpochMillis(latest.updatedAt)
      ? transfer
      : latest;
  }, undefined);
}

/** The target's user message for a merge-back; the delivered context arrives just before it. */
export function mergeBackMessageText(input: {
  readonly sideChat: boolean;
  readonly title: string;
  readonly scope: "additional" | "all";
  readonly throughOrdinal: number;
}): string {
  const source = `${input.sideChat ? "side chat" : "fork"} "${input.title}"`;
  return input.scope === "all"
    ? `Brought back all of ${source}, through its turn ${input.throughOrdinal}.`
    : `Brought back ${source}, through its turn ${input.throughOrdinal}.`;
}

/**
 * Whether a provider thread already holds the thread's imported history: an imported ACP session,
 * or a native session that arrived with a handed-off thread. A resume that cannot find the latter
 * fails, and the turn then recovers with the imported text.
 */
function holdsImportedHistory(
  providerThread:
    | Pick<OrchestrationV2ProviderThread, "driver" | "nativeThreadRef" | "nativeMetadata">
    | undefined,
): boolean {
  if (providerThread?.nativeThreadRef == null) return false;
  return (
    providerThread.driver === "acpRegistry" ||
    providerThread.nativeMetadata?.importedHistory === true
  );
}

export function shouldPrepareLegacyImportHandoff(input: {
  readonly activeProviderThread?:
    | Pick<OrchestrationV2ProviderThread, "driver" | "nativeThreadRef" | "nativeMetadata">
    | undefined;
  readonly hasCompletedRun: boolean;
  readonly historyOrigin: OrchestrationV2AppThread["historyOrigin"];
  readonly legacyImportItemCount: number;
}): boolean {
  return (
    input.historyOrigin === "v1_import" &&
    !holdsImportedHistory(input.activeProviderThread) &&
    !input.hasCompletedRun &&
    input.legacyImportItemCount > 0
  );
}

function contextCarriesEqual(
  left: OrchestrationV2ContextCarry | undefined,
  right: OrchestrationV2ContextCarry | undefined,
): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined || left.mode !== right.mode) return false;
  return left.mode !== "recent" || right.mode !== "recent" || left.tokens === right.tokens;
}

/**
 * Resolves the carry for an imported thread's first delivered turn.
 * Older clients emit an implicit `{ mode: "whole" }` without `contextCarryExplicit`; when a
 * machine-move carry or an earlier undelivered import carry is pending, only an explicit choice
 * (or a non-`whole` mode) overrides it.
 */
function resolveLegacyImportCarry(input: {
  readonly requestedCarry: OrchestrationV2ContextCarry | undefined;
  readonly requestedCarryExplicit: boolean | undefined;
  readonly pendingContextCarry: OrchestrationV2ContextCarry | undefined;
  readonly priorUndeliveredCarry: OrchestrationV2ContextCarry | undefined;
}): OrchestrationV2ContextCarry {
  const inheritedCarry = input.pendingContextCarry ?? input.priorUndeliveredCarry;
  if (inheritedCarry === undefined) {
    return input.requestedCarry ?? { mode: "messages" };
  }
  if (
    input.requestedCarry !== undefined &&
    (input.requestedCarryExplicit === true || input.requestedCarry.mode !== "whole")
  ) {
    return input.requestedCarry;
  }
  return inheritedCarry;
}

/**
 * Keeps an imported thread's pending carry across dispatch until non-deferred delivery clears it
 * or `/clear` (`freshContext`) discards it.
 */
function resolveNextPendingContextCarry(input: {
  readonly freshContext: boolean;
  readonly pendingContextCarry: OrchestrationV2ContextCarry | undefined;
  readonly preparingLegacyImport: boolean;
  readonly resolvedCarry: OrchestrationV2ContextCarry | undefined;
}): OrchestrationV2ContextCarry | undefined {
  if (input.freshContext) return undefined;
  if (input.preparingLegacyImport) return input.resolvedCarry;
  if (input.pendingContextCarry === undefined) return undefined;
  return input.resolvedCarry ?? input.pendingContextCarry;
}

function appendContextHandoffId(
  handoffIds: OrchestrationV2ProviderThread["handoffIds"],
  handoffId: OrchestrationV2ContextHandoff["id"] | null,
): OrchestrationV2ProviderThread["handoffIds"] {
  return handoffId === null ? handoffIds : Array.from(new Set([...handoffIds, handoffId]));
}

/** A fresh-session schedule run starts a side conversation; the thread's own one continues past it. */
function isScheduledFreshRun(
  run: Pick<OrchestrationV2Run, "freshContext" | "userMessageId">,
  turnItems: OrchestrationV2ThreadProjection["turnItems"],
): boolean {
  // Turn items, unlike messages, are not narrowed to the runs since the latest compaction.
  return (
    run.freshContext === true &&
    turnItems.some(
      (item) =>
        item.type === "user_message" &&
        item.messageId === run.userMessageId &&
        item.scheduledTaskId !== undefined,
    )
  );
}

/** Earliest run ordinal eligible for the current provider conversation. */
function contextBoundaryOrdinal(
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "runs" | "turnItems">,
): number {
  return conversationBoundaryOrdinal({
    thread: projection.thread,
    runs: projection.runs,
    isScheduledFreshRun: (run) => isScheduledFreshRun(run, projection.turnItems),
  });
}

/** The provider thread a message continues: the active one, unless a fresh-session schedule run started it. */
function conversationProviderThread(
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "providerThreads" | "runs" | "turnItems"
  >,
): OrchestrationV2ProviderThread | undefined {
  const startedByScheduledFreshRun = (providerThread: OrchestrationV2ProviderThread) =>
    projection.runs.some(
      (run) =>
        run.ordinal === providerThread.firstRunOrdinal &&
        isScheduledFreshRun(run, projection.turnItems),
    );
  const active = projection.providerThreads.find(
    (candidate) => candidate.id === projection.thread.activeProviderThreadId,
  );
  if (active === undefined || !startedByScheduledFreshRun(active)) return active;
  const boundary = contextBoundaryOrdinal(projection);
  return (
    projection.providerThreads
      .filter(
        (candidate) =>
          candidate.appThreadId === projection.thread.id &&
          candidate.ownerNodeId === null &&
          candidate.lastRunOrdinal !== null &&
          providerThreadSurvivesContextSplit(projection.thread, candidate) &&
          !providerThreadPredatesBoundary(candidate, boundary) &&
          !startedByScheduledFreshRun(candidate),
      )
      .toSorted((left, right) => (right.lastRunOrdinal ?? 0) - (left.lastRunOrdinal ?? 0))[0] ??
    active
  );
}

/** Wakes and fresh starts act on the active session; a message continues the conversation. */
function dispatchProviderThread(
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "providerThreads" | "runs" | "turnItems"
  >,
  message: Pick<OrchestrationV2ConversationMessage, "notification" | "delegatedCompletion">,
  freshContext: boolean,
): OrchestrationV2ProviderThread | undefined {
  return freshContext ||
    message.notification !== undefined ||
    message.delegatedCompletion !== undefined
    ? projection.providerThreads.find(
        (candidate) => candidate.id === projection.thread.activeProviderThreadId,
      )
    : conversationProviderThread(projection);
}

/** Threads with no started run (imported, or reserved by another queued run) never cross it. */
function providerThreadPredatesBoundary(
  providerThread: Pick<OrchestrationV2ProviderThread, "firstRunOrdinal">,
  boundary: number,
): boolean {
  return (
    boundary > 0 &&
    (providerThread.firstRunOrdinal === null || providerThread.firstRunOrdinal < boundary)
  );
}

/** A provider that hosts one native thread per session keeps the old conversation alive otherwise. */
function sessionsReleasedByFreshContext(
  projection: Pick<OrchestrationV2ThreadProjection, "providerSessions">,
  activeProviderThread: OrchestrationV2ProviderThread | undefined,
): ReadonlyArray<OrchestrationV2ProviderSession> {
  const sessionId = activeProviderThread?.providerSessionId ?? null;
  return projection.providerSessions.filter(
    (session) =>
      session.id === sessionId &&
      session.status !== "stopped" &&
      session.status !== "error" &&
      !session.capabilities.sessions.supportsMultipleProviderThreadsPerSession,
  );
}

const FRESH_CONTEXT_DETACH_REASON = "Started a fresh session.";

function uniqueSessions(
  sessions: ReadonlyArray<OrchestrationV2ProviderSession>,
): ReadonlyArray<OrchestrationV2ProviderSession> {
  return Array.from(new Map(sessions.map((session) => [session.id, session])).values());
}

function rootProviderThreadsForProvider(
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "providerThreads" | "thread" | "runs" | "turnItems"
  >,
  providerInstanceId: ModelSelection["instanceId"],
): ReadonlyArray<OrchestrationV2ProviderThread> {
  const boundary = contextBoundaryOrdinal(projection);
  return projection.providerThreads
    .filter(
      (providerThread) =>
        providerThread.providerInstanceId === providerInstanceId &&
        providerThread.appThreadId === projection.thread.id &&
        providerThread.ownerNodeId === null &&
        providerThread.status !== "closed" &&
        providerThreadSurvivesContextSplit(projection.thread, providerThread) &&
        !providerThreadPredatesBoundary(providerThread, boundary),
    )
    .toSorted(
      (left, right) =>
        (right.lastRunOrdinal ?? 0) - (left.lastRunOrdinal ?? 0) ||
        DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt),
    );
}

function isHandoffSourceRun(run: OrchestrationV2Run): boolean {
  return (
    run.status === "completed" ||
    run.status === "failed" ||
    run.status === "interrupted" ||
    // A queued request cancelled before it started never reached any provider.
    (run.status === "cancelled" && run.startedAt !== null)
  );
}

function lastDeliveredRunForProviderThread(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "providerTurns">,
  providerThreadId: OrchestrationV2ProviderThread["id"],
): OrchestrationV2Run | undefined {
  return projection.runs.findLast(
    (run) =>
      isHandoffSourceRun(run) &&
      run.providerThreadId === providerThreadId &&
      (run.status === "completed" ||
        projection.providerTurns.some((turn) => turn.runAttemptId === run.activeAttemptId)),
  );
}

type DyingNativeSubagent = {
  readonly projection: Pick<OrchestrationV2ThreadProjection, "nodes" | "subagents" | "turnItems">;
  readonly subagent: Pick<
    Extract<OrchestrationV2TurnItem, { readonly type: "subagent" }>,
    "subagentId" | "origin" | "childThreadId" | "providerInstanceId"
  >;
};

const nativeSubagentRef = (subagent: OrchestrationV2Subagent): DyingNativeSubagent["subagent"] => ({
  subagentId: subagent.id,
  origin: subagent.origin,
  childThreadId: subagent.childThreadId,
  providerInstanceId: subagent.providerInstanceId,
});

const makeOrchestrator = Effect.fn("orchestrationV2.Orchestrator.layer")(function* () {
  const environmentIdentity = yield* ServerEnvironmentIdentity;
  const checkpointService = yield* CheckpointServiceV2;
  const commandPolicy = yield* CommandPolicyV2;
  const contextHandoffService = yield* ContextHandoffServiceV2;
  const eventSink = yield* EventSinkV2;
  const commandReceipts = yield* CommandReceiptStoreV2;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const worktreeSetupTracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
  const projectionStore = yield* ProjectionStoreV2;
  const effectOutbox = yield* EffectOutbox.EffectOutboxV2;
  const nextTurnItemOrdinal = (
    projection: Pick<OrchestrationV2ThreadProjection, "thread"> &
      Partial<Pick<OrchestrationV2ThreadProjection, "turnItems">>,
  ) =>
    projectionStore.getNextTurnItemOrdinal(projection.thread.id).pipe(
      Effect.mapError(
        (cause) => new OrchestratorProjectionError({ threadId: projection.thread.id, cause }),
      ),
      Effect.map((next) =>
        (projection.turnItems ?? []).reduce(
          (ordinal, item) => Math.max(ordinal, item.ordinal + 1),
          next,
        ),
      ),
    );

  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const providerAdapters = yield* ProviderAdapterRegistryV2;
  const continuationRequests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
  const providerSessions = yield* ProviderSessionManagerV2;
  const providerSwitchService = yield* ProviderSwitchServiceV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const runtimePolicy = yield* RuntimePolicyV2;
  const threadForkService = yield* ThreadForkServiceV2;
  const threadDispatch = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const messageIntake = yield* KeyedLock.make<ThreadId>();
  // Read once: the policy is fixed for the server's life, and dispatch takes it as an input.
  const { managedPolicy } = serverSettings;
  const runtimeModeCeiling: RuntimeModeCeiling | undefined =
    managedPolicy?.limits?.maxRuntimeMode === undefined
      ? undefined
      : {
          organization: managedPolicy.organization,
          maxRuntimeMode: managedPolicy.limits.maxRuntimeMode,
        };

  /** The driver when this provider runs `/goal` natively, else undefined. */
  const goalDriverFor = Effect.fn("Orchestrator.goalDriverFor")(function* (
    command: Pick<OrchestrationV2ServerCommand, "commandId" | "type">,
    providerInstanceId: ProviderInstanceId,
  ) {
    const adapter = yield* providerAdapters.get(providerInstanceId).pipe(mapDispatchError(command));
    const { driver } = adapter;
    if (driver === "opencode" || driver === "antigravity") {
      const capabilities = yield* adapter.getCapabilities().pipe(mapDispatchError(command));
      return capabilities.turns.supportsNativeGoals === true ? driver : undefined;
    }
    return driver === "codex" || driver === "claudeAgent" ? driver : undefined;
  });

  /** Unsupported goal controls can become new objectives in native providers. */
  const ensureGoalCommandSupported = Effect.fn("Orchestrator.ensureGoalCommandSupported")(
    function* (
      command: Pick<OrchestrationV2ServerCommand, "commandId" | "type">,
      message: { readonly text: string; readonly attachments: ReadonlyArray<ChatAttachment> },
      providerInstanceId: ProviderInstanceId,
    ) {
      const goalCommand = parseGoalCommand(message);
      if (goalCommand === null || goalCommand.type === "set") return;
      const driver = yield* goalDriverFor(command, providerInstanceId);
      if (driver === "antigravity") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause:
            "Antigravity accepts /goal followed by an objective. Interrupt the running turn, then ask Antigravity to stop the current goal.",
        });
      }
      if (goalCommand.type !== "pause" && goalCommand.type !== "resume") return;
      if (driver !== "claudeAgent") return;
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "Claude goals cannot be paused or resumed. Send /goal clear to remove the goal.",
      });
    },
  );

  const refuseUnattachedFileReferences = Effect.fnUntraced(function* (
    command: Pick<OrchestrationV2Command, "commandId" | "type">,
    message: Pick<OrchestrationV2ConversationMessage, "text" | "context" | "attachments">,
  ) {
    if (
      message.context !== undefined &&
      hasUnattachedComposerFileReference({
        text: message.text,
        records: message.context.records,
        attachments: message.attachments,
      })
    ) {
      return yield* new OrchestratorCommandRejectedError({
        commandId: command.commandId,
        commandType: command.type,
        detail: "Attach the referenced file or image to this message before sending it.",
      });
    }
  });

  const mapDispatchError =
    (command: Pick<OrchestrationV2ServerCommand, "commandId" | "type">) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, OrchestratorDispatchError, R> =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorDispatchError({
              commandId: command.commandId,
              commandType: command.type,
              cause,
            }),
        ),
      );

  const mapDelegatedCompletionError = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.mapError(
        (cause) =>
          new OrchestratorDispatchError({
            commandId: CommandId.make("command:system:delegated-completion-delivery"),
            commandType: "delegated_task.completion-delivery",
            cause,
          }),
      ),
    );

  const providerSessionIdFor = (input: {
    readonly adapter: ProviderAdapter.ProviderAdapterV2["Service"];
    readonly providerInstanceId: ProviderInstanceId;
    readonly threadId: ThreadId;
  }) =>
    input.adapter.getCapabilities().pipe(
      Effect.flatMap((capabilities) =>
        capabilities.sessions.supportsMultipleProviderThreadsPerSession
          ? Effect.succeed(
              idAllocator.derive.providerSession({
                providerInstanceId: input.providerInstanceId,
              }),
            )
          : idAllocator.allocate.providerSession({
              providerInstanceId: input.providerInstanceId,
              threadId: input.threadId,
            }),
      ),
    );

  const makeEvent =
    /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
    Effect.fnUntraced(function* <Event extends OrchestrationV2DomainEvent>(
      command: OrchestrationV2ServerCommand,
      event: Omit<Event, "id">,
    ) {
      const eventId = yield* mapDispatchError(command)(
        idAllocator.allocate.event({
          threadId: event.threadId,
          commandId: command.commandId,
        }),
      );
      return {
        ...event,
        id: eventId,
      } as Event;
    });

  const emit =
    (events: Ref.Ref<Array<OrchestrationV2DomainEvent>>, command: OrchestrationV2ServerCommand) =>
    <Event extends OrchestrationV2DomainEvent>(event: Omit<Event, "id">) =>
      Effect.gen(function* () {
        const withId = yield* makeEvent(command, event);
        yield* Ref.update(events, (existing) => [...existing, withId]);
        return withId;
      });

  const failRunningHandoffTurnItems = Effect.fn("Orchestrator.failRunningHandoffTurnItems")(
    function* (input: {
      readonly emitEvent: ReturnType<typeof emit>;
      readonly threadId: ThreadId;
      readonly run: Pick<OrchestrationV2Run, "id" | "providerInstanceId">;
      readonly nodeId?: NodeId | undefined;
      readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
      readonly now: DateTime.Utc;
    }) {
      for (const handoffItem of input.turnItems) {
        if (
          handoffItem.runId !== input.run.id ||
          handoffItem.type !== "handoff" ||
          handoffItem.status !== "running"
        ) {
          continue;
        }
        yield* input.emitEvent({
          type: "turn-item.updated",
          threadId: input.threadId,
          runId: input.run.id,
          nodeId: input.nodeId ?? handoffItem.nodeId ?? undefined,
          providerInstanceId: input.run.providerInstanceId,
          occurredAt: input.now,
          payload: {
            ...handoffItem,
            status: "failed",
            completedAt: input.now,
            updatedAt: input.now,
          },
        });
      }
    },
  );

  // Detaching kills background work running inside the provider process.
  const sessionHasBackgroundWork = Effect.fn("Orchestrator.sessionHasBackgroundWork")(function* (
    detaching: OrchestrationV2ThreadProjection["providerSessions"][number],
    providerThreads: OrchestrationV2ThreadProjection["providerThreads"],
    onlyIfKeepsAccessLevel = false,
  ) {
    return yield* providerSessionHasBackgroundWork(
      providerSessions,
      detaching,
      providerThreads,
      onlyIfKeepsAccessLevel,
    );
  });

  const checkpointRollbackPending = Effect.fn("Orchestrator.checkpointRollbackPending")(function* (
    command: OrchestrationV2ServerCommand,
    thread: OrchestrationV2AppThread,
  ) {
    if (thread.rollbackRequestId === undefined) return false;
    const effects = yield* effectOutbox
      .listByCommandId(thread.rollbackRequestId)
      .pipe(mapDispatchError(command));
    return effects.some(
      (effect) =>
        effect.request.type === "provider-thread.rollback" &&
        (effect.status === "pending" || effect.status === "running"),
    );
  });

  // Runs in every command transaction; avoid reading thousands of finished leaf nodes.
  const readCommandProjection = (
    threadId: ThreadId,
    recent?: ProjectionRecordFilter["sinceLastCompaction"],
  ) =>
    projectionStore
      .getThreadRecords(
        threadId,
        [
          "runs",
          "attempts",
          "nodes",
          "subagents",
          "providerSessions",
          "providerThreads",
          "providerTurns",
          "runtimeRequests",
          "messages",
          "turnItems",
          "checkpointScopes",
          "contextTransfers",
        ],
        {
          turnItemTypes: ["user_message", "error"],
          messageRoles: ["user"],
          omitSettledLeafNodes: true,
          // Commands here read only undelivered or active tasks; a dispatcher thread keeps
          // thousands of delivered ones, each carrying its full prompt.
          omitSettledSubagents: true,
          // No command reads a settled task's node or its child's provider thread.
          omitSettledSubagentRecords: true,
          // Commands act on pending forks and merge-backs only; consumed ones stay unread.
          contextTransferStatuses: ["pending"],
          ...(recent === undefined ? {} : { sinceLastCompaction: recent }),
        },
      )
      .pipe(
        Effect.map((records): OrchestrationV2ThreadProjection => ({
          ...records,
          checkpoints: [],
          plans: [],
          contextHandoffs: [],
          visibleTurnItems: [],
          updatedAt: records.thread.updatedAt,
        })),
        Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })),
      );

  // Command reads omit settled tasks, but a completion notice counts its whole cohort.
  const notificationTasks = (
    threadId: ThreadId,
    message: Pick<OrchestrationV2ConversationMessage, "delegatedCompletion">,
    loaded: ReadonlyArray<OrchestrationV2Subagent>,
  ) =>
    message.delegatedCompletion === undefined
      ? Effect.succeed(loaded)
      : projectionStore
          .getThreadRecords(threadId, ["subagents"], {
            subagentRunIds: [message.delegatedCompletion.parentRunId],
          })
          .pipe(
            Effect.map((records) => records.subagents),
            Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })),
          );

  const readHandoffItems = (threadId: ThreadId, runIds?: ReadonlyArray<RunId | null>) =>
    projectionStore
      .getThreadRecords(
        threadId,
        ["turnItems"],
        runIds === undefined ? undefined : { turnItemRunIds: runIds },
      )
      .pipe(
        Effect.map((records) => records.turnItems),
        Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })),
      );

  const readInheritedItems = (thread: OrchestrationV2AppThread) =>
    readInheritedHandoffItems(projectionStore, thread).pipe(
      Effect.mapError((cause) => new OrchestratorProjectionError({ threadId: thread.id, cause })),
    );

  const readPriorUndeliveredImportCarry = (threadId: ThreadId) =>
    projectionStore.getThreadRecords(threadId, ["contextHandoffs"]).pipe(
      Effect.map(
        ({ contextHandoffs }) =>
          contextHandoffs.findLast(
            (handoff) =>
              handoff.strategy === "manual_context" &&
              handoff.delivery === undefined &&
              handoff.history?.carry !== undefined,
          )?.history?.carry,
      ),
      Effect.orElseSucceed(() => undefined),
    );

  const resolveProviderThreadCwd = Effect.fn("Orchestrator.resolveProviderThreadCwd")(function* (
    projection: Pick<OrchestrationV2ThreadProjection, "checkpointScopes" | "providerSessions">,
    threadId: ThreadId,
    target: OrchestrationV2ProviderThread | undefined,
    command: Pick<OrchestrationV2ServerCommand, "commandId" | "type">,
  ) {
    if (target === undefined) return undefined;
    const scopeCwd = projection.checkpointScopes.findLast(
      (scope) => scope.kind === "root_run" && scope.providerThreadId === target.id,
    )?.cwd;
    if (scopeCwd !== undefined) return scopeCwd;
    const session =
      projection.providerSessions.find((candidate) => candidate.id === target.providerSessionId) ??
      (yield* projectionStore
        .getProviderThreadSession(threadId, target.id)
        .pipe(mapDispatchError(command)));
    return session?.cwd ?? target.nativeMetadata?.restoredCwd;
  });

  /** Includes tombstones, which still reserve their id. */
  const findThread = (threadId: ThreadId) =>
    projectionStore.getThread(threadId).pipe(
      Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.succeed(null) }),
      Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })),
    );

  const getProjectionWithPendingEvents =
    /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
    Effect.fnUntraced(function* (
      threadId: ThreadId,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
      recent?: ProjectionRecordFilter["sinceLastCompaction"],
    ) {
      const pending = (yield* Ref.get(events)).filter((event) => event.threadId === threadId);
      const stored = yield* Effect.option(readCommandProjection(threadId, recent));
      let projection: OrchestrationV2ThreadProjection;
      if (Option.isSome(stored)) {
        projection = stored.value;
      } else {
        const created = pending.find(
          (
            event,
          ): event is Extract<OrchestrationV2DomainEvent, { readonly type: "thread.created" }> =>
            event.type === "thread.created",
        );
        if (created === undefined) {
          return yield* new OrchestratorProjectionError({ threadId });
        }
        projection = emptyProjection(created);
      }

      for (const event of pending) {
        if (event.type === "thread.created" && projection.thread.id === event.payload.id) {
          projection = { ...projection, thread: event.payload, updatedAt: event.occurredAt };
          continue;
        }
        projection = applyToProjection(projection, event);
      }
      return projection;
    });

  const makeSystemEvent =
    /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
    Effect.fnUntraced(function* <Event extends OrchestrationV2DomainEvent>(
      event: Omit<Event, "id">,
    ) {
      const eventId = yield* idAllocator.allocate.event({
        threadId: event.threadId,
      });
      return {
        ...event,
        id: eventId,
      } as Event;
    });

  const delegateSettlementAccess = Effect.map(DispatchModeLimit, (limit) => {
    if (limit === undefined) return {};
    const { runtimeMode, interactionMode, linkSessionId } = limit;
    return {
      access: {
        runtimeMode,
        interactionMode,
        ...(linkSessionId === undefined ? {} : { linkSessionId }),
      },
    };
  });

  const delegateSettlementEffect = (
    commandId: CommandId,
    threadId: ThreadId,
    request: Omit<
      Extract<OrchestrationEffectRequestV2, { type: "delegated-tasks.settle" }>,
      "type"
    >,
  ): PendingOrchestrationEffectV2 => ({
    id: `effect:${commandId}:delegated-tasks.settle`,
    commandId,
    threadId,
    request: { ...request, type: "delegated-tasks.settle" },
  });

  const delegateDeliverySettlementEffects = (events: ReadonlyArray<OrchestrationV2DomainEvent>) =>
    events.flatMap((event) => {
      if (
        event.type !== "subagent.updated" ||
        event.payload.origin !== "app_owned" ||
        event.payload.status !== "completed" ||
        event.payload.childThreadId === null
      )
        return [];
      const state = event.payload.completionDelivery?.state;
      if (state !== "delivered" && state !== "acknowledged" && state !== "disposed") return [];
      return [
        delegateSettlementEffect(
          CommandId.make(`command:delegate-settlement:${event.id}`),
          event.payload.childThreadId,
          { scope: "delivery" },
        ),
      ];
    });

  const writeSystemEvents =
    /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
    Effect.fnUntraced(function* (
      events: ReadonlyArray<Omit<OrchestrationV2DomainEvent, "id">>,
      effects: ReadonlyArray<PendingOrchestrationEffectV2> = [],
      options: {
        readonly updateDelegatedCompletionOnly?: boolean;
        readonly onlyIf?: Effect.Effect<boolean>;
      } = {},
    ) {
      const withIds = yield* Effect.forEach(events, (event) => makeSystemEvent(event));
      return yield* eventSink.writeWithEffects({
        events: withIds,
        effects: [...effects, ...delegateDeliverySettlementEffects(withIds)],
        ...options,
      });
    });

  /** `heldReportWaitsForTurn`, except that a turn waiting for the user holds nothing. */
  const turnHoldsReport = Effect.fnUntraced(function* (
    childThreadId: ThreadId,
    runs: ReadonlyArray<OrchestrationV2Run>,
    reported: OrchestrationV2Run,
  ) {
    if (!heldReportWaitsForTurn(runs, reported, yield* DateTime.now)) return false;
    const { runtimeRequests } = yield* projectionStore.getThreadRecords(
      childThreadId,
      ["runtimeRequests"],
      { runtimeRequestStatuses: ["pending"] },
    );
    return !runtimeRequests.some(waitsForUser);
  });

  /**
   * A cancelled wake gives its reports back, and the next wake continues its task. A next wake that
   * is already in the thread speaks for itself.
   */
  const wakeComesAgain = Effect.fnUntraced(function* (run: OrchestrationV2Run) {
    if (run.status !== "cancelled") return false;
    const wakes = (yield* projectionStore.getRunInputMessages(run.threadId, run.id)).flatMap(
      ({ id, delegatedCompletion }) =>
        delegatedCompletion === undefined ? [] : [{ id, ...delegatedCompletion }],
    );
    if (wakes.length === 0) return false;
    const { thread, runs } = yield* projectionStore.getThreadRecords(run.threadId, ["runs"], {
      runIds: wakes.map(({ parentRunId }) => parentRunId),
    });
    if (thread.archivedAt !== null || thread.deletedAt !== null) return false;
    const { providerThreads } = yield* projectionStore.getThreadRecords(
      run.threadId,
      ["providerThreads"],
      {
        providerThreadIds: runs.flatMap(({ providerThreadId }) =>
          providerThreadId === null ? [] : [providerThreadId],
        ),
      },
    );
    // A wake without a provider thread is never offered.
    const owed = runs.flatMap(({ delegatedCompletion, providerThreadId }) =>
      delegatedCompletion?.disposition === "open" &&
      delegatedCompletion.delivery != null &&
      providerThreads.some(({ id }) => id === providerThreadId)
        ? [delegatedCompletion.delivery.messageId]
        : [],
    );
    if (owed.some((messageId) => wakes.some(({ id }) => id === messageId))) return true;
    if (owed.length === 0) return false;
    const { messages } = yield* projectionStore.getThreadRecords(run.threadId, ["messages"], {
      messageIds: owed,
    });
    return messages.length < owed.length;
  });

  const completionDeliveryRun = (
    projection: Pick<OrchestrationV2ThreadProjection, "messages" | "runs">,
    delivery: OrchestrationV2DelegatedCompletionDelivery | null | undefined,
  ) => {
    if (delivery == null) return undefined;
    const message = projection.messages.find((candidate) => candidate.id === delivery.messageId);
    return projection.runs.find((candidate) => candidate.id === message?.runId);
  };

  const completionDeliveryMessage = (
    projection: Pick<OrchestrationV2ThreadProjection, "messages">,
    delivery: OrchestrationV2DelegatedCompletionDelivery | null | undefined,
  ) =>
    delivery === null || delivery === undefined
      ? undefined
      : projection.messages.find((candidate) => candidate.id === delivery.messageId);

  const isUnobservedAcknowledgement = (
    command: OrchestrationV2ServerCommand,
  ): command is Extract<
    OrchestrationV2ServerCommand,
    { readonly type: "delegated_task.completion-delivery.acknowledge" }
  > & { readonly observedByRunId: null } =>
    command.type === "delegated_task.completion-delivery.acknowledge" &&
    command.observedByRunId === null;

  /** Sibling, parent run and wake message events that commit a planDelegatedCompletionDelivery result. */
  const delegatedCompletionPlanEvents = (
    threadId: ThreadId,
    plan: {
      readonly siblings: ReadonlyArray<OrchestrationV2Subagent>;
      readonly parentRun: OrchestrationV2Run | undefined;
      readonly message: OrchestrationV2ThreadProjection["messages"][number] | undefined;
    },
    threadProviderInstanceId: ProviderInstanceId,
    occurredAt: DateTime.Utc,
  ): ReadonlyArray<Omit<OrchestrationV2DomainEvent, "id">> => [
    ...plan.siblings.map((task) => ({
      type: "subagent.updated" as const,
      threadId,
      ...(task.runId === null ? {} : { runId: task.runId }),
      nodeId: task.id,
      driver: task.driver,
      providerInstanceId: task.providerInstanceId,
      occurredAt,
      payload: task,
    })),
    ...(plan.parentRun === undefined
      ? []
      : [
          {
            type: "run.updated" as const,
            threadId,
            runId: plan.parentRun.id,
            ...(plan.parentRun.rootNodeId === null ? {} : { nodeId: plan.parentRun.rootNodeId }),
            providerInstanceId: plan.parentRun.providerInstanceId,
            occurredAt,
            payload: plan.parentRun,
          },
        ]),
    ...(plan.message === undefined
      ? []
      : [
          {
            type: "message.updated" as const,
            threadId,
            ...(plan.message.runId === null ? {} : { runId: plan.message.runId }),
            ...(plan.message.nodeId === null ? {} : { nodeId: plan.message.nodeId }),
            providerInstanceId: plan.parentRun?.providerInstanceId ?? threadProviderInstanceId,
            occurredAt,
            payload: plan.message,
          },
        ]),
  ];

  /** The parent records `planDelegatedCompletionDelivery` reads for one task: its run, and the queued wake's message, run and tasks. */
  const readDelegatedCompletionPlanRecords =
    /* The delegated task operation that calls this owns the span. */
    Effect.fnUntraced(function* (parentThreadId: ThreadId, task: OrchestrationV2Subagent) {
      const {
        thread,
        runs: [parentRun],
      } = yield* projectionStore.getThreadRecords(parentThreadId, ["runs"], {
        runIds: task.runId === null ? [] : [task.runId],
      });
      const delivery = parentRun?.delegatedCompletion?.delivery;
      if (delivery == null) return { thread, parentRun, runs: [], messages: [], subagents: [] };
      const { messages } = yield* projectionStore.getThreadRecords(parentThreadId, ["messages"], {
        messageIds: [delivery.messageId],
        messageRoles: ["user"],
      });
      const deliveryRunId = messages[0]?.runId;
      const { runs, subagents } = yield* projectionStore.getThreadRecords(
        parentThreadId,
        ["runs", "subagents"],
        {
          runIds: deliveryRunId == null ? [] : [deliveryRunId],
          subagentIds: [...delivery.taskIds, task.id],
        },
      );
      return { thread, parentRun, runs, messages, subagents };
    });

  const offerDelegatedCompletionDelivery =
    /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
    Effect.fnUntraced(function* (threadId: ThreadId, parentRunId: RunId) {
      const controls = yield* projectionStore.getThreadRecords(threadId, ["runs"], {
        runIds: [parentRunId],
      });
      const parentRun = controls.runs[0];
      const cohort = parentRun?.delegatedCompletion;
      const delivery = cohort?.delivery;
      if (
        parentRun === undefined ||
        delegatedTaskTerminalStatus(parentRun.status) === null ||
        cohort?.disposition !== "open" ||
        delivery == null ||
        delivery.taskIds.length === 0 ||
        controls.thread.archivedAt !== null ||
        controls.thread.deletedAt !== null
      )
        return;
      const { subagents } = yield* projectionStore.getThreadRecords(threadId, ["subagents"], {
        subagentRunIds: [parentRunId],
      });
      if (
        subagents.some(
          (task) => delivery.taskIds.includes(task.id) && completionGroupHeld(task, subagents),
        )
      )
        return;
      const messages = yield* projectionStore.getThreadRecords(threadId, ["messages"], {
        messageIds: [delivery.messageId],
      });
      const message = messages.messages[0];
      if (message !== undefined) {
        if (message.delegatedCompletion === undefined || message.runId === null) return;
        const runs = yield* projectionStore.getThreadRecords(threadId, ["runs"], {
          runIds: [message.runId],
        });
        const run = runs.runs[0];
        const turns = yield* projectionStore.getThreadRecords(
          threadId,
          ["providerTurns", "turnItems"],
          {
            providerTurnAttemptIds: run?.activeAttemptId == null ? [] : [run.activeAttemptId],
            turnItemRunId: message.runId,
            turnItemTypes: ["user_message"],
          },
        );
        if (!isUndeliveredMailboxSteer({ ...messages, ...runs, ...turns }, delivery.messageId))
          return;
      }
      const projection = yield* projectionStore.getThreadRecords(threadId, ["providerThreads"], {
        providerThreadIds: parentRun.providerThreadId === null ? [] : [parentRun.providerThreadId],
      });
      const providerThread =
        parentRun.providerThreadId === null
          ? undefined
          : projection.providerThreads.find(
              (candidate) => candidate.id === parentRun.providerThreadId,
            );
      if (providerThread === undefined) {
        return;
      }
      yield* continuationRequests.offer({
        threadId,
        providerThreadId: providerThread.id,
        driver: providerThread.driver,
        detail: null,
        delivery: "message_text",
        delegatedCompletion: {
          parentRunId,
          generation: delivery.generation,
          messageId: delivery.messageId,
        },
      });
    });

  const offerDelegatedCompletionDeliveries =
    /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
    Effect.fnUntraced(function* (threadId: ThreadId) {
      for (const runId of yield* projectionStore.listDelegatedCompletionDeliveryRunIds(threadId)) {
        yield* offerDelegatedCompletionDelivery(threadId, runId);
      }
    });

  /** Marks a wake the provider received delivered and reserves the next one for pending siblings. */
  const acceptDelegatedCompletionDelivery = Effect.fn(
    "Orchestrator.acceptDelegatedCompletionDelivery",
  )(function* (input: {
    readonly command: OrchestrationV2ServerCommand;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly projection: Pick<
      OrchestrationV2ThreadProjection,
      "thread" | "runs" | "messages" | "subagents"
    >;
    readonly messageId: OrchestrationV2ConversationMessage["id"];
    readonly now: DateTime.Utc;
  }) {
    const { projection, now } = input;
    const message = projection.messages.find((row) => row.id === input.messageId);
    const ownership = message?.delegatedCompletion;
    const parentRun = projection.runs.find((run) => run.id === ownership?.parentRunId);
    const cohort = parentRun?.delegatedCompletion;
    const delivery = cohort?.delivery;
    if (
      parentRun === undefined ||
      cohort === undefined ||
      cohort.disposition !== "open" ||
      delivery == null ||
      delivery.messageId !== input.messageId ||
      delivery.generation !== ownership?.generation
    ) {
      return undefined;
    }
    const threadId = projection.thread.id;
    const parentIsLive = hasLiveRun({ runs: [parentRun] });
    const pendingTaskIds =
      projection.thread.archivedAt === null && projection.thread.deletedAt === null
        ? projection.subagents
            .filter(
              (task) =>
                task.origin === "app_owned" &&
                task.runId === parentRun.id &&
                awaitsWake(task) &&
                isTerminalDelegatedTaskStatus(task.status) &&
                !completionGroupHeld(task, projection.subagents) &&
                (!parentIsLive || task.completionWake === "always"),
            )
            .map((task) => task.id)
        : [];
    const nextDelivery =
      pendingTaskIds.length === 0
        ? null
        : {
            generation: cohort.nextGeneration,
            messageId: yield* mapDelegatedCompletionError(
              idAllocator.allocate.message({
                threadId,
                ordinal:
                  (yield* mapDelegatedCompletionError(projectionStore.getMessageCount(threadId))) +
                  1,
              }),
            ),
            taskIds: pendingTaskIds,
          };
    const emitEvent = emit(input.events, input.command);
    const acceptedIds = new Set(delivery.taskIds);
    const pendingIds = new Set(pendingTaskIds);
    for (const task of projection.subagents) {
      const state = pendingIds.has(task.id)
        ? "claimed"
        : acceptedIds.has(task.id) && task.completionDelivery?.state === "claimed"
          ? "delivered"
          : undefined;
      if (state === undefined) continue;
      yield* emitEvent({
        type: "subagent.updated",
        threadId,
        runId: parentRun.id,
        nodeId: task.id,
        driver: task.driver,
        providerInstanceId: task.providerInstanceId,
        occurredAt: now,
        payload: { ...task, completionDelivery: { state, observedByRunId: null }, updatedAt: now },
      });
    }
    yield* emitEvent({
      type: "run.updated",
      threadId,
      runId: parentRun.id,
      providerInstanceId: parentRun.providerInstanceId,
      occurredAt: now,
      payload: {
        ...parentRun,
        delegatedCompletion: {
          ...cohort,
          nextGeneration: cohort.nextGeneration + (nextDelivery === null ? 0 : 1),
          delivery: nextDelivery,
        },
      },
    });
    return parentRun.id;
  });

  const emitQueuedRunCancellation = Effect.fn("Orchestrator.emitQueuedRunCancellation")(
    function* (input: {
      readonly command: OrchestrationV2ServerCommand;
      readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
      readonly projection: Pick<OrchestrationV2ThreadProjection, "nodes" | "attempts">;
      readonly run: OrchestrationV2Run;
      readonly now: DateTime.Utc;
    }) {
      const emitEvent = emit(input.events, input.command);
      for (const event of queuedRunCancellationEvents(input.projection, input.run, input.now)) {
        yield* emitEvent(event);
      }
    },
  );

  // Command projections read only pending transfers; a merge-back's range also counts consumed ones.
  const withConsumedMergeBacks = Effect.fn("Orchestrator.withConsumedMergeBacks")(function* <
    Target extends Pick<OrchestrationV2ThreadProjection, "contextTransfers" | "runs" | "thread">,
  >(target: Target) {
    const { contextTransfers } = yield* projectionStore
      .getThreadRecords(target.thread.id, ["contextTransfers"], {
        contextTransferStatuses: ["consumed"],
      })
      .pipe(
        Effect.mapError(
          (cause) => new OrchestratorProjectionError({ threadId: target.thread.id, cause }),
        ),
      );
    const known = new Set(target.contextTransfers.map((transfer) => transfer.id));
    return {
      ...target,
      contextTransfers: [
        ...target.contextTransfers,
        ...contextTransfers.filter((transfer) => !known.has(transfer.id)),
      ],
    };
  });

  /**
   * The source delta a merge-back delivers into `targetRunId`: through the source run captured
   * when it was requested, after what earlier merge-backs delivered unless its scope is `all`.
   * Null when earlier merge-backs already delivered all of it.
   */
  const prepareMergeBackHandoff = Effect.fn("Orchestrator.prepareMergeBackHandoff")(function* (
    input: {
      readonly transfer: OrchestrationV2ContextTransfer;
      readonly target: Pick<
        OrchestrationV2ThreadProjection,
        "contextTransfers" | "runs" | "thread"
      >;
      readonly targetRunId: RunId;
      readonly toProviderThreadId: ProviderThreadId;
      readonly toProviderInstanceId: ProviderInstanceId;
      readonly now: DateTime.Utc;
    },
    command: { readonly commandId: CommandId; readonly type: OrchestrationV2ServerCommand["type"] },
  ) {
    const fail = (cause: unknown) =>
      new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause,
      });
    const source = yield* projectionStore
      .getThreadRecords(input.transfer.sourceThreadId, [
        "runs",
        "attempts",
        "providerThreads",
        "providerTurns",
      ])
      .pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorProjectionError({ threadId: input.transfer.sourceThreadId, cause }),
        ),
      );
    // Either thread can move while this waits in the queue.
    if (source.thread.homeProfileId !== input.target.thread.homeProfileId)
      return yield* fail(HANDOFF_OUT_OF_REACH);
    const sourceRun = source.runs.find((run) => run.id === input.transfer.sourcePoint.runId);
    if (sourceRun === undefined) {
      return yield* fail(`Merge-back transfer ${input.transfer.id} has no resolvable source run.`);
    }
    const sourceProviderThread = providerThreadForRun(source, sourceRun);
    if (sourceProviderThread === undefined) {
      return yield* fail(
        `Merge-back transfer ${input.transfer.id} has no resolvable source provider thread.`,
      );
    }
    // Merge-backs stored without a scope delivered everything since the fork.
    const afterOrdinal =
      (input.transfer.mergeBackScope ?? "all") === "all"
        ? 0
        : mergeBackIncludedThroughOrdinal({
            target: yield* withConsumedMergeBacks(input.target),
            sourceRuns: source.runs,
            sourceThreadId: source.thread.id,
            countQueued: false,
          });
    const deltaItems = visibleConversationItems(
      source,
      yield* readHandoffItems(
        source.thread.id,
        source.runs
          .filter((run) => run.ordinal > afterOrdinal && run.ordinal <= sourceRun.ordinal)
          .map((run) => run.id),
      ),
    );
    if (deltaItems.length === 0) return { sourceRun, handoff: null };
    const handoff = yield* contextHandoffService
      .prepareForkDelta({
        sourceThreadId: source.thread.id,
        targetThreadId: input.target.thread.id,
        targetRunId: input.targetRunId,
        transferId: input.transfer.id,
        fromProviderThreadIds: [sourceProviderThread.id],
        toProviderThreadId: input.toProviderThreadId,
        fromProviderInstanceId: sourceRun.providerInstanceId,
        toProviderInstanceId: input.toProviderInstanceId,
        coveredRunOrdinals: visibleDeltaRunOrdinals(source, deltaItems),
        deltaItems,
        createdAt: input.now,
      })
      .pipe(Effect.mapError(fail));
    return { sourceRun, handoff };
  });

  /** A merge-back whose turn will not run reports why, so the user can bring it back again. */
  const failedMergeBackEvents = (
    projection: Pick<OrchestrationV2ThreadProjection, "contextTransfers">,
    run: OrchestrationV2Run,
    error: string,
    now: DateTime.Utc,
  ) => {
    const transfer = mergeBackTransferForRun(projection, run.id);
    return transfer === undefined
      ? []
      : [
          {
            type: "context-transfer.updated" as const,
            threadId: transfer.targetThreadId,
            runId: run.id,
            providerInstanceId: run.providerInstanceId,
            occurredAt: now,
            payload: { ...transfer, status: "failed" as const, error, updatedAt: now },
          },
        ];
  };

  const failQueuedRunStart = Effect.fn("Orchestrator.failQueuedRunStart")(function* (
    threadId: ThreadId,
    cause: unknown,
    queuedRunId?: RunId,
  ) {
    const projection = yield* projectionStore.getThreadRecords(
      threadId,
      ["runs", "nodes", "attempts", "providerThreads", "turnItems", "messages", "contextTransfers"],
      { turnItemTypes: ["user_message"], messageRoles: ["user"] },
    );
    const queuedRun =
      queuedRunId === undefined
        ? nextQueuedRun(projection)
        : projection.runs.find((run) => run.id === queuedRunId && run.status === "queued");
    if (queuedRun === undefined) return;
    // A steer that fell back to the queue keeps its user item, hidden while the
    // run is queued. Republish it before the failure so clients whose bounded
    // snapshot omitted it can show the prompt beside the error.
    const retainedUserItems = projection.turnItems.filter(
      (item) => item.type === "user_message" && item.runId === queuedRun.id,
    );
    const now = yield* DateTime.now;
    const rootNode = projection.nodes.find((node) => node.id === queuedRun.rootNodeId);
    const attempt = projection.attempts.find((entry) => entry.id === queuedRun.activeAttemptId);
    const providerThread = projection.providerThreads.find(
      (entry) => entry.id === queuedRun.providerThreadId,
    );
    const handoffUnsupported =
      typeof cause === "object" &&
      cause !== null &&
      "_tag" in cause &&
      cause._tag === "CommandPolicyCapabilityUnsupportedError";
    const failureCause =
      typeof cause === "object" &&
      cause !== null &&
      "_tag" in cause &&
      cause._tag === "OrchestratorDispatchError" &&
      "cause" in cause
        ? cause.cause
        : cause;
    const failure = makeProviderFailure({
      cause: failureCause,
      message: failureCause === HANDOFF_OUT_OF_REACH ? HANDOFF_OUT_OF_REACH : undefined,
      code: handoffUnsupported ? "context_handoff_unsupported" : "queued_start_failed",
      class: handoffUnsupported ? "validation_error" : "unknown",
    });
    yield* writeSystemEvents([
      ...retainedUserItems.map((item) => ({
        type: "turn-item.updated" as const,
        threadId,
        runId: queuedRun.id,
        ...(rootNode === undefined ? {} : { nodeId: rootNode.id }),
        providerInstanceId: queuedRun.providerInstanceId,
        occurredAt: now,
        payload: { ...item, status: "failed" as const, completedAt: now, updatedAt: now },
      })),
      ...(attempt !== undefined && rootNode !== undefined
        ? [
            {
              type: "run-attempt.updated" as const,
              threadId,
              runId: queuedRun.id,
              nodeId: rootNode.id,
              providerInstanceId: queuedRun.providerInstanceId,
              occurredAt: now,
              payload: { ...attempt, status: "failed" as const, completedAt: now },
            },
          ]
        : []),
      ...(rootNode === undefined
        ? []
        : [
            {
              type: "node.updated" as const,
              threadId,
              runId: queuedRun.id,
              nodeId: rootNode.id,
              providerInstanceId: queuedRun.providerInstanceId,
              occurredAt: now,
              payload: { ...rootNode, status: "failed" as const, completedAt: now },
            },
          ]),
      ...(rootNode === undefined || providerThread === undefined
        ? []
        : [
            {
              type: "turn-item.updated" as const,
              threadId,
              runId: queuedRun.id,
              nodeId: rootNode.id,
              providerInstanceId: queuedRun.providerInstanceId,
              occurredAt: now,
              payload: {
                id: idAllocator.derive.turnItemFromProviderItem({
                  driver: providerThread.driver,
                  nativeItemId: `queued-start-failure:${queuedRun.id}`,
                }),
                threadId,
                runId: queuedRun.id,
                nodeId: rootNode.id,
                providerThreadId: providerThread.id,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: yield* nextTurnItemOrdinal(projection),
                status: "failed" as const,
                title: "Queued provider could not start",
                startedAt: now,
                completedAt: now,
                updatedAt: now,
                type: "error" as const,
                failure,
              },
            },
          ]),
      {
        type: "run.updated",
        threadId,
        runId: queuedRun.id,
        ...(rootNode === undefined ? {} : { nodeId: rootNode.id }),
        providerInstanceId: queuedRun.providerInstanceId,
        occurredAt: now,
        payload: { ...queuedRun, status: "failed", queuePosition: null, completedAt: now },
      },
      ...failedMergeBackEvents(
        projection,
        queuedRun,
        `The queued turn could not start, so this was not delivered: ${failure.message}`,
        now,
      ),
    ]);
  });

  const isStallNotice = (
    notification: OrchestrationV2ThreadProjection["messages"][number]["notification"],
  ) => notification?.source.kind === "delegated_task" && notification.source.stall !== undefined;

  const isStaleQuestionWake = Effect.fn("Orchestrator.isStaleQuestionWake")(function* (
    projection: Pick<OrchestrationV2ThreadProjection, "thread" | "subagents">,
    messageId: MessageId,
    notification: OrchestrationV2ThreadProjection["messages"][number]["notification"],
  ) {
    if (notification?.source.kind !== "delegated_task" || notification.outcome !== "updated")
      return false;
    const source = notification.source;
    const threadId = projection.thread.id;
    const [taskId] = source.taskIds;
    if (source.stall !== undefined && taskId !== undefined && source.childThreadId !== undefined) {
      const { thread } = projection;
      // Read under the lead's lock, so a lead settled a moment ago is not unsettled.
      if (
        thread.settledOverride === "settled" ||
        thread.settledAt !== null ||
        thread.archivedAt !== null ||
        thread.deletedAt !== null
      )
        return true;
      return !(yield* isStallCurrent(projectionStore, eventSink, {
        leadThreadId: threadId,
        taskId,
        childThreadId: source.childThreadId,
        stall: source.stall,
      }).pipe(
        Effect.retry({ times: 2 }),
        Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })),
      ));
    }
    const task =
      projection.subagents.find((candidate) => source.taskIds.includes(candidate.id)) ??
      // Command projections omit settled tasks whose result was already handed over.
      (yield* projectionStore
        .getThreadRecords(threadId, ["subagents"], { subagentIds: source.taskIds })
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))))
        .subagents[0];
    // An unknown task gives no evidence the question is obsolete.
    if (task === undefined) return false;
    const childThreadId = task.childThreadId;
    if (
      childThreadId === null ||
      ["completed", "failed", "cancelled", "interrupted"].includes(task.status)
    )
      return true;
    const child = yield* projectionStore
      .getThreadRecords(childThreadId, ["runtimeRequests"])
      .pipe(
        Effect.mapError(
          (cause) => new OrchestratorProjectionError({ threadId: childThreadId, cause }),
        ),
      );
    return !child.runtimeRequests.some(
      (request) =>
        request.kind === "user_input" &&
        request.status === "pending" &&
        messageId === `message:delegated-task-question:${threadId}:${request.id}`,
    );
  });

  const cancelStaleQuestionWakes = Effect.fn("Orchestrator.cancelStaleQuestionWakes")(function* (
    projection: OrchestrationV2ThreadProjection,
  ) {
    const events = yield* Ref.make<Array<OrchestrationV2DomainEvent>>([]);
    for (const run of projection.runs) {
      if (run.status !== "queued") continue;
      const message = projection.messages.find((candidate) => candidate.id === run.userMessageId);
      if (
        message === undefined ||
        !(yield* isStaleQuestionWake(projection, message.id, message.notification).pipe(
          // A child thread read must not fail the parent's unrelated next queued run.
          Effect.catchTags({
            OrchestratorProjectionError: (cause) =>
              Effect.logWarning("Failed to check a queued task question wake", {
                runId: run.id,
                cause,
                // A question can wait unverified; an outdated stall would mislead, so it is dropped.
              }).pipe(Effect.as(isStallNotice(message.notification))),
          }),
        ))
      )
        continue;
      yield* emitQueuedRunCancellation({
        command: {
          type: "queued-run.cancel",
          commandId: CommandId.make(`command:system:stale-question:${run.id}`),
          threadId: projection.thread.id,
          runId: run.id,
        },
        events,
        projection,
        run,
        now: yield* DateTime.now,
      });
    }
    const cancellations = yield* Ref.get(events);
    if (cancellations.length === 0) return false;
    yield* writeSystemEvents(cancellations);
    return true;
  });

  const startNextQueuedRun = Effect.fn("Orchestrator.startNextQueuedRun")(
    function* (
      threadId: ThreadId,
      options?: {
        readonly failedRunId?: RunId;
        readonly endedRunId?: RunId;
        readonly queuedRunId?: RunId;
        /** Treat the latest executed run as the one that just ended, as its run-end handler would. */
        readonly latestRunEnded?: boolean;
        readonly userStarted?: boolean;
      },
    ) {
      if (!(yield* projectionStore.canStartQueuedRun(threadId))) return;
      let projection = yield* readCommandProjection(threadId);
      if (
        projection.thread.archivedAt !== null ||
        projection.thread.deletedAt !== null ||
        projection.runs.some(isActiveRun)
      ) {
        return;
      }

      if (yield* cancelStaleQuestionWakes(projection)) {
        projection = yield* readCommandProjection(threadId);
      }
      let storedQueuedRun =
        options?.queuedRunId === undefined
          ? nextQueuedRun(projection)
          : projection.runs.find(
              (run) => run.id === options.queuedRunId && run.status === "queued",
            );
      while (
        storedQueuedRun !== undefined &&
        isStalePullRequestWatchWake(projection, storedQueuedRun)
      ) {
        yield* writeSystemEvents(
          queuedRunCancellationEvents(projection, storedQueuedRun, yield* DateTime.now),
        );
        projection = yield* readCommandProjection(threadId);
        storedQueuedRun = nextQueuedRun(projection);
      }
      // A wake that outlived some of its pull requests tells only the current ones.
      const currentWake =
        storedQueuedRun === undefined
          ? undefined
          : currentPullRequestWatchWake(projection, storedQueuedRun);
      if (storedQueuedRun !== undefined && currentWake !== undefined) {
        const now = yield* DateTime.now;
        yield* writeSystemEvents([
          {
            type: "message.updated",
            threadId,
            runId: storedQueuedRun.id,
            ...(storedQueuedRun.rootNodeId === null ? {} : { nodeId: storedQueuedRun.rootNodeId }),
            providerInstanceId: storedQueuedRun.providerInstanceId,
            occurredAt: now,
            payload: { ...currentWake, updatedAt: now },
          },
        ]);
        const runId = storedQueuedRun.id;
        projection = yield* readCommandProjection(threadId);
        storedQueuedRun = projection.runs.find((run) => run.id === runId);
      }
      if (storedQueuedRun === undefined) {
        return;
      }
      const batch =
        options?.queuedRunId === undefined
          ? queuedRunBatch(projection, storedQueuedRun)
          : [storedQueuedRun];
      const messagesById = new Map(projection.messages.map((message) => [message.id, message]));
      const batchMessages = batch
        .flatMap((run) => run.inputMessageIds ?? [run.userMessageId])
        .flatMap((id) => messagesById.get(id) ?? []);
      // Messages that a restart held together keep the order the agent may have read them in.
      if (batch.length > 1)
        batchMessages.sort(
          (left, right) => Number(right.createdBy === "user") - Number(left.createdBy === "user"),
        );
      const queuedMessage = batchMessages[0];
      const modelSelection = queuedRunModelSelection(projection, storedQueuedRun);
      const queuedRun = {
        ...storedQueuedRun,
        userMessageId: queuedMessage?.id ?? storedQueuedRun.userMessageId,
        ...(batch.length > 1
          ? { inputMessageIds: batchMessages.map((message) => message.id) }
          : {}),
        modelSelection,
        providerInstanceId: modelSelection.instanceId,
      };
      // A limited provider would fail and consume every waiting message.
      if (
        usageLimitHoldsQueue(
          projection,
          queuedRun.providerInstanceId,
          options?.userStarted === true ? undefined : yield* DateTime.now,
        )
      ) {
        return;
      }
      // Waits without a hold: lowering the thread's mode starts the queue again.
      if (isRuntimeModeAbove(projection.thread.runtimeMode, runtimeModeCeiling?.maxRuntimeMode)) {
        return;
      }
      // Failed worktree creation would run queued work in the project checkout; wait for the user.
      const failedRun = latestExecutedRun(projection.runs);
      const endedRunId = options?.latestRunEnded === true ? failedRun?.id : options?.endedRunId;
      const failedRunId =
        options?.latestRunEnded === true && failedRun?.status === "failed"
          ? failedRun.id
          : options?.failedRunId;
      const failureClass =
        failedRun && failedRunId !== undefined && failedRun.id === failedRunId
          ? latestRootProviderFailure(failedRun, projection.turnItems)?.class
          : undefined;
      const worktreeMissing =
        worktreeSetupPending(projection) ||
        (endedRunId !== undefined &&
          failedRun?.id === endedRunId &&
          failedRun?.workspacePreparation?.type === "worktree" &&
          projection.thread.worktreePath === null);
      const settings = yield* serverSettings.getSettings.pipe(Effect.orDie);
      const projectOverride =
        settings.projectSettingsOverrides[projection.thread.projectId]?.providerInstances?.[
          queuedRun.providerInstanceId
        ]?.enabled;
      const machineInstance = Object.hasOwn(
        settings.providerInstances,
        queuedRun.providerInstanceId,
      )
        ? settings.providerInstances[queuedRun.providerInstanceId]
        : undefined;
      const instanceDisabledForProject =
        projectOverride !== undefined
          ? !projectOverride
          : machineInstance !== undefined && !resolveProviderInstanceEnabled(machineInstance);
      const withheld = yield* serverSettings
        .settingsOfHome({ homeProfileId: projection.thread.homeProfileId })
        .pipe(
          Effect.map(({ withheldProviderInstances }) =>
            withheldProviderInstances.includes(queuedRun.providerInstanceId),
          ),
          // Unreadable settings offer nothing, so the queue waits for the user.
          Effect.orElseSucceed(() => true),
        );
      if (
        worktreeMissing ||
        withheld ||
        instanceDisabledForProject ||
        (failureClass !== undefined &&
          failureClass !== "validation_error" &&
          failedRun?.providerInstanceId === queuedRun.providerInstanceId)
      ) {
        const now = yield* DateTime.now;
        yield* writeSystemEvents(
          projection.runs
            .filter((run) => run.status === "queued")
            .map((run) => ({
              type: "run.updated" as const,
              threadId,
              runId: run.id,
              providerInstanceId: run.providerInstanceId,
              occurredAt: now,
              payload: { ...run, queueHeld: true },
            })),
        );
        return;
      }
      // Move queued ordinals after runs that started while they waited to preserve transcript and checkpoint order.
      // Started runs have prompts; cancelled queued messages do not.
      const newerRunIds = projection.runs
        .filter((run) => run.status !== "queued" && run.ordinal > queuedRun.ordinal)
        .map((run) => run.id);
      const startedAhead =
        newerRunIds.length > 0 &&
        (yield* projectionStore.getThreadRecords(threadId, ["turnItems"], {
          turnItemTypes: ["user_message", "notification"],
          turnItemRunIds: newerRunIds,
        })).turnItems.length > 0;
      const ordinal =
        startedAhead || batch.length > 1 ? nextRunOrdinal(projection) : queuedRun.ordinal;
      const commandId = CommandId.make(`command:system:start-queued:${queuedRun.id}`);
      const rootNodeId = queuedRun.rootNodeId;
      const attemptId = queuedRun.activeAttemptId;
      const providerThreadId = queuedRun.providerThreadId;
      if (rootNodeId === null || attemptId === null || providerThreadId === null) {
        return yield* new OrchestratorDispatchError({
          commandId,
          commandType: "message.dispatch",
          cause: `Queued run ${queuedRun.id} is missing execution identity.`,
        });
      }

      const rootNode = projection.nodes.find((candidate) => candidate.id === rootNodeId);
      const attempt = projection.attempts.find((candidate) => candidate.id === attemptId);
      const storedProviderThread = projection.providerThreads.find(
        (candidate) => candidate.id === providerThreadId,
      );
      const storedCheckpointScope = projection.checkpointScopes.find(
        (scope) => scope.id === rootNode?.checkpointScopeId,
      );
      if (
        rootNode === undefined ||
        attempt === undefined ||
        queuedMessage === undefined ||
        storedProviderThread === undefined ||
        (rootNode.checkpointScopeId !== null && storedCheckpointScope === undefined)
      ) {
        return yield* new OrchestratorDispatchError({
          commandId,
          commandType: "message.dispatch",
          cause: `Queued run ${queuedRun.id} is missing projection state.`,
        });
      }
      // A scheduled delivery starts on the thread's current pick, so /goal must suit that provider.
      yield* ensureGoalCommandSupported(
        { commandId, type: "message.dispatch" },
        queuedMessage,
        queuedRun.providerInstanceId,
      );

      const now = yield* DateTime.now;
      const targetAdapter = yield* providerAdapters.get(queuedRun.providerInstanceId).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorDispatchError({
              commandId,
              commandType: "message.dispatch",
              cause,
            }),
        ),
      );
      const followsCurrent = followsCurrentConversation(queuedMessage);
      const freshContext = queuedRun.freshContext === true;
      const activeProviderThread = dispatchProviderThread(projection, queuedMessage, freshContext);
      const contextBoundary = freshContext ? ordinal : contextBoundaryOrdinal(projection);
      const queuedCommandRef = { commandId, type: "message.dispatch" as const };
      const activeConversationCwd = yield* resolveProviderThreadCwd(
        projection,
        threadId,
        activeProviderThread,
        queuedCommandRef,
      );
      const storedProviderThreadCwd =
        storedProviderThread.id === activeProviderThread?.id
          ? activeConversationCwd
          : yield* resolveProviderThreadCwd(
              projection,
              threadId,
              storedProviderThread,
              queuedCommandRef,
            );
      const queuedWorkspaceCwd =
        projection.thread.worktreePath ??
        (yield* runtimePolicy
          .resolve({ thread: projection.thread, modelSelection: queuedRun.modelSelection })
          .pipe(
            Effect.mapError(
              (cause) =>
                new OrchestratorDispatchError({
                  commandId,
                  commandType: "message.dispatch",
                  cause,
                }),
            ),
          )).cwd ??
        process.cwd();
      const workspaceChanged =
        !freshContext &&
        activeConversationCwd !== undefined &&
        activeConversationCwd !== queuedWorkspaceCwd;
      const storedCheckpointStale =
        storedCheckpointScope !== undefined && storedCheckpointScope.cwd !== queuedWorkspaceCwd;
      const storedProviderThreadStale =
        storedProviderThreadCwd !== undefined && storedProviderThreadCwd !== queuedWorkspaceCwd;
      // A run queued before a fresh run or folder move is bound to the conversation in the current folder.
      const followsLatestContext =
        !freshContext &&
        (followsCurrent ||
          providerThreadPredatesBoundary(storedProviderThread, contextBoundary) ||
          storedProviderThreadStale ||
          storedCheckpointStale);
      let compatibleQueuedFallbackThread: OrchestrationV2ProviderThread | undefined;
      if (!workspaceChanged && followsLatestContext) {
        if (
          activeProviderThread?.providerInstanceId === queuedRun.providerInstanceId &&
          !providerThreadPredatesBoundary(activeProviderThread, contextBoundary) &&
          (activeConversationCwd === undefined || activeConversationCwd === queuedWorkspaceCwd)
        ) {
          compatibleQueuedFallbackThread = activeProviderThread;
        } else {
          for (const candidate of rootProviderThreadsForProvider(
            projection,
            queuedRun.providerInstanceId,
          )) {
            const candidateCwd = yield* resolveProviderThreadCwd(
              projection,
              threadId,
              candidate,
              queuedCommandRef,
            );
            if (candidateCwd === undefined || candidateCwd === queuedWorkspaceCwd) {
              compatibleQueuedFallbackThread = candidate;
              break;
            }
          }
        }
      }
      const targetProviderThread = workspaceChanged
        ? undefined
        : followsLatestContext
          ? compatibleQueuedFallbackThread
          : freshContext &&
              // The reserved row belongs to the instance the run queued on, which may have changed.
              (storedProviderThread.providerInstanceId !== queuedRun.providerInstanceId ||
                storedProviderThread.firstRunOrdinal !== null ||
                storedProviderThread.nativeThreadRef !== null ||
                storedProviderThreadStale)
            ? undefined
            : storedProviderThread;
      const queuedProviderThread: OrchestrationV2ProviderThread = targetProviderThread ?? {
        id: idAllocator.derive.providerThread({
          driver: targetAdapter.driver,
          // The queue reserved `pending:<run>` for this run; another run may have taken it.
          nativeThreadId: freshContext
            ? `pending:${queuedRun.id}:fresh`
            : workspaceChanged || storedProviderThreadStale || storedCheckpointStale
              ? `pending:${queuedRun.id}:workspace`
              : `pending:${queuedRun.id}`,
        }),
        driver: targetAdapter.driver,
        providerInstanceId: queuedRun.providerInstanceId,
        providerSessionId: null,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "not_loaded",
        firstRunOrdinal: null,
        lastRunOrdinal: null,
        handoffIds: [],
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
      };
      const selectionChanged = !modelSelectionsEqual(
        projection.thread.modelSelection,
        queuedRun.modelSelection,
      );
      // The picker may already have moved ahead of the native conversation.
      const switchFromActiveProvider =
        followsCurrent &&
        activeProviderThread !== undefined &&
        activeProviderThread.providerInstanceId !== queuedRun.providerInstanceId;
      const switchPlan =
        selectionChanged || switchFromActiveProvider
          ? yield* providerSwitchService
              .plan({
                projection: switchFromActiveProvider
                  ? {
                      ...projection,
                      thread: {
                        ...projection.thread,
                        modelSelection: {
                          ...projection.thread.modelSelection,
                          instanceId: activeProviderThread.providerInstanceId,
                        },
                      },
                    }
                  : projection,
                targetModelSelection: queuedRun.modelSelection,
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestratorDispatchError({
                      commandId,
                      commandType: "message.dispatch",
                      cause,
                    }),
                ),
              )
          : null;
      const releasableSessions = uniqueSessions([
        ...projection.providerSessions.filter(
          (session) =>
            switchPlan?.releaseProviderSessionIds.includes(session.id) &&
            session.status !== "stopped" &&
            session.status !== "error",
        ),
        ...(freshContext ? sessionsReleasedByFreshContext(projection, activeProviderThread) : []),
      ]);
      // A busy session left behind by a user's fresh run would wake on its background work and
      // take turns outside the new conversation, so it ends; its release reports that work.
      const endsBusySessions = freshContext && queuedMessage.scheduledTaskId === undefined;
      const busySessionIds = new Set<ProviderSessionId>();
      for (const session of endsBusySessions ? [] : releasableSessions) {
        if (yield* sessionHasBackgroundWork(session, projection.providerThreads)) {
          busySessionIds.add(session.id);
        }
      }
      // Nobody waits on a queued start to refuse it. A handoff runs in its own session, so a
      // busy one stays up; a restart resumes the busy session's native thread, so wait instead.
      // A fresh run resumes nothing, so it never waits.
      if (
        busySessionIds.size > 0 &&
        !freshContext &&
        switchPlan?.transition.type === "restart_and_resume"
      ) {
        yield* Effect.logInfo(
          "Holding the queue: the replaced provider session still runs background work",
          { threadId, runId: queuedRun.id, providerSessionIds: Array.from(busySessionIds) },
        );
        yield* writeSystemEvents(
          projection.runs
            .filter((run) => run.status === "queued")
            .map((run) => ({
              type: "run.updated" as const,
              threadId,
              runId: run.id,
              providerInstanceId: run.providerInstanceId,
              occurredAt: now,
              payload: { ...run, queueHeld: true },
            })),
        );
        return;
      }
      const sessionsToDetach = releasableSessions.filter(
        (session) => !busySessionIds.has(session.id),
      );
      const canResumeAcrossInstances =
        !freshContext &&
        !workspaceChanged &&
        switchPlan?.instanceChanged === true &&
        switchPlan.transition.type === "restart_and_resume" &&
        activeProviderThread !== undefined &&
        activeProviderThread.nativeThreadRef !== null;
      const deliveryProviderThread = canResumeAcrossInstances
        ? {
            ...queuedProviderThread,
            nativeThreadRef: activeProviderThread.nativeThreadRef,
            nativeConversationHeadRef: activeProviderThread.nativeConversationHeadRef,
            nativeMetadata: activeProviderThread.nativeMetadata,
          }
        : queuedProviderThread;
      const targetCapabilities = yield* targetAdapter.getCapabilities().pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorDispatchError({
              commandId,
              commandType: "message.dispatch",
              cause,
            }),
        ),
      );
      const latestCompletedRun = projection.runs.findLast((run) => run.status === "completed");
      const latestHandoffRun = projection.runs.findLast(isHandoffSourceRun);
      const targetLastCompletedRun = lastDeliveredRunForProviderThread(
        projection,
        queuedProviderThread.id,
      );
      const needsSwitchRecord =
        !freshContext &&
        !canResumeAcrossInstances &&
        latestHandoffRun !== undefined &&
        (workspaceChanged || latestHandoffRun.providerInstanceId !== queuedRun.providerInstanceId);
      // A run parked by a restart already owns its switch record; resuming it adds no second one.
      const ownsSwitchRecord =
        needsSwitchRecord &&
        (yield* projectionStore.getThreadRecords(threadId, ["contextHandoffs"]).pipe(
          Effect.map(({ contextHandoffs }) =>
            contextHandoffs.some(
              (handoff) =>
                handoff.targetRunId === queuedRun.id &&
                handoff.status === "ready" &&
                handoff.history?.carry !== undefined,
            ),
          ),
          Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })),
        ));
      const coveredRuns =
        !needsSwitchRecord || ownsSwitchRecord || latestHandoffRun === undefined
          ? []
          : projection.runs.filter(
              (run) =>
                isHandoffSourceRun(run) &&
                run.ordinal >= contextBoundary &&
                run.ordinal > (targetLastCompletedRun?.ordinal ?? 0) &&
                run.ordinal <= latestHandoffRun.ordinal,
            );
      const needsFullContext = deliveryProviderThread.nativeThreadRef === null;
      const legacyImportItems =
        projection.thread.historyOrigin === "v1_import" && contextBoundary === 0
          ? yield* readHandoffItems(threadId, [null])
          : [];
      const handoffStrategy = needsFullContext
        ? ("full_thread_summary" as const)
        : ("delta_since_target_last_seen" as const);
      const transferId =
        coveredRuns.length === 0
          ? null
          : yield* idAllocator.allocate
              .contextTransfer({
                sourceThreadId: threadId,
                targetThreadId: threadId,
                type: "provider_handoff",
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestratorDispatchError({
                      commandId,
                      commandType: "message.dispatch",
                      cause,
                    }),
                ),
              );
      if (transferId !== null) {
        yield* commandPolicy.ensureContextHandoff({
          commandId,
          threadId,
          providerInstanceId: queuedRun.providerInstanceId,
          capabilities: targetCapabilities,
          strategy: needsFullContext ? "full_thread_summary" : "delta_context",
        });
      }
      const handoff =
        transferId === null || latestHandoffRun === undefined
          ? null
          : yield* contextHandoffService
              .prepareProviderHandoff({
                threadId,
                targetRunId: queuedRun.id,
                transferId,
                fromProviderThreadIds: Array.from(
                  new Set(
                    coveredRuns.flatMap((run) =>
                      run.providerThreadId === null ? [] : [run.providerThreadId],
                    ),
                  ),
                ),
                toProviderThreadId: queuedProviderThread.id,
                fromProviderInstanceId: latestHandoffRun.providerInstanceId,
                toProviderInstanceId: queuedRun.providerInstanceId,
                coveredRunOrdinals: {
                  from: coveredRuns[0]!.ordinal,
                  to: coveredRuns.at(-1)!.ordinal,
                },
                strategy: handoffStrategy,
                items: [
                  ...(needsFullContext && contextBoundary === 0
                    ? yield* readInheritedItems(projection.thread)
                    : []),
                  ...(needsFullContext && latestCompletedRun !== undefined
                    ? legacyImportItems
                    : []),
                  ...(yield* readHandoffItems(
                    threadId,
                    coveredRuns.map((run) => run.id),
                  )),
                ],
                carry: resolveLegacyImportCarry({
                  requestedCarry: queuedRun.contextCarry,
                  requestedCarryExplicit: queuedRun.contextCarryExplicit,
                  pendingContextCarry: projection.thread.pendingContextCarry,
                  priorUndeliveredCarry: undefined,
                }),
                createdAt: now,
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestratorDispatchError({
                      commandId,
                      commandType: "message.dispatch",
                      cause,
                    }),
                ),
              );
      const pendingContextCarry = projection.thread.pendingContextCarry;
      const needsQueuedLegacyImport =
        latestCompletedRun === undefined &&
        needsFullContext &&
        !holdsImportedHistory(queuedProviderThread) &&
        legacyImportItems.length > 0;
      const queuedPriorImportCarry =
        needsQueuedLegacyImport && pendingContextCarry === undefined
          ? yield* readPriorUndeliveredImportCarry(threadId)
          : undefined;
      const queuedLegacyImportCarry = needsQueuedLegacyImport
        ? resolveLegacyImportCarry({
            requestedCarry: queuedRun.contextCarry,
            requestedCarryExplicit: queuedRun.contextCarryExplicit,
            pendingContextCarry,
            priorUndeliveredCarry: queuedPriorImportCarry,
          })
        : undefined;
      const legacyImportRecoveryHandoff = needsQueuedLegacyImport
        ? yield* contextHandoffService
            .prepareLegacyImport({
              threadId,
              targetRunId: queuedRun.id,
              toProviderThreadId: queuedProviderThread.id,
              toProviderInstanceId: queuedRun.providerInstanceId,
              items: legacyImportItems,
              carry: queuedLegacyImportCarry!,
              createdAt: now,
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestratorDispatchError({
                    commandId,
                    commandType: "message.dispatch",
                    cause,
                  }),
              ),
            )
        : null;
      const activeHandoff = handoff ?? legacyImportRecoveryHandoff;
      const queuedMergeBackTransfer = mergeBackTransferForRun(projection, queuedRun.id);
      if (queuedMergeBackTransfer !== undefined) {
        yield* commandPolicy.ensureContextHandoff({
          commandId,
          threadId,
          providerInstanceId: queuedRun.providerInstanceId,
          capabilities: targetCapabilities,
          strategy: "fork_delta_context",
        });
      }
      const queuedMergeBack =
        queuedMergeBackTransfer === undefined
          ? null
          : yield* prepareMergeBackHandoff(
              {
                transfer: queuedMergeBackTransfer,
                target: projection,
                targetRunId: queuedRun.id,
                toProviderThreadId: queuedProviderThread.id,
                toProviderInstanceId: queuedRun.providerInstanceId,
                now,
              },
              { commandId, type: "message.dispatch" },
            );
      const mergeBackHandoff = queuedMergeBack?.handoff ?? null;
      const canReuseStoredCheckpointScope =
        !workspaceChanged &&
        !storedCheckpointStale &&
        storedCheckpointScope !== undefined &&
        storedCheckpointScope.providerThreadId === queuedProviderThread.id;
      const checkpointScope = canReuseStoredCheckpointScope
        ? storedCheckpointScope
        : yield* checkpointService
            .prepareRootRunScope({
              threadId,
              runId: queuedRun.id,
              runOrdinal: queuedRun.ordinal,
              rootNodeId: rootNode.id,
              providerThreadId: queuedProviderThread.id,
              cwd: queuedWorkspaceCwd,
              createdAt: now,
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestratorDispatchError({
                    commandId,
                    commandType: "message.dispatch",
                    cause,
                  }),
              ),
            );
      const providerSessionId =
        (!canResumeAcrossInstances &&
        queuedProviderThread.providerSessionId !== null &&
        !switchPlan?.releaseProviderSessionIds.includes(queuedProviderThread.providerSessionId)
          ? queuedProviderThread.providerSessionId
          : null) ??
        (yield* providerAdapters.get(queuedRun.providerInstanceId).pipe(
          Effect.flatMap((adapter) =>
            providerSessionIdFor({
              adapter,
              providerInstanceId: queuedRun.providerInstanceId,
              threadId,
            }),
          ),
          Effect.mapError(
            (cause) =>
              new OrchestratorDispatchError({
                commandId,
                commandType: "message.dispatch",
                cause,
              }),
          ),
        ));
      const providerThread: OrchestrationV2ProviderThread = {
        ...deliveryProviderThread,
        providerSessionId,
        status: "not_loaded",
        firstRunOrdinal: queuedProviderThread.firstRunOrdinal ?? ordinal,
        lastRunOrdinal: ordinal,
        handoffIds: appendContextHandoffId(
          appendContextHandoffId(
            appendContextHandoffId(queuedProviderThread.handoffIds, handoff?.id ?? null),
            legacyImportRecoveryHandoff?.id ?? null,
          ),
          mergeBackHandoff?.id ?? null,
        ),
        updatedAt: now,
      };
      // Resume can clear the hold before the stopped run ends; its Stop marker still makes the drain explicit.
      const queueDelivery =
        endedRunId === undefined ||
        queuedRun.queueHeld === true ||
        (yield* projectionStore
          .getThreadRecords(threadId, ["turnItems"], {
            turnItemTypes: ["run_interrupt_request"],
            turnItemRunIds: [endedRunId],
          })
          .pipe(
            Effect.map(({ turnItems }) => turnItems.length > 0),
            Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })),
          ))
          ? "explicit-queue"
          : "automatic-queue";
      const startingRun: OrchestrationV2Run = {
        ...queuedRun,
        providerThreadId: queuedProviderThread.id,
        ordinal,
        status: "starting",
        queuePosition: null,
        startedAt: null,
        // Its message can be hours old, so the work it starts counts from now.
        workStartedAt: now,
        // A resumed run keeps the switch record it already owns.
        contextHandoffId:
          activeHandoff?.id ??
          mergeBackHandoff?.id ??
          (ownsSwitchRecord ? queuedRun.contextHandoffId : null),
        ...wakeWorkStartedAt(
          projection,
          {
            createdBy: queuedMessage.createdBy,
            creationSource: queuedMessage.creationSource,
            senderThreadId: queuedMessage.senderThreadId,
            notification: queuedMessage.notification,
            origin: queuedMessage.origin,
            delegatedCompletion: queuedMessage.delegatedCompletion,
            restartContinuationOfRunId: queuedRun.restartContinuationOfRunId,
          },
          queueDelivery,
        ),
      };
      const userTurnItems = batchMessages.map((queuedMessage, index): OrchestrationV2TurnItem => ({
        ...(projection.turnItems.find(
          (
            candidate,
          ): candidate is Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }> =>
            candidate.type === "user_message" &&
            candidate.runId === queuedRun.id &&
            candidate.messageId === queuedMessage.id,
        ) ?? {
          id: idAllocator.derive.userTurnItem({ messageId: queuedMessage.id }),
          threadId,
          runId: queuedRun.id,
          nodeId: rootNodeId,
          providerThreadId: queuedProviderThread.id,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: ordinal * 100 + index,
          status: "completed",
          title: null,
          type: "user_message",
          messageId: queuedMessage.id,
          ...(queuedMessage.delegatedCompletion
            ? { delegatedCompletion: queuedMessage.delegatedCompletion }
            : {}),
          text: queuedMessage.text,
          attachments: queuedMessage.attachments,
          ...(queuedMessage.context ? { context: queuedMessage.context } : {}),
          createdBy: queuedMessage.createdBy,
          creationSource: queuedMessage.creationSource,
          origin: queuedMessage.origin,
          ...(queuedMessage.scheduledTaskId === undefined
            ? {}
            : { scheduledTaskId: queuedMessage.scheduledTaskId }),
          ...(queuedMessage.senderThreadId === undefined
            ? {}
            : { senderThreadId: queuedMessage.senderThreadId }),
          ...(queuedMessage.linkedSender === undefined
            ? {}
            : { linkedSender: queuedMessage.linkedSender }),
          ...(queuedMessage.idleCompaction === undefined
            ? {}
            : { idleCompaction: queuedMessage.idleCompaction }),
        }),
        ...(freshContext ? { freshContext: true } : {}),
        providerThreadId: queuedProviderThread.id,
        inputIntent: "queued_turn",
        status: "completed",
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        ...(startingRun.contextHandoffId === null
          ? modelSwitchSince(projection, queuedRun.modelSelection)
          : {}),
      }));
      const summarizingHandoff =
        activeHandoff !== null &&
        activeHandoff.history?.carry?.mode === "summary" &&
        !isCompactionCommandMessage(queuedMessage) &&
        parseGoalCommand(queuedMessage) === null;
      const handoffTurnItem: OrchestrationV2TurnItem | null =
        activeHandoff === null
          ? null
          : {
              id: idAllocator.derive.runSignalTurnItem({
                runId: queuedRun.id,
                signal: `context-handoff:${activeHandoff.id}`,
              }),
              threadId,
              runId: queuedRun.id,
              nodeId: rootNodeId,
              providerThreadId: queuedProviderThread.id,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: ordinal * 100 - 1,
              status: summarizingHandoff ? "running" : "completed",
              title: handoff === null ? "Imported context" : "Provider handoff",
              startedAt: now,
              completedAt: summarizingHandoff ? null : now,
              updatedAt: now,
              type: "handoff",
              contextHandoffId: activeHandoff.id,
              fromProviderThreadIds: activeHandoff.fromProviderThreadIds,
              toProviderThreadId: activeHandoff.toProviderThreadId,
              fromProviderInstanceIds: Array.from(
                new Set(coveredRuns.map((run) => run.providerInstanceId)),
              ),
              toProviderInstanceId: queuedRun.providerInstanceId,
              fromModelSelections: Array.from(
                new Map(
                  coveredRuns.map((run) => [
                    `${run.modelSelection.instanceId}\0${run.modelSelection.model}`,
                    run.modelSelection,
                  ]),
                ).values(),
              ),
              toModel: queuedRun.modelSelection.model,
              strategy: activeHandoff.strategy,
              summary: activeHandoff.summaryText,
              ...handoffItemCarry(activeHandoff),
            };
      const mergeBackTurnItem: OrchestrationV2TurnItem | null =
        mergeBackHandoff === null || queuedMergeBack === null
          ? null
          : {
              id: idAllocator.derive.runSignalTurnItem({
                runId: queuedRun.id,
                signal: `context-handoff:${mergeBackHandoff.id}`,
              }),
              threadId,
              runId: queuedRun.id,
              nodeId: rootNodeId,
              providerThreadId: queuedProviderThread.id,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: ordinal * 100 - 2,
              status: "completed",
              title: "Merge-back context",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              type: "handoff",
              contextHandoffId: mergeBackHandoff.id,
              fromProviderThreadIds: mergeBackHandoff.fromProviderThreadIds,
              toProviderThreadId: mergeBackHandoff.toProviderThreadId,
              fromProviderInstanceIds: [queuedMergeBack.sourceRun.providerInstanceId],
              toProviderInstanceId: queuedRun.providerInstanceId,
              fromModelSelections: [queuedMergeBack.sourceRun.modelSelection],
              toModel: queuedRun.modelSelection.model,
              strategy: mergeBackHandoff.strategy,
              summary: mergeBackHandoff.summaryText,
            };
      const executionIdentityEvents: ReadonlyArray<Omit<OrchestrationV2DomainEvent, "id">> =
        !canReuseStoredCheckpointScope ||
        storedProviderThread.id !== queuedProviderThread.id ||
        attempt.providerInstanceId !== queuedRun.providerInstanceId
          ? [
              {
                type: "checkpoint-scope.created",
                threadId,
                runId: queuedRun.id,
                nodeId: rootNodeId,
                providerInstanceId: queuedRun.providerInstanceId,
                occurredAt: now,
                payload: { ...checkpointScope, providerThreadId: queuedProviderThread.id },
              },
              {
                type: "node.updated",
                threadId,
                runId: queuedRun.id,
                nodeId: rootNodeId,
                providerInstanceId: queuedRun.providerInstanceId,
                occurredAt: now,
                payload: {
                  ...rootNode,
                  providerThreadId: queuedProviderThread.id,
                  checkpointScopeId: checkpointScope.id,
                },
              },
              {
                type: "run-attempt.updated",
                threadId,
                runId: queuedRun.id,
                nodeId: rootNodeId,
                providerInstanceId: queuedRun.providerInstanceId,
                occurredAt: now,
                payload: {
                  ...attempt,
                  providerInstanceId: queuedRun.providerInstanceId,
                  providerThreadId: queuedProviderThread.id,
                },
              },
            ]
          : [];
      const completionParents = batchMessages.flatMap((message) =>
        message.delegatedCompletion === undefined ? [] : [message.delegatedCompletion.parentRunId],
      );
      const batchTasks =
        completionParents.length === 0
          ? projection.subagents
          : (yield* projectionStore.getThreadRecords(threadId, ["subagents"], {
              subagentRunIds: completionParents,
            })).subagents;
      const mergedEvents: Array<Omit<OrchestrationV2DomainEvent, "id">> = [];
      for (const merged of batch.slice(1)) {
        const node = projection.nodes.find((node) => node.id === merged.rootNodeId);
        const mergedAttempt = projection.attempts.find(
          (attempt) => attempt.id === merged.activeAttemptId,
        );
        const base = {
          threadId,
          runId: merged.id,
          providerInstanceId: merged.providerInstanceId,
          occurredAt: now,
        };
        mergedEvents.push({
          ...base,
          type: "run.updated",
          payload: {
            ...merged,
            status: "cancelled",
            queuePosition: null,
            completedAt: now,
            mergedIntoRunId: queuedRun.id,
          },
        });
        if (node !== undefined)
          mergedEvents.push({
            ...base,
            nodeId: node.id,
            type: "node.updated",
            payload: { ...node, status: "cancelled", completedAt: now },
          });
        if (mergedAttempt !== undefined)
          mergedEvents.push({
            ...base,
            type: "run-attempt.updated",
            payload: { ...mergedAttempt, status: "cancelled", completedAt: now },
          });
      }
      const detachReason = freshContext
        ? FRESH_CONTEXT_DETACH_REASON
        : "Provider or model selection changed.";
      const nextQueuedPendingCarry = resolveNextPendingContextCarry({
        freshContext,
        pendingContextCarry,
        preparingLegacyImport: legacyImportRecoveryHandoff !== null,
        resolvedCarry:
          legacyImportRecoveryHandoff !== null ? queuedLegacyImportCarry : handoff?.history?.carry,
      });
      const queuedPendingCarryChanged = !contextCarriesEqual(
        pendingContextCarry,
        nextQueuedPendingCarry,
      );
      const { pendingContextCarry: _clearedPendingCarry, ...queuedThreadWithoutPendingCarry } =
        projection.thread;
      yield* writeSystemEvents(
        [
          ...(selectionChanged || queuedPendingCarryChanged
            ? [
                {
                  type: !selectionChanged
                    ? ("thread.metadata-updated" as const)
                    : queuedRun.providerInstanceId === projection.thread.providerInstanceId
                      ? ("thread.model-selection-updated" as const)
                      : ("thread.provider-switched" as const),
                  threadId,
                  providerInstanceId: queuedRun.providerInstanceId,
                  occurredAt: now,
                  payload: {
                    ...queuedThreadWithoutPendingCarry,
                    ...(nextQueuedPendingCarry === undefined
                      ? {}
                      : { pendingContextCarry: nextQueuedPendingCarry }),
                    providerInstanceId: queuedRun.providerInstanceId,
                    modelSelection: queuedRun.modelSelection,
                    updatedAt: now,
                  },
                },
              ]
            : []),
          ...(handoff === null || transferId === null || latestHandoffRun === undefined
            ? []
            : [
                {
                  type: "context-transfer.created" as const,
                  threadId,
                  runId: queuedRun.id,
                  providerInstanceId: queuedRun.providerInstanceId,
                  occurredAt: now,
                  payload: {
                    id: transferId,
                    type: "provider_handoff" as const,
                    sourceThreadId: threadId,
                    targetThreadId: threadId,
                    sourcePoint: contextSourcePointForRun(projection, latestHandoffRun),
                    basePoint:
                      needsFullContext || targetLastCompletedRun === undefined
                        ? null
                        : contextSourcePointForRun(projection, targetLastCompletedRun),
                    sourceProviderInstanceId: latestHandoffRun.providerInstanceId,
                    targetProviderInstanceId: queuedRun.providerInstanceId,
                    targetRunId: queuedRun.id,
                    status: "consumed" as const,
                    resolution: {
                      strategy: needsFullContext
                        ? ("portable_context" as const)
                        : ("delta_context" as const),
                      contextHandoffId: handoff.id,
                    },
                    createdBy: queuedMessage.createdBy,
                    error: null,
                    createdAt: now,
                    updatedAt: now,
                    consumedAt: now,
                  },
                },
                {
                  type: "context-handoff.updated" as const,
                  threadId,
                  runId: queuedRun.id,
                  providerInstanceId: queuedRun.providerInstanceId,
                  occurredAt: now,
                  payload: handoff,
                },
              ]),
          ...(legacyImportRecoveryHandoff === null
            ? []
            : [
                {
                  type: "context-handoff.updated" as const,
                  threadId,
                  runId: queuedRun.id,
                  providerInstanceId: queuedRun.providerInstanceId,
                  occurredAt: now,
                  payload: legacyImportRecoveryHandoff,
                },
              ]),
          ...(queuedMergeBackTransfer === undefined
            ? []
            : [
                ...(mergeBackHandoff === null
                  ? []
                  : [
                      {
                        type: "context-handoff.updated" as const,
                        threadId,
                        runId: queuedRun.id,
                        providerInstanceId: queuedRun.providerInstanceId,
                        occurredAt: now,
                        payload: mergeBackHandoff,
                      },
                    ]),
                {
                  type: "context-transfer.updated" as const,
                  threadId,
                  runId: queuedRun.id,
                  providerInstanceId: queuedRun.providerInstanceId,
                  occurredAt: now,
                  payload:
                    mergeBackHandoff === null
                      ? {
                          ...queuedMergeBackTransfer,
                          status: "superseded" as const,
                          error: "Earlier merge-backs already delivered this.",
                          updatedAt: now,
                        }
                      : {
                          ...queuedMergeBackTransfer,
                          targetProviderInstanceId: queuedRun.providerInstanceId,
                          status: "consumed" as const,
                          resolution: {
                            strategy: "fork_delta_context" as const,
                            contextHandoffId: mergeBackHandoff.id,
                          },
                          error: null,
                          updatedAt: now,
                          consumedAt: now,
                        },
                },
                ...(mergeBackTurnItem === null
                  ? []
                  : [
                      {
                        type: "turn-item.updated" as const,
                        threadId,
                        runId: queuedRun.id,
                        nodeId: rootNodeId,
                        providerInstanceId: queuedRun.providerInstanceId,
                        occurredAt: now,
                        payload: mergeBackTurnItem,
                      },
                    ]),
              ]),
          ...(handoffTurnItem === null
            ? []
            : [
                {
                  type: "turn-item.updated" as const,
                  threadId,
                  runId: queuedRun.id,
                  nodeId: rootNodeId,
                  providerInstanceId: queuedRun.providerInstanceId,
                  occurredAt: now,
                  payload: handoffTurnItem,
                },
              ]),
          ...sessionsToDetach.map((session) => ({
            type: "provider-session.detached" as const,
            threadId,
            driver: session.driver,
            providerInstanceId: session.providerInstanceId,
            occurredAt: now,
            payload: {
              providerSessionId: session.id,
              detachedAt: now,
              reason: detachReason,
            },
          })),
          ...executionIdentityEvents,
          {
            type: "provider-thread.updated",
            threadId,
            providerInstanceId: queuedRun.providerInstanceId,
            occurredAt: now,
            payload: providerThread,
          },
          ...batchMessages.flatMap((message, index) => [
            {
              type: "message.updated" as const,
              threadId,
              runId: queuedRun.id,
              nodeId: rootNodeId,
              occurredAt: now,
              payload: { ...message, runId: queuedRun.id, nodeId: rootNodeId, updatedAt: now },
            },
            {
              type: "turn-item.updated" as const,
              threadId,
              runId: queuedRun.id,
              nodeId: rootNodeId,
              providerInstanceId: queuedRun.providerInstanceId,
              occurredAt: now,
              payload: notificationTurnItem(userTurnItems[index]!, message, batchTasks),
            },
          ]),
          ...mergedEvents,
          {
            type: "run.updated",
            threadId,
            runId: queuedRun.id,
            nodeId: rootNodeId,
            providerInstanceId: queuedRun.providerInstanceId,
            occurredAt: now,
            payload: startingRun,
          },
        ],
        [
          ...sessionsToDetach.map((session) => ({
            id: `effect:${commandId}:provider-session.detach:${session.id}`,
            commandId,
            threadId,
            request: {
              type: "provider-session.detach" as const,
              providerSessionId: session.id,
              detail: detachReason,
            },
          })),
          {
            // A restart can return this run to the queue after its previous start effect was cancelled.
            id: `effect:${commandId}:provider-turn.start:${queuedRun.id}:${yield* idAllocator.allocate.event({ threadId, commandId })}`,
            commandId,
            threadId,
            request: { type: "provider-turn.start", runId: queuedRun.id },
          },
        ],
      );
    },
    (effect, threadId, options?) =>
      effect.pipe(
        Effect.catch((cause) => failQueuedRunStart(threadId, cause, options?.queuedRunId)),
      ),
  );

  // Under load a resumed provider can time out before taking the prompt; the restart still owes the turn.
  const retryContinuationStart = Effect.fn("Orchestrator.retryContinuationStart")(function* (
    threadId: ThreadId,
    runId: RunId,
  ) {
    const projection = yield* projectionStore.getThreadRecords(
      threadId,
      ["runs", "providerTurns", "turnItems"],
      { turnItemTypes: ["error"], turnItemRunIds: [runId] },
    );
    const run = projection.runs.find((candidate) => candidate.id === runId);
    if (run === undefined) return;
    const delayMs = continuationStartRetryDelayMs(run, projection);
    if (delayMs === undefined) return;
    const commandId = CommandId.make(`command:restart-continuation-retry:${run.id}`);
    // A start retry is not a crash: carry the crash budget forward unchanged.
    const previous =
      run.restartContinuationOfRunId === undefined
        ? undefined
        : Option.getOrUndefined(
            yield* effectOutbox.get(
              `effect:restart-continuation:${run.restartContinuationOfRunId}`,
            ),
          )?.request;
    const processLossCount =
      previous?.type === "provider-runtime.continue" ? previous.processLossCount : undefined;
    yield* writeSystemEvents(
      [],
      [
        {
          id: `effect:restart-continuation:${run.id}`,
          commandId,
          threadId,
          request: {
            type: "provider-runtime.continue",
            sourceRunId: run.id,
            ...(processLossCount === undefined ? {} : { processLossCount }),
          },
          availableAt: DateTime.add(yield* DateTime.now, { milliseconds: delayMs }),
        },
      ],
    );
  });

  // A hold waits for a person to review what they queued. Nobody reviews messages from agents,
  // the server or scheduled tasks, so a later completed run releases those unless it was stopped.
  const releaseUnattendedHolds = Effect.fn("Orchestrator.releaseUnattendedHolds")(function* (
    threadId: ThreadId,
    completedRunId: RunId,
  ) {
    const held = yield* projectionStore.getHeldQueuedRuns(threadId);
    if (held.length === 0) return;
    const projection = yield* projectionStore.getThreadRecords(
      threadId,
      ["runs", "messages", "turnItems"],
      {
        messageIds: held.map((run) => run.userMessageId),
        turnItemTypes: ["run_interrupt_request"],
        turnItemRunIds: [completedRunId],
      },
    );
    // Only the newest run completing shows the thread moved past the hold; a late or
    // bookkeeping update to an older run, overtaken by a failure or Stop, does not.
    if (
      latestExecutedRun(projection.runs)?.id !== completedRunId ||
      projection.turnItems.length > 0 ||
      worktreeSetupPending(projection)
    )
      return;
    const { messages } = projection;
    const unattended = new Set(
      messages
        .filter((message) => message.createdBy !== "user" || message.scheduledTaskId !== undefined)
        .map((message) => message.id),
    );
    const now = yield* DateTime.now;
    const released = releaseHolds(held.filter((run) => unattended.has(run.userMessageId)));
    if (released.length === 0) return;
    yield* writeSystemEvents(
      released.map((run) => ({
        type: "run.updated" as const,
        threadId,
        runId: run.id,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: run,
      })),
    );
  });

  const resumeQueuedRuns = Effect.gen(function* () {
    const threadIds = yield* projectionStore.getRecoveryThreadIds("queued-runs");
    let resumed = 0;
    for (const threadId of threadIds) {
      const resumedThread = yield* Effect.gen(function* () {
        if (!(yield* projectionStore.canStartQueuedRun(threadId))) return false;
        yield* threadDispatch.withLock(threadId, startNextQueuedRun(threadId));
        return true;
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Failed to resume queued V2 run after recovery", {
            threadId,
            cause,
          }).pipe(Effect.as(false)),
        ),
      );
      if (resumedThread) {
        resumed += 1;
      }
    }
    return resumed;
  }).pipe(
    Effect.mapError(
      (cause) =>
        new OrchestratorDispatchError({
          commandId: CommandId.make("command:system:resume-queued-runs"),
          commandType: "message.dispatch",
          cause,
        }),
    ),
  );

  const dispatchDelegatedTaskCompletionDeliveryResolution = Effect.fn(
    "Orchestrator.dispatchDelegatedTaskCompletionDeliveryResolution",
  )(function* (
    command: Extract<
      OrchestrationV2Command,
      {
        readonly type:
          | "delegated_task.completion-delivery.acknowledge"
          | "delegated_task.completion-delivery.dispose";
      }
    >,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const projection = yield* loadProjectionForCommand(command, ["subagents"], {
      subagentIds: [command.taskId],
    });
    const task = projection.subagents.find(
      (candidate) => candidate.id === command.taskId && candidate.origin === "app_owned",
    );
    if (task === undefined) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Delegated task ${command.taskId} is not an app-owned task of thread ${command.parentThreadId}.`,
      });
    }
    const state =
      command.type === "delegated_task.completion-delivery.acknowledge"
        ? "acknowledged"
        : "disposed";
    const now = yield* DateTime.now;
    const emitEvent = emit(events, command);
    const {
      runs: [parentRun],
    } = yield* loadProjectionForCommand(command, ["runs"], {
      runIds: task.runId === null ? [] : [task.runId],
    });
    // A late wait can arrive after finalization held the result for its still-live spawning run.
    if (isUnobservedAcknowledgement(command)) {
      if (
        !isTerminalDelegatedTaskStatus(task.status) ||
        task.completionDelivery?.state !== "pending"
      )
        return;
      if (parentRun !== undefined && isLiveRun(parentRun)) return;
      const records = yield* loadProjectionForCommand(
        command,
        ["runs", "subagents", "messages", "providerTurns"],
        { messageRoles: ["user"] },
      );
      const plan = yield* planDelegatedCompletionDelivery({
        parentProjection: records,
        parentRun,
        task,
        updatedTask: task,
        now,
      }).pipe(mapDispatchError(command));
      if (plan.task.completionDelivery?.state === "pending") return;
      yield* emitEvent({
        type: "subagent.updated",
        threadId: command.parentThreadId,
        ...(task.runId === null ? {} : { runId: task.runId }),
        nodeId: task.id,
        driver: task.driver,
        providerInstanceId: task.providerInstanceId,
        occurredAt: now,
        payload: plan.task,
      });
      for (const event of delegatedCompletionPlanEvents(
        command.parentThreadId,
        plan,
        projection.thread.providerInstanceId,
        now,
      )) {
        yield* emitEvent(event);
      }
      return plan.parentRun?.id;
    }
    // task_status and weave_thread_read use distinct command IDs, so two
    // valid observations can race after their read preflight. Re-emit the
    // existing task row so the second dispatch is a successful idempotent
    // no-op rather than "already acknowledged/disposed" or empty-events.
    if (
      task.completionDelivery?.state === state ||
      (command.type === "delegated_task.completion-delivery.acknowledge" &&
        task.completionDelivery?.state === "disposed")
    ) {
      yield* emitEvent({
        type: "subagent.updated",
        threadId: command.parentThreadId,
        ...(task.runId === null ? {} : { runId: task.runId }),
        nodeId: task.id,
        driver: task.driver,
        providerInstanceId: task.providerInstanceId,
        occurredAt: now,
        payload: task,
      });
      return;
    }
    const updatedTask: OrchestrationV2Subagent = {
      ...task,
      completionDelivery: {
        state,
        observedByRunId:
          command.type === "delegated_task.completion-delivery.acknowledge"
            ? command.observedByRunId
            : null,
      },
      updatedAt: now,
    };
    yield* emitEvent({
      type: "subagent.updated",
      threadId: command.parentThreadId,
      ...(task.runId === null ? {} : { runId: task.runId }),
      nodeId: task.id,
      driver: task.driver,
      providerInstanceId: task.providerInstanceId,
      occurredAt: now,
      payload: updatedTask,
    });

    const cohort = parentRun?.delegatedCompletion;
    const delivery = cohort?.delivery;
    if (
      parentRun === undefined ||
      cohort === undefined ||
      delivery === null ||
      delivery === undefined
    ) {
      return;
    }
    if (!delivery.taskIds.includes(task.id)) {
      return;
    }

    const { messages } = yield* loadProjectionForCommand(command, ["messages"], {
      messageRoles: ["user"],
      messageIds: [delivery.messageId],
    });
    const deliveryRunId = completionDeliveryMessage({ messages }, delivery)?.runId ?? null;
    const { runs } = yield* loadProjectionForCommand(command, ["runs"], {
      runIds: deliveryRunId === null ? [] : [deliveryRunId],
    });
    const deliveryProjection = { messages, runs };
    const remainingTaskIds = delivery.taskIds.filter((taskId) => taskId !== task.id);
    const deliveryRun = completionDeliveryRun(deliveryProjection, delivery);
    const clearDelivery =
      remainingTaskIds.length === 0 &&
      (deliveryRun === undefined || deliveryRun.status === "queued");
    const updatedCohort: OrchestrationV2DelegatedCompletionCohort = {
      ...cohort,
      delivery: clearDelivery
        ? null
        : {
            ...delivery,
            taskIds: remainingTaskIds,
          },
    };
    yield* emitEvent({
      type: "run.updated",
      threadId: command.parentThreadId,
      runId: parentRun.id,
      ...(parentRun.rootNodeId === null ? {} : { nodeId: parentRun.rootNodeId }),
      providerInstanceId: parentRun.providerInstanceId,
      occurredAt: now,
      payload: {
        ...parentRun,
        delegatedCompletion: updatedCohort,
      },
    });

    if (deliveryRun?.status === "queued") {
      if (remainingTaskIds.length === 0) {
        const rootNodeFilter = {
          nodeIds: deliveryRun.rootNodeId === null ? [] : [deliveryRun.rootNodeId],
        };
        yield* emitQueuedRunCancellation({
          command,
          events,
          // Attempts have no id filter; a wake that never started has no attempt to cancel.
          projection:
            deliveryRun.activeAttemptId === null
              ? {
                  attempts: [],
                  ...(yield* loadProjectionForCommand(command, ["nodes"], rootNodeFilter)),
                }
              : yield* loadProjectionForCommand(command, ["nodes", "attempts"], rootNodeFilter),
          run: deliveryRun,
          now,
        });
        return parentRun.id;
      }
      const message = completionDeliveryMessage(deliveryProjection, delivery);
      if (message !== undefined) {
        const { subagents: remainingTasks } = yield* loadProjectionForCommand(
          command,
          ["subagents"],
          { subagentIds: remainingTaskIds },
        );
        yield* emitEvent({
          type: "message.updated",
          threadId: command.parentThreadId,
          runId: deliveryRun.id,
          ...(deliveryRun.rootNodeId === null ? {} : { nodeId: deliveryRun.rootNodeId }),
          providerInstanceId: deliveryRun.providerInstanceId,
          occurredAt: now,
          payload: {
            ...message,
            text: delegatedCompletionWakeDetail(remainingTaskIds, remainingTasks),
            delegatedCompletion: {
              parentRunId: parentRun.id,
              generation: delivery.generation,
              taskIds: remainingTaskIds,
            },
            updatedAt: now,
          },
        });
      }
    }
    return parentRun.id;
  });

  const disposeDelegatedCompletionCohort = Effect.fn(
    "Orchestrator.disposeDelegatedCompletionCohort",
  )(function* (input: {
    readonly command: OrchestrationV2ServerCommand;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly projection: Pick<
      OrchestrationV2ThreadProjection,
      "runs" | "subagents" | "messages" | "nodes" | "attempts" | "turnItems"
    >;
    readonly parentRunId: RunId;
    readonly disposition: "stopped" | "disposed";
    readonly now: DateTime.Utc;
    readonly cancelQueuedDelivery?: boolean;
    // An interrupted or cancelled wake ends only the results it carried. The cohort stays
    // open, and its delivery stays the wake's, so the wake's terminal reserves any sibling's result.
    readonly interruptedWakeTaskIds?: ReadonlyArray<NodeId>;
  }) {
    const parentRun = input.projection.runs.find((candidate) => candidate.id === input.parentRunId);
    if (parentRun === undefined) {
      return;
    }
    const cohort = parentRun.delegatedCompletion;
    const tasks = input.projection.subagents.filter(
      (candidate) => candidate.origin === "app_owned" && candidate.runId === input.parentRunId,
    );
    if (cohort === undefined && tasks.length === 0) {
      return;
    }
    const emitEvent = emit(input.events, input.command);
    const wakeTaskIds = input.interruptedWakeTaskIds;
    const keptTaskIds = new Set(
      wakeTaskIds !== undefined && cohort?.disposition === "open"
        ? tasks
            .filter(
              (task) =>
                !wakeTaskIds.includes(task.id) &&
                task.completionDelivery?.state !== "acknowledged" &&
                task.completionDelivery?.state !== "delivered" &&
                task.completionDelivery?.state !== "disposed",
            )
            .map((task) => task.id)
        : [],
    );
    // Stop and Cancel end the work, not the results it already had: a report nobody read stays
    // open without a wake, and the lead's next turn names it. Settling the thread drops it.
    const keepsReports = input.disposition === "stopped" || wakeTaskIds !== undefined;
    const delivery = cohort?.delivery ?? null;
    const deliveryRun = completionDeliveryRun(input.projection, delivery);
    // The end of a run that already carries the reports decides whether its agent read them.
    const runDecides =
      keepsReports &&
      delivery !== null &&
      deliveryRun !== undefined &&
      deliveryRun.status !== "queued" &&
      deliveryRun.status !== "cancelled" &&
      !steeredInto(deliveryRun, input.projection.turnItems, delivery.messageId);
    const nextCohort =
      keptTaskIds.size > 0
        ? cohort!
        : ({
            disposition: cohort?.disposition === "disposed" ? "disposed" : input.disposition,
            nextGeneration: cohort?.nextGeneration ?? 1,
            delivery: runDecides ? delivery : null,
          } as const);
    yield* emitEvent({
      type: "run.updated",
      threadId: parentRun.threadId,
      runId: parentRun.id,
      ...(parentRun.rootNodeId === null ? {} : { nodeId: parentRun.rootNodeId }),
      providerInstanceId: parentRun.providerInstanceId,
      occurredAt: input.now,
      payload: {
        ...parentRun,
        delegatedCompletion: nextCohort,
      },
    });
    for (const task of tasks) {
      if (
        keptTaskIds.has(task.id) ||
        task.completionDelivery?.state === "acknowledged" ||
        task.completionDelivery?.state === "delivered" ||
        task.completionDelivery?.state === "disposed" ||
        (runDecides && delivery.taskIds.includes(task.id))
      ) {
        continue;
      }
      const unread =
        keepsReports &&
        task.completionDelivery !== undefined &&
        isTerminalDelegatedTaskStatus(task.status);
      yield* emitEvent({
        type: "subagent.updated",
        threadId: parentRun.threadId,
        ...(task.runId === null ? {} : { runId: task.runId }),
        nodeId: task.id,
        driver: task.driver,
        providerInstanceId: task.providerInstanceId,
        occurredAt: input.now,
        payload: {
          ...task,
          completionDelivery: unread
            ? { state: "pending", observedByRunId: null, startFailed: true }
            : { state: "disposed", observedByRunId: null },
          updatedAt: input.now,
        },
      });
    }
    if (
      keptTaskIds.size === 0 &&
      input.cancelQueuedDelivery !== false &&
      deliveryRun?.status === "queued"
    ) {
      yield* emitQueuedRunCancellation({
        command: input.command,
        events: input.events,
        projection: input.projection,
        run: deliveryRun,
        now: input.now,
      });
    }
  });

  const disposeAllDelegatedCompletionCohorts = (input: {
    readonly command: OrchestrationV2Command;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly projection: Pick<
      OrchestrationV2ThreadProjection,
      "runs" | "subagents" | "messages" | "nodes" | "attempts" | "turnItems"
    >;
    readonly now: DateTime.Utc;
    readonly cancelQueuedDelivery?: boolean;
  }) =>
    Effect.forEach(
      Array.from(
        new Set([
          ...input.projection.runs
            .filter((run) => run.delegatedCompletion !== undefined)
            .map((run) => run.id),
          ...input.projection.subagents
            .filter((task) => task.origin === "app_owned" && task.runId !== null)
            .map((task) => task.runId!),
        ]),
      ),
      (parentRunId) =>
        disposeDelegatedCompletionCohort({
          ...input,
          parentRunId,
          disposition: "disposed",
        }),
      { concurrency: 1, discard: true },
    );

  const dispatchThreadCreate = Effect.fn("orchestrationV2.dispatch.threadCreate")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "thread.create" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.command_id": command.commandId,
      "orchestration_v2.command_type": command.type,
      "orchestration_v2.thread_id": command.threadId,
      "orchestration_v2.driver": command.modelSelection.instanceId,
    });

    // Tombstones reserve their ids too; recreating one would overwrite its history.
    const existing = yield* projectionStore.getThread(command.threadId).pipe(
      Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.succeed(null) }),
      Effect.mapError(
        (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
      ),
    );
    if (existing !== null) {
      return yield* new OrchestratorThreadAlreadyExistsError({
        commandId: command.commandId,
        threadId: command.threadId,
      });
    }

    const now = yield* DateTime.now;
    const emitEvent = emit(events, command);
    const thread: OrchestrationV2AppThread = {
      createdBy: command.createdBy,
      creationSource: command.creationSource,
      id: command.threadId,
      projectId: command.projectId,
      title: command.title,
      providerInstanceId: command.modelSelection.instanceId,
      modelSelection: command.modelSelection,
      runtimeMode: command.runtimeMode,
      interactionMode: command.interactionMode,
      branch: command.branch,
      worktreePath: command.worktreePath,
      ...(command.developmentEnvironment === undefined
        ? {}
        : { developmentEnvironment: { ...command.developmentEnvironment, selectedAt: now } }),
      activeProviderThreadId: null,
      ...(command.toolOverrides === undefined ? {} : { toolOverrides: command.toolOverrides }),
      pullRequests: [],
      ...(command.homeProfileId === undefined ? {} : { homeProfileId: command.homeProfileId }),
      ...(command.looksOnly === undefined ? {} : { looksOnly: command.looksOnly }),
      ...(command.linkOrigin === undefined ? {} : { linkOrigin: command.linkOrigin }),
      // Only stamped work names a remote parent, so a client cannot claim one.
      ...(command.linkOrigin === undefined || command.delegatedFrom === undefined
        ? {}
        : {
            delegatedFrom: command.delegatedFrom,
            ...(command.delegatedFrom.role === undefined
              ? {}
              : { delegateRole: command.delegatedFrom.role }),
          }),
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: command.threadId,
        ...(command.commentAnswerer === true ? { commentAnswerer: true } : {}),
        ...(command.goalLook === undefined ? {} : { goalLook: command.goalLook }),
      },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      snoozedUntil: null,
      snoozedAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    };

    yield* emitEvent({
      type: "thread.created",
      threadId: command.threadId,
      providerInstanceId: command.modelSelection.instanceId,
      occurredAt: now,
      payload: thread,
    });
    if (command.importedNativeThread !== undefined) {
      yield* emitEvent({
        type: "provider-thread.updated",
        threadId: command.threadId,
        driver: command.importedNativeThread.ref.driver,
        providerInstanceId: command.modelSelection.instanceId,
        occurredAt: now,
        payload: {
          id: idAllocator.derive.providerThread({
            driver: command.importedNativeThread.ref.driver,
            providerInstanceId: command.modelSelection.instanceId,
            nativeThreadId: command.importedNativeThread.ref.nativeId,
          }),
          driver: command.importedNativeThread.ref.driver,
          providerInstanceId: command.modelSelection.instanceId,
          providerSessionId: null,
          appThreadId: command.threadId,
          ownerNodeId: null,
          nativeThreadRef: command.importedNativeThread.ref,
          nativeConversationHeadRef: null,
          status: "not_loaded",
          firstRunOrdinal: null,
          lastRunOrdinal: null,
          handoffIds: [],
          forkedFrom: null,
          contextUsage: null,
          nativeMetadata: command.importedNativeThread.metadata ?? null,
          createdAt: now,
          updatedAt: now,
        },
      });
    }
  });

  const dispatchThreadVisit = Effect.fn("orchestrationV2.dispatch.threadVisit")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "thread.visit" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const thread = yield* projectionStore
      .getThread(command.threadId)
      .pipe(
        Effect.mapError(
          (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
        ),
      );
    if (thread.deletedAt !== null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} is deleted.`,
      });
    }
    const visitedAt = DateTime.make(command.visitedAt);
    if (Option.isNone(visitedAt)) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} visit time ${command.visitedAt} is not a valid timestamp.`,
      });
    }
    const movesForward =
      thread.lastVisitedAt === null ||
      DateTime.toEpochMillis(visitedAt.value) > DateTime.toEpochMillis(thread.lastVisitedAt);
    const occurredAt = yield* DateTime.now;
    // Opens are timed by the server clock so devices with skewed clocks agree.
    const opens = command.opened
      ? recordThreadOpen(
          thread.opens ?? null,
          DateTime.toEpochMillis(occurredAt),
          command.searchQuery,
        )
      : null;
    if (!movesForward && opens === null) return;
    // Viewing a thread changes read state only. Loading its transcript, bumping
    // updatedAt, or copying the thread into the event makes a read receipt scale with it.
    yield* emit(
      events,
      command,
    )({
      type: "thread.visit-recorded",
      threadId: command.threadId,
      providerInstanceId: thread.providerInstanceId,
      occurredAt,
      payload: {
        lastVisitedAt: movesForward ? visitedAt.value : thread.lastVisitedAt,
        ...(opens ? { opens } : {}),
      },
    });
  });

  // Recheck under the lock after reading the host. Record the watch first so wake events carry it.
  const dispatchPullRequestWatchSync = Effect.fn("orchestrationV2.dispatch.pullRequestWatchSync")(
    function* (
      command: Extract<
        OrchestrationV2ServerCommand,
        { readonly type: "thread.pull-request-watch.sync" }
      >,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
      effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
    ) {
      const thread = yield* projectionStore
        .getThread(command.threadId)
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
          ),
        );
      const { others = [], wake, ...primary } = command;
      const entries = [
        { ...primary, includesRemarks: wake?.includesRemarks },
        ...others.map((other) => ({
          type: primary.type,
          commandId: primary.commandId,
          threadId: primary.threadId,
          ...other,
        })),
      ].map((entry) => {
        const key = normalizeThreadPullRequestKey(entry);
        const link = threadPullRequestsOf(thread).find(
          (candidate) =>
            candidate.source !== "stack-dismissed" && threadPullRequestKeysEqual(candidate, key),
        );
        return { entry, key, link };
      });
      const inactive =
        thread.archivedAt !== null ||
        thread.settledOverride === "settled" ||
        thread.settledAt !== null ||
        isProviderNativeSubagentThread(thread);
      // An idle thread dispatches immediately, bypassing queued-wake validation.
      const outdated = entries.map(
        ({ entry, link }) =>
          wake?.notification.source.kind === "monitor" &&
          entry.watch !== null &&
          pullRequestSnapshotEndsWatch(link?.snapshot ?? null, entry.startedAt),
      );
      if (
        entries.some(({ entry, link }) => link?.watch?.startedAt !== entry.startedAt) ||
        (wake && inactive) ||
        // One wake cannot drop the news of just some of its pull requests; the sender splits it.
        (entries.length > 1 && outdated.some(Boolean))
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "The pull request watch ended or its thread settled while it was read.",
        });
      }
      for (const { entry } of entries) {
        const { includesRemarks: _, ...mutation } = entry;
        yield* dispatchThreadMutation(mutation, events, effects);
      }
      if (wake === undefined || outdated[0]) return;
      const { sections, ...wakeMessage } = wake;
      const stamps = entries.map(({ entry, key }, index) => ({
        ...key,
        watchStartedAt: entry.startedAt,
        headSha: entry.includesRemarks === true ? null : (entry.watch?.headSha ?? null),
        ...(entry.watch === null ? { watchEnded: true } : {}),
        ...(entries.length > 1 && sections?.[index] !== undefined
          ? { section: sections[index] }
          : {}),
      }));
      yield* dispatchMessage(
        {
          type: "message.dispatch",
          origin: { kind: "system", event: "pull request update" },
          commandId: command.commandId,
          threadId: command.threadId,
          messageId: wakeMessage.messageId,
          text: wakeMessage.text,
          notification: {
            ...wakeMessage.notification,
            source:
              wake.notification.source.kind === "monitor"
                ? {
                    kind: "monitor",
                    pullRequest: stamps[0]!,
                    ...(stamps.length > 1 ? { otherPullRequests: stamps.slice(1) } : {}),
                  }
                : wake.notification.source,
          },
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "server",
        },
        events,
        effects,
      );
    },
  );

  const dispatchWaitingSync = Effect.fn("orchestrationV2.dispatch.waitingSync")(function* (
    command: Extract<OrchestrationV2ServerCommand, { readonly type: "thread.waiting.sync" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const thread = yield* projectionStore
      .getThread(command.threadId)
      .pipe(
        Effect.mapError(
          (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
        ),
      );
    const { waiting, waitingCounts, waitingAnswers } = waitingMirror(
      command.items,
      command.answers,
    );
    if (
      thread.deletedAt !== null ||
      (thread.trackedAnswersRevision === command.answersRevision &&
        sameWaitingFlags(thread.waitingFlags ?? [], command.flags ?? []) &&
        (thread.waiting === undefined
          ? waiting.length === 0 && waitingAnswers === undefined
          : sameWaitingItems(thread.waiting, waiting) &&
            sameWaitingCounts(thread.waitingCounts, waitingCounts) &&
            sameWaitingAnswers(thread.waitingAnswers ?? [], waitingAnswers ?? [])))
    )
      return;
    yield* emit(
      events,
      command,
    )({
      // Older clients reject unknown event types; this one replaces the thread without
      // counting as activity, which suits a waiting count.
      type: "thread.tags-updated",
      threadId: command.threadId,
      providerInstanceId: thread.providerInstanceId,
      occurredAt: yield* DateTime.now,
      payload: {
        ...thread,
        waiting: [...waiting],
        waitingCounts,
        ...(waitingAnswers !== undefined || thread.waitingAnswers !== undefined
          ? { waitingAnswers: waitingAnswers ?? [] }
          : {}),
        ...(command.answersRevision === undefined
          ? {}
          : { trackedAnswersRevision: command.answersRevision }),
        ...(command.flags !== undefined || thread.waitingFlags !== undefined
          ? { waitingFlags: command.flags ?? [] }
          : {}),
      },
    });
  });

  const dispatchProposalCountSync = Effect.fn("orchestrationV2.dispatch.proposalCountSync")(
    function* (
      command: Extract<
        OrchestrationV2ServerCommand,
        { readonly type: "thread.record-drafts.sync" | "thread.pending-decisions.sync" }
      >,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    ) {
      const field =
        command.type === "thread.record-drafts.sync" ? "recordDraftCount" : "pendingDecisionCount";
      const thread = yield* projectionStore
        .getThread(command.threadId)
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
          ),
        );
      if (thread.deletedAt !== null || (thread[field] ?? 0) === command.count) return;
      yield* emit(
        events,
        command,
      )({
        // Like the waiting mirror, this replaces the thread without counting as activity.
        type: "thread.tags-updated",
        threadId: command.threadId,
        providerInstanceId: thread.providerInstanceId,
        occurredAt: yield* DateTime.now,
        payload: { ...thread, [field]: command.count },
      });
    },
  );

  const dispatchThreadMutation = Effect.fn("orchestrationV2.dispatch.threadMutation")(function* (
    command: Extract<
      OrchestrationV2ServerCommand,
      {
        readonly type:
          | "thread.archive"
          | "thread.unarchive"
          | "thread.settle"
          | "thread.unsettle"
          | "thread.snooze"
          | "thread.unsnooze"
          | "thread.auto-settle.set"
          | "thread.pin"
          | "thread.unpin"
          | "thread.pin.reorder"
          | "thread.tag.set"
          | "thread.sidebar-group.set"
          | "thread.active.reorder"
          | "thread.mark-unread"
          | "thread.metadata.update"
          | "thread.workspace.select"
          | "thread.pull-request.link"
          | "thread.pull-request.unlink"
          | "thread.pull-request-link.sync"
          | "thread.pull-request.watch"
          | "thread.pull-request-watch.sync"
          | "thread.pull-request-watch.checks-reopen"
          | "thread.pull-request.sync"
          | "thread.title.regeneration.complete"
          | "thread.runtime-mode.set"
          | "thread.interaction-mode.set"
          | "thread.model-selection.set"
          | "provider.switch";
      }
    >,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
    cascadeDelegateSettlement = true,
    /** Set for a side chat or helper that goes along. It did nothing itself, so its time stays. */
    alongWith?: ThreadId,
  ) {
    const thread = yield* projectionStore.getThread(command.threadId).pipe(
      Effect.mapError(
        (cause) =>
          new OrchestratorProjectionError({
            threadId: command.threadId,
            cause,
          }),
      ),
    );
    if (command.type === "thread.metadata.update" && command.compactionOverride !== undefined) {
      const { instanceId, value, expectedGeneration, expectedRevision } =
        command.compactionOverride;
      const settings = yield* serverSettings.getSettings.pipe(mapDispatchError(command));
      const generation = compactionConnectionGeneration(settings, instanceId);
      const overrides = thread.compactionOverrides;
      const saved =
        overrides !== undefined && Object.hasOwn(overrides, instanceId)
          ? compactionOverrideAtGeneration(overrides[instanceId], generation)
          : undefined;
      if (
        (expectedGeneration ?? null) !== generation ||
        (expectedRevision ?? null) !== (saved?.revision ?? null)
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Compaction settings changed. Review the current setting before saving.",
        });
      }
      if (value !== null) {
        const adapter = yield* providerAdapters.get(instanceId).pipe(mapDispatchError(command));
        if (adapter.driver !== value.driver) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "This compaction override does not match the provider connection.",
          });
        }
      }
    }
    if (
      command.type === "thread.tag.set" &&
      command.byAgent !== undefined &&
      !command.tagged &&
      thread.tags?.includes(command.tag) === true &&
      thread.agentTags?.some(({ tag }) => tag === command.tag) !== true
    ) {
      return yield* new OrchestratorCommandRejectedError({
        commandId: command.commandId,
        commandType: command.type,
        detail: `The user set the label "${command.tag}", so only the user removes it.`,
      });
    }
    const projectChanged =
      command.type === "thread.workspace.select" &&
      command.projectId !== undefined &&
      command.projectId !== thread.projectId;
    // Server preparation and an agent's handoff may move a running thread; clients may not.
    const serverWorkspaceChange =
      (command.type === "thread.metadata.update" || command.type === "thread.workspace.select") &&
      command.workspaceChange !== undefined;
    const clientWorkspaceChange =
      command.type === "thread.metadata.update" &&
      !serverWorkspaceChange &&
      command.worktreePath !== undefined &&
      command.worktreePath !== thread.worktreePath;
    // An empty-thread claim has no work to protect and keeps its own refusal below.
    if (
      command.type === "thread.workspace.select" ||
      (clientWorkspaceChange && command.expectedEmpty !== true)
    ) {
      const rejectSelection = (
        reason: OrchestratorWorkspaceSelectionRejectedError["reason"],
      ): OrchestratorWorkspaceSelectionRejectedError =>
        new OrchestratorWorkspaceSelectionRejectedError({
          commandId: command.commandId,
          threadId: command.threadId,
          reason,
          ...(alongWith === undefined ? {} : { alongWith }),
        });
      if (thread.deletedAt !== null) return yield* rejectSelection("deleted");
      if (
        command.type === "thread.workspace.select" &&
        ((command.expected.projectId !== undefined &&
          command.expected.projectId !== thread.projectId) ||
          command.expected.worktreePath !== thread.worktreePath ||
          command.expected.xwingEnvironmentId !==
            (thread.developmentEnvironment?.xwingEnvironmentId ?? null))
      ) {
        return yield* rejectSelection("workspace-changed");
      }
      if (command.type === "thread.workspace.select" && command.projectId !== undefined) {
        const project = yield* projects.get(command.projectId).pipe(mapDispatchError(command));
        if (
          Option.isNone(project) ||
          project.value.deletedAt !== null ||
          project.value.archivedAt != null
        ) {
          return yield* rejectSelection("project-missing");
        }
      }
      const records = yield* projectionStore
        .getThreadRecords(
          command.threadId,
          ["runs", "runtimeRequests", "providerSessions", "providerThreads"],
          { turnItemTypes: [] },
        )
        .pipe(mapDispatchError(command));
      // Restores run in the checkpoint's checkout after the command commits.
      if (
        !serverWorkspaceChange &&
        (threadHasUnfinishedWork(records) || (yield* checkpointRollbackPending(command, thread)))
      ) {
        return yield* rejectSelection("work-in-progress");
      }
      // Moving detaches every session, which would end background agents and commands.
      if (
        !serverWorkspaceChange &&
        (projectChanged || command.worktreePath !== thread.worktreePath)
      ) {
        for (const session of records.providerSessions) {
          if (session.status === "stopped" || session.status === "error") continue;
          if (yield* sessionHasBackgroundWork(session, records.providerThreads)) {
            return yield* rejectSelection("work-in-progress");
          }
        }
      }
      if (
        command.type === "thread.workspace.select" &&
        !projectChanged &&
        command.worktreePath === thread.worktreePath &&
        command.branch === thread.branch &&
        sameDevelopmentEnvironmentCheckout(
          command.developmentEnvironment,
          thread.developmentEnvironment ?? null,
        )
      ) {
        return;
      }
    }
    if (thread.deletedAt !== null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} is deleted.`,
      });
    }
    if (
      command.type === "thread.pull-request.watch" &&
      command.watching &&
      isProviderNativeSubagentThread(thread)
    ) {
      return yield* new OrchestratorSubagentThreadReadOnlyError({
        commandId: command.commandId,
        threadId: command.threadId,
      });
    }
    if (
      command.type === "thread.pull-request.watch" &&
      command.watching &&
      (thread.settledOverride === "settled" ||
        thread.settledAt !== null ||
        thread.archivedAt !== null)
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} is settled or archived and cannot watch pull requests.`,
      });
    }
    // Child tasks report to their parent, which owns PR monitoring; child watches would cause unrelated wakes.
    if (
      command.type === "thread.pull-request.watch" &&
      command.watching &&
      thread.lineage.relationshipToParent === "subagent"
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} is a subagent; its parent thread watches pull requests.`,
      });
    }
    // Agent watches use the latest executed run to catch calls racing Stop; users can still watch.
    if (
      command.type === "thread.pull-request.watch" &&
      command.watching &&
      command.link?.source === "agent"
    ) {
      const { runs } = yield* projectionStore
        .getThreadRecords(command.threadId, ["runs"])
        .pipe(mapDispatchError(command));
      const latest = latestExecutedRun(runs);
      if (latest !== null && (yield* stopReachedRun(command, command.threadId, latest.id))) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Thread ${command.threadId} was stopped.`,
        });
      }
    }
    if (
      command.type === "thread.metadata.update" &&
      command.expectedWorktreePath !== undefined &&
      command.expectedWorktreePath !== thread.worktreePath
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} worktree changed before the metadata update could be applied.`,
      });
    }
    if (
      command.type === "thread.metadata.update" &&
      command.expectedBranch !== undefined &&
      command.expectedBranch !== thread.branch
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} branch changed before the metadata update could be applied.`,
      });
    }
    if (command.type === "thread.metadata.update" && command.expectedEmpty === true) {
      const records = yield* projectionStore
        .getThreadRecords(command.threadId, ["runs"])
        .pipe(mapDispatchError(command));
      const messageCount = yield* projectionStore
        .getMessageCount(command.threadId)
        .pipe(mapDispatchError(command));
      if (messageCount > 0 || records.runs.length > 0)
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Thread ${command.threadId} is no longer empty.`,
        });
    }
    if (command.type === "thread.archive" && command.handoff !== undefined) {
      const sequence = yield* eventSink
        .latestSequence({ threadId: command.threadId })
        .pipe(mapDispatchError(command));
      if (sequence !== command.handoff.snapshotSequence) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "The source thread changed during the handoff.",
        });
      }
    }
    if (command.type === "thread.archive" && thread.archivedAt !== null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} is already archived.`,
      });
    }
    if (command.type === "thread.archive") {
      const records = yield* projectionStore
        .getThreadRecords(command.threadId, ["subagents"])
        .pipe(mapDispatchError(command));
      if (
        records.subagents.some(
          (task) =>
            task.origin === "app_owned" &&
            task.childThreadId !== null &&
            isOrchestrationV2WorkActive(task.status),
        )
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Thread ${command.threadId} has running delegated tasks. Wait for them or cancel them before archiving.`,
        });
      }
    }
    if (command.type === "thread.unarchive" && thread.archivedAt === null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} is not archived.`,
      });
    }
    if (
      (command.type === "thread.settle" ||
        command.type === "thread.unsettle" ||
        command.type === "thread.snooze" ||
        command.type === "thread.unsnooze" ||
        command.type === "thread.auto-settle.set" ||
        command.type === "thread.pin" ||
        command.type === "thread.unpin" ||
        command.type === "thread.pin.reorder" ||
        command.type === "thread.active.reorder" ||
        command.type === "thread.pull-request.sync") &&
      thread.archivedAt !== null
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} is archived.`,
      });
    }
    // Reject reorder after unpin so a raced request cannot restore a cleared pin.
    if (command.type === "thread.pin.reorder" && thread.pinnedAt == null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} is not pinned and cannot be reordered.`,
      });
    }
    if (
      command.type === "thread.active.reorder" &&
      (thread.pinnedAt != null || thread.settledOverride === "settled")
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} is not active and cannot be reordered.`,
      });
    }
    if (command.type === "thread.pull-request.sync") {
      const project = yield* projects.get(command.projectId).pipe(mapDispatchError(command));
      const currentSequence = yield* eventSink.latestSequence({ threadId: command.threadId }).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorProjectionError({
              threadId: command.threadId,
              cause,
            }),
        ),
      );
      if (
        Option.isNone(project) ||
        project.value.deletedAt !== null ||
        project.value.workspaceRoot !== command.expected.workspaceRoot ||
        // A replacement rewrites pullRequests, which the expected fields do not capture.
        (command.linkedPullRequest !== undefined && currentSequence > command.snapshotSequence) ||
        thread.projectId !== command.projectId ||
        thread.branch !== command.expected.branch ||
        thread.worktreePath !== command.expected.worktreePath ||
        !threadPullRequestLinksEqual(
          thread.linkedPullRequest ?? null,
          command.expected.linkedPullRequest,
        ) ||
        !threadPullRequestLinksEqual(
          thread.branchPullRequest ?? null,
          command.expected.branchPullRequest,
        )
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Thread ${command.threadId} changed before pull request discovery.`,
        });
      }
    }
    if (command.type === "thread.settle") {
      const projection = yield* loadProjectionForCommand(command, ["runs", "runtimeRequests"]);
      if (
        command.expectedLatestRunId !== undefined &&
        projection.runs.reduce<OrchestrationV2Run | undefined>(
          (latest, run) => (latest === undefined || run.ordinal > latest.ordinal ? run : latest),
          undefined,
        )?.id !== command.expectedLatestRunId
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "The thread received another run before settlement.",
        });
      }
      const queuedMessages = yield* projectionStore
        .getMessagesById(
          command.threadId,
          projection.runs.filter((run) => run.status === "queued").map((run) => run.userMessageId),
        )
        .pipe(mapDispatchError(command));
      const automaticMessageIds = new Set(
        [...queuedMessages.values()]
          .filter(
            (message) =>
              message.role === "user" &&
              (message.createdBy !== "user" ||
                message.scheduledTaskId !== undefined ||
                message.notification !== undefined ||
                message.delegatedCompletion !== undefined),
          )
          .map((message) => message.id),
      );
      const automaticQueuedRuns = projection.runs.filter(
        (run) => run.status === "queued" && automaticMessageIds.has(run.userMessageId),
      );
      const runningRunExists = projection.runs.some(isActiveRun);
      const queuedMessageExists = projection.runs.some(
        (run) => run.status === "queued" && !automaticQueuedRuns.includes(run),
      );
      const pendingRequests = projection.runtimeRequests.filter(
        (request) => request.status === "pending",
      );
      const blockingRequestExists = pendingRequests.some(
        (request) => request.kind !== "user_input" || request.responseCapability.type !== "message",
      );
      const blocker = blockingRequestExists
        ? "is waiting on an approval or question. Answer it before settling."
        : runningRunExists
          ? "is still running. Stop it before settling."
          : queuedMessageExists
            ? "has a message waiting to be sent. Send it or remove it before settling."
            : null;
      if (blocker !== null) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `This thread ${blocker}`,
        });
      }

      for (const request of pendingRequests) {
        yield* dispatchRuntimeRequestRespond(
          {
            type: "runtime-request.respond",
            commandId: command.commandId,
            threadId: command.threadId,
            requestId: request.id,
            decision: "cancel",
          },
          events,
          effects,
          true,
        );
      }
      for (const run of automaticQueuedRuns) {
        yield* dispatchQueuedRunCancel(
          {
            type: "queued-run.cancel",
            commandId: command.commandId,
            threadId: command.threadId,
            runId: run.id,
          },
          events,
          "cohort",
        );
      }
    }

    const changesPlanMode =
      command.type === "thread.interaction-mode.set" &&
      command.interactionMode !== thread.interactionMode;
    const needsProviderState =
      command.type === "thread.runtime-mode.set" ||
      changesPlanMode ||
      command.type === "thread.model-selection.set" ||
      command.type === "provider.switch" ||
      command.type === "thread.archive" ||
      command.type === "thread.settle" ||
      (command.type === "thread.metadata.update" &&
        command.worktreePath !== undefined &&
        command.worktreePath !== thread.worktreePath) ||
      (command.type === "thread.workspace.select" &&
        (projectChanged || command.worktreePath !== thread.worktreePath));
    const providerContext = needsProviderState
      ? yield* projectionStore
          .getThreadProviderContext(
            command.threadId,
            command.type === "thread.model-selection.set" || command.type === "provider.switch"
              ? command.modelSelection.instanceId
              : undefined,
          )
          .pipe(mapDispatchError(command))
      : null;
    const providerSwitchPlan =
      command.type === "thread.model-selection.set" || command.type === "provider.switch"
        ? yield* Effect.gen(function* () {
            yield* providerAdapters.get(command.modelSelection.instanceId).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestratorProviderAdapterError({
                    commandId: command.commandId,
                    providerInstanceId: command.modelSelection.instanceId,
                    cause,
                  }),
              ),
            );
            const plan = yield* providerSwitchService
              .plan({
                projection: providerContext!,
                targetModelSelection: command.modelSelection,
              })
              .pipe(mapDispatchError(command));
            if (plan.instanceChanged || plan.releaseProviderSessionIds.length > 0) {
              const projection = yield* loadProjectionForCommand(command, ["runs"], {
                turnItemTypes: [],
              });
              if (projection.runs.some(isActiveRun)) {
                return yield* new OrchestratorProviderSelectionBusyError({
                  commandId: command.commandId,
                  threadId: command.threadId,
                });
              }
            }
            return plan;
          })
        : null;

    // Archive and settle stop idle background work; serialized commands prevent starts racing detach.
    // Settlement rejects active or blocked runs.
    const detachSessionIds = new Set(
      command.type === "thread.archive" || command.type === "thread.settle"
        ? (providerContext?.providerSessions ?? []).map((session) => session.id)
        : (command.type === "thread.metadata.update" &&
              command.worktreePath !== undefined &&
              command.worktreePath !== thread.worktreePath) ||
            (command.type === "thread.workspace.select" &&
              (projectChanged || command.worktreePath !== thread.worktreePath))
          ? (providerContext?.providerSessions ?? []).map((session) => session.id)
          : command.type === "thread.runtime-mode.set" || changesPlanMode
            ? (providerContext?.providerSessions ?? [])
                .filter(
                  (session) => !session.capabilities.sessions.supportsRuntimeModeSwitchInSession,
                )
                .map((session) => session.id)
            : (providerSwitchPlan?.releaseProviderSessionIds ?? []),
    );
    const becomesStricter =
      (command.type === "thread.runtime-mode.set" &&
        isRuntimeModeAbove(thread.runtimeMode, command.runtimeMode)) ||
      (changesPlanMode && command.interactionMode === "plan");
    const liveSessions = (providerContext?.providerSessions ?? []).filter(
      (session) =>
        (detachSessionIds.has(session.id) || becomesStricter) &&
        session.status !== "stopped" &&
        session.status !== "error",
    );
    if (
      command.type !== "thread.archive" &&
      command.type !== "thread.settle" &&
      liveSessions.length > 0
    ) {
      // The provider context holds only the active and target provider threads; a session kept
      // busy by an earlier queued hand-off owns neither, so probe every thread of this one.
      const { providerThreads } = yield* projectionStore
        .getThreadRecords(command.threadId, ["providerThreads"], {
          omitSettledSubagentRecords: true,
        })
        .pipe(mapDispatchError(command));
      for (const session of liveSessions) {
        if (
          yield* sessionHasBackgroundWork(
            session,
            providerThreads,
            !detachSessionIds.has(session.id),
          )
        ) {
          const wayOut = (yield* providerSessionHasWorkBeyondStop(
            providerSessions,
            session,
            providerThreads,
          ))
            ? "Wait for them to finish, or restart Weavewing, then try again."
            : "Wait for them to finish, or press Stop, then try again.";
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: changesPlanMode
              ? `Plan mode cannot change now, because the current session is still running background agents or commands, and they would go on without the change. ${wayOut}`
              : `The current session is still running background agents or commands, and this change would end them. ${wayOut}`,
          });
        }
      }
    }

    const now = yield* DateTime.now;
    if (command.type === "thread.metadata.update" && command.limitRecovery != null) {
      const projection = yield* loadProjectionForCommand(
        command,
        ["runs", "runtimeRequests", "turnItems"],
        { turnItemTypes: ["error"] },
      );
      const run = usageLimitBlockedRun(projection.runs, projection.turnItems, null);
      const failure = latestRootProviderFailure(run, projection.turnItems);
      const resetMs = Date.parse(command.limitRecovery.resetAt);
      if (command.limitRecovery.snooze === true && resetMs <= DateTime.toEpochMillis(now)) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "The reset time has passed. Retry the thread manually.",
        });
      }
      if (thread.settledOverride === "settled") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "The thread is settled. Un-settle it to resume at the reset.",
        });
      }
      if (
        !Number.isFinite(resetMs) ||
        thread.archivedAt !== null ||
        run?.id !== command.limitRecovery.runId ||
        failure?.class !== "usage_limit" ||
        failure.resetAt !== command.limitRecovery.resetAt ||
        resetMs <= DateTime.toEpochMillis(run.completedAt ?? run.requestedAt) ||
        projection.runtimeRequests.some((request) => request.status === "pending")
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "The provider limit changed before recovery could be configured.",
        });
      }
    }
    let restoredUnsettledAt: DateTime.Utc | null | undefined;
    if (command.type === "thread.unsettle" && command.restoreUnsettledAt !== undefined) {
      const parsed =
        command.restoreUnsettledAt === null
          ? Option.some(null)
          : DateTime.make(command.restoreUnsettledAt);
      if (Option.isNone(parsed)) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Thread ${command.threadId} unsettle anchor ${command.restoreUnsettledAt} is not a valid time.`,
        });
      }
      restoredUnsettledAt = parsed.value;
    }
    let snoozedUntil: DateTime.Utc | null = null;
    if (command.type === "thread.snooze") {
      const projection = yield* loadProjectionForCommand(command, ["runs", "runtimeRequests"], {
        turnItemTypes: [],
      });
      const parsedSnoozedUntil = DateTime.make(command.snoozedUntil);
      if (
        Option.isNone(parsedSnoozedUntil) ||
        DateTime.toEpochMillis(parsedSnoozedUntil.value) <= DateTime.toEpochMillis(now)
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Thread ${command.threadId} snooze wake time ${command.snoozedUntil} is not in the future.`,
        });
      }
      if (
        projection.runtimeRequests.some(
          (request) => request.status === "pending" && request.kind !== "user_input",
        )
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Thread ${command.threadId} has a pending approval and cannot be snoozed.`,
        });
      }
      const queuedRuns = projection.runs.filter((run) => run.status === "queued");
      const queuedMessages =
        queuedRuns.length === 0
          ? []
          : (yield* loadProjectionForCommand(command, ["messages"], {
              messageIds: queuedRuns.map((run) => run.userMessageId),
            })).messages;
      const automaticMessageIds = new Set(
        queuedMessages
          .filter(
            (message) =>
              message.notification !== undefined || message.delegatedCompletion !== undefined,
          )
          .map((message) => message.id),
      );
      const userRuns = queuedRuns.filter((run) => !automaticMessageIds.has(run.userMessageId));
      // User work waiting behind a usage limit cannot start until the reset or the user acts.
      const latest = latestExecutedRun(projection.runs);
      const limitRecords =
        userRuns.length === 0 || latest?.status !== "failed"
          ? null
          : yield* loadProjectionForCommand(command, ["turnItems", "providerSessions"], {
              turnItemTypes: ["error"],
              turnItemRunIds: [latest.id],
            });
      const heldBehindLimit =
        limitRecords !== null &&
        userRuns.every((run) =>
          usageLimitHoldsQueue({ ...limitRecords, runs: projection.runs }, run.providerInstanceId),
        );
      if (userRuns.length > 0 && !heldBehindLimit) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Thread ${command.threadId} has a queued run and cannot be snoozed.`,
        });
      }
      snoozedUntil = parsedSnoozedUntil.value;
    }
    let markUnreadVisitedAt: DateTime.Utc | null = null;
    if (command.type === "thread.mark-unread") {
      const shell = yield* projectionStore
        .getThreadShell(command.threadId)
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
          ),
        );
      const latestRunCompletedAt = shell?.latestRunCompletedAt ?? null;
      if (latestRunCompletedAt === null) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Thread ${command.threadId} has no completed run to mark unread.`,
        });
      }
      markUnreadVisitedAt = DateTime.subtract(latestRunCompletedAt, { milliseconds: 1 });
    }
    const updatedThread: OrchestrationV2AppThread = (() => {
      switch (command.type) {
        case "thread.archive":
          return {
            ...thread,
            archivedAt: now,
            ...(command.handoff !== undefined ? { continuedOn: command.handoff.target } : {}),
            titleRegeneration: null,
            pullRequests: thread.pullRequests?.map((link) => withPullRequestWatch(link, undefined)),
            updatedAt: now,
          };
        case "thread.unarchive": {
          const { continuedOn: _continuedOn, ...rest } = thread;
          return { ...rest, archivedAt: null, updatedAt: now };
        }
        case "thread.settle": {
          const wasPinned = thread.pinnedAt != null;
          const alreadySettled =
            thread.settledOverride === "settled" && thread.settledAt !== null && !wasPinned;
          return {
            ...thread,
            settledOverride: "settled",
            settledAt: alreadySettled ? thread.settledAt : (command.settledAt ?? now),
            settlementStartedAt: alreadySettled ? thread.settlementStartedAt : now,
            // Settled threads refuse recovery, so an armed resume would stay hidden until un-settled.
            limitRecovery: thread.limitRecovery
              ? { ...thread.limitRecovery, autoResume: false, snooze: false }
              : thread.limitRecovery,
            pullRequests: thread.pullRequests?.map((link) => withPullRequestWatch(link, undefined)),
            unsettledAt: null,
            pinnedAt: null,
            pinOrderKey: null,
            activeOrderKey: null,
            snoozedUntil: null,
            snoozedAt: null,
            updatedAt:
              alreadySettled && thread.snoozedUntil == null && thread.snoozedAt == null
                ? thread.updatedAt
                : now,
          };
        }
        case "thread.unsettle": {
          const alreadyPinnedActive = thread.settledOverride === "active";
          return {
            ...thread,
            settledOverride: "active",
            settledAt: null,
            settlementStartedAt: null,
            unsettledAt: alreadyPinnedActive
              ? (thread.unsettledAt ?? null)
              : restoredUnsettledAt === undefined
                ? now
                : restoredUnsettledAt,
            updatedAt: alreadyPinnedActive ? thread.updatedAt : now,
          };
        }
        case "thread.snooze": {
          // Re-snoozing acknowledges the latest wake even at the same time; commandId deduplicates retries.
          return {
            ...thread,
            snoozedUntil,
            limitRecovery: thread.limitRecovery ? { ...thread.limitRecovery, snooze: false } : null,
            snoozedAt: now,
            updatedAt: now,
          };
        }
        case "thread.unsnooze": {
          const alreadyAwake = thread.snoozedUntil == null;
          return {
            ...thread,
            snoozedUntil: null,
            snoozedAt: null,
            lastSnoozeWakeAt: alreadyAwake ? thread.lastSnoozeWakeAt : now,
            updatedAt: alreadyAwake ? thread.updatedAt : now,
          };
        }
        case "thread.auto-settle.set": {
          const unchanged = command.enabled === (thread.autoSettleDisabledAt == null);
          return {
            ...thread,
            autoSettleDisabledAt: command.enabled ? null : (thread.autoSettleDisabledAt ?? now),
            updatedAt: unchanged ? thread.updatedAt : now,
          };
        }
        case "thread.pin": {
          const alreadyPinned = thread.pinnedAt != null;
          const promotes = thread.settledOverride === "settled" || thread.snoozedUntil != null;
          return {
            ...thread,
            pinnedAt: alreadyPinned ? thread.pinnedAt : now,
            ...(alreadyPinned || command.orderKey === undefined
              ? {}
              : { pinOrderKey: command.orderKey }),
            settledOverride:
              thread.settledOverride === "settled" ? "active" : thread.settledOverride,
            settledAt: thread.settledOverride === "settled" ? null : thread.settledAt,
            ...(thread.settledOverride === "settled"
              ? { settlementStartedAt: null, unsettledAt: now }
              : {}),
            snoozedUntil: null,
            snoozedAt: null,
            lastSnoozeWakeAt: thread.snoozedUntil == null ? thread.lastSnoozeWakeAt : now,
            updatedAt: alreadyPinned && !promotes ? thread.updatedAt : now,
          };
        }
        case "thread.unpin": {
          const alreadyUnpinned = thread.pinnedAt == null;
          return {
            ...thread,
            pinnedAt: null,
            pinOrderKey: null,
            updatedAt: alreadyUnpinned ? thread.updatedAt : now,
          };
        }
        case "thread.pin.reorder": {
          const keyUnchanged = thread.pinOrderKey === command.orderKey;
          return {
            ...thread,
            pinOrderKey: command.orderKey,
            updatedAt: keyUnchanged ? thread.updatedAt : now,
          };
        }
        case "thread.active.reorder": {
          return {
            ...thread,
            activeOrderKey: command.orderKey,
            updatedAt: thread.updatedAt,
          };
        }
        case "thread.tag.set": {
          const current = thread.tags ?? [];
          const agentTags = thread.agentTags ?? [];
          const others = agentTags.filter(({ tag }) => tag !== command.tag);
          return {
            ...thread,
            // The user setting a tag makes it theirs; an agent repeating one leaves it as it was.
            agentTags:
              command.byAgent === undefined || !command.tagged
                ? others
                : current.includes(command.tag)
                  ? agentTags
                  : [
                      ...others,
                      { ...command.byAgent, tag: command.tag, at: DateTime.formatIso(now) },
                    ],
            tags: command.tagged
              ? current.includes(command.tag)
                ? current
                : [...current, command.tag]
              : current.filter((tag) => tag !== command.tag),
          };
        }
        case "thread.sidebar-group.set":
          return { ...thread, sidebarGroup: command.group };
        case "thread.mark-unread": {
          // Retire the wake before rewinding the visit, preserving its settlement timer.
          const snoozeExpired =
            thread.snoozedUntil != null &&
            DateTime.toEpochMillis(thread.snoozedUntil) <= DateTime.toEpochMillis(now);
          return {
            ...thread,
            lastVisitedAt: markUnreadVisitedAt,
            ...(snoozeExpired
              ? { snoozedUntil: null, snoozedAt: null, lastSnoozeWakeAt: thread.snoozedUntil }
              : {}),
          };
        }
        case "thread.metadata.update": {
          const update = command.compactionOverride;
          const compactionOverrides = { ...thread.compactionOverrides };
          if (update !== undefined) {
            compactionOverrides[update.instanceId] = {
              value: update.value,
              generation: update.expectedGeneration ?? null,
              revision: command.commandId,
            };
          }
          const previousRecovery =
            thread.limitRecovery?.runId === command.limitRecovery?.runId &&
            thread.limitRecovery?.resetAt === command.limitRecovery?.resetAt
              ? thread.limitRecovery
              : null;
          const limitRecovery =
            command.limitRecovery === undefined
              ? thread.limitRecovery
              : command.limitRecovery === null
                ? null
                : {
                    ...command.limitRecovery,
                    autoResume:
                      command.limitRecovery.autoResume ?? previousRecovery?.autoResume ?? false,
                    snooze: command.limitRecovery.snooze ?? previousRecovery?.snooze ?? false,
                    requestId: command.commandId,
                  };
          return {
            ...thread,
            ...(update === undefined ? {} : { compactionOverrides }),
            ...(command.title === undefined ? {} : { title: command.title }),
            ...(command.glyphSeed === undefined ? {} : { glyphSeed: command.glyphSeed }),
            ...(command.linkDevelopmentEnvironments === undefined
              ? {}
              : {
                  linkedDevelopmentEnvironments: [
                    ...(thread.linkedDevelopmentEnvironments ?? []).filter(
                      (existing) =>
                        !command.linkDevelopmentEnvironments!.some(
                          (link) =>
                            link.xwingEnvironmentId === existing.xwingEnvironmentId &&
                            link.repositorySource === existing.repositorySource,
                        ),
                    ),
                    ...command.linkDevelopmentEnvironments
                      .filter(
                        (link) =>
                          !(thread.unlinkedDevelopmentEnvironmentIds ?? []).some(
                            (id) => id === link.xwingEnvironmentId,
                          ),
                      )
                      .map((link) => {
                        const existing = (thread.linkedDevelopmentEnvironments ?? []).find(
                          (candidate) =>
                            candidate.xwingEnvironmentId === link.xwingEnvironmentId &&
                            candidate.repositorySource === link.repositorySource,
                        );
                        return {
                          ...link,
                          selectedAt:
                            existing?.checkoutPath === link.checkoutPath
                              ? existing.selectedAt
                              : now,
                          ...(existing?.releasedAt === undefined
                            ? {}
                            : { releasedAt: existing.releasedAt }),
                        };
                      }),
                  ],
                }),
            ...(command.unlinkDevelopmentEnvironmentId === undefined
              ? {}
              : {
                  linkedDevelopmentEnvironments: (
                    thread.linkedDevelopmentEnvironments ?? []
                  ).filter(
                    (link) => link.xwingEnvironmentId !== command.unlinkDevelopmentEnvironmentId,
                  ),
                  unlinkedDevelopmentEnvironmentIds: [
                    ...new Set([
                      ...(thread.unlinkedDevelopmentEnvironmentIds ?? []),
                      command.unlinkDevelopmentEnvironmentId,
                    ]),
                  ],
                }),
            ...(command.limitRecovery === undefined ? {} : { limitRecovery }),
            ...(command.limitRecovery !== undefined &&
            !isIndefiniteThreadSnooze(thread.snoozedUntil) &&
            limitRecovery?.snooze === true &&
            Date.parse(limitRecovery.resetAt) > DateTime.toEpochMillis(now)
              ? {
                  snoozedUntil: DateTime.makeUnsafe(limitRecovery.resetAt),
                  // Recovery updates acknowledge the same stopped run; their timestamps must not trigger fresh failure wakes.
                  snoozedAt: now,
                }
              : command.limitRecovery !== undefined &&
                  thread.limitRecovery?.snooze &&
                  thread.snoozedUntil != null &&
                  DateTime.toEpochMillis(thread.snoozedUntil) ===
                    Date.parse(thread.limitRecovery.resetAt)
                ? { snoozedUntil: null, snoozedAt: null, lastSnoozeWakeAt: now }
                : {}),
            ...(command.branch === undefined ? {} : { branch: command.branch }),
            ...(command.worktreePath === undefined ? {} : { worktreePath: command.worktreePath }),
            // A checkout chosen outside Xwing ends the thread's binding to an Xwing checkout.
            ...(command.worktreePath === undefined || command.worktreePath === thread.worktreePath
              ? {}
              : {
                  developmentEnvironment: null,
                  linkedDevelopmentEnvironments: (thread.linkedDevelopmentEnvironments ?? []).map(
                    (link) => ({ ...link, releasedAt: link.releasedAt ?? now }),
                  ),
                }),
            ...(command.linkedPullRequest === undefined
              ? {}
              : {
                  linkedPullRequest: command.linkedPullRequest,
                  pullRequests: [
                    ...threadPullRequestsOf(thread).filter(
                      (link) =>
                        !(
                          thread.linkedPullRequest &&
                          threadPullRequestKeysEqual(
                            link,
                            legacyThreadPullRequestKey(thread.linkedPullRequest),
                          )
                        ) &&
                        !(
                          command.linkedPullRequest &&
                          threadPullRequestKeysEqual(
                            link,
                            legacyThreadPullRequestKey(command.linkedPullRequest),
                          )
                        ),
                    ),
                    ...(command.linkedPullRequest
                      ? [legacyPullRequestLink(thread, command.linkedPullRequest, now)]
                      : []),
                  ],
                }),
            ...(command.regenerateTitle === true
              ? { titleRegeneration: { requestId: command.commandId, startedAt: now } }
              : command.regenerateTitle === false || command.title !== undefined
                ? { titleRegeneration: null }
                : {}),
            ...(command.title === undefined ? {} : { untitled: null }),
            updatedAt: now,
          };
        }
        case "thread.workspace.select":
          return {
            ...thread,
            projectId: command.projectId ?? thread.projectId,
            unlinkedDevelopmentEnvironmentIds: (
              thread.unlinkedDevelopmentEnvironmentIds ?? []
            ).filter((id) => id !== command.developmentEnvironment?.xwingEnvironmentId),
            worktreePath: command.worktreePath,
            branch: command.branch,
            ...(command.worktreePath === thread.worktreePath
              ? {}
              : {
                  linkedDevelopmentEnvironments: (thread.linkedDevelopmentEnvironments ?? []).map(
                    (link) => ({ ...link, releasedAt: link.releasedAt ?? now }),
                  ),
                }),
            developmentEnvironment:
              command.developmentEnvironment === null
                ? null
                : {
                    ...command.developmentEnvironment,
                    selectedAt:
                      thread.developmentEnvironment &&
                      sameDevelopmentEnvironmentCheckout(
                        command.developmentEnvironment,
                        thread.developmentEnvironment,
                      )
                        ? thread.developmentEnvironment.selectedAt
                        : now,
                  },
            updatedAt: alongWith === undefined ? now : thread.updatedAt,
          };
        case "thread.pull-request.link":
        case "thread.pull-request.unlink":
        case "thread.pull-request-link.sync": {
          const key = normalizeThreadPullRequestKey(command);
          const links = threadPullRequestsOf(thread);
          const existing = links.find((link) => threadPullRequestKeysEqual(link, key));
          let pullRequests = links;
          if (command.type === "thread.pull-request.link") {
            const undismisses =
              existing?.source === "stack-dismissed" &&
              command.source !== "stack" &&
              command.source !== "stack-dismissed";
            if (existing && !undismisses) return thread;
            const link = existing
              ? {
                  ...existing,
                  source: command.source,
                  url: canonicalizeGitCafePullRequestUrl(command.url),
                  ...(command.repositoryWebUrl !== undefined && {
                    repositoryWebUrl: command.repositoryWebUrl,
                  }),
                }
              : {
                  ...key,
                  url: canonicalizeGitCafePullRequestUrl(command.url),
                  ...(command.repositoryWebUrl !== undefined && {
                    repositoryWebUrl: command.repositoryWebUrl,
                  }),
                  source: command.source,
                  linkedAt: DateTime.formatIso(now),
                  snapshot: null,
                  stack: null,
                };
            const branch = thread.branchPullRequest;
            const branchKey = branch ? legacyThreadPullRequestKey(branch) : null;
            pullRequests = [
              ...(command.source === "manual" &&
              branch &&
              branchKey &&
              visibleThreadPullRequests(links).length === 0 &&
              !threadPullRequestKeysEqual(branchKey, key) &&
              !links.some((entry) => threadPullRequestKeysEqual(entry, branchKey))
                ? [
                    {
                      ...branchKey,
                      url: canonicalizeGitCafePullRequestUrl(branch.url),
                      source: "manual" as const,
                      linkedAt: DateTime.formatIso(now),
                      snapshot: null,
                      stack: null,
                    },
                  ]
                : []),
              ...links.filter((entry) => !threadPullRequestKeysEqual(entry, key)),
              link,
            ];
          } else if (command.type === "thread.pull-request.unlink") {
            if (!existing) return thread;
            const belongsToStack =
              existing.source === "stack" ||
              existing.stack !== null ||
              links.some(
                (link) =>
                  link.host.toLowerCase() === key.host &&
                  link.repository.toLowerCase() === key.repository &&
                  link.stack?.layers.some((layer) => layer.number === key.number),
              );
            pullRequests = belongsToStack
              ? links.map((link) =>
                  link === existing
                    ? {
                        ...withPullRequestWatch(link, undefined),
                        source: "stack-dismissed" as const,
                      }
                    : link,
                )
              : links.filter((link) => link !== existing);
          } else {
            if (!existing) return thread;
            pullRequests = links.map((link) =>
              link === existing
                ? { ...link, snapshot: command.snapshot, stack: command.stack }
                : link,
            );
          }
          return {
            ...thread,
            pullRequests,
            linkedPullRequest:
              thread.linkedPullRequest &&
              pullRequests.some(
                (link) =>
                  link.source !== "stack-dismissed" &&
                  threadPullRequestKeysEqual(
                    link,
                    legacyThreadPullRequestKey(thread.linkedPullRequest!),
                  ),
              )
                ? thread.linkedPullRequest
                : null,
            updatedAt: command.type === "thread.pull-request-link.sync" ? thread.updatedAt : now,
          };
        }
        case "thread.pull-request-watch.checks-reopen": {
          const linked = threadPullRequestsOf(thread);
          if (!linked.some((link) => link.watch?.checksPending !== undefined)) return thread;
          return {
            ...thread,
            pullRequests: linked.map((link) =>
              link.watch?.checksPending === undefined
                ? link
                : { ...link, watch: withoutChecksAnswer(link.watch) },
            ),
          };
        }
        case "thread.pull-request.watch":
        case "thread.pull-request-watch.sync": {
          const key = normalizeThreadPullRequestKey(command);
          const startedAt = DateTime.formatIso(now);
          const linked = threadPullRequestsOf(thread);
          const visible = (link: ThreadPullRequestLink) =>
            link.source !== "stack-dismissed" && threadPullRequestKeysEqual(link, key);
          const dismissed = linked.find((link) => threadPullRequestKeysEqual(link, key));
          const links =
            command.type === "thread.pull-request.watch" &&
            command.watching &&
            command.link !== undefined &&
            !linked.some(visible)
              ? [
                  ...linked.filter((link) => !threadPullRequestKeysEqual(link, key)),
                  {
                    ...key,
                    url: canonicalizeGitCafePullRequestUrl(command.link.url),
                    ...((command.link.repositoryWebUrl ?? dismissed?.repositoryWebUrl) !==
                      undefined && {
                      repositoryWebUrl:
                        command.link.repositoryWebUrl ?? dismissed?.repositoryWebUrl,
                    }),
                    source: command.link.source,
                    linkedAt: startedAt,
                    snapshot: null,
                    stack: null,
                    ...(dismissed?.endedWatch && { endedWatch: dismissed.endedWatch }),
                  },
                ]
              : linked;
          const existing = links.find(visible);
          if (existing === undefined) return thread;
          const watch =
            command.type === "thread.pull-request-watch.sync"
              ? existing.watch?.startedAt === command.startedAt
                ? syncedPullRequestWatch(existing.watch, command)
                : existing.watch
              : !command.watching
                ? undefined
                : (existing.watch ?? {
                    startedAt,
                    headSha: null,
                    failedChecks: [],
                    passed: false,
                    passedChecks: [],
                    conflicting: false,
                    // Watching again must not repeat check or conflict news the last watch told.
                    ...(existing.endedWatch && {
                      headSha: existing.endedWatch.headSha,
                      failedChecks: existing.endedWatch.failedChecks,
                      passed: existing.endedWatch.passed,
                      passedChecks: existing.endedWatch.passedChecks,
                      conflicting: existing.endedWatch.conflicting,
                      rebaseRequired: existing.endedWatch.rebaseRequired,
                    }),
                    awaitingBaseline: existing.endedWatch
                      ? existing.endedWatch.awaitingBaseline
                      : "all",
                    ...(existing.endedWatch?.owedChecks !== undefined && {
                      owedChecks: existing.endedWatch.owedChecks,
                    }),
                    ...(existing.endedWatch?.awaitingApproval !== undefined && {
                      awaitingApproval: existing.endedWatch.awaitingApproval,
                    }),
                    ...(existing.endedWatch?.approvalAnnounced !== undefined && {
                      approvalAnnounced: existing.endedWatch.approvalAnnounced,
                    }),
                    // A finished-checks answer may be an older head's; a fresh read decides.
                    ...(existing.endedWatch?.checksPending === true && { checksPending: true }),
                    ...(existing.endedWatch?.checksAwaitedSince !== undefined && {
                      checksAwaitedSince: existing.endedWatch.checksAwaitedSince,
                    }),
                    remarksThrough: startedAt,
                    remarkIds: [],
                    wakes: 0,
                  });
          if (watch === existing.watch && links === linked) return thread;
          const final =
            command.type === "thread.pull-request-watch.sync" && watch === undefined
              ? command.endedWatch
              : undefined;
          return {
            ...thread,
            pullRequests: links.map((link) =>
              link === existing
                ? withPullRequestWatch(final ? { ...link, watch: final } : link, watch)
                : link,
            ),
            updatedAt: command.type === "thread.pull-request.watch" ? now : thread.updatedAt,
          };
        }
        case "thread.pull-request.sync":
          return {
            ...thread,
            branchPullRequest: command.branchPullRequest,
            ...(command.linkedPullRequest === undefined
              ? {}
              : {
                  linkedPullRequest: command.linkedPullRequest,
                  pullRequests: [
                    ...threadPullRequestsOf(thread).filter(
                      (link) =>
                        !(
                          thread.linkedPullRequest &&
                          threadPullRequestKeysEqual(
                            link,
                            legacyThreadPullRequestKey(thread.linkedPullRequest),
                          )
                        ) &&
                        !(
                          command.linkedPullRequest &&
                          threadPullRequestKeysEqual(
                            link,
                            legacyThreadPullRequestKey(command.linkedPullRequest),
                          )
                        ),
                    ),
                    ...(command.linkedPullRequest
                      ? [legacyPullRequestLink(thread, command.linkedPullRequest, now)]
                      : []),
                  ],
                }),
            updatedAt: thread.updatedAt,
          };
        case "thread.title.regeneration.complete":
          return thread.titleRegeneration?.requestId === command.requestId
            ? {
                ...thread,
                ...(command.title === undefined ? {} : { title: command.title }),
                ...(command.untitledMessageId !== undefined
                  ? {
                      untitled: {
                        messageId: command.untitledMessageId,
                        laterTries: thread.untitled?.laterTries ?? 0,
                      },
                    }
                  : command.title !== undefined || command.outcome === undefined
                    ? { untitled: null }
                    : {}),
                ...(command.outcome === undefined
                  ? {}
                  : {
                      lastTitleRegeneration: {
                        ...command.outcome,
                        requestId: command.requestId,
                        completedAt: now,
                      },
                    }),
                titleRegeneration: null,
                updatedAt: now,
              }
            : thread;
        case "thread.runtime-mode.set":
          return { ...thread, runtimeMode: command.runtimeMode, updatedAt: now };
        case "thread.interaction-mode.set":
          return { ...thread, interactionMode: command.interactionMode, updatedAt: now };
        case "thread.model-selection.set":
        case "provider.switch": {
          const { toolOverrides, ...withoutToolOverrides } = thread;
          const { mcpServers, skills } = toolOverrides ?? {};
          const sharedOverrides =
            mcpServers === undefined && skills === undefined
              ? {}
              : {
                  toolOverrides: {
                    enabledBuiltinTools: [],
                    claudeAiConnectors: "default" as const,
                    omittedMcpServers: [],
                    ...(mcpServers === undefined ? {} : { mcpServers }),
                    ...(skills === undefined ? {} : { skills }),
                  },
                };
          return {
            ...(thread.providerInstanceId === command.modelSelection.instanceId
              ? thread
              : { ...withoutToolOverrides, ...sharedOverrides }),
            providerInstanceId: command.modelSelection.instanceId,
            modelSelection: command.modelSelection,
            updatedAt: now,
          };
        }
      }
    })();
    if (command.type === "thread.pull-request-watch.checks-reopen") {
      if (updatedThread === thread) return;
      yield* emit(
        events,
        command,
      )({
        type: "thread.pull-request-synced",
        threadId: command.threadId,
        providerInstanceId: updatedThread.providerInstanceId,
        occurredAt: now,
        payload: updatedThread,
      });
      return;
    }
    if (
      command.type === "thread.pull-request-link.sync" ||
      command.type === "thread.pull-request-watch.sync"
    ) {
      if (updatedThread === thread) return;
      const link = threadPullRequestsOf(updatedThread).find((candidate) =>
        threadPullRequestKeysEqual(candidate, normalizeThreadPullRequestKey(command)),
      );
      if (link === undefined) return;
      yield* emit(
        events,
        command,
      )({
        type: "thread.pull-request-link-updated",
        threadId: command.threadId,
        providerInstanceId: updatedThread.providerInstanceId,
        occurredAt: now,
        payload: link,
      });
      return;
    }
    const eventType = (() => {
      switch (command.type) {
        case "thread.archive":
          return "thread.archived" as const;
        case "thread.unarchive":
          return "thread.unarchived" as const;
        case "thread.settle":
          return "thread.settled" as const;
        case "thread.unsettle":
          return "thread.unsettled" as const;
        case "thread.snooze":
          return "thread.snoozed" as const;
        case "thread.unsnooze":
          return "thread.unsnoozed" as const;
        case "thread.auto-settle.set":
          return "thread.auto-settle-set" as const;
        case "thread.pin":
          return "thread.pinned" as const;
        case "thread.unpin":
          return "thread.unpinned" as const;
        case "thread.pin.reorder":
          return "thread.pin-reordered" as const;
        case "thread.active.reorder":
          return "thread.active-reordered" as const;
        case "thread.tag.set":
          return "thread.tags-updated" as const;
        case "thread.sidebar-group.set":
          return "thread.sidebar-group-updated" as const;
        case "thread.mark-unread":
          return "thread.marked-unread" as const;
        case "thread.metadata.update":
        case "thread.workspace.select":
        case "thread.title.regeneration.complete":
          return "thread.metadata-updated" as const;
        case "thread.pull-request.link":
        case "thread.pull-request.unlink":
        case "thread.pull-request.watch":
        case "thread.pull-request.sync":
          return "thread.pull-request-synced" as const;
        case "thread.runtime-mode.set":
          return "thread.runtime-mode-updated" as const;
        case "thread.interaction-mode.set":
          return "thread.interaction-mode-updated" as const;
        case "thread.model-selection.set":
          return thread.providerInstanceId === command.modelSelection.instanceId
            ? ("thread.model-selection-updated" as const)
            : ("thread.provider-switched" as const);
        case "provider.switch":
          return "thread.provider-switched" as const;
      }
    })();
    yield* emit(
      events,
      command,
    )({
      type: eventType,
      threadId: command.threadId,
      providerInstanceId: updatedThread.providerInstanceId,
      occurredAt: now,
      payload: updatedThread,
    });

    if (
      cascadeDelegateSettlement &&
      command.type === "thread.settle" &&
      (yield* projectionStore.listAppOwnedChildThreadIds(thread.id).pipe(mapDispatchError(command)))
        .length > 0
    ) {
      const access = yield* delegateSettlementAccess;
      yield* Ref.update(effects, (existing) => [
        ...existing,
        delegateSettlementEffect(command.commandId, thread.id, { scope: "parent", ...access }),
      ]);
    }

    if (
      command.type === "thread.model-selection.set" &&
      providerSwitchPlan !== null &&
      !providerSwitchPlan.instanceChanged &&
      providerSwitchPlan.releaseProviderSessionIds.length === 0
    ) {
      const { providerThread, providerTurn } = yield* projectionStore
        .getRunningTurnContext(command.threadId)
        .pipe(mapDispatchError(command));
      const providerSessionId = providerThread?.providerSessionId;
      if (providerThread !== undefined && providerTurn !== undefined && providerSessionId) {
        const session = yield* providerSessions.get(providerSessionId).pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorDispatchError({
                commandId: command.commandId,
                commandType: command.type,
                cause,
              }),
          ),
        );
        if (Option.isSome(session) && session.value.applyModelSelection !== undefined) {
          yield* Ref.update(effects, (existing) => [
            ...existing,
            {
              id: `effect:${command.commandId}:provider-session.apply-model-selection`,
              commandId: command.commandId,
              threadId: command.threadId,
              request: {
                type: "provider-session.apply-model-selection",
                providerSessionId,
                providerThreadId: providerThread.id,
                modelSelection: command.modelSelection,
              },
            } satisfies PendingOrchestrationEffectV2,
          ]);
        }
      }
    }

    // Queued even while no session is live: it runs after any in-flight turn start publishes one.
    if (
      (command.type === "thread.metadata.update" ||
        command.type === "thread.title.regeneration.complete") &&
      updatedThread.title !== thread.title
    ) {
      yield* Ref.update(effects, (existing) => [
        ...existing,
        {
          id: `effect:${command.commandId}:provider-session.apply-thread-title`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: { type: "provider-session.apply-thread-title", title: updatedThread.title },
        } satisfies PendingOrchestrationEffectV2,
      ]);
    }

    if (command.type === "thread.metadata.update" && command.regenerateTitle === true) {
      yield* Ref.update(effects, (existing) => [
        ...existing,
        pendingThreadTitleGenerationEffect(command.commandId, command.threadId, {
          type: "regenerate",
        }),
      ]);
    }

    if (command.type === "thread.archive") {
      const projection = yield* loadProjectionForCommand(
        command,
        ["runs", "attempts", "nodes", "subagents", "messages"],
        { turnItemTypes: [], messageRoles: ["user"] },
      );
      const emitEvent = emit(events, command);
      const activeRunIds = new Set(
        projection.runs
          .filter((run) => run.status === "queued" || run.status === "preparing")
          .map((run) => run.id),
      );
      const preparingRuns = projection.runs.filter((run) => run.status === "preparing");
      const preparationItems =
        preparingRuns.length === 0
          ? []
          : (yield* loadProjectionForCommand(command, ["turnItems"], {
              turnItemTypes: ["command_execution", "handoff"],
              turnItemRunIds: preparingRuns.map((run) => run.id),
            })).turnItems;
      for (const run of projection.runs.filter((candidate) => activeRunIds.has(candidate.id))) {
        yield* emitEvent({
          type: "run.updated",
          threadId: command.threadId,
          runId: run.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: { ...run, status: "cancelled", queuePosition: null, completedAt: now },
        });
      }
      for (const run of preparingRuns) {
        yield* failRunningHandoffTurnItems({
          emitEvent,
          threadId: command.threadId,
          run,
          turnItems: preparationItems,
          now,
        });
        const preparationItem = preparationItems.find(
          (item) =>
            item.runId === run.id &&
            item.type === "command_execution" &&
            item.input === WORKSPACE_PREPARATION_INPUT &&
            item.status === "running",
        );
        if (preparationItem === undefined) continue;
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: command.threadId,
          runId: run.id,
          nodeId: preparationItem.nodeId ?? undefined,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: {
            ...preparationItem,
            status: "cancelled",
            title: "Workspace preparation cancelled",
            completedAt: now,
            updatedAt: now,
          },
        });
      }
      for (const attempt of projection.attempts.filter(
        (candidate) =>
          activeRunIds.has(candidate.runId) &&
          (candidate.status === "pending" || candidate.status === "running"),
      )) {
        const run = projection.runs.find((candidate) => candidate.id === attempt.runId)!;
        yield* emitEvent({
          type: "run-attempt.updated",
          threadId: command.threadId,
          runId: attempt.runId,
          nodeId: attempt.rootNodeId,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: { ...attempt, status: "cancelled", completedAt: now },
        });
      }
      for (const node of projection.nodes.filter(
        (candidate) =>
          candidate.runId !== null &&
          activeRunIds.has(candidate.runId) &&
          ["pending", "running", "waiting"].includes(candidate.status),
      )) {
        const run = projection.runs.find((candidate) => candidate.id === node.runId)!;
        yield* emitEvent({
          type: "node.updated",
          threadId: command.threadId,
          runId: run.id,
          nodeId: node.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: { ...node, status: "cancelled", completedAt: now },
        });
      }
      yield* disposeAllDelegatedCompletionCohorts({
        command,
        events,
        projection: yield* getProjectionWithPendingEvents(command.threadId, events),
        now,
        cancelQueuedDelivery: false,
      });
      yield* closePendingLinkRequests({ command, events, threadId: command.threadId, now });
    }

    // A runtime mode change lets ProviderSessionManager reopen an incompatible session on the next
    // turn start; running turns are restarted by the runtime-mode command path. Plan mode applies
    // from the next turn, on the same session.
    if (
      liveSessions.length > 0 &&
      command.type !== "thread.runtime-mode.set" &&
      command.type !== "thread.interaction-mode.set"
    ) {
      yield* Effect.forEach(
        liveSessions,
        (session) =>
          Effect.gen(function* () {
            yield* emit(
              events,
              command,
            )({
              type: "provider-session.detached",
              threadId: command.threadId,
              driver: session.driver,
              providerInstanceId: session.providerInstanceId,
              occurredAt: now,
              payload: {
                providerSessionId: session.id,
                detachedAt: now,
                reason:
                  command.type === "thread.archive"
                    ? "Thread archived."
                    : command.type === "thread.settle"
                      ? "Thread settled."
                      : command.type === "thread.metadata.update" ||
                          command.type === "thread.workspace.select"
                        ? "Workspace changed."
                        : "Provider or model selection changed.",
              },
            });
            const pendingEffect = {
              id: `effect:${command.commandId}:provider-session.detach:${session.id}`,
              commandId: command.commandId,
              threadId: command.threadId,
              request: {
                type: "provider-session.detach",
                providerSessionId: session.id,
                detail:
                  command.type === "thread.archive"
                    ? "Thread archived."
                    : command.type === "thread.settle"
                      ? "Thread settled."
                      : command.type === "thread.metadata.update" ||
                          command.type === "thread.workspace.select"
                        ? "Workspace changed."
                        : "Provider or model selection changed.",
                // Terminal detaches revoke MCP credentials; reattachments need other detach reasons to preserve them.
                ...(command.type === "thread.archive" ? { revokeMcpCredential: true } : {}),
              },
            } satisfies PendingOrchestrationEffectV2;
            yield* Ref.update(effects, (existing) => [...existing, pendingEffect]);
          }),
        { concurrency: 1, discard: true },
      );
    }

    if (command.type === "thread.archive") {
      yield* Ref.update(effects, (existing) => [
        ...existing,
        {
          id: `effect:${command.commandId}:terminal.cleanup`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: { type: "terminal.cleanup" },
        } satisfies PendingOrchestrationEffectV2,
      ]);
    }
    // Shells opened in the new checkout, or still running a command, stay open.
    if (
      (command.type === "thread.workspace.select" &&
        command.worktreePath !== thread.worktreePath) ||
      clientWorkspaceChange
    ) {
      yield* Ref.update(effects, (existing) => [
        ...existing,
        {
          id: `effect:${command.commandId}:terminal.close-idle`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: { type: "terminal.close-idle", worktreePath: thread.worktreePath },
        } satisfies PendingOrchestrationEffectV2,
      ]);
    }
  });

  /**
   * Gives the side chats and helpers of a thread its new project, in the same commit. One of them
   * that works refuses the whole move: the tools and the access of its session come from the old
   * project, so the session has to end.
   */
  const moveAlong = Effect.fn("orchestrationV2.dispatch.moveAlong")(function* (
    command: Extract<OrchestrationV2ServerCommand, { type: "thread.workspace.select" }> & {
      readonly projectId: ProjectId;
    },
    lockedIds: ReadonlyArray<ThreadId>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) {
    const { workspaceChange: _handoff, continuation: _message, ...move } = command;
    const along = yield* projectionStore
      .getMoveScope(command.threadId, command.projectId)
      .pipe(mapDispatchError(command));
    for (const { id, ownFolder } of along) {
      // Started by a helper after the locks were chosen, so its starter was just at work.
      if (!lockedIds.includes(id))
        return yield* new OrchestratorWorkspaceSelectionRejectedError({
          commandId: command.commandId,
          threadId: id,
          reason: "work-in-progress",
          alongWith: command.threadId,
        });
      const thread = yield* projectionStore.getThread(id).pipe(mapDispatchError(command));
      yield* dispatchThreadMutation(
        {
          ...move,
          commandId: CommandId.make(`${command.commandId}:along:${id}`),
          threadId: id,
          expected: {
            worktreePath: thread.worktreePath,
            xwingEnvironmentId: thread.developmentEnvironment?.xwingEnvironmentId ?? null,
          },
          ...(ownFolder === null
            ? {}
            : {
                worktreePath: ownFolder,
                branch: thread.branch,
                developmentEnvironment: thread.developmentEnvironment ?? null,
              }),
        },
        events,
        effects,
        undefined,
        command.threadId,
      );
    }
  });

  const dispatchProviderSessionDetach = Effect.fn("orchestrationV2.dispatch.providerSessionDetach")(
    function* (
      command: Extract<OrchestrationV2Command, { readonly type: "provider-session.detach" }>,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
      effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
    ) {
      const projection = yield* projectionStore
        .getThreadRecords(command.threadId, ["providerSessions"])
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
          ),
        );
      const session = projection.providerSessions.find(
        (candidate) => candidate.id === command.providerSessionId,
      );
      if (session === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Provider session ${command.providerSessionId} does not belong to thread ${command.threadId}.`,
        });
      }
      const now = yield* DateTime.now;
      yield* emit(
        events,
        command,
      )({
        type: "provider-session.detached",
        threadId: command.threadId,
        driver: session.driver,
        providerInstanceId: session.providerInstanceId,
        occurredAt: now,
        payload: {
          providerSessionId: session.id,
          detachedAt: now,
          ...(command.reason === undefined ? {} : { reason: command.reason }),
        },
      });
      const pendingEffect = {
        id: `effect:${command.commandId}:provider-session.detach:${command.providerSessionId}`,
        commandId: command.commandId,
        threadId: command.threadId,
        request: {
          type: "provider-session.detach",
          providerSessionId: command.providerSessionId,
          ...(command.reason === undefined ? {} : { detail: command.reason }),
        },
      } satisfies PendingOrchestrationEffectV2;
      yield* Ref.update(effects, (existing) => [...existing, pendingEffect]);
    },
  );

  // Claude loads its tool list at process start, so a change reloads the session; the next
  // turn resumes the saved conversation with the new list.
  const dispatchThreadToolOverridesSet = Effect.fn(
    "orchestrationV2.dispatch.threadToolOverridesSet",
  )(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "thread.tool-overrides.set" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) {
    const reject = (reason: OrchestratorThreadToolOverridesRejectedError["reason"]) =>
      new OrchestratorThreadToolOverridesRejectedError({
        commandId: command.commandId,
        threadId: command.threadId,
        reason,
      });
    const projection = yield* loadProjectionForCommand(
      command,
      ["runs", "providerSessions", "providerThreads"],
      { turnItemTypes: [], omitSettledSubagentRecords: true },
    );
    const { thread } = projection;
    if (thread.deletedAt !== null || thread.archivedAt !== null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} is ${thread.deletedAt !== null ? "deleted" : "archived"}.`,
      });
    }
    const adapter = yield* providerAdapters
      .get(thread.providerInstanceId)
      .pipe(mapDispatchError(command));
    if (
      adapter.driver !== "claudeAgent" &&
      (command.toolOverrides.enabledBuiltinTools.length > 0 ||
        command.toolOverrides.claudeAiConnectors !== "default" ||
        command.toolOverrides.omittedMcpServers.length > 0 ||
        (command.toolOverrides.onRequestMcpServers?.length ?? 0) > 0)
    ) {
      return yield* reject("unsupported-provider");
    }
    const protectedRule = claudeMcpServerRule(WEAVE_MCP_SERVER_NAME);
    for (const server of command.toolOverrides.omittedMcpServers) {
      const rule = claudeMcpServerRule(server);
      if (rule === undefined) return yield* reject("invalid-mcp-server");
      if (rule === protectedRule) return yield* reject("protected-mcp-server");
    }
    if (projection.runs.some(isActiveRun)) return yield* reject("busy");
    const liveSessions = projection.providerSessions.filter(
      (session) =>
        session.providerInstanceId === thread.providerInstanceId &&
        session.status !== "stopped" &&
        session.status !== "error",
    );
    for (const session of liveSessions) {
      if (yield* sessionHasBackgroundWork(session, projection.providerThreads)) {
        return yield* reject("background-work");
      }
    }

    const now = yield* DateTime.now;
    const emitEvent = emit(events, command);
    const updatedThread = { ...thread, toolOverrides: command.toolOverrides, updatedAt: now };
    yield* emitEvent({
      type: "thread.tool-overrides-updated",
      threadId: command.threadId,
      providerInstanceId: thread.providerInstanceId,
      occurredAt: now,
      payload: updatedThread,
    });
    const reason = "Tools changed.";
    for (const session of liveSessions) {
      yield* emitEvent({
        type: "provider-session.detached",
        threadId: command.threadId,
        driver: session.driver,
        providerInstanceId: session.providerInstanceId,
        occurredAt: now,
        payload: { providerSessionId: session.id, detachedAt: now, reason },
      });
      yield* Ref.update(effects, (existing) => [
        ...existing,
        {
          id: `effect:${command.commandId}:provider-session.detach:${session.id}`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: {
            type: "provider-session.detach",
            providerSessionId: session.id,
            detail: reason,
          },
        } satisfies PendingOrchestrationEffectV2,
      ]);
    }

    const run = latestExecutedRun(projection.runs);
    if (run === null || run === undefined) return;
    yield* emitEvent({
      type: "turn-item.updated",
      threadId: command.threadId,
      runId: run.id,
      ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: {
        id: idAllocator.derive.runSignalTurnItem({
          runId: run.id,
          signal: `tools-changed:${command.commandId}`,
        }),
        threadId: command.threadId,
        runId: run.id,
        nodeId: run.rootNodeId,
        providerThreadId: run.providerThreadId,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: yield* nextTurnItemOrdinal(projection),
        status: "completed",
        title: "Tools changed",
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "system_notice",
        level: "info",
        message:
          command.agentEnabledMcpServer === undefined
            ? threadToolOverridesNotice(command.toolOverrides)
            : agentEnabledMcpServerNotice(command.agentEnabledMcpServer),
      },
    });
  });

  const refuseAboveDispatchModeLimit = Effect.fn("orchestrationV2.dispatch.refuseAboveModeLimit")(
    function* (
      command: OrchestrationV2ServerCommand,
      threadId: ThreadId,
      modes: {
        readonly runtimeMode: RuntimeMode;
        readonly interactionMode: ProviderInteractionMode;
      },
    ) {
      const limit = narrowToCeiling(yield* DispatchModeLimit, runtimeModeCeiling);
      const exceeded = limit === undefined ? undefined : exceededDispatchModeLimit(limit, modes);
      if (limit === undefined || exceeded === undefined) return;
      const refusal = {
        threadId,
        mode: exceeded,
        runtimeMode: modes.runtimeMode,
        interactionMode: modes.interactionMode,
      };
      if (limit.refused !== undefined) yield* Ref.set(limit.refused, refusal);
      return yield* new OrchestratorThreadAboveModeLimitError({
        commandId: command.commandId,
        ...refusal,
      });
    },
  );

  const refuseAboveRuntimeModeCeiling = Effect.fn(
    "orchestrationV2.dispatch.refuseAboveRuntimeModeCeiling",
  )(function* (
    command: OrchestrationV2ServerCommand,
    events: ReadonlyArray<OrchestrationV2DomainEvent>,
  ) {
    if (runtimeModeCeiling === undefined) return;
    const runtimeModes = new Map<ThreadId, RuntimeMode>();
    for (const threadId of threadsStartingWork(events)) {
      const thread = yield* projectionStore.getThread(threadId).pipe(
        Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.succeed(null) }),
        Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })),
      );
      if (thread !== null) runtimeModes.set(threadId, thread.runtimeMode);
    }
    const refusal = runtimeModeCeilingRefusal(
      runtimeModeCeiling.maxRuntimeMode,
      events,
      runtimeModes,
    );
    if (refusal === undefined) return;
    return yield* new OrchestratorRuntimeModeAboveCeilingError({
      commandId: command.commandId,
      ...refusal,
      ...runtimeModeCeiling,
    });
  });

  const dispatchThreadFork = Effect.fn("orchestrationV2.dispatch.threadFork")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "thread.fork" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.command_id": command.commandId,
      "orchestration_v2.command_type": command.type,
      "orchestration_v2.source_thread_id": command.sourceThreadId,
      "orchestration_v2.target_thread_id": command.targetThreadId,
      "orchestration_v2.source_point_type": command.sourcePoint.type,
    });

    const sourceProjection = yield* projectionStore
      .getThreadRecords(command.sourceThreadId, [
        "runs",
        ...(command.sourcePoint.type === "checkpoint" ? (["checkpoints"] as const) : []),
        "providerThreads",
        "providerTurns",
        "attempts",
        ...(command.sourcePoint.type === "rewind" || command.sourcePoint.type === "rewind_to_reply"
          ? (["runtimeRequests", "contextTransfers", "subagents", "providerSessions"] as const)
          : []),
      ])
      .pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorProjectionError({
              threadId: command.sourceThreadId,
              cause,
            }),
        ),
      );
    // Read under the source's lock; validate the modes copied here, not an earlier read.
    yield* refuseAboveDispatchModeLimit(command, command.sourceThreadId, sourceProjection.thread);
    if (sourceProjection.thread.deletedAt !== null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.sourceThreadId} was deleted.`,
      });
    }
    // The fork would copy no worktree path and run in the project checkout.
    if (
      command.sideChat === true &&
      orchestrationV2WorktreePending(sourceProjection.thread.worktreePath, sourceProjection.runs)
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.sourceThreadId} has no worktree yet. Start the side chat once its worktree is set up.`,
      });
    }
    if ((yield* findThread(command.targetThreadId)) !== null) {
      return yield* new OrchestratorThreadAlreadyExistsError({
        commandId: command.commandId,
        threadId: command.targetThreadId,
      });
    }

    const { sourcePoint } = command;
    const split = sourcePoint.type === "rewind_to_reply" ? sourcePoint : undefined;
    const sideChatAnchor =
      sourcePoint.type === "assistant_selection" ? sourcePoint.anchor : undefined;
    let sourceRun: OrchestrationV2Run | null;
    if (sourcePoint.type === "assistant_selection") {
      const invalidSelection = (cause: string) =>
        new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause,
        });
      if (command.sideChat !== true) {
        return yield* invalidSelection("An assistant selection requires a side chat.");
      }
      const messages = yield* projectionStore
        .getMessagesById(command.sourceThreadId, [sourcePoint.anchor.messageId])
        .pipe(mapDispatchError(command));
      const reply = messages.get(sourcePoint.anchor.messageId);
      // The selection describes rendered text, whose offsets differ from the stored Markdown.
      if (reply?.role !== "assistant") {
        return yield* invalidSelection("Select an assistant reply from the source thread.");
      }
      sourceRun = sourceProjection.runs.find((run) => run.id === reply.runId) ?? null;
      if (reply.streaming || sourceRun === null || !isStableForkRun(sourceRun)) {
        return yield* invalidSelection("Select an assistant reply from a stable run.");
      }
    } else {
      sourceRun = runForSourcePoint(
        sourceProjection,
        sourcePoint.type === "rewind" || sourcePoint.type === "rewind_to_reply"
          ? { type: "run", runId: sourcePoint.runId }
          : sourcePoint,
      );
    }

    // A side chat may open during the parent's first turn; it starts from a digest instead.
    if (
      sourceRun === null &&
      !(command.sideChat === true && command.sourcePoint.type === "latest_stable")
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `No stable source run was found for fork source ${command.sourcePoint.type}.`,
      });
    }
    if (sourceRun?.checkpointPending === true) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "The source run's checkpoint has not finished.",
      });
    }
    if (sourceRun !== null && !isForkableSourceRunStatus(sourceRun.status)) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: forkableSourceRunStatusError(sourceRun),
      });
    }
    const previousRewind = sourceProjection.thread.contextRewind;
    const invalidRewind = (cause: string) =>
      new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause,
      });
    const now =
      command.sourcePoint.type === "rewind" || split !== undefined
        ? yield* DateTime.now
        : (command.createdAt ?? (yield* DateTime.now));
    let contextArchive: OrchestrationV2AppThread["lineage"]["contextArchive"] =
      command.sourcePoint.type === "rewind" && sourceRun !== null
        ? {
            fromRunOrdinal: (previousRewind?.runOrdinal ?? 0) + 1,
            throughRunOrdinal: sourceRun.ordinal,
          }
        : undefined;
    if (command.sourcePoint.type === "rewind" || split !== undefined) {
      if (
        command.sideChat !== true ||
        sourceRun === null ||
        sourceRun.ordinal <= (previousRewind?.runOrdinal ?? 0)
      ) {
        return yield* invalidRewind("The finished conversation point has changed.");
      }
      const rewindOrdinal = sourceRun.ordinal;
      if (
        split === undefined &&
        (latestStableRun(sourceProjection)?.id !== sourceRun.id ||
          sourceProjection.runs.some(
            (run) => run.ordinal > rewindOrdinal && isHandoffSourceRun(run),
          ))
      ) {
        return yield* invalidRewind("The latest finished conversation point has changed.");
      }
      if (split !== undefined && sourceProjection.runs.some((run) => run.status === "queued")) {
        return yield* invalidRewind("Send or cancel the queued messages before rewinding.");
      }
      if (
        sourceProjection.runs.some(isActiveRun) ||
        sourceProjection.runtimeRequests.some((request) => request.status === "pending") ||
        sourceProjection.contextTransfers.some(
          (transfer) =>
            transfer.type === "merge_back" &&
            transfer.targetThreadId === command.sourceThreadId &&
            transfer.status === "pending",
        ) ||
        (yield* checkpointRollbackPending(command, sourceProjection.thread))
      ) {
        return yield* invalidRewind(
          "Finish the current turn, request, merge, or checkpoint restore before rewinding.",
        );
      }
      if (sourceProjection.subagents.some((task) => isOrchestrationV2WorkActive(task.status))) {
        return yield* invalidRewind("Finish the current background tasks before rewinding.");
      }
      for (const session of sourceProjection.providerSessions) {
        if (yield* sessionHasBackgroundWork(session, sourceProjection.providerThreads)) {
          return yield* invalidRewind(
            "Finish the current provider background work before rewinding.",
          );
        }
      }
    }
    if (command.rewindSummary !== undefined && split === undefined) {
      return yield* invalidRewind("A rewind summary needs a reply to rewind to.");
    }
    const splitRun = split === undefined ? null : sourceRun;
    type ArchivedRun = OrchestrationV2Run & {
      readonly status: NonNullable<OrchestrationV2Run["contextSplitArchivedStatus"]>;
    };
    let suffix: ReadonlyArray<ArchivedRun> = [];
    let splitSource: OrchestrationV2ProviderThread | undefined;
    let splitBoundary: OrchestrationV2ProviderTurn | undefined;
    if (split !== undefined && splitRun !== null) {
      const thread = sourceProjection.thread;
      const { turnItems } = yield* projectionStore
        .getThreadRecords(thread.id, ["turnItems"], {
          turnItemRunIds: [splitRun.id],
          turnItemTypes: ["assistant_message"],
        })
        .pipe(mapDispatchError(command));
      const reply = turnItems.findLast(
        (item) =>
          item.type === "assistant_message" &&
          item.phase !== "commentary" &&
          item.phase !== "partial_answer",
      );
      if (
        splitRun.status !== "completed" ||
        reply?.type !== "assistant_message" ||
        reply.messageId !== split.messageId ||
        reply.streaming ||
        reply.status !== "completed"
      ) {
        return yield* invalidRewind("Choose the final reply of a completed turn.");
      }
      splitSource = providerThreadForRun(sourceProjection, splitRun);
      splitBoundary = providerTurnForRun(sourceProjection, splitRun);
      suffix = sourceProjection.runs.filter(
        (run): run is ArchivedRun =>
          run.ordinal > splitRun.ordinal &&
          (run.status === "completed" ||
            run.status === "failed" ||
            run.status === "interrupted" ||
            run.status === "cancelled"),
      );
      const tip = suffix.findLast(isHandoffSourceRun);
      if (tip === undefined) {
        return yield* invalidRewind("There is no later conversation to move.");
      }
      // The summary must cover every turn that leaves the context, so it has to be the last one.
      if (
        command.rewindSummary !== undefined &&
        (tip.id !== command.rewindSummary.runId || tip.status !== "completed")
      ) {
        return yield* invalidRewind("The conversation changed after the summary was written.");
      }
      if (
        splitSource === undefined ||
        splitSource.id !== thread.activeProviderThreadId ||
        splitSource.providerInstanceId !== thread.modelSelection.instanceId ||
        splitSource.nativeThreadRef?.strength !== "strong" ||
        splitSource.nativeThreadRef.nativeId === null ||
        splitSource.providerSessionId === null ||
        splitSource.goal?.status === "active" ||
        (splitSource.pendingBackgroundTasks?.length ?? 0) > 0 ||
        splitBoundary?.status !== "completed" ||
        reply.providerTurnId !== splitBoundary.id ||
        // Claude records completed turns as weak refs to its resume cursor; the adapter's fork validates it.
        splitBoundary.nativeTurnRef?.nativeId == null ||
        splitBoundary.providerThreadId !== splitSource.id ||
        suffix.some((run) => isHandoffSourceRun(run) && run.providerThreadId !== splitSource?.id)
      ) {
        return yield* invalidRewind(
          "This reply and the later conversation need to share the active provider session and have a native turn boundary.",
        );
      }
      contextArchive = {
        fromRunOrdinal: (previousRewind?.runOrdinal ?? 0) + 1,
        throughRunOrdinal: tip.ordinal,
        splitAfterRunOrdinal: splitRun.ordinal,
      };
      sourceRun = tip;
    }
    const initialSideChatRun = command.sideChat === true && sourcePoint.type === "latest_stable";
    if (
      initialSideChatRun &&
      previousRewind !== undefined &&
      sourceRun !== null &&
      sourceRun.ordinal <= previousRewind.runOrdinal
    ) {
      sourceRun = null;
    }
    const sourceProviderThread =
      sourceRun === null ? undefined : providerThreadForRun(sourceProjection, sourceRun);
    if (command.forkHistoryPolicy === "require_native") {
      if (sourceRun === null) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Native history needs a finished source turn. Wait for one or choose Automatic.",
        });
      }
      const providerInstanceId = sourceRun.providerInstanceId;
      const adapter = yield* providerAdapters
        .get(providerInstanceId)
        .pipe(mapDispatchError(command));
      const capabilities = yield* adapter.getCapabilities().pipe(mapDispatchError(command));
      const sourceOrdinal = sourceRun.ordinal;
      const sourceProviderTurn = providerTurnForRun(sourceProjection, sourceRun);
      yield* commandPolicy
        .decideForkExecution({
          commandId: command.commandId,
          threadId: command.targetThreadId,
          providerInstanceId,
          capabilities,
          sameProvider: true,
          hasStrongNativeSource:
            sourceProviderThread?.nativeThreadRef?.strength === "strong" &&
            sourceProviderTurn !== undefined &&
            (contextArchive === undefined ||
              !sourceProjection.runs.some(
                (run) =>
                  isHandoffSourceRun(run) &&
                  run.ordinal >= contextArchive.fromRunOrdinal &&
                  run.ordinal <= contextArchive.throughRunOrdinal &&
                  run.providerThreadId !== sourceProviderThread.id,
              )),
          sourceRunStatus: sourceRun.status,
          fromSpecificTurn: true,
          sourceBusy:
            sourceProjection.runs.some((run) => run.ordinal > sourceOrdinal && isActiveRun(run)) &&
            !canForkFromBusySource(sourceProviderThread, sourceProviderTurn),
          requireNative: true,
        })
        .pipe(mapDispatchError(command));
    }
    const emitEvent = emit(events, command);
    const transferId = yield* mapDispatchError(command)(
      idAllocator.allocate.contextTransfer({
        sourceThreadId: sourceProjection.thread.id,
        targetThreadId: command.targetThreadId,
        type: "fork",
      }),
    );
    const { targetThread, transfer } = yield* threadForkService
      .plan({
        sourceProjection,
        sourceRun,
        sourceProviderThread,
        sourceTokenUsage:
          sourceRun === null
            ? undefined
            : providerTurnForRun(sourceProjection, sourceRun)?.tokenUsage,
        canonicalSourcePoint:
          sourceRun === null
            ? { threadId: sourceProjection.thread.id }
            : contextSourcePointForRun(sourceProjection, sourceRun),
        transferId,
        targetThreadId: command.targetThreadId,
        ...(command.title === undefined ? {} : { title: command.title }),
        ...(command.sideChat ? { sideChat: true } : {}),
        ...(command.comment === undefined ? {} : { comment: command.comment }),
        forkHistoryPolicy: command.forkHistoryPolicy,
        ...(contextArchive === undefined
          ? {}
          : { contextArchive, title: command.title ?? "Earlier conversation" }),
        ...(sideChatAnchor === undefined ? {} : { sideChatAnchor }),
        createdBy: command.createdBy,
        creationSource: command.creationSource,
        createdAt: now,
      })
      .pipe(mapDispatchError(command));

    if (
      splitRun !== null &&
      splitSource?.providerSessionId != null &&
      splitBoundary !== undefined
    ) {
      const providerSessionId = splitSource.providerSessionId;
      const thread = sourceProjection.thread;
      const modelSelection = thread.modelSelection;
      const selection = yield* providerAdapters
        .get(modelSelection.instanceId)
        .pipe(mapDispatchError(command));
      const capabilities = yield* selection.getCapabilities().pipe(mapDispatchError(command));
      if (!capabilities.threads.canForkThread || !capabilities.threads.canForkFromTurn) {
        return yield* invalidRewind("This provider cannot fork its conversation at a reply.");
      }
      const resolvedRuntimePolicy = yield* runtimePolicy
        .resolve({ thread, modelSelection })
        .pipe(mapDispatchError(command));
      const existingSession = sourceProjection.providerSessions.find(
        (session) => session.id === providerSessionId,
      );
      const session = yield* providerSessions
        .open({
          threadId: thread.id,
          providerSessionId,
          modelSelection,
          runtimePolicy: {
            ...resolvedRuntimePolicy,
            cwd: existingSession?.cwd ?? resolvedRuntimePolicy.cwd,
          },
          ...(existingSession === undefined ? {} : { resumeFromSession: existingSession }),
        })
        .pipe(mapDispatchError(command));

      // Prepare both native histories before committing the split. A failed fork leaves the original usable.
      const forkInput = {
        sourceProviderThread: splitSource,
        modelSelection,
        runtimePolicy: resolvedRuntimePolicy,
      };
      const continuation = yield* session
        .forkThread({
          ...forkInput,
          targetThreadId: thread.id,
          providerTurnId: splitBoundary.id,
          verifyTurnBoundary: true,
          sourceProviderTurns: sourceProjection.providerTurns,
        })
        .pipe(
          Effect.tapError((cause) =>
            Effect.logWarning("The provider could not verify the rewind boundary", {
              threadId: thread.id,
              cause,
            }),
          ),
          Effect.mapError(() =>
            invalidRewind("The provider could not continue the conversation from this reply."),
          ),
        );
      const continuationRef = continuation.nativeThreadRef;
      if (
        continuationRef?.strength !== "strong" ||
        continuationRef.nativeId === null ||
        continuationRef.nativeId === splitSource.nativeThreadRef?.nativeId
      ) {
        return yield* invalidRewind("The provider did not create an independent continuation.");
      }
      const archiveProvider = yield* session
        .forkThread({
          ...forkInput,
          targetThreadId: targetThread.id,
        })
        .pipe(mapDispatchError(command));
      const archiveRef = archiveProvider.nativeThreadRef;
      if (
        archiveRef?.strength !== "strong" ||
        archiveRef.nativeId === null ||
        archiveRef.nativeId === splitSource.nativeThreadRef?.nativeId ||
        archiveRef.nativeId === continuationRef.nativeId
      ) {
        return yield* invalidRewind("The provider did not create two independent conversations.");
      }

      const firstNewRunOrdinal =
        sourceProjection.runs.reduce((max, run) => Math.max(max, run.ordinal), 0) + 1;
      yield* emitEvent({
        type: "thread.metadata-updated",
        threadId: thread.id,
        occurredAt: now,
        payload: {
          ...thread,
          activeProviderThreadId: continuation.id,
          contextSplit: { continuationProviderThreadId: continuation.id, firstNewRunOrdinal },
          updatedAt: now,
        },
      });
      yield* emitEvent({
        type: "provider-thread.updated",
        threadId: thread.id,
        driver: continuation.driver,
        providerInstanceId: continuation.providerInstanceId,
        occurredAt: now,
        payload: {
          ...continuation,
          // Codex forks keep turn ids, so the boundary turn is the head. Claude forks get new
          // message ids and already end at the boundary, so they resume from their own end.
          nativeConversationHeadRef:
            continuation.driver === "codex"
              ? splitBoundary.nativeTurnRef
              : continuation.nativeConversationHeadRef,
          firstRunOrdinal: splitSource.firstRunOrdinal,
          lastRunOrdinal: splitRun.ordinal,
          updatedAt: now,
        },
      });
      for (const run of suffix) {
        yield* emitEvent({
          type: "run.updated",
          threadId: thread.id,
          runId: run.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: {
            ...run,
            status: "rolled_back",
            contextSplitArchivedStatus: run.status,
            completedAt: now,
          },
        });
      }
      yield* emitEvent({
        type: "thread.created",
        threadId: targetThread.id,
        providerInstanceId: targetThread.providerInstanceId,
        occurredAt: now,
        payload: targetThread,
      });
      yield* emitEvent({
        type: "provider-thread.updated",
        threadId: targetThread.id,
        driver: archiveProvider.driver,
        providerInstanceId: archiveProvider.providerInstanceId,
        occurredAt: now,
        payload: { ...archiveProvider, updatedAt: now },
      });
      yield* emitEvent({
        type: "context-transfer.created",
        threadId: targetThread.id,
        providerInstanceId: archiveProvider.providerInstanceId,
        occurredAt: now,
        payload: {
          ...transfer,
          status: "consumed",
          targetProviderInstanceId: archiveProvider.providerInstanceId,
          resolution: { strategy: "native_fork", providerThreadRef: archiveRef },
          error: null,
          consumedAt: now,
        },
      });
      if (command.rewindSummary !== undefined && contextArchive !== undefined) {
        const summaryRunId = command.rewindSummary.runId;
        const turns = suffix.filter(
          (run) => run.id !== summaryRunId && isHandoffSourceRun(run),
        ).length;
        const handoff: OrchestrationV2ContextHandoff = {
          id: yield* mapDispatchError(command)(
            idAllocator.allocate.contextHandoff({
              threadId: thread.id,
              fromProviderInstanceId: splitSource.providerInstanceId,
              toProviderInstanceId: continuation.providerInstanceId,
            }),
          ),
          transferId: null,
          threadId: thread.id,
          targetRunId: summaryRunId,
          fromProviderThreadIds: [splitSource.id],
          toProviderThreadId: continuation.id,
          coveredRunOrdinals: {
            from: splitRun.ordinal + 1,
            to: contextArchive.throughRunOrdinal,
          },
          strategy: "checkpoint_summary",
          status: "ready",
          summaryMessageId: command.rewindSummary.messageId,
          summaryText: contextRewindSummaryModelText({
            turns,
            summary: command.rewindSummary.text,
          }),
          createdByProviderInstanceId: splitSource.providerInstanceId,
          createdAt: now,
          updatedAt: now,
        };
        yield* emitEvent({
          type: "context-handoff.updated",
          threadId: thread.id,
          runId: splitRun.id,
          providerInstanceId: continuation.providerInstanceId,
          occurredAt: now,
          payload: handoff,
        });
        // Placed with the reply it returns to, so it shows beside Earlier conversation.
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: thread.id,
          runId: splitRun.id,
          ...(splitRun.rootNodeId === null ? {} : { nodeId: splitRun.rootNodeId }),
          providerInstanceId: continuation.providerInstanceId,
          occurredAt: now,
          payload: {
            id: idAllocator.derive.runSignalTurnItem({
              runId: summaryRunId,
              signal: "context-rewind-summary",
            }),
            threadId: thread.id,
            runId: splitRun.id,
            nodeId: splitRun.rootNodeId,
            providerThreadId: continuation.id,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: yield* nextTurnItemOrdinal(sourceProjection),
            status: "completed",
            title: contextRewindSummaryTitle(turns),
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "handoff",
            contextHandoffId: handoff.id,
            fromProviderThreadIds: [splitSource.id],
            toProviderThreadId: continuation.id,
            fromProviderInstanceIds: [splitSource.providerInstanceId],
            toProviderInstanceId: continuation.providerInstanceId,
            strategy: "checkpoint_summary",
            summary: command.rewindSummary.text,
          },
        });
      }
      return;
    }

    if (contextArchive !== undefined && sourceRun !== null) {
      yield* emitEvent({
        type: "thread.metadata-updated",
        threadId: command.sourceThreadId,
        providerInstanceId: sourceProjection.thread.providerInstanceId,
        occurredAt: now,
        payload: {
          ...sourceProjection.thread,
          activeProviderThreadId: null,
          contextRewind: {
            runId: sourceRun.id,
            runOrdinal: sourceRun.ordinal,
            archiveThreadId: command.targetThreadId,
            createdAt: DateTime.formatIso(now),
          },
          updatedAt: now,
        },
      });
    }
    yield* emitEvent({
      type: "thread.created",
      threadId: command.targetThreadId,
      providerInstanceId: targetThread.providerInstanceId,
      occurredAt: now,
      payload: targetThread,
    });
    yield* emitEvent({
      type: "context-transfer.created",
      threadId: command.targetThreadId,
      providerInstanceId: transfer.sourceProviderInstanceId ?? targetThread.providerInstanceId,
      occurredAt: now,
      payload: transfer,
    });
  });

  const dispatchThreadMergeBack = Effect.fn("orchestrationV2.dispatch.threadMergeBack")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "thread.merge_back" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) {
    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.command_id": command.commandId,
      "orchestration_v2.command_type": command.type,
      "orchestration_v2.source_thread_id": command.sourceThreadId,
      "orchestration_v2.target_thread_id": command.targetThreadId,
      "orchestration_v2.source_point_type": command.sourcePoint.type,
    });
    const fail = (cause: string) =>
      new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause,
      });

    const sourceProjection = yield* projectionStore
      .getThreadRecords(command.sourceThreadId, [
        "runs",
        "checkpoints",
        "providerThreads",
        "providerTurns",
        "attempts",
        "contextTransfers",
      ])
      .pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorProjectionError({
              threadId: command.sourceThreadId,
              cause,
            }),
        ),
      );
    // The source is unlocked; validate the modes copied here, not an earlier read.
    yield* refuseAboveDispatchModeLimit(command, command.sourceThreadId, sourceProjection.thread);
    const targetProjection = yield* getProjectionWithPendingEvents(command.targetThreadId, events);

    if (
      sourceProjection.thread.lineage.relationshipToParent !== "fork" ||
      sourceProjection.thread.lineage.parentThreadId !== command.targetThreadId
    ) {
      return yield* fail(
        `Thread ${command.sourceThreadId} is not a fork of ${command.targetThreadId}.`,
      );
    }

    // Resolved now, so source turns that finish while this waits in the queue stay out of it.
    const sourceRun = runForSourcePoint(sourceProjection, command.sourcePoint);
    if (sourceRun === null) {
      return yield* fail(
        `No stable source run was found for merge-back source ${command.sourcePoint.type}.`,
      );
    }
    if (sourceRun.checkpointPending === true) {
      return yield* fail("The source run's checkpoint has not finished.");
    }
    if (sourceRun.status !== "completed" && sourceRun.status !== "waiting") {
      return yield* fail(
        `Merge-back source run ${sourceRun.id} is ${sourceRun.status}; only provider-finished runs are supported.`,
      );
    }
    if (providerThreadForRun(sourceProjection, sourceRun) === undefined) {
      return yield* fail(`Merge-back source run ${sourceRun.id} has no provider thread.`);
    }
    const scope = command.scope ?? "additional";
    if (
      scope === "additional" &&
      sourceRun.ordinal <=
        mergeBackIncludedThroughOrdinal({
          target: yield* withConsumedMergeBacks(targetProjection),
          sourceRuns: sourceProjection.runs,
          sourceThreadId: command.sourceThreadId,
          countQueued: true,
        })
    ) {
      return yield* fail(
        "Nothing new since the last Bring back. Bring back all sends the whole side chat again.",
      );
    }

    const forkTransfer = sourceProjection.contextTransfers.findLast(
      (transfer) =>
        transfer.type === "fork" &&
        transfer.sourceThreadId === command.targetThreadId &&
        transfer.targetThreadId === command.sourceThreadId,
    );
    if (forkTransfer === undefined) {
      return yield* fail(
        `No fork transfer exists between ${command.targetThreadId} and ${command.sourceThreadId}.`,
      );
    }

    const now = command.createdAt ?? (yield* DateTime.now);
    const transferId = yield* mapDispatchError(command)(
      idAllocator.allocate.contextTransfer({
        sourceThreadId: command.sourceThreadId,
        targetThreadId: command.targetThreadId,
        type: "merge_back",
      }),
    );
    // dispatchMessage gives its turn this id whether it starts now or queues.
    const targetRunId = idAllocator.derive.run({
      threadId: command.targetThreadId,
      ordinal: nextRunOrdinal(targetProjection),
    });
    yield* emit(
      events,
      command,
    )({
      type: "context-transfer.created",
      threadId: command.targetThreadId,
      providerInstanceId: sourceRun.providerInstanceId,
      occurredAt: now,
      payload: {
        id: transferId,
        type: "merge_back",
        sourceThreadId: command.sourceThreadId,
        targetThreadId: command.targetThreadId,
        sourcePoint: contextSourcePointForRun(sourceProjection, sourceRun),
        basePoint: forkTransfer.sourcePoint,
        sourceProviderInstanceId: sourceRun.providerInstanceId,
        mergeBackScope: scope,
        targetProviderInstanceId: targetProjection.thread.modelSelection.instanceId,
        targetRunId,
        status: "pending",
        resolution: null,
        createdBy: command.createdBy,
        error: null,
        createdAt: now,
        updatedAt: now,
        consumedAt: null,
      },
    });
    yield* dispatchMessage(
      {
        type: "message.dispatch",
        origin: {
          kind: "thread",
          event: "message",
          reply: "not expected",
          title: sourceProjection.thread.title,
          threadId: command.sourceThreadId,
          environmentId: yield* environmentIdentity.getEnvironmentId,
        },
        commandId: command.commandId,
        threadId: command.targetThreadId,
        messageId: MessageId.make(`${command.commandId}:merge-back`),
        text: mergeBackMessageText({
          sideChat: sourceProjection.thread.lineage.sideChat === true,
          title: sourceProjection.thread.title,
          scope,
          throughOrdinal: sourceRun.ordinal,
        }),
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: command.createdBy,
        creationSource: command.creationSource,
        senderThreadId: command.sourceThreadId,
      },
      events,
      effects,
    );
    const createdRun = (yield* Ref.get(events)).some(
      (event) => event.type === "run.created" && event.runId === targetRunId,
    );
    if (!createdRun) {
      return yield* fail(`Thread ${command.targetThreadId} did not accept the merge-back message.`);
    }
  });

  const ensureSteeringMessage = Effect.fn("Orchestrator.ensureSteeringMessage")(function* (
    command: Extract<
      OrchestrationV2Command,
      { readonly type: "message.dispatch" | "queued-message.promote-to-steer" }
    >,
    message: Pick<OrchestrationV2ConversationMessage, "text" | "attachments" | "context">,
  ) {
    if (isNativeMaintenanceCommand(message)) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause:
          message.text.trim().toLowerCase() === "/compact"
            ? "Context compaction must run as a separate turn. Queue it or wait for the active turn to finish."
            : "Signing out must run as a separate turn. Queue it or wait for the active turn to finish.",
      });
    }
    if (parseGoalCommand(message) !== null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause:
          "Goal commands must run as a separate turn. Queue it or wait for the active turn to finish.",
      });
    }
  });

  const dispatchSteerIntoRun = Effect.fn("Orchestrator.dispatchSteerIntoRun")(function* (input: {
    readonly command: Extract<
      OrchestrationV2Command,
      { readonly type: "message.dispatch" | "queued-message.promote-to-steer" }
    >;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>;
    readonly projection: Pick<
      OrchestrationV2ThreadProjection,
      | "runs"
      | "messages"
      | "providerSessions"
      | "providerThreads"
      | "providerTurns"
      | "subagents"
      | "attempts"
      | "nodes"
      | "runtimeRequests"
      | "thread"
      | "turnItems"
    >;
    readonly modelSelection: ModelSelection;
    readonly targetRunId: OrchestrationV2Run["id"];
    readonly messageId: OrchestrationV2ConversationMessage["id"];
    readonly writtenAt?: DateTime.Utc;
    readonly text: string;
    readonly attachments: ReadonlyArray<ChatAttachment>;
    readonly context?: import("@weave/contracts").OrchestrationMessageContext | undefined;
    readonly createdBy: OrchestrationV2ConversationMessage["createdBy"];
    readonly creationSource: OrchestrationV2ConversationMessage["creationSource"];
    readonly origin: import("@weave/contracts").TurnOrigin | undefined;
    readonly scheduledTaskId?: OrchestrationV2ConversationMessage["scheduledTaskId"];
    readonly senderThreadId?: OrchestrationV2ConversationMessage["senderThreadId"];
    readonly linkedSender?: OrchestrationV2ConversationMessage["linkedSender"];
    readonly idleCompaction?: OrchestrationV2ConversationMessage["idleCompaction"];
    readonly delegatedCompletion?: OrchestrationV2ConversationMessage["delegatedCompletion"];
    readonly notification?: OrchestrationV2ConversationMessage["notification"];
    readonly contextCarry?: OrchestrationV2Run["contextCarry"];
    readonly forceRestart: boolean;
  }) {
    const targetRun = input.projection.runs.find((candidate) => candidate.id === input.targetRunId);
    if (targetRun === undefined) {
      return yield* new OrchestratorDispatchError({
        commandId: input.command.commandId,
        commandType: input.command.type,
        cause: `Target run ${input.targetRunId} was not found.`,
      });
    }
    yield* ensureSteeringMessage(input.command, input);
    const targetMessage = input.projection.messages.find(
      (message) => message.id === targetRun.userMessageId,
    );
    if (targetMessage !== undefined && isNativeMaintenanceCommand(targetMessage)) {
      return yield* new OrchestratorDispatchError({
        commandId: input.command.commandId,
        commandType: input.command.type,
        cause:
          targetMessage.text.trim().toLowerCase() === "/compact"
            ? "Wait for context compaction to finish before steering the thread."
            : "Wait for sign-out to finish before steering the thread.",
      });
    }
    const rootNodeId = targetRun.rootNodeId;
    if (rootNodeId === null) {
      return yield* new OrchestratorDispatchError({
        commandId: input.command.commandId,
        commandType: input.command.type,
        cause: `Target run ${targetRun.id} has no root node.`,
      });
    }
    if (targetRun.status !== "running") {
      return yield* new OrchestratorDispatchError({
        commandId: input.command.commandId,
        commandType: input.command.type,
        cause: `Target run ${targetRun.id} is ${targetRun.status} and cannot be steered.`,
      });
    }
    // The run reads as running until its provider stops, but a steer accepted
    // after Stop never reaches the agent.
    if (yield* stopReachedRun(input.command, input.command.threadId, targetRun.id)) {
      return yield* new OrchestratorDispatchError({
        commandId: input.command.commandId,
        commandType: input.command.type,
        cause: `Target run ${targetRun.id} is stopping and cannot be steered.`,
      });
    }
    const providerThread = input.projection.providerThreads.find(
      (candidate) => candidate.id === targetRun.providerThreadId,
    );
    if (providerThread === undefined || providerThread.providerSessionId === null) {
      return yield* new OrchestratorDispatchError({
        commandId: input.command.commandId,
        commandType: input.command.type,
        cause: `Provider thread ${targetRun.providerThreadId} has no active provider session for steering.`,
      });
    }
    const providerSessionId = providerThread.providerSessionId;
    const providerTurn = input.projection.providerTurns.find(
      (candidate) =>
        candidate.runAttemptId === targetRun.activeAttemptId && candidate.status === "running",
    );
    if (providerTurn === undefined) {
      return yield* new OrchestratorDispatchError({
        commandId: input.command.commandId,
        commandType: input.command.type,
        cause: `No running provider turn found for active run ${targetRun.id}.`,
      });
    }
    const sessionOption = yield* providerSessions.get(providerSessionId).pipe(
      Effect.mapError(
        (cause) =>
          new OrchestratorDispatchError({
            commandId: input.command.commandId,
            commandType: input.command.type,
            cause,
          }),
      ),
    );
    if (Option.isNone(sessionOption)) {
      return yield* new OrchestratorDispatchError({
        commandId: input.command.commandId,
        commandType: input.command.type,
        cause: `Provider session ${providerThread.providerSessionId} is not active.`,
      });
    }

    const session = sessionOption.value;
    const now = yield* DateTime.now;
    const emitEvent = emit(input.events, input.command);
    const selectionChanged = !modelSelectionsEqual(targetRun.modelSelection, input.modelSelection);
    const providerInstanceChanged =
      targetRun.providerInstanceId !== input.modelSelection.instanceId;
    const selectionTransition =
      selectionChanged && !providerInstanceChanged
        ? yield* providerAdapters.get(targetRun.providerInstanceId).pipe(
            Effect.flatMap((adapter) =>
              adapter.planSelectionTransition({
                current: targetRun.modelSelection,
                target: input.modelSelection,
                sessionCapabilities: session.providerSession.capabilities,
              }),
            ),
            Effect.mapError(
              (cause) =>
                new OrchestratorProviderAdapterError({
                  commandId: input.command.commandId,
                  providerInstanceId: targetRun.providerInstanceId,
                  cause,
                }),
            ),
          )
        : null;
    if (selectionTransition?.type === "reject") {
      return yield* new OrchestratorDispatchError({
        commandId: input.command.commandId,
        commandType: input.command.type,
        cause: selectionTransition.reason,
      });
    }
    const appendSteeringMessage = Effect.fn("Orchestrator.appendSteeringMessage")(
      function* (messageInput: {
        readonly runId: OrchestrationV2Run["id"];
        readonly nodeId: OrchestrationV2ExecutionNode["id"];
        readonly providerTurnId: typeof providerTurn.id | null;
        readonly providerThreadId: OrchestrationV2ProviderThread["id"];
        readonly providerInstanceId: ProviderInstanceId;
        readonly modelSwitch?: OrchestrationV2ModelSwitch | undefined;
      }) {
        const message: OrchestrationV2ConversationMessage = {
          createdBy: input.createdBy,
          creationSource: input.creationSource,
          origin: input.origin,
          ...(input.delegatedCompletion === undefined
            ? {}
            : { delegatedCompletion: input.delegatedCompletion }),
          ...(input.notification === undefined ? {} : { notification: input.notification }),
          ...(input.scheduledTaskId === undefined
            ? {}
            : { scheduledTaskId: input.scheduledTaskId }),
          ...(input.senderThreadId === undefined ? {} : { senderThreadId: input.senderThreadId }),
          ...(input.linkedSender === undefined ? {} : { linkedSender: input.linkedSender }),
          ...(input.idleCompaction === undefined ? {} : { idleCompaction: input.idleCompaction }),
          id: input.messageId,
          threadId: input.command.threadId,
          runId: messageInput.runId,
          nodeId: messageInput.nodeId,
          role: "user",
          text: input.text,
          attachments: input.attachments,
          ...(input.context ? { context: input.context } : {}),
          streaming: false,
          createdAt: input.writtenAt ?? now,
          updatedAt: now,
        };
        const turnItem: OrchestrationV2TurnItem = {
          createdBy: input.createdBy,
          creationSource: input.creationSource,
          origin: input.origin,
          ...(input.scheduledTaskId === undefined
            ? {}
            : { scheduledTaskId: input.scheduledTaskId }),
          ...(input.senderThreadId === undefined ? {} : { senderThreadId: input.senderThreadId }),
          ...(input.linkedSender === undefined ? {} : { linkedSender: input.linkedSender }),
          ...(input.idleCompaction === undefined ? {} : { idleCompaction: input.idleCompaction }),
          id: idAllocator.derive.userTurnItem({ messageId: input.messageId }),
          threadId: input.command.threadId,
          runId: messageInput.runId,
          nodeId: messageInput.nodeId,
          providerThreadId: messageInput.providerThreadId,
          providerTurnId: messageInput.providerTurnId,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: yield* nextTurnItemOrdinal(input.projection),
          status: "completed",
          title: null,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: "user_message",
          messageId: input.messageId,
          ...(input.delegatedCompletion ? { delegatedCompletion: input.delegatedCompletion } : {}),
          inputIntent:
            input.command.type === "queued-message.promote-to-steer"
              ? "promoted_queued_to_steer"
              : "steer",
          text: input.text,
          attachments: input.attachments,
          ...(input.context ? { context: input.context } : {}),
          ...(messageInput.modelSwitch === undefined
            ? {}
            : { modelSwitch: messageInput.modelSwitch }),
        };
        yield* emitEvent({
          type: "message.updated",
          threadId: input.command.threadId,
          runId: messageInput.runId,
          nodeId: messageInput.nodeId,
          providerInstanceId: messageInput.providerInstanceId,
          occurredAt: now,
          payload: message,
        });
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: input.command.threadId,
          runId: messageInput.runId,
          nodeId: messageInput.nodeId,
          providerInstanceId: messageInput.providerInstanceId,
          occurredAt: now,
          payload: notificationTurnItem(
            turnItem,
            message,
            yield* notificationTasks(input.command.threadId, message, input.projection.subagents),
          ),
        });
      },
    );

    // A selection the provider applies on its next turn joins the running
    // turn as a steer and waits for the next turn. Restarting the turn for it
    // would end the turn's native subagents, which a steer must never do.
    const selectionMustApplyNow =
      selectionChanged &&
      (providerInstanceChanged || selectionTransition?.type !== "apply_on_next_turn");
    const attachmentsNeedRestart =
      input.attachments.length > 0 &&
      session.providerSession.capabilities.turns.activeSteeringAcceptsAttachments === false;
    const steeringPolicy = yield* mapDispatchError(input.command)(
      commandPolicy.decideSteeringExecution({
        commandId: input.command.commandId,
        threadId: input.command.threadId,
        providerInstanceId: targetRun.providerInstanceId,
        capabilities: session.providerSession.capabilities,
        forceRestart: input.forceRestart || selectionMustApplyNow || attachmentsNeedRestart,
      }),
    );

    if (steeringPolicy !== "active_steering" && isOverrideSteer(input.origin)) {
      return yield* new OrchestratorAdvisorySkippedError({
        threadId: input.command.threadId,
        reason: "unsupported",
      });
    }
    if (
      steeringPolicy !== "active_steering" ||
      session.providerSession.capabilities.turns.activeSteeringInterruptsTools === true
    )
      yield* refuseClosingApprovals(input.command, input.projection);
    if (steeringPolicy === "active_steering") {
      const instanceChanged =
        input.projection.thread.providerInstanceId !== input.modelSelection.instanceId;
      // Only a user's steer carries the picker's selection; the adapter applies it to the live turn.
      const steerCarriesSelection =
        input.delegatedCompletion === undefined &&
        input.notification === undefined &&
        !isOverrideSteer(input.origin);
      if (
        steerCarriesSelection &&
        (instanceChanged ||
          !modelSelectionsEqual(input.projection.thread.modelSelection, input.modelSelection))
      ) {
        yield* emitEvent({
          type: instanceChanged ? "thread.provider-switched" : "thread.model-selection-updated",
          threadId: input.command.threadId,
          providerInstanceId: input.modelSelection.instanceId,
          occurredAt: now,
          payload: {
            ...input.projection.thread,
            providerInstanceId: input.modelSelection.instanceId,
            modelSelection: input.modelSelection,
            updatedAt: now,
          },
        });
      }
      yield* appendSteeringMessage({
        runId: targetRun.id,
        nodeId: rootNodeId,
        providerTurnId: providerTurn.id,
        providerThreadId: providerThread.id,
        providerInstanceId: targetRun.providerInstanceId,
      });
      yield* emitEvent({
        type: "run.updated",
        threadId: input.command.threadId,
        runId: targetRun.id,
        providerInstanceId: targetRun.providerInstanceId,
        occurredAt: now,
        payload: {
          ...targetRun,
          inputMessageIds: [
            ...(targetRun.inputMessageIds ?? [targetRun.userMessageId]),
            input.messageId,
          ],
        },
      });
      yield* Ref.update(input.effects, (existing) => [
        ...existing,
        {
          id: `effect:${input.command.commandId}:provider-turn.steer:${providerTurn.id}`,
          commandId: input.command.commandId,
          threadId: input.command.threadId,
          request: {
            type: "provider-turn.steer",
            providerSessionId,
            providerThreadId: providerThread.id,
            providerTurnId: providerTurn.id,
            messageId: input.messageId,
            ...(steerCarriesSelection ? { modelSelection: input.modelSelection } : {}),
            steerFollowUpAfterRunOrdinal: Math.max(
              0,
              ...input.projection.runs.map((run) => run.ordinal),
            ),
          },
        } satisfies PendingOrchestrationEffectV2,
      ]);
      return;
    }

    const currentAttempt = input.projection.attempts.find(
      (candidate) => candidate.id === targetRun.activeAttemptId,
    );
    const currentRootNode = input.projection.nodes.find((candidate) => candidate.id === rootNodeId);
    const attemptOrdinal =
      Math.max(
        0,
        ...input.projection.attempts
          .filter((candidate) => candidate.runId === targetRun.id)
          .map((candidate) => candidate.attemptOrdinal),
      ) + 1;
    const nextAttemptId = idAllocator.derive.runAttempt({
      runId: targetRun.id,
      attemptOrdinal,
    });
    const nextRootNodeId = idAllocator.derive.rootNodeAttempt({
      runId: targetRun.id,
      attemptOrdinal,
    });
    let restartProviderThread = providerThread;
    let restartSessionTransition:
      | {
          readonly type: "replace";
          readonly replacementProviderSessionId: ProviderSessionId;
        }
      | { readonly type: "detach" }
      | null = null;
    let restartHandoff: OrchestrationV2ContextHandoff | null = null;
    let restartTransfer: OrchestrationV2ContextTransfer | null = null;
    const canResumeAcrossInstances =
      providerInstanceChanged &&
      providerThread.nativeThreadRef !== null &&
      (yield* providerSwitchService
        .plan({
          projection: {
            ...input.projection,
            thread: { ...input.projection.thread, modelSelection: targetRun.modelSelection },
          },
          targetModelSelection: input.modelSelection,
        })
        .pipe(mapDispatchError(input.command))).transition.type === "restart_and_resume";
    const requiresProviderThreadHandoff =
      (providerInstanceChanged && !canResumeAcrossInstances) ||
      selectionTransition?.type === "create_with_handoff";
    const requiresProviderSessionRestart =
      canResumeAcrossInstances || selectionTransition?.type === "restart_session";
    if (requiresProviderThreadHandoff) {
      const targetAdapter = yield* providerAdapters.get(input.modelSelection.instanceId).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorProviderAdapterError({
              commandId: input.command.commandId,
              providerInstanceId: input.modelSelection.instanceId,
              cause,
            }),
        ),
      );
      const targetCapabilities = yield* targetAdapter.getCapabilities().pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorProviderAdapterError({
              commandId: input.command.commandId,
              providerInstanceId: input.modelSelection.instanceId,
              cause,
            }),
        ),
      );
      yield* mapDispatchError(input.command)(
        commandPolicy.ensureContextHandoff({
          commandId: input.command.commandId,
          threadId: input.command.threadId,
          providerInstanceId: input.modelSelection.instanceId,
          capabilities: targetCapabilities,
          strategy: "full_thread_summary",
        }),
      );
      const existingTargetProviderThread = rootProviderThreadsForProvider(
        input.projection,
        input.modelSelection.instanceId,
      ).find((candidate) => candidate.id !== providerThread.id);
      const targetProviderSessionId =
        existingTargetProviderThread?.providerSessionId ??
        (yield* mapDispatchError(input.command)(
          providerSessionIdFor({
            adapter: targetAdapter,
            providerInstanceId: input.modelSelection.instanceId,
            threadId: input.command.threadId,
          }),
        ));
      const targetProviderThreadBase: OrchestrationV2ProviderThread =
        existingTargetProviderThread === undefined
          ? {
              id: idAllocator.derive.providerThread({
                driver: targetAdapter.driver,
                nativeThreadId: `pending:${targetRun.id}:attempt:${attemptOrdinal}`,
              }),
              driver: targetAdapter.driver,
              providerInstanceId: input.modelSelection.instanceId,
              providerSessionId: targetProviderSessionId,
              appThreadId: input.command.threadId,
              ownerNodeId: null,
              nativeThreadRef: null,
              nativeConversationHeadRef: null,
              status: "not_loaded",
              firstRunOrdinal: targetRun.ordinal,
              lastRunOrdinal: targetRun.ordinal,
              handoffIds: [],
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
            }
          : {
              ...existingTargetProviderThread,
              providerSessionId: targetProviderSessionId,
              lastRunOrdinal: targetRun.ordinal,
              updatedAt: now,
            };
      const transferId = yield* mapDispatchError(input.command)(
        idAllocator.allocate.contextTransfer({
          sourceThreadId: input.command.threadId,
          targetThreadId: input.command.threadId,
          type: "provider_handoff",
        }),
      );
      const contextBoundary = contextBoundaryOrdinal(input.projection);
      restartHandoff = yield* contextHandoffService
        .prepareProviderHandoff({
          threadId: input.command.threadId,
          targetRunId: targetRun.id,
          transferId,
          fromProviderThreadIds: [providerThread.id],
          toProviderThreadId: targetProviderThreadBase.id,
          fromProviderInstanceId: targetRun.providerInstanceId,
          toProviderInstanceId: input.modelSelection.instanceId,
          coveredRunOrdinals: { from: Math.max(1, contextBoundary), to: targetRun.ordinal },
          strategy: "full_thread_summary",
          items: yield* readHandoffItems(
            input.command.threadId,
            contextBoundary === 0
              ? undefined
              : input.projection.runs
                  .filter((run) => run.ordinal >= contextBoundary)
                  .map((run) => run.id),
          ),
          carry: input.contextCarry ?? { mode: "messages" },
          createdAt: now,
        })
        .pipe(mapDispatchError(input.command));
      restartProviderThread = {
        ...targetProviderThreadBase,
        handoffIds: Array.from(
          new Set([...targetProviderThreadBase.handoffIds, restartHandoff.id]),
        ),
      };
      restartTransfer = {
        id: transferId,
        type: "provider_handoff",
        sourceThreadId: input.command.threadId,
        targetThreadId: input.command.threadId,
        sourcePoint: contextSourcePointForRun(input.projection, targetRun),
        basePoint: null,
        sourceProviderInstanceId: targetRun.providerInstanceId,
        targetProviderInstanceId: input.modelSelection.instanceId,
        targetRunId: targetRun.id,
        status: "consumed",
        resolution: {
          strategy: "portable_context",
          contextHandoffId: restartHandoff.id,
        },
        createdBy: input.createdBy,
        error: null,
        createdAt: now,
        updatedAt: now,
        consumedAt: now,
      };
      restartSessionTransition = { type: "detach" };
    } else if (requiresProviderSessionRestart) {
      const nextProviderSessionId = yield* mapDispatchError(input.command)(
        idAllocator.allocate.providerSession({
          providerInstanceId: input.modelSelection.instanceId,
          threadId: input.command.threadId,
        }),
      );
      restartProviderThread = {
        ...providerThread,
        providerInstanceId: input.modelSelection.instanceId,
        providerSessionId: nextProviderSessionId,
        status: "not_loaded",
        updatedAt: now,
      };
      restartSessionTransition = {
        type: "replace",
        replacementProviderSessionId: nextProviderSessionId,
      };
    }
    const resolvedRuntimePolicy = yield* runtimePolicy
      .resolve({ thread: input.projection.thread, modelSelection: input.modelSelection })
      .pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorDispatchError({
              commandId: input.command.commandId,
              commandType: input.command.type,
              cause,
            }),
        ),
      );
    const checkpointScope = yield* checkpointService
      .prepareRootRunScope({
        threadId: input.command.threadId,
        runId: targetRun.id,
        runOrdinal: targetRun.ordinal,
        rootNodeId: nextRootNodeId,
        providerThreadId: restartProviderThread.id,
        cwd:
          resolvedRuntimePolicy.cwd ??
          input.projection.thread.worktreePath ??
          session.providerSession.cwd,
        createdAt: now,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorDispatchError({
              commandId: input.command.commandId,
              commandType: input.command.type,
              cause,
            }),
        ),
      );
    const { contextCarry: _previousContextCarry, ...targetRunWithoutCarry } = targetRun;
    const restartedRun: OrchestrationV2Run = {
      ...targetRunWithoutCarry,
      providerInstanceId: input.modelSelection.instanceId,
      modelSelection: input.modelSelection,
      providerThreadId: restartProviderThread.id,
      rootNodeId: nextRootNodeId,
      activeAttemptId: nextAttemptId,
      userMessageId: input.messageId,
      inputMessageIds: [input.messageId],
      status: "starting",
      contextHandoffId: restartHandoff?.id ?? targetRun.contextHandoffId,
      ...(input.contextCarry === undefined ? {} : { contextCarry: input.contextCarry }),
    };
    const nextAttempt: OrchestrationV2RunAttempt = {
      id: nextAttemptId,
      runId: targetRun.id,
      attemptOrdinal,
      rootNodeId: nextRootNodeId,
      providerInstanceId: input.modelSelection.instanceId,
      providerThreadId: restartProviderThread.id,
      providerTurnId: null,
      reason: "steering_restart",
      status: "pending",
      startedAt: null,
      completedAt: null,
    };
    const nextRootNode: OrchestrationV2ExecutionNode = {
      id: nextRootNodeId,
      threadId: input.command.threadId,
      runId: targetRun.id,
      parentNodeId: null,
      rootNodeId: nextRootNodeId,
      kind: "root_turn",
      status: "pending",
      countsForRun: true,
      providerThreadId: restartProviderThread.id,
      providerTurnId: null,
      nativeItemRef: null,
      runtimeRequestId: null,
      checkpointScopeId: checkpointScope.id,
      startedAt: null,
      completedAt: null,
    };
    if (currentAttempt !== undefined) {
      yield* emitEvent({
        type: "run-attempt.updated",
        threadId: input.command.threadId,
        runId: targetRun.id,
        nodeId: rootNodeId,
        providerInstanceId: targetRun.providerInstanceId,
        occurredAt: now,
        payload: { ...currentAttempt, status: "superseded", completedAt: now },
      });
    }
    if (currentRootNode !== undefined) {
      yield* emitEvent({
        type: "node.updated",
        threadId: input.command.threadId,
        runId: targetRun.id,
        nodeId: rootNodeId,
        providerInstanceId: targetRun.providerInstanceId,
        occurredAt: now,
        payload: { ...currentRootNode, status: "interrupted", completedAt: now },
      });
    }
    // Cancel pending runtime requests from the superseded attempt in the same commit so an
    // approval clicked before the native interrupt finishes cannot be forwarded to the old turn.
    for (const request of input.projection.runtimeRequests) {
      if (
        request.status !== "pending" ||
        !input.projection.nodes.some(
          (node) => node.id === request.nodeId && node.runId === targetRun.id,
        )
      ) {
        continue;
      }
      yield* emitEvent({
        type: "runtime-request.updated",
        threadId: input.command.threadId,
        runId: targetRun.id,
        nodeId: request.nodeId,
        providerInstanceId: targetRun.providerInstanceId,
        occurredAt: now,
        payload: {
          ...request,
          status: "cancelled",
          resolvedAt: now,
          responseCapability: { type: "not_resumable", reason: "The run was interrupted." },
        },
      });
    }
    if (selectionChanged) {
      yield* emitEvent({
        type: providerInstanceChanged
          ? "thread.provider-switched"
          : "thread.model-selection-updated",
        threadId: input.command.threadId,
        providerInstanceId: input.modelSelection.instanceId,
        occurredAt: now,
        payload: {
          ...input.projection.thread,
          providerInstanceId: input.modelSelection.instanceId,
          modelSelection: input.modelSelection,
          updatedAt: now,
        },
      });
    }
    if (requiresProviderThreadHandoff || requiresProviderSessionRestart) {
      yield* emitEvent({
        type: "provider-thread.updated",
        threadId: input.command.threadId,
        driver: restartProviderThread.driver,
        providerInstanceId: input.modelSelection.instanceId,
        occurredAt: now,
        payload: restartProviderThread,
      });
    }
    if (restartHandoff !== null) {
      yield* emitEvent({
        type: "context-handoff.updated",
        threadId: input.command.threadId,
        runId: targetRun.id,
        providerInstanceId: input.modelSelection.instanceId,
        occurredAt: now,
        payload: restartHandoff,
      });
    }
    if (restartTransfer !== null) {
      yield* emitEvent({
        type: "context-transfer.created",
        threadId: input.command.threadId,
        runId: targetRun.id,
        providerInstanceId: input.modelSelection.instanceId,
        occurredAt: now,
        payload: restartTransfer,
      });
    }
    yield* emitEvent({
      type: "run.updated",
      threadId: input.command.threadId,
      runId: targetRun.id,
      nodeId: nextRootNodeId,
      providerInstanceId: input.modelSelection.instanceId,
      occurredAt: now,
      payload: restartedRun,
    });
    yield* emitEvent({
      type: "run-attempt.created",
      threadId: input.command.threadId,
      runId: targetRun.id,
      nodeId: nextRootNodeId,
      providerInstanceId: input.modelSelection.instanceId,
      occurredAt: now,
      payload: nextAttempt,
    });
    yield* emitEvent({
      type: "node.updated",
      threadId: input.command.threadId,
      runId: targetRun.id,
      nodeId: nextRootNodeId,
      providerInstanceId: input.modelSelection.instanceId,
      occurredAt: now,
      payload: nextRootNode,
    });
    yield* emitEvent({
      type: "checkpoint-scope.created",
      threadId: input.command.threadId,
      runId: targetRun.id,
      nodeId: nextRootNodeId,
      providerInstanceId: input.modelSelection.instanceId,
      occurredAt: now,
      payload: checkpointScope,
    });
    // The restart replaces the run's input, so the wake it was running can no longer be
    // settled at its terminal. Its provider turn was running, so the wake already landed.
    yield* acceptDelegatedCompletionDelivery({
      command: input.command,
      events: input.events,
      projection: input.projection,
      messageId: targetRun.userMessageId,
      now,
    });
    yield* appendSteeringMessage({
      runId: targetRun.id,
      nodeId: nextRootNodeId,
      providerTurnId: null,
      providerThreadId: restartProviderThread.id,
      providerInstanceId: input.modelSelection.instanceId,
      // Measured on the pre-restart projection, so the rewritten run is not its own baseline.
      ...(restartHandoff === null ? modelSwitchSince(input.projection, input.modelSelection) : {}),
    });
    const interruptedAttemptId = targetRun.activeAttemptId;
    if (interruptedAttemptId === null) {
      return yield* new OrchestratorDispatchError({
        commandId: input.command.commandId,
        commandType: input.command.type,
        cause: `Active run ${targetRun.id} has no attempt to interrupt.`,
      });
    }
    yield* Ref.update(input.effects, (existing) => [
      ...existing,
      {
        id: `effect:${input.command.commandId}:provider-turn.restart:${providerTurn.id}`,
        commandId: input.command.commandId,
        threadId: input.command.threadId,
        request: {
          type: "provider-turn.restart",
          providerSessionId,
          providerThreadId: providerThread.id,
          providerTurnId: providerTurn.id,
          interruptedAttemptId,
          runId: targetRun.id,
          ...(restartSessionTransition === null
            ? {}
            : { sessionTransition: restartSessionTransition }),
        },
      } satisfies PendingOrchestrationEffectV2,
    ]);
  });

  // Providers own native subagent conversations; messages cannot target them, and adapters ask questions on the parent.
  const refuseNativeSubagentMessage = Effect.fnUntraced(function* (
    command: Pick<OrchestrationV2Command, "commandId"> & { readonly threadId: ThreadId },
  ) {
    const thread = yield* projectionStore
      .getThread(command.threadId)
      .pipe(
        Effect.mapError(
          (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
        ),
      );
    if (isProviderNativeSubagentThread(thread)) {
      return yield* new OrchestratorSubagentThreadReadOnlyError({
        commandId: command.commandId,
        threadId: command.threadId,
      });
    }
    return thread;
  });

  /**
   * Two windows can hold the same answer in their message boxes, and each checks only its own copy
   * of the thread. Here, where messages are accepted one by one, the second is refused. It reads
   * nothing itself: a copy from before the thread's last compaction is not in `projection`.
   */
  const refuseSentAnswers = Effect.fnUntraced(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
    projection: Pick<OrchestrationV2ThreadProjection, "thread" | "messages" | "runs">,
  ) {
    if (command.createdBy !== "user" || command.origin.kind !== "user") return;
    const questionIds = answersAlreadySent(
      { id: command.messageId, context: command.context, text: command.text },
      projection,
    );
    if (questionIds.length > 0)
      return yield* new OrchestratorAnswersAlreadySentError({
        commandId: command.commandId,
        threadId: command.threadId,
        questionIds,
      });
  });

  /** The run a runtime mode change restarts: any run already committed to running, even before its first provider-turn event. */
  const activeRunForRuntimeModeChange = Effect.fn("Orchestrator.activeRunForRuntimeModeChange")(
    function* (command: Extract<OrchestrationV2Command, { readonly threadId: ThreadId }>) {
      const { run } = yield* projectionStore
        .getRunningTurnContext(command.threadId)
        .pipe(mapDispatchError(command));
      return run;
    },
  );

  /**
   * Sets the runtime mode a message carries on its thread before the message. A running turn
   * restarts with the message, so a wider or a narrower mode takes effect at once.
   */
  const applyRuntimeModeToMessage = Effect.fn("Orchestrator.applyRuntimeModeToMessage")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) {
    if (command.runtimeMode === undefined) return command;
    const thread = yield* projectionStore
      .getThread(command.threadId)
      .pipe(mapDispatchError(command));
    if (command.runtimeMode === thread.runtimeMode) return command;
    if (
      command.expectedRuntimeMode !== undefined &&
      command.expectedRuntimeMode !== thread.runtimeMode
    ) {
      // Pre-commit rejection so ThreadMessageIntake releases any claimed attachment copies.
      return yield* new OrchestratorCommandRejectedError({
        commandId: command.commandId,
        commandType: command.type,
        cause:
          "Another device changed this thread's access level while this message was queued. Review the access level and send again.",
      });
    }
    yield* dispatchThreadMutation(
      {
        type: "thread.runtime-mode.set",
        commandId: command.commandId,
        threadId: command.threadId,
        runtimeMode: command.runtimeMode,
      },
      events,
      effects,
    );
    const running = yield* activeRunForRuntimeModeChange(command);
    if (running === undefined) return command;
    // Drop deliveryIntent so `auto` cannot resolve back to steering or queueing under the old mode.
    const { deliveryIntent: _deliveryIntent, ...withoutDeliveryIntent } = command;
    return {
      ...withoutDeliveryIntent,
      dispatchMode: { type: "restart_active" as const, targetRunId: running.id },
    };
  });

  /**
   * Refuses a message about to close the target thread's waiting approvals, naming the first.
   * Every send that stops, restarts or interrupts a turn passes here as it commits to that. A
   * user's client declines the approvals before it sends, so any still waiting are ones the
   * sender does not know of. A user's restart asks for the turn to stop, approvals included.
   */
  const refuseClosingApprovals = Effect.fn("Orchestrator.refuseClosingApprovals")(function* (
    command: Extract<
      OrchestrationV2Command,
      { readonly type: "message.dispatch" | "queued-message.promote-to-steer" }
    >,
    projection: Pick<OrchestrationV2ThreadProjection, "runtimeRequests">,
  ) {
    const approvals = waitingApprovals(projection.runtimeRequests);
    const first = approvals[0];
    if (first === undefined) return;
    if (
      command.type === "message.dispatch" &&
      command.createdBy === "user" &&
      (command.dispatchMode.type === "restart_active" || command.deliveryIntent === "restart")
    )
      return;
    const { item } = yield* projectionStore
      .getRuntimeResponseContext(command.threadId, first.id)
      .pipe(
        Effect.mapError(
          (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
        ),
      );
    return yield* new OrchestratorApprovalWaitingError({
      commandId: command.commandId,
      threadId: command.threadId,
      action: approvalSummary(item?.type === "approval_request" ? item : undefined),
      count: approvals.length,
    });
  });

  /**
   * Sends a message. One that would close a waiting approval waits its turn in the queue instead,
   * unless an agent asked for that steer or restart, which is refused.
   */
  const dispatchMessage = Effect.fn("Orchestrator.dispatchMessage")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) {
    if (isGoalLookThread(command.threadId) && !isGoalLookMessage(command))
      return yield* new OrchestratorGoalLookClosedError(command);
    const plannedEvents = yield* Ref.get(events);
    const plannedEffects = yield* Ref.get(effects);
    return yield* dispatchMessageAsAsked(command, events, effects).pipe(
      Effect.catchTags({
        OrchestratorApprovalWaitingError: Effect.fnUntraced(function* (error) {
          const { deliveryIntent, ...queued } = command;
          if (
            command.createdBy !== "user" &&
            deliveryIntent !== "auto" &&
            command.dispatchMode.type !== "queue_after_active"
          )
            return yield* error;
          yield* Ref.set(events, plannedEvents);
          yield* Ref.set(effects, plannedEffects);
          return yield* dispatchMessageAsAsked(
            { ...queued, dispatchMode: { type: "queue_after_active" } },
            events,
            effects,
          );
        }),
      }),
    );
  });

  const dispatchMessageAsAsked = Effect.fn("Orchestrator.dispatchMessageAsAsked")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) {
    yield* refuseUnattachedFileReferences(command, command);
    // Below this, the handoff's own description of what it left out can outgrow the stretch.
    if (command.contextCarry?.mode === "recent" && command.contextCarry.tokens < 4_000) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "Carry at least 4,000 recent tokens to another provider.",
      });
    }
    // A compacted thread reads every run and turn item, but attempts, nodes, messages and provider
    // turns only for its recent runs and the runs this command names. An idle compaction reads
    // in full: its busy check below looks for a delegated result's message under any old run.
    let projection = yield* getProjectionWithPendingEvents(
      command.threadId,
      events,
      command.idleCompaction === undefined
        ? {
            keepRunIds: [
              command.manualContinuationOfRunId,
              command.restartContinuationOfRunId,
              command.usageLimitContinuationOfRunId,
              command.steerFollowUpOfRunId,
              ...(command.dispatchMode.type === "steer_active" ||
              command.dispatchMode.type === "restart_active"
                ? [command.dispatchMode.targetRunId]
                : []),
            ].flatMap((runId) => (runId === undefined ? [] : [runId])),
            keepMessageId: command.messageId,
          }
        : undefined,
    );
    yield* refuseSentAnswers(command, projection);
    if (
      command.context?.sideChatRefresh !== undefined ||
      command.context?.sideChatRefreshBefore !== undefined ||
      command.context?.sideChatRefreshAfterArchive !== undefined
    ) {
      const {
        sideChatRefresh: _incomingSnapshot,
        sideChatRefreshBefore: _incomingCutoff,
        sideChatRefreshAfterArchive: _incomingArchive,
        ...context
      } = command.context;
      command = { ...command, context };
    }
    if (command.refreshSideChatContext === true) {
      if (
        command.createdBy !== "user" ||
        command.origin.kind !== "user" ||
        command.freshContext === true ||
        command.manualContinuationOfRunId !== undefined ||
        command.restartContinuationOfRunId !== undefined ||
        command.usageLimitContinuationOfRunId !== undefined ||
        command.idleCompaction !== undefined ||
        command.text.trimStart().startsWith("/")
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause:
            "Newest context can only accompany a regular user prompt in the current conversation.",
        });
      }
      const before =
        projection.thread.lineage.sideChat === true
          ? undefined
          : DateTime.formatIso(yield* DateTime.now);
      const snapshot = yield* projectionStore
        .getSideChatRefresh(
          command.threadId,
          before === undefined
            ? undefined
            : {
                kind: "explicit",
                before,
                freshRunIds: projection.runs
                  .filter((prior) => prior.freshContext === true)
                  .map((prior) => prior.id),
              },
        )
        .pipe(mapDispatchError(command));
      if (snapshot !== undefined) {
        command = {
          ...command,
          context: {
            version: 1,
            records: [],
            ...command.context,
            sideChatRefresh: snapshot,
            sideChatRefreshAfterArchive: projection.thread.contextRewind?.archiveThreadId,
            ...(before === undefined ? {} : { sideChatRefreshBefore: before }),
          },
        };
      }
    }
    if (command.steerFollowUpOfRunId !== undefined) {
      const source = projection.runs.find((run) => run.id === command.steerFollowUpOfRunId);
      if (
        source === undefined ||
        command.dispatchMode.type !== "queue_after_active" ||
        !projection.messages.some(
          (message) => message.id === command.messageId && message.runId === source.id,
        ) ||
        projection.thread.archivedAt !== null ||
        projection.thread.deletedAt !== null ||
        (yield* stopReachedRun(command, command.threadId, source.id))
      ) {
        yield* emit(
          events,
          command,
        )({
          type: "thread.metadata-updated",
          threadId: command.threadId,
          occurredAt: yield* DateTime.now,
          payload: projection.thread,
        });
        return;
      }
    }
    if (yield* isStaleQuestionWake(projection, command.messageId, command.notification)) {
      yield* emit(
        events,
        command,
      )({
        type: "thread.metadata-updated",
        threadId: command.threadId,
        occurredAt: yield* DateTime.now,
        payload: projection.thread,
      });
      return;
    }
    const activeProviderInstanceId = projection.providerThreads.find(
      (candidate) => candidate.id === projection.thread.activeProviderThreadId,
    )?.providerInstanceId;
    // Another provider is handed what ran since it last saw the thread, which can be older than
    // the compaction, so a provider switch reads the whole history.
    if (
      activeProviderInstanceId !== undefined &&
      activeProviderInstanceId !==
        (command.modelSelection ?? projection.thread.modelSelection).instanceId
    ) {
      projection = yield* getProjectionWithPendingEvents(command.threadId, events);
    }
    if (command.manualContinuationOfRunId !== undefined) {
      const source = projection.runs.find((run) => run.id === command.manualContinuationOfRunId);
      const limited = latestRootProviderFailure(source ?? null, projection.turnItems);
      if (
        command.dispatchMode.type !== "start_immediately" ||
        source === undefined ||
        (source.status !== "interrupted" &&
          !(source.status === "failed" && limited?.class === "usage_limit")) ||
        latestExecutedRun(projection.runs)?.id !== source.id ||
        source.ordinal <= (projection.thread.contextRewind?.runOrdinal ?? 0) ||
        projection.thread.archivedAt !== null ||
        projection.thread.deletedAt !== null ||
        projection.runtimeRequests.some((request) => request.status === "pending")
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "This thread can no longer be resumed from that run.",
        });
      }
    }
    if (command.usageLimitContinuationOfRunId !== undefined) {
      const run = usageLimitBlockedRun(projection.runs, projection.turnItems, null);
      const failure = latestRootProviderFailure(run, projection.turnItems);
      const recovery = projection.thread.limitRecovery;
      const now = yield* DateTime.now;
      if (
        run?.id !== command.usageLimitContinuationOfRunId ||
        run.ordinal <= (projection.thread.contextRewind?.runOrdinal ?? 0) ||
        failure?.class !== "usage_limit" ||
        threadShellFromProjection(projection).lastErrorClass !== "usage_limit" ||
        !recovery?.autoResume ||
        recovery.requestId !== command.usageLimitRecoveryRequestId ||
        recovery.runId !== run.id ||
        recovery.resetAt !== failure.resetAt ||
        Date.parse(recovery.resetAt) > DateTime.toEpochMillis(now) ||
        projection.thread.archivedAt !== null ||
        projection.thread.deletedAt !== null ||
        projection.thread.settledOverride === "settled" ||
        projection.thread.providerInstanceId !== run.providerInstanceId ||
        projection.runtimeRequests.some((request) => request.status === "pending") ||
        (projection.thread.snoozedUntil != null &&
          DateTime.toEpochMillis(projection.thread.snoozedUntil) > DateTime.toEpochMillis(now))
      ) {
        yield* emit(
          events,
          command,
        )({
          type: "thread.metadata-updated",
          threadId: command.threadId,
          occurredAt: now,
          payload: {
            ...projection.thread,
            ...(recovery?.autoResume &&
            recovery.requestId === command.usageLimitRecoveryRequestId &&
            recovery.runId === command.usageLimitContinuationOfRunId &&
            projection.thread.snoozedUntil != null &&
            DateTime.toEpochMillis(projection.thread.snoozedUntil) > DateTime.toEpochMillis(now)
              ? { limitRecovery: { ...recovery, requestId: command.commandId } }
              : {}),
          },
        });
        return;
      }
    }

    if (command.restartContinuationOfRunId !== undefined) {
      const source = projection.runs.find((run) => run.id === command.restartContinuationOfRunId);
      if (
        !source ||
        !(
          isRestartContinuationSource(source, projection.providerTurns) ||
          continuationFailedBeforePrompt(source, projection.providerTurns)
        ) ||
        projection.thread.archivedAt !== null ||
        projection.thread.deletedAt !== null ||
        projection.thread.providerInstanceId !== source.providerInstanceId ||
        projection.runs.some(
          (run) =>
            run.id !== source.id &&
            run.status !== "queued" &&
            !cancelledBeforeStart(run) &&
            runRanAfter(run, source),
        ) ||
        (yield* stopReachedRun(command, command.threadId, source.id))
      ) {
        // Preserve the current row so stale automatic deliveries receive an
        // accepted receipt without changing work or repeatedly retrying.
        yield* emit(
          events,
          command,
        )({
          type: "thread.metadata-updated",
          threadId: command.threadId,
          occurredAt: yield* DateTime.now,
          payload: projection.thread,
        });
        return;
      }
    }

    // The service checked idleness before this command; a run or a delegated result that landed
    // since makes the thread busy, and that turn refreshes the cache anyway.
    if (
      command.idleCompaction === "beforeCacheExpires" &&
      projection.runs.some(
        (run) =>
          run.status === "queued" ||
          isActiveRun(run) ||
          (run.delegatedCompletion?.disposition === "open" &&
            run.delegatedCompletion.delivery !== null &&
            !projection.messages.some(
              (message) => message.id === run.delegatedCompletion?.delivery?.messageId,
            )),
      )
    ) {
      yield* emit(
        events,
        command,
      )({
        type: "thread.metadata-updated",
        threadId: command.threadId,
        occurredAt: yield* DateTime.now,
        payload: projection.thread,
      });
      return;
    }

    if (projection.thread.lastVisitedAt === null && !isNativeMaintenanceCommand(command)) {
      const now = yield* DateTime.now;
      // Null keeps imported history read. The first fresh dispatch establishes
      // a read watermark so its completion can be unread on every client.
      // Offset it so a completion in the same millisecond is still unread.
      const event = yield* emit(
        events,
        command,
      )({
        type: "thread.metadata-updated",
        threadId: command.threadId,
        providerInstanceId: projection.thread.providerInstanceId,
        occurredAt: now,
        payload: {
          ...projection.thread,
          lastVisitedAt: DateTime.subtract(now, { milliseconds: 1 }),
        },
      });
      projection = applyToProjection(projection, event);
    }

    const automaticWake =
      command.notification !== undefined || command.delegatedCompletion !== undefined;
    // A run the thread queues for itself continues the task of the run that sent it.
    let continuedTaskId = projection.runs.find((run) =>
      command.restartContinuationOfRunId === undefined
        ? command.senderThreadId === command.threadId && isActiveRun(run)
        : run.id === command.restartContinuationOfRunId,
    )?.delegatedTaskId;
    if (
      continuedTaskId === undefined &&
      automaticWake &&
      projection.thread.lineage.relationshipToParent === "subagent" &&
      projection.thread.lineage.parentThreadId !== null
    ) {
      const taskId =
        latestExecutedRun(projection.runs)?.delegatedTaskId ??
        (projection.thread.forkedFrom?.type === "node"
          ? projection.thread.forkedFrom.nodeId
          : undefined);
      if (taskId !== undefined) {
        const parent = yield* projectionStore
          .getThreadRecords(projection.thread.lineage.parentThreadId, ["subagents"], {
            subagentIds: [taskId],
          })
          .pipe(mapDispatchError(command));
        if (
          parent.subagents.some(
            (task) =>
              task.id === taskId &&
              task.origin === "app_owned" &&
              task.childThreadId === projection.thread.id &&
              task.result === null,
          )
        ) {
          continuedTaskId = taskId;
        }
      }
    }

    if (projection.thread.settledOverride !== null) {
      const now = yield* DateTime.now;
      const thread: OrchestrationV2AppThread = {
        ...projection.thread,
        settledOverride: null,
        settledAt: null,
        settlementStartedAt: null,
        unsettledAt:
          projection.thread.settledOverride === "active"
            ? (projection.thread.unsettledAt ?? null)
            : now,
        updatedAt: now,
      };
      const event = yield* emit(
        events,
        command,
      )({
        type: "thread.unsettled",
        threadId: command.threadId,
        providerInstanceId: thread.providerInstanceId,
        occurredAt: now,
        payload: thread,
      });
      projection = applyToProjection(projection, event);
    }
    // Notifications and completion messages can continue work while the row is snoozed.
    if (
      projection.thread.snoozedUntil != null &&
      !automaticWake &&
      (command.createdBy === "user" || !isIndefiniteThreadSnooze(projection.thread.snoozedUntil))
    ) {
      const now = yield* DateTime.now;
      const thread: OrchestrationV2AppThread = {
        ...projection.thread,
        snoozedUntil: null,
        snoozedAt: null,
        updatedAt: now,
      };
      const event = yield* emit(
        events,
        command,
      )({
        type: "thread.unsnoozed",
        threadId: command.threadId,
        providerInstanceId: thread.providerInstanceId,
        occurredAt: now,
        payload: thread,
      });
      projection = applyToProjection(projection, event);
    }
    const userMessages = projection.messages.filter((message) => message.role === "user");
    // The recent runs of a compacted thread can hold only a `/compact` while an older prompt
    // exists. Every prompt's turn item is loaded; without one, every user message is checked.
    const onlyMaintenanceHistory = [
      ...userMessages,
      ...projection.turnItems.flatMap((item) => (item.type === "user_message" ? [item] : [])),
    ].every(isNativeMaintenanceCommand)
      ? projectionStore
          .getThreadRecords(command.threadId, ["messages"], { messageRoles: ["user"] })
          .pipe(
            // A thread this command creates has no stored messages yet.
            Effect.catchTags({
              ProjectionStoreThreadNotFoundError: () => Effect.succeed({ messages: [] }),
            }),
            Effect.map(({ messages }) => [...messages, ...userMessages]),
            Effect.map((all) => all.length > 0 && all.every(isNativeMaintenanceCommand)),
            mapDispatchError(command),
          )
      : Effect.succeed(false);
    // A thread named before its first message (for example by an MCP launch that tracks an issue)
    // keeps that name instead of a title generated from a terse prompt such as "work on this".
    const seedsUntitledThread =
      command.titleSeed !== undefined &&
      (yield* projectionStore.getMessageCount(command.threadId).pipe(mapDispatchError(command))) ===
        0 &&
      !hasTitleSetBeforeFirstMessage(projection.thread, command.titleSeed);
    const titlesFirstMessage =
      !isNativeMaintenanceCommand(command) &&
      (seedsUntitledThread || (command.createdBy === "user" && (yield* onlyMaintenanceHistory)));
    // An expired login or a spent limit outlasts the title job, so later messages try it again.
    const untitled =
      !titlesFirstMessage &&
      command.createdBy === "user" &&
      !isNativeMaintenanceCommand(command) &&
      projection.thread.titleRegeneration == null &&
      (projection.thread.untitled?.laterTries ?? MAX_LATER_TITLE_TRIES) < MAX_LATER_TITLE_TRIES
        ? projection.thread.untitled
        : null;
    if (titlesFirstMessage || untitled) {
      const now = yield* DateTime.now;
      const thread: OrchestrationV2AppThread = {
        ...projection.thread,
        ...(untitled
          ? { untitled: { ...untitled, laterTries: untitled.laterTries + 1 } }
          : { title: command.titleSeed ?? projection.thread.title }),
        titleRegeneration: { requestId: command.commandId, startedAt: now },
        updatedAt: now,
      };
      const event = yield* emit(
        events,
        command,
      )({
        type: "thread.metadata-updated",
        threadId: command.threadId,
        providerInstanceId: thread.providerInstanceId,
        occurredAt: now,
        payload: thread,
      });
      yield* Ref.update(effects, (existing) => [
        ...existing,
        pendingThreadTitleGenerationEffect(command.commandId, command.threadId, {
          type: "initial",
          messageId: untitled?.messageId ?? command.messageId,
        }),
      ]);
      projection = applyToProjection(projection, event);
    }
    let modelSelection = command.modelSelection ?? projection.thread.modelSelection;
    const sentByUser = messageSender(command) === null;
    let dispatchMode = resolveMessageDispatchIntent(
      projection,
      command.dispatchMode,
      command.deliveryIntent,
      sentByUser,
    );
    let runtimeModeRestartRequired =
      command.runtimeMode !== undefined && dispatchMode.type === "restart_active";
    // Never steer into a running turn whose recorded access level differs from the thread's.
    if (dispatchMode.type === "steer_active") {
      const steerTargetId = dispatchMode.targetRunId;
      const steerTarget = projection.runs.find((run) => run.id === steerTargetId);
      if (
        steerTarget?.runtimeMode !== undefined &&
        steerTarget.runtimeMode !== projection.thread.runtimeMode
      ) {
        dispatchMode = { type: "restart_active", targetRunId: steerTarget.id };
        runtimeModeRestartRequired = true;
      }
    }
    if (dispatchMode.type === "steer_active" || dispatchMode.type === "restart_active") {
      const targetRunId = dispatchMode.targetRunId;
      const target = projection.runs.find((run) => run.id === targetRunId);
      const turn = latestProviderTurnForAttempt(
        projection.providerTurns.filter((candidate) => candidate.nodeId === target?.rootNodeId),
        target?.activeAttemptId,
      );
      // The client may still show a running turn while its completion is being
      // projected. Preserve the submission as a new turn when steering is too late.
      if (
        target !== undefined &&
        (target.status === "completed" ||
          (dispatchMode.type === "restart_active" && !isActiveRun(target)) ||
          ((target.status === "running" || target.status === "waiting") &&
            turn !== undefined &&
            (turn.status === "completed" ||
              (dispatchMode.type === "restart_active" &&
                turn.status !== "pending" &&
                turn.status !== "running"))))
      ) {
        dispatchMode = { type: "start_immediately" };
      }
    }
    // Stop leaves the run reading as running until its provider stops. A plain
    // send in that window queues behind the stopped queue instead of steering
    // text the agent never receives, and like any user send it releases the
    // hold; an explicit steer still fails below.
    if (
      command.deliveryIntent === "auto" &&
      (dispatchMode.type === "steer_active" || dispatchMode.type === "restart_active") &&
      (yield* stopReachedRun(command, command.threadId, dispatchMode.targetRunId))
    ) {
      dispatchMode = { type: "queue_after_active" };
    }
    // An explicit restart that Stop reached has only its start left, so it
    // queues behind the stopping run like any other start.
    if (
      dispatchMode.type === "restart_active" &&
      (yield* stopReachedRun(command, command.threadId, dispatchMode.targetRunId))
    ) {
      dispatchMode = { type: "start_immediately" };
    }
    if (isOverrideSteer(command.origin) && dispatchMode.type !== "steer_active") {
      return yield* new OrchestratorAdvisorySkippedError({
        threadId: command.threadId,
        reason: dispatchMode.type === "restart_active" ? "unsupported" : "idle",
      });
    }
    const freshContext = command.freshContext === true;
    let queuedRunStop:
      | {
          readonly runId: RunId;
          readonly reason: string;
          readonly skipsHeldQueue?: true;
          readonly failOnInterruptError?: true;
        }
      | undefined;
    if (
      (freshContext || command.refreshSideChatContext === true) &&
      (dispatchMode.type === "steer_active" || dispatchMode.type === "restart_active")
    ) {
      if (dispatchMode.type === "restart_active") {
        const targetRunId = dispatchMode.targetRunId;
        const target = projection.runs.find((run) => run.id === targetRunId);
        const targetMessage = projection.messages.find(
          (message) => message.id === target?.userMessageId,
        );
        if (
          target?.status === "running" &&
          (targetMessage === undefined || !isNativeMaintenanceCommand(targetMessage)) &&
          !(yield* stopReachedRun(command, command.threadId, target.id))
        ) {
          // A restart (such as a runtime-mode change) still stops the active turn even when the
          // replacement prompt queues for a fresh context.
          queuedRunStop = {
            runId: target.id,
            reason: STOPPED_TO_SEND_REASON,
            skipsHeldQueue: true,
            ...(runtimeModeRestartRequired ? { failOnInterruptError: true as const } : {}),
          };
        }
      }
      dispatchMode = { type: "queue_after_active" };
    }
    // Another provider could take the message only by restarting the running turn
    // and killing whatever it runs, so unless the sender asked for a restart the
    // message waits for the run to end and starts on its provider.
    if (
      (dispatchMode.type === "steer_active" ||
        (dispatchMode.type === "restart_active" && command.deliveryIntent === "auto")) &&
      command.modelSelection !== undefined
    ) {
      const targetRunId = dispatchMode.targetRunId;
      const target = projection.runs.find((run) => run.id === targetRunId);
      if (target !== undefined && target.providerInstanceId !== command.modelSelection.instanceId) {
        if (
          runtimeModeRestartRequired &&
          target.status === "running" &&
          !(yield* stopReachedRun(command, command.threadId, target.id))
        ) {
          queuedRunStop = {
            runId: target.id,
            reason: STOPPED_TO_SEND_REASON,
            skipsHeldQueue: true,
            failOnInterruptError: true,
          };
        }
        dispatchMode = { type: "queue_after_active" };
      }
    }
    // Native goal commands must not steer an existing turn.
    const parsedGoalCommand = parseGoalCommand(command);
    const goalCommand =
      parsedGoalCommand === null ||
      (yield* goalDriverFor(command, modelSelection.instanceId)) === undefined
        ? null
        : parsedGoalCommand;
    if (goalCommand !== null) {
      // A goal command never joins a running turn. One that starts or ends goal
      // work stops the run and goes first in the queue; the rest wait. A send
      // that asked to be queued (no delivery intent) only queues, and a run
      // that is only finishing or running background work is never stopped.
      const resolvedMode = dispatchMode;
      const target =
        resolvedMode.type === "steer_active" || resolvedMode.type === "restart_active"
          ? projection.runs.find((run) => run.id === resolvedMode.targetRunId)
          : resolvedMode.type === "queue_after_active" && command.deliveryIntent !== undefined
            ? projection.runs.findLast(isLiveRun)
            : undefined;
      if (target !== undefined) {
        const goal = projection.providerThreads.find(
          (candidate) => candidate.id === target.providerThreadId,
        )?.goal;
        const targetMessage = projection.messages.find(
          (message) => message.id === target.userMessageId,
        );
        const requiresRuntimeModeStop =
          runtimeModeRestartRequired || queuedRunStop?.failOnInterruptError === true;
        if (
          isLiveRun(target) &&
          (requiresRuntimeModeStop ||
            (goalCommandStopsActiveRun(goalCommand, goal?.status ?? null) &&
              (targetMessage === undefined || !isNativeMaintenanceCommand(targetMessage)))) &&
          !(yield* stopReachedRun(command, command.threadId, target.id))
        ) {
          queuedRunStop = {
            runId: target.id,
            reason: requiresRuntimeModeStop ? STOPPED_TO_SEND_REASON : "Stopped to apply /goal",
            ...(requiresRuntimeModeStop
              ? { skipsHeldQueue: true as const, failOnInterruptError: true as const }
              : {}),
          };
        }
        dispatchMode = { type: "queue_after_active" };
      }
    }
    if (
      command.notification !== undefined &&
      (command.createdBy !== "agent" ||
        (command.creationSource !== "server" && command.creationSource !== "provider") ||
        (dispatchMode.type !== "queue_after_active" &&
          !(
            command.restartContinuationOfRunId !== undefined &&
            dispatchMode.type === "start_immediately"
          )))
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "Notifications must be server- or provider-created queued messages.",
      });
    }
    let delegatedCompletion: OrchestrationV2ConversationMessage["delegatedCompletion"] | undefined;
    if (command.delegatedCompletion !== undefined) {
      const requestedCompletion = command.delegatedCompletion;
      if (
        command.createdBy !== "agent" ||
        command.creationSource !== "server" ||
        dispatchMode.type !== "queue_after_active"
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Delegated completion delivery must be a server-created queued message.",
        });
      }
      const parentRun = projection.runs.find(
        (candidate) => candidate.id === requestedCompletion.parentRunId,
      );
      const delivery = parentRun?.delegatedCompletion?.delivery;
      if (
        parentRun?.delegatedCompletion?.disposition !== "open" ||
        delivery === null ||
        delivery === undefined ||
        delivery.generation !== requestedCompletion.generation ||
        delivery.messageId !== command.messageId ||
        (projection.messages.some((candidate) => candidate.id === command.messageId) &&
          !isUndeliveredMailboxSteer(projection, command.messageId))
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Delegated completion delivery is no longer dispatchable.",
        });
      }
      delegatedCompletion = {
        parentRunId: requestedCompletion.parentRunId,
        generation: delivery.generation,
        taskIds: delivery.taskIds,
      };
    }
    // A provider that can stop a turn but not restart it with new input runs a
    // restart as the next turn: first in the queue, with the running turn stopped.
    if (dispatchMode.type === "restart_active" && !isNativeMaintenanceCommand(command)) {
      const targetRunId = dispatchMode.targetRunId;
      const target = projection.runs.find((run) => run.id === targetRunId);
      const providerSessionId = projection.providerThreads.find(
        (candidate) => candidate.id === target?.providerThreadId,
      )?.providerSessionId;
      const turns = projection.providerSessions.find((session) => session.id === providerSessionId)
        ?.capabilities.turns;
      const targetMessage = projection.messages.find(
        (message) => message.id === target?.userMessageId,
      );
      const activeTurn = latestProviderTurnForAttempt(
        projection.providerTurns.filter((candidate) => candidate.nodeId === target?.rootNodeId),
        target?.activeAttemptId,
      );
      if (
        target?.status === "running" &&
        (activeTurn === undefined ||
          (turns !== undefined &&
            turns.supportsInterrupt &&
            turns.supportsQueuedMessages &&
            !turns.supportsSteeringByInterruptRestart)) &&
        (targetMessage === undefined || !isNativeMaintenanceCommand(targetMessage)) &&
        !(yield* stopReachedRun(command, command.threadId, target.id))
      ) {
        // The restart replaces the stopped turn, so an older held queue does not hold it.
        queuedRunStop = {
          runId: target.id,
          reason: STOPPED_TO_SEND_REASON,
          skipsHeldQueue: true,
          ...(runtimeModeRestartRequired ? { failOnInterruptError: true as const } : {}),
        };
        dispatchMode = { type: "queue_after_active" };
      }
    }
    // Steer mailbox deliveries, delegated task questions, and command notices
    // into an active goal under the thread lock: queued behind a long turn or a
    // goal run, they are never seen. Never interrupt/restart a turn for one.
    const noticeKind = command.notification?.source.kind;
    const commandNotice = noticeKind === "command" && command.creationSource === "server";
    if (
      !freshContext &&
      (delegatedCompletion !== undefined
        ? delegatedCompletion.taskIds.every(
            (id) =>
              projection.subagents.find((task) => task.id === id)?.completionWake === "always",
          )
        : noticeKind === "delegated_task" || commandNotice)
    ) {
      const active = projection.runs.find((run) => run.status === "running");
      const providerThread = projection.providerThreads.find(
        (row) => row.id === active?.providerThreadId,
      );
      const activeTurn = projection.providerTurns.find(
        (turn) => turn.runAttemptId === active?.activeAttemptId && turn.status === "running",
      );
      const activeMessage = projection.messages.find(
        (message) => message.id === active?.userMessageId,
      );
      if (
        active !== undefined &&
        activeTurn !== undefined &&
        (active.runtimeMode === undefined ||
          active.runtimeMode === projection.thread.runtimeMode) &&
        providerThread?.providerSessionId != null &&
        (!commandNotice || providerThread.goal?.status === "active") &&
        (activeMessage === undefined || !isNativeMaintenanceCommand(activeMessage))
      ) {
        const session = yield* providerSessions
          .get(providerThread.providerSessionId)
          .pipe(Effect.orElseSucceed(() => Option.none()));
        if (
          Option.isSome(session) &&
          session.value.providerSession.capabilities.turns.supportsActiveSteering &&
          session.value.providerSession.capabilities.turns.activeSteeringInterruptsTools !== true &&
          !(yield* stopReachedRun(command, command.threadId, active.id))
        ) {
          dispatchMode = { type: "steer_active", targetRunId: active.id };
        }
      }
    }
    if (
      command.senderThreadId === undefined &&
      command.notification?.source.kind === "delegated_task"
    ) {
      command = { ...command, senderThreadId: command.notification.source.childThreadId };
    }
    const completionSenders = delegatedCompletion?.taskIds.flatMap((id) => {
      const task = projection.subagents.find((candidate) => candidate.id === id);
      return task?.childThreadId == null || sharesReportIn(delegatedCompletion.taskIds, task)
        ? []
        : [task.childThreadId];
    });
    if (command.senderThreadId === undefined && completionSenders?.length === 1) {
      command = { ...command, senderThreadId: completionSenders[0]! };
    }
    const notification =
      command.manualContinuationOfRunId === undefined
        ? command.notification
        : {
            source: { kind: "system" as const },
            outcome: "updated" as const,
            summary: "Resumed thread",
          };
    const dispatchText =
      command.manualContinuationOfRunId !== undefined
        ? ""
        : delegatedCompletion === undefined
          ? command.text
          : delegatedCompletionWakeDetail(delegatedCompletion.taskIds, projection.subagents);
    if (delegatedCompletion !== undefined) {
      const tasks = delegatedCompletion.taskIds.flatMap((id) => {
        const task = projection.subagents.find((candidate) => candidate.id === id);
        return task === undefined ? [] : [task];
      });
      command = {
        ...command,
        origin: {
          kind: "subagent",
          event: tasks.some((task) => task.status === "failed") ? "failed" : "completed",
          title: tasks
            .filter((task) => !sharesReportIn(delegatedCompletion.taskIds, task))
            .map((task) => task.title || "Untitled")
            .join(", "),
          threadId: tasks[0]?.remoteChild?.threadId ?? tasks[0]?.childThreadId ?? command.threadId,
          environmentId:
            tasks[0]?.remoteChild?.environmentId ?? (yield* environmentIdentity.getEnvironmentId),
        },
      };
    }
    const sourcePlanProjection =
      command.sourcePlanRef === undefined
        ? null
        : yield* getProjectionWithPendingEvents(command.sourcePlanRef.threadId, events);
    const sourcePlanArtifact =
      command.sourcePlanRef === undefined
        ? undefined
        : yield* projectionStore
            .getPlan(command.sourcePlanRef.threadId, command.sourcePlanRef.planId)
            .pipe(mapDispatchError(command));
    const sourcePlan = sourcePlanArtifact?.kind === "proposed_plan" ? sourcePlanArtifact : null;
    if (command.sourcePlanRef !== undefined && sourcePlan === null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Proposed plan ${command.sourcePlanRef.planId} does not exist on thread ${command.sourcePlanRef.threadId}.`,
      });
    }
    if (
      sourcePlanProjection !== null &&
      sourcePlanProjection.thread.projectId !== projection.thread.projectId
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Proposed plan ${command.sourcePlanRef?.planId} belongs to a different project.`,
      });
    }
    if (sourcePlan !== null && sourcePlan.status !== "active") {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Proposed plan ${sourcePlan.id} is not active.`,
      });
    }
    const completeSourcePlan = (occurredAt: DateTime.Utc) =>
      sourcePlan === null
        ? Effect.void
        : emit(
            events,
            command,
          )({
            type: "plan.updated",
            threadId: sourcePlan.threadId,
            ...(sourcePlan.runId === null ? {} : { runId: sourcePlan.runId }),
            nodeId: sourcePlan.nodeId,
            occurredAt,
            payload: { ...sourcePlan, status: "completed" },
          });

    let steerWhenReadyRunId: RunId | undefined;
    if (dispatchMode.type === "steer_active") {
      const targetRunId = dispatchMode.targetRunId;
      const target = projection.runs.find((run) => run.id === targetRunId);
      if (
        (target?.status === "preparing" ||
          target?.status === "starting" ||
          (target?.status === "running" &&
            !projection.providerTurns.some(
              (turn) => turn.runAttemptId === target.activeAttemptId && turn.status === "running",
            ))) &&
        !(yield* stopReachedRun(command, command.threadId, target.id))
      ) {
        const adapter = yield* providerAdapters
          .get(target.providerInstanceId)
          .pipe(mapDispatchError(command));
        const capabilities = yield* adapter.getCapabilities().pipe(mapDispatchError(command));
        yield* commandPolicy
          .decideSteeringExecution({
            commandId: command.commandId,
            threadId: command.threadId,
            providerInstanceId: target.providerInstanceId,
            capabilities,
          })
          .pipe(mapDispatchError(command));
        if (sentByUser || !capabilities.turns.activeSteeringInterruptsTools) {
          yield* ensureSteeringMessage(command, command);
          steerWhenReadyRunId = target.id;
        }
        dispatchMode = { type: "queue_after_active" };
      }
    }
    const startsOrQueuesRun =
      dispatchMode.type === "defer_start" ||
      dispatchMode.type === "start_immediately" ||
      dispatchMode.type === "queue_after_active";
    // Ordinary sends can join input held by a shutdown; resumes and native wakes keep their priority.
    const worktreeSetupUnresolved = worktreeSetupPending(projection);
    const continuation =
      command.restartContinuationOfRunId !== undefined ||
      command.manualContinuationOfRunId !== undefined ||
      command.usageLimitContinuationOfRunId !== undefined;
    const sentByUserFromClient =
      !continuation &&
      command.steerFollowUpOfRunId === undefined &&
      command.createdBy === "user" &&
      (command.creationSource === "web" || command.creationSource === "mobile") &&
      command.scheduledTaskId === undefined;
    const lastExecutedRun = latestExecutedRun(projection.runs);
    const startsAfterShutdown =
      !continuation &&
      command.creationSource !== "provider" &&
      (dispatchMode.type === "start_immediately" || dispatchMode.type === "queue_after_active") &&
      !projection.runs.some(isActiveRun) &&
      lastExecutedRun?.status === "interrupted" &&
      !(yield* stopReachedRun(command, command.threadId, lastExecutedRun.id));
    const heldRunsToRelease =
      (startsAfterShutdown ||
        (sentByUserFromClient &&
          (startsOrQueuesRun ||
            (dispatchMode.type === "steer_active" && command.deliveryIntent === "auto")))) &&
      !worktreeSetupUnresolved
        ? releaseHolds(
            projection.runs.filter(
              (run) =>
                run.status === "queued" &&
                run.queueHeld === true &&
                // The user sent another message instead, so a restart's hold still stands.
                run.heldByRestart === undefined,
            ),
          )
        : [];
    const releasedAt = yield* DateTime.now;
    for (const held of heldRunsToRelease) {
      yield* emit(
        events,
        command,
      )({
        type: "run.updated",
        threadId: command.threadId,
        runId: held.id,
        providerInstanceId: held.providerInstanceId,
        occurredAt: releasedAt,
        payload: held,
      });
    }
    if (dispatchMode.type === "steer_active" || dispatchMode.type === "restart_active") {
      yield* ensureGoalCommandSupported(command, command, modelSelection.instanceId);
      yield* dispatchSteerIntoRun({
        command,
        events,
        effects,
        projection,
        modelSelection:
          delegatedCompletion === undefined &&
          notification === undefined &&
          !isOverrideSteer(command.origin)
            ? modelSelection
            : (projection.runs.find((run) => run.id === dispatchMode.targetRunId)?.modelSelection ??
              modelSelection),
        delegatedCompletion,
        ...(notification === undefined ? {} : { notification }),
        targetRunId: dispatchMode.targetRunId,
        messageId: command.messageId,
        text: dispatchText,
        ...(command.context ? { context: command.context } : {}),
        attachments: command.attachments,
        createdBy: command.createdBy,
        creationSource: command.creationSource,
        origin: command.origin,
        ...(command.scheduledTaskId === undefined
          ? {}
          : { scheduledTaskId: command.scheduledTaskId }),
        ...(command.senderThreadId === undefined ? {} : { senderThreadId: command.senderThreadId }),
        ...(command.linkedSender === undefined ? {} : { linkedSender: command.linkedSender }),
        ...(command.idleCompaction === undefined ? {} : { idleCompaction: command.idleCompaction }),
        ...(command.contextCarry === undefined ? {} : { contextCarry: command.contextCarry }),
        forceRestart: dispatchMode.type === "restart_active",
      });
      return;
    }

    const activeProviderThread = dispatchProviderThread(
      projection,
      { ...command, delegatedCompletion },
      freshContext,
    );
    const activeRun = projection.runs.find(isActiveRun);
    // Messages after failed or stopped worktree setup must wait for a worktree,
    // rather than start in the project checkout.
    const latestRun = latestExecutedRun(projection.runs);
    const worktreeMissingRun =
      activeRun === undefined &&
      (dispatchMode.type === "queue_after_active" || dispatchMode.type === "start_immediately") &&
      (latestRun?.status === "failed" || latestRun?.status === "interrupted") &&
      latestRun.workspacePreparation?.type === "worktree" &&
      projection.thread.worktreePath === null
        ? latestRun
        : undefined;
    if (
      activeRun === undefined &&
      worktreeMissingRun === undefined &&
      (dispatchMode.type === "queue_after_active" || dispatchMode.type === "start_immediately")
    ) {
      const setup = yield* worktreeSetupTracker.get(command.threadId);
      if (
        setup?.phase === "running" &&
        setup.stages.some((stage) => stage.id === "agent" && stage.status === "pending")
      ) {
        if (command.onlyWhenIdle)
          return yield* new OrchestratorThreadBusyError({ threadId: command.threadId });
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Wait for worktree setup to finish before sending a message.",
        });
      }
    }
    const queueBehindRun = activeRun ?? worktreeMissingRun ?? heldRunsToRelease[0];
    const pendingMergeBackTransfers = pendingMergeBackTransfersForThread(projection);
    const shouldQueue = queueBehindRun !== undefined && startsOrQueuesRun;
    // Whatever it would wait behind, also a worktree still to be set up, it may not wait here.
    if (shouldQueue && command.onlyWhenIdle)
      return yield* new OrchestratorThreadBusyError({ threadId: command.threadId });
    // An explicit pick queued ahead reaches the thread only when its run starts. A goal or
    // restart command that stops the active run goes first, so nothing queued applies before it.
    // Buffered provider wakes drain output their own provider already produced.
    const incomingMessage = { ...command, delegatedCompletion };
    if (
      shouldQueue &&
      steerWhenReadyRunId === undefined &&
      command.modelSelection === undefined &&
      queuedRunStop === undefined &&
      !followsCurrentConversation(incomingMessage) &&
      !isBufferedProviderNotification(incomingMessage)
    ) {
      modelSelection = queueTailModelSelection(projection);
    }
    yield* ensureGoalCommandSupported(command, command, modelSelection.instanceId);
    if (shouldQueue) {
      if (pendingMergeBackTransfers.length > 0) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Thread ${command.threadId} has a pending merge-back transfer; queued merge-back consumption is not implemented yet.`,
        });
      }
      const queueProviderThread =
        activeProviderThread ??
        projection.providerThreads.find(
          (candidate) => candidate.id === queueBehindRun.providerThreadId,
        );
      if (queueProviderThread === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Active run ${queueBehindRun.id} has no provider thread for queued dispatch.`,
        });
      }
      const now = yield* DateTime.now;
      const ordinal = nextRunOrdinal(projection);
      const runId = idAllocator.derive.run({ threadId: command.threadId, ordinal });
      const targetProviderThread = freshContext
        ? undefined
        : modelSelection.instanceId === queueProviderThread.providerInstanceId
          ? queueProviderThread
          : rootProviderThreadsForProvider(projection, modelSelection.instanceId)[0];
      const queuedAdapter = yield* providerAdapters
        .get(modelSelection.instanceId)
        .pipe(mapDispatchError(command));
      const selectedProviderSession =
        targetProviderThread?.providerSessionId === null ||
        targetProviderThread?.providerSessionId === undefined
          ? undefined
          : projection.providerSessions.find(
              (candidate) => candidate.id === targetProviderThread.providerSessionId,
            );
      const queuedCapabilities =
        selectedProviderSession?.capabilities ??
        (yield* queuedAdapter.getCapabilities().pipe(mapDispatchError(command)));
      yield* mapDispatchError(command)(
        commandPolicy.ensureQueuedMessages({
          commandId: command.commandId,
          threadId: command.threadId,
          providerInstanceId: modelSelection.instanceId,
          capabilities: queuedCapabilities,
        }),
      );
      const queuedProviderThread: OrchestrationV2ProviderThread = targetProviderThread ?? {
        id: idAllocator.derive.providerThread({
          driver: queuedAdapter.driver,
          nativeThreadId: `pending:${runId}`,
        }),
        driver: queuedAdapter.driver,
        providerInstanceId: modelSelection.instanceId,
        providerSessionId: null,
        appThreadId: command.threadId,
        ownerNodeId: null,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "not_loaded",
        firstRunOrdinal: null,
        lastRunOrdinal: null,
        handoffIds: [],
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
      };
      const attemptId = idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 });
      const rootNodeId = idAllocator.derive.rootNode({ runId });
      const checkpointScope =
        queueBehindRun.status === "preparing" || worktreeMissingRun !== undefined
          ? null
          : yield* runtimePolicy.resolve({ thread: projection.thread, modelSelection }).pipe(
              Effect.flatMap((resolvedRuntimePolicy) =>
                checkpointService.prepareRootRunScope({
                  threadId: command.threadId,
                  runId,
                  runOrdinal: ordinal,
                  rootNodeId,
                  providerThreadId: queuedProviderThread.id,
                  cwd:
                    resolvedRuntimePolicy.cwd ??
                    selectedProviderSession?.cwd ??
                    projection.thread.worktreePath ??
                    process.cwd(),
                  createdAt: now,
                }),
              ),
              Effect.mapError(
                (cause) =>
                  new OrchestratorDispatchError({
                    commandId: command.commandId,
                    commandType: command.type,
                    cause,
                  }),
              ),
            );
      const queueIsHeld = projection.runs.some(
        (candidate) =>
          candidate.status === "queued" &&
          candidate.queueHeld === true &&
          // Such a hold is about its own message, so later ones pass it.
          candidate.heldByRestart === undefined,
      );
      // Buffered wakes need a Weave run for output the CLI already started producing.
      // Stop still holds wakes that arrive before the active run settles.
      const wakeSkipsHold =
        !worktreeSetupUnresolved &&
        activeRun !== undefined &&
        queueIsHeld &&
        command.createdBy === "agent" &&
        command.creationSource === "provider" &&
        !(yield* stopReachedRun(command, command.threadId, activeRun.id));
      let steerFollowUpQueuePosition: number | undefined;
      if (
        command.steerFollowUpOfRunId !== undefined &&
        command.steerFollowUpAfterRunOrdinal !== undefined
      ) {
        const afterRunOrdinal = command.steerFollowUpAfterRunOrdinal;
        const steerOrdinal =
          projection.turnItems.find(
            (item) => item.type === "user_message" && item.messageId === command.messageId,
          )?.ordinal ?? -1;
        // Earlier declined steers have newer runs but retain their original turn-item ordinals.
        const earlierSteerMessageIds = new Set(
          projection.turnItems.flatMap((item) =>
            item.type === "user_message" && item.ordinal < steerOrdinal ? [item.messageId] : [],
          ),
        );
        steerFollowUpQueuePosition =
          Math.max(
            0,
            ...projection.runs
              .filter(
                (candidate) =>
                  candidate.status === "queued" &&
                  (candidate.ordinal <= afterRunOrdinal ||
                    earlierSteerMessageIds.has(candidate.userMessageId)),
              )
              .map((candidate) => candidate.queuePosition ?? candidate.ordinal),
          ) + 1;
      }
      const run: OrchestrationV2Run = {
        id: runId,
        threadId: command.threadId,
        ordinal,
        providerInstanceId: modelSelection.instanceId,
        modelSelection,
        providerThreadId: queuedProviderThread.id,
        userMessageId: command.messageId,
        ...(queuedRunStop === undefined ? {} : { inputMessageIds: [command.messageId] }),
        rootNodeId,
        activeAttemptId: attemptId,
        status: "queued",
        ...(steerWhenReadyRunId === undefined ? {} : { steerWhenReadyRunId }),
        ...(worktreeMissingRun !== undefined ||
        (heldRunsToRelease.length === 0 &&
          queueIsHeld &&
          !wakeSkipsHold &&
          queuedRunStop?.skipsHeldQueue !== true)
          ? { queueHeld: true }
          : {}),
        queuePosition:
          queuedRunStop !== undefined
            ? 1
            : (steerFollowUpQueuePosition ??
              Math.max(
                0,
                ...projection.runs
                  .filter((candidate) => candidate.status === "queued")
                  .map((candidate) => candidate.queuePosition ?? candidate.ordinal),
              ) + 1),
        requestedAt: now,
        startedAt: null,
        completedAt: null,
        checkpointId: null,
        contextHandoffId: null,
        ...(command.sourcePlanRef === undefined ? {} : { sourcePlanRef: command.sourcePlanRef }),
        ...(activeRun !== undefined &&
        command.senderThreadId === command.threadId &&
        isContextRewindContinuation(command.origin)
          ? { contextRewindOfRunId: activeRun.id }
          : {}),
        ...(command.restartContinuationOfRunId === undefined
          ? {}
          : { restartContinuationOfRunId: command.restartContinuationOfRunId }),
        ...(command.manualContinuationOfRunId === undefined
          ? {}
          : { manualContinuationOfRunId: command.manualContinuationOfRunId }),
        ...(command.usageLimitContinuationOfRunId === undefined
          ? {}
          : { usageLimitContinuationOfRunId: command.usageLimitContinuationOfRunId }),
        ...(continuedTaskId === undefined ? {} : { delegatedTaskId: continuedTaskId }),
        ...(freshContext ? { freshContext: true } : {}),
        ...(command.contextCarry === undefined ? {} : { contextCarry: command.contextCarry }),
        ...(command.contextCarryExplicit === true ? { contextCarryExplicit: true } : {}),
      };
      const attempt: OrchestrationV2RunAttempt = {
        id: attemptId,
        runId,
        attemptOrdinal: 1,
        rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        providerThreadId: queuedProviderThread.id,
        providerTurnId: null,
        reason: "initial",
        status: "pending",
        startedAt: null,
        completedAt: null,
      };
      const rootNode: OrchestrationV2ExecutionNode = {
        id: rootNodeId,
        threadId: command.threadId,
        runId,
        parentNodeId: null,
        rootNodeId,
        kind: "root_turn",
        status: "pending",
        countsForRun: true,
        providerThreadId: queuedProviderThread.id,
        providerTurnId: null,
        nativeItemRef: null,
        runtimeRequestId: null,
        checkpointScopeId: checkpointScope?.id ?? null,
        startedAt: null,
        completedAt: null,
      };
      const message: OrchestrationV2ConversationMessage = {
        createdBy: command.createdBy,
        creationSource: command.creationSource,
        origin: command.origin,
        ...(command.scheduledTaskId === undefined
          ? {}
          : { scheduledTaskId: command.scheduledTaskId }),
        ...(command.senderThreadId === undefined ? {} : { senderThreadId: command.senderThreadId }),
        ...(command.linkedSender === undefined ? {} : { linkedSender: command.linkedSender }),
        ...(command.idleCompaction === undefined ? {} : { idleCompaction: command.idleCompaction }),
        ...(command.scheduledTaskId !== undefined && command.modelSelection === undefined
          ? { followsThreadSelection: true as const }
          : {}),
        id: command.messageId,
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        role: "user",
        text: dispatchText,
        ...(command.context ? { context: command.context } : {}),
        attachments: command.attachments,
        streaming: false,
        createdAt: now,
        updatedAt: now,
        ...(delegatedCompletion === undefined ? {} : { delegatedCompletion }),
        ...(notification === undefined ? {} : { notification }),
      };
      const emitEvent = emit(events, command);
      if (targetProviderThread === undefined) {
        yield* emitEvent({
          type: "provider-thread.updated",
          threadId: command.threadId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: queuedProviderThread,
        });
      }
      yield* emitEvent({
        type: "run.created",
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: run,
      });
      if (steerFollowUpQueuePosition !== undefined) {
        for (const queued of projection.runs) {
          if (
            queued.status !== "queued" ||
            (queued.queuePosition ?? queued.ordinal) < steerFollowUpQueuePosition
          )
            continue;
          yield* emitEvent({
            type: "run.updated",
            threadId: command.threadId,
            runId: queued.id,
            providerInstanceId: queued.providerInstanceId,
            occurredAt: now,
            payload: { ...queued, queuePosition: (queued.queuePosition ?? queued.ordinal) + 1 },
          });
        }
      }
      yield* completeSourcePlan(now);
      yield* emitEvent({
        type: "run-attempt.created",
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: attempt,
      });
      yield* emitEvent({
        type: "node.updated",
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: rootNode,
      });
      if (checkpointScope !== null) {
        yield* emitEvent({
          type: "checkpoint-scope.created",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: checkpointScope,
        });
      }
      yield* emitEvent({
        type: "message.updated",
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: message,
      });
      const existingItem = projection.turnItems.find(
        (item) => item.type === "user_message" && item.messageId === command.messageId,
      );
      if (existingItem?.type === "user_message") {
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: {
            ...existingItem,
            runId,
            nodeId: rootNodeId,
            providerThreadId: queuedProviderThread.id,
            providerTurnId: null,
            inputIntent: "queued_turn",
            status: "pending",
            startedAt: null,
            completedAt: null,
            updatedAt: now,
          },
        });
      }
      if (queuedRunStop !== undefined) {
        return yield* stopRunForQueuedCommand({
          command,
          events,
          effects,
          projection: yield* getProjectionWithPendingEvents(command.threadId, events),
          queuedRunId: runId,
          targetRunId: queuedRunStop.runId,
          reason: queuedRunStop.reason,
          ...(queuedRunStop.failOnInterruptError ? { failOnInterruptError: true as const } : {}),
          now,
        });
      }
      return;
    }
    const pendingForkTransfer = pendingForkTransferForThread(projection);
    const ordinal = nextRunOrdinal(projection);
    const runId = idAllocator.derive.run({ threadId: command.threadId, ordinal });
    const runMergeBackTransfer = mergeBackTransferForRun(projection, runId);
    const pendingMergeBackSourceThreadIds = new Set(
      pendingMergeBackTransfers.map((transfer) => transfer.sourceThreadId),
    );
    if (runMergeBackTransfer === undefined && pendingMergeBackSourceThreadIds.size > 1) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} has pending merge-back transfers from multiple forks.`,
      });
    }
    const pendingMergeBackTransfer =
      runMergeBackTransfer ?? latestContextTransfer(pendingMergeBackTransfers);
    const supersededMergeBackTransfers =
      runMergeBackTransfer === undefined
        ? pendingMergeBackTransfers.filter(
            (transfer) => transfer.id !== pendingMergeBackTransfer?.id,
          )
        : [];
    const now = yield* DateTime.now;
    const pendingContextCarry = projection.thread.pendingContextCarry;
    const selectionChanged =
      !modelSelectionsEqual(projection.thread.modelSelection, modelSelection) ||
      projection.thread.providerInstanceId !== modelSelection.instanceId;
    if (
      freshContext &&
      (pendingForkTransfer !== undefined || pendingMergeBackTransfer !== undefined)
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "A fresh session can't start while a fork or merge is still being applied.",
      });
    }
    const contextBoundary = freshContext ? ordinal : contextBoundaryOrdinal(projection);
    const latestCompletedRun = projection.runs.findLast((run) => run.status === "completed");
    const latestHandoffRun = projection.runs.findLast(isHandoffSourceRun);
    const legacyImportItems =
      projection.thread.historyOrigin === "v1_import" && contextBoundary === 0
        ? yield* readHandoffItems(command.threadId, [null])
        : [];
    // A provider session may serve several projects; its launch cwd belongs to the process.
    const activeConversationCwd = yield* resolveProviderThreadCwd(
      projection,
      command.threadId,
      activeProviderThread,
      command,
    );
    const isProviderSwitch =
      activeProviderThread !== undefined &&
      activeProviderThread.providerInstanceId !== modelSelection.instanceId;
    // Only a move or a switch compares workspaces; a first send has nothing to compare against.
    const targetWorkspaceCwd =
      activeConversationCwd === undefined && !isProviderSwitch
        ? undefined
        : (projection.thread.worktreePath ??
          (yield* runtimePolicy
            .resolve({ thread: projection.thread, modelSelection })
            .pipe(mapDispatchError(command))).cwd ??
          process.cwd());
    const workspaceChanged =
      activeConversationCwd !== undefined && activeConversationCwd !== targetWorkspaceCwd;
    // Account overlays share native history. Selection commands may already
    // have updated the app thread, so classify against the native thread's owner.
    const providerSwitchPlan = isProviderSwitch
      ? yield* providerSwitchService
          .plan({
            projection: {
              ...projection,
              thread: {
                ...projection.thread,
                modelSelection: {
                  ...projection.thread.modelSelection,
                  instanceId: activeProviderThread.providerInstanceId,
                },
              },
            },
            targetModelSelection: modelSelection,
          })
          .pipe(mapDispatchError(command))
      : null;
    const canResumeAcrossInstances =
      !freshContext &&
      !workspaceChanged &&
      isProviderSwitch &&
      activeProviderThread.nativeThreadRef !== null &&
      providerSwitchPlan?.transition.type === "restart_and_resume";
    let switchTargetProviderThread: OrchestrationV2ProviderThread | undefined;
    if (!workspaceChanged) {
      if (isProviderSwitch && !canResumeAcrossInstances) {
        for (const candidate of rootProviderThreadsForProvider(
          projection,
          modelSelection.instanceId,
        )) {
          const candidateCwd = yield* resolveProviderThreadCwd(
            projection,
            command.threadId,
            candidate,
            command,
          );
          if (candidateCwd === undefined || candidateCwd === targetWorkspaceCwd) {
            switchTargetProviderThread = candidate;
            break;
          }
        }
      } else {
        switchTargetProviderThread = activeProviderThread;
      }
    }
    const isDirectNonSwitchPath =
      pendingForkTransfer === undefined &&
      pendingMergeBackTransfer === undefined &&
      ((!isProviderSwitch && !workspaceChanged) || freshContext);
    const willPrepareLegacyImport = isDirectNonSwitchPath
      ? shouldPrepareLegacyImportHandoff({
          activeProviderThread,
          historyOrigin: projection.thread.historyOrigin,
          hasCompletedRun: latestCompletedRun !== undefined,
          legacyImportItemCount: legacyImportItems.length,
        })
      : (isProviderSwitch || workspaceChanged) &&
        !canResumeAcrossInstances &&
        latestCompletedRun === undefined &&
        !holdsImportedHistory(switchTargetProviderThread) &&
        legacyImportItems.length > 0;
    const directPriorImportCarry =
      willPrepareLegacyImport && pendingContextCarry === undefined
        ? yield* readPriorUndeliveredImportCarry(command.threadId)
        : undefined;
    const directLegacyImportCarry = willPrepareLegacyImport
      ? resolveLegacyImportCarry({
          requestedCarry: command.contextCarry,
          requestedCarryExplicit: command.contextCarryExplicit,
          pendingContextCarry,
          priorUndeliveredCarry: directPriorImportCarry,
        })
      : undefined;
    const directSwitchCarry =
      !freshContext && (isProviderSwitch || workspaceChanged)
        ? resolveLegacyImportCarry({
            requestedCarry: command.contextCarry,
            requestedCarryExplicit: command.contextCarryExplicit,
            pendingContextCarry,
            priorUndeliveredCarry: undefined,
          })
        : undefined;
    const nextPendingContextCarry = resolveNextPendingContextCarry({
      freshContext,
      pendingContextCarry,
      preparingLegacyImport: willPrepareLegacyImport,
      resolvedCarry: willPrepareLegacyImport ? directLegacyImportCarry : directSwitchCarry,
    });
    const pendingCarryChanged = !contextCarriesEqual(pendingContextCarry, nextPendingContextCarry);
    if (selectionChanged || pendingCarryChanged) {
      const { pendingContextCarry: _clearedPendingCarry, ...threadWithoutPendingCarry } =
        projection.thread;
      const event = yield* emit(
        events,
        command,
      )({
        type: !selectionChanged
          ? "thread.metadata-updated"
          : projection.thread.providerInstanceId === modelSelection.instanceId
            ? "thread.model-selection-updated"
            : "thread.provider-switched",
        threadId: command.threadId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: {
          ...threadWithoutPendingCarry,
          ...(nextPendingContextCarry === undefined
            ? {}
            : { pendingContextCarry: nextPendingContextCarry }),
          providerInstanceId: modelSelection.instanceId,
          modelSelection,
          updatedAt: now,
        },
      });
      projection = applyToProjection(projection, event);
    }
    const releasableSessions = uniqueSessions([
      ...projection.providerSessions.filter(
        (session) =>
          providerSwitchPlan?.releaseProviderSessionIds.includes(session.id) &&
          session.status !== "stopped" &&
          session.status !== "error",
      ),
      ...(freshContext ? sessionsReleasedByFreshContext(projection, activeProviderThread) : []),
    ]);
    const sessionsToDetach: Array<OrchestrationV2ProviderSession> = [];
    for (const detaching of releasableSessions) {
      if (yield* sessionHasBackgroundWork(detaching, projection.providerThreads)) {
        // A handoff starts a separate native conversation, so its old session can finish in place.
        if (!freshContext && providerSwitchPlan?.transition.type === "create_with_handoff")
          continue;
        // A schedule has nobody to wait or press Stop; like a queued fresh start, leave it running.
        if (freshContext && command.scheduledTaskId !== undefined) continue;
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: freshContext
            ? "The current session is still running background agents or commands, and a fresh session would end them. Wait for them to finish, or press Stop, then send the message again."
            : "The previous provider is still running background agents or commands, and switching would end them. Wait for them to finish, or press Stop, then send the message again.",
        });
      }
      sessionsToDetach.push(detaching);
    }

    if (
      pendingForkTransfer === undefined &&
      pendingMergeBackTransfer === undefined &&
      ((!isProviderSwitch && !workspaceChanged) || freshContext)
    ) {
      const reusableProviderThread = freshContext ? undefined : activeProviderThread;
      const adapter = yield* providerAdapters.get(modelSelection.instanceId).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorProviderAdapterError({
              commandId: command.commandId,
              providerInstanceId: modelSelection.instanceId,
              cause,
            }),
        ),
      );
      const providerSessionId =
        reusableProviderThread?.providerSessionId ??
        (yield* mapDispatchError(command)(
          providerSessionIdFor({
            adapter,
            providerInstanceId: modelSelection.instanceId,
            threadId: command.threadId,
          }),
        ));
      const providerThreadId =
        reusableProviderThread?.id ??
        idAllocator.derive.providerThread({
          driver: adapter.driver,
          nativeThreadId: `pending:${runId}`,
        });
      const legacyImportHandoff = willPrepareLegacyImport
        ? yield* contextHandoffService
            .prepareLegacyImport({
              threadId: command.threadId,
              targetRunId: runId,
              toProviderThreadId: providerThreadId,
              toProviderInstanceId: modelSelection.instanceId,
              items: legacyImportItems,
              carry: directLegacyImportCarry!,
              createdAt: now,
            })
            .pipe(mapDispatchError(command))
        : null;
      const providerThread: OrchestrationV2ProviderThread =
        reusableProviderThread === undefined
          ? {
              id: providerThreadId,
              driver: adapter.driver,
              providerInstanceId: modelSelection.instanceId,
              providerSessionId,
              appThreadId: command.threadId,
              ownerNodeId: null,
              nativeThreadRef: null,
              nativeConversationHeadRef: null,
              status: "not_loaded",
              firstRunOrdinal: ordinal,
              lastRunOrdinal: ordinal,
              handoffIds: legacyImportHandoff === null ? [] : [legacyImportHandoff.id],
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
            }
          : {
              ...reusableProviderThread,
              providerSessionId,
              lastRunOrdinal: ordinal,
              handoffIds: appendContextHandoffId(
                reusableProviderThread.handoffIds,
                legacyImportHandoff?.id ?? null,
              ),
              updatedAt: now,
            };
      const attemptId = idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 });
      const rootNodeId = idAllocator.derive.rootNode({ runId });
      const checkpointScope =
        dispatchMode.type === "defer_start"
          ? null
          : yield* runtimePolicy
              .resolve({
                thread: projection.thread,
                modelSelection,
              })
              .pipe(
                mapDispatchError(command),
                Effect.flatMap((resolvedRuntimePolicy) =>
                  checkpointService.prepareRootRunScope({
                    threadId: command.threadId,
                    runId,
                    runOrdinal: ordinal,
                    rootNodeId,
                    providerThreadId,
                    cwd:
                      resolvedRuntimePolicy.cwd ?? projection.thread.worktreePath ?? process.cwd(),
                    createdAt: now,
                  }),
                ),
                mapDispatchError(command),
              );
      const run: OrchestrationV2Run = {
        id: runId,
        threadId: command.threadId,
        ordinal,
        providerInstanceId: modelSelection.instanceId,
        modelSelection,
        providerThreadId,
        userMessageId: command.messageId,
        rootNodeId,
        activeAttemptId: attemptId,
        status: dispatchMode.type === "defer_start" ? "preparing" : "starting",
        queuePosition: null,
        requestedAt: now,
        startedAt: null,
        completedAt: null,
        checkpointId: null,
        contextHandoffId: legacyImportHandoff?.id ?? null,
        ...(command.sourcePlanRef === undefined ? {} : { sourcePlanRef: command.sourcePlanRef }),
        ...(command.restartContinuationOfRunId === undefined
          ? {}
          : { restartContinuationOfRunId: command.restartContinuationOfRunId }),
        ...(command.manualContinuationOfRunId === undefined
          ? {}
          : { manualContinuationOfRunId: command.manualContinuationOfRunId }),
        ...(command.usageLimitContinuationOfRunId === undefined
          ? {}
          : { usageLimitContinuationOfRunId: command.usageLimitContinuationOfRunId }),
        ...(dispatchMode.type === "defer_start" && dispatchMode.workspaceStrategy !== undefined
          ? { workspacePreparation: dispatchMode.workspaceStrategy }
          : {}),
        ...(continuedTaskId === undefined ? {} : { delegatedTaskId: continuedTaskId }),
        ...wakeWorkStartedAt(projection, command),
        ...(freshContext ? { freshContext: true } : {}),
        ...(command.contextCarry === undefined ? {} : { contextCarry: command.contextCarry }),
        ...(command.contextCarryExplicit === true ? { contextCarryExplicit: true } : {}),
      };
      const attempt: OrchestrationV2RunAttempt = {
        id: attemptId,
        runId,
        attemptOrdinal: 1,
        rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        providerThreadId,
        providerTurnId: null,
        reason: "initial",
        status: "pending",
        startedAt: null,
        completedAt: null,
      };
      const rootNode: OrchestrationV2ExecutionNode = {
        id: rootNodeId,
        threadId: command.threadId,
        runId,
        parentNodeId: null,
        rootNodeId,
        kind: "root_turn",
        status: "pending",
        countsForRun: true,
        providerThreadId,
        providerTurnId: null,
        nativeItemRef: null,
        runtimeRequestId: null,
        checkpointScopeId: checkpointScope?.id ?? null,
        startedAt: null,
        completedAt: null,
      };
      const message: OrchestrationV2ConversationMessage = {
        createdBy: command.createdBy,
        creationSource: command.creationSource,
        origin: command.origin,
        ...(command.scheduledTaskId === undefined
          ? {}
          : { scheduledTaskId: command.scheduledTaskId }),
        ...(command.senderThreadId === undefined ? {} : { senderThreadId: command.senderThreadId }),
        ...(command.linkedSender === undefined ? {} : { linkedSender: command.linkedSender }),
        ...(command.idleCompaction === undefined ? {} : { idleCompaction: command.idleCompaction }),
        ...(command.scheduledTaskId !== undefined && command.modelSelection === undefined
          ? { followsThreadSelection: true as const }
          : {}),
        id: command.messageId,
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        role: "user",
        text: dispatchText,
        ...(command.context ? { context: command.context } : {}),
        attachments: command.attachments,
        streaming: false,
        createdAt: now,
        updatedAt: now,
        ...(delegatedCompletion === undefined ? {} : { delegatedCompletion }),
        ...(notification === undefined ? {} : { notification }),
      };
      const baseTurnItemOrdinal = yield* nextTurnItemOrdinal(projection);
      const summarizingLegacyImport =
        legacyImportHandoff !== null &&
        legacyImportHandoff.history?.carry?.mode === "summary" &&
        !isCompactionCommandMessage(message) &&
        parseGoalCommand(command) === null;
      const legacyImportTurnItem: OrchestrationV2TurnItem | null =
        legacyImportHandoff === null
          ? null
          : {
              id: idAllocator.derive.runSignalTurnItem({
                runId,
                signal: `context-handoff:${legacyImportHandoff.id}`,
              }),
              threadId: command.threadId,
              runId,
              nodeId: rootNodeId,
              providerThreadId,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: baseTurnItemOrdinal,
              status: summarizingLegacyImport ? "running" : "completed",
              title: "Imported context",
              startedAt: now,
              completedAt: summarizingLegacyImport ? null : now,
              updatedAt: now,
              type: "handoff",
              contextHandoffId: legacyImportHandoff.id,
              fromProviderThreadIds: legacyImportHandoff.fromProviderThreadIds,
              toProviderThreadId: legacyImportHandoff.toProviderThreadId,
              fromProviderInstanceIds: [],
              toProviderInstanceId: modelSelection.instanceId,
              fromModelSelections: [],
              toModel: modelSelection.model,
              strategy: legacyImportHandoff.strategy,
              summary: legacyImportHandoff.summaryText,
              ...handoffItemCarry(legacyImportHandoff),
            };
      const turnItem: OrchestrationV2TurnItem = {
        createdBy: command.createdBy,
        creationSource: command.creationSource,
        origin: command.origin,
        ...(command.scheduledTaskId === undefined
          ? {}
          : { scheduledTaskId: command.scheduledTaskId }),
        ...(command.senderThreadId === undefined ? {} : { senderThreadId: command.senderThreadId }),
        ...(command.linkedSender === undefined ? {} : { linkedSender: command.linkedSender }),
        ...(command.idleCompaction === undefined ? {} : { idleCompaction: command.idleCompaction }),
        id: idAllocator.derive.userTurnItem({ messageId: command.messageId }),
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerThreadId,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: legacyImportTurnItem === null ? baseTurnItemOrdinal : baseTurnItemOrdinal + 1,
        status: "completed",
        title: null,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "user_message",
        messageId: command.messageId,
        ...(delegatedCompletion ? { delegatedCompletion } : {}),
        inputIntent: "turn_start",
        text: dispatchText,
        ...(command.context ? { context: command.context } : {}),
        attachments: command.attachments,
        ...(freshContext ? { freshContext: true } : {}),
        ...(run.contextHandoffId === null ? modelSwitchSince(projection, modelSelection) : {}),
      };
      const preparationTurnItem =
        dispatchMode.type === "defer_start"
          ? workspacePreparationTurnItem({
              id: idAllocator.derive.turnItemFromProviderItem({
                driver: adapter.driver,
                nativeItemId: `workspace-preparation:${runId}`,
              }),
              threadId: command.threadId,
              runId,
              nodeId: rootNodeId,
              providerThreadId,
              ordinal: turnItem.ordinal + 1,
              now,
            })
          : null;
      const emitEvent = emit(events, command);
      yield* emitEvent({
        type: "provider-thread.updated",
        threadId: command.threadId,
        driver: adapter.driver,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: providerThread,
      });
      if (legacyImportHandoff !== null) {
        yield* emitEvent({
          type: "context-handoff.updated",
          threadId: command.threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: legacyImportHandoff,
        });
      }
      yield* emitEvent({
        type: "run.created",
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: run,
      });
      yield* completeSourcePlan(now);
      yield* emitEvent({
        type: "run-attempt.created",
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: attempt,
      });
      yield* emitEvent({
        type: "node.updated",
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: rootNode,
      });
      if (checkpointScope !== null) {
        yield* emitEvent({
          type: "checkpoint-scope.created",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: checkpointScope,
        });
      }
      if (legacyImportTurnItem !== null) {
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: legacyImportTurnItem,
        });
      }
      yield* emitEvent({
        type: "message.updated",
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: message,
      });
      yield* emitEvent({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: notificationTurnItem(
          turnItem,
          message,
          yield* notificationTasks(command.threadId, message, projection.subagents),
        ),
      });
      if (preparationTurnItem !== null) {
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: preparationTurnItem,
        });
      }
      for (const session of sessionsToDetach) {
        if (session.id === providerSessionId) continue;
        yield* emitEvent({
          type: "provider-session.detached",
          threadId: command.threadId,
          driver: session.driver,
          providerInstanceId: session.providerInstanceId,
          occurredAt: now,
          payload: {
            providerSessionId: session.id,
            detachedAt: now,
            reason: FRESH_CONTEXT_DETACH_REASON,
          },
        });
        yield* Ref.update(effects, (existing) => [
          ...existing,
          {
            id: `effect:${command.commandId}:provider-session.detach:${session.id}`,
            commandId: command.commandId,
            threadId: command.threadId,
            request: {
              type: "provider-session.detach",
              providerSessionId: session.id,
              detail: FRESH_CONTEXT_DETACH_REASON,
            },
          } satisfies PendingOrchestrationEffectV2,
        ]);
      }
      const pendingEffect = {
        id: `effect:${command.commandId}:provider-turn.start:${runId}`,
        commandId: command.commandId,
        threadId: command.threadId,
        request: { type: "provider-turn.start", runId },
      } satisfies PendingOrchestrationEffectV2;
      if (dispatchMode.type !== "defer_start") {
        yield* Ref.update(effects, (existing) => [...existing, pendingEffect]);
      }
      return;
    }
    const sourceProjection =
      pendingForkTransfer === undefined
        ? null
        : yield* projectionStore
            .getThreadRecords(pendingForkTransfer.sourceThreadId, [
              "runs",
              "attempts",
              "providerThreads",
              "providerTurns",
            ])
            .pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestratorProjectionError({
                    threadId: pendingForkTransfer.sourceThreadId,
                    cause,
                  }),
              ),
              Effect.map((source) => ({
                ...source,
                runs: restoreArchivedRunsForFork(source.runs, projection.thread.createdAt),
              })),
            );
    const sourceRun =
      pendingForkTransfer?.sourcePoint.runId === undefined || sourceProjection === null
        ? null
        : (sourceProjection.runs.find(
            (candidate) => candidate.id === pendingForkTransfer.sourcePoint.runId,
          ) ?? null);
    const sourceProviderThread =
      sourceProjection === null || sourceRun === null
        ? undefined
        : providerThreadForRun(sourceProjection, sourceRun);
    const sourceProviderTurnId =
      sourceProjection === null || sourceRun === null || sourceRun.activeAttemptId === null
        ? undefined
        : (latestProviderTurnForAttempt(sourceProjection.providerTurns, sourceRun.activeAttemptId)
            ?.id ??
          sourceProjection.attempts.find((candidate) => candidate.id === sourceRun.activeAttemptId)
            ?.providerTurnId ??
          undefined);
    const sideChatFork =
      pendingForkTransfer !== undefined && projection.thread.lineage.sideChat === true;
    const contextArchive = projection.thread.lineage.contextArchive;
    const archiveSpansProviderThreads =
      contextArchive !== undefined &&
      sourceProjection !== null &&
      sourceProjection.runs.some(
        (run) =>
          isHandoffSourceRun(run) &&
          run.ordinal >= contextArchive.fromRunOrdinal &&
          run.ordinal <= contextArchive.throughRunOrdinal &&
          run.providerThreadId !== sourceProviderThread?.id,
      );
    // Opened during the parent's first turn: the digest is the whole context.
    const sideChatWithoutSource =
      sideChatFork && pendingForkTransfer.sourcePoint.runId === undefined;
    if (pendingForkTransfer !== undefined) {
      if (
        pendingForkTransfer.forkHistoryPolicy === "require_native" &&
        (archiveSpansProviderThreads || sourceRun === null || sourceProviderThread === undefined)
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause:
            "The source native history is unavailable. Choose Automatic in the source thread and create a new fork.",
        });
      }
      if (
        contextArchive === undefined &&
        !sideChatWithoutSource &&
        (sourceRun === null || sourceProviderThread === undefined)
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Pending fork transfer ${pendingForkTransfer.id} has no resolvable source provider thread.`,
        });
      }
      if (pendingForkTransfer.sourceProviderInstanceId === null) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Pending fork transfer ${pendingForkTransfer.id} has no source provider.`,
        });
      }
    }

    const adapter = yield* providerAdapters.get(modelSelection.instanceId).pipe(
      Effect.mapError(
        (cause) =>
          new OrchestratorProviderAdapterError({
            commandId: command.commandId,
            providerInstanceId: modelSelection.instanceId,
            cause,
          }),
      ),
    );
    const targetProviderThread = switchTargetProviderThread;
    const providerSessionId =
      (canResumeAcrossInstances ? undefined : targetProviderThread?.providerSessionId) ??
      (yield* mapDispatchError(command)(
        providerSessionIdFor({
          adapter,
          providerInstanceId: modelSelection.instanceId,
          threadId: command.threadId,
        }),
      ));
    const existingProviderSession = projection.providerSessions.find(
      (candidate) => candidate.id === providerSessionId,
    );
    const resolvedRuntimePolicy = yield* runtimePolicy
      .resolve({ thread: projection.thread, modelSelection })
      .pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorDispatchError({
              commandId: command.commandId,
              commandType: command.type,
              cause,
            }),
        ),
      );

    const capabilities = yield* adapter.getCapabilities().pipe(
      Effect.mapError(
        (cause) =>
          new OrchestratorProviderAdapterError({
            commandId: command.commandId,
            providerInstanceId: modelSelection.instanceId,
            cause,
          }),
      ),
    );
    const sourceRunsAfterFork =
      sourceProjection === null
        ? []
        : sourceProjection.runs.filter(
            (candidate) => sourceRun === null || candidate.ordinal > sourceRun.ordinal,
          );
    const forkExecution =
      pendingForkTransfer === undefined || sourceRun === null || archiveSpansProviderThreads
        ? null
        : yield* mapDispatchError(command)(
            commandPolicy.decideForkExecution({
              commandId: command.commandId,
              threadId: command.threadId,
              providerInstanceId: modelSelection.instanceId,
              capabilities,
              sameProvider:
                pendingForkTransfer.sourceProviderInstanceId === modelSelection.instanceId,
              hasStrongNativeSource:
                sourceProviderThread?.nativeThreadRef?.strength === "strong" &&
                (pendingForkTransfer.forkHistoryPolicy !== "require_native" ||
                  sourceProviderTurnId !== undefined),
              sourceRunStatus: sourceRun.status,
              requireNative: pendingForkTransfer.forkHistoryPolicy === "require_native",
              fromSpecificTurn: sourceRun !== null,
              sourceBusy:
                sourceRunsAfterFork.some(isActiveRun) &&
                !canForkFromBusySource(
                  sourceProviderThread,
                  sourceProjection?.providerTurns.find((turn) => turn.id === sourceProviderTurnId),
                ),
            }),
          );
    const canResolveForkNatively = forkExecution === "native_fork";
    const requiresPortableFork =
      forkExecution === "portable_context" || archiveSpansProviderThreads;

    if (canResolveForkNatively) {
      yield* mapDispatchError(command)(
        commandPolicy.ensureNativeFork({
          commandId: command.commandId,
          threadId: command.threadId,
          providerInstanceId: modelSelection.instanceId,
          capabilities,
          fromSpecificTurn: sourceRun !== null,
        }),
      );
    }

    const ensuredProviderThread: OrchestrationV2ProviderThread =
      targetProviderThread === undefined
        ? {
            id: idAllocator.derive.providerThread({
              driver: adapter.driver,
              nativeThreadId: `pending:${runId}`,
            }),
            driver: adapter.driver,
            providerInstanceId: modelSelection.instanceId,
            providerSessionId,
            appThreadId: command.threadId,
            ownerNodeId: null,
            nativeThreadRef: null,
            nativeConversationHeadRef: null,
            status: "not_loaded",
            firstRunOrdinal: ordinal,
            lastRunOrdinal: ordinal,
            handoffIds: [],
            forkedFrom:
              canResolveForkNatively && sourceProviderThread !== undefined
                ? {
                    providerThreadId: sourceProviderThread.id,
                    ...(sourceProviderTurnId === undefined
                      ? {}
                      : { providerTurnId: sourceProviderTurnId }),
                  }
                : null,
            createdAt: now,
            updatedAt: now,
          }
        : {
            ...targetProviderThread,
            providerInstanceId: modelSelection.instanceId,
            providerSessionId,
            updatedAt: now,
          };
    const portableForkItems =
      !requiresPortableFork || sourceProjection === null || sourceRun === null
        ? []
        : contextArchive !== undefined
          ? yield* readInheritedItems(projection.thread)
          : yield* readForkHistoryItems(
              projectionStore,
              sourceProjection,
              sourceRun,
              projection.thread,
            ).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestratorProjectionError({ threadId: sourceProjection.thread.id, cause }),
              ),
            );
    const portableForkHandoff =
      !requiresPortableFork ||
      pendingForkTransfer === undefined ||
      sourceProjection === null ||
      sourceRun === null
        ? null
        : yield* contextHandoffService
            .prepareProviderHandoff({
              threadId: command.threadId,
              sourceThreadId:
                contextArchive === undefined ? sourceProjection.thread.id : projection.thread.id,
              targetRunId: runId,
              transferId: pendingForkTransfer.id,
              fromProviderThreadIds:
                sourceProviderThread === undefined ? [] : [sourceProviderThread.id],
              toProviderThreadId: ensuredProviderThread.id,
              fromProviderInstanceId: sourceRun.providerInstanceId,
              toProviderInstanceId: modelSelection.instanceId,
              coveredRunOrdinals: visibleDeltaRunOrdinals(sourceProjection, portableForkItems),
              strategy: "full_thread_summary",
              items: portableForkItems,
              createdAt: now,
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestratorDispatchError({
                    commandId: command.commandId,
                    commandType: command.type,
                    cause,
                  }),
              ),
            );
    const parentRewindOrdinal = sourceProjection?.thread.contextRewind?.runOrdinal;
    const canIncludeLiveParentTurns =
      sideChatWithoutSource &&
      sourceProjection !== null &&
      sourceRunsAfterFork.length > 0 &&
      contextArchive === undefined &&
      (parentRewindOrdinal === undefined ||
        (yield* projectionStore
          .getForkSourceRewindOrdinal(sourceProjection.thread.id, projection.thread.id)
          .pipe(mapDispatchError(command))) === parentRewindOrdinal);
    // Without a source run the digest covers the parent's whole history: inherited fork rows
    // first, so the cap truncates them first, then imported and run items.
    const sideChatParentRunIds = [
      // Only a chat without a finished source turn starts from the current transcript.
      // Queued messages have not reached the main thread yet.
      ...(canIncludeLiveParentTurns
        ? sourceRunsAfterFork
            .filter((run) => run.status !== "queued" && run.ordinal > (parentRewindOrdinal ?? 0))
            .map((run) => run.id)
        : []),
      ...(sourceRun === null &&
      sourceProjection?.thread.historyOrigin === "v1_import" &&
      sourceProjection.thread.contextRewind === undefined
        ? [null]
        : []),
    ];
    const sideChatParentItems =
      !sideChatFork || sourceProjection === null || contextArchive !== undefined
        ? []
        : [
            ...(sideChatWithoutSource && sourceProjection.thread.contextRewind === undefined
              ? yield* readInheritedItems(sourceProjection.thread)
              : []),
            // The fork point's history is the side chat's own, but not what its parent did later.
            ...(sideChatParentRunIds.length === 0 ||
            sourceProjection.thread.homeProfileId !== projection.thread.homeProfileId
              ? []
              : visibleConversationItems(
                  sourceProjection,
                  yield* readHandoffItems(sourceProjection.thread.id, sideChatParentRunIds),
                )),
          ];
    // The framing note goes in even when the parent has no activity after the fork point.
    const sideChatContextHandoff =
      !sideChatFork ||
      pendingForkTransfer === undefined ||
      sourceProjection === null ||
      contextArchive !== undefined
        ? null
        : yield* contextHandoffService
            .prepareSideChatContext({
              threadId: command.threadId,
              parentThreadId: sourceProjection.thread.id,
              targetRunId: runId,
              transferId: pendingForkTransfer.id,
              toProviderThreadId: ensuredProviderThread.id,
              fromProviderInstanceId:
                pendingForkTransfer.sourceProviderInstanceId ?? modelSelection.instanceId,
              toProviderInstanceId: modelSelection.instanceId,
              coveredRunOrdinals: visibleDeltaRunOrdinals(sourceProjection, sideChatParentItems),
              parentItems: sideChatParentItems,
              selectedText: projection.thread.lineage.sideChatAnchor?.text,
              createdAt: now,
            })
            .pipe(mapDispatchError(command));
    const requiresFullProviderSwitchContext =
      isProviderSwitch && pendingMergeBackTransfer !== undefined;
    const targetLastCompletedRun =
      targetProviderThread === undefined
        ? undefined
        : lastDeliveredRunForProviderThread(projection, targetProviderThread.id);
    const providerSwitchCoveredRuns =
      (!isProviderSwitch && !workspaceChanged) ||
      canResumeAcrossInstances ||
      latestHandoffRun === undefined
        ? []
        : projection.runs.filter(
            (run) =>
              isHandoffSourceRun(run) &&
              run.ordinal >= contextBoundary &&
              run.ordinal >
                (requiresFullProviderSwitchContext ? 0 : (targetLastCompletedRun?.ordinal ?? 0)) &&
              run.ordinal <= latestHandoffRun.ordinal,
          );
    const providerSwitchNeedsFullContext =
      targetProviderThread === undefined ||
      targetProviderThread.nativeThreadRef === null ||
      requiresFullProviderSwitchContext;
    const providerSwitchItems =
      providerSwitchCoveredRuns.length === 0
        ? []
        : [
            ...(providerSwitchNeedsFullContext && contextBoundary === 0
              ? yield* readInheritedItems(projection.thread)
              : []),
            ...(latestCompletedRun !== undefined && providerSwitchNeedsFullContext
              ? legacyImportItems
              : []),
            ...(yield* readHandoffItems(
              command.threadId,
              providerSwitchCoveredRuns.map((run) => run.id),
            )),
          ];
    const needsProviderSwitchHandoff =
      providerSwitchCoveredRuns.length > 0 && latestHandoffRun !== undefined;
    if (needsProviderSwitchHandoff) {
      yield* mapDispatchError(command)(
        commandPolicy.ensureContextHandoff({
          commandId: command.commandId,
          threadId: command.threadId,
          providerInstanceId: modelSelection.instanceId,
          capabilities,
          strategy: providerSwitchNeedsFullContext ? "full_thread_summary" : "delta_context",
        }),
      );
    }
    const providerSwitchTransferId = !needsProviderSwitchHandoff
      ? null
      : yield* mapDispatchError(command)(
          idAllocator.allocate.contextTransfer({
            sourceThreadId: command.threadId,
            targetThreadId: command.threadId,
            type: "provider_handoff",
          }),
        );
    const providerSwitchHandoff =
      providerSwitchTransferId === null || latestHandoffRun === undefined
        ? null
        : yield* contextHandoffService
            .prepareProviderHandoff({
              threadId: command.threadId,
              targetRunId: runId,
              transferId: providerSwitchTransferId,
              fromProviderThreadIds: Array.from(
                new Set(
                  providerSwitchCoveredRuns.flatMap((run) =>
                    run.providerThreadId === null ? [] : [run.providerThreadId],
                  ),
                ),
              ),
              toProviderThreadId: ensuredProviderThread.id,
              fromProviderInstanceId: latestHandoffRun.providerInstanceId,
              toProviderInstanceId: modelSelection.instanceId,
              coveredRunOrdinals: {
                from: providerSwitchCoveredRuns[0]!.ordinal,
                to: providerSwitchCoveredRuns.at(-1)!.ordinal,
              },
              strategy: providerSwitchNeedsFullContext
                ? "full_thread_summary"
                : "delta_since_target_last_seen",
              items: providerSwitchItems,
              // Callers that send no choice cannot be asked again, so they carry messages first.
              ...(isProviderSwitch || workspaceChanged
                ? { carry: directSwitchCarry ?? { mode: "messages" } }
                : {}),
              createdAt: now,
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestratorDispatchError({
                    commandId: command.commandId,
                    commandType: command.type,
                    cause,
                  }),
              ),
            );
    const legacyImportRecoveryHandoff =
      willPrepareLegacyImport && !holdsImportedHistory(ensuredProviderThread)
        ? yield* contextHandoffService
            .prepareLegacyImport({
              threadId: command.threadId,
              targetRunId: runId,
              toProviderThreadId: ensuredProviderThread.id,
              toProviderInstanceId: modelSelection.instanceId,
              items: legacyImportItems,
              carry: directLegacyImportCarry!,
              createdAt: now,
            })
            .pipe(mapDispatchError(command))
        : null;
    const providerThread: OrchestrationV2ProviderThread = {
      ...ensuredProviderThread,
      status: "active",
      firstRunOrdinal: ensuredProviderThread.firstRunOrdinal ?? ordinal,
      lastRunOrdinal: ordinal,
      handoffIds: [
        ...ensuredProviderThread.handoffIds,
        ...[
          portableForkHandoff,
          sideChatContextHandoff,
          providerSwitchHandoff,
          legacyImportRecoveryHandoff,
        ].flatMap((handoff) => (handoff === null ? [] : [handoff.id])),
      ],
      updatedAt: now,
    };

    const attemptId = idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 });
    const rootNodeId = idAllocator.derive.rootNode({ runId });
    const emitEvent = emit(events, command);
    if (pendingMergeBackTransfer !== undefined) {
      yield* mapDispatchError(command)(
        commandPolicy.ensureContextHandoff({
          commandId: command.commandId,
          threadId: command.threadId,
          providerInstanceId: modelSelection.instanceId,
          capabilities,
          strategy: "fork_delta_context",
        }),
      );
    }
    const mergeBack =
      pendingMergeBackTransfer === undefined
        ? null
        : yield* prepareMergeBackHandoff(
            {
              transfer: pendingMergeBackTransfer,
              target: projection,
              targetRunId: runId,
              toProviderThreadId: providerThread.id,
              toProviderInstanceId: modelSelection.instanceId,
              now,
            },
            command,
          );
    const mergeBackSourceRun = mergeBack?.sourceRun ?? null;
    const mergeBackHandoff = mergeBack?.handoff ?? null;
    // A deferred start gets its scope from prepared-run.release, in the prepared checkout.
    const checkpointScope =
      dispatchMode.type === "defer_start"
        ? null
        : yield* checkpointService
            .prepareRootRunScope({
              threadId: command.threadId,
              runId,
              runOrdinal: ordinal,
              rootNodeId,
              providerThreadId: providerThread.id,
              cwd:
                resolvedRuntimePolicy.cwd ??
                existingProviderSession?.cwd ??
                projection.thread.worktreePath ??
                process.cwd(),
              createdAt: now,
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestratorDispatchError({
                    commandId: command.commandId,
                    commandType: command.type,
                    cause,
                  }),
              ),
            );
    const run: OrchestrationV2Run = {
      id: runId,
      threadId: command.threadId,
      ordinal,
      providerInstanceId: modelSelection.instanceId,
      modelSelection,
      providerThreadId: providerThread.id,
      userMessageId: command.messageId,
      rootNodeId,
      activeAttemptId: attemptId,
      status: dispatchMode.type === "defer_start" ? "preparing" : "starting",
      queuePosition: null,
      requestedAt: now,
      startedAt: null,
      completedAt: null,
      checkpointId: null,
      ...(dispatchMode.type === "defer_start" && dispatchMode.workspaceStrategy !== undefined
        ? { workspacePreparation: dispatchMode.workspaceStrategy }
        : {}),
      contextHandoffId:
        portableForkHandoff?.id ??
        providerSwitchHandoff?.id ??
        mergeBackHandoff?.id ??
        legacyImportRecoveryHandoff?.id ??
        null,
      ...(command.sourcePlanRef === undefined ? {} : { sourcePlanRef: command.sourcePlanRef }),
      ...(command.restartContinuationOfRunId === undefined
        ? {}
        : { restartContinuationOfRunId: command.restartContinuationOfRunId }),
      ...(command.manualContinuationOfRunId === undefined
        ? {}
        : { manualContinuationOfRunId: command.manualContinuationOfRunId }),
      ...(command.usageLimitContinuationOfRunId === undefined
        ? {}
        : { usageLimitContinuationOfRunId: command.usageLimitContinuationOfRunId }),
      ...(continuedTaskId === undefined ? {} : { delegatedTaskId: continuedTaskId }),
      ...wakeWorkStartedAt(projection, command),
      ...(command.contextCarry === undefined ? {} : { contextCarry: command.contextCarry }),
      ...(command.contextCarryExplicit === true ? { contextCarryExplicit: true } : {}),
    };
    const attempt: OrchestrationV2RunAttempt = {
      id: attemptId,
      runId,
      attemptOrdinal: 1,
      rootNodeId,
      providerInstanceId: modelSelection.instanceId,
      providerThreadId: providerThread.id,
      providerTurnId: null,
      reason: "initial",
      status: "pending",
      startedAt: null,
      completedAt: null,
    };
    const rootNode: OrchestrationV2ExecutionNode = {
      id: rootNodeId,
      threadId: command.threadId,
      runId,
      parentNodeId: null,
      rootNodeId,
      kind: "root_turn",
      status: "pending",
      countsForRun: true,
      providerThreadId: providerThread.id,
      providerTurnId: null,
      nativeItemRef: null,
      runtimeRequestId: null,
      checkpointScopeId: checkpointScope?.id ?? null,
      startedAt: null,
      completedAt: null,
    };
    const message: OrchestrationV2ConversationMessage = {
      createdBy: command.createdBy,
      creationSource: command.creationSource,
      origin: command.origin,
      ...(command.scheduledTaskId === undefined
        ? {}
        : { scheduledTaskId: command.scheduledTaskId }),
      ...(command.senderThreadId === undefined ? {} : { senderThreadId: command.senderThreadId }),
      ...(command.linkedSender === undefined ? {} : { linkedSender: command.linkedSender }),
      ...(command.idleCompaction === undefined ? {} : { idleCompaction: command.idleCompaction }),
      id: command.messageId,
      threadId: command.threadId,
      runId,
      nodeId: rootNodeId,
      role: "user",
      text: dispatchText,
      ...(command.context ? { context: command.context } : {}),
      attachments: command.attachments,
      streaming: false,
      createdAt: now,
      updatedAt: now,
      ...(delegatedCompletion === undefined ? {} : { delegatedCompletion }),
      ...(notification === undefined ? {} : { notification }),
    };
    const turnItem: OrchestrationV2TurnItem = {
      createdBy: command.createdBy,
      creationSource: command.creationSource,
      origin: command.origin,
      ...(command.scheduledTaskId === undefined
        ? {}
        : { scheduledTaskId: command.scheduledTaskId }),
      ...(command.senderThreadId === undefined ? {} : { senderThreadId: command.senderThreadId }),
      ...(command.linkedSender === undefined ? {} : { linkedSender: command.linkedSender }),
      ...(command.idleCompaction === undefined ? {} : { idleCompaction: command.idleCompaction }),
      id: idAllocator.derive.userTurnItem({ messageId: command.messageId }),
      threadId: command.threadId,
      runId,
      nodeId: rootNodeId,
      providerThreadId: providerThread.id,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: ordinal * 100,
      status: "completed",
      title: null,
      startedAt: now,
      completedAt: now,
      updatedAt: now,
      type: "user_message",
      messageId: command.messageId,
      ...(delegatedCompletion ? { delegatedCompletion } : {}),
      inputIntent: "turn_start",
      text: dispatchText,
      ...(command.context ? { context: command.context } : {}),
      attachments: command.attachments,
      ...(run.contextHandoffId === null
        ? modelSwitchSince(
            projection,
            modelSelection,
            // Side chats do not show the parent's runs.
            sideChatFork ? undefined : sourceRun?.modelSelection,
          )
        : {}),
    };
    // A side chat's "Context from" divider already marks its copied context.
    const activeHandoff =
      (sideChatFork && contextArchive === undefined ? null : portableForkHandoff) ??
      mergeBackHandoff ??
      providerSwitchHandoff ??
      legacyImportRecoveryHandoff;
    const handoffSourceRuns =
      portableForkHandoff !== null
        ? sourceRun === null
          ? []
          : [sourceRun]
        : providerSwitchHandoff === null
          ? mergeBackSourceRun === null
            ? []
            : [mergeBackSourceRun]
          : providerSwitchCoveredRuns;
    const handoffFromModelSelections = Array.from(
      new Map(
        handoffSourceRuns.map((run) => [
          `${run.modelSelection.instanceId}\0${run.modelSelection.model}`,
          run.modelSelection,
        ]),
      ).values(),
    );
    const summarizingHandoff =
      activeHandoff !== null &&
      activeHandoff.history?.carry?.mode === "summary" &&
      !isCompactionCommandMessage(message) &&
      parseGoalCommand(message) === null;
    const handoffTurnItem: OrchestrationV2TurnItem | null =
      activeHandoff === null
        ? null
        : {
            id: idAllocator.derive.runSignalTurnItem({
              runId,
              signal: `context-handoff:${activeHandoff.id}`,
            }),
            threadId: command.threadId,
            runId,
            nodeId: rootNodeId,
            providerThreadId: providerThread.id,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: ordinal * 100 - 1,
            status: summarizingHandoff ? "running" : "completed",
            title:
              portableForkHandoff !== null
                ? "Fork context"
                : mergeBackHandoff !== null
                  ? "Merge-back context"
                  : providerSwitchHandoff !== null
                    ? "Provider handoff"
                    : "Imported context",
            startedAt: now,
            completedAt: summarizingHandoff ? null : now,
            updatedAt: now,
            type: "handoff",
            contextHandoffId: activeHandoff.id,
            fromProviderThreadIds: activeHandoff.fromProviderThreadIds,
            toProviderThreadId: activeHandoff.toProviderThreadId,
            fromProviderInstanceIds: Array.from(
              new Set(handoffSourceRuns.map((run) => run.providerInstanceId)),
            ),
            toProviderInstanceId: modelSelection.instanceId,
            fromModelSelections: handoffFromModelSelections,
            toModel: modelSelection.model,
            strategy: activeHandoff.strategy,
            summary: activeHandoff.summaryText,
            ...handoffItemCarry(activeHandoff),
          };
    const nativeForkResolution: OrchestrationV2ContextTransferResolution | null =
      !canResolveForkNatively || providerThread.nativeThreadRef === null
        ? null
        : {
            strategy: "native_fork",
            providerThreadRef: providerThread.nativeThreadRef,
          };
    const portableForkContext =
      portableForkHandoff ?? (sideChatWithoutSource ? sideChatContextHandoff : null);
    const portableForkResolution: OrchestrationV2ContextTransferResolution | null =
      pendingForkTransfer === undefined || portableForkContext === null
        ? null
        : {
            strategy: "portable_context",
            contextHandoffId: portableForkContext.id,
          };
    const mergeBackResolution: OrchestrationV2ContextTransferResolution | null =
      pendingMergeBackTransfer === undefined || mergeBackHandoff === null
        ? null
        : {
            strategy: "fork_delta_context",
            contextHandoffId: mergeBackHandoff.id,
          };

    if (pendingForkTransfer !== undefined && canResolveForkNatively) {
      yield* emitEvent({
        type: "context-transfer.updated",
        threadId: command.threadId,
        runId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: {
          ...pendingForkTransfer,
          targetProviderInstanceId: modelSelection.instanceId,
          targetRunId: runId,
          status: "pending",
          resolution: null,
          error: null,
          updatedAt: now,
        },
      });
    }
    if (pendingForkTransfer !== undefined && portableForkResolution !== null) {
      yield* emitEvent({
        type: "context-transfer.updated",
        threadId: command.threadId,
        runId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: {
          ...pendingForkTransfer,
          targetProviderInstanceId: modelSelection.instanceId,
          targetRunId: runId,
          status: "resolved_portable",
          resolution: portableForkResolution,
          error: null,
          updatedAt: now,
        },
      });
    }
    yield* emitEvent({
      type: "provider-thread.updated",
      threadId: command.threadId,
      providerInstanceId: modelSelection.instanceId,
      occurredAt: now,
      payload: providerThread,
    });
    if (portableForkHandoff !== null) {
      yield* emitEvent({
        type: "context-handoff.updated",
        threadId: command.threadId,
        runId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: portableForkHandoff,
      });
    }
    if (sideChatContextHandoff !== null) {
      yield* emitEvent({
        type: "context-handoff.updated",
        threadId: command.threadId,
        runId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: sideChatContextHandoff,
      });
    }
    if (legacyImportRecoveryHandoff !== null) {
      yield* emitEvent({
        type: "context-handoff.updated",
        threadId: command.threadId,
        runId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: legacyImportRecoveryHandoff,
      });
    }
    if (
      providerSwitchTransferId !== null &&
      providerSwitchHandoff !== null &&
      latestHandoffRun !== undefined
    ) {
      const transfer: OrchestrationV2ContextTransfer = {
        id: providerSwitchTransferId,
        type: "provider_handoff",
        sourceThreadId: command.threadId,
        targetThreadId: command.threadId,
        sourcePoint: contextSourcePointForRun(projection, latestHandoffRun),
        basePoint:
          requiresFullProviderSwitchContext || targetLastCompletedRun === undefined
            ? null
            : contextSourcePointForRun(projection, targetLastCompletedRun),
        sourceProviderInstanceId: latestHandoffRun.providerInstanceId,
        targetProviderInstanceId: modelSelection.instanceId,
        targetRunId: runId,
        status: "consumed",
        resolution: {
          strategy:
            providerSwitchHandoff.strategy === "full_thread_summary"
              ? "portable_context"
              : "delta_context",
          contextHandoffId: providerSwitchHandoff.id,
        },
        createdBy: command.createdBy,
        error: null,
        createdAt: now,
        updatedAt: now,
        consumedAt: now,
      };
      yield* emitEvent({
        type: "context-transfer.created",
        threadId: command.threadId,
        runId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: transfer,
      });
      yield* emitEvent({
        type: "context-handoff.updated",
        threadId: command.threadId,
        runId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: providerSwitchHandoff,
      });
    }
    if (mergeBackHandoff !== null) {
      yield* emitEvent({
        type: "context-handoff.updated",
        threadId: command.threadId,
        runId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: mergeBackHandoff,
      });
    }
    for (const supersededTransfer of supersededMergeBackTransfers) {
      yield* emitEvent({
        type: "context-transfer.updated",
        threadId: command.threadId,
        runId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: {
          ...supersededTransfer,
          status: "superseded",
          error:
            pendingMergeBackTransfer === undefined
              ? "Superseded while consuming merge-back transfer."
              : `Superseded by merge-back transfer ${pendingMergeBackTransfer.id}.`,
          updatedAt: now,
        },
      });
    }
    if (pendingMergeBackTransfer !== undefined && mergeBackHandoff === null) {
      yield* emitEvent({
        type: "context-transfer.updated",
        threadId: command.threadId,
        runId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: {
          ...pendingMergeBackTransfer,
          targetRunId: runId,
          status: "superseded",
          error: "Earlier merge-backs already delivered this.",
          updatedAt: now,
        },
      });
    }
    if (pendingMergeBackTransfer !== undefined && mergeBackResolution !== null) {
      yield* emitEvent({
        type: "context-transfer.updated",
        threadId: command.threadId,
        runId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: {
          ...pendingMergeBackTransfer,
          targetProviderInstanceId: modelSelection.instanceId,
          targetRunId: runId,
          status: "consumed",
          resolution: mergeBackResolution,
          error: null,
          updatedAt: now,
          consumedAt: now,
        },
      });
    }
    yield* emitEvent({
      type: "run.created",
      threadId: command.threadId,
      runId,
      nodeId: rootNodeId,
      providerInstanceId: modelSelection.instanceId,
      occurredAt: now,
      payload: run,
    });
    yield* completeSourcePlan(now);
    yield* emitEvent({
      type: "run-attempt.created",
      threadId: command.threadId,
      runId,
      nodeId: rootNodeId,
      providerInstanceId: modelSelection.instanceId,
      occurredAt: now,
      payload: attempt,
    });
    yield* emitEvent({
      type: "node.updated",
      threadId: command.threadId,
      runId,
      nodeId: rootNodeId,
      providerInstanceId: modelSelection.instanceId,
      occurredAt: now,
      payload: rootNode,
    });
    if (checkpointScope !== null) {
      yield* emitEvent({
        type: "checkpoint-scope.created",
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: checkpointScope,
      });
    }
    if (handoffTurnItem !== null) {
      yield* emitEvent({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: handoffTurnItem,
      });
    }
    yield* emitEvent({
      type: "message.updated",
      threadId: command.threadId,
      runId,
      nodeId: rootNodeId,
      providerInstanceId: modelSelection.instanceId,
      occurredAt: now,
      payload: message,
    });
    yield* emitEvent({
      type: "turn-item.updated",
      threadId: command.threadId,
      runId,
      nodeId: rootNodeId,
      providerInstanceId: modelSelection.instanceId,
      occurredAt: now,
      payload: notificationTurnItem(
        turnItem,
        message,
        yield* notificationTasks(command.threadId, message, projection.subagents),
      ),
    });
    if (dispatchMode.type === "defer_start") {
      yield* emitEvent({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: workspacePreparationTurnItem({
          id: idAllocator.derive.turnItemFromProviderItem({
            driver: adapter.driver,
            nativeItemId: `workspace-preparation:${runId}`,
          }),
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerThreadId: providerThread.id,
          ordinal: turnItem.ordinal + 1,
          now,
        }),
      });
    }
    const forkResolution = nativeForkResolution ?? portableForkResolution;
    if (pendingForkTransfer !== undefined && forkResolution !== null) {
      yield* emitEvent({
        type: "context-transfer.updated",
        threadId: command.threadId,
        runId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: {
          ...pendingForkTransfer,
          targetProviderInstanceId: modelSelection.instanceId,
          targetRunId: runId,
          status: "consumed",
          resolution: forkResolution,
          error: null,
          updatedAt: now,
          consumedAt: now,
        },
      });
    }

    const detachDetail = canResumeAcrossInstances
      ? "Provider account changed; continuing the native thread."
      : "Provider or model selection changed.";
    for (const session of sessionsToDetach) {
      yield* emitEvent({
        type: "provider-session.detached",
        threadId: command.threadId,
        driver: session.driver,
        providerInstanceId: session.providerInstanceId,
        occurredAt: now,
        payload: {
          providerSessionId: session.id,
          detachedAt: now,
          reason: detachDetail,
        },
      });
      yield* Ref.update(effects, (existing) => [
        ...existing,
        {
          id: `effect:${command.commandId}:provider-session.detach:${session.id}`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: {
            type: "provider-session.detach",
            providerSessionId: session.id,
            detail: detachDetail,
          },
        } satisfies PendingOrchestrationEffectV2,
      ]);
    }
    if (dispatchMode.type === "defer_start") return;
    const pendingEffect = {
      id: `effect:${command.commandId}:provider-turn.start:${runId}`,
      commandId: command.commandId,
      threadId: command.threadId,
      request: { type: "provider-turn.start", runId },
    } satisfies PendingOrchestrationEffectV2;
    yield* Ref.update(effects, (existing) => [...existing, pendingEffect]);
  });

  // The child keeps its supervising parent; this transfer only records where its context came from.
  const planDelegatedContextFork = Effect.fn("orchestrationV2.dispatch.delegatedContextFork")(
    function* (
      command: Extract<OrchestrationV2Command, { readonly type: "delegated_task.request" }>,
      contextSource: NonNullable<
        Extract<
          OrchestrationV2Command,
          { readonly type: "delegated_task.request" }
        >["contextSource"]
      >,
      input: {
        readonly parentProjectId: ProjectId;
        readonly childThreadId: ThreadId;
        readonly now: DateTime.Utc;
        readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
      },
    ) {
      const fail = (cause: string) =>
        new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause,
        });
      const sourceProjection = yield* projectionStore
        .getThreadRecords(contextSource.threadId, [
          "runs",
          "checkpoints",
          "providerThreads",
          "providerTurns",
          "attempts",
        ])
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: contextSource.threadId, cause }),
          ),
        );
      if (
        sourceProjection.thread.deletedAt !== null ||
        sourceProjection.thread.projectId !== input.parentProjectId
      ) {
        return yield* fail(
          `Context source thread ${contextSource.threadId} is not a thread in this project.`,
        );
      }
      const sourceRun = runForSourcePoint(sourceProjection, contextSource.point);
      if (sourceRun === null) {
        return yield* fail(
          `No stable source run was found for context source ${contextSource.point.type}.`,
        );
      }
      if (sourceRun.checkpointPending === true) {
        return yield* fail("The source run's checkpoint has not finished.");
      }
      if (!isForkableSourceRunStatus(sourceRun.status)) {
        return yield* fail(forkableSourceRunStatusError(sourceRun));
      }
      const transferId = yield* mapDispatchError(command)(
        idAllocator.allocate.contextTransfer({
          sourceThreadId: contextSource.threadId,
          targetThreadId: input.childThreadId,
          type: "fork",
        }),
      );
      const transfer = forkContextTransfer({
        transferId,
        sourceThreadId: contextSource.threadId,
        targetThreadId: input.childThreadId,
        sourceRun,
        sourceProviderThread: providerThreadForRun(sourceProjection, sourceRun),
        sourceProviderInstanceId: sourceRun.providerInstanceId,
        sourceTokenUsage: providerTurnForRun(sourceProjection, sourceRun)?.tokenUsage,
        canonicalSourcePoint: contextSourcePointForRun(sourceProjection, sourceRun),
        createdBy: command.createdBy,
        createdAt: input.now,
      });
      yield* emit(
        input.events,
        command,
      )({
        type: "context-transfer.created",
        threadId: input.childThreadId,
        providerInstanceId: sourceRun.providerInstanceId,
        occurredAt: input.now,
        payload: transfer,
      });
    },
  );

  const dispatchDelegatedTaskRequest = Effect.fn("orchestrationV2.dispatch.delegatedTaskRequest")(
    function* (
      command: Extract<OrchestrationV2Command, { readonly type: "delegated_task.request" }>,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
      effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
    ) {
      const parentProjection = yield* projectionStore
        .getRunProviderRecords(command.parentThreadId, command.parentRunId, command.parentNodeId)
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: command.parentThreadId, cause }),
          ),
        );
      const parentRun = parentProjection.runs.find(
        (candidate) => candidate.id === command.parentRunId,
      );
      if (parentRun === undefined || !isActiveRun(parentRun)) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Parent run ${command.parentRunId} is not active.`,
        });
      }
      if (yield* stopReachedRun(command, command.parentThreadId, parentRun.id)) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Parent run ${command.parentRunId} is stopping.`,
        });
      }
      const parentNode = parentProjection.nodes.find(
        (candidate) => candidate.id === command.parentNodeId,
      );
      if (
        parentNode === undefined ||
        parentNode.runId !== parentRun.id ||
        parentRun.rootNodeId === null
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Parent node ${command.parentNodeId} is not part of active run ${parentRun.id}.`,
        });
      }

      const targetAdapter = yield* providerAdapters.get(command.modelSelection.instanceId).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorProviderAdapterError({
              commandId: command.commandId,
              providerInstanceId: command.modelSelection.instanceId,
              cause,
            }),
        ),
      );

      const now = command.createdAt ?? (yield* DateTime.now);
      const taskNodeId = idAllocator.derive.delegatedTaskNode({
        commandId: command.commandId,
      });
      const childThreadId = idAllocator.derive.delegatedTaskThread({
        commandId: command.commandId,
      });
      const childMessageId = idAllocator.derive.delegatedTaskMessage({
        commandId: command.commandId,
      });
      const taskTurnItemId = idAllocator.derive.delegatedTaskTurnItem({
        commandId: command.commandId,
      });
      const taskTitle = subagentThreadTitle({
        parentTitle: parentProjection.thread.title,
        prompt: command.task,
        ...(command.title === undefined ? {} : { title: command.title }),
        ordinal: (yield* subagentCount(command.parentThreadId)) + 1,
      });
      const childThread: OrchestrationV2AppThread = {
        ...makeSubagentChildThread({
          parentThread: parentProjection.thread,
          childThreadId,
          parentNodeId: taskNodeId,
          activeProviderThreadId: null,
          providerInstanceId: command.modelSelection.instanceId,
          modelSelection: command.modelSelection,
          title: taskTitle,
          now,
          createdBy: command.createdBy,
          creationSource: command.creationSource,
        }),
        runtimeMode: command.runtimeMode,
        interactionMode: command.interactionMode,
        // An Xwing checkout already exists, so the child starts bound to it, as a launch does.
        ...(command.developmentEnvironment !== undefined
          ? {
              branch: command.workspaceStrategy?.branch ?? null,
              worktreePath: command.developmentEnvironment.checkoutPath,
              developmentEnvironment: { ...command.developmentEnvironment, selectedAt: now },
            }
          : command.workspaceStrategy === undefined
            ? {}
            : { branch: null, worktreePath: null }),
        ...(command.delegateRole === undefined ? {} : { delegateRole: command.delegateRole }),
      };
      const task: OrchestrationV2Subagent = {
        id: taskNodeId,
        threadId: command.parentThreadId,
        runId: parentRun.id,
        parentNodeId: command.parentNodeId,
        origin: "app_owned",
        createdBy: command.createdBy,
        driver: targetAdapter.driver,
        providerInstanceId: command.modelSelection.instanceId,
        providerThreadId: null,
        childThreadId,
        nativeTaskRef: null,
        prompt: command.task,
        title: command.title ?? null,
        model: command.modelSelection.model,
        modelSelection: command.modelSelection,
        ...(command.completionWake === undefined ? {} : { completionWake: command.completionWake }),
        ...(command.completionGroup === undefined
          ? {}
          : { completionGroup: command.completionGroup }),
        ...(command.delegateRole === undefined ? {} : { delegateRole: command.delegateRole }),
        status: "running",
        result: null,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
      };
      const taskNode: OrchestrationV2ExecutionNode = {
        id: taskNodeId,
        threadId: command.parentThreadId,
        runId: parentRun.id,
        parentNodeId: command.parentNodeId,
        rootNodeId: parentRun.rootNodeId,
        kind: "subagent",
        status: "running",
        countsForRun: false,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        runtimeRequestId: null,
        checkpointScopeId: null,
        startedAt: now,
        completedAt: null,
      };
      const parentProviderTurn = providerTurnForRun(parentProjection, parentRun);
      const taskTurnItem: OrchestrationV2TurnItem = {
        id: taskTurnItemId,
        threadId: command.parentThreadId,
        runId: parentRun.id,
        nodeId: taskNodeId,
        providerThreadId: parentRun.providerThreadId,
        providerTurnId: parentProviderTurn?.id ?? null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: yield* nextTurnItemOrdinal(parentProjection),
        status: "running",
        title: command.title ?? taskTitle,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
        type: "subagent",
        subagentId: taskNodeId,
        origin: "app_owned",
        driver: targetAdapter.driver,
        providerInstanceId: command.modelSelection.instanceId,
        childThreadId,
        prompt: command.task,
        result: null,
      };
      const emitEvent = emit(events, command);

      yield* emitEvent({
        type: "thread.created",
        threadId: childThreadId,
        driver: targetAdapter.driver,
        providerInstanceId: command.modelSelection.instanceId,
        occurredAt: now,
        payload: childThread,
      });
      yield* emitEvent({
        type: "node.updated",
        threadId: command.parentThreadId,
        runId: parentRun.id,
        nodeId: taskNodeId,
        driver: targetAdapter.driver,
        providerInstanceId: command.modelSelection.instanceId,
        occurredAt: now,
        payload: taskNode,
      });
      yield* emitEvent({
        type: "subagent.updated",
        threadId: command.parentThreadId,
        runId: parentRun.id,
        nodeId: taskNodeId,
        driver: targetAdapter.driver,
        providerInstanceId: command.modelSelection.instanceId,
        occurredAt: now,
        payload: task,
      });
      yield* emitEvent({
        type: "turn-item.updated",
        threadId: command.parentThreadId,
        runId: parentRun.id,
        nodeId: taskNodeId,
        driver: targetAdapter.driver,
        providerInstanceId: command.modelSelection.instanceId,
        occurredAt: now,
        payload: taskTurnItem,
      });

      if (command.contextSource !== undefined) {
        yield* planDelegatedContextFork(command, command.contextSource, {
          parentProjectId: parentProjection.thread.projectId,
          childThreadId,
          now,
          events,
        });
      }

      const childMessageCommand = {
        type: "message.dispatch",
        origin: {
          kind: "thread",
          event: "message",
          title: parentProjection.thread.title,
          threadId: command.parentThreadId,
          environmentId: yield* environmentIdentity.getEnvironmentId,
        },
        createdBy: command.createdBy,
        creationSource: command.creationSource,
        commandId: command.commandId,
        threadId: childThreadId,
        senderThreadId: command.parentThreadId,
        messageId: childMessageId,
        text: command.task,
        attachments: [],
        modelSelection: command.modelSelection,
        dispatchMode:
          command.workspaceStrategy === undefined
            ? { type: "start_immediately" }
            : { type: "defer_start", workspaceStrategy: command.workspaceStrategy },
      } satisfies Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;
      yield* dispatchMessage(childMessageCommand, events, effects);

      const childProjection = yield* getProjectionWithPendingEvents(childThreadId, events);
      const childRun = childProjection.runs[0];
      if (childRun === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Delegated child thread ${childThreadId} did not create a run.`,
        });
      }
      const spawnTransferId = yield* mapDispatchError(command)(
        idAllocator.allocate.contextTransfer({
          sourceThreadId: command.parentThreadId,
          targetThreadId: childThreadId,
          type: "subagent_spawn",
        }),
      );
      const spawnTransfer: OrchestrationV2ContextTransfer = {
        id: spawnTransferId,
        type: "subagent_spawn",
        sourceThreadId: command.parentThreadId,
        targetThreadId: childThreadId,
        sourcePoint: {
          ...contextSourcePointForRun(parentProjection, parentRun),
          turnItemId: taskTurnItemId,
        },
        basePoint: null,
        sourceProviderInstanceId: parentRun.providerInstanceId,
        targetProviderInstanceId: command.modelSelection.instanceId,
        targetRunId: childRun.id,
        status: "consumed",
        resolution: null,
        createdBy: command.createdBy,
        error: null,
        createdAt: now,
        updatedAt: now,
        consumedAt: now,
      };
      yield* emitEvent({
        type: "context-transfer.created",
        threadId: childThreadId,
        runId: childRun.id,
        providerInstanceId: command.modelSelection.instanceId,
        occurredAt: now,
        payload: spawnTransfer,
      });
    },
  );

  const recordSubagentFollowup = Effect.fnUntraced(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    if (!mayStartSubagentFollowup(command)) return;
    const pending = yield* Ref.get(events);
    const message = pending
      .flatMap((event) =>
        event.type === "message.updated" && event.payload.id === command.messageId
          ? [event.payload]
          : [],
      )
      .at(-1);
    if (message?.runId == null) return;
    // Only new attempts can own tasks; steers join an existing snapshot that cannot settle newly bound tasks.
    const startsAttempt = pending.some(
      (event) =>
        (event.type === "run.created" && event.payload.id === message.runId) ||
        (event.type === "run-attempt.created" && event.payload.runId === message.runId),
    );
    if (!startsAttempt) return;
    const child = yield* projectionStore.getThread(command.threadId);
    const parentThreadId = child.lineage.parentThreadId;
    // A send with no sender thread comes from a client acting for the owner, like a user send.
    if (
      child.lineage.relationshipToParent !== "subagent" ||
      parentThreadId === null ||
      (command.notification === undefined &&
        command.delegatedCompletion === undefined &&
        command.createdBy !== "user" &&
        command.usageLimitContinuationOfRunId === undefined &&
        command.senderThreadId !== undefined &&
        command.senderThreadId !== parentThreadId)
    )
      return;
    const run =
      pending
        .flatMap((event) =>
          (event.type === "run.created" || event.type === "run.updated") &&
          event.payload.id === message.runId
            ? [event.payload]
            : [],
        )
        .at(-1) ??
      (yield* projectionStore.getThreadRecords(command.threadId, ["runs"])).runs.find(
        (row) => row.id === message.runId,
      );
    if (run === undefined || run.delegatedTaskId !== undefined) return;
    // A wake continues the latest follow-up while it is open, as it continues the original task.
    const latestFollowupId =
      command.notification === undefined
        ? undefined
        : (yield* projectionStore
            .getThreadRecords(command.threadId, ["runs"])
            .pipe(mapDispatchError(command))).runs
            .filter((row) => row.id !== run.id && row.delegatedTaskId !== undefined)
            .toSorted((a, b) => b.ordinal - a.ordinal)[0]?.delegatedTaskId;
    const parent = yield* projectionStore
      .getThreadRecords(parentThreadId, ["runs", "subagents", "providerTurns", "attempts"], {
        subagentIds: [
          ...(child.forkedFrom?.type === "node" ? [child.forkedFrom.nodeId] : []),
          ...(latestFollowupId === undefined ? [] : [latestFollowupId]),
        ],
      })
      .pipe(mapDispatchError(command));
    const original = parent.subagents.find(
      (task) =>
        task.origin === "app_owned" &&
        task.childThreadId === child.id &&
        task.id === (child.forkedFrom?.type === "node" ? child.forkedFrom.nodeId : undefined),
    );
    if (original === undefined || original.result === null) return;
    const openFollowup = parent.subagents.find(
      (task) =>
        task.id === latestFollowupId &&
        task.origin === "app_owned" &&
        task.childThreadId === child.id &&
        task.cancelledRunId === undefined &&
        task.result === null,
    );
    if (openFollowup !== undefined) {
      yield* emit(
        events,
        command,
      )({
        type: "run.updated",
        threadId: child.id,
        runId: run.id,
        occurredAt: message.createdAt,
        payload: { ...run, delegatedTaskId: openFollowup.id },
      });
      return;
    }
    // A follow-up reports back by itself, outside the original's group.
    const { completionGroup: _group, ...ungrouped } = original;
    const owner = followUpOwnerRun(parent.runs);
    if (owner === null || owner.rootNodeId === null) return;
    const now = message.createdAt;
    const adapter = yield* providerAdapters.get(run.providerInstanceId);
    const taskId = idAllocator.derive.delegatedTaskNode({ commandId: command.commandId });
    const task: OrchestrationV2Subagent = {
      ...ungrouped,
      createdBy: command.createdBy,
      driver: adapter.driver,
      id: taskId,
      originalTaskId: original.id,
      replyExpected:
        command.origin.kind === "thread" && command.origin.reply === "not expected"
          ? false
          : undefined,
      runId: owner.id,
      parentNodeId: owner.rootNodeId,
      providerInstanceId: run.providerInstanceId,
      providerThreadId: run.providerThreadId,
      model: run.modelSelection.model,
      modelSelection: run.modelSelection,
      prompt: command.text,
      title: original.title ?? child.title,
      completionWake: "always",
      completionDelivery: { state: "pending", observedByRunId: null },
      status: run.status === "queued" ? (run.queueHeld === true ? "idle" : "pending") : "running",
      progress: undefined,
      cancelledRunId: undefined,
      result: null,
      startedAt: now,
      completedAt: null,
      updatedAt: now,
    };
    const node: OrchestrationV2ExecutionNode = {
      id: taskId,
      threadId: parentThreadId,
      runId: owner.id,
      parentNodeId: owner.rootNodeId,
      rootNodeId: owner.rootNodeId,
      kind: "subagent",
      status: task.status,
      countsForRun: false,
      providerThreadId: run.providerThreadId,
      providerTurnId: null,
      nativeItemRef: null,
      runtimeRequestId: null,
      checkpointScopeId: null,
      startedAt: now,
      completedAt: null,
    };
    const turnItem: OrchestrationV2TurnItem = {
      id: idAllocator.derive.delegatedTaskTurnItem({ commandId: command.commandId }),
      threadId: parentThreadId,
      runId: owner.id,
      nodeId: taskId,
      providerThreadId: owner.providerThreadId,
      providerTurnId: providerTurnForRun(parent, owner)?.id ?? null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: yield* nextTurnItemOrdinal(parent),
      status: task.status,
      title: task.title,
      startedAt: now,
      completedAt: null,
      updatedAt: now,
      type: "subagent",
      subagentId: taskId,
      origin: "app_owned",
      driver: task.driver,
      providerInstanceId: task.providerInstanceId,
      childThreadId: child.id,
      prompt: command.text,
      result: null,
    };
    const emitEvent = emit(events, command);
    yield* emitEvent({
      type: "run.updated",
      threadId: child.id,
      runId: run.id,
      occurredAt: now,
      payload: { ...run, delegatedTaskId: taskId },
    });
    yield* emitEvent({
      type: "node.updated",
      threadId: parentThreadId,
      runId: owner.id,
      nodeId: taskId,
      occurredAt: now,
      payload: node,
    });
    yield* emitEvent({
      type: "subagent.updated",
      threadId: parentThreadId,
      runId: owner.id,
      nodeId: taskId,
      occurredAt: now,
      payload: task,
    });
    yield* emitEvent({
      type: "turn-item.updated",
      threadId: parentThreadId,
      runId: owner.id,
      nodeId: taskId,
      occurredAt: now,
      payload: turnItem,
    });
  });

  /**
   * Records a task that runs in a linked environment on its parent: the
   * task, its node and its turn item, as a local delegation does, but no child
   * thread here. The parent's own checks are the local request's.
   */
  const dispatchRemoteDelegatedTaskRequest = Effect.fn(
    "orchestrationV2.dispatch.remoteDelegatedTaskRequest",
  )(function* (
    command: Extract<
      OrchestrationV2InternalCommand,
      { readonly type: "delegated_task.remote.request" }
    >,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const parentProjection = yield* projectionStore
      .getThreadRecords(command.parentThreadId, ["runs", "providerTurns", "attempts", "subagents"])
      .pipe(
        Effect.mapError(
          (cause) => new OrchestratorProjectionError({ threadId: command.parentThreadId, cause }),
        ),
      );
    const parentRun = parentProjection.runs.find(
      (candidate) => candidate.id === command.parentRunId,
    );
    // A follow-up to a finished task there binds as one to a child here does.
    const followsUp = parentProjection.subagents.some(
      (task) =>
        task.result !== null &&
        task.remoteChild?.environmentId === command.remoteChild.environmentId &&
        task.remoteChild.threadId === command.remoteChild.threadId,
    );
    if (
      parentRun === undefined ||
      (followsUp
        ? parentRun.id !== followUpOwnerRun(parentProjection.runs)?.id
        : !isActiveRun(parentRun)) ||
      parentRun.rootNodeId === null
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Parent run ${command.parentRunId} is not active.`,
      });
    }
    if (yield* stopReachedRun(command, command.parentThreadId, parentRun.id)) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Parent run ${command.parentRunId} is stopping.`,
      });
    }
    const now = yield* DateTime.now;
    const taskNodeId = idAllocator.derive.delegatedTaskNode({ commandId: command.commandId });
    const taskTurnItemId = idAllocator.derive.delegatedTaskTurnItem({
      commandId: command.commandId,
    });
    const taskTitle = subagentThreadTitle({
      parentTitle: parentProjection.thread.title,
      prompt: command.task,
      ...(command.title === undefined ? {} : { title: command.title }),
      ordinal: (yield* subagentCount(command.parentThreadId)) + 1,
    });
    const common = {
      threadId: command.parentThreadId,
      runId: parentRun.id,
      nodeId: taskNodeId,
      driver: command.driver,
      providerInstanceId: command.modelSelection.instanceId,
      occurredAt: now,
    };
    const emitEvent = emit(events, command);
    yield* emitEvent({
      ...common,
      type: "node.updated",
      payload: {
        id: taskNodeId,
        threadId: command.parentThreadId,
        runId: parentRun.id,
        parentNodeId: command.parentNodeId,
        rootNodeId: parentRun.rootNodeId,
        kind: "subagent",
        status: "running",
        countsForRun: false,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        runtimeRequestId: null,
        checkpointScopeId: null,
        startedAt: now,
        completedAt: null,
      },
    });
    yield* emitEvent({
      ...common,
      type: "subagent.updated",
      payload: {
        id: taskNodeId,
        threadId: command.parentThreadId,
        runId: parentRun.id,
        parentNodeId: command.parentNodeId,
        origin: "app_owned",
        createdBy: "agent",
        driver: command.driver,
        providerInstanceId: command.modelSelection.instanceId,
        providerThreadId: null,
        childThreadId: null,
        remoteChild: command.remoteChild,
        ...(command.replyExpected === undefined ? {} : { replyExpected: command.replyExpected }),
        nativeTaskRef: null,
        prompt: command.task,
        title: command.title ?? null,
        model: command.modelSelection.model,
        modelSelection: command.modelSelection,
        ...(command.completionWake === undefined ? {} : { completionWake: command.completionWake }),
        ...(command.completionGroup === undefined
          ? {}
          : { completionGroup: command.completionGroup }),
        ...(command.delegateRole === undefined ? {} : { delegateRole: command.delegateRole }),
        status: "running",
        result: null,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
      },
    });
    yield* emitEvent({
      ...common,
      type: "turn-item.updated",
      payload: {
        id: taskTurnItemId,
        threadId: command.parentThreadId,
        runId: parentRun.id,
        nodeId: taskNodeId,
        providerThreadId: parentRun.providerThreadId,
        providerTurnId: providerTurnForRun(parentProjection, parentRun)?.id ?? null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: yield* nextTurnItemOrdinal(parentProjection),
        status: "running",
        title: command.title ?? taskTitle,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
        type: "subagent",
        subagentId: taskNodeId,
        origin: "app_owned",
        driver: command.driver,
        providerInstanceId: command.modelSelection.instanceId,
        childThreadId: null,
        remoteChild: command.remoteChild,
        prompt: command.task,
        result: null,
      },
    });
  });

  /**
   * Completes a task that ran in a linked environment: the parent half of
   * `finalizeAppOwnedSubagent`, with the result its thread there ended with.
   * It runs under the parent's lock, so it never interleaves with a wake
   * policy change or a delivery on the same task.
   */
  const dispatchRemoteDelegatedTaskComplete = Effect.fn(
    "orchestrationV2.dispatch.remoteDelegatedTaskComplete",
  )(function* (
    command: Extract<
      OrchestrationV2InternalCommand,
      { readonly type: "delegated_task.remote.complete" }
    >,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    // Delivery planning reads only this task and the undelivered tasks of the queued delivery;
    // the task's own node and turn item are all it updates besides.
    const parentProjection = yield* projectionStore
      .getThreadRecords(
        command.parentThreadId,
        ["runs", "messages", "subagents", "providerTurns", "nodes", "turnItems"],
        {
          turnItemTypes: ["subagent"],
          messageRoles: ["user"],
          omitSettledSubagents: { except: [command.taskId] },
          nodeIds: [command.taskId],
          turnItemNodeIds: [command.taskId],
        },
      )
      .pipe(
        Effect.mapError(
          (cause) => new OrchestratorProjectionError({ threadId: command.parentThreadId, cause }),
        ),
      );
    const task = parentProjection.subagents.find(
      (candidate) =>
        candidate.id === command.taskId &&
        candidate.origin === "app_owned" &&
        candidate.remoteChild !== undefined,
    );
    if (task === undefined) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Delegated task ${command.taskId} is not a remote task of thread ${command.parentThreadId}.`,
      });
    }
    if (
      command.stoppedThere === "stopped" &&
      (command.stopCount ?? 0) !== (task.remoteChild?.stopCount ?? 0)
    )
      return undefined;
    const remoteChild =
      command.stoppedThere === undefined
        ? task.remoteChild
        : { ...task.remoteChild!, stoppedThere: true };
    // The first result stands; a repeated follower report records nothing, which
    // the dispatcher refuses. A stop there after the result is still recorded, but
    // a run that ended by itself does not settle a stop the task here still owes.
    if (task.result !== null) {
      // A Stop or cancel here that lost the race to the result still owes its stop.
      if (command.stoppedThere === undefined) {
        yield* emitRemoteStopOwed(events, command, task, task.remoteChild!);
        return undefined;
      }
      const owesStop =
        task.status === "cancelled" ||
        task.status === "interrupted" ||
        task.remoteChild?.stoppedThere === false;
      if (
        task.remoteChild?.stoppedThere === true ||
        (owesStop && command.stoppedThere !== "stopped")
      )
        return undefined;
      const now = yield* DateTime.now;
      yield* emit(
        events,
        command,
      )({
        type: "subagent.updated",
        threadId: command.parentThreadId,
        ...(task.runId === null ? {} : { runId: task.runId }),
        nodeId: task.id,
        driver: task.driver,
        occurredAt: now,
        payload: { ...task, remoteChild, updatedAt: now },
      });
      return undefined;
    }
    const now = yield* DateTime.now;
    const updatedTask: OrchestrationV2Subagent = {
      ...task,
      remoteChild,
      status: command.status,
      result: command.result,
      ...(command.executedModel === undefined ? {} : { executedModel: command.executedModel }),
      completedAt: now,
      updatedAt: now,
    };
    const parentRun =
      task.runId === null
        ? undefined
        : parentProjection.runs.find((candidate) => candidate.id === task.runId);
    const plan = yield* planDelegatedCompletionDelivery({
      parentProjection,
      parentRun,
      task,
      updatedTask,
      now,
    }).pipe(mapDispatchError(command));
    const emitEvent = emit(events, command);
    yield* emitEvent({
      type: "subagent.updated",
      threadId: command.parentThreadId,
      ...(task.runId === null ? {} : { runId: task.runId }),
      nodeId: task.id,
      driver: task.driver,
      occurredAt: now,
      payload: plan.task,
    });
    for (const event of delegatedCompletionPlanEvents(
      command.parentThreadId,
      plan,
      parentProjection.thread.providerInstanceId,
      now,
    )) {
      yield* emitEvent(event);
    }
    const node = parentProjection.nodes.find((candidate) => candidate.id === task.id);
    if (node !== undefined) {
      yield* emitEvent({
        type: "node.updated",
        threadId: command.parentThreadId,
        ...(node.runId === null ? {} : { runId: node.runId }),
        nodeId: node.id,
        driver: task.driver,
        occurredAt: now,
        payload: { ...node, status: command.status, completedAt: now },
      });
    }
    const item = parentProjection.turnItems.find(
      (candidate) => candidate.type === "subagent" && candidate.subagentId === task.id,
    );
    if (item !== undefined) {
      yield* emitEvent({
        type: "turn-item.updated",
        threadId: command.parentThreadId,
        ...(item.runId === null ? {} : { runId: item.runId }),
        ...(item.nodeId === null ? {} : { nodeId: item.nodeId }),
        driver: task.driver,
        occurredAt: now,
        payload: {
          ...item,
          status: command.status,
          result: command.result,
          completedAt: now,
          updatedAt: now,
        } as OrchestrationV2TurnItem,
      });
    }
    return plan.parentRun?.id;
  });

  /**
   * Owes a stop to the thread there of a remote task that already has its
   * result. Only `remoteChild.stoppedThere` changes, so the result and its
   * delivery stand; the follower sends the stop and clears it.
   */
  const dispatchRemoteDelegatedTaskStop = Effect.fn(
    "orchestrationV2.dispatch.remoteDelegatedTaskStop",
  )(function* (
    command: Extract<
      OrchestrationV2InternalCommand,
      { readonly type: "delegated_task.remote.stop" }
    >,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const { subagents } = yield* projectionStore
      .getThreadRecords(command.parentThreadId, ["subagents"])
      .pipe(
        Effect.mapError(
          (cause) => new OrchestratorProjectionError({ threadId: command.parentThreadId, cause }),
        ),
      );
    const task = subagents.find(
      (candidate) =>
        candidate.id === command.taskId &&
        candidate.origin === "app_owned" &&
        candidate.remoteChild !== undefined &&
        candidate.result !== null,
    );
    if (task?.remoteChild === undefined) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Delegated task ${command.taskId} is not a finished remote task of thread ${command.parentThreadId}.`,
      });
    }
    yield* emitRemoteStopOwed(events, command, task, task.remoteChild);
  });

  const emitRemoteStopOwed = Effect.fn("orchestrationV2.dispatch.remoteStopOwed")(function* (
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    command: Extract<
      OrchestrationV2InternalCommand,
      { readonly type: "delegated_task.remote.complete" | "delegated_task.remote.stop" }
    >,
    task: OrchestrationV2Subagent,
    remoteChild: OrchestrationV2RemoteTaskChild,
  ) {
    const now = yield* DateTime.now;
    yield* emit(
      events,
      command,
    )({
      type: "subagent.updated",
      threadId: command.parentThreadId,
      ...(task.runId === null ? {} : { runId: task.runId }),
      nodeId: task.id,
      driver: task.driver,
      occurredAt: now,
      payload: {
        ...task,
        remoteChild: {
          ...remoteChild,
          stoppedThere: false,
          stopCount: (remoteChild.stopCount ?? 0) + 1,
        },
        updatedAt: now,
      },
    });
  });

  // After blocking waits time out, enable later completions to wake the parent.
  // Hold the parent dispatch lock shared with finalization to serialize full-row writes.
  const dispatchDelegatedTaskWakePolicy = Effect.fn(
    "orchestrationV2.dispatch.delegatedTaskWakePolicy",
  )(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "delegated_task.wake-policy" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    // Delivery planning reads only this task and the undelivered tasks of the queued delivery.
    const parentProjection = yield* projectionStore
      .getThreadRecords(
        command.parentThreadId,
        ["subagents", "runs", "messages", "providerTurns"],
        {
          omitSettledSubagents: { except: [command.taskId] },
        },
      )
      .pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorProjectionError({
              threadId: command.parentThreadId,
              cause,
            }),
        ),
      );
    const task = parentProjection.subagents.find(
      (candidate) => candidate.id === command.taskId && candidate.origin === "app_owned",
    );
    if (task === undefined) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Delegated task ${command.taskId} is not an app-owned task of thread ${command.parentThreadId}.`,
      });
    }
    if (task.completionWake === command.completionWake) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Delegated task ${command.taskId} already wakes the parent with completionWake ${command.completionWake}.`,
      });
    }
    const now = yield* DateTime.now;
    const emitEvent = emit(events, command);
    const updatedTask: OrchestrationV2Subagent = {
      ...task,
      completionWake: command.completionWake,
      updatedAt: now,
    };
    // Finalization already offered for ended parent runs; another offer would duplicate the wake.
    const parentRun =
      task.runId === null
        ? undefined
        : parentProjection.runs.find((candidate) => candidate.id === task.runId);
    const completionPlan =
      command.completionWake === "always" &&
      isTerminalDelegatedTaskStatus(task.status) &&
      parentRun !== undefined &&
      hasLiveRun({ runs: [parentRun] })
        ? yield* planDelegatedCompletionDelivery({
            parentProjection,
            parentRun,
            task: updatedTask,
            updatedTask,
            now,
          })
        : undefined;
    yield* emitEvent({
      type: "subagent.updated",
      threadId: command.parentThreadId,
      ...(task.runId === null ? {} : { runId: task.runId }),
      nodeId: task.id,
      driver: task.driver,
      providerInstanceId: task.providerInstanceId,
      occurredAt: now,
      payload: completionPlan?.task ?? updatedTask,
    });
    if (completionPlan === undefined) {
      return;
    }
    for (const event of delegatedCompletionPlanEvents(
      command.parentThreadId,
      completionPlan,
      parentProjection.thread.providerInstanceId,
      now,
    )) {
      yield* emitEvent(event);
    }
    return completionPlan.parentRun?.id;
  });

  const dispatchCreatedThreadRecord = Effect.fn("orchestrationV2.dispatch.createdThreadRecord")(
    function* (
      command: Extract<OrchestrationV2Command, { readonly type: "thread.created.record" }>,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    ) {
      const parentProjection = yield* projectionStore
        .getThreadRecords(
          command.parentThreadId,
          ["runs", "nodes", "turnItems", "attempts", "providerTurns"],
          { turnItemTypes: [], messageRoles: ["user"] },
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorProjectionError({
                threadId: command.parentThreadId,
                cause,
              }),
          ),
        );
      const targetProjection = yield* projectionStore
        .getThreadRecords(
          command.targetThreadId,
          ["runs", "nodes", "turnItems", "attempts", "providerTurns"],
          { turnItemTypes: [], messageRoles: ["user"] },
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorProjectionError({
                threadId: command.targetThreadId,
                cause,
              }),
          ),
        );
      const parentRun = parentProjection.runs.find(
        (candidate) => candidate.id === command.parentRunId,
      );
      const parentNode = parentProjection.nodes.find(
        (candidate) => candidate.id === command.parentNodeId,
      );
      if (
        parentRun === undefined ||
        parentNode === undefined ||
        parentNode.runId !== command.parentRunId ||
        parentRun.rootNodeId !== command.parentNodeId
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Parent node ${command.parentNodeId} is not the root of run ${command.parentRunId}.`,
        });
      }
      if (parentProjection.thread.projectId !== targetProjection.thread.projectId) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Target thread ${command.targetThreadId} belongs to another project.`,
        });
      }
      if (
        command.targetRunId !== null &&
        !targetProjection.runs.some((candidate) => candidate.id === command.targetRunId)
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Target run ${command.targetRunId} does not belong to thread ${command.targetThreadId}.`,
        });
      }

      const now = yield* DateTime.now;
      const parentProviderTurn = providerTurnForRun(parentProjection, parentRun);
      const turnItem: OrchestrationV2TurnItem = {
        id: idAllocator.derive.createdThreadTurnItem({ commandId: command.commandId }),
        threadId: command.parentThreadId,
        runId: command.parentRunId,
        nodeId: command.parentNodeId,
        providerThreadId: parentRun.providerThreadId,
        providerTurnId: parentProviderTurn?.id ?? null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: yield* nextTurnItemOrdinal(parentProjection),
        status: "completed",
        title: targetProjection.thread.title,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "thread_created",
        targetThreadId: command.targetThreadId,
        targetRunId: command.targetRunId,
        targetProviderInstanceId: targetProjection.thread.modelSelection.instanceId,
        targetModel: targetProjection.thread.modelSelection.model,
      };

      yield* emit(
        events,
        command,
      )({
        type: "turn-item.updated",
        threadId: command.parentThreadId,
        runId: command.parentRunId,
        nodeId: command.parentNodeId,
        providerInstanceId: parentRun.providerInstanceId,
        occurredAt: now,
        payload: turnItem,
      });
    },
  );

  const dispatchComment = Effect.fn("orchestrationV2.dispatch.comment")(function* (
    command: CommentCommand,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) {
    const projectionError = (cause: unknown) =>
      new OrchestratorProjectionError({ threadId: command.threadId, cause });
    const anchoredMessageId =
      command.type === "comment.create" && command.anchor.kind === "message"
        ? command.anchor.messageId
        : null;
    const { thread, messages } = yield* projectionStore
      .getThreadRecords(command.threadId, ["messages"], {
        messageIds: anchoredMessageId === null ? [] : [anchoredMessageId],
      })
      .pipe(Effect.mapError(projectionError));
    const state = yield* projectionStore
      .getThreadComments(command.threadId)
      .pipe(Effect.mapError(projectionError));
    const now = yield* DateTime.now;
    const decision = decideCommentCommand({
      command,
      thread,
      state,
      message:
        anchoredMessageId === null
          ? null
          : (messages.find((message) => message.id === anchoredMessageId) ?? null),
      now: DateTime.formatIso(now),
    });
    if (isCommentDecisionError(decision)) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: decision.reason,
      });
    }
    const emitEvent = emit(events, command);
    for (const comment of decision.comments)
      yield* emitEvent({
        type: commentEventType(comment.anchor),
        threadId: command.threadId,
        occurredAt: now,
        payload: comment,
      });
    for (const entry of decision.entries) {
      const owner =
        decision.comments.find((comment) => comment.id === entry.commentId) ??
        state.comments.find((comment) => comment.id === entry.commentId);
      yield* emitEvent({
        type: commentEntryEventType(owner?.anchor ?? { kind: "message" }),
        threadId: command.threadId,
        occurredAt: now,
        payload: entry,
      });
    }
    for (const base of decision.bases ?? [])
      yield* emitEvent({
        type: "comment-base.updated",
        threadId: command.threadId,
        occurredAt: now,
        payload: base,
      });
    if (decision.effects.length > 0)
      yield* Ref.update(effects, (existing) => [
        ...existing,
        ...decision.effects.map((request): PendingOrchestrationEffectV2 => ({
          id:
            request.type === "comment-base.rebuild"
              ? `effect:${request.type}:${command.threadId}:${command.commandId}`
              : `effect:${request.type}:${command.threadId}:${request.commentId}:${request.ordinal}:${command.commandId}`,
          commandId: command.commandId,
          threadId: command.threadId,
          request,
        })),
      ]);
  });

  const dispatchMessageSummarySet = Effect.fn("orchestrationV2.dispatch.messageSummarySet")(
    function* (
      command: Extract<OrchestrationV2InternalCommand, { readonly type: "message.summary.set" }>,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    ) {
      const { messages } = yield* projectionStore
        .getThreadRecords(command.threadId, ["messages"], { messageIds: [command.messageId] })
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
          ),
        );
      const message = messages.find((candidate) => candidate.id === command.messageId);
      if (
        message === undefined ||
        message.summary !== undefined ||
        messageSummarySourceHash(message.text) !== command.sourceHash
      )
        return;
      const { turnItems } =
        message.runId === null
          ? { turnItems: [] }
          : yield* projectionStore
              .getThreadRecords(command.threadId, ["turnItems"], {
                turnItemTypes: ["user_message"],
                turnItemRunIds: [message.runId],
              })
              .pipe(
                Effect.mapError(
                  (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
                ),
              );
      const emitEvent = emit(events, command);
      const base = {
        threadId: command.threadId,
        ...(message.runId === null ? {} : { runId: message.runId }),
        ...(message.nodeId === null ? {} : { nodeId: message.nodeId }),
        occurredAt: yield* DateTime.now,
      };
      yield* emitEvent({
        ...base,
        type: "message.updated",
        payload: { ...message, summary: command.summary },
      });
      // Timelines render the user_message item, which carries its own copy of message fields.
      for (const item of turnItems) {
        if (item.type !== "user_message" || item.messageId !== command.messageId) continue;
        yield* emitEvent({
          ...base,
          type: "turn-item.updated",
          payload: { ...item, summary: command.summary },
        });
      }
    },
  );

  const dispatchSecretRequestRecord = Effect.fn("orchestrationV2.dispatch.secretRequestRecord")(
    function* (
      command: Extract<OrchestrationV2InternalCommand, { readonly type: "secret_request.record" }>,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    ) {
      const projection = yield* projectionStore
        .getThreadRecords(
          command.threadId,
          ["runs", "nodes", "turnItems", "attempts", "providerTurns"],
          { turnItemTypes: ["secret_request"], messageRoles: [] },
        )
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
          ),
        );
      const run = projection.runs.find((candidate) => candidate.id === command.runId);
      if (run === undefined || run.rootNodeId !== command.nodeId) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Node ${command.nodeId} is not the root of run ${command.runId}.`,
        });
      }
      const existing = projection.turnItems.find((item) => item.id === command.turnItemId);
      if (existing !== undefined && existing.type !== "secret_request") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Turn item ${command.turnItemId} is not a secret request.`,
        });
      }
      if (existing !== undefined && existing.runId !== command.runId) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Secret request ${command.turnItemId} belongs to another run.`,
        });
      }
      const now = yield* DateTime.now;
      const unchanged =
        existing !== undefined &&
        (existing.secretStatus !== "pending" || command.secretStatus === "pending");
      const pending = command.secretStatus === "pending";
      const turnItem: OrchestrationV2TurnItem = unchanged
        ? existing
        : {
            id: command.turnItemId,
            threadId: command.threadId,
            runId: command.runId,
            nodeId: command.nodeId,
            providerThreadId: run.providerThreadId,
            providerTurnId: providerTurnForRun(projection, run)?.id ?? null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: existing?.ordinal ?? (yield* nextTurnItemOrdinal(projection)),
            status: pending
              ? "waiting"
              : command.secretStatus === "saved"
                ? "completed"
                : "cancelled",
            title: command.label,
            startedAt: existing?.startedAt ?? now,
            completedAt: pending ? null : now,
            updatedAt: now,
            type: "secret_request",
            label: command.label,
            reason: command.reason,
            ...(command.url === undefined ? {} : { url: command.url }),
            ...(command.placeholder === undefined ? {} : { placeholder: command.placeholder }),
            ...(command.delivery === undefined ? {} : { delivery: command.delivery }),
            secretStatus: command.secretStatus,
          };
      if (
        !unchanged &&
        command.secretStatus === "saved" &&
        projection.thread.snoozedUntil != null &&
        !isIndefiniteThreadSnooze(projection.thread.snoozedUntil)
      ) {
        yield* emit(
          events,
          command,
        )({
          type: "thread.unsnoozed",
          threadId: command.threadId,
          providerInstanceId: projection.thread.providerInstanceId,
          occurredAt: now,
          payload: { ...projection.thread, snoozedUntil: null, snoozedAt: null, updatedAt: now },
        });
      }
      yield* emit(
        events,
        command,
      )({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId: command.runId,
        nodeId: command.nodeId,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: turnItem,
      });
    },
  );

  /**
   * Records or updates the card for a link an agent asked the user to make.
   * The pairing code goes straight to the link and never through orchestration.
   */
  const dispatchLinkRequestRecord = Effect.fn("orchestrationV2.dispatch.linkRequestRecord")(
    function* (
      command: Extract<OrchestrationV2InternalCommand, { readonly type: "link_request.record" }>,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
      effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
    ) {
      const projection = yield* projectionStore
        .getThreadRecords(
          command.threadId,
          ["runs", "nodes", "turnItems", "attempts", "providerTurns"],
          { turnItemTypes: ["link_request"], messageRoles: [] },
        )
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
          ),
        );
      const run = projection.runs.find((candidate) => candidate.id === command.runId);
      if (run === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Run ${command.runId} was not found.`,
        });
      }
      const existing = projection.turnItems.find((item) => item.id === command.turnItemId);
      if (existing !== undefined && existing.type !== "link_request") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Turn item ${command.turnItemId} is not a link request.`,
        });
      }
      if (existing !== undefined && existing.runId !== command.runId) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Link request ${command.turnItemId} belongs to another run.`,
        });
      }
      // Only a new card needs its run's current root and a live run. An answer
      // may land long after a steer restarted the run or the run ended, and the
      // link it reports is already made.
      if (existing === undefined && run.rootNodeId !== command.nodeId) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Node ${command.nodeId} is not the root of run ${command.runId}.`,
        });
      }
      if (
        existing === undefined &&
        (!isActiveRun(run) || (yield* stopReachedRun(command, command.threadId, run.id)))
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Run ${command.runId} is not active.`,
        });
      }
      const nodeId = existing?.nodeId ?? command.nodeId;
      const now = yield* DateTime.now;
      // A request is answered once, and a retry finds its card as it was
      // asked: either one records the card unchanged.
      const unchanged =
        existing !== undefined &&
        (existing.linkStatus !== "pending" || command.linkStatus === "pending");
      const pending = command.linkStatus === "pending";
      const {
        type: _type,
        commandId: _commandId,
        turnItemId: _turnItemId,
        answeringTurnItemIds,
        wake,
        ...fields
      } = command;
      const turnItem: OrchestrationV2TurnItem = unchanged
        ? existing
        : {
            ...fields,
            id: command.turnItemId,
            // An update keeps where the card was asked, even after a restart.
            ...(existing === undefined
              ? {
                  providerThreadId: run.providerThreadId,
                  providerTurnId: providerTurnForRun(projection, run)?.id ?? null,
                }
              : {
                  nodeId: existing.nodeId,
                  providerThreadId: existing.providerThreadId,
                  providerTurnId: existing.providerTurnId,
                }),
            nativeItemRef: null,
            parentItemId: null,
            ordinal: existing?.ordinal ?? (yield* nextTurnItemOrdinal(projection)),
            status: pending
              ? "waiting"
              : command.linkStatus === "linked"
                ? "completed"
                : command.linkStatus === "failed"
                  ? "failed"
                  : "cancelled",
            title: command.label ?? command.url ?? "Link an environment",
            startedAt: existing?.startedAt ?? now,
            completedAt: pending ? null : now,
            updatedAt: now,
            type: "link_request",
          };
      if (
        !unchanged &&
        command.linkStatus === "linked" &&
        projection.thread.snoozedUntil != null &&
        !isIndefiniteThreadSnooze(projection.thread.snoozedUntil)
      ) {
        yield* emit(
          events,
          command,
        )({
          type: "thread.unsnoozed",
          threadId: command.threadId,
          providerInstanceId: projection.thread.providerInstanceId,
          occurredAt: now,
          payload: { ...projection.thread, snoozedUntil: null, snoozedAt: null, updatedAt: now },
        });
      }
      yield* emit(
        events,
        command,
      )({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId: command.runId,
        nodeId,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: turnItem,
      });
      // The link answers the older cards that asked for the same machine and
      // access. They end without waking anyone: the agent hears this link.
      // A card still being answered stays open for its own answer to end.
      if (!unchanged && command.linkStatus === "linked") {
        for (const item of projection.turnItems) {
          if (
            item.type !== "link_request" ||
            item.linkStatus !== "pending" ||
            item.ordinal >= turnItem.ordinal ||
            answeringTurnItemIds?.includes(item.id) === true ||
            !askedForLinkedMachine(item, command)
          ) {
            continue;
          }
          yield* emit(
            events,
            command,
          )({
            type: "turn-item.updated",
            threadId: command.threadId,
            ...(item.runId === null ? {} : { runId: item.runId }),
            ...(item.nodeId === null ? {} : { nodeId: item.nodeId }),
            occurredAt: now,
            payload: {
              ...item,
              status: "cancelled",
              linkStatus: "cancelled",
              completedAt: now,
              updatedAt: now,
            },
          });
        }
      }
      // The agent asked without waiting, so the answer reaches it as a
      // notification: it starts a turn, or follows the one running. Only the
      // answer that closes the card wakes it, and never a closed thread.
      if (
        wake === undefined ||
        unchanged ||
        projection.thread.archivedAt !== null ||
        projection.thread.deletedAt !== null
      ) {
        return;
      }
      yield* dispatchMessage(
        {
          type: "message.dispatch",
          origin: { kind: "system", event: "connection update" },
          commandId: command.commandId,
          threadId: command.threadId,
          messageId: wake.messageId,
          text: wake.text,
          notification: wake.notification,
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "server",
        },
        events,
        effects,
      );
    },
  );

  /**
   * Closes the link cards still waiting for the user. Their agent stopped
   * waiting long ago, so nobody is woken: stopping or archiving the thread
   * means the user is done with it.
   */
  const closePendingLinkRequests = Effect.fn("orchestrationV2.closePendingLinkRequests")(
    function* (input: {
      readonly command: OrchestrationV2ServerCommand;
      readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
      readonly threadId: ThreadId;
      readonly now: DateTime.Utc;
    }) {
      const { turnItems } = yield* projectionStore
        .getThreadRecords(input.threadId, ["turnItems"], {
          turnItemTypes: ["link_request"],
          turnItemStatuses: ["waiting"],
          messageRoles: [],
        })
        .pipe(mapDispatchError(input.command));
      for (const item of turnItems) {
        if (item.type !== "link_request" || item.linkStatus !== "pending") continue;
        yield* emit(
          input.events,
          input.command,
        )({
          type: "turn-item.updated",
          threadId: input.threadId,
          ...(item.runId === null ? {} : { runId: item.runId }),
          ...(item.nodeId === null ? {} : { nodeId: item.nodeId }),
          occurredAt: input.now,
          payload: {
            ...item,
            status: "cancelled",
            linkStatus: "cancelled",
            completedAt: input.now,
            updatedAt: input.now,
          },
        });
      }
    },
  );

  const dispatchRuntimeRequestRespond = Effect.fn("Orchestrator.dispatchRuntimeRequestRespond")(
    function* (
      command: Extract<OrchestrationV2Command, { readonly type: "runtime-request.respond" }>,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
      effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
      /** The server closes requests itself, as when a thread is settled. */
      byServer = false,
    ) {
      const context = yield* projectionStore
        .getRuntimeResponseContext(command.threadId, command.requestId)
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
          ),
        );
      const runtimeRequest = context.request;
      if (runtimeRequest === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Runtime request ${command.requestId} was not found.`,
        });
      }
      if (runtimeRequest.status !== "pending") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Runtime request ${command.requestId} is ${runtimeRequest.status}.`,
        });
      }
      if (runtimeRequest.responseCapability.type === "not_resumable") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: runtimeRequest.responseCapability.reason,
        });
      }
      const liveCapability =
        runtimeRequest.responseCapability.type === "live" && runtimeRequest.kind !== "user_input"
          ? runtimeRequest.responseCapability
          : undefined;
      if (!byServer) {
        const refusal =
          runtimeRequest.kind === "user_input"
            ? questionAnswerRefusal(command, runtimeRequest)
            : approvalAnswerRefusal(command, context.item);
        if (refusal !== undefined) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: refusal,
          });
        }
      }
      if (command.decision === "discuss" && liveCapability?.supportsDiscuss !== true) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "This approval cannot be discussed.",
        });
      }
      if (
        command.feedback !== undefined &&
        (!command.feedback.trim() ||
          (command.decision === "decline"
            ? liveCapability?.supportsFeedback !== true
            : command.decision !== "discuss"))
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause:
            "Feedback requires a live approval that supports it and a decline or discuss decision.",
        });
      }
      // The provider only declines, and the discussion waits for the next turn: an agent answers a
      // new turn in visible text, where mid-turn it may answer only in its thinking.
      const discussed = command.decision === "discuss";
      const providerSessionId =
        runtimeRequest.responseCapability.type === "live"
          ? runtimeRequest.responseCapability.providerSessionId
          : null;
      const providerSession = context.session;
      if (providerSessionId !== null && providerSession === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Provider session ${providerSessionId} was not found.`,
        });
      }
      let answers = command.answers;
      if (runtimeRequest.kind === "user_input" && answers !== undefined) {
        const decoded = yield* decodeUserInputAnswers(answers).pipe(mapDispatchError(command));
        answers = Object.fromEntries(
          Object.entries(decoded).map(([questionId, answer]) => [
            questionId,
            typeof answer === "object" && "answers" in answer ? answer.answers : answer,
          ]),
        );
      }

      const approvalTurnItem = context.item;
      const resolvedNodeStatus =
        command.decision === "decline" ||
        command.decision === "cancel" ||
        command.decision === "discuss"
          ? ("cancelled" as const)
          : ("completed" as const);
      const declinedByUser =
        approvalTurnItem?.type === "approval_request" &&
        command.byUser === true &&
        (command.decision === "decline" || command.decision === "cancel");
      const replies: string[] = [];
      if (
        runtimeRequest.responseCapability.type === "message" &&
        resolvedNodeStatus !== "cancelled"
      ) {
        if (approvalTurnItem?.type !== "user_input_request") {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "The question for this request was not found.",
          });
        }
        const thread = yield* projectionStore
          .getThread(command.threadId)
          .pipe(mapDispatchError(command));
        const settings = yield* serverSettings
          .settingsOfHome({ homeProfileId: thread.homeProfileId })
          .pipe(mapDispatchError(command));
        if (
          !resolveProjectProviderInstanceEnabled(
            settings,
            thread.projectId,
            thread.providerInstanceId,
          )
        ) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "The provider for this project is disabled.",
          });
        }
        const questionIds = new Set(approvalTurnItem.questions.map((question) => question.id));
        if (
          !Object.entries(answers ?? {}).every(
            ([questionId, answer]) =>
              questionIds.has(questionId) || isMessageQuestionAnswer(answer),
          )
        ) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "Answer each question before sending.",
          });
        }
        for (const question of approvalTurnItem.questions) {
          const answer = answers?.[question.id];
          const answered = isMessageQuestionAnswer(answer);
          // Clients send "" for a skipped optional question, such as an attachment-only answer.
          if (!answered && question.required === false) continue;
          if (!answered) {
            return yield* new OrchestratorDispatchError({
              commandId: command.commandId,
              commandType: command.type,
              cause: "Answer each question before sending.",
            });
          }
          const text = typeof answer === "string" ? answer : answer.join(", ");
          replies.push(`${question.question}\n${text.trim()}`);
        }
        if (replies.length === 0) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "Enter an answer before sending.",
          });
        }
      }

      const now = yield* DateTime.now;
      const resolvedRequest = {
        ...runtimeRequest,
        status: "resolved" as const,
        resolvedAt: now,
        ...(command.decision === undefined
          ? {}
          : command.decision === "discuss"
            ? { decision: "decline" as const, discussed: true }
            : { decision: command.decision }),
        ...(command.repeat === true ? { repeat: true } : {}),
        ...(command.feedback === undefined ? {} : { feedback: command.feedback }),
        ...(answers === undefined ? {} : { answers }),
      };
      const emitEvent = emit(events, command);
      const requestNode = context.node;
      if (command.feedback !== undefined && !discussed) {
        const messageId = MessageId.make(`approval-feedback:${command.requestId}`);
        // Record the reply for every client without dispatching a prompt to the parent agent.
        yield* emitEvent({
          type: "message.updated",
          threadId: command.threadId,
          ...(requestNode?.runId == null ? {} : { runId: requestNode.runId }),
          nodeId: runtimeRequest.nodeId,
          occurredAt: now,
          payload: {
            id: messageId,
            threadId: command.threadId,
            runId: requestNode?.runId ?? null,
            nodeId: runtimeRequest.nodeId,
            role: "user",
            text: command.feedback,
            attachments: [],
            streaming: false,
            createdBy: "user",
            creationSource: "server",
            createdAt: now,
            updatedAt: now,
          },
        });
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: command.threadId,
          ...(requestNode?.runId == null ? {} : { runId: requestNode.runId }),
          nodeId: runtimeRequest.nodeId,
          occurredAt: now,
          payload: {
            id: idAllocator.derive.userTurnItem({ messageId }),
            threadId: command.threadId,
            runId: requestNode?.runId ?? null,
            nodeId: runtimeRequest.nodeId,
            providerThreadId:
              context.item?.providerThreadId ?? requestNode?.providerThreadId ?? null,
            providerTurnId: runtimeRequest.providerTurnId,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: yield* projectionStore
              .getNextTurnItemOrdinal(command.threadId)
              .pipe(
                Effect.mapError(
                  (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
                ),
              ),
            status: "completed",
            title: null,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "user_message",
            messageId,
            inputIntent: "steer",
            text: command.feedback,
            ...(declinedByUser ? { declinedRequestId: command.requestId } : {}),
            attachments: [],
            createdBy: "user",
            creationSource: "server",
          },
        });
      }
      yield* emitEvent({
        type: "runtime-request.updated",
        threadId: command.threadId,
        ...(requestNode?.runId == null ? {} : { runId: requestNode.runId }),
        nodeId: runtimeRequest.nodeId,
        ...(providerSession === undefined
          ? {}
          : {
              driver: providerSession.driver,
              providerInstanceId: providerSession.providerInstanceId,
            }),
        occurredAt: now,
        payload: resolvedRequest,
      });
      if (requestNode !== undefined) {
        yield* emitEvent({
          type: "node.updated",
          threadId: command.threadId,
          ...(requestNode.runId === null ? {} : { runId: requestNode.runId }),
          nodeId: requestNode.id,
          ...(providerSession === undefined
            ? {}
            : {
                driver: providerSession.driver,
                providerInstanceId: providerSession.providerInstanceId,
              }),
          occurredAt: now,
          payload: {
            ...requestNode,
            status: resolvedNodeStatus,
            completedAt: now,
          },
        });
      }

      if (approvalTurnItem !== undefined) {
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: command.threadId,
          ...(approvalTurnItem.runId === null ? {} : { runId: approvalTurnItem.runId }),
          ...(approvalTurnItem.nodeId === null ? {} : { nodeId: approvalTurnItem.nodeId }),
          ...(providerSession === undefined
            ? {}
            : {
                driver: providerSession.driver,
                providerInstanceId: providerSession.providerInstanceId,
              }),
          occurredAt: now,
          payload: {
            ...approvalTurnItem,
            ...(approvalTurnItem.type === "user_input_request" && answers !== undefined
              ? {
                  questionAnswer: {
                    requestId: command.requestId,
                    answers,
                    attachmentsByQuestionId: command.attachmentsByQuestionId ?? {},
                    questionTextById: Object.fromEntries(
                      approvalTurnItem.questions.map((question) => [
                        question.id,
                        question.question,
                      ]),
                    ),
                  },
                }
              : {}),
            ...(declinedByUser
              ? {
                  declinedByUser,
                  ...(command.feedback === undefined ? {} : { declineNote: command.feedback }),
                }
              : {}),
            status: resolvedNodeStatus,
            completedAt: now,
            updatedAt: now,
          },
        });
      }
      // Approving exactly what the user refused ends their refusal. When either request does not name
      // its folder and arguments, or the approval covers a broader pattern, the refusal stays: a new
      // agent then asks once more, which is safer than dropping a refusal that still holds.
      if (
        approvalTurnItem?.type === "approval_request" &&
        approvalTurnItem.exactAction !== undefined &&
        command.byUser === true &&
        resolvedNodeStatus === "completed"
      ) {
        const { turnItems } = yield* projectionStore
          .getThreadRecords(command.threadId, ["turnItems"], {
            turnItemTypes: ["approval_request"],
          })
          .pipe(mapDispatchError(command));
        for (const item of turnItems) {
          if (
            item.type !== "approval_request" ||
            item.declinedByUser !== true ||
            item.requestKind !== approvalTurnItem.requestKind ||
            item.exactAction !== approvalTurnItem.exactAction
          )
            continue;
          yield* emitEvent({
            type: "turn-item.updated",
            threadId: command.threadId,
            ...(item.runId === null ? {} : { runId: item.runId }),
            ...(item.nodeId === null ? {} : { nodeId: item.nodeId }),
            occurredAt: now,
            payload: { ...item, declinedByUser: false, updatedAt: now },
          });
        }
      }
      if (runtimeRequest.responseCapability.type === "message") {
        if (resolvedNodeStatus === "cancelled") return;
        const dispatchMode = yield* replyDispatchMode(command);
        const answer = {
          type: "message.dispatch" as const,
          origin: { kind: "user" as const },
          commandId: command.commandId,
          threadId: command.threadId,
          messageId: MessageId.make(`async-answer:${command.requestId}`),
          text: replies.join("\n\n"),
          attachments: [],
          createdBy: "user" as const,
          creationSource: "server" as const,
          dispatchMode,
        };
        yield* dispatchMessage(answer, events, effects);
        return yield* recordSubagentFollowup(answer, events).pipe(mapDispatchError(answer));
      }
      if (providerSessionId === null) return;
      if (runtimeRequest.kind === "user_input" && resolvedNodeStatus === "completed") {
        const thread = yield* projectionStore
          .getThread(command.threadId)
          .pipe(mapDispatchError(command));
        if (thread.snoozedUntil != null) {
          yield* emitEvent({
            type: "thread.unsnoozed",
            threadId: command.threadId,
            providerInstanceId: thread.providerInstanceId,
            occurredAt: now,
            payload: { ...thread, snoozedUntil: null, snoozedAt: null, updatedAt: now },
          });
        }
      }
      yield* Ref.update(effects, (existing) => [
        ...existing,
        {
          id: `effect:${command.commandId}:runtime-request.respond:${command.requestId}`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: {
            type: "runtime-request.respond",
            providerSessionId,
            requestId: command.requestId,
            ...(discussed
              ? { decision: "discuss" as const }
              : {
                  ...(command.decision === undefined ? {} : { decision: command.decision }),
                  ...(command.repeat === true ? { repeat: true } : {}),
                  ...(command.feedback === undefined ? {} : { feedback: command.feedback }),
                }),
            ...(answers === undefined ? {} : { answers }),
          },
        } satisfies PendingOrchestrationEffectV2,
      ]);
      if (!discussed) return;
      yield* dispatchMessage(
        {
          type: "message.dispatch",
          origin: { kind: "user" },
          commandId: command.commandId,
          threadId: command.threadId,
          messageId: approvalDiscussionMessageId(command.requestId),
          text: approvalDiscussMessage({
            action:
              approvalTurnItem?.type === "approval_request" ? approvalTurnItem.prompt : undefined,
            feedback: command.feedback,
          }),
          attachments: [],
          createdBy: "user",
          creationSource: "server",
          dispatchMode: { type: "queue_after_active" },
        },
        events,
        effects,
      );
    },
  );

  /** Steers the thread's running turn where its provider can; otherwise queues behind it. */
  const replyDispatchMode = Effect.fn("Orchestrator.replyDispatchMode")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "runtime-request.respond" }>,
  ) {
    const {
      run: activeRun,
      providerThread: activeProviderThread,
      providerTurn: activeProviderTurn,
    } = yield* projectionStore
      .getRunningTurnContext(command.threadId)
      .pipe(mapDispatchError(command));
    if (!activeRun || !activeProviderTurn || !activeProviderThread?.providerSessionId) {
      return { type: "queue_after_active" } as const;
    }
    const activeSession = yield* providerSessions.get(activeProviderThread.providerSessionId).pipe(
      Effect.mapError(
        (cause) =>
          new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause,
          }),
      ),
    );
    return Option.isSome(activeSession) &&
      activeSession.value.providerSession.capabilities.turns.supportsActiveSteering
      ? ({ type: "steer_active", targetRunId: activeRun.id } as const)
      : ({ type: "queue_after_active" } as const);
  });

  /**
   * Respond resolves the request before delivery, and a failed delivery cannot
   * tell whether the provider is still waiting, so the answer stays recorded and
   * the timeline shows the failure instead of a run spinning with no question.
   */
  const dispatchRuntimeRequestDeliveryFail = Effect.fn(
    "Orchestrator.dispatchRuntimeRequestDeliveryFail",
  )(function* (
    command: Extract<
      OrchestrationV2InternalCommand,
      { readonly type: "runtime-request.delivery.fail" }
    >,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const thread = yield* projectionStore
      .getThread(command.threadId)
      .pipe(mapDispatchError(command));
    if (thread.deletedAt !== null) return;
    const node = (yield* projectionStore
      .getRuntimeResponseContext(command.threadId, command.requestId)
      .pipe(mapDispatchError(command))).node;
    if (node === undefined) return;
    const now = yield* DateTime.now;
    yield* emit(
      events,
      command,
    )({
      type: "turn-item.updated",
      threadId: command.threadId,
      ...(node.runId === null ? {} : { runId: node.runId }),
      nodeId: node.id,
      providerInstanceId: thread.providerInstanceId,
      occurredAt: now,
      payload: {
        id: TurnItemId.make(`turn-item:runtime-request-delivery-failure:${command.requestId}`),
        threadId: command.threadId,
        runId: node.runId,
        nodeId: node.id,
        providerThreadId: node.providerThreadId,
        providerTurnId: node.providerTurnId,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: yield* nextTurnItemOrdinal({ thread }),
        status: "failed",
        title: "Answer delivery not confirmed",
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "error",
        failure: {
          class: "transport_error",
          message: RUNTIME_REQUEST_DELIVERY_FAILED_MESSAGE,
          code: null,
          retryable: null,
        },
      },
    });
  });

  const dispatchThreadUserInputDismiss = Effect.fn("Orchestrator.dispatchThreadUserInputDismiss")(
    function* (
      command: Extract<OrchestrationV2Command, { readonly type: "thread.user-input.dismiss" }>,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
      effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
    ) {
      const request = yield* projectionStore
        .getRuntimeRequest(command.threadId, command.requestId)
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
          ),
        );
      if (request === undefined || request.status !== "pending") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "This question has already been answered.",
        });
      }
      if (request.kind !== "user_input" || request.responseCapability.type !== "message") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "This question needs an answer. Answer it or stop the turn.",
        });
      }
      yield* dispatchRuntimeRequestRespond(
        {
          type: "runtime-request.respond",
          commandId: command.commandId,
          threadId: command.threadId,
          requestId: command.requestId,
          decision: "cancel",
        },
        events,
        effects,
        true,
      );
    },
  );

  const dispatchQueuedMessagePromoteToSteer = Effect.fn(
    "Orchestrator.dispatchQueuedMessagePromoteToSteer",
  )(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "queued-message.promote-to-steer" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) {
    const projection = yield* loadProjectionForCommand(
      command,
      [
        "runs",
        "nodes",
        "attempts",
        "messages",
        "providerThreads",
        "providerTurns",
        "providerSessions",
        "turnItems",
        "runtimeRequests",
        "subagents",
        "contextTransfers",
      ],
      // User messages measure a restart's model switch. Steering reads root and live nodes only.
      { turnItemTypes: ["user_message"], messageRoles: ["user"], omitSettledLeafNodes: true },
    );
    if (projection.thread.archivedAt !== null || projection.thread.deletedAt !== null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} is not active.`,
      });
    }
    const queuedRun = projection.runs.find((candidate) => candidate.id === command.queuedRunId);
    if (queuedRun === undefined || queuedRun.status !== "queued") {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Queued run ${command.queuedRunId} is not queued.`,
      });
    }
    const queuedRootNode =
      queuedRun.rootNodeId === null
        ? undefined
        : projection.nodes.find((candidate) => candidate.id === queuedRun.rootNodeId);
    const queuedAttempt =
      queuedRun.activeAttemptId === null
        ? undefined
        : projection.attempts.find((candidate) => candidate.id === queuedRun.activeAttemptId);
    const queuedMessage = projection.messages.find(
      (candidate) => candidate.id === queuedRun.userMessageId,
    );
    yield* refuseEditedSince(command, queuedMessage);
    if (joinsMessages(queuedRun)) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "These messages belong together, so they start a turn of their own.",
      });
    }
    if (!command.byUser && queuedRun.queueHeld === true && !resumeReleases(queuedRun)) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause:
          "The agent may have received this message already, so only the user can send it again.",
      });
    }
    if (
      queuedRootNode === undefined ||
      queuedAttempt === undefined ||
      queuedMessage === undefined
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Queued run ${queuedRun.id} is missing message or execution state.`,
      });
    }
    if (
      queuedMessage.delegatedCompletion !== undefined ||
      queuedMessage.notification !== undefined
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "Automatic completion deliveries cannot be promoted to Steer.",
      });
    }
    if (queuedMessage.context?.sideChatRefresh !== undefined) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "A message with newest context starts its own turn.",
      });
    }
    // A steer joins a turn that already started, so the merge-back context would never be sent.
    if (mergeBackTransferForRun(projection, queuedRun.id) !== undefined) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "A Bring back runs as its own turn and cannot be promoted to Steer.",
      });
    }

    const now = yield* DateTime.now;
    const emitEvent = emit(events, command);
    // A scheduled delivery steers on the thread's current pick, so /goal must suit that provider.
    const modelSelection = queuedRunModelSelection(projection, queuedRun);
    const parsedGoalCommand = parseGoalCommand(queuedMessage);
    const goalCommand =
      parsedGoalCommand === null ||
      (yield* goalDriverFor(command, modelSelection.instanceId)) === undefined
        ? null
        : parsedGoalCommand;
    const target = projection.runs.find((run) => run.id === command.targetRunId);
    const targetMessage = projection.messages.find(
      (message) => message.id === target?.userMessageId,
    );
    // Sending a message for another provider now would stop or restart the running turn, so
    // it waits for the run to end. A /goal command keeps its own stop-and-queue handling.
    if (
      goalCommand === null &&
      target !== undefined &&
      target.providerInstanceId !== modelSelection.instanceId
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "A message for another provider starts when the current run ends.",
      });
    }
    // A compacting turn cannot take steering input, so steering skips the compaction instead.
    if (
      target !== undefined &&
      targetMessage !== undefined &&
      isCompactionCommandMessage(targetMessage)
    ) {
      if (goalCommand !== null) {
        yield* ensureGoalCommandSupported(command, queuedMessage, modelSelection.instanceId);
      }
      yield* emitEvent({
        type: "run.updated",
        threadId: command.threadId,
        runId: queuedRun.id,
        nodeId: queuedRootNode.id,
        providerInstanceId: queuedRun.providerInstanceId,
        occurredAt: now,
        payload: { ...queuedRun, queuePosition: 1, inputMessageIds: [queuedRun.userMessageId] },
      });
      const stops =
        isLiveRun(target) && !(yield* stopReachedRun(command, command.threadId, target.id));
      return yield* stopRunForQueuedCommand({
        command,
        events,
        effects,
        projection,
        queuedRunId: queuedRun.id,
        targetRunId: stops ? target.id : undefined,
        reason: "Skipped compaction to send a queued message",
        now,
      });
    }
    // Skipping compaction starts the message as its own turn; steering would join the current one.
    if (queuedRun.freshContext === true) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "A message that starts a fresh session can't steer the current turn.",
      });
    }
    if (goalCommand !== null) {
      yield* ensureGoalCommandSupported(command, queuedMessage, modelSelection.instanceId);
      const goal = projection.providerThreads.find(
        (candidate) => candidate.id === target?.providerThreadId,
      )?.goal;
      yield* emitEvent({
        type: "run.updated",
        threadId: command.threadId,
        runId: queuedRun.id,
        nodeId: queuedRootNode.id,
        providerInstanceId: queuedRun.providerInstanceId,
        occurredAt: now,
        payload: { ...queuedRun, queuePosition: 1 },
      });
      const stops =
        target !== undefined &&
        isLiveRun(target) &&
        goalCommandStopsActiveRun(goalCommand, goal?.status ?? null) &&
        (targetMessage === undefined || !isNativeMaintenanceCommand(targetMessage)) &&
        !(yield* stopReachedRun(command, command.threadId, target.id));
      return yield* stopRunForQueuedCommand({
        command,
        events,
        effects,
        projection,
        queuedRunId: queuedRun.id,
        targetRunId: stops ? target.id : undefined,
        reason: "Stopped to apply /goal",
        now,
      });
    }
    // Dispatch queued this message instead of steering for the same reason. Only the user may still
    // send another sender's message now.
    if (!command.byUser && target !== undefined && messageSender(queuedMessage) !== null) {
      const adapter = yield* providerAdapters
        .get(target.providerInstanceId)
        .pipe(mapDispatchError(command));
      const { turns } = yield* adapter.getCapabilities().pipe(mapDispatchError(command));
      if (turns.activeSteeringInterruptsTools)
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause:
            "Steering with a message the user did not write would cancel the tools running here. It stays queued.",
        });
    }
    if (
      (target?.status === "preparing" ||
        target?.status === "starting" ||
        (target?.status === "running" &&
          !projection.providerTurns.some(
            (turn) => turn.runAttemptId === target.activeAttemptId && turn.status === "running",
          ))) &&
      !(yield* stopReachedRun(command, command.threadId, target.id))
    ) {
      yield* ensureSteeringMessage(command, queuedMessage);
      const adapter = yield* providerAdapters
        .get(target.providerInstanceId)
        .pipe(mapDispatchError(command));
      const capabilities = yield* adapter.getCapabilities().pipe(mapDispatchError(command));
      yield* commandPolicy
        .decideSteeringExecution({
          commandId: command.commandId,
          threadId: command.threadId,
          providerInstanceId: target.providerInstanceId,
          capabilities,
        })
        .pipe(mapDispatchError(command));
      yield* emitEvent({
        type: "run.updated",
        threadId: command.threadId,
        runId: queuedRun.id,
        nodeId: queuedRootNode.id,
        providerInstanceId: queuedRun.providerInstanceId,
        occurredAt: now,
        payload: { ...queuedRun, steerWhenReadyRunId: target.id },
      });
      return;
    }
    yield* emitEvent({
      type: "run.updated",
      threadId: command.threadId,
      runId: queuedRun.id,
      nodeId: queuedRootNode.id,
      providerInstanceId: queuedRun.providerInstanceId,
      occurredAt: now,
      payload: {
        ...queuedRun,
        status: "cancelled",
        queuePosition: null,
        completedAt: now,
      },
    });
    yield* emitEvent({
      type: "run-attempt.updated",
      threadId: command.threadId,
      runId: queuedRun.id,
      nodeId: queuedRootNode.id,
      providerInstanceId: queuedRun.providerInstanceId,
      occurredAt: now,
      payload: {
        ...queuedAttempt,
        status: "cancelled",
        completedAt: now,
      },
    });
    yield* emitEvent({
      type: "node.updated",
      threadId: command.threadId,
      runId: queuedRun.id,
      nodeId: queuedRootNode.id,
      providerInstanceId: queuedRun.providerInstanceId,
      occurredAt: now,
      payload: {
        ...queuedRootNode,
        status: "cancelled",
        completedAt: now,
      },
    });

    yield* dispatchSteerIntoRun({
      command,
      events,
      effects,
      projection,
      modelSelection,
      targetRunId: command.targetRunId,
      messageId: queuedMessage.id,
      writtenAt: queuedMessage.createdAt,
      text: queuedMessage.text,
      attachments: queuedMessage.attachments,
      ...(queuedMessage.context ? { context: queuedMessage.context } : {}),
      createdBy: queuedMessage.createdBy,
      creationSource: queuedMessage.creationSource,
      origin: queuedMessage.origin,
      ...(queuedMessage.scheduledTaskId === undefined
        ? {}
        : { scheduledTaskId: queuedMessage.scheduledTaskId }),
      ...(queuedMessage.senderThreadId === undefined
        ? {}
        : { senderThreadId: queuedMessage.senderThreadId }),
      ...(queuedMessage.linkedSender === undefined
        ? {}
        : { linkedSender: queuedMessage.linkedSender }),
      ...(queuedMessage.idleCompaction === undefined
        ? {}
        : { idleCompaction: queuedMessage.idleCompaction }),
      ...(queuedRun.contextCarry === undefined ? {} : { contextCarry: queuedRun.contextCarry }),
      forceRestart: false,
    });
  });

  const dispatchQueuedRunReorder = Effect.fn("Orchestrator.dispatchQueuedRunReorder")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "queued-run.reorder" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const projection = yield* loadProjectionForCommand(command, ["runs", "messages"], {
      messageRoles: ["user"],
    });
    const queuedRuns = queuedRunsInDeliveryOrder(projection);
    const moving = queuedRuns.find((run) => run.id === command.runId);
    if (moving === undefined) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Run ${command.runId} is not queued.`,
      });
    }
    const movingMessage = projection.messages.find(
      (candidate) => candidate.id === moving.userMessageId,
    );
    if (
      movingMessage?.delegatedCompletion !== undefined ||
      movingMessage?.notification !== undefined
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "Automatic completion deliveries cannot be reordered.",
      });
    }
    const automaticRuns = queuedRuns.filter((run) => isAutomaticCompletionRun(projection, run));
    if (
      command.beforeRunId !== null &&
      automaticRuns.some((run) => run.id === command.beforeRunId)
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "Queued messages cannot be reordered ahead of automatic completion delivery.",
      });
    }
    const reorderableRuns = queuedRuns.filter((run) => !isAutomaticCompletionRun(projection, run));
    const withoutMoving = reorderableRuns.filter((run) => run.id !== command.runId);
    const beforeIndex =
      command.beforeRunId === null
        ? withoutMoving.length
        : withoutMoving.findIndex((run) => run.id === command.beforeRunId);
    if (beforeIndex === -1) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Queue target ${command.beforeRunId} is not queued.`,
      });
    }
    const reordered = [
      ...automaticRuns,
      ...withoutMoving.slice(0, beforeIndex),
      moving,
      ...withoutMoving.slice(beforeIndex),
    ];
    const now = yield* DateTime.now;
    const emitEvent = emit(events, command);
    yield* Effect.forEach(
      reordered,
      (run, index) =>
        Effect.gen(function* () {
          const queuePosition = index + 1;
          if (run.queuePosition === queuePosition) {
            return;
          }
          yield* emitEvent({
            type: "run.updated",
            threadId: command.threadId,
            runId: run.id,
            ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
            providerInstanceId: run.providerInstanceId,
            occurredAt: now,
            payload: {
              ...run,
              queuePosition,
            },
          });
        }),
      { concurrency: 1 },
    );
  });

  const dispatchQueuedRunCancel = Effect.fn("Orchestrator.dispatchQueuedRunCancel")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "queued-run.cancel" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    // Settling disposes a cancelled wake's whole cohort, so a sibling's late result cannot unsettle it.
    disposes: "wake" | "cohort" = "wake",
  ) {
    const projection = yield* loadProjectionForCommand(
      command,
      ["runs", "messages", "nodes", "attempts", "subagents", "turnItems", "contextTransfers"],
      // Cancelling reads the queued run's own message and root node, never a settled leaf.
      {
        turnItemTypes: [],
        messageRoles: ["user"],
        messageRunIds: [command.runId],
        omitSettledLeafNodes: true,
      },
    );
    const queuedRun = projection.runs.find((candidate) => candidate.id === command.runId);
    if (queuedRun === undefined || queuedRun.status !== "queued") {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Run ${command.runId} is not queued.`,
      });
    }
    const queuedMessage = projection.messages.find(
      (candidate) => candidate.id === queuedRun.userMessageId,
    );
    yield* refuseEditedSince(command, queuedMessage);
    const now = yield* DateTime.now;
    if (queuedMessage?.delegatedCompletion !== undefined) {
      yield* disposeDelegatedCompletionCohort({
        command,
        events,
        projection,
        parentRunId: queuedMessage.delegatedCompletion.parentRunId,
        disposition: "disposed",
        now,
        cancelQueuedDelivery: false,
        ...(disposes === "wake"
          ? { interruptedWakeTaskIds: queuedMessage.delegatedCompletion.taskIds }
          : {}),
      });
    }
    yield* emitQueuedRunCancellation({ command, events, projection, run: queuedRun, now });
    const emitEvent = emit(events, command);
    for (const event of failedMergeBackEvents(
      projection,
      queuedRun,
      "Its queued turn was cancelled before delivery.",
      now,
    )) {
      yield* emitEvent(event);
    }
  });

  const dispatchQueuedRunEdit = Effect.fn("Orchestrator.dispatchQueuedRunEdit")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "queued-run.edit" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) {
    if (command.text.trim().length === 0) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Queued run ${command.runId} cannot be edited to an empty message.`,
      });
    }
    const projection = yield* loadProjectionForCommand(command, ["runs", "messages", "turnItems"], {
      turnItemTypes: ["user_message"],
      messageRoles: ["user"],
    });
    const queuedRun = projection.runs.find((candidate) => candidate.id === command.runId);
    if (queuedRun === undefined || queuedRun.status !== "queued") {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Run ${command.runId} is not queued.`,
      });
    }
    if (joinsMessages(queuedRun)) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "Messages that belong together can be sent or removed, but not edited.",
      });
    }
    // The approval covers the message as approved, so a changed message needs a fresh preview.
    if (queuedRun.approvedSwitch !== undefined) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "An approved provider switch cannot be edited. Preview the switch again.",
      });
    }
    const queuedMessage = projection.messages.find(
      (candidate) => candidate.id === queuedRun.userMessageId,
    );
    if (queuedMessage === undefined) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Queued run ${queuedRun.id} has no user message.`,
      });
    }
    if (
      queuedMessage.delegatedCompletion !== undefined ||
      queuedMessage.notification !== undefined
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "Automatic completion deliveries cannot be edited.",
      });
    }
    // The edited text would still read as the user's own.
    if (!command.byUser && messageSender(queuedMessage) === null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause:
          "Only the user can edit a message the user wrote. Send a message of your own instead.",
      });
    }
    if (
      command.byUser &&
      queuedMessage.createdBy === "agent" &&
      queuedMessage.scheduledTaskId === undefined
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "This message is another agent's, so it can be sent or removed, but not edited.",
      });
    }
    const sideChatRefresh = queuedMessage.context?.sideChatRefresh;
    const sideChatRefreshBefore = queuedMessage.context?.sideChatRefreshBefore;
    const sideChatRefreshAfterArchive = queuedMessage.context?.sideChatRefreshAfterArchive;
    if (sideChatRefresh !== undefined && command.text.trimStart().startsWith("/")) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "Newest context can only accompany a regular user prompt.",
      });
    }
    let context = command.context;
    if (context !== undefined) {
      const {
        sideChatRefresh: _incomingSnapshot,
        sideChatRefreshBefore: _incomingCutoff,
        sideChatRefreshAfterArchive: _incomingArchive,
        trackedAsk,
        discussAnswers,
        ...editedContext
      } = context;
      const preservedAsk = context.clearTrackedAsk
        ? undefined
        : (trackedAsk ?? queuedMessage.context?.trackedAsk);
      const preservedDiscussion = discussAnswers ?? queuedMessage.context?.discussAnswers;
      context = {
        ...editedContext,
        ...(preservedAsk === undefined ? {} : { trackedAsk: preservedAsk }),
        ...(preservedDiscussion === undefined ? {} : { discussAnswers: preservedDiscussion }),
        ...(sideChatRefresh === undefined ? {} : { sideChatRefresh }),
        ...(sideChatRefreshBefore === undefined ? {} : { sideChatRefreshBefore }),
        ...(sideChatRefreshAfterArchive === undefined ? {} : { sideChatRefreshAfterArchive }),
      };
    }
    yield* refuseUnattachedFileReferences(command, {
      text: command.text,
      context: context ?? queuedMessage.context,
      attachments: command.attachments ?? queuedMessage.attachments,
    });
    yield* ensureGoalCommandSupported(
      command,
      { text: command.text, attachments: command.attachments ?? queuedMessage.attachments },
      queuedRunModelSelection(projection, queuedRun).instanceId,
    );
    const queuedTurnItem = projection.turnItems.find(
      (candidate) => candidate.type === "user_message" && candidate.messageId === queuedMessage.id,
    );

    const now = yield* DateTime.now;
    const emitEvent = emit(events, command);
    const editedAttachments =
      command.attachments === undefined ? {} : { attachments: command.attachments };
    yield* emitEvent({
      type: "message.updated",
      threadId: command.threadId,
      runId: queuedRun.id,
      ...(queuedRun.rootNodeId === null ? {} : { nodeId: queuedRun.rootNodeId }),
      providerInstanceId: queuedRun.providerInstanceId,
      occurredAt: now,
      // An edit outdates the summary; the card shows the new first line instead.
      payload: {
        ...withoutSummary(queuedMessage),
        text: command.text,
        ...editedAttachments,
        ...(context ? { context } : {}),
        updatedAt: now,
      },
    });
    if (queuedTurnItem !== undefined && queuedTurnItem.type === "user_message") {
      yield* emitEvent({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId: queuedRun.id,
        ...(queuedRun.rootNodeId === null ? {} : { nodeId: queuedRun.rootNodeId }),
        providerInstanceId: queuedRun.providerInstanceId,
        occurredAt: now,
        payload: {
          ...withoutSummary(queuedTurnItem),
          text: command.text,
          ...editedAttachments,
          ...(context ? { context } : {}),
          updatedAt: now,
        },
      });
    }
    // Thread deletion only cleans files the thread still references.
    const keptAttachmentIds = new Set(
      (command.attachments ?? queuedMessage.attachments).map((attachment) => attachment.id),
    );
    const droppedAttachmentIds = queuedMessage.attachments
      .map((attachment) => attachment.id)
      .filter((id) => !keptAttachmentIds.has(id));
    if (droppedAttachmentIds.length > 0) {
      yield* Ref.update(effects, (existing) => [
        ...existing,
        {
          id: `effect:${command.commandId}:attachment.cleanup`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: {
            type: "attachment.cleanup",
            attachmentIds: droppedAttachmentIds,
            skipReferenced: true,
          },
        } satisfies PendingOrchestrationEffectV2,
      ]);
    }
  });

  const subagentCount = (threadId: ThreadId) =>
    projectionStore
      .getSubagentCount(threadId)
      .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })));

  const loadProjectionForCommand = <K extends ProjectionRecordField>(
    command: OrchestrationV2Command,
    fields: ReadonlyArray<K>,
    filter?: ProjectionRecordFilter,
  ) =>
    projectionStore
      .getThreadRecords(commandThreadId(command), fields, filter)
      .pipe(
        Effect.mapError(
          (cause) => new OrchestratorProjectionError({ threadId: commandThreadId(command), cause }),
        ),
      );

  const preparedRunState = (
    command: Extract<
      OrchestrationV2Command,
      {
        readonly type:
          | "prepared-run.release"
          | "prepared-run.progress"
          | "prepared-run.fail"
          | "prepared-run.retry";
      }
    >,
    projection: Pick<
      OrchestrationV2ThreadProjection,
      "runs" | "attempts" | "nodes" | "providerThreads" | "turnItems"
    >,
  ) => {
    const run = projection.runs.find((candidate) => candidate.id === command.runId);
    return run?.status === (command.type === "prepared-run.retry" ? "failed" : "preparing")
      ? findRunPreparation(projection, run)
      : null;
  };

  const dispatchPreparedRunProgress = Effect.fn("Orchestrator.dispatchPreparedRunProgress")(
    function* (
      command: Extract<OrchestrationV2Command, { readonly type: "prepared-run.progress" }>,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    ) {
      const projection = yield* loadProjectionForCommand(
        command,
        ["runs", "attempts", "nodes", "providerThreads", "turnItems"],
        { turnItemTypes: ["command_execution"], turnItemRunId: command.runId },
      );
      const state = preparedRunState(command, projection);
      if (state === null) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Run ${command.runId} is not awaiting workspace preparation.`,
        });
      }
      const now = yield* DateTime.now;
      yield* emit(
        events,
        command,
      )({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId: state.run.id,
        nodeId: state.rootNode.id,
        providerInstanceId: state.run.providerInstanceId,
        occurredAt: now,
        payload: {
          ...state.preparationItem,
          title: command.phase === "worktree" ? "Preparing worktree" : "Starting setup script",
          updatedAt: now,
        },
      });
    },
  );

  const dispatchPreparedRunRelease = Effect.fn("Orchestrator.dispatchPreparedRunRelease")(
    function* (
      command: Extract<OrchestrationV2Command, { readonly type: "prepared-run.release" }>,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
      effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
    ) {
      const projection = yield* loadProjectionForCommand(
        command,
        ["runs", "attempts", "nodes", "providerThreads", "turnItems"],
        { turnItemTypes: ["command_execution"], turnItemRunId: command.runId },
      );
      const state = preparedRunState(command, projection);
      if (state === null) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Run ${command.runId} is not awaiting workspace preparation.`,
        });
      }
      const now = yield* DateTime.now;
      const resolvedRuntimePolicy = yield* runtimePolicy
        .resolve({ thread: projection.thread, modelSelection: state.run.modelSelection })
        .pipe(mapDispatchError(command));
      const checkpointScope = yield* checkpointService
        .prepareRootRunScope({
          threadId: command.threadId,
          runId: state.run.id,
          runOrdinal: state.run.ordinal,
          rootNodeId: state.rootNode.id,
          providerThreadId: state.providerThread.id,
          cwd: resolvedRuntimePolicy.cwd ?? projection.thread.worktreePath ?? process.cwd(),
          createdAt: now,
        })
        .pipe(mapDispatchError(command));
      const emitEvent = emit(events, command);
      yield* emitEvent({
        type: "checkpoint-scope.created",
        threadId: command.threadId,
        runId: state.run.id,
        nodeId: state.rootNode.id,
        providerInstanceId: state.run.providerInstanceId,
        occurredAt: now,
        payload: checkpointScope,
      });
      yield* emitEvent({
        type: "node.updated",
        threadId: command.threadId,
        runId: state.run.id,
        nodeId: state.rootNode.id,
        providerInstanceId: state.run.providerInstanceId,
        occurredAt: now,
        payload: { ...state.rootNode, checkpointScopeId: checkpointScope.id },
      });
      yield* emitEvent({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId: state.run.id,
        nodeId: state.rootNode.id,
        providerInstanceId: state.run.providerInstanceId,
        occurredAt: now,
        payload: {
          ...state.preparationItem,
          status: "completed",
          title: "Workspace ready",
          output: "Workspace preparation completed.",
          exitCode: 0,
          completedAt: now,
          updatedAt: now,
        },
      });
      yield* emitEvent({
        type: "run.updated",
        threadId: command.threadId,
        runId: state.run.id,
        nodeId: state.rootNode.id,
        providerInstanceId: state.run.providerInstanceId,
        occurredAt: now,
        payload: { ...state.run, status: "starting" },
      });
      yield* Ref.update(effects, (existing) => [
        ...existing,
        {
          id: `effect:${command.commandId}:provider-turn.start:${state.run.id}`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: { type: "provider-turn.start", runId: state.run.id },
        } satisfies PendingOrchestrationEffectV2,
      ]);
    },
  );

  const dispatchPreparedRunFail = Effect.fn("Orchestrator.dispatchPreparedRunFail")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "prepared-run.fail" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const projection = yield* loadProjectionForCommand(
      command,
      ["runs", "attempts", "nodes", "providerThreads", "turnItems"],
      { turnItemTypes: ["command_execution", "handoff"], turnItemRunId: command.runId },
    );
    const state = preparedRunState(command, projection);
    if (state === null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Run ${command.runId} is not awaiting workspace preparation.`,
      });
    }
    const now = yield* DateTime.now;
    const emitEvent = emit(events, command);
    for (const event of failedPreparationEvents({
      preparation: state,
      turnItems: projection.turnItems,
      failure: command.failure,
      derive: idAllocator.derive,
      ordinal: yield* nextTurnItemOrdinal(projection),
      now,
    })) {
      yield* emitEvent<OrchestrationV2DomainEvent>(event);
    }
  });

  const dispatchPreparedRunRetry = Effect.fn("Orchestrator.dispatchPreparedRunRetry")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "prepared-run.retry" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const projection = yield* loadProjectionForCommand(
      command,
      ["runs", "attempts", "nodes", "providerThreads", "turnItems"],
      { turnItemTypes: ["command_execution", "error"], turnItemRunId: command.runId },
    );
    const state = preparedRunState(command, projection);
    const failureItem = projection.turnItems.find(
      (candidate): candidate is Extract<OrchestrationV2TurnItem, { readonly type: "error" }> =>
        candidate.type === "error" &&
        candidate.status === "failed" &&
        candidate.failure.code === ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
    );
    if (
      state === null ||
      state.run.workspacePreparation === undefined ||
      failureItem === undefined ||
      projection.thread.archivedAt !== null ||
      projection.thread.deletedAt !== null
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Run ${command.runId} has no failed workspace preparation to retry.`,
      });
    }
    if (projection.runs.some((run) => run.id !== state.run.id && isActiveRun(run))) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "Another run is active on this thread.",
      });
    }
    const now = yield* DateTime.now;
    const emitEvent = emit(events, command);
    const scope = {
      threadId: command.threadId,
      runId: state.run.id,
      nodeId: state.rootNode.id,
      providerInstanceId: state.run.providerInstanceId,
      occurredAt: now,
    };
    yield* emitEvent({
      ...scope,
      type: "turn-item.updated",
      payload: { ...failureItem, status: "cancelled", updatedAt: now },
    });
    yield* emitEvent({
      ...scope,
      type: "turn-item.updated",
      payload: {
        ...withoutPreparationResult(state.preparationItem),
        status: "running",
        title: WORKSPACE_PREPARATION_INPUT,
        completedAt: null,
        updatedAt: now,
      },
    });
    yield* emitEvent({
      ...scope,
      type: "run-attempt.updated",
      payload: { ...state.attempt, status: "pending", completedAt: null },
    });
    yield* emitEvent({
      ...scope,
      type: "node.updated",
      payload: { ...state.rootNode, status: "pending", completedAt: null },
    });
    yield* emitEvent({
      ...scope,
      type: "run.updated",
      payload: { ...state.run, status: "preparing", completedAt: null },
    });
    // Messages held when this preparation failed follow the run again. A hold
    // from a later run (a stop, say) is not this failure's to release.
    const failureOwnsQueue = latestExecutedRun(projection.runs)?.id === state.run.id;
    const held = projection.runs.filter(
      (run) => failureOwnsQueue && run.status === "queued" && run.queueHeld === true,
    );
    for (const run of releaseHolds(held)) {
      yield* emitEvent({
        type: "run.updated",
        threadId: command.threadId,
        runId: run.id,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: run,
      });
    }
  });

  // Ends each native subagent's record, its own thread's runless root turns, and the
  // subagents it started there, which a provider can record on that thread rather than its parent's.
  const endNativeSubagentTrees = Effect.fn("Orchestrator.endNativeSubagentTrees")(
    function* (input: {
      readonly command: Extract<
        OrchestrationV2ServerCommand,
        { readonly type: "run.interrupt" | "thread.background-work.settle" | "thread.stop" }
      >;
      readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
      readonly dying: ReadonlyArray<DyingNativeSubagent>;
      readonly childThreadIds: Set<ThreadId>;
      readonly now: DateTime.Utc;
    }) {
      const allocateEventId = () =>
        idAllocator.allocate.event({
          threadId: input.command.threadId,
          commandId: input.command.commandId,
        });
      const dying = [...input.dying];
      const { childThreadIds } = input;
      for (const { projection, subagent } of dying) {
        const ended = yield* endOrphanedNativeSubagent({
          projection,
          subagentId: subagent.subagentId,
          status: "interrupted",
          now: input.now,
          emitted: yield* Ref.get(input.events),
          allocateEventId,
        }).pipe(mapDispatchError(input.command));
        yield* Ref.update(input.events, (events) => [...events, ...ended]);
        const childThreadId = subagent.childThreadId;
        if (
          subagent.origin !== "provider_native" ||
          childThreadId === null ||
          childThreadIds.has(childThreadId)
        ) {
          continue;
        }
        childThreadIds.add(childThreadId);
        const child = yield* projectionStore
          .getThreadRecords(childThreadId, ["nodes", "providerTurns", "subagents", "turnItems"], {
            // Runless items are the subagent's; any run there is the user's own.
            turnItemRunIds: [null],
            turnItemStatuses: ["pending", "running", "waiting"],
          })
          .pipe(
            Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.succeed(null) }),
            mapDispatchError(input.command),
          );
        if (child === null) continue;
        const childEnded = yield* endRunlessRootTurns({
          threadId: childThreadId,
          providerInstanceId: subagent.providerInstanceId,
          projection: child,
          status: "interrupted",
          now: input.now,
          emitted: yield* Ref.get(input.events),
          allocateEventId,
        }).pipe(mapDispatchError(input.command));
        yield* Ref.update(input.events, (events) => [...events, ...childEnded]);
        for (const nested of child.turnItems) {
          if (nested.type === "subagent") dying.push({ projection: child, subagent: nested });
        }
        for (const nested of child.subagents) {
          if (nested.origin === "provider_native" && nested.runId === null) {
            dying.push({ projection: child, subagent: nativeSubagentRef(nested) });
          }
        }
      }
    },
  );

  const settleBackgroundWork = Effect.fn("Orchestrator.settleBackgroundWork")(function* (input: {
    readonly command: Extract<
      OrchestrationV2ServerCommand,
      { readonly type: "run.interrupt" | "thread.background-work.settle" }
    >;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly projection: Pick<
      OrchestrationV2ThreadProjection,
      "runs" | "nodes" | "subagents" | "turnItems" | "providerThreads"
    >;
    readonly stoppedProviderThreadId: OrchestrationV2ProviderThread["id"] | null;
    readonly throughRunOrdinal: number;
    readonly now: DateTime.Utc;
  }) {
    const emitEvent = emit(input.events, input.command);
    const runOrdinals = new Map(input.projection.runs.map((run) => [run.id, run.ordinal]));
    const childThreadIds = new Set<ThreadId>();
    const liveness = new Map<string, boolean>();
    const hasLiveSession = Effect.fn("Orchestrator.hasLiveSession")(function* (
      providerThreadId: OrchestrationV2ProviderThread["id"],
    ) {
      const known = liveness.get(providerThreadId);
      if (known !== undefined) return known;
      const sessionId = input.projection.providerThreads.find(
        (candidate) => candidate.id === providerThreadId,
      )?.providerSessionId;
      const live =
        sessionId !== null &&
        sessionId !== undefined &&
        Option.isSome(
          yield* providerSessions.get(sessionId).pipe(Effect.orElseSucceed(() => Option.none())),
        );
      liveness.set(providerThreadId, live);
      return live;
    });
    const stillReportsBackgroundWork = Effect.fnUntraced(function* (
      providerThread: OrchestrationV2ProviderThread,
    ) {
      if (providerThread.providerSessionId == null) return false;
      const session = yield* providerSessions
        .get(providerThread.providerSessionId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isNone(session) || session.value.hasPendingBackgroundWorkForThread === undefined) {
        return false;
      }
      return yield* session.value
        .hasPendingBackgroundWorkForThread(providerThread)
        // A failed probe cannot confirm that the work ended.
        .pipe(Effect.catchCause(() => Effect.succeed(true)));
    });
    for (const item of pendingBackgroundTurnItems({
      turnItems: input.projection.turnItems,
      runs: input.projection.runs,
    })) {
      const itemRunOrdinal = item.runId === null ? undefined : runOrdinals.get(item.runId);
      if (itemRunOrdinal !== undefined && itemRunOrdinal > input.throughRunOrdinal) continue;
      const providerThreadId = item.providerThreadId ?? null;
      if (
        providerThreadId !== null &&
        providerThreadId !== input.stoppedProviderThreadId &&
        (yield* hasLiveSession(providerThreadId))
      ) {
        continue;
      }
      const run = input.projection.runs.find((candidate) => candidate.id === item.runId);
      yield* emitEvent({
        type: "turn-item.updated",
        threadId: input.command.threadId,
        ...(item.runId === null ? {} : { runId: item.runId }),
        ...(item.nodeId === null ? {} : { nodeId: item.nodeId }),
        ...(run === undefined ? {} : { providerInstanceId: run.providerInstanceId }),
        occurredAt: input.now,
        payload: {
          ...item,
          status: "interrupted",
          completedAt: input.now,
          updatedAt: input.now,
        },
      });
      if (item.type !== "subagent") continue;
      // A native subagent died with the process too.
      yield* endNativeSubagentTrees({
        command: input.command,
        events: input.events,
        dying: [{ projection: input.projection, subagent: item }],
        childThreadIds,
        now: input.now,
      });
    }
    for (const providerThread of input.projection.providerThreads) {
      if ((providerThread.pendingBackgroundTasks?.length ?? 0) === 0) continue;
      if (providerThread.id === input.stoppedProviderThreadId) {
        // A refused newer start can take ownership and reject the stopped
        // turn's roster clear. Reconcile it without hiding surviving work.
        if (yield* stillReportsBackgroundWork(providerThread)) continue;
      } else if (yield* hasLiveSession(providerThread.id)) {
        continue;
      }
      yield* emitEvent({
        type: "provider-thread.updated",
        threadId: input.command.threadId,
        driver: providerThread.driver,
        providerInstanceId: providerThread.providerInstanceId,
        occurredAt: input.now,
        payload: {
          ...providerThread,
          status:
            providerThread.status === "active" &&
            providerThread.lastRunOrdinal !== null &&
            providerThread.lastRunOrdinal <= input.throughRunOrdinal
              ? "idle"
              : providerThread.status,
          pendingBackgroundTasks: [],
          updatedAt: input.now,
        },
      });
    }
  });

  const runInterruptRequest = Effect.fnUntraced(function* (
    command: Extract<
      OrchestrationV2ServerCommand,
      { readonly type: "run.interrupt" | "thread.background-work.settle" | "thread.stop" }
    >,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    runId: RunId,
  ) {
    const isRequest = (
      item: OrchestrationV2TurnItem,
    ): item is Extract<OrchestrationV2TurnItem, { readonly type: "run_interrupt_request" }> =>
      item.runId === runId && item.type === "run_interrupt_request";
    const pending = (yield* Ref.get(events))
      .flatMap((event) => (event.type === "turn-item.updated" ? [event.payload] : []))
      .findLast(isRequest);
    if (pending !== undefined) return pending;
    const { turnItems } = yield* projectionStore
      .getThreadRecords(command.threadId, ["turnItems"], {
        turnItemTypes: ["run_interrupt_request"],
        turnItemRunIds: [runId],
      })
      .pipe(mapDispatchError(command));
    return turnItems.find(isRequest);
  });

  // A successful Stop may have no terminal event to ingest: the session or
  // native turn already died, or its final write failed when storage filled.
  const settleInterruptedRun = Effect.fn("Orchestrator.settleInterruptedRun")(function* (input: {
    readonly command: Extract<
      OrchestrationV2ServerCommand,
      { readonly type: "run.interrupt" | "thread.background-work.settle" }
    >;
    readonly projection: Pick<
      OrchestrationV2ThreadProjection,
      | "thread"
      | "runs"
      | "attempts"
      | "nodes"
      | "subagents"
      | "runtimeRequests"
      | "messages"
      | "turnItems"
      | "providerThreads"
    >;
    readonly providerTurn: OrchestrationV2ProviderTurn;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>;
    readonly now: DateTime.Utc;
  }) {
    const attempt = input.projection.attempts.find(
      (candidate) => candidate.id === input.providerTurn.runAttemptId,
    );
    const run = input.projection.runs.find((candidate) => candidate.id === attempt?.runId);
    const rootNode = input.projection.nodes.find((candidate) => candidate.id === run?.rootNodeId);
    if (
      attempt === undefined ||
      run === undefined ||
      rootNode === undefined ||
      run.activeAttemptId !== attempt.id ||
      run.status !== "running" ||
      attempt.status === "pending"
    )
      return;
    const emitEvent = emit(input.events, input.command);
    const base = {
      threadId: input.command.threadId,
      runId: run.id,
      nodeId: rootNode.id,
      providerInstanceId: run.providerInstanceId,
      occurredAt: input.now,
    };
    if (input.providerTurn.status === "running") {
      yield* emitEvent({
        ...base,
        type: "provider-turn.updated",
        payload: {
          ...input.providerTurn,
          status: "interrupted",
          completedAt: input.now,
        },
      });
    }
    // An attempt that already ended keeps its status; only its run was left running.
    if (attempt.status === "running") {
      yield* emitEvent({
        ...base,
        type: "run-attempt.updated",
        payload: {
          ...attempt,
          status: "interrupted",
          completedAt: input.now,
        },
      });
    }
    const providerThread = input.projection.providerThreads.find(
      (candidate) => candidate.id === input.providerTurn.providerThreadId,
    );
    if (providerThread?.status === "active" && providerThread.lastRunOrdinal === run.ordinal) {
      yield* emitEvent({
        ...base,
        type: "provider-thread.updated",
        payload: { ...providerThread, status: "idle", updatedAt: input.now },
      });
    }
    for (const message of input.projection.messages) {
      if (message.runId !== run.id || !message.streaming) continue;
      yield* emitEvent({
        ...base,
        ...(message.nodeId === null ? {} : { nodeId: message.nodeId }),
        type: "message.updated",
        payload: { ...message, streaming: false, updatedAt: input.now },
      });
    }
    const delegatedNodeIds = new Set(
      input.projection.subagents
        .filter((subagent) => subagent.origin === "app_owned")
        .map((subagent) => subagent.id),
    );
    // Callers load only tool and message items; the request cards close with the requests below.
    const requestCards = yield* projectionStore
      .getThreadRecords(run.threadId, ["turnItems"], {
        turnItemTypes: ["approval_request", "user_input_request"],
        turnItemRunIds: [run.id],
        turnItemStatuses: ["waiting"],
      })
      .pipe(mapDispatchError(input.command));
    const cascaded = yield* RunExecutionService.cascadeTerminalizeRunOwnedSubagents({
      run,
      status: "interrupted",
      completedAt: input.now,
      allocateEventId: () =>
        idAllocator.allocate.event({
          threadId: input.command.threadId,
          commandId: input.command.commandId,
        }),
      open: {
        subagents: new Map(
          input.projection.subagents
            .filter((task) => task.runId === run.id && task.origin !== "app_owned")
            .map((task) => [task.id, task]),
        ),
        nodes: new Map(
          input.projection.nodes
            .filter((node) => node.runId === run.id && !delegatedNodeIds.has(node.id))
            .map((node) => [node.id, node]),
        ),
        turnItems: new Map(),
        childTurnItems: new Map(
          [
            ...input.projection.turnItems.filter(
              (item) =>
                item.runId === run.id &&
                (item.type === "assistant_message" || item.type === "reasoning"),
            ),
            ...requestCards.turnItems,
          ].map((item) => [item.id, item]),
        ),
        linkedChildThreadIds: new Set([run.threadId]),
      },
    }).pipe(mapDispatchError(input.command));
    yield* Ref.update(input.events, (events) => [...events, ...cascaded]);
    for (const request of input.projection.runtimeRequests) {
      if (
        request.status !== "pending" ||
        !input.projection.nodes.some((node) => node.id === request.nodeId && node.runId === run.id)
      )
        continue;
      yield* emitEvent({
        ...base,
        nodeId: request.nodeId,
        type: "runtime-request.updated",
        payload: {
          ...request,
          status: "cancelled",
          resolvedAt: input.now,
          responseCapability: { type: "not_resumable", reason: "The run was interrupted." },
        },
      });
    }
    if (providerThread !== undefined) {
      yield* emitEvent({
        ...base,
        type: "turn-item.updated",
        payload: RunExecutionService.makeInterruptResultTurnItem({
          idAllocator,
          run,
          rootNode,
          providerThread,
          reason:
            (input.command.type === "thread.background-work.settle"
              ? input.command.reason
              : undefined) ??
            (yield* runInterruptRequest(input.command, input.events, run.id))?.message,
          completedAt: input.now,
        }),
      });
    }
    if (input.command.byUserAt !== undefined)
      yield* markStoppedRun({ ...input, thread: input.projection.thread, run });
    const { delegatedCompletion: _delegatedCompletion, ...runWithoutDelegatedCompletion } = run;
    yield* emitEvent({
      ...base,
      type: "run.updated",
      payload: {
        ...runWithoutDelegatedCompletion,
        status: "interrupted",
        completedAt: input.now,
      },
    });
    const scopeId = rootNode.checkpointScopeId;
    if (scopeId !== null) {
      yield* Ref.update(input.effects, (effects) => [
        ...effects,
        {
          id: `effect:checkpoint.capture:${run.id}`,
          commandId: CommandId.make(`command:effect:checkpoint.capture:${run.id}`),
          threadId: input.command.threadId,
          request: {
            type: "checkpoint.capture",
            runId: run.id,
            scopeId,
          },
        } satisfies PendingOrchestrationEffectV2,
      ]);
    }
  });

  /** Late tool calls and restart continuations must not outlive Stop. */
  const stopReachedRun = (
    command: OrchestrationV2ServerCommand,
    threadId: ThreadId,
    runId: RunId,
  ) => projectionStore.hasRunInterruptRequest(threadId, runId).pipe(mapDispatchError(command));

  const markStoppedRun = Effect.fnUntraced(function* (input: {
    readonly command: Extract<
      OrchestrationV2ServerCommand,
      { readonly type: "run.interrupt" | "thread.background-work.settle" | "thread.stop" }
    >;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly thread: OrchestrationV2AppThread;
    readonly run: OrchestrationV2Run;
    readonly now: DateTime.Utc;
  }) {
    const { command, events, thread, run, now } = input;
    if (run.rootNodeId === null || run.providerThreadId === null) return;
    const pendingItems = (yield* Ref.get(events)).flatMap((event) =>
      event.type === "turn-item.updated" ? [event.payload] : [],
    );
    const recorded = yield* runInterruptRequest(command, events, run.id);
    // The user's word is added to someone else's stop only while the turn it is about still runs.
    if (recorded && (recorded.byUserAt || command.byUserAt === undefined || !isActiveRun(run)))
      return;
    yield* emit(
      events,
      command,
    )({
      type: "turn-item.updated",
      threadId: thread.id,
      runId: run.id,
      nodeId: run.rootNodeId,
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: {
        id: idAllocator.derive.runSignalTurnItem({ runId: run.id, signal: "interrupt-request" }),
        threadId: thread.id,
        runId: run.id,
        nodeId: run.rootNodeId,
        providerThreadId: run.providerThreadId,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: yield* nextTurnItemOrdinal({ thread, turnItems: pendingItems }),
        status: "completed",
        title: "Interrupt requested",
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "run_interrupt_request",
        message: command.reason ?? RunExecutionService.USER_STOP_REASON,
        ...(command.byUserAt === undefined ? {} : { byUserAt: command.byUserAt }),
      },
    });
  });

  const disposeStoppedCompletionCohort = Effect.fn("Orchestrator.disposeStoppedCompletionCohort")(
    function* (
      input: Omit<
        Parameters<typeof disposeDelegatedCompletionCohort>[0],
        "projection" | "disposition" | "command"
      > & {
        readonly command: Extract<
          OrchestrationV2ServerCommand,
          { readonly type: "run.interrupt" | "thread.stop" }
        >;
        readonly projection: Pick<OrchestrationV2ThreadProjection, "runs" | "subagents">;
      },
    ) {
      const { command, events, parentRunId, projection } = input;
      const parentRun =
        projection.runs.find((run) => run.id === parentRunId) ??
        (yield* projectionStore
          .getRun(command.threadId, parentRunId)
          .pipe(mapDispatchError(command)));
      if (
        parentRun === undefined ||
        (parentRun.delegatedCompletion === undefined &&
          !projection.subagents.some(
            (task) => task.origin === "app_owned" && task.runId === parentRunId,
          ))
      )
        return;
      yield* disposeDelegatedCompletionCohort({
        ...input,
        disposition: "stopped",
        projection: yield* getProjectionWithPendingEvents(command.threadId, events),
      });
    },
  );

  const holdStoppedThread = Effect.fn("Orchestrator.holdStoppedThread")(function* (input: {
    readonly command: Extract<
      OrchestrationV2ServerCommand,
      { readonly type: "run.interrupt" | "thread.stop" }
    >;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly projection: Pick<OrchestrationV2ThreadProjection, "thread" | "runs" | "subagents">;
    readonly cohortRunIds: ReadonlyArray<RunId>;
    readonly now: DateTime.Utc;
  }) {
    const emitEvent = emit(input.events, input.command);
    const { runs, subagents } = input.projection;
    let { thread } = input.projection;
    let recovery = thread.limitRecovery;
    const latest = latestExecutedRun(runs);
    if (latest?.status === "failed") {
      const { turnItems } = yield* projectionStore
        .getThreadRecords(thread.id, ["turnItems"], {
          turnItemTypes: ["error"],
          turnItemRunIds: [latest.id],
        })
        .pipe(mapDispatchError(input.command));
      const failure = latestRootProviderFailure(latest, turnItems);
      if (
        failure?.class === "usage_limit" &&
        failure.resetAt != null &&
        Number.isFinite(Date.parse(failure.resetAt)) &&
        (recovery?.runId !== latest.id || recovery.resetAt !== failure.resetAt)
      ) {
        recovery = {
          runId: latest.id,
          resetAt: failure.resetAt,
          autoResume: false,
          snooze: false,
        };
      }
    }
    if (recovery && (recovery !== thread.limitRecovery || recovery.autoResume)) {
      thread = {
        ...thread,
        limitRecovery: {
          ...recovery,
          autoResume: false,
          requestId: input.command.commandId,
        },
        updatedAt: input.now,
      };
      yield* emitEvent({
        type: "thread.metadata-updated",
        threadId: thread.id,
        occurredAt: input.now,
        payload: thread,
      });
    }
    const queuedRuns = runs.filter((run) => run.status === "queued");
    const queuedMessages =
      queuedRuns.length === 0
        ? []
        : (yield* projectionStore
            .getThreadRecords(thread.id, ["messages"], {
              messageIds: queuedRuns.map((run) => run.userMessageId),
            })
            .pipe(
              Effect.mapError(
                (cause) => new OrchestratorProjectionError({ threadId: thread.id, cause }),
              ),
            )).messages;
    const bufferedMessageIds = new Set(
      queuedMessages.filter(isBufferedProviderNotification).map((message) => message.id),
    );
    for (const run of runs) {
      // A resumed queue can have a lower ordinal than a pending continuation source.
      // Stop must reach those sources even when interrupting the resumed run succeeds.
      if (
        (run.status === "cancelled" ||
          (run.status === "failed" && run.restartContinuationOfRunId !== undefined)) &&
        (yield* awaitsRestartContinuation(run).pipe(mapDispatchError(input.command)))
      ) {
        yield* markStoppedRun({ ...input, thread, run });
      }
      if (run.status !== "queued") continue;
      if (bufferedMessageIds.has(run.userMessageId)) {
        yield* dispatchQueuedRunCancel(
          {
            type: "queued-run.cancel",
            commandId: input.command.commandId,
            threadId: thread.id,
            runId: run.id,
          },
          input.events,
        );
        continue;
      }
      if (run.queueHeld === true) continue;
      yield* emitEvent({
        type: "run.updated",
        threadId: thread.id,
        runId: run.id,
        providerInstanceId: run.providerInstanceId,
        occurredAt: input.now,
        payload: { ...run, queueHeld: true },
      });
    }
    const pullRequests = thread.pullRequests ?? [];
    if (pullRequests.some((link) => link.watch !== undefined)) {
      yield* emitEvent({
        type: "thread.pull-request-synced",
        threadId: thread.id,
        providerInstanceId: thread.providerInstanceId,
        occurredAt: input.now,
        payload: {
          ...thread,
          pullRequests: pullRequests.map((link) => withPullRequestWatch(link, undefined)),
        },
      });
    }
    const cohortRunIds = new Set(input.cohortRunIds);
    for (const run of runs) {
      if (run.delegatedCompletion?.delivery != null) cohortRunIds.add(run.id);
    }
    for (const task of subagents) {
      const delivery = task.completionDelivery?.state;
      if (
        task.origin === "app_owned" &&
        task.runId !== null &&
        delivery !== "acknowledged" &&
        delivery !== "delivered" &&
        delivery !== "disposed"
      ) {
        cohortRunIds.add(task.runId);
      }
    }
    // Each disposal reads the events the ones before it wrote.
    for (const parentRunId of cohortRunIds) {
      yield* disposeStoppedCompletionCohort({
        command: input.command,
        events: input.events,
        projection: input.projection,
        parentRunId,
        now: input.now,
      });
    }
    yield* closePendingLinkRequests({ ...input, threadId: thread.id });
  });

  const dispatchInterruptUnresponsive = Effect.fn("Orchestrator.dispatchInterruptUnresponsive")(
    function* (
      command: Extract<
        OrchestrationV2InternalCommand,
        { readonly type: "thread.interrupt.unresponsive" }
      >,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    ) {
      const { providerTurn } = yield* projectionStore
        .getProviderControlContext(command.threadId, {
          providerThreadId: command.providerThreadId,
          providerTurnId: command.providerTurnId,
        })
        .pipe(mapDispatchError(command));
      const { runs } = yield* projectionStore
        .getThreadRecords(command.threadId, ["runs"])
        .pipe(mapDispatchError(command));
      const run = runs.find(
        (candidate) =>
          providerTurn !== undefined && candidate.activeAttemptId === providerTurn.runAttemptId,
      );
      // A settled run still counts: Stop may have targeted its background work.
      if (run === undefined) return;
      const { turnItems } = yield* projectionStore
        .getThreadRecords(command.threadId, ["turnItems"], {
          turnItemTypes: ["run_interrupt_request", "run_interrupt_result"],
          turnItemRunIds: [run.id],
        })
        .pipe(mapDispatchError(command));
      // A provider that stopped late already wrote the result; it needs no Force stop.
      if (turnItems.some((item) => item.type === "run_interrupt_result")) return;
      const request = turnItems.find((item) => item.type === "run_interrupt_request");
      if (request?.type !== "run_interrupt_request" || request.unresponsiveAt !== undefined) return;
      const now = yield* DateTime.now;
      yield* emit(
        events,
        command,
      )({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId: run.id,
        ...(request.nodeId === null ? {} : { nodeId: request.nodeId }),
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: { ...request, unresponsiveAt: now, updatedAt: now },
      });
    },
  );

  const dispatchBackgroundWorkSettle = Effect.fn("Orchestrator.dispatchBackgroundWorkSettle")(
    function* (
      command: Extract<
        OrchestrationV2InternalCommand,
        { readonly type: "thread.background-work.settle" }
      >,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
      effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
    ) {
      const [projection, stopped] = yield* Effect.all([
        projectionStore.getThreadRecords(
          command.threadId,
          [
            "runs",
            "attempts",
            "nodes",
            "subagents",
            "runtimeRequests",
            "turnItems",
            "providerThreads",
          ],
          {
            turnItemTypes: [
              "command_execution",
              "dynamic_tool",
              "subagent",
              "assistant_message",
              "reasoning",
            ],
            turnItemStatuses: ["pending", "running", "waiting"],
          },
        ),
        projectionStore.getProviderControlContext(command.threadId, {
          providerThreadId: command.providerThreadId,
          providerTurnId: command.providerTurnId,
        }),
      ]).pipe(
        Effect.mapError(
          (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
        ),
      );
      if (command.subagent !== undefined) {
        const outcome = command.subagent.outcome;
        const subagent = projection.subagents.find((task) => task.id === command.subagent?.id);
        if (
          subagent?.origin !== "provider_native" ||
          !["pending", "running", "waiting"].includes(subagent.status) ||
          (subagent.startedAt !== null &&
            DateTime.toEpochMillis(subagent.startedAt) >
              DateTime.toEpochMillis(command.subagent.stoppedAt))
        )
          return;
        const now = yield* DateTime.now;
        const allocateEventId = () =>
          idAllocator.allocate.event({
            threadId: command.threadId,
            commandId: command.commandId,
          });
        const ended = yield* endOrphanedNativeSubagent({
          projection,
          subagentId: subagent.id,
          result: outcome.result,
          status: outcome.status,
          completedAt: outcome.completedAt,
          now,
          emitted: yield* Ref.get(events),
          allocateEventId,
        }).pipe(mapDispatchError(command));
        yield* Ref.update(events, (current) => [...current, ...ended]);
        if (subagent.childThreadId !== null) {
          const child = yield* projectionStore
            .getThreadRecords(subagent.childThreadId, ["nodes", "providerTurns", "turnItems"], {
              turnItemRunIds: [null],
              turnItemStatuses: ["pending", "running", "waiting"],
            })
            .pipe(
              Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.succeed(null) }),
              mapDispatchError(command),
            );
          if (child !== null) {
            const childEnded = yield* endRunlessRootTurns({
              threadId: subagent.childThreadId,
              providerInstanceId: subagent.providerInstanceId,
              projection: child,
              status: outcome.status,
              completedAt: outcome.completedAt,
              now,
              emitted: yield* Ref.get(events),
              allocateEventId,
            }).pipe(mapDispatchError(command));
            yield* Ref.update(events, (current) => [...current, ...childEnded]);
          }
        }
        return;
      }
      const stoppedRunId = projection.attempts.find(
        (attempt) => attempt.id === stopped.providerTurn?.runAttemptId,
      )?.runId;
      const stoppedRun = projection.runs.find((run) => run.id === stoppedRunId);
      if (
        stoppedRun === undefined ||
        (["preparing", "starting", "running"].includes(stoppedRun.status) &&
          stoppedRun.activeAttemptId !== stopped.providerTurn?.runAttemptId)
      )
        return;
      const now = yield* DateTime.now;
      if (stopped.providerTurn !== undefined && stoppedRun.status === "running") {
        const output = yield* projectionStore
          .getThreadRecords(command.threadId, ["messages"], {
            messageRunIds: [stoppedRun.id],
            messageRoles: ["assistant"],
          })
          .pipe(mapDispatchError(command));
        yield* settleInterruptedRun({
          command,
          projection: { ...projection, messages: output.messages },
          providerTurn: stopped.providerTurn,
          events,
          effects,
          now,
        });
      }
      // A new turn may have started since Stop; its work is not this Stop's.
      if (
        projection.runs.some(
          (run) =>
            run.id !== stoppedRun.id &&
            (run.status === "preparing" || run.status === "starting" || run.status === "running"),
        )
      ) {
        return;
      }
      yield* settleBackgroundWork({
        command,
        events,
        projection,
        stoppedProviderThreadId: command.providerThreadId,
        throughRunOrdinal: stoppedRun.ordinal,
        now,
      });
    },
  );

  const dispatchSubagentStop = Effect.fn("Orchestrator.dispatchSubagentStop")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "subagent.stop" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) {
    const projection = yield* loadProjectionForCommand(command, [
      "runs",
      "subagents",
      "providerThreads",
      "providerTurns",
    ]);
    const run = projection.runs.find((candidate) => candidate.id === command.runId);
    const subagent = projection.subagents.find((candidate) => candidate.id === command.subagentId);
    // User Stop cancels app-owned tasks with no bound child run unless they are the child's
    // original task, regardless of other child work. Bound runs keep their settlement path
    // because results may still arrive; the client's next child stop interrupts the run.
    // Rewrite ended tasks so clients with stale copies see them end.
    if (
      subagent?.origin === "app_owned" &&
      subagent.childThreadId !== null &&
      subagent.runId === command.runId
    ) {
      const childThreadId = subagent.childThreadId;
      const child = yield* projectionStore.getThreadRecords(childThreadId, ["runs"]).pipe(
        Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.succeed(null) }),
        Effect.mapError(
          (cause) => new OrchestratorProjectionError({ threadId: childThreadId, cause }),
        ),
      );
      const active = isOrchestrationV2WorkActive(subagent.status);
      if (
        active &&
        child !== null &&
        ((child.thread.forkedFrom?.type === "node" &&
          child.thread.forkedFrom.nodeId === subagent.id) ||
          child.runs.some((run) => run.delegatedTaskId === subagent.id))
      )
        return;
      const records = yield* loadProjectionForCommand(command, ["nodes", "turnItems"], {
        turnItemTypes: ["subagent"],
        turnItemRunIds: [subagent.runId],
        omitSettledLeafNodes: true,
      });
      const now = yield* DateTime.now;
      return yield* writeAppOwnedTask({
        command,
        events,
        task: active ? cancelledAppOwnedTask(subagent, now) : subagent,
        nodes: records.nodes,
        turnItems: records.turnItems,
        now,
      });
    }
    if (
      subagent === undefined ||
      subagent.runId !== command.runId ||
      subagent.origin !== "provider_native" ||
      subagent.driver !== "claudeAgent" ||
      subagent.nativeTaskRef?.strength !== "strong" ||
      subagent.nativeTaskRef.nativeId === null
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "The requested native subagent cannot be stopped on this run.",
      });
    }
    if (!["pending", "running", "waiting"].includes(subagent.status)) return;
    const providerThread = projection.providerThreads.find(
      (candidate) => candidate.id === run?.providerThreadId,
    );
    const providerTurn = projection.providerTurns.findLast(
      (candidate) => candidate.providerThreadId === providerThread?.id,
    );
    if (
      providerThread?.providerSessionId == null ||
      providerTurn === undefined ||
      providerThread.driver !== subagent.driver ||
      providerThread.providerInstanceId !== subagent.providerInstanceId
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "The requested native subagent has no owning provider session.",
      });
    }
    const providerSessionId = providerThread.providerSessionId;
    const nativeTaskId = subagent.nativeTaskRef.nativeId;
    const now = yield* DateTime.now;
    yield* emit(
      events,
      command,
    )({
      type: "subagent.updated",
      threadId: command.threadId,
      runId: command.runId,
      nodeId: subagent.id,
      providerInstanceId: subagent.providerInstanceId,
      occurredAt: now,
      payload: { ...subagent, updatedAt: now },
    });
    yield* Ref.update(effects, (existing) => [
      ...existing,
      {
        id: `effect:${command.commandId}:subagent.stop:${subagent.id}`,
        commandId: command.commandId,
        threadId: command.threadId,
        request: {
          type: "provider-turn.interrupt",
          providerSessionId,
          providerThreadId: providerThread.id,
          providerTurnId: providerTurn.id,
          subagent: { id: subagent.id, nativeTaskId },
        },
      } satisfies PendingOrchestrationEffectV2,
    ]);
    return;
  });

  const dispatchRunInterrupt = Effect.fn("Orchestrator.dispatchRunInterrupt")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "run.interrupt" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
    options?: { readonly cancelPendingRuntimeRequests?: true },
  ) {
    const { turnItems } = yield* loadProjectionForCommand(command, ["turnItems"], {
      turnItemTypes: [
        "command_execution",
        "dynamic_tool",
        "subagent",
        "assistant_message",
        "reasoning",
        "handoff",
      ],
      turnItemStatuses: ["pending", "running", "waiting"],
    });
    const records = yield* loadProjectionForCommand(
      command,
      ["runs", "nodes", "providerThreads", "attempts", "subagents", "runtimeRequests"],
      // Thread-wide, like the Waiting strip: a settled thread's background
      // work can belong to an earlier run than the one Stop targets.
      {
        stopRunIds: [
          command.runId,
          ...turnItems.flatMap((item) => (item.runId === null ? [] : [item.runId])),
        ],
        runtimeRequestStatuses: ["pending"],
        // Stop reads root nodes and ends open ones; a settled leaf has nothing left to end.
        omitSettledLeafNodes: true,
      },
    );
    const projection = { ...records, turnItems };
    const run = projection.runs.find((candidate) => candidate.id === command.runId);
    const rootNode =
      run?.rootNodeId === null
        ? undefined
        : projection.nodes.find((candidate) => candidate.id === run?.rootNodeId);
    const providerThread =
      run?.providerThreadId === null
        ? undefined
        : projection.providerThreads.find((candidate) => candidate.id === run?.providerThreadId);
    if (run === undefined || rootNode === undefined || providerThread === undefined) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Run ${command.runId} is not interruptible.`,
      });
    }
    const { providerTurns } = yield* loadProjectionForCommand(command, ["providerTurns"], {
      providerTurnAttemptIds: [
        ...projection.attempts
          .filter((attempt) => attempt.runId === run.id)
          .map((attempt) => attempt.id),
        ...(run.activeAttemptId === null ? [] : [run.activeAttemptId]),
      ],
    });
    const hasBackgroundWork =
      run?.id === projection.runs.findLast((candidate) => candidate.status !== "queued")?.id &&
      derivePendingBackgroundWork({
        latestRun: run,
        providerThreads: projection.providerThreads,
        turnItems: projection.turnItems,
        activeProviderThreadId: projection.thread.activeProviderThreadId,
        runs: projection.runs,
      }).length > 0;
    // A failed start has no provider turn. Background work still belongs
    // to the provider thread, so Stop reaches its latest accepted turn.
    const providerTurn =
      providerTurns.findLast(
        (candidate) =>
          candidate.runAttemptId === run?.activeAttemptId &&
          (run?.status === "running" || candidate.status === "running" || hasBackgroundWork),
      ) ??
      (hasBackgroundWork
        ? (yield* loadProjectionForCommand(command, ["providerTurns"], {
            providerTurnThreadIds: [providerThread.id],
            latestProviderTurnOnly: true,
          })).providerTurns[0]
        : undefined);
    const now = yield* DateTime.now;
    const { messages } = yield* loadProjectionForCommand(command, ["messages"], {
      messageRunIds: [run.id],
    });
    const completionMessages = messages.filter(
      (message) => message.runId === run.id && message.delegatedCompletion !== undefined,
    );
    const completionCohorts = new Map(
      completionMessages.flatMap((message) =>
        message.delegatedCompletion === undefined
          ? []
          : [
              [
                message.delegatedCompletion.parentRunId,
                message.delegatedCompletion.taskIds,
              ] as const,
            ],
      ),
    );
    const stopRemainingWork = () =>
      command.holdQueue === true
        ? holdStoppedThread({
            command,
            events,
            projection,
            cohortRunIds: [...completionCohorts.keys(), run.id],
            now,
          })
        : Effect.gen(function* () {
            for (const parentRunId of new Set([...completionCohorts.keys(), run.id])) {
              const taskIds = completionCohorts.get(parentRunId);
              yield* disposeStoppedCompletionCohort({
                command,
                events,
                projection,
                parentRunId,
                now,
                ...(parentRunId !== run.id && taskIds !== undefined
                  ? { interruptedWakeTaskIds: taskIds }
                  : {}),
              });
            }
          });

    const emitEvent = emit(events, command);
    // An interrupt that Weavewing or an agent adds later leaves the user's own stop as it was.
    const recorded = yield* runInterruptRequest(command, events, run.id);
    const asked = recorded?.byUserAt
      ? { reason: recorded.message, byUserAt: recorded.byUserAt }
      : command;
    const interruptRequestItem: OrchestrationV2TurnItem = {
      id: idAllocator.derive.runSignalTurnItem({
        runId: run.id,
        signal: "interrupt-request",
      }),
      threadId: command.threadId,
      runId: run.id,
      nodeId: rootNode.id,
      providerThreadId: providerThread.id,
      providerTurnId: providerTurn?.id ?? null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: yield* nextTurnItemOrdinal(projection),
      status: "completed",
      title: "Interrupt requested",
      startedAt: now,
      completedAt: now,
      updatedAt: now,
      type: "run_interrupt_request",
      message: asked.reason ?? RunExecutionService.USER_STOP_REASON,
      ...(asked.byUserAt === undefined ? {} : { byUserAt: asked.byUserAt }),
    };

    const otherProviderInterrupts: Array<PendingOrchestrationEffectV2> = [];
    if (hasBackgroundWork || command.holdQueue === true) {
      const backgroundItems = pendingBackgroundTurnItems(projection);
      const { providerTurns: backgroundTurns } = yield* loadProjectionForCommand(
        command,
        ["providerTurns"],
        {
          providerTurnIds: backgroundItems.flatMap((item) =>
            item.providerTurnId === null ? [] : [item.providerTurnId],
          ),
        },
      );
      const runOrdinals = new Map(
        projection.runs.map((candidate) => [candidate.id, candidate.ordinal]),
      );
      const runOrdinalOf = (item: (typeof projection.turnItems)[number]) =>
        item.runId === null ? -1 : (runOrdinals.get(item.runId) ?? -1);
      // Interrupt each provider thread at its latest pending turn so settlement covers all its work.
      // Use the item's provider turn: native subagent items name the child thread but the parent turn,
      // and interrupting the parent turn reaches the subagent.
      const latestTurnByProviderThread = new Map<
        OrchestrationV2ProviderThread["id"],
        { readonly turn: (typeof providerTurns)[number]; readonly runOrdinal: number }
      >();
      for (const item of backgroundItems) {
        const turn = backgroundTurns.find((candidate) => candidate.id === item.providerTurnId);
        if (turn === undefined || turn.providerThreadId === providerThread.id) continue;
        const runOrdinal = runOrdinalOf(item);
        const latest = latestTurnByProviderThread.get(turn.providerThreadId);
        if (latest === undefined || runOrdinal > latest.runOrdinal) {
          latestTurnByProviderThread.set(turn.providerThreadId, { turn, runOrdinal });
        }
      }
      for (const { turn } of latestTurnByProviderThread.values()) {
        const owner = projection.providerThreads.find(
          (candidate) => candidate.id === turn.providerThreadId,
        );
        if (owner === undefined || owner.providerSessionId === null) continue;
        const ownerSession = yield* providerSessions
          .get(owner.providerSessionId)
          .pipe(Effect.orElseSucceed(() => Option.none()));
        if (Option.isNone(ownerSession)) continue;
        otherProviderInterrupts.push({
          id: `effect:${command.commandId}:provider-turn.interrupt:${turn.id}`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: {
            type: "provider-turn.interrupt",
            providerSessionId: owner.providerSessionId,
            providerThreadId: owner.id,
            providerTurnId: turn.id,
          },
        });
      }
    }

    const cancelPendingRuntimeRequests = Effect.gen(function* () {
      if (options?.cancelPendingRuntimeRequests !== true) return;
      const runAttemptIds = new Set(
        projection.attempts
          .filter((attempt) => attempt.runId === run.id)
          .map((attempt) => attempt.id),
      );
      const runProviderTurnIds = new Set(
        providerTurns
          .filter((turn) => turn.runAttemptId !== null && runAttemptIds.has(turn.runAttemptId))
          .map((turn) => turn.id),
      );
      // Close pending approvals in the same commit so they cannot be accepted while the
      // superseded wider turn finishes interrupting on the provider.
      for (const request of projection.runtimeRequests) {
        if (
          request.status !== "pending" ||
          (!projection.nodes.some((node) => node.id === request.nodeId && node.runId === run.id) &&
            (request.providerTurnId === null || !runProviderTurnIds.has(request.providerTurnId)))
        ) {
          continue;
        }
        yield* emitEvent({
          type: "runtime-request.updated",
          threadId: command.threadId,
          runId: run.id,
          nodeId: request.nodeId,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: {
            ...request,
            status: "cancelled",
            resolvedAt: now,
            responseCapability: { type: "not_resumable", reason: "The run was interrupted." },
          },
        });
      }
    });

    if (
      providerTurn === undefined &&
      (run.status === "preparing" || run.status === "starting" || run.status === "running")
    ) {
      const attempt = projection.attempts.find((candidate) => candidate.id === run.activeAttemptId);
      if (attempt === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Run ${command.runId} has no active attempt to interrupt.`,
        });
      }
      const interruptResultItem: OrchestrationV2TurnItem = {
        id: idAllocator.derive.runSignalTurnItem({
          runId: run.id,
          signal: "interrupt-result",
        }),
        threadId: command.threadId,
        runId: run.id,
        nodeId: rootNode.id,
        providerThreadId: providerThread.id,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: interruptRequestItem.id,
        ordinal: interruptRequestItem.ordinal + 1,
        status: "interrupted",
        title: "Interrupted",
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "run_interrupt_result",
        message: "Run interrupted before provider start",
      };
      yield* emitEvent({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId: run.id,
        nodeId: rootNode.id,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: interruptRequestItem,
      });
      yield* emitEvent({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId: run.id,
        nodeId: rootNode.id,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: interruptResultItem,
      });
      const preparationItem = projection.turnItems.find(
        (
          candidate,
        ): candidate is Extract<OrchestrationV2TurnItem, { readonly type: "command_execution" }> =>
          candidate.runId === run.id &&
          candidate.type === "command_execution" &&
          candidate.input === WORKSPACE_PREPARATION_INPUT &&
          candidate.status === "running",
      );
      if (preparationItem !== undefined) {
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: command.threadId,
          runId: run.id,
          nodeId: rootNode.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: {
            ...preparationItem,
            status: "interrupted",
            title: "Workspace preparation interrupted",
            output: command.reason ?? "Interrupted before provider start",
            completedAt: now,
            updatedAt: now,
          },
        });
      }
      yield* failRunningHandoffTurnItems({
        emitEvent,
        threadId: command.threadId,
        run,
        nodeId: rootNode.id,
        turnItems: projection.turnItems,
        now,
      });
      yield* emitEvent({
        type: "run-attempt.updated",
        threadId: command.threadId,
        runId: run.id,
        nodeId: rootNode.id,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: { ...attempt, status: "interrupted", completedAt: now },
      });
      yield* emitEvent({
        type: "node.updated",
        threadId: command.threadId,
        runId: run.id,
        nodeId: rootNode.id,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: { ...rootNode, status: "interrupted", completedAt: now },
      });
      yield* emitEvent({
        type: "run.updated",
        threadId: command.threadId,
        runId: run.id,
        nodeId: rootNode.id,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: { ...run, status: "interrupted", completedAt: now },
      });
      // Stop cancels a pending restart, so it must end the turn that restart could not stop.
      const supersededTurn = providerTurns.findLast(
        (candidate) =>
          candidate.status === "running" &&
          projection.attempts.some(
            (attempt) => attempt.id === candidate.runAttemptId && attempt.runId === run.id,
          ),
      );
      const supersededOwner =
        supersededTurn === undefined
          ? undefined
          : projection.providerThreads.find(
              (candidate) => candidate.id === supersededTurn.providerThreadId,
            );
      if (
        supersededTurn !== undefined &&
        supersededOwner !== undefined &&
        supersededOwner.providerSessionId !== null &&
        Option.isSome(
          yield* providerSessions
            .get(supersededOwner.providerSessionId)
            .pipe(Effect.orElseSucceed(() => Option.none())),
        )
      ) {
        const id = `effect:${command.commandId}:provider-turn.interrupt:${supersededTurn.id}`;
        if (!otherProviderInterrupts.some((effect) => effect.id === id)) {
          otherProviderInterrupts.push({
            id,
            commandId: command.commandId,
            threadId: command.threadId,
            request: {
              type: "provider-turn.interrupt",
              providerSessionId: supersededOwner.providerSessionId,
              providerThreadId: supersededOwner.id,
              providerTurnId: supersededTurn.id,
            },
          });
        }
      }
      yield* stopRemainingWork();
      yield* cancelPendingRuntimeRequests;
      yield* Ref.update(effects, (existing) => [...existing, ...otherProviderInterrupts]);
      return {
        effectTypes: ["provider-turn.start", "provider-turn.restart"],
        reason: `Run ${run.id} was interrupted before its provider turn started.`,
      } satisfies {
        readonly effectTypes: ReadonlyArray<OrchestrationEffectRequestV2["type"]>;
        readonly reason: string;
      };
    }

    if (providerTurn === undefined) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Run ${command.runId} is not interruptible.`,
      });
    }
    const sessionOption =
      providerThread.providerSessionId === null
        ? Option.none()
        : yield* providerSessions.get(providerThread.providerSessionId).pipe(
            Effect.mapError(
              (cause) =>
                new OrchestratorProviderAdapterError({
                  commandId: command.commandId,
                  providerInstanceId: run.providerInstanceId,
                  cause,
                }),
            ),
          );
    if (Option.isNone(sessionOption)) {
      yield* emitEvent({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId: run.id,
        nodeId: rootNode.id,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: interruptRequestItem,
      });
      yield* stopRemainingWork();
      yield* settleInterruptedRun({
        command,
        projection: { ...projection, messages },
        providerTurn,
        events,
        effects,
        now,
      });
      yield* settleBackgroundWork({
        command,
        events,
        projection,
        stoppedProviderThreadId: providerThread.id,
        throughRunOrdinal: run.ordinal,
        now,
      });
      yield* Ref.update(effects, (existing) => [...existing, ...otherProviderInterrupts]);
      return undefined;
    }
    if (providerThread.providerSessionId === null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Provider thread ${providerThread.id} has no active provider session.`,
      });
    }
    const providerSessionId = providerThread.providerSessionId;
    yield* mapDispatchError(command)(
      commandPolicy.ensureInterrupt({
        commandId: command.commandId,
        threadId: command.threadId,
        providerInstanceId: run.providerInstanceId,
        capabilities: sessionOption.value.providerSession.capabilities,
      }),
    );

    yield* emitEvent({
      type: "turn-item.updated",
      threadId: command.threadId,
      runId: run.id,
      nodeId: rootNode.id,
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: interruptRequestItem,
    });
    yield* stopRemainingWork();
    yield* cancelPendingRuntimeRequests;
    yield* Ref.update(effects, (existing) => [
      ...existing,
      {
        id: `effect:${command.commandId}:provider-turn.interrupt:${providerTurn.id}`,
        commandId: command.commandId,
        threadId: command.threadId,
        request: {
          type: "provider-turn.interrupt",
          providerSessionId,
          providerThreadId: providerThread.id,
          providerTurnId: providerTurn.id,
        },
      } satisfies PendingOrchestrationEffectV2,
      ...otherProviderInterrupts,
    ]);
    return undefined;
  });

  /** Writes a parent's app-owned task, and sets its node and turn items to the task's status. */
  const writeAppOwnedTask = Effect.fn("Orchestrator.writeAppOwnedTask")(function* (input: {
    readonly command: Extract<
      OrchestrationV2ServerCommand,
      { readonly type: "run.interrupt" | "thread.stop" | "subagent.stop" }
    >;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly task: OrchestrationV2Subagent;
    readonly nodes: ReadonlyArray<OrchestrationV2ExecutionNode>;
    readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
    readonly now: DateTime.Utc;
  }) {
    const { command, task, now } = input;
    const emitEvent = emit(input.events, command);
    yield* emitEvent({
      type: "subagent.updated",
      threadId: command.threadId,
      nodeId: task.id,
      occurredAt: now,
      payload: task,
    });
    const node = input.nodes.find((candidate) => candidate.id === task.id);
    if (node !== undefined)
      yield* emitEvent({
        type: "node.updated",
        threadId: command.threadId,
        nodeId: node.id,
        occurredAt: now,
        payload: { ...node, status: task.status, completedAt: task.completedAt },
      });
    for (const item of input.turnItems) {
      if (item.type !== "subagent" || item.subagentId !== task.id) continue;
      yield* emitEvent({
        type: "turn-item.updated",
        threadId: command.threadId,
        nodeId: task.id,
        occurredAt: now,
        payload: { ...item, status: task.status, completedAt: task.completedAt, updatedAt: now },
      });
    }
    yield* releaseStoppedTaskGroup(input).pipe(mapDispatchError(command));
  });

  /** A Stop that ends a group's last running task releases the results its siblings held. */
  const releaseStoppedTaskGroup = Effect.fn("Orchestrator.releaseStoppedTaskGroup")(
    function* (input: {
      readonly command: Extract<
        OrchestrationV2ServerCommand,
        { readonly type: "run.interrupt" | "thread.stop" | "subagent.stop" }
      >;
      readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
      readonly task: OrchestrationV2Subagent;
      readonly now: DateTime.Utc;
    }) {
      const { command, task } = input;
      const delivery = task.completionDelivery?.state;
      if (
        task.completionGroup === undefined ||
        task.runId === null ||
        !isTerminalDelegatedTaskStatus(task.status) ||
        (delivery !== "acknowledged" && delivery !== "delivered" && delivery !== "disposed")
      )
        return;
      const pendingTasks = new Map<NodeId, OrchestrationV2Subagent>();
      const pendingRuns = new Map<RunId, OrchestrationV2Run>();
      for (const event of yield* Ref.get(input.events)) {
        if (event.threadId !== command.threadId) continue;
        if (event.type === "subagent.updated") pendingTasks.set(event.payload.id, event.payload);
        if (event.type === "run.updated") pendingRuns.set(event.payload.id, event.payload);
      }
      const controls = yield* projectionStore.getThreadRecords(command.threadId, ["runs"], {
        runIds: [task.runId],
      });
      const parentRun = pendingRuns.get(task.runId) ?? controls.runs[0];
      const current = parentRun?.delegatedCompletion?.delivery;
      const records = yield* projectionStore.getThreadRecords(
        command.threadId,
        ["messages", "subagents"],
        {
          messageIds: current == null ? [] : [current.messageId],
          subagentIds: current?.taskIds ?? [],
        },
      );
      const deliveryRunId = records.messages[0]?.runId;
      const deliveryRuns = yield* projectionStore.getThreadRecords(command.threadId, ["runs"], {
        runIds: deliveryRunId == null ? [] : [deliveryRunId],
      });
      const plan = yield* planDelegatedCompletionDelivery({
        parentProjection: {
          thread: controls.thread,
          messages: records.messages,
          runs: [...(parentRun === undefined ? [] : [parentRun]), ...deliveryRuns.runs].map(
            (run) => pendingRuns.get(run.id) ?? run,
          ),
          subagents: records.subagents.map((row) => pendingTasks.get(row.id) ?? row),
        },
        parentRun,
        task,
        updatedTask: task,
        now: input.now,
        pendingTasks,
      });
      if (plan.siblings.length === 0 && !plan.offer) return;
      const emitEvent = emit(input.events, command);
      for (const event of delegatedCompletionPlanEvents(
        command.threadId,
        plan,
        controls.thread.providerInstanceId,
        input.now,
      )) {
        yield* emitEvent(event);
      }
    },
  );

  const cancelIdleOrphans = Effect.fn("Orchestrator.cancelIdleOrphans")(
    function* (input: {
      readonly command: Extract<
        OrchestrationV2ServerCommand,
        { readonly type: "run.interrupt" | "thread.stop" }
      >;
      readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
      readonly projection: Pick<OrchestrationV2ThreadProjection, "subagents" | "turnItems">;
    }) {
      const { command, events, projection } = input;
      const pending = yield* Ref.get(events);
      const children = new Map<
        ThreadId,
        ProjectionRecords<"runs" | "providerThreads" | "runtimeRequests" | "turnItems"> | null
      >();
      const idleChildren = new Map<ThreadId, boolean>();
      let nodes: ReadonlyArray<OrchestrationV2ExecutionNode> | undefined;
      for (const recorded of projection.subagents) {
        const updated = pending.findLast(
          (event) => event.type === "subagent.updated" && event.payload.id === recorded.id,
        );
        const task = updated?.type === "subagent.updated" ? updated.payload : recorded;
        if (
          task.origin !== "app_owned" ||
          task.childThreadId === null ||
          !isOrchestrationV2WorkActive(task.status)
        )
          continue;
        const childThreadId = task.childThreadId;
        const child = children.has(childThreadId)
          ? (children.get(childThreadId) ?? null)
          : yield* projectionStore
              .getThreadRecords(
                childThreadId,
                ["runs", "providerThreads", "runtimeRequests", "turnItems"],
                {
                  turnItemTypes: ["command_execution", "dynamic_tool", "subagent"],
                  turnItemStatuses: ["pending", "running", "waiting"],
                },
              )
              .pipe(
                Effect.catchTags({
                  ProjectionStoreThreadNotFoundError: () => Effect.succeed(null),
                }),
                Effect.mapError(
                  (cause) => new OrchestratorProjectionError({ threadId: childThreadId, cause }),
                ),
              );
        children.set(childThreadId, child);
        if (child === null) continue;
        if (
          child.thread.lineage.parentThreadId !== command.threadId ||
          child.thread.lineage.relationshipToParent !== "subagent" ||
          (child.thread.forkedFrom?.type === "node" &&
            child.thread.forkedFrom.nodeId === task.id) ||
          child.runs.some((run) => run.delegatedTaskId === task.id)
        )
          continue;
        const idle =
          idleChildren.get(task.childThreadId) ??
          (!child.runs.some((run) => run.status === "queued" || isActiveRun(run)) &&
            !child.providerThreads.some(
              (thread) =>
                thread.status === "active" || (thread.pendingBackgroundTasks?.length ?? 0) > 0,
            ) &&
            !child.runtimeRequests.some((request) => request.status === "pending") &&
            child.turnItems.length === 0 &&
            Option.isNone(yield* Effect.findFirst(child.runs, awaitsRestartContinuation)));
        idleChildren.set(task.childThreadId, idle);
        if (!idle) continue;
        // Stop can cancel an idle orphan without guessing which completed run owned its result.
        const now = yield* DateTime.now;
        nodes ??= (yield* projectionStore.getThreadRecords(command.threadId, ["nodes"])).nodes;
        yield* writeAppOwnedTask({
          command,
          events,
          task: cancelledAppOwnedTask(task, now),
          nodes,
          turnItems: projection.turnItems,
          now,
        });
      }
    },
    (effect, input) =>
      effect.pipe(
        Effect.mapError((cause) =>
          isOrchestratorProjectionError(cause)
            ? cause
            : new OrchestratorProjectionError({ threadId: input.command.threadId, cause }),
        ),
      ),
  );

  /** Puts a queued goal command first and, given a target, stops the run in its way. */
  const stopRunForQueuedCommand = Effect.fn("Orchestrator.stopRunForQueuedCommand")(
    function* (input: {
      readonly command: Extract<
        OrchestrationV2Command,
        { readonly type: "message.dispatch" | "queued-message.promote-to-steer" }
      >;
      readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
      readonly effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>;
      readonly projection: Pick<
        OrchestrationV2ThreadProjection,
        "runs" | "messages" | "runtimeRequests"
      >;
      readonly queuedRunId: RunId;
      readonly targetRunId: RunId | undefined;
      readonly reason: string;
      readonly failOnInterruptError?: true;
      readonly now: DateTime.Utc;
    }) {
      const { command, events, effects, projection, now, targetRunId } = input;
      if (targetRunId !== undefined) yield* refuseClosingApprovals(command, projection);
      const others = queuedRunsInDeliveryOrder(projection).filter(
        (run) => run.id !== input.queuedRunId && !isAutomaticCompletionRun(projection, run),
      );
      for (const [index, run] of others.entries()) {
        const queuePosition = index + 2;
        if (run.queuePosition === queuePosition) continue;
        yield* emit(
          events,
          command,
        )({
          type: "run.updated",
          threadId: command.threadId,
          runId: run.id,
          ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: { ...run, queuePosition },
        });
      }
      if (targetRunId === undefined) return undefined;
      const interruptEvents = yield* Ref.make<Array<OrchestrationV2DomainEvent>>([]);
      const interruptEffects = yield* Ref.make<Array<PendingOrchestrationEffectV2>>([]);
      const interrupted = yield* Effect.exit(
        dispatchRunInterrupt(
          {
            type: "run.interrupt",
            commandId: command.commandId,
            threadId: command.threadId,
            runId: targetRunId,
            reason: input.reason,
          },
          interruptEvents,
          interruptEffects,
          input.failOnInterruptError === true ? { cancelPendingRuntimeRequests: true } : undefined,
        ),
      );
      // A failed interrupt may have written part of its events, so they are kept apart.
      // Runtime-mode restarts fail the command so the wider turn cannot keep running after a
      // downgrade; other queued commands wait for the turn to end.
      if (Exit.isFailure(interrupted)) {
        if (input.failOnInterruptError === true) {
          return yield* Effect.failCause(interrupted.cause);
        }
        yield* Effect.logWarning("queued command could not stop the running turn", {
          threadId: command.threadId,
          runId: targetRunId,
          cause: interrupted.cause,
        });
        return undefined;
      }
      const written = yield* Ref.get(interruptEvents);
      const enqueued = yield* Ref.get(interruptEffects);
      yield* Ref.update(events, (existing) => [...existing, ...written]);
      yield* Ref.update(effects, (existing) => [...existing, ...enqueued]);
      // Like Stop: a run stopped before its provider started also abandons that start.
      return interrupted.value;
    },
  );

  const dispatchThreadStop = Effect.fn("Orchestrator.dispatchThreadStop")(function* (
    command: Extract<OrchestrationV2ServerCommand, { readonly type: "thread.stop" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) {
    const { turnItems } = yield* loadProjectionForCommand(command, ["turnItems"], {
      turnItemTypes: ["command_execution", "dynamic_tool", "subagent"],
      turnItemStatuses: ["pending", "running", "waiting"],
    });
    const records = yield* loadProjectionForCommand(
      command,
      ["runs", "providerThreads", "subagents"],
      {
        stopRunIds: turnItems.flatMap((item) => (item.runId === null ? [] : [item.runId])),
      },
    );
    const projection = { ...records, turnItems };
    if (projection.thread.deletedAt !== null) return undefined;
    // Decided with the stop itself, so nothing can start or queue between the check and it.
    if (
      command.onlyIfUnchanged !== undefined &&
      !threadUnchangedSince(projection, command.onlyIfUnchanged)
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "The thread changed since this Stop was requested, so nothing was stopped.",
      });
    }
    // Planned with the stop, so the outcome is exactly what Stop does to each queued run.
    const refuseHeldQueue = Effect.fnUntraced(function* () {
      if (command.onlyIfUnchanged === undefined) return;
      const planned = yield* Ref.get(events);
      const held = projection.runs.some((run) => {
        if (run.status !== "queued") return false;
        const update = planned.findLast(
          (event) => event.type === "run.updated" && event.payload.id === run.id,
        );
        return (update?.type === "run.updated" ? update.payload.status : run.status) === "queued";
      });
      if (held) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Stop would hold a queued message, so nothing was stopped.",
        });
      }
    });
    // Queued after the interrupt, since a thread's effects run in order.
    const stopDelegatedTasks =
      command.stopDelegatedTasks === false ||
      !projection.subagents.some(
        (task) => task.origin === "app_owned" && task.childThreadId !== null,
      )
        ? Effect.void
        : Ref.update(effects, (existing) => [...existing, delegatedTasksStopEffect(command)]);
    const latestRun = projection.runs.findLast((run) => run.status !== "queued");
    const target =
      projection.runs.findLast(
        (run) =>
          run.status === "preparing" || run.status === "starting" || run.status === "running",
      ) ??
      (derivePendingBackgroundWork({
        latestRun,
        providerThreads: projection.providerThreads,
        turnItems: projection.turnItems,
        activeProviderThreadId: projection.thread.activeProviderThreadId,
        runs: projection.runs,
      }).length > 0
        ? latestRun
        : undefined);
    if (target !== undefined) {
      const interruptEvents = yield* Ref.make<Array<OrchestrationV2DomainEvent>>([]);
      const interruptEffects = yield* Ref.make<Array<PendingOrchestrationEffectV2>>([]);
      const interrupted = yield* Effect.exit(
        dispatchRunInterrupt(
          {
            type: "run.interrupt",
            commandId: command.commandId,
            threadId: command.threadId,
            runId: target.id,
            holdQueue: true,
            ...(command.reason === undefined ? {} : { reason: command.reason }),
            ...(command.byUserAt === undefined ? {} : { byUserAt: command.byUserAt }),
          },
          interruptEvents,
          interruptEffects,
        ),
      );
      // A failed interrupt may have written part of its events, so they are kept apart.
      if (Exit.isSuccess(interrupted)) {
        const written = yield* Ref.get(interruptEvents);
        const enqueued = yield* Ref.get(interruptEffects);
        yield* Ref.update(events, (existing) => [...existing, ...written]);
        yield* Ref.update(effects, (existing) => [...existing, ...enqueued]);
        yield* cancelIdleOrphans({ command, events, projection });
        yield* stopDelegatedTasks;
        yield* refuseHeldQueue();
        return interrupted.value;
      }
      yield* Effect.logWarning("thread.stop could not interrupt the running turn", {
        threadId: command.threadId,
        runId: target.id,
        cause: interrupted.cause,
      });
    }
    const now = yield* DateTime.now;
    // Record that Stop reached the turn it could not interrupt and the thread's last executed
    // run, so a late tool call from their agent starts nothing.
    const executed = latestExecutedRun(projection.runs);
    const reached = new Map<RunId, OrchestrationV2Run>();
    if (target !== undefined) reached.set(target.id, target);
    if (executed !== null && !hasLiveRun({ runs: [executed] })) reached.set(executed.id, executed);
    for (const run of reached.values()) {
      yield* markStoppedRun({ command, events, thread: projection.thread, run, now });
    }
    // Record and item are written together, so an active record without a live item lost its end.
    const staleNative = (target === undefined ? projection.subagents : []).filter(
      (subagent) =>
        subagent.origin === "provider_native" &&
        subagent.runId !== null &&
        isOrchestrationV2WorkActive(subagent.status) &&
        !projection.turnItems.some(
          (item) => item.type === "subagent" && item.subagentId === subagent.id,
        ),
    );
    if (staleNative.length > 0) {
      const { nodes } = yield* projectionStore
        .getThreadRecords(command.threadId, ["nodes"])
        .pipe(mapDispatchError(command));
      const threadProjection = {
        nodes,
        subagents: projection.subagents,
        turnItems: projection.turnItems,
      };
      yield* endNativeSubagentTrees({
        command,
        events,
        dying: staleNative.map((subagent) => ({
          projection: threadProjection,
          subagent: nativeSubagentRef(subagent),
        })),
        childThreadIds: new Set(),
        now,
      });
    }
    yield* holdStoppedThread({ command, events, projection, cohortRunIds: [], now });
    yield* cancelIdleOrphans({ command, events, projection });
    yield* stopDelegatedTasks;
    yield* refuseHeldQueue();
    return undefined;
  });

  const dispatchCheckpointRollback = Effect.fn("Orchestrator.dispatchCheckpointRollback")(
    function* (
      command: Extract<OrchestrationV2Command, { readonly type: "checkpoint.rollback" }>,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
      effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
    ) {
      const projection = yield* loadProjectionForCommand(
        command,
        ["providerThreads", "checkpoints", "checkpointScopes", "runs", "providerTurns", "attempts"],
        { turnItemTypes: [], messageRoles: ["user"] },
      );
      const providerThread = projection.providerThreads.find(
        (candidate) => candidate.id === projection.thread.activeProviderThreadId,
      );
      if (providerThread === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "No active provider thread exists for rollback.",
        });
      }
      if (providerThread.providerSessionId === null) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Provider thread ${providerThread.id} has no provider session.`,
        });
      }

      const modelSelection = projection.thread.modelSelection;
      const capabilities = yield* providerAdapters.get(modelSelection.instanceId).pipe(
        Effect.flatMap((adapter) => adapter.getCapabilities()),
        Effect.mapError(
          (cause) =>
            new OrchestratorProviderAdapterError({
              commandId: command.commandId,
              providerInstanceId: modelSelection.instanceId,
              cause,
            }),
        ),
      );
      yield* mapDispatchError(command)(
        commandPolicy.ensureRollback({
          commandId: command.commandId,
          threadId: command.threadId,
          providerInstanceId: modelSelection.instanceId,
          capabilities,
        }),
      );

      const targetCheckpoint = projection.checkpoints.find(
        (candidate) => candidate.id === command.checkpointId,
      );
      if (targetCheckpoint === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Checkpoint ${command.checkpointId} was not found.`,
        });
      }
      // Missing snapshots support conversation rewind only.
      if (
        targetCheckpoint.status !== "ready" &&
        !(command.restoreFiles === false && targetCheckpoint.status === "missing")
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Checkpoint ${command.checkpointId} is ${targetCheckpoint.status} and cannot be restored.`,
        });
      }
      const targetScope = projection.checkpointScopes.find(
        (candidate) => candidate.id === targetCheckpoint.scopeId,
      );
      if (targetScope === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Checkpoint scope ${targetCheckpoint.scopeId} was not found.`,
        });
      }
      if (targetScope.id !== command.scopeId) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Checkpoint ${command.checkpointId} belongs to scope ${targetScope.id}, not ${command.scopeId}.`,
        });
      }
      if (command.restoreFiles !== false) {
        const isolated = yield* isCheckpointRestoreIsolated(projection.thread, targetScope, {
          projects,
          path,
          fileSystem,
          projections: projectionStore,
        }).pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorDispatchError({
                commandId: command.commandId,
                commandType: command.type,
                cause,
              }),
          ),
        );
        if (!isolated)
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: SHARED_WORKSPACE_RESTORE_MESSAGE,
          });
      }

      const targetOrdinal = targetCheckpoint.appRunOrdinal ?? 0;
      if (targetOrdinal > 0) {
        const targetRun = projection.runs.find((run) => run.ordinal === targetOrdinal);
        const targetProviderTurn =
          targetRun === undefined ? undefined : providerTurnForRun(projection, targetRun);
        if (
          targetRun === undefined ||
          targetRun.status === "rolled_back" ||
          targetProviderTurn === undefined
        ) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: `Cannot roll back to checkpoint ${targetCheckpoint.id}: its provider turn is unavailable.`,
          });
        }
        if (targetProviderTurn.providerThreadId !== providerThread.id) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: `Cannot roll back provider thread ${providerThread.id} to checkpoint ${targetCheckpoint.id}: target provider turn ${targetProviderTurn.id} belongs to provider thread ${targetProviderTurn.providerThreadId}.`,
          });
        }
      }

      const now = yield* DateTime.now;
      yield* emit(
        events,
        command,
      )({
        type: "thread.metadata-updated",
        threadId: command.threadId,
        providerInstanceId: projection.thread.providerInstanceId,
        occurredAt: now,
        payload: {
          ...projection.thread,
          rollbackRequestId: command.commandId,
          rollbackFailure: null,
          updatedAt: now,
        },
      });
      yield* emit(
        events,
        command,
      )({
        type: "checkpoint.rollback-requested",
        threadId: command.threadId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: {
          scopeId: targetScope.id,
          checkpointId: targetCheckpoint.id,
          requestedAt: now,
        },
      });
      yield* Ref.update(effects, (existing) => [
        ...existing,
        {
          id: `effect:${command.commandId}:provider-thread.rollback:${providerThread.id}:${targetCheckpoint.id}`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: {
            type: "provider-thread.rollback",
            ...(command.restoreFiles === undefined ? {} : { restoreFiles: command.restoreFiles }),
            providerThreadId: providerThread.id,
            checkpointId: targetCheckpoint.id,
            scopeId: targetScope.id,
          },
        } satisfies PendingOrchestrationEffectV2,
      ]);
    },
  );

  const dispatchCheckpointRollbackFail = Effect.fn("Orchestrator.dispatchCheckpointRollbackFail")(
    function* (
      command: Extract<
        OrchestrationV2InternalCommand,
        { readonly type: "checkpoint.rollback.fail" }
      >,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    ) {
      const thread = yield* projectionStore
        .getThread(command.threadId)
        .pipe(mapDispatchError(command));
      if (thread.deletedAt !== null) return;
      if (thread.rollbackRequestId !== command.requestId) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Rollback ${command.requestId} is no longer the thread's current rollback.`,
        });
      }
      const now = yield* DateTime.now;
      yield* emit(
        events,
        command,
      )({
        type: "thread.metadata-updated",
        threadId: command.threadId,
        providerInstanceId: thread.providerInstanceId,
        occurredAt: now,
        payload: {
          ...thread,
          rollbackFailure: { requestId: command.requestId, message: command.message },
          updatedAt: now,
        },
      });
    },
  );

  /**
   * Thread lineage and fork origin are immutable, so this
   * is safe to read without holding either thread's dispatch lock.
   */
  const appOwnedSubagentParentThreadId = Effect.fn("Orchestrator.appOwnedSubagentParentThreadId")(
    function* (childThreadId: ThreadId) {
      const childThread = yield* projectionStore.getThread(childThreadId);
      const lineage = childThread.lineage;
      return lineage.relationshipToParent === "subagent" &&
        lineage.parentThreadId !== null &&
        childThread.forkedFrom?.type === "node"
        ? lineage.parentThreadId
        : undefined;
    },
  );

  const awaitsRestartContinuation = (run: OrchestrationV2Run) =>
    effectOutbox
      .get(`effect:restart-continuation:${run.id}`)
      .pipe(
        Effect.map(
          Option.exists((effect) => effect.status === "pending" || effect.status === "running"),
        ),
      );

  const childAwaitsRestartContinuation = (
    runs: ReadonlyArray<OrchestrationV2Run>,
    resultRun: OrchestrationV2Run,
    settledContinuationOf?: RunId,
  ) =>
    Effect.forEach(
      [
        resultRun,
        ...runs.filter((run) => run.id !== resultRun.id && runRanAfter(run, resultRun)),
      ].filter((run) => run.id !== settledContinuationOf),
      awaitsRestartContinuation,
    ).pipe(Effect.map((pending) => pending.includes(true)));

  const planDelegatedCompletionDelivery = Effect.fn(
    "orchestrationV2.planDelegatedCompletionDelivery",
  )(function* (input: {
    readonly parentProjection: Pick<
      OrchestrationV2ThreadProjection,
      "thread" | "messages" | "runs" | "subagents"
    >;
    readonly parentRun: OrchestrationV2Run | undefined;
    readonly task: OrchestrationV2Subagent;
    readonly updatedTask: OrchestrationV2Subagent;
    readonly now: DateTime.Utc;
    /** Task rows this command already changed but has not committed. */
    readonly pendingTasks?: ReadonlyMap<NodeId, OrchestrationV2Subagent>;
  }) {
    const taskDelivery = input.updatedTask.completionDelivery;
    const taskSettled =
      taskDelivery?.state === "acknowledged" ||
      taskDelivery?.state === "delivered" ||
      taskDelivery?.state === "disposed" ||
      taskDelivery?.startFailed === true;
    const unchanged = {
      task: input.updatedTask,
      siblings: [],
      parentRun: undefined,
      message: undefined,
      offer: false,
    };
    const cohort = input.parentRun?.delegatedCompletion;
    if (
      input.parentRun === undefined ||
      input.parentProjection.thread.archivedAt !== null ||
      input.parentProjection.thread.deletedAt !== null ||
      (cohort !== undefined && cohort.disposition !== "open")
    ) {
      return taskSettled
        ? unchanged
        : {
            ...unchanged,
            task: {
              ...input.updatedTask,
              completionDelivery: {
                state: "disposed" as const,
                observedByRunId: null,
              },
            },
          };
    }
    const group =
      input.updatedTask.completionGroup === undefined
        ? []
        : (yield* mapDelegatedCompletionError(
            projectionStore.getThreadRecords(input.parentRun.threadId, ["subagents"], {
              subagentRunIds: [input.parentRun.id],
            }),
          )).subagents
            .map((task) => input.pendingTasks?.get(task.id) ?? task)
            .filter(
              (task) =>
                task.origin === "app_owned" &&
                task.id !== input.updatedTask.id &&
                task.completionGroup === input.updatedTask.completionGroup,
            )
            .concat([input.updatedTask]);
    if (completionGroupHeld(input.updatedTask, group)) {
      return taskSettled
        ? unchanged
        : {
            ...unchanged,
            task: {
              ...input.updatedTask,
              completionDelivery: { state: "pending" as const, observedByRunId: null },
            },
          };
    }
    // The group's last task to end carries the results its siblings held.
    const released = group.filter(
      (task) =>
        task.id !== input.updatedTask.id &&
        awaitsWake(task) &&
        isTerminalDelegatedTaskStatus(task.status),
    );
    const claimedIds = [
      ...(taskSettled ? [] : [input.task.id]),
      ...released.map((task) => task.id),
    ];
    if (claimedIds.length === 0) {
      // A sibling that ended before this task joined has a reserved wake the group then held back.
      // The offer itself skips a wake that is on its way or was sent.
      const reserved = cohort?.delivery;
      const owed =
        reserved != null &&
        group.some(
          (task) =>
            task.completionDelivery?.state === "claimed" && reserved.taskIds.includes(task.id),
        );
      return owed ? { ...unchanged, parentRun: input.parentRun, offer: true } : unchanged;
    }
    const claim = (state: "claimed" | "pending") => ({
      task: taskSettled
        ? input.updatedTask
        : {
            ...input.updatedTask,
            completionDelivery: { state, observedByRunId: null },
          },
      siblings:
        state === "pending"
          ? []
          : released.map((task) => ({
              ...task,
              completionDelivery: { state, observedByRunId: null },
              updatedAt: input.now,
            })),
    });
    const delivery = cohort?.delivery ?? null;
    const deliveryRun = completionDeliveryRun(input.parentProjection, delivery);
    if (delivery !== null) {
      if (deliveryRun?.status === "queued" && deliveryRun.userMessageId === delivery.messageId) {
        const taskIds = Array.from(new Set([...delivery.taskIds, ...claimedIds]));
        const message = completionDeliveryMessage(input.parentProjection, delivery);
        const nextCohort = {
          ...cohort!,
          delivery: {
            ...delivery,
            taskIds,
          },
        };
        const claimed = claim("claimed");
        const releasedIds = new Set(released.map((task) => task.id));
        return {
          ...claimed,
          parentRun: {
            ...input.parentRun,
            delegatedCompletion: nextCohort,
          },
          message:
            message === undefined
              ? undefined
              : {
                  ...message,
                  senderThreadId: undefined,
                  text: delegatedCompletionWakeDetail(taskIds, [
                    ...input.parentProjection.subagents.filter(
                      (task) => task.id !== input.updatedTask.id && !releasedIds.has(task.id),
                    ),
                    claimed.task,
                    ...claimed.siblings,
                  ]),
                  delegatedCompletion: {
                    parentRunId: input.parentRun.id,
                    generation: delivery.generation,
                    taskIds,
                  },
                  updatedAt: input.now,
                },
          offer: false,
        };
      }
      if (deliveryRun !== undefined) {
        // The terminal-run listener reserves successor wakes; keep racing siblings pending to avoid competing deliveries.
        return { ...claim("pending"), parentRun: undefined, message: undefined, offer: false };
      }
      const taskIds = Array.from(new Set([...delivery.taskIds, ...claimedIds]));
      const nextCohort = {
        ...cohort!,
        delivery: {
          ...delivery,
          taskIds,
        },
      };
      return {
        ...claim("claimed"),
        parentRun: {
          ...input.parentRun,
          delegatedCompletion: nextCohort,
        },
        message: undefined,
        offer: true,
      };
    }

    const generation = cohort?.nextGeneration ?? 1;
    const messageId = yield* mapDelegatedCompletionError(
      idAllocator.allocate.message({
        threadId: input.parentRun.threadId,
        ordinal:
          (yield* mapDelegatedCompletionError(
            projectionStore.getMessageCount(input.parentRun.threadId),
          )) + 1,
      }),
    );
    const nextCohort = {
      disposition: "open" as const,
      nextGeneration: generation + 1,
      delivery: {
        generation,
        messageId,
        taskIds: claimedIds,
      },
    };
    return {
      ...claim("claimed"),
      parentRun: {
        ...input.parentRun,
        delegatedCompletion: nextCohort,
      },
      message: undefined,
      offer: true,
    };
  });

  // A finished delegate otherwise keeps its provider process until the idle timeout. Callers hold
  // the parent lock; the child lock orders this after any follow-up that started a run meanwhile.
  const releaseFinishedDelegateSessions = Effect.fn("Orchestrator.releaseFinishedDelegateSessions")(
    function* (childThreadId: ThreadId, resultRunId: RunId) {
      yield* threadDispatch.withLock(
        childThreadId,
        Effect.gen(function* () {
          const child = yield* projectionStore.getThreadRecords(
            childThreadId,
            ["runs", "messages", "subagents", "providerThreads", "providerSessions"],
            { messageRoles: ["user"] },
          );
          // Unawaited background tasks still allow a result but die with the process; the idle
          // timer keeps their process pinned.
          if (
            delegatedTaskProgress(child).state !== "result_available" ||
            child.providerThreads.some((thread) => (thread.pendingBackgroundTasks ?? []).length > 0)
          )
            return;
          for (const session of child.providerSessions) {
            // Shared processes unload their threads themselves; only a per-thread process lingers.
            if (
              session.status === "stopped" ||
              session.status === "error" ||
              session.capabilities.sessions.supportsMultipleProviderThreadsPerSession
            )
              continue;
            yield* dispatchWithReceiptEffect({
              type: "provider-session.detach",
              commandId: CommandId.make(
                `command:system:delegated-task-release:${resultRunId}:${session.id}`,
              ),
              threadId: childThreadId,
              providerSessionId: session.id,
              reason: "Delegated task finished.",
            });
          }
        }),
      );
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("Failed to release a finished delegate's provider session", { cause }),
    ),
  );

  // The parent gets one message with every answer of the task, oldest first. A run the child started
  // for itself, such as a wake for its background work, continues the run that began the work: its
  // answer replaces that run's interim one. A run that did not succeed keeps its own outcome and
  // carries the earlier answers after it.
  const withEarlierTaskReport = Effect.fn("Orchestrator.withEarlierTaskReport")(function* (
    child: ProjectionRecords<"runs" | "messages" | "providerTurns">,
    projection: Pick<OrchestrationV2ThreadProjection, "messages" | "turnItems" | "providerTurns">,
    taskRuns: ReadonlyArray<OrchestrationV2Run>,
    resultRun: OrchestrationV2Run,
  ) {
    const latest = subagentResultForRun(projection, resultRun);
    const succeeded = resultRun.status === "completed";
    const monitorRunIds = new Set(
      child.messages
        .filter((message) => message.notification?.source.kind === "monitor")
        .map((message) => message.runId),
    );
    // A restart cancels the run it cuts; its continuation answers for what that run wrote.
    const continued = new Set(taskRuns.map((run) => run.restartContinuationOfRunId));
    const earlier = taskRuns
      .filter(
        (run) =>
          run.ordinal < resultRun.ordinal &&
          (run.status === "completed" || (run.status === "cancelled" && continued.has(run.id))) &&
          run.mergedIntoRunId === undefined &&
          !monitorRunIds.has(run.id),
      )
      .toSorted((left, right) => right.ordinal - left.ordinal);
    const earlierIds = earlier.map((run) => run.id);
    const records =
      earlier.length === 0
        ? { messages: [], turnItems: [] }
        : yield* projectionStore.getThreadRecords(child.thread.id, ["messages", "turnItems"], {
            messageRoles: ["assistant"],
            messageRunIds: earlierIds,
            turnItemRunIds: earlierIds,
            turnItemTypes: ["assistant_message"],
          });
    const askedByOthers = new Set<RunId | null>();
    const startedBy = new Map<RunId | null, RunId>();
    const selfQueued = new Set<RunId | null>();
    for (const { runId, notification, delegatedCompletion, senderThreadId } of child.messages) {
      if (delegatedCompletion !== undefined) startedBy.set(runId, delegatedCompletion.parentRunId);
      else if (notification?.startedByRunId !== undefined)
        startedBy.set(runId, notification.startedByRunId);
      else if (notification === undefined)
        (senderThreadId === child.thread.id ? selfQueued : askedByOthers).add(runId);
    }
    // Each run's place, by the run whose work it continues. Where a wake does not record that run,
    // one candidate is certain for a message the child queued, which joins the sending run's task,
    // and in a thread that ran nothing else: an earlier task can leave work running too. Otherwise
    // both answers stay, as a lost one is worse.
    const places = new Map<RunId, RunId>();
    const latestByPlace = new Map<
      RunId,
      { readonly text: string; readonly run: OrchestrationV2Run }
    >();
    const counted = new Set(succeeded ? [resultRun.id, ...earlierIds] : earlierIds);
    for (const run of taskRuns.toSorted((left, right) => left.ordinal - right.ordinal)) {
      if (run.ordinal > resultRun.ordinal || monitorRunIds.has(run.id)) continue;
      const origin = run.restartContinuationOfRunId ?? startedBy.get(run.id);
      const certain =
        selfQueued.has(run.id) ||
        child.runs.every(
          ({ id, ordinal, startedAt }) =>
            ordinal >= run.ordinal || startedAt === null || places.has(id),
        );
      const only =
        certain && new Set(places.values()).size === 1 ? [...places.values()][0] : undefined;
      const continues = origin === undefined ? only : places.get(origin);
      const place = askedByOthers.has(run.id) ? run.id : (continues ?? run.id);
      places.set(run.id, place);
      if (!counted.has(run.id)) continue;
      // Without provider turns the answers carry no model note; the result run's is added once.
      const source = run.id === resultRun.id ? projection : records;
      const answer = subagentResultForRun({ ...source, providerTurns: [] }, run);
      if (answer.messageId !== null) latestByPlace.set(place, { text: answer.text, run });
    }
    const answers = [...latestByPlace.values()].toSorted(
      (left, right) => left.run.ordinal - right.run.ordinal,
    );
    const reportRun = answers.at(-1)?.run;
    const reportedRunIds = answers.map(({ run }) => run.id);
    if (reportRun === undefined) return { ...latest, reportRun: resultRun, reportedRunIds };
    const written = (label: string, { text, run }: (typeof answers)[number]) =>
      `${label}${run.completedAt === null ? "" : `, written at ${DateTime.formatIso(run.completedAt)}`}:\n\n${text}`;
    if (!succeeded) {
      return {
        ...latest,
        reportRun: resultRun,
        reportedRunIds: [...reportedRunIds, resultRun.id],
        text: [latest.text, ...answers.map((answer) => written("Earlier report", answer))].join(
          "\n\n",
        ),
      };
    }
    const text = answers
      .map((answer, index) => (index === 0 ? answer.text : written("Later answer", answer)))
      .join("\n\n");
    const executedModel = latestProviderTurnForAttempt(
      projection.providerTurns,
      resultRun.activeAttemptId,
    )?.model;
    return {
      ...latest,
      reportRun,
      reportedRunIds,
      text:
        executedModel === undefined
          ? text
          : withExecutedModelNote(text, resultRun.modelSelection.model, executedModel),
    };
  });

  /** The messages a run started with. A wake can be merged with other input. */
  const inputMessages = (
    child: Pick<OrchestrationV2ThreadProjection, "messages">,
    run: OrchestrationV2Run,
  ) => child.messages.filter(({ id }) => (run.inputMessageIds ?? [run.userMessageId]).includes(id));

  /** Failed jobs that woke the child and drew no word from it. Empty without any. */
  const unmentionedFailures = Effect.fn("Orchestrator.unmentionedFailures")(function* (
    child: ProjectionRecords<"messages" | "subagents">,
    runs: ReadonlyArray<OrchestrationV2Run>,
  ) {
    const failed = runs.flatMap((run) =>
      inputMessages(child, run).flatMap((wake) => {
        const notification =
          wake.delegatedCompletion === undefined
            ? wake.notification
            : delegatedCompletionNotification(wake.delegatedCompletion, child.subagents);
        return notification?.outcome === "failed"
          ? [{ runId: run.id, summary: notification.summary }]
          : [];
      }),
    );
    if (failed.length === 0) return "";
    const { messages } = yield* projectionStore.getThreadRecords(child.thread.id, ["messages"], {
      messageRoles: ["assistant"],
      messageRunIds: failed.map(({ runId }) => runId),
    });
    const silent = failed.filter(
      ({ runId }) =>
        !messages.some(
          (message) =>
            message.runId === runId && subagentReportText(message.text) !== SUBAGENT_NO_RESULT,
        ),
    );
    return silent.length === 0
      ? ""
      : `Note from Weavewing: ${silent.map(({ summary }) => `${summary}.`).join(" ")} The helper said nothing about it.`;
  });

  /**
   * The task that already brings the report `settled` ended with, while its wake can still name
   * more tasks. Only the same run and the same text are certain to be one report.
   */
  const unsentWakeOfSameReport = Effect.fn("Orchestrator.unsentWakeOfSameReport")(function* (
    child: Parameters<typeof delegatedTaskRuns>[0],
    reportRun: OrchestrationV2Run,
    settled: OrchestrationV2Subagent,
  ) {
    const wakeSettled = settled.completionDelivery !== undefined && !awaitsWake(settled);
    if (settled.completionGroup !== undefined || wakeSettled) return undefined;
    const { subagents } = yield* projectionStore.getThreadRecords(settled.threadId, ["subagents"], {
      subagentChildThreadIds: settled.childThreadId === null ? [] : [settled.childThreadId],
    });
    for (const other of subagents) {
      if (
        other.id === settled.id ||
        other.origin !== "app_owned" ||
        other.runId === null ||
        other.completionGroup !== undefined ||
        other.completionWake !== settled.completionWake ||
        other.completionDelivery?.state !== "claimed" ||
        other.status !== settled.status ||
        other.result !== settled.result ||
        delegatedTaskResultRun(delegatedTaskRuns(child, other.id))?.id !== reportRun.id
      )
        continue;
      const { parentRun, ...records } = yield* readDelegatedCompletionPlanRecords(
        settled.threadId,
        other,
      );
      const cohort = parentRun?.delegatedCompletion;
      const wakeRun = completionDeliveryRun(records, cohort?.delivery);
      if (
        parentRun !== undefined &&
        // A wake waits for its parent run, which must not delay the report of a run that has ended.
        (parentRun.id === settled.runId ||
          delegatedTaskTerminalStatus(parentRun.status) !== null) &&
        cohort?.disposition === "open" &&
        cohort.delivery?.taskIds.includes(other.id) === true &&
        (records.messages.length === 0 || wakeRun?.status === "queued")
      )
        return { taskId: other.sharesReportOf ?? other.id, runId: other.runId };
    }
    return undefined;
  });

  /** The run a helper's task settles from. */
  const reportingRun = (
    child: Parameters<typeof delegatedTaskProgress>[0] & Parameters<typeof delegatedTaskRuns>[0],
    taskId: NodeId,
  ) => {
    const { forkedFrom } = child.thread;
    return forkedFrom?.type === "node" && forkedFrom.nodeId === taskId
      ? delegatedTaskProgress({ ...child, runs: originalTaskRuns(child, taskId) }).resultRun
      : delegatedTaskResultRun(delegatedTaskRuns(child, taskId));
  };

  /** Whether the user moved the helper or its lead, so that nothing more of it crosses over. */
  const isElsewhere = Effect.fnUntraced(function* (childId: ThreadId, parentId: ThreadId) {
    const child = yield* projectionStore.getThreadHome(childId);
    const parent = yield* projectionStore.getThreadHome(parentId);
    return child?.homeProfileId !== parent?.homeProfileId;
  });

  /**
   * Callers must hold the parent thread's dispatch lock: wake-policy updates the same
   * subagent row with full-row payloads, so unserialized writers clobber policy or terminal status.
   */
  const settleHelperTask = Effect.fn("Orchestrator.finalizeAppOwnedSubagentTask")(function* (
    childControls: ProjectionRecords<
      "runs" | "messages" | "subagents" | "providerThreads" | "providerTurns" | "attempts"
    >,
    options: {
      readonly settledContinuationOf?: RunId;
      readonly syncRunId?: RunId;
      readonly wakeOffered?: boolean;
      readonly task: OrchestrationV2Subagent;
      readonly resultRun?: OrchestrationV2Run;
      readonly childrenPending?: boolean;
      /** Every run of the child, also those of its other tasks. */
      readonly childRuns: ReadonlyArray<OrchestrationV2Run>;
      readonly resultTransfers: ReadonlyArray<OrchestrationV2ContextTransfer>;
    },
  ) {
    const childThreadId = childControls.thread.id;
    const forkedFrom = childControls.thread.forkedFrom;
    if (
      childControls.thread.lineage.relationshipToParent !== "subagent" ||
      childControls.thread.lineage.parentThreadId === null ||
      forkedFrom?.type !== "node"
    ) {
      return;
    }
    const parentThreadId = childControls.thread.lineage.parentThreadId;
    // Its task then ends at once, whatever the helper still does where it is now.
    const elsewhere = yield* isElsewhere(childThreadId, parentThreadId);
    const taskRuns = delegatedTaskRuns(childControls, options.task.id);
    const childRun =
      (taskRuns.length === 0
        ? options.task.id === forkedFrom.nodeId
          ? options.resultRun
          : undefined
        : delegatedTaskResultRun(taskRuns)) ?? (elsewhere ? childControls.runs.at(-1) : undefined);
    if (childRun === undefined) return;
    if (!elsewhere && childRun.checkpointPending === true) return;
    let outcome = elsewhere ? ("completed" as const) : runOutcome(childRun);
    let terminalStatus = delegatedTaskTerminalStatus(outcome);
    if (terminalStatus === null) {
      if (taskRuns.length === 0 || childRun.id !== options.syncRunId) return;
      const task = options.task;
      const status: OrchestrationV2Subagent["status"] =
        childRun.status === "queued"
          ? childRun.queueHeld === true
            ? "idle"
            : "pending"
          : childRun.status === "waiting"
            ? "waiting"
            : "running";
      if (task.result !== null || task.status === status) return;
      const parent = yield* projectionStore.getThreadRecords(
        childControls.thread.lineage.parentThreadId,
        ["nodes", "turnItems"],
        { nodeIds: [task.id], turnItemNodeIds: [task.id], turnItemTypes: ["subagent"] },
      );
      const now = yield* DateTime.now;
      const scope = {
        threadId: parent.thread.id,
        ...(task.runId === null ? {} : { runId: task.runId }),
        nodeId: task.id,
        providerInstanceId: task.providerInstanceId,
        occurredAt: now,
      };
      const node = parent.nodes.find((row) => row.id === task.id);
      const item = parent.turnItems.find(
        (row) => row.type === "subagent" && row.subagentId === task.id,
      );
      yield* writeSystemEvents([
        {
          ...scope,
          type: "subagent.updated",
          payload: { ...task, status, completedAt: null, updatedAt: now },
        },
        ...(node === undefined
          ? []
          : [
              {
                ...scope,
                type: "node.updated" as const,
                payload: { ...node, status, completedAt: null },
              },
            ]),
        ...(item === undefined
          ? []
          : [
              {
                ...scope,
                type: "turn-item.updated" as const,
                payload: { ...item, status, completedAt: null, updatedAt: now },
              },
            ]),
      ]);
      return;
    }
    // Failures and stops surface at once; a success waits for the work it left running and the
    // work its follow-up runs await. A cancelled task does not wait for the background work its
    // cancel is stopping.
    if (
      !elsewhere &&
      terminalStatus === "completed" &&
      (options.childrenPending === true ||
        delegatedTaskAwaitsWork(
          taskRuns,
          options.task.cancelledRunId === undefined
            ? childControls
            : { subagents: childControls.subagents, providerThreads: [] },
        ))
    )
      return;
    if (
      !elsewhere &&
      options.task.cancelledRunId === undefined &&
      ((yield* turnHoldsReport(childThreadId, options.childRuns, childRun)) ||
        (options.wakeOffered !== true && (yield* wakeComesAgain(childRun))))
    )
      return;
    if (
      !elsewhere &&
      (yield* childAwaitsRestartContinuation(
        taskRuns.length === 0 ? childControls.runs : taskRuns,
        childRun,
        options?.settledContinuationOf,
      ))
    ) {
      return;
    }

    const reportsRun = (transfer: OrchestrationV2ContextTransfer) =>
      transfer.type === "subagent_result" &&
      transfer.sourceThreadId === childThreadId &&
      transfer.targetThreadId === parentThreadId &&
      (transfer.sourcePoint.runId === childRun.id ||
        (options.task.id === forkedFrom.nodeId && transfer.sourcePoint.runId === undefined));
    // A run that absorbed other tasks' queued runs reports once, so only a task without a result settles from it.
    if (options.resultTransfers.some(reportsRun) && options.task.result !== null) return;

    const childResult = yield* projectionStore.getThreadRecords(
      childThreadId,
      ["messages", "turnItems"],
      {
        messageRoles: ["assistant"],
        messageRunIds: [childRun.id],
        turnItemRunId: childRun.id,
        turnItemTypes: ["assistant_message", "error"],
      },
    );
    const childProjection = {
      ...childControls,
      messages: childResult.messages,
      turnItems: childResult.turnItems,
    };
    // The task's node and turn item share its id.
    const parentTask = yield* projectionStore.getThreadRecords(
      parentThreadId,
      ["subagents", "nodes", "turnItems"],
      {
        subagentIds: [options.task.id],
        nodeIds: [options.task.id],
        turnItemNodeIds: [options.task.id],
        turnItemTypes: ["subagent"],
      },
    );
    const task = parentTask.subagents.find(
      (candidate) =>
        candidate.id === options.task.id &&
        candidate.origin === "app_owned" &&
        candidate.childThreadId === childThreadId,
    );
    if (task === undefined) {
      return;
    }
    // A cancelled task's completed run ends it interrupted.
    const cancelled = task.cancelledRunId === childRun.id;
    // Every result the child sent is among its own transfers, far fewer than the parent's.
    const childTransfers = yield* projectionStore.getThreadRecords(childThreadId, [
      "contextTransfers",
    ]);
    const runReported = childTransfers.contextTransfers.some(reportsRun);
    if (runReported && task.result !== null) return;
    if (cancelled && terminalStatus === "completed") outcome = terminalStatus = "interrupted";
    const now = yield* DateTime.now;
    const result = yield* withEarlierTaskReport(
      childControls,
      childProjection,
      taskRuns.length === 0 ? childControls.runs : taskRuns,
      { ...childRun, status: outcome },
    );
    const writtenAt = result.reportRun.completedAt;
    const toolItems =
      result.text === SUBAGENT_NO_RESULT
        ? (yield* projectionStore.getThreadRecords(childThreadId, ["turnItems"], {
            turnItemRunIds: (taskRuns.length === 0 ? childControls.runs : taskRuns).map(
              (run) => run.id,
            ),
            turnItemTypes: ["dynamic_tool", "command_execution", "file_change"],
          })).turnItems
        : [];
    const delivered = deliveredResultText(
      toolItems.flatMap((item) =>
        item.type === "dynamic_tool" && item.status === "completed" ? [item] : [],
      ),
      { threadId: childThreadId },
    );
    const neverStarted =
      childRun.ordinal === 1 &&
      toolItems.length === 0 &&
      result.text === SUBAGENT_NO_RESULT &&
      childResult.messages.some(({ text }) => isReactionOnlyAssistantText(text));
    const resultText =
      result.text !== SUBAGENT_NO_RESULT &&
      writtenAt !== null &&
      reportAgeMs(writtenAt, now) > DELEGATED_REPORT_HELD_MS
        ? `Report written at ${DateTime.formatIso(writtenAt)}.\n\n${result.text}`
        : neverStarted
          ? SUBAGENT_NEVER_STARTED
          : (delivered ?? taskResultText(task, result.text));
    const restartNotices =
      childRun.status === "cancelled" && !cancelled
        ? (yield* projectionStore.getThreadRecords(childThreadId, ["turnItems"], {
            turnItemRunIds: [childRun.id],
            turnItemTypes: ["system_notice"],
          })).turnItems
        : [];
    const recoveryNoticeId = idAllocator.derive.runSignalTurnItem({
      runId: childRun.id,
      signal: "server-recovery",
    });
    const failures = yield* unmentionedFailures(
      childControls,
      taskRuns.length === 0 ? childControls.runs : taskRuns,
    );
    const withoutText = subagentEndedWithoutResult(terminalStatus, resultText);
    const reportedText = cancelled
      ? resultText
      : serverStoppedTaskResult(
          childRun,
          restartNotices.some((item) => item.id === recoveryNoticeId),
          failures === "" ? resultText : withoutText ? failures : `${resultText}\n\n${failures}`,
        );
    // A turn that only noticed the end of a background job has nothing to report.
    const [openedBy] = taskRuns.toSorted((left, right) => left.ordinal - right.ordinal);
    const emptyWake =
      !elsewhere &&
      openedBy !== undefined &&
      subagentEndedWithoutResult(terminalStatus, reportedText) &&
      inputMessages(childControls, openedBy).every(
        (message) =>
          message.notification !== undefined || message.delegatedCompletion !== undefined,
      );
    const parentNode = parentTask.nodes.find((candidate) => candidate.id === task.id);
    const parentTurnItem = parentTask.turnItems.find(
      (candidate): candidate is Extract<OrchestrationV2TurnItem, { type: "subagent" }> =>
        candidate.type === "subagent" && candidate.subagentId === task.id,
    );
    const settledText = elsewhere ? HELPER_IS_ELSEWHERE : reportedText;
    const settledTask: OrchestrationV2Subagent = {
      ...task,
      ...(elsewhere ? {} : { providerThreadId: childRun.providerThreadId }),
      status: terminalStatus,
      result: elsewhere
        ? settledText
        : terminalStatus === "completed" && !subagentEndedWithoutResult("completed", settledText)
          ? `${settledText}${yield* toolUseNote(childThreadId, terminalStatus, result.text)}${unawaitedJobsNote(childControls.providerThreads)}`
          : settledText,
      completedAt: now,
      updatedAt: now,
      // The cancelling parent gets no wake, and the task records the run it settled from.
      ...(cancelled
        ? {
            cancelledRunId: childRun.id,
            completionDelivery: { state: "disposed" as const, observedByRunId: null },
          }
        : emptyWake
          ? { completionDelivery: { state: "disposed" as const, observedByRunId: null } }
          : {}),
    };
    const shared = runReported
      ? yield* unsentWakeOfSameReport(childControls, childRun, settledTask)
      : undefined;
    const updatedTask: OrchestrationV2Subagent =
      shared !== undefined
        ? { ...settledTask, runId: shared.runId, sharesReportOf: shared.taskId }
        : settledTask;
    const { parentRun, ...parentProjection } = yield* readDelegatedCompletionPlanRecords(
      parentThreadId,
      updatedTask,
    );
    const completionPlan = yield* planDelegatedCompletionDelivery({
      parentProjection,
      parentRun,
      task,
      updatedTask,
      now,
    });
    const resultTransferId = yield* idAllocator.allocate.contextTransfer({
      sourceThreadId: childThreadId,
      targetThreadId: parentThreadId,
      type: "subagent_result",
    });
    const resultTransfer: OrchestrationV2ContextTransfer = {
      id: resultTransferId,
      type: "subagent_result",
      sourceThreadId: childThreadId,
      targetThreadId: parentThreadId,
      sourcePoint: {
        ...contextSourcePointForRun(childProjection, childRun),
        ...(elsewhere || result.turnItemId === null ? {} : { turnItemId: result.turnItemId }),
      },
      reportedRunIds: elsewhere ? [childRun.id] : result.reportedRunIds,
      basePoint: null,
      sourceProviderInstanceId: childRun.providerInstanceId,
      targetProviderInstanceId:
        parentRun?.providerInstanceId ?? parentProjection.thread.providerInstanceId,
      targetRunId: parentRun?.id ?? null,
      status: "consumed",
      resolution: null,
      createdBy: "system",
      error: null,
      createdAt: now,
      updatedAt: now,
      consumedAt: now,
    };

    const completionEvents: ReadonlyArray<Omit<OrchestrationV2DomainEvent, "id">> = [
      {
        type: "subagent.updated",
        threadId: parentThreadId,
        ...(updatedTask.runId === null ? {} : { runId: updatedTask.runId }),
        nodeId: task.id,
        driver: task.driver,
        occurredAt: now,
        payload: completionPlan.task,
      },
      ...delegatedCompletionPlanEvents(
        parentThreadId,
        completionPlan,
        parentProjection.thread.providerInstanceId,
        now,
      ),
      ...(parentNode === undefined
        ? []
        : [
            {
              type: "node.updated" as const,
              threadId: parentThreadId,
              ...(parentNode.runId === null ? {} : { runId: parentNode.runId }),
              nodeId: parentNode.id,
              driver: task.driver,
              occurredAt: now,
              payload: {
                ...parentNode,
                status: terminalStatus,
                ...(elsewhere ? {} : { providerThreadId: childRun.providerThreadId }),
                completedAt: now,
              },
            },
          ]),
      ...(parentTurnItem === undefined
        ? []
        : [
            {
              type: "turn-item.updated" as const,
              threadId: parentThreadId,
              ...(parentTurnItem.runId === null ? {} : { runId: parentTurnItem.runId }),
              ...(parentTurnItem.nodeId === null ? {} : { nodeId: parentTurnItem.nodeId }),
              driver: task.driver,
              occurredAt: now,
              payload: {
                ...parentTurnItem,
                status: terminalStatus,
                result: settledText,
                completedAt: now,
                updatedAt: now,
              },
            },
          ]),
      ...(runReported
        ? []
        : [
            {
              type: "context-transfer.created" as const,
              threadId: parentThreadId,
              ...(parentRun === undefined ? {} : { runId: parentRun.id }),
              providerInstanceId: childRun.providerInstanceId,
              occurredAt: now,
              payload: resultTransfer,
            },
          ]),
    ];
    // A run of this task that came since its runs were read reports the task when it ends.
    const stillReports = projectionStore
      .getThreadRecords(childThreadId, ["runs", "messages", "subagents", "providerThreads"], {
        messageRoles: ["user"],
      })
      .pipe(
        Effect.map((current) => elsewhere || reportingRun(current, task.id)?.id === childRun.id),
        // Read in the transaction that writes, so no move comes between.
        Effect.flatMap((reports) =>
          reports
            ? Effect.map(isElsewhere(childThreadId, parentThreadId), (now) => now === elsewhere)
            : Effect.succeed(false),
        ),
        Effect.orDie,
      );
    const written = yield* writeSystemEvents(completionEvents, [], {
      updateDelegatedCompletionOnly: true,
      onlyIf: stillReports,
    });
    if (written.length === 0) {
      // Moved in between: what it says is decided again.
      return (yield* isElsewhere(childThreadId, parentThreadId)) === elsewhere
        ? undefined
        : MOVED_MEANWHILE;
    }
    if (!elsewhere) yield* releaseFinishedDelegateSessions(childThreadId, childRun.id);

    return {
      resultTransfer: runReported ? undefined : resultTransfer,
      offerRunId: completionPlan.offer ? completionPlan.parentRun?.id : undefined,
    };
  });

  /** Settles a helper's task in its parent, again if the user moved one of them at that moment. */
  const finalizeAppOwnedSubagentTask = Effect.fn("Orchestrator.settleHelperTask")(function* (
    ...task: Parameters<typeof settleHelperTask>
  ) {
    for (;;) {
      const settled = yield* settleHelperTask(...task);
      if (settled !== MOVED_MEANWHILE) return settled;
    }
  });

  // Cancellation can target the work a finished provider turn left before its checkpoint attaches.
  const progressAfterTurn = (child: Parameters<typeof delegatedTaskProgress>[0]) =>
    delegatedTaskProgress({
      ...child,
      runs: child.runs.map(({ checkpointPending: _pending, ...run }) =>
        run.status === "waiting" ? { ...run, status: "completed" as const } : run,
      ),
    });

  const finalizeAppOwnedSubagent = Effect.fn("Orchestrator.finalizeAppOwnedSubagent")(function* (
    childThreadId: ThreadId,
    options?: {
      readonly settledContinuationOf?: RunId;
      readonly syncRunId?: RunId;
      readonly wakeOffered?: boolean;
    },
  ) {
    const childControls = yield* projectionStore.getThreadRecords(
      childThreadId,
      ["runs", "messages", "subagents", "providerThreads", "providerTurns", "attempts"],
      { messageRoles: ["user"] },
    );
    const parentThreadId = childControls.thread.lineage.parentThreadId;
    if (
      childControls.thread.lineage.relationshipToParent !== "subagent" ||
      parentThreadId === null ||
      childControls.thread.forkedFrom?.type !== "node"
    )
      return;
    const progress = delegatedTaskProgress(childControls);
    // A wake the restart cut leaves reports that hold the task until the next wake. One that was
    // tried in vain, or has no provider thread to go to, must not hold it for ever.
    const wakeFailed =
      progress.state === "waiting_for_children" &&
      progress.resultRun?.status === "cancelled" &&
      !childControls.subagents.some((task) => isOrchestrationV2WorkActive(task.status)) &&
      (options?.wakeOffered === true ||
        !childControls.subagents.some(
          (task) =>
            subagentHoldsCompletion(task) &&
            childControls.runs.some(
              (run) =>
                run.id === task.runId &&
                childControls.providerThreads.some(({ id }) => id === run.providerThreadId),
            ),
        ));
    // Each task of this child names it, so the parent's other tasks stay unread.
    const parent = yield* projectionStore.getThreadRecords(parentThreadId, ["subagents"], {
      subagentChildThreadIds: [childThreadId],
    });
    const { contextTransfers } = yield* projectionStore.getThreadRecords(childThreadId, [
      "contextTransfers",
    ]);
    // The child's own transfers hold every result it sent, far fewer than the parent's.
    const resultTransfers = [...contextTransfers];
    const originalTaskId = childControls.thread.forkedFrom.nodeId;
    // A follow-up's failed or empty run must not stand in for the original task's report.
    const originalControls = {
      ...childControls,
      runs: originalTaskRuns(childControls, originalTaskId),
    };
    const originalResultRun = delegatedTaskProgress(originalControls).resultRun;
    const elsewhere = yield* isElsewhere(childThreadId, parentThreadId);
    // Offered once every task is settled, so tasks with one report share the message that brings it.
    const offerRunIds = new Set<RunId>();
    const settleTask = Effect.fnUntraced(function* (task: OrchestrationV2Subagent) {
      // A cancelled task does not wait for the work its cancel is stopping.
      const cancelled = task.cancelledRunId !== undefined;
      if (
        task.origin !== "app_owned" ||
        task.childThreadId !== childThreadId ||
        (task.id === originalTaskId &&
          !elsewhere &&
          (cancelled
            ? progress.state === "working"
            : progress.state !== "result_available" && !wakeFailed)) ||
        (task.result !== null &&
          contextTransfers.some(
            (transfer) =>
              transfer.type === "subagent_result" &&
              transfer.sourceThreadId === childThreadId &&
              transfer.targetThreadId === parentThreadId,
          ))
      )
        return;
      const taskControls = task.id === originalTaskId ? originalControls : childControls;
      const settled = yield* finalizeAppOwnedSubagentTask(taskControls, {
        ...options,
        task,
        resultTransfers,
        childrenPending: progress.childrenPending,
        childRuns: childControls.runs,
        ...(originalResultRun === undefined ? {} : { resultRun: originalResultRun }),
      });
      if (settled?.resultTransfer !== undefined) resultTransfers.push(settled.resultTransfer);
      if (settled?.offerRunId !== undefined) offerRunIds.add(settled.offerRunId);
    });
    // One task that cannot settle holds back no report of the others.
    const settledAll = yield* Effect.exit(
      Effect.forEach(parent.subagents, settleTask, { discard: true }),
    );
    for (const runId of offerRunIds) yield* offerDelegatedCompletionDelivery(parentThreadId, runId);
    yield* settledAll;

    // Only the run a cancelled task settled from ends with it. The row read above has no
    // such run yet when this call settled the task, from the same result run.
    const { resultRun } = progress;
    const resultTaskId = resultRun?.delegatedTaskId ?? childControls.thread.forkedFrom.nodeId;
    const resultTask = parent.subagents.find((task) => task.id === resultTaskId);
    const taskCancelled =
      resultTask?.cancelledRunId !== undefined && resultTask.cancelledRunId === resultRun?.id;
    if (
      resultRun === undefined ||
      (taskCancelled ? progress.state === "working" : progress.state !== "result_available")
    )
      return;
    const status = delegatedTaskTerminalStatus(runOutcome(resultRun));
    if (status !== "interrupted" && status !== "cancelled" && !taskCancelled) return;
    if (
      yield* childAwaitsRestartContinuation(
        childControls.runs,
        resultRun,
        options?.settledContinuationOf,
      )
    )
      return;
    // Callers hold the parent lock; dismiss takes the child lock, as follow-up intake does.
    const { runtimeRequests } = yield* projectionStore.getThreadRecords(childThreadId, [
      "runtimeRequests",
    ]);
    const pendingQuestions = runtimeRequests.filter(
      (request) =>
        request.status === "pending" &&
        request.kind === "user_input" &&
        request.responseCapability.type === "message",
    );
    if (pendingQuestions.length === 0) return;
    const { nodes } = yield* projectionStore.getThreadRecords(childThreadId, ["nodes"]);
    const resultRunIds = new Set<RunId>();
    let run: OrchestrationV2Run | undefined = resultRun;
    while (run !== undefined && !resultRunIds.has(run.id)) {
      resultRunIds.add(run.id);
      const previousRunId: RunId | undefined = run.restartContinuationOfRunId;
      run =
        previousRunId === undefined
          ? undefined
          : childControls.runs.find((candidate) => candidate.id === previousRunId);
    }
    for (const request of pendingQuestions) {
      if (
        nodes.some(
          (node) =>
            node.id === request.nodeId && node.runId !== null && resultRunIds.has(node.runId),
        )
      ) {
        yield* dispatchWithReceipt({
          type: "thread.user-input.dismiss",
          commandId: CommandId.make(`command:system:delegated-task-question:${request.id}`),
          threadId: childThreadId,
          requestId: request.id,
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Failed to dismiss task question", {
              requestId: request.id,
              cause,
            }),
          ),
        );
      }
    }
  });

  const finalizeDelegatedCompletionDelivery = Effect.fn(
    "Orchestrator.finalizeDelegatedCompletionDelivery",
  )(function* (threadId: ThreadId, runId: RunId) {
    const messages = yield* projectionStore.getRunInputMessages(threadId, runId);
    for (const message of messages) {
      if (message.delegatedCompletion === undefined) continue;
      yield* finalizeCompletionMessage(threadId, runId, message);
    }
  });

  /** Unknown for a provider that is gone, so its reports are rather named twice than lost. */
  const outputProvesPromptRead = (providerInstanceId: OrchestrationV2Run["providerInstanceId"]) =>
    providerAdapters.get(providerInstanceId).pipe(
      Effect.flatMap((adapter) => adapter.getCapabilities()),
      Effect.map(({ turns }) => turns.replaysEarlierOutput !== true),
      Effect.orElseSucceed(() => false),
    );

  const finalizeCompletionMessage = Effect.fn("Orchestrator.finalizeCompletionMessage")(function* (
    threadId: ThreadId,
    runId: RunId,
    message: OrchestrationV2ConversationMessage,
  ) {
    if (message.delegatedCompletion === undefined) return;
    const projection = yield* projectionStore.getThreadRecords(
      threadId,
      ["runs", "messages", "subagents", "turnItems"],
      {
        runIds: [runId, message.delegatedCompletion.parentRunId],
        messageIds: [message.id],
        subagentRunIds: [message.delegatedCompletion.parentRunId],
        turnItemRunId: runId,
        turnItemTypes: ["user_message"],
      },
    );
    const deliveryRun = projection.runs.find((candidate) => candidate.id === runId);
    const deliveryMessage =
      deliveryRun === undefined
        ? undefined
        : projection.messages.find((candidate) => candidate.id === message.id);
    const messageOwnership = deliveryMessage?.delegatedCompletion;
    if (deliveryRun === undefined || messageOwnership === undefined) {
      return;
    }
    // A cancelled run gives its reports back below; any other end leaves a steer's report open
    // until the provider accepts it or it is sent again.
    if (
      deliveryRun.status !== "cancelled" &&
      steeredInto(deliveryRun, projection.turnItems, message.id)
    ) {
      return;
    }
    const parentRun = projection.runs.find(
      (candidate) => candidate.id === messageOwnership.parentRunId,
    );
    const cohort = parentRun?.delegatedCompletion;
    const delivery = cohort?.delivery;
    if (
      parentRun === undefined ||
      cohort === undefined ||
      delivery === null ||
      delivery === undefined ||
      delivery.messageId !== message.id ||
      delivery.generation !== messageOwnership.generation
    ) {
      return;
    }

    // A run that ended before its agent did anything may have shown its reports to nobody.
    const accepted =
      deliveryRun.status === "completed" ||
      ((yield* outputProvesPromptRead(deliveryRun.providerInstanceId)) &&
        (yield* projectionStore.hasAgentOutput(threadId, runId)));
    const settledDelivery =
      deliveryRun.status === "cancelled" && cohort.disposition === "open"
        ? { state: "pending" as const, observedByRunId: null }
        : accepted
          ? { state: "delivered" as const, observedByRunId: null }
          : { state: "pending" as const, observedByRunId: null, startFailed: true as const };
    const now = yield* DateTime.now;
    const nextTaskStates = new Map<
      OrchestrationV2Subagent["id"],
      OrchestrationV2Subagent["completionDelivery"]
    >();
    for (const task of projection.subagents) {
      if (
        task.origin !== "app_owned" ||
        task.runId !== parentRun.id ||
        !delivery.taskIds.includes(task.id) ||
        task.completionDelivery?.state !== "claimed"
      ) {
        continue;
      }
      nextTaskStates.set(task.id, settledDelivery);
    }
    const pendingTaskIds = projection.subagents
      .filter(
        (task) =>
          task.origin === "app_owned" &&
          task.runId === parentRun.id &&
          isTerminalDelegatedTaskStatus(task.status) &&
          !completionGroupHeld(task, projection.subagents) &&
          awaitsWake({
            completionDelivery: nextTaskStates.get(task.id) ?? task.completionDelivery,
          }),
      )
      .map((task) => task.id);
    const canReserveFollowUp =
      cohort.disposition === "open" &&
      projection.thread.archivedAt === null &&
      projection.thread.deletedAt === null &&
      pendingTaskIds.length > 0;
    const nextDelivery = canReserveFollowUp
      ? {
          generation: cohort.nextGeneration,
          messageId: yield* mapDelegatedCompletionError(
            idAllocator.allocate.message({
              threadId,
              ordinal:
                (yield* mapDelegatedCompletionError(
                  projectionStore.getMessageCount(projection.thread.id),
                )) + 1,
            }),
          ),
          taskIds: pendingTaskIds,
        }
      : null;
    if (nextDelivery !== null) {
      for (const taskId of pendingTaskIds) {
        nextTaskStates.set(taskId, {
          state: "claimed",
          observedByRunId: null,
        });
      }
    }
    const updatedParentRun: OrchestrationV2Run = {
      ...parentRun,
      delegatedCompletion: {
        ...cohort,
        nextGeneration: nextDelivery === null ? cohort.nextGeneration : cohort.nextGeneration + 1,
        delivery: nextDelivery,
      },
    };
    const taskEvents = projection.subagents.flatMap((task) => {
      const completionDelivery = nextTaskStates.get(task.id);
      if (completionDelivery === undefined) {
        return [];
      }
      return [
        {
          type: "subagent.updated" as const,
          threadId,
          ...(task.runId === null ? {} : { runId: task.runId }),
          nodeId: task.id,
          driver: task.driver,
          providerInstanceId: task.providerInstanceId,
          occurredAt: now,
          payload: {
            ...task,
            completionDelivery,
            updatedAt: now,
          },
        },
      ];
    });
    yield* writeSystemEvents([
      ...taskEvents,
      {
        type: "run.updated",
        threadId,
        runId: updatedParentRun.id,
        ...(updatedParentRun.rootNodeId === null ? {} : { nodeId: updatedParentRun.rootNodeId }),
        providerInstanceId: updatedParentRun.providerInstanceId,
        occurredAt: now,
        payload: updatedParentRun,
      },
    ]);
    if (nextDelivery !== null) {
      yield* offerDelegatedCompletionDelivery(threadId, parentRun.id);
    }
  });

  // The acceptance touches one wake, its parent run and that run's unsettled tasks; the
  // bulk of a long dispatcher thread stays unread. The reads are separate statements, not
  // one transaction: writers to the parent's runs and subagents hold the thread dispatch
  // or subagent-parent lock this command already runs under.
  const readNotificationAcceptance = Effect.fn("Orchestrator.readNotificationAcceptance")(
    function* (threadId: ThreadId, messageId: OrchestrationV2ConversationMessage["id"]) {
      const thread = yield* projectionStore.getThread(threadId);
      const { messages } = yield* projectionStore.getThreadRecords(threadId, ["messages"], {
        messageIds: [messageId],
        messageRoles: ["user"],
      });
      const message = messages.find((row) => row.id === messageId);
      if (message?.delegatedCompletion === undefined) {
        return { thread, runs: [], messages: [], subagents: [] };
      }
      const ownership = message.delegatedCompletion;
      const { runs } = yield* projectionStore.getThreadRecords(threadId, ["runs"], {
        runIds: [ownership.parentRunId],
      });
      const parentRun = runs.find((run) => run.id === ownership.parentRunId);
      if (parentRun === undefined) {
        return { thread, runs: [], messages: [message], subagents: [] };
      }
      // No capture hold: a held run reads `waiting`, which is no more live than `completed`,
      // and the sink keeps only delegatedCompletion from the acceptance's run update.
      const { subagents } = yield* projectionStore.getThreadRecords(threadId, ["subagents"], {
        subagentRunIds: [parentRun.id],
        omitSettledSubagents: true,
      });
      return { thread, runs: [parentRun], messages: [message], subagents };
    },
    (effect, threadId) =>
      effect.pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
  );

  const dispatchNotificationAccepted = Effect.fn("orchestrationV2.notificationAccepted")(function* (
    command: Extract<OrchestrationV2Command, { type: "notification.delivery.accept" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const projection = yield* readNotificationAcceptance(command.threadId, command.messageId);
    const now = yield* DateTime.now;
    const parentRunId = yield* acceptDelegatedCompletionDelivery({
      command,
      events,
      projection,
      messageId: command.messageId,
      now,
    });
    if (parentRunId === undefined) {
      yield* emit(
        events,
        command,
      )({
        type: "thread.metadata-updated",
        threadId: command.threadId,
        occurredAt: now,
        payload: projection.thread,
      });
    }
    return parentRunId;
  });

  const dispatchUnsupported = (command: OrchestrationV2ServerCommand) =>
    Effect.fail(
      new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
      }),
    );

  const assertAdvisory = Effect.fn("Orchestrator.assertAdvisory")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
  ) {
    const projection = yield* loadProjectionForCommand(command, [
      "runs",
      "providerTurns",
      "providerThreads",
      "providerSessions",
      "runtimeRequests",
    ]);
    const skip = (reason: OrchestratorAdvisorySkippedError["reason"]) =>
      new OrchestratorAdvisorySkippedError({ threadId: command.threadId, reason });
    if (
      projection.thread.archivedAt !== null ||
      projection.thread.deletedAt !== null ||
      projection.thread.snoozedUntil != null ||
      projection.runtimeRequests.some((request) => request.status === "pending")
    )
      return yield* skip("unavailable");
    if (command.dispatchMode.type !== "steer_active") return yield* skip("idle");
    const targetRunId = command.dispatchMode.targetRunId;
    const run = projection.runs.find((candidate) => candidate.id === targetRunId);
    const turn =
      run === undefined
        ? undefined
        : latestProviderTurnForAttempt(
            projection.providerTurns.filter((candidate) => candidate.nodeId === run.rootNodeId),
            run.activeAttemptId,
          );
    if (run?.status !== "running" || turn?.status !== "running") return yield* skip("idle");
    const providerThread = projection.providerThreads.find(
      (candidate) => candidate.id === turn.providerThreadId,
    );
    const session = projection.providerSessions.find(
      (candidate) => candidate.id === providerThread?.providerSessionId,
    );
    if (
      !session?.capabilities.turns.supportsActiveSteering ||
      session.capabilities.turns.activeSteeringInterruptsTools === true ||
      command.attachments.length > 0
    )
      return yield* skip("unsupported");
  });

  const assertThreadIdle = Effect.fn("Orchestrator.assertThreadIdle")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
  ) {
    const { runs } = yield* loadProjectionForCommand(command, ["runs"], {
      runStatuses: ["preparing", "queued", "starting", "running", "waiting"],
    });
    if (runs.some((run) => run.status === "queued" || isActiveRun(run)))
      return yield* new OrchestratorThreadBusyError({ threadId: command.threadId });
  });

  const profileWall = makeProfileWall(
    (threadId) =>
      projectionStore
        .getThreadHome(threadId)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    projectionStore.hasProfiles.pipe(
      Effect.mapError(
        (cause) => new OrchestratorProjectionError({ threadId: ThreadId.make("*"), cause }),
      ),
    ),
  );
  const outOfReach = (threadId: ThreadId) =>
    new OrchestratorProjectionError({
      threadId,
      cause: new ProjectionStoreThreadNotFoundError({ threadId }),
    });
  /** Fails for a thread in another profile than the calling agent's, as for one that is unknown. */
  const refuseBehindWall = Effect.fn("Orchestrator.refuseBehindWall")(function* (
    threadId: ThreadId,
  ) {
    if (!(yield* profileWall.admits(threadId))) return yield* outOfReach(threadId);
  });

  /** Marks a thread that work from outside starts, or that comes from a marked one. */
  const markStartedOutside = Effect.fn("Orchestrator.markStartedOutside")(function* (
    events: ReadonlyArray<OrchestrationV2DomainEvent>,
  ) {
    /** Threads whose conversation a new thread starts from: its parent, and any it was handed. */
    const sourcesOf = (thread: OrchestrationV2AppThread) =>
      new Set([
        ...(thread.lineage.parentThreadId === null ? [] : [thread.lineage.parentThreadId]),
        ...events.flatMap((event) =>
          event.type === "context-transfer.created" && event.payload.targetThreadId === thread.id
            ? [event.payload.sourceThreadId]
            : [],
        ),
      ]);
    // The thread's own row holds the marks; its shell would also read checkpoints and items.
    const getSource = (threadId: ThreadId) =>
      projectionStore.getThread(threadId).pipe(
        Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.succeed(null) }),
        Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })),
      );
    const marked = new Set<string>();
    for (const event of events) {
      if (event.type !== "thread.created") continue;
      let outside = event.payload.startedOutside === true || (yield* callerIsOutside(getSource));
      for (const threadId of sourcesOf(event.payload)) {
        outside ||= isOutsideThread(yield* getSource(threadId));
      }
      if (outside) marked.add(event.payload.id);
    }
    // Later events of the same command carry the whole thread again, and must not drop the mark.
    return events.map((event) =>
      "lineage" in event.payload && marked.has(event.payload.id)
        ? ({
            ...event,
            payload: { ...event.payload, startedOutside: true },
          } as OrchestrationV2DomainEvent)
        : event,
    );
  });

  const assertOpen = Effect.fn("Orchestrator.assertOpen")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
  ) {
    const { thread } = yield* loadProjectionForCommand(command, []);
    if (thread.archivedAt === null && thread.deletedAt === null) return;
    return yield* new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: `Thread ${command.threadId} is ${thread.deletedAt !== null ? "deleted" : "archived"}.`,
    });
  });

  const assertIdleCheckin = Effect.fn("Orchestrator.assertIdleCheckin")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
  ) {
    const projection = yield* loadProjectionForCommand(
      command,
      ["runs", "runtimeRequests", "subagents", "turnItems"],
      {
        runStatuses: ["preparing", "queued", "starting", "running", "waiting"],
        includeLatestRun: true,
        turnItemTypes: ["subagent"],
        turnItemStatuses: ["pending", "running", "waiting"],
      },
    );
    const thread = projection.thread;
    if (
      thread.archivedAt !== null ||
      thread.deletedAt !== null ||
      thread.settledOverride === "settled" ||
      thread.settledAt !== null
    )
      return yield* new OrchestratorIdleCheckinSkippedError({
        threadId: command.threadId,
        reason: "unavailable",
      });
    if (thread.lineage.relationshipToParent === "subagent" || thread.lineage.sideChat === true)
      return yield* new OrchestratorIdleCheckinSkippedError({
        threadId: command.threadId,
        reason: "child-thread",
      });
    if (projection.runtimeRequests.some((request) => request.status === "pending"))
      return yield* new OrchestratorIdleCheckinSkippedError({
        threadId: command.threadId,
        reason: "human-input",
      });
    if (projection.runs.some((run) => run.status === "queued" || isActiveRun(run)))
      return yield* new OrchestratorIdleCheckinSkippedError({
        threadId: command.threadId,
        reason: "busy",
      });
    const shell = yield* projectionStore
      .getThreadShell(command.threadId)
      .pipe(
        Effect.mapError(
          (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
        ),
      );
    if (shell?.pendingRuntimeRequest != null)
      return yield* new OrchestratorIdleCheckinSkippedError({
        threadId: command.threadId,
        reason: "human-input",
      });
    const background = shell?.pendingBackgroundTasks ?? [];
    if (backgroundWorkHoldsCompletion(background.filter((task) => task.kind !== "subagent")))
      return yield* new OrchestratorIdleCheckinSkippedError({
        threadId: command.threadId,
        reason: "background-work",
      });
    const childIds = [
      ...new Set(
        projection.subagents.flatMap((task) =>
          task.origin === "app_owned" &&
          task.childThreadId !== null &&
          task.remoteChild === undefined
            ? [task.childThreadId]
            : [],
        ),
      ),
    ];
    const childShells =
      childIds.length === 0
        ? []
        : (yield* projectionStore.getShellSnapshot({ threadIds: childIds }).pipe(
            actingFor(theServer("sees whether a thread's own helpers still work")),
            Effect.mapError(
              (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
            ),
          )).threads;
    const children = new Map(childShells.map((child) => [child.id, child]));
    const working = new Set<string>();
    const key = (
      childThreadId: ThreadId | null | undefined,
      providerInstanceId: string | undefined,
      taskId: string,
    ) =>
      childThreadId == null ? `${providerInstanceId ?? ""}:${taskId}` : `child:${childThreadId}`;
    const taskKey = (task: OrchestrationV2Subagent) =>
      task.remoteChild === undefined
        ? key(task.childThreadId, task.providerInstanceId, task.nativeTaskRef?.nativeId ?? task.id)
        : `remote:${task.remoteChild.environmentId}:${task.remoteChild.threadId}`;
    const taskByItem = new Map(
      projection.turnItems.flatMap((item) =>
        item.type === "subagent" ? [[String(item.id), item.subagentId] as const] : [],
      ),
    );
    for (const task of projection.subagents) {
      let active = isOrchestrationV2WorkActive(task.status);
      if (
        task.origin === "app_owned" &&
        task.childThreadId !== null &&
        task.remoteChild === undefined
      ) {
        const child = children.get(task.childThreadId);
        active =
          child !== undefined &&
          (child.activeRunId !== null ||
            child.activityRunStatus != null ||
            child.status === "queued" ||
            child.pendingRuntimeRequest !== null ||
            backgroundWorkHoldsCompletion(child.pendingBackgroundTasks ?? []) ||
            (active && child.latestRunId === null));
      }
      if (active) working.add(taskKey(task));
    }
    for (const task of background) {
      if (task.kind !== "subagent") continue;
      const mirrored = projection.subagents.find(
        (candidate) =>
          candidate.id === taskByItem.get(task.taskId) ||
          (task.childThreadId != null && candidate.childThreadId === task.childThreadId) ||
          ((candidate.nativeTaskRef?.nativeId === task.taskId || candidate.id === task.taskId) &&
            (task.providerInstanceId === undefined ||
              candidate.providerInstanceId === task.providerInstanceId)),
      );
      working.add(
        mirrored === undefined
          ? key(task.childThreadId, task.providerInstanceId, task.taskId)
          : taskKey(mirrored),
      );
    }
    if (working.size > 1)
      return yield* new OrchestratorIdleCheckinSkippedError({
        threadId: command.threadId,
        reason: "worker-count",
      });
  });

  const canSettleDelegate = Effect.fn("Orchestrator.canSettleDelegate")(function* (
    threadId: ThreadId,
    projectId?: ProjectId,
  ) {
    const mapReadError = Effect.mapError(
      (cause: unknown) => new OrchestratorProjectionError({ threadId, cause }),
    );
    const thread = yield* projectionStore.getThreadShell(threadId).pipe(mapReadError);
    if (
      thread === null ||
      thread.deletedAt !== null ||
      thread.archivedAt !== null ||
      thread.settledOverride !== null ||
      thread.pinnedAt != null ||
      thread.autoSettleDisabledAt != null ||
      thread.lineage.relationshipToParent !== "subagent" ||
      thread.lineage.parentThreadId === null ||
      thread.forkedFrom?.type !== "node" ||
      (projectId !== undefined && thread.projectId !== projectId) ||
      waitingTotalWithAnswers(thread.waitingCounts) > 0 ||
      (thread.waitingCounts?.liveQuestions ?? 0) > 0 ||
      thread.waiting?.some((item) => item.kind === "question" && isWaitingItemState(item.state)) ||
      thread.pendingRuntimeRequest !== null
    )
      return false;

    const access = narrowToCeiling(yield* DispatchModeLimit, runtimeModeCeiling);
    if (
      access !== undefined &&
      (exceededDispatchModeLimit(access, thread) !== undefined ||
        (access.linkSessionId !== undefined &&
          thread.linkOrigin?.sessionId !== access.linkSessionId))
    )
      return false;

    const child = yield* projectionStore
      .getThreadRecords(
        thread.id,
        ["runs", "messages", "subagents", "providerThreads", "runtimeRequests"],
        { messageRoles: ["user"], monitorNotificationsOnly: true },
      )
      .pipe(mapReadError);
    if (
      child.runtimeRequests.some((request) => request.status === "pending") ||
      child.runs.some((run) => run.status === "queued" || isActiveRun(run)) ||
      // Settling stops background jobs. One the helper did not wait for can still bring an answer.
      child.providerThreads.some((row) => (row.pendingBackgroundTasks ?? []).length > 0)
    )
      return false;
    const progress = delegatedTaskProgress(child);
    const result = progress.resultRun;
    if (
      progress.state !== "result_available" ||
      result === undefined ||
      runOutcome(result) !== "completed" ||
      (yield* childAwaitsRestartContinuation(child.runs, result).pipe(mapReadError))
    )
      return false;

    const taskId = result.delegatedTaskId ?? thread.forkedFrom.nodeId;
    const parent = yield* projectionStore
      .getThreadRecords(thread.lineage.parentThreadId, ["subagents"], {
        subagentChildThreadIds: [thread.id],
      })
      .pipe(mapReadError);
    const task = parent.subagents.find(
      (candidate) => candidate.origin === "app_owned" && candidate.id === taskId,
    );
    if (task?.status !== "completed" || task.result === null || task.cancelledRunId !== undefined)
      return false;
    const state = task.completionDelivery?.state;
    // A silent wake reports nothing itself, so the reports before it must have arrived.
    const silentAfterReports =
      state === "disposed" &&
      subagentEndedWithoutResult(task.status, task.result) &&
      !parent.subagents.some(
        ({ completionDelivery }) =>
          completionDelivery?.state === "pending" || completionDelivery?.state === "claimed",
      );
    return (
      state === "delivered" ||
      state === "acknowledged" ||
      silentAfterReports ||
      parent.thread.settledOverride === "settled" ||
      parent.thread.archivedAt !== null ||
      parent.thread.deletedAt !== null
    );
  });

  const dispatchOnce = Effect.fn("orchestrationV2.dispatch.once")(function* (
    command: OrchestrationV2ServerCommand,
    relatedIds: ReadonlyArray<ThreadId>,
  ): Effect.fn.Return<
    {
      readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
      readonly effects: ReadonlyArray<PendingOrchestrationEffectV2>;
      readonly cancelUnsettledEffects?: {
        readonly effectTypes: ReadonlyArray<OrchestrationEffectRequestV2["type"]>;
        readonly reason: string;
      };
      readonly updateDelegatedCompletionOnlyRunId?: RunId;
    },
    OrchestratorV2Error
  > {
    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.command_id": command.commandId,
      "orchestration_v2.command_type": command.type,
      "orchestration_v2.thread_id": commandThreadId(command),
    });

    const events = yield* Ref.make<Array<OrchestrationV2DomainEvent>>([]);
    const effects = yield* Ref.make<Array<PendingOrchestrationEffectV2>>([]);
    let cancelUnsettledEffects:
      | {
          readonly effectTypes: ReadonlyArray<OrchestrationEffectRequestV2["type"]>;
          readonly reason: string;
        }
      | undefined;
    let updateDelegatedCompletionOnlyRunId: RunId | undefined;
    switch (command.type) {
      case "thread.create": {
        yield* dispatchThreadCreate(command, events);
        const initialMessage = threadCreateInitialMessage(command);
        if (initialMessage !== undefined) {
          cancelUnsettledEffects = yield* dispatchMessage(initialMessage, events, effects);
        }
        break;
      }
      case "thread.visit":
        yield* dispatchThreadVisit(command, events);
        break;
      case "thread.settle-delegates": {
        const { thread } = yield* loadProjectionForCommand(command, []);
        if (thread.deletedAt !== null) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: `Thread ${command.threadId} is deleted.`,
          });
        }
        const access = yield* delegateSettlementAccess;
        yield* Ref.update(effects, (existing) => [
          ...existing,
          delegateSettlementEffect(command.commandId, thread.id, {
            scope: command.scope,
            ...access,
            ...(command.scope === "project" ? { projectId: thread.projectId } : {}),
          }),
        ]);
        break;
      }
      case "thread.delegate.settle":
        if (yield* canSettleDelegate(command.threadId, command.projectId)) {
          yield* dispatchThreadMutation(
            { type: "thread.settle", commandId: command.commandId, threadId: command.threadId },
            events,
            effects,
            // A bulk or parent walk already visits descendants.
            command.basis === "delivery",
          );
        }
        break;
      case "thread.auto-settle": {
        // Recheck live state; changes and explicit overrides take precedence over the sweep snapshot.
        const thread = yield* projectionStore
          .getThread(command.threadId)
          .pipe(
            Effect.mapError(
              (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
            ),
          );
        if (
          thread.settledOverride !== null ||
          DateTime.toEpochMillis(thread.updatedAt) > DateTime.toEpochMillis(command.snapshotAt) ||
          // Waiting items keep updatedAt, so the sweep's snapshot cannot see a reopen.
          (command.holdForWaiting === true && waitingTotalWithAnswers(thread.waitingCounts) > 0)
        ) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: `Thread ${command.threadId} changed before automatic settlement.`,
          });
        }
        if (
          thread.lineage.relationshipToParent === "subagent" &&
          !isProviderNativeSubagentThread(thread) &&
          !(yield* canSettleDelegate(command.threadId))
        )
          break;
        yield* dispatchThreadMutation(
          {
            type: "thread.settle",
            commandId: command.commandId,
            threadId: command.threadId,
            ...(command.settledAt === undefined ? {} : { settledAt: command.settledAt }),
          },
          events,
          effects,
        );
        break;
      }
      case "thread.delete": {
        const now = yield* DateTime.now;
        const planDeletion = Effect.fn("Orchestrator.planDeletion")(function* (
          deletion: typeof command,
        ) {
          const projection = yield* projectionStore
            .getThreadRecords(deletion.threadId, [
              "runs",
              "attempts",
              "nodes",
              "runtimeRequests",
              "subagents",
              "providerSessions",
            ])
            .pipe(
              Effect.mapError(
                (cause) => new OrchestratorProjectionError({ threadId: deletion.threadId, cause }),
              ),
            );
          return yield* mapDispatchError(command)(
            planThreadDeletion({
              command: deletion,
              projection,
              attachmentIds: yield* projectionStore
                .getThreadAttachmentIds(deletion.threadId)
                .pipe(mapDispatchError(command)),
              now,
              idAllocator,
            }),
          );
        });
        // Checked under the thread lock: a message sent since the client looked keeps the thread.
        if (command.onlyIfUnused === true) {
          const usage = yield* projectionStore
            .getThreadRecords(command.threadId, ["runs", "messages"])
            .pipe(
              Effect.mapError(
                (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
              ),
            );
          if (
            usage.thread.lineage.contextArchive !== undefined ||
            usage.runs.length > 0 ||
            usage.messages.length > 0
          ) {
            return { events: [], effects: [] };
          }
        }
        // The dispatch wrapper holds each side chat's lock, so none can commit after this plan.
        const plans = [
          yield* planDeletion(command),
          ...(yield* Effect.forEach(relatedIds, (threadId) =>
            planDeletion({
              ...command,
              commandId: CommandId.make(`${command.commandId}:side-chat:${threadId}`),
              threadId,
            }),
          )),
        ];
        return {
          events: plans.flatMap((plan) => plan.events),
          effects: plans.flatMap((plan) => plan.effects),
          // A continuation would hold off the purge, and a late title would bring text back.
          // A start still opening its session would attach it after the detach above ran.
          cancelUnsettledEffects: {
            effectTypes: [
              "provider-runtime.continue",
              "thread-title.generate",
              "provider-turn.start",
              "provider-turn.restart",
            ],
            reason: "Thread deleted.",
          },
        };
      }
      case "thread.archive":
      case "thread.unarchive":
      case "thread.settle":
      case "thread.unsettle":
      case "thread.snooze":
      case "thread.unsnooze":
      case "thread.auto-settle.set":
      case "thread.pin":
      case "thread.unpin":
      case "thread.pin.reorder":
      case "thread.active.reorder":
      case "thread.tag.set":
      case "thread.sidebar-group.set":
      case "thread.mark-unread":
      case "thread.pull-request.link":
      case "thread.pull-request.unlink":
      case "thread.pull-request-link.sync":
      case "thread.pull-request.watch":
      case "thread.pull-request.sync":
      case "thread.title.regeneration.complete":
      case "thread.interaction-mode.set":
      case "thread.model-selection.set":
      case "provider.switch":
        yield* dispatchThreadMutation(command, events, effects);
        break;
      case "thread.metadata.update":
      case "thread.workspace.select": {
        const continuation = workspaceChangeContinuation(command);
        if (continuation !== undefined) yield* refuseNativeSubagentMessage(command);
        yield* dispatchThreadMutation(command, events, effects);
        if (command.type === "thread.workspace.select" && command.projectId !== undefined)
          yield* moveAlong(
            { ...command, projectId: command.projectId },
            relatedIds,
            events,
            effects,
          );
        if (continuation !== undefined) {
          cancelUnsettledEffects = yield* dispatchMessage(continuation, events, effects);
          yield* recordSubagentFollowup(continuation, events).pipe(mapDispatchError(command));
        }
        break;
      }
      case "thread.pull-request-watch.checks-reopen":
        yield* dispatchThreadMutation(command, events, effects);
        break;
      case "thread.pull-request-watch.sync":
        yield* dispatchPullRequestWatchSync(command, events, effects);
        break;
      case "thread.waiting.sync":
        yield* dispatchWaitingSync(command, events);
        break;
      case "thread.record-drafts.sync":
      case "thread.pending-decisions.sync":
        yield* dispatchProposalCountSync(command, events);
        break;
      case "provider-session.detach":
        yield* dispatchProviderSessionDetach(command, events, effects);
        break;
      case "thread.tool-overrides.set":
        yield* dispatchThreadToolOverridesSet(command, events, effects);
        break;
      case "thread.runtime-mode.set":
      case "thread.runtime-mode.apply": {
        const { runtimeMode } = yield* projectionStore
          .getThread(command.threadId)
          .pipe(mapDispatchError(command));
        if (runtimeMode === command.runtimeMode) break;
        if (command.type === "thread.runtime-mode.set" && command.onlyIfUnused === true) {
          // Checked under the thread lock: a message sent since the client looked goes on as it is.
          const usage = yield* projectionStore
            .getThreadRecords(command.threadId, ["runs", "messages"])
            .pipe(mapDispatchError(command));
          if (usage.runs.length > 0 || usage.messages.length > 0) break;
        }
        const running = yield* activeRunForRuntimeModeChange(command);
        if (running === undefined) {
          yield* dispatchThreadMutation(
            { ...command, type: "thread.runtime-mode.set" },
            events,
            effects,
          );
          break;
        }
        const continuation = yield* applyRuntimeModeToMessage(
          {
            type: "message.dispatch",
            origin: { kind: "system", event: "access level change" },
            commandId: command.commandId,
            threadId: command.threadId,
            messageId: MessageId.make(`message:access-level-change:${command.commandId}`),
            text: `Your access level is now ${RUNTIME_MODE_LABELS[command.runtimeMode]}, so this turn restarted under it. Continue the task.`,
            attachments: [],
            runtimeMode: command.runtimeMode,
            dispatchMode: { type: "restart_active", targetRunId: running.id },
            createdBy: "user",
            creationSource: "server",
          },
          events,
          effects,
        );
        cancelUnsettledEffects = yield* dispatchMessage(continuation, events, effects);
        break;
      }
      case "message.dispatch": {
        if (command.advisoryOnly) yield* assertAdvisory(command);
        if (command.idleCheckin) yield* assertIdleCheckin(command);
        if (command.onlyWhenIdle) yield* assertThreadIdle(command);
        if (command.onlyIfOpen) yield* assertOpen(command);
        yield* refuseNativeSubagentMessage(command);
        const dispatched = yield* applyRuntimeModeToMessage(command, events, effects);
        cancelUnsettledEffects = yield* dispatchMessage(dispatched, events, effects);
        yield* recordSubagentFollowup(dispatched, events).pipe(mapDispatchError(command));
        break;
      }
      case "notification.delivery.accept":
        updateDelegatedCompletionOnlyRunId = yield* dispatchNotificationAccepted(command, events);
        break;
      case "prepared-run.release":
        yield* dispatchPreparedRunRelease(command, events, effects);
        break;
      case "prepared-run.progress":
        yield* dispatchPreparedRunProgress(command, events);
        break;
      case "prepared-run.fail":
        yield* dispatchPreparedRunFail(command, events);
        break;
      case "prepared-run.retry":
        yield* dispatchPreparedRunRetry(command, events);
        break;
      case "runtime-request.respond":
        yield* dispatchRuntimeRequestRespond(command, events, effects);
        break;
      case "thread.user-input.dismiss":
        yield* dispatchThreadUserInputDismiss(command, events, effects);
        break;
      case "subagent.stop":
        yield* dispatchSubagentStop(command, events, effects);
        break;
      case "run.interrupt":
        cancelUnsettledEffects = yield* dispatchRunInterrupt(command, events, effects);
        if (command.holdQueue === true) {
          // Stop must still commit when a child can't be read, so a failed repair's
          // partial events are dropped.
          const repairEvents = yield* Ref.make(yield* Ref.get(events));
          const repaired = yield* Effect.exit(
            loadProjectionForCommand(command, ["subagents", "turnItems"], {
              turnItemTypes: ["subagent"],
              turnItemStatuses: ["pending", "running", "waiting"],
            }).pipe(
              Effect.flatMap((projection) =>
                cancelIdleOrphans({ command, events: repairEvents, projection }),
              ),
            ),
          );
          if (Exit.isSuccess(repaired)) yield* Ref.set(events, yield* Ref.get(repairEvents));
          else
            yield* Effect.logWarning("Stop could not cancel orphaned delegated follow-ups", {
              threadId: command.threadId,
              cause: repaired.cause,
            });
          yield* Ref.update(effects, (existing) => [
            ...existing,
            delegatedTasksStopEffect(command),
          ]);
        }
        break;
      case "thread.stop":
        cancelUnsettledEffects = yield* dispatchThreadStop(command, events, effects);
        break;
      case "queued-message.promote-to-steer":
        cancelUnsettledEffects = yield* dispatchQueuedMessagePromoteToSteer(
          command,
          events,
          effects,
        );
        break;
      case "queued-run.start":
      case "queue.resume": {
        const { thread, runs } = yield* loadProjectionForCommand(command, ["runs"], {
          runStatuses: ["queued", "preparing", "starting", "running", "waiting"],
          includeLatestExecutedRun: true,
        });
        if (thread.archivedAt !== null || thread.deletedAt !== null) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: `Thread ${command.threadId} is not active.`,
          });
        }
        const queued = runs.filter((run) => run.status === "queued");
        const { messages } = yield* loadProjectionForCommand(command, ["messages"], {
          messageIds: queued.map((run) => run.userMessageId),
          messageRoles: ["user"],
        });
        const projection = { thread, runs, messages };
        const selectedRunId = command.type === "queued-run.start" ? command.runId : undefined;
        const selectedRun = queued.find((run) => run.id === selectedRunId);
        if (selectedRunId !== undefined) {
          const selectedMessage = projection.messages.find(
            (message) => message.id === selectedRun?.userMessageId,
          );
          if (
            selectedRun === undefined ||
            selectedMessage === undefined ||
            selectedMessage.delegatedCompletion !== undefined ||
            selectedMessage.notification !== undefined ||
            projection.runs.some(isActiveRun)
          ) {
            return yield* new OrchestratorDispatchError({
              commandId: command.commandId,
              commandType: command.type,
              cause: "A queued user message can only be sent now while the thread is stopped.",
            });
          }
          if (command.type === "queued-run.start")
            yield* refuseEditedSince(command, selectedMessage);
        }
        // Send now vouches for one message. Others that a restart holds each wait for their own.
        const released = releaseHolds(
          queued.filter(
            (run) =>
              selectedRun === undefined || run === selectedRun || run.heldByRestart === undefined,
          ),
          selectedRun?.id,
        );
        const nextRun = selectedRun ?? queuedRunsInDeliveryOrder({ runs: released, messages })[0];
        const nextInstanceId =
          nextRun === undefined
            ? projection.thread.providerInstanceId
            : queuedRunModelSelection(projection, nextRun).instanceId;
        // A manual start only honors a usage limit on the latest executed run.
        const latest = latestExecutedRun(runs);
        if (latest?.status === "failed" && latest.providerInstanceId === nextInstanceId) {
          const failure = yield* loadProjectionForCommand(
            command,
            ["turnItems", "providerSessions"],
            {
              turnItemTypes: ["error"],
              turnItemStatuses: ["failed"],
              turnItemRunId: latest.id,
            },
          );
          if (usageLimitHoldsQueue({ ...failure, runs }, nextInstanceId)) {
            return yield* new OrchestratorDispatchError({
              commandId: command.commandId,
              commandType: command.type,
              cause: "Continue the limited thread before resuming its queue.",
            });
          }
        }
        // A later run can finish while an older worktree setup still blocks the queue.
        if (
          thread.worktreePath === null &&
          worktreeSetupPending(
            yield* loadProjectionForCommand(command, ["runs"], {
              runStatuses: ["failed", "interrupted"],
            }),
          )
        ) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "Retry worktree setup or choose a workspace before resuming the queue.",
          });
        }
        const now = yield* DateTime.now;
        for (const run of released) {
          yield* emit(
            events,
            command,
          )({
            type: "run.updated",
            threadId: command.threadId,
            runId: run.id,
            providerInstanceId: run.providerInstanceId,
            occurredAt: now,
            payload: run,
          });
        }
        if (released.length === 0) {
          yield* emit(
            events,
            command,
          )({
            type: "thread.metadata-updated",
            threadId: command.threadId,
            occurredAt: now,
            payload: projection.thread,
          });
        }
        break;
      }
      case "queued-run.reorder":
        yield* dispatchQueuedRunReorder(command, events);
        break;
      case "queued-run.cancel":
        yield* dispatchQueuedRunCancel(command, events);
        break;
      case "queued-run.edit":
        yield* dispatchQueuedRunEdit(command, events, effects);
        break;
      case "checkpoint.rollback":
        yield* dispatchCheckpointRollback(command, events, effects);
        break;
      case "checkpoint.rollback.fail":
        yield* dispatchCheckpointRollbackFail(command, events);
        break;
      case "runtime-request.delivery.fail":
        yield* dispatchRuntimeRequestDeliveryFail(command, events);
        break;
      case "thread.background-work.settle":
        yield* dispatchBackgroundWorkSettle(command, events, effects);
        break;
      case "thread.interrupt.unresponsive":
        yield* dispatchInterruptUnresponsive(command, events);
        break;
      case "thread.fork":
        yield* dispatchThreadFork(command, events);
        break;
      case "thread.merge_back":
        yield* dispatchThreadMergeBack(command, events, effects);
        break;
      case "delegated_task.request":
        yield* dispatchDelegatedTaskRequest(command, events, effects);
        break;
      case "delegated_task.remote.request":
        yield* dispatchRemoteDelegatedTaskRequest(command, events);
        break;
      case "delegated_task.remote.complete":
        updateDelegatedCompletionOnlyRunId = yield* dispatchRemoteDelegatedTaskComplete(
          command,
          events,
        );
        break;
      case "delegated_task.remote.stop":
        yield* dispatchRemoteDelegatedTaskStop(command, events);
        break;
      case "delegated_task.wake-policy":
        updateDelegatedCompletionOnlyRunId = yield* dispatchDelegatedTaskWakePolicy(
          command,
          events,
        );
        break;
      case "delegated_task.completion-delivery.acknowledge":
      case "delegated_task.completion-delivery.dispose":
        updateDelegatedCompletionOnlyRunId =
          yield* dispatchDelegatedTaskCompletionDeliveryResolution(command, events);
        break;
      case "thread.created.record":
        yield* dispatchCreatedThreadRecord(command, events);
        break;
      case "secret_request.record":
        yield* dispatchSecretRequestRecord(command, events);
        break;
      case "link_request.record":
        yield* dispatchLinkRequestRecord(command, events, effects);
        break;
      case "message.summary.set":
        yield* dispatchMessageSummarySet(command, events);
        break;
      case "comment.create":
      case "comment.reply":
      case "comment.resolve":
      case "comment.reopen":
      case "comment.check.retry":
      case "comment.pop-out":
      case "comment.entry.write":
      case "comment.check.update":
      case "comment.check.start":
      case "comment.check.settle":
      case "comment.verdict.record":
      case "comment.agent-post":
      case "comment-base.rebuild.retry":
      case "comment-base.rebuild.start":
      case "comment-base.rebuild.settle":
      case "comment-base.rebuild.complete":
        yield* dispatchComment(command, events, effects);
        break;
      default:
        return yield* dispatchUnsupported(command);
    }
    // One attempt per message: the outbox ignores a second insert of the same effect id.
    const summaryEffects = (yield* Ref.get(events)).flatMap(
      (event): Array<PendingOrchestrationEffectV2> =>
        event.type === "message.updated" && incomingCardSummarySource(event.payload) !== null
          ? [
              {
                id: `effect:message-summary:${event.threadId}:${event.payload.id}`,
                commandId: command.commandId,
                threadId: event.threadId,
                request: { type: "message-summary.generate", messageId: event.payload.id },
              },
            ]
          : [],
    );
    if (summaryEffects.length > 0)
      yield* Ref.update(effects, (existing) => [...existing, ...summaryEffects]);
    return {
      events: yield* Ref.get(events),
      effects: yield* Ref.get(effects),
      ...(cancelUnsettledEffects === undefined ? {} : { cancelUnsettledEffects }),
      ...(updateDelegatedCompletionOnlyRunId === undefined
        ? {}
        : { updateDelegatedCompletionOnlyRunId }),
    };
  });

  /**
   * The count of moves a command counts from. A message made of several threads' words brings the
   * one it was begun with, and so does a tool that reads. An agent's other commands begin here. The
   * user's own need none.
   */
  const begunAt = Effect.fnUntraced(function* (command: OrchestrationV2ServerCommand) {
    const brought =
      command.type === "message.dispatch" || command.type === "thread.create"
        ? yield* BegunAt
        : undefined;
    if (brought !== undefined) return { at: brought, brought: true };
    const reading = yield* CurrentReading;
    if (reading?.over === false) return { at: reading.begunAt, brought: true };
    if (yield* isKeptToProfile)
      return { at: yield* mapDispatchError(command)(projectionStore.getMoveCount), brought: false };
    return { at: undefined, brought: false };
  });
  const threadsMoved = (command: OrchestrationV2ServerCommand) =>
    new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: new ThreadsMovedError(),
    });

  const replayCommandReceipt = Effect.fn("orchestrationV2.dispatch.replayReceipt")(function* (
    command: OrchestrationV2ServerCommand,
    receipt: CommandReceiptV2,
  ) {
    const { at } = yield* begunAt(command);
    // A receipt tells what became of the thread, and two kinds of command start work again.
    for (const threadId of reachedThreadIds(command)) yield* refuseBehindWall(threadId);
    const storedEvents =
      receipt.status === "rejected"
        ? []
        : yield* eventSink.readByCommandId({ commandId: command.commandId }).pipe(
            Stream.runCollect,
            Effect.map((events): ReadonlyArray<OrchestrationV2StoredEvent> => Array.from(events)),
            mapDispatchError(command),
          );
    // Nothing was written, so the sender can simply repeat it.
    if (at !== undefined && (yield* mapDispatchError(command)(projectionStore.getMoveCount)) !== at)
      return yield* threadsMoved(command);
    if (receipt.status === "rejected") {
      return yield* new OrchestratorCommandPreviouslyRejectedError({
        commandId: command.commandId,
        commandType: command.type,
        detail: receipt.error ?? "Previously rejected.",
      });
    }
    const dispatchThreadId = commandThreadId(command);
    // Receipts only prove execution for the thread they were recorded against.
    if (receipt.threadId !== dispatchThreadId) {
      return yield* new OrchestratorCommandIdConflictError({
        commandId: command.commandId,
        commandType: command.type,
        receiptThreadId: receipt.threadId,
        commandThreadId: dispatchThreadId,
      });
    }
    if (command.type === "queue.resume" || command.type === "queued-run.start") {
      yield* mapDispatchError(command)(
        startNextQueuedRun(command.threadId, {
          userStarted: true,
          ...(command.type === "queued-run.start" ? { queuedRunId: command.runId } : {}),
        }),
      );
    }
    return {
      sequence: receipt.resultSequence,
      storedEvents,
      replayed: true,
    } satisfies OrchestratorV2DispatchResult;
  });

  /** `relatedIds` are the threads a deletion or a move takes along, read under their locks. */
  const dispatchWithReceiptEffect = Effect.fn("orchestrationV2.dispatch.withReceipt")(function* (
    command: OrchestrationV2ServerCommand,
    relatedIds: ReadonlyArray<ThreadId> = [],
    cancelledTask?: OrchestrationV2Subagent,
    replans = 0,
    approvedSwitch?: ApprovedProviderSwitch,
  ): Effect.fn.Return<OrchestratorV2DispatchResult, OrchestratorV2Error> {
    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.command_id": command.commandId,
      "orchestration_v2.command_type": command.type,
      "orchestration_v2.thread_id": commandThreadId(command),
    });

    const existingReceipt = yield* commandReceipts.getByCommandId(command.commandId).pipe(
      Effect.mapError(
        (cause) =>
          new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause,
          }),
      ),
    );

    if (Option.isSome(existingReceipt)) {
      return yield* replayCommandReceipt(command, existingReceipt.value);
    }

    // Agents reach threads through many tools; this is the one place all of them pass.
    if (
      isGoalLookThread(commandThreadId(command)) &&
      Option.isSome(yield* Effect.serviceOption(McpInvocationContext))
    )
      return yield* new OrchestratorGoalLookClosedError({
        commandId: command.commandId,
        threadId: commandThreadId(command),
      });

    const begun = yield* begunAt(command);
    if (begun.at === undefined && isServerMessage(command)) {
      // The type asks for `wordsOf`, so only a cast gets here. The message is lost, which must show.
      if (yield* mapDispatchError(command)(projectionStore.hasProfiles)) {
        yield* Effect.logError("Refused a message of the server's own that names nobody's words", {
          commandId: command.commandId,
          threadId: commandThreadId(command),
          origin: command.type === "message.dispatch" ? command.origin : undefined,
          from: new Error("dispatched here").stack,
        });
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "The server wrote this message without saying whose words it holds.",
        });
      }
    }
    for (const threadId of reachedThreadIds(command)) yield* refuseBehindWall(threadId);

    // Recheck under the lock; the user may have raised modes since sender preflight.
    const limit = yield* DispatchModeLimit;
    if (limit !== undefined && command.type !== "thread.delegate.settle") {
      // Fork and merge-back sources are unlocked; validate the modes copied by their dispatch.
      const threadId = commandThreadId(command);
      const shell = yield* projectionStore
        .getThreadShell(threadId)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })));
      if (shell !== null) yield* refuseAboveDispatchModeLimit(command, threadId, shell);
    }

    // The run-end release can lag behind a new send; start the queue first so the send waits behind it.
    // A restart continuation resumes the ended run, so it must not be overtaken by the queue.
    // Idle check-ins, advisory sends and sends that must start now refuse a busy thread and must change nothing when they do.
    if (
      command.type === "message.dispatch" &&
      command.restartContinuationOfRunId === undefined &&
      command.manualContinuationOfRunId === undefined &&
      command.usageLimitContinuationOfRunId === undefined &&
      command.idleCheckin !== true &&
      command.advisoryOnly !== true &&
      command.onlyWhenIdle !== true &&
      (command.dispatchMode.type === "start_immediately" ||
        command.dispatchMode.type === "queue_after_active" ||
        command.dispatchMode.type === "defer_start")
    ) {
      yield* mapDispatchError(command)(
        startNextQueuedRun(command.threadId, { latestRunEnded: true }),
      );
    }

    let plan = yield* dispatchOnce(command, relatedIds).pipe(
      Effect.tap((planned) => refuseAboveRuntimeModeCeiling(command, planned.events)),
      Effect.tap((planned) =>
        limit === undefined
          ? Effect.void
          : Effect.forEach(
              planned.events,
              (event) =>
                event.type === "thread.runtime-mode-updated"
                  ? refuseAboveDispatchModeLimit(command, event.threadId, event.payload)
                  : Effect.void,
              { discard: true },
            ),
      ),
      Effect.filterOrFail(
        (planned) =>
          planned.events.length > 0 ||
          (command.type === "comment-base.rebuild.retry" && planned.effects.length > 0) ||
          command.type === "thread.settle-delegates" ||
          command.type === "thread.delegate.settle" ||
          command.type === "thread.auto-settle" ||
          isUnobservedAcknowledgement(command) ||
          command.type === "thread.background-work.settle" ||
          // A stale visit changes no read state.
          command.type === "thread.visit" ||
          // A read can answer a watch again before a push's reopen lands; nothing is left to clear.
          command.type === "thread.pull-request-watch.checks-reopen" ||
          command.type === "thread.interrupt.unresponsive" ||
          command.type === "thread.stop" ||
          command.type === "subagent.stop" ||
          // Selecting the checkout a thread already uses changes nothing.
          command.type === "thread.workspace.select" ||
          // Applying or setting the access level a thread already holds changes nothing.
          command.type === "thread.runtime-mode.set" ||
          command.type === "thread.runtime-mode.apply" ||
          // A repaired mirror may already match.
          command.type === "thread.waiting.sync" ||
          command.type === "thread.record-drafts.sync" ||
          command.type === "thread.pending-decisions.sync" ||
          (command.type === "thread.delete" && command.onlyIfUnused === true),
        (_planned) =>
          new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "Command produced no domain events.",
          }),
      ),
      Effect.catch((cause) =>
        Effect.gen(function* () {
          // Refusals depend on what the user can change, such as a mode or a queued message; a
          // recorded rejection would block the retry.
          if (
            cause._tag === "OrchestratorThreadAboveModeLimitError" ||
            cause._tag === "OrchestratorApprovalWaitingError" ||
            cause._tag === "OrchestratorAnswersAlreadySentError" ||
            cause._tag === "OrchestratorRuntimeModeAboveCeilingError" ||
            cause._tag === "OrchestratorIdleCheckinSkippedError" ||
            cause._tag === "OrchestratorAdvisorySkippedError" ||
            cause._tag === "OrchestratorThreadBusyError"
          ) {
            return yield* cause;
          }
          // Resolving a turn's policy refuses the same way, from inside the decision.
          const ceiling = runtimePolicyCeilingCause(cause);
          // An approved switch records nothing until its approval verifies.
          if (approvedSwitch !== undefined && ceiling === undefined) return yield* cause;
          if (ceiling !== undefined) {
            const { threadId, runtimeMode, maxRuntimeMode, organization } = ceiling;
            return yield* new OrchestratorRuntimeModeAboveCeilingError({
              commandId: command.commandId,
              threadId,
              refused: "turn",
              runtimeMode,
              maxRuntimeMode,
              organization,
            });
          }
          const rejectedAt = yield* DateTime.now;
          const receipt = yield* eventSink
            .commitRejectedCommand({
              commandId: command.commandId,
              threadId: commandThreadId(command),
              commandType: command.type,
              rejectedAt,
              error: cause instanceof Error ? cause.message : String(cause),
            })
            .pipe(
              Effect.mapError(
                (receiptCause) =>
                  new OrchestratorDispatchError({
                    commandId: command.commandId,
                    commandType: command.type,
                    cause: receiptCause,
                  }),
              ),
            );
          if (
            command.type === "queued-run.edit" &&
            receipt.status === "rejected" &&
            cause._tag === "OrchestratorDispatchError"
          ) {
            return yield* new OrchestratorCommandRejectedError({
              commandId: cause.commandId,
              commandType: cause.commandType,
              cause: cause.cause,
            });
          }
          return yield* cause;
        }),
      ),
    );

    // The one place every new thread passes, whichever tool, task or parent starts it.
    if (plan.events.some((event) => event.type === "thread.created")) {
      plan = { ...plan, events: yield* markStartedOutside(plan.events) };
    }

    if (approvedSwitch !== undefined) {
      const run = plan.events.find((event) => event.type === "run.created");
      if (run?.type !== "run.created" || run.payload.status === "queued") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: new ApprovedSwitchRefused({ reason: "not_started" }),
        });
      }
      // Under this thread's lock and before any write, so nothing commits on a stale approval.
      const { binding, adoption } = yield* approvedSwitch.verify({
        runId: run.payload.id,
        events: plan.events,
      });
      // Every record the prepared destination took is recorded with the send, each paired with
      // exactly one record of this plan or riding along under its own ID.
      const plannedHandoffs = plan.events.flatMap((event) =>
        event.type === "context-handoff.updated" ? [event.payload] : [],
      );
      // The destination belongs to the run and provider thread it was prepared for, and only
      // records the thread still holds undelivered may ride along.
      const existingHandoffs =
        adoption === undefined
          ? new Map<string, OrchestrationV2ContextHandoff>()
          : new Map(
              (yield* projectionStore
                .getThreadRecords(run.payload.threadId, ["contextHandoffs"])
                .pipe(mapDispatchError(command))).contextHandoffs.map(
                (handoff) => [handoff.id, handoff] as const,
              ),
            );
      const matched =
        adoption === undefined
          ? undefined
          : adoption.preparedRunId !== run.payload.id ||
              adoption.providerThread.id !== run.payload.providerThreadId
            ? ({ type: "refused" } as const)
            : matchAdoptedHandoffs({
                existing: existingHandoffs,
                runId: run.payload.id,
                planned: plannedHandoffs,
                plannedTransferIds: new Set(
                  plan.events.flatMap((event) =>
                    event.type === "context-transfer.created" ? [event.payload.id] : [],
                  ),
                ),
                adopted: adoption.handoffs.filter((handoff) => handoff.delivery !== undefined),
                createdByPreparation: new Set(adoption.createdByPreparation ?? []),
              });
      if (matched?.type === "refused") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: new ApprovedSwitchRefused({ reason: "not_adoptable" }),
        });
      }
      const adoptedFor = (handoff: OrchestrationV2ContextHandoff) =>
        matched?.delivered.get(handoff.id);
      const withAdoptedDelivery = (
        handoff: OrchestrationV2ContextHandoff,
        delivered: OrchestrationV2ContextHandoff,
      ): OrchestrationV2ContextHandoff => ({
        ...handoff,
        summaryText: delivered.summaryText,
        ...(handoff.history === undefined || delivered.history === undefined
          ? {}
          : { history: { ...handoff.history, carry: delivered.history.carry } }),
        ...(delivered.delivery === undefined ? {} : { delivery: delivered.delivery }),
      });
      const ridingEvents = yield* Effect.forEach(
        matched?.riding ?? [],
        Effect.fnUntraced(function* (handoff) {
          return yield* makeEvent(command, {
            type: "context-handoff.updated",
            threadId: run.payload.threadId,
            runId: run.payload.id,
            providerInstanceId: run.payload.providerInstanceId,
            occurredAt: yield* DateTime.now,
            payload: handoff,
          });
        }),
      );
      // The run carries the approval, so every later start of it checks the same thing; an
      // adopted destination and its delivered history are recorded with the send.
      plan = {
        ...plan,
        events: [
          ...plan.events.map((event) => {
            if (
              (event.type === "run.created" || event.type === "run.updated") &&
              event.payload.id === run.payload.id
            ) {
              return { ...event, payload: { ...event.payload, approvedSwitch: binding } };
            }
            if (
              adoption !== undefined &&
              event.type === "provider-thread.updated" &&
              event.payload.id === run.payload.providerThreadId
            ) {
              return {
                ...event,
                payload: {
                  ...event.payload,
                  nativeThreadRef: adoption.providerThread.nativeThreadRef,
                  ...(adoption.providerThread.nativeMetadata === undefined
                    ? {}
                    : { nativeMetadata: adoption.providerThread.nativeMetadata }),
                },
              };
            }
            // The run's handoff row reports the delivery as turn start would have.
            if (
              adoption?.carry !== undefined &&
              event.type === "turn-item.updated" &&
              event.payload.type === "handoff" &&
              event.payload.runId === run.payload.id &&
              event.payload.carry !== undefined
            ) {
              return {
                ...event,
                payload: {
                  ...event.payload,
                  status: "completed" as const,
                  completedAt: event.payload.completedAt ?? event.occurredAt,
                  carry: adoption.carry,
                },
              };
            }
            if (event.type === "context-handoff.updated") {
              const delivered = adoptedFor(event.payload);
              return delivered === undefined
                ? event
                : { ...event, payload: withAdoptedDelivery(event.payload, delivered) };
            }
            return event;
          }),
          ...ridingEvents,
        ],
      };
    }
    if (plan.events.length === 0 && plan.effects.length === 0 && cancelledTask === undefined) {
      // A settle that ended nothing still records its receipt: a replayed Stop
      // effect then finds it instead of settling work that appeared since.
      const { resultSequence, inserted } = yield* Effect.gen(function* () {
        const sequence = yield* eventSink.latestSequence({ threadId: commandThreadId(command) });
        const inserted = yield* commandReceipts.insertIfAbsent({
          commandId: command.commandId,
          threadId: commandThreadId(command),
          commandType: command.type,
          acceptedAt: yield* DateTime.now,
          resultSequence: sequence,
          status: "accepted",
          error: null,
        });
        return { resultSequence: sequence, inserted };
      }).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorDispatchError({
              commandId: command.commandId,
              commandType: command.type,
              cause,
            }),
        ),
      );
      if (!inserted) {
        const receipt = yield* mapDispatchError(command)(
          commandReceipts.getByCommandId(command.commandId),
        );
        if (Option.isNone(receipt)) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "Conflicting receipt is not a thread command receipt.",
          });
        }
        return yield* replayCommandReceipt(command, receipt.value);
      }
      return {
        sequence: resultSequence,
        storedEvents: [],
      } satisfies OrchestratorV2DispatchResult;
    }
    // Turn ends finalize runs without this thread's lock, so a steer or restart planned
    // against a running run must still find it running when it commits.
    const steerMessageIds = new Set(
      plan.effects.flatMap((effect) =>
        effect.request.type === "provider-turn.steer" ? [effect.request.messageId] : [],
      ),
    );
    const steeredRunIds = [
      ...plan.events.flatMap((event) =>
        event.type === "message.updated" &&
        steerMessageIds.has(event.payload.id) &&
        event.payload.runId !== null
          ? [event.payload.runId]
          : [],
      ),
      ...plan.effects.flatMap((effect) =>
        effect.request.type === "provider-turn.restart" ? [effect.request.runId] : [],
      ),
    ];
    const acceptedAt = plan.events.at(-1)?.occurredAt ?? (yield* DateTime.now);
    const committed = yield* eventSink
      .commitCommand({
        commandId: command.commandId,
        threadId: commandThreadId(command),
        commandType: command.type,
        begunAt: begun.at,
        ...(command.type === "thread.create" && command.groupSource !== undefined
          ? {
              groupSource: {
                ...command.groupSource,
                environmentId: yield* environmentIdentity.getEnvironmentId,
              },
            }
          : command.type === "delegated_task.request" && command.goalId !== undefined
            ? {
                groupSource: {
                  goalId: command.goalId,
                  parentThreadId: command.parentThreadId,
                  environmentId: yield* environmentIdentity.getEnvironmentId,
                },
              }
            : command.type === "thread.fork" && command.initiativeId !== undefined
              ? {
                  groupSource: {
                    forkInitiativeId: command.initiativeId,
                    environmentId: yield* environmentIdentity.getEnvironmentId,
                  },
                }
              : {}),
        ...(command.type === "message.dispatch" &&
        command.replyRequested &&
        (command.replyThreadId ?? command.senderThreadId) !== undefined
          ? {
              replyRequest: {
                messageId: command.messageId,
                senderThreadId: (command.replyThreadId ?? command.senderThreadId)!,
                targetThreadId: command.threadId,
              },
            }
          : {}),
        acceptedAt,
        ...(approvedSwitch === undefined
          ? {}
          : { pendingProviderSwitchPlanId: approvedSwitch.planId }),
        events:
          cancelledTask === undefined
            ? plan.events
            : [
                ...plan.events,
                yield* makeSystemEvent({
                  type: "subagent.updated",
                  threadId: cancelledTask.threadId,
                  nodeId: cancelledTask.id,
                  occurredAt: cancelledTask.updatedAt,
                  payload: cancelledTask,
                }).pipe(mapDispatchError(command)),
              ],
        effects: [...plan.effects, ...delegateDeliverySettlementEffects(plan.events)],
        ...(command.type === "comment-base.rebuild.complete"
          ? { commentGuideRevisions: command.guideRevisions }
          : {}),
        ...(plan.cancelUnsettledEffects === undefined
          ? {}
          : { cancelUnsettledEffects: plan.cancelUnsettledEffects }),
        ...(plan.updateDelegatedCompletionOnlyRunId === undefined
          ? {}
          : { updateDelegatedCompletionOnlyRunId: plan.updateDelegatedCompletionOnlyRunId }),
        ...(steeredRunIds.length === 0 ? {} : { requireRunsRunning: steeredRunIds }),
        // Recovery at shutdown ends a preparation without this thread's lock.
        ...(command.type === "prepared-run.progress" ||
        command.type === "prepared-run.release" ||
        command.type === "prepared-run.fail"
          ? { requireRunsPreparing: [command.runId] }
          : {}),
      })
      .pipe(
        Effect.catchTags({
          EventSinkRunNotRunningError: (cause) =>
            replans < 2 ? Effect.succeed(null) : Effect.fail(cause),
          // Whoever brought the count has to write the text again, which cannot be done here.
          ThreadsMovedError: (cause) =>
            replans < 2 && !begun.brought ? Effect.succeed(null) : Effect.fail(cause),
        }),
        Effect.mapError((cause) =>
          cause._tag === "EventSinkThreadIdConflictError" ||
          cause._tag === "EventSinkProjectDeletedError"
            ? new OrchestratorCommandRejectedError({
                commandId: command.commandId,
                commandType: command.type,
                detail: cause.message,
                cause,
              })
            : cause._tag === "GroupError"
              ? new OrchestratorCommandRejectedError({
                  commandId: command.commandId,
                  commandType: command.type,
                  cause,
                })
              : new OrchestratorDispatchError({
                  commandId: command.commandId,
                  commandType: command.type,
                  cause,
                }),
        ),
      );
    if (committed === null) {
      return yield* dispatchWithReceiptEffect(
        command,
        relatedIds,
        cancelledTask,
        replans + 1,
        approvedSwitch,
      );
    }

    if (committed.receipt.status === "rejected") {
      return yield* new OrchestratorCommandPreviouslyRejectedError({
        commandId: command.commandId,
        commandType: command.type,
        detail: committed.receipt.error ?? "Previously rejected.",
      });
    }
    // A concurrent command with this id for another thread can commit first,
    // under that thread's lock; its receipt is not this command's result.
    if (committed.receipt.threadId !== commandThreadId(command)) {
      return yield* new OrchestratorCommandIdConflictError({
        commandId: command.commandId,
        commandType: command.type,
        receiptThreadId: committed.receipt.threadId,
        commandThreadId: commandThreadId(command),
      });
    }
    if (
      command.type === "queue.resume" ||
      command.type === "queued-run.start" ||
      ((command.type === "thread.runtime-mode.set" ||
        command.type === "thread.runtime-mode.apply") &&
        runtimeModeCeiling !== undefined)
    ) {
      yield* mapDispatchError(command)(
        startNextQueuedRun(command.threadId, {
          userStarted:
            command.type !== "thread.runtime-mode.set" &&
            command.type !== "thread.runtime-mode.apply",
          ...(command.type === "queued-run.start" ? { queuedRunId: command.runId } : {}),
        }),
      );
    }
    if (
      (command.type === "message.dispatch" ||
        command.type === "thread.runtime-mode.set" ||
        command.type === "thread.runtime-mode.apply") &&
      committed.storedEvents.some(
        ({ event }) =>
          event.type === "run.updated" &&
          (event.payload.queueHeld === false || event.payload.status === "interrupted"),
      )
    ) {
      yield* mapDispatchError(command)(startNextQueuedRun(command.threadId));
    }
    if (
      command.type === "notification.delivery.accept" ||
      // A steer restart that settled a wake can reserve the next one for its siblings, and a Stop
      // that ended a group's last task can release the results its siblings held.
      ((command.type === "message.dispatch" ||
        command.type === "queued-message.promote-to-steer" ||
        command.type === "subagent.stop" ||
        command.type === "thread.stop" ||
        command.type === "run.interrupt") &&
        committed.storedEvents.some(
          ({ event }) =>
            event.type === "subagent.updated" &&
            event.payload.completionDelivery?.state === "claimed",
        ))
    ) {
      yield* mapDispatchError(command)(offerDelegatedCompletionDeliveries(command.threadId));
    }
    if (
      command.type === "delegated_task.wake-policy" ||
      command.type === "delegated_task.remote.complete" ||
      isUnobservedAcknowledgement(command)
    ) {
      yield* mapDispatchError(command)(offerDelegatedCompletionDeliveries(command.parentThreadId));
    }

    return {
      sequence: committed.receipt.resultSequence,
      storedEvents: committed.storedEvents,
      ...(committed.committed ? {} : { replayed: true as const }),
    } satisfies OrchestratorV2DispatchResult;
  }, withCommandMetrics);

  // Follow-up intake and settlement serialize on the parent before taking the child lock.
  const withSubagentParentLock = <A, E, R>(threadId: ThreadId, dispatch: Effect.Effect<A, E, R>) =>
    appOwnedSubagentParentThreadId(threadId).pipe(
      Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.undefined }),
      Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })),
      Effect.flatMap((parentThreadId) =>
        parentThreadId === undefined ? dispatch : threadDispatch.withLock(parentThreadId, dispatch),
      ),
    );

  const awaitSourceCheckpoint = Effect.fn("Orchestrator.awaitSourceCheckpoint")(
    function* (
      threadId: ThreadId,
      point: Extract<OrchestrationV2ServerCommand, { type: "thread.fork" }>["sourcePoint"],
    ) {
      if (point.type === "checkpoint" || point.type === "assistant_selection") return;
      const { runs } = yield* projectionStore.getThreadRecords(
        threadId,
        ["runs"],
        point.type === "run" ? { runIds: [point.runId] } : undefined,
      );
      const candidates =
        point.type === "rewind" || point.type === "rewind_to_reply"
          ? runs
          : [point.type === "run" ? runs[0] : latestExecutedRun(runs)];
      for (const run of candidates) {
        if (run?.checkpointPending === true) {
          yield* effectOutbox.awaitSettled(`effect:checkpoint.capture:${run.id}`);
        }
      }
    },
    (effect) => Effect.ignore(effect),
  );

  // dispatchWithReceiptEffect owns the dispatch span; this wrapper selects the thread locks.
  const dispatchWithReceipt = Effect.fnUntraced(function* (
    sent: OrchestrationV2ServerCommand,
  ): Effect.fn.Return<OrchestratorV2DispatchResult, OrchestratorV2Error> {
    // The user's stop counts from here, however long it takes to reach each helper.
    const command =
      (sent.type === "thread.stop" ||
        sent.type === "run.interrupt" ||
        sent.type === "thread.background-work.settle") &&
      sent.byUser === true
        ? { ...sent, byUserAt: sent.byUserAt ?? (yield* DateTime.now) }
        : sent;
    // Capture commits under the source thread lock.
    if (command.type === "thread.fork" || command.type === "thread.merge_back") {
      yield* awaitSourceCheckpoint(command.sourceThreadId, command.sourcePoint);
    } else if (command.type === "delegated_task.request" && command.contextSource !== undefined) {
      yield* awaitSourceCheckpoint(command.contextSource.threadId, command.contextSource.point);
    }
    const dispatch = threadDispatch.withLock(
      commandThreadId(command),
      dispatchWithReceiptEffect(command),
    );
    if (command.type === "thread.metadata.update" && command.compactionOverride !== undefined) {
      const {
        type,
        commandId,
        threadId: _threadId,
        compactionOverride: _override,
        ...other
      } = command;
      if (Object.values(other).some((value) => value !== undefined)) {
        return yield* new OrchestratorDispatchError({
          commandId,
          commandType: type,
          cause: "Update compaction separately from other thread settings.",
        });
      }
      // Overwrite confirmation and override writes both take settings before touching thread state.
      return yield* serverSettings
        .withSettingsSnapshot(() => dispatch)
        .pipe(
          Effect.catchTags({
            ServerSettingsError: (cause) =>
              Effect.fail(new OrchestratorDispatchError({ commandId, commandType: type, cause })),
          }),
        );
    }
    if (command.type === "thread.fork" && command.sourceThreadId !== command.targetThreadId) {
      // An existing target already reserves its id. Never lock its source first: the
      // target can be the source's ancestor, and deletion locks parents before children.
      if ((yield* findThread(command.targetThreadId)) !== null) return yield* dispatch;
      return yield* threadDispatch.withDeletionLock(
        Effect.gen(function* () {
          if ((yield* findThread(command.targetThreadId)) !== null) return yield* dispatch;
          return yield* threadDispatch.withLock(command.sourceThreadId, dispatch);
        }),
      );
    }
    // Project deletion reads its threads before committing, so ownership changes share its lock.
    if (command.type === "thread.workspace.select" && command.projectId !== undefined) {
      const { threadId, projectId } = command;
      return yield* threadDispatch.withDeletionLock(
        threadDispatch.withLock(
          threadId,
          Effect.gen(function* () {
            const alongIds = (yield* projectionStore
              .getMoveScope(threadId, projectId)
              .pipe(
                Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })),
              )).map(({ id }) => id);
            return yield* alongIds.reduceRight(
              (locked, id) => threadDispatch.withLock(id, locked),
              dispatchWithReceiptEffect(command, alongIds),
            );
          }),
        ),
      );
    }
    if (command.type === "thread.delete")
      return yield* threadDispatch.withDeletionLock(
        threadDispatch.withLock(
          command.threadId,
          // No forks can add descendants while deletion holds the shared lock.
          Effect.gen(function* () {
            const { threadId } = command;
            const scope = yield* projectionStore
              .getDeletionScope({ threadId })
              .pipe(
                Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })),
              );
            // One that is gone already has nothing left to confirm, as when a command comes twice.
            if (
              command.erase !== undefined &&
              scope.threads.length > 0 &&
              command.erase.confirmed !== scope.confirmed
            )
              return yield* new OrchestratorThreadsChangedError({
                commandId: command.commandId,
                threadId,
              });
            // Parents lock before their children, as everywhere else.
            const sideChatIds = scope.threads
              .flatMap(({ id }) => (id === threadId ? [] : [id]))
              .toReversed();
            return yield* sideChatIds.reduceRight(
              (locked, sideChatId) => threadDispatch.withLock(sideChatId, locked),
              dispatchWithReceiptEffect(command, sideChatIds),
            );
          }),
        ),
      );
    // Taken before the lineage read, so a message whose read yields keeps its
    // place ahead of later messages to the same thread.
    const message =
      command.type === "thread.metadata.update" || command.type === "thread.workspace.select"
        ? workspaceChangeContinuation(command)
        : command;
    if (message?.type === "message.dispatch")
      return yield* messageIntake.withLock(
        message.threadId,
        mayStartSubagentFollowup(message)
          ? withSubagentParentLock(message.threadId, dispatch)
          : dispatch,
      );
    // Answering a message-mode question can also start a follow-up.
    return yield* command.type === "runtime-request.respond" ||
    command.type === "thread.delegate.settle" ||
    command.type === "thread.auto-settle"
      ? withSubagentParentLock(command.threadId, dispatch)
      : dispatch;
  });

  const handleRunUpdate = Effect.fn("Orchestrator.handleRunUpdate")(
    function* (stored: OrchestrationV2StoredEvent) {
      if (stored.event.type !== "run.updated") return;
      const threadId = stored.event.threadId;
      const run = stored.event.payload;
      if (run.mergedIntoRunId !== undefined) return;
      // Take parent and child locks sequentially, never nested: delegation holds the parent
      // while writing child events, so nesting parent inside child would invert the order.
      // The keyed semaphores are neither reentrant nor deadlock-aware.
      if (run.checkpointPending !== true && delegatedTaskTerminalStatus(run.status) !== null) {
        // Before the parent hears of the failure: a pending continuation keeps the task open.
        if (run.status === "failed" && run.restartContinuationOfRunId !== undefined) {
          yield* threadDispatch.withLock(threadId, retryContinuationStart(threadId, run.id)).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Failed to schedule a restart continuation retry", {
                threadId,
                runId: run.id,
                cause,
              }),
            ),
          );
        }
        yield* threadDispatch.withLock(
          threadId,
          finalizeDelegatedCompletionDelivery(threadId, run.id).pipe(
            Effect.andThen(offerDelegatedCompletionDelivery(threadId, run.id)),
          ),
        );
        yield* threadDispatch
          .withLock(
            threadId,
            (run.status === "completed"
              ? releaseUnattendedHolds(threadId, run.id)
              : Effect.void
            ).pipe(
              Effect.andThen(
                startNextQueuedRun(threadId, {
                  endedRunId: run.id,
                  ...(run.status === "failed" ? { failedRunId: run.id } : {}),
                }),
              ),
            ),
          )
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Failed to start the next queued V2 run", { threadId, cause }),
            ),
          );
      }
      const parentThreadId = yield* appOwnedSubagentParentThreadId(threadId);
      if (parentThreadId !== undefined) {
        yield* threadDispatch.withLock(
          parentThreadId,
          finalizeAppOwnedSubagent(threadId, { syncRunId: run.id }),
        );
      }
    },
    (effect, stored) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Failed to react to V2 run update", {
            threadId: stored.event.threadId,
            sequence: stored.sequence,
            cause,
          }),
        ),
      ),
  );

  // One thread's reactions run in event order; a reaction waiting on one thread's lock must
  // not hold up another thread's.
  const threadReactions = yield* KeyedLock.makeRunner<ThreadId>();

  const settlesRuns = theServer(
    "a helper's report is written only where helper and lead share a profile",
  );
  // Projections already contain historical terminals; replaying them delays startup queue promotion with database size.
  const terminalEventsAfterSequence = yield* eventSink.latestSequence().pipe(Effect.orDie);
  // Filter run updates before buffering so blocked queue promotion does not retain unrelated tool bodies.
  yield* eventSink
    .stream({ afterSequence: terminalEventsAfterSequence, eventType: "run.updated" })
    .pipe(
      Stream.filter(
        (stored) =>
          stored.event.type === "run.updated" &&
          (!String(stored.commandId).startsWith("command:runtime-reconcile:") ||
            (stored.event.payload.delegatedTaskId !== undefined &&
              stored.event.payload.status === "queued" &&
              stored.event.payload.queueHeld === true)) &&
          (((stored.event.payload.delegatedTaskId !== undefined ||
            stored.event.payload.inputMessageIds !== undefined) &&
            (stored.event.payload.status === "queued" ||
              stored.event.payload.status === "starting")) ||
            stored.event.payload.status === "completed" ||
            stored.event.payload.status === "interrupted" ||
            stored.event.payload.status === "failed" ||
            stored.event.payload.status === "cancelled" ||
            stored.event.payload.status === "rolled_back"),
      ),
      Stream.runForEach((stored) =>
        threadReactions.run(stored.event.threadId, handleRunUpdate(stored)),
      ),
      actingFor(settlesRuns),
      Effect.forkScoped,
    );

  yield* eventSink
    .stream({ afterSequence: terminalEventsAfterSequence, eventType: "provider-turn.updated" })
    .pipe(
      Stream.filter(
        (stored) =>
          stored.event.type === "provider-turn.updated" &&
          stored.event.payload.status === "running",
      ),
      Stream.runForEach(
        Effect.fn("Orchestrator.deliverDeferredSteers")(
          function* (stored) {
            if (stored.event.type !== "provider-turn.updated") return;
            const threadId = stored.event.threadId;
            const turn = stored.event.payload;
            const projection = yield* projectionStore.getThreadRecords(threadId, ["runs"], {
              runStatuses: ["queued", "running"],
            });
            const run = projection.runs.find(
              (candidate) =>
                candidate.activeAttemptId === turn.runAttemptId && candidate.status === "running",
            );
            if (run === undefined) return;
            const pending = projection.runs
              .filter(
                (queued) =>
                  queued.status === "queued" &&
                  queued.steerWhenReadyRunId === run.id &&
                  // The turn it was meant for was cut, so it waits for its own button.
                  !(queued.queueHeld === true && queued.heldByRestart !== undefined),
              )
              .toSorted(
                (left, right) =>
                  (left.queuePosition ?? left.ordinal) - (right.queuePosition ?? right.ordinal),
              );
            for (const queued of pending) {
              yield* dispatchWithReceiptEffect({
                type: "queued-message.promote-to-steer",
                commandId: CommandId.make(
                  `command:deferred-steer:${queued.id}:${run.id}:${turn.runAttemptId}`,
                ),
                threadId,
                queuedRunId: queued.id,
                targetRunId: run.id,
                // The run was marked only after this rule allowed it.
                byUser: true,
              }).pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("Failed to deliver a deferred steer", {
                    threadId,
                    runId: queued.id,
                    cause,
                  }),
                ),
              );
            }
          },
          (effect, stored) => threadDispatch.withLock(stored.event.threadId, effect),
          Effect.catchCause((cause) =>
            Effect.logWarning("Failed to deliver deferred steering", { cause }),
          ),
          (effect, stored) => threadReactions.run(stored.event.threadId, effect),
        ),
      ),
      actingFor(settlesRuns),
      Effect.forkScoped,
    );

  // A child whose run ends while its background tasks or its own subagents still run has no
  // result yet. When that work settles there is no run update to finalize it, so these events
  // do it. A background roster counts once it stops holding after it was seen holding.
  const providerThreadsWithBackgroundWork = new Set<string>();
  const settlesChildWork = (stored: OrchestrationV2StoredEvent) => {
    const { event } = stored;
    if (event.type === "subagent.updated")
      return !isOrchestrationV2WorkActive(event.payload.status);
    if (event.type !== "provider-thread.updated") return false;
    if (backgroundWorkHoldsCompletion(event.payload.pendingBackgroundTasks ?? [])) {
      providerThreadsWithBackgroundWork.add(event.payload.id);
      return false;
    }
    return providerThreadsWithBackgroundWork.delete(event.payload.id);
  };
  // A running job keeps a finished child open, so settling is tried again once the last one is gone.
  // Some providers clear the job before they start the turn it wakes, which settling would cut off.
  const providerThreadsWithJobs = new Set<string>();
  const pendingJobSettles = new Map<ThreadId, EventId>();
  yield* eventSink
    .stream({ afterSequence: terminalEventsAfterSequence, eventType: "provider-thread.updated" })
    .pipe(
      Stream.filter(({ event }) => {
        if (
          event.type !== "provider-thread.updated" ||
          !IdAllocator.isDelegatedTaskThread(event.threadId)
        )
          return false;
        if ((event.payload.pendingBackgroundTasks ?? []).length === 0) {
          if (!providerThreadsWithJobs.delete(event.payload.id)) return false;
          pendingJobSettles.set(event.threadId, event.id);
          return true;
        }
        providerThreadsWithJobs.add(event.payload.id);
        pendingJobSettles.delete(event.threadId);
        return false;
      }),
      Stream.runForEach(({ event }) =>
        Effect.suspend(() => {
          if (pendingJobSettles.get(event.threadId) !== event.id) return Effect.void;
          pendingJobSettles.delete(event.threadId);
          return dispatchWithReceipt({
            type: "thread.delegate.settle",
            commandId: CommandId.make(`command:system:jobs-ended:${event.id}`),
            threadId: event.threadId,
            basis: "delivery",
          }).pipe(Effect.asVoid);
        }).pipe(Effect.delay("30 seconds"), Effect.ignore({ log: true }), Effect.forkScoped),
      ),
      actingFor(settlesRuns),
      Effect.forkScoped,
    );
  yield* Stream.merge(
    eventSink.stream({
      afterSequence: terminalEventsAfterSequence,
      eventType: "provider-thread.updated",
    }),
    eventSink.stream({ afterSequence: terminalEventsAfterSequence, eventType: "subagent.updated" }),
  ).pipe(
    Stream.filter(settlesChildWork),
    Stream.runForEach((stored) =>
      threadReactions.run(
        stored.event.threadId,
        Effect.gen(function* () {
          const childThreadId = stored.event.threadId;
          const parentThreadId = yield* appOwnedSubagentParentThreadId(childThreadId);
          if (parentThreadId === undefined) return;
          yield* threadDispatch.withLock(parentThreadId, finalizeAppOwnedSubagent(childThreadId));
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Failed to finalize a delegated child after its work settled", {
              threadId: stored.event.threadId,
              sequence: stored.sequence,
              cause,
            }),
          ),
        ),
      ),
    ),
    actingFor(settlesRuns),
    Effect.forkScoped,
  );

  const recoverDelegatedTasks = Effect.gen(function* () {
    yield* projectionStore.getRecoveryThreadIds("subagent-results").pipe(
      Effect.tap((threadIds) =>
        Effect.annotateCurrentSpan("recovery.subagentResultThreads", threadIds.length),
      ),
      Effect.flatMap((threadIds) =>
        Effect.forEach(
          threadIds,
          (threadId) =>
            Effect.gen(function* () {
              const thread = yield* projectionStore.getThreadShell(threadId);
              const parentThreadId = thread?.lineage.parentThreadId;
              if (parentThreadId === undefined || parentThreadId === null) return;
              yield* threadDispatch.withLock(parentThreadId, finalizeAppOwnedSubagent(threadId));
            }).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("Failed to recover terminal app-owned subagent", {
                  childThreadId: threadId,
                  cause,
                }),
              ),
            ),
          { concurrency: 8, discard: true },
        ),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("Failed to inspect app-owned subagents during recovery", {
          cause,
        }),
      ),
    );
    yield* projectionStore.getRecoveryThreadIds("delegated-completions").pipe(
      Effect.tap((threadIds) =>
        Effect.annotateCurrentSpan("recovery.delegatedCompletionThreads", threadIds.length),
      ),
      Effect.flatMap((threadIds) =>
        Effect.forEach(
          threadIds,
          (threadId) =>
            threadDispatch
              .withLock(
                threadId,
                Effect.gen(function* () {
                  const projection = yield* projectionStore.getThreadRecords(threadId, ["runs"]);
                  // Only the current delivery's run can settle its cohort; revisiting historical delivery runs repeatedly reloads the thread.
                  const openDeliveryMessageIds = new Set(
                    projection.runs.flatMap((run) =>
                      run.delegatedCompletion?.delivery == null
                        ? []
                        : [run.delegatedCompletion.delivery.messageId],
                    ),
                  );
                  const terminalDeliveryRunIds = projection.runs
                    .filter(
                      (run) =>
                        run.mergedIntoRunId === undefined &&
                        run.checkpointPending !== true &&
                        delegatedTaskTerminalStatus(run.status) !== null &&
                        (run.inputMessageIds ?? [run.userMessageId]).some((id) =>
                          openDeliveryMessageIds.has(id),
                        ),
                    )
                    .map((run) => run.id);
                  for (const runId of terminalDeliveryRunIds) {
                    yield* finalizeDelegatedCompletionDelivery(threadId, runId);
                  }
                  const refreshed =
                    terminalDeliveryRunIds.length === 0
                      ? projection
                      : yield* projectionStore.getThreadRecords(threadId, ["runs"]);
                  for (const run of refreshed.runs) {
                    if (
                      run.delegatedCompletion?.delivery !== null &&
                      run.delegatedCompletion !== undefined
                    ) {
                      yield* offerDelegatedCompletionDelivery(threadId, run.id);
                    }
                  }
                }),
              )
              .pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("Failed to recover delegated completion delivery", {
                    threadId,
                    cause,
                  }),
                ),
              ),
          { concurrency: 8, discard: true },
        ),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("Failed to inspect delegated completion delivery during recovery", {
          cause,
        }),
      ),
    );
  });

  // A follow-up's report can rest on tools of an earlier turn, so the whole thread counts.
  const toolUseNote: OrchestratorV2Shape["toolUseNote"] = (childThreadId, status, report) =>
    status !== "completed" || subagentEndedWithoutResult(status, report)
      ? Effect.succeed("")
      : projectionStore
          .hasToolUse(childThreadId)
          .pipe(Effect.map((used) => (used ? "" : NO_TOOL_USE_NOTE)));

  const delegatedTaskResultPending = Effect.fn("Orchestrator.delegatedTaskResultPending")(
    function* (childThreadId: ThreadId, taskId?: NodeId) {
      const child = yield* projectionStore.getThreadRecords(
        childThreadId,
        ["runs", "messages", "subagents", "providerThreads", "providerTurns", "attempts"],
        { messageRoles: ["user"] },
      );
      const { forkedFrom } = child.thread;
      if (taskId !== undefined && !(forkedFrom?.type === "node" && forkedFrom.nodeId === taskId)) {
        const runs = delegatedTaskRuns(child, taskId);
        const run = delegatedTaskResultRun(runs);
        if (
          run === undefined ||
          run.checkpointPending === true ||
          delegatedTaskTerminalStatus(run.status) === null ||
          delegatedTaskAwaitsWork(runs, child) ||
          (yield* turnHoldsReport(childThreadId, child.runs, run)) ||
          (yield* wakeComesAgain(run))
        )
          return true;
        return yield* childAwaitsRestartContinuation(runs, run);
      }
      const progress = delegatedTaskProgress(child);
      if (progress.state !== "result_available") return true;
      if (progress.resultRun === undefined) return false;
      return (
        (yield* wakeComesAgain(progress.resultRun)) ||
        (yield* childAwaitsRestartContinuation(child.runs, progress.resultRun))
      );
    },
    (effect, childThreadId, _taskId?) =>
      effect.pipe(
        Effect.mapError(
          (cause) => new OrchestratorProjectionError({ threadId: childThreadId, cause }),
        ),
      ),
  );

  const recoverDelegatedTask = Effect.fn("Orchestrator.recoverDelegatedTask")(
    function* (
      threadId: ThreadId,
      options?: {
        readonly sourceRunId?: RunId;
        readonly completedRunId?: RunId;
        readonly wakeOffered?: boolean;
      },
    ) {
      const completedRunId = options?.completedRunId;
      if (completedRunId !== undefined) {
        yield* threadDispatch.withLock(
          threadId,
          Effect.gen(function* () {
            const parentRunIds = new Set(
              (yield* projectionStore.getRunInputMessages(threadId, completedRunId)).flatMap(
                (message) =>
                  message.delegatedCompletion === undefined
                    ? []
                    : [message.delegatedCompletion.parentRunId],
              ),
            );
            if (parentRunIds.size === 0) return;
            // A prior attempt may have committed the next generation before offering its wake.
            for (const parentRunId of parentRunIds) {
              yield* offerDelegatedCompletionDelivery(threadId, parentRunId);
            }
            yield* finalizeDelegatedCompletionDelivery(threadId, completedRunId);
          }),
        );
      }
      const sourceRunId = options?.sourceRunId;
      const parentThreadId = yield* appOwnedSubagentParentThreadId(threadId);
      if (parentThreadId === undefined) return;
      if (options?.wakeOffered === true)
        return yield* threadDispatch.withLock(
          parentThreadId,
          finalizeAppOwnedSubagent(threadId, { wakeOffered: true }),
        );
      if (
        sourceRunId === undefined &&
        !(yield* projectionStore.hasPendingDelegatedCompletion(threadId))
      )
        return;
      // A restart continuation finalizes only its own run; reading every parent run is for a missed offer.
      yield* threadDispatch.withLock(
        parentThreadId,
        sourceRunId === undefined
          ? Effect.gen(function* () {
              // A task's wake lives on the run that requested it; the parent's other wakes are not this child's.
              const { subagents } = yield* projectionStore.getThreadRecords(
                parentThreadId,
                ["subagents"],
                { subagentChildThreadIds: [threadId] },
              );
              const parentRunIds = new Set(
                subagents.flatMap((task) =>
                  task.childThreadId === threadId && task.runId !== null ? [task.runId] : [],
                ),
              );
              for (const parentRunId of parentRunIds) {
                yield* offerDelegatedCompletionDelivery(parentThreadId, parentRunId);
              }
            }).pipe(Effect.andThen(finalizeAppOwnedSubagent(threadId)))
          : finalizeAppOwnedSubagent(threadId, { settledContinuationOf: sourceRunId }),
      );
    },
    (effect, threadId, _options) =>
      effect.pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
  );

  const cancelDelegatedTask: OrchestratorV2Shape["cancelDelegatedTask"] = Effect.fn(
    "Orchestrator.cancelDelegatedTask",
  )(function* (input) {
    const { command } = input;
    return yield* threadDispatch.withLock(
      input.parentThreadId,
      Effect.gen(function* () {
        const { subagents } = yield* projectionStore
          .getThreadRecords(input.parentThreadId, ["subagents"], { subagentIds: [input.taskId] })
          .pipe(mapDispatchError(command));
        const task = subagents.find(
          (candidate) =>
            candidate.id === input.taskId &&
            candidate.origin === "app_owned" &&
            candidate.childThreadId === command.threadId &&
            isOrchestrationV2WorkActive(candidate.status),
        );
        const child = yield* projectionStore
          .getThreadRecords(
            command.threadId,
            ["runs", "messages", "subagents", "providerThreads"],
            { messageRoles: ["user"] },
          )
          .pipe(mapDispatchError(command));
        const followUpRun = delegatedTaskResultRun(delegatedTaskRuns(child, input.taskId));
        const unsettled =
          followUpRun === undefined
            ? child.thread.forkedFrom?.type === "node" &&
              child.thread.forkedFrom.nodeId === input.taskId &&
              progressAfterTurn(child).state !== "result_available"
            : followUpRun.checkpointPending === true ||
              delegatedTaskTerminalStatus(runOutcome(followUpRun)) === null ||
              delegatedTaskAwaitsWork(delegatedTaskRuns(child, input.taskId), child);
        yield* threadDispatch.withLock(
          command.threadId,
          Effect.gen(function* () {
            // Hold intake closed until descendants stop and this thread's Stop commits.
            yield* input.stopDescendants((command) =>
              commandThreadId(command) === input.command.threadId
                ? dispatchWithReceiptEffect(command)
                : dispatchWithReceipt(command),
            );
            const child = yield* projectionStore
              .getThreadRecords(
                command.threadId,
                ["runs", "messages", "subagents", "providerThreads"],
                { messageRoles: ["user"] },
              )
              .pipe(mapDispatchError(command));
            const followUpRun = delegatedTaskResultRun(delegatedTaskRuns(child, input.taskId));
            const monitorRunIds = new Set(
              child.messages
                .filter((message) => message.notification?.source.kind === "monitor")
                .map((message) => message.runId),
            );
            const activeRun = child.runs
              .filter((run) => isLiveRun(run) && !monitorRunIds.has(run.id))
              .toSorted((a, b) => b.ordinal - a.ordinal)[0];
            const cancelledRun = followUpRun ?? activeRun ?? progressAfterTurn(child).resultRun;
            const now = yield* DateTime.now;
            const cancelledTask =
              task !== undefined && unsettled && cancelledRun !== undefined
                ? { ...task, cancelledRunId: cancelledRun.id, updatedAt: now }
                : undefined;
            // The marker, Stop receipt and interrupt outbox commit together under both locks.
            yield* dispatchWithReceiptEffect(command, [], cancelledTask);
          }),
        );
        yield* finalizeAppOwnedSubagent(command.threadId).pipe(mapDispatchError(command));
      }),
    );
  });

  const shellProjectionError = (cause: unknown) =>
    new OrchestratorProjectionError({ threadId: ThreadId.make("thread:shell"), cause });

  return OrchestratorV2.of({
    resumeQueuedRuns,
    recoverDelegatedTasks,
    recoverDelegatedTask,
    cancelDelegatedTask,
    toolUseNote,
    delegatedTaskResultPending,
    restartContinuationPending: Effect.fn("OrchestratorV2.restartContinuationPending")(
      function (run) {
        return awaitsRestartContinuation(run).pipe(Effect.orElseSucceed(() => false));
      },
    ),
    awaitRestartContinuation: Effect.fn("OrchestratorV2.awaitRestartContinuation")(function (run) {
      return effectOutbox.awaitSettled(`effect:restart-continuation:${run.id}`).pipe(Effect.ignore);
    }),
    dispatch: Effect.fnUntraced(
      function* (sent) {
        if (!("wordsOf" in sent)) return yield* dispatchWithReceipt(sent);
        const { wordsOf, ...command } = sent;
        const dispatched = dispatchWithReceipt(command as OrchestrationV2ServerCommand);
        if (wordsOf === undefined) return yield* dispatched;
        const counted = Effect.provideService(dispatched, BegunAt, wordsOf.begunAt);
        return yield* "threadId" in wordsOf || "homeProfileId" in wordsOf
          ? Effect.provideService(counted, ActsFor, wordsOf)
          : counted;
      },
      Effect.tap(() =>
        Effect.map(CurrentReading, (reading) => {
          if (reading !== undefined) reading.wrote = true;
        }),
      ),
    ),
    dispatchApprovedProviderSwitch: Effect.fn("OrchestratorV2.dispatchApprovedProviderSwitch")(
      function* (command, approved) {
        return yield* threadDispatch.withLock(
          command.threadId,
          Effect.gen(function* () {
            // A retry of an accepted send replays its receipt whatever the thread holds now.
            const receipt = yield* mapDispatchError(command)(
              commandReceipts.getByCommandId(command.commandId),
            );
            if (Option.isSome(receipt)) return yield* replayCommandReceipt(command, receipt.value);
            const { runs } = yield* projectionStore
              .getThreadRecords(command.threadId, ["runs"])
              .pipe(mapDispatchError(command));
            // Dispatch would first start this queued run, a write the approval never covered.
            if (runs.some((run) => run.status === "queued" && run.queueHeld !== true)) {
              return yield* new OrchestratorDispatchError({
                commandId: command.commandId,
                commandType: command.type,
                cause: new ApprovedSwitchRefused({ reason: "queued_run" }),
              });
            }
            return yield* dispatchWithReceiptEffect(command, [], undefined, 0, approved);
          }),
        );
      },
    ),
    planProviderSwitch: Effect.fn("OrchestratorV2.planProviderSwitch")(function* (command) {
      // A user's Resume can switch provider like any send; automatic resumes keep their provider.
      if (
        command.dispatchMode.type !== "start_immediately" ||
        command.restartContinuationOfRunId !== undefined ||
        command.usageLimitContinuationOfRunId !== undefined
      )
        return null;
      const planned = yield* threadDispatch.withLock(
        command.threadId,
        Effect.gen(function* () {
          const { runs, contextHandoffs } = yield* projectionStore
            .getThreadRecords(command.threadId, ["runs", "contextHandoffs"])
            .pipe(mapDispatchError(command));
          // A real send first starts a waiting queued run, which leaves this send queued.
          if (runs.some((run) => run.status === "queued" && run.queueHeld !== true)) return null;
          const { events } = yield* dispatchOnce(command, []);
          return { events, contextHandoffs };
        }),
      );
      if (planned === null) return null;
      const run = planned.events.find(
        (event) => event.type === "run.created" && event.payload.status !== "queued",
      );
      if (run?.type !== "run.created") return null;
      // A switch record this send creates, or one an earlier /compact or /goal turn deferred to
      // the same provider thread; turn start's own inputs decide what it actually delivers.
      const handoffs = new Map(planned.contextHandoffs.map((handoff) => [handoff.id, handoff]));
      for (const event of planned.events) {
        if (event.type === "context-handoff.updated") handoffs.set(event.payload.id, event.payload);
      }
      const carriesSwitch = [...handoffs.values()].some(
        (handoff) =>
          handoff.history?.carry !== undefined &&
          handoff.status === "ready" &&
          handoff.toProviderThreadId === run.payload.providerThreadId &&
          (handoff.targetRunId === run.payload.id ||
            handoff.delivery === undefined ||
            handoff.delivery.status === "pending"),
      );
      return carriesSwitch ? { runId: run.payload.id, events: planned.events } : null;
    }),
    autoArmLimitRecovery: Effect.fn("OrchestratorV2.autoArmLimitRecovery")(function (input) {
      return threadDispatch.withLock(
        input.threadId,
        Effect.gen(function* () {
          const thread = yield* projectionStore
            .getThread(input.threadId)
            .pipe(
              Effect.mapError(
                (cause) => new OrchestratorProjectionError({ threadId: input.threadId, cause }),
              ),
            );
          // Stop or an explicit recovery choice can commit after the sweep reads its candidate.
          if (
            thread.limitRecovery?.runId === input.limitRecovery.runId &&
            thread.limitRecovery.resetAt === input.limitRecovery.resetAt
          )
            return;
          const command = { type: "thread.metadata.update", ...input } as const;
          // A Stop that reached the run before its limit failure landed had nothing to disarm.
          const stopped = yield* stopReachedRun(command, input.threadId, input.limitRecovery.runId);
          yield* dispatchWithReceiptEffect(
            stopped
              ? {
                  ...command,
                  limitRecovery: { ...input.limitRecovery, autoResume: false, snooze: false },
                }
              : command,
          );
        }),
      );
    }),
    searchThreadStream: (input) =>
      projectionStore
        .searchThreadStream(input)
        .pipe(
          Stream.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: input.threadId, cause }),
          ),
        ),
    searchThread: Effect.fn("OrchestratorV2.searchThread")(function (input) {
      return projectionStore
        .searchThread(input)
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: input.threadId, cause }),
          ),
        );
    }),
    getThreadHistoryPage: Effect.fn("OrchestratorV2.getThreadHistoryPage")(
      function (threadId, cursor, throughEntryId, conversationOnly, workMode, wide) {
        return projectionStore
          .getThreadHistoryPage(threadId, cursor, throughEntryId, conversationOnly, workMode, wide)
          .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })));
      },
    ),
    getTimelinePage: Effect.fn("OrchestratorV2.getTimelinePage")(function (threadId, options) {
      return projectionStore
        .getTimelinePage(threadId, options)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })));
    }),
    getMessageCount: Effect.fn("OrchestratorV2.getMessageCount")(function (threadId) {
      return projectionStore
        .getMessageCount(threadId)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })));
    }),
    getCurrentUserMessageId: Effect.fn("OrchestratorV2.getCurrentUserMessageId")(
      function (threadId, options) {
        return projectionStore
          .getCurrentUserMessageId(threadId, options)
          .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })));
      },
    ),
    getCurrentCorrectionPrompt: Effect.fn("OrchestratorV2.getCurrentCorrectionPrompt")(
      function (threadId) {
        return projectionStore
          .getCurrentCorrectionPrompt(threadId)
          .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })));
      },
    ),
    countUserPromptsAfter: Effect.fn("OrchestratorV2.countUserPromptsAfter")(
      function (threadId, after) {
        return projectionStore
          .countUserPromptsAfter(threadId, after)
          .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })));
      },
    ),
    getMessagesById: Effect.fn("OrchestratorV2.getMessagesById")(function (threadId, messageIds) {
      return projectionStore
        .getMessagesById(threadId, messageIds)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })));
    }),
    getTranscriptByteFloor: Effect.fn("OrchestratorV2.getTranscriptByteFloor")(
      function (threadId, limit) {
        return projectionStore
          .getTranscriptByteFloor(threadId, limit)
          .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })));
      },
    ),
    getTurnItem: Effect.fn("OrchestratorV2.getTurnItem")(function (input) {
      return projectionStore
        .getTurnItem(input)
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: input.threadId, cause }),
          ),
        );
    }),
    getRunOutlines: Effect.fn("OrchestratorV2.getRunOutlines")(function (threadId) {
      return projectionStore
        .getRunOutlines(threadId)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })));
    }),
    getThreadRecords: Effect.fn("OrchestratorV2.getThreadRecords")(
      function (threadId, fields, filter) {
        return projectionStore
          .getThreadRecords(threadId, fields, filter)
          .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })));
      },
    ),
    listAppOwnedChildThreadIds: Effect.fn("OrchestratorV2.listAppOwnedChildThreadIds")(
      function (threadId) {
        return projectionStore
          .listAppOwnedChildThreadIds(threadId)
          .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })));
      },
    ),
    getThreadProjection: Effect.fn("OrchestratorV2.getThreadProjection")(function (threadId) {
      return projectionStore
        .getThreadProjection(threadId)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })));
    }),
    getCheckpointContext: Effect.fn("OrchestratorV2.getCheckpointContext")(function (threadId) {
      return projectionStore
        .getCheckpointContext(threadId)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })));
    }),
    getThreadSnapshot: Effect.fn("OrchestratorV2.getThreadSnapshot")(function (threadId) {
      return projectionStore
        .getThreadSnapshot(threadId)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })));
    }),
    getThreadSnapshotWindow: Effect.fn("OrchestratorV2.getThreadSnapshotWindow")(
      function (threadId, options) {
        return projectionStore
          .getThreadSnapshotWindow(threadId, options)
          .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })));
      },
    ),
    getPullRequestSnapshot: Effect.fn("OrchestratorV2.getPullRequestSnapshot")(function (options) {
      return projectionStore
        .getPullRequestSnapshot(options)
        .pipe(Effect.mapError(shellProjectionError));
    }),
    getAgentAwarenessSnapshot: Effect.fn("OrchestratorV2.getAgentAwarenessSnapshot")(
      function (threadId) {
        return projectionStore
          .getAgentAwarenessSnapshot(threadId)
          .pipe(Effect.mapError(shellProjectionError));
      },
    ),
    getShellSnapshot: Effect.fn("OrchestratorV2.getShellSnapshot")(function (options) {
      return projectionStore.getShellSnapshot(options).pipe(Effect.mapError(shellProjectionError));
    }),
    listThreadWaiting: Effect.fn("OrchestratorV2.listThreadWaiting")(function () {
      return projectionStore.listThreadWaiting().pipe(Effect.mapError(shellProjectionError));
    }),
    listActiveSubagentThreadIds: Effect.fn("OrchestratorV2.listActiveSubagentThreadIds")(
      function () {
        return projectionStore
          .listActiveSubagentThreadIds()
          .pipe(Effect.mapError(shellProjectionError));
      },
    ),
    countThreads: Effect.fn("OrchestratorV2.countThreads")(function () {
      return projectionStore.countThreads().pipe(Effect.mapError(shellProjectionError));
    }),
    listActiveShellIndex: Effect.fn("OrchestratorV2.listActiveShellIndex")(function () {
      return projectionStore.listActiveShellIndex().pipe(Effect.mapError(shellProjectionError));
    }),
    listActiveThreads: Effect.fn("OrchestratorV2.listActiveThreads")(function (projectId) {
      return projectionStore
        .listActiveThreads(projectId)
        .pipe(Effect.mapError(shellProjectionError));
    }),
    listOlderSettledThreads: Effect.fn("OrchestratorV2.listOlderSettledThreads")(function (query) {
      return projectionStore
        .listOlderSettledThreads(query)
        .pipe(Effect.mapError(shellProjectionError));
    }),
    readShellSnapshot: Effect.fn("OrchestratorV2.readShellSnapshot")(function (options) {
      return projectionStore
        .readShellSnapshot(options)
        .pipe(
          Effect.mapError(shellProjectionError),
          Effect.map(Effect.mapError(shellProjectionError)),
        );
    }),
    getThreadShell: Effect.fn("OrchestratorV2.getThreadShell")(function (threadId) {
      return projectionStore
        .getThreadShell(threadId)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })));
    }),
    canSettleDelegate,
    getThreadLinkMetadata: Effect.fn("OrchestratorV2.getThreadLinkMetadata")(function (threadIds) {
      return projectionStore
        .getThreadLinkMetadata(threadIds)
        .pipe(Effect.mapError(shellProjectionError));
    }),
    getRemovableAttachmentIds: projectionStore.getRemovableAttachmentIds,
    getThreadTitles: Effect.fn("OrchestratorV2.getThreadTitles")(function (threadIds) {
      return projectionStore.getThreadTitles(threadIds).pipe(Effect.mapError(shellProjectionError));
    }),
    listThreadLabels: Effect.suspend(projectionStore.listThreadLabels).pipe(
      Effect.map((labels) =>
        labels
          .toSorted((a, b) => b.threadIds.length - a.threadIds.length)
          .map(({ label }) => label),
      ),
      Effect.mapError(shellProjectionError),
    ),
    getThreadEventSequence: Effect.fn("OrchestratorV2.getThreadEventSequence")(function (threadId) {
      return eventSink
        .latestSequence({ threadId })
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })));
    }),
    streamStoredEvents: eventSink.stream().pipe(
      Stream.mapError(
        (cause) =>
          new OrchestratorDomainEventStreamError({
            cause,
          }),
      ),
    ),
    streamStoredEventsFrom: (input) =>
      eventSink.stream({ ...input, bounded: true }).pipe(
        Stream.mapError(
          (cause) =>
            new OrchestratorDomainEventStreamError({
              cause,
            }),
        ),
      ),
    latestDomainEventSequence: eventSink
      .latestSequence()
      .pipe(Effect.mapError((cause) => new OrchestratorDomainEventStreamError({ cause }))),
    streamDomainEventsFrom: (input) =>
      eventSink.stream(input).pipe(
        Stream.mapError(
          (cause) =>
            new OrchestratorDomainEventStreamError({
              cause,
            }),
        ),
      ),
    // Start at the latest sequence; awareness needs no historical replay.
    streamDomainEvents: Stream.unwrap(
      eventSink
        .latestSequence()
        .pipe(Effect.map((latest) => eventSink.stream({ afterSequence: latest }))),
    ).pipe(
      Stream.map((stored) => stored.event),
      Stream.mapError(
        (cause) =>
          new OrchestratorDomainEventStreamError({
            cause,
          }),
      ),
    ),
  });
});

export const layer: Layer.Layer<
  OrchestratorV2,
  never,
  | ServerEnvironmentIdentity
  | CheckpointServiceV2
  | FileSystem.FileSystem
  | Path.Path
  | CommandPolicyV2
  | CommandReceiptStoreV2
  | ContextHandoffServiceV2
  | EffectOutbox.EffectOutboxV2
  | EventSinkV2
  | IdAllocator.IdAllocatorV2
  | ProjectStore.ProjectStoreV2
  | ProviderAdapterRegistryV2
  | ProviderSessionManagerV2
  | ProviderSwitchServiceV2
  | ProjectionStoreV2
  | RuntimePolicyV2
  | ServerSettings.ServerSettingsService
  | ThreadForkServiceV2
> = Layer.effect(OrchestratorV2, makeOrchestrator()).pipe(
  Layer.provide(Layer.merge(ThreadCommandExecutor.layer, WorktreeSetupTracker.layer)),
);
