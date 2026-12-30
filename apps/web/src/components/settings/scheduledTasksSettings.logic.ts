import {
  isListedThreadLineage,
  isScheduledTaskCronExpression,
  isWebhookDedupeTemplate,
  scheduledTaskEventLabel,
  scheduledTaskEventProjectIds,
  scheduledWakeLabel,
  type ScheduledTaskEventKind,
  ChannelId,
  scriptAutomationOf,
  type ScheduledTaskScriptAgent,
} from "@weave/contracts";
import {
  EnvironmentId,
  MAX_EVENT_CONTEXT_PERCENT,
  MAX_EVENT_EVERY_TURNS,
  MAX_EVENT_FILTER_THREADS,
  MAX_GRANT_SUBAGENTS,
  type ProjectId,
  ScheduledTaskId,
  type ScheduledTask,
  type ScheduledTaskGrant,
  type ScheduledTaskSchedule,
  type ScheduledTaskThreadMode,
  type ScheduledTaskUpsertSchedule,
  scheduledTaskThreadMode,
  type ModelSelection,
  type RuntimeMode,
  type ProviderInteractionMode,
  type ServerSettings,
  type ThreadId,
} from "@weave/contracts";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import {
  parseWebhookFilterDrafts,
  webhookFilterDrafts,
  webhookFilterDraftsChanged,
  type WebhookFilterDraft,
} from "@weave/client-runtime/scheduled-task-webhook";
import { listsAsAutomation } from "@weave/client-runtime/automations";
import { scheduleTimeZoneLabel } from "@weave/client-runtime/scheduled-task-time-zone";

import {
  resolveProjectSettings,
  type LegacyProjectSettingsFields,
} from "@weave/shared/projectSettings";
import { firstReadyAgentSelection } from "@weave/shared/firstReadyAgent";
import type { ProviderInstanceEntry } from "../../providerInstances";

import type { ResolvedSettingsScope } from "./settingsScope";
import { reviewDraftFromAgent, type ReviewDraft } from "./reviewAgentDraft.logic";

export const WEEKDAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

const HOUR_MS = 3_600_000;

const ONCE_FORMATTER = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

/** "Every hour", "Every 2 hours", "Every 90 min". */
export function intervalLabel(everyMs: number): string {
  const hours = everyMs / HOUR_MS;
  if (Number.isInteger(hours)) return hours === 1 ? "Every hour" : `Every ${hours} hours`;
  const minutes = everyMs / 60_000;
  return Number.isInteger(minutes)
    ? `Every ${minutes} min`
    : `Every ${Math.round(everyMs / 1000)} sec`;
}

export function scheduleLabel(
  schedule: ScheduledTaskSchedule,
  timeZone?: string,
  runAt?: string | null,
): string {
  const wake = scheduledWakeLabel(schedule);
  if (wake !== null) return wake;
  if (schedule.type === "webhook") return "On webhook";
  if (schedule.type === "event") return scheduledTaskEventLabel(schedule);
  if (schedule.type === "cron") return `Cron ${schedule.expression}`;
  if (schedule.type === "once") return `Once, ${ONCE_FORMATTER.format(new Date(schedule.runAt))}`;
  if (schedule.type === "interval") {
    if (schedule.idleCheckin) return "Idle work check-in · after 30 min idle";
    return intervalLabel(schedule.everyMs);
  }
  const weekdays = schedule.weekdays ?? [];
  const days =
    weekdays.length === 0
      ? "Daily"
      : weekdays.length === 5 && weekdays.every((day) => day >= 1 && day <= 5)
        ? "Weekdays"
        : weekdays.map((day) => WEEKDAY_LABELS[day]).join(", ");
  const zone = scheduleTimeZoneLabel(timeZone, runAt);
  return `${days} at ${schedule.timeOfDay}${zone === undefined ? "" : ` ${zone}`}`;
}

export function matchesScheduledTaskScope(
  scope: ResolvedSettingsScope,
  environmentId: EnvironmentId,
  projectId: ProjectId,
): boolean {
  if (scope.kind === "unavailable" || !scope.environmentIds.includes(environmentId)) return false;
  if (scope.kind === "project" || scope.kind === "checkout") {
    return scope.members.some(
      (member) => member.environmentId === environmentId && member.id === projectId,
    );
  }
  return true;
}

/** A task these settings list: an automation in scope. An agent's wake belongs to its thread. */
export function listsScheduledTask(
  scope: ResolvedSettingsScope,
  environmentId: EnvironmentId,
  task: { readonly projectId: ProjectId; readonly wake?: boolean | undefined },
): boolean {
  return listsAsAutomation(task) && matchesScheduledTaskScope(scope, environmentId, task.projectId);
}

export function validateScheduledTasksSearch(raw: Record<string, unknown>) {
  return {
    ...(typeof raw.environmentId === "string" && raw.environmentId.trim()
      ? { environmentId: EnvironmentId.make(raw.environmentId) }
      : {}),
    ...(typeof raw.taskId === "string" && raw.taskId.trim()
      ? { taskId: ScheduledTaskId.make(raw.taskId) }
      : {}),
    ...(raw.new === true || raw.new === "true" ? { new: true as const } : {}),
  };
}

/** Fields a new automation's editor can start from, such as a starter's trigger or a template. */
export type ScheduledTaskDraftPreset = Partial<
  Pick<
    DraftState,
    | "title"
    | "prompt"
    | "scheduleMode"
    | "eventKind"
    | "eventChannelId"
    | "eventCooldownSeconds"
    | "eventEveryTurns"
    | "eventContextPercent"
    | "eventUnlessToolUsed"
    | "eventProjectIds"
    | "timeOfDay"
    | "weekdays"
    | "threadId"
    | "threadMode"
  >
>;

export type ScheduleMode =
  | "fixed"
  | "once"
  | "cron"
  | "interval"
  | "webhook"
  | "idle_checkin"
  | "event";
export type WorkspaceMode = "root" | "worktree" | "existing_worktree";

export interface ScriptDraft {
  readonly path: string;
  /** The feed that keeps its post; empty for none. */
  readonly channelId: string;
}

export function scriptAgentFromDraft({ path, channelId }: ScriptDraft): ScheduledTaskScriptAgent {
  return {
    type: "script",
    path,
    afterwards: channelId
      ? [{ do: "post", channelId: ChannelId.make(channelId), when: { type: "always" } }]
      : [],
  };
}

export interface DraftState {
  readonly editingId: string | null;
  readonly title: string;
  readonly prompt: string;
  readonly enabled: boolean;
  readonly scheduleMode: ScheduleMode;
  readonly intervalCount: string;
  readonly intervalUnit: "minutes" | "hours";
  readonly intervalOptions?: Pick<
    Extract<ScheduledTaskUpsertSchedule, { type: "interval" }>,
    "wakeWhen" | "checkin" | "alwaysRun"
  >;
  readonly timeOfDay: string;
  readonly cronExpression?: string;
  /** Local date and time as a `datetime-local` input value, such as 2026-11-02T15:00. */
  readonly runAt: string;
  /** The stored ISO run time, sent back unchanged when the field was not edited. */
  readonly savedRunAt: string;
  readonly weekdays: ReadonlySet<number>;
  readonly projectId: string;
  readonly threadId: string;
  readonly detachFromThread?: boolean;
  readonly threadMode: ScheduledTaskThreadMode;
  readonly workspaceMode: WorkspaceMode;
  readonly baseRef: string;
  readonly startFromOrigin: boolean;
  readonly existingWorktreePath: string;
  readonly modelKey: string;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  /** Retain the source selection's provider options when the picker leaves instanceId:model unchanged. */
  readonly baseModelSelection: ModelSelection | null;
  readonly signatureEnabled: boolean;
  readonly signatureHeader: string;
  readonly signatureEncoding: "hex" | "base64";
  readonly signaturePrefix: string;
  /** Write-only: empty keeps the secret already stored on the server. */
  readonly signatureSecret: string;
  readonly replayKey: string;
  readonly coalesceKey: string;
  readonly coalesceWindowSeconds: string;
  readonly filters: ReadonlyArray<WebhookFilterDraft>;
  /** The filter rows the form opened with. */
  readonly savedFilters: ReadonlyArray<WebhookFilterDraft>;
  readonly eventKind: ScheduledTaskEventKind;
  /** The channel whose posts run a channel post trigger; blank until one is picked. */
  readonly eventChannelId: string;
  readonly eventThreadIds: ReadonlyArray<string>;
  readonly eventIncludeDescendants: boolean;
  readonly eventProjectIds: ReadonlyArray<ProjectId> | null | undefined;
  readonly eventCooldownSeconds: string;
  readonly eventCoalesceSeconds: string;
  /** Run on every this many turn ends; blank runs on every one. */
  readonly eventEveryTurns: string;
  /** Run when a turn ends with context usage crossing this percent; blank turns it off. */
  readonly eventContextPercent: string;
  /** Skip a run when the thread called this tool since the rule last fired; blank turns it off. */
  readonly eventUnlessToolUsed: string;
  /** Also run a channel post trigger when a sender repeats a report the feed folded. */
  readonly eventWakeOnRepeats: boolean;
  /** Set when the automation runs a script instead of an agent. */
  readonly script: ScriptDraft | null;
  /** Set when the automation reviews threads instead of running a turn. */
  readonly review: ReviewDraft | null;
  readonly maxRunsPerHour: string;
  readonly maxCostUsd: string;
  readonly maxTokens: string;
  readonly maxSubagents: string;
  /** The stored grant, so a save keeps what the form doesn't edit: `notify`, subagent models. */
  readonly savedGrant: ScheduledTaskGrant | null;
}

export const LIMIT_DRAFT_DEFAULTS = {
  maxRunsPerHour: "",
  maxCostUsd: "",
  maxTokens: "",
  maxSubagents: "",
  savedGrant: null,
} as const;

export const EVENT_DRAFT_DEFAULTS = {
  eventKind: "run_ended",
  eventChannelId: "",
  eventThreadIds: [],
  eventIncludeDescendants: false,
  eventProjectIds: undefined,
  eventCooldownSeconds: "",
  eventCoalesceSeconds: "",
  eventEveryTurns: "",
  eventContextPercent: "",
  eventUnlessToolUsed: "",
  eventWakeOnRepeats: false,
} as const;

/** A new channel trigger waits a minute after a post, so a burst of posts becomes one run. */
export const CHANNEL_POST_DRAFT_COOLDOWN_SECONDS = "60";

/** The fields that change when the user picks a trigger kind; a saved task keeps its cooldown. */
export function eventKindPatch(
  draft: DraftState,
  eventKind: ScheduledTaskEventKind,
): Partial<DraftState> {
  if (draft.editingId !== null) return { eventKind };
  if (eventKind === "channel_post" && draft.eventCooldownSeconds === "")
    return { eventKind, eventCooldownSeconds: CHANNEL_POST_DRAFT_COOLDOWN_SECONDS };
  if (
    draft.eventKind === "channel_post" &&
    draft.eventCooldownSeconds === CHANNEL_POST_DRAFT_COOLDOWN_SECONDS
  )
    return { eventKind, eventCooldownSeconds: "" };
  return { eventKind };
}

function parseWhole(value: string, minimum: number, maximum: number): number | null | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  return Number.isInteger(parsed) && parsed >= minimum && parsed <= maximum ? parsed : null;
}

export const WEBHOOK_SIGNATURE_DEFAULTS = {
  signatureHeader: "x-hub-signature-256",
  signatureEncoding: "hex",
  signaturePrefix: "sha256=",
} as const;

/** Formats a date as a `datetime-local` input value in the browser's time zone. */
export function toDateTimeLocalValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function scheduleDraftErrors(draft: DraftState) {
  if (draft.threadMode === "triggering_thread" && draft.scheduleMode !== "event")
    return [
      {
        title: "Choose another destination",
        description: "Only an event trigger can run in the thread that triggered it.",
      },
    ];
  if (draft.scheduleMode === "cron") {
    return isScheduledTaskCronExpression(draft.cronExpression ?? "")
      ? []
      : [
          {
            title: "Invalid cron expression",
            description: "Enter five fields, such as */5 * * * *.",
          },
        ];
  }
  if (draft.scheduleMode === "once") {
    const runAt = new Date(draft.runAt);
    if (Number.isNaN(runAt.getTime()))
      return [{ title: "Invalid run time", description: "Pick a date and time." }];
    // A time skipped by a daylight saving change parses to a different clock time.
    if (toDateTimeLocalValue(runAt) !== draft.runAt)
      return [
        { title: "Invalid run time", description: "That time does not exist in your time zone." },
      ];
    return [];
  }
  if (draft.scheduleMode === "event") {
    const errors: Array<{ title: string; description: string }> = [];
    if (draft.eventKind === "channel_post" && draft.threadMode === "triggering_thread")
      errors.push({
        title: "Choose another destination",
        description: "A channel post has no thread of its own to run in.",
      });
    if (draft.eventKind === "channel_post" && !draft.eventChannelId)
      errors.push({
        title: "Choose a channel",
        description: "Pick the channel whose posts run this automation.",
      });
    if (parseWhole(draft.eventCooldownSeconds, 0, 86_400) === null)
      errors.push({
        title: "Invalid cooldown",
        description: "Enter whole seconds from 0 to 86400, or leave it blank.",
      });
    if (parseWhole(draft.eventCoalesceSeconds, 0, 3600) === null)
      errors.push({
        title: "Invalid coalescing window",
        description: "Enter whole seconds from 0 to 3600, or leave it blank.",
      });
    if (
      draft.eventKind === "run_ended" &&
      parseWhole(draft.eventEveryTurns, 1, MAX_EVENT_EVERY_TURNS) === null
    )
      errors.push({
        title: "Invalid turn count",
        description: `Enter a whole number of turns from 1 to ${MAX_EVENT_EVERY_TURNS}, or leave it blank.`,
      });
    if (draft.eventKind === "run_ended") {
      const contextPercent = parseWhole(draft.eventContextPercent, 1, MAX_EVENT_CONTEXT_PERCENT);
      if (contextPercent === null)
        errors.push({
          title: "Invalid context percent",
          description: `Enter a whole percent from 1 to ${MAX_EVENT_CONTEXT_PERCENT}, or leave it blank.`,
        });
      else if (
        contextPercent !== undefined &&
        (parseWhole(draft.eventEveryTurns, 1, MAX_EVENT_EVERY_TURNS) ?? 1) > 1
      )
        errors.push({
          title: "Choose one turn condition",
          description: "A context percent can't be combined with a turn count.",
        });
    }
    if (draft.eventKind !== "channel_post" && draft.eventProjectIds?.length === 0)
      errors.push({
        title: "Select trigger projects",
        description: "Choose at least one project or select All projects.",
      });
    if (draft.eventThreadIds.length > MAX_EVENT_FILTER_THREADS)
      errors.push({
        title: "Too many threads",
        description: `Watch at most ${MAX_EVENT_FILTER_THREADS} threads.`,
      });
    return errors;
  }
  if (draft.scheduleMode === "fixed" && !draft.timeOfDay)
    return [{ title: "Invalid run time", description: "Pick a time." }];
  if (draft.scheduleMode !== "webhook") return [];
  const errors: Array<{ title: string; description: string }> = [];
  for (const [label, value] of [
    ["Duplicate request key", draft.replayKey],
    ["Coalesce key", draft.coalesceKey],
  ] as const) {
    if (value.trim() && !isWebhookDedupeTemplate(value.trim()))
      errors.push({
        title: "Invalid webhook settings",
        description: `${label} must contain a valid request placeholder.`,
      });
  }
  const window = draft.coalesceWindowSeconds.trim();
  if (window && (!Number.isInteger(Number(window)) || Number(window) < 10 || Number(window) > 3600))
    errors.push({
      title: "Invalid webhook settings",
      description: "Coalesce window must be whole seconds from 10 to 3600.",
    });
  return errors;
}

export function webhookDeliveryLabel(delivery: {
  readonly outcome: string;
  readonly pendingWindow?: boolean | undefined;
}) {
  if (delivery.outcome === "accepted") return delivery.pendingWindow ? "Opened window" : "Ran";
  const labels: Record<string, string> = {
    dispatch_failed: "Run failed",
    duplicate: "Duplicate",
    coalesced: "Coalesced",
    filtered: "Filtered",
    rejected_signature: "Bad signature",
    disabled: "Automation paused",
    rate_limited: "Rate limited",
    expired: "Too old",
  };
  return labels[delivery.outcome] ?? delivery.outcome.replaceAll("_", " ");
}

export function scheduleFromDraft(draft: DraftState): ScheduledTaskUpsertSchedule | null {
  if (scheduleDraftErrors(draft).length > 0) return null;
  if (draft.scheduleMode === "cron")
    return { type: "cron", expression: draft.cronExpression?.trim() ?? "" };
  if (draft.scheduleMode === "once") {
    const saved = draft.savedRunAt ? new Date(draft.savedRunAt) : null;
    if (saved !== null && toDateTimeLocalValue(saved) === draft.runAt)
      return { type: "once", runAt: draft.savedRunAt };
    // A `datetime-local` value has no offset. In an hour that repeats when clocks go
    // back, keep the saved time's offset; otherwise Date reads it as local time.
    const withSavedOffset =
      saved === null
        ? null
        : new Date(Date.parse(`${draft.runAt}Z`) + saved.getTimezoneOffset() * 60_000);
    return {
      type: "once",
      runAt:
        withSavedOffset !== null && toDateTimeLocalValue(withSavedOffset) === draft.runAt
          ? withSavedOffset.toISOString()
          : new Date(draft.runAt).toISOString(),
    };
  }
  if (draft.scheduleMode === "webhook") {
    const replayKey = draft.replayKey.trim();
    const coalesceKey = draft.coalesceKey.trim();
    const coalesceWindowSeconds = draft.coalesceWindowSeconds.trim()
      ? Number(draft.coalesceWindowSeconds)
      : undefined;
    const parsedFilters = parseWebhookFilterDrafts(draft.filters);
    if (!("filters" in parsedFilters)) return null;
    const secret = draft.signatureSecret.trim();
    return {
      type: "webhook",
      signature: draft.signatureEnabled
        ? {
            header: draft.signatureHeader.trim(),
            encoding: draft.signatureEncoding,
            prefix: draft.signaturePrefix,
            ...(secret ? { secret } : {}),
          }
        : null,
      ...(replayKey || coalesceKey || coalesceWindowSeconds !== undefined
        ? {
            dedupe: {
              ...(replayKey ? { replayKey } : {}),
              ...(coalesceKey ? { coalesceKey } : {}),
              ...(coalesceWindowSeconds === undefined ? {} : { coalesceWindowSeconds }),
            },
          }
        : { dedupe: {} }),
      // Only edited filters are sent; the server keeps the stored ones otherwise.
      ...(webhookFilterDraftsChanged(draft.savedFilters, draft.filters)
        ? { filters: parsedFilters.filters }
        : {}),
    };
  }
  if (draft.scheduleMode === "event") {
    const cooldownSeconds = parseWhole(draft.eventCooldownSeconds, 0, 86_400) ?? undefined;
    const coalesceSeconds = parseWhole(draft.eventCoalesceSeconds, 0, 3600) ?? undefined;
    const timing = {
      ...(cooldownSeconds === undefined ? {} : { cooldownSeconds }),
      ...(coalesceSeconds === undefined ? {} : { coalesceSeconds }),
    };
    if (draft.eventKind === "channel_post")
      return {
        type: "event",
        event: "channel_post",
        channelId: draft.eventChannelId as ChannelId,
        ...timing,
        // Always sent, so switching it off is saved; the server stores only true.
        wakeOnRepeats: draft.eventWakeOnRepeats,
      };
    const threadIds = draft.eventThreadIds.map((id) => id as ThreadId);
    const projectIds =
      draft.eventProjectIds === undefined
        ? draft.projectId
          ? [draft.projectId as ProjectId]
          : []
        : (draft.eventProjectIds ?? []);
    const [firstProject] = projectIds;
    return {
      type: "event",
      event: draft.eventKind,
      // Older servers honor the first project and ignore the rest of the selection.
      ...(firstProject === undefined ? {} : { projectId: firstProject }),
      ...(projectIds.length > 1 ? { projectIds } : {}),
      ...(threadIds.length > 0 ? { threadIds } : {}),
      ...(threadIds.length > 0 && draft.eventIncludeDescendants
        ? { includeDescendants: true }
        : {}),
      ...timing,
      // Blank sends 1 turn or 0 percent so a cleared setting is saved; the server keeps the stored
      // setting otherwise.
      ...(draft.eventKind === "run_ended"
        ? {
            everyTurns: parseWhole(draft.eventEveryTurns, 1, MAX_EVENT_EVERY_TURNS) ?? 1,
            contextPercent:
              parseWhole(draft.eventContextPercent, 1, MAX_EVENT_CONTEXT_PERCENT) ?? 0,
            unlessToolUsed: draft.eventUnlessToolUsed.trim(),
          }
        : {}),
    };
  }
  if (draft.scheduleMode === "idle_checkin")
    return { ...draft.intervalOptions, type: "interval", everyMs: 1_800_000, idleCheckin: true };
  if (draft.scheduleMode === "interval") {
    const everyMs = Math.round(
      Number(draft.intervalCount) * (draft.intervalUnit === "hours" ? HOUR_MS : 60_000),
    );
    return { ...draft.intervalOptions, type: "interval", everyMs };
  }
  const selectedEveryDay = draft.weekdays.size === 0 || draft.weekdays.size === 7;
  return {
    type: "fixed_time",
    timeOfDay: draft.timeOfDay,
    ...(selectedEveryDay ? {} : { weekdays: [...draft.weekdays].toSorted() }),
  };
}

/** The units as they read after the count: "1 hour", "2 hours". */
export const intervalUnitLabels = (count: string): Record<DraftState["intervalUnit"], string> =>
  Number(count) === 1
    ? { minutes: "minute", hours: "hour" }
    : { minutes: "minutes", hours: "hours" };

export function taskToDraft(task: ScheduledTask): DraftState {
  const schedule = task.schedule;
  const filters = webhookFilterDrafts(schedule.type === "webhook" ? schedule.filters : undefined);
  const weekdays =
    schedule.type === "fixed_time" && schedule.weekdays && schedule.weekdays.length > 0
      ? new Set(schedule.weekdays)
      : new Set([0, 1, 2, 3, 4, 5, 6]);
  const script = scriptAutomationOf(task);
  const everyMs = schedule.type === "interval" ? Math.max(60_000, schedule.everyMs) : 900_000;
  const isHours = everyMs % HOUR_MS === 0;
  return {
    ...(schedule.type === "interval" ? { intervalOptions: schedule } : {}),
    editingId: task.id,
    title: task.title,
    prompt: task.prompt,
    enabled: task.enabled,
    scheduleMode:
      schedule.type === "interval" && schedule.idleCheckin
        ? "idle_checkin"
        : schedule.type === "fixed_time"
          ? "fixed"
          : schedule.type,
    intervalCount: String(everyMs / (isHours ? HOUR_MS : 60_000)),
    intervalUnit: isHours ? "hours" : "minutes",
    // A time input shows nothing for an unpadded hour such as 9:05, which agents may save.
    timeOfDay: schedule.type === "fixed_time" ? schedule.timeOfDay.padStart(5, "0") : "09:00",
    ...(schedule.type === "cron" ? { cronExpression: schedule.expression } : {}),
    runAt: schedule.type === "once" ? toDateTimeLocalValue(new Date(schedule.runAt)) : "",
    savedRunAt: schedule.type === "once" ? schedule.runAt : "",
    weekdays,
    projectId: task.projectId,
    threadId: task.threadId ?? "",
    threadMode: scheduledTaskThreadMode(task),
    workspaceMode: task.workspaceStrategy.type,
    baseRef: task.workspaceStrategy.type === "worktree" ? task.workspaceStrategy.baseRef : "main",
    startFromOrigin:
      task.workspaceStrategy.type === "worktree"
        ? (task.workspaceStrategy.startFromOrigin ?? false)
        : true,
    existingWorktreePath:
      task.workspaceStrategy.type === "existing_worktree"
        ? task.workspaceStrategy.worktreePath
        : "",
    modelKey: `${task.modelSelection.instanceId}:${task.modelSelection.model}`,
    runtimeMode: task.runtimeMode,
    interactionMode: task.interactionMode,
    baseModelSelection: task.modelSelection,
    ...(schedule.type === "webhook" && schedule.signature !== null
      ? {
          signatureEnabled: true,
          signatureHeader: schedule.signature.header,
          signatureEncoding: schedule.signature.encoding,
          signaturePrefix: schedule.signature.prefix,
        }
      : { signatureEnabled: false, ...WEBHOOK_SIGNATURE_DEFAULTS }),
    signatureSecret: "",
    replayKey: schedule.type === "webhook" ? (schedule.dedupe?.replayKey ?? "") : "",
    coalesceKey: schedule.type === "webhook" ? (schedule.dedupe?.coalesceKey ?? "") : "",
    coalesceWindowSeconds:
      schedule.type === "webhook" && schedule.dedupe?.coalesceWindowSeconds !== undefined
        ? String(schedule.dedupe.coalesceWindowSeconds)
        : "",
    filters,
    savedFilters: filters,
    ...(schedule.type === "event"
      ? {
          eventKind: schedule.event,
          eventChannelId: schedule.channelId ?? "",
          eventThreadIds: schedule.threadIds ?? [],
          eventIncludeDescendants: schedule.includeDescendants === true,
          eventProjectIds:
            schedule.projectId === undefined && schedule.projectIds === undefined
              ? null
              : scheduledTaskEventProjectIds(schedule),
          eventCooldownSeconds:
            schedule.cooldownSeconds === undefined ? "" : String(schedule.cooldownSeconds),
          eventCoalesceSeconds:
            schedule.coalesceSeconds === undefined ? "" : String(schedule.coalesceSeconds),
          eventEveryTurns: schedule.everyTurns === undefined ? "" : String(schedule.everyTurns),
          eventContextPercent:
            schedule.contextPercent === undefined ? "" : String(schedule.contextPercent),
          eventUnlessToolUsed: schedule.unlessToolUsed ?? "",
          eventWakeOnRepeats: schedule.wakeOnRepeats === true,
        }
      : EVENT_DRAFT_DEFAULTS),
    review: task.agent?.type === "review" ? reviewDraftFromAgent(task.agent) : null,
    script:
      script === null
        ? null
        : { path: script.path, channelId: script.afterwards[0]?.channelId ?? "" },
    // Changed to run an agent, it starts with empty fields instead of the script's placeholders.
    ...(script === null
      ? {}
      : { prompt: "", projectId: "", modelKey: "", baseModelSelection: null }),
    maxRunsPerHour: optionalText(task.grant?.maxRunsPerHour),
    maxCostUsd: optionalText(task.grant?.budget?.maxCostUsd),
    maxTokens: optionalText(task.grant?.budget?.maxTokens),
    maxSubagents: optionalText(task.grant?.subagents?.max),
    savedGrant: task.grant ?? null,
  };
}

const optionalText = (value: number | undefined) => (value === undefined ? "" : String(value));

function parseCost(value: string): number | null | undefined {
  const trimmed = value.trim().replace(/^\$/, "");
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed >= 0.01 && parsed <= 50 ? parsed : null;
}

export type LimitField = "maxCostUsd" | "maxTokens" | "maxSubagents" | "maxRunsPerHour";

export function limitsDraftErrors(draft: DraftState) {
  const errors: Array<{ field: LimitField; title: string; description: string }> = [];
  if (parseCost(draft.maxCostUsd) === null)
    errors.push({
      field: "maxCostUsd",
      title: "Invalid cost limit",
      description: "Enter dollars from 0.01 to 50.",
    });
  // The form hides these for a review, so a stale value must not block its save.
  if (draft.review === null && parseWhole(draft.maxTokens, 1, Number.MAX_SAFE_INTEGER) === null)
    errors.push({
      field: "maxTokens",
      title: "Invalid token limit",
      description: "Enter a whole number of tokens.",
    });
  if (draft.review === null && parseWhole(draft.maxSubagents, 0, MAX_GRANT_SUBAGENTS) === null)
    errors.push({
      field: "maxSubagents",
      title: "Invalid subagent limit",
      description: `Enter whole subagents from 0 to ${MAX_GRANT_SUBAGENTS}.`,
    });
  if (parseWhole(draft.maxRunsPerHour, 1, 120) === null)
    errors.push({
      field: "maxRunsPerHour",
      title: "Invalid run limit",
      description: "Enter whole runs from 1 to 120.",
    });
  return errors;
}

/** The grant to save, or null to remove it. Blank fields set no limit. */
export function grantFromDraft(draft: DraftState): ScheduledTaskGrant | null {
  // A review starts no turns or subagents, so only its cost and run rate apply.
  const turns = draft.review === null;
  const maxCostUsd = parseCost(draft.maxCostUsd) ?? undefined;
  const maxTokens = turns
    ? (parseWhole(draft.maxTokens, 1, Number.MAX_SAFE_INTEGER) ?? undefined)
    : undefined;
  const maxSubagents = turns
    ? (parseWhole(draft.maxSubagents, 0, MAX_GRANT_SUBAGENTS) ?? undefined)
    : undefined;
  const maxRunsPerHour = parseWhole(draft.maxRunsPerHour, 1, 120) ?? undefined;
  const saved = draft.savedGrant;
  const grant: ScheduledTaskGrant = {
    ...(saved?.notify === undefined ? {} : { notify: saved.notify }),
    ...(maxSubagents === undefined
      ? {}
      : { subagents: { max: maxSubagents, models: saved?.subagents?.models ?? [] } }),
    ...(maxCostUsd === undefined && maxTokens === undefined
      ? {}
      : {
          budget: {
            ...(maxCostUsd === undefined ? {} : { maxCostUsd }),
            ...(maxTokens === undefined ? {} : { maxTokens }),
          },
        }),
    ...(maxRunsPerHour === undefined ? {} : { maxRunsPerHour }),
  };
  return Object.keys(grant).length === 0 ? null : grant;
}

export function moveDraftToThread(
  draft: DraftState,
  thread: { readonly id: ThreadId; readonly projectId: ProjectId },
): DraftState {
  return {
    ...draft,
    threadId: thread.id,
    detachFromThread: false,
    projectId: thread.projectId,
    threadMode:
      draft.threadMode === "new_thread" || draft.threadMode === "triggering_thread"
        ? "continue"
        : draft.threadMode,
  };
}

/** Leaves the thread but keeps the mode. Matches MCP: new threads stay out of the shared checkout. */
export function unbindDraftFromThread(draft: DraftState): DraftState {
  if (!draft.threadId) return draft;
  return {
    ...draft,
    threadId: "",
    detachFromThread: true,
    ...(draft.workspaceMode === "root"
      ? { workspaceMode: "worktree" as const, startFromOrigin: true }
      : {}),
  };
}

export function changeDraftProject(draft: DraftState, projectId: string): DraftState {
  if (projectId === draft.projectId) return draft;
  return { ...unbindDraftFromThread(draft), projectId };
}

/** Candidate threads in one environment. Omit project IDs to search all its projects. */
export function scheduledTaskPickerThreads(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  target: {
    readonly environmentId: EnvironmentId;
    readonly projectIds?: ReadonlyArray<string>;
    readonly currentThreadId: ThreadId | null;
    readonly query: string;
  },
): ReadonlyArray<EnvironmentThreadShell> {
  const search = target.query.trim().toLocaleLowerCase();
  return threads
    .filter(
      (thread) =>
        thread.environmentId === target.environmentId &&
        (target.projectIds === undefined || target.projectIds.includes(thread.projectId)) &&
        thread.id !== target.currentThreadId &&
        thread.archivedAt === null &&
        isListedThreadLineage(thread.lineage) &&
        thread.title.toLocaleLowerCase().includes(search),
    )
    .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

export function scheduledTaskDefaultModel(
  settings: ServerSettings,
  project: (LegacyProjectSettingsFields & { readonly id: ProjectId }) | null,
  entries: readonly ProviderInstanceEntry[],
): ModelSelection | null {
  const available = entries.filter(
    (entry) =>
      entry.enabled &&
      entry.installed &&
      entry.isAvailable &&
      entry.snapshot.auth.status !== "unauthenticated",
  );
  const configured = resolveProjectSettings(settings, project?.id ?? null, project).settings
    .defaultModelSelection;
  for (const selection of [configured, settings.defaultModelSelection]) {
    if (
      selection &&
      available.some(
        (entry) =>
          entry.instanceId === selection.instanceId &&
          entry.models.find((model) => model.slug === selection.model)?.isLegacy !== true,
      )
    )
      return selection;
  }
  const ready = firstReadyAgentSelection(
    entries.map((entry) => entry.snapshot),
    settings,
    project?.id ?? null,
  );
  if (ready !== null) return ready;
  const models = available.flatMap((entry) =>
    entry.models
      .filter((model) => !model.isLegacy)
      .map((model) => ({ instanceId: entry.instanceId, model })),
  );
  const fallback = models.find(({ model }) => model.isDefault) ?? models[0];
  return fallback ? { instanceId: fallback.instanceId, model: fallback.model.slug } : null;
}

/**
 * A new task's project: a pinned open project, then any open one. An archived
 * project only when Settings is scoped to it, so that scope can still save.
 */
export function defaultScheduledTaskProjectId<
  TProject extends {
    readonly id: ProjectId;
    readonly pinnedAt?: string | null | undefined;
    readonly archivedAt?: string | null | undefined;
  },
>(scopedProjects: ReadonlyArray<TProject>, scope: ResolvedSettingsScope): ProjectId | "" {
  const open = scopedProjects.filter((project) => project.archivedAt == null);
  const scopedToProject = scope.kind === "project" || scope.kind === "checkout";
  return (
    (
      open.find((project) => project.pinnedAt != null) ??
      open[0] ??
      (scopedToProject ? scopedProjects[0] : undefined)
    )?.id ?? ""
  );
}
