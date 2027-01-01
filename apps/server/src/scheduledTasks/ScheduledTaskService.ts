import { dropChannelWake, nextChannelWake } from "../notifications/ChannelWakes.ts";
import * as NotificationService from "../notifications/NotificationService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { checkinFingerprint, pinGitWake, wakeReason } from "./WakeState.ts";
import { feedsWithoutFolder } from "./FeedListeners.ts";
import * as EventTriggers from "./EventTriggers.ts";
import * as MonitoringRunner from "../monitoring/MonitoringRunner.ts";
import * as ScriptAutomation from "../scripts/ScriptAutomation.ts";
import * as RunHistory from "./RunHistory.ts";
import * as AutomationLimits from "./AutomationLimits.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as UsageService from "../usage/UsageService.ts";
import type { PricedRecord } from "../usage/usagePricing.ts";
import { idleCheckinPrompt } from "./IdleCheckin.ts";
import { automationRunPreface } from "./AutomationPrompt.ts";
import {
  CommandId,
  MessageId,
  type OrchestrationV2DomainEvent,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  type ProfileId,
  type ProjectId,
  ScheduledTask,
  ScheduledTaskAgent,
  ScheduledTaskError,
  ScheduledTaskGrant,
  ScheduledTaskId,
  ScheduledTaskMessage,
  SCHEDULED_MESSAGE_TITLE,
  scheduledMessagePreview,
  scriptAutomationOf,
  scriptAutomationPlaceholders,
  type ScheduledTaskScriptAgent,
  ThreadId,
  ScheduledTaskWebhookDeliveryId,
  ScriptError,
  type ScheduledTaskDeleteInput,
  type ScheduledTaskEventSchedule,
  type ScheduledTaskDeleteResult,
  type ScheduledTaskGetWebhookDeliveryInput,
  type ScheduledTaskGetWebhookDeliveryResult,
  type ScheduledTaskListWebhookDeliveriesInput,
  type ScheduledTaskListWebhookDeliveriesResult,
  type ScheduledTaskListRunsInput,
  type ScheduledTaskListRunsResult,
  ScheduledTaskRunId,
  type RunId,
  type ScheduledTaskRotateWebhookTokenInput,
  type ScheduledTaskWebhookDeliveryOutcome,
  type ScheduledTaskWebhookFilter,
  type ScheduledTaskListResult,
  type ScheduledTaskSummaryListResult,
  type ScheduledTaskMutationResult,
  type ScheduledTaskRunNowInput,
  type ScheduledTaskRunNowResult,
  type ScheduledTaskSetEnabledInput,
  type ScheduledTaskSetThreadEnabledInput,
  MAX_DISABLED_THREADS,
  type ScheduledTaskThreadMode,
  type ScheduledTaskUpsertInput,
  isEventDrivenWake,
  isThreadBriefTemplatePrompt,
  managedPolicyDeniedMessage,
  scheduledTaskThreadMode,
  scheduledTaskEventLabel,
  scheduledTaskMaxRunsPerHour,
  DEFAULT_EVENT_MAX_RUNS_PER_HOUR,
  managedRuntimeModeDenial,
} from "@weave/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Exit from "effect/Exit";
import * as Duration from "effect/Duration";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import { attachmentBelongsToThread } from "@weave/shared/attachmentIds";
import { hasUnattachedComposerFileReference } from "@weave/shared/composerContextReferences";
import { parseThreadSegmentFromAttachmentId, resolveAttachmentPath } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import { releaseClaimedAttachments } from "../orchestration-v2/AttachmentClaims.ts";
import { forkParked } from "../serverActivation.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { readWorktreeProvider } from "../git/worktreeProvider.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as Metrics from "../observability/Metrics.ts";
import { ActsFor, actingFor, theServer } from "../profiles/callerHome.ts";
import { belongsTo } from "../profiles/channels.ts";
import {
  agentHome,
  makeStoreReads,
  askedHome,
  threadHome,
  threadsElsewhere,
} from "../profiles/homes.ts";
import { whileUnmoved } from "../profiles/moves.ts";
import { callerIsOutside, StartedOutside } from "../orchestration-v2/StartedOutside.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { ThreadWorkspace } from "../threadWorkspace/ThreadWorkspace.ts";
import { OrchestratorDispatchError } from "../orchestration-v2/Orchestrator.ts";
import { userFacingDispatchErrorMessage } from "../orchestration-v2/UserFacingErrors.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { latestRootProviderFailure } from "@weave/shared/orchestrationV2ThreadError";
import { isMissedFixedTimeRun, isSameSchedule, nextScheduledRunAt } from "./Schedule.ts";
import {
  redactHeaders,
  redactQuery,
  renderWebhookPrompt,
  type WebhookRequest,
} from "./webhookTemplate.ts";
import {
  acceptWebhookDedupe,
  acceptImmediateWebhookDedupe,
  releaseWebhookReplay,
  decodePendingTask,
  encodePendingTask,
  decodePendingRequest,
  dedupeError,
} from "./webhookDedupe.ts";
import { describeFailedWebhookFilter, findFailedWebhookFilter } from "./webhookFilter.ts";
import type { WordsOf } from "../profiles/wordsOf.ts";
import { constantTimeEquals, verifyWebhookSignature } from "./webhookVerification.ts";

export const WEBHOOK_ROUTE_PREFIX = "/api/hooks";
const REACTOR_EVENT_TYPES = [
  "run.updated",
  "subagent.updated",
  "thread.created",
  "thread.settled",
] as const;
const REACTOR_RETRY = Schedule.exponential("1 second").pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, Duration.minutes(1))),
  ),
);
const isScheduledTaskError = Schema.is(ScheduledTaskError);

const BUSY_RETRY = Duration.minutes(1);
const isoIn = (from: DateTime.DateTime, wait: Duration.Duration) =>
  DateTime.formatIso(DateTime.toUtc(DateTime.addDuration(from, wait)));

/** A listener's run that must not go out now, because a message it took may not wake it any more. */
class ListenerSendWithdrawn extends Schema.TaggedError<ListenerSendWithdrawn>()(
  "ListenerSendWithdrawn",
  {},
) {}
/** The tags of failures that sent nothing and only mean "not now". */
const failedWith = (cause: Cause.Cause<unknown>, tags: ReadonlyArray<string>) =>
  cause.reasons.some(
    (reason) =>
      reason._tag === "Fail" &&
      typeof reason.error === "object" &&
      reason.error !== null &&
      "_tag" in reason.error &&
      typeof reason.error._tag === "string" &&
      tags.includes(reason.error._tag),
  );

const isFeedListener = (task: Pick<ScheduledTask, "schedule"> | null) =>
  task?.schedule.type === "event" && task.schedule.listen !== undefined;
/** An agent that could change its own listener could lift its pause or widen who wakes it. */
const isScriptError = Schema.is(ScriptError);
const SCRIPTS_NEED_TERMINAL =
  "Only a person with permission to use terminals on this computer can set up or run a script automation.";
const LISTENERS_ARE_THE_OWNERS =
  "Only the owner changes which thread listens to a feed, in that feed's settings.";
const isOrchestratorDispatchError = Schema.is(OrchestratorDispatchError);
const PROMPT_TOO_LONG = "The filled-in prompt is too long.";
const ENDED_RUN_STATUSES = new Set(["completed", "failed", "cancelled", "interrupted"]);
const WEBHOOK_DELIVERY_RETENTION = 50;
const WEBHOOK_DEDUPE_DELIVERY_RETENTION = 20;
const WEBHOOK_FILTERED_DELIVERY_RETENTION = 20;
const WEBHOOK_DEDUPE_LOG_PER_MINUTE = 10;
const WEBHOOK_FILTERED_LOG_PER_MINUTE = 10;
const WEBHOOK_DELIVERY_LOG_BODY_LIMIT = 64 * 1024;
const WEBHOOK_DELIVERY_LOG_PROMPT_LIMIT = 64 * 1024;
const WEBHOOK_MAX_QUEUED_PER_TASK = 20;
const WEBHOOK_RATE_LIMIT_PER_MINUTE = 60;
const LEGACY_DELIVERY_OUTCOMES: ReadonlySet<string> = new Set([
  "accepted",
  "dispatch_failed",
  "rejected_signature",
  "disabled",
  "rate_limited",
  "expired",
]);

class WebhookDeliverySkipped extends Schema.TaggedError<WebhookDeliverySkipped>()(
  "WebhookDeliverySkipped",
  { reason: Schema.String },
) {}

interface RateWindow {
  readonly accepted: ReadonlyArray<{ readonly at: number }>;
  readonly rejectedLogged: boolean;
}

export interface WebhookTriggerRequest extends WebhookRequest {
  readonly hookId: string;
  readonly token: string;
  readonly body: Uint8Array;
}

export type WebhookDeliveryOutcome =
  | "accepted"
  | "duplicate"
  | "coalesced"
  | "prompt_too_long"
  | "queue_full"
  | "rate_limited"
  | "disabled"
  | "rejected_signature"
  | "filtered"
  | "not_found"
  | "blocked_by_policy"
  | "error";

export type WebhookTriggerResult =
  | {
      readonly _tag: "accepted";
      readonly deliveryId: ScheduledTaskWebhookDeliveryId;
      readonly outcome: "accepted" | "duplicate" | "coalesced" | "prompt_too_long" | "filtered";
    }
  | { readonly _tag: "not_found" }
  | { readonly _tag: "rejected_signature" }
  | { readonly _tag: "disabled" }
  | { readonly _tag: "blocked_by_policy" }
  | {
      readonly _tag: "rate_limited";
      readonly outcome: "rate_limited" | "queue_full";
    };

const webhookFilters = (filters: ReadonlyArray<ScheduledTaskWebhookFilter> | undefined) =>
  filters?.length ? { filters } : {};

const decodeTask = Schema.decodeUnknownEffect(ScheduledTask);
const decodeTaskId = Schema.decodeUnknownOption(ScheduledTaskId);
/** As long as a real webhook token: 32 random bytes in base64url. Never admits on its own. */
const UNKNOWN_HOOK_TOKEN = "x".repeat(43);
const decodeScheduleJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ScheduledTask.fields.schedule),
);
const decodeWorkspaceStrategyJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ScheduledTask.fields.workspaceStrategy),
);
const decodeModelSelectionJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ScheduledTask.fields.modelSelection),
);
const decodeAgentJson = Schema.decodeUnknownEffect(Schema.fromJsonString(ScheduledTaskAgent));
const decodeGrantJson = Schema.decodeUnknownEffect(Schema.fromJsonString(ScheduledTaskGrant));
const MessageJson = Schema.fromJsonString(ScheduledTaskMessage);
const decodeMessageJson = Schema.decodeUnknownEffect(MessageJson);
// Its input was decoded by the same schema, so encoding it back cannot fail.
const encodeMessageJson = Schema.encodeSync(MessageJson);
const DisabledThreadsJson = Schema.fromJsonString(Schema.Array(ThreadId));
const decodeDisabledThreadsJson = Schema.decodeUnknownOption(DisabledThreadsJson);
const encodeDisabledThreadsJson = Schema.encodeSync(DisabledThreadsJson);
const HeadersJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));
const MissingFieldsJson = Schema.fromJsonString(Schema.Array(Schema.String));
const decodeHeadersJson = Schema.decodeUnknownOption(HeadersJson);
const decodeMissingFieldsJson = Schema.decodeUnknownOption(MissingFieldsJson);
const encodeHeadersJson = Schema.encodeSync(HeadersJson);
const encodeMissingFieldsJson = Schema.encodeSync(MissingFieldsJson);

/**
 * Clients that predate thread modes send none, and may send a thread loaded before the first run
 * bound one. An edit keeps the stored mode; binding a thread to a new-thread task continues it.
 */
function resolveThreadMode(
  input: Pick<ScheduledTaskUpsertInput, "threadId" | "threadMode">,
  existing: Pick<ScheduledTask, "threadId" | "threadMode"> | null,
): ScheduledTaskThreadMode {
  if (input.threadMode !== undefined) return input.threadMode;
  const stored = existing === null ? "new_thread" : scheduledTaskThreadMode(existing);
  return stored === "new_thread" && input.threadId != null ? "continue" : stored;
}

interface ScheduledTaskRow {
  readonly task_id: string;
  readonly home_profile_id: ProfileId | null;
  readonly title: string;
  readonly prompt: string;
  readonly enabled: number;
  readonly schedule_json: string;
  readonly project_id: string;
  readonly thread_id: string | null;
  readonly thread_mode: string;
  readonly workspace_strategy_json: string;
  readonly model_selection_json: string;
  readonly runtime_mode: string;
  readonly interaction_mode: string;
  readonly created_by: string;
  readonly creation_source: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly next_run_at: string | null;
  readonly last_run_at: string | null;
  readonly last_run_status: string;
  readonly last_run_error: string | null;
  readonly run_count: number;
  readonly last_run_ended_at?: string | null;
  readonly turn_count?: number;
  readonly wake?: number;
  readonly message_json?: string | null;
  readonly disabled_thread_ids_json?: string;
  readonly agent_json?: string | null;
  readonly grant_json?: string | null;
  readonly webhook_token: string | null;
  readonly webhook_secret: string | null;
}

interface WebhookDeliveryRow {
  readonly delivery_id: string;
  readonly task_id: string;
  readonly received_at: string;
  readonly method: string;
  readonly query: string;
  readonly headers_json: string;
  readonly body: string;
  readonly body_bytes: number;
  readonly body_truncated: number;
  readonly outcome: string;
  readonly signature_verified: number;
  readonly missing_fields_json: string;
  readonly rendered_prompt: string | null;
  readonly pending_window: number;
  readonly error: string | null;
}

/**
 * A save that omits `everyTurns`, `contextPercent`, `unlessToolUsed`, `wakeOnRepeats` or `listen` keeps the
 * stored setting, so clients that predate them don't clear it; 1 turn, 0 percent, an empty tool
 * name and false mean off, which is stored as no setting at all.
 */
function eventScheduleWithTurns(
  schedule: ScheduledTaskEventSchedule,
  existing: ScheduledTask["schedule"] | undefined,
): ScheduledTaskEventSchedule {
  const {
    everyTurns: requestedTurns,
    contextPercent: requestedPercent,
    unlessToolUsed: requestedTool,
    wakeOnRepeats: requestedRepeats,
    listen: requestedListen,
    ...rest
  } = schedule;
  const stored = existing?.type === "event" && existing.event === schedule.event ? existing : null;
  const everyTurns = requestedTurns ?? stored?.everyTurns;
  const contextPercent = requestedPercent ?? stored?.contextPercent;
  const unlessToolUsed = requestedTool ?? stored?.unlessToolUsed;
  const wakeOnRepeats = requestedRepeats ?? stored?.wakeOnRepeats;
  const listen =
    requestedListen ?? (stored?.channelId === schedule.channelId ? stored?.listen : undefined);
  return {
    ...rest,
    ...(everyTurns === undefined || everyTurns <= 1 ? {} : { everyTurns }),
    ...(contextPercent === undefined || contextPercent <= 0 ? {} : { contextPercent }),
    ...(unlessToolUsed === undefined || unlessToolUsed === "" ? {} : { unlessToolUsed }),
    ...(wakeOnRepeats === true ? { wakeOnRepeats } : {}),
    ...(listen === undefined ? {} : { listen }),
  };
}

function sameSummaries(
  left: ScheduledTaskSummaryListResult,
  right: ScheduledTaskSummaryListResult,
): boolean {
  return (
    left.tasks.length === right.tasks.length &&
    left.tasks.every((task, index) => {
      const other = right.tasks[index]!;
      return (
        task.id === other.id &&
        task.title === other.title &&
        task.threadId === other.threadId &&
        task.enabled === other.enabled &&
        task.nextRunAt === other.nextRunAt &&
        task.turnCount === other.turnCount &&
        task.wake === other.wake &&
        task.wakeError === other.wakeError &&
        task.message?.preview === other.message?.preview &&
        task.message?.attachmentCount === other.message?.attachmentCount &&
        JSON.stringify(task.schedule) === JSON.stringify(other.schedule) &&
        (task.disabledThreadIds ?? []).join("\n") === (other.disabledThreadIds ?? []).join("\n")
      );
    })
  );
}

export class ScheduledTaskService extends Context.Service<
  ScheduledTaskService,
  {
    readonly list: () => Effect.Effect<ScheduledTaskListResult, ScheduledTaskError>;
    readonly subscribeList: () => Stream.Stream<ScheduledTaskListResult, ScheduledTaskError>;
    /** Each task's id, title, target thread and enabled state; emits only when one changes. */
    readonly subscribeSummaries: () => Stream.Stream<
      ScheduledTaskSummaryListResult,
      ScheduledTaskError
    >;
    /**
     * `wake` creates an agent's wake; no client can ask for one, and a save keeps the kind.
     * Here and below, `mayRunScripts` says that the caller may use this computer's terminals. Without
     * it a script automation cannot be saved, switched on or run, whoever asks.
     */
    readonly upsert: (
      input: ScheduledTaskUpsertInput,
      options?: { readonly wake?: boolean; readonly mayRunScripts?: boolean },
    ) => Effect.Effect<ScheduledTaskMutationResult, ScheduledTaskError>;
    readonly setEnabled: (
      input: ScheduledTaskSetEnabledInput,
      options?: { readonly mayRunScripts?: boolean },
    ) => Effect.Effect<ScheduledTaskMutationResult, ScheduledTaskError>;
    /** Switches the task off or back on for one thread; its events there queue no runs. */
    readonly setThreadEnabled: (
      input: ScheduledTaskSetThreadEnabledInput,
    ) => Effect.Effect<ScheduledTaskMutationResult, ScheduledTaskError>;
    readonly delete: (
      input: ScheduledTaskDeleteInput,
      options?: { readonly byAgent?: boolean },
    ) => Effect.Effect<ScheduledTaskDeleteResult, ScheduledTaskError>;
    /** What keeps an agent from deleting a project: an automation of another profile, or a listener. */
    readonly keepsProject: (
      projectId: ProjectId,
    ) => Effect.Effect<"used-elsewhere" | "listens" | null, ScheduledTaskError>;
    /** Deletes only tasks that still target this thread, including their webhook deliveries. */
    readonly deleteForThread: (threadId: ThreadId) => Effect.Effect<void, ScheduledTaskError>;
    /**
     * The dispatched thread, or null if dispatch failed; leaves the task's binding unchanged.
     * `byAgent` records the run as started by an agent rather than the user.
     */
    readonly runNow: (
      input: ScheduledTaskRunNowInput,
      options?: { readonly byAgent?: boolean; readonly mayRunScripts?: boolean },
    ) => Effect.Effect<
      ScheduledTaskRunNowResult & { readonly threadId: ThreadId | null },
      ScheduledTaskError
    >;
    readonly rotateWebhookToken: (
      input: ScheduledTaskRotateWebhookTokenInput,
    ) => Effect.Effect<ScheduledTaskMutationResult, ScheduledTaskError>;
    readonly listRuns: (
      input: ScheduledTaskListRunsInput,
    ) => Effect.Effect<ScheduledTaskListRunsResult, ScheduledTaskError>;
    readonly listWebhookDeliveries: (
      input: ScheduledTaskListWebhookDeliveriesInput,
    ) => Effect.Effect<ScheduledTaskListWebhookDeliveriesResult, ScheduledTaskError>;
    readonly getWebhookDelivery: (
      input: ScheduledTaskGetWebhookDeliveryInput,
    ) => Effect.Effect<ScheduledTaskGetWebhookDeliveryResult, ScheduledTaskError>;
    /**
     * Checks a delivery's URL before its body is read: the hook must exist, take webhooks, carry
     * this token, and not be blocked by policy. Records a refusal as the delivery's outcome.
     */
    readonly admitWebhook: (input: {
      readonly hookId: string;
      readonly token: string;
    }) => Effect.Effect<
      | { readonly _tag: "admitted" }
      | { readonly _tag: "not_found" }
      | { readonly _tag: "blocked_by_policy" },
      ScheduledTaskError
    >;
    /** Verifies, logs and dispatches; returns after logging while the run continues in the background. */
    readonly triggerWebhook: (
      request: WebhookTriggerRequest,
    ) => Effect.Effect<WebhookTriggerResult, ScheduledTaskError>;
  }
>()("weave/scheduledTasks/ScheduledTaskService") {}

function scheduledWorktreeRefusal(worktreeProvider: "xwing" | "off"): string {
  return `The \`worktreeProvider\` server setting (${worktreeProvider}) blocks new scheduled worktrees. To use an isolated checkout, select Weave worktrees in Settings → Worktrees.`;
}

function taskError(message: string, input?: { taskId?: ScheduledTaskId; cause?: unknown }) {
  return new ScheduledTaskError({
    message,
    ...(input?.taskId === undefined ? {} : { taskId: input.taskId }),
    ...(input?.cause === undefined ? {} : { cause: input.cause }),
  });
}

function iso(value: DateTime.DateTime): string {
  return DateTime.formatIso(DateTime.toUtc(value));
}

const RUN_OUTCOME_WAIT_MS = 24 * 60 * 60 * 1_000;
const HOUR_MS = 60 * 60 * 1_000;
/** Drivers whose sessions can turn their own subagents off, so a subagent cap holds. */
const NATIVE_SUBAGENT_SWITCH_DRIVERS: ReadonlySet<string> = new Set(["claudeAgent", "codex"]);
const UNSUCCESSFUL_RUN_ERRORS = {
  failed: "The run failed.",
  interrupted: "The run was stopped.",
  cancelled: "The run was cancelled.",
  rolled_back: "The run was rolled back.",
} as const;
const localNow = DateTime.withCurrentZoneLocal(DateTime.nowInCurrentZone);

function nextRunAt(
  task: Pick<ScheduledTask, "enabled" | "schedule">,
  from: DateTime.DateTime,
): string | null {
  if (!task.enabled) return null;
  // Decoded intervals can overflow DateTime; unrepresentable occurrences have no next run.
  try {
    const next = nextScheduledRunAt(task.schedule, from);
    return next !== null && Number.isFinite(DateTime.toEpochMillis(next)) ? iso(next) : null;
  } catch {
    return null;
  }
}

/** Why a scheduled-task tool refuses a wake: only the thread that set it may cancel it. */
export function wakeIsNotATask(id: ScheduledTask["id"]): string {
  return `${id} is an agent's wake, not a scheduled task. Only the thread that set it can cancel it, with cancel_wake.`;
}

/** Pending wakes one thread may hold; a wake that fired or failed does not count. */
const MAX_PENDING_WAKES_PER_THREAD = 20;
/** How far ahead a timed wake must be, so it is not a slower way to act now. */
const MIN_WAKE_DELAY_MS = 60_000;

/**
 * A wake fires once in the thread that set it: at a time, or on one condition, with no limits of
 * its own. Anything else would run on as an automation no list shows.
 */
function isSingleRunWake(
  task: Pick<ScheduledTask, "schedule" | "threadId" | "threadMode" | "enabled" | "grant" | "agent">,
): boolean {
  const { schedule } = task;
  const singleRun =
    schedule.type === "once" ||
    (schedule.type === "interval" &&
      schedule.wakeWhen !== undefined &&
      schedule.idleCheckin === undefined &&
      schedule.checkin === undefined &&
      schedule.alwaysRun === undefined);
  return (
    singleRun &&
    task.threadId !== null &&
    scheduledTaskThreadMode(task) === "continue" &&
    task.enabled &&
    task.grant === undefined &&
    task.agent === undefined
  );
}

/** A saved or resumed thread or task wake checks once now; events bring it back later. */
function firstRunAt(
  task: Pick<ScheduledTask, "enabled" | "schedule">,
  now: DateTime.DateTime,
): string | null {
  return task.enabled && isEventDrivenWake(task.schedule) ? iso(now) : nextRunAt(task, now);
}

/**
 * Next run after an interrupted run. A one-time task counts from the run's start
 * (`lastRunAt`), so a manual run that began before its time does not use it up.
 */
function nextRunAfterRun(
  task: Pick<ScheduledTask, "enabled" | "schedule" | "lastRunAt" | "wake">,
  now: DateTime.DateTime,
): string | null {
  // A wake sends once. One whose send failed stays, with its error, instead of retrying.
  if (task.wake === true) return null;
  const startedAt =
    task.schedule.type === "once" && task.lastRunAt !== null
      ? DateTime.make(task.lastRunAt)
      : Option.none();
  return nextRunAt(
    task,
    Option.getOrElse(startedAt, () => now),
  );
}

/** An enabled one-time task with a past time would never run, so saving it is an error. */
function requireFutureOnce(
  task: Pick<ScheduledTask, "enabled" | "schedule">,
  now: DateTime.DateTime,
  taskId: ScheduledTaskId,
) {
  return task.enabled && task.schedule.type === "once" && nextRunAt(task, now) === null
    ? taskError("The run time has passed. Pick a time in the future.", { taskId })
    : Effect.void;
}

function errorMessage(error: unknown): string {
  const failure = Cause.isCause(error) ? Cause.squash(error) : error;
  return failure instanceof Error ? failure.message : String(failure);
}

function dispatchErrorMessage(cause: Cause.Cause<unknown>): string {
  const failure = Cause.squash(cause);
  // Direct orchestration refusals are user-facing; nested defects can contain private data.
  return isOrchestratorDispatchError(failure) && typeof failure.cause === "string"
    ? (userFacingDispatchErrorMessage(failure.cause) ?? errorMessage(failure))
    : errorMessage(failure);
}

function webhookPath(taskId: string, token: string): string {
  return `${WEBHOOK_ROUTE_PREFIX}/${encodeURIComponent(taskId)}/${token}`;
}

function webhookEndpoint(
  row: Pick<ScheduledTaskRow, "task_id" | "webhook_token" | "webhook_secret">,
): ScheduledTask["webhook"] {
  if (row.webhook_token === null) return undefined;
  return {
    path: webhookPath(row.task_id, row.webhook_token),
    hasSecret: row.webhook_secret !== null,
  };
}

// Runs per task row; list and lookup operations already own the span.
const decodeRow = Effect.fnUntraced(
  function* (row: ScheduledTaskRow) {
    const schedule = yield* decodeScheduleJson(row.schedule_json);
    const webhook = schedule.type === "webhook" ? webhookEndpoint(row) : undefined;
    const workspaceStrategy = yield* decodeWorkspaceStrategyJson(row.workspace_strategy_json);
    const modelSelection = yield* decodeModelSelectionJson(row.model_selection_json);
    const agent = row.agent_json == null ? undefined : yield* decodeAgentJson(row.agent_json);
    const grant = row.grant_json == null ? undefined : yield* decodeGrantJson(row.grant_json);
    const message =
      row.message_json == null ? undefined : yield* decodeMessageJson(row.message_json);
    // A damaged list switches nothing off rather than hiding the whole task.
    const disabledThreadIds = Option.getOrElse(
      decodeDisabledThreadsJson(row.disabled_thread_ids_json ?? "[]"),
      () => [],
    );
    return yield* decodeTask({
      id: row.task_id,
      title: row.title,
      prompt: row.prompt,
      enabled: row.enabled === 1,
      schedule,
      projectId: row.project_id,
      threadId: row.thread_id,
      threadMode: row.thread_mode,
      workspaceStrategy,
      modelSelection,
      ...(agent === undefined ? {} : { agent }),
      runtimeMode: row.runtime_mode,
      interactionMode: row.interaction_mode,
      createdBy: row.created_by,
      creationSource: row.creation_source,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      nextRunAt: row.next_run_at,
      lastRunAt: row.last_run_at,
      lastRunStatus: row.last_run_status,
      lastRunError: row.last_run_error,
      runCount: row.run_count,
      ...(row.last_run_ended_at == null ? {} : { lastRunEndedAt: row.last_run_ended_at }),
      ...(schedule.type === "event" && schedule.everyTurns !== undefined
        ? { turnCount: row.turn_count ?? 0 }
        : {}),
      ...(disabledThreadIds.length === 0 ? {} : { disabledThreadIds }),
      ...(grant === undefined ? {} : { grant }),
      ...(row.wake === 1 ? { wake: true } : {}),
      ...(message === undefined ? {} : { message }),
      ...(webhook === undefined ? {} : { webhook }),
    });
  },
  (effect, row) =>
    effect.pipe(
      Effect.mapError((cause) => {
        const taskId = decodeTaskId(row.task_id);
        return taskError("Could not decode schedule task row.", {
          ...(Option.isSome(taskId) ? { taskId: taskId.value } : {}),
          cause,
        });
      }),
    ),
);

export const listDueTasks = Effect.fn("ScheduledTaskService.listDueTasks")(function* (
  now: DateTime.DateTime,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<ScheduledTaskRow>`
    SELECT * FROM scheduled_tasks
    WHERE enabled = 1 AND next_run_at IS NOT NULL
      AND next_run_at <= ${iso(now)} AND last_run_status <> 'running'
    ORDER BY next_run_at ASC, task_id ASC
  `.pipe(NodeSqliteClient.readOnly);
  const tasks: ScheduledTask[] = [];
  for (const row of rows) {
    const decoded = yield* Effect.result(decodeRow(row));
    if (Result.isSuccess(decoded)) {
      const task = decoded.success;
      // next_run_at is freeform; skip unparseable values before they defect the poll.
      if (task.nextRunAt === null || Option.isSome(DateTime.make(task.nextRunAt))) {
        tasks.push(task);
      } else {
        yield* Effect.logWarning("Skipping schedule task row with invalid next_run_at", {
          taskId: row.task_id,
        });
      }
    } else {
      yield* Effect.logWarning("Skipping undecodable schedule task row", {
        taskId: row.task_id,
        cause: decoded.failure,
      });
    }
  }
  return tasks;
});

export const layer = Layer.effect(
  ScheduledTaskService,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const git = yield* Effect.serviceOption(GitVcsDriver.GitVcsDriver);
    const gitContext = Option.isSome(git)
      ? Context.make(GitVcsDriver.GitVcsDriver, git.value)
      : Context.empty();
    const random = yield* SecureRandom.SecureRandom;
    const digest = yield* Digest.Digest;
    const mac = yield* Mac.Mac;
    const monitor = yield* Effect.serviceOption(MonitoringRunner.MonitoringRunner);
    const scripts = yield* Effect.serviceOption(ScriptAutomation.ScriptAutomation);
    const usage = yield* Effect.serviceOption(UsageService.UsageService);
    const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
    const threadManagement = yield* ThreadManagementService.ThreadManagementService;
    const notifications = yield* NotificationService.NotificationService;
    const serviceScope = yield* Effect.scope;
    const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
    const serverSettings = yield* ServerSettings.ServerSettingsService;
    const secretRequests = yield* SecretRequests.SecretRequests;
    const scheduler = yield* Scheduler.Scheduler;
    const managedPolicy = yield* ManagedPolicy.ManagedPolicy;
    const providerInstances = yield* Effect.serviceOption(
      ProviderInstanceRegistry.ProviderInstanceRegistry,
    );
    const serverConfig = yield* Effect.serviceOption(ServerConfig.ServerConfig);
    const fileSystem = yield* Effect.serviceOption(FileSystem.FileSystem);
    const threadWorkspace = yield* Effect.serviceOption(ThreadWorkspace);
    const releaseMessageAttachments = (
      threadId: ThreadId | null,
      message: ScheduledTaskMessage | undefined,
    ) => {
      if (
        threadId === null ||
        message === undefined ||
        message.attachments.length === 0 ||
        Option.isNone(serverConfig) ||
        Option.isNone(fileSystem)
      ) {
        return Effect.void;
      }
      const { attachmentsDir } = serverConfig.value;
      const own = message.attachments.filter(({ id }) => attachmentBelongsToThread(id, threadId));
      return threadManagement
        .getRemovableAttachmentIds(
          threadId,
          own.map(({ id }) => id),
        )
        .pipe(
          Effect.flatMap((removable) =>
            releaseClaimedAttachments(
              own.flatMap((attachment) => {
                const path = removable.includes(attachment.id)
                  ? resolveAttachmentPath({ attachmentsDir, attachment })
                  : null;
                return path === null ? [] : [path];
              }),
            ),
          ),
          Effect.provideService(FileSystem.FileSystem, fileSystem.value),
          Effect.catch((cause) =>
            Effect.logWarning("Kept a scheduled message's files, whose use is unknown.", { cause }),
          ),
        );
    };
    const webhookPolicyOrganization = ManagedPolicy.deniedBy(managedPolicy, "webhookTasks");
    // Existing webhook tasks stay stored but report why they do not run.
    const webhookPolicyBlock =
      webhookPolicyOrganization === undefined
        ? undefined
        : managedPolicyDeniedMessage(webhookPolicyOrganization, "webhook tasks");
    const withPolicy = (task: ScheduledTask): ScheduledTask =>
      webhookPolicyBlock !== undefined && task.schedule.type === "webhook"
        ? { ...task, blockedByPolicy: webhookPolicyBlock }
        : task;
    const withCostLimitCheck = Effect.fnUntraced(function* (task: ScheduledTask) {
      // A review's cost limit is the provider's to enforce.
      if (
        Option.isNone(usage) ||
        task.grant?.budget?.maxCostUsd === undefined ||
        task.agent?.type === "review"
      ) {
        return task;
      }
      const models = new Set([
        task.modelSelection.model,
        ...(task.grant.subagents === undefined
          ? yield* RunHistory.delegatedModels(task.id).pipe(
              withSql,
              Effect.orElseSucceed(() => []),
            )
          : task.grant.subagents.models.map(({ model }) => model)),
      ]);
      const unpriced = yield* Effect.filter([...models], (model) =>
        usage.value
          .priceRecords([
            {
              model,
              totals: {
                uncachedInputTokens: 1,
                cachedInputTokens: 0,
                cacheCreationTokens: 0,
                outputTokens: 0,
                reasoningTokens: 0,
              },
              speed: "standard",
              reportedCostUsd: null,
            },
          ])
          .pipe(Effect.map((cost) => cost === null)),
      );
      return unpriced.length === 0 ? task : { ...task, costLimitUnpricedModels: unpriced };
    });
    const webhookPermits = yield* Ref.make<ReadonlyMap<ScheduledTaskId, Semaphore.Semaphore>>(
      new Map(),
    );
    // Include creation time so late deliveries cannot decrement a recreated task's count.
    const webhookQueued = yield* Ref.make<ReadonlyMap<string, number>>(new Map());
    const webhookRateWindows = yield* Ref.make<ReadonlyMap<ScheduledTaskId, RateWindow>>(new Map());
    const webhookRejectedRateWindows = yield* Ref.make<ReadonlyMap<ScheduledTaskId, RateWindow>>(
      new Map(),
    );
    const webhookDedupeLogWindows = yield* Ref.make<
      ReadonlyMap<ScheduledTaskId, ReadonlyArray<number>>
    >(new Map());
    const pendingInFlight = yield* Ref.make<ReadonlySet<string>>(new Set());
    const webhookFilteredLogWindows = yield* Ref.make<
      ReadonlyMap<ScheduledTaskId, ReadonlyArray<number>>
    >(new Map());
    const activeRuns = yield* Ref.make<ReadonlySet<ScheduledTaskId>>(new Set());
    // Notifications re-emit the full list; slow subscribers need only the newest dirty signal.
    const changesPubSub = yield* PubSub.sliding<void>(1);
    const dueTasks = DueHint.make();
    /** Each run then acts for the profile its automation belongs to. */
    const startsAutomations = theServer("starts the automations of every profile");
    const pendingWebhooks = DueHint.make();
    // Every scheduled_tasks write that can change next_run_at, enabled or run state notifies.
    const notifyChanged = dueTasks.invalidate.pipe(
      Effect.andThen(PubSub.publish(changesPubSub, undefined)),
      Effect.asVoid,
    );

    yield* forkParked(
      Stream.runForEach(threadManagement.streamDomainEvents, (event) =>
        Effect.gen(function* () {
          if (event.type !== "run.updated" && event.type !== "run.created") return;
          const run = event.payload;
          if (run.checkpointPending === true) return;
          const terminal = [
            "completed",
            "failed",
            "cancelled",
            "interrupted",
            "rolled_back",
          ].includes(run.status);
          const anchor = DateTime.formatIso(
            terminal ? (run.completedAt ?? event.occurredAt) : event.occurredAt,
          );
          const changed = yield* sql`
            UPDATE scheduled_tasks
            SET next_run_at = strftime('%Y-%m-%dT%H:%M:%fZ', ${anchor},
              '+' || (json_extract(schedule_json, '$.everyMs') / 1000.0) || ' seconds')
            WHERE thread_id = ${run.threadId} AND enabled = 1
              AND json_extract(schedule_json, '$.idleCheckin') = 1
              AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_runs
                WHERE thread_id = ${run.threadId} AND ordinal > ${run.ordinal})
            RETURNING task_id
          `;
          if (changed.length > 0) yield* notifyChanged;
        }).pipe(
          Effect.catch((cause) => Effect.logWarning("Could not reset idle check-in", { cause })),
        ),
      ).pipe(
        Effect.catch((cause) => Effect.logWarning("Idle check-in event stream failed", { cause })),
      ),
    );

    const withSql = Effect.provideService(SqlClient.SqlClient, sql);
    // History records runs; a failed write is logged and never fails the run itself.
    const recordHistory = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
      effect.pipe(
        withSql,
        Effect.asVoid,
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not record automation run history", { cause }),
        ),
      );
    const newRunId = random.uuidV4().pipe(
      Effect.map((id) => ScheduledTaskRunId.make(`run:${id}`)),
      Effect.option,
    );
    const recordSkip = (taskId: ScheduledTaskId, at: string, trigger: RunHistory.RunTrigger) =>
      newRunId.pipe(
        Effect.flatMap((id) =>
          Option.isNone(id)
            ? Effect.void
            : recordHistory(RunHistory.recordSkip({ id: id.value, taskId, at, trigger })),
        ),
      );

    const eventCandidates = Effect.fn("ScheduledTaskService.eventCandidates")(function* (
      kind: EventTriggers.EventFact["kind"],
    ) {
      const rows = yield* sql<ScheduledTaskRow>`SELECT * FROM scheduled_tasks
        WHERE enabled = 1 AND json_extract(schedule_json, '$.type') = 'event'
          AND json_extract(schedule_json, '$.event') = ${kind}`;
      const candidates: Array<EventTriggers.CandidateTask> = [];
      for (const row of rows) {
        const decoded = yield* Effect.result(decodeRow(row));
        if (Result.isSuccess(decoded) && decoded.success.schedule.type === "event") {
          candidates.push({
            id: decoded.success.id,
            schedule: decoded.success.schedule,
            disabledThreadIds: decoded.success.disabledThreadIds ?? [],
            reviewsThreads: decoded.success.agent?.type === "review",
            homeProfileId: row.home_profile_id,
          });
        }
      }
      return candidates;
    });

    const handleEventFact = Effect.fn("ScheduledTaskService.handleEventFact")(function* (
      fact: EventTriggers.EventFact,
    ) {
      const candidates = yield* eventCandidates(fact.kind);
      const moved = yield* EventTriggers.recordEventFact(fact, candidates, yield* localNow).pipe(
        withSql,
      );
      if (moved.length > 0) yield* notifyChanged;
    });

    // Untraced: runs for every reactor event; a matched fact gets its own span in handleEventFact.
    const handleDomainEvent = Effect.fnUntraced(function* (event: OrchestrationV2DomainEvent) {
      const woken = yield* EventTriggers.dueWakesForEvent(event, yield* localNow).pipe(withSql);
      if (woken.length > 0) yield* notifyChanged;
      const fact = EventTriggers.factFromDomainEvent(event);
      if (fact !== null) yield* handleEventFact(fact);
    });

    // Each type resumes after its stored cursor, so events committed while the server was down or
    // before this subscribed still arrive. The cursor moves only after the event is handled.
    const domainEventsOfType = (eventType: (typeof REACTOR_EVENT_TYPES)[number]) =>
      Stream.unwrap(
        EventTriggers.readEventCursor(eventType).pipe(
          withSql,
          Effect.map((afterSequence) =>
            threadManagement.streamDomainEventsFrom({
              eventType,
              afterSequence: afterSequence ?? 0,
            }),
          ),
        ),
      ).pipe(
        Stream.mapEffect((stored) =>
          handleDomainEvent(stored.event).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Could not record scheduled task event", { cause }),
            ),
            Effect.andThen(EventTriggers.saveEventCursor(eventType, stored.sequence).pipe(withSql)),
          ),
        ),
      );
    // A first start begins at the store's latest event; set before subscribing, so nothing slips by.
    yield* threadManagement.latestDomainEventSequence.pipe(
      Effect.flatMap((latest) =>
        Effect.forEach(
          REACTOR_EVENT_TYPES,
          (eventType) => EventTriggers.initEventCursor(eventType, latest).pipe(withSql),
          { discard: true },
        ),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not start scheduled task event cursors", { cause }),
      ),
    );
    yield* forkParked(
      Stream.mergeAll(REACTOR_EVENT_TYPES.map(domainEventsOfType), {
        concurrency: "unbounded",
      }).pipe(
        Stream.tapError((cause) =>
          Effect.logWarning("Scheduled task event stream failed; retrying", { cause }),
        ),
        Stream.retry(REACTOR_RETRY),
        Stream.runDrain,
        actingFor(startsAutomations),
      ),
    );
    /** Queues the runs of every stored channel message, oldest first. */
    const hearChannelWakes = Effect.fn("ScheduledTaskService.hearChannelWakes")(function* () {
      for (;;) {
        const next = yield* nextChannelWake().pipe(withSql);
        if (next === null) return;
        if (next.wake === null) {
          yield* Effect.logWarning("Skipping an unreadable channel message for automations", {
            wakeId: next.id,
          });
        }
        const feedNames = new Map(
          (yield* serverSettings.settingsOfEveryProfile).map(({ homeProfileId, settings }) => [
            homeProfileId,
            settings.feedName,
          ]),
        );
        const { moved, feedChanged } = yield* EventTriggers.recordChannelWake(
          next,
          yield* eventCandidates("channel_post"),
          (homeProfileId) => feedNames.get(homeProfileId) ?? "",
          yield* localNow,
        ).pipe(
          withSql,
          // A message that breaks the scheduler would break it again after every restart.
          Effect.catchDefect((defect) =>
            Effect.logError("Dropping a channel message that automations cannot read", {
              wakeId: next.id,
              defect,
            }).pipe(
              Effect.andThen(dropChannelWake(next.id).pipe(withSql)),
              Effect.as({ moved: false, feedChanged: false }),
            ),
          ),
        );
        if (moved) yield* notifyChanged;
        if (feedChanged) yield* notifications.publishChannels();
      }
    });
    // Subscribed now, so a message stored before the fork starts is still heard. The first pass
    // hears what was stored while the server was down.
    const channelWakes = yield* notifications.subscribeWakes().pipe(actingFor(startsAutomations));
    yield* forkParked(
      Stream.concat(Stream.succeed({ tasksChanged: false }), channelWakes).pipe(
        Stream.runForEach(({ tasksChanged }) =>
          hearChannelWakes().pipe(
            Effect.tapError((cause) =>
              Effect.logWarning("Could not record a channel message for automations; retrying", {
                cause,
              }),
            ),
            Effect.retry(REACTOR_RETRY),
            Effect.andThen(tasksChanged ? notifyChanged : Effect.void),
          ),
        ),
        actingFor(startsAutomations),
      ),
    );

    const selectAllRows = () =>
      sql<ScheduledTaskRow>`
      SELECT
        task_id,
        home_profile_id,
        title,
        prompt,
        enabled,
        schedule_json,
        project_id,
        thread_id,
        thread_mode,
        workspace_strategy_json,
        model_selection_json,
        runtime_mode,
        interaction_mode,
        created_by,
        creation_source,
        created_at,
        updated_at,
        next_run_at,
        last_run_at,
        last_run_status,
        last_run_error,
        run_count,
        last_run_ended_at,
        turn_count,
        wake,
        message_json,
        disabled_thread_ids_json,
        agent_json,
        grant_json,
        webhook_token,
        webhook_secret
      FROM scheduled_tasks
      -- Not updated_at: toggles, runs and edits rewrite it, and clients render
      -- this order as-is, so rows would move under the pointer.
      ORDER BY created_at DESC, task_id ASC
    `.pipe(NodeSqliteClient.readOnly);

    /** Whether the calling agent may know of the task. The user reaches every one. */
    const reaches = (
      caller: Effect.Success<ReturnType<typeof agentHome>>,
      row: Pick<ScheduledTaskRow, "home_profile_id">,
    ) => caller === undefined || (row.home_profile_id ?? undefined) === caller.homeProfileId;

    const listRows = Effect.fn("ScheduledTaskService.listRows")(function* () {
      const caller = yield* agentHome(sql);
      const rows = yield* selectAllRows();
      return yield* Effect.forEach(
        rows.filter((row) => reaches(caller, row)),
        (row) => decodeRow(row).pipe(Effect.map(withPolicy), Effect.flatMap(withCostLimitCheck)),
        {
          concurrency: 1,
        },
      );
    });

    const getRows = (id: ScheduledTaskId) =>
      sql<ScheduledTaskRow>`
      SELECT
        task_id,
        home_profile_id,
        title,
        prompt,
        enabled,
        schedule_json,
        project_id,
        thread_id,
        thread_mode,
        workspace_strategy_json,
        model_selection_json,
        runtime_mode,
        interaction_mode,
        created_by,
        creation_source,
        created_at,
        updated_at,
        next_run_at,
        last_run_at,
        last_run_status,
        last_run_error,
        run_count,
        last_run_ended_at,
        turn_count,
        wake,
        message_json,
        disabled_thread_ids_json,
        agent_json,
        grant_json,
        webhook_token,
        webhook_secret
      FROM scheduled_tasks
      WHERE task_id = ${id}
    `.pipe(NodeSqliteClient.readOnly);

    const findTask = Effect.fn("ScheduledTaskService.findTask")(function* (id: ScheduledTaskId) {
      const rows = yield* getRows(id).pipe(
        Effect.mapError((cause) =>
          taskError("Could not load schedule task.", { taskId: id, cause }),
        ),
      );
      const row = rows[0];
      if (row === undefined) return null;
      const caller = yield* agentHome(sql).pipe(
        Effect.mapError((cause) =>
          taskError("Could not read who asks for the task.", { taskId: id, cause }),
        ),
      );
      // Another profile's task is missing for an agent, and so is any change to it.
      if (!reaches(caller, row))
        return yield* taskError("Schedule task not found.", { taskId: id });
      return yield* withCostLimitCheck(withPolicy(yield* decodeRow(row)));
    });

    const findWebhookCredentials = (id: ScheduledTaskId) =>
      getRows(id).pipe(
        Effect.map((rows) =>
          rows[0] === undefined
            ? null
            : { token: rows[0].webhook_token, secret: rows[0].webhook_secret },
        ),
        Effect.mapError((cause) =>
          taskError("Could not load schedule task.", { taskId: id, cause }),
        ),
      );

    const newWebhookToken = random.randomBytes(32).pipe(
      Effect.map((bytes) => Buffer.from(bytes).toString("base64url")),
      Effect.mapError((cause) => taskError("Could not generate webhook token.", { cause })),
    );

    const loadTask = Effect.fn("ScheduledTaskService.loadTask")(function* (id: ScheduledTaskId) {
      const task = yield* findTask(id);
      if (task === null) {
        return yield* taskError("Schedule task not found.", { taskId: id });
      }
      return task;
    });

    // Run transitions own run-state columns; settings saves must not overwrite them.
    // Check existence in the write so edits cannot undo concurrent deletion.
    const saveTask = (
      task: ScheduledTask,
      requireExisting: boolean,
      /** The schedule this save read, when it left the schedule unchanged. */
      keptSchedule: ScheduledTask["schedule"] | null,
      webhook: {
        readonly token: string | null;
        readonly secret: string | null;
        readonly secretChanged: boolean;
      },
      detachFromThread: boolean,
      fromOutside: boolean,
      /** Taken by a new task, and by one that gets a thread. */
      homeProfileId: ProfileId | undefined,
    ) =>
      sql<{ task_id: string }>`
        INSERT INTO scheduled_tasks (
          task_id,
          title,
          prompt,
          enabled,
          schedule_json,
          project_id,
          thread_id,
          thread_mode,
          workspace_strategy_json,
          model_selection_json,
          runtime_mode,
          interaction_mode,
          created_by,
          creation_source,
          created_at,
          updated_at,
          next_run_at,
          last_run_at,
          last_run_status,
          last_run_error,
          run_count,
          agent_json,
          grant_json,
          wake,
          message_json,
          webhook_token,
          webhook_secret,
          from_outside,
          home_profile_id
        )
        SELECT
          ${task.id},
          ${task.title},
          ${task.prompt},
          ${task.enabled ? 1 : 0},
          ${JSON.stringify(task.schedule)},
          ${task.projectId},
          ${task.threadId},
          ${scheduledTaskThreadMode(task)},
          ${JSON.stringify(task.workspaceStrategy)},
          ${JSON.stringify(task.modelSelection)},
          ${task.runtimeMode},
          ${task.interactionMode},
          ${task.createdBy},
          ${task.creationSource},
          ${task.createdAt},
          ${task.updatedAt},
          ${task.nextRunAt},
          ${task.lastRunAt},
          ${task.lastRunStatus},
          ${task.lastRunError},
          ${task.runCount},
          ${task.agent === undefined || task.agent.type === "turn" ? null : JSON.stringify(task.agent)},
          ${task.grant === undefined ? null : JSON.stringify(task.grant)},
          ${task.wake === true ? 1 : 0},
          ${task.message === undefined ? null : encodeMessageJson(task.message)},
          ${webhook.token},
          ${webhook.secret},
          ${fromOutside ? 1 : 0},
          ${homeProfileId ?? null}
        WHERE ${requireExisting ? 0 : 1} = 1
           OR EXISTS (SELECT 1 FROM scheduled_tasks WHERE task_id = ${task.id})
        ON CONFLICT (task_id)
        DO UPDATE SET
          title = excluded.title,
          prompt = excluded.prompt,
          enabled = excluded.enabled,
          schedule_json = excluded.schedule_json,
          -- A new count, or a different event, starts counting again.
          turn_count = CASE
            WHEN json_extract(scheduled_tasks.schedule_json, '$.everyTurns')
                IS json_extract(excluded.schedule_json, '$.everyTurns')
              AND json_extract(scheduled_tasks.schedule_json, '$.event')
                IS json_extract(excluded.schedule_json, '$.event')
            THEN scheduled_tasks.turn_count
            ELSE 0
          END,
          project_id = excluded.project_id,
          -- A first run may bind the thread while an ordinary save is in flight.
          thread_id = CASE
            WHEN excluded.thread_mode = 'new_thread' OR ${detachFromThread ? 1 : 0} = 1 THEN NULL
            WHEN excluded.project_id != scheduled_tasks.project_id THEN excluded.thread_id
            ELSE COALESCE(excluded.thread_id, scheduled_tasks.thread_id)
          END,
          thread_mode = excluded.thread_mode,
          workspace_strategy_json = excluded.workspace_strategy_json,
          model_selection_json = excluded.model_selection_json,
          agent_json = excluded.agent_json,
          runtime_mode = excluded.runtime_mode,
          interaction_mode = excluded.interaction_mode,
          grant_json = excluded.grant_json,
          -- Stays once set: a later edit here does not show what else came from outside.
          from_outside = MAX(scheduled_tasks.from_outside, excluded.from_outside),
          -- A task goes with its thread, so another thread brings its own profile along.
          home_profile_id = CASE
            WHEN excluded.thread_id IS NULL THEN scheduled_tasks.home_profile_id
            ELSE excluded.home_profile_id
          END,
          created_by = excluded.created_by,
          creation_source = excluded.creation_source,
          updated_at = excluded.updated_at,
          -- Keep a next_run_at that a finishing run moved during this save, unless
          -- another edit changed the schedule or enabled state meanwhile.
          next_run_at = CASE
            WHEN ${keptSchedule === null ? 0 : 1} = 1
              AND scheduled_tasks.schedule_json IN (
                excluded.schedule_json,
                ${keptSchedule === null ? null : JSON.stringify(keptSchedule)}
              )
              AND scheduled_tasks.enabled = excluded.enabled
            THEN scheduled_tasks.next_run_at
            ELSE excluded.next_run_at
          END,
          -- Only rotate changes a live token, so a save racing a rotation
          -- cannot bring the old URL back.
          webhook_token = CASE
            WHEN excluded.webhook_token IS NULL THEN NULL
            ELSE COALESCE(scheduled_tasks.webhook_token, excluded.webhook_token)
          END,
          webhook_secret = CASE
            WHEN ${webhook.secretChanged ? 1 : 0} = 1 THEN excluded.webhook_secret
            ELSE scheduled_tasks.webhook_secret
          END
        RETURNING task_id
      `.pipe(
        Effect.mapError((cause) =>
          taskError("Could not save schedule task.", { taskId: task.id, cause }),
        ),
        Effect.flatMap((rows) =>
          rows.length > 0
            ? Effect.void
            : taskError("Schedule task not found.", { taskId: task.id }),
        ),
      );

    const deleteRow = (id: ScheduledTaskId) =>
      sql
        .withTransaction(
          sql`DELETE FROM scheduled_task_webhook_deliveries WHERE task_id = ${id}`.pipe(
            Effect.andThen(sql`DELETE FROM scheduled_tasks WHERE task_id = ${id}`),
          ),
        )
        .pipe(
          Effect.mapError((cause) =>
            taskError("Could not delete schedule task.", { taskId: id, cause }),
          ),
        );

    const markRunning = (id: ScheduledTaskId, startedAtIso: string, webhookDeliveryId?: string) =>
      sql<{ task_id: string }>`
        UPDATE scheduled_tasks
        SET updated_at = ${startedAtIso},
            last_run_at = ${startedAtIso},
            last_run_webhook_delivery_id = ${webhookDeliveryId ?? null},
            last_run_status = 'running',
            last_run_error = NULL
        WHERE task_id = ${id}
        RETURNING task_id
      `.pipe(
        Effect.mapError((cause) =>
          taskError("Could not mark schedule task as running.", { taskId: id, cause }),
        ),
        Effect.flatMap((rows) =>
          rows.length > 0 ? Effect.void : taskError("Schedule task not found.", { taskId: id }),
        ),
      );

    const markCompleted = (input: {
      readonly id: ScheduledTaskId;
      readonly completedAtIso: string;
      readonly nextRunAtIso: string | null;
      readonly status: "succeeded" | "failed";
      readonly error: string | null;
      readonly startedAtIso: string;
    }) =>
      sql`
        UPDATE scheduled_tasks
        SET updated_at = ${input.completedAtIso},
            next_run_at = ${input.nextRunAtIso},
            last_run_status = ${input.status},
            last_run_error = ${input.error},
            run_count = run_count + 1
        WHERE task_id = ${input.id}
          AND last_run_status = 'running'
          AND last_run_at = ${input.startedAtIso}
        RETURNING task_id
      `.pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.mapError((cause) =>
          taskError("Could not record schedule task run.", { taskId: input.id, cause }),
        ),
      );

    // A failure between markRunning and markCompleted must still write a terminal record:
    // runDueTasks skips 'running' rows forever, and the dispatch may already have gone out,
    // so next_run_at must advance. Pending webhook attempts count only with their completion.
    const releaseStuckRun = Effect.fn("ScheduledTaskService.releaseStuckRun")(
      function* (
        task: ScheduledTask,
        startedAtIso: string,
        message: string,
        pendingDeliveryId?: string,
      ) {
        const now = yield* localNow;
        const reread = yield* Effect.result(findTask(task.id));
        if (Result.isSuccess(reread) && reread.success === null) return;
        const source = Result.isSuccess(reread) && reread.success !== null ? reread.success : task;
        yield* sql`
          UPDATE scheduled_tasks
          SET last_run_status = 'failed',
              last_run_error = ${message},
              next_run_at = ${nextRunAfterRun({ ...source, lastRunAt: startedAtIso }, now)},
              updated_at = ${iso(now)},
              run_count = run_count + CASE WHEN EXISTS (
                SELECT 1 FROM scheduled_task_webhook_pending
                WHERE delivery_id = ${pendingDeliveryId ?? null} AND state = 'running'
              ) THEN 0 ELSE 1 END
          WHERE task_id = ${task.id} AND last_run_status = 'running'
        `;
        yield* notifyChanged;
      },
      (effect, task, _startedAtIso, _message, _pendingDeliveryId) =>
        effect.pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not release stuck schedule task run", {
              taskId: task.id,
              cause,
            }),
          ),
        ),
    );

    // Reads every run row but only the queued runs' messages, so the cost per
    // due interval tracks the thread's run count, not its transcript.
    const hasQueuedOccurrence = Effect.fn("ScheduledTaskService.hasQueuedOccurrence")(function* (
      taskId: ScheduledTaskId,
      threadId: ThreadId,
    ) {
      const { runs } = yield* threadManagement.getThreadRecords(threadId, ["runs"]);
      const queued = runs.filter((run) => run.status === "queued");
      if (queued.length === 0) return false;
      const queuedMessageIds = new Set(queued.map((run) => run.userMessageId));
      const { messages } = yield* threadManagement.getThreadRecords(threadId, ["messages"], {
        messageIds: [...queuedMessageIds],
      });
      return messages.some(
        (message) => queuedMessageIds.has(message.id) && message.scheduledTaskId === taskId,
      );
    });

    // The run already started the thread, so a failed write only costs the binding.
    // A thread deleted before the binding landed already ran its task cleanup, so apply that
    // cleanup here; a later deletion finds the binding. An unconfirmed lookup keeps the binding.
    const bindThread = Effect.fn("ScheduledTaskService.bindThread")(
      function* (task: ScheduledTask, threadId: ThreadId) {
        yield* sql`
          UPDATE scheduled_tasks SET thread_id = ${threadId}
          WHERE task_id = ${task.id} AND created_at = ${task.createdAt}
            AND project_id = ${task.projectId}
            AND thread_id IS NULL AND thread_mode != 'new_thread'
        `;
        const shell = yield* threadManagement.getThreadShell(threadId);
        if (shell === null || shell.deletedAt != null) yield* deleteForThread(threadId);
      },
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not bind a scheduled task to its first thread.", cause),
      ),
    );

    const runCost = Effect.fn("ScheduledTaskService.runCost")(function* (
      threadId: ThreadId,
      runId: RunId,
    ) {
      const used = yield* RunHistory.runUsage(threadId, runId).pipe(withSql);
      const price = (records: ReadonlyArray<PricedRecord>) =>
        Option.isSome(usage) && records.length > 0
          ? usage.value.priceRecords(records)
          : Effect.succeed(null);
      let costUsd: number | null = null;
      let estimate = yield* price(used.otherRecords);
      for (const turn of used.records) {
        const cost = yield* price([turn]);
        if (cost === null) continue;
        // A rate the user set replaces the price a provider reported.
        if (cost === turn.reportedCostUsd) costUsd = (costUsd ?? 0) + cost;
        else estimate = (estimate ?? 0) + cost;
      }
      const cost: RunHistory.RunCost = {
        tokens: used.tokens,
        costUsd,
        otherTokens: used.otherTokens,
        otherCostUsdEstimate: estimate,
      };
      return cost;
    });

    // A dispatch is recorded once the message is accepted; the provider can still
    // reject the turn after that, so follow the run, close its history row, and
    // record a failure on the task.
    const followRunOutcome = Effect.fn("ScheduledTaskService.followRunOutcome")(function* (
      taskId: ScheduledTaskId,
      startedAtIso: string,
      threadId: ThreadId,
      messageId: MessageId,
      historyId: ScheduledTaskRunId | null,
      /** Known once followed before. A message into the running turn can take the first one's place. */
      runId: RunId | null = null,
    ) {
      const finish = (outcome: Parameters<typeof RunHistory.finishRun>[1]) =>
        historyId === null
          ? Effect.void
          : recordHistory(RunHistory.finishRun(historyId, outcome)).pipe(
              Effect.andThen(
                outcome.status === "failed" ? notifications.taskRunFinished(taskId) : Effect.void,
              ),
              Effect.andThen(notifyChanged),
            );
      const shell = yield* threadManagement.getThreadShell(threadId);
      if (shell === null) {
        return yield* finish({
          status: "failed",
          endedAt: iso(yield* localNow),
          error: "The run's thread was deleted.",
        });
      }
      const thread = { projectId: shell.projectId, threadId };
      const { runs } = yield* threadManagement.getProjectThreadRecords(thread, ["runs"]);
      const dispatched =
        runs.find((run) => run.id === runId) ?? runs.find((run) => run.userMessageId === messageId);
      if (dispatched === undefined) {
        return yield* finish({
          status: "failed",
          endedAt: iso(yield* localNow),
          error: "The run's turn could not be found.",
        });
      }
      if (historyId !== null) {
        yield* recordHistory(RunHistory.bindOrchestrationRun(historyId, dispatched.id));
      }
      const { run, timedOut } = yield* threadManagement.waitForThread({
        ...thread,
        runId: dispatched.id,
        timeoutMs: RUN_OUTCOME_WAIT_MS,
      });
      // Still running after the wait: the row stays open until the next restart re-follows it.
      if (timedOut || run === null || !ThreadManagementService.isTerminalRunStatus(run.status))
        return;
      const endedAt = iso(run.completedAt ?? (yield* localNow));
      const cost = yield* runCost(threadId, run.id).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not price automation run", { taskId, cause }).pipe(
            Effect.as(undefined),
          ),
        ),
      );
      if (run.status === "completed") {
        return yield* finish({ status: "quiet", endedAt, error: null, cost });
      }
      const { turnItems, messages } = yield* threadManagement.getProjectThreadRecords(thread, [
        "turnItems",
        "messages",
      ]);
      // A queued message promoted to a steer cancels its run and joins the active one.
      if (
        run.status === "cancelled" &&
        messages.find((message) => message.id === messageId)?.runId !== run.id
      ) {
        return yield* finish({ status: "quiet", endedAt, error: null });
      }
      const error =
        latestRootProviderFailure(run, turnItems)?.message ?? UNSUCCESSFUL_RUN_ERRORS[run.status];
      yield* finish({ status: "failed", endedAt, error, cost });
      const updated = yield* sql`
        UPDATE scheduled_tasks
        SET last_run_status = 'failed', last_run_error = ${error}
        WHERE task_id = ${taskId} AND last_run_at = ${startedAtIso} AND last_run_status = 'succeeded'
        RETURNING task_id
      `;
      if (updated.length > 0) yield* notifyChanged;
    });

    /** What the feeds last said about messages that wait for a thread without a folder. */
    const saidWithoutFolder = yield* Ref.make("");
    /** Tells the feeds when that changed. A thread that merely works is no news. */
    const tellWithoutFolder = Effect.gen(function* () {
      const feeds = yield* feedsWithoutFolder().pipe(withSql);
      const now = Array.from(feeds, (entry) => entry.join(" ")).join();
      if ((yield* Ref.getAndSet(saidWithoutFolder, now)) !== now) {
        yield* notifications.publishChannels();
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not tell the feeds why messages wait", { cause }),
      ),
    );

    /** Automations whose script runs or whose post is not out yet, whatever script they have now. */
    const scriptRuns = new Set<ScheduledTaskId>();
    /**
     * Starts a script and returns: due tasks run one after another, and a slow script must not hold
     * up the others. The task stays marked as running until the script ends.
     */
    // Uninterruptible, so a caller that goes away leaves no script running without its automation.
    const runScript = Effect.fn("ScheduledTaskService.runScript")(function* (
      task: ScheduledTask,
      script: ScheduledTaskScriptAgent,
      isDue: boolean,
      startedAt: DateTime.DateTime,
      trigger: RunHistory.RunTrigger,
    ) {
      if (Option.isNone(scripts)) {
        return yield* taskError("Scripts are unavailable.", { taskId: task.id });
      }
      const startedAtIso = iso(startedAt);
      const begun = yield* Effect.result(scripts.value.start(task, script));
      const cause = Result.isFailure(begun) ? begun.failure.cause : null;
      const isBusy =
        isScriptError(cause) &&
        (cause.reason === "already-running" || cause.reason === "still-ending");
      if (isBusy && isDue) {
        yield* rescheduleMissedRun(task, startedAt, "the script is still running");
        yield* recordSkip(task.id, startedAtIso, trigger);
        yield* notifyChanged;
        return { task, threadId: null, dispatchFailed: false };
      }
      if (Result.isFailure(begun) && !isDue) return yield* begun.failure;
      let isHeld = true;
      // Only once: by the second time the hold could be the next run's.
      const release = Effect.sync(() => {
        if (isHeld) scriptRuns.delete(task.id);
        isHeld = false;
      });
      scriptRuns.add(task.id);
      yield* markRunning(task.id, startedAtIso).pipe(Effect.onError(() => release));
      const historyId = Option.getOrNull(yield* newRunId);
      if (historyId !== null) {
        yield* recordHistory(
          RunHistory.startRun({ id: historyId, taskId: task.id, startedAt: startedAtIso, trigger }),
        );
      }
      yield* notifyChanged.pipe(Effect.onError(() => release));
      const nextDueAt = isDue ? nextRunAt(task, startedAt) : task.nextRunAt;
      const end = Effect.gen(function* () {
        const error = Result.isFailure(begun)
          ? begun.failure.message
          : yield* begun.success.finished;
        const endedAt = yield* localNow;
        const current = (yield* findTask(task.id)) ?? task;
        yield* markCompleted({
          id: task.id,
          completedAtIso: iso(endedAt),
          nextRunAtIso: nextRunAt(current, current.schedule.type === "once" ? startedAt : endedAt),
          status: error === null ? "succeeded" : "failed",
          error,
          startedAtIso,
        });
        yield* release;
        if (historyId !== null) {
          yield* recordHistory(
            RunHistory.finishRun(historyId, {
              status: error === null ? "succeeded" : "failed",
              endedAt: iso(endedAt),
              error,
            }),
          );
          yield* notifications.taskRunFinished(task.id);
        }
        const isSamePlan = current.enabled && isSameSchedule(current.schedule, task.schedule);
        if (isSamePlan && nextDueAt !== null && nextDueAt <= iso(endedAt)) {
          yield* recordSkip(task.id, iso(endedAt), {
            type: "schedule",
            summary: "The run before was still going",
          });
        }
        yield* notifyChanged;
      });
      yield* end.pipe(
        Effect.catchCause((failure) =>
          releaseStuckRun(task, startedAtIso, errorMessage(failure), undefined).pipe(
            Effect.andThen(
              Effect.logWarning("Could not record a script automation's run", { cause: failure }),
            ),
          ),
        ),
        Effect.ensuring(release),
        Effect.interruptible,
        Effect.forkIn(serviceScope),
      );
      return {
        task: { ...task, lastRunAt: startedAtIso, lastRunStatus: "running" as const },
        threadId: null,
        dispatchFailed: false,
      };
    }, Effect.uninterruptible);

    const runTask = Effect.fn("ScheduledTaskService.runTask")(function* (
      task: ScheduledTask,
      trigger: "scheduled" | "manual" | "agent" | "webhook",
      webhook?: {
        readonly deliveryId: string;
        readonly prompt: string;
        readonly dispatched: Ref.Ref<boolean>;
      },
    ) {
      // Read before reserving: nothing between the reservation and its release may fail.
      const startedAt = yield* localNow;
      const startedAtIso = iso(startedAt);
      // The open history row, and its thread and message once the run was sent.
      const historyRef = yield* Ref.make<{
        readonly id: ScheduledTaskRunId;
        readonly sent: { readonly threadId: ThreadId; readonly messageId: MessageId } | null;
      } | null>(null);
      const run = Effect.gen(function* () {
        // Re-read stale poll snapshots so deleted, paused or postponed tasks cannot fire.
        const active = yield* findTask(task.id);
        if (active === null) {
          if (webhook !== undefined) {
            return yield* new WebhookDeliverySkipped({
              reason: "The task was deleted before this delivery ran.",
            });
          }
          if (trigger !== "scheduled") {
            return yield* taskError("Schedule task not found.", { taskId: task.id });
          }
          return { task, threadId: null, dispatchFailed: false };
        }
        if (
          webhook !== undefined &&
          (yield* sql`SELECT 1 FROM scheduled_task_webhook_pending WHERE delivery_id = ${webhook.deliveryId} AND state = 'completed'`.pipe(
            NodeSqliteClient.readOnly,
          )).length > 0
        )
          return {
            task: { ...active, lastRunStatus: "succeeded" as const },
            threadId: null,
            dispatchFailed: false,
          };
        const parsedNextRunAt =
          active.nextRunAt === null ? Option.none() : DateTime.make(active.nextRunAt);
        if (
          trigger === "scheduled" &&
          (!active.enabled ||
            Option.isNone(parsedNextRunAt) ||
            DateTime.toEpochMillis(parsedNextRunAt.value) > DateTime.toEpochMillis(startedAt))
        ) {
          return { task: active, threadId: null, dispatchFailed: false };
        }
        // A thread that stays busy would otherwise collect one copy of the
        // prompt per interval. A failed read falls through to the normal send.
        if (
          trigger === "scheduled" &&
          active.schedule.type !== "once" &&
          active.schedule.type !== "event" &&
          active.threadId !== null &&
          (yield* hasQueuedOccurrence(active.id, ThreadId.make(active.threadId)).pipe(
            Effect.orElseSucceed(() => false),
          ))
        ) {
          yield* rescheduleMissedRun(active, startedAt, "previous occurrence still queued");
          return { task: active, threadId: null, dispatchFailed: false };
        }
        // Reject queued deliveries after pause, same-id recreation or trigger changes.
        if (webhook !== undefined) {
          const reason =
            active.createdAt !== task.createdAt
              ? "The task was replaced before this delivery ran."
              : active.schedule.type !== "webhook"
                ? "The task's trigger changed before this delivery ran."
                : webhookPolicyBlock !== undefined
                  ? webhookPolicyBlock
                  : !active.enabled
                    ? "The task was paused before this delivery ran."
                    : null;
          if (reason !== null) return yield* new WebhookDeliverySkipped({ reason });
        }

        const eventSchedule =
          active.schedule.type === "event" && trigger === "scheduled" ? active.schedule : null;
        // A listening thread's messages wait in the feed until it can take them, so everything
        // that stops them there, such as the owner's switch, stops them for good.
        const listensTo = eventSchedule?.listen === undefined ? undefined : eventSchedule.channelId;
        if (listensTo !== undefined && active.threadId !== null) {
          const working = yield* sql`SELECT 1 FROM orchestration_v2_projection_runs
            WHERE thread_id = ${active.threadId}
              AND status IN ('queued', 'preparing', 'starting', 'running', 'waiting') LIMIT 1`.pipe(
            Effect.mapError((cause) =>
              taskError("Could not read the listening thread.", { taskId: active.id, cause }),
            ),
          );
          if (working.length > 0) {
            // The end of its turn makes the task due again; this is for an end that was missed.
            yield* sql`UPDATE scheduled_tasks SET next_run_at = ${isoIn(startedAt, BUSY_RETRY)}
              WHERE task_id = ${active.id} AND next_run_at IS ${active.nextRunAt}`.pipe(
              Effect.mapError((cause) =>
                taskError("Could not postpone the listening thread's run.", {
                  taskId: active.id,
                  cause,
                }),
              ),
            );
            yield* notifyChanged;
            yield* tellWithoutFolder;
            return { task: active, threadId: null, dispatchFailed: false };
          }
        }
        const peeked =
          eventSchedule === null
            ? null
            : yield* EventTriggers.peekDueEvent(
                active.id,
                scheduledTaskMaxRunsPerHour(active) ?? DEFAULT_EVENT_MAX_RUNS_PER_HOUR,
                startedAtIso,
                active.disabledThreadIds ?? [],
                listensTo,
              ).pipe(
                withSql,
                Effect.mapError((cause) =>
                  taskError("Could not read the triggering event.", { taskId: active.id, cause }),
                ),
              );
        const eventFire = peeked?.fire ?? null;
        if (peeked !== null && eventFire === null) {
          const cappedUntil = peeked.cappedUntil;
          yield* sql
            .withTransaction(
              EventTriggers.pendingEventRunAt(active.id).pipe(
                Effect.map((pending) =>
                  pending !== null && cappedUntil !== null && cappedUntil > pending
                    ? cappedUntil
                    : pending,
                ),
                Effect.flatMap(
                  (next) =>
                    sql`UPDATE scheduled_tasks SET next_run_at = ${next}
                      WHERE task_id = ${active.id} AND next_run_at IS ${active.nextRunAt}`,
                ),
              ),
            )
            .pipe(
              withSql,
              Effect.mapError((cause) =>
                taskError("Could not reschedule event task.", { taskId: active.id, cause }),
              ),
            );
          yield* notifyChanged;
          return { task: active, threadId: null, dispatchFailed: false };
        }

        if (
          active.threadId !== null &&
          active.schedule.type === "interval" &&
          active.schedule.idleCheckin
        ) {
          const [latest] = yield* sql<{ status: string; completed_at: string | null }>`
            SELECT status, completed_at FROM orchestration_v2_projection_runs
            WHERE thread_id = ${active.threadId} ORDER BY ordinal DESC LIMIT 1
          `.pipe(
            Effect.mapError((cause) => taskError("Could not inspect idle thread.", { cause })),
          );
          const running =
            latest !== undefined &&
            !["completed", "failed", "cancelled", "interrupted", "rolled_back"].includes(
              latest.status,
            );
          const idleUntil =
            latest?.completed_at === null || latest?.completed_at === undefined
              ? null
              : DateTime.formatIso(
                  DateTime.addDuration(
                    DateTime.makeUnsafe(latest.completed_at),
                    active.schedule.everyMs,
                  ),
                );
          if (running || (idleUntil !== null && idleUntil > startedAtIso)) {
            const next = running ? nextRunAt(active, startedAt) : idleUntil;
            yield* sql`UPDATE scheduled_tasks SET next_run_at = ${next}
              WHERE task_id = ${active.id} AND next_run_at = ${active.nextRunAt}`.pipe(
              Effect.mapError((cause) => taskError("Could not postpone idle check-in.", { cause })),
            );
            yield* notifyChanged;
            return { task: active, threadId: null, dispatchFailed: false };
          }
        }

        const wake = active.schedule.type === "interval" ? active.schedule.wakeWhen : undefined;
        const checked =
          wake === undefined
            ? null
            : yield* wakeReason(active).pipe(
                Effect.provideService(SqlClient.SqlClient, sql),
                Effect.provideContext(gitContext),
                Effect.result,
              );
        if (checked !== null && Result.isFailure(checked)) {
          if (active.wake !== true) {
            return yield* taskError("Could not check wake condition.", {
              taskId: active.id,
              cause: checked.failure,
            });
          }
          // A wake whose condition cannot be checked would retry every pass; it fails instead,
          // so the thread's chip shows why.
          yield* sql`UPDATE scheduled_tasks
            SET last_run_status = 'failed',
                last_run_error = ${`Could not check the wake condition: ${errorMessage(checked.failure)}`},
                next_run_at = NULL,
                updated_at = ${iso(startedAt)}
            WHERE task_id = ${active.id} AND next_run_at IS ${active.nextRunAt}`.pipe(
            Effect.mapError((cause) =>
              taskError("Could not record the wake's failure.", { taskId: active.id, cause }),
            ),
          );
          yield* notifyChanged;
          return { task: active, threadId: null, dispatchFailed: false };
        }
        const reason = checked === null ? null : checked.success;
        if (wake !== undefined && reason === null) {
          yield* sql`UPDATE scheduled_tasks SET next_run_at = ${nextRunAt(active, startedAt)} WHERE task_id = ${active.id} AND enabled = 1 AND next_run_at = ${active.nextRunAt}`.pipe(
            Effect.mapError((cause) =>
              taskError("Could not reschedule wake condition.", { taskId: active.id, cause }),
            ),
          );
          yield* notifyChanged;
          return { task: active, threadId: null, dispatchFailed: false };
        }
        if (wake !== undefined && trigger === "scheduled") {
          const current = yield* findTask(active.id);
          if (
            current === null ||
            !current.enabled ||
            current.createdAt !== active.createdAt ||
            !isSameSchedule(current.schedule, active.schedule)
          ) {
            return { task: current ?? active, threadId: null, dispatchFailed: false };
          }
        }
        const runTrigger: RunHistory.RunTrigger =
          webhook !== undefined
            ? { type: "webhook", summary: webhook.deliveryId }
            : trigger === "manual"
              ? { type: "manual", summary: "Run now" }
              : trigger === "agent"
                ? { type: "agent", summary: "Run by an agent" }
                : eventFire !== null && eventSchedule !== null
                  ? {
                      type: "event",
                      summary: `${scheduledTaskEventLabel(eventSchedule)}: ${eventFire.subject}`,
                    }
                  : { type: "schedule", summary: reason?.text ?? "On schedule" };
        const script = scriptAutomationOf(active);
        if (script !== null) {
          return yield* runScript(active, script, trigger === "scheduled", startedAt, runTrigger);
        }
        const skipUnchanged =
          trigger === "scheduled" &&
          active.threadId !== null &&
          active.schedule.type === "interval" &&
          active.schedule.alwaysRun !== true &&
          (active.schedule.checkin === true || active.schedule.idleCheckin === true);
        const fingerprint = skipUnchanged
          ? yield* checkinFingerprint(active).pipe(
              Effect.provideService(SqlClient.SqlClient, sql),
              Effect.mapError((cause) =>
                taskError("Could not fingerprint check-in.", { taskId: active.id, cause }),
              ),
            )
          : null;
        if (fingerprint !== null) {
          const [previous] = yield* sql<{
            last_fingerprint: string | null;
          }>`SELECT last_fingerprint FROM scheduled_tasks WHERE task_id = ${active.id}`.pipe(
            Effect.mapError((cause) =>
              taskError("Could not read check-in baseline.", { taskId: active.id, cause }),
            ),
          );
          if (previous?.last_fingerprint === fingerprint) {
            const next = nextRunAt(active, startedAt);
            yield* sql`UPDATE scheduled_tasks SET next_run_at = ${next}, last_run_at = ${startedAtIso},
              last_run_status = 'skipped', last_run_error = NULL, updated_at = ${startedAtIso}
              WHERE task_id = ${active.id}`.pipe(
              Effect.mapError((cause) =>
                taskError("Could not record skipped check-in.", { taskId: active.id, cause }),
              ),
            );
            yield* recordSkip(active.id, startedAtIso, runTrigger);
            yield* notifyChanged;
            return {
              task: {
                ...active,
                nextRunAt: next,
                lastRunAt: startedAtIso,
                lastRunStatus: "skipped" as const,
                lastRunError: null,
              },
              threadId: null,
              dispatchFailed: false,
            };
          }
        }

        // An unedited Refresh thread brief template has nothing to add once the brief was saved
        // during or after the thread's latest turn, whichever path saved it.
        if (
          eventFire !== null &&
          eventSchedule !== null &&
          Option.isSome(threadWorkspace) &&
          scheduledTaskThreadMode(active) === "triggering_thread" &&
          isThreadBriefTemplatePrompt(active.prompt) &&
          !/^(?:status|channel):/.test(eventFire.subject)
        ) {
          const subject = ThreadId.make(eventFire.subject);
          const brief = yield* threadWorkspace.value
            .readBrief(subject)
            .pipe(Effect.orElseSucceed(() => null));
          const [latest] =
            brief === null
              ? []
              : yield* sql<{ status: string; started_at: string | null }>`
                  SELECT status, json_extract(payload_json, '$.startedAt') AS started_at
                  FROM orchestration_v2_projection_runs
                  WHERE thread_id = ${subject} ORDER BY ordinal DESC LIMIT 1
                `.pipe(Effect.orElseSucceed(() => []));
          if (
            brief !== null &&
            latest !== undefined &&
            ENDED_RUN_STATUSES.has(latest.status) &&
            latest.started_at !== null &&
            Date.parse(brief.updatedAt) >= Date.parse(latest.started_at)
          ) {
            const next = yield* sql
              .withTransaction(
                EventTriggers.settleEventFire(
                  active.id,
                  eventSchedule,
                  eventFire,
                  startedAtIso,
                  true,
                ).pipe(
                  // A skip runs nothing, so it leaves the hourly cap to fires that do.
                  Effect.andThen(
                    peeked === null || peeked.reservation === null
                      ? Effect.void
                      : EventTriggers.releaseEventReservation(peeked.reservation),
                  ),
                  Effect.andThen(EventTriggers.pendingEventRunAt(active.id)),
                  Effect.tap(
                    (pending) => sql`UPDATE scheduled_tasks SET next_run_at = ${pending},
                      last_run_at = ${startedAtIso}, last_run_status = 'skipped',
                      last_run_error = NULL, updated_at = ${startedAtIso}
                      WHERE task_id = ${active.id}`,
                  ),
                ),
              )
              .pipe(
                withSql,
                Effect.mapError((cause) =>
                  taskError("Could not record a skipped brief refresh.", {
                    taskId: active.id,
                    cause,
                  }),
                ),
              );
            yield* recordSkip(active.id, startedAtIso, runTrigger);
            yield* notifyChanged;
            return {
              task: {
                ...active,
                nextRunAt: next,
                lastRunAt: startedAtIso,
                lastRunStatus: "skipped" as const,
                lastRunError: null,
              },
              threadId: null,
              dispatchFailed: false,
            };
          }
        }

        // Events wait for the next hour instead (peekDueEvent); the user's Run now always runs.
        const runCap = scheduledTaskMaxRunsPerHour(active);
        const hourAgo = DateTime.formatIso(
          DateTime.makeUnsafe(DateTime.toEpochMillis(startedAt) - HOUR_MS),
        );
        if (
          runCap !== null &&
          active.schedule.type !== "event" &&
          trigger !== "manual" &&
          (yield* RunHistory.countRecentRuns(active.id, hourAgo).pipe(
            withSql,
            Effect.orElseSucceed(() => 0),
          )) >= runCap
        ) {
          const cappedError = `This automation allows ${runCap} run${runCap === 1 ? "" : "s"} per hour.`;
          const cappedId = yield* newRunId;
          if (Option.isSome(cappedId)) {
            yield* recordHistory(
              RunHistory.recordCapped({
                id: cappedId.value,
                taskId: active.id,
                at: startedAtIso,
                trigger: runTrigger,
                error: cappedError,
              }),
            );
          }
          if (webhook !== undefined)
            return yield* new WebhookDeliverySkipped({ reason: cappedError });
          if (trigger === "agent") return yield* taskError(cappedError, { taskId: active.id });
          yield* rescheduleMissedRun(active, startedAt, "capped");
          return { task: active, threadId: null, dispatchFailed: false };
        }

        if (webhook === undefined) yield* markRunning(active.id, startedAtIso);
        else
          yield* sql
            .withTransaction(
              Effect.gen(function* () {
                yield* markRunning(active.id, startedAtIso, webhook.deliveryId);
                // Recovery must distinguish this delivery from other windows waiting on the same task.
                yield* sql`UPDATE scheduled_task_webhook_pending SET state = 'running' WHERE delivery_id = ${webhook.deliveryId}`;
              }),
            )
            .pipe(
              Effect.mapError((cause) =>
                taskError("Could not start webhook run.", { taskId: task.id, cause }),
              ),
            );

        const historyId = Option.getOrNull(yield* newRunId);
        if (historyId !== null) {
          yield* Ref.set(historyRef, { id: historyId, sent: null });
          yield* recordHistory(
            RunHistory.startRun({
              id: historyId,
              taskId: active.id,
              startedAt: startedAtIso,
              trigger: runTrigger,
            }),
          );
        }
        yield* notifyChanged;

        const fireKey =
          webhook === undefined
            ? eventFire !== null
              ? `${active.id}:event:${eventFire.subject}:${eventFire.key}`
              : wake !== undefined
                ? `${active.id}:wake:${active.createdAt}:${wake.type === "git_landed" ? wake.ref : wake.type === "thread_finished" ? wake.threadId : wake.task}`
                : `${active.id}:${DateTime.toEpochMillis(startedAt)}:${trigger}`
            : `${active.id}:webhook:${webhook.deliveryId}`;
        const commandId = CommandId.make(`scheduled-task:${fireKey}`);
        const messageId = MessageId.make(`scheduled-task-message:${fireKey}`);
        const idleCheckin =
          active.schedule.type === "interval" && active.schedule.idleCheckin === true;
        // A scheduled message is the user's own, so it reads as one rather than as a wake.
        const scheduledMessage = active.message;
        const turnOrigin =
          scheduledMessage !== undefined
            ? { kind: "user" as const }
            : reason !== null || active.wake === true
              ? {
                  kind: "wake" as const,
                  detail: reason?.text ?? active.title,
                  ...(reason?.threadId === undefined ? {} : { awaitedThreadId: reason.threadId }),
                }
              : {
                  kind: "scheduled-task" as const,
                  title: active.title,
                  ...(active.createdBy === "agent" ? { writtenBy: "agent" as const } : {}),
                };
        const body = webhook?.prompt ?? active.prompt + (eventFire?.prompt ?? "");
        // Only a run that starts its own thread gets the preface: a bound thread is a conversation
        // the user is in. A prompt already at the send limit goes without it rather than failing.
        const threadMode = scheduledTaskThreadMode(active);
        const preface =
          active.threadId === null && threadMode !== "triggering_thread"
            ? automationRunPreface(active.title, runTrigger)
            : "";
        const prompt = idleCheckin
          ? idleCheckinPrompt(active.id)
          : (preface + body).trim().length > PROVIDER_SEND_TURN_MAX_INPUT_CHARS
            ? body
            : preface + body;
        // A limited automation's runs use its model in a thread it started; a thread the user
        // started keeps the model the user picked.
        const runModel =
          active.grant !== undefined &&
          active.threadId !== null &&
          AutomationLimits.startedByTask(active.id, active.threadId)
            ? active.modelSelection
            : undefined;

        // A bound thread can move to another project (No project to a project) while
        // this fires. Follow it; one move needs at most two retries. Same ids replay safely.
        const sendBound = (
          threadId: ThreadId,
          projectId: ProjectId,
          retries: number,
          wordsOf: WordsOf,
        ): ReturnType<typeof threadManagement.sendToThread> =>
          threadManagement
            .sendToThread({
              projectId,
              commandId,
              threadId,
              messageId,
              ...(scheduledMessage === undefined ? { scheduledTaskId: active.id } : {}),
              origin: turnOrigin,
              ...(idleCheckin ? { idleCheckin: true } : {}),
              ...(scheduledMessage === undefined
                ? { text: prompt, attachments: [] }
                : {
                    text: scheduledMessage.text,
                    attachments: scheduledMessage.attachments,
                    ...(scheduledMessage.context === undefined
                      ? {}
                      : { context: scheduledMessage.context }),
                  }),
              mode: "queue",
              ...(listensTo === undefined ? {} : { onlyWhenIdle: true }),
              ...(runModel === undefined ? {} : { modelSelection: runModel }),
              ...(threadMode === "fresh_session" ? { freshContext: true } : {}),
              createdBy: idleCheckin ? "system" : active.createdBy,
              creationSource: idleCheckin ? "server" : active.creationSource,
              wordsOf,
            })
            .pipe(
              Effect.catchTags({
                ThreadManagementThreadNotFoundError: (error) =>
                  retries === 0
                    ? Effect.fail(error)
                    : threadManagement.getThreadShell(threadId).pipe(
                        Effect.orElseSucceed(() => null),
                        Effect.flatMap((shell) =>
                          shell === null || shell.projectId === projectId
                            ? Effect.fail(error)
                            : sendBound(threadId, shell.projectId, retries - 1, wordsOf),
                        ),
                      ),
              }),
            );

        // Status and channel subjects name no thread.
        const eventThreadId =
          eventFire === null || /^(?:status|channel):/.test(eventFire.subject)
            ? null
            : ThreadId.make(eventFire.subject);

        // Capture defects and interrupts too so dispatch failures still reach markCompleted.
        const [origin] = yield* sql<{ from_outside: number; home: ProfileId | null }>`
          SELECT from_outside, home_profile_id AS home
          FROM scheduled_tasks WHERE task_id = ${active.id}`.pipe(
          Effect.orElseSucceed(() => [{ from_outside: 1, home: null }]),
        );
        // The run outlives whoever wrote or fired the task, and stays in the task's profile.
        const quoted = [eventThreadId, reason?.threadId].filter((id) => id != null);
        const asTask = <A, E, R>(run: Effect.Effect<A, E, R>) =>
          run.pipe(
            Effect.provideService(ActsFor, { homeProfileId: origin?.home ?? undefined }),
            Effect.exit,
          );
        // The prompt names the thread whose event fired the task or whose end was awaited.
        const asPrompt = <A, E, R>(run: (wordsOf: WordsOf) => Effect.Effect<A, E, R>) =>
          asTask(
            whileUnmoved(sql)((begunAt) =>
              Effect.gen(function* () {
                if ((yield* threadsElsewhere(sql, origin?.home ?? undefined, quoted)).size > 0)
                  return yield* taskError("The thread this run is about is in another profile.", {
                    taskId: active.id,
                  });
                return yield* run({
                  by: "automation",
                  homeProfileId: origin?.home ?? undefined,
                  begunAt,
                });
              }),
            ),
          );
        const reviewRun: { outcome: MonitoringRunner.ReviewRunOutcome | null } = { outcome: null };
        const boundThreadId = active.threadId;
        const isStrict = yield* serverSettings.isStrict;
        const result =
          active.agent?.type === "review"
            ? yield* asTask(
                (Option.isSome(monitor)
                  ? monitor.value
                      .runTask({
                        task: active,
                        runId: historyId,
                        // Thread events review the event's thread; status and timed runs their targets.
                        threadId: eventThreadId,
                      })
                      .pipe(
                        Effect.flatMap((outcome) => {
                          reviewRun.outcome = outcome;
                          return outcome.status === "failed"
                            ? Effect.fail(
                                taskError(outcome.error ?? "The review failed.", {
                                  taskId: active.id,
                                }),
                              )
                            : Effect.void;
                        }),
                      )
                  : Effect.fail(taskError("Reviews are unavailable.", { taskId: active.id }))
                ).pipe(Effect.as(null)),
              )
            : threadMode === "triggering_thread"
              ? yield* asPrompt((wordsOf) =>
                  Effect.gen(function* () {
                    if (eventThreadId === null) {
                      return yield* taskError(
                        "This automation runs in the thread that triggered it, so only its event can run it.",
                        { taskId: active.id },
                      );
                    }
                    yield* sendBound(eventThreadId, active.projectId, 2, wordsOf);
                    return eventThreadId;
                  }),
                )
              : boundThreadId === null
                ? yield* asPrompt((wordsOf) =>
                    threadLaunch
                      .launch({
                        commandId,
                        threadId: AutomationLimits.automationThreadId(fireKey),
                        projectId: active.projectId,
                        homeProfileId: origin?.home ?? undefined,
                        title: active.title,
                        modelSelection: active.modelSelection,
                        // Damaged settings may have forbidden more than this automation asks for.
                        runtimeMode: isStrict ? "approval-required" : active.runtimeMode,
                        interactionMode: active.interactionMode,
                        workspaceStrategy: active.workspaceStrategy,
                        wordsOf,
                        initialMessage: {
                          messageId,
                          scheduledTaskId: active.id,
                          origin: turnOrigin,
                          text: prompt,
                          attachments: [],
                        },
                        createdBy: active.createdBy,
                        creationSource: active.creationSource,
                      })
                      .pipe(
                        Effect.provideService(StartedOutside, origin?.from_outside === 1),
                        Effect.catchTags({
                          ThreadLaunchWorktreeProviderError: (cause) =>
                            Effect.fail(
                              taskError(scheduledWorktreeRefusal(cause.worktreeProvider), {
                                taskId: active.id,
                                cause,
                              }),
                            ),
                        }),
                        Effect.map((launched) => launched.threadId),
                        Effect.tap((threadId) =>
                          active.schedule.type === "event"
                            ? EventTriggers.markOwnedThread(active.id, threadId).pipe(
                                withSql,
                                Effect.mapError((cause) =>
                                  taskError("Could not record the launched thread.", {
                                    taskId: active.id,
                                    cause,
                                  }),
                                ),
                              )
                            : Effect.void,
                        ),
                        Effect.tap((threadId) =>
                          threadMode === "new_thread" ? Effect.void : bindThread(active, threadId),
                        ),
                      ),
                  )
                : yield* asPrompt((wordsOf) =>
                    // The stored selection only seeds fresh threads. A bound run
                    // follows the thread's current provider, so it passes none.
                    (listensTo === undefined || eventFire === null
                      ? Effect.succeed(true)
                      : EventTriggers.mayStillSend(listensTo, boundThreadId, eventFire).pipe(
                          withSql,
                        )
                    ).pipe(
                      Effect.filterOrFail(
                        (may) => may,
                        () => new ListenerSendWithdrawn(),
                      ),
                      Effect.andThen(sendBound(boundThreadId, active.projectId, 2, wordsOf)),
                      Effect.as(boundThreadId),
                    ),
                  );

        const postponed =
          listensTo !== undefined &&
          result._tag === "Failure" &&
          failedWith(result.cause, ["OrchestratorThreadBusyError", "ListenerSendWithdrawn"]);
        if (
          postponed ||
          (idleCheckin &&
            result._tag === "Failure" &&
            failedWith(result.cause, ["OrchestratorIdleCheckinSkippedError"]))
        ) {
          if (historyId !== null) {
            yield* recordHistory(RunHistory.deleteRun(historyId));
            if (!postponed) yield* recordSkip(active.id, startedAtIso, runTrigger);
          }
          const skippedAt = yield* localNow;
          const skipped = yield* sql
            .withTransaction(
              Effect.gen(function* () {
                const [row] = yield* getRows(active.id);
                if (row === undefined) return active;
                const current = yield* decodeRow(row);
                if (postponed && peeked !== null && peeked.reservation !== null) {
                  yield* EventTriggers.releaseEventReservation(peeked.reservation).pipe(withSql);
                }
                const next = !postponed
                  ? nextRunAt(current, skippedAt)
                  : result._tag === "Failure" && failedWith(result.cause, ["ListenerSendWithdrawn"])
                    ? iso(skippedAt)
                    : isoIn(skippedAt, BUSY_RETRY);
                yield* sql`UPDATE scheduled_tasks SET next_run_at = ${next},
              last_run_status = ${active.lastRunStatus}, last_run_at = ${active.lastRunAt},
              last_run_error = ${active.lastRunError}
              WHERE task_id = ${active.id} AND last_run_at = ${startedAtIso}`;
                return {
                  ...current,
                  nextRunAt: next,
                  lastRunStatus: active.lastRunStatus,
                  lastRunAt: active.lastRunAt,
                  lastRunError: active.lastRunError,
                };
              }),
            )
            .pipe(
              Effect.mapError((cause) =>
                taskError("Could not postpone the run.", { taskId: active.id, cause }),
              ),
            );
          yield* notifyChanged;
          if (postponed) yield* tellWithoutFolder;
          return { task: skipped, threadId: null, dispatchFailed: false };
        }

        const runSucceeded = result._tag === "Success";
        // The sent message clears the notice, so a later failure is news again.
        if (runSucceeded && listensTo !== undefined) yield* Ref.set(saidWithoutFolder, "");
        // Only a send that certainly failed gets a new key; one that may have arrived keeps its own.
        if (!runSucceeded && listensTo !== undefined && eventFire !== null) {
          const arrived = yield* threadManagement
            .commandAccepted(commandId)
            .pipe(Effect.orElseSucceed(() => true));
          if (!arrived) {
            yield* EventTriggers.renewSending(active.id, eventFire).pipe(withSql, Effect.ignore);
          }
        }
        if (webhook !== undefined && runSucceeded) yield* Ref.set(webhook.dispatched, true);
        const completedAt = yield* localNow;
        const lastRunStatus = runSucceeded ? ("succeeded" as const) : ("failed" as const);
        const lastRunError = runSucceeded ? null : dispatchErrorMessage(result.cause);
        const threadId = runSucceeded ? result.value : null;
        if (historyId !== null) {
          if (threadId !== null) {
            yield* Ref.set(historyRef, { id: historyId, sent: { threadId, messageId } });
          }
          yield* recordHistory(
            threadId !== null
              ? RunHistory.bindDispatch(historyId, threadId, messageId)
              : RunHistory.finishRun(historyId, {
                  status: runSucceeded ? (reviewRun.outcome?.status ?? "quiet") : "failed",
                  endedAt: iso(completedAt),
                  error: runSucceeded ? null : lastRunError,
                  ...(reviewRun.outcome?.costUsd === undefined
                    ? {}
                    : {
                        cost: {
                          tokens: null,
                          costUsd: reviewRun.outcome.costUsd,
                          otherTokens: null,
                          otherCostUsdEstimate: null,
                        },
                      }),
                  ...(reviewRun.outcome === null
                    ? {}
                    : { notifications: reviewRun.outcome.notificationIds }),
                }),
          );
          yield* recordHistory(RunHistory.prune(active.id));
        }
        if (!runSucceeded) yield* notifications.taskRunFinished(active.id);
        else if (eventSchedule?.listen !== undefined && active.threadId !== null) {
          yield* notifications
            .markTaken(
              eventSchedule.channelId ?? "",
              EventTriggers.firedPostIds(eventFire?.posts?.keys ?? []),
              ThreadId.make(active.threadId),
            )
            .pipe(Effect.ignore);
        }
        // One transaction, so an edit cannot land between reading the schedule and
        // writing the next run computed from it.
        const settleFire =
          eventFire === null || eventSchedule === null
            ? Effect.void
            : EventTriggers.settleEventFire(
                active.id,
                eventSchedule,
                eventFire,
                iso(completedAt),
                runSucceeded,
              );
        const record = Effect.gen(function* () {
          const [row] = yield* getRows(task.id);
          const current = row === undefined ? null : yield* decodeRow(row);
          const scheduleSource = current ?? task;
          const consumeWake =
            wake !== undefined &&
            runSucceeded &&
            current?.createdAt === active.createdAt &&
            isSameSchedule(active.schedule, scheduleSource.schedule);
          const completed: ScheduledTask = {
            ...scheduleSource,
            ...(consumeWake ? { enabled: false } : {}),
            updatedAt: iso(completedAt),
            lastRunAt: startedAtIso,
            // A manual run that starts before a one-time run must not use it up. A wake's
            // send ran, so it is spent either way: a failed one keeps its error, not a retry.
            nextRunAt:
              consumeWake || scheduleSource.wake === true
                ? null
                : scheduleSource.schedule.type === "event"
                  ? yield* settleFire.pipe(
                      Effect.andThen(EventTriggers.pendingEventRunAt(task.id)),
                      withSql,
                    )
                  : nextRunAt(
                      scheduleSource,
                      scheduleSource.schedule.type === "once" ? startedAt : completedAt,
                    ),
            lastRunStatus,
            lastRunError,
            runCount: scheduleSource.runCount + 1,
          };
          if (current === null) return { recorded: completed, written: false, fired: false };
          // startedAtIso in the guard ensures this writes only to the row this
          // run marked as running — a task deleted mid-run and recreated with
          // the same id (idempotent commandId replay) must not be stamped.
          const completion = markCompleted({
            id: task.id,
            completedAtIso: completed.updatedAt,
            nextRunAtIso: completed.nextRunAt,
            status: lastRunStatus,
            error: lastRunError,
            startedAtIso,
          });
          let written = false;
          if (webhook === undefined) {
            written = yield* completion;
            if (written && runSucceeded) {
              yield* sql`UPDATE scheduled_tasks SET last_fingerprint = ${fingerprint}, enabled = ${completed.enabled ? 1 : 0} WHERE task_id = ${task.id}`;
            }
          } else {
            const pending =
              yield* sql`SELECT 1 FROM scheduled_task_webhook_pending WHERE delivery_id = ${webhook.deliveryId}`;
            if (pending.length === 0) written = yield* completion;
            else {
              const counted =
                yield* sql`UPDATE scheduled_task_webhook_pending SET state = ${runSucceeded ? "completed" : "failed"}
                WHERE delivery_id = ${webhook.deliveryId} AND state NOT IN ('completed', 'failed') RETURNING delivery_id`;
              if (counted.length > 0) written = yield* completion;
            }
          }
          // A wake that fired is done. One that failed stays, with its error, until cancelled.
          const fired =
            written && runSucceeded && completed.wake === true && completed.nextRunAt === null;
          if (fired) yield* sql`DELETE FROM scheduled_tasks WHERE task_id = ${task.id}`;
          // A row recreated mid-run is not this run's, so report what is stored.
          return { recorded: written ? completed : current, written, fired };
        });
        const { recorded, written, fired } = yield* sql
          .withTransaction(record)
          .pipe(
            Effect.mapError((cause) =>
              isScheduledTaskError(cause)
                ? cause
                : taskError(
                    webhook === undefined
                      ? "Could not record schedule task run."
                      : "Could not record webhook completion.",
                    { taskId: task.id, cause },
                  ),
            ),
          );
        if (written) yield* notifyChanged;
        // A fired wake took its run history with it, so there is no outcome to record.
        if (threadId !== null && !fired) {
          yield* followRunOutcome(active.id, startedAtIso, threadId, messageId, historyId).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Could not record scheduled run outcome", {
                taskId: active.id,
                cause,
              }),
            ),
            Effect.forkIn(serviceScope),
          );
        }
        // The stored row can belong to a replacement, so report this dispatch separately.
        return { task: recorded, threadId, dispatchFailed: !runSucceeded };
      }).pipe(
        Effect.onError((cause) => {
          // The caller went away, but the script goes on and records its own end.
          if (scriptRuns.has(task.id)) return Effect.void;
          return releaseStuckRun(task, startedAtIso, errorMessage(cause), webhook?.deliveryId).pipe(
            Effect.andThen(Ref.get(historyRef)),
            Effect.flatMap((history) =>
              history === null
                ? Effect.void
                : history.sent === null
                  ? localNow.pipe(
                      Effect.flatMap((endedAt) =>
                        recordHistory(
                          RunHistory.finishRun(history.id, {
                            status: "failed",
                            endedAt: iso(endedAt),
                            error: errorMessage(cause),
                          }),
                        ).pipe(
                          Effect.andThen(notifications.taskRunFinished(task.id)),
                          Effect.andThen(notifyChanged),
                        ),
                      ),
                    )
                  : // The turn was sent and may still finish; only its bookkeeping failed.
                    followRunOutcome(
                      task.id,
                      startedAtIso,
                      history.sent.threadId,
                      history.sent.messageId,
                      history.id,
                    ).pipe(
                      Effect.catchCause((followCause) =>
                        Effect.logWarning("Could not record scheduled run outcome", {
                          taskId: task.id,
                          cause: followCause,
                        }),
                      ),
                      Effect.forkIn(serviceScope),
                      Effect.asVoid,
                    ),
            ),
          );
        }),
      );

      // Reserve and release as one bracket so an interrupt cannot leave the task marked busy.
      return yield* Effect.acquireUseRelease(
        Ref.modify(activeRuns, (active) => {
          if (active.has(task.id) || scriptRuns.has(task.id)) return [false, active] as const;
          const next = new Set(active);
          next.add(task.id);
          return [true, next] as const;
        }),
        (reserved) =>
          reserved
            ? run
            : trigger !== "scheduled"
              ? Effect.fail(taskError("Schedule task is already running.", { taskId: task.id }))
              : Effect.succeed({ task, threadId: null, dispatchFailed: false }),
        (reserved) =>
          reserved
            ? Ref.update(activeRuns, (active) => {
                const next = new Set(active);
                next.delete(task.id);
                return next;
              })
            : Effect.void,
      );
    });

    const rescheduleMissedRun = Effect.fn("ScheduledTaskService.rescheduleMissedRun")(function* (
      task: ScheduledTask,
      now: DateTime.DateTime,
      reason = "missed",
      runError?: string,
    ) {
      const next = nextRunAt(task, now);
      yield* Effect.logInfo("Skipping schedule task run", {
        taskId: task.id,
        reason,
        missedRunAt: task.nextRunAt,
        rescheduledTo: next,
      });
      // `task` can be a stale batch snapshot; a run or edit since then already moved the row on.
      const updated = yield* sql`
        UPDATE scheduled_tasks
        SET next_run_at = ${next},
            updated_at = ${iso(now)}
            ${runError === undefined ? sql`` : sql`, last_run_status = 'failed', last_run_error = ${runError}`}
        WHERE task_id = ${task.id}
          AND next_run_at IS ${task.nextRunAt}
          AND last_run_at IS ${task.lastRunAt}
        RETURNING task_id
      `.pipe(
        Effect.mapError((cause) =>
          taskError("Could not reschedule missed schedule task run.", { taskId: task.id, cause }),
        ),
      );
      if (updated.length > 0) yield* notifyChanged;
    });

    const runDueTasks = Effect.fn("ScheduledTaskService.runDueTasks")(function* () {
      const now = yield* localNow;
      const nowMs = DateTime.toEpochMillis(now);
      if (yield* dueTasks.isIdle(nowMs)) return;
      const readVersion = yield* dueTasks.version;
      const [next] = yield* sql<{ next_run_at: string | null }>`
        SELECT MIN(next_run_at) AS next_run_at FROM scheduled_tasks
        WHERE enabled = 1 AND next_run_at IS NOT NULL AND last_run_status <> 'running'
      `.pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError((cause) => taskError("Could not list schedule tasks.", { cause })),
      );
      // Compare as text like listDueTasks: expanded years (`+011533-…`) sort first but parse far ahead.
      const nextRunAt = next?.next_run_at ?? null;
      if (nextRunAt === null || nextRunAt > iso(now)) {
        const nextDueAt =
          nextRunAt === null
            ? Option.some(Infinity)
            : DateTime.make(nextRunAt).pipe(Option.map(DateTime.toEpochMillis));
        if (Option.isSome(nextDueAt) && nextDueAt.value > nowMs) {
          yield* dueTasks.record(readVersion, nextDueAt.value, nowMs);
        }
        return;
      }
      const tasks = yield* listDueTasks(now).pipe(
        Effect.mapError((cause) => taskError("Could not list schedule tasks.", { cause })),
      );
      const due = tasks.flatMap((task) =>
        task.nextRunAt === null ? [] : [{ task, dueAt: DateTime.makeUnsafe(task.nextRunAt) }],
      );
      yield* Effect.forEach(
        due,
        ({ task, dueAt }) =>
          Effect.suspend(() =>
            isMissedFixedTimeRun(task.schedule, dueAt, now)
              ? rescheduleMissedRun(
                  task,
                  now,
                  "missed",
                  "Missed a scheduled run because the server was not running at that time.",
                )
              : runTask(task, "scheduled"),
          ).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Scheduled task run failed", { taskId: task.id, cause }),
            ),
          ),
        { concurrency: 1, discard: true },
      );
    });

    // Recover crash-left running rows that the due-task filter would otherwise skip forever.
    yield* Effect.gen(function* () {
      const rows = yield* selectAllRows();
      const stuck = rows.filter((row) => row.last_run_status === "running");
      if (stuck.length === 0) return;
      const now = yield* localNow;
      yield* Effect.forEach(
        stuck,
        (row) =>
          Effect.gen(function* () {
            const decoded = yield* Effect.result(decodeRow(row));
            if (Result.isSuccess(decoded)) {
              yield* sql`
                UPDATE scheduled_tasks
                SET last_run_status = 'failed',
                    last_run_error = 'Run was interrupted by a server restart.',
                    next_run_at = ${nextRunAfterRun(decoded.success, now)},
                    updated_at = ${iso(now)},
                    run_count = run_count + CASE WHEN EXISTS (
                      SELECT 1 FROM scheduled_task_webhook_pending
                      WHERE task_id IS ${row.task_id} AND state = 'running'
                        AND delivery_id = scheduled_tasks.last_run_webhook_delivery_id
                    ) THEN 0 ELSE 1 END
                WHERE task_id IS ${row.task_id} AND last_run_status = 'running'
              `;
              return;
            }
            yield* Effect.logWarning(
              "Recovering undecodable schedule task row without rescheduling",
              { taskId: row.task_id, cause: decoded.failure },
            );
            yield* sql`
              UPDATE scheduled_tasks
              SET last_run_status = 'failed',
                  last_run_error = 'Run was interrupted by a server restart.',
                  updated_at = ${iso(now)},
                  run_count = run_count + CASE WHEN EXISTS (
                    SELECT 1 FROM scheduled_task_webhook_pending
                    WHERE task_id IS ${row.task_id} AND state = 'running'
                        AND delivery_id = scheduled_tasks.last_run_webhook_delivery_id
                  ) THEN 0 ELSE 1 END
              WHERE task_id IS ${row.task_id} AND last_run_status = 'running'
            `;
          }),
        { concurrency: 1, discard: true },
      );
      yield* notifyChanged;
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not reset interrupted schedule task runs", { cause }),
      ),
    );

    // Follow dispatched runs a previous process was still watching; close the ones it never sent.
    yield* Effect.gen(function* () {
      const open = yield* RunHistory.openRuns().pipe(withSql);
      const now = iso(yield* localNow);
      yield* Effect.forEach(
        open,
        (run) =>
          run.threadId === null || run.messageId === null
            ? recordHistory(
                RunHistory.finishRun(run.id, {
                  status: "failed",
                  endedAt: now,
                  error: "Run was interrupted by a server restart.",
                }),
              ).pipe(Effect.andThen(notifications.taskRunFinished(run.taskId)))
            : followRunOutcome(
                run.taskId,
                run.startedAt,
                run.threadId,
                run.messageId,
                run.id,
                run.runId,
              ).pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("Could not record scheduled run outcome", {
                    taskId: run.taskId,
                    cause,
                  }),
                ),
                Effect.forkIn(serviceScope),
              ),
        { discard: true },
      );
    }).pipe(
      actingFor(startsAutomations),
      Effect.catch((cause) =>
        Effect.logWarning("Could not resume automation run history", { cause }),
      ),
    );

    // Events that arrived while the server was down are gone: thread and task wakes check once,
    // and event tasks resume the fires they had queued.
    yield* Effect.gen(function* () {
      const now = iso(yield* localNow);
      // A spent wake, one that failed or that a restart interrupted above, stays spent.
      yield* sql`UPDATE scheduled_tasks SET next_run_at = ${now}
        WHERE enabled = 1 AND NOT (wake = 1 AND next_run_at IS NULL)
          AND json_extract(schedule_json, '$.wakeWhen.type') IN ('thread_finished', 'task_finished')`;
      yield* sql`UPDATE scheduled_tasks SET next_run_at = (
          SELECT MIN(due_at) FROM scheduled_task_event_subjects s
          WHERE s.task_id = scheduled_tasks.task_id AND s.due_at IS NOT NULL)
        WHERE enabled = 1 AND json_extract(schedule_json, '$.type') = 'event'`;
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not resume event-triggered schedule tasks", { cause }),
      ),
    );

    yield* scheduler.register("scheduled-tasks", runDueTasks().pipe(actingFor(startsAutomations)));

    const list: ScheduledTaskService["Service"]["list"] = () =>
      listRows().pipe(
        Effect.map((tasks) => ({
          tasks,
          timeZone: DateTime.zoneToString(DateTime.zoneMakeLocal()),
        })),
        Effect.mapError((cause) => taskError("Could not list schedule tasks.", { cause })),
      );

    const subscribeList: ScheduledTaskService["Service"]["subscribeList"] = () =>
      Stream.unwrap(
        Effect.gen(function* () {
          // Subscribe before reading to buffer concurrent changes.
          const subscription = yield* PubSub.subscribe(changesPubSub);
          return Stream.concat(
            Stream.fromEffect(list()),
            Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => list())),
          );
        }),
      );

    // Reads no prompt, schedule or run state, so a large task list stays cheap to resend.
    const listSummaries = () =>
      sql<{
        readonly task_id: string;
        readonly title: string;
        readonly thread_id: string | null;
        readonly enabled: number;
        readonly schedule_json: string;
        readonly next_run_at: string | null;
        readonly turn_count: number;
        readonly wake: number;
        readonly last_run_status: string;
        readonly last_run_error: string | null;
        readonly disabled_thread_ids_json: string | null;
        readonly message_text: string | null;
        readonly message_attachments: number | null;
      }>`
        SELECT task_id, title, thread_id, enabled, schedule_json, next_run_at, turn_count, wake,
          last_run_status, last_run_error, disabled_thread_ids_json,
          substr(json_extract(message_json, '$.text'), 1, 1000) AS message_text,
          json_array_length(message_json, '$.attachments') AS message_attachments
        FROM scheduled_tasks
        ORDER BY created_at DESC, task_id ASC
      `.pipe(
        NodeSqliteClient.readOnly,
        Effect.flatMap((rows) =>
          Effect.forEach(rows, (row) =>
            decodeScheduleJson(row.schedule_json).pipe(
              // A schedule this build cannot read still names its task.
              Effect.option,
              Effect.map((schedule) => {
                const disabledThreadIds = Option.getOrElse(
                  decodeDisabledThreadsJson(row.disabled_thread_ids_json ?? "[]"),
                  () => [],
                );
                return {
                  id: ScheduledTaskId.make(row.task_id),
                  title: row.title,
                  threadId: row.thread_id === null ? null : ThreadId.make(row.thread_id),
                  enabled: row.enabled === 1,
                  ...(Option.isSome(schedule) ? { schedule: schedule.value } : {}),
                  nextRunAt: row.next_run_at,
                  ...(Option.isSome(schedule) &&
                  schedule.value.type === "event" &&
                  schedule.value.everyTurns !== undefined
                    ? { turnCount: row.turn_count }
                    : {}),
                  ...(disabledThreadIds.length === 0 ? {} : { disabledThreadIds }),
                  ...(row.wake === 1 ? { wake: true } : {}),
                  ...(row.message_attachments === null
                    ? {}
                    : {
                        message: {
                          preview: scheduledMessagePreview({ text: row.message_text ?? "" }),
                          attachmentCount: row.message_attachments,
                        },
                      }),
                  // A failed wake set again is pending, so its old error no longer applies.
                  ...(row.wake === 1 && row.next_run_at === null && row.last_run_status === "failed"
                    ? { wakeError: row.last_run_error ?? "The wake could not fire." }
                    : {}),
                };
              }),
            ),
          ),
        ),
        Effect.map((tasks): ScheduledTaskSummaryListResult => ({ tasks })),
        Effect.mapError((cause) => taskError("Could not list schedule tasks.", { cause })),
      );

    const subscribeSummaries: ScheduledTaskService["Service"]["subscribeSummaries"] = () =>
      Stream.unwrap(
        Effect.gen(function* () {
          // Subscribe before reading to buffer concurrent changes.
          const subscription = yield* PubSub.subscribe(changesPubSub);
          return Stream.concat(
            Stream.fromEffect(listSummaries()),
            Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => listSummaries())),
          ).pipe(Stream.changesWith(sameSummaries));
        }),
      );

    const readDestinationThread = (threadId: ThreadId, taskId: ScheduledTaskId) =>
      threadManagement
        .getThreadShell(threadId)
        .pipe(
          Effect.mapError((cause) =>
            taskError("Could not read the destination thread.", { taskId, cause }),
          ),
        );

    const requireDestinationThread = Effect.fn("ScheduledTaskService.requireDestinationThread")(
      function* (threadId: ThreadId, projectId: ProjectId, taskId: ScheduledTaskId) {
        const thread = yield* readDestinationThread(threadId, taskId);
        if (thread === null || thread.deletedAt !== null) {
          return yield* taskError("That thread no longer exists.", { taskId });
        }
        if (thread.archivedAt !== null) {
          return yield* taskError(
            "That thread is archived. Unarchive it or pick another destination.",
            { taskId },
          );
        }
        if (thread.projectId !== projectId) {
          return yield* taskError("That thread belongs to a different project.", { taskId });
        }
      },
    );

    /** A task belongs with its thread, else with the agent that writes it, else as the user asks. */
    const newTaskHome = Effect.fn("ScheduledTaskService.newTaskHome")(function* (
      threadId: ThreadId | null,
      asked: ProfileId | undefined,
    ) {
      if (threadId !== null) return yield* threadHome(sql, threadId);
      const caller = yield* agentHome(sql);
      return caller === undefined ? yield* askedHome(sql, asked) : caller.homeProfileId;
    });

    const requireFeedOf = Effect.fn("ScheduledTaskService.requireFeedOf")(function* (
      threadId: ThreadId,
      channelId: string | undefined,
      taskId: ScheduledTaskId,
    ) {
      const reads = yield* threadHome(sql, threadId).pipe(
        Effect.flatMap(
          (home) => sql`SELECT 1 WHERE ${belongsTo(sql, sql`${channelId ?? ""}`, home)}`,
        ),
        Effect.mapError((cause) =>
          taskError("Could not read whom the feed belongs to.", { taskId, cause }),
        ),
      );
      if (reads.length === 0)
        return yield* taskError("This feed does not belong to the thread's profile.", { taskId });
    });

    const upsert: ScheduledTaskService["Service"]["upsert"] = Effect.fn(
      "ScheduledTaskService.upsert",
    )(function* (raw, options) {
      // A webhook task the policy blocks can still be edited while it is off.
      if (raw.enabled && raw.schedule.type === "webhook" && webhookPolicyBlock !== undefined) {
        return yield* taskError(webhookPolicyBlock, raw.id === undefined ? {} : { taskId: raw.id });
      }
      const now = yield* localNow;
      const uuid =
        raw.commandId === undefined
          ? yield* random
              .uuidV4()
              .pipe(
                Effect.mapError((cause) =>
                  taskError("Could not generate schedule task id.", { cause }),
                ),
              )
          : null;
      const id =
        raw.id ??
        ScheduledTaskId.make(
          raw.commandId ? `scheduled-task:${raw.commandId}` : `scheduled-task:${uuid}`,
        );
      // Look up by the *resolved* id so idempotent creates (commandId replays)
      // keep their run history, and so real load failures propagate instead
      // of silently resetting an existing row.
      const existingTask = yield* findTask(id);
      const script = scriptAutomationOf(raw.agent === undefined ? existingTask : raw);
      if (
        (script !== null || scriptAutomationOf(existingTask) !== null) &&
        options?.mayRunScripts !== true
      ) {
        return yield* taskError(SCRIPTS_NEED_TERMINAL, { taskId: id });
      }
      const input =
        script === null ? raw : { ...raw, ...scriptAutomationPlaceholders(script), grant: null };
      if (
        script !== null &&
        (input.schedule.type === "event" ||
          input.schedule.type === "webhook" ||
          (input.schedule.type === "interval" &&
            (input.schedule.wakeWhen !== undefined || input.schedule.idleCheckin === true)))
      ) {
        return yield* taskError("A script automation runs at set times only.", { taskId: id });
      }
      const listens = input.schedule.type === "event" && input.schedule.listen !== undefined;
      if (input.createdBy === "agent" && (listens || isFeedListener(existingTask))) {
        return yield* taskError(LISTENERS_ARE_THE_OWNERS, { taskId: id });
      }
      const message = input.message;
      // A scheduled message is a wake the user set: it sends once, in its thread.
      const asWake = options?.wake === true || message !== undefined;
      if (
        existingTask !== null &&
        ((existingTask.wake === true) !== asWake ||
          (existingTask.message === undefined) !== (message === undefined) ||
          (existingTask.message !== undefined && input.id !== undefined))
      ) {
        return yield* taskError(
          existingTask.message !== undefined
            ? "This is a scheduled message. Send it now, or edit it in the composer."
            : existingTask.wake === true
              ? "This is an agent's wake, which fires once in its thread. Cancel it instead of editing it."
              : "A task with this id already exists.",
          { taskId: id },
        );
      }
      if (existingTask !== null && existingTask.message !== undefined) {
        return { task: existingTask };
      }
      if (message !== undefined) {
        if (
          (input.createdBy !== undefined && input.createdBy !== "user") ||
          input.creationSource === "mcp"
        ) {
          return yield* taskError("Only the user can schedule a message.", { taskId: id });
        }
        if (options?.wake === true || input.schedule.type !== "once") {
          return yield* taskError("A message is scheduled for one time.", { taskId: id });
        }
        if (message.text.trim() === "" && message.attachments.length === 0) {
          return yield* taskError("A scheduled message needs text or a file.", { taskId: id });
        }
        if (message.text.length > PROVIDER_SEND_TURN_MAX_INPUT_CHARS) {
          return yield* taskError("This message is too long to send.", { taskId: id });
        }
        if (
          message.context !== undefined &&
          hasUnattachedComposerFileReference({
            text: message.text,
            records: message.context.records,
            attachments: message.attachments,
          })
        ) {
          return yield* taskError(
            "Attach the referenced file or image before scheduling this message.",
            {
              taskId: id,
            },
          );
        }
      }
      // A review reads threads and starts none, so it is never bound to one.
      const agent = input.agent ?? existingTask?.agent;
      const review = agent?.type === "review" ? agent : null;
      if (review !== null && Option.isSome(monitor))
        yield* newTaskHome(null, input.homeProfileId).pipe(
          Effect.mapError((cause) =>
            taskError("Could not read the task's profile.", { taskId: id, cause }),
          ),
          Effect.flatMap((home) =>
            monitor.value.validateModel(input.modelSelection, home, review.kind).pipe(
              // The operation is the user-facing reason; the error's message wraps it for logs.
              Effect.mapError((cause) =>
                taskError(
                  `${cause.operation.charAt(0).toUpperCase()}${cause.operation.slice(1)}.`,
                  { taskId: id, cause },
                ),
              ),
            ),
          ),
        );
      const threadMode = review !== null ? "new_thread" : resolveThreadMode(input, existingTask);
      const detachFromThread = input.detachFromThread === true && input.threadId == null;
      const keptThreadId = detachFromThread
        ? null
        : (input.threadId ?? existingTask?.threadId ?? null);
      if (threadMode === "triggering_thread" && input.schedule.type !== "event") {
        return yield* taskError("Only an event trigger can run in the thread that triggered it.", {
          taskId: id,
        });
      }
      if (input.schedule.type === "event" && input.schedule.event === "channel_post") {
        if (threadMode === "triggering_thread") {
          return yield* taskError(
            "A channel post has no thread of its own, so choose another destination.",
            { taskId: id },
          );
        }
        if (input.schedule.channelId === undefined) {
          return yield* taskError("Choose the channel whose posts run this automation.", {
            taskId: id,
          });
        }
      } else if (input.schedule.type === "event" && input.schedule.channelId !== undefined) {
        return yield* taskError("Only a channel post trigger watches a channel.", { taskId: id });
      }
      let threadId =
        threadMode === "new_thread" || threadMode === "triggering_thread" ? null : keptThreadId;
      if (
        threadId !== null &&
        threadId === existingTask?.threadId &&
        existingTask.projectId !== input.projectId
      ) {
        const destination = yield* readDestinationThread(threadId, id);
        if (destination?.projectId !== input.projectId || destination.deletedAt !== null) {
          threadId = null;
        }
      }
      if (
        input.schedule.type === "interval" &&
        input.schedule.idleCheckin &&
        (input.schedule.everyMs !== 1_800_000 || threadId === null || threadMode !== "continue")
      ) {
        return yield* taskError(
          "Idle check-ins require an existing main thread, continue mode, and a 30-minute interval.",
          { taskId: id },
        );
      }
      // An unchanged destination is not rechecked, so a task on an archived thread stays editable.
      if (threadId !== null && threadId !== existingTask?.threadId) {
        yield* requireDestinationThread(threadId, input.projectId, id);
      }
      // Refused on save rather than at run time; a disabled task can still be saved, so one
      // stored above the ceiling can be turned off before its mode is lowered. A task bound to a
      // thread runs in that thread's mode, which the orchestrator checks instead. Checked before
      // the save consumes a webhook secret.
      const modeDenial =
        input.enabled && threadId === null
          ? managedRuntimeModeDenial(managedPolicy.summary, input.runtimeMode)
          : undefined;
      if (modeDenial !== undefined) return yield* taskError(modeDenial, { taskId: id });
      const grant = input.grant === undefined ? existingTask?.grant : (input.grant ?? undefined);
      if (grant?.subagents !== undefined && Option.isSome(providerInstances)) {
        const instance = yield* providerInstances.value.getInstance(
          input.modelSelection.instanceId,
        );
        if (!NATIVE_SUBAGENT_SWITCH_DRIVERS.has(instance?.driverKind ?? "")) {
          return yield* taskError(
            "Subagent limits work with Claude and Codex models only: other providers can't turn off their own subagents.",
            { taskId: id },
          );
        }
      }
      let workspaceStrategy = input.workspaceStrategy;
      if (workspaceStrategy.type === "worktree") {
        const previous = existingTask?.workspaceStrategy;
        if (
          (existingTask?.projectId === input.projectId ||
            (threadId !== null && threadId === existingTask?.threadId)) &&
          previous?.type === "worktree" &&
          previous.baseRef === workspaceStrategy.baseRef &&
          previous.branch === workspaceStrategy.branch &&
          (previous.startFromOrigin ?? false) === (workspaceStrategy.startFromOrigin ?? false)
        ) {
          workspaceStrategy = previous;
        } else if (
          (yield* managedFolders.isScratchProject(input.projectId)) ||
          (yield* threadLaunch.isNonGitProject(input.projectId))
        ) {
          workspaceStrategy = { type: "root" };
        } else {
          const worktreeProvider = yield* readWorktreeProvider(serverSettings);
          if (worktreeProvider !== "weave") {
            return yield* taskError(scheduledWorktreeRefusal(worktreeProvider), { taskId: id });
          }
        }
      }
      // Keep the existing next_run_at when the schedule itself is untouched:
      // editing a title or prompt must not postpone (or resurrect) a due
      // run — only schedule/enabled changes restart the clock.
      let schedule: ScheduledTask["schedule"] =
        input.schedule.type === "webhook"
          ? {
              type: "webhook",
              signature:
                input.schedule.signature == null
                  ? null
                  : {
                      header: input.schedule.signature.header.toLowerCase(),
                      encoding: input.schedule.signature.encoding,
                      prefix: input.schedule.signature.prefix,
                    },
              ...(input.schedule.dedupe === undefined
                ? existingTask?.schedule.type === "webhook" &&
                  existingTask.schedule.dedupe !== undefined
                  ? { dedupe: existingTask.schedule.dedupe }
                  : {}
                : { dedupe: input.schedule.dedupe }),
              ...webhookFilters(
                // Omitted keeps the stored filters, so a client that predates
                // them can re-save a task without clearing them.
                input.schedule.filters ??
                  (existingTask?.schedule.type === "webhook"
                    ? existingTask.schedule.filters
                    : undefined),
              ),
            }
          : input.schedule.type === "once"
            ? { type: "once", runAt: iso(DateTime.makeUnsafe(input.schedule.runAt)) }
            : input.schedule.type === "event"
              ? eventScheduleWithTurns(input.schedule, existingTask?.schedule)
              : input.schedule;
      if (schedule.type === "event" && schedule.everyTurns !== undefined) {
        if (schedule.event !== "run_ended") {
          return yield* taskError("Only a turn-ended trigger can count turns.", { taskId: id });
        }
      }
      if (schedule.type === "event" && schedule.contextPercent !== undefined) {
        if (schedule.event !== "run_ended") {
          return yield* taskError("Only a turn-ended trigger can watch context usage.", {
            taskId: id,
          });
        }
        if (schedule.everyTurns !== undefined) {
          return yield* taskError("A context usage trigger cannot also count turns.", {
            taskId: id,
          });
        }
      }
      if (
        schedule.type === "event" &&
        schedule.unlessToolUsed !== undefined &&
        schedule.event !== "run_ended"
      ) {
        return yield* taskError("Only a turn-ended trigger can skip runs after a tool call.", {
          taskId: id,
        });
      }
      if (
        schedule.type === "event" &&
        schedule.wakeOnRepeats === true &&
        schedule.event !== "channel_post"
      ) {
        return yield* taskError("Only a channel post trigger can run on repeated posts.", {
          taskId: id,
        });
      }
      if (schedule.type === "event" && schedule.listen !== undefined) {
        const { channelId, listen } = schedule;
        if (schedule.event !== "channel_post" || channelId === undefined) {
          return yield* taskError("Only a channel post trigger can listen to a feed.", {
            taskId: id,
          });
        }
        if (threadMode !== "continue" || threadId === null) {
          return yield* taskError("Choose the thread that listens to this feed.", { taskId: id });
        }
        if (input.enabled) yield* requireFeedOf(threadId, channelId, id);
        const others = yield* Effect.gen(function* () {
          const home = yield* threadHome(sql, threadId);
          return yield* sql`SELECT 1 FROM scheduled_tasks
            WHERE task_id <> ${id} AND json_extract(schedule_json, '$.listen') IS NOT NULL
              AND json_extract(schedule_json, '$.channelId') = ${channelId}
              AND home_profile_id IS ${home ?? null}`;
        }).pipe(
          Effect.mapError((cause) =>
            taskError("Could not read the feed's listener.", { taskId: id, cause }),
          ),
        );
        if (others.length > 0) {
          return yield* taskError("Another thread already listens to this feed.", { taskId: id });
        }
        if (listen === "addressed") {
          const { feedName } = yield* serverSettings
            .settingsOfThread(threadId)
            .pipe(
              Effect.mapError((cause) =>
                taskError("Could not read your name in feeds.", { taskId: id, cause }),
              ),
            );
          if (feedName === "") {
            return yield* taskError("Set your name in feeds first.", { taskId: id });
          }
        }
      }
      if (schedule.type === "interval" && schedule.wakeWhen !== undefined) {
        if (
          threadId === null ||
          threadMode !== "continue" ||
          schedule.idleCheckin ||
          schedule.checkin
        ) {
          return yield* taskError(
            "Wake conditions require a bound thread in continue mode and cannot be check-ins.",
            { taskId: id },
          );
        }
        if (
          schedule.wakeWhen.type === "thread_finished" &&
          schedule.wakeWhen.threadId === threadId
        ) {
          return yield* taskError(
            "A wake condition cannot wait for its own thread to finish, because that happens when this turn ends. Wait on another thread, or set a time instead.",
            { taskId: id },
          );
        }
        const pinned = yield* pinGitWake(schedule.wakeWhen).pipe(
          Effect.provideContext(gitContext),
          Effect.mapError((cause) =>
            taskError("Could not resolve wake condition.", { taskId: id, cause }),
          ),
        );
        schedule = { ...schedule, wakeWhen: pinned };
      }
      const webhook =
        input.schedule.type === "webhook"
          ? yield* Effect.gen(function* () {
              const existing = existingTask === null ? null : yield* findWebhookCredentials(id);
              const token = existing?.token ?? (yield* newWebhookToken);
              const signature = input.schedule.type === "webhook" ? input.schedule.signature : null;
              // A secretRef is a value the user entered for an agent; this
              // save consumes it, so it cannot be used again. A replay of a
              // save that already used it keeps the secret that save stored.
              const replay = input.commandId !== undefined && existing?.secret != null;
              const fromRef =
                signature?.secretRef === undefined
                  ? undefined
                  : yield* secretRequests
                      .consume({ ref: signature.secretRef, projectId: input.projectId })
                      .pipe(
                        Effect.catch((error) =>
                          replay
                            ? Effect.void
                            : Effect.fail(taskError(error.message, { taskId: id })),
                        ),
                      );
              // A ref, when given, is the only source: a plain secret sent
              // alongside it must not replace what a replayed save stored.
              const provided = signature?.secretRef === undefined ? signature?.secret : fromRef;
              const secret = signature == null ? null : (provided ?? existing?.secret ?? null);
              const secretChanged =
                signature == null || provided !== undefined || existing === null;
              if (signature != null && secret === null) {
                return yield* taskError("A webhook signature check needs a signing secret.", {
                  taskId: id,
                });
              }
              return { token, secret, secretChanged };
            })
          : { token: null, secret: null, secretChanged: true };
      const scheduleUnchanged =
        existingTask !== null &&
        existingTask.enabled === input.enabled &&
        isSameSchedule(existingTask.schedule, schedule);
      if (!scheduleUnchanged)
        yield* requireFutureOnce({ enabled: input.enabled, schedule }, now, id);
      const task: ScheduledTask = {
        id,
        title: message === undefined ? input.title : SCHEDULED_MESSAGE_TITLE,
        prompt:
          message !== undefined
            ? scheduledMessagePreview(message) || SCHEDULED_MESSAGE_TITLE
            : schedule.type === "interval" && schedule.idleCheckin
              ? idleCheckinPrompt(id)
              : input.prompt,
        // A new context review starts paused, so its first run is a choice.
        enabled: review?.kind === "context-review" && existingTask === null ? false : input.enabled,
        schedule,
        projectId: input.projectId,
        threadId,
        threadMode,
        workspaceStrategy,
        modelSelection: input.modelSelection,
        ...(script !== null ? { agent: script } : review === null ? {} : { agent: review }),
        runtimeMode: input.runtimeMode,
        interactionMode: input.interactionMode,
        // The prompt runs as the words of whoever wrote it last.
        createdBy:
          existingTask !== null && input.prompt === existingTask.prompt
            ? existingTask.createdBy
            : (input.createdBy ?? "user"),
        creationSource: input.creationSource ?? "web",
        createdAt: existingTask?.createdAt ?? iso(now),
        updatedAt: iso(now),
        nextRunAt: scheduleUnchanged
          ? existingTask.nextRunAt
          : // A wake on a condition already met would fire on the next pass, so it gets a
            // timed wake's one-minute lead.
            asWake && input.enabled && isEventDrivenWake(schedule)
            ? iso(DateTime.addDuration(now, Duration.millis(MIN_WAKE_DELAY_MS)))
            : firstRunAt({ enabled: input.enabled, schedule }, now),
        lastRunAt: existingTask?.lastRunAt ?? null,
        lastRunStatus: existingTask?.lastRunStatus ?? "never",
        // For a listener it can say why it was off, which ends when it is on.
        lastRunError:
          input.enabled && existingTask?.enabled === false && isFeedListener(existingTask)
            ? null
            : (existingTask?.lastRunError ?? null),
        runCount: existingTask?.runCount ?? 0,
        ...(grant === undefined ? {} : { grant }),
        ...(asWake ? { wake: true } : {}),
        ...(message === undefined ? {} : { message }),
      };
      if (task.wake === true && !isSingleRunWake(task)) {
        return yield* taskError(
          "A wake runs once, at a time or on one condition, in the thread that set it.",
          { taskId: id },
        );
      }
      if (
        task.message !== undefined &&
        task.threadId !== null &&
        task.message.attachments.length > 0
      ) {
        const { threadId } = task;
        const foreign = task.message.attachments.some(
          ({ id: attachmentId }) =>
            parseThreadSegmentFromAttachmentId(attachmentId) !== null &&
            !attachmentBelongsToThread(attachmentId, threadId),
        );
        if (foreign) {
          return yield* taskError("A scheduled message's files must belong to its thread.", {
            taskId: id,
          });
        }
      }
      // A replayed set_wake can move a wake's time, so the floor holds for any new schedule.
      if (task.wake === true && !scheduleUnchanged && task.schedule.type === "once") {
        const leadMs = Date.parse(task.schedule.runAt) - DateTime.toEpochMillis(yield* localNow);
        // The floor keeps an agent from waking itself in a loop. A person's message only has to be
        // ahead: "in 1 minute" is already a little less when it arrives here.
        if (leadMs < (task.message === undefined ? MIN_WAKE_DELAY_MS : 0)) {
          return yield* taskError(
            task.message === undefined
              ? "A wake must be at least a minute away. For anything sooner, do it now."
              : "That time has passed. Pick a later one, or send the message now.",
            { taskId: id },
          );
        }
      }
      const save = saveTask(
        task,
        input.requireExisting === true,
        scheduleUnchanged ? existingTask.schedule : null,
        webhook,
        detachFromThread,
        yield* callerIsOutside(threadManagement.getThreadShell).pipe(
          Effect.mapError((cause) =>
            taskError("Could not read who saves the task.", { taskId: id, cause }),
          ),
        ),
        yield* newTaskHome(task.threadId, input.homeProfileId).pipe(
          Effect.mapError((cause) =>
            taskError("Could not read the task's profile.", { taskId: id, cause }),
          ),
        ),
      );
      // A new wake, or a replay that re-arms a spent one, takes a place under the cap.
      if (
        task.wake === true &&
        task.message === undefined &&
        task.nextRunAt !== null &&
        (existingTask === null || existingTask.nextRunAt === null)
      ) {
        // Counted and saved in one transaction, so two wakes set at once cannot both take the
        // last place.
        yield* Effect.gen(function* () {
          const [pending] = yield* sql<{ count: number }>`
            SELECT COUNT(*) AS count FROM scheduled_tasks
            WHERE wake = 1 AND message_json IS NULL AND thread_id = ${task.threadId}
              AND task_id != ${id}
              AND (next_run_at IS NOT NULL OR last_run_status = 'running')
          `;
          if ((pending?.count ?? 0) >= MAX_PENDING_WAKES_PER_THREAD) {
            return yield* taskError(
              `This thread already has ${MAX_PENDING_WAKES_PER_THREAD} pending wakes. Cancel one with cancel_wake first.`,
              { taskId: id },
            );
          }
          yield* save;
        }).pipe(
          sql.withTransaction,
          Effect.mapError((cause) =>
            isScheduledTaskError(cause)
              ? cause
              : taskError("Could not save the wake.", { taskId: id, cause }),
          ),
        );
      } else yield* save;
      // Events queued under the old trigger or filters are not this trigger's.
      if (!scheduleUnchanged && existingTask?.schedule.type === "event") {
        yield* EventTriggers.clearPendingEvents(id).pipe(
          withSql,
          Effect.mapError((cause) =>
            taskError("Could not clear queued events.", { taskId: id, cause }),
          ),
        );
      }
      if (!scheduleUnchanged || existingTask?.threadId !== threadId) {
        yield* resetListeners(existingTask, { schedule });
      }
      yield* notifyChanged;
      return { task: (yield* findTask(id)) ?? task };
    });

    const setThreadEnabled: ScheduledTaskService["Service"]["setThreadEnabled"] = Effect.fn(
      "ScheduledTaskService.setThreadEnabled",
    )(function* (input) {
      yield* loadTask(input.id);
      const now = iso(yield* localNow);
      // Read and write in one transaction so two toggles cannot drop each other's thread.
      const outcome = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const [row] = yield* sql<{ disabled_thread_ids_json: string }>`
              SELECT disabled_thread_ids_json FROM scheduled_tasks WHERE task_id = ${input.id}`;
            if (row === undefined) return "missing" as const;
            const current = Option.getOrElse(
              decodeDisabledThreadsJson(row.disabled_thread_ids_json),
              (): ReadonlyArray<ThreadId> => [],
            );
            if (current.includes(input.threadId) !== input.enabled) return "unchanged" as const;
            let next = input.enabled
              ? current.filter((threadId) => threadId !== input.threadId)
              : [...current, input.threadId];
            if (next.length > MAX_DISABLED_THREADS) {
              // Deleted threads no longer need switching off, so they do not count toward the cap.
              const live = yield* sql<{ thread_id: string }>`
                SELECT thread_id FROM orchestration_v2_projection_threads
                WHERE deleted_at IS NULL AND thread_id IN ${sql.in(next)}`;
              const kept = new Set<string>([input.threadId, ...live.map((t) => t.thread_id)]);
              next = next.filter((threadId) => kept.has(threadId));
              if (next.length > MAX_DISABLED_THREADS) return "full" as const;
            }
            if (!input.enabled) {
              yield* EventTriggers.clearPendingThreadEvents(input.id, input.threadId);
            }
            yield* sql`UPDATE scheduled_tasks
              SET disabled_thread_ids_json = ${encodeDisabledThreadsJson(next)}, updated_at = ${now}
              WHERE task_id = ${input.id}`;
            return "updated" as const;
          }),
        )
        .pipe(
          withSql,
          Effect.mapError((cause) =>
            taskError("Could not update schedule task.", { taskId: input.id, cause }),
          ),
        );
      if (outcome === "missing") {
        return yield* taskError("Schedule task not found.", { taskId: input.id });
      }
      if (outcome === "full") {
        return yield* taskError(
          `An automation can be off for at most ${MAX_DISABLED_THREADS} threads.`,
          { taskId: input.id },
        );
      }
      if (outcome === "updated") yield* notifyChanged;
      return { task: yield* loadTask(input.id) };
    });

    const setEnabled: ScheduledTaskService["Service"]["setEnabled"] = Effect.fn(
      "ScheduledTaskService.setEnabled",
    )(function* (input, options) {
      const existing = yield* loadTask(input.id);
      if (
        input.enabled &&
        scriptAutomationOf(existing) !== null &&
        options?.mayRunScripts !== true
      ) {
        return yield* taskError(SCRIPTS_NEED_TERMINAL, { taskId: input.id });
      }
      if (existing.enabled === input.enabled) return { task: existing };
      if (existing.wake === true) {
        return yield* taskError("A wake cannot be paused. Cancel it instead.", {
          taskId: input.id,
        });
      }
      if (
        input.enabled &&
        existing.schedule.type === "webhook" &&
        webhookPolicyBlock !== undefined
      ) {
        return yield* taskError(webhookPolicyBlock, { taskId: input.id });
      }
      const listens = existing.schedule.type === "event" && existing.schedule.listen !== undefined;
      if (input.enabled && listens && existing.threadId !== null)
        yield* requireFeedOf(existing.threadId, existing.schedule.channelId, input.id);
      const modeDenial =
        input.enabled && existing.threadId === null
          ? managedRuntimeModeDenial(managedPolicy.summary, existing.runtimeMode)
          : undefined;
      if (modeDenial !== undefined) {
        return yield* taskError(modeDenial, { taskId: input.id });
      }
      const now = yield* localNow;
      yield* requireFutureOnce(
        { enabled: input.enabled, schedule: existing.schedule },
        now,
        input.id,
      );
      const next = firstRunAt({ enabled: input.enabled, schedule: existing.schedule }, now);
      if (!input.enabled && existing.schedule.type === "event") {
        yield* EventTriggers.clearPendingEvents(input.id).pipe(
          withSql,
          Effect.mapError((cause) =>
            taskError("Could not clear queued events.", { taskId: input.id, cause }),
          ),
        );
      }
      // RETURNING so a task deleted between the load and this UPDATE is a
      // visible not-found error, not a false success.
      const updated = yield* sql<{ task_id: string }>`
          UPDATE scheduled_tasks
          SET enabled = ${input.enabled ? 1 : 0},
              -- It said why the feed's listener was off.
              last_run_error = CASE WHEN ${input.enabled && listens ? 1 : 0} THEN NULL
                ELSE last_run_error END,
              next_run_at = ${next},
              updated_at = ${iso(now)}
          WHERE task_id = ${input.id}
          RETURNING task_id
        `.pipe(
        Effect.mapError((cause) =>
          taskError("Could not update schedule task.", { taskId: input.id, cause }),
        ),
      );
      if (updated.length === 0) {
        return yield* taskError("Schedule task not found.", { taskId: input.id });
      }
      yield* notifyChanged;
      return {
        task: { ...existing, enabled: input.enabled, nextRunAt: next, updatedAt: iso(now) },
      };
    });

    const forgetWebhookTask = (id: ScheduledTaskId) =>
      Effect.all(
        [
          Ref.update(webhookRateWindows, (windows) => {
            const next = new Map(windows);
            next.delete(id);
            return next;
          }),
          Ref.update(webhookRejectedRateWindows, (windows) => {
            const next = new Map(windows);
            next.delete(id);
            return next;
          }),
          Ref.update(webhookDedupeLogWindows, (windows) => {
            const next = new Map(windows);
            next.delete(id);
            return next;
          }),
          Ref.update(webhookFilteredLogWindows, (windows) => {
            const next = new Map(windows);
            next.delete(id);
            return next;
          }),
          Ref.update(webhookPermits, (permits) => {
            const next = new Map(permits);
            next.delete(id);
            return next;
          }),
        ],
        { discard: true },
      );

    /** A listener that was added, changed or removed starts its feed's message count over. */
    const resetListeners = Effect.fnUntraced(function* (
      before: Pick<ScheduledTask, "schedule"> | null,
      after: Pick<ScheduledTask, "schedule"> | null,
    ) {
      const listensTo = (task: Pick<ScheduledTask, "schedule"> | null) =>
        task?.schedule.type === "event" && task.schedule.listen !== undefined
          ? task.schedule.channelId
          : undefined;
      for (const channelId of new Set([listensTo(before), listensTo(after)])) {
        if (channelId !== undefined)
          yield* notifications.resetListeners(channelId).pipe(Effect.ignore);
      }
    });

    const deleteTask: ScheduledTaskService["Service"]["delete"] = Effect.fn(
      "ScheduledTaskService.delete",
    )(function* (input, options) {
      const removed = yield* findTask(input.id);
      if (options?.byAgent === true && scriptAutomationOf(removed) !== null) {
        return yield* taskError(SCRIPTS_NEED_TERMINAL, { taskId: input.id });
      }
      if (options?.byAgent === true && isFeedListener(removed)) {
        return yield* taskError(LISTENERS_ARE_THE_OWNERS, { taskId: input.id });
      }
      // Read and delete together, so a message that starts sending is not also handed back.
      const deleted = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const [row] = yield* sql<{
              readonly thread_id: ThreadId | null;
              readonly message_json: string | null;
              readonly last_run_status: string;
            }>`SELECT thread_id, message_json, last_run_status FROM scheduled_tasks WHERE task_id = ${input.id}`;
            if (row?.message_json != null && row.last_run_status === "running") {
              return yield* taskError("This message is sending now.", { taskId: input.id });
            }
            yield* deleteRow(input.id);
            return { threadId: row?.thread_id ?? null, messageJson: row?.message_json ?? null };
          }),
        )
        .pipe(
          Effect.mapError((cause) =>
            isScheduledTaskError(cause)
              ? cause
              : taskError("Could not delete schedule task.", { taskId: input.id, cause }),
          ),
        );
      yield* forgetWebhookTask(input.id);
      yield* resetListeners(removed, null);
      yield* notifyChanged;
      const message =
        deleted.messageJson === null
          ? undefined
          : yield* decodeMessageJson(deleted.messageJson).pipe(Effect.option);
      if (message !== undefined && Option.isSome(message)) {
        yield* releaseMessageAttachments(deleted.threadId, message.value);
      }
      return {
        id: input.id,
        ...(message === undefined || Option.isNone(message) ? {} : { message: message.value }),
      };
    });

    const keepsProject: ScheduledTaskService["Service"]["keepsProject"] = Effect.fn(
      "ScheduledTaskService.keepsProject",
    )(
      function* (projectId) {
        const caller = yield* agentHome(sql);
        const rows = yield* sql<
          Pick<ScheduledTaskRow, "home_profile_id"> & { readonly listens: number }
        >`SELECT s.home_profile_id, json_extract(s.schedule_json, '$.listen') IS NOT NULL AS listens
          FROM scheduled_tasks s
          LEFT JOIN orchestration_v2_projection_threads t ON t.thread_id = s.thread_id
          WHERE ${projectId} IN (s.project_id, t.project_id)`;
        if (rows.some((row) => !reaches(caller, row))) return "used-elsewhere";
        return rows.some(({ listens }) => listens === 1) ? "listens" : null;
      },
      Effect.mapError((cause) => taskError("Could not read the project's automations.", { cause })),
    );

    const deleteForThread = Effect.fn("ScheduledTaskService.deleteForThread")(function* (
      threadId: ThreadId,
    ) {
      // Check the current binding in the transaction: an automation may have
      // been unbound or moved since thread deletion queued this cleanup.
      const removed = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`
            DELETE FROM scheduled_task_webhook_deliveries
            WHERE task_id IN (SELECT task_id FROM scheduled_tasks WHERE thread_id = ${threadId})
          `;
            return yield* sql<{
              readonly task_id: ScheduledTaskId;
              readonly message_json: string | null;
            }>`
            DELETE FROM scheduled_tasks WHERE thread_id = ${threadId} RETURNING task_id, message_json
          `;
          }),
        )
        .pipe(
          Effect.mapError((cause) =>
            taskError("Could not delete thread's schedule tasks.", { cause }),
          ),
        );
      yield* Effect.forEach(
        removed,
        ({ task_id, message_json }) =>
          forgetWebhookTask(task_id).pipe(
            Effect.andThen(
              message_json === null
                ? Effect.void
                : decodeMessageJson(message_json).pipe(
                    Effect.option,
                    Effect.flatMap((decoded) =>
                      Option.isSome(decoded)
                        ? releaseMessageAttachments(threadId, decoded.value)
                        : Effect.void,
                    ),
                  ),
            ),
          ),
        { discard: true },
      );
      if (removed.length > 0) yield* notifyChanged;
    });

    const runNow: ScheduledTaskService["Service"]["runNow"] = Effect.fn(
      "ScheduledTaskService.runNow",
    )(function* (input, options) {
      const task = yield* loadTask(input.id);
      if (scriptAutomationOf(task) !== null && options?.mayRunScripts !== true)
        return yield* taskError(SCRIPTS_NEED_TERMINAL, { taskId: input.id });
      // A wake fires once, on its own time or condition; nothing runs it early. A user's
      // scheduled message can be sent now.
      if (task.wake === true && (task.message === undefined || options?.byAgent === true))
        return yield* taskError(wakeIsNotATask(task.id), { taskId: input.id });
      if (options?.byAgent === true && isFeedListener(task))
        return yield* taskError(LISTENERS_ARE_THE_OWNERS, { taskId: input.id });
      if (task.schedule.type === "webhook") {
        return yield* taskError("Webhook tasks run when their URL receives a request.", {
          taskId: input.id,
        });
      }
      return yield* runTask(task, options?.byAgent === true ? "agent" : "manual").pipe(
        Effect.mapError((cause) =>
          isScheduledTaskError(cause)
            ? cause
            : taskError("Could not run schedule task.", { taskId: input.id, cause }),
        ),
      );
    });

    const rotateWebhookToken: ScheduledTaskService["Service"]["rotateWebhookToken"] = Effect.fn(
      "ScheduledTaskService.rotateWebhookToken",
    )(function* (input) {
      const task = yield* loadTask(input.id);
      if (task.schedule.type !== "webhook") {
        return yield* taskError("Only webhook tasks have a URL token.", { taskId: input.id });
      }
      const token = yield* newWebhookToken;
      const now = yield* localNow;
      // Matching created_at keeps a rotation from landing on a task deleted
      // and recreated under the same id since it was loaded.
      const updated = yield* sql<{ task_id: string }>`
          UPDATE scheduled_tasks
          SET webhook_token = ${token}, updated_at = ${iso(now)}
          WHERE task_id = ${input.id} AND created_at = ${task.createdAt}
          RETURNING task_id
        `.pipe(
        Effect.mapError((cause) =>
          taskError("Could not rotate webhook token.", { taskId: input.id, cause }),
        ),
      );
      if (updated.length === 0) {
        return yield* taskError("Schedule task was deleted or replaced.", { taskId: input.id });
      }
      yield* notifyChanged;
      return { task: yield* loadTask(input.id) };
    });

    const deliveryHeaders = (row: WebhookDeliveryRow): Readonly<Record<string, string>> =>
      Option.getOrElse(decodeHeadersJson(row.headers_json), () => ({}));
    const decodeDeliverySummary = (row: WebhookDeliveryRow) => ({
      id: ScheduledTaskWebhookDeliveryId.make(row.delivery_id),
      taskId: ScheduledTaskId.make(row.task_id),
      receivedAt: row.received_at,
      method: row.method,
      contentType: deliveryHeaders(row)["content-type"] ?? null,
      bodyBytes: row.body_bytes,
      outcome: row.outcome as ScheduledTaskWebhookDeliveryOutcome,
      signatureVerified: row.signature_verified === 1,
      pendingWindow: row.outcome === "accepted" && row.pending_window === 1,
      missingFields: Option.getOrElse(decodeMissingFieldsJson(row.missing_fields_json), () => []),
      error: row.error,
    });

    const listRuns: ScheduledTaskService["Service"]["listRuns"] = (input) =>
      RunHistory.listRuns(input.id, input.before).pipe(
        withSql,
        Effect.mapError((cause) =>
          taskError("Could not list automation runs.", {
            ...(input.id === undefined ? {} : { taskId: input.id }),
            cause,
          }),
        ),
      );

    const listWebhookDeliveries: ScheduledTaskService["Service"]["listWebhookDeliveries"] = (
      input,
    ) =>
      sql<WebhookDeliveryRow>`
        SELECT d.*, EXISTS (SELECT 1 FROM scheduled_task_webhook_pending p
          WHERE p.delivery_id = d.delivery_id AND p.state IN ('pending', 'dispatching')) AS pending_window
        FROM scheduled_task_webhook_deliveries d WHERE task_id = ${input.id}
        ORDER BY received_at DESC, rowid DESC
      `.pipe(
        NodeSqliteClient.readOnly,
        Effect.map((rows) => ({
          deliveries: rows
            .filter(
              (row) => input.acceptAnyOutcome === true || LEGACY_DELIVERY_OUTCOMES.has(row.outcome),
            )
            .map(decodeDeliverySummary),
        })),
        Effect.mapError((cause) =>
          taskError("Could not list webhook deliveries.", { taskId: input.id, cause }),
        ),
      );

    const getWebhookDelivery: ScheduledTaskService["Service"]["getWebhookDelivery"] = Effect.fn(
      "ScheduledTaskService.getWebhookDelivery",
    )(function* (input) {
      const rows = yield* sql<WebhookDeliveryRow>`
          SELECT d.*, EXISTS (SELECT 1 FROM scheduled_task_webhook_pending p
            WHERE p.delivery_id = d.delivery_id AND p.state IN ('pending', 'dispatching')) AS pending_window
          FROM scheduled_task_webhook_deliveries d WHERE task_id = ${input.id} AND delivery_id = ${input.deliveryId}
        `.pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError((cause) =>
          taskError("Could not load webhook delivery.", { taskId: input.id, cause }),
        ),
      );
      const row = rows[0];
      if (
        row === undefined ||
        (input.acceptAnyOutcome !== true && !LEGACY_DELIVERY_OUTCOMES.has(row.outcome))
      ) {
        return yield* taskError("Webhook delivery not found.", { taskId: input.id });
      }
      return {
        delivery: {
          ...decodeDeliverySummary(row),
          query: row.query,
          headers: deliveryHeaders(row),
          body: row.body,
          bodyTruncated: row.body_truncated === 1,
          renderedPrompt: row.rendered_prompt,
        },
      };
    });

    const deliveryRequestBody = (request: WebhookTriggerRequest) => {
      const truncated = request.body.byteLength > WEBHOOK_DELIVERY_LOG_BODY_LIMIT;
      return {
        truncated,
        // Streaming decode drops a character the byte limit split, instead of ending in U+FFFD.
        body: truncated
          ? new TextDecoder().decode(request.body.subarray(0, WEBHOOK_DELIVERY_LOG_BODY_LIMIT), {
              stream: true,
            })
          : request.bodyText,
      };
    };
    const replaceDeliveryRequest = (deliveryId: string, request: WebhookTriggerRequest) => {
      const logged = deliveryRequestBody(request);
      return sql`UPDATE scheduled_task_webhook_deliveries SET
        method = ${request.method}, query = ${redactQuery(request.query)},
        headers_json = ${encodeHeadersJson(redactHeaders(request.headers))}, body = ${logged.body},
        body_bytes = ${request.body.byteLength}, body_truncated = ${logged.truncated ? 1 : 0}
        WHERE delivery_id = ${deliveryId}`.pipe(Effect.asVoid, Effect.mapError(dedupeError));
    };

    // Each suppression bucket retains its own rows, never real run history.
    const deliveryBucket = (outcome: string, error: string | undefined) =>
      outcome === "filtered"
        ? "filtered"
        : outcome === "duplicate" ||
            outcome === "coalesced" ||
            outcome === "rate_limited" ||
            error === PROMPT_TOO_LONG
          ? "dedupe"
          : "main";
    const pruneDeliveries = (
      taskId: string,
      retentionBucket: ReturnType<typeof deliveryBucket>,
    ) => {
      const rowBucket = sql.literal(`CASE WHEN outcome = 'filtered' THEN 'filtered'
        WHEN outcome IN ('duplicate', 'coalesced', 'rate_limited') OR error = 'The filled-in prompt is too long.' THEN 'dedupe'
        ELSE 'main' END`);
      return sql`
        DELETE FROM scheduled_task_webhook_deliveries
        WHERE task_id = ${taskId} AND ${rowBucket} = ${retentionBucket}
          AND delivery_id NOT IN (
            SELECT delivery_id FROM scheduled_task_webhook_deliveries
            WHERE task_id = ${taskId} AND ${rowBucket} = ${retentionBucket}
            ORDER BY received_at DESC, rowid DESC
            LIMIT ${retentionBucket === "main" ? WEBHOOK_DELIVERY_RETENTION : retentionBucket === "filtered" ? WEBHOOK_FILTERED_DELIVERY_RETENTION : WEBHOOK_DEDUPE_DELIVERY_RETENTION}
          )
      `;
    };

    const recordDelivery = (input: {
      readonly id: string;
      readonly taskId: ScheduledTaskId;
      readonly receivedAt: string;
      readonly request: WebhookTriggerRequest;
      readonly outcome: ScheduledTaskWebhookDeliveryOutcome;
      readonly signatureVerified: boolean;
      readonly missing: ReadonlyArray<string>;
      readonly renderedPrompt: string | null;
      readonly error?: string;
    }) => {
      const { truncated, body: loggedBody } = deliveryRequestBody(input.request);
      return sql
        .withTransaction(
          Effect.gen(function* () {
            // Require the task to exist so deletes cannot leave deliveries for a recreated task.
            yield* sql`
              INSERT INTO scheduled_task_webhook_deliveries (
                delivery_id, task_id, received_at, method, query, headers_json, body,
                body_bytes, body_truncated, outcome, signature_verified,
                missing_fields_json, rendered_prompt, error
              )
              SELECT
                ${input.id}, ${input.taskId}, ${input.receivedAt}, ${input.request.method},
                ${redactQuery(input.request.query)},
                ${encodeHeadersJson(redactHeaders(input.request.headers))},
                ${loggedBody},
                ${input.request.body.byteLength}, ${truncated ? 1 : 0}, ${input.outcome},
                ${input.signatureVerified ? 1 : 0}, ${encodeMissingFieldsJson(input.missing)},
                ${input.renderedPrompt?.slice(0, WEBHOOK_DELIVERY_LOG_PROMPT_LIMIT) ?? null},
                ${input.error ?? null}
              WHERE EXISTS (SELECT 1 FROM scheduled_tasks WHERE task_id = ${input.taskId})
              ON CONFLICT (delivery_id) DO UPDATE SET
                outcome = excluded.outcome,
                signature_verified = excluded.signature_verified,
                missing_fields_json = excluded.missing_fields_json,
                rendered_prompt = excluded.rendered_prompt,
                error = excluded.error
            `;
            yield* pruneDeliveries(input.taskId, deliveryBucket(input.outcome, input.error));
          }),
        )
        .pipe(
          Effect.mapError((cause) =>
            taskError("Could not record webhook delivery.", { taskId: input.taskId, cause }),
          ),
        );
    };

    const markDeliveryFailed = (deliveryId: string, message: string) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const [updated] = yield* sql<{ task_id: string }>`
              UPDATE scheduled_task_webhook_deliveries
              SET outcome = 'dispatch_failed', error = ${message}
              WHERE delivery_id = ${deliveryId}
              RETURNING task_id
            `;
            // An oversized prompt moves the row into the suppression bucket.
            if (updated !== undefined)
              yield* pruneDeliveries(updated.task_id, deliveryBucket("dispatch_failed", message));
          }),
        )
        .pipe(Effect.ignore);

    /** Sliding one-minute window for deliveries that can start work. */
    const takeRateSlot = (
      id: ScheduledTaskId,
      nowMs: number,
      rateWindows = webhookRateWindows,
      reservation = { at: nowMs },
    ) =>
      Ref.modify(
        rateWindows,
        (
          windows,
        ): readonly [
          "allowed" | "first_rejected" | "rejected",
          ReadonlyMap<ScheduledTaskId, RateWindow>,
        ] => {
          const current = windows.get(id);
          const recent = (current?.accepted ?? []).filter((entry) => nowMs - entry.at < 60_000);
          if (recent.length >= WEBHOOK_RATE_LIMIT_PER_MINUTE) {
            const first = current?.rejectedLogged !== true;
            return [
              first ? "first_rejected" : "rejected",
              new Map(windows).set(id, { accepted: recent, rejectedLogged: true }),
            ];
          }
          return [
            "allowed",
            new Map(windows).set(id, { accepted: [...recent, reservation], rejectedLogged: false }),
          ];
        },
      );

    const takeDedupeLogSlot = (id: ScheduledTaskId, nowMs: number) =>
      Ref.modify(webhookDedupeLogWindows, (windows) => {
        const recent = (windows.get(id) ?? []).filter((at) => nowMs - at < 60_000);
        return recent.length >= WEBHOOK_DEDUPE_LOG_PER_MINUTE
          ? ([false, windows] as const)
          : ([true, new Map(windows).set(id, [...recent, nowMs])] as const);
      });
    const releaseReplay = (deliveryId: string) =>
      releaseWebhookReplay(deliveryId).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.mapError(dedupeError),
      );
    /** Sliding one-minute window of filtered requests written to the delivery log. */
    const takeFilteredLogSlot = (id: ScheduledTaskId, nowMs: number) =>
      Ref.modify(
        webhookFilteredLogWindows,
        (windows): readonly [boolean, ReadonlyMap<ScheduledTaskId, ReadonlyArray<number>>] => {
          const recent = (windows.get(id) ?? []).filter((at) => nowMs - at < 60_000);
          return recent.length >= WEBHOOK_FILTERED_LOG_PER_MINUTE
            ? [false, windows]
            : [true, new Map(windows).set(id, [...recent, nowMs])];
        },
      );

    const webhookPermit = Effect.fn("ScheduledTaskService.webhookPermit")(function* (
      id: ScheduledTaskId,
    ) {
      const existing = (yield* Ref.get(webhookPermits)).get(id);
      if (existing !== undefined) return existing;
      const created = yield* Semaphore.make(1);
      return yield* Ref.modify(webhookPermits, (permits) => {
        const raced = permits.get(id);
        return raced === undefined
          ? [created, new Map(permits).set(id, created)]
          : [raced, permits];
      });
    });

    const releaseFailedDelivery = Effect.fn("ScheduledTaskService.releaseFailedDelivery")(
      function* (deliveryId: string) {
        yield* releaseReplay(deliveryId);
      },
      (effect) => sql.withTransaction(effect).pipe(Effect.mapError(dedupeError)),
    );

    const runWebhookDelivery = Effect.fn("ScheduledTaskService.runWebhookDelivery")(function* (
      task: ScheduledTask,
      deliveryId: string,
      prompt: string,
    ) {
      const runOutcome = (outcome: "started" | "skipped" | "failed") =>
        Effect.all([
          Effect.annotateCurrentSpan({ "scheduled_task.webhook.run_outcome": outcome }),
          Metrics.increment(Metrics.webhookRunsTotal, { outcome }),
        ]);
      const dispatched = yield* Ref.make(false);
      return yield* runTask(task, "webhook", { deliveryId, prompt, dispatched }).pipe(
        Effect.flatMap(({ dispatchFailed }) =>
          dispatchFailed
            ? runOutcome("failed").pipe(
                Effect.andThen(markDeliveryFailed(deliveryId, "The run failed to start.")),
                Effect.andThen(releaseFailedDelivery(deliveryId)),
              )
            : runOutcome("started"),
        ),
        Effect.catchTags({
          WebhookDeliverySkipped: (skipped) =>
            runOutcome("skipped").pipe(
              Effect.andThen(markDeliveryFailed(deliveryId, skipped.reason)),
              Effect.andThen(releaseFailedDelivery(deliveryId)),
            ),
        }),
        Effect.as(true),
        // Dispatch success owns the replay key even if later bookkeeping fails.
        Effect.catchCause((cause) =>
          Effect.gen(function* () {
            const started = yield* Ref.get(dispatched);
            yield* Effect.logWarning("Webhook dispatch failed", { taskId: task.id, cause });
            yield* runOutcome(started ? "started" : "failed");
            yield* markDeliveryFailed(
              deliveryId,
              started
                ? "The run started, but completion could not be recorded."
                : "The run failed to start.",
            );
            if (!started) {
              yield* sql
                .withTransaction(
                  Effect.gen(function* () {
                    const counted =
                      yield* sql`UPDATE scheduled_task_webhook_pending SET state = 'failed'
                WHERE delivery_id = ${deliveryId} AND state = 'running' RETURNING delivery_id`;
                    if (counted.length > 0)
                      yield* sql`UPDATE scheduled_tasks SET run_count = run_count + 1
                WHERE task_id = ${task.id} AND created_at = ${task.createdAt}`;
                  }),
                )
                .pipe(Effect.mapError(dedupeError));
              yield* releaseFailedDelivery(deliveryId);
            }
            // Pending windows retry the same command id to finish bookkeeping.
            return !started;
          }),
        ),
      );
    });

    // Delivery attributes belong to the enclosing triggerWebhook span.
    const observeDelivery = Effect.fnUntraced(function* (outcome: WebhookDeliveryOutcome) {
      yield* Effect.annotateCurrentSpan({ "scheduled_task.webhook.outcome": outcome });
      yield* Metrics.increment(Metrics.webhookDeliveriesTotal, { outcome });
    });

    const triggerWebhook: ScheduledTaskService["Service"]["triggerWebhook"] = (request) =>
      triggerWebhookUnobserved(request).pipe(
        // Accepted deliveries may have queued a coalescing window.
        Effect.ensuring(pendingWebhooks.invalidate),
        Effect.tapError(() => observeDelivery("error")),
        Metrics.withMetrics({ timer: Metrics.webhookDeliveryDuration }),
        Effect.withSpan("ScheduledTaskService.triggerWebhook", {
          attributes: {
            "scheduled_task.webhook.method": request.method,
            "scheduled_task.webhook.body_bytes": request.body.byteLength,
          },
        }),
      );

    // A wrong token is indistinguishable from an unknown hook, so the URL does not reveal which
    // hooks exist. Untraced: it runs inside admitWebhook's and triggerWebhook's spans.
    const findWebhookTask = Effect.fnUntraced(function* (hookId: string, token: string) {
      const taskId = decodeTaskId(hookId);
      if (Option.isNone(taskId)) return Option.none();
      const rows = yield* getRows(taskId.value).pipe(
        Effect.mapError((cause) =>
          taskError("Could not load schedule task.", { taskId: taskId.value, cause }),
        ),
      );
      const row = rows[0];
      const stored = row?.webhook_token ?? null;
      // A hook with no token is compared against a stand-in, so it costs what a wrong token does.
      const matches = yield* constantTimeEquals(token, stored ?? UNKNOWN_HOOK_TOKEN).pipe(
        Effect.provideService(Digest.Digest, digest),
      );
      if (row === undefined || stored === null || !matches) return Option.none();
      const task = yield* decodeRow(row);
      yield* Effect.annotateCurrentSpan({ "scheduled_task.id": task.id });
      return task.schedule.type === "webhook" ? Option.some({ row, task }) : Option.none();
    });

    const admitWebhook: ScheduledTaskService["Service"]["admitWebhook"] = Effect.fn(
      "ScheduledTaskService.admitWebhook",
    )(function* ({ hookId, token }) {
      if (webhookPolicyBlock !== undefined) {
        yield* observeDelivery("blocked_by_policy");
        return { _tag: "blocked_by_policy" } as const;
      }
      if (Option.isNone(yield* findWebhookTask(hookId, token))) {
        yield* observeDelivery("not_found");
        return { _tag: "not_found" } as const;
      }
      return { _tag: "admitted" } as const;
    });

    // triggerWebhook owns the operation span and its task-id annotation.
    const triggerWebhookUnobserved = Effect.fnUntraced(function* (request: WebhookTriggerRequest) {
      // Refused before any lookup or log, so a blocked hook neither runs nor records a delivery.
      if (webhookPolicyBlock !== undefined) {
        return yield* observeDelivery("blocked_by_policy").pipe(
          Effect.as({ _tag: "blocked_by_policy" as const }),
        );
      }
      const found = yield* findWebhookTask(request.hookId, request.token);
      if (Option.isNone(found)) {
        return yield* observeDelivery("not_found").pipe(Effect.as({ _tag: "not_found" as const }));
      }
      const { row, task } = found.value;
      const schedule = task.schedule;
      // findWebhookTask returns only webhook tasks; this narrows the schedule's type.
      if (schedule.type !== "webhook") return { _tag: "not_found" as const };

      const now = yield* localNow;
      const observe = observeDelivery;
      const deliveryId = ScheduledTaskWebhookDeliveryId.make(
        `delivery:${yield* random
          .uuidV4()
          .pipe(
            Effect.mapError((cause) => taskError("Could not generate delivery id.", { cause })),
          )}`,
      );
      // From validation until the run is forked nothing may interrupt: a
      // request dropped in between would leave a queue slot that is never
      // released.
      return yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const log = (
            outcome: ScheduledTaskWebhookDeliveryOutcome,
            details: {
              readonly signatureVerified?: boolean;
              readonly missing?: ReadonlyArray<string>;
              readonly renderedPrompt?: string;
              readonly error?: string;
            } = {},
          ) =>
            recordDelivery({
              id: deliveryId,
              taskId: task.id,
              receivedAt: iso(now),
              request,
              outcome,
              signatureVerified: details.signatureVerified ?? false,
              missing: details.missing ?? [],
              renderedPrompt: details.renderedPrompt ?? null,
              ...(details.error === undefined ? {} : { error: details.error }),
            });

          // Reject floods before signature work or rejection-log writes; valid
          // deliveries give this reservation back once validation succeeds.
          const rejectionReservation = { at: DateTime.toEpochMillis(now) };
          const rejectionSlot = yield* takeRateSlot(
            task.id,
            DateTime.toEpochMillis(now),
            webhookRejectedRateWindows,
            rejectionReservation,
          );
          if (rejectionSlot !== "allowed") {
            if (rejectionSlot === "first_rejected") yield* log("rate_limited");
            yield* observe("rate_limited");
            return { _tag: "rate_limited", outcome: "rate_limited" } as const;
          }
          if (!task.enabled) {
            yield* log("disabled");
            yield* observe("disabled");
            return { _tag: "disabled" as const };
          }
          const signature = schedule.signature;
          if (signature !== null) {
            const verified =
              row.webhook_secret !== null &&
              (yield* verifyWebhookSignature({
                signature,
                secret: row.webhook_secret,
                headers: request.headers,
                body: request.body,
              }).pipe(Effect.provideService(Mac.Mac, mac)));
            if (!verified) {
              yield* log("rejected_signature");
              yield* observe("rejected_signature");
              return { _tag: "rejected_signature" as const };
            }
          }
          const refundRejectionSlot = Ref.update(webhookRejectedRateWindows, (windows) => {
            const current = windows.get(task.id);
            if (current === undefined) return windows;
            return new Map(windows).set(task.id, {
              ...current,
              accepted: current.accepted.filter((entry) => entry !== rejectionReservation),
            });
          });

          const failedFilter = findFailedWebhookFilter(schedule.filters ?? [], request);
          if (failedFilter !== null) {
            if (yield* takeFilteredLogSlot(task.id, DateTime.toEpochMillis(now))) {
              yield* log("filtered", {
                signatureVerified: signature !== null,
                error: describeFailedWebhookFilter(failedFilter),
              });
            }
            yield* refundRejectionSlot;
            yield* observe("filtered");
            return {
              _tag: "accepted" as const,
              deliveryId,
              outcome: "filtered" as const,
            };
          }

          const runWindow = (yield* Ref.get(webhookRateWindows)).get(task.id);
          if (
            schedule.dedupe === undefined &&
            (runWindow?.accepted.filter((entry) => DateTime.toEpochMillis(now) - entry.at < 60_000)
              .length ?? 0) >= WEBHOOK_RATE_LIMIT_PER_MINUTE
          ) {
            if ((yield* takeRateSlot(task.id, DateTime.toEpochMillis(now))) === "first_rejected")
              yield* log("rate_limited");
            yield* observe("rate_limited");
            return { _tag: "rate_limited", outcome: "rate_limited" } as const;
          }
          const reserve = takeRateSlot(task.id, DateTime.toEpochMillis(now)).pipe(
            Effect.flatMap((slot) => (slot === "allowed" ? Effect.void : Effect.fail(slot))),
          );
          const queueKey = `${task.id}\u0000${task.createdAt}`;
          const checkCapacity = Effect.gen(function* () {
            const [row] = yield* sql<{
              count: number;
            }>`SELECT COUNT(*) AS count FROM scheduled_task_webhook_pending
              WHERE task_id = ${task.id} AND state IN ('pending', 'dispatching', 'running')`;
            if (
              (row?.count ?? 0) + ((yield* Ref.get(webhookQueued)).get(queueKey) ?? 0) >=
              WEBHOOK_MAX_QUEUED_PER_TASK
            )
              return yield* Effect.fail("queue_full" as const);
          }).pipe(
            Effect.mapError((cause) => (cause === "queue_full" ? cause : dedupeError(cause))),
          );
          const admit = <A, E>(effect: Effect.Effect<A, E>) =>
            sql.withTransaction(effect).pipe(
              Effect.catch((cause) =>
                cause === "first_rejected" || cause === "rejected" || cause === "queue_full"
                  ? Effect.succeed({
                      outcome:
                        cause === "queue_full"
                          ? ("queue_full" as const)
                          : ("rate_limited" as const),
                      log: cause === "first_rejected",
                    })
                  : Effect.fail(isScheduledTaskError(cause) ? cause : dedupeError(cause)),
              ),
            );
          const deduped =
            schedule.dedupe === undefined
              ? "run"
              : yield* admit(
                  Effect.gen(function* () {
                    const outcome = yield* acceptWebhookDedupe(
                      task,
                      request,
                      deliveryId,
                      DateTime.toEpochMillis(now),
                      reserve,
                      takeDedupeLogSlot(task.id, DateTime.toEpochMillis(now)),
                      checkCapacity,
                      (ownerId) => replaceDeliveryRequest(ownerId, request),
                    ).pipe(Effect.provideService(SqlClient.SqlClient, sql));
                    if (
                      outcome === "pending" ||
                      outcome === "coalesced" ||
                      (outcome === "duplicate" &&
                        (yield* takeDedupeLogSlot(task.id, DateTime.toEpochMillis(now))))
                    )
                      yield* log(outcome === "pending" ? "accepted" : outcome, {
                        signatureVerified: signature !== null,
                      });
                    return outcome;
                  }),
                );
          if (typeof deduped !== "string") {
            yield* refundRejectionSlot;
            if (deduped.log) yield* log("rate_limited");
            yield* observe(deduped.outcome);
            return { _tag: "rate_limited", outcome: deduped.outcome } as const;
          }
          if (deduped !== "run") {
            if (deduped !== "coalesced" && deduped !== "coalesced_unlogged")
              yield* refundRejectionSlot;
            const outcome =
              deduped === "pending"
                ? "accepted"
                : deduped === "coalesced_unlogged"
                  ? "coalesced"
                  : deduped;
            yield* observe(outcome);
            if (deduped === "duplicate") return { _tag: "accepted", deliveryId, outcome } as const;
            return { _tag: "accepted", deliveryId, outcome } as const;
          }
          const frameId = yield* random.randomBytes(6).pipe(
            Effect.map((bytes) => Buffer.from(bytes).toString("hex")),
            Effect.mapError((cause) => taskError("Could not generate frame id.", { cause })),
          );
          const rendered = renderWebhookPrompt(task.prompt, request, frameId);
          // Providers trim the prompt before checking, so whitespace around
          // it is free.
          if (rendered.prompt.trim().length > PROVIDER_SEND_TURN_MAX_INPUT_CHARS) {
            yield* log("dispatch_failed", {
              signatureVerified: signature !== null,
              missing: rendered.missing,
              renderedPrompt: rendered.prompt,
              error: PROMPT_TOO_LONG,
            });
            yield* releaseReplay(deliveryId);
            yield* observe("prompt_too_long");
            return {
              _tag: "accepted" as const,
              deliveryId,
              outcome: "prompt_too_long" as const,
            };
          }
          // Bound the deliveries one task holds, so steady traffic to a stuck
          // task cannot pile up parked fibers.
          yield* refundRejectionSlot;
          let queueReserved = false;
          const release = Effect.suspend(() => {
            if (!queueReserved) return Effect.void;
            queueReserved = false;
            return Ref.update(webhookQueued, (counts) => {
              const next = new Map(counts);
              const count = (next.get(queueKey) ?? 1) - 1;
              if (count <= 0) next.delete(queueKey);
              else next.set(queueKey, count);
              return next;
            });
          });
          // Serialize immediate reservations with persisted window admission.
          const reserveImmediate = Effect.gen(function* () {
            yield* checkCapacity;
            yield* reserve;
            yield* Ref.update(webhookQueued, (counts) =>
              new Map(counts).set(queueKey, (counts.get(queueKey) ?? 0) + 1),
            );
            queueReserved = true;
          });
          const admitted = yield* admit(
            Effect.gen(function* () {
              const outcome = yield* acceptImmediateWebhookDedupe(
                task,
                request,
                deliveryId,
                DateTime.toEpochMillis(now),
                reserveImmediate,
              ).pipe(Effect.provideService(SqlClient.SqlClient, sql));
              if (outcome === "duplicate") {
                if (yield* takeDedupeLogSlot(task.id, DateTime.toEpochMillis(now)))
                  yield* log("duplicate", { signatureVerified: signature !== null });
              } else
                yield* log("accepted", {
                  signatureVerified: signature !== null,
                  missing: rendered.missing,
                  renderedPrompt: rendered.prompt,
                });
              return outcome;
            }),
          ).pipe(Effect.onError(() => release));
          if (typeof admitted !== "string") {
            yield* release;
            if (admitted.log) yield* log("rate_limited");
            yield* observe(admitted.outcome);
            return {
              _tag: "rate_limited",
              outcome: admitted.outcome,
            } as const;
          }
          if (admitted === "duplicate") {
            yield* release;
            yield* observe("duplicate");
            return {
              _tag: "accepted",
              deliveryId,
              outcome: "duplicate",
            } as const;
          }
          yield* observe("accepted");
          const permit = yield* webhookPermit(task.id);
          yield* runWebhookDelivery(task, deliveryId, rendered.prompt).pipe(
            permit.withPermits(1),
            Effect.ensuring(release),
            Effect.forkIn(serviceScope),
          );
          return { _tag: "accepted" as const, deliveryId, outcome: "accepted" as const };
        }).pipe(Effect.onError(() => releaseReplay(deliveryId).pipe(Effect.ignore))),
      );
    });

    const dispatchPending = Effect.fn("ScheduledTaskService.dispatchPendingWebhooks")(function* () {
      const now = DateTime.toEpochMillis(yield* localNow);
      if (yield* pendingWebhooks.isIdle(now)) return;
      const readVersion = yield* pendingWebhooks.version;
      yield* sql`UPDATE scheduled_task_webhook_pending SET state = 'dispatching' WHERE state = 'pending' AND due_at <= ${now}`;
      const tasks = yield* sql<{ task_id: ScheduledTaskId }>`
        SELECT DISTINCT task_id FROM scheduled_task_webhook_pending WHERE state IN ('dispatching', 'running', 'completed', 'failed')
      `.pipe(NodeSqliteClient.readOnly);
      // Workers can leave rows behind to retry, so keep polling while any are claimed.
      if (tasks.length === 0) {
        const [next] = yield* sql<{ due_at: number | null }>`
          SELECT MIN(due_at) AS due_at FROM scheduled_task_webhook_pending WHERE state = 'pending'
        `.pipe(NodeSqliteClient.readOnly);
        yield* pendingWebhooks.record(readVersion, next?.due_at ?? Infinity, now);
      }
      yield* Effect.forEach(
        tasks,
        ({ task_id: taskId }) => {
          // One worker per task waits on its permit, then drains persisted rows in order.
          // Other tasks remain independent and ticks never reload an active task's payloads.
          const dispatch = Effect.gen(function* () {
            while (true) {
              const [entry] = yield* sql<{
                delivery_id: string;
                task_json: string;
                request_json: string;
                state: string;
              }>`
              SELECT delivery_id, task_json, request_json, state FROM scheduled_task_webhook_pending
              WHERE task_id = ${taskId} AND state IN ('dispatching', 'running', 'completed', 'failed') ORDER BY due_at, rowid LIMIT 1
            `.pipe(NodeSqliteClient.readOnly);
              if (entry === undefined) return;
              const remove = sql`DELETE FROM scheduled_task_webhook_pending WHERE delivery_id = ${entry.delivery_id}`;
              if (entry.state === "completed" || entry.state === "failed") {
                if (entry.state === "failed") {
                  yield* markDeliveryFailed(entry.delivery_id, "The run failed to start.");
                  yield* releaseFailedDelivery(entry.delivery_id);
                }
                yield* remove;
                continue;
              }
              const prepared = yield* Effect.gen(function* () {
                // A running row was already sent, so recovery keeps the prompt it was sent with.
                const current = entry.state === "dispatching" ? yield* findTask(taskId) : null;
                const snapshot = yield* decodePendingTask(entry.task_json);
                // The snapshot keeps the identity runTask checks; the prompt is the one saved now.
                const task =
                  current?.createdAt === snapshot.createdAt && current.prompt !== snapshot.prompt
                    ? { ...snapshot, prompt: current.prompt }
                    : snapshot;
                const request = yield* decodePendingRequest(entry.request_json);
                const frameId = Buffer.from(yield* random.randomBytes(6)).toString("hex");
                return {
                  task,
                  taskJson: task === snapshot ? null : yield* encodePendingTask(task),
                  rendered: renderWebhookPrompt(task.prompt, request, frameId),
                };
              }).pipe(Effect.exit);
              if (Exit.isFailure(prepared)) {
                if (Cause.hasInterruptsOnly(prepared.cause))
                  return yield* Effect.failCause(prepared.cause);
                yield* markDeliveryFailed(
                  entry.delivery_id,
                  "The pending webhook payload could not be prepared.",
                );
                yield* releaseFailedDelivery(entry.delivery_id);
                yield* remove;
                continue;
              }
              const { task, taskJson, rendered } = prepared.value;
              if (rendered.prompt.trim().length > PROVIDER_SEND_TURN_MAX_INPUT_CHARS) {
                yield* markDeliveryFailed(entry.delivery_id, PROMPT_TOO_LONG);
                yield* releaseFailedDelivery(entry.delivery_id);
              } else {
                if (taskJson !== null)
                  yield* sql`UPDATE scheduled_task_webhook_pending SET task_json = ${taskJson} WHERE delivery_id = ${entry.delivery_id}`;
                yield* sql`UPDATE scheduled_task_webhook_deliveries SET outcome = 'accepted', error = NULL, rendered_prompt = ${rendered.prompt.slice(0, WEBHOOK_DELIVERY_LOG_PROMPT_LIMIT)}, missing_fields_json = ${encodeMissingFieldsJson(rendered.missing)} WHERE delivery_id = ${entry.delivery_id}`;
                if (!(yield* runWebhookDelivery(task, entry.delivery_id, rendered.prompt))) return;
              }
              yield* remove;
            }
          });
          // The worker owns its reservation, so an interrupt anywhere still releases it.
          return Effect.acquireUseRelease(
            Ref.modify(pendingInFlight, (active) =>
              active.has(taskId)
                ? ([false, active] as const)
                : ([true, new Set(active).add(taskId)] as const),
            ),
            (reserved) =>
              reserved
                ? webhookPermit(taskId).pipe(
                    Effect.flatMap((permit) => dispatch.pipe(permit.withPermits(1))),
                    Effect.catch((cause) =>
                      Effect.logWarning("Pending webhook dispatch failed", { cause }),
                    ),
                    Effect.withSpan("ScheduledTaskService.dispatchPendingWebhook", {
                      root: true,
                    }),
                  )
                : Effect.void,
            (reserved) =>
              reserved
                ? Ref.update(pendingInFlight, (active) => {
                    const next = new Set(active);
                    next.delete(taskId);
                    return next;
                  })
                : Effect.void,
          ).pipe(Effect.forkIn(serviceScope));
        },
        { discard: true },
      );
    });
    yield* scheduler.register(
      "webhook-coalescing",
      dispatchPending().pipe(actingFor(startsAutomations)),
    );

    const store = ScheduledTaskService.of({
      list,
      subscribeList,
      subscribeSummaries,
      upsert,
      setEnabled,
      setThreadEnabled,
      delete: deleteTask,
      deleteForThread,
      keepsProject,
      runNow,
      rotateWebhookToken,
      listRuns,
      listWebhookDeliveries,
      getWebhookDelivery,
      admitWebhook,
      triggerWebhook,
    });
    const failed = (cause: unknown) => taskError("Could not read who asks.", { cause });
    return makeStoreReads(sql, failed).declareStore(store, {
      checksItself: {
        "leaves out hidden automations": ["list", "keepsProject"],
        "a hidden automation is missing": [
          "upsert",
          "setEnabled",
          "setThreadEnabled",
          "delete",
          "runNow",
        ],
      },
      forServer: [
        "subscribeList",
        "subscribeSummaries",
        "rotateWebhookToken",
        "listRuns",
        "listWebhookDeliveries",
        "getWebhookDelivery",
        "admitWebhook",
        "triggerWebhook",
      ],
    });
  }),
).pipe(Layer.provide(NotificationService.layer));
