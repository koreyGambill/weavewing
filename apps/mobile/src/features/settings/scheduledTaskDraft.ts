import {
  isWebhookDedupeTemplate,
  MAX_EVENT_FILTER_THREADS,
  scheduledTaskEventProjectIds,
  scheduledTaskThreadMode,
} from "@t3tools/contracts";
import type {
  ModelSelection,
  ServerConfig,
  ProjectId,
  RuntimeMode,
  ScheduledTask,
  ScheduledTaskEventSchedule,
  ScheduledTaskThreadMode,
  ScheduledTaskUpsertSchedule,
  ScheduledTaskWebhookSignature,
  StatusState,
  ThreadId,
  WorktreeProvider,
} from "@t3tools/contracts";

import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts";
import {
  parseMaxDeliveryAge,
  parseWebhookFilterDrafts,
  webhookFilterDrafts,
  webhookFilterDraftsChanged,
  type WebhookFilterDraft,
} from "@t3tools/client-runtime/scheduled-task-webhook";
import {
  resolveProjectSettings,
  type LegacyProjectSettingsFields,
} from "@t3tools/shared/projectSettings";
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
    modelOptions: buildModelOptions(
      config,
      projectDefaultSelection,
      undefined,
      project?.id ?? null,
    ),
  });
}

export type ScheduleDraft = {
  readonly mode: "fixed_time" | "once" | "interval" | "webhook" | "event";
  readonly timeOfDay: string;
  /** ISO time for a one-time run. Empty until the user picks the "Once" mode. */
  readonly runAt: string;
  readonly weekdays: ReadonlyArray<number>;
  readonly intervalMinutes: string;
  readonly signature: ScheduledTaskWebhookSignature | null;
  readonly maxDeliveryAgeMinutes: string;
  readonly replayKey: string;
  readonly coalesceKey: string;
  readonly coalesceWindowSeconds: string;
  readonly filters: ReadonlyArray<WebhookFilterDraft>;
  /** The filter rows the form opened with. */
  readonly savedFilters: ReadonlyArray<WebhookFilterDraft>;
  /** Set only for a task saved with an event trigger; its event kind stays fixed. */
  readonly event?: EventTriggerDraft;
};

export type EventTriggerDraft = {
  /** The stored trigger. Filters the form leaves unchanged are saved as stored. */
  readonly saved: ScheduledTaskEventSchedule;
  /** Projects whose threads trigger the task; `null` matches every project. */
  readonly projectIds: ReadonlyArray<ProjectId> | null;
  readonly threadIds: ReadonlyArray<ThreadId>;
  readonly includeDescendants: boolean;
  /** Empty matches any source. */
  readonly statusSource: string;
  readonly toState: StatusState | "";
  readonly cooldownSeconds: string;
  readonly coalesceSeconds: string;
};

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
    statusSource: schedule.statusSource ?? "",
    toState: schedule.toState ?? "",
    cooldownSeconds: schedule.cooldownSeconds === undefined ? "" : String(schedule.cooldownSeconds),
    coalesceSeconds: schedule.coalesceSeconds === undefined ? "" : String(schedule.coalesceSeconds),
  };
}

function sameIds(left: ReadonlyArray<string> | null, right: ReadonlyArray<string> | null): boolean {
  if (left === null || right === null) return left === right;
  const set = new Set(left);
  return set.size === new Set(right).size && right.every((id) => set.has(id));
}

/** Blank is `undefined`; anything but whole seconds within bounds is `null`. */
function parseWholeSeconds(value: string, maximum: number): number | null | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= maximum ? parsed : null;
}

export function eventTriggerErrors(event: EventTriggerDraft): ReadonlyArray<string> {
  const errors: string[] = [];
  if (parseWholeSeconds(event.cooldownSeconds, 86_400) === null)
    errors.push("Cooldown must be whole seconds from 0 to 86400, or blank.");
  if (parseWholeSeconds(event.coalesceSeconds, 3600) === null)
    errors.push("Coalesce must be whole seconds from 0 to 3600, or blank.");
  if (event.saved.event !== "status_transition") {
    if (event.projectIds?.length === 0)
      errors.push("Choose at least one trigger project, or All projects.");
    if (event.threadIds.length > MAX_EVENT_FILTER_THREADS)
      errors.push(`Watch at most ${MAX_EVENT_FILTER_THREADS} threads.`);
  }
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
  const timing = {
    ...(cooldownSeconds === undefined ? {} : { cooldownSeconds }),
    ...(coalesceSeconds === undefined ? {} : { coalesceSeconds }),
  };
  if (saved.event === "status_transition") {
    const statusSource = event.statusSource.trim();
    return {
      type: "event",
      event: saved.event,
      ...(statusSource ? { statusSource } : {}),
      ...(event.toState ? { toState: event.toState } : {}),
      ...(saved.threadIds?.length === 0 ? { threadIds: saved.threadIds } : {}),
      ...(saved.includeDescendants === false ? { includeDescendants: false } : {}),
      ...timing,
    };
  }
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
  return { type: "event", event: saved.event, ...projects, ...threads, ...descendants, ...timing };
}

export const DEFAULT_SCHEDULE: ScheduleDraft = {
  mode: "fixed_time",
  timeOfDay: "09:00",
  runAt: "",
  weekdays: [1, 2, 3, 4, 5],
  intervalMinutes: "15",
  signature: null,
  maxDeliveryAgeMinutes: "",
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
        maxDeliveryAgeMinutes:
          task.schedule.maxDeliveryAgeMinutes == null
            ? ""
            : String(task.schedule.maxDeliveryAgeMinutes),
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
    const maxDeliveryAgeMinutes = parseMaxDeliveryAge(draft.maxDeliveryAgeMinutes);
    if (maxDeliveryAgeMinutes === undefined) return null;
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
      maxDeliveryAgeMinutes,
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

type Workspace = "worktree" | "root" | "existing_worktree";

/** Default new tasks to the project checkout when T3 worktrees are unavailable. */
export function draftWorkspace(
  draft: {
    readonly workspace: Workspace;
    readonly task?: Pick<ScheduledTask, "workspaceStrategy"> | null;
  },
  worktreeProvider: WorktreeProvider,
): Workspace {
  return draft.workspace === "worktree" &&
    worktreeProvider !== "t3" &&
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
    draft.schedule.maxDeliveryAgeMinutes,
    draft.schedule.replayKey,
    draft.schedule.coalesceKey,
    draft.schedule.coalesceWindowSeconds,
    draft.schedule.filters.map(({ path, op, value }) => [path, op, value]),
    draft.schedule.event
      ? [
          draft.schedule.event.projectIds === null
            ? null
            : [...draft.schedule.event.projectIds].sort(),
          [...draft.schedule.event.threadIds].sort(),
          draft.schedule.event.includeDescendants,
          draft.schedule.event.statusSource,
          draft.schedule.event.toState,
          draft.schedule.event.cooldownSeconds,
          draft.schedule.event.coalesceSeconds,
        ]
      : null,
    draft.threadMode,
    draft.workspace,
    draft.baseRef,
    draft.checkoutPath,
    draft.enabled,
    draft.startFromOrigin,
    draft.runtimeMode,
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
    threadMode: draft.threadMode === "new_thread" ? "continue" : draft.threadMode,
  };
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
  };
}
