import {
  DEFAULT_REVIEW_TARGETS,
  isScheduledTaskCronExpression,
  isWebhookDedupeTemplate,
  MAX_EVENT_CONTEXT_PERCENT,
  MAX_EVENT_EVERY_TURNS,
  MAX_EVENT_FILTER_THREADS,
  MAX_GRANT_SUBAGENTS,
  MAX_REVIEW_INSTRUCTION_FILES,
  MAX_REVIEW_RULES,
  ReviewInstructionFile,
  ScheduledTaskReviewAgent,
  scheduledTaskEventProjectIds,
  scheduledTaskThreadMode,
} from "@weave/contracts";
import type {
  ModelSelection,
  ServerConfig,
  MonitoringRule,
  ProjectId,
  ReviewTargets,
  RuntimeMode,
  ScheduledTask,
  ScheduledTaskEventKind,
  ScheduledTaskEventSchedule,
  ScheduledTaskGrant,
  ScheduledTaskThreadMode,
  ScheduledTaskUpsertSchedule,
  ScheduledTaskWebhookSignature,
  ThreadId,
  WorktreeProvider,
} from "@weave/contracts";

import { DEFAULT_SERVER_SETTINGS } from "@weave/contracts";
import { firstReadyAgentSelection } from "@weave/shared/firstReadyAgent";
import * as Schema from "effect/Schema";
import {
  parseWebhookFilterDrafts,
  webhookFilterDrafts,
  webhookFilterDraftsChanged,
  type WebhookFilterDraft,
} from "@weave/client-runtime/scheduled-task-webhook";
import {
  resolveProjectSettings,
  type LegacyProjectSettingsFields,
} from "@weave/shared/projectSettings";
import {
  buildModelOptions,
  resolveDefaultableModelSelection,
  resolveNewTaskModelSelection,
} from "../../lib/modelOptions";

export function scheduledTaskDefaultModel(
  config: ServerConfig | null,
  project: (LegacyProjectSettingsFields & { readonly id: ProjectId }) | null,
): ModelSelection | null {
  const settings = config?.settings ?? DEFAULT_SERVER_SETTINGS;
  const configured = resolveProjectSettings(settings, project?.id ?? null, project).settings
    .defaultModelSelection;
  const projectDefaultSelection =
    resolveDefaultableModelSelection(config, configured, project?.id ?? null) ??
    resolveDefaultableModelSelection(config, settings.defaultModelSelection, project?.id ?? null);
  return resolveNewTaskModelSelection({
    draftSelection: null,
    projectDefaultSelection,
    stickySelection: null,
    readySelection: firstReadyAgentSelection(
      config?.providers ?? [],
      settings,
      project?.id ?? null,
    ),
    modelOptions: buildModelOptions(
      config,
      projectDefaultSelection,
      undefined,
      project?.id ?? null,
    ),
  });
}

export type ScheduleDraft = {
  readonly mode: "fixed_time" | "once" | "cron" | "interval" | "webhook" | "event";
  readonly timeOfDay: string;
  readonly cronExpression?: string;
  /** ISO time for a one-time run. Empty until the user picks the "Once" mode. */
  readonly runAt: string;
  readonly weekdays: ReadonlyArray<number>;
  readonly intervalMinutes: string;
  readonly signature: ScheduledTaskWebhookSignature | null;
  readonly replayKey: string;
  readonly coalesceKey: string;
  readonly coalesceWindowSeconds: string;
  readonly filters: ReadonlyArray<WebhookFilterDraft>;
  /** The filter rows the form opened with. */
  readonly savedFilters: ReadonlyArray<WebhookFilterDraft>;
  /** Set for a task saved with an event trigger, whose kind stays fixed, or a new event trigger. */
  readonly event?: EventTriggerDraft;
};

export type EventTriggerDraft = {
  /** The stored trigger. Filters the form leaves unchanged are saved as stored. */
  readonly saved: ScheduledTaskEventSchedule;
  /** Projects whose threads trigger the task; `null` matches every project. */
  readonly projectIds: ReadonlyArray<ProjectId> | null;
  readonly threadIds: ReadonlyArray<ThreadId>;
  readonly includeDescendants: boolean;
  readonly cooldownSeconds: string;
  readonly coalesceSeconds: string;
  /** Turn ends only: run on every this many; blank runs on every one. */
  readonly everyTurns: string;
  /** Turn ends only: run when context usage crosses this percent; blank turns it off. */
  readonly contextPercent: string;
  /** Turn ends only: skip a run when the thread called this tool since the last one; blank turns it off. */
  readonly unlessToolUsed: string;
  /**
   * Set on a new trigger until its projects are chosen: it watches the task's own project, so
   * `projectIds` means nothing until `eventTriggerForRunProject` resolves it.
   */
  readonly followsRunProject?: true;
};

/** A new trigger with web's defaults: it watches the task's own project, any thread. */
export function newEventTriggerDraft(): EventTriggerDraft {
  return {
    ...eventTriggerDraft({ type: "event", event: "run_ended" }),
    // Empty, so a trigger saved unresolved fails validation instead of matching every project.
    projectIds: [],
    followsRunProject: true,
  };
}

/** The trigger with a followed run project spelled out; `null` leaves it with no projects. */
export function eventTriggerForRunProject(
  event: EventTriggerDraft,
  runProjectId: ProjectId | null,
): EventTriggerDraft {
  if (!event.followsRunProject) return event;
  const { followsRunProject: _follows, ...rest } = event;
  return { ...rest, projectIds: runProjectId === null ? [] : [runProjectId] };
}

/** Resolves the draft's trigger against its run project, ready to validate and save. */
export function draftWithResolvedEventTrigger(draft: ScheduledTaskDraft): ScheduledTaskDraft {
  return updateEventTrigger(draft, (event) => eventTriggerForRunProject(event, draft.projectId));
}

const THREAD_FILTER_DEFAULTS = {
  projectIds: [],
  followsRunProject: true,
  threadIds: [],
  includeDescendants: false,
} as const;

/** Picks another kind for a trigger that is not saved yet; a saved task keeps its kind. */
export function changeDraftEventKind(
  draft: ScheduledTaskDraft,
  kind: ScheduledTaskEventKind,
): ScheduledTaskDraft {
  if (draft.task?.schedule.type === "event") return draft;
  return updateEventTrigger(draft, (event) => ({
    ...event,
    saved: { type: "event", event: kind },
  }));
}

/** Projects and threads belong to one environment, so another one starts clear. */
export function eventTriggerForNewEnvironment(event: EventTriggerDraft): EventTriggerDraft {
  return { ...event, ...THREAD_FILTER_DEFAULTS };
}

/** A trigger with no project filter matches every project, so it opens as "All projects". */
export function eventTriggerDraft(schedule: ScheduledTaskEventSchedule): EventTriggerDraft {
  return {
    saved: schedule,
    projectIds:
      schedule.projectId === undefined && schedule.projectIds === undefined
        ? null
        : scheduledTaskEventProjectIds(schedule),
    threadIds: schedule.threadIds ?? [],
    includeDescendants: schedule.includeDescendants === true,
    cooldownSeconds: schedule.cooldownSeconds === undefined ? "" : String(schedule.cooldownSeconds),
    coalesceSeconds: schedule.coalesceSeconds === undefined ? "" : String(schedule.coalesceSeconds),
    everyTurns: schedule.everyTurns === undefined ? "" : String(schedule.everyTurns),
    contextPercent: schedule.contextPercent === undefined ? "" : String(schedule.contextPercent),
    unlessToolUsed: schedule.unlessToolUsed ?? "",
  };
}

function sameIds(left: ReadonlyArray<string> | null, right: ReadonlyArray<string> | null): boolean {
  if (left === null || right === null) return left === right;
  const set = new Set(left);
  return set.size === new Set(right).size && right.every((id) => set.has(id));
}

/** Blank is `undefined`; anything but a whole number within bounds is `null`. */
function parseWhole(value: string, minimum: number, maximum: number): number | null | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  return Number.isInteger(parsed) && parsed >= minimum && parsed <= maximum ? parsed : null;
}

const parseWholeSeconds = (value: string, maximum: number) => parseWhole(value, 0, maximum);

export function eventTriggerErrors(event: EventTriggerDraft): ReadonlyArray<string> {
  const errors: string[] = [];
  if (parseWholeSeconds(event.cooldownSeconds, 86_400) === null)
    errors.push("Cooldown must be whole seconds from 0 to 86400, or blank.");
  if (parseWholeSeconds(event.coalesceSeconds, 3600) === null)
    errors.push("Coalesce must be whole seconds from 0 to 3600, or blank.");
  if (event.saved.event === "run_ended") {
    const everyTurns = parseWhole(event.everyTurns, 1, MAX_EVENT_EVERY_TURNS);
    const contextPercent = parseWhole(event.contextPercent, 1, MAX_EVENT_CONTEXT_PERCENT);
    if (everyTurns === null)
      errors.push(
        `Every must be a whole number of turns from 1 to ${MAX_EVENT_EVERY_TURNS}, or blank.`,
      );
    if (contextPercent === null)
      errors.push(
        `At context must be a whole percent from 1 to ${MAX_EVENT_CONTEXT_PERCENT}, or blank.`,
      );
    else if (contextPercent !== undefined && (everyTurns ?? 1) > 1)
      errors.push("A context percent can't be combined with a turn count.");
  }
  if (event.projectIds?.length === 0)
    errors.push("Choose at least one trigger project, or All projects.");
  if (event.threadIds.length > MAX_EVENT_FILTER_THREADS)
    errors.push(`Watch at most ${MAX_EVENT_FILTER_THREADS} threads.`);
  return errors;
}

/** Whether a save would send several trigger projects to a server that honors only the first. */
export function eventTriggerNeedsMultipleProjects(event: EventTriggerDraft): boolean {
  return (
    (event.projectIds?.length ?? 0) > 1 &&
    !sameIds(event.projectIds, eventTriggerDraft(event.saved).projectIds)
  );
}

export function eventTriggerThreadScopeChanged(event: EventTriggerDraft): boolean {
  const opened = eventTriggerDraft(event.saved);
  return (
    !sameIds(opened.projectIds, event.projectIds) ||
    !sameIds(opened.threadIds, event.threadIds) ||
    opened.includeDescendants !== event.includeDescendants
  );
}

/** Toggles a trigger project; `null` toggles "All projects". One project at a time unless `multiple`. */
export function toggleEventTriggerProject(
  event: EventTriggerDraft,
  projectId: ProjectId | null,
  multiple: boolean,
): EventTriggerDraft {
  if (projectId === null) return { ...event, projectIds: event.projectIds === null ? [] : null };
  const selected = event.projectIds ?? [];
  if (selected.includes(projectId))
    return { ...event, projectIds: selected.filter((id) => id !== projectId) };
  return { ...event, projectIds: multiple ? [...selected, projectId] : [projectId] };
}

export function toggleEventTriggerThread(
  event: EventTriggerDraft,
  threadId: ThreadId,
): EventTriggerDraft {
  if (event.threadIds.includes(threadId))
    return { ...event, threadIds: event.threadIds.filter((id) => id !== threadId) };
  if (event.threadIds.length >= MAX_EVENT_FILTER_THREADS) return event;
  return { ...event, threadIds: [...event.threadIds, threadId] };
}

export function updateEventTrigger(
  draft: ScheduledTaskDraft,
  update: (event: EventTriggerDraft) => EventTriggerDraft,
): ScheduledTaskDraft {
  const event = draft.schedule.event;
  return event ? { ...draft, schedule: { ...draft.schedule, event: update(event) } } : draft;
}

export function eventScheduleFromDraft(
  event: EventTriggerDraft,
): ScheduledTaskEventSchedule | null {
  if (eventTriggerErrors(event).length > 0) return null;
  const { saved } = event;
  const cooldownSeconds = parseWholeSeconds(event.cooldownSeconds, 86_400) ?? undefined;
  const coalesceSeconds = parseWholeSeconds(event.coalesceSeconds, 3600) ?? undefined;
  // A save without a turn-end setting keeps the stored one, so clearing a stored setting sends
  // its off value: 1 turn, 0 percent or no tool.
  const turnEnded = saved.event === "run_ended";
  const everyTurns = !turnEnded
    ? undefined
    : (parseWhole(event.everyTurns, 1, MAX_EVENT_EVERY_TURNS) ??
      (saved.everyTurns === undefined ? undefined : 1));
  const contextPercent = !turnEnded
    ? undefined
    : (parseWhole(event.contextPercent, 1, MAX_EVENT_CONTEXT_PERCENT) ??
      (saved.contextPercent === undefined ? undefined : 0));
  const unlessToolUsed = !turnEnded
    ? undefined
    : event.unlessToolUsed.trim() || (saved.unlessToolUsed === undefined ? undefined : "");
  const timing = {
    ...(cooldownSeconds === undefined ? {} : { cooldownSeconds }),
    ...(coalesceSeconds === undefined ? {} : { coalesceSeconds }),
    ...(everyTurns === undefined ? {} : { everyTurns }),
    ...(contextPercent === undefined ? {} : { contextPercent }),
    ...(unlessToolUsed === undefined ? {} : { unlessToolUsed }),
  };
  const opened = eventTriggerDraft(saved);
  const selectedProjects = event.projectIds ?? [];
  const [firstProject] = selectedProjects;
  const projects = sameIds(opened.projectIds, event.projectIds)
    ? {
        ...(saved.projectId === undefined ? {} : { projectId: saved.projectId }),
        ...(saved.projectIds === undefined ? {} : { projectIds: saved.projectIds }),
      }
    : {
        // Older servers honor the first project and ignore the rest of the selection.
        ...(firstProject === undefined ? {} : { projectId: firstProject }),
        ...(selectedProjects.length > 1 ? { projectIds: selectedProjects } : {}),
      };
  const threadsUnchanged = sameIds(opened.threadIds, event.threadIds);
  const threads = threadsUnchanged
    ? saved.threadIds === undefined
      ? {}
      : { threadIds: saved.threadIds }
    : event.threadIds.length > 0
      ? { threadIds: event.threadIds }
      : {};
  const descendants =
    threadsUnchanged && event.includeDescendants === opened.includeDescendants
      ? saved.includeDescendants === undefined
        ? {}
        : { includeDescendants: saved.includeDescendants }
      : event.threadIds.length > 0 && event.includeDescendants
        ? { includeDescendants: true }
        : {};
  // Mobile can't pick a channel or its repeat setting, so an edit keeps the stored ones.
  const channel = {
    ...(saved.channelId === undefined ? {} : { channelId: saved.channelId }),
    ...(saved.wakeOnRepeats === undefined ? {} : { wakeOnRepeats: saved.wakeOnRepeats }),
  };
  return {
    type: "event",
    event: saved.event,
    ...channel,
    ...projects,
    ...threads,
    ...descendants,
    ...timing,
  };
}

export const DEFAULT_SCHEDULE: ScheduleDraft = {
  mode: "fixed_time",
  timeOfDay: "09:00",
  runAt: "",
  weekdays: [1, 2, 3, 4, 5],
  intervalMinutes: "15",
  signature: null,
  replayKey: "",
  coalesceKey: "",
  coalesceWindowSeconds: "",
  filters: [],
  savedFilters: [],
};

export function scheduleDraftForTask(task: Pick<ScheduledTask, "schedule">): ScheduleDraft {
  switch (task.schedule.type) {
    case "fixed_time":
      return {
        ...DEFAULT_SCHEDULE,
        timeOfDay: task.schedule.timeOfDay,
        weekdays: task.schedule.weekdays?.length
          ? [...new Set(task.schedule.weekdays)].sort((a, b) => a - b)
          : [0, 1, 2, 3, 4, 5, 6],
      };
    case "cron":
      return { ...DEFAULT_SCHEDULE, mode: "cron", cronExpression: task.schedule.expression };
    case "once":
      return { ...DEFAULT_SCHEDULE, mode: "once", runAt: task.schedule.runAt };
    case "interval":
      return {
        ...DEFAULT_SCHEDULE,
        mode: "interval",
        intervalMinutes: String(Math.max(1, task.schedule.everyMs / 60_000)),
      };
    case "event":
      return { ...DEFAULT_SCHEDULE, mode: "event", event: eventTriggerDraft(task.schedule) };
    case "webhook":
      return {
        ...DEFAULT_SCHEDULE,
        mode: "webhook",
        signature: task.schedule.signature,
        replayKey: task.schedule.dedupe?.replayKey ?? "",
        coalesceKey: task.schedule.dedupe?.coalesceKey ?? "",
        coalesceWindowSeconds:
          task.schedule.dedupe?.coalesceWindowSeconds === undefined
            ? ""
            : String(task.schedule.dedupe.coalesceWindowSeconds),
        filters: webhookFilterDrafts(task.schedule.filters),
        savedFilters: webhookFilterDrafts(task.schedule.filters),
      };
  }
}

export function parseIntervalMinutes(value: string): number {
  return Number(value.trim().replace(",", "."));
}

export function scheduleFromDraft(draft: ScheduleDraft): ScheduledTaskUpsertSchedule | null {
  if (draft.mode === "event") return draft.event ? eventScheduleFromDraft(draft.event) : null;
  if (draft.mode === "webhook") {
    const replayKey = draft.replayKey.trim();
    const coalesceKey = draft.coalesceKey.trim();
    if ([replayKey, coalesceKey].some((key) => key && !isWebhookDedupeTemplate(key))) return null;
    const coalesceWindowSeconds = draft.coalesceWindowSeconds?.trim()
      ? Number(draft.coalesceWindowSeconds)
      : undefined;
    if (
      coalesceWindowSeconds !== undefined &&
      (!Number.isInteger(coalesceWindowSeconds) ||
        coalesceWindowSeconds < 10 ||
        coalesceWindowSeconds > 3600)
    )
      return null;
    const parsedFilters = parseWebhookFilterDrafts(draft.filters);
    if (!("filters" in parsedFilters)) return null;
    // No secret is sent, so the server keeps the stored one.
    return {
      type: "webhook",
      signature:
        draft.signature === null
          ? null
          : {
              header: draft.signature.header,
              encoding: draft.signature.encoding,
              prefix: draft.signature.prefix,
            },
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
  if (draft.mode === "once") {
    const runAt = new Date(draft.runAt);
    return Number.isNaN(runAt.getTime()) ? null : { type: "once", runAt: runAt.toISOString() };
  }
  if (draft.mode === "cron") {
    const expression = draft.cronExpression?.trim() ?? "";
    return isScheduledTaskCronExpression(expression) ? { type: "cron", expression } : null;
  }
  if (draft.mode === "interval") {
    const minutes = parseIntervalMinutes(draft.intervalMinutes);
    const everyMs = Math.round(minutes * 60_000);
    return minutes >= 1 && Number.isSafeInteger(everyMs) ? { type: "interval", everyMs } : null;
  }
  const weekdays = [...new Set(draft.weekdays)].sort((a, b) => a - b);
  if (
    !/^([01]?\d|2[0-3]):[0-5]\d$/.test(draft.timeOfDay) ||
    weekdays.length === 0 ||
    weekdays.some((day) => !Number.isInteger(day) || day < 0 || day > 6)
  ) {
    return null;
  }
  return {
    type: "fixed_time",
    timeOfDay: draft.timeOfDay,
    ...(weekdays.length === 7 ? {} : { weekdays }),
  };
}

export type LimitField = "maxCostUsd" | "maxTokens" | "maxSubagents" | "maxRunsPerHour";
export type LimitsDraft = Readonly<Record<LimitField, string>>;
const LIMIT_FIELDS: ReadonlyArray<LimitField> = [
  "maxCostUsd",
  "maxTokens",
  "maxSubagents",
  "maxRunsPerHour",
];

const limitText = (value: number | undefined) => (value === undefined ? "" : String(value));

function limitsDraft(grant: ScheduledTaskGrant | null | undefined): LimitsDraft {
  return {
    maxCostUsd: limitText(grant?.budget?.maxCostUsd),
    maxTokens: limitText(grant?.budget?.maxTokens),
    maxSubagents: limitText(grant?.subagents?.max),
    maxRunsPerHour: limitText(grant?.maxRunsPerHour),
  };
}

function parseCost(value: string): number | null | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed.replace(/^\$/, "").replace(",", "."));
  return Number.isFinite(parsed) && parsed >= 0.01 && parsed <= 50 ? parsed : null;
}

function parseLimit(limits: LimitsDraft, field: LimitField): number | null | undefined {
  switch (field) {
    case "maxCostUsd":
      return parseCost(limits.maxCostUsd);
    case "maxTokens":
      return parseWhole(limits.maxTokens, 1, Number.MAX_SAFE_INTEGER);
    case "maxSubagents":
      return parseWhole(limits.maxSubagents, 0, MAX_GRANT_SUBAGENTS);
    case "maxRunsPerHour":
      return parseWhole(limits.maxRunsPerHour, 1, 120);
  }
}

const LIMIT_ERRORS: Readonly<Record<LimitField, string>> = {
  maxCostUsd: "Cost must be dollars from 0.01 to 50, or blank.",
  maxTokens: "Tokens must be a whole number of at least 1, or blank.",
  maxSubagents: `Subagents must be a whole number from 0 to ${MAX_GRANT_SUBAGENTS}, or blank.`,
  maxRunsPerHour: "Runs per hour must be a whole number from 1 to 120, or blank.",
};

export function limitsDraftErrors(
  limits: LimitsDraft,
): ReadonlyArray<{ readonly field: LimitField; readonly message: string }> {
  return LIMIT_FIELDS.filter((field) => parseLimit(limits, field) === null).map((field) => ({
    field,
    message: LIMIT_ERRORS[field],
  }));
}

/** Review automations keep their grant; their limits are edited on web or desktop. */
export function draftOffersLimits(
  draft: Pick<ScheduledTaskDraft, "task"> & Partial<Pick<ScheduledTaskDraft, "review">>,
): boolean {
  return draft.review === undefined && draft.task?.agent?.type !== "review";
}

/** Limits that differ from the ones the form opened with; a new task opens with none. */
export function editedLimitFields(
  draft: Pick<ScheduledTaskDraft, "task" | "limits">,
): ReadonlyArray<LimitField> {
  const opened = limitsDraft(draft.task?.grant);
  return LIMIT_FIELDS.filter((field) => draft.limits[field].trim() !== opened[field].trim());
}

/**
 * The grant to send for a valid draft. `undefined` leaves the stored grant alone, so a save
 * that touched no limit keeps limits changed elsewhere since the form opened. Edited limits
 * apply over `current`, which keeps `notify`, subagent models and unedited limits. `null`
 * removes a grant left empty.
 */
export function grantUpdateFromDraft(
  draft: Pick<ScheduledTaskDraft, "task" | "limits">,
  current: ScheduledTaskGrant | null | undefined,
): ScheduledTaskGrant | null | undefined {
  const edited = new Set(editedLimitFields(draft));
  if (!draftOffersLimits(draft) || edited.size === 0) return undefined;
  const value = (field: LimitField, stored: number | undefined) =>
    edited.has(field) ? (parseLimit(draft.limits, field) ?? undefined) : stored;
  const { subagents, budget, maxRunsPerHour, ...rest } = current ?? {};
  const maxSubagents = value("maxSubagents", subagents?.max);
  const maxCostUsd = value("maxCostUsd", budget?.maxCostUsd);
  const maxTokens = value("maxTokens", budget?.maxTokens);
  const runsPerHour = value("maxRunsPerHour", maxRunsPerHour);
  const grant: ScheduledTaskGrant = {
    ...rest,
    ...(maxSubagents === undefined
      ? {}
      : { subagents: { max: maxSubagents, models: subagents?.models ?? [] } }),
    ...(maxCostUsd === undefined && maxTokens === undefined
      ? {}
      : {
          budget: {
            ...(maxCostUsd === undefined ? {} : { maxCostUsd }),
            ...(maxTokens === undefined ? {} : { maxTokens }),
          },
        }),
    ...(runsPerHour === undefined ? {} : { maxRunsPerHour: runsPerHour }),
  };
  return Object.keys(grant).length === 0 ? null : grant;
}

/** A review agent's editable settings. A saved review keeps its kind. */
export type ReviewSettingsDraft = {
  /** The review the form opened with; fields left as opened keep the live task's value. */
  readonly saved: ScheduledTaskReviewAgent;
  readonly rules: ReadonlyArray<MonitoringRule>;
  /** One path per line. */
  readonly instructionFiles: string;
  readonly includeProjectAgents: boolean;
  readonly targetState: ReviewTargets["state"];
  readonly threadIds: ReadonlyArray<ThreadId>;
  readonly includeChildren: boolean;
  readonly delivery: ScheduledTaskReviewAgent["delivery"];
};

/** A new standards review with one blank rule, as yet unsaved. */
export function newReviewSettingsDraft(ruleId: string): ReviewSettingsDraft {
  return reviewSettingsDraft({
    type: "review",
    kind: "standards",
    rules: [{ id: ruleId, title: "", instructions: "" }],
    targets: DEFAULT_REVIEW_TARGETS,
    delivery: "thread-or-alert",
  });
}

export function reviewSettingsDraft(agent: ScheduledTaskReviewAgent): ReviewSettingsDraft {
  return {
    saved: agent,
    rules: agent.rules,
    instructionFiles: (agent.instructionFiles ?? []).join("\n"),
    includeProjectAgents: agent.includeProjectAgents === true,
    targetState: agent.targets.state,
    threadIds: agent.targets.threadIds,
    includeChildren: agent.targets.includeChildren,
    delivery: agent.delivery,
  };
}

type ReviewField = Exclude<keyof ReviewSettingsDraft, "saved">;

const sameRules = (left: ReadonlyArray<MonitoringRule>, right: ReadonlyArray<MonitoringRule>) =>
  left.length === right.length &&
  left.every(
    (rule, index) =>
      rule.id === right[index]?.id &&
      rule.title === right[index].title &&
      rule.instructions === right[index].instructions,
  );

function editedReviewFields(review: ReviewSettingsDraft): ReadonlySet<ReviewField> {
  const opened = reviewSettingsDraft(review.saved);
  const edited = new Set<ReviewField>();
  if (!sameRules(opened.rules, review.rules)) edited.add("rules");
  if (opened.instructionFiles !== review.instructionFiles) edited.add("instructionFiles");
  if (opened.includeProjectAgents !== review.includeProjectAgents)
    edited.add("includeProjectAgents");
  if (opened.targetState !== review.targetState) edited.add("targetState");
  if (!sameIds(opened.threadIds, review.threadIds)) edited.add("threadIds");
  if (opened.includeChildren !== review.includeChildren) edited.add("includeChildren");
  if (opened.delivery !== review.delivery) edited.add("delivery");
  return edited;
}

export function reviewSettingsEdited(draft: Pick<ScheduledTaskDraft, "review">): boolean {
  return draft.review !== undefined && editedReviewFields(draft.review).size > 0;
}

const isInstructionFile = Schema.is(ReviewInstructionFile);
const isReviewAgent = Schema.is(ScheduledTaskReviewAgent);
const instructionFileLines = (value: string) =>
  value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

export function reviewSettingsErrors(review: ReviewSettingsDraft): ReadonlyArray<{
  readonly field: "rules" | "instructionFiles";
  readonly message: string;
}> {
  const rules: string[] = [];
  if (review.rules.length === 0 || review.rules.length > MAX_REVIEW_RULES)
    rules.push(`Add between 1 and ${MAX_REVIEW_RULES} rules.`);
  review.rules.forEach((rule, index) => {
    if (!rule.title.trim()) rules.push(`Rule ${index + 1} needs a title.`);
    if (!rule.instructions.trim()) rules.push(`Rule ${index + 1} needs instructions.`);
  });
  const files = instructionFileLines(review.instructionFiles);
  const relative = files.find((file) => !isInstructionFile(file));
  return [
    ...rules.map((message) => ({ field: "rules" as const, message })),
    ...(files.length > MAX_REVIEW_INSTRUCTION_FILES
      ? [
          {
            field: "instructionFiles" as const,
            message: `Use at most ${MAX_REVIEW_INSTRUCTION_FILES} instruction files.`,
          },
        ]
      : []),
    ...(relative === undefined
      ? []
      : [
          {
            field: "instructionFiles" as const,
            message: `Use an absolute or ~/ path for instruction file ${relative}.`,
          },
        ]),
  ];
}

/**
 * The review agent to send. `undefined` leaves the stored agent alone, so an untouched review
 * keeps settings changed elsewhere. Edited fields apply over `current`, which keeps the kind,
 * target ages and fields the form leaves as opened. `null` means the draft is invalid.
 */
export function reviewAgentUpdateFromDraft(
  draft: Pick<ScheduledTaskDraft, "review">,
  current: ScheduledTaskReviewAgent,
): ScheduledTaskReviewAgent | null | undefined {
  const review = draft.review;
  if (review === undefined) return undefined;
  const edited = editedReviewFields(review);
  if (edited.size === 0) return undefined;
  return reviewAgentFromFields(review, current, edited);
}

/** Every field of a review that is not saved yet; `null` means the draft is invalid. */
export function newReviewAgentFromDraft(
  review: ReviewSettingsDraft,
): ScheduledTaskReviewAgent | null {
  return reviewAgentFromFields(review, review.saved, editedReviewFields(review));
}

function reviewAgentFromFields(
  review: ReviewSettingsDraft,
  current: ScheduledTaskReviewAgent,
  edited: ReadonlySet<ReviewField>,
): ScheduledTaskReviewAgent | null {
  if (reviewSettingsErrors(review).length > 0) return null;
  const filesEdited = edited.has("instructionFiles");
  const files = filesEdited
    ? instructionFileLines(review.instructionFiles)
    : current.instructionFiles;
  // Unticking drops the key, as the web form saves it.
  const includeProjectAgents = edited.has("includeProjectAgents")
    ? review.includeProjectAgents || undefined
    : current.includeProjectAgents;
  const agent: ScheduledTaskReviewAgent = {
    type: "review",
    kind: current.kind,
    rules: edited.has("rules")
      ? review.rules.map((rule) => ({
          id: rule.id,
          title: rule.title.trim(),
          instructions: rule.instructions.trim(),
        }))
      : current.rules,
    ...(files === undefined || (filesEdited && files.length === 0)
      ? {}
      : { instructionFiles: files }),
    ...(includeProjectAgents === undefined ? {} : { includeProjectAgents }),
    targets: {
      ...current.targets,
      ...(edited.has("targetState") ? { state: review.targetState } : {}),
      ...(edited.has("threadIds") ? { threadIds: review.threadIds } : {}),
      ...(edited.has("includeChildren") ? { includeChildren: review.includeChildren } : {}),
    },
    delivery: edited.has("delivery") ? review.delivery : current.delivery,
  };
  return isReviewAgent(agent) ? agent : null;
}

export function updateReviewSettings(
  draft: ScheduledTaskDraft,
  update: (review: ReviewSettingsDraft) => ReviewSettingsDraft,
): ScheduledTaskDraft {
  return draft.review ? { ...draft, review: update(draft.review) } : draft;
}

/**
 * Makes a new task an ordinary agent or a review; a saved task keeps its kind. A review reads
 * threads and starts none, so it drops its thread, runs in the project checkout and starts paused.
 */
export function changeDraftAgent(
  draft: ScheduledTaskDraft,
  agent: "turn" | "review",
  ruleId: string,
): ScheduledTaskDraft {
  if (draft.task !== null || (agent === "review") === (draft.review !== undefined)) return draft;
  if (agent === "turn") {
    const { review: _review, ...turn } = draft;
    return turn;
  }
  return {
    ...draft,
    threadId: null,
    threadMode: "new_thread",
    workspace: "root",
    enabled: false,
    review: newReviewSettingsDraft(ruleId),
  };
}

/** Picks the kind of a review that is not saved yet. */
export function changeNewReviewKind(
  draft: ScheduledTaskDraft,
  kind: ScheduledTaskReviewAgent["kind"],
): ScheduledTaskDraft {
  if (draft.task !== null) return draft;
  const updated = updateReviewSettings(draft, (review) => ({
    ...review,
    saved: { ...review.saved, kind },
  }));
  return updated !== draft && kind === "context-review" ? { ...updated, enabled: false } : updated;
}

/** Target threads belong to one environment, so another one starts with none. */
export function reviewForNewEnvironment(review: ReviewSettingsDraft): ReviewSettingsDraft {
  return { ...review, threadIds: [] };
}

export function toggleReviewThread(
  review: ReviewSettingsDraft,
  threadId: ThreadId,
): ReviewSettingsDraft {
  return {
    ...review,
    threadIds: review.threadIds.includes(threadId)
      ? review.threadIds.filter((id) => id !== threadId)
      : [...review.threadIds, threadId],
  };
}

type Workspace = "worktree" | "root" | "existing_worktree";

/** Default new tasks to the project checkout when Weave worktrees are unavailable. */
export function draftWorkspace(
  draft: {
    readonly workspace: Workspace;
    readonly task?: Pick<ScheduledTask, "workspaceStrategy"> | null;
  },
  worktreeProvider: WorktreeProvider,
): Workspace {
  return draft.workspace === "worktree" &&
    worktreeProvider !== "weave" &&
    draft.task?.workspaceStrategy.type !== "worktree"
    ? "root"
    : draft.workspace;
}
export type ScheduledTaskDraft = {
  readonly task: ScheduledTask | null;
  readonly title: string;
  readonly prompt: string;
  readonly projectId: ProjectId | null;
  readonly threadId: ThreadId | null;
  readonly detachFromThread?: boolean;
  readonly modelSelection: ModelSelection | null;
  readonly modelSelectionIsExplicit: boolean;
  readonly schedule: ScheduleDraft;
  readonly threadMode: ScheduledTaskThreadMode;
  readonly workspace: Workspace;
  readonly baseRef: string;
  readonly checkoutPath: string;
  readonly enabled: boolean;
  readonly startFromOrigin: boolean;
  readonly runtimeMode: RuntimeMode;
  readonly limits: LimitsDraft;
  /** Set only for a task saved as a review automation. */
  readonly review?: ReviewSettingsDraft;
};

function draftSignature(draft: ScheduledTaskDraft): string {
  return JSON.stringify([
    draft.title,
    draft.prompt,
    draft.projectId,
    draft.threadId,
    draft.modelSelection?.instanceId,
    draft.modelSelection?.model,
    [...(draft.modelSelection?.options ?? [])]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((option) => [option.id, option.value]),
    draft.schedule.mode,
    draft.schedule.timeOfDay,
    draft.schedule.runAt,
    [...draft.schedule.weekdays].sort((a, b) => a - b),
    draft.schedule.intervalMinutes,
    draft.schedule.replayKey,
    draft.schedule.coalesceKey,
    draft.schedule.coalesceWindowSeconds,
    draft.schedule.filters.map(({ path, op, value }) => [path, op, value]),
    draft.schedule.event
      ? [
          draft.schedule.event.saved.event,
          draft.schedule.event.followsRunProject === true,
          draft.schedule.event.projectIds === null
            ? null
            : [...draft.schedule.event.projectIds].sort(),
          [...draft.schedule.event.threadIds].sort(),
          draft.schedule.event.includeDescendants,
          draft.schedule.event.cooldownSeconds,
          draft.schedule.event.coalesceSeconds,
          draft.schedule.event.everyTurns,
          draft.schedule.event.contextPercent,
          draft.schedule.event.unlessToolUsed,
        ]
      : null,
    draft.threadMode,
    draft.workspace,
    draft.baseRef,
    draft.checkoutPath,
    draft.enabled,
    draft.startFromOrigin,
    draft.runtimeMode,
    LIMIT_FIELDS.map((field) => draft.limits[field]),
    draft.review
      ? [
          draft.review.saved.kind,
          draft.review.rules.map((rule) => [rule.id, rule.title, rule.instructions]),
          draft.review.instructionFiles,
          draft.review.includeProjectAgents,
          draft.review.targetState,
          [...draft.review.threadIds].sort(),
          draft.review.includeChildren,
          draft.review.delivery,
        ]
      : null,
  ]);
}

export function hasScheduledTaskDraftChanges(
  initial: ScheduledTaskDraft,
  current: ScheduledTaskDraft,
): boolean {
  return draftSignature(initial) !== draftSignature(current);
}

export function moveDraftToThread(
  draft: ScheduledTaskDraft,
  thread: { readonly id: ThreadId; readonly projectId: ProjectId },
): ScheduledTaskDraft {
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

/** A run sent to the thread that triggered it uses that thread's project, checkout and model. */
export function draftConfiguresRunThread(draft: Pick<ScheduledTaskDraft, "threadMode">): boolean {
  return draft.threadMode !== "triggering_thread";
}

/** Why the draft's destination can't save, or `null` when it can. */
export function draftDestinationError(
  draft: Pick<ScheduledTaskDraft, "threadMode" | "schedule">,
): string | null {
  return draft.threadMode === "triggering_thread" && draft.schedule.mode !== "event"
    ? "Only an event trigger can run in the thread that triggered it."
    : null;
}

/** Leaves the thread but keeps the mode. Matches MCP: new threads stay out of the shared checkout. */
export function unbindDraftFromThread(draft: ScheduledTaskDraft): ScheduledTaskDraft {
  if (draft.threadId === null) return draft;
  return {
    ...draft,
    threadId: null,
    detachFromThread: true,
    ...(draft.workspace === "root"
      ? { workspace: "worktree" as const, startFromOrigin: true }
      : {}),
  };
}

export function changeDraftProject(
  draft: ScheduledTaskDraft,
  projectId: ProjectId,
): ScheduledTaskDraft {
  if (projectId === draft.projectId) return draft;
  return { ...unbindDraftFromThread(draft), projectId };
}

export function createDraft(
  projectId: ProjectId | null,
  modelSelection: ModelSelection | null,
): ScheduledTaskDraft {
  return {
    task: null,
    title: "",
    prompt: "",
    projectId,
    threadId: null,
    modelSelection,
    modelSelectionIsExplicit: false,
    schedule: DEFAULT_SCHEDULE,
    threadMode: "new_thread",
    workspace: "worktree",
    baseRef: "main",
    checkoutPath: "",
    enabled: true,
    startFromOrigin: true,
    runtimeMode: "full-access",
    limits: limitsDraft(null),
  };
}

export function editDraft(task: ScheduledTask): ScheduledTaskDraft {
  return {
    task,
    title: task.title,
    prompt: task.prompt,
    projectId: task.projectId,
    threadId: task.threadId,
    modelSelection: task.modelSelection,
    modelSelectionIsExplicit: true,
    schedule: scheduleDraftForTask(task),
    threadMode: scheduledTaskThreadMode(task),
    workspace: task.workspaceStrategy.type,
    baseRef: task.workspaceStrategy.type === "worktree" ? task.workspaceStrategy.baseRef : "main",
    checkoutPath:
      task.workspaceStrategy.type === "existing_worktree"
        ? task.workspaceStrategy.worktreePath
        : "",
    enabled: task.enabled,
    startFromOrigin:
      task.workspaceStrategy.type === "worktree"
        ? (task.workspaceStrategy.startFromOrigin ?? false)
        : true,
    runtimeMode: task.runtimeMode,
    limits: limitsDraft(task.grant),
    ...(task.agent?.type === "review" ? { review: reviewSettingsDraft(task.agent) } : {}),
  };
}
