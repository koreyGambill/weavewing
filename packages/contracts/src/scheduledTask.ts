import * as Cron from "effect/Cron";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import {
  CommandId,
  ForwardCompatibleArray,
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  ProfileId,
  ProjectId,
  RetiredKey,
  ScheduledTaskId,
  SecretRef,
  ThreadId,
  TrimmedNonEmptyString,
  TrimmedString,
} from "./baseSchemas.ts";
import { ChannelId } from "./channels.ts";
import { ChatAttachment } from "./chatAttachment.ts";
import { OrchestrationMessageContext } from "./composerContext.ts";
import { ModelSelection } from "./modelSelection.ts";
import { ScheduledTaskReviewAgent } from "./monitoring.ts";
import {
  OrchestrationV2Actor,
  OrchestrationV2CreationSource,
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
} from "./orchestrationV2.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { ProviderInteractionMode, RuntimeMode } from "./providerPolicy.ts";

const TimeOfDay = TrimmedNonEmptyString.check(
  Schema.isPattern(/^([01]?\d|2[0-3]):([0-5]\d)$/),
).annotate({ description: "Local time as HH:MM, such as 09:30." });

export const MIN_SCHEDULED_TASK_INTERVAL_MS = 60_000;

const ScheduledTaskIntervalMs = Schema.Int.check(Schema.isGreaterThan(0));

const CheckinFields = {
  checkin: Schema.optional(Schema.Boolean).annotate({
    description: "Recurring thread check-in: skip unchanged state by default.",
  }),
  alwaysRun: Schema.optional(Schema.Boolean).annotate({
    description: "Run even when the check-in state is unchanged.",
  }),
};

/** What a one-shot wake waits for. */
export const ScheduledTaskWakeWhen = Schema.Union([
  Schema.Struct({ type: Schema.Literal("thread_finished"), threadId: ThreadId }),
  Schema.Struct({ type: Schema.Literal("task_finished"), task: TrimmedNonEmptyString }),
  Schema.Struct({
    type: Schema.Literal("git_landed"),
    repoPath: TrimmedNonEmptyString,
    ref: TrimmedNonEmptyString,
    main: Schema.optional(TrimmedNonEmptyString.check(Schema.isPattern(/^[^-]/))),
  }),
]).annotate({
  description:
    "Thread done, own delegated task (id or title) done, or ref merged into local main (default main). Git is checked each minute, its ref pinned when set.",
});
export type ScheduledTaskWakeWhen = typeof ScheduledTaskWakeWhen.Type;

const WakeWhenFields = { wakeWhen: Schema.optional(ScheduledTaskWakeWhen) };

const ScheduledTaskIntervalSchedule = Schema.Struct({
  type: Schema.Literal("interval"),
  everyMs: ScheduledTaskIntervalMs,
  idleCheckin: Schema.optional(Schema.Literal(true)),
  ...CheckinFields,
  ...WakeWhenFields,
});

export function isScheduledTaskCronExpression(expression: string): boolean {
  const fields = expression.trim().split(/\s+/);
  return (
    expression.length <= 256 &&
    fields.length === 5 &&
    Result.isSuccess(Cron.parse(fields.join(" ")))
  );
}

const ScheduledTaskCronSchedule = Schema.Struct({
  type: Schema.Literal("cron"),
  expression: TrimmedNonEmptyString.check(
    Schema.makeFilter(isScheduledTaskCronExpression, { expected: "a five-field cron expression" }),
  ).annotate({
    description: "Five-field cron in the environment time zone, for example */5 * * * *.",
  }),
});

const ScheduledTaskFixedTimeSchedule = Schema.Struct({
  type: Schema.Literal("fixed_time"),
  timeOfDay: TimeOfDay,
  weekdays: Schema.optional(
    Schema.Array(
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 6 })).annotate({
        description: "Weekday. 0 is Sunday, 6 is Saturday.",
      }),
    ).annotate({
      description: "Default: every day.",
    }),
  ),
});

const ISO_WITH_OFFSET =
  /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

const YEAR_0000 = Date.parse("0000-01-01T00:00:00Z");
const YEAR_10000 = Date.parse("+010000-01-01T00:00:00Z");

/** Date.parse rolls impossible days like Feb 30 into the next month, so check the day too. */
function isIsoWithOffset(value: string): boolean {
  const match = ISO_WITH_OFFSET.exec(value);
  // The server stores UTC, which must stay a four-digit year to decode again.
  const time = Date.parse(value);
  if (!match || !(time >= YEAR_0000 && time < YEAR_10000)) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return days !== undefined && day >= 1 && day <= days;
}

// Checked by filter, not pattern, to keep the MCP tool schema small.
export const ScheduledTaskRunAt = TrimmedNonEmptyString.check(
  Schema.makeFilter(
    (value) => isIsoWithOffset(value) || "Expected an ISO date and time with an offset.",
  ),
);

const ScheduledTaskOnceSchedule = Schema.Struct({
  type: Schema.Literal("once"),
  runAt: ScheduledTaskRunAt,
});

const ScheduledTaskWebhookSignatureFields = {
  header: TrimmedNonEmptyString.annotate({
    description: "Header with the signature, such as x-hub-signature-256.",
  }),
  encoding: Schema.Literals(["hex", "base64"]),
  prefix: Schema.String.annotate({
    description: "Text before the digest, such as 'sha256='. Empty for none.",
  }),
};

export const ScheduledTaskWebhookSignature = Schema.Struct(
  ScheduledTaskWebhookSignatureFields,
).annotate({ description: "HMAC-SHA256 check on the raw body." });
export type ScheduledTaskWebhookSignature = typeof ScheduledTaskWebhookSignature.Type;

export function isWebhookDedupeTemplate(template: string): boolean {
  const placeholders = /\{\{\s*(?:(?:body|headers|query)(?:\.[^{}.\s]+)*|request)\s*\}\}/g;
  const matches = [...template.matchAll(placeholders)];
  const remainder = template.replace(placeholders, "");
  return matches.length > 0 && !remainder.includes("{{") && !remainder.includes("}}");
}

const WebhookDedupeTemplate = Schema.String.check(Schema.makeFilter(isWebhookDedupeTemplate));

const ScheduledTaskWebhookDedupe = Schema.Struct({
  replayKey: Schema.optional(WebhookDedupeTemplate),
  coalesceKey: Schema.optional(WebhookDedupeTemplate),
  coalesceWindowSeconds: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 3600 })),
  ),
}).annotate({
  description: "Replay and coalesce key templates. Window in seconds, default 120.",
});

export const MAX_WEBHOOK_FILTERS = 16;

const WebhookFilterPath = TrimmedNonEmptyString.check(
  Schema.isPattern(/^(body|headers|query)(\.|$)/),
);

/**
 * Forms edit an `in` list as comma-separated text, so a value that has no
 * comma and no surrounding whitespace survives that round trip unchanged.
 */
const WebhookFilterListValue = Schema.String.check(
  Schema.isPattern(/^[^,\s](?:[^,]*[^,\s])?$/),
).annotate({ description: "Non-empty, without commas or surrounding whitespace." });

export const ScheduledTaskWebhookFilter = Schema.Union([
  Schema.Struct({
    path: WebhookFilterPath,
    op: Schema.Literals(["equals", "notEquals", "startsWith"]),
    value: Schema.String,
  }),
  Schema.Struct({
    path: WebhookFilterPath,
    op: Schema.Literal("in"),
    value: Schema.Array(WebhookFilterListValue).check(Schema.isMinLength(1)),
  }),
  Schema.Struct({ path: WebhookFilterPath, op: Schema.Literal("exists") }),
]).annotate({
  description:
    "Path: `headers.x-event` or `body.action`. String compare. Objects pass only 'exists'. A `[]` segment matches any array item. `notEquals` passes only if no item equals.",
});
export type ScheduledTaskWebhookFilter = typeof ScheduledTaskWebhookFilter.Type;
export type ScheduledTaskWebhookFilterOp = ScheduledTaskWebhookFilter["op"];

const ScheduledTaskWebhookFilters = Schema.Array(ScheduledTaskWebhookFilter)
  .check(Schema.isMaxLength(MAX_WEBHOOK_FILTERS))
  .annotate({
    description: "All must match. Max 16. Omitted: keep stored. [] clears.",
  });

const ScheduledTaskWebhookSchedule = Schema.Struct({
  type: Schema.Literal("webhook"),
  signature: Schema.NullOr(ScheduledTaskWebhookSignature),
  dedupe: Schema.optional(ScheduledTaskWebhookDedupe),
  filters: Schema.optional(ScheduledTaskWebhookFilters),
}).annotate({
  description: "Run on each webhook request.",
});

const ScheduledTaskUpsertWebhookSchedule = Schema.Struct({
  type: Schema.Literal("webhook"),
  signature: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        ...ScheduledTaskWebhookSignatureFields,
        secret: Schema.optional(TrimmedNonEmptyString).annotate({
          description: "Default: stored secret.",
        }),
        secretRef: Schema.optional(SecretRef).annotate({
          description: "From `request_secret`. Instead of `secret`. Spent by this save.",
        }),
      }),
    ),
  ).annotate({
    description: "Omit for URL token only.",
  }),
  dedupe: Schema.optional(ScheduledTaskWebhookDedupe),
  filters: Schema.optional(ScheduledTaskWebhookFilters),
}).annotate({
  description:
    "Run per webhook request. Prompt can use {{body.path}}, {{headers.name}}, {{query.name}}, {{body}}, {{request}}.",
});

export const ScheduledTaskEventKind = Schema.Literals([
  "run_ended",
  "thread_created",
  "thread_settled",
  "channel_post",
]);
export type ScheduledTaskEventKind = typeof ScheduledTaskEventKind.Type;
/** The kinds agents' scheduling tool offers; a channel post trigger is set up in the editor. */
const ScheduledTaskAgentEventKind = Schema.Literals([
  "run_ended",
  "thread_created",
  "thread_settled",
]);

export const MAX_EVENT_FILTER_THREADS = 50;
export const MAX_DISABLED_THREADS = 200;
export const DEFAULT_EVENT_MAX_RUNS_PER_HOUR = 12;
export const DEFAULT_RUN_ENDED_COOLDOWN_SECONDS = 60;

const ScheduledTaskEventScheduleFields = {
  type: Schema.Literal("event"),
  event: ScheduledTaskEventKind,
  projectId: Schema.optional(ProjectId).annotate({ description: "Only threads in this project." }),
  projectIds: Schema.optional(Schema.Array(ProjectId).check(Schema.isMinLength(1))).annotate({
    description: "Only threads in these projects. Takes precedence over projectId.",
  }),
  threadIds: Schema.optional(
    Schema.Array(ThreadId).check(Schema.isMaxLength(MAX_EVENT_FILTER_THREADS)),
  ).annotate({ description: "Only these threads." }),
  includeDescendants: Schema.optional(Schema.Boolean).annotate({
    description: "Also their forks, subagents and delegated threads.",
  }),
  cooldownSeconds: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 86_400 })),
  ).annotate({
    description:
      "Min seconds between runs per thread; later events wait. Default 60 for run_ended, else 0.",
  }),
  coalesceSeconds: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3600 })),
  ).annotate({
    description: "Wait this long after the first event, then run once with the latest.",
  }),
};

const SCHEDULED_TASK_EVENT_SCHEDULE_ANNOTATIONS = {
  description:
    "Run on a server event; the prompt gets it appended. The task's own turns and threads never trigger it.",
};

export const MAX_EVENT_EVERY_TURNS = 1000;
export const MAX_EVENT_CONTEXT_PERCENT = 99;
export const MAX_EVENT_TOOL_NAME_LENGTH = 128;

/**
 * An event trigger as agents' scheduling tool offers it. It lacks `everyTurns`, `contextPercent`,
 * `unlessToolUsed` and the channel post trigger, so that tool's schema stays as it was; a save
 * without them keeps the stored settings.
 */
const ScheduledTaskAgentEventSchedule = Schema.Struct({
  ...ScheduledTaskEventScheduleFields,
  event: ScheduledTaskAgentEventKind,
}).annotate(SCHEDULED_TASK_EVENT_SCHEDULE_ANNOTATIONS);

export const ScheduledTaskEventSchedule = Schema.Struct({
  ...ScheduledTaskEventScheduleFields,
  channelId: Schema.optional(ChannelId).annotate({
    description: "channel_post only, and required there: the channel whose posts run the task.",
  }),
  /**
   * channel_post only: also run when a sender repeats a linked report that the feed folded into
   * an earlier post. Omitted on save keeps the stored setting; false turns it off.
   */
  wakeOnRepeats: Schema.optional(Schema.Boolean),
  /**
   * channel_post only: makes this the thread that listens to its channel, of which a channel has
   * one. It hears every post, or only messages addressed to the owner's feed name, and a sender's
   * follow-up answers and the owner's answers under its own posts. Omitted on save keeps the
   * stored setting.
   */
  listen: Schema.optional(Schema.Literals(["addressed", "every"])),
  everyTurns: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_EVENT_EVERY_TURNS })),
  ).annotate({
    description:
      "run_ended only: run on every Nth turn end, counted across all matching threads. Omitted on save: keep the stored setting. 1: every turn.",
  }),
  contextPercent: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: MAX_EVENT_CONTEXT_PERCENT })),
  ).annotate({
    description:
      "run_ended only: run when a turn ends with the thread's context usage at or above this percent, once until usage drops below it again. Omitted on save: keep the stored setting. 0: off.",
  }),
  unlessToolUsed: Schema.optional(
    TrimmedString.check(Schema.isMaxLength(MAX_EVENT_TOOL_NAME_LENGTH)),
  ).annotate({
    description:
      "run_ended only: skip a run when the triggering thread called this tool since the rule last fired or skipped there. Matches the bare tool name, so question_ask matches mcp__weave__question_ask. Omitted on save: keep the stored setting. Empty: off.",
  }),
}).annotate(SCHEDULED_TASK_EVENT_SCHEDULE_ANNOTATIONS);
export type ScheduledTaskEventSchedule = typeof ScheduledTaskEventSchedule.Type;

/** Projects whose threads can trigger the automation. An empty list matches all projects. */
export function scheduledTaskEventProjectIds(
  schedule: Pick<ScheduledTaskEventSchedule, "projectId" | "projectIds">,
): ReadonlyArray<ProjectId> {
  return schedule.projectIds ?? (schedule.projectId === undefined ? [] : [schedule.projectId]);
}

/** Whether a thread's project matches the event trigger's project filter. */
export function scheduledTaskEventMatchesProject(
  schedule: Pick<ScheduledTaskEventSchedule, "projectId" | "projectIds">,
  projectId: string | null,
): boolean {
  const projects = scheduledTaskEventProjectIds(schedule);
  return projects.length === 0 || projects.some((id) => id === projectId);
}

/** Accept legacy sub-minute schedules so users can still manage them. */
export const ScheduledTaskSchedule = Schema.Union([
  ScheduledTaskIntervalSchedule,
  ScheduledTaskFixedTimeSchedule,
  ScheduledTaskCronSchedule,
  ScheduledTaskOnceSchedule,
  ScheduledTaskWebhookSchedule,
  ScheduledTaskEventSchedule,
]);
export type ScheduledTaskSchedule = typeof ScheduledTaskSchedule.Type;

const ScheduledTaskUpsertIntervalFields = {
  type: Schema.Literal("interval"),
  idleCheckin: Schema.optional(Schema.Literal(true)),
  ...CheckinFields,
  everyMs: ScheduledTaskIntervalMs.check(
    Schema.isGreaterThanOrEqualTo(MIN_SCHEDULED_TASK_INTERVAL_MS),
  ).annotate({
    description: "Min 60000.",
  }),
};

const ScheduledTaskUpsertIntervalSchedule = Schema.Struct({
  ...ScheduledTaskUpsertIntervalFields,
  ...WakeWhenFields,
});

export const ScheduledTaskUpsertSchedule = Schema.Union([
  ScheduledTaskUpsertIntervalSchedule,
  ScheduledTaskFixedTimeSchedule,
  ScheduledTaskCronSchedule,
  ScheduledTaskOnceSchedule,
  ScheduledTaskUpsertWebhookSchedule,
  ScheduledTaskEventSchedule,
]);
export type ScheduledTaskUpsertSchedule = typeof ScheduledTaskUpsertSchedule.Type;

/**
 * The triggers agents' scheduling tool accepts: every one but the counted turn trigger and waits,
 * which are wakes that agents set with their own tool.
 */
export const ScheduledTaskAgentUpsertSchedule = Schema.Union([
  Schema.Struct(ScheduledTaskUpsertIntervalFields),
  ScheduledTaskFixedTimeSchedule,
  ScheduledTaskCronSchedule,
  ScheduledTaskOnceSchedule,
  ScheduledTaskUpsertWebhookSchedule,
  ScheduledTaskAgentEventSchedule,
]);

export const ScheduledTaskRunStatus = Schema.Literals([
  "never",
  "running",
  "succeeded",
  "failed",
  "skipped",
]);
export type ScheduledTaskRunStatus = typeof ScheduledTaskRunStatus.Type;

export const ScheduledTaskWebhookEndpoint = Schema.Struct({
  path: TrimmedNonEmptyString,
  /** The retired public URL; mobile builds from before its removal require the key. */
  url: RetiredKey(null),
  hasSecret: Schema.Boolean,
});
export type ScheduledTaskWebhookEndpoint = typeof ScheduledTaskWebhookEndpoint.Type;

/**
 * Where runs go. One-thread modes launch their thread on the first run and keep it; `fresh_session`
 * starts each later run in a new provider session there. `triggering_thread`, for event triggers
 * only, queues each run's prompt as a message in the thread whose event fired it.
 */
export const ScheduledTaskThreadMode = Schema.Literals([
  "new_thread",
  "continue",
  "fresh_session",
  "triggering_thread",
]);
export type ScheduledTaskThreadMode = typeof ScheduledTaskThreadMode.Type;

/** Servers before thread modes omit it; their bound tasks continue the conversation. */
export function scheduledTaskThreadMode(
  task: Pick<ScheduledTask, "threadId" | "threadMode">,
): ScheduledTaskThreadMode {
  return task.threadMode ?? (task.threadId === null ? "new_thread" : "continue");
}

/** Runs one of the user's scripts, without a model. Clients that predate it leave the task out. */
export const ScheduledTaskScriptAgent = Schema.Struct({
  type: Schema.Literal("script"),
  path: TrimmedNonEmptyString.check(Schema.isMaxLength(4_096)),
  /** What happens with the result, and when. An empty list only keeps the run's history. */
  afterwards: Schema.Array(
    Schema.Struct({
      do: Schema.Literal("post"),
      channelId: ChannelId,
      when: Schema.Struct({ type: Schema.Literal("always") }),
    }),
  ).check(Schema.isMaxLength(1)),
});
export type ScheduledTaskScriptAgent = typeof ScheduledTaskScriptAgent.Type;

/** What a run does. Absent means `turn`: send the prompt to an agent. */
export const ScheduledTaskAgent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("turn") }),
  ScheduledTaskReviewAgent,
  ScheduledTaskScriptAgent,
]);
export type ScheduledTaskAgent = typeof ScheduledTaskAgent.Type;
export const ScheduledTaskModelRef = Schema.Struct({
  instanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
});
export type ScheduledTaskModelRef = typeof ScheduledTaskModelRef.Type;

export const MAX_GRANT_SUBAGENTS = 10;

/**
 * What an automation's thread may do, including turns a user starts there. Absent: no limits.
 * Each limit counts per run (one turn) of that thread, with its delegated tasks.
 */
export const ScheduledTaskGrant = Schema.Struct({
  /** Default true: agents may call `weave_notify`. */
  notify: Schema.optional(Schema.Boolean),
  subagents: Schema.optional(
    Schema.Struct({
      max: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: MAX_GRANT_SUBAGENTS })),
      /** Empty: only the automation's own model. */
      models: Schema.Array(ScheduledTaskModelRef).check(Schema.isMaxLength(8)),
    }),
  ),
  budget: Schema.optional(
    Schema.Struct({
      maxCostUsd: Schema.optional(
        Schema.Number.check(Schema.isBetween({ minimum: 0.01, maximum: 50 })),
      ),
      maxTokens: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))),
    }),
  ),
  /** Event tasks default to 12; others have no cap unless set. */
  maxRunsPerHour: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 120 }))),
});
export type ScheduledTaskGrant = typeof ScheduledTaskGrant.Type;

/** The script an automation runs, or null when it runs an agent. */
export function scriptAutomationOf(
  task: { readonly agent?: ScheduledTaskAgent | undefined } | null | undefined,
): ScheduledTaskScriptAgent | null {
  return task?.agent?.type === "script" ? task.agent : null;
}

/**
 * What a script automation holds where a task must have a prompt, a project and a model. Nothing
 * reads them: ask `scriptAutomationOf` first.
 */
export function scriptAutomationPlaceholders(script: ScheduledTaskScriptAgent) {
  return {
    prompt: script.path,
    projectId: ProjectId.make("script"),
    threadId: null,
    threadMode: "new_thread" as const,
    workspaceStrategy: { type: "root" as const },
    modelSelection: { instanceId: ProviderInstanceId.make("script"), model: "none" },
    runtimeMode: "approval-required" as const,
    interactionMode: "default" as const,
  };
}

/** Why the automation's cost limit can't be checked for certain, or null when it can. */
export function costLimitNotice(
  task: Pick<ScheduledTask, "costLimitUnpricedModels">,
): string | null {
  const models = task.costLimitUnpricedModels ?? [];
  return models.length === 0
    ? null
    : `The cost limit can't be checked for certain: there is no saved price for ${models.join(", ")}, so a run may stop late or not at all. A token limit always counts. Refresh on the usage page updates the prices.`;
}

export function scheduledTaskMaxRunsPerHour(
  task: Pick<ScheduledTask, "grant" | "schedule">,
): number | null {
  return (
    task.grant?.maxRunsPerHour ??
    (task.schedule.type === "event" ? DEFAULT_EVENT_MAX_RUNS_PER_HOUR : null)
  );
}

/**
 * A message the user wrote and scheduled for later. It is stored as a wake on its thread, so it
 * sends once and clients that predate scheduled messages list and cancel it as one.
 */
export const ScheduledTaskMessage = Schema.Struct({
  text: Schema.String,
  attachments: Schema.Array(ChatAttachment),
  context: Schema.optional(OrchestrationMessageContext),
});
export type ScheduledTaskMessage = typeof ScheduledTaskMessage.Type;

export const SCHEDULED_MESSAGE_TITLE = "Scheduled message";
const SCHEDULED_MESSAGE_PREVIEW_CHARS = 200;

/** The start of a scheduled message's text, bounded for summaries every client receives. */
export function scheduledMessagePreview(message: Pick<ScheduledTaskMessage, "text">): string {
  const text = message.text.trim();
  return text.length > SCHEDULED_MESSAGE_PREVIEW_CHARS
    ? `${text.slice(0, SCHEDULED_MESSAGE_PREVIEW_CHARS - 1)}…`
    : text;
}

export const ScheduledTask = Schema.Struct({
  id: ScheduledTaskId,
  title: TrimmedNonEmptyString,
  prompt: TrimmedNonEmptyString,
  enabled: Schema.Boolean,
  schedule: ScheduledTaskSchedule,
  projectId: ProjectId,
  threadId: Schema.NullOr(ThreadId),
  threadMode: Schema.optional(ScheduledTaskThreadMode),
  workspaceStrategy: OrchestrationV2ThreadLaunchWorkspaceStrategy,
  modelSelection: ModelSelection,
  agent: Schema.optional(ScheduledTaskAgent),
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  createdBy: OrchestrationV2Actor,
  creationSource: OrchestrationV2CreationSource,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  nextRunAt: Schema.NullOr(IsoDateTime),
  lastRunAt: Schema.NullOr(IsoDateTime),
  lastRunStatus: ScheduledTaskRunStatus,
  lastRunError: Schema.NullOr(Schema.String),
  runCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  /** When the latest recorded run ended, so clients know to refetch its history. */
  lastRunEndedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  /** Turns counted toward an every-N-turns trigger since it last fired. */
  turnCount: Schema.optional(NonNegativeInt),
  /** Threads where this automation is switched off; its events there queue no runs. */
  disabledThreadIds: Schema.optional(
    Schema.Array(ThreadId).check(Schema.isMaxLength(MAX_DISABLED_THREADS)),
  ),
  grant: Schema.optional(ScheduledTaskGrant),
  /**
   * Models this automation may use that the server has no price for, sent only with a cost limit:
   * that limit can miss their work. Computed on read, never stored.
   */
  costLimitUnpricedModels: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  /**
   * An agent's one-off wake on its own thread, not an automation: it is deleted once it fires and
   * stays out of automation lists. Absent: an automation.
   */
  wake: Schema.optional(Schema.Boolean),
  /** Set on a user's scheduled message, which is also a `wake`. */
  message: Schema.optional(ScheduledTaskMessage),
  webhook: Schema.optional(ScheduledTaskWebhookEndpoint),
  /** Why the task cannot run regardless of `enabled`, such as a managed policy refusing webhooks. */
  blockedByPolicy: Schema.optionalKey(Schema.String),
});
export type ScheduledTask = typeof ScheduledTask.Type;

export const ScheduledTaskListInput = Schema.Struct({});
export type ScheduledTaskListInput = typeof ScheduledTaskListInput.Type;

export const ScheduledTaskListResult = Schema.Struct({
  tasks: ForwardCompatibleArray(ScheduledTask),
  /** The server's IANA zone for fixed-time schedules. Absent from older servers. */
  timeZone: Schema.optional(TrimmedNonEmptyString),
});
export type ScheduledTaskListResult = typeof ScheduledTaskListResult.Type;

/**
 * What a thread view needs to name the automations that reach it and when they fire next, without
 * each task's prompt or run history. The full record comes from `scheduledTasks.subscribe`.
 */
export const ScheduledTaskSummary = Schema.Struct({
  id: ScheduledTaskId,
  title: TrimmedNonEmptyString,
  /** The thread the task sends to; null for a task that starts a new thread each run. */
  threadId: Schema.NullOr(ThreadId),
  enabled: Schema.Boolean,
  /** Its trigger, so a thread view can tell which event rules reach it. Absent from older servers. */
  schedule: Schema.optional(ScheduledTaskSchedule),
  nextRunAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  turnCount: Schema.optional(NonNegativeInt),
  disabledThreadIds: Schema.optional(
    Schema.Array(ThreadId).check(Schema.isMaxLength(MAX_DISABLED_THREADS)),
  ),
  wake: Schema.optional(Schema.Boolean),
  /** Why a wake could not fire. It stays, with this error, until it is cancelled. */
  wakeError: Schema.optional(Schema.String),
  /** A user's scheduled message: its text's start and how many files it carries. */
  message: Schema.optional(
    Schema.Struct({ preview: Schema.String, attachmentCount: NonNegativeInt }),
  ),
});
export type ScheduledTaskSummary = typeof ScheduledTaskSummary.Type;

export const ScheduledTaskSummaryListResult = Schema.Struct({
  tasks: ForwardCompatibleArray(ScheduledTaskSummary),
});
export type ScheduledTaskSummaryListResult = typeof ScheduledTaskSummaryListResult.Type;

export const ScheduledTaskUpsertInput = Schema.Struct({
  id: Schema.optional(ScheduledTaskId),
  requireExisting: Schema.optional(Schema.Boolean).annotate({
    description: "Reject the save if the task no longer exists, for edits from a client form.",
  }),
  commandId: Schema.optional(CommandId),
  title: TrimmedNonEmptyString,
  prompt: TrimmedNonEmptyString,
  enabled: Schema.Boolean,
  schedule: ScheduledTaskUpsertSchedule,
  projectId: ProjectId,
  threadId: Schema.optional(Schema.NullOr(ThreadId)),
  /** The profile open in the client, for a new task without a thread. Later edits keep the first. */
  homeProfileId: Schema.optionalKey(ProfileId),
  /** Clears the stored destination when the edit supplies no replacement thread. */
  detachFromThread: Schema.optional(Schema.Boolean),
  /** Omitted: keep the stored mode, or derive it from `threadId` for a new or rebound task. */
  threadMode: Schema.optional(ScheduledTaskThreadMode),
  workspaceStrategy: OrchestrationV2ThreadLaunchWorkspaceStrategy,
  modelSelection: ModelSelection,
  /** Omitted: keep the stored agent. */
  agent: Schema.optional(ScheduledTaskAgent),
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  /** Omitted: keep the stored grant. Null: remove it. */
  grant: Schema.optional(Schema.NullOr(ScheduledTaskGrant)),
  /** Schedules this message, once, in `threadId`. A scheduled message cannot be edited in place. */
  message: Schema.optional(ScheduledTaskMessage),
  createdBy: Schema.optional(OrchestrationV2Actor),
  creationSource: Schema.optional(OrchestrationV2CreationSource),
});
export type ScheduledTaskUpsertInput = typeof ScheduledTaskUpsertInput.Type;

export const ScheduledTaskSetEnabledInput = Schema.Struct({
  id: ScheduledTaskId,
  enabled: Schema.Boolean,
});
export type ScheduledTaskSetEnabledInput = typeof ScheduledTaskSetEnabledInput.Type;

export const ScheduledTaskSetThreadEnabledInput = Schema.Struct({
  id: ScheduledTaskId,
  threadId: ThreadId,
  enabled: Schema.Boolean,
});
export type ScheduledTaskSetThreadEnabledInput = typeof ScheduledTaskSetThreadEnabledInput.Type;

export const ScheduledTaskDeleteInput = Schema.Struct({
  id: ScheduledTaskId,
});
export type ScheduledTaskDeleteInput = typeof ScheduledTaskDeleteInput.Type;

export const ScheduledTaskRunNowInput = Schema.Struct({
  id: ScheduledTaskId,
});
export type ScheduledTaskRunNowInput = typeof ScheduledTaskRunNowInput.Type;

export const ScheduledTaskRotateWebhookTokenInput = Schema.Struct({
  id: ScheduledTaskId,
});
export type ScheduledTaskRotateWebhookTokenInput = typeof ScheduledTaskRotateWebhookTokenInput.Type;

export const ScheduledTaskWebhookDeliveryId = TrimmedNonEmptyString.pipe(
  Schema.brand("ScheduledTaskWebhookDeliveryId"),
);
export type ScheduledTaskWebhookDeliveryId = typeof ScheduledTaskWebhookDeliveryId.Type;

export const ScheduledTaskWebhookDeliveryOutcome = Schema.Literals([
  "accepted",
  "dispatch_failed",
  "duplicate",
  "coalesced",
  "rejected_signature",
  "disabled",
  "rate_limited",
  "expired",
  "filtered",
]);
export type ScheduledTaskWebhookDeliveryOutcome = typeof ScheduledTaskWebhookDeliveryOutcome.Type;

export const ScheduledTaskWebhookDeliverySummary = Schema.Struct({
  id: ScheduledTaskWebhookDeliveryId,
  taskId: ScheduledTaskId,
  receivedAt: IsoDateTime,
  method: TrimmedNonEmptyString,
  contentType: Schema.NullOr(Schema.String),
  bodyBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  // Any string, so an outcome added later doesn't break a client's whole list.
  outcome: Schema.Union([ScheduledTaskWebhookDeliveryOutcome, Schema.String]),
  signatureVerified: Schema.Boolean,
  pendingWindow: Schema.optional(Schema.Boolean),
  missingFields: Schema.Array(Schema.String),
  error: Schema.NullOr(Schema.String),
});
export type ScheduledTaskWebhookDeliverySummary = typeof ScheduledTaskWebhookDeliverySummary.Type;

export const ScheduledTaskWebhookDelivery = Schema.Struct({
  ...ScheduledTaskWebhookDeliverySummary.fields,
  query: Schema.String,
  headers: Schema.Record(Schema.String, Schema.String),
  body: Schema.String,
  bodyTruncated: Schema.Boolean,
  renderedPrompt: Schema.NullOr(Schema.String),
});
export type ScheduledTaskWebhookDelivery = typeof ScheduledTaskWebhookDelivery.Type;

export const ScheduledTaskListWebhookDeliveriesInput = Schema.Struct({
  id: ScheduledTaskId,
  /**
   * Sent by clients that decode any outcome. Shipped clients decode a closed
   * list and fail on the whole response, so without it the server leaves out
   * rows with outcomes they don't know.
   */
  acceptAnyOutcome: Schema.optional(Schema.Boolean),
});
export type ScheduledTaskListWebhookDeliveriesInput =
  typeof ScheduledTaskListWebhookDeliveriesInput.Type;

export const ScheduledTaskListWebhookDeliveriesResult = Schema.Struct({
  deliveries: Schema.Array(ScheduledTaskWebhookDeliverySummary),
});
export type ScheduledTaskListWebhookDeliveriesResult =
  typeof ScheduledTaskListWebhookDeliveriesResult.Type;

export const ScheduledTaskGetWebhookDeliveryInput = Schema.Struct({
  id: ScheduledTaskId,
  deliveryId: ScheduledTaskWebhookDeliveryId,
  acceptAnyOutcome: Schema.optional(Schema.Boolean),
});
export type ScheduledTaskGetWebhookDeliveryInput = typeof ScheduledTaskGetWebhookDeliveryInput.Type;

export const ScheduledTaskGetWebhookDeliveryResult = Schema.Struct({
  delivery: ScheduledTaskWebhookDelivery,
});
export type ScheduledTaskGetWebhookDeliveryResult =
  typeof ScheduledTaskGetWebhookDeliveryResult.Type;

export const ScheduledTaskRunId = TrimmedNonEmptyString.pipe(Schema.brand("ScheduledTaskRunId"));
export type ScheduledTaskRunId = typeof ScheduledTaskRunId.Type;

export const ScheduledTaskRunOutcome = Schema.Literals([
  "running",
  "quiet",
  /** A script's good run. */
  "succeeded",
  "notified",
  "suppressed",
  "failed",
  "skipped",
  "budget_stopped",
  "capped",
]);
export type ScheduledTaskRunOutcome = typeof ScheduledTaskRunOutcome.Type;

/** One firing of an automation. Open string unions so later outcomes and triggers decode. */
export const ScheduledTaskRun = Schema.Struct({
  id: ScheduledTaskRunId,
  taskId: ScheduledTaskId,
  startedAt: IsoDateTime,
  endedAt: Schema.NullOr(IsoDateTime),
  status: Schema.Union([ScheduledTaskRunOutcome, Schema.String]),
  trigger: Schema.Struct({
    type: Schema.Union([
      Schema.Literals(["schedule", "webhook", "event", "manual", "agent"]),
      Schema.String,
    ]),
    summary: Schema.String,
  }),
  /** The thread to open: the run's own thread, or the bound thread. */
  threadId: Schema.NullOr(ThreadId),
  /** The run's prompt message inside that thread. */
  messageId: Schema.NullOr(MessageId),
  /** The main agent's tokens, and the price of its turns whose provider reported one. */
  tokens: Schema.optional(NonNegativeInt),
  costUsd: Schema.optional(Schema.Number.check(Schema.isFinite())),
  /**
   * Native subagents' and compaction's tokens, and every estimated price: theirs, and that of main
   * turns priced from their tokens. The ledger gives no cache split or model for subagents, so the
   * main agent's cache share and the run's subagent model apply.
   */
  otherTokens: Schema.optional(NonNegativeInt),
  otherCostUsdEstimate: Schema.optional(Schema.Number.check(Schema.isFinite())),
  subagents: Schema.optional(NonNegativeInt),
  /** Consecutive skipped check-ins this row stands for, from `startedAt` to `endedAt`. */
  skipCount: Schema.optional(NonNegativeInt),
  notifications: Schema.Array(TrimmedNonEmptyString),
  error: Schema.NullOr(Schema.String),
});
export type ScheduledTaskRun = typeof ScheduledTaskRun.Type;

export const ScheduledTaskListRunsInput = Schema.Struct({
  id: Schema.optional(ScheduledTaskId),
  /** A run id from the previous page; returns the runs that started before it. */
  before: Schema.optional(ScheduledTaskRunId),
});
export type ScheduledTaskListRunsInput = typeof ScheduledTaskListRunsInput.Type;

export const ScheduledTaskListRunsResult = Schema.Struct({
  runs: ForwardCompatibleArray(ScheduledTaskRun),
  hasMore: Schema.Boolean,
});
export type ScheduledTaskListRunsResult = typeof ScheduledTaskListRunsResult.Type;

export const ScheduledTaskMutationResult = Schema.Struct({
  task: ScheduledTask,
});
export type ScheduledTaskMutationResult = typeof ScheduledTaskMutationResult.Type;

export const ScheduledTaskDeleteResult = Schema.Struct({
  id: ScheduledTaskId,
  /** A deleted scheduled message's content, so a client can return it to the composer. */
  message: Schema.optional(ScheduledTaskMessage),
});
export type ScheduledTaskDeleteResult = typeof ScheduledTaskDeleteResult.Type;

export const ScheduledTaskRunNowResult = Schema.Struct({
  task: ScheduledTask,
});
export type ScheduledTaskRunNowResult = typeof ScheduledTaskRunNowResult.Type;

export class ScheduledTaskError extends Schema.TaggedError<ScheduledTaskError>()(
  "ScheduledTaskError",
  {
    message: Schema.String,
    taskId: Schema.optional(ScheduledTaskId),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

/** Thread and task wakes fire on orchestration events instead of polling at `everyMs`. */
export function isEventDrivenWake(schedule: ScheduledTaskSchedule): boolean {
  const wake = schedule.type === "interval" ? schedule.wakeWhen : undefined;
  return wake !== undefined && wake.type !== "git_landed";
}

const EVENT_LABELS: Record<ScheduledTaskEventKind, string> = {
  run_ended: "When a turn ends",
  thread_created: "When a thread is created",
  thread_settled: "When a thread settles",
  channel_post: "When a post arrives in a channel",
};

export function eventCooldownSeconds(schedule: ScheduledTaskEventSchedule): number {
  return (
    schedule.cooldownSeconds ??
    (schedule.event === "run_ended" ? DEFAULT_RUN_ENDED_COOLDOWN_SECONDS : 0)
  );
}

export function scheduledTaskEventLabel(schedule: ScheduledTaskEventSchedule): string {
  if (schedule.event === "run_ended" && (schedule.contextPercent ?? 0) > 0) {
    return `When context reaches ${schedule.contextPercent}%`;
  }
  if (schedule.event === "run_ended" && (schedule.everyTurns ?? 1) > 1) {
    return `Every ${schedule.everyTurns} turns`;
  }
  return EVENT_LABELS[schedule.event];
}

/** Describe the condition attached to a one-shot scheduled wake. */
export function scheduledWakeLabel(schedule: ScheduledTaskSchedule): string | null {
  const wake = schedule.type === "interval" ? schedule.wakeWhen : undefined;
  if (wake === undefined) return null;
  if (wake.type === "thread_finished") return `When thread ${wake.threadId} finishes`;
  if (wake.type === "task_finished") return `When task ${wake.task} finishes`;
  return `When ${wake.ref} lands on ${wake.main ?? "main"} in ${wake.repoPath}`;
}
