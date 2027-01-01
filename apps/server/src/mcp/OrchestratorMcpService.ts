import type {
  EnvironmentId,
  Group,
  GroupCommand,
  GroupCommandResult,
  GroupId,
  OrchestratorMcpGroupListResult,
  OrchestratorMcpGroupListInput,
  OrchestratorMcpGoalPlanInput,
  OrchestratorMcpGoalPlanResult,
  OrchestratorMcpGoalReviewInput,
  OrchestratorMcpGoalReviewResult,
  OrchestratorMcpThreadGroupUpdateInput,
} from "@weave/contracts";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- link ids are derived synchronously.
import * as NodeCrypto from "node:crypto";
import { senderParent } from "../orchestration-v2/senderParent.ts";
import { renderTicketLink, shownTrackerLinks } from "../orchestration-v2/groups/ticketReminder.ts";
import { renderWaitingGoals } from "../orchestration-v2/groups/waitingGoals.ts";
import { GoalPictures, identifyReviewFiles } from "../orchestration-v2/groups/GoalPictures.ts";
import { GoalLanes } from "../orchestration-v2/groups/GoalLanes.ts";
import * as GroupService from "../orchestration-v2/groups/GroupService.ts";
import { assertNotLinked } from "./linkOrigin.ts";
import {
  GoalFinding,
  GroupTrackerLinkId,
  GoalReviewOfferCommand,
  GoalReviewWithdrawCommand,
  MAX_GOAL_PLANNED_PHASES,
  GoalFindingUpdate,
  MAX_GOAL_RESULT_FILES,
  withoutInvisibleCharacters,
  isIndefiniteThreadSnooze,
  GOAL_WAIT_OVER_HINT,
  CommandId,
  GroupError,
  type RunId,
  isProviderAvailable,
  MessageId,
  type ModelSelection,
  NodeId,
  idleCompactionOf,
  ORCHESTRATOR_MCP_RUNNING_TASK_NEXT,
  type OrchestrationV2IdleCompaction,
  TurnItemId,
  type OrchestrationV2Run,
  type OrchestrationV2Subagent,
  type OrchestrationV2ContextTransfer,
  type OrchestrationV2ThreadForkSourcePoint,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ThreadLaunchWorkspaceStrategy,
  type OrchestrationV2TurnItem,
  OrchestratorMcpFailure,
  type OrchestratorMcpCapabilitiesInput,
  type OrchestratorMcpCapabilitiesResult,
  type OrchestratorMcpModelOption,
  type OrchestratorMcpCreateThreadsInput,
  type OrchestratorMcpCreateThreadsResult,
  type OrchestratorMcpCreatedThread,
  type OrchestratorMcpDelegateTaskInput,
  type OrchestratorMcpTaskContextSource,
  type OrchestratorMcpDelegateTaskResult,
  type OrchestratorMcpTaskProgressResult,
  type OrchestratorMcpDeleteScheduledTaskInput,
  type OrchestratorMcpRequestSecretInput,
  type OrchestratorMcpRequestSecretResult,
  type OrchestratorMcpDeleteScheduledTaskResult,
  type OrchestratorMcpListScheduledTasksResult,
  type OrchestratorMcpScheduledTask,
  type OrchestratorMcpScheduleLimits,
  type OrchestratorMcpScheduleTarget,
  type OrchestratorMcpScheduleReview,
  type OrchestratorMcpScheduleTaskInput,
  type OrchestratorMcpScheduleTaskResult,
  type OrchestratorMcpCancelWakeInput,
  type OrchestratorMcpCancelWakeResult,
  type OrchestratorMcpSetWakeInput,
  type OrchestratorMcpSetWakeResult,
  type OrchestratorMcpWake,
  type OrchestratorMcpTarget,
  type OrchestratorMcpTaskCancelInput,
  type OrchestratorMcpTaskCancelResult,
  type OrchestratorMcpUpdateScheduledTaskInput,
  type OrchestratorMcpListScheduledTasksInput,
  type ProjectId,
  type OrchestratorMcpThreadDetail,
  type OrchestratorMcpThreadInterruptInput,
  type OrchestratorMcpThreadInterruptResult,
  type OrchestratorMcpThreadListInput,
  type OrchestratorMcpThreadListItem,
  type OrchestratorMcpThreadListResult,
  type OrchestratorMcpThreadReadInput,
  type OrchestratorMcpThreadReadResult,
  type OrchestratorMcpThreadRun,
  type OrchestratorMcpThreadSendInput,
  type OrchestratorMcpThreadSendResult,
  type OrchestratorMcpThreadTimelineItem,
  type OrchestratorMcpThreadWaitInput,
  type OrchestratorMcpThreadWaitResult,
  type ProviderInteractionMode,
  type ProviderOptionDescriptor,
  type ProviderOptionSelection,
  ProviderRequestKind,
  type RuntimeMode,
  MIN_SCHEDULED_TASK_INTERVAL_MS,
  type ScheduledTask,
  type ScheduledTaskReviewAgent,
  DEFAULT_REVIEW_TARGETS,
  type ScheduledTaskGrant,
  MAX_GRANT_SUBAGENTS,
  type ScheduledTaskUpsertInput,
  scriptAutomationOf,
  scheduledTaskThreadMode,
  type ServerProvider,
  type ServerProviderModel,
  ThreadId,
  type ThreadTurnOrigin,
  isDelegatedAppThread,
  isOrchestrationV2WorkActive,
  latestProviderTurnForAttempt,
  resolveProjectProviderInstanceEnabled,
  SECRET_REQUEST_UNSAVED_NOTE,
  isChildThread,
  isProviderNativeSubagentThread,
} from "@weave/contracts";
import { getProviderOptionCurrentValue, withLegacyUltracodeEffort } from "@weave/shared/model";
import { failureLine } from "@weave/shared/unexplainedFailure";
import { withAgentFileNames } from "@weave/shared/composerContextReferences";
import { backgroundWorkHoldsCompletion } from "@weave/shared/orchestrationV2PendingBackgroundWork";
import { latestExecutedRun, runRanAfter } from "@weave/shared/orchestrationV2ThreadError";
import { firstReadyAgentSelection } from "@weave/shared/firstReadyAgent";
import { resolveProjectSettings } from "@weave/shared/projectSettings";
import { truncateAtWord } from "@weave/shared/String";
import { formatThreadLink } from "@weave/shared/threadLinks";
import { threadPullRequestUpdatedAtMs } from "@weave/shared/threadPullRequests";
import { approvalSummary, waitingApprovals } from "@weave/shared/waitingApprovals";
import {
  normalizeThreadPullRequestKey,
  visibleThreadPullRequests,
} from "../sourceControl/threadPullRequests.ts";
import * as Clock from "effect/Clock";
import { registerExternalDocument } from "../threadWorkspace/attachExternalDocument.ts";
import { AttachedDocuments } from "../threadWorkspace/AttachedDocuments.ts";
import { ExternalDocumentRegistry } from "../threadWorkspace/externalDocumentRegistry.ts";
import { RuntimePolicyV2 } from "../orchestration-v2/RuntimePolicy.ts";
import { WorkspaceFileSystem } from "../workspace/WorkspaceFileSystem.ts";
import * as HostProcess from "@weave/shared/HostProcess";
import {
  canReadExternalDocumentPath,
  externalDocumentReadAccess,
} from "../threadWorkspace/externalDocumentSource.ts";
import * as Path from "effect/Path";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { senderLabel } from "@weave/provider-core/server/turnOriginText";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import {
  SUBAGENT_NO_RESULT,
  deliveredResultText,
  subagentEndedWithoutResult,
  subagentReportOnItsWay,
  subagentResultForRun,
  taskResultText,
  delegatedTaskProgress,
} from "@weave/provider-core/server/subagentProjection";
import {
  DispatchModeLimit,
  type DispatchModeRefusal,
} from "../orchestration-v2/DispatchModeLimit.ts";
import type {
  ProjectionRecordField,
  ProjectionRecordFilter,
} from "../orchestration-v2/ProjectionStore.ts";
import {
  delegatedTaskAwaitsWork,
  delegatedTaskResultRun,
  delegatedTaskRuns,
  runOutcome,
} from "../orchestration-v2/RestartBackgroundNote.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { dispatchWasNotAccepted } from "../orchestration-v2/ThreadMessageIntake.ts";
import * as ThreadReplies from "../orchestration-v2/ThreadReplies.ts";
import { placeholderThreadTitle } from "../orchestration-v2/placeholderThreadTitle.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { isSnoozed } from "../orchestration-v2/ThreadSettlementService.ts";
import { userFacingDispatchErrorMessage } from "../orchestration-v2/UserFacingErrors.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as AutomationLimits from "../scheduledTasks/AutomationLimits.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { readWorktreeProvider } from "../git/worktreeProvider.ts";
import * as DevelopmentEnvironmentLifecycle from "../developmentEnvironments/DevelopmentEnvironmentLifecycle.ts";
import * as DevelopmentEnvironments from "../developmentEnvironments/DevelopmentEnvironments.ts";
import * as IdAllocator from "@weave/provider-core/server/IdAllocator";
import {
  clientModeCeiling,
  clientOrigin,
  clientSpeaksFor,
  type McpInvocationScope,
  type McpThreadInvocationScope,
  requireThreadScope,
  threadLinkFor,
} from "./McpInvocationContext.ts";
import * as Metrics from "../observability/Metrics.ts";
import {
  resolveInteractionMode,
  resolveRuntimeMode,
  storedDelegateRole,
  taskPrompt,
  withChildPreamble,
} from "./delegatedTaskModes.ts";
import { matchTaskId, unknownTaskMessage } from "./delegatedTaskId.ts";
import { assertTargetWithinLimits, isLiveCallerShell, threadNotFound } from "./threadAccess.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import { resolveThreadReplyTo } from "./threadReplyTo.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import { unconfirmedThreadNote } from "../peer/unconfirmedRecords.ts";
import { summarizeThreadProgress } from "../peer/threadProgress.ts";
import { threadLabels } from "./ThreadMetadataMcpService.ts";
import * as ThreadMarks from "../threadWorkspace/ThreadMarks.ts";
import {
  questionTargetIsInactive,
  renderRestoredQuestions,
} from "../waitingItems/waitingContext.ts";
import * as ThreadWorkspace from "../threadWorkspace/ThreadWorkspace.ts";
import {
  describeCheckpointDrift,
  formatCheckpointDrift,
} from "../checkpointing/CheckpointDrift.ts";
import {
  OrchestratorApprovalWaitingError,
  STOPPED_TO_SEND_REASON,
  runForSourcePoint,
} from "../orchestration-v2/Orchestrator.ts";
import { CurrentReading } from "../profiles/moves.ts";
import { isForkableSourceRunStatus } from "../orchestration-v2/ThreadForkService.ts";
import { actingFor, theServer } from "../profiles/callerHome.ts";

// Return recoverable handles before common MCP client timeouts expire.
const DEFAULT_WAIT_TIMEOUT_MS = 30_000;
const MAX_WAIT_TIMEOUT_MS = 45_000;
const DEFAULT_SECRET_REQUEST_TIMEOUT_MS = 10 * 60 * 1_000;
const MAX_SECRET_REQUEST_TIMEOUT_MS = 60 * 60 * 1_000;
const TASK_WAKE_EVENTS = [
  { thread: "parent", eventType: "subagent.updated" },
  { thread: "child", eventType: "run.updated" },
  { thread: "child", eventType: "subagent.updated" },
  { thread: "child", eventType: "provider-thread.updated" },
  { thread: "child", eventType: "runtime-request.updated" },
] as const;
const SECRET_REQUEST_POLL_INTERVAL_MS = 500;
const DEFAULT_THREAD_LIST_LIMIT = 10;
const DEFAULT_THREAD_READ_LIMIT = 10;
const DEFAULT_THREAD_RUN_LIMIT = 10;
const DEFAULT_THREAD_ITEM_MAX_CHARS = 500;
const THREAD_PULL_REQUEST_PREVIEW_LIMIT = 5;
// Claude Code saves MCP results over ~25k tokens to a file instead of showing them. Bytes, not
// chars: CJK text runs near one token per char, which a char budget lets through at 30k tokens.
const THREAD_READ_RESULT_MAX_BYTES = 30_000;

interface ResolvedTarget {
  readonly modelSelection: ModelSelection;
  readonly supportedRuntimeModes: ReadonlyArray<RuntimeMode> | undefined;
}

type TerminalTaskStatus = NonNullable<OrchestratorMcpDelegateTaskResult["latestTerminalStatus"]>;

function compactTaskProgress(
  result: OrchestratorMcpDelegateTaskResult,
  title: string,
  reply: { readonly runId: RunId | null; readonly text: string; readonly isFinal: boolean } | null,
  pendingBackgroundWorkCount: number | null,
  progressAvailable: boolean,
  pendingRequestCount: number | null = null,
): OrchestratorMcpTaskProgressResult {
  const lastReply =
    reply ??
    (!progressAvailable && result.summary !== null
      ? { runId: null, text: result.summary, isFinal: isTerminalTaskStatus(result.status) }
      : null);
  return {
    taskId: result.taskId,
    ...(result.originalTaskId === undefined ? {} : { originalTaskId: result.originalTaskId }),
    title: title.slice(0, 120),
    status: result.hasPendingQuestion
      ? "question"
      : result.pendingApproval !== null || result.workState === "waiting_for_children"
        ? "waiting"
        : result.workState === "result_available"
          ? "done"
          : "working",
    outcome: result.status,
    childThreadId: result.childThreadId,
    ...(result.link === undefined ? {} : { link: result.link }),
    pendingApproval: result.pendingApproval,
    pendingBackgroundWorkCount,
    pendingRequestCount,
    lastAssistantReply:
      lastReply === null
        ? null
        : {
            runId: lastReply.runId,
            text: lastReply.text.slice(0, 500),
            truncated: lastReply.text.length > 500,
            isFinal:
              lastReply.isFinal &&
              result.workState === "result_available" &&
              isTerminalTaskStatus(result.status),
          },
    progressAvailable,
  };
}

export interface OrchestratorMcpServiceShape {
  readonly capabilities: (
    scope: McpInvocationScope,
    input?: OrchestratorMcpCapabilitiesInput,
  ) => Effect.Effect<OrchestratorMcpCapabilitiesResult, OrchestratorMcpFailure>;
  readonly delegateTask: (
    scope: McpInvocationScope,
    input: OrchestratorMcpDelegateTaskInput,
  ) => Effect.Effect<OrchestratorMcpDelegateTaskResult, OrchestratorMcpFailure>;
  readonly taskStatus: (
    scope: McpInvocationScope,
    taskId: NodeId,
  ) => Effect.Effect<OrchestratorMcpDelegateTaskResult, OrchestratorMcpFailure>;
  readonly taskProgress: (
    scope: McpInvocationScope,
    taskId: NodeId,
  ) => Effect.Effect<OrchestratorMcpTaskProgressResult, OrchestratorMcpFailure>;
  readonly cancelTask: (
    scope: McpInvocationScope,
    input: OrchestratorMcpTaskCancelInput,
  ) => Effect.Effect<OrchestratorMcpTaskCancelResult, OrchestratorMcpFailure>;
  readonly createThreads: (
    scope: McpInvocationScope,
    input: OrchestratorMcpCreateThreadsInput,
  ) => Effect.Effect<OrchestratorMcpCreateThreadsResult, OrchestratorMcpFailure>;
  readonly scheduleTask: (
    scope: McpInvocationScope,
    input: OrchestratorMcpScheduleTaskInput,
  ) => Effect.Effect<OrchestratorMcpScheduleTaskResult, OrchestratorMcpFailure>;
  readonly listScheduledTasks: (
    scope: McpInvocationScope,
    input: OrchestratorMcpListScheduledTasksInput,
  ) => Effect.Effect<OrchestratorMcpListScheduledTasksResult, OrchestratorMcpFailure>;
  readonly updateScheduledTask: (
    scope: McpInvocationScope,
    input: OrchestratorMcpUpdateScheduledTaskInput,
  ) => Effect.Effect<OrchestratorMcpScheduleTaskResult, OrchestratorMcpFailure>;
  readonly deleteScheduledTask: (
    scope: McpInvocationScope,
    input: OrchestratorMcpDeleteScheduledTaskInput,
  ) => Effect.Effect<OrchestratorMcpDeleteScheduledTaskResult, OrchestratorMcpFailure>;
  /** Wakes the caller's own thread once, at a time or on an event; it is deleted once it fires. */
  readonly setWake: (
    scope: McpInvocationScope,
    input: OrchestratorMcpSetWakeInput,
  ) => Effect.Effect<OrchestratorMcpSetWakeResult, OrchestratorMcpFailure>;
  readonly cancelWake: (
    scope: McpInvocationScope,
    input: OrchestratorMcpCancelWakeInput,
  ) => Effect.Effect<OrchestratorMcpCancelWakeResult, OrchestratorMcpFailure>;
  /** Only status reaches the agent, never this value. */
  readonly requestSecret: (
    scope: McpInvocationScope,
    input: OrchestratorMcpRequestSecretInput,
  ) => Effect.Effect<OrchestratorMcpRequestSecretResult, OrchestratorMcpFailure>;
  readonly listThreads: (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadListInput,
  ) => Effect.Effect<OrchestratorMcpThreadListResult, OrchestratorMcpFailure>;
  readonly listGroups: (
    scope: McpInvocationScope,
    input: OrchestratorMcpGroupListInput,
  ) => Effect.Effect<OrchestratorMcpGroupListResult, OrchestratorMcpFailure>;
  readonly goalPlan: (
    scope: McpInvocationScope,
    input: OrchestratorMcpGoalPlanInput,
  ) => Effect.Effect<OrchestratorMcpGoalPlanResult, OrchestratorMcpFailure>;
  readonly goalReview: (
    scope: McpInvocationScope,
    input: OrchestratorMcpGoalReviewInput,
  ) => Effect.Effect<OrchestratorMcpGoalReviewResult, OrchestratorMcpFailure>;
  readonly updateThreadGroup: (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadGroupUpdateInput,
  ) => Effect.Effect<GroupCommandResult, OrchestratorMcpFailure>;
  readonly readThread: (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadReadInput,
  ) => Effect.Effect<OrchestratorMcpThreadReadResult, OrchestratorMcpFailure>;
  readonly sendToThread: (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadSendInput,
  ) => Effect.Effect<OrchestratorMcpThreadSendResult, OrchestratorMcpFailure>;
  readonly waitForThread: (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadWaitInput,
  ) => Effect.Effect<OrchestratorMcpThreadWaitResult, OrchestratorMcpFailure>;
  readonly interruptThread: (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadInterruptInput,
  ) => Effect.Effect<OrchestratorMcpThreadInterruptResult, OrchestratorMcpFailure>;
}

export class OrchestratorMcpService extends Context.Service<
  OrchestratorMcpService,
  OrchestratorMcpServiceShape
>()("weave/mcp/OrchestratorMcpService") {}

const isGroupError = Schema.is(GroupError);
const isThreadManagementError = Schema.is(ThreadManagementService.ThreadManagementError);
const isApprovalWaitingError = Schema.is(OrchestratorApprovalWaitingError);

function failure(code: OrchestratorMcpFailure["code"], message: string): OrchestratorMcpFailure {
  return new OrchestratorMcpFailure({ code, message });
}

function threadManagementFailure(error: unknown): OrchestratorMcpFailure {
  if (!isThreadManagementError(error)) return failure("orchestration_error", errorMessage(error));
  switch (error._tag) {
    case "ThreadManagementThreadNotFoundError":
      return failure("thread_not_found", error.message);
    case "ThreadManagementRunNotFoundError":
      return failure("run_not_found", error.message);
    case "ThreadManagementThreadArchivedError":
    case "ThreadManagementWorktreeRestoreError":
      return failure("thread_not_sendable", error.message);
    case "ThreadManagementNoSteerableRunError":
      return failure(
        "thread_not_sendable",
        `${error.message} Send with mode: "auto" or "queue" to start a new turn there.`,
      );
    case "ThreadManagementThreadNotInterruptibleError":
      return failure("thread_not_interruptible", error.message);
    case "ThreadManagementProjectionLoadError":
    case "ThreadManagementProjectThreadsListError":
    case "ThreadManagementDurableRunProjectionError":
      return failure("orchestration_error", error.message);
    case "ThreadManagementProviderInstanceDisabledError":
      return failure("invalid_request", error.message);
  }
}

// Without a reason, a Stop reads as the user's (see RunExecutionService.USER_STOP_REASON).
function agentStopReason(reason: string | undefined): string {
  return reason === undefined ? "Stopped by an agent" : `Stopped by an agent: ${reason}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function scheduleLimitsSummary(grant: ScheduledTaskGrant): OrchestratorMcpScheduleLimits {
  return {
    ...grant.budget,
    ...(grant.subagents === undefined
      ? {}
      : {
          maxSubagents: grant.subagents.max,
          subagentModels: grant.subagents.models.map((ref) => `${ref.instanceId}/${ref.model}`),
        }),
    ...(grant.maxRunsPerHour === undefined ? {} : { maxRunsPerHour: grant.maxRunsPerHour }),
  };
}

function wakeSummary(task: ScheduledTask): OrchestratorMcpWake {
  const { schedule } = task;
  return {
    wakeId: task.id,
    title: task.title,
    ...(schedule.type === "once" ? { at: schedule.runAt } : {}),
    ...(schedule.type === "interval" && schedule.wakeWhen !== undefined
      ? { when: schedule.wakeWhen }
      : {}),
  };
}

/** An agent's wake. A user's scheduled message is stored as a wake but is not the agent's. */
function isAgentWake(task: ScheduledTask): boolean {
  return task.wake === true && task.message === undefined;
}

/** A wake that can still fire: one with a run ahead, or one running now. */
function isPendingWake(task: ScheduledTask, threadId: ThreadId): boolean {
  return (
    isAgentWake(task) &&
    task.threadId === threadId &&
    (task.nextRunAt !== null || task.lastRunStatus === "running")
  );
}

/** How a refusal names a wake, so the agent can pick the one it meant. */
function describeWake(task: ScheduledTask): string {
  const { at, when } = wakeSummary(task);
  const trigger = at ?? (when === undefined ? undefined : JSON.stringify(when));
  return `${task.id} "${task.title}"${trigger === undefined ? "" : ` (${trigger})`}`;
}

/** The first line of a prompt, as a title for a task saved without one. */
function titleFromPrompt(prompt: string, fallback: string): string {
  // Never end on a lone high surrogate, which renders as a broken character.
  const derived = (prompt.split("\n")[0]?.trim() ?? "")
    .slice(0, 80)
    .replace(/[\uD800-\uDBFF]$/, "");
  return derived.length > 0 ? derived : fallback;
}

function scheduledTaskSummary(task: ScheduledTask): OrchestratorMcpScheduledTask {
  return {
    scheduledTaskId: task.id,
    title: task.title,
    prompt: task.prompt,
    enabled: task.enabled,
    projectId: task.projectId,
    boundThreadId: task.threadId,
    freshSession: scheduledTaskThreadMode(task) === "fresh_session",
    kind: task.agent?.type === "review" ? "review" : "turn",
    schedule: task.schedule,
    model: {
      providerInstanceId: task.modelSelection.instanceId,
      model: task.modelSelection.model,
    },
    ...(task.grant === undefined ? {} : { limits: scheduleLimitsSummary(task.grant) }),
    nextRunAt: task.nextRunAt,
    lastRunStatus: task.lastRunStatus,
    ...(task.webhook === undefined
      ? {}
      : { webhookSignature: task.webhook.hasSecret ? "set" : "none" }),
    ...(task.blockedByPolicy === undefined ? {} : { blockedByPolicy: task.blockedByPolicy }),
  };
}

/**
 * Large catalogs (OpenCode, Cursor, Pi) can list hundreds of models, so agents
 * get a short list by default and search for the rest. These providers have
 * small official catalogs, so all their current models are listed.
 */
const FULL_CATALOG_DRIVERS: ReadonlySet<string> = new Set(["codex", "claudeAgent", "muse", "grok"]);
const LISTED_MODEL_LIMIT = 8;

/**
 * Lists visible models, keeping pinned models and limiting large catalogs by default.
 * Whole provider words select the provider; partial words filter models when any match.
 */
function listCapabilityModels(input: {
  readonly provider: ServerProvider;
  readonly preferences:
    | {
        readonly hiddenModels: ReadonlyArray<string>;
        readonly modelOrder: ReadonlyArray<string>;
      }
    | undefined;
  readonly isPinned: (model: ServerProviderModel) => boolean;
  readonly searchTerms: ReadonlyArray<string>;
}) {
  const rank = new Map(input.preferences?.modelOrder.map((slug, index) => [slug, index]));
  const visible = input.provider.models
    .filter((model) => model.isCustom || !input.preferences?.hiddenModels.includes(model.slug))
    .toSorted((a, b) => (rank.get(a.slug) ?? rank.size) - (rank.get(b.slug) ?? rank.size));
  const { instanceId, driver, displayName } = input.provider;
  const providerText = `${instanceId} ${driver} ${displayName ?? ""}`.toLowerCase();
  // Whole ids like "codex-work" and their parts both name the provider.
  const providerWords = new Set([
    ...providerText.split(/\s+/),
    ...providerText.split(/[^\p{L}\p{N}]+/u),
  ]);
  const modelText = (model: ServerProviderModel) =>
    `${model.slug} ${model.name} ${model.subProvider ?? ""}`.toLowerCase();
  // Part of a provider word ("agent" in "claudeAgent") names the provider unless a model matches it.
  const modelTerms = input.searchTerms.filter(
    (term) =>
      !providerWords.has(term) &&
      (!providerText.includes(term) || visible.some((model) => modelText(model).includes(term))),
  );
  if (modelTerms.length > 0) {
    const matches = visible.filter((model) => {
      const text = modelText(model);
      return modelTerms.every((term) => text.includes(term));
    });
    const listed = matches.slice(0, LISTED_MODEL_LIMIT);
    return { listed, omitted: matches.length - listed.length };
  }
  const current = visible.filter((model) => !model.isLegacy);
  const shown = new Set(
    FULL_CATALOG_DRIVERS.has(input.provider.driver)
      ? current
      : current.slice(0, LISTED_MODEL_LIMIT),
  );
  const listed = visible.filter((model) => input.isPinned(model) || shown.has(model));
  return { listed, omitted: visible.length - listed.length };
}

/** Names advertised slugs to retry with: same last `/` segment first, else a short list. */
function advertisedModelsHint(models: ReadonlyArray<ServerProviderModel>, requested: string) {
  const lastSegment = (slug: string) => slug.slice(slug.lastIndexOf("/") + 1).toLowerCase();
  const wanted = lastSegment(requested);
  const close = models.filter((model) => lastSegment(model.slug) === wanted);
  if (close.length > 0) {
    return `Did you mean ${close
      .slice(0, LISTED_MODEL_LIMIT)
      .map((model) => model.slug)
      .join(", ")}?`;
  }
  const listed = models
    .toSorted((a, b) => Number(a.isLegacy ?? false) - Number(b.isLegacy ?? false))
    .slice(0, LISTED_MODEL_LIMIT);
  const omitted = models.length - listed.length;
  return `Advertised models: ${listed.map((model) => model.slug).join(", ")}${
    omitted > 0 ? ` and ${omitted} more; orchestrator_capabilities with search finds them` : ""
  }.`;
}

/** Option ids and allowed values are all a delegating agent needs; labels are UI copy. */
function capabilityModelOption(descriptor: ProviderOptionDescriptor): OrchestratorMcpModelOption {
  const defaultValue = getProviderOptionCurrentValue(descriptor);
  return {
    id: descriptor.id,
    values:
      descriptor.type === "boolean" ? [false, true] : descriptor.options.map((choice) => choice.id),
    ...(defaultValue === undefined ? {} : { default: defaultValue }),
  };
}

const advertisedModel = (provider: ServerProvider, model: string) =>
  provider.models.find((candidate) => candidate.slug === model) ??
  provider.models.find((candidate) =>
    candidate.aliases?.some((alias) => alias.toLowerCase() === model.toLowerCase()),
  );

const withV = (version: string) => (version.startsWith("v") ? version : `v${version}`);

/** A provider that lists no models accepts any slug. */
export const requireAdvertisedModel = (provider: ServerProvider, model: string) => {
  if (provider.models.length === 0 || advertisedModel(provider, model) !== undefined) {
    return Effect.void;
  }
  const updateRequired = provider.updateRequiredModels?.find(
    (candidate) => candidate.slug === model,
  );
  const detectedVersion = provider.installedVersion ?? provider.version;
  return Effect.fail(
    failure(
      "model_unavailable",
      updateRequired === undefined
        ? `Model ${model} is not advertised by provider ${provider.instanceId}. ${advertisedModelsHint(provider.models, model)}`
        : `Model ${model} needs provider ${provider.instanceId} at ${withV(updateRequired.minVersion)} or newer, but the detected CLI is ${detectedVersion === null ? "an unknown version" : withV(detectedVersion)}. Ask the user to update it or point the provider's binary path at a newer install.`,
    ),
  );
};

function providerConstraints(
  provider: ServerProvider | undefined,
  supportsOrchestrationV2: boolean,
): ReadonlyArray<string> {
  const constraints: Array<string> = [];
  if (!supportsOrchestrationV2) {
    constraints.push("No V2 provider adapter is registered.");
  }
  if (provider === undefined) return constraints;
  if (!isProviderAvailable(provider)) {
    constraints.push(provider.unavailableReason ?? "Provider driver is unavailable.");
  }
  if (!provider.enabled) {
    constraints.push("Provider instance is disabled.");
    // Disabled snapshots contain placeholders for installation, health, and auth.
    return constraints;
  }
  if (!provider.installed) constraints.push("Provider executable is not installed.");
  if (provider.status === "error" || provider.status === "disabled") {
    constraints.push(provider.message ?? `Provider status is ${provider.status}.`);
  }
  if (provider.auth.status === "unauthenticated") {
    constraints.push("Provider is not authenticated.");
  }
  return constraints;
}

/** weave_thread_launch keeps a selection as given, so it can hold options its model does not have. */
function knownOptions(
  options: ReadonlyArray<ProviderOptionSelection> | undefined,
  descriptors: ReadonlyArray<ProviderOptionDescriptor> | undefined,
): ReadonlyArray<ProviderOptionSelection> | undefined {
  if (options === undefined || descriptors === undefined) return options;
  return options.filter((option) => descriptors.some((descriptor) => descriptor.id === option.id));
}

/** Skip checks without descriptors; reject duplicate IDs because consumers disagree on precedence. */
function invalidOptionSelections(
  selections: ReadonlyArray<ProviderOptionSelection>,
  descriptors: ReadonlyArray<ProviderOptionDescriptor> | undefined,
): ReadonlyArray<string> {
  const problems: Array<string> = [];
  const seen = new Set<string>();
  for (const selection of selections) {
    if (seen.has(selection.id)) {
      problems.push(`Option ${selection.id} was specified more than once.`);
      continue;
    }
    seen.add(selection.id);
    if (descriptors === undefined) continue;
    const descriptor = descriptors.find((candidate) => candidate.id === selection.id);
    if (descriptor === undefined) {
      const known = descriptors.map((candidate) => candidate.id).join(", ");
      problems.push(`Unknown option ${selection.id}; supported options: ${known || "none"}.`);
      continue;
    }
    if (descriptor.type === "boolean" && typeof selection.value !== "boolean") {
      problems.push(`Option ${selection.id} expects a boolean value.`);
      continue;
    }
    if (
      descriptor.type === "select" &&
      !descriptor.options.some((choice) => choice.id === selection.value)
    ) {
      const choices = descriptor.options.map((choice) => choice.id).join(", ");
      problems.push(`Option ${selection.id} must be one of: ${choices}.`);
    }
  }
  return problems;
}

function taskStatusForRun(
  run:
    | Pick<OrchestrationV2Run, "status" | "restartCancelledBackgroundWork" | "checkpointPending">
    | undefined,
): OrchestratorMcpDelegateTaskResult["status"] {
  switch (
    run === undefined ? undefined : run.checkpointPending === true ? "waiting" : runOutcome(run)
  ) {
    case "queued":
      return "queued";
    case "starting":
      return "starting";
    case "waiting":
      return "waiting";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
    case "rolled_back":
      return "cancelled";
    case "interrupted":
      return "interrupted";
    case "preparing":
    case "running":
    case undefined:
      return "running";
  }
}

function delegatedTaskRun(
  childProjection: Pick<OrchestrationV2ThreadProjection, "runs" | "contextTransfers">,
  task: OrchestrationV2Subagent,
): OrchestrationV2Run | undefined {
  const taskRun = childProjection.runs.find((run) => run.delegatedTaskId === task.id);
  if (taskRun !== undefined) return taskRun;
  const spawnTransfer = childProjection.contextTransfers.find(
    (transfer) =>
      transfer.type === "subagent_spawn" &&
      transfer.sourceThreadId === task.threadId &&
      transfer.targetThreadId === task.childThreadId,
  );
  if (spawnTransfer === undefined) {
    return childProjection.runs[0];
  }
  return spawnTransfer.targetRunId === null
    ? undefined
    : childProjection.runs.find((run) => run.id === spawnTransfer.targetRunId);
}

function hasPendingChildRuns(
  childProjection: Pick<OrchestrationV2ThreadProjection, "runs">,
  delegatedRun: OrchestrationV2Run | undefined,
): boolean {
  return childProjection.runs.some(
    (run) =>
      (run.checkpointPending === true ||
        !ThreadManagementService.isTerminalRunStatus(run.status)) &&
      !(run.status === "queued" && run.queueHeld === true) &&
      (delegatedRun === undefined || run.ordinal > delegatedRun.ordinal),
  );
}

function isTerminalTaskStatus(
  status: OrchestratorMcpDelegateTaskResult["status"],
): status is TerminalTaskStatus {
  return (
    status === "completed" ||
    status === "ended_without_result" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "interrupted"
  );
}

/** The status a caller reads: a task that left no result never reads as completed. */
function reportedTaskStatus<S extends OrchestratorMcpDelegateTaskResult["status"]>(
  status: S,
  result: string | null,
): S | "ended_without_result" {
  return subagentEndedWithoutResult(status, result) ? "ended_without_result" : status;
}

const CONTEXT_DRIFT_MAX_PATHS = 40;

function taskContextStrategy(
  transfer: OrchestrationV2ContextTransfer,
): NonNullable<OrchestratorMcpDelegateTaskResult["context"]>["strategy"] {
  if (transfer.status === "failed") return "failed";
  const strategy = transfer.resolution?.strategy;
  if (strategy === "native_fork") return "native_fork";
  return strategy === undefined ? "pending" : "portable_context";
}

function endsTaskWait(result: OrchestratorMcpDelegateTaskResult): boolean {
  return (
    result.hasPendingQuestion ||
    result.pendingApproval !== null ||
    isTerminalTaskStatus(result.status)
  );
}

const isApprovalRequestKind = Schema.is(ProviderRequestKind);

function pendingTaskApproval(
  child: Pick<OrchestrationV2ThreadProjection, "runs" | "nodes" | "runtimeRequests">,
  taskId: NodeId,
  originalRun: OrchestrationV2Run | undefined,
) {
  const taskRunIds = new Set(
    child.runs
      .filter(
        (run) =>
          !ThreadManagementService.isTerminalRunStatus(run.status) &&
          (run.delegatedTaskId === taskId ||
            // Legacy tasks own only their original run, not later turns in the child thread.
            (run.delegatedTaskId === undefined && run.id === originalRun?.id)),
      )
      .map((run) => run.id),
  );
  let approval: OrchestratorMcpDelegateTaskResult["pendingApproval"] = null;
  let oldestCreatedAt = Infinity;
  for (const request of child.runtimeRequests) {
    if (
      request.status !== "pending" ||
      request.responseCapability.type !== "live" ||
      !isApprovalRequestKind(request.kind)
    ) {
      continue;
    }
    const runId = child.nodes.find((node) => node.id === request.nodeId)?.runId;
    if (runId === undefined || runId === null || !taskRunIds.has(runId)) continue;
    const createdAt = DateTime.toEpochMillis(request.createdAt);
    if (createdAt < oldestCreatedAt) {
      oldestCreatedAt = createdAt;
      approval = { requestId: request.id, kind: request.kind, runId };
    }
  }
  return approval;
}

/** Every task `directAppOwnedChildTasks` can return, so callers load only those. */
function directChildTaskIds(
  target: Pick<OrchestrationV2ThreadProjection, "thread" | "runs">,
  returnedRunIds: ReadonlySet<RunId | null>,
): ReadonlyArray<NodeId> {
  const ids = new Set<NodeId>();
  if (target.thread.forkedFrom?.type === "node") ids.add(target.thread.forkedFrom.nodeId);
  for (const run of target.runs) {
    if (returnedRunIds.has(run.id) && run.delegatedTaskId !== undefined) {
      ids.add(run.delegatedTaskId);
    }
  }
  return [...ids];
}

function directAppOwnedChildTasks(
  parent: Pick<OrchestrationV2ThreadProjection, "thread" | "subagents">,
  target: Pick<OrchestrationV2ThreadProjection, "thread" | "runs">,
  returnedRunIds: ReadonlySet<RunId | null>,
): ReadonlyArray<OrchestrationV2Subagent> {
  if (
    target.thread.lineage.parentThreadId !== parent.thread.id ||
    target.thread.lineage.relationshipToParent !== "subagent"
  ) {
    return [];
  }
  const original = parent.subagents.find(
    (task) =>
      task.origin === "app_owned" &&
      task.threadId === parent.thread.id &&
      task.id ===
        (target.thread.forkedFrom?.type === "node" ? target.thread.forkedFrom.nodeId : undefined) &&
      task.childThreadId === target.thread.id,
  );
  const taskIds = new Set(
    target.runs
      .filter((run) => returnedRunIds.has(run.id))
      .map((run) => run.delegatedTaskId ?? original?.id),
  );
  return parent.subagents.filter(
    (task) =>
      taskIds.has(task.id) &&
      task.origin === "app_owned" &&
      task.childThreadId === target.thread.id,
  );
}

// The child's transfers include the results it sent, so the parent's transfers are never read.
function taskResultTransfer(
  parentThreadId: ThreadId,
  child: Pick<OrchestrationV2ThreadProjection, "runs" | "contextTransfers">,
  task: OrchestrationV2Subagent,
) {
  const originalRun = delegatedTaskRun(child, task);
  const resultRunIds = new Set(
    child.runs
      .filter(
        (run) =>
          run.delegatedTaskId === task.id ||
          (originalRun?.delegatedTaskId === undefined && run.delegatedTaskId === undefined),
      )
      .map((run) => run.id),
  );
  if (originalRun !== undefined) resultRunIds.add(originalRun.id);
  return child.contextTransfers.find(
    (transfer) =>
      transfer.type === "subagent_result" &&
      transfer.sourceThreadId === task.childThreadId &&
      transfer.targetThreadId === parentThreadId &&
      ((transfer.sourcePoint.runId !== undefined && resultRunIds.has(transfer.sourcePoint.runId)) ||
        (transfer.sourcePoint.runId === undefined && originalRun?.delegatedTaskId === undefined)),
  );
}

function pageIncludesTerminalTaskResult(input: {
  readonly parentThreadId: ThreadId;
  readonly items: ReadonlyArray<OrchestratorMcpThreadTimelineItem>;
  readonly task: OrchestrationV2Subagent;
  readonly target: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "runs" | "contextTransfers" | "messages" | "turnItems" | "providerTurns"
  >;
}): boolean {
  const transfer = taskResultTransfer(input.parentThreadId, input.target, input.task);
  if (transfer === undefined) return false;
  const resultRun =
    transfer.sourcePoint.runId === undefined
      ? delegatedTaskRun(input.target, input.task)
      : input.target.runs.find((run) => run.id === transfer.sourcePoint.runId);
  if (resultRun === undefined || !isTerminalTaskStatus(taskStatusForRun(resultRun))) return false;

  // The page must show every answer the result holds, not only the latest.
  const runIds = new Set(
    transfer.reportedRunIds?.length ? transfer.reportedRunIds : [resultRun.id],
  );
  const runs = input.target.runs.filter((run) => runIds.has(run.id));
  const shows = (result: ReturnType<typeof subagentResultForRun>) =>
    input.items.some((item) => {
      if (item.sourceThreadId !== input.target.thread.id) return false;
      const matchesResult =
        (result.turnItemId !== null && item.itemId === result.turnItemId) ||
        (result.messageId !== null &&
          item.type === "assistant_message" &&
          item.messageId === result.messageId);
      return matchesResult && item.text !== null && !item.textTruncated;
    });
  return (
    runs.length === runIds.size &&
    runs.every((run) => {
      // A failed run's result is its error, with the text it wrote before.
      const written = subagentResultForRun(input.target, { ...run, status: "completed" });
      return (
        shows(subagentResultForRun(input.target, run)) &&
        (written.messageId === null || shows(written))
      );
    })
  );
}

function latestTerminalResultRun(
  projection: Pick<OrchestrationV2ThreadProjection, "messages" | "runs">,
  delegatedRun: OrchestrationV2Run | undefined,
  awaitingContinuationRun: OrchestrationV2Run | undefined,
): OrchestrationV2Run | undefined {
  const monitorRunIds = new Set(
    projection.messages
      .filter((message) => message.notification?.source.kind === "monitor")
      .map((message) => message.runId),
  );
  // A restart-cut run, and each cut run before it in the chain, has no outcome while a
  // continuation is pending, live, or ran to a result.
  const runsById = new Map(projection.runs.map((run) => [run.id, run]));
  const supersededRunIds = new Set<RunId>();
  const supersede = (runId: RunId | undefined) => {
    let id = runId;
    while (id !== undefined && !supersededRunIds.has(id)) {
      supersededRunIds.add(id);
      id = runsById.get(id)?.restartContinuationOfRunId;
    }
  };
  supersede(awaitingContinuationRun?.id);
  for (const run of projection.runs) {
    if (
      !ThreadManagementService.isTerminalRunStatus(run.status) ||
      (run.status !== "rolled_back" && run.startedAt !== null)
    )
      supersede(run.restartContinuationOfRunId);
  }
  return projection.runs
    .filter(
      (run) =>
        run.checkpointPending !== true &&
        ThreadManagementService.isTerminalRunStatus(run.status) &&
        !monitorRunIds.has(run.id) &&
        !supersededRunIds.has(run.id) &&
        run.status !== "rolled_back" &&
        (run.id === delegatedRun?.id || run.startedAt !== null),
    )
    .reduce<OrchestrationV2Run | undefined>(
      (latest, run) => (latest === undefined || runRanAfter(run, latest) ? run : latest),
      undefined,
    );
}

function canExposeTaskRunResult(run: OrchestrationV2Run | undefined): run is OrchestrationV2Run {
  return (
    run !== undefined && run.status !== "rolled_back" && isTerminalTaskStatus(taskStatusForRun(run))
  );
}

function stablePart(value: string): string {
  return encodeURIComponent(value);
}

function stableCommandId(input: {
  readonly scope: McpInvocationScope;
  readonly requestKey: string;
  readonly operation: string;
  readonly index?: number;
}): CommandId {
  return CommandId.make(
    [
      "command",
      "mcp",
      stablePart(input.scope.requestNamespace),
      stablePart(input.operation),
      stablePart(input.requestKey),
      ...(input.index === undefined ? [] : [String(input.index)]),
    ].join(":"),
  );
}

/** The same request makes the same id, so a repeated call matches its receipt. */
function stableTrackerLinkId(commandId: CommandId): GroupTrackerLinkId {
  const hex = NodeCrypto.createHash("sha256").update(commandId).digest("hex");
  return GroupTrackerLinkId.make(
    `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(12, 15)}-8${hex.slice(15, 18)}-${hex.slice(18, 30)}`,
  );
}

function stableThreadId(input: {
  readonly scope: McpInvocationScope;
  readonly requestKey: string;
  readonly index: number;
}): ThreadId {
  return ThreadId.make(
    [
      "thread",
      "mcp",
      stablePart(input.scope.requestNamespace),
      stablePart(input.requestKey),
      String(input.index),
    ].join(":"),
  );
}

function stableMessageId(input: {
  readonly scope: McpInvocationScope;
  readonly requestKey: string;
  readonly index: number;
}): MessageId {
  return MessageId.make(
    [
      "message",
      "mcp",
      stablePart(input.scope.requestNamespace),
      stablePart(input.requestKey),
      String(input.index),
    ].join(":"),
  );
}

function stableOperationMessageId(input: {
  readonly scope: McpInvocationScope;
  readonly requestKey: string;
  readonly operation: string;
}): MessageId {
  return MessageId.make(
    [
      "message",
      "mcp",
      stablePart(input.scope.requestNamespace),
      stablePart(input.operation),
      stablePart(input.requestKey),
    ].join(":"),
  );
}

function threadTitle(input: {
  readonly parentTitle: string;
  readonly prompt: string | undefined;
  readonly title: string | undefined;
  readonly index: number;
}): string {
  const detail = input.title?.trim() || input.prompt?.trim();
  if (!detail) return placeholderThreadTitle(input.parentTitle, input.index);
  return truncateAtWord(detail, 80);
}

function threadSettlement(
  thread: Pick<OrchestrationV2ThreadShell, "settledOverride" | "settledAt">,
): Pick<OrchestratorMcpThreadListItem, "settled" | "settledAt"> {
  const settled = thread.settledOverride === "settled";
  return {
    settled,
    settledAt: settled && thread.settledAt !== null ? DateTime.formatIso(thread.settledAt) : null,
  };
}

function threadSnooze(
  thread: Parameters<typeof isSnoozed>[0],
  nowMs: number,
): Pick<OrchestratorMcpThreadListItem, "snoozed" | "snoozedUntil" | "snoozedIndefinitely"> {
  const snoozed = isSnoozed(thread, nowMs);
  return {
    snoozed,
    ...(snoozed && isIndefiniteThreadSnooze(thread.snoozedUntil)
      ? { snoozedIndefinitely: true }
      : {}),
    snoozedUntil:
      snoozed && thread.snoozedUntil != null ? DateTime.formatIso(thread.snoozedUntil) : null,
  };
}

// Provider-internal links (parentTaskId, providerInstanceId) stay out of agent results.
function threadBackgroundWork(
  thread: Pick<OrchestrationV2ThreadShell, "blockedOnThreadWait" | "pendingBackgroundTasks">,
): Required<Pick<OrchestratorMcpThreadListItem, "blockedOnThreadWait" | "pendingBackgroundTasks">> {
  return {
    blockedOnThreadWait: thread.blockedOnThreadWait === true,
    pendingBackgroundTasks: (thread.pendingBackgroundTasks ?? []).map((task) => ({
      taskId: task.taskId,
      kind: task.kind,
      ...(task.description === undefined ? {} : { description: task.description }),
      ...(task.awaited === true ? { awaited: true as const } : {}),
      ...(task.kind === "subagent" && task.childThreadId !== undefined
        ? { childThreadId: task.childThreadId }
        : {}),
    })),
  };
}

function threadPullRequests(
  links: OrchestrationV2ThreadShell["pullRequests"],
  includeLinks = true,
): Pick<
  OrchestratorMcpThreadListItem,
  "pullRequests" | "pullRequestCount" | "openPullRequestCount"
> {
  const visible = visibleThreadPullRequests(links ?? []);
  if (!includeLinks) return { pullRequestCount: visible.length };
  const open = visible.filter(
    (link) => link.snapshot?.state !== "merged" && link.snapshot?.state !== "closed",
  );
  return {
    pullRequests: open
      .toSorted(
        (left, right) =>
          Number(right.watch !== undefined) - Number(left.watch !== undefined) ||
          threadPullRequestUpdatedAtMs(right) - threadPullRequestUpdatedAtMs(left),
      )
      .slice(0, THREAD_PULL_REQUEST_PREVIEW_LIMIT)
      .map((link) => ({
        host: normalizeThreadPullRequestKey(link).host,
        repository: link.repository,
        number: link.number,
        url: link.url,
        source: link.source,
        state: link.snapshot?.state ?? null,
        watching: link.watch !== undefined,
        watchStartedAt: link.watch?.startedAt ?? null,
      })),
    pullRequestCount: visible.length,
    openPullRequestCount: open.length,
  };
}

// Awaited background work keeps a thread live after its turn ends, as auto-settle and the sidebar treat it.
function threadStatus(
  activeStatus: OrchestratorMcpThreadListItem["status"] | null | undefined,
  settledStatus: OrchestratorMcpThreadListItem["status"],
  pendingBackgroundTasks: OrchestrationV2ThreadShell["pendingBackgroundTasks"],
) {
  if (activeStatus != null) return activeStatus;
  if (settledStatus === "failed") return settledStatus;
  return backgroundWorkHoldsCompletion(pendingBackgroundTasks ?? []) ? "waiting" : settledStatus;
}

function listedThreadStatus(shell: OrchestrationV2ThreadShell) {
  return threadStatus(shell.activityRunStatus, shell.status, shell.pendingBackgroundTasks);
}

function listItemFromShell(
  scope: McpInvocationScope,
  shell: OrchestrationV2ThreadShell,
  nowMs: number,
): OrchestratorMcpThreadListItem {
  return {
    threadId: shell.id,
    projectId: shell.projectId,
    title: shell.title,
    link: threadLinkFor(scope, shell.id, shell.title),
    createdBy: shell.createdBy,
    creationSource: shell.creationSource,
    status: listedThreadStatus(shell),
    latestRunId: shell.latestRunId,
    providerInstanceId: shell.modelSelection.instanceId,
    model: shell.modelSelection.model,
    runtimeMode: shell.runtimeMode,
    interactionMode: shell.interactionMode,
    linkedPullRequest: shell.linkedPullRequest ?? null,
    ...threadPullRequests(shell.pullRequests),
    ...threadSettlement(shell),
    ...threadSnooze(shell, nowMs),
    pinned: shell.pinnedAt != null,
    ...(shell.tags?.length ? { labels: shell.tags } : {}),
    ...threadBackgroundWork(shell),
    parentThreadId: shell.lineage.parentThreadId,
    relationshipToParent: shell.lineage.relationshipToParent,
    ...(shell.delegatedFrom == null ? {} : { delegatedFrom: shell.delegatedFrom }),
    itemCount: shell.visibleItemCount,
    createdAt: DateTime.formatIso(shell.createdAt),
    updatedAt: DateTime.formatIso(shell.updatedAt),
  };
}

function threadDetail(
  scope: McpInvocationScope,
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "runs" | "runtimeRequests">,
  itemCount: number,
  shell: OrchestrationV2ThreadShell,
  nowMs: number,
  firstPage: boolean,
): OrchestratorMcpThreadDetail {
  const latest = ThreadManagementService.latestRun(projection);
  const active = ThreadManagementService.latestActiveRun(projection);
  const unconfirmed = unconfirmedThreadNote(projection.thread);
  return {
    threadId: projection.thread.id,
    projectId: projection.thread.projectId,
    title: projection.thread.title,
    link: threadLinkFor(scope, projection.thread.id, projection.thread.title),
    createdBy: projection.thread.createdBy,
    creationSource: projection.thread.creationSource,
    status: threadStatus(active?.status, latest?.status ?? "idle", shell.pendingBackgroundTasks),
    latestRunId: latest?.id ?? null,
    activeRunId: active?.id ?? null,
    providerInstanceId: projection.thread.modelSelection.instanceId,
    model: projection.thread.modelSelection.model,
    runtimeMode: projection.thread.runtimeMode,
    interactionMode: projection.thread.interactionMode,
    linkedPullRequest: projection.thread.linkedPullRequest ?? null,
    ...threadPullRequests(projection.thread.pullRequests, firstPage),
    titleRegeneration:
      projection.thread.titleRegeneration === undefined ||
      projection.thread.titleRegeneration === null
        ? null
        : {
            requestId: projection.thread.titleRegeneration.requestId,
            startedAt: DateTime.formatIso(projection.thread.titleRegeneration.startedAt),
          },
    lastTitleRegeneration:
      projection.thread.lastTitleRegeneration == null
        ? null
        : {
            ...projection.thread.lastTitleRegeneration,
            completedAt: DateTime.formatIso(projection.thread.lastTitleRegeneration.completedAt),
          },
    branch: projection.thread.branch,
    worktreePath: projection.thread.worktreePath,
    parentThreadId: projection.thread.lineage.parentThreadId,
    relationshipToParent: projection.thread.lineage.relationshipToParent,
    ...(projection.thread.delegatedFrom == null
      ? {}
      : { delegatedFrom: projection.thread.delegatedFrom }),
    ...(unconfirmed === "" ? {} : { unconfirmed }),
    runCount: projection.runs.length,
    itemCount,
    pendingRequestCount: projection.runtimeRequests.filter(
      (request) => request.status === "pending",
    ).length,
    archived: projection.thread.archivedAt !== null,
    ...threadSettlement(projection.thread),
    ...threadSnooze(shell, nowMs),
    pinned: shell.pinnedAt != null,
    ...(shell.tags?.length ? { labels: threadLabels(shell) } : {}),
    ...threadBackgroundWork(shell),
    createdAt: DateTime.formatIso(projection.thread.createdAt),
    updatedAt: DateTime.formatIso(projection.thread.updatedAt),
  };
}

function runExecutedModel(
  projection: Pick<OrchestrationV2ThreadProjection, "providerTurns">,
  run: Pick<OrchestrationV2Run, "activeAttemptId"> | undefined,
): string | null {
  return run === undefined
    ? null
    : (latestProviderTurnForAttempt(projection.providerTurns, run.activeAttemptId)?.model ?? null);
}

function threadRun(
  projection: Pick<OrchestrationV2ThreadProjection, "providerTurns">,
  run: OrchestrationV2Run,
  includeTaskAnswerOrigin = false,
): OrchestratorMcpThreadRun {
  return {
    runId: run.id,
    ordinal: run.ordinal,
    status: run.status,
    providerInstanceId: run.modelSelection.instanceId,
    model: run.modelSelection.model,
    executedModel: runExecutedModel(projection, run),
    requestedAt: DateTime.formatIso(run.requestedAt),
    startedAt: run.startedAt === null ? null : DateTime.formatIso(run.startedAt),
    completedAt: run.completedAt === null ? null : DateTime.formatIso(run.completedAt),
    ...(!includeTaskAnswerOrigin || run.restartContinuationOfRunId === undefined
      ? {}
      : { restartContinuationOfRunId: run.restartContinuationOfRunId }),
    ...(!includeTaskAnswerOrigin || run.mergedIntoRunId === undefined
      ? {}
      : { mergedIntoRunId: run.mergedIntoRunId }),
  };
}

function jsonText(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function turnItemText(item: OrchestrationV2TurnItem): string | null {
  switch (item.type) {
    case "notification":
      return [item.summary, item.detail].filter((part) => part !== undefined).join("\n");
    case "user_message":
      return withAgentFileNames(item);
    case "assistant_message":
    case "reasoning":
      return item.text;
    case "proposed_plan":
      return item.markdown;
    case "todo_list":
      return [item.explanation, ...item.steps.map((step) => `[${step.status}] ${step.text}`)]
        .filter((line): line is string => line !== undefined)
        .join("\n");
    case "user_input_request":
      return jsonText(item.questions);
    case "file_change":
      return [
        item.fileName,
        item.additions === undefined && item.deletions === undefined
          ? undefined
          : `+${item.additions ?? 0} -${item.deletions ?? 0}`,
        item.diffStr ?? item.newStr,
      ]
        .filter((line): line is string => line !== undefined)
        .join("\n");
    case "command_execution":
      return [`$ ${item.input}`, item.output]
        .filter((line): line is string => line !== undefined)
        .join("\n");
    case "file_search":
      return jsonText({ pattern: item.pattern, results: item.results });
    case "web_search":
      return jsonText({ patterns: item.patterns, results: item.results });
    case "approval_request":
      return [item.prompt ?? item.requestKind, item.reason]
        .filter((line): line is string => line !== undefined)
        .join("\n");
    case "checkpoint":
      return jsonText(item.files);
    case "run_interrupt_request":
    case "run_interrupt_result":
    case "system_notice":
      return item.message;
    case "error":
      return failureLine(item);
    case "compaction":
      return item.summary ?? null;
    case "handoff":
      return item.summary ?? `${item.strategy} handoff to ${item.toProviderInstanceId}`;
    case "fork":
      return `Forked to thread ${item.targetThreadId}.`;
    case "thread_created":
      return `Created thread ${item.targetThreadId} with ${item.targetProviderInstanceId} (${item.targetModel}).`;
    case "secret_request":
      return `Asked the user for ${item.label}: ${item.secretStatus}.`;
    case "link_request":
      return item.linkStatus === "linked"
        ? `Linked ${item.linkedLabel ?? item.url ?? "an environment"} (${item.linkedAccess}).`
        : `Asked the user to link ${item.url ?? "an environment"}: ${item.linkStatus}.`;
    case "subagent":
      return item.result ?? item.progress ?? item.prompt;
    case "dynamic_tool":
      return jsonText({
        toolName: item.toolName,
        input: item.input,
        output: item.output,
      });
  }
}

/** A cut inside a surrogate pair would leave half an emoji on each page. */
function textPageEnd(text: string | null, offset: number, maxChars: number): number {
  const end = offset + maxChars;
  if (text === null || end >= text.length) return end;
  const last = text.charCodeAt(end - 1);
  if (last < 0xd800 || last > 0xdbff) return end;
  return end - 1 > offset ? end - 1 : end + 1;
}

const IDLE_COMPACTION_TITLES: Record<OrchestrationV2IdleCompaction, string> = {
  onReturn:
    "Automatic /compact sent by Weavewing before the user's next message, after the prompt cache expired",
  beforeCacheExpires:
    "Automatic /compact sent by Weavewing while the thread was idle, before the prompt cache expired",
};

function timelineItem(input: {
  readonly row: OrchestrationV2ThreadProjection["visibleTurnItems"][number];
  readonly maxChars: number;
  readonly textOffset?: number;
  readonly messagesByThreadId: ReadonlyMap<ThreadId, OrchestrationV2ThreadProjection["messages"]>;
  readonly taskAnswerRun?: OrchestratorMcpThreadRun;
}): OrchestratorMcpThreadTimelineItem {
  const text = turnItemText(input.row.item);
  const offset = input.textOffset ?? 0;
  const end = textPageEnd(text, offset, input.maxChars);
  const textTruncated = text !== null && text.length > end;
  const messageId =
    input.row.item.type === "user_message" || input.row.item.type === "assistant_message"
      ? input.row.item.messageId
      : null;
  const message =
    messageId === null
      ? undefined
      : input.messagesByThreadId
          .get(input.row.sourceThreadId)
          ?.find((candidate) => candidate.id === messageId);
  const idleCompaction = message === undefined ? undefined : idleCompactionOf(message);
  const sender = message?.role === "user" ? senderLabel(message) : null;
  const continuedRun =
    message?.delegatedCompletion?.parentRunId ?? message?.notification?.startedByRunId;
  const taskAnswerOrigin =
    input.taskAnswerRun === undefined || message?.role !== "user"
      ? undefined
      : message.notification?.source.kind === "monitor"
        ? ("monitor" as const)
        : continuedRun !== undefined
          ? { continuesRunId: continuedRun }
          : message.notification === undefined
            ? message.senderThreadId === input.row.sourceThreadId
              ? ("self" as const)
              : ("external" as const)
            : undefined;
  return {
    position: input.row.position,
    visibility: input.row.visibility,
    sourceThreadId: input.row.sourceThreadId,
    itemId: input.row.sourceItemId,
    ...(input.row.item.type === "subagent" ? { subagentId: input.row.item.subagentId } : {}),
    runId: input.row.item.runId,
    messageId,
    createdBy: message?.createdBy ?? null,
    creationSource: message?.creationSource ?? null,
    ...(message?.senderThreadId === undefined ? {} : { senderThreadId: message.senderThreadId }),
    ...(sender === null ? {} : { sender }),
    ...(taskAnswerOrigin === undefined ? {} : { taskAnswerOrigin }),
    ...(input.taskAnswerRun === undefined ? {} : { taskAnswerRun: input.taskAnswerRun }),
    ...(idleCompaction === undefined ? {} : { idleCompaction }),
    type: input.row.item.type,
    status: input.row.item.status,
    title:
      idleCompaction === undefined
        ? input.row.item.title
        : (input.row.item.title ?? IDLE_COMPACTION_TITLES[idleCompaction]),
    text: text === null ? null : text.slice(offset, end),
    textTruncated,
    nextTextOffset: textTruncated ? end : null,
    updatedAt: DateTime.formatIso(input.row.item.updatedAt),
  };
}

const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

/** The longest prefix length in [low, high] that `fits`, or `low - 1`. */
function longestFitting(low: number, high: number, fits: (length: number) => boolean): number {
  let best = low - 1;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if (fits(mid)) {
      best = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return best;
}

/** The item with its text cut, and an oversized title too, until its JSON fits `maxBytes`. */
function timelineItemWithin(
  input: Parameters<typeof timelineItem>[0],
  maxBytes: number,
): OrchestratorMcpThreadTimelineItem {
  const longestText = (title: string | null) => {
    const withText = (maxChars: number) => ({ ...timelineItem({ ...input, maxChars }), title });
    const chars = longestFitting(2, input.maxChars - 1, (n) => jsonBytes(withText(n)) <= maxBytes);
    return withText(Math.max(chars, 1));
  };
  const item = longestText(input.row.item.title);
  const title = item.title;
  if (title === null || jsonBytes(item) <= maxBytes) return item;
  // Half the budget for the title keeps `textOffset` pages of the text useful.
  const cutTitle = (chars: number) =>
    title.slice(0, chars === 0 ? 0 : textPageEnd(title, 0, chars));
  const titleChars = longestFitting(
    1,
    title.length - 1,
    (n) => jsonBytes({ ...item, title: cutTitle(n) }) <= maxBytes / 2,
  );
  return longestText(cutTitle(Math.max(titleChars, 0)));
}

/**
 * The items, read from the end the caller pages toward, whose result fits
 * THREAD_READ_RESULT_MAX_BYTES; `start` is the first kept index. Never empty for a non-empty page.
 */
function timelineItemsWithinBudget(
  envelope: Omit<OrchestratorMcpThreadReadResult, "items">,
  inputs: ReadonlyArray<Parameters<typeof timelineItem>[0]>,
  newestFirst: boolean,
): { readonly items: Array<OrchestratorMcpThreadTimelineItem>; readonly start: number } {
  // An oversized envelope (say, a huge thread title) must not starve items to one char per read.
  const budget = Math.max(
    THREAD_READ_RESULT_MAX_BYTES - jsonBytes({ ...envelope, items: [] }),
    THREAD_READ_RESULT_MAX_BYTES / 2,
  );
  const items: Array<OrchestratorMcpThreadTimelineItem> = [];
  let bytes = 0;
  for (const input of newestFirst ? inputs.toReversed() : inputs) {
    const item = timelineItem(input);
    bytes += jsonBytes(item) + (items.length === 0 ? 0 : 1);
    if (bytes <= budget) {
      items.push(item);
      continue;
    }
    if (items.length === 0) items.push(timelineItemWithin(input, budget));
    break;
  }
  return newestFirst
    ? { items: items.toReversed(), start: inputs.length - items.length }
    : { items, start: 0 };
}

function summarizeGroup(group: Group): OrchestratorMcpGroupListResult["groups"][number] {
  const { id, name, parentId, homeProject, kind, order, status, statusReason, waitsForGoalId } =
    group;
  return {
    id,
    name,
    parentId,
    homeProject,
    kind,
    order,
    status,
    ...(statusReason === undefined ? {} : { statusReason }),
    ...(waitsForGoalId === undefined ? {} : { waitsForGoalId }),
  };
}

const decodeReviewCommand = Schema.decodeUnknownEffect(
  Schema.Union([GoalReviewOfferCommand, GoalReviewWithdrawCommand]),
);

/** A program chose its own name, so nothing in it may hide or break the line it is shown on. */
const programName = ({ client }: Pick<McpInvocationScope, "client">) => {
  const label = withoutInvisibleCharacters(client?.label ?? "").replaceAll(/\s+/g, " ");
  const name = Array.from(label.trim()).slice(0, 100).join("").trim();
  // U+2800 is a Braille pattern without dots, which Unicode counts as a visible symbol.
  const isVisible = /[^\s\u2800\p{Default_Ignorable_Code_Point}\p{C}\p{M}]/u.test(name);
  return isVisible ? name : "Unnamed program";
};

const decodeFindings = Schema.decodeUnknownEffect(
  Schema.Struct({
    findings: Schema.Array(GoalFinding).check(Schema.isMaxLength(20)),
    fixes: Schema.Array(GoalFindingUpdate).check(Schema.isMaxLength(40)),
  }),
);

/** Tells new findings, which have text, from changes to one the goal has, which name its number. */
const splitFindings = Effect.fnUntraced(function* (
  said: ReadonlyArray<{
    readonly number?: number;
    readonly text?: string;
    readonly state: string;
    readonly reason?: string;
  }>,
) {
  if (said.some(({ number, text }) => (number === undefined) === (text === undefined)))
    return yield* failure(
      "invalid_request",
      "Give each finding either text, for a new one, or the number of one this goal lists, never both. Weavewing numbers new findings.",
    );
  return yield* decodeFindings({
    findings: said.flatMap(({ number, ...finding }) => (number === undefined ? [finding] : [])),
    fixes: said.flatMap(({ number, text: _text, ...update }) =>
      number === undefined ? [] : [{ finding: number, ...update }],
    ),
  }).pipe(
    Effect.mapError(() =>
      failure(
        "invalid_request",
        "Each finding needs a state, and text of at most 280 characters or a number.",
      ),
    ),
  );
});

const make = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const externalDocuments = Option.getOrUndefined(
    yield* Effect.serviceOption(ExternalDocumentRegistry),
  );
  const attachedDocuments = Option.getOrUndefined(yield* Effect.serviceOption(AttachedDocuments));
  const runtimePolicy = Option.getOrUndefined(yield* Effect.serviceOption(RuntimePolicyV2));
  const workspaceFiles = Option.getOrUndefined(yield* Effect.serviceOption(WorkspaceFileSystem));
  const hostPath = Option.getOrUndefined(yield* Effect.serviceOption(Path.Path));
  const goalPictures = Option.getOrUndefined(yield* Effect.serviceOption(GoalPictures));
  const groupService = yield* Effect.serviceOption(GroupService.GroupService);
  /** Files an agent names by absolute path, or by the id of one of its artifacts. */
  const nameFiles = Effect.fn("OrchestratorMcpService.nameFiles")(function* (
    threadId: ThreadId,
    named: ReadonlyArray<string>,
  ) {
    if (named.length > MAX_GOAL_RESULT_FILES || named.some((file) => file.length > 1024))
      return yield* failure(
        "invalid_request",
        `Name at most ${MAX_GOAL_RESULT_FILES} files, each by a path of at most 1024 characters.`,
      );
    const isPath = (file: string) => /^(?:\/|[a-z]:[\\/])/i.test(file);
    const artifacts = named.every(isPath)
      ? []
      : yield* threadWorkspace
          .artifactList({ threadId })
          .pipe(Effect.mapError(threadManagementFailure));
    const unknown = named.find((file) => !isPath(file) && !artifacts.some(({ id }) => id === file));
    if (unknown !== undefined)
      return yield* failure(
        "invalid_request",
        `"${unknown}" is neither an absolute path nor the id of one of this thread's artifacts.`,
      );
    return named.map((file) => {
      const artifact = artifacts.find(({ id }) => id === file);
      return artifact
        ? { name: artifact.title.slice(0, 255), artifactId: artifact.id }
        : { name: file.split(/[\\/]/).at(-1)?.slice(0, 255) || "File", path: file };
    });
  });
  const keepPictures = (threadId: ThreadId, runtimeMode: string): GroupService.GoalFiles["keep"] =>
    goalPictures &&
    ((files) => goalPictures.keep({ threadId, files, mayRead: runtimeMode === "full-access" }));
  const requireGroups = Effect.fromOption(groupService).pipe(
    Effect.mapError(() =>
      failure("orchestration_error", "Arcs, goals and folders are unavailable."),
    ),
  );
  // Optional like the groups themselves.
  const goalLanes = yield* Effect.serviceOption(GoalLanes);
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const providerAdapters = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
  const automationLimits = yield* Effect.serviceOption(AutomationLimits.AutomationLimits);
  /** Runs a check of the caller's automation limits; none apply outside a thread. */
  const checkLimits = (
    callerThreadId: ThreadId | undefined,
    check: (
      limits: AutomationLimits.AutomationLimits["Service"],
      callerThreadId: ThreadId,
    ) => Effect.Effect<void, OrchestratorMcpFailure>,
  ) =>
    Option.isNone(automationLimits) || callerThreadId === undefined
      ? Effect.void
      : check(automationLimits.value, callerThreadId);
  const admitSubagent = (callerThreadId: ThreadId, model: ModelSelection) =>
    checkLimits(callerThreadId, (limits, id) =>
      limits.admitSubagents({ callerThreadId: id, models: [model] }),
    );
  const projects = yield* ProjectService.ProjectService;
  const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
  const gitDriver = yield* GitVcsDriver.GitVcsDriver;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const remoteDelegation = yield* RemoteDelegation.RemoteDelegation;
  const threadWorkspace = yield* ThreadWorkspace.ThreadWorkspace;
  const threadMarks = yield* ThreadMarks.ThreadMarks;
  const environmentLifecycle =
    yield* DevelopmentEnvironmentLifecycle.DevelopmentEnvironmentLifecycle;
  const developmentEnvironments = yield* DevelopmentEnvironments.DevelopmentEnvironments;
  const withParentPreamble = Effect.fn("OrchestratorMcpService.withParentPreamble")(function* (
    parentThreadId: ThreadId,
    task: string,
  ) {
    const workspace = yield* threadWorkspace
      .get({ threadId: parentThreadId })
      .pipe(
        Effect.mapError((error) =>
          failure(
            "orchestration_error",
            `Unable to read this thread's child preamble: ${error.message}`,
          ),
        ),
      );
    return withChildPreamble(workspace.childPreamble, task);
  });

  // Pinned to one finished run before the child exists, so later source turns cannot move it.
  const resolveTaskContext = Effect.fn("OrchestratorMcpService.resolveTaskContext")(function* (
    scope: McpThreadInvocationScope,
    parent: Pick<OrchestrationV2ThreadProjection, "thread">,
    selector: OrchestratorMcpTaskContextSource,
    worktreeBase: string | undefined,
  ) {
    const pinned =
      (selector.runId === undefined ? 0 : 1) + (selector.checkpointId === undefined ? 0 : 1);
    if (
      pinned > 1 ||
      (selector.mark !== undefined && (pinned > 0 || selector.threadId !== undefined))
    ) {
      return yield* failure(
        "invalid_request",
        "Pass at most one of context.runId, context.checkpointId, or context.mark (which already names its thread).",
      );
    }
    let threadId = selector.threadId ?? scope.thread.threadId;
    let point: OrchestrationV2ThreadForkSourcePoint =
      selector.runId !== undefined
        ? { type: "run", runId: selector.runId }
        : selector.checkpointId !== undefined
          ? { type: "checkpoint", checkpointId: selector.checkpointId }
          : { type: "latest_stable" };
    if (selector.mark !== undefined) {
      const annotations = yield* threadMarks
        .get({ threadId: scope.thread.threadId })
        .pipe(
          Effect.mapError((error) =>
            failure("orchestration_error", `Unable to read marks: ${error}`),
          ),
        );
      const marks = annotations.filter(
        (mark) =>
          mark.contextSource !== undefined &&
          (mark.url === selector.mark || mark.name === selector.mark),
      );
      const mark = marks.length === 1 ? marks[0]?.contextSource : undefined;
      if (mark === undefined) {
        return yield* failure(
          "invalid_request",
          marks.length > 1
            ? `Several context marks are named "${selector.mark}". Pass the mark's url.`
            : `No context mark "${selector.mark}" is in this thread's marks.`,
        );
      }
      threadId = mark.threadId;
      point = { type: "run", runId: mark.runId };
    }
    const loadSource = threadManagement
      .getProjectThreadRecords({ projectId: parent.thread.projectId, threadId }, [
        "runs",
        "checkpoints",
      ])
      .pipe(
        Effect.mapError(() =>
          failure(
            "thread_not_found",
            `Context thread ${threadId} is not an available thread in this project.`,
          ),
        ),
      );
    let source = yield* loadSource;
    const pending =
      point.type === "latest_stable"
        ? source.runs.find((run) => run.checkpointPending === true)
        : runForSourcePoint(source, point);
    if (pending?.checkpointPending === true) {
      const waited = yield* threadManagement
        .waitForThread({
          projectId: parent.thread.projectId,
          threadId,
          runId: pending.id,
          timeoutMs: DEFAULT_WAIT_TIMEOUT_MS,
        })
        .pipe(
          Effect.mapError(() =>
            failure("orchestration_error", "Could not wait for the source checkpoint."),
          ),
        );
      if (waited.timedOut) {
        return yield* failure(
          "orchestration_error",
          "The source checkpoint is still being captured.",
        );
      }
      source = yield* loadSource;
    }
    const run = runForSourcePoint(source, point);
    if (run === null) {
      const lastRun = latestExecutedRun(source.runs);
      let continueHint = "";
      if (
        selector.threadId !== undefined &&
        point.type === "latest_stable" &&
        lastRun !== null &&
        (lastRun.status === "interrupted" ||
          lastRun.status === "cancelled" ||
          lastRun.status === "failed") &&
        isChildThread(
          { environmentId: scope.environmentId, threadId: scope.thread.threadId },
          undefined,
          source.thread,
        ) &&
        !isProviderNativeSubagentThread(source.thread)
      ) {
        const items = yield* threadManagement
          .getThreadRecords(threadId, ["turnItems"], {
            turnItemRunId: lastRun.id,
            turnItemTypes: ["run_interrupt_request", "system_notice"],
          })
          .pipe(
            Effect.map(({ turnItems }) => turnItems),
            Effect.orElseSucceed((): ReadonlyArray<OrchestrationV2TurnItem> => []),
          );
        const request = items.find(
          (
            item,
          ): item is Extract<OrchestrationV2TurnItem, { readonly type: "run_interrupt_request" }> =>
            item.type === "run_interrupt_request",
        );
        const recoveryId = IdAllocator.derive.runSignalTurnItem({
          runId: lastRun.id,
          signal: "server-recovery",
        });
        const knownNonUserStop =
          request === undefined
            ? lastRun.status === "failed" || items.some((item) => item.id === recoveryId)
            : request.message === STOPPED_TO_SEND_REASON ||
              request.message === agentStopReason(undefined) ||
              request.message.startsWith(agentStopReason(""));
        continueHint =
          request?.byUserAt !== undefined
            ? " The user asked to stop this helper. Ask the user before you continue it."
            : knownNonUserStop
              ? " Its last turn was stopped. To continue it with its context, send it a message with `weave_thread_send`."
              : " The stop's source is unknown. Ask the user before you continue it.";
      }
      return yield* failure(
        "run_not_found",
        `Thread ${threadId} has no finished turn at that context point.${continueHint}`,
      );
    }
    if (!isForkableSourceRunStatus(run.status)) {
      return yield* failure(
        "run_not_found",
        `Run ${run.id} is ${run.status}; context can only start from a finished turn.`,
      );
    }
    const checkpoint = source.checkpoints.find((candidate) => candidate.id === run.checkpointId);
    const project = yield* requireProject(parent.thread.projectId);
    const drift =
      checkpoint === undefined
        ? null
        : yield* describeCheckpointDrift(gitDriver, {
            cwd: parent.thread.worktreePath ?? project.workspaceRoot,
            checkpointRef: checkpoint.ref,
            maxPaths: CONTEXT_DRIFT_MAX_PATHS,
            ...(worktreeBase === undefined ? {} : { commit: worktreeBase }),
          }).pipe(Effect.orElseSucceed(() => null));
    return {
      contextSource: { threadId, point: { type: "run" as const, runId: run.id } },
      note: formatCheckpointDrift(drift),
    };
  });
  // Optional so hosts that never deliver replies build without it; a send then says no reply comes.
  const replies = yield* Effect.serviceOption(ThreadReplies.ThreadReplies);

  const requireProject = (projectId: ProjectId) =>
    projects.getById(projectId).pipe(
      Effect.mapError((error) =>
        failure("orchestration_error", `Unable to read project ${projectId}: ${error.message}`),
      ),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(failure("invalid_request", `Project ${projectId} was not found.`)),
          onSome: Effect.succeed,
        }),
      ),
    );

  /**
   * The Xwing environment an isolated child works in, named from its thread id so a retry finds
   * it. `bind` dispatches the delegation holding the environment for the child, and removes an
   * environment this call made when the delegation was not accepted.
   */
  const prepareChildEnvironment = Effect.fn("OrchestratorMcpService.prepareChildEnvironment")(
    function* (input: {
      readonly projectId: ProjectId;
      readonly childThreadId: ThreadId;
      readonly commandId: CommandId;
      readonly title: string;
      readonly baseRef: string;
    }) {
      const prepared = yield* environmentLifecycle
        .prepareLaunch({
          projectId: input.projectId,
          launchKey: input.childThreadId,
          title: input.title,
          baseRef: input.baseRef,
          startFromOrigin: false,
          baseIsCommit: true,
        })
        .pipe(
          Effect.mapError((error) =>
            failure(
              "orchestration_error",
              `Unable to create the child's Xwing environment: ${error.message}`,
            ),
          ),
        );
      const discard = prepared.created
        ? environmentLifecycle.discardLaunch({
            xwingEnvironmentId: prepared.xwingEnvironmentId,
            holdThreadId: input.childThreadId,
            newBranch: prepared.newBranch,
          })
        : Effect.void;
      const workspace = yield* developmentEnvironments
        .resolveLaunchWorkspace({
          projectId: input.projectId,
          xwingEnvironmentId: prepared.xwingEnvironmentId,
        })
        .pipe(
          Effect.tapError(() => discard),
          Effect.mapError((error) =>
            failure(
              "orchestration_error",
              `Unable to use the child's Xwing environment: ${error.message}`,
            ),
          ),
        );
      const bind = (
        dispatch: ReturnType<
          ThreadManagementService.ThreadManagementService["Service"]["dispatch"]
        >,
      ) =>
        developmentEnvironments
          .bindLaunch(
            {
              xwingEnvironmentId: prepared.xwingEnvironmentId,
              threadId: input.childThreadId,
              commandId: input.commandId,
              title: input.title,
            },
            dispatch,
          )
          .pipe(
            Effect.tapError((error) =>
              error._tag === "DevelopmentEnvironmentCheckoutUnavailableError" ||
              dispatchWasNotAccepted(error)
                ? discard
                : // A refusal such as a parent that began stopping leaves no accepted receipt.
                  threadManagement.commandAccepted(input.commandId).pipe(
                    Effect.flatMap((accepted) => (accepted ? Effect.void : discard)),
                    // An unreadable receipt leaves the outcome unknown, so the environment stays.
                    Effect.catch((cause) =>
                      Effect.logWarning("Could not read a delegation's receipt", cause),
                    ),
                  ),
            ),
          );
      return { workspace, bind };
    },
  );

  const projectDefaultModelSelection = Effect.fn(
    "OrchestratorMcpService.projectDefaultModelSelection",
  )(function* (project: Effect.Success<ReturnType<typeof requireProject>>) {
    const settings = yield* serverSettings.settingsOfCaller.pipe(
      Effect.mapError(() => failure("orchestration_error", "Unable to read server settings.")),
    );
    const selection =
      resolveProjectSettings(settings, project.id, project).settings.defaultModelSelection ??
      firstReadyAgentSelection(yield* providerRegistry.getProviders, settings, project.id);
    if (selection === null)
      return yield* failure(
        "invalid_request",
        `Project ${project.id} has no default model and no provider is ready, so this caller cannot pick one for it.`,
      );
    return selection;
  });
  const secretRequests = yield* SecretRequests.SecretRequests;

  const requireCapability = (scope: McpInvocationScope) =>
    scope.capabilities.has("orchestration")
      ? Effect.void
      : Effect.fail(
          failure(
            "capability_denied",
            "This MCP credential does not grant orchestration capabilities.",
          ),
        );

  const loadThreadRecords = <K extends ProjectionRecordField>(
    threadId: ThreadId,
    fields: ReadonlyArray<K>,
    filter?: ProjectionRecordFilter,
  ) =>
    threadManagement
      .getThreadRecords(threadId, fields, filter)
      .pipe(
        Effect.mapError((error) =>
          failure(
            "orchestration_error",
            `Unable to read thread ${threadId}: ${errorMessage(error)}`,
          ),
        ),
      );

  // Runs on every MCP call, and long threads hold thousands of records; callers need only active runs.
  const loadCallerRecords = <K extends "runs">(threadId: ThreadId, fields: ReadonlyArray<K>) =>
    loadThreadRecords(threadId, fields, {
      runStatuses: ThreadManagementService.ACTIVE_RUN_STATUSES,
    });

  // A dispatcher thread holds thousands of tasks, each with its full prompt: name the ones you need.
  const loadTasks = (threadId: ThreadId, taskIds?: ReadonlyArray<NodeId>) =>
    threadManagement
      .getThreadRecords(
        threadId,
        ["subagents"],
        taskIds === undefined ? undefined : { subagentIds: taskIds },
      )
      .pipe(
        Effect.map(({ subagents }) => subagents),
        Effect.mapError((error) =>
          failure(
            "orchestration_error",
            `Unable to read thread ${threadId}: ${errorMessage(error)}`,
          ),
        ),
      );

  /**
   * Agents drop parts of a long task id or undo its encoding. Only the caller's own tasks are
   * searched, so an inexact id never reaches another thread's task.
   */
  const findOwnTask = Effect.fn("OrchestratorMcpService.findOwnTask")(function* (
    { thread: { threadId } }: McpThreadInvocationScope,
    taskId: NodeId,
  ) {
    const isOwn = (task: OrchestrationV2Subagent) =>
      task.origin === "app_owned" &&
      task.threadId === threadId &&
      (task.childThreadId !== null || task.remoteChild !== undefined);
    const exact = (yield* loadTasks(threadId, [taskId])).find(
      (task) => task.id === taskId && isOwn(task),
    );
    if (exact !== undefined) return exact;
    const own = (yield* loadTasks(threadId)).filter(isOwn);
    return matchTaskId(own, taskId) ?? (yield* failure("task_not_found", unknownTaskMessage(own)));
  });

  const ownsTaskCompletion = Effect.fn("OrchestratorMcpService.ownsTaskCompletion")(function* (
    parentThreadId: ThreadId,
    child: Pick<OrchestrationV2ThreadProjection["thread"], "id" | "forkedFrom">,
    taskId: NodeId | undefined,
  ) {
    const id = taskId ?? (child.forkedFrom?.type === "node" ? child.forkedFrom.nodeId : undefined);
    if (id === undefined) return false;
    return (yield* loadTasks(parentThreadId, [id])).some(
      (task) =>
        task.id === id &&
        task.origin === "app_owned" &&
        task.threadId === parentThreadId &&
        task.childThreadId === child.id &&
        (taskId !== undefined || task.result === null) &&
        task.completionDelivery?.state !== "disposed",
    );
  });

  const loadCaller = Effect.fn("OrchestratorMcpService.loadCaller")(function* <K extends "runs">(
    scope: McpInvocationScope,
    fields: ReadonlyArray<K>,
  ) {
    yield* requireCapability(scope);
    if (scope.thread === undefined) {
      return {
        parent: undefined,
        limits: clientModeCeiling(scope.client),
      } as const;
    }
    const parent = yield* loadCallerRecords(scope.thread.threadId, fields);
    return {
      parent,
      limits: {
        runtimeMode: parent.thread.runtimeMode,
        interactionMode: parent.thread.interactionMode,
      },
    } as const;
  });

  const loadThreadCaller = Effect.fn("OrchestratorMcpService.loadThreadCaller")(function* (
    scope: McpInvocationScope,
    operation: string,
  ) {
    yield* requireCapability(scope);
    const threadScope = yield* requireThreadScope(scope, operation);
    const parent = yield* loadCallerRecords(threadScope.thread.threadId, ["runs"]);
    return { scope: threadScope, parent } as const;
  });

  const resolveProjectTarget = (
    parent: Pick<OrchestrationV2ThreadProjection, "thread"> | undefined,
    projectId: ProjectId | undefined,
    missingMessage = "Pass projectId: this MCP client is not running inside a Weave thread.",
  ) =>
    projectId !== undefined
      ? Effect.succeed(projectId)
      : parent !== undefined
        ? Effect.succeed(parent.thread.projectId)
        : Effect.fail(failure("target_required", missingMessage));

  const loadTargetThread = Effect.fn("OrchestratorMcpService.loadTargetThread")(function* (
    scope: McpInvocationScope,
    threadId: ThreadId,
  ) {
    const shell = yield* threadManagement
      .getThreadShell(threadId)
      .pipe(Effect.mapError(threadManagementFailure));
    if (shell === null || shell.deletedAt !== null) {
      return yield* threadNotFound(
        threadManagement,
        scope,
        threadId,
        `Thread ${threadId} was not found.`,
      );
    }
    // Keeps legacy import and project validation; callers read only the thread row.
    return yield* threadManagement
      .getProjectThreadRecords({ projectId: shell.projectId, threadId }, [])
      .pipe(Effect.mapError(threadManagementFailure));
  });

  const loadScopedThread = Effect.fn("OrchestratorMcpService.loadScopedThread")(function* <
    K extends "runs",
  >(scope: McpInvocationScope, threadId: ThreadId, callerFields: ReadonlyArray<K>) {
    const caller = yield* loadCaller(scope, callerFields);
    // Only the thread row: the caller's own record holds just its active runs.
    const target: Pick<OrchestrationV2ThreadProjection, "thread"> =
      caller.parent !== undefined && threadId === caller.parent.thread.id
        ? caller.parent
        : yield* loadTargetThread(scope, threadId);
    return { ...caller, target } as const;
  });

  /** The caller's own active run on its session's provider; none falls back to the thread. */
  const callerRecordingRunId = (
    scope: McpInvocationScope,
    parent: Pick<OrchestrationV2ThreadProjection, "thread" | "runs"> | undefined,
  ) => {
    if (parent === undefined || parent.thread.id !== scope.thread?.threadId) return undefined;
    const run = ThreadManagementService.latestActiveRun(parent);
    return run?.providerInstanceId === scope.thread.providerInstanceId ? run.id : undefined;
  };

  /** Cross-thread writes require a live caller run; stale session credentials cannot authorize them. */
  const assertLiveCallerForOtherThread = (
    scope: McpInvocationScope,
    parent: Pick<OrchestrationV2ThreadProjection, "thread" | "runs"> | undefined,
    target: Pick<OrchestrationV2ThreadProjection, "thread">,
  ) =>
    parent === undefined || target.thread.id === parent.thread.id
      ? Effect.void
      : assertLiveCaller(scope, parent);

  const assertLiveCallerForOtherProject = (
    scope: McpInvocationScope,
    parent: Pick<OrchestrationV2ThreadProjection, "thread" | "runs"> | undefined,
    projectId: ProjectId,
  ) =>
    parent === undefined || projectId === parent.thread.projectId
      ? Effect.void
      : assertLiveCaller(scope, parent);

  const assertLiveCaller = (
    scope: McpInvocationScope,
    parent: Pick<OrchestrationV2ThreadProjection, "thread" | "runs">,
  ) => {
    const notActive = failure(
      "parent_not_active",
      "The calling provider no longer owns an active thread run.",
    );
    const activeRun = ThreadManagementService.latestActiveRun(parent);
    if (parent.thread.archivedAt === null && activeRun === undefined) {
      // Decide from this one fresh snapshot: a run may have started since `parent` was read.
      return threadManagement.getThreadShell(parent.thread.id).pipe(
        Effect.mapError(threadManagementFailure),
        Effect.flatMap((shell) =>
          isLiveCallerShell(shell, scope.thread?.providerInstanceId)
            ? Effect.void
            : Effect.fail(notActive),
        ),
      );
    }
    return parent.thread.archivedAt !== null ||
      activeRun === undefined ||
      activeRun.providerInstanceId !== scope.thread?.providerInstanceId
      ? Effect.fail(notActive)
      : Effect.void;
  };

  const loadReadableThread = Effect.fn("OrchestratorMcpService.loadReadableThread")(function* (
    scope: McpInvocationScope,
    threadId: ThreadId,
  ) {
    const { parent } = yield* loadCaller(scope, []);
    const shell = yield* threadManagement
      .getThreadShell(threadId)
      .pipe(Effect.mapError(threadManagementFailure));
    if (shell === null || shell.deletedAt !== null) {
      return yield* threadNotFound(
        threadManagement,
        scope,
        threadId,
        `Thread ${threadId} is no longer available.`,
      );
    }
    const input = { projectId: shell.projectId, threadId };
    // Transfers are needed only to acknowledge a caller's child-task result.
    const records =
      parent === undefined
        ? threadManagement
            .getProjectThreadRecords(input, ["runs", "providerTurns", "runtimeRequests"])
            .pipe(Effect.map((target) => ({ ...target, contextTransfers: [] })))
        : threadManagement.getProjectThreadRecords(input, [
            "runs",
            "providerTurns",
            "runtimeRequests",
            "contextTransfers",
          ]);
    const target = yield* records.pipe(Effect.mapError(threadManagementFailure));
    return { parent, target, shell } as const;
  });

  const loadProviders = providerRegistry.getProviders;

  /** What an agent starts runs in its own profile, so with the sign-ins that one offers. */
  const homeOfCaller = serverSettings.homeOfCaller.pipe(
    Effect.mapError(() => failure("orchestration_error", "Unable to read server settings.")),
  );

  const loadOrchestrationCapableInstanceIds = () =>
    providerAdapters.list().pipe(Effect.map((instanceIds) => new Set(instanceIds)));

  /** Background agents miss foreground-only health probes; re-probe once before refusing. */
  const assertTargetEnabledForProject = (
    parent: Pick<OrchestrationV2ThreadProjection, "thread">,
    commandId: CommandId,
    target: ResolvedTarget,
  ) =>
    threadManagement
      .assertProviderInstanceEnabled({
        homeProfileId: parent.thread.homeProfileId,
        projectId: parent.thread.projectId,
        commandId,
        instanceId: target.modelSelection.instanceId,
      })
      .pipe(Effect.mapError(threadManagementFailure));

  const resolveTargetRechecking = (input: Parameters<typeof resolveTarget>[0]) => {
    const instanceId =
      input.target?.providerInstanceId ??
      (input.target?.driverKind === undefined
        ? input.parent.thread.modelSelection.instanceId
        : undefined);
    const resolved = resolveTarget(input);
    if (instanceId === undefined) return resolved;
    return resolved.pipe(
      Effect.catchIf(
        (error) => error.code === "provider_unavailable" || error.code === "model_unavailable",
        () =>
          providerRegistry
            .refreshInstance(instanceId)
            .pipe(Effect.flatMap((providers) => resolveTarget({ ...input, providers }))),
      ),
    );
  };

  const resolveTarget = Effect.fn("OrchestratorMcpService.resolveTarget")(function* (input: {
    readonly parent: {
      readonly thread: Pick<
        OrchestrationV2ThreadProjection["thread"],
        "modelSelection" | "projectId"
      >;
    };
    readonly target: OrchestratorMcpTarget | undefined;
    readonly providers: ReadonlyArray<ServerProvider>;
    /** Receipt replays bypass current settings because they start no work. Dispatch must reuse the checked command ID. */
    readonly skipProjectEnablementFilter?: boolean;
    /** What the provider must be able to run, in the refusal text. */
    readonly runs?: string;
  }): Effect.fn.Return<ResolvedTarget, OrchestratorMcpFailure> {
    const requestedInstanceId = input.target?.providerInstanceId;
    const requestedDriver = input.target?.driverKind;
    const orchestrationCapableInstanceIds = yield* loadOrchestrationCapableInstanceIds();
    let instanceId = requestedInstanceId;

    if (instanceId === undefined && requestedDriver !== undefined) {
      const candidates = input.providers.filter(
        (provider) =>
          provider.driver === requestedDriver &&
          orchestrationCapableInstanceIds.has(provider.instanceId),
      );
      if (candidates.length === 0) {
        return yield* failure(
          "provider_unavailable",
          `No V2 provider adapter is registered for driver ${requestedDriver}.`,
        );
      }
      const healthyCandidates = candidates.filter(
        (candidate) => providerConstraints(candidate, true).length === 0,
      );
      const inheritedCandidate = healthyCandidates.find(
        (candidate) => candidate.instanceId === input.parent.thread.modelSelection.instanceId,
      );
      const orderedCandidates = [
        ...(inheritedCandidate === undefined ? [] : [inheritedCandidate]),
        ...healthyCandidates.filter((candidate) => candidate !== inheritedCandidate),
      ];
      for (const candidate of orderedCandidates) {
        const enabledForProject =
          input.skipProjectEnablementFilter === true ||
          (yield* threadManagement.isProviderInstanceEnabledForProject({
            homeProfileId: yield* homeOfCaller,
            projectId: input.parent.thread.projectId,
            instanceId: candidate.instanceId,
          }));
        if (enabledForProject) {
          instanceId = candidate.instanceId;
          break;
        }
      }
      if (instanceId === undefined) {
        return yield* failure(
          "provider_unavailable",
          healthyCandidates.length === 0
            ? `No available V2 provider instance for driver ${requestedDriver}.`
            : `No instance of driver ${requestedDriver} is enabled for this project.`,
        );
      }
    }
    instanceId ??= input.parent.thread.modelSelection.instanceId;

    const provider = input.providers.find((candidate) => candidate.instanceId === instanceId);
    if (provider === undefined) {
      return yield* failure(
        "provider_unavailable",
        `Provider instance ${instanceId} is not registered.`,
      );
    }
    if (requestedDriver !== undefined && provider.driver !== requestedDriver) {
      return yield* failure(
        "invalid_request",
        `Provider instance ${instanceId} uses driver ${provider.driver}, not ${requestedDriver}.`,
      );
    }
    const constraints = providerConstraints(
      provider,
      orchestrationCapableInstanceIds.has(provider.instanceId),
    );
    if (constraints.length > 0) {
      return yield* failure(
        "provider_unavailable",
        `Provider ${instanceId} cannot run ${input.runs ?? "a child task"}: ${constraints.join(" ")}`,
      );
    }

    const inheritedSelection = input.parent.thread.modelSelection;
    const requestedModel = input.target?.model;
    const model =
      requestedModel ??
      (instanceId === inheritedSelection.instanceId
        ? inheritedSelection.model
        : provider.models[0]?.slug);
    if (model === undefined) {
      return yield* failure(
        "model_unavailable",
        `Provider ${instanceId} has no model available for inheritance.`,
      );
    }
    if (requestedModel !== undefined) yield* requireAdvertisedModel(provider, requestedModel);
    const advertised = advertisedModel(provider, model);
    const descriptors = advertised?.capabilities?.optionDescriptors;
    const requestedOptions = withLegacyUltracodeEffort(descriptors, input.target?.options);
    if (requestedOptions !== undefined) {
      const invalid = invalidOptionSelections(requestedOptions, descriptors);
      if (invalid.length > 0) {
        return yield* failure(
          "invalid_request",
          `Model ${model} on provider ${instanceId} rejected options: ${invalid.join(" ")}`,
        );
      }
    }

    const inheritsOptions =
      instanceId === inheritedSelection.instanceId &&
      (advertised?.slug ?? model) ===
        (advertisedModel(provider, inheritedSelection.model)?.slug ?? inheritedSelection.model);
    let options = inheritsOptions
      ? knownOptions(
          withLegacyUltracodeEffort(descriptors, inheritedSelection.options),
          descriptors,
        )
      : undefined;
    if (requestedOptions !== undefined) {
      const selections = new Map(
        (requestedOptions.length === 0 ? [] : (options ?? [])).map((selection) => [
          selection.id,
          selection,
        ]),
      );
      for (const selection of requestedOptions) {
        selections.set(selection.id, selection);
      }
      options = [...selections.values()];
    }
    return {
      modelSelection: {
        instanceId,
        model,
        ...(options === undefined ? {} : { options }),
      },
      supportedRuntimeModes: provider.supportedRuntimeModes,
    };
  });

  const requestKey = (clientRequestId: string | undefined): Effect.Effect<string> =>
    clientRequestId === undefined ? random.uuidV4() : Effect.succeed(clientRequestId);

  const readTaskSnapshot = Effect.fn("OrchestratorMcpService.readTask")(function* (
    scope: McpThreadInvocationScope,
    givenId: NodeId,
    waitTimedOut = false,
    acknowledgeTerminal = false,
    acknowledgementOperation = "task-status-acknowledge",
    compact = false,
  ): Effect.fn.Return<
    {
      result: OrchestratorMcpDelegateTaskResult;
      progress: OrchestratorMcpTaskProgressResult;
    },
    OrchestratorMcpFailure
  > {
    yield* requireCapability(scope);
    const task = yield* findOwnTask(scope, givenId);
    const taskId = task.id;
    if (task.childThreadId === null) {
      const result = yield* readRemoteTask(scope, task, waitTimedOut, acknowledgeTerminal);
      const progress = compactTaskProgress(result, task.title ?? "Remote child", null, null, false);
      const remoteProgress = compact ? yield* remoteDelegation.progress(scope, task) : null;
      return {
        result,
        progress:
          remoteProgress === null
            ? progress
            : {
                ...progress,
                status: task.result === null ? remoteProgress.status : progress.status,
                pendingBackgroundWorkCount: remoteProgress.pendingBackgroundWorkCount,
                pendingRequestCount: remoteProgress.pendingRequestCount,
                lastAssistantReply:
                  remoteProgress.lastAssistantReply ?? progress.lastAssistantReply,
                progressAvailable: true,
              },
      };
    }
    const childControls = yield* threadManagement
      .getThreadRecords(
        task.childThreadId,
        [
          "runs",
          "messages",
          "contextTransfers",
          "subagents",
          "providerThreads",
          "providerTurns",
          "runtimeRequests",
          "nodes",
        ],
        // Progress reads only active or undelivered tasks under the child.
        {
          messageRoles: ["user"],
          omitSettledLeafNodes: true,
          omitSettledSubagents: true,
        },
      )
      .pipe(Effect.mapError(threadManagementFailure));
    const backgroundItems = compact
      ? yield* threadManagement
          .getThreadRecords(task.childThreadId, ["turnItems"], {
            turnItemTypes: ["command_execution", "dynamic_tool"],
            turnItemStatuses: ["running", "waiting"],
          })
          .pipe(Effect.mapError(threadManagementFailure))
      : { turnItems: [] };
    const childRun = delegatedTaskRun(childControls, task);
    const progress = delegatedTaskProgress(childControls);
    const taskRuns = delegatedTaskRuns(childControls, task.id);
    const followupRuns = taskRuns.length === 0 ? undefined : taskRuns;
    const taskResultRun =
      followupRuns === undefined ? progress.resultRun : delegatedTaskResultRun(followupRuns);
    const taskRunStatus = taskStatusForRun(taskResultRun);
    // Matches finalization: failures and stops surface at once, a success waits for its work.
    const taskWorkState =
      followupRuns === undefined
        ? progress.state
        : !isTerminalTaskStatus(taskRunStatus)
          ? "working"
          : taskRunStatus === "completed" &&
              (progress.childrenPending || delegatedTaskAwaitsWork(followupRuns, childControls))
            ? "waiting_for_children"
            : "result_available";
    const monitorRunIds = new Set(
      childControls.messages
        .filter((message) => message.notification?.source.kind === "monitor")
        .map((message) => message.runId),
    );
    const followupRunIds = new Set(followupRuns?.map((run) => run.id));
    const replyRun = childControls.runs
      .filter(
        (run) =>
          run.status !== "rolled_back" &&
          !monitorRunIds.has(run.id) &&
          (followupRuns === undefined || followupRunIds.has(run.id)),
      )
      .toSorted((a, b) => b.ordinal - a.ordinal)[0];
    const heldForRestart =
      task.result === null &&
      taskWorkState === "result_available" &&
      (yield* threadManagement
        .delegatedTaskResultPending(task.childThreadId, childRun?.delegatedTaskId)
        .pipe(Effect.mapError(threadManagementFailure)));
    const terminalRun = latestTerminalResultRun(
      childControls,
      childRun,
      heldForRestart ? taskResultRun : undefined,
    );
    const resultRunIds = [
      ...new Set(
        [taskResultRun?.id, terminalRun?.id, ...(compact ? [replyRun?.id] : [])].filter(
          (id): id is RunId => id !== undefined,
        ),
      ),
    ];
    const resultRecords = yield* threadManagement
      .getThreadRecords(task.childThreadId, ["messages", "turnItems"], {
        messageRoles: ["assistant"],
        messageRunIds: resultRunIds,
        turnItemRunIds: resultRunIds,
        turnItemTypes: ["assistant_message", "error"],
      })
      .pipe(Effect.mapError(threadManagementFailure));
    const childProjection = {
      ...childControls,
      messages: [...childControls.messages, ...resultRecords.messages],
      turnItems: resultRecords.turnItems,
    };
    const wroteNothing =
      task.result === null &&
      taskWorkState === "result_available" &&
      taskResultRun !== undefined &&
      subagentResultForRun(childProjection, taskResultRun).text === SUBAGENT_NO_RESULT;
    // The recorded result can hold earlier turns' answers too, so the last turn's alone is partial.
    const awaitsRecord =
      task.result === null &&
      taskWorkState === "result_available" &&
      taskRunStatus === "completed" &&
      taskResultRun !== undefined &&
      (followupRuns ?? childControls.runs).some(
        (run) => run.ordinal < taskResultRun.ordinal && !monitorRunIds.has(run.id),
      );
    const delivered =
      wroteNothing && !awaitsRecord
        ? deliveredResultText(
            (yield* threadManagement
              .getThreadRecords(task.childThreadId, ["turnItems"], {
                turnItemRunIds: [taskResultRun.id],
                turnItemTypes: ["dynamic_tool"],
                turnItemStatuses: ["completed"],
              })
              .pipe(Effect.mapError(threadManagementFailure))).turnItems.flatMap((item) =>
              item.type === "dynamic_tool" ? [item] : [],
            ),
            { threadId: task.childThreadId },
          )
        : undefined;
    const workState =
      task.result !== null
        ? "result_available"
        : heldForRestart || awaitsRecord
          ? "working"
          : taskWorkState;
    const runStatus = taskStatusForRun(taskResultRun ?? childRun);
    const status =
      task.result !== null
        ? taskStatusForRun(
            task.status === "completed" ||
              task.status === "failed" ||
              task.status === "cancelled" ||
              task.status === "interrupted"
              ? { status: task.status }
              : childRun,
          )
        : workState === "result_available"
          ? // A cancelled task's finished turn settles it as interrupted.
            task.cancelledRunId !== undefined && runStatus === "completed"
            ? "interrupted"
            : runStatus
          : runStatus === "queued" || runStatus === "starting"
            ? runStatus
            : "running";
    const derivedResult =
      task.result !== null
        ? task.result
        : taskResultRun !== undefined && isTerminalTaskStatus(status)
          ? (delivered ??
            taskResultText(task, subagentResultForRun(childProjection, taskResultRun).text))
          : null;
    const resultTransfers = childControls.contextTransfers.filter(
      (transfer) =>
        transfer.type === "subagent_result" &&
        transfer.sourceThreadId === task.childThreadId &&
        transfer.targetThreadId === scope.thread.threadId,
    );
    const resultTransferForRun = (run: OrchestrationV2Run | undefined) =>
      !canExposeTaskRunResult(run)
        ? null
        : (resultTransfers.find((transfer) => transfer.sourcePoint.runId === run.id) ??
          (run.id === childRun?.id
            ? resultTransfers.find((transfer) => transfer.sourcePoint.runId === undefined)
            : undefined) ??
          null);
    const resultTransfer = taskResultTransfer(scope.thread.threadId, childProjection, task) ?? null;
    const terminalStatus = terminalRun === undefined ? null : taskStatusForRun(terminalRun);
    const terminalRunResult = canExposeTaskRunResult(terminalRun)
      ? terminalRun.id === childRun?.id
        ? derivedResult
        : subagentResultForRun(childProjection, terminalRun).text
      : null;
    // A later turn that wrote nothing adds nothing to the task's result.
    const latestTerminalSummary =
      terminalRunResult === SUBAGENT_NO_RESULT ? derivedResult : terminalRunResult;
    const resultContextTransferId = resultTransfer?.id ?? null;
    const latestTerminalResultContextTransferId = resultTransferForRun(terminalRun)?.id ?? null;
    const contextFork = childControls.contextTransfers.find(
      (transfer) => transfer.type === "fork" && transfer.targetThreadId === task.childThreadId,
    );
    const executionRun =
      task.result === null
        ? (taskResultRun ?? childRun)
        : (childControls.runs.find((run) => run.id === resultTransfer?.sourcePoint.runId) ??
          childRun);
    const modelSelection = executionRun?.modelSelection ??
      childControls.thread.modelSelection ?? {
        instanceId: task.providerInstanceId,
        model: task.model,
      };
    const result = {
      taskId: task.id,
      ...(task.originalTaskId === undefined ? {} : { originalTaskId: task.originalTaskId }),
      childThreadId: task.childThreadId,
      link: formatThreadLink(
        { environmentId: scope.environmentId, threadId: task.childThreadId },
        childControls.thread.title,
      ),
      childRunId: childRun?.id ?? null,
      childNodeId: task.id,
      status: reportedTaskStatus(status, derivedResult),
      workState,
      hasPendingChildRuns: hasPendingChildRuns(childProjection, childRun),
      providerInstanceId: modelSelection.instanceId,
      model: modelSelection.model,
      executedModel: runExecutedModel(childControls, executionRun),
      options: modelSelection.options ?? [],
      summary: derivedResult,
      resultContextTransferId,
      latestTerminalRunId: terminalRun?.id ?? null,
      latestTerminalStatus:
        terminalStatus !== null && isTerminalTaskStatus(terminalStatus)
          ? reportedTaskStatus(terminalStatus, latestTerminalSummary)
          : null,
      latestTerminalSummary: latestTerminalSummary === derivedResult ? null : latestTerminalSummary,
      latestTerminalResultContextTransferId:
        latestTerminalResultContextTransferId === resultContextTransferId
          ? null
          : latestTerminalResultContextTransferId,
      hasPendingQuestion:
        !isTerminalTaskStatus(status) &&
        childControls.runtimeRequests.some(
          (request) =>
            request.kind === "user_input" &&
            request.status === "pending" &&
            request.responseCapability.type === "live",
        ),
      pendingApproval:
        isTerminalTaskStatus(status) || task.completionDelivery?.state === "disposed"
          ? null
          : pendingTaskApproval(childControls, task.id, childRun),
      waitTimedOut,
      ...(contextFork?.sourcePoint.runId === undefined
        ? {}
        : {
            context: {
              threadId: contextFork.sourceThreadId,
              runId: contextFork.sourcePoint.runId,
              checkpointId: contextFork.sourcePoint.checkpointId ?? null,
              strategy: taskContextStrategy(contextFork),
            },
          }),
    } satisfies OrchestratorMcpDelegateTaskResult;
    const response: OrchestratorMcpDelegateTaskResult =
      endsTaskWait(result) || task.completionDelivery?.state === "disposed"
        ? result
        : { ...result, next: ORCHESTRATOR_MCP_RUNNING_TASK_NEXT };
    // Before the task records its result, this answer can lack an earlier report.
    if (
      acknowledgeTerminal &&
      task.result !== null &&
      isTerminalTaskStatus(status) &&
      task.completionDelivery?.state !== "acknowledged" &&
      task.completionDelivery?.state !== "disposed"
    ) {
      const parentProjection = yield* loadCallerRecords(scope.thread.threadId, ["runs"]);
      const observingRun = ThreadManagementService.latestActiveRun({
        runs: parentProjection.runs.filter(
          (run) => run.providerInstanceId === scope.thread.providerInstanceId,
        ),
      });
      const acknowledgementRequestKey = yield* requestKey(undefined);
      yield* threadManagement
        .dispatch({
          type: "delegated_task.completion-delivery.acknowledge",
          commandId: stableCommandId({
            scope,
            requestKey: acknowledgementRequestKey,
            operation: acknowledgementOperation,
          }),
          parentThreadId: scope.thread.threadId,
          taskId,
          observedByRunId: observingRun?.id ?? null,
        })
        .pipe(
          Effect.mapError((error) =>
            failure(
              "orchestration_error",
              `Unable to acknowledge delegated task ${taskId}: ${errorMessage(error)}`,
            ),
          ),
        );
    }
    const reply =
      !compact || replyRun === undefined ? null : subagentResultForRun(childProjection, replyRun);
    const replyText =
      reply !== null &&
      (reply.messageId !== null ||
        childProjection.turnItems.some(
          (item) => item.id === reply.turnItemId && item.type === "assistant_message",
        ))
        ? reply.text
        : null;
    const pendingWork = new Set(
      childControls.providerThreads.flatMap((thread) =>
        (thread.pendingBackgroundTasks ?? []).map((pending) => pending.taskId),
      ),
    );
    for (const child of childControls.subagents) {
      if (isOrchestrationV2WorkActive(child.status) || subagentReportOnItsWay(child)) {
        pendingWork.add(child.nativeTaskRef?.nativeId ?? child.id);
      }
    }
    for (const item of backgroundItems.turnItems) {
      if (
        item.type === "dynamic_tool" &&
        typeof item.input === "object" &&
        item.input !== null &&
        Reflect.get(item.input, "persistent") === true
      )
        continue;
      pendingWork.add(item.nativeItemRef?.nativeId ?? item.id);
    }
    return {
      result: response,
      progress: compactTaskProgress(
        response,
        task.title ?? childControls.thread.title,
        replyText === null
          ? null
          : {
              runId: replyRun?.id ?? null,
              text: replyText,
              isFinal:
                replyRun?.id === taskResultRun?.id &&
                isTerminalTaskStatus(taskStatusForRun(replyRun)),
            },
        pendingWork.size,
        true,
        childControls.runtimeRequests.filter((request) => request.status === "pending").length,
      ),
    };
  });

  const readTask = Effect.fn("OrchestratorMcpService.readTaskResult")(function* (
    ...args: Parameters<typeof readTaskSnapshot>
  ) {
    return (yield* readTaskSnapshot(...args)).result;
  });

  /**
   * Blocks for `mode=wait`. A wait that ends without a terminal result, including an
   * interrupted tools/call, upgrades the wake so a later result still reaches the parent.
   */
  const awaitTask = Effect.fn("OrchestratorMcpService.awaitTask")(function* (
    scope: McpThreadInvocationScope,
    taskId: NodeId,
    wakePolicyRequestKey: string,
    requestedTimeoutMs: number | undefined,
  ): Effect.fn.Return<OrchestratorMcpDelegateTaskResult, OrchestratorMcpFailure> {
    const timeoutMs = Math.min(
      MAX_WAIT_TIMEOUT_MS,
      Math.max(1, requestedTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS),
    );
    const upgradeWake = threadManagement
      .dispatch({
        type: "delegated_task.wake-policy",
        commandId: stableCommandId({
          scope,
          requestKey: wakePolicyRequestKey,
          operation: "delegate-task-wake-policy",
        }),
        parentThreadId: scope.thread.threadId,
        taskId,
        completionWake: "always",
      })
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning("orchestrator-mcp.delegate-task.wake-policy-failed", {
            taskId,
            outcome:
              error._tag === "OrchestratorCommandPreviouslyRejectedError"
                ? "previously_rejected"
                : "dispatch_failed",
            error,
          }),
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestrator-mcp.delegate-task.wake-policy-failed", {
            taskId,
            outcome: "defect",
            cause,
          }),
        ),
      );
    const delivered = (waited: Option.Option<OrchestratorMcpDelegateTaskResult>) =>
      Option.isSome(waited) && isTerminalTaskStatus(waited.value.status);
    // The finalizer runs uninterruptibly, so a cancel right after the wait returns still upgrades.
    const waited = yield* waitForTask(scope, taskId, timeoutMs).pipe(
      Effect.onExit((exit) =>
        Exit.isSuccess(exit) && delivered(exit.value) ? Effect.void : upgradeWake,
      ),
    );
    if (Option.isSome(waited) && delivered(waited)) return waited.value;
    return yield* readTask(scope, taskId, Option.isNone(waited), true);
  });

  /**
   * A task that runs in a linked environment, answered from its row here:
   * the follower records its result once its thread there ends.
   */
  const readRemoteTask = Effect.fn("OrchestratorMcpService.readRemoteTask")(function* (
    scope: McpThreadInvocationScope,
    task: OrchestrationV2Subagent,
    waitTimedOut: boolean,
    acknowledgeTerminal: boolean,
  ): Effect.fn.Return<OrchestratorMcpDelegateTaskResult, OrchestratorMcpFailure> {
    const status: OrchestratorMcpDelegateTaskResult["status"] = reportedTaskStatus(
      task.result === null
        ? (yield* remoteDelegation.runStatus(scope, task)) === "starting"
          ? "starting"
          : "running"
        : task.status === "completed" ||
            task.status === "failed" ||
            task.status === "cancelled" ||
            task.status === "interrupted"
          ? task.status
          : "completed",
      task.result,
    );
    const terminal = isTerminalTaskStatus(status);
    if (
      acknowledgeTerminal &&
      terminal &&
      task.completionDelivery?.state !== "acknowledged" &&
      task.completionDelivery?.state !== "disposed"
    ) {
      const parentProjection = yield* loadCallerRecords(scope.thread.threadId, ["runs"]);
      const observingRun = ThreadManagementService.latestActiveRun({
        runs: parentProjection.runs.filter(
          (run) => run.providerInstanceId === scope.thread.providerInstanceId,
        ),
      });
      yield* threadManagement
        .dispatch({
          type: "delegated_task.completion-delivery.acknowledge",
          commandId: stableCommandId({
            scope,
            requestKey: yield* requestKey(undefined),
            operation: "task-status-acknowledge",
          }),
          parentThreadId: scope.thread.threadId,
          taskId: task.id,
          observedByRunId: observingRun?.id ?? null,
        })
        .pipe(
          Effect.mapError((error) =>
            failure(
              "orchestration_error",
              `Unable to acknowledge delegated task ${task.id}: ${errorMessage(error)}`,
            ),
          ),
        );
    }
    return {
      taskId: task.id,
      ...(task.originalTaskId === undefined ? {} : { originalTaskId: task.originalTaskId }),
      childThreadId: null,
      ...(task.remoteChild === undefined
        ? {}
        : {
            remoteChild: task.remoteChild,
            link: formatThreadLink(task.remoteChild, task.remoteChild.title),
          }),
      childRunId: null,
      childNodeId: task.id,
      status,
      workState: terminal ? "result_available" : "working",
      hasPendingChildRuns: false,
      providerInstanceId: task.providerInstanceId,
      model: task.model,
      executedModel: task.executedModel ?? null,
      summary: task.result,
      resultContextTransferId: null,
      latestTerminalRunId: null,
      latestTerminalStatus: terminal
        ? (status as OrchestratorMcpDelegateTaskResult["latestTerminalStatus"])
        : null,
      latestTerminalSummary: terminal ? task.result : null,
      latestTerminalResultContextTransferId: null,
      // Its questions and approvals are answered in the environment it runs in.
      hasPendingQuestion: false,
      pendingApproval: null,
      waitTimedOut,
    } satisfies OrchestratorMcpDelegateTaskResult;
  });

  const waitForTask = Effect.fn("OrchestratorMcpService.waitForTask")(
    function* (scope: McpThreadInvocationScope, taskId: NodeId, _timeoutMs: number) {
      const streamError = (error: unknown) =>
        failure(
          "orchestration_error",
          `Unable to watch delegated task ${taskId}: ${errorMessage(error)}`,
        );
      // One global cursor before both reads captures later events from either thread.
      const afterSequence = yield* threadManagement
        .getThreadEventSequence(scope.thread.threadId)
        .pipe(Effect.mapError(streamError));
      const initial = yield* readTask(scope, taskId, false, true);
      if (endsTaskWait(initial)) {
        return Option.some(initial);
      }
      // One stream per event type, so transcript events never fill a buffer.
      // A remote task has no child here; its completion lands on the parent.
      const childThreadId = initial.childThreadId;
      const wakeEvents =
        childThreadId === null
          ? TASK_WAKE_EVENTS.filter(({ thread }) => thread === "parent")
          : TASK_WAKE_EVENTS;
      return yield* Stream.mergeAll(
        wakeEvents.map(({ thread, eventType }) =>
          threadManagement
            .streamStoredEventsFrom({
              threadId:
                thread === "parent" || childThreadId === null
                  ? scope.thread.threadId
                  : childThreadId,
              afterSequence,
              eventType,
            })
            .pipe(
              Stream.filter(
                ({ event }) =>
                  thread === "child" ||
                  event.type !== "subagent.updated" ||
                  event.payload.id === taskId,
              ),
            ),
        ),
        { concurrency: "unbounded" },
      ).pipe(
        Stream.mapError(streamError),
        Stream.mapEffect(() => readTask(scope, taskId, false, true)),
        Stream.filter(endsTaskWait),
        Stream.runHead,
      );
    },
    (effect, _scope, _taskId, timeoutMs) =>
      effect.pipe(Effect.timeoutOption(Duration.millis(timeoutMs)), Effect.map(Option.flatten)),
  );

  const refExists = (cwd: string, revision: string) =>
    gitDriver.resolveCommit({ cwd, revision }).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );

  const resolveScheduledTaskBaseRef = Effect.fn(
    "OrchestratorMcpService.resolveScheduledTaskBaseRef",
  )(function* (cwd: string) {
    const remoteName = yield* gitDriver
      .resolvePrimaryRemoteName(cwd)
      .pipe(Effect.orElseSucceed(() => null));
    const conventional = ["main", "master"];
    if (remoteName !== null) {
      const remoteDefault = yield* gitDriver
        .resolveDefaultBranchName(cwd, remoteName)
        .pipe(Effect.orElseSucceed(() => null));
      // Fetch does not update a recorded HEAD, so it can outlive the branch it names.
      for (const branch of remoteDefault === null
        ? conventional
        : [remoteDefault, ...conventional]) {
        // Launch resolves a bare name through a local branch's upstream, or else assumes `origin`.
        if (yield* refExists(cwd, `refs/remotes/${remoteName}/${branch}`)) {
          return `${remoteName}/${branch}`;
        }
      }
    }
    // Local-only repositories, or a remote with neither a usable HEAD nor a conventional branch.
    for (const branch of conventional) {
      if (yield* refExists(cwd, `refs/heads/${branch}`)) return branch;
    }
    return "main";
  });

  const scheduledTaskWorkspaceStrategy = Effect.fn(
    "OrchestratorMcpService.scheduledTaskWorkspaceStrategy",
  )(function* (useRootStrategy: boolean, projectId: ProjectId) {
    if (useRootStrategy) return { type: "root" as const };
    const { workspaceRoot } = yield* requireProject(projectId);
    return {
      type: "worktree" as const,
      baseRef: yield* resolveScheduledTaskBaseRef(workspaceRoot),
      startFromOrigin: true,
    };
  });

  const scheduledTaskRunModes = Effect.fn("OrchestratorMcpService.scheduledTaskRunModes")(
    function* (task: ScheduledTask) {
      const modes = [{ runtimeMode: task.runtimeMode, interactionMode: task.interactionMode }];
      if (task.threadId === null) return modes;
      const bound = yield* threadManagement
        .getThreadShell(task.threadId)
        .pipe(Effect.mapError(threadManagementFailure));
      return bound === null || bound.deletedAt !== null ? modes : [...modes, bound];
    },
  );

  /**
   * A scheduled task the caller may change: one whose runs execute at modes no
   * broader than the caller's own, so editing its prompt cannot run work above
   * the caller's limits.
   */
  const loadScheduledTask = Effect.fn("OrchestratorMcpService.loadScheduledTask")(function* (
    scheduledTaskId: ScheduledTask["id"],
    limits: {
      readonly runtimeMode: RuntimeMode;
      readonly interactionMode: ProviderInteractionMode;
    },
  ): Effect.fn.Return<ScheduledTask, OrchestratorMcpFailure> {
    const { tasks } = yield* scheduledTasks
      .list()
      .pipe(
        Effect.mapError((error) =>
          failure("orchestration_error", `Could not load scheduled task: ${error.message}`),
        ),
      );
    const task = tasks.find((candidate) => candidate.id === scheduledTaskId);
    // Agents neither see nor change script automations, which run programs on this computer.
    if (task === undefined || scriptAutomationOf(task) !== null) {
      return yield* failure("task_not_found", `Scheduled task ${scheduledTaskId} was not found.`);
    }
    for (const modes of yield* scheduledTaskRunModes(task)) {
      yield* resolveRuntimeMode(limits.runtimeMode, modes.runtimeMode);
      yield* resolveInteractionMode(limits.interactionMode, modes.interactionMode);
    }
    return task;
  });

  const reviewNeedsNoThread =
    "A review reads threads and posts nowhere; set bindToCurrentThread=false.";
  const onceInThreadIsWake =
    "A one-time run in this thread is a wake: call set_wake. For a one-time run in a new thread, set bindToCurrentThread=false.";

  /** A review keeps its stored targets and delivery when its rules change. */
  const reviewAgent = (
    review: OrchestratorMcpScheduleReview,
    existing: ScheduledTask["agent"],
  ): ScheduledTaskReviewAgent => ({
    type: "review",
    kind: existing?.type === "review" ? existing.kind : "standards",
    rules: review.rules.map((rule, index) => ({ id: `rule-${index + 1}`, ...rule })),
    ...(review.instructionFiles === undefined
      ? existing?.type === "review" && existing.instructionFiles !== undefined
        ? { instructionFiles: existing.instructionFiles }
        : {}
      : { instructionFiles: review.instructionFiles }),
    targets: existing?.type === "review" ? existing.targets : DEFAULT_REVIEW_TARGETS,
    delivery: existing?.type === "review" ? existing.delivery : "thread-or-alert",
  });

  /** `limits` as a grant, keeping the stored `notify`; null when nothing is limited. */
  const grantFromLimits = Effect.fn("OrchestratorMcpService.grantFromLimits")(function* (
    limits: OrchestratorMcpScheduleLimits,
    stored: ScheduledTaskGrant | undefined,
    projectId: ProjectId,
    modelSelection: ScheduledTask["modelSelection"],
  ): Effect.fn.Return<ScheduledTaskGrant | null, OrchestratorMcpFailure> {
    const providers = limits.subagentModels === undefined ? [] : yield* loadProviders;
    const models = yield* Effect.forEach(limits.subagentModels ?? [], (ref) => {
      const slash = ref.indexOf("/");
      const named = providers.find((provider) => provider.instanceId === ref.slice(0, slash));
      return resolveTargetRechecking({
        parent: { thread: { modelSelection, projectId } },
        target:
          named === undefined
            ? { model: ref }
            : { providerInstanceId: named.instanceId, model: ref.slice(slash + 1) },
        providers,
        runs: "subagents",
      }).pipe(Effect.map(({ modelSelection: { instanceId, model } }) => ({ instanceId, model })));
    });
    const grant: ScheduledTaskGrant = {
      ...(stored?.notify === undefined ? {} : { notify: stored.notify }),
      ...(limits.maxSubagents === undefined && limits.subagentModels === undefined
        ? {}
        : { subagents: { max: limits.maxSubagents ?? MAX_GRANT_SUBAGENTS, models } }),
      ...(limits.maxCostUsd === undefined && limits.maxTokens === undefined
        ? {}
        : {
            budget: {
              ...(limits.maxCostUsd === undefined ? {} : { maxCostUsd: limits.maxCostUsd }),
              ...(limits.maxTokens === undefined ? {} : { maxTokens: limits.maxTokens }),
            },
          }),
      ...(limits.maxRunsPerHour === undefined ? {} : { maxRunsPerHour: limits.maxRunsPerHour }),
    };
    return Object.keys(grant).length === 0 ? null : grant;
  });

  /** The model a task's new threads start on: `target` applied over `inherited`, as a delegated child's is. */
  const resolveScheduledTaskModel = Effect.fn("OrchestratorMcpService.resolveScheduledTaskModel")(
    function* (
      projectId: ProjectId,
      inherited: ScheduledTask["modelSelection"],
      target: OrchestratorMcpScheduleTarget | undefined,
    ): Effect.fn.Return<ScheduledTask["modelSelection"], OrchestratorMcpFailure> {
      if (target === undefined) return inherited;
      const resolved = yield* resolveTargetRechecking({
        parent: { thread: { modelSelection: inherited, projectId } },
        target,
        providers: yield* loadProviders,
        runs: "scheduled tasks",
      });
      const { instanceId } = resolved.modelSelection;
      if (
        !(yield* threadManagement.isProviderInstanceEnabledForProject({
          homeProfileId: yield* homeOfCaller,
          projectId,
          instanceId,
        }))
      ) {
        return yield* failure(
          "provider_unavailable",
          `Provider instance ${instanceId} is not enabled for this project.`,
        );
      }
      return resolved.modelSelection;
    },
  );

  /**
   * A helper reads the documents of its goal's initiative when the thread that delegated it could.
   * Changing them still needs the helper's own membership.
   */
  const readsDocumentsThroughGoal = Effect.fn("OrchestratorMcpService.readsDocumentsThroughGoal")(
    function* (
      caller: Pick<OrchestrationV2ThreadProjection["thread"], "id" | "lineage">,
      initiativeId: GroupId,
      environmentId: EnvironmentId,
    ) {
      const service = yield* requireGroups;
      const seen = new Set<ThreadId>();
      let helper = caller;
      while (!seen.has(helper.id)) {
        seen.add(helper.id);
        const { parentThreadId, relationshipToParent } = helper.lineage;
        if (relationshipToParent !== "subagent" || parentThreadId === null) return false;
        const { groups, memberships } = yield* service
          .list(helper.id, true)
          .pipe(Effect.mapError(threadManagementFailure));
        const byId = new Map(groups.map((group) => [group.id, group]));
        const assigned = memberships.some(({ groupId, relation, addedBy }) => {
          let group = byId.get(groupId);
          if (
            group?.kind !== "goal" ||
            relation !== "member" ||
            addedBy.kind !== "thread" ||
            addedBy.threadId !== parentThreadId ||
            addedBy.environmentId !== environmentId
          )
            return false;
          while (group?.kind === "goal")
            group = group.parentId === null ? undefined : byId.get(group.parentId);
          return group?.id === initiativeId;
        });
        if (!assigned) return false;
        const delegator = yield* service
          .list(parentThreadId)
          .pipe(Effect.mapError(threadManagementFailure));
        if (
          delegator.memberships.some(
            ({ groupId, relation }) => groupId === initiativeId && relation === "member",
          )
        )
          return true;
        const shell = yield* threadManagement
          .getThreadShell(parentThreadId)
          .pipe(Effect.mapError(threadManagementFailure));
        if (shell === null) return false;
        helper = shell;
      }
      return false;
    },
  );

  const documentScope = Effect.fn("OrchestratorMcpService.documentScope")(function* (
    parent: NonNullable<Effect.Success<ReturnType<typeof loadCaller>>["parent"]>,
  ) {
    const run = ThreadManagementService.latestActiveRun(parent);
    if (
      attachedDocuments === undefined ||
      runtimePolicy === undefined ||
      hostPath === undefined ||
      run === undefined ||
      (run.runtimeMode !== undefined && run.runtimeMode !== parent.thread.runtimeMode)
    )
      return undefined;
    const policy = yield* runtimePolicy
      .resolve({
        thread: parent.thread,
        modelSelection: run.modelSelection,
      })
      .pipe(Effect.orElseSucceed(() => undefined));
    const project = yield* requireProject(parent.thread.projectId);
    const root = parent.thread.worktreePath ?? project.workspaceRoot;
    if (
      policy?.cwd == null ||
      !hostPath.isAbsolute(root) ||
      hostPath.resolve(policy.cwd) !== hostPath.resolve(root)
    )
      return undefined;
    return { project: { id: parent.thread.projectId, root }, sandboxPolicy: policy.sandboxPolicy };
  });

  /**
   * A link may say whose helper its sender is only about threads of its own. As a helper of a
   * thread here it counts only while that thread's own record of the task names it.
   */
  const checkedLinkOrigin = Effect.fn("OrchestratorMcpService.checkedLinkOrigin")(function* (
    { parent, relationship, ...origin }: typeof ThreadTurnOrigin.Type,
    receiver: ThreadId,
    here: EnvironmentId,
  ) {
    const delegatedBy = (threadId: ThreadId) =>
      threadManagement.getThreadRecords(threadId, ["subagents"]).pipe(
        Effect.map(({ subagents, thread }) =>
          subagents.some(
            ({ remoteChild }) =>
              remoteChild !== undefined &&
              remoteChild.environmentId === origin.environmentId &&
              remoteChild.threadId === origin.threadId,
          )
            ? thread
            : undefined,
        ),
        Effect.orElseSucceed(() => undefined),
      );
    const isChild = relationship === "child" && (yield* delegatedBy(receiver)) !== undefined;
    const parentIn = parent?.environmentId ?? origin.environmentId;
    const lead =
      parent !== undefined && parentIn === here ? yield* delegatedBy(parent.threadId) : undefined;
    return {
      ...origin,
      ...(isChild ? { relationship: "child" as const } : {}),
      ...(parent !== undefined && parentIn === origin.environmentId
        ? { parent: { ...parent, environmentId: parentIn } }
        : lead === undefined
          ? {}
          : { parent: { threadId: lead.id, environmentId: here, title: lead.title } }),
    };
  });

  const sendToOne = Effect.fn("OrchestratorMcpService.sendToOne")(function* (
    scope: McpInvocationScope,
    input: Omit<OrchestratorMcpThreadSendInput, "alsoTo">,
    /** The message's id when it is one of several that ask the same; the caller then follows them. */
    collectedMessageId?: MessageId,
  ) {
    const { parent, limits, target } = yield* loadScopedThread(scope, input.threadId, ["runs"]);
    yield* assertLiveCallerForOtherThread(scope, parent, target);
    yield* checkLimits(parent?.thread.id, (automation, id) =>
      automation.admitSend({ callerThreadId: id, targetThreadId: input.threadId }),
    );
    yield* assertTargetWithinLimits(limits, target.thread);
    const claimedOrigin =
      input.origin !== undefined && clientSpeaksFor(scope, input.origin.environmentId)
        ? yield* checkedLinkOrigin(input.origin, input.threadId, scope.environmentId)
        : undefined;
    const replyToMessageId =
      input.replyTo === undefined && parent === undefined
        ? claimedOrigin?.replyToMessageId
        : yield* resolveThreadReplyTo(threadManagement, scope.thread?.threadId, input.replyTo);

    if (
      replyToMessageId !== undefined &&
      Option.isSome(replies) &&
      parent !== undefined &&
      (yield* replies.value.collects({
        messageId: replyToMessageId,
        collector: input.threadId,
        target: parent.thread.id,
      }))
    )
      return yield* failure(
        "invalid_request",
        "Not sent: this question went to several threads, and their answers are collected. End your turn with your answer as its last text. Weavewing passes it on.",
      );

    const mode = input.mode ?? "auto";
    const key = yield* requestKey(input.clientRequestId);
    const messageId =
      collectedMessageId ??
      stableOperationMessageId({ scope, requestKey: key, operation: "thread-send" });
    // A delegated child already reports to its parent, and a send back to a
    // thread this one owes a reply answers it rather than asking again.
    const sender = parent?.thread.id;
    const asksReply =
      input.reply !== false &&
      Option.isSome(replies) &&
      sender !== undefined &&
      sender !== input.threadId &&
      target.thread.lineage.parentThreadId !== sender &&
      !(yield* replies.value.owes({
        threadId: sender,
        to: input.threadId,
      }));
    const fromParent =
      parent === undefined
        ? undefined
        : yield* senderParent({
            sender: parent.thread,
            environmentId: scope.environmentId,
            receiver: { environmentId: scope.environmentId, threadId: input.threadId },
            titleOf: (threadId) =>
              threadManagement.getThreadShell(threadId).pipe(
                Effect.map((shell) =>
                  shell === null || shell.deletedAt !== null ? null : shell.title,
                ),
                Effect.mapError(threadManagementFailure),
              ),
          });
    const result = yield* threadManagement
      .sendToThread({
        origin:
          parent === undefined
            ? // A linked environment without structured origins still names its sending thread.
              (claimedOrigin ?? clientOrigin(scope.client))
            : {
                kind: "thread",
                event: "message",
                reply: input.reply === false ? "not expected" : "expected",
                title: parent.thread.title,
                threadId: parent.thread.id,
                environmentId: scope.environmentId,
                ...(replyToMessageId === undefined ? {} : { replyToMessageId }),
                ...(isChildThread(
                  { environmentId: scope.environmentId, threadId: input.threadId },
                  undefined,
                  parent.thread,
                )
                  ? { relationship: "child" as const }
                  : {}),
                ...(fromParent === undefined ? {} : { parent: fromParent }),
              },
        projectId: target.thread.projectId,
        commandId: stableCommandId({
          scope,
          requestKey: key,
          // Apart from single sends, whose caller may choose any key.
          operation: collectedMessageId === undefined ? "thread-send" : "thread-ask",
        }),
        threadId: input.threadId,
        ...(parent === undefined ? {} : { senderThreadId: parent.thread.id }),
        ...(asksReply ? { replyRequested: true } : {}),
        // A linked environment's agent has no thread here; the link names it.
        ...(parent === undefined && scope.client?.senderThread !== undefined
          ? { linkedSender: scope.client.senderThread }
          : {}),
        messageId,
        text: input.message,
        attachments: [],
        mode,
        ...(input.freshContext ? { freshContext: true } : {}),
        createdBy: "agent",
        creationSource: "mcp",
      })
      .pipe(
        Effect.mapError((error) =>
          isApprovalWaitingError(error)
            ? failure(
                "thread_not_sendable",
                `${error.message} Send with mode: "queue" to have it read after this turn, or wait for the user's answer.`,
              )
            : isThreadManagementError(error)
              ? threadManagementFailure(error)
              : failure(
                  "orchestration_error",
                  `Unable to send to thread ${input.threadId}: ${userFacingDispatchErrorMessage(error) ?? errorMessage(error)}`,
                ),
        ),
      );
    const queuedNotSteered = (mode === "auto" || mode === "steer") && result.delivery === "queued";
    const waitingApproval = queuedNotSteered
      ? yield* threadManagement
          .getThreadRecords(input.threadId, ["runtimeRequests", "turnItems"], {
            turnItemTypes: ["approval_request"],
            turnItemStatuses: ["waiting"],
          })
          .pipe(
            Effect.map(({ runtimeRequests, turnItems }) => {
              const request = waitingApprovals(runtimeRequests)[0];
              if (request === undefined) return undefined;
              const item = turnItems.find(
                (candidate) =>
                  candidate.type === "approval_request" && candidate.requestId === request.id,
              );
              return `Not steered: the agent there is waiting for the user to let it ${approvalSummary(item?.type === "approval_request" ? item : undefined)}.`;
            }),
            // The message is sent; only its explanation is missing.
            Effect.orElseSucceed(() => undefined),
          )
      : undefined;
    const followedReply = Option.isNone(replies)
      ? false
      : collectedMessageId === undefined
        ? yield* replies.value.followCommitted(messageId)
        : parent !== undefined &&
          (yield* replies.value.collects({
            messageId,
            collector: parent.thread.id,
            target: input.threadId,
          }));
    const reply =
      followedReply ||
      (parent !== undefined &&
        (yield* ownsTaskCompletion(parent.thread.id, target.thread, result.run.delegatedTaskId)));
    return {
      threadId: input.threadId,
      link: threadLinkFor(scope, input.threadId, target.thread.title),
      messageId,
      ...(replyToMessageId === undefined ? {} : { replyToMessageId }),
      runId: result.run.id,
      ...(result.run.delegatedTaskId === undefined ? {} : { taskId: result.run.delegatedTaskId }),
      status: result.run.status,
      delivery: result.delivery,
      reply,
      ...(waitingApproval === undefined ? {} : { waitingApproval }),
      ...(queuedNotSteered
        ? {
            queuedUntil:
              result.run.queueHeld === true
                ? "Not read until the paused queue there resumes."
                : waitingApproval === undefined
                  ? "Not read before the running turn ends. If that is too late, send it again with `restart`, which interrupts that turn; this copy stays queued."
                  : "Not read before the running turn ends, which waits for the user. `restart` fails until the user answers.",
          }
        : {}),
    } satisfies OrchestratorMcpThreadSendResult;
  });

  return OrchestratorMcpService.of({
    scheduleTask: Effect.fn("OrchestratorMcpService.scheduleTask")(function* (scope, input) {
      yield* checkLimits(scope.thread?.threadId, (limits, id) => limits.refuseScheduling(id));
      const { parent, limits } = yield* loadCaller(scope, ["runs"]);
      const projectId = yield* resolveProjectTarget(parent, input.projectId);
      yield* assertLiveCallerForOtherProject(scope, parent, projectId);
      const project = yield* requireProject(projectId);
      const bindToCurrentThread =
        input.bindToCurrentThread ??
        (input.review === undefined &&
          parent !== undefined &&
          parent.thread.projectId === projectId);
      if (input.review !== undefined && bindToCurrentThread) {
        return yield* failure("invalid_request", reviewNeedsNoThread);
      }
      if (bindToCurrentThread && (parent === undefined || parent.thread.projectId !== projectId)) {
        return yield* failure(
          "invalid_request",
          parent === undefined
            ? "bindToCurrentThread needs an agent running inside a Weave thread."
            : "bindToCurrentThread binds to this thread, which belongs to a different project.",
        );
      }
      if (input.useProjectRoot && bindToCurrentThread) {
        return yield* failure(
          "invalid_request",
          "`useProjectRoot` needs an unbound task. Set `bindToCurrentThread` to false to run in the project checkout.",
        );
      }
      if (bindToCurrentThread && input.schedule.type === "once") {
        return yield* failure("invalid_request", onceInThreadIsWake);
      }
      const commandId =
        input.clientRequestId === undefined
          ? undefined
          : stableCommandId({
              scope,
              requestKey: input.clientRequestId,
              operation: "schedule-task",
            });
      // A retry replays the saved task, so a provider disabled since must not fail it.
      const replayed =
        commandId === undefined
          ? undefined
          : (yield* scheduledTasks
              .list()
              .pipe(
                Effect.mapError((error) =>
                  failure("orchestration_error", `Could not schedule task: ${error.message}`),
                ),
              )).tasks.find((task) => task.id === `scheduled-task:${commandId}`);
      const modelSelection =
        replayed?.modelSelection ??
        (yield* resolveScheduledTaskModel(
          projectId,
          parent?.thread.modelSelection ?? (yield* projectDefaultModelSelection(project)),
          input.target,
        ));
      const title = input.title ?? titleFromPrompt(input.prompt, "Scheduled task");
      const upsertInput: ScheduledTaskUpsertInput = {
        title,
        prompt: input.prompt,
        enabled: input.enabled ?? true,
        schedule: input.schedule,
        projectId,
        threadId: bindToCurrentThread && parent !== undefined ? parent.thread.id : null,
        threadMode: input.freshSession
          ? "fresh_session"
          : bindToCurrentThread
            ? "continue"
            : "new_thread",
        workspaceStrategy:
          replayed?.workspaceStrategy ??
          (yield* scheduledTaskWorkspaceStrategy(
            bindToCurrentThread || input.useProjectRoot === true,
            projectId,
          )),
        modelSelection,
        ...(input.review === undefined ? {} : { agent: reviewAgent(input.review, undefined) }),
        runtimeMode: limits.runtimeMode,
        interactionMode: limits.interactionMode,
        ...(input.limits === undefined
          ? {}
          : {
              grant: yield* grantFromLimits(input.limits, undefined, projectId, modelSelection),
            }),
        createdBy: "agent",
        creationSource: "mcp",
        // Scope the idempotency key by provider session so two callers
        // reusing the same clientRequestId cannot collide on one task row.
        ...(commandId === undefined ? {} : { commandId }),
      };
      const { task } = yield* scheduledTasks
        .upsert(upsertInput)
        .pipe(
          Effect.mapError((error) =>
            failure("orchestration_error", `Could not schedule task: ${error.message}`),
          ),
        );
      return scheduledTaskSummary(task);
    }),
    listScheduledTasks: Effect.fn("OrchestratorMcpService.listScheduledTasks")(
      function* (scope, input) {
        const { parent } = yield* loadCaller(scope, []);
        const projectId = input.projectId ?? parent?.thread.projectId;
        const { tasks } = yield* scheduledTasks
          .list()
          .pipe(
            Effect.mapError((error) =>
              failure("orchestration_error", `Could not list scheduled tasks: ${error.message}`),
            ),
          );
        const hidden = tasks.filter((task) => scriptAutomationOf(task) !== null).length;
        return {
          ...(hidden === 0
            ? {}
            : {
                notListed: `${hidden} ${hidden === 1 ? "automation that runs a script is" : "automations that run scripts are"} not listed. Only the user can see those, in Automations. One may already do what you are about to set up, so ask first.`,
              }),
          tasks: tasks
            .filter(
              (task) =>
                task.wake !== true &&
                scriptAutomationOf(task) === null &&
                (projectId === undefined || task.projectId === projectId) &&
                (input.scheduledTaskId === undefined || task.id === input.scheduledTaskId),
            )
            .map((task) => scheduledTaskSummary(task)),
        };
      },
    ),
    updateScheduledTask: Effect.fn("OrchestratorMcpService.updateScheduledTask")(
      function* (scope, input) {
        if (input.limits !== undefined) {
          yield* checkLimits(scope.thread?.threadId, (limits, id) => limits.refuseScheduling(id));
        }
        const { parent, limits } = yield* loadCaller(scope, ["runs"]);
        const existing = yield* loadScheduledTask(input.scheduledTaskId, limits);
        if (existing.wake === true) {
          return yield* failure(
            "invalid_request",
            `${existing.id} is a wake, not a scheduled task. Cancel it with cancel_wake, then set_wake again.`,
          );
        }
        yield* assertLiveCallerForOtherProject(scope, parent, existing.projectId);
        if (
          input.bindToCurrentThread === true &&
          (parent === undefined || parent.thread.projectId !== existing.projectId)
        ) {
          return yield* failure(
            "invalid_request",
            parent === undefined
              ? "bindToCurrentThread needs an agent running inside a Weave thread."
              : "bindToCurrentThread binds to this thread, which belongs to a different project.",
          );
        }
        // A save keeps a bound thread unless the task goes back to new threads, so this pair
        // would leave runs in the old thread.
        if (
          input.bindToCurrentThread === false &&
          input.freshSession === true &&
          existing.threadId !== null
        ) {
          return yield* failure(
            "invalid_request",
            "To move this task to a new thread with fresh sessions, first unbind it with bindToCurrentThread: false, then set freshSession: true in a second call.",
          );
        }
        const threadId =
          input.bindToCurrentThread === undefined
            ? existing.threadId
            : input.bindToCurrentThread && parent !== undefined
              ? parent.thread.id
              : null;
        if (input.review !== undefined && threadId !== null) {
          return yield* failure("invalid_request", reviewNeedsNoThread);
        }
        if (
          threadId !== null &&
          (input.schedule ?? existing.schedule).type === "once" &&
          (input.schedule !== undefined || input.bindToCurrentThread !== undefined)
        ) {
          return yield* failure("invalid_request", onceInThreadIsWake);
        }
        const modelSelection = yield* resolveScheduledTaskModel(
          existing.projectId,
          existing.modelSelection,
          input.target,
        );
        // Reset the workspace only when the binding flips, so unbinding cannot leave runs in the shared checkout.
        const workspaceStrategy =
          (threadId === null) === (existing.threadId === null)
            ? existing.workspaceStrategy
            : yield* scheduledTaskWorkspaceStrategy(threadId !== null, existing.projectId);
        const upsertInput: ScheduledTaskUpsertInput = {
          id: existing.id,
          title: input.title ?? existing.title,
          prompt: input.prompt ?? existing.prompt,
          enabled: input.enabled ?? existing.enabled,
          schedule: input.schedule ?? existing.schedule,
          projectId: existing.projectId,
          threadId,
          threadMode:
            input.freshSession === undefined && input.bindToCurrentThread === undefined
              ? scheduledTaskThreadMode(existing)
              : (input.freshSession ??
                  (input.bindToCurrentThread !== false &&
                    scheduledTaskThreadMode(existing) === "fresh_session"))
                ? "fresh_session"
                : threadId === null &&
                    (input.bindToCurrentThread === false ||
                      scheduledTaskThreadMode(existing) === "new_thread")
                  ? "new_thread"
                  : "continue",
          workspaceStrategy,
          modelSelection,
          ...(input.review === undefined
            ? {}
            : { agent: reviewAgent(input.review, existing.agent) }),
          runtimeMode: existing.runtimeMode,
          interactionMode: existing.interactionMode,
          ...(input.limits === undefined
            ? {}
            : {
                grant: yield* grantFromLimits(
                  input.limits,
                  existing.grant,
                  existing.projectId,
                  modelSelection,
                ),
              }),
          createdBy: "agent",
          creationSource: existing.creationSource,
        };
        const { task } = yield* scheduledTasks
          .upsert(upsertInput)
          .pipe(
            Effect.mapError((error) =>
              failure("orchestration_error", `Could not update scheduled task: ${error.message}`),
            ),
          );
        return scheduledTaskSummary(task);
      },
    ),
    deleteScheduledTask: Effect.fn("OrchestratorMcpService.deleteScheduledTask")(
      function* (scope, input) {
        const { parent, limits } = yield* loadCaller(scope, ["runs"]);
        const existing = yield* loadScheduledTask(input.scheduledTaskId, limits);
        if (existing.wake === true) {
          return yield* failure(
            "invalid_request",
            ScheduledTaskService.wakeIsNotATask(existing.id),
          );
        }
        yield* assertLiveCallerForOtherProject(scope, parent, existing.projectId);
        yield* scheduledTasks
          .delete({ id: existing.id }, { byAgent: true })
          .pipe(
            Effect.mapError((error) =>
              failure("orchestration_error", `Could not delete scheduled task: ${error.message}`),
            ),
          );
        return { scheduledTaskId: existing.id, deleted: true };
      },
    ),
    setWake: Effect.fn("OrchestratorMcpService.setWake")(function* (scope, input) {
      yield* checkLimits(scope.thread?.threadId, (limits, id) => limits.refuseScheduling(id));
      const { parent } = yield* loadThreadCaller(scope, "set_wake");
      const schedule: ScheduledTaskUpsertInput["schedule"] | undefined =
        input.when === undefined
          ? input.at === undefined
            ? undefined
            : { type: "once", runAt: input.at }
          : input.at === undefined
            ? { type: "interval", everyMs: MIN_SCHEDULED_TASK_INTERVAL_MS, wakeWhen: input.when }
            : undefined;
      if (schedule === undefined) {
        return yield* failure("invalid_request", "Pass exactly one of `at` or `when`.");
      }
      // The wake reports the thread's run status, so it may watch only a thread the caller can read.
      if (input.when?.type === "thread_finished") {
        yield* loadTargetThread(scope, input.when.threadId);
      }
      const commandId =
        input.clientRequestId === undefined
          ? undefined
          : stableCommandId({ scope, requestKey: input.clientRequestId, operation: "set-wake" });
      const { thread } = parent;
      const { task } = yield* scheduledTasks
        .upsert(
          {
            title: input.title ?? titleFromPrompt(input.prompt, "Wake"),
            prompt: input.prompt,
            enabled: true,
            schedule,
            projectId: thread.projectId,
            threadId: thread.id,
            threadMode: "continue",
            workspaceStrategy: { type: "root" },
            modelSelection: thread.modelSelection,
            runtimeMode: thread.runtimeMode,
            interactionMode: thread.interactionMode,
            createdBy: "agent",
            creationSource: "mcp",
            ...(commandId === undefined ? {} : { commandId }),
          },
          { wake: true },
        )
        .pipe(
          Effect.mapError((error) =>
            failure("orchestration_error", `Could not set wake: ${error.message}`),
          ),
        );
      const { tasks } = yield* scheduledTasks
        .list()
        .pipe(
          Effect.mapError((error) =>
            failure("orchestration_error", `Could not load wakes: ${error.message}`),
          ),
        );
      const pending = tasks.filter(
        (other) => other.id !== task.id && isPendingWake(other, parent.thread.id),
      );
      return {
        ...wakeSummary(task),
        pending: pending.map((other) => ({ wakeId: other.id, title: other.title })),
      };
    }),
    cancelWake: Effect.fn("OrchestratorMcpService.cancelWake")(function* (scope, input) {
      const { parent } = yield* loadThreadCaller(scope, "cancel_wake");
      const { tasks } = yield* scheduledTasks
        .list()
        .pipe(
          Effect.mapError((error) =>
            failure("orchestration_error", `Could not load wakes: ${error.message}`),
          ),
        );
      const wakes = tasks.filter(
        (task) =>
          isAgentWake(task) &&
          task.threadId === parent.thread.id &&
          (input.wakeId === undefined || task.id === input.wakeId),
      );
      if (input.wakeId !== undefined && wakes.length === 0) {
        const left = tasks.filter(
          (task) => isAgentWake(task) && task.threadId === parent.thread.id,
        );
        return yield* failure(
          "task_not_found",
          `Wake ${input.wakeId} is not on this thread; it may have fired already. ${
            left.length === 0
              ? "This thread has no wakes."
              : `This thread's wakes: ${left.map(describeWake).join("; ")}.`
          }`,
        );
      }
      yield* Effect.forEach(
        wakes,
        (wake) =>
          scheduledTasks
            .delete({ id: wake.id })
            .pipe(
              Effect.mapError((error) =>
                failure("orchestration_error", `Could not cancel wake: ${error.message}`),
              ),
            ),
        { discard: true },
      );
      return { cancelled: wakes.map((wake) => wake.id) };
    }),
    requestSecret: Effect.fn("OrchestratorMcpService.requestSecret")(function* (scope, input) {
      const { scope: threadScope, parent } = yield* loadThreadCaller(scope, "request_secret");
      const threadId = threadScope.thread.threadId;
      const run = ThreadManagementService.latestActiveRun(parent);
      if (
        run === undefined ||
        run.rootNodeId === null ||
        run.providerInstanceId !== threadScope.thread.providerInstanceId
      ) {
        return yield* failure(
          "parent_not_active",
          "Asking for a secret requires an active run owned by this MCP provider session.",
        );
      }
      // A secret the user already pasted needs no card: it goes straight to a file.
      if (input.value !== undefined) {
        if (input.delivery === "secretRef") {
          return yield* failure(
            "invalid_request",
            'A pasted `value` is saved as a file. Leave out `delivery: "secretRef"`.',
          );
        }
        const file = yield* secretRequests
          .savePasted({
            threadId,
            requestNamespace: scope.requestNamespace,
            requestKey: yield* requestKey(input.clientRequestId),
            value: input.value,
          })
          .pipe(Effect.mapError((error) => failure("orchestration_error", error.message)));
        yield* Effect.annotateCurrentSpan({
          "secret_request.status": "saved_pasted",
        });
        yield* Metrics.increment(Metrics.secretRequestsTotal, {
          status: "saved_pasted",
        });
        return { status: "saved" as const, file };
      }
      const runId = run.id;
      const nodeId = run.rootNodeId;
      const key = yield* requestKey(input.clientRequestId);
      const turnItemId = TurnItemId.make(
        `turn-item:secret-request:${stablePart(threadId)}:${stablePart(key)}`,
      );
      const record = (secretStatus: "pending" | "cancelled") =>
        threadManagement
          .dispatch({
            type: "secret_request.record",
            commandId: stableCommandId({
              scope,
              requestKey: key,
              operation: `secret-${secretStatus}`,
            }),
            threadId: threadId,
            runId,
            nodeId,
            turnItemId,
            label: input.label,
            reason: input.reason,
            ...(input.url === undefined ? {} : { url: input.url }),
            ...(input.placeholder === undefined ? {} : { placeholder: input.placeholder }),
            ...(input.delivery === "file" ? { delivery: "file" as const } : {}),
            secretStatus,
          })
          .pipe(
            Effect.mapError((error) =>
              failure(
                "orchestration_error",
                `Could not record the secret request: ${errorMessage(error)}`,
              ),
            ),
          );
      yield* record("pending");
      // Only this call can hand the agent its ref, so the card must not
      // outlive it: a timeout, a failed wait or an aborted call closes it as
      // cancelled.
      const closeCard = record("cancelled").pipe(
        Effect.catch((error) =>
          Effect.logWarning("Could not close a secret request card", {
            error: error.message,
          }),
        ),
      );

      const answered = yield* Effect.gen(function* () {
        while (true) {
          const projection = yield* threadManagement
            .getThreadRecords(threadId, ["runs", "turnItems"], {
              turnItemTypes: ["secret_request"],
              messageRoles: [],
            })
            .pipe(
              Effect.mapError((error) =>
                failure(
                  "orchestration_error",
                  `Unable to read the secret request: ${errorMessage(error)}`,
                ),
              ),
            );
          const item = projection.turnItems.find((candidate) => candidate.id === turnItemId);
          if (item?.type === "secret_request" && item.secretStatus !== "pending") {
            return item.secretStatus;
          }
          const current = projection.runs.find((candidate) => candidate.id === runId);
          if (
            current === undefined ||
            ThreadManagementService.isTerminalRunStatus(current.status)
          ) {
            yield* record("cancelled");
            return "cancelled" as const;
          }
          yield* Effect.sleep(Duration.millis(SECRET_REQUEST_POLL_INTERVAL_MS));
        }
      }).pipe(
        Effect.timeoutOption(
          Duration.millis(
            Math.min(
              input.timeoutMs ?? DEFAULT_SECRET_REQUEST_TIMEOUT_MS,
              MAX_SECRET_REQUEST_TIMEOUT_MS,
            ),
          ),
        ),
        Effect.onExit((exit) => (Exit.isSuccess(exit) ? Effect.void : closeCard)),
      );
      if (Option.isNone(answered)) yield* closeCard;
      const status = Option.isSome(answered)
        ? answered.value
        : yield* threadManagement
            .getThreadRecords(threadId, ["turnItems"], {
              turnItemTypes: ["secret_request"],
              messageRoles: [],
            })
            .pipe(
              Effect.map((records) => {
                const item = records.turnItems.find((candidate) => candidate.id === turnItemId);
                return item?.type === "secret_request" &&
                  (item.secretStatus === "saved" || item.secretStatus === "declined")
                  ? item.secretStatus
                  : ("timed_out" as const);
              }),
              Effect.orElseSucceed(() => "timed_out" as const),
            );
      yield* Effect.annotateCurrentSpan({ "secret_request.status": status });
      yield* Metrics.increment(Metrics.secretRequestsTotal, { status });
      if (status !== "saved") return { status, note: SECRET_REQUEST_UNSAVED_NOTE[status] };
      if (input.delivery === "file") {
        const file = yield* secretRequests
          .saveToFile({ threadId, turnItemId })
          .pipe(Effect.mapError((error) => failure("orchestration_error", error.message)));
        return { status, file };
      }
      const secretRef = yield* secretRequests.savedRef({
        threadId: threadId,
        turnItemId,
      });
      if (Option.isNone(secretRef)) {
        return yield* failure(
          "orchestration_error",
          "The user saved the secret, but it could not be read. Ask again with a new clientRequestId.",
        );
      }
      return { status, secretRef: secretRef.value };
    }),

    capabilities: Effect.fn("OrchestratorMcpService.capabilities")(function* (scope, input = {}) {
      const { parent, limits } = yield* loadCaller(scope, []);
      const providers = yield* loadProviders;
      const orchestrationCapableInstanceIds = yield* loadOrchestrationCapableInstanceIds();
      const settings = yield* serverSettings.settingsOfCaller.pipe(
        Effect.mapError(() => failure("orchestration_error", "Unable to read server settings.")),
      );
      const inherited = parent?.thread.modelSelection;
      const searchTerms = input.search?.toLowerCase().split(/\s+/).filter(Boolean) ?? [];
      return {
        parentThreadId: parent?.thread.id ?? null,
        inheritedProviderInstanceId: inherited?.instanceId ?? null,
        inheritedModel: inherited?.model ?? null,
        inheritedOptions:
          knownOptions(
            inherited?.options,
            providers
              .find((provider) => provider.instanceId === inherited?.instanceId)
              ?.models.find((model) => model.slug === inherited?.model)?.capabilities
              ?.optionDescriptors,
          ) ?? [],
        runtimeMode: limits.runtimeMode,
        interactionMode: limits.interactionMode,
        providers: providers.map((provider) => {
          // Snapshots list instances any project enables; delegate_task checks the caller's project.
          const enabledForCaller =
            parent === undefined ||
            resolveProjectProviderInstanceEnabled(
              settings,
              parent.thread.projectId,
              provider.instanceId,
            );
          const constraints = providerConstraints(
            enabledForCaller ? provider : { ...provider, enabled: false },
            orchestrationCapableInstanceIds.has(provider.instanceId),
          );
          const { listed, omitted } = listCapabilityModels({
            provider,
            preferences: settings.providerModelPreferences?.[provider.instanceId],
            searchTerms,
            isPinned: (model) =>
              model.isCustom ||
              (inherited?.instanceId === provider.instanceId && inherited.model === model.slug) ||
              (settings.favorites ?? []).some(
                (favorite) =>
                  favorite.provider === provider.instanceId && favorite.model === model.slug,
              ),
          });
          return {
            providerInstanceId: provider.instanceId,
            driverKind: provider.driver,
            displayName: provider.displayName ?? null,
            models: listed.map((model) => {
              const options = model.capabilities?.optionDescriptors ?? [];
              return {
                id: model.slug,
                ...(model.name.toLowerCase() === model.slug.toLowerCase()
                  ? {}
                  : { label: model.name }),
                ...(options.length === 0 ? {} : { options: options.map(capabilityModelOption) }),
              };
            }),
            ...(omitted === 0 ? {} : { omittedModels: omitted }),
            ...(provider.supportedRuntimeModes === undefined ||
            provider.supportedRuntimeModes.length === 0
              ? {}
              : { runtimeModes: [...provider.supportedRuntimeModes] }),
            canRunChildTask: constraints.length === 0,
            canRunCrossProviderChildTask: constraints.length === 0,
            constraints: [...constraints],
          };
        }),
        features: {
          appOwnedSubagents: true,
          asyncPolling: true,
          cancellation: true,
          batchThreadCreation: true,
          threadManagement: true,
          incrementalThreadRead: true,
          scheduledTasks: true,
          maxBatchThreads: 20,
        },
      };
    }),
    delegateTask: Effect.fn("OrchestratorMcpService.delegateTask")(function* (callerScope, input) {
      const environmentId =
        input.target === undefined
          ? undefined
          : PeerForwarding.remoteTarget(callerScope, input.target.environmentId);
      if (input.target !== undefined && environmentId !== undefined) {
        yield* requireCapability(callerScope);
        if (input.goalId !== undefined) {
          return yield* failure(
            "invalid_request",
            "A goal helper must run in the same environment as its arc.",
          );
        }
        const scope = yield* requireThreadScope(callerScope, "delegate_task");
        if (input.context !== undefined) {
          return yield* failure(
            "invalid_request",
            "A task in a linked environment starts fresh: conversation context does not leave this environment. Omit context, or describe what the child needs in the task.",
          );
        }
        // Its spend there would not count toward a limited automation's budget.
        yield* checkLimits(scope.thread.threadId, (limits, id) =>
          limits.refuseOutside(id, "delegate to a linked environment"),
        );
        // The task's child runs as an ordinary thread there; this thread keeps the task.
        const { taskId } = yield* remoteDelegation.delegate(scope, {
          ...input,
          task: yield* withParentPreamble(scope.thread.threadId, input.task),
          target: { ...input.target, environmentId },
        });
        return yield* input.mode === "wait"
          ? awaitTask(scope, taskId, taskId, input.timeoutMs)
          : readTask(scope, taskId, false, true);
      }
      const { scope, parent } = yield* loadThreadCaller(callerScope, "delegate_task");
      if (
        input.target?.projectId !== undefined &&
        input.target.projectId !== parent.thread.projectId
      ) {
        return yield* failure(
          "invalid_request",
          "A local task runs in this thread's project. Omit target.projectId, or pass target.environmentId to run it in that environment's project.",
        );
      }
      const parentRun = parent.runs
        .filter(ThreadManagementService.isActiveRun)
        .toSorted((left, right) => right.ordinal - left.ordinal)[0];
      if (
        parentRun === undefined ||
        parentRun.rootNodeId === null ||
        parentRun.providerInstanceId !== scope.thread.providerInstanceId
      ) {
        return yield* failure(
          "parent_not_active",
          "Delegated tasks require an active run owned by this MCP provider session.",
        );
      }
      const providers = yield* loadProviders;
      const key = yield* requestKey(input.clientRequestId);
      const commandId = stableCommandId({
        scope,
        requestKey: key,
        operation: "delegate-task",
      });
      const isRetryOfAcceptedDelegation = yield* threadManagement.hasReceipt(commandId);
      if (input.goalId !== undefined && !isRetryOfAcceptedDelegation) {
        yield* assertNotLinked(
          { scope, caller: parent.thread },
          "assign a goal in this environment",
        );
        const groups = yield* requireGroups;
        yield* groups
          .validateGoalAssignment(input.goalId)
          .pipe(
            Effect.mapError((cause) =>
              failure(
                cause.reason === "storage" ? "orchestration_error" : "invalid_request",
                cause.message,
              ),
            ),
          );
      }
      const target = yield* resolveTargetRechecking({
        parent,
        target: input.target,
        providers,
        skipProjectEnablementFilter: isRetryOfAcceptedDelegation,
      });
      const runtimeMode = yield* resolveRuntimeMode(
        parent.thread.runtimeMode,
        input.runtimeMode,
        target,
      );
      const interactionMode = yield* resolveInteractionMode(
        parent.thread.interactionMode,
        input.interactionMode,
      );
      if (!isRetryOfAcceptedDelegation) {
        yield* admitSubagent(scope.thread.threadId, target.modelSelection);
      }
      let isolation: { readonly base: string; readonly xwing: boolean } | undefined;
      if (input.isolation === "worktree" && !isRetryOfAcceptedDelegation) {
        const worktreeProvider = yield* readWorktreeProvider(serverSettings);
        if (worktreeProvider === "off") {
          return yield* failure(
            "invalid_request",
            `Cannot start the requested isolated child under the \`worktreeProvider\` server setting (${worktreeProvider}). To allow isolated delegation, select Weave worktrees or Xwing environments in Settings → Worktrees.`,
          );
        }
        const project = yield* requireProject(parent.thread.projectId);
        const base = yield* gitDriver
          .resolveCommit({
            cwd: parent.thread.worktreePath ?? project.workspaceRoot,
            revision: "HEAD",
          })
          .pipe(
            Effect.mapError(() =>
              failure("invalid_request", "Unable to resolve the parent checkout commit."),
            ),
          );
        // Launch preparation creates the worktree from the project root, so a
        // parent checkout in another repository (such as a Git folder inside
        // Scratch) would hand it a commit it cannot find.
        if (parent.thread.worktreePath !== null) {
          yield* gitDriver
            .resolveCommit({
              cwd: project.workspaceRoot,
              revision: base.commitSha,
            })
            .pipe(
              Effect.mapError(() =>
                failure(
                  "invalid_request",
                  `Isolation "worktree" creates the child checkout in project "${project.title}" (${project.workspaceRoot}), which does not contain the parent checkout's commit. Use isolation "shared" to work in the parent's checkout.`,
                ),
              ),
            );
        }
        isolation = { base: base.commitSha, xwing: worktreeProvider === "xwing" };
      }
      const context =
        input.context === undefined
          ? undefined
          : yield* resolveTaskContext(scope, parent, input.context, isolation?.base);
      const task = [
        taskPrompt({
          ...input,
          task: yield* withParentPreamble(scope.thread.threadId, input.task),
        }),
        ...(context === undefined ? [] : [context.note]),
      ].join("\n\n");
      // Prepared after every read that can fail the task, so a refusal leaves no environment.
      const childEnvironment = isolation?.xwing
        ? yield* prepareChildEnvironment({
            projectId: parent.thread.projectId,
            childThreadId: IdAllocator.derive.delegatedTaskThread({ commandId }),
            commandId,
            title: input.title ?? input.task,
            baseRef: isolation.base,
          })
        : undefined;
      const workspaceStrategy: OrchestrationV2ThreadLaunchWorkspaceStrategy | undefined =
        childEnvironment?.workspace.workspaceStrategy ??
        (isolation === undefined
          ? undefined
          : { type: "worktree", baseRef: isolation.base, startFromOrigin: false });
      const withContextNote = (
        response: OrchestratorMcpDelegateTaskResult,
      ): OrchestratorMcpDelegateTaskResult =>
        context === undefined || response.context === undefined
          ? response
          : { ...response, context: { ...response.context, changesSincePoint: context.note } };
      // ThreadManagementService.dispatch is the chokepoint for this command
      // type's own enablement check, using the same command id and its
      // receipt-replay exemption, so no separate assert runs here.
      const dispatch = threadManagement.dispatch({
        type: "delegated_task.request",
        createdBy: "agent",
        creationSource: "mcp",
        commandId,
        parentThreadId: scope.thread.threadId,
        ...(input.goalId === undefined ? {} : { goalId: input.goalId }),
        parentRunId: parentRun.id,
        parentNodeId: parentRun.rootNodeId,
        task,
        ...(input.title === undefined ? {} : { title: input.title }),
        modelSelection: target.modelSelection,
        runtimeMode,
        interactionMode,
        ...(workspaceStrategy === undefined ? {} : { workspaceStrategy }),
        ...(childEnvironment === undefined
          ? {}
          : { developmentEnvironment: childEnvironment.workspace.developmentEnvironment }),
        ...(context === undefined ? {} : { contextSource: context.contextSource }),
        // Async delegations wake the parent on every child terminal; wait
        // delegations deliver through the blocking tool call until `awaitTask`
        // gives up the wait (timeout, cancelled call) and upgrades the wake.
        completionWake: input.mode === "wait" ? "settled_only" : "always",
        ...(input.group === undefined ? {} : { completionGroup: input.group }),
        ...storedDelegateRole(input.role),
      });
      const result = yield* (
        childEnvironment === undefined ? dispatch : childEnvironment.bind(dispatch)
      ).pipe(
        Effect.mapError((error) =>
          error._tag === "ThreadManagementProviderInstanceDisabledError"
            ? threadManagementFailure(error)
            : error._tag === "OrchestratorCommandRejectedError" && isGroupError(error.cause)
              ? failure("invalid_request", error.cause.message)
              : failure(
                  "orchestration_error",
                  `Unable to create delegated task: ${userFacingDispatchErrorMessage(error) ?? errorMessage(error)}`,
                ),
        ),
      );
      const taskEvent = result.storedEvents.find(
        (stored) =>
          stored.event.type === "subagent.updated" && stored.event.payload.origin === "app_owned",
      );
      if (taskEvent?.event.type !== "subagent.updated") {
        return yield* failure(
          "orchestration_error",
          "Delegated task command did not produce a task projection.",
        );
      }
      const taskId = taskEvent.event.payload.id;
      const childThreadId = taskEvent.event.payload.childThreadId;
      const childRunEvent = result.storedEvents.find(
        (stored) => stored.event.type === "run.created" && stored.event.threadId === childThreadId,
      );
      if (
        childThreadId !== null &&
        childRunEvent?.event.type === "run.created" &&
        childRunEvent.event.payload.workspacePreparation !== undefined
      ) {
        yield* threadLaunch.prepareRun(
          { commandId, threadId: childThreadId, runId: childRunEvent.event.payload.id },
          result.sequence,
        );
      }

      return withContextNote(
        yield* input.mode === "wait"
          ? awaitTask(scope, taskId, key, input.timeoutMs)
          : readTask(scope, taskId, false, true),
      );
    }),
    taskProgress: Effect.fn("OrchestratorMcpService.taskProgress")(function* (callerScope, taskId) {
      const scope = yield* requireThreadScope(callerScope, "task_progress");
      return (yield* readTaskSnapshot(scope, taskId, false, false, "task-progress", true)).progress;
    }),
    taskStatus: Effect.fn("OrchestratorMcpService.taskStatus")(function* (callerScope, taskId) {
      const scope = yield* requireThreadScope(callerScope, "task_status");
      return yield* readTask(scope, taskId, false, true);
    }),
    cancelTask: Effect.fn("OrchestratorMcpService.cancelTask")(function* (callerScope, request) {
      const scope = yield* requireThreadScope(callerScope, "task_cancel");
      const current = yield* readTask(scope, request.taskId);
      const input = { ...request, taskId: current.taskId };
      const childThreadId = current.childThreadId;
      if (childThreadId === null) {
        // The task runs in a linked environment: its thread there is stopped through the link.
        const subagents = yield* loadTasks(scope.thread.threadId, [input.taskId]);
        const remoteTask = subagents.find(
          (task) =>
            task.id === input.taskId &&
            task.origin === "app_owned" &&
            task.remoteChild !== undefined,
        );
        if (remoteTask === undefined) {
          return yield* failure("task_not_found", "No task of yours has this ID.");
        }
        return yield* remoteDelegation.cancel(scope, remoteTask, input);
      }
      const key = yield* requestKey(input.clientRequestId);
      const parentProjection = yield* loadThreadRecords(scope.thread.threadId, []);
      // Cancelling stops the child and every task under it, each a write to a
      // thread its user may have raised above the parent's modes since it was
      // delegated. All of them are checked before anything is stopped.
      const assertStoppable = Effect.fn("OrchestratorMcpService.assertStoppable")(function* (
        threadId: ThreadId,
      ): Effect.fn.Return<void, OrchestratorMcpFailure> {
        const shell = yield* threadManagement
          .getThreadShell(threadId)
          .pipe(Effect.mapError(threadManagementFailure));
        if (shell !== null && shell.deletedAt === null) {
          yield* resolveRuntimeMode(parentProjection.thread.runtimeMode, shell.runtimeMode);
          yield* resolveInteractionMode(
            parentProjection.thread.interactionMode,
            shell.interactionMode,
          );
        }
        const childThreadIds = yield* threadManagement
          .listAppOwnedChildThreadIds(threadId)
          .pipe(Effect.mapError(threadManagementFailure));
        for (const childThreadId of childThreadIds) {
          yield* assertStoppable(childThreadId);
        }
      });
      yield* assertStoppable(childThreadId);
      const parentTask = (yield* loadTasks(scope.thread.threadId, [input.taskId])).find(
        (task) => task.id === input.taskId && task.origin === "app_owned",
      );
      const disposeCompletionDelivery =
        parentTask?.completionDelivery?.state === "disposed"
          ? Effect.void
          : threadManagement
              .dispatch({
                type: "delegated_task.completion-delivery.dispose",
                commandId: stableCommandId({
                  scope,
                  requestKey: key,
                  operation: "cancel-task-completion-delivery",
                }),
                parentThreadId: scope.thread.threadId,
                taskId: input.taskId,
              })
              .pipe(
                Effect.asVoid,
                Effect.mapError((error) =>
                  failure(
                    "orchestration_error",
                    `Unable to dispose delegated task ${input.taskId} completion delivery: ${userFacingDispatchErrorMessage(error) ?? errorMessage(error)}`,
                  ),
                ),
              );
      const stopChild = Effect.gen(function* () {
        const commandId = stableCommandId({
          scope,
          requestKey: key,
          operation: "cancel-task",
        });
        const reason = agentStopReason(input.reason);
        const command = {
          type: "thread.stop" as const,
          commandId,
          threadId: childThreadId,
          stopDelegatedTasks: false,
          reason,
        };
        yield* threadManagement
          .cancelDelegatedTask({
            parentThreadId: scope.thread.threadId,
            taskId: input.taskId,
            command,
            stopDescendants: (remoteDispatch) =>
              threadManagement.stopDelegatedTasks({
                threadId: childThreadId,
                commandId,
                reason,
                remoteDispatch,
              }),
          })
          .pipe(
            Effect.mapError((error) =>
              failure(
                "task_not_cancellable",
                `Unable to stop delegated task ${input.taskId}: ${userFacingDispatchErrorMessage(error) ?? errorMessage(error)}`,
              ),
            ),
          );
        const stopped = yield* threadManagement
          .getThreadRecords(childThreadId, ["runs"])
          .pipe(Effect.mapError(threadManagementFailure));
        for (const run of stopped.runs) {
          if (
            run.status !== "queued" ||
            (run.delegatedTaskId !== input.taskId && run.id !== current.childRunId)
          )
            continue;
          // Stop preserves the queue for Resume. Cancelling a task must also
          // remove that task's queued turn, including a previously held one.
          yield* threadManagement
            .dispatch({
              type: "queued-run.cancel",
              commandId: stableCommandId({
                scope,
                requestKey: key,
                operation: `cancel-task-queued-run:${run.id}`,
              }),
              threadId: childThreadId,
              runId: run.id,
            })
            .pipe(Effect.mapError(threadManagementFailure));
        }
      });
      // Checked above; a user raising one of these threads meanwhile is
      // caught again under that thread's lock, which leaves it running.
      const refused = yield* Ref.make<DispatchModeRefusal | undefined>(undefined);
      const stopWithinLimit = stopChild.pipe(
        Effect.provideService(DispatchModeLimit, {
          runtimeMode: parentProjection.thread.runtimeMode,
          interactionMode: parentProjection.thread.interactionMode,
          refused,
        }),
        Effect.catch((error) =>
          Effect.flatMap(Ref.get(refused), (refusal) =>
            Effect.fail(
              refusal === undefined
                ? error
                : failure(
                    refusal.mode === "runtime"
                      ? "runtime_mode_escalation_denied"
                      : "interaction_mode_escalation_denied",
                    `Thread ${refusal.threadId} now runs in ${refusal.runtimeMode}/${refusal.interactionMode} mode, above this thread's; its user changed it while the task was being cancelled.`,
                  ),
            ),
          ),
        ),
      );
      // A follow-up that lost its child run stays running on the parent, while its
      // status here comes from the child's last run. Stop on the parent cancels that task.
      const cancelOrphan = Effect.gen(function* () {
        if (parentTask?.runId == null || !isOrchestrationV2WorkActive(parentTask.status))
          return false;
        yield* threadManagement.dispatch({
          type: "subagent.stop",
          commandId: stableCommandId({
            scope,
            requestKey: key,
            operation: "cancel-task-orphan",
          }),
          threadId: scope.thread.threadId,
          runId: parentTask.runId,
          subagentId: parentTask.id,
        });
        const { subagents } = yield* threadManagement.getThreadRecords(
          scope.thread.threadId,
          ["subagents"],
          { subagentIds: [input.taskId] },
        );
        return subagents.some((task) => task.id === input.taskId && task.status === "cancelled");
      }).pipe(Effect.mapError(threadManagementFailure));
      if (isTerminalTaskStatus(current.status)) {
        // The child can still run work for another turn, so it is stopped either way.
        yield* stopWithinLimit;
        const cancelled = yield* cancelOrphan;
        yield* disposeCompletionDelivery;
        return {
          taskId: input.taskId,
          status: cancelled ? "cancelled" : current.status,
        } satisfies OrchestratorMcpTaskCancelResult;
      }
      const child = yield* loadThreadRecords(childThreadId, ["runs"]);
      if (
        current.workState !== "waiting_for_children" &&
        ThreadManagementService.latestActiveRun(child) === undefined &&
        !child.runs.some(
          (run) =>
            run.checkpointPending === true ||
            (run.status === "queued" &&
              (run.delegatedTaskId === input.taskId || run.id === current.childRunId)),
        )
      ) {
        if (yield* cancelOrphan) return { taskId: input.taskId, status: "cancelled" };
        return yield* failure(
          "task_not_cancellable",
          `Delegated task ${input.taskId} has no interruptible child run.`,
        );
      }
      yield* stopWithinLimit;
      yield* disposeCompletionDelivery.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestrator-mcp.cancel-task.delivery-dispose-failed", {
            taskId: input.taskId,
            cause,
          }),
        ),
      );
      return {
        taskId: input.taskId,
        status: "cancel_requested",
      };
    }),
    createThreads: Effect.fn("OrchestratorMcpService.createThreads")(
      function* (callerScope, input) {
        const { scope, parent } = yield* loadThreadCaller(callerScope, "create_threads");
        yield* checkLimits(scope.thread.threadId, (limits, id) =>
          limits.refuseOutside(id, "start new threads"),
        );
        const parentRun = ThreadManagementService.latestActiveRun(parent);
        if (
          parentRun === undefined ||
          parentRun.rootNodeId === null ||
          parentRun.providerInstanceId !== scope.thread.providerInstanceId
        ) {
          return yield* failure(
            "parent_not_active",
            "Thread creation requires an active run owned by this MCP provider session.",
          );
        }
        const parentNodeId = parentRun.rootNodeId;
        const providers = yield* loadProviders;
        const key = yield* requestKey(input.clientRequestId);
        const created = yield* Effect.forEach(
          input.threads,
          (request, index) =>
            Effect.gen(function* () {
              const commandId = stableCommandId({
                scope,
                requestKey: key,
                operation: "create-thread",
                index,
              });
              const threadId = stableThreadId({
                scope,
                requestKey: key,
                index,
              });
              const isRetryOfAcceptedCreation = yield* threadManagement.hasReceipt(commandId);
              const committedThread = isRetryOfAcceptedCreation
                ? yield* threadManagement
                    .getThreadShell(threadId)
                    .pipe(Effect.mapError(threadManagementFailure))
                : null;
              const target = yield* resolveTargetRechecking({
                parent,
                target:
                  committedThread === null
                    ? request.target
                    : {
                        ...request.target,
                        providerInstanceId: committedThread.modelSelection.instanceId,
                      },
                providers,
                skipProjectEnablementFilter: isRetryOfAcceptedCreation,
              });
              const runtimeMode = yield* resolveRuntimeMode(
                parent.thread.runtimeMode,
                request.runtimeMode,
                target,
              );
              const interactionMode = yield* resolveInteractionMode(
                parent.thread.interactionMode,
                request.interactionMode,
              );
              yield* assertTargetEnabledForProject(parent, commandId, target);
              const title = threadTitle({
                parentTitle: parent.thread.title,
                prompt: request.prompt,
                title: request.title,
                index,
              });
              const initialMessage =
                request.prompt === undefined
                  ? undefined
                  : {
                      senderThreadId: scope.thread.threadId,
                      origin: {
                        kind: "thread" as const,
                        event: "message" as const,
                        reply: "not expected" as const,
                        title: parent.thread.title,
                        threadId: parent.thread.id,
                        environmentId: scope.environmentId,
                      },
                      messageId: stableMessageId({
                        scope,
                        requestKey: key,
                        index,
                      }),
                      text: request.prompt,
                      attachments: [],
                    };
              const created = yield* threadManagement
                .dispatch({
                  type: "thread.create",
                  createdBy: "agent",
                  creationSource: "mcp",
                  commandId,
                  threadId,
                  projectId: parent.thread.projectId,
                  title,
                  modelSelection: target.modelSelection,
                  runtimeMode,
                  interactionMode,
                  branch: parent.thread.branch,
                  worktreePath: parent.thread.worktreePath,
                  ...(parent.thread.toolOverrides === undefined
                    ? {}
                    : { toolOverrides: parent.thread.toolOverrides }),
                  ...(parent.thread.linkOrigin === undefined
                    ? {}
                    : { linkOrigin: parent.thread.linkOrigin }),
                  ...(initialMessage === undefined ? {} : { initialMessage }),
                })
                .pipe(
                  Effect.mapError((error) =>
                    failure(
                      "orchestration_error",
                      `Unable to create thread ${index + 1}: ${userFacingDispatchErrorMessage(error) ?? errorMessage(error)}`,
                    ),
                  ),
                );
              // A receipt can appear after target resolution; use the committed thread's selection.
              const resolvedModelSelection = (yield* threadManagement
                .getThreadRecords(threadId, [])
                .pipe(Effect.mapError(threadManagementFailure))).thread.modelSelection;
              // A replayed creation that carried no prompt has no run yet.
              if (
                initialMessage !== undefined &&
                !created.storedEvents.some(({ event }) => event.type === "run.created")
              ) {
                yield* threadManagement
                  .dispatch({
                    ...initialMessage,
                    type: "message.dispatch",
                    createdBy: "agent",
                    creationSource: "mcp",
                    commandId: stableCommandId({
                      scope,
                      requestKey: key,
                      operation: "dispatch-thread",
                      index,
                    }),
                    threadId,
                    modelSelection: resolvedModelSelection,
                    dispatchMode: { type: "start_immediately" },
                  })
                  .pipe(
                    Effect.mapError((error) =>
                      error._tag === "ThreadManagementProviderInstanceDisabledError"
                        ? threadManagementFailure(error)
                        : failure(
                            "orchestration_error",
                            `Unable to start thread ${index + 1}: ${userFacingDispatchErrorMessage(error) ?? errorMessage(error)}`,
                          ),
                    ),
                  );
              }
              const projection = yield* loadThreadRecords(threadId, ["runs"]);
              const run = projection.runs.at(-1);
              yield* threadManagement
                .dispatch({
                  type: "thread.created.record",
                  commandId: stableCommandId({
                    scope,
                    requestKey: key,
                    operation: "record-created-thread",
                    index,
                  }),
                  parentThreadId: scope.thread.threadId,
                  parentRunId: parentRun.id,
                  parentNodeId,
                  targetThreadId: threadId,
                  targetRunId: run?.id ?? null,
                })
                .pipe(
                  Effect.mapError((error) =>
                    failure(
                      "orchestration_error",
                      `Unable to record thread ${index + 1} in the parent timeline: ${userFacingDispatchErrorMessage(error) ?? errorMessage(error)}`,
                    ),
                  ),
                );
              return {
                threadId,
                link: formatThreadLink(
                  { environmentId: scope.environmentId, threadId },
                  projection.thread.title,
                ),
                runId: run?.id ?? null,
                status: run?.status ?? "idle",
                title: projection.thread.title,
                createdBy: projection.thread.createdBy,
                creationSource: projection.thread.creationSource,
                providerInstanceId: resolvedModelSelection.instanceId,
                model: resolvedModelSelection.model,
              } satisfies OrchestratorMcpCreatedThread;
            }),
          { concurrency: 1 },
        );
        return { threads: created };
      },
    ),
    listThreads: Effect.fn("OrchestratorMcpService.listThreads")(function* (scope, input) {
      const { parent } = yield* loadCaller(scope, []);
      const projectId = input.allProjects
        ? null
        : yield* resolveProjectTarget(
            parent,
            input.projectId,
            "Pass projectId, or allProjects: true for every project. This MCP client is not running inside a Weave thread.",
          );
      if (!input.allProjects && input.projectId !== undefined) {
        yield* requireProject(input.projectId);
      }
      const listFailure = (error: unknown) =>
        failure("orchestration_error", `Unable to list threads: ${errorMessage(error)}`);
      const projectThreads = yield* threadManagement
        .listProjectThreads({
          projectId: projectId ?? undefined,
          includeSubagents: input.includeSubagents !== false,
        })
        .pipe(Effect.mapError(listFailure));
      const nowMs = yield* Clock.currentTimeMillis;
      // An empty list is no filter: clients that fill every optional field send `[]`.
      const statuses =
        input.statuses === undefined || input.statuses.length === 0
          ? null
          : new Set(input.statuses);
      const titleContains = input.titleContains?.toLocaleLowerCase();
      const matchingTitle = projectThreads.filter(
        (thread) =>
          titleContains === undefined || thread.title.toLocaleLowerCase().includes(titleContains),
      );
      const candidates = matchingTitle
        .filter(
          (thread) =>
            input.settled === undefined || threadSettlement(thread).settled === input.settled,
        )
        // Only a snooze that ends later can hold, so the rest skip building a shell.
        .filter(
          (thread) =>
            input.snoozed !== true ||
            (thread.snoozedUntil != null && DateTime.toEpochMillis(thread.snoozedUntil) > nowMs),
        );
      // Shells are the costly part, so build them only for the threads the page needs.
      const shellsOf = (threads: ReadonlyArray<{ readonly id: ThreadId }>) =>
        threads.length === 0
          ? Effect.succeed([])
          : threadManagement
              .getShellSnapshot({ location: "active", threadIds: threads.map(({ id }) => id) })
              .pipe(
                Effect.map((snapshot) => {
                  const shellsById = new Map(snapshot.threads.map((shell) => [shell.id, shell]));
                  return threads.flatMap(({ id }) => shellsById.get(id) ?? []);
                }),
                Effect.mapError(listFailure),
                actingFor(theServer("builds rows for a list that holds only the caller's profile")),
              );
      const cursor = input.cursor ?? 0;
      const limit = input.limit ?? DEFAULT_THREAD_LIST_LIMIT;
      let page: ReadonlyArray<OrchestrationV2ThreadShell>;
      let total: number;
      if (statuses === null && input.snoozed === undefined) {
        total = candidates.length;
        page = yield* shellsOf(candidates.slice(cursor, cursor + limit));
      } else {
        // Status and snooze state are derived from the shell.
        const filtered = (yield* shellsOf(candidates))
          .filter((thread) => statuses === null || statuses.has(listedThreadStatus(thread)))
          .filter(
            (thread) => input.snoozed === undefined || isSnoozed(thread, nowMs) === input.snoozed,
          );
        total = filtered.length;
        page = filtered.slice(cursor, cursor + limit);
      }
      const nextCursor = cursor + limit < total ? cursor + limit : null;
      return {
        projectId,
        currentThreadId: parent?.thread.id ?? null,
        threads: page.map((shell) => listItemFromShell(scope, shell, nowMs)),
        ...(input.settled === false && input.includeSubagents !== false
          ? {
              hiddenSettledDelegates: matchingTitle.filter(
                (thread) => isDelegatedAppThread(thread) && threadSettlement(thread).settled,
              ).length,
            }
          : {}),
        nextCursor,
        total,
      } satisfies OrchestratorMcpThreadListResult;
    }),
    listGroups: Effect.fn("OrchestratorMcpService.listGroups")(function* (scope, input) {
      const { parent } = yield* loadCaller(scope, input.groupId === undefined ? [] : ["runs"]);
      const service = yield* requireGroups;
      if (input.groupId !== undefined) {
        if (
          input.goalId !== undefined ||
          input.history !== undefined ||
          input.leadThreadId !== undefined
        )
          return yield* failure("invalid_request", "Use groupId on its own.");
        if (parent === undefined)
          return yield* failure("target_required", "Read document links from a Weavewing thread.");
        yield* assertNotLinked(
          { scope, caller: parent.thread },
          "read arc and goal document links",
        );
        const snapshot = yield* service
          .list(parent.thread.id, true)
          .pipe(Effect.mapError(threadManagementFailure));
        const group = snapshot.groups.find(({ id }) => id === input.groupId);
        if (
          group === undefined ||
          group.kind === "group" ||
          group.homeProject.environmentId !== scope.environmentId ||
          group.homeProject.projectId !== parent.thread.projectId ||
          !(
            snapshot.memberships.some(
              ({ groupId, relation }) => groupId === group.id && relation === "member",
            ) ||
            (group.kind === "initiative" &&
              (yield* readsDocumentsThroughGoal(parent.thread, group.id, scope.environmentId)))
          )
        )
          return yield* failure(
            "invalid_request",
            "The arc or goal is outside this thread's document scope.",
          );
        const links = group.documentLinks ?? [];
        const documents = attachedDocuments;
        const context =
          documents === undefined || links.length === 0
            ? undefined
            : yield* documentScope(parent).pipe(Effect.orElseSucceed(() => undefined));
        const metadata =
          context === undefined || documents === undefined
            ? []
            : yield* documents.summaryMetadata({
                ...context,
                thread: { threadId: parent.thread.id, environmentId: scope.environmentId },
                projection: snapshot,
                groupId: group.id,
              });
        return {
          groups: [summarizeGroup(group)],
          documentLinks: metadata.length ? metadata : links,
        };
      }
      if (input.goalId !== undefined) {
        if (input.history !== undefined || input.leadThreadId !== undefined)
          return yield* failure("invalid_request", "Use goalId on its own.");
        const goal = yield* service
          .goal(input.goalId)
          .pipe(Effect.mapError(threadManagementFailure));
        if (goal === undefined)
          return yield* failure("invalid_request", "The goal was not found in this environment.");
        const standing = yield* service
          .goalStanding(goal)
          .pipe(Effect.mapError(threadManagementFailure));
        const lanes = Option.isSome(goalLanes)
          ? yield* goalLanes.value.read.pipe(
              Effect.mapError(threadManagementFailure),
              actingFor(
                theServer("reads every goal's standing to show that of one the caller sees"),
              ),
            )
          : undefined;
        const stoppedAt = lanes?.goals.find(({ goalId }) => goalId === goal.id)?.stoppedAt;
        const planned = yield* service
          .plannedPhases(goal)
          .pipe(Effect.mapError(threadManagementFailure));
        return {
          groups: [summarizeGroup(goal)],
          ...(planned.length > 0 && { planned }),
          ...(goal.status === "blocked" && { whenWaitIsOver: GOAL_WAIT_OVER_HINT }),
          standing:
            stoppedAt === undefined
              ? standing
              : `The user stopped its helpers at ${stoppedAt}. Nobody has gone on since.\n${standing}`,
          notes: goal.notes,
          ...shownTrackerLinks(goal),
          decisions: goal.decisions ?? [],
          checks: goal.checks ?? [],
          ...(goal.sourceCheckSnapshots?.length && {
            sourceCheckSnapshots: goal.sourceCheckSnapshots,
          }),
        };
      }
      if (input.history !== undefined || input.leadThreadId !== undefined) {
        const history =
          input.history === undefined
            ? undefined
            : yield* service.history(input.history).pipe(Effect.mapError(threadManagementFailure));
        const openGoals =
          input.leadThreadId === undefined
            ? undefined
            : yield* service
                .openGoals(input.leadThreadId)
                .pipe(Effect.mapError(threadManagementFailure));
        return {
          groups: openGoals?.map(({ goal }) => summarizeGroup(goal)) ?? [],
          ...(history === undefined ? {} : { history }),
          ...(openGoals === undefined
            ? {}
            : {
                openGoals: openGoals.map(
                  ({
                    goal: {
                      decisions: _decisions,
                      checks: _checks,
                      sourceCheckSnapshots: _snapshots,
                      plan: _plan,
                      ...goal
                    },
                    memberships,
                  }) => ({
                    goal,
                    memberships,
                  }),
                ),
              }),
        };
      }
      const snapshot = yield* service.list().pipe(Effect.mapError(threadManagementFailure));
      return { groups: snapshot.groups.map(summarizeGroup) };
    }),
    goalPlan: Effect.fn("OrchestratorMcpService.goalPlan")(function* (scope, input) {
      const service = yield* requireGroups;
      const { parent } = yield* loadCaller(scope, ["runs"]);
      yield* assertNotLinked({ scope, caller: parent?.thread }, "change this environment's goals");
      if (parent === undefined || scope.thread === undefined)
        return yield* failure("target_required", "Run this action from a Weavewing thread.");
      yield* assertLiveCaller(scope, parent);
      const phases = input.phases.map((phase) => ({ ...phase, name: phase.name.trim() }));
      if (
        phases.length > MAX_GOAL_PLANNED_PHASES ||
        phases.some(({ name }) => name === "" || name.length > 40)
      )
        return yield* failure(
          "invalid_request",
          `Plan at most ${MAX_GOAL_PLANNED_PHASES} phases, each with a name of at most 40 characters.`,
        );
      const { replacedPlan } = yield* service
        .dispatch(
          {
            commandId: CommandId.make(`goal-plan:${yield* random.uuidV4()}`),
            commands: [
              {
                type: "group.set-plan",
                groupId: input.goalId,
                phases,
                ...(input.decidedBy === undefined ? {} : { decidedBy: input.decidedBy }),
              },
            ],
          },
          { kind: "thread", threadId: scope.thread.threadId, environmentId: scope.environmentId },
          undefined,
          callerRecordingRunId(scope, parent),
        )
        .pipe(
          Effect.mapError((cause) =>
            failure(
              cause.reason === "storage" ? "orchestration_error" : "invalid_request",
              cause.message,
            ),
          ),
        );
      return {
        planned: phases,
        ...(replacedPlan === undefined ? {} : { replaced: replacedPlan }),
      };
    }),
    goalReview: Effect.fn("OrchestratorMcpService.goalReview")(function* (scope, input) {
      const service = yield* requireGroups;
      const { parent, limits } = yield* loadCaller(scope, ["runs"]);
      yield* assertNotLinked(
        { scope, caller: parent?.thread },
        "offer reviews in this environment",
      );
      if (parent === undefined || scope.thread === undefined)
        return yield* failure("target_required", "Run this action from a Weavewing thread.");
      yield* assertLiveCaller(scope, parent);
      const groupId = input.goalId;
      const invalid = () =>
        failure(
          "invalid_request",
          "Keep question to 200 characters, why to 400, and at most 6 proven and 6 unproven facts of 160 characters each. results are positive sequences, and reviewId is the id an offer returned.",
        );
      const command = yield* decodeReviewCommand(
        input.action === "withdraw"
          ? { type: "group.withdraw-review", groupId, reviewId: input.reviewId }
          : {
              type: "group.offer-review",
              groupId,
              reviewId: yield* random.uuidV4(),
              offer: {
                question: input.question?.trim() ?? "",
                ...(input.why?.trim() ? { why: input.why.trim() } : {}),
                ...(input.files?.length
                  ? { files: yield* nameFiles(parent.thread.id, input.files) }
                  : {}),
                ...(input.results?.length ? { results: input.results } : {}),
                ...(input.proven?.length ? { proven: input.proven } : {}),
                ...(input.unproven?.length ? { unproven: input.unproven } : {}),
              },
            },
      ).pipe(Effect.mapError(invalid));
      yield* service
        .dispatch(
          {
            commandId: CommandId.make(`goal-review:${yield* random.uuidV4()}`),
            commands: [command],
          },
          { kind: "thread", threadId: scope.thread.threadId, environmentId: scope.environmentId },
          undefined,
          callerRecordingRunId(scope, parent),
          {
            keep: keepPictures(parent.thread.id, limits.runtimeMode),
            identify:
              goalPictures &&
              identifyReviewFiles(
                goalPictures,
                threadWorkspace,
                limits.runtimeMode === "full-access",
              ),
          },
        )
        .pipe(
          Effect.mapError((cause) =>
            failure(
              cause.reason === "storage" ? "orchestration_error" : "invalid_request",
              cause.message,
            ),
          ),
        );
      return { reviewId: command.reviewId };
    }),
    updateThreadGroup: Effect.fn("OrchestratorMcpService.updateThreadGroup")(
      function* (scope, input) {
        const service = yield* requireGroups;
        const commandId = stableCommandId({
          scope,
          requestKey: yield* requestKey(input.clientRequestId),
          operation: "thread-group-update",
        });
        const withLinkId = <Link extends { readonly id?: GroupTrackerLinkId }>(link: Link) => ({
          ...link,
          id: link.id ?? stableTrackerLinkId(commandId),
        });
        const commands: GroupCommand[] = [];
        let keepFiles: GroupService.GoalFiles["keep"];
        const groupId = input.groupId;
        let caller: Pick<OrchestrationV2ThreadProjection, "thread" | "runs"> | undefined;
        if (
          input.action === "create_goal" ||
          input.action === "create_initiative" ||
          input.action === "link_ticket" ||
          input.action === "create_group" ||
          input.action === "move" ||
          input.action === "rename" ||
          input.action === "set_status" ||
          input.action === "wait_over" ||
          input.action === "set_notes" ||
          input.action === "add_evidence" ||
          input.action === "record_check" ||
          input.action === "withdraw_check" ||
          input.action === "record_decision" ||
          input.action === "withdraw_decision" ||
          input.action === "attach_document" ||
          input.action === "set_document_loading" ||
          input.action === "save_document_summary" ||
          input.action === "detach_document" ||
          input.action === "confirm" ||
          input.action === "clear_lead"
        ) {
          const { parent, limits } = yield* loadCaller(scope, ["runs"]);
          yield* assertNotLinked(
            { scope, caller: parent?.thread },
            "change this environment's goals",
          );
          if ("purpose" in input && (input.purpose?.length ?? 0) > 500)
            return yield* failure("invalid_request", "Keep purpose to at most 500 characters.");
          if (parent === undefined)
            return yield* failure("target_required", "Run this action from a Weavewing thread.");
          yield* assertLiveCaller(scope, parent);
          caller = parent;
          switch (input.action) {
            case "clear_lead":
              commands.push({ type: "group.set-lead", groupId, threadId: null });
              break;
            case "create_goal": {
              const { groups } = yield* service
                .list()
                .pipe(Effect.mapError(threadManagementFailure));
              const byId = new Map(groups.map((group) => [group.id, group]));
              if (byId.get(input.initiativeId)?.kind !== "initiative")
                return yield* failure("invalid_request", "initiativeId must be the id of an arc.");
              if (input.parentGoalId !== undefined) {
                let ancestor = byId.get(input.parentGoalId);
                while (ancestor !== undefined && ancestor.kind === "goal")
                  ancestor = ancestor.parentId === null ? undefined : byId.get(ancestor.parentId);
                if (
                  byId.get(input.parentGoalId)?.kind !== "goal" ||
                  ancestor?.id !== input.initiativeId
                )
                  return yield* failure(
                    "invalid_request",
                    "parentGoalId must be a goal in the arc named by initiativeId.",
                  );
              }
              commands.push({
                type: "group.create",
                groupId,
                name: input.name,
                kind: "goal",
                parentId: input.parentGoalId ?? input.initiativeId,
              });
              if (input.purpose !== undefined)
                commands.push({ type: "group.set-purpose", groupId, purpose: input.purpose });
              if (input.notes !== undefined)
                commands.push({ type: "group.set-notes", groupId, notes: input.notes });
              if (input.trackerLink !== undefined)
                commands.push({
                  type: "group.add-tracker-link",
                  groupId,
                  link: withLinkId(input.trackerLink),
                });
              break;
            }
            case "link_ticket":
              if (input.trackerLink.target !== "ticket")
                return yield* failure(
                  "invalid_request",
                  'link_ticket takes only a trackerLink with target "ticket".',
                );
              commands.push({
                type: "group.add-tracker-link",
                groupId,
                link: withLinkId(input.trackerLink),
              });
              break;
            case "create_group":
            case "create_initiative": {
              const leadThreadId =
                input.action === "create_initiative" ? input.leadThreadId : undefined;
              const memberIds = new Set([
                ...(leadThreadId === undefined ? [] : [leadThreadId]),
                ...(input.threadIds ?? []),
              ]);
              commands.push({
                type: "group.create",
                groupId,
                name: input.name,
                kind: input.action === "create_group" ? "group" : "initiative",
                homeProjectId: parent.thread.projectId,
              });
              for (const threadId of memberIds) {
                const target =
                  threadId === parent.thread.id ? parent : yield* loadTargetThread(scope, threadId);
                yield* assertTargetWithinLimits(limits, target.thread);
                commands.push({ type: "membership.add", groupId, threadId });
              }
              if (leadThreadId !== undefined)
                commands.push({ type: "group.set-lead", groupId, threadId: leadThreadId });
              break;
            }
            case "move":
              commands.push({
                type: "group.move",
                groupId,
                parentId: input.parentId,
                ...(input.order === undefined ? {} : { order: input.order }),
              });
              break;
            case "rename":
              commands.push({ type: "group.rename", groupId, name: input.name });
              if (input.purpose !== undefined)
                commands.push({ type: "group.set-purpose", groupId, purpose: input.purpose });
              break;
            case "set_notes":
              commands.push({ type: "group.set-notes", groupId, notes: input.notes });
              break;
            case "add_evidence": {
              const { initiativeId, completionSequence } = input;
              if ((initiativeId === undefined) !== (completionSequence === undefined))
                return yield* failure(
                  "invalid_request",
                  "Pass initiativeId and completionSequence together for a finished goal, or neither for this turn's result.",
                );
              const {
                files: named = [],
                findings: said = [],
                name: phaseName,
                subject: shows,
                ...report
              } = input.report;
              const name = phaseName?.trim() ?? "";
              const subject = shows?.trim() ?? "";
              if (name.length > 40 || subject.length > 60)
                return yield* failure(
                  "invalid_request",
                  "Keep a phase's name to at most 40 characters and a subject to 60.",
                );
              const { findings, fixes } = yield* splitFindings(said);
              const files = yield* nameFiles(parent.thread.id, named);
              keepFiles = keepPictures(parent.thread.id, limits.runtimeMode);
              commands.push({
                type: "group.add-evidence",
                groupId,
                ...(initiativeId === undefined ? {} : { initiativeId }),
                ...(completionSequence === undefined ? {} : { completionSequence }),
                report: {
                  ...report,
                  ...(name === "" ? {} : { name }),
                  ...(subject === "" ? {} : { subject }),
                  ...(findings.length === 0 ? {} : { findings }),
                  ...(fixes.length === 0 ? {} : { fixes }),
                  ...(files.length === 0 ? {} : { files }),
                },
              });
              break;
            }
            case "record_check":
            case "withdraw_check": {
              const { checkId, expectedVersion } = input;
              commands.push(
                input.action === "record_check"
                  ? {
                      type: "group.record-check",
                      groupId,
                      checkId,
                      expectedVersion,
                      check: input.check,
                    }
                  : { type: "group.withdraw-check", groupId, checkId, expectedVersion },
              );
              break;
            }
            case "record_decision": {
              const { decisionId, expectedVersion } = input;
              const { source: named, ...content } = input.decision;
              const source = named && {
                ...named,
                environmentId: named.environmentId ?? scope.environmentId,
                threadId: named.threadId ?? parent.thread.id,
              };
              if (source !== undefined) {
                if (source.environmentId !== scope.environmentId)
                  return yield* failure(
                    "invalid_request",
                    "The decision source must be in this environment.",
                  );
                if (source.threadId !== parent.thread.id) {
                  const target = yield* loadTargetThread(scope, source.threadId);
                  yield* assertTargetWithinLimits(limits, target.thread);
                }
              }
              commands.push({
                type: "group.record-decision",
                groupId,
                decisionId,
                expectedVersion,
                decision: { ...content, ...(source === undefined ? {} : { source }) },
              });
              break;
            }
            case "withdraw_decision":
              commands.push({
                type: "group.withdraw-decision",
                groupId,
                decisionId: input.decisionId,
                expectedVersion: input.expectedVersion,
              });
              break;
            case "attach_document": {
              let source: GroupCommand & { type: "group.attach-document" };
              if (input.source.kind === "external") {
                const target = input.source.path;
                const unavailable = failure(
                  "invalid_request",
                  "The external Markdown file is unavailable to this caller or in an unsupported location.",
                );
                if (
                  externalDocuments === undefined ||
                  workspaceFiles === undefined ||
                  runtimePolicy === undefined ||
                  hostPath === undefined
                )
                  return yield* unavailable;
                const { groups, memberships } = yield* service
                  .list(parent.thread.id)
                  .pipe(Effect.mapError(threadManagementFailure));
                const group = groups.find(({ id }) => id === groupId);
                if (
                  group === undefined ||
                  group.kind === "group" ||
                  group.status === "done" ||
                  group.status === "dropped" ||
                  group.homeProject.environmentId !== scope.environmentId ||
                  group.homeProject.projectId !== parent.thread.projectId ||
                  !memberships.some(
                    (membership) =>
                      membership.groupId === groupId && membership.relation === "member",
                  )
                )
                  return yield* failure(
                    "invalid_request",
                    "The arc or goal is outside this thread's document scope.",
                  );
                const run = ThreadManagementService.latestActiveRun(parent);
                if (
                  run === undefined ||
                  (run.runtimeMode !== undefined && run.runtimeMode !== parent.thread.runtimeMode)
                )
                  return yield* unavailable;
                const policy = yield* runtimePolicy
                  .resolve({ thread: parent.thread, modelSelection: run.modelSelection })
                  .pipe(Effect.mapError(() => unavailable));
                const provider = (yield* loadProviders).find(
                  ({ instanceId }) => instanceId === run.providerInstanceId,
                );
                const access = externalDocumentReadAccess(
                  provider?.driver,
                  yield* HostProcess.Platform,
                  policy.sandboxPolicy,
                  policy.runtimeMode,
                );
                if (
                  policy.cwd == null ||
                  access === undefined ||
                  !canReadExternalDocumentPath(access, target)
                )
                  return yield* unavailable;
                const locator = yield* workspaceFiles.inspectHostMarkdown({
                  cwd: policy.cwd,
                  relativePath: target,
                });
                if (locator === undefined) return yield* unavailable;
                const commandId = stableCommandId({
                  scope,
                  requestKey: yield* requestKey(input.clientRequestId),
                  operation: "thread-group-update",
                });
                return yield* registerExternalDocument(
                  {
                    commandId,
                    groupId,
                    linkId: input.linkId,
                    locator,
                    choice: input.choice,
                    homeProject: group.homeProject,
                  },
                  service,
                  externalDocuments,
                  {
                    kind: "thread",
                    threadId: parent.thread.id,
                    environmentId: scope.environmentId,
                  },
                ).pipe(
                  Effect.provideService(Path.Path, hostPath),
                  Effect.provideService(SecureRandom.SecureRandom, random),
                  Effect.mapError((cause) =>
                    failure(
                      cause.reason === "storage" ? "orchestration_error" : "invalid_request",
                      cause.message,
                    ),
                  ),
                );
              } else {
                const { source: named } = input;
                if (named.kind === "artifact" && named.thread.threadId === parent.thread.id) {
                  const { artifacts } = yield* threadWorkspace
                    .get({ threadId: parent.thread.id })
                    .pipe(Effect.mapError(threadManagementFailure));
                  if (!artifacts.some(({ id }) => id === named.id))
                    return yield* failure(
                      "invalid_request",
                      `This thread has no artifact with the id "${named.id}".`,
                    );
                }
                source = {
                  type: "group.attach-document",
                  groupId,
                  linkId: input.linkId,
                  source: input.source,
                  choice: input.choice,
                };
              }
              commands.push(source);
              break;
            }
            case "save_document_summary": {
              const unavailable = failure(
                "invalid_request",
                "The calling thread's document scope is unavailable.",
              );
              const context = yield* documentScope(parent);
              if (attachedDocuments === undefined || context === undefined)
                return yield* unavailable;
              const saved = yield* attachedDocuments
                .saveSummary({
                  ...input,
                  thread: { threadId: parent.thread.id, environmentId: scope.environmentId },
                  ...context,
                  readProjection: service.list(parent.thread.id),
                  withGroupMutationLock: service.withGroupMutationLock,
                })
                .pipe(
                  Effect.mapError(() =>
                    failure("orchestration_error", "Could not store the document summary."),
                  ),
                );
              if (saved.status !== "saved") {
                const messages = {
                  "invalid-summary": "Provide a nonempty summary of at most 4096 UTF-8 bytes.",
                  "unavailable-link":
                    "The link changed, was detached, or is outside this thread's summary scope.",
                  "unavailable-source": "The original Markdown is unavailable to this thread.",
                  "source-changed":
                    "The original Markdown changed. Read the current source before saving.",
                  "summary-changed": "The link summary changed. Use the current summary revision.",
                };
                return yield* failure("invalid_request", messages[saved.status]);
              }
              return { sequence: saved.sequence, summaryRevision: saved.summaryRevision };
            }
            case "set_document_loading":
              commands.push({
                type: "group.set-document-loading",
                groupId,
                linkId: input.linkId,
                expectedRevision: input.expectedRevision,
                choice: input.choice,
              });
              break;
            case "detach_document":
              commands.push({
                type: "group.detach-document",
                groupId,
                linkId: input.linkId,
                expectedRevision: input.expectedRevision,
              });
              break;
            case "confirm":
              commands.push({ type: "group.confirm", groupId });
              break;
            case "set_status":
              commands.push({
                type: "group.set-status",
                groupId,
                status: input.status,
                ...(input.reason === undefined ? {} : { reason: input.reason }),
                ...(input.waitsForGoalId === undefined
                  ? {}
                  : { waitsForGoalId: input.waitsForGoalId }),
              });
              break;
            case "wait_over":
              commands.push({ type: "group.wait-over", groupId });
              break;
          }
        } else {
          const threadId = input.threadId ?? scope.thread?.threadId;
          if (threadId === undefined) {
            return yield* failure(
              "target_required",
              "Pass threadId when calling from outside a Weavewing thread.",
            );
          }
          const { parent, target, limits } = yield* loadScopedThread(scope, threadId, ["runs"]);
          caller = parent;
          yield* assertNotLinked(
            { scope, caller: parent?.thread },
            "change this environment's arcs, goals and folders",
          );
          yield* assertLiveCallerForOtherThread(scope, parent, target);
          yield* assertTargetWithinLimits(limits, target.thread);
          if (parent === undefined && "relation" in input && input.relation === "watches")
            return yield* failure("target_required", "Watch from a Weavewing thread.");
          switch (input.action) {
            case "add":
              commands.push({
                type: "membership.add",
                groupId,
                threadId,
                ...(input.relation === undefined ? {} : { relation: input.relation }),
                ...(input.events === undefined && input.once === undefined
                  ? {}
                  : {
                      watch: {
                        ...(input.events === undefined ? {} : { events: input.events }),
                        ...(input.once === undefined ? {} : { once: input.once }),
                      },
                    }),
              });
              break;
            case "set_relation":
              commands.push({
                type: "membership.set-relation",
                groupId,
                threadId,
                relation: input.relation,
              });
              break;
            case "remove":
              commands.push({ type: "membership.remove", groupId, threadId });
              break;
            case "set_lead":
              if (parent === undefined)
                return yield* failure(
                  "target_required",
                  "Run this action from a Weavewing thread.",
                );
              yield* assertLiveCaller(scope, parent);
              commands.push({
                type: "group.set-lead",
                groupId,
                threadId,
              });
              break;
          }
        }
        const actor =
          scope.thread === undefined
            ? { kind: "system" as const, program: programName(scope) }
            : {
                kind: "thread" as const,
                threadId: scope.thread.threadId,
                environmentId: scope.environmentId,
              };
        const resumeThreadId =
          input.action === "set_status" &&
          input.status === "active" &&
          scope.capabilities.has("questions")
            ? scope.thread?.threadId
            : undefined;
        const reopens =
          input.action === "wait_over" ||
          (input.action === "set_status" && input.status === "active");
        const before = reopens
          ? (yield* service.list().pipe(Effect.mapError(threadManagementFailure))).groups
          : [];
        const wasPaused =
          resumeThreadId !== undefined &&
          before.some((group) => group.id === groupId && group.status === "paused");
        const dispatched = yield* service
          .dispatch(
            { commandId, commands },
            actor,
            undefined,
            callerRecordingRunId(scope, caller),
            { keep: keepFiles },
          )
          .pipe(
            Effect.mapError((cause) =>
              failure(
                cause.reason === "storage"
                  ? "orchestration_error"
                  : cause.reason.startsWith("reorganize-")
                    ? "capability_denied"
                    : "invalid_request",
                cause.message,
              ),
            ),
          );
        if (input.action === "set_status" && input.status === "done") {
          const ticketReminder = yield* service
            .ticketReminder(groupId)
            .pipe(
              Effect.catch((cause) =>
                Effect.logWarning("Could not read a finished goal's tickets", { cause }).pipe(
                  Effect.as(""),
                ),
              ),
            );
          return ticketReminder === "" ? dispatched : { ...dispatched, ticketReminder };
        }
        if (input.action === "link_ticket") {
          const trackerLink = withLinkId(input.trackerLink);
          const ticketLink = yield* service.list().pipe(
            Effect.map(({ groups }) => renderTicketLink(groups, groupId, trackerLink)),
            Effect.catch((cause) =>
              Effect.logWarning("Could not read a goal's ticket links", { cause }).pipe(
                Effect.as(""),
              ),
            ),
          );
          return ticketLink === "" ? dispatched : { ...dispatched, ticketLink };
        }
        if (!reopens) return dispatched;
        const waitingGoals = yield* service.list().pipe(
          Effect.map(({ groups }) => renderWaitingGoals(before, groups, groupId)),
          Effect.catch((cause) =>
            Effect.logWarning("Could not read the goals that wait for a reopened goal", {
              cause,
            }).pipe(Effect.as("")),
          ),
        );
        const result = waitingGoals === "" ? dispatched : { ...dispatched, waitingGoals };
        if (!wasPaused || resumeThreadId === undefined) return result;
        // Read the committed state: a retry of an earlier resume changes nothing.
        const restoredQuestions = yield* Effect.all([
          service.list(),
          threadWorkspace.waitingWork(resumeThreadId),
        ]).pipe(
          Effect.map(([{ groups }, { questions }]) => {
            const targets = new Map(groups.map((group) => [group.id, group]));
            const resumed = targets.get(groupId);
            return renderRestoredQuestions(
              questions.filter((question) => {
                if (question.targetGroupId === undefined) return false;
                const target = targets.get(question.targetGroupId);
                if (target === undefined || questionTargetIsInactive(target, targets)) return false;
                for (let current: typeof target | undefined = target; current !== undefined;) {
                  if (current.id === groupId) return true;
                  current = current.parentId === null ? undefined : targets.get(current.parentId);
                }
                return false;
              }),
              resumed?.kind === "goal" ? resumed.notes : null,
            );
          }),
          Effect.catch((cause) =>
            Effect.logWarning("Could not restore questions after resuming a goal or arc", {
              cause,
            }).pipe(Effect.as("")),
          ),
        );
        return restoredQuestions === "" ? result : { ...result, restoredQuestions };
      },
    ),
    readThread: Effect.fn("OrchestratorMcpService.readThread")(function* (scope, input) {
      const { parent, target, shell } = yield* loadReadableThread(scope, input.threadId);
      const projection = Option.isNone(groupService)
        ? undefined
        : yield* groupService.value
            .list(input.threadId)
            .pipe(Effect.mapError(threadManagementFailure));
      const groupMetadata =
        projection === undefined
          ? {}
          : {
              groups: projection.groups.map(summarizeGroup),
              groupMemberships: projection.memberships,
            };
      if (input.progressOnly === true) {
        const run = target.runs
          .filter((candidate) => candidate.status !== "rolled_back")
          .toSorted((left, right) => right.ordinal - left.ordinal)[0];
        const records =
          run === undefined
            ? { messages: [], turnItems: [], providerTurns: [] }
            : yield* threadManagement
                .getThreadRecords(input.threadId, ["messages", "turnItems", "providerTurns"], {
                  messageRoles: ["assistant"],
                  messageRunIds: [run.id],
                  turnItemRunIds: [run.id],
                  turnItemTypes: ["assistant_message"],
                })
                .pipe(Effect.mapError(threadManagementFailure));
        const reply =
          run === undefined ? null : subagentResultForRun(records, run, { requireReport: false });
        const requests = target.runtimeRequests.filter((request) => request.status === "pending");
        const children = yield* threadManagement
          .getThreadRecords(input.threadId, ["subagents"], {
            omitSettledSubagents: true,
          })
          .pipe(Effect.mapError(threadManagementFailure));
        const pendingWork = new Set(
          (shell.pendingBackgroundTasks ?? []).map((task) => task.taskId),
        );
        for (const child of children.subagents) {
          if (isOrchestrationV2WorkActive(child.status) || subagentReportOnItsWay(child)) {
            pendingWork.add(child.nativeTaskRef?.nativeId ?? child.id);
          }
        }
        return {
          ...groupMetadata,
          thread: threadDetail(
            scope,
            target,
            shell.visibleItemCount,
            shell,
            yield* Clock.currentTimeMillis,
            false,
          ),
          recentRuns: run === undefined ? [] : [threadRun(target, run)],
          items: [],
          nextPosition: null,
          hasMore: false,
          progress: summarizeThreadProgress({
            run,
            continuationPending: yield* threadManagement
              .delegatedTaskResultPending(input.threadId)
              .pipe(Effect.mapError(threadManagementFailure)),
            reply:
              run === undefined ||
              reply === null ||
              (reply.messageId === null && reply.turnItemId === null)
                ? null
                : { text: reply.text, runId: run.id },
            pendingRequestCount: requests.length,
            hasPendingQuestion: requests.some(
              (request) =>
                request.kind === "user_input" && request.responseCapability.type === "live",
            ),
            pendingBackgroundWorkCount: pendingWork.size,
          }),
        };
      }
      const view = input.view ?? "messages";
      const limit = input.limit ?? DEFAULT_THREAD_READ_LIMIT;
      const maxChars = input.maxCharsPerItem ?? DEFAULT_THREAD_ITEM_MAX_CHARS;
      // Client callers (the CLI, older linked environments) page forward from a cursorless read.
      const newestFirst =
        input.beforePosition !== undefined ||
        (input.afterPosition === undefined && scope.thread !== undefined);
      const timeline = yield* threadManagement
        .getTimelinePage(input.threadId, {
          ...(input.afterPosition === undefined ? {} : { afterPosition: input.afterPosition }),
          ...(newestFirst
            ? { beforePosition: input.beforePosition ?? Number.POSITIVE_INFINITY }
            : {}),
          limit,
          view,
          ...(input.itemId === undefined ? {} : { itemId: input.itemId }),
        })
        .pipe(Effect.mapError(threadManagementFailure));
      const messageIdsByThread = new Map<ThreadId, Array<MessageId>>();
      for (const row of timeline.items) {
        if (row.item.type !== "user_message" && row.item.type !== "assistant_message") continue;
        const ids = messageIdsByThread.get(row.sourceThreadId) ?? [];
        ids.push(row.item.messageId);
        messageIdsByThread.set(row.sourceThreadId, ids);
      }
      const sourceMessages = yield* Effect.forEach(
        [...messageIdsByThread],
        ([threadId, messageIds]) =>
          threadManagement.getThreadRecords(threadId, ["messages"], { messageIds }).pipe(
            Effect.map((records) => [threadId, records.messages] as const),
            Effect.mapError(threadManagementFailure),
          ),
        { concurrency: 1 },
      );
      const messagesByThreadId = new Map(sourceMessages);
      const includeTaskAnswerOrigin = scope.client?.linked === true;
      const runsById = includeTaskAnswerOrigin
        ? new Map(target.runs.map((run) => [run.id, run]))
        : undefined;
      const thread = threadDetail(
        scope,
        target,
        timeline.totalItems,
        shell,
        yield* Clock.currentTimeMillis,
        input.afterPosition === undefined &&
          input.beforePosition === undefined &&
          input.itemId === undefined,
      );
      const recentRuns = target.runs
        .toSorted((left, right) => right.ordinal - left.ordinal)
        .slice(0, input.runLimit ?? DEFAULT_THREAD_RUN_LIMIT)
        .map((run) => threadRun(target, run, includeTaskAnswerOrigin));
      const { items, start } = timelineItemsWithinBudget(
        { thread, recentRuns, nextPosition: null, hasMore: false, earlierPosition: null },
        timeline.items.map((row) => {
          const run =
            row.sourceThreadId === input.threadId &&
            row.item.runId !== null &&
            (row.item.type === "user_message" || row.item.type === "assistant_message")
              ? runsById?.get(row.item.runId)
              : undefined;
          return {
            row,
            maxChars,
            messagesByThreadId,
            ...(run === undefined ? {} : { taskAnswerRun: threadRun(target, run, true) }),
            ...(input.itemId === undefined ? {} : { textOffset: input.textOffset ?? 0 }),
          };
        }),
        newestFirst,
      );
      const page = timeline.items.slice(start, start + items.length);
      const returnedRunIds = new Set(
        page.filter((row) => row.sourceThreadId === target.thread.id).map((row) => row.item.runId),
      );
      const tasks =
        parent === undefined
          ? []
          : directAppOwnedChildTasks(
              {
                thread: parent.thread,
                subagents: yield* loadTasks(
                  parent.thread.id,
                  directChildTaskIds(target, returnedRunIds),
                ),
              },
              target,
              returnedRunIds,
            );
      const reply = page.findLast(
        ({ item, sourceThreadId }) =>
          item.type === "assistant_message" && sourceThreadId === target.thread.id,
      )?.item;
      const replyRun = isDelegatedAppThread(target.thread)
        ? target.runs.find((run) => run.id === reply?.runId && run.status === "completed")
        : undefined;
      // Read before the result is acknowledged, so a failure here cannot lose the report.
      const note =
        replyRun === undefined
          ? ""
          : yield* Effect.gen(function* () {
              const records = yield* threadManagement.getThreadRecords(
                target.thread.id,
                ["messages", "turnItems"],
                {
                  messageRoles: ["assistant"],
                  messageRunIds: [replyRun.id],
                  turnItemRunIds: [replyRun.id],
                  turnItemTypes: ["assistant_message"],
                },
              );
              const final = subagentResultForRun({ ...target, ...records }, replyRun);
              return final.turnItemId === reply?.id
                ? yield* threadManagement.toolUseNote(target.thread.id, "completed", final.text)
                : "";
            }).pipe(Effect.mapError(threadManagementFailure));
      // A read that starts inside an item's text does not show the whole answer.
      const startsInside = input.itemId !== undefined && (input.textOffset ?? 0) > 0;
      if (parent !== undefined && scope.thread !== undefined && tasks.length > 0 && !startsInside) {
        for (const task of tasks) {
          const transfer = taskResultTransfer(parent.thread.id, target, task);
          const resultRunId = transfer?.sourcePoint.runId ?? delegatedTaskRun(target, task)?.id;
          const resultRunIds = [
            ...(transfer?.reportedRunIds ?? []),
            ...(resultRunId === undefined ? [] : [resultRunId]),
          ];
          const resultRecords = yield* threadManagement
            .getThreadRecords(target.thread.id, ["messages", "turnItems"], {
              messageRoles: ["assistant"],
              messageRunIds: resultRunIds,
              turnItemRunIds: resultRunIds,
              turnItemTypes: ["assistant_message", "error"],
            })
            .pipe(Effect.mapError(threadManagementFailure));
          if (
            pageIncludesTerminalTaskResult({
              parentThreadId: parent.thread.id,
              items,
              task,
              target: { ...target, ...resultRecords },
            })
          ) {
            yield* readTask(
              scope as McpThreadInvocationScope,
              task.id,
              false,
              true,
              "thread-read-acknowledge",
            );
          }
        }
      }
      return {
        ...groupMetadata,
        thread,
        recentRuns,
        items,
        ...(note === "" ? {} : { note: note.trim() }),
        nextPosition: items.at(-1)?.position ?? null,
        hasMore: timeline.hasMore || (!newestFirst && items.length < timeline.items.length),
        earlierPosition: timeline.hasEarlier || start > 0 ? (items[0]?.position ?? null) : null,
      } satisfies OrchestratorMcpThreadReadResult;
    }),
    sendToThread: Effect.fn("OrchestratorMcpService.sendToThread")(function* (scope, input) {
      const { alsoTo, ...single } = input;
      const others = [...new Set(alsoTo)].filter(
        (threadId) => threadId !== input.threadId && threadId !== scope.thread?.threadId,
      );
      if (others.length === 0) return yield* sendToOne(scope, single);
      if (scope.thread === undefined)
        return yield* failure(
          "target_required",
          "alsoTo collects replies in the calling Weavewing thread, and this caller has none.",
        );
      const key = yield* requestKey(input.clientRequestId);
      const collector = scope.thread.threadId;
      const collection = ThreadReplies.collectionId(
        collector,
        `agent:${scope.requestNamespace}:${key}`,
      );
      const sendAt = (threadId: ThreadId) =>
        sendToOne(
          scope,
          { ...single, threadId, clientRequestId: `${encodeURIComponent(key)}:${threadId}` },
          ThreadReplies.collectedMessageId(collection, threadId),
        ).pipe(
          // Whole, so what is stored when the caller goes away is what gets followed.
          Effect.uninterruptible,
        );
      const { first, sent } = yield* Effect.gen(function* () {
        // Fails before anyone gets the message when its first thread cannot take it.
        const first = yield* sendAt(input.threadId);
        const sent = yield* Effect.forEach(others, (threadId) =>
          sendAt(threadId).pipe(
            Effect.map(({ link, delivery, reply }) => ({
              threadId,
              ...(link === undefined ? {} : { link }),
              delivery,
              reply,
            })),
            Effect.catch((error) => Effect.succeed({ threadId, error: error.message })),
          ),
        );
        return { first, sent };
      }).pipe(
        // After the last send, so an early reply still waits for the others.
        Effect.ensuring(
          Option.isSome(replies)
            ? replies.value.followCollection({ collection, collector })
            : Effect.void,
        ),
      );
      return { ...first, others: sent };
    }),
    waitForThread: Effect.fn("OrchestratorMcpService.waitForThread")(function* (scope, input) {
      const { parent, target } = yield* loadScopedThread(scope, input.threadId, []);
      const timeoutMs = Math.min(
        MAX_WAIT_TIMEOUT_MS,
        Math.max(1, input.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS),
      );
      const deadline = (yield* Clock.currentTimeMillis) + timeoutMs;
      const result = yield* threadManagement
        .waitForThread({
          projectId: target.thread.projectId,
          threadId: input.threadId,
          ...(input.runId === undefined ? {} : { runId: input.runId }),
          timeoutMs,
          ...(input.untilDelegatedWorkSettled === true ? { untilDelegatedWorkSettled: true } : {}),
        })
        .pipe(Effect.mapError(threadManagementFailure));
      // Waiting again because of a move would double the wait, so the answer counts from here.
      const reading = yield* CurrentReading;
      if (reading !== undefined && (yield* reading.fromHere.pipe(Effect.orElseSucceed(() => true))))
        yield* loadScopedThread(scope, input.threadId, []);
      const status =
        result.run === null
          ? "idle"
          : result.run.checkpointPending === true
            ? "waiting"
            : runOutcome(result.run);
      const peer = scope.client?.linked === true ? scope.client.peerEnvironmentId : undefined;
      const acknowledged =
        peer !== undefined &&
        Option.isSome(replies) &&
        !result.timedOut &&
        result.run !== null &&
        (status === "completed" ||
          status === "failed" ||
          status === "interrupted" ||
          status === "cancelled")
          ? yield* replies.value
              .linkedReplyAcknowledgements(input.threadId, result.run, peer)
              .pipe(Effect.timeoutOption(Math.max(1, deadline - (yield* Clock.currentTimeMillis))))
          : Option.some(undefined);
      const taskId = result.run?.delegatedTaskId;
      const ownedTask =
        result.timedOut &&
        status !== "waiting" &&
        parent !== undefined &&
        (yield* ownsTaskCompletion(parent.thread.id, target.thread, taskId));
      // A child waiting on a question or approval needs an answer, not a wake.
      const childRequests = ownedTask
        ? (yield* threadManagement
            .getThreadRecords(input.threadId, ["runtimeRequests"])
            .pipe(Effect.mapError(threadManagementFailure))).runtimeRequests
        : [];
      const wakesCaller =
        ownedTask && !childRequests.some((request) => request.status === "pending");
      return {
        threadId: input.threadId,
        runId: result.run?.id ?? null,
        status,
        timedOut: result.timedOut || Option.isNone(acknowledged),
        ...(Option.isSome(acknowledged) && acknowledged.value !== undefined
          ? { acknowledgedReplyMessageIds: acknowledged.value }
          : {}),
        ...(wakesCaller ? { next: ORCHESTRATOR_MCP_RUNNING_TASK_NEXT } : {}),
        ...(result.resultRun === undefined
          ? {}
          : {
              resultRun: {
                runId: result.resultRun.id,
                status: runOutcome(result.resultRun),
              },
            }),
      } satisfies OrchestratorMcpThreadWaitResult;
    }),
    interruptThread: Effect.fn("OrchestratorMcpService.interruptThread")(function* (scope, input) {
      const { parent, limits, target } = yield* loadScopedThread(scope, input.threadId, ["runs"]);
      yield* assertLiveCallerForOtherThread(scope, parent, target);
      yield* assertTargetWithinLimits(limits, target.thread);
      const key = yield* requestKey(input.clientRequestId);
      // A peer from before `stop` drops it when decoding, so it interrupts
      // the run instead, as this call did then.
      if (input.stop === true) {
        const commandId = stableCommandId({ scope, requestKey: key, operation: "thread-stop" });
        const reason = agentStopReason(input.reason);
        // The cause goes to the log; the caller learns only that the stop failed.
        const stopFailed = (error: unknown) =>
          Effect.logWarning("orchestrator-mcp.thread-stop-failed", {
            threadId: input.threadId,
            error,
          }).pipe(
            Effect.andThen(
              Effect.fail(
                failure("orchestration_error", `Unable to stop thread ${input.threadId}.`),
              ),
            ),
          );
        const stopped = yield* threadManagement
          .dispatch({
            type: "thread.stop",
            commandId,
            threadId: input.threadId,
            reason,
          })
          .pipe(Effect.catch(stopFailed));
        // A retry with the same clientRequestId repeats only the stops that failed.
        yield* threadManagement
          .stopDelegatedTasks({ threadId: input.threadId, commandId, reason })
          .pipe(Effect.catch(stopFailed));
        // The run this stop interrupted, from its own events, so a retry
        // reports the same run even if another has started since. Stop also
        // holds queued runs and marks runs it could not interrupt, with no
        // provider turn; neither is the run it interrupted.
        const interrupted = stopped.storedEvents.find(
          ({ event }) =>
            (event.type === "run.updated" && event.payload.status === "interrupted") ||
            (event.type === "turn-item.updated" &&
              event.payload.type === "run_interrupt_request" &&
              event.payload.providerTurnId !== null),
        )?.event.runId;
        return {
          threadId: input.threadId,
          runId: interrupted ?? null,
          status: interrupted === undefined ? "no_active_run" : "interrupt_requested",
        } satisfies OrchestratorMcpThreadInterruptResult;
      }
      const result = yield* threadManagement
        .interruptThread({
          projectId: target.thread.projectId,
          commandId: stableCommandId({
            scope,
            requestKey: key,
            operation: "thread-interrupt",
          }),
          threadId: input.threadId,
          ...(input.runId === undefined ? {} : { runId: input.runId }),
          reason: agentStopReason(input.reason),
        })
        .pipe(
          Effect.mapError((error) =>
            isThreadManagementError(error)
              ? threadManagementFailure(error)
              : failure(
                  "orchestration_error",
                  `Unable to interrupt thread ${input.threadId}: ${userFacingDispatchErrorMessage(error) ?? errorMessage(error)}`,
                ),
          ),
        );
      if (result.type === "no_active_run") {
        return {
          threadId: input.threadId,
          runId: null,
          status: "no_active_run",
        } satisfies OrchestratorMcpThreadInterruptResult;
      }
      return {
        threadId: input.threadId,
        runId: result.run.id,
        status: result.type === "already_terminal" ? result.run.status : "interrupt_requested",
      } satisfies OrchestratorMcpThreadInterruptResult;
    }),
  });
});

export const layer: Layer.Layer<
  OrchestratorMcpService,
  never,
  | SecureRandom.SecureRandom
  | ThreadManagementService.ThreadManagementService
  | ThreadLaunchService.ThreadLaunchService
  | ThreadWorkspace.ThreadWorkspace
  | ThreadMarks.ThreadMarks
  | GitVcsDriver.GitVcsDriver
  | ProviderRegistry.ProviderRegistry
  | ProviderAdapterRegistry.ProviderAdapterRegistryV2
  | ScheduledTaskService.ScheduledTaskService
  | ProjectService.ProjectService
  | SecretRequests.SecretRequests
  | ServerSettings.ServerSettingsService
  | RemoteDelegation.RemoteDelegation
  | DevelopmentEnvironmentLifecycle.DevelopmentEnvironmentLifecycle
  | DevelopmentEnvironments.DevelopmentEnvironments
> = Layer.effect(OrchestratorMcpService, make);
