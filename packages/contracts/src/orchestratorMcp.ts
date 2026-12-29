import { ThreadMcpLabel } from "./threadMetadataMcp.ts";
import {
  GoalCheckId,
  GoalCheckRecordInput,
  GoalDecisionId,
  GoalDecisionInput,
  GoalDecisionSource,
  GoalEvidenceReport,
  GoalFindingState,
  GoalPlannedPhase,
  GoalReviewId,
  GoalStatus,
  GoalStatusReason,
  Group,
  GroupDocumentChoice,
  GroupDocumentLink,
  GroupDocumentLinkId,
  LocalGroupDocumentSource,
  GroupHistoryChange,
  GroupHistoryEntry,
  AgentGroupHistoryInput,
  GroupHistoryPage,
  GroupId,
  GroupMembership,
  GoalWatchEvent,
  GroupMembershipRelation,
  GroupName,
  GroupNotes,
  GroupTrackerLinkInput,
} from "./groups.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import * as SchemaTransformation from "effect/SchemaTransformation";

import { AuthMcpClientAccess } from "./auth.ts";
import { PeerLinkStatus } from "./peerLink.ts";
import {
  CheckpointId,
  ContextTransferId,
  EnvironmentId,
  IsoDateTime,
  MessageId,
  NodeId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ScheduledTaskId,
  SecretRef,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "./baseSchemas.ts";
import {
  ScheduledTaskRunAt,
  ScheduledTaskRunStatus,
  ScheduledTaskAgentUpsertSchedule,
  ScheduledTaskSchedule,
  ScheduledTaskWakeWhen,
} from "./scheduledTask.ts";
import { ProviderInteractionMode, ProviderRequestKind, RuntimeMode } from "./providerPolicy.ts";
import {
  MAX_REVIEW_INSTRUCTION_FILES,
  MAX_REVIEW_RULES,
  ReviewInstructionFile,
} from "./monitoring.ts";
import { PullRequestState } from "./pullRequest.ts";
import {
  ThreadLinkedPullRequest,
  ThreadPullRequestKey,
  ThreadPullRequestLinkSource,
} from "./threadPullRequest.ts";
import { secretRequestPageUrl } from "./secretRequest.ts";
import { hasOnlyPairedSurrogates } from "./threadMetadataMcp.ts";
import { LastThreadTitleRegeneration, ThreadTitleRegeneration } from "./threadTitle.ts";
import {
  ASK_THREADS_MAX,
  ThreadTurnOrigin,
  OrchestrationV2Actor,
  OrchestrationV2CreationSource,
  OrchestrationV2IdleCompaction,
  OrchestrationV2DelegatedFrom,
  OrchestrationV2DelegateRole,
  OrchestrationV2RunStatus,
  OrchestrationV2TurnItemStatus,
} from "./orchestrationV2.ts";
import { ProviderOptionSelection, ProviderOptionSelectionValue } from "./model.ts";
import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";

const OrchestratorMcpPrompt = TrimmedNonEmptyString.check(Schema.isMaxLength(120_000));
const OrchestratorMcpTitle = TrimmedNonEmptyString.check(Schema.isMaxLength(512));
export const OrchestratorMcpClientRequestId = TrimmedNonEmptyString.check(Schema.isMaxLength(256))
  .check(
    Schema.makeFilter((value) =>
      hasOnlyPairedSurrogates(value)
        ? true
        : "clientRequestId must contain valid paired Unicode surrogates.",
    ),
  )
  .annotate({ description: "Reuse it to retry the same call. A new call gets a new key." });

// OpenCode 1.15 serializes nested MCP union objects as JSON strings; decode that form at the boundary.
const OrchestratorMcpScheduleFromJsonString = Schema.fromJsonString(
  ScheduledTaskAgentUpsertSchedule,
).annotate({
  description: "JSON-text schedule. Prefer the object form.",
});

const OrchestratorMcpSchedule = Schema.Union([
  ScheduledTaskAgentUpsertSchedule,
  OrchestratorMcpScheduleFromJsonString,
]).annotate({
  description:
    "Trigger: {type:'interval',everyMs}, {type:'fixed_time',timeOfDay,weekdays?}, {type:'once',runAt} (new thread only), {type:'webhook'}, or {type:'event',event}.",
});

const OrchestratorMcpTargetOptionsFromRecord = Schema.Record(
  Schema.String,
  ProviderOptionSelectionValue,
).pipe(
  Schema.decodeTo(
    Schema.Array(ProviderOptionSelection),
    SchemaTransformation.transformEffect({
      decode: (record) =>
        Effect.succeed(Object.entries(record).map(([id, value]) => ({ id, value }))),
      encode: (selections: ReadonlyArray<ProviderOptionSelection>) =>
        Effect.succeed(
          Object.fromEntries(selections.map((selection) => [selection.id, selection.value])),
        ),
    }),
  ),
);

export const OrchestratorMcpTargetOptions = Schema.Union([
  Schema.Array(ProviderOptionSelection),
  OrchestratorMcpTargetOptionsFromRecord,
]);
export type OrchestratorMcpTargetOptions = typeof OrchestratorMcpTargetOptions.Type;

export const OrchestratorMcpTarget = Schema.Struct({
  providerInstanceId: Schema.optional(
    ProviderInstanceId.annotate({
      description: "Provider instance id from `orchestrator_capabilities`.",
    }),
  ),
  driverKind: Schema.optional(
    ProviderDriverKind.annotate({
      description: "Prefer `providerInstanceId`.",
    }),
  ),
  model: Schema.optional(TrimmedNonEmptyString),
  options: Schema.optional(
    OrchestratorMcpTargetOptions.annotate({
      description:
        "Options from `orchestrator_capabilities`, such as {effort:'max'}. Given values override inherited. [] or {} clears.",
    }),
  ),
  environmentId: Schema.optional(
    EnvironmentId.annotate({
      description:
        "Linked environment to run in. Provider and model default to yours; others come from `orchestrator_capabilities` with this `environmentId`.",
    }),
  ),
  projectId: Schema.optional(
    ProjectId.annotate({
      description:
        "With `environmentId`: its project to run in. Default: the one with this project's repository.",
    }),
  ),
});
export type OrchestratorMcpTarget = typeof OrchestratorMcpTarget.Type;

export const OrchestratorMcpRuntimeMode = Schema.Union([Schema.Literal("inherit"), RuntimeMode]);
export type OrchestratorMcpRuntimeMode = typeof OrchestratorMcpRuntimeMode.Type;

export const OrchestratorMcpInteractionMode = Schema.Union([
  Schema.Literal("inherit"),
  ProviderInteractionMode,
]);
export type OrchestratorMcpInteractionMode = typeof OrchestratorMcpInteractionMode.Type;

export const OrchestratorMcpTaskRole = Schema.Literals([
  ...OrchestrationV2DelegateRole.literals,
  "general",
]);
export type OrchestratorMcpTaskRole = typeof OrchestratorMcpTaskRole.Type;

export const OrchestratorMcpDelegatedTaskStatus = Schema.Literals([
  "queued",
  "starting",
  "running",
  "waiting",
  "completed",
  "ended_without_result",
  "failed",
  "cancelled",
  "interrupted",
]);
export type OrchestratorMcpDelegatedTaskStatus = typeof OrchestratorMcpDelegatedTaskStatus.Type;

export const OrchestratorMcpTerminalDelegatedTaskStatus = Schema.Literals([
  "completed",
  "ended_without_result",
  "failed",
  "cancelled",
  "interrupted",
]);
export type OrchestratorMcpTerminalDelegatedTaskStatus =
  typeof OrchestratorMcpTerminalDelegatedTaskStatus.Type;

export const OrchestratorMcpTaskContextSource = Schema.Struct({
  threadId: Schema.optional(
    ThreadId.annotate({ description: "Thread in this project. Default: yours." }),
  ),
  runId: Schema.optional(RunId),
  checkpointId: Schema.optional(CheckpointId),
  mark: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description: "Context mark url or name from your Workspace.",
    }),
  ),
});
export type OrchestratorMcpTaskContextSource = typeof OrchestratorMcpTaskContextSource.Type;

export const OrchestratorMcpDelegateTaskInput = Schema.Struct({
  task: OrchestratorMcpPrompt,
  goalId: Schema.optionalKey(
    GroupId.annotate({
      description: "An open goal in this environment. The child joins it as a helper.",
    }),
  ),
  target: Schema.optional(OrchestratorMcpTarget),
  title: Schema.optional(OrchestratorMcpTitle),
  role: Schema.optional(OrchestratorMcpTaskRole),
  isolation: Schema.optional(
    Schema.Literals(["shared", "worktree"]).annotate({
      description:
        "'shared' (default): parent checkout. 'worktree': new checkout from the parent commit, in its own Xwing environment when the server uses Xwing, for a separate checkout or PR per child. Uncommitted edits stay out.",
    }),
  ),
  mode: Schema.optional(
    Schema.Literals(["async", "wait"]).annotate({
      description:
        "Default 'async'. 'wait' only if this turn needs the result. A question or approval ends the wait.",
    }),
  ),
  group: Schema.optional(
    TrimmedNonEmptyString.check(Schema.isMaxLength(128)).annotate({
      description:
        "Omit, and the task reports back when it finishes. Pass one name to tasks whose results you need together, such as several reviewers of one change: they report back together once all in this turn finish.",
    }),
  ),
  timeoutMs: Schema.optional(Schema.Finite).annotate({
    description: "Mode 'wait' only. At most 45 s. A timeout does not cancel the child.",
  }),
  clientRequestId: Schema.optional(OrchestratorMcpClientRequestId),
  runtimeMode: Schema.optional(
    OrchestratorMcpRuntimeMode.annotate({
      description:
        "Omit unless the user asks for a supervised child. Narrow modes pause for human approval, not read-only. Above yours is rejected.",
    }),
  ),
  interactionMode: Schema.optional(OrchestratorMcpInteractionMode),
  context: Schema.optional(
    OrchestratorMcpTaskContextSource.annotate({
      description:
        "Omit for a fresh child (default). Otherwise the child continues that thread's conversation at its latest finished turn, or the given runId, checkpointId or mark. Files are not rewound; the child is told what changed since. Reuse the returned context.runId so several children share one point.",
    }),
  ),
});
export type OrchestratorMcpDelegateTaskInput = typeof OrchestratorMcpDelegateTaskInput.Type;

// Set only on results for still-running tasks whose completion will wake the parent.
export const ORCHESTRATOR_MCP_RUNNING_TASK_NEXT =
  "Completion wakes this thread. Do not wait on it or poll it. Continue other work, and end your turn when none is left.";
// A string, not a literal: linked environments on other versions send their own wording.
const OrchestratorMcpRunningTaskNext = Schema.String;

// Optional: linked environments on older versions omit it.
const OrchestratorMcpExecutedModel = Schema.NullOr(Schema.String).annotate({
  description:
    "Model the provider reported running, or null when unavailable. Can differ from the requested `model`.",
});

export const OrchestratorMcpDelegateTaskResult = Schema.Struct({
  taskId: NodeId,
  /** For a follow-up sent to a finished child: the delegated task it continues. */
  originalTaskId: Schema.optional(NodeId),
  /** Null for a task that runs in a linked environment; see `remoteChild`. */
  childThreadId: Schema.NullOr(ThreadId),
  /** The linked environment and thread a remote task runs as. */
  remoteChild: Schema.optional(
    Schema.Struct({ environmentId: EnvironmentId, threadId: ThreadId, label: Schema.String }),
  ),
  link: Schema.optional(Schema.String),
  childRunId: Schema.NullOr(RunId),
  childNodeId: NodeId,
  status: OrchestratorMcpDelegatedTaskStatus.annotate({
    description:
      "starting means the child's provider has not started its turn yet, so no work has begun.",
  }),
  workState: Schema.Literals(["working", "waiting_for_children", "result_available"]),
  hasPendingChildRuns: Schema.Boolean,
  latestTerminalRunId: Schema.NullOr(RunId),
  latestTerminalStatus: Schema.NullOr(OrchestratorMcpTerminalDelegatedTaskStatus),
  latestTerminalSummary: Schema.NullOr(Schema.String),
  latestTerminalResultContextTransferId: Schema.NullOr(ContextTransferId),
  providerInstanceId: ProviderInstanceId,
  model: Schema.NullOr(Schema.String),
  executedModel: Schema.optional(OrchestratorMcpExecutedModel),
  options: Schema.optional(Schema.Array(ProviderOptionSelection)),
  summary: Schema.NullOr(Schema.String),
  resultContextTransferId: Schema.NullOr(ContextTransferId),
  hasPendingQuestion: Schema.Boolean.annotate({
    description:
      "A question blocks the child and ends a wait. Answer via `weave_pending_request` on `childThreadId`, or the user does.",
  }),
  pendingApproval: Schema.NullOr(
    Schema.Struct({ requestId: RuntimeRequestId, kind: ProviderRequestKind, runId: RunId }),
  ).annotate({
    description: "Oldest pending approval, or null. Ends a wait. Grants no approval rights.",
  }),
  waitTimedOut: Schema.Boolean.annotate({
    description: "True only on the timed-out wait call. The child keeps running.",
  }),
  /** Where the child's conversation came from; absent for a fresh child. */
  context: Schema.optional(
    Schema.Struct({
      threadId: ThreadId,
      runId: RunId,
      checkpointId: Schema.NullOr(CheckpointId),
      strategy: Schema.Literals(["pending", "native_fork", "portable_context", "failed"]),
      changesSincePoint: Schema.optional(Schema.String),
    }),
  ),
  next: Schema.optional(OrchestratorMcpRunningTaskNext),
});
export type OrchestratorMcpDelegateTaskResult = typeof OrchestratorMcpDelegateTaskResult.Type;

export const OrchestratorMcpTaskStatusInput = Schema.Struct({
  taskId: NodeId,
});
export type OrchestratorMcpTaskStatusInput = typeof OrchestratorMcpTaskStatusInput.Type;

export const OrchestratorMcpTaskProgressResult = Schema.Struct({
  taskId: NodeId,
  originalTaskId: Schema.optional(NodeId),
  title: Schema.String,
  status: Schema.Literals(["working", "waiting", "done", "question"]),
  outcome: OrchestratorMcpDelegatedTaskStatus,
  childThreadId: Schema.NullOr(ThreadId),
  link: Schema.optional(Schema.String),
  pendingApproval: OrchestratorMcpDelegateTaskResult.fields.pendingApproval,
  pendingRequestCount: Schema.NullOr(NonNegativeInt),
  pendingBackgroundWorkCount: Schema.NullOr(Schema.Number).annotate({
    description:
      "Pending background tasks and children. Null when remote live progress is unavailable.",
  }),
  lastAssistantReply: Schema.NullOr(
    Schema.Struct({
      runId: Schema.NullOr(RunId),
      text: Schema.String.check(Schema.isMaxLength(500)),
      truncated: Schema.Boolean,
      isFinal: Schema.Boolean,
    }),
  ),
  progressAvailable: Schema.Boolean,
});
export type OrchestratorMcpTaskProgressResult = typeof OrchestratorMcpTaskProgressResult.Type;

export const OrchestratorMcpTaskCancelInput = Schema.Struct({
  taskId: NodeId,
  reason: Schema.optional(Schema.String.check(Schema.isMaxLength(2_000))),
  clientRequestId: Schema.optional(OrchestratorMcpClientRequestId),
});
export type OrchestratorMcpTaskCancelInput = typeof OrchestratorMcpTaskCancelInput.Type;

export const OrchestratorMcpTaskCancelResult = Schema.Struct({
  taskId: NodeId,
  status: Schema.Literals([
    "cancel_requested",
    ...OrchestratorMcpTerminalDelegatedTaskStatus.literals,
  ]),
});
export type OrchestratorMcpTaskCancelResult = typeof OrchestratorMcpTaskCancelResult.Type;

export const OrchestratorMcpCreateThreadRequest = Schema.Struct({
  prompt: Schema.optional(OrchestratorMcpPrompt),
  title: Schema.optional(OrchestratorMcpTitle),
  target: Schema.optional(OrchestratorMcpTarget),
  runtimeMode: Schema.optional(OrchestratorMcpRuntimeMode),
  interactionMode: Schema.optional(OrchestratorMcpInteractionMode),
});
export type OrchestratorMcpCreateThreadRequest = typeof OrchestratorMcpCreateThreadRequest.Type;

export const OrchestratorMcpCreateThreadsInput = Schema.Struct({
  threads: Schema.Array(OrchestratorMcpCreateThreadRequest).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(20),
  ),
  clientRequestId: Schema.optional(OrchestratorMcpClientRequestId),
});
export type OrchestratorMcpCreateThreadsInput = typeof OrchestratorMcpCreateThreadsInput.Type;

export const OrchestratorMcpCreatedThreadStatus = Schema.Union([
  Schema.Literal("idle"),
  Schema.Literal("preparing"),
  OrchestratorMcpDelegatedTaskStatus,
  Schema.Literal("rolled_back"),
]);
export type OrchestratorMcpCreatedThreadStatus = typeof OrchestratorMcpCreatedThreadStatus.Type;

export const OrchestratorMcpCreatedThread = Schema.Struct({
  threadId: ThreadId,
  link: Schema.optional(Schema.String),
  runId: Schema.NullOr(RunId),
  status: OrchestratorMcpCreatedThreadStatus,
  title: Schema.String,
  createdBy: OrchestrationV2Actor,
  creationSource: OrchestrationV2CreationSource,
  providerInstanceId: ProviderInstanceId,
  model: Schema.String,
});
export type OrchestratorMcpCreatedThread = typeof OrchestratorMcpCreatedThread.Type;

export const OrchestratorMcpCreateThreadsResult = Schema.Struct({
  threads: Schema.Array(OrchestratorMcpCreatedThread),
});
export type OrchestratorMcpCreateThreadsResult = typeof OrchestratorMcpCreateThreadsResult.Type;

export const OrchestratorMcpThreadStatus = Schema.Union([
  Schema.Literal("idle"),
  OrchestrationV2RunStatus,
]);
export type OrchestratorMcpThreadStatus = typeof OrchestratorMcpThreadStatus.Type;

const OrchestratorMcpProjectTarget = Schema.optional(
  ProjectId.annotate({
    description: "Project to use. Default: your thread's project. Required outside a thread.",
  }),
);

/**
 * A linked environment to act in instead of this one. The tools that take it
 * forward the call there, where the link's access and the caller's own modes
 * both apply.
 */
export const OrchestratorMcpEnvironmentTarget = Schema.optional(
  EnvironmentId.annotate({
    description:
      "Linked environment to act in. Omit for this one. Ids are then that environment's.",
  }),
);

// Codex hides `minimum` and `maximum` from the model, so a value above the maximum clamps on
// decode instead of failing the call; pagination returns the rest. Values below 1 still fail:
// 0 asks for nothing, and answering it with one item would be a different request.
export const clampedPositiveInt = (maximum: number) =>
  PositiveInt.pipe(
    Schema.decodeTo(
      PositiveInt.check(Schema.isLessThanOrEqualTo(maximum)),
      SchemaTransformation.transform({
        decode: (value) => Math.min(value, maximum),
        encode: (value) => value,
      }),
    ),
  );

export const OrchestratorMcpThreadListInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  projectId: OrchestratorMcpProjectTarget,
  allProjects: Schema.optional(Schema.Boolean),
  statuses: Schema.optional(
    Schema.Array(OrchestratorMcpThreadStatus).check(Schema.isMaxLength(10)),
  ),
  titleContains: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  settled: Schema.optional(Schema.Boolean),
  snoozed: Schema.optional(Schema.Boolean),
  includeSubagents: Schema.optional(Schema.Boolean),
  cursor: Schema.optional(NonNegativeInt),
  limit: Schema.optional(clampedPositiveInt(100)),
});
export type OrchestratorMcpThreadListInput = typeof OrchestratorMcpThreadListInput.Type;

/** state is null until the host is read. */
export const OrchestratorMcpThreadPullRequest = Schema.Struct({
  ...ThreadPullRequestKey.fields,
  url: TrimmedNonEmptyString,
  source: ThreadPullRequestLinkSource,
  state: Schema.NullOr(PullRequestState),
  watching: Schema.Boolean,
  watchStartedAt: Schema.NullOr(IsoDateTime),
});
export type OrchestratorMcpThreadPullRequest = typeof OrchestratorMcpThreadPullRequest.Type;

/** Background work still open on the thread, as its provider reported it. */
export const OrchestratorMcpThreadBackgroundTask = Schema.Struct({
  taskId: TrimmedNonEmptyString,
  kind: Schema.Literals(["subagent", "command", "monitor", "background_task"]),
  description: Schema.optional(TrimmedNonEmptyString),
  /** The agent waits on this command or monitor. Other kinds always hold the thread. */
  awaited: Schema.optional(Schema.Literal(true)),
  childThreadId: Schema.optional(ThreadId),
});
export type OrchestratorMcpThreadBackgroundTask = typeof OrchestratorMcpThreadBackgroundTask.Type;

export const OrchestratorMcpThreadListItem = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  title: Schema.String,
  link: Schema.optional(Schema.String),
  createdBy: OrchestrationV2Actor,
  creationSource: OrchestrationV2CreationSource,
  status: OrchestratorMcpThreadStatus,
  latestRunId: Schema.NullOr(RunId),
  providerInstanceId: ProviderInstanceId,
  model: Schema.String,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  linkedPullRequest: Schema.NullOr(ThreadLinkedPullRequest),
  /** Up to 5 open linked pull requests, watched first; list_thread_pull_requests pages all of them. */
  pullRequests: Schema.optional(Schema.Array(OrchestratorMcpThreadPullRequest)),
  pullRequestCount: Schema.optional(NonNegativeInt),
  openPullRequestCount: Schema.optional(NonNegativeInt),
  settled: Schema.Boolean,
  settledAt: Schema.NullOr(IsoDateTime),
  snoozed: Schema.Boolean,
  snoozedUntil: Schema.NullOr(IsoDateTime),
  snoozedIndefinitely: Schema.optionalKey(Schema.Literal(true)),
  /** Absent from linked environments that predate it. */
  pinned: Schema.optional(Schema.Boolean),
  labels: Schema.optional(Schema.Array(Schema.String)),
  /** Absent from linked environments that predate it. */
  blockedOnThreadWait: Schema.optional(Schema.Boolean),
  /** Absent from linked environments that predate it. */
  pendingBackgroundTasks: Schema.optional(Schema.Array(OrchestratorMcpThreadBackgroundTask)),
  parentThreadId: Schema.NullOr(ThreadId),
  relationshipToParent: Schema.NullOr(Schema.Literals(["fork", "subagent"])),
  /** The linked environment's thread that delegated this one; absent otherwise. */
  delegatedFrom: Schema.optional(OrchestrationV2DelegatedFrom),
  itemCount: NonNegativeInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type OrchestratorMcpThreadListItem = typeof OrchestratorMcpThreadListItem.Type;

export const OrchestratorMcpThreadListResult = Schema.Struct({
  /** null with `allProjects`. */
  projectId: Schema.NullOr(ProjectId),
  currentThreadId: Schema.NullOr(ThreadId),
  threads: Schema.Array(OrchestratorMcpThreadListItem),
  /** Settled delegates hidden when listing unsettled threads in the selected project and title scope. */
  hiddenSettledDelegates: Schema.optionalKey(NonNegativeInt),
  nextCursor: Schema.NullOr(NonNegativeInt),
  total: NonNegativeInt,
});
export type OrchestratorMcpThreadListResult = typeof OrchestratorMcpThreadListResult.Type;

export const OrchestratorMcpThreadReadInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  threadId: ThreadId,
  progressOnly: Schema.optional(Schema.Boolean),
  itemId: Schema.optional(TurnItemId),
  textOffset: Schema.optional(NonNegativeInt),
  view: Schema.optional(Schema.Literals(["messages", "activity"])),
  afterPosition: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(-1))),
  beforePosition: Schema.optional(NonNegativeInt),
  limit: Schema.optional(clampedPositiveInt(100)).annotate({ description: "Max 100." }),
  runLimit: Schema.optional(clampedPositiveInt(50)).annotate({ description: "Max 50." }),
  maxCharsPerItem: Schema.optional(clampedPositiveInt(20_000)).annotate({
    description: "Max 20000.",
  }),
});
export type OrchestratorMcpThreadReadInput = typeof OrchestratorMcpThreadReadInput.Type;

export const OrchestratorMcpThreadDetail = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  title: Schema.String,
  link: Schema.optional(Schema.String),
  createdBy: OrchestrationV2Actor,
  creationSource: OrchestrationV2CreationSource,
  status: OrchestratorMcpThreadStatus,
  latestRunId: Schema.NullOr(RunId),
  activeRunId: Schema.NullOr(RunId),
  providerInstanceId: ProviderInstanceId,
  model: Schema.String,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  linkedPullRequest: Schema.NullOr(ThreadLinkedPullRequest),
  /** Up to 5 open linked pull requests, watched first, on the first page only; list_thread_pull_requests pages all of them. */
  pullRequests: Schema.optional(Schema.Array(OrchestratorMcpThreadPullRequest)),
  pullRequestCount: Schema.optional(NonNegativeInt),
  openPullRequestCount: Schema.optional(NonNegativeInt),
  titleRegeneration: Schema.NullOr(ThreadTitleRegeneration),
  lastTitleRegeneration: Schema.optional(Schema.NullOr(LastThreadTitleRegeneration)),
  branch: Schema.NullOr(Schema.String),
  worktreePath: Schema.NullOr(Schema.String),
  parentThreadId: Schema.NullOr(ThreadId),
  relationshipToParent: Schema.NullOr(Schema.Literals(["fork", "subagent"])),
  /** The linked environment's thread that delegated this one; absent otherwise. */
  delegatedFrom: Schema.optional(OrchestrationV2DelegatedFrom),
  /** Set when nobody confirmed what the thread brought from another computer. */
  unconfirmed: Schema.optional(Schema.String),
  runCount: NonNegativeInt,
  itemCount: NonNegativeInt,
  pendingRequestCount: NonNegativeInt,
  archived: Schema.Boolean,
  settled: Schema.Boolean,
  settledAt: Schema.NullOr(IsoDateTime),
  snoozed: Schema.Boolean,
  snoozedUntil: Schema.NullOr(IsoDateTime),
  snoozedIndefinitely: Schema.optionalKey(Schema.Literal(true)),
  /** Absent from linked environments that predate it. */
  pinned: Schema.optional(Schema.Boolean),
  labels: Schema.optional(Schema.Array(ThreadMcpLabel)),
  /** Absent from linked environments that predate it. */
  blockedOnThreadWait: Schema.optional(Schema.Boolean),
  /** Absent from linked environments that predate it. */
  pendingBackgroundTasks: Schema.optional(Schema.Array(OrchestratorMcpThreadBackgroundTask)),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type OrchestratorMcpThreadDetail = typeof OrchestratorMcpThreadDetail.Type;

export const OrchestratorMcpThreadRun = Schema.Struct({
  runId: RunId,
  ordinal: PositiveInt,
  status: OrchestrationV2RunStatus,
  providerInstanceId: ProviderInstanceId,
  model: Schema.String,
  executedModel: Schema.optional(OrchestratorMcpExecutedModel),
  requestedAt: IsoDateTime,
  startedAt: Schema.NullOr(IsoDateTime),
  completedAt: Schema.NullOr(IsoDateTime),
  restartContinuationOfRunId: Schema.optional(RunId),
  mergedIntoRunId: Schema.optional(RunId),
});
export type OrchestratorMcpThreadRun = typeof OrchestratorMcpThreadRun.Type;

export const OrchestratorMcpThreadTimelineItem = Schema.Struct({
  position: NonNegativeInt,
  visibility: Schema.Literals(["local", "inherited", "synthetic"]),
  sourceThreadId: ThreadId,
  itemId: TurnItemId,
  subagentId: Schema.optional(NodeId),
  runId: Schema.NullOr(RunId),
  messageId: Schema.NullOr(MessageId),
  createdBy: Schema.NullOr(OrchestrationV2Actor),
  creationSource: Schema.NullOr(OrchestrationV2CreationSource),
  senderThreadId: Schema.optional(ThreadId),
  /** Who sent a `user_message` that the user did not write, or may not have written. */
  sender: Schema.optional(Schema.String),
  /** Task wake provenance for linked followers that collect the run's answers. */
  taskAnswerOrigin: Schema.optional(
    Schema.Union([
      Schema.Literal("external"),
      Schema.Literal("self"),
      Schema.Literal("monitor"),
      Schema.Struct({ continuesRunId: RunId }),
    ]),
  ),
  /** The item's run for linked followers paging beyond the recent-run list. */
  taskAnswerRun: Schema.optional(OrchestratorMcpThreadRun),
  /** Set when Weavewing sent this `/compact` itself; `createdBy` stays the stored actor. */
  idleCompaction: Schema.optional(OrchestrationV2IdleCompaction),
  type: Schema.String,
  status: OrchestrationV2TurnItemStatus,
  title: Schema.NullOr(Schema.String),
  text: Schema.NullOr(Schema.String),
  textTruncated: Schema.Boolean,
  nextTextOffset: Schema.optional(Schema.NullOr(NonNegativeInt)),
  updatedAt: IsoDateTime,
});
export type OrchestratorMcpThreadTimelineItem = typeof OrchestratorMcpThreadTimelineItem.Type;

export const OrchestratorMcpThreadProgress = Schema.Struct({
  status: OrchestratorMcpTaskProgressResult.fields.status,
  pendingRequestCount: NonNegativeInt,
  pendingBackgroundWorkCount: NonNegativeInt,
  lastAssistantReply: OrchestratorMcpTaskProgressResult.fields.lastAssistantReply,
});
export type OrchestratorMcpThreadProgress = typeof OrchestratorMcpThreadProgress.Type;

const GroupSummary = Schema.Struct({
  id: Group.fields.id,
  name: Group.fields.name,
  parentId: Group.fields.parentId,
  homeProject: Group.fields.homeProject,
  kind: Group.fields.kind,
  order: Group.fields.order,
  status: Group.fields.status,
  statusReason: Group.fields.statusReason,
  waitsForGoalId: Group.fields.waitsForGoalId,
});
const GroupWithoutAttachments = Group.mapFields(
  ({
    documentLinks: _links,
    documentLinkRevision: _revision,
    sourceCheckSnapshots: _snapshots,
    keepChecking: _keepChecking,
    ...fields
  }) => fields,
);
const McpGroupHistoryChange = Schema.Union([
  GroupHistoryChange.members[0].mapFields((fields) => ({
    ...fields,
    before: Schema.NullOr(GroupWithoutAttachments),
    after: Schema.NullOr(GroupWithoutAttachments),
  })),
  GroupHistoryChange.members[1],
]);

export const OrchestratorMcpGroupListInput = Schema.Struct({
  groupId: Schema.optionalKey(GroupId),
  goalId: Schema.optionalKey(GroupId),
  history: Schema.optionalKey(AgentGroupHistoryInput),
  leadThreadId: Schema.optionalKey(ThreadId),
});
export type OrchestratorMcpGroupListInput = typeof OrchestratorMcpGroupListInput.Type;

export const OrchestratorMcpGroupListResult = Schema.Struct({
  groups: Schema.Array(GroupSummary),
  history: Schema.optionalKey(
    GroupHistoryPage.mapFields(({ goalPlans: _goalPlans, ...fields }) => ({
      ...fields,
      entries: Schema.Array(
        GroupHistoryEntry.mapFields((entry) => ({
          ...entry,
          changes: Schema.Array(McpGroupHistoryChange),
        })),
      ),
    })),
  ),
  documentLinks: Schema.optionalKey(
    Schema.Array(
      GroupDocumentLink.mapFields((fields) => ({
        ...fields,
        sourceRevision: Schema.optionalKey(Schema.String),
        summaryRevision: Schema.optionalKey(Schema.Number),
        summaryStatus: Schema.optionalKey(Schema.Literals(["missing", "current", "stale"])),
      })),
    ),
  ),
  openGoals: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        goal: GroupWithoutAttachments.mapFields(
          ({ decisions: _decisions, checks: _checks, ...fields }) => fields,
        ),
        memberships: Schema.Array(GroupMembership),
      }),
    ),
  ),
  /** What is wanted and what is so far recorded, told apart in words. */
  standing: Schema.optionalKey(Schema.String),
  notes: Schema.optionalKey(Group.fields.notes),
  /** One goal's newest ticket links, and how many older ones are left out. */
  trackerLinks: Schema.optionalKey(
    Schema.Array(GroupTrackerLinkInput.mapFields(Struct.omit(["id", "target"]))),
  ),
  trackerLinksLeftOut: Schema.optionalKey(NonNegativeInt),
  decisions: Group.fields.decisions,
  checks: Group.fields.checks,
  sourceCheckSnapshots: Group.fields.sourceCheckSnapshots,
  /** One goal's planned phases without a result. */
  planned: Schema.optionalKey(Schema.Array(GoalPlannedPhase)),
  /** Only for a blocked goal. */
  whenWaitIsOver: Schema.optionalKey(Schema.String),
});
/** Tells an agent that reads a blocked goal how to get it going again. */
export const GOAL_WAIT_OVER_HINT =
  "If what this goal waits for has happened, call weave_thread_group_update with action wait_over and this groupId. The goal becomes active and its threads start.";
export type OrchestratorMcpGroupListResult = typeof OrchestratorMcpGroupListResult.Type;

const GroupUpdateFields = {
  groupId: GroupId,
  clientRequestId: Schema.optionalKey(OrchestratorMcpClientRequestId),
};
const ThreadGroupUpdateFields = {
  ...GroupUpdateFields,
  threadId: Schema.optionalKey(ThreadId),
};

const GoalName = GroupName.annotate({
  description: "The outcome the related work delivers together.",
});
/** The server checks its length; a plain string keeps the advertised schema small. */
const Purpose = Schema.String;
const GoalNotes = GroupNotes.annotate({
  description: "Brief plain-language status. Omit ticket keys and branch names.",
});
const GoalThreadRelation = GroupMembershipRelation.annotate({
  description: "A member works on it. A thread that watches is woken when it changes.",
});

const InitiativeName = GroupName.annotate({
  description: "The shared effort, in a few words a person would recognize.",
});
const NewGroupThreadIds = Schema.Array(ThreadId)
  .check(Schema.isMaxLength(50))
  .annotate({ description: "Threads to add as members." });
const InitiativeLeadThreadId = ThreadId.annotate({
  description: "A top-level thread to lead the arc; it is added as a member.",
});

const {
  files: _keptFiles,
  findings: _findings,
  fixes: _fixes,
  rechecked: _rechecked,
  name: _name,
  subject: _subject,
  ...GoalReportFields
} = GoalEvidenceReport.fields;
/** Agents name files by path; Weavewing keeps a copy of each picture. */
const GoalReportInput = Schema.Struct({
  ...GoalReportFields,
  name: Schema.optionalKey(Schema.String),
  subject: Schema.optionalKey(Schema.String),
  /** A new finding has text; a number names one the goal already has. */
  findings: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        number: Schema.optionalKey(Schema.Int),
        text: Schema.optionalKey(Schema.String),
        state: GoalFindingState,
        reason: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
  files: Schema.optionalKey(Schema.Array(Schema.String)),
});

/** Plain types: the server says what is missing in words an agent can act on. */
export const OrchestratorMcpGoalReviewInput = Schema.Struct({
  action: Schema.Literals(["offer", "withdraw"]),
  goalId: GroupId,
  question: Schema.optionalKey(Schema.String),
  why: Schema.optionalKey(Schema.String),
  files: Schema.optionalKey(Schema.Array(Schema.String)),
  results: Schema.optionalKey(Schema.Array(Schema.Int)),
  proven: Schema.optionalKey(Schema.Array(Schema.String)),
  unproven: Schema.optionalKey(Schema.Array(Schema.String)),
  reviewId: Schema.optionalKey(Schema.String),
});
export type OrchestratorMcpGoalReviewInput = typeof OrchestratorMcpGoalReviewInput.Type;
/** The server checks lengths; plain strings keep the advertised schema small. */
export const OrchestratorMcpGoalPlanInput = Schema.Struct({
  goalId: GroupId,
  phases: Schema.Array(Schema.Struct({ ...GoalPlannedPhase.fields, name: Schema.String })),
  decidedBy: Schema.optionalKey(Schema.Literal("user")),
});
export type OrchestratorMcpGoalPlanInput = typeof OrchestratorMcpGoalPlanInput.Type;
export const OrchestratorMcpGoalPlanResult = Schema.Struct({
  planned: Schema.Array(GoalPlannedPhase),
  /** The names of the plan this one took the place of. */
  replaced: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type OrchestratorMcpGoalPlanResult = typeof OrchestratorMcpGoalPlanResult.Type;

export const OrchestratorMcpGoalReviewResult = Schema.Struct({ reviewId: GoalReviewId });
export type OrchestratorMcpGoalReviewResult = typeof OrchestratorMcpGoalReviewResult.Type;

/** Without an `id` the server makes one. */
const AgentTrackerLink = Schema.Struct({
  ...GroupTrackerLinkInput.fields,
  id: Schema.optionalKey(GroupTrackerLinkInput.fields.id),
});

export const OrchestratorMcpThreadGroupUpdateInput = Schema.Union([
  Schema.Struct({
    ...ThreadGroupUpdateFields,
    action: Schema.Literal("add"),
    relation: Schema.optionalKey(GoalThreadRelation),
    events: Schema.optionalKey(
      Schema.Array(GoalWatchEvent).check(Schema.isNonEmpty()).annotate({
        description: "Only with watches: wake for these alone. Omit to hear of all of them.",
      }),
    ),
    once: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Only with watches: end after the first update. A failed report does not end it.",
      }),
    ),
  }),
  Schema.Struct({
    ...ThreadGroupUpdateFields,
    action: Schema.Literal("set_relation"),
    relation: GoalThreadRelation,
  }),
  Schema.Struct({ ...ThreadGroupUpdateFields, action: Schema.Literal("remove") }),
  Schema.Struct({ ...ThreadGroupUpdateFields, action: Schema.Literal("set_lead") }),
  Schema.Struct({ ...GroupUpdateFields, action: Schema.Literal("clear_lead") }),
  Schema.Struct({
    ...GroupUpdateFields,
    action: Schema.Literal("create_goal"),
    initiativeId: GroupId,
    parentGoalId: Schema.optionalKey(
      GroupId.annotate({ description: "A goal in this arc to nest the new goal under." }),
    ),
    name: GoalName,
    purpose: Schema.optionalKey(Purpose),
    notes: Schema.optionalKey(GoalNotes),
    trackerLink: Schema.optionalKey(AgentTrackerLink),
  }),
  Schema.Struct({
    ...GroupUpdateFields,
    action: Schema.Literal("link_ticket"),
    trackerLink: AgentTrackerLink,
  }),
  Schema.Struct({
    ...GroupUpdateFields,
    action: Schema.Literal("create_initiative"),
    name: InitiativeName,
    threadIds: Schema.optionalKey(NewGroupThreadIds),
    leadThreadId: Schema.optionalKey(InitiativeLeadThreadId),
  }),
  Schema.Struct({
    ...GroupUpdateFields,
    action: Schema.Literal("create_group"),
    name: GroupName,
    threadIds: Schema.optionalKey(NewGroupThreadIds),
  }),
  Schema.Struct({
    ...GroupUpdateFields,
    action: Schema.Literal("move"),
    parentId: Schema.NullOr(GroupId).annotate({
      description:
        "For a goal, an arc or a goal already in the same arc. Otherwise a folder, or null for the top level.",
    }),
    order: Schema.optionalKey(
      NonNegativeInt.annotate({ description: "Zero-based position. Omit to put it last." }),
    ),
  }),
  Schema.Struct({
    ...GroupUpdateFields,
    action: Schema.Literal("rename"),
    name: GoalName,
    purpose: Schema.optionalKey(Purpose),
  }),
  Schema.Struct({
    ...GroupUpdateFields,
    action: Schema.Literal("add_evidence"),
    initiativeId: Schema.optionalKey(GroupId),
    completionSequence: Schema.optionalKey(PositiveInt),
    report: GoalReportInput,
  }),
  Schema.Struct({ ...GroupUpdateFields, action: Schema.Literal("set_notes"), notes: GoalNotes }),
  Schema.Struct({
    ...GroupUpdateFields,
    action: Schema.Literal("record_check"),
    checkId: GoalCheckId,
    expectedVersion: NonNegativeInt,
    check: GoalCheckRecordInput,
  }),
  Schema.Struct({
    ...GroupUpdateFields,
    action: Schema.Literal("withdraw_check"),
    checkId: GoalCheckId,
    expectedVersion: PositiveInt,
  }),
  Schema.Struct({
    ...GroupUpdateFields,
    action: Schema.Literal("record_decision"),
    decisionId: GoalDecisionId,
    expectedVersion: NonNegativeInt,
    decision: GoalDecisionInput.mapFields((fields) => ({
      ...fields,
      source: Schema.optionalKey(
        GoalDecisionSource.mapFields((source) => ({
          ...source,
          environmentId: Schema.optionalKey(EnvironmentId),
          threadId: Schema.optionalKey(ThreadId),
        })),
      ),
    })),
  }),
  Schema.Struct({
    ...GroupUpdateFields,
    action: Schema.Literal("withdraw_decision"),
    decisionId: GoalDecisionId,
    expectedVersion: PositiveInt,
  }),
  Schema.Struct({
    ...GroupUpdateFields,
    action: Schema.Literal("attach_document"),
    linkId: GroupDocumentLinkId,
    source: Schema.Union([
      LocalGroupDocumentSource,
      Schema.Struct({
        kind: Schema.Literal("external"),
        path: TrimmedNonEmptyString.check(Schema.isMaxLength(4096)),
      }),
    ]),
    choice: GroupDocumentChoice,
  }),
  Schema.Struct({
    ...GroupUpdateFields,
    action: Schema.Literal("set_document_loading"),
    linkId: GroupDocumentLinkId,
    expectedRevision: GroupDocumentLink.fields.revision,
    choice: GroupDocumentChoice,
  }),
  Schema.Struct({
    ...GroupUpdateFields,
    action: Schema.Literal("save_document_summary"),
    linkId: GroupDocumentLinkId,
    expectedRevision: GroupDocumentLink.fields.revision,
    expectedSourceRevision: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
    expectedSummaryRevision: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
    summary: TrimmedNonEmptyString.check(Schema.isMaxLength(4096)),
  }),
  Schema.Struct({
    ...GroupUpdateFields,
    action: Schema.Literal("detach_document"),
    linkId: GroupDocumentLinkId,
    expectedRevision: GroupDocumentLink.fields.revision,
  }),
  Schema.Struct({ ...GroupUpdateFields, action: Schema.Literal("confirm") }),
  Schema.Struct({
    ...GroupUpdateFields,
    action: Schema.Literal("set_status"),
    status: GoalStatus,
    reason: Schema.optionalKey(
      GoalStatusReason.annotate({
        description:
          "Required for a paused or blocked goal: what it waits on or why it stopped. With needs_you: what you need from the user. With dropped: why. Omit otherwise and for arcs.",
      }),
    ),
    waitsForGoalId: Schema.optionalKey(
      Schema.NullOr(GroupId).annotate({
        description:
          "Only with blocked: the goal it waits for. When that goal is done, this one becomes active and its threads are woken. Null clears it.",
      }),
    ),
  }),
  Schema.Struct({ ...GroupUpdateFields, action: Schema.Literal("wait_over") }),
]);
export type OrchestratorMcpThreadGroupUpdateInput =
  typeof OrchestratorMcpThreadGroupUpdateInput.Type;

export const OrchestratorMcpThreadReadResult = Schema.Struct({
  groups: Schema.optionalKey(Schema.Array(GroupSummary)),
  groupMemberships: Schema.optionalKey(Schema.Array(GroupMembership)),
  progress: Schema.optional(OrchestratorMcpThreadProgress),
  thread: OrchestratorMcpThreadDetail,
  recentRuns: Schema.Array(OrchestratorMcpThreadRun),
  items: Schema.Array(OrchestratorMcpThreadTimelineItem),
  /** What Weavewing adds to a helper's report when it hands it to the lead. */
  note: Schema.optional(Schema.String),
  nextPosition: Schema.NullOr(NonNegativeInt),
  hasMore: Schema.Boolean,
  /** null when nothing is older than the page. Missing from peers that only read forward. */
  earlierPosition: Schema.optional(Schema.NullOr(NonNegativeInt)),
});
export type OrchestratorMcpThreadReadResult = typeof OrchestratorMcpThreadReadResult.Type;

export const OrchestratorMcpThreadSendInput = Schema.Struct({
  origin: Schema.optional(ThreadTurnOrigin),
  environmentId: OrchestratorMcpEnvironmentTarget,
  threadId: ThreadId,
  alsoTo: Schema.optional(
    Schema.Array(ThreadId)
      .check(Schema.isMaxLength(ASK_THREADS_MAX - 1))
      .annotate({
        description: "Up to 19 more threads here to ask the same. Replies arrive together.",
      }),
  ),
  message: OrchestratorMcpPrompt,
  replyTo: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))),
  mode: Schema.optional(Schema.Literals(["auto", "queue", "steer", "restart"])),
  freshContext: Schema.optional(
    Schema.Boolean.annotate({
      description: "New session without the thread's earlier context, like /clear. Never steers.",
    }),
  ),
  reply: Schema.optional(
    Schema.Boolean.annotate({
      description: "Default true: ask for a reply.",
    }),
  ),
  clientRequestId: Schema.optional(OrchestratorMcpClientRequestId),
});
export type OrchestratorMcpThreadSendInput = typeof OrchestratorMcpThreadSendInput.Type;

export const OrchestratorMcpThreadSendResult = Schema.Struct({
  threadId: ThreadId,
  link: Schema.optional(Schema.String),
  messageId: MessageId,
  replyToMessageId: Schema.optional(MessageId),
  runId: RunId,
  taskId: Schema.optional(NodeId),
  status: OrchestrationV2RunStatus,
  delivery: Schema.Literals(["started", "queued", "steered", "restarted"]),
  /** True when the thread's outcome will arrive in the sender as a message. */
  reply: Schema.optional(Schema.Boolean),
  /** Why an `auto` send waits: the approval the user has not answered there. */
  waitingApproval: Schema.optional(Schema.String),
  /** What a send that could have steered waits for instead. */
  queuedUntil: Schema.optional(Schema.String),
  /** What became of the message in each thread of `alsoTo`. */
  others: Schema.optional(
    Schema.Array(
      Schema.Struct({
        threadId: ThreadId,
        link: Schema.optional(Schema.String),
        delivery: Schema.optional(Schema.Literals(["started", "queued", "steered", "restarted"])),
        reply: Schema.optional(Schema.Boolean),
        error: Schema.optional(Schema.String),
      }),
    ),
  ),
});
export type OrchestratorMcpThreadSendResult = typeof OrchestratorMcpThreadSendResult.Type;

export const OrchestratorMcpThreadWaitInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  threadId: ThreadId,
  runId: Schema.optional(RunId),
  timeoutMs: Schema.optional(Schema.Finite),
  untilDelegatedWorkSettled: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "Also wait for its delegated and background tasks and their completions to settle. `resultRun` then names the run with its final answer.",
    }),
  ),
});
export type OrchestratorMcpThreadWaitInput = typeof OrchestratorMcpThreadWaitInput.Type;

export const OrchestratorMcpThreadWaitResult = Schema.Struct({
  threadId: ThreadId,
  runId: Schema.NullOr(RunId),
  status: OrchestratorMcpThreadStatus,
  timedOut: Schema.Boolean,
  /** Requests this run acknowledged. Only returned to the linked environment that asked. */
  acknowledgedReplyMessageIds: Schema.optionalKey(Schema.Array(MessageId)),
  next: Schema.optional(OrchestratorMcpRunningTaskNext),
  /** With untilDelegatedWorkSettled, once settled: the run whose reply is the thread's result. */
  resultRun: Schema.optional(Schema.Struct({ runId: RunId, status: OrchestrationV2RunStatus })),
});
export type OrchestratorMcpThreadWaitResult = typeof OrchestratorMcpThreadWaitResult.Type;

export const OrchestratorMcpThreadInterruptInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  threadId: ThreadId,
  runId: Schema.optional(RunId),
  reason: Schema.optional(Schema.String.check(Schema.isMaxLength(2_000))),
  /**
   * Stop the thread as its Stop button does instead: interrupt its running
   * turn whichever run that is, hold its queued messages, end its pull request
   * watches and stop every task it delegated. `runId` is then not used.
   */
  stop: Schema.optional(Schema.Boolean),
  clientRequestId: Schema.optional(OrchestratorMcpClientRequestId),
});
export type OrchestratorMcpThreadInterruptInput = typeof OrchestratorMcpThreadInterruptInput.Type;

export const OrchestratorMcpThreadInterruptResult = Schema.Struct({
  threadId: ThreadId,
  runId: Schema.NullOr(RunId),
  status: Schema.Union([
    Schema.Literal("interrupt_requested"),
    Schema.Literal("no_active_run"),
    Schema.Literals(["completed", "failed", "cancelled", "interrupted", "rolled_back"]),
  ]),
});
export type OrchestratorMcpThreadInterruptResult = typeof OrchestratorMcpThreadInterruptResult.Type;

export const OrchestratorMcpCapabilitiesInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  search: Schema.optional(
    TrimmedNonEmptyString.check(Schema.isMaxLength(200)).annotate({
      description: "Match model ids and labels. Replaces the short list.",
    }),
  ),
});
export type OrchestratorMcpCapabilitiesInput = typeof OrchestratorMcpCapabilitiesInput.Type;

export const OrchestratorMcpModelOption = Schema.Struct({
  id: Schema.String,
  values: Schema.Array(ProviderOptionSelectionValue),
  default: Schema.optional(ProviderOptionSelectionValue),
});
export type OrchestratorMcpModelOption = typeof OrchestratorMcpModelOption.Type;

export const OrchestratorMcpProviderCapability = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  driverKind: ProviderDriverKind,
  displayName: Schema.NullOr(Schema.String),
  models: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      /** Omitted when it only restates the id. */
      label: Schema.optional(Schema.String),
      options: Schema.optional(Schema.Array(OrchestratorMcpModelOption)),
    }),
  ),
  /** Models left out of `models`: unlisted visible models, or matches past the cap with `search`. */
  omittedModels: Schema.optional(NonNegativeInt),
  runtimeModes: Schema.optional(Schema.Array(RuntimeMode)),
  canRunChildTask: Schema.Boolean,
  canRunCrossProviderChildTask: Schema.Boolean,
  constraints: Schema.Array(Schema.String),
});
export type OrchestratorMcpProviderCapability = typeof OrchestratorMcpProviderCapability.Type;

export const OrchestratorMcpEnvironmentLink = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  /** Whether it answered just now. An expired or unauthorized link must be linked again. */
  status: PeerLinkStatus,
  /** The most the linked environment lets this one's agents do there. */
  access: AuthMcpClientAccess,
  expiresAt: IsoDateTime,
  lastError: Schema.NullOr(Schema.String),
});
export type OrchestratorMcpEnvironmentLink = typeof OrchestratorMcpEnvironmentLink.Type;

export const OrchestratorMcpEnvironmentLinksResult = Schema.Struct({
  environmentId: EnvironmentId,
  links: Schema.Array(OrchestratorMcpEnvironmentLink),
  /** What to do when the machine the user means is not among `links`. */
  notListed: Schema.String,
});
export type OrchestratorMcpEnvironmentLinksResult =
  typeof OrchestratorMcpEnvironmentLinksResult.Type;

export const OrchestratorMcpCapabilitiesResult = Schema.Struct({
  parentThreadId: Schema.NullOr(ThreadId),
  inheritedProviderInstanceId: Schema.NullOr(ProviderInstanceId),
  inheritedModel: Schema.NullOr(Schema.String),
  inheritedOptions: Schema.optional(Schema.Array(ProviderOptionSelection)),
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  providers: Schema.Array(OrchestratorMcpProviderCapability),
  features: Schema.Struct({
    appOwnedSubagents: Schema.Boolean,
    asyncPolling: Schema.Boolean,
    cancellation: Schema.Boolean,
    batchThreadCreation: Schema.Boolean,
    threadManagement: Schema.Boolean,
    incrementalThreadRead: Schema.Boolean,
    scheduledTasks: Schema.Boolean,
    maxBatchThreads: Schema.Number,
  }),
});
export type OrchestratorMcpCapabilitiesResult = typeof OrchestratorMcpCapabilitiesResult.Type;

/** Model fields of `OrchestratorMcpTarget`. Options stay out: ~190 tool-list bytes, and a model switch resets them. */
export const OrchestratorMcpScheduleTarget = Schema.Struct({
  providerInstanceId: OrchestratorMcpTarget.fields.providerInstanceId,
  model: OrchestratorMcpTarget.fields.model,
}).annotate({
  description:
    "Model for every run, from `orchestrator_capabilities`. Omitted: new tasks use yours, updates keep it.",
});
export type OrchestratorMcpScheduleTarget = typeof OrchestratorMcpScheduleTarget.Type;

export const OrchestratorMcpScheduleReview = Schema.Struct({
  rules: Schema.Array(
    Schema.Struct({ title: TrimmedNonEmptyString, instructions: TrimmedNonEmptyString }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(MAX_REVIEW_RULES)),
  instructionFiles: Schema.optional(
    Schema.Array(ReviewInstructionFile).check(Schema.isMaxLength(MAX_REVIEW_INSTRUCTION_FILES)),
  ),
}).annotate({
  description:
    "Standards watcher: a tool-less review of threads. Use this even if inbox delivery is requested: findings go to the agent thread. Explain that the inbox is only for urgent or important alerts. Use `run_ended` for every turn and a cheap `target`.",
});
export type OrchestratorMcpScheduleReview = typeof OrchestratorMcpScheduleReview.Type;
export const OrchestratorMcpScheduleLimits = Schema.Struct({
  maxCostUsd: Schema.optional(
    Schema.Number.check(Schema.isBetween({ minimum: 0.01, maximum: 50 })),
  ),
  maxTokens: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))),
  maxSubagents: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10 })),
  ).annotate({ description: "Claude or Codex tasks only." }),
  subagentModels: Schema.optional(
    Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(8)),
  ).annotate({
    description: "Model ids or instanceId/model. Default: the task's model. Alone: max 10.",
  }),
  maxRunsPerHour: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 120 }))),
}).annotate({
  description:
    "Per run of the task's thread, user turns included; over budget stops it. Replaces stored limits; {} clears.",
});
export type OrchestratorMcpScheduleLimits = typeof OrchestratorMcpScheduleLimits.Type;

export const OrchestratorMcpScheduleTaskInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  projectId: OrchestratorMcpProjectTarget,
  prompt: OrchestratorMcpPrompt,
  schedule: OrchestratorMcpSchedule,
  title: Schema.optional(OrchestratorMcpTitle),
  enabled: Schema.optional(Schema.Boolean.annotate({ description: "Default true." })),
  bindToCurrentThread: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "Post here, else new thread per run. Unset: true in own project, else false; updates keep it.",
    }),
  ),
  useProjectRoot: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "Set true when creating an unbound task that should run in the project checkout. Unbound Git tasks otherwise request a new worktree.",
    }),
  ),
  freshSession: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "Runs share one thread but each starts a fresh session. Unbound: the first run makes the thread.",
    }),
  ),
  target: Schema.optional(OrchestratorMcpScheduleTarget),
  review: Schema.optional(OrchestratorMcpScheduleReview),
  limits: Schema.optional(OrchestratorMcpScheduleLimits),
  clientRequestId: Schema.optional(OrchestratorMcpClientRequestId),
});
export type OrchestratorMcpScheduleTaskInput = typeof OrchestratorMcpScheduleTaskInput.Type;

/** `schedule_task` creates a task, or updates one when `scheduledTaskId` is given. */
export const OrchestratorMcpSaveScheduledTaskInput = Schema.Struct({
  ...OrchestratorMcpScheduleTaskInput.fields,
  scheduledTaskId: Schema.optional(ScheduledTaskId),
  prompt: Schema.optional(OrchestratorMcpPrompt),
  schedule: Schema.optional(OrchestratorMcpSchedule),
});
export type OrchestratorMcpSaveScheduledTaskInput =
  typeof OrchestratorMcpSaveScheduledTaskInput.Type;

export const OrchestratorMcpScheduledTask = Schema.Struct({
  scheduledTaskId: ScheduledTaskId,
  title: Schema.String,
  prompt: Schema.String,
  enabled: Schema.Boolean,
  projectId: ProjectId,
  boundThreadId: Schema.NullOr(ThreadId),
  freshSession: Schema.Boolean,
  kind: Schema.Literals(["turn", "review"]),
  schedule: ScheduledTaskSchedule,
  model: Schema.Struct({
    providerInstanceId: ProviderInstanceId,
    model: Schema.String,
  }),
  limits: Schema.optional(OrchestratorMcpScheduleLimits),
  nextRunAt: Schema.NullOr(IsoDateTime),
  lastRunStatus: ScheduledTaskRunStatus,
  webhookSignature: Schema.optional(Schema.Literals(["none", "set"])),
  blockedByPolicy: Schema.optional(Schema.String).annotate({
    description: "Present when an administrator's policy stops this task from running.",
  }),
});
export type OrchestratorMcpScheduledTask = typeof OrchestratorMcpScheduledTask.Type;

export const OrchestratorMcpScheduleTaskResult = OrchestratorMcpScheduledTask;
export type OrchestratorMcpScheduleTaskResult = typeof OrchestratorMcpScheduleTaskResult.Type;

export const OrchestratorMcpListScheduledTasksInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  projectId: Schema.optional(
    ProjectId.annotate({
      description: "Default: your thread's project, or all outside a thread.",
    }),
  ),
  scheduledTaskId: Schema.optional(ScheduledTaskId),
});
export type OrchestratorMcpListScheduledTasksInput =
  typeof OrchestratorMcpListScheduledTasksInput.Type;

export const OrchestratorMcpListScheduledTasksResult = Schema.Struct({
  tasks: Schema.Array(OrchestratorMcpScheduledTask),
  /** Says how many automations are missing here, so that nobody takes the list for complete. */
  notListed: Schema.optional(Schema.String),
});
export type OrchestratorMcpListScheduledTasksResult =
  typeof OrchestratorMcpListScheduledTasksResult.Type;

export const OrchestratorMcpUpdateScheduledTaskInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  scheduledTaskId: ScheduledTaskId,
  prompt: Schema.optional(OrchestratorMcpPrompt),
  title: Schema.optional(OrchestratorMcpTitle),
  schedule: Schema.optional(OrchestratorMcpSchedule),
  enabled: Schema.optional(Schema.Boolean),
  bindToCurrentThread: Schema.optional(Schema.Boolean),
  freshSession: Schema.optional(Schema.Boolean),
  target: Schema.optional(OrchestratorMcpScheduleTarget),
  review: Schema.optional(OrchestratorMcpScheduleReview),
  limits: Schema.optional(OrchestratorMcpScheduleLimits),
});
export type OrchestratorMcpUpdateScheduledTaskInput =
  typeof OrchestratorMcpUpdateScheduledTaskInput.Type;

// Not trimmed: whitespace in a password matters. The check stays out of the advertised schema.
const PastedSecretValue = Schema.String.check(
  Schema.makeFilter((value: string) => value.length > 0, { expected: "a non-empty string" }),
);

export const OrchestratorMcpRequestSecretInput = Schema.Struct({
  label: TrimmedNonEmptyString.annotate({
    description: "Card title, such as 'GitHub webhook secret'.",
  }),
  reason: TrimmedNonEmptyString.annotate({
    description: "What it is for and where to get it. A link goes in `url`.",
  }),
  url: Schema.optional(
    TrimmedNonEmptyString.check(
      Schema.makeFilter((value) => secretRequestPageUrl(value) !== null, {
        expected: "an http(s) URL",
      }),
    ),
  ).annotate({
    description: "Sign-in or setup page for the value. Shown as a button.",
  }),
  placeholder: Schema.optional(TrimmedNonEmptyString),
  delivery: Schema.optional(Schema.Literals(["secretRef", "file"])).annotate({
    description: "secretRef (default) for a Weave tool; file for a command.",
  }),
  value: Schema.optional(PastedSecretValue).annotate({
    description: "Pasted in this thread; no card.",
  }),
  /** Default 10 minutes. */
  timeoutMs: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 60 * 60 * 1_000 })),
  ),
  clientRequestId: Schema.optional(OrchestratorMcpClientRequestId).annotate({
    description: "Retry key.",
  }),
});
export type OrchestratorMcpRequestSecretInput = typeof OrchestratorMcpRequestSecretInput.Type;

export const OrchestratorMcpRequestSecretResult = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("saved"),
    secretRef: SecretRef.annotate({
      description: "One-use. Pass to a tool that accepts a secretRef. You never see the value.",
    }),
  }),
  Schema.Struct({
    status: Schema.Literal("saved").annotate({ description: "file holds the value." }),
    file: Schema.String.annotate({
      description:
        "Owner-only file with the value. Read it inside commands and never print it. Deleted after 24 hours.",
    }),
  }),
  Schema.Struct({
    status: Schema.Literals(["declined", "cancelled", "timed_out"]).annotate({
      description:
        "declined: user chose not to; don't ask again. cancelled: ended with the run. timed_out: no answer in time. After cancelled or timed_out, ask again with a new `clientRequestId` only if still needed.",
    }),
    note: Schema.optional(Schema.String).annotate({ description: "What to do next." }),
  }),
]);
export type OrchestratorMcpRequestSecretResult = typeof OrchestratorMcpRequestSecretResult.Type;

export const OrchestratorMcpEnvironmentLinkInput = Schema.Struct({
  environmentId: Schema.optional(EnvironmentId).annotate({
    description:
      "The machine, when known, e.g. from a mentioned machine. Otherwise the user picks it in the card.",
  }),
  url: Schema.optional(TrimmedNonEmptyString).annotate({
    description:
      "Only an address the user gave: https, Tailscale, LAN or loopback. Never guess one.",
  }),
  hint: Schema.optional(TrimmedNonEmptyString).annotate({
    description: 'The user\'s words for the machine, e.g. "vps". Preselects it in the card.',
  }),
  reason: Schema.optional(TrimmedNonEmptyString).annotate({
    description: "One sentence for the card.",
  }),
  requestedAccess: Schema.optional(AuthMcpClientAccess).annotate({
    description: "Suggested access. The user picks; default approval-required.",
  }),
  clientRequestId: Schema.optional(OrchestratorMcpClientRequestId),
});
export type OrchestratorMcpEnvironmentLinkInput = typeof OrchestratorMcpEnvironmentLinkInput.Type;

export const OrchestratorMcpEnvironmentLinkResult = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("pending").annotate({
      description:
        "The card is waiting for the user. Their answer arrives as a message in this thread.",
    }),
    turnItemId: TurnItemId,
  }),
  Schema.Struct({
    status: Schema.Literal("linked"),
    environmentId: EnvironmentId.annotate({
      description: "Pass it as environmentId to act there; weave_environment_links lists it.",
    }),
    label: Schema.String,
    access: AuthMcpClientAccess.annotate({ description: "The access the user chose." }),
  }),
  Schema.Struct({
    status: Schema.Literals(["declined", "cancelled"]).annotate({
      description:
        "declined: the user chose not to. cancelled: the card closed unanswered, when the thread was stopped or archived.",
    }),
  }),
  Schema.Struct({
    status: Schema.Literal("failed"),
    message: Schema.String.annotate({
      description: "Why the other environment refused the link, as the user saw it.",
    }),
  }),
]);
export type OrchestratorMcpEnvironmentLinkResult = typeof OrchestratorMcpEnvironmentLinkResult.Type;

export const OrchestratorMcpEnvironmentUnlinkInput = Schema.Struct({
  environmentId: EnvironmentId.annotate({
    description: "The linked environment to forget, from weave_environment_links.",
  }),
});
export type OrchestratorMcpEnvironmentUnlinkInput =
  typeof OrchestratorMcpEnvironmentUnlinkInput.Type;

export const OrchestratorMcpEnvironmentUnlinkResult = Schema.Struct({
  environmentId: EnvironmentId,
  removed: Schema.Boolean,
});
export type OrchestratorMcpEnvironmentUnlinkResult =
  typeof OrchestratorMcpEnvironmentUnlinkResult.Type;

export const OrchestratorMcpDeleteScheduledTaskInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  scheduledTaskId: ScheduledTaskId,
});
export type OrchestratorMcpDeleteScheduledTaskInput =
  typeof OrchestratorMcpDeleteScheduledTaskInput.Type;

export const OrchestratorMcpDeleteScheduledTaskResult = Schema.Struct({
  scheduledTaskId: ScheduledTaskId,
  deleted: Schema.Boolean,
});
export type OrchestratorMcpDeleteScheduledTaskResult =
  typeof OrchestratorMcpDeleteScheduledTaskResult.Type;

const OrchestratorMcpWakeWhen = Schema.Union([
  ScheduledTaskWakeWhen,
  Schema.fromJsonString(ScheduledTaskWakeWhen).annotate({
    description: "JSON-text condition. Prefer the object form.",
  }),
]);

export const OrchestratorMcpSetWakeInput = Schema.Struct({
  prompt: OrchestratorMcpPrompt.annotate({
    description: "What to check or do on waking.",
  }),
  at: Schema.optional(ScheduledTaskRunAt).annotate({
    description: "ISO time with offset.",
  }),
  when: Schema.optional(OrchestratorMcpWakeWhen),
  title: Schema.optional(OrchestratorMcpTitle),
  clientRequestId: Schema.optional(OrchestratorMcpClientRequestId),
});
export type OrchestratorMcpSetWakeInput = typeof OrchestratorMcpSetWakeInput.Type;

export const OrchestratorMcpWake = Schema.Struct({
  wakeId: ScheduledTaskId,
  title: Schema.String,
  at: Schema.optional(Schema.String),
  when: Schema.optional(ScheduledTaskWakeWhen),
});
export type OrchestratorMcpWake = typeof OrchestratorMcpWake.Type;

export const OrchestratorMcpSetWakeResult = Schema.Struct({
  ...OrchestratorMcpWake.fields,
  pending: Schema.Array(Schema.Struct({ wakeId: ScheduledTaskId, title: Schema.String })).annotate({
    description: "This thread's other pending wakes.",
  }),
});
export type OrchestratorMcpSetWakeResult = typeof OrchestratorMcpSetWakeResult.Type;

export const OrchestratorMcpCancelWakeInput = Schema.Struct({
  wakeId: Schema.optional(ScheduledTaskId).annotate({
    description: "Omitted: all.",
  }),
});
export type OrchestratorMcpCancelWakeInput = typeof OrchestratorMcpCancelWakeInput.Type;

export const OrchestratorMcpCancelWakeResult = Schema.Struct({
  cancelled: Schema.Array(ScheduledTaskId),
});
export type OrchestratorMcpCancelWakeResult = typeof OrchestratorMcpCancelWakeResult.Type;

export class OrchestratorMcpFailure extends Schema.TaggedError<OrchestratorMcpFailure>()(
  "OrchestratorMcpFailure",
  {
    code: Schema.Literals([
      "capability_denied",
      "parent_not_active",
      "provider_unavailable",
      "model_unavailable",
      "runtime_mode_escalation_denied",
      "interaction_mode_escalation_denied",
      "task_not_found",
      "task_not_cancellable",
      "thread_not_found",
      "run_not_found",
      "thread_not_sendable",
      "thread_not_interruptible",
      "invalid_request",
      "orchestration_error",
      "thread_credential_required",
      "target_required",
    ]),
    message: Schema.String,
  },
) {}
