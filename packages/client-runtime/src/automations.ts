import {
  scheduledTaskEventMatchesProject,
  type ScheduledTask,
  type ScheduledTaskRun,
} from "@weave/contracts";

/** Whether a task belongs in automation lists. An agent's wake belongs to its thread instead. */
export function listsAsAutomation(task: { readonly wake?: boolean | undefined }): boolean {
  return task.wake !== true;
}

export interface AutomationThreadContext {
  readonly threadId: string;
  readonly projectId: string;
  /** The thread itself first, then its ancestors, nearest first. */
  readonly lineage: ReadonlyArray<string>;
}

interface AutomationLineageShell {
  readonly id: string;
  readonly environmentId: string;
  readonly projectId: string;
  readonly lineage: { readonly parentThreadId: string | null };
  readonly delegatedFrom?: { readonly threadId: string } | null | undefined;
}

/**
 * A thread's project and ancestors available in the client for event filters. A delegated task
 * counts its delegating thread as its parent; the walk stops at a cycle or 32 threads.
 */
export function automationThreadContext(
  shell: AutomationLineageShell,
  shells: ReadonlyArray<AutomationLineageShell>,
): AutomationThreadContext {
  const lineage: string[] = [shell.id];
  let parent = shell.lineage.parentThreadId ?? shell.delegatedFrom?.threadId ?? null;
  while (parent !== null && lineage.length < 32 && !lineage.includes(parent)) {
    lineage.push(parent);
    const next = shells.find(
      (entry) => entry.environmentId === shell.environmentId && entry.id === parent,
    );
    parent = next?.lineage.parentThreadId ?? next?.delegatedFrom?.threadId ?? null;
  }
  return { threadId: shell.id, projectId: shell.projectId, lineage };
}

/**
 * How an automation reaches a thread: bound to it, or through its event filter. Mirrors the
 * server's event matching; status events, channel posts and unbound schedules belong to no thread.
 */
export function automationAppliesTo(
  task: Pick<ScheduledTask, "threadId" | "schedule">,
  thread: AutomationThreadContext,
): "bound" | "event" | null {
  if (task.threadId === thread.threadId) return "bound";
  const schedule = task.schedule;
  // A channel post rule watches a channel, not threads.
  if (schedule.type !== "event" || schedule.event === "channel_post") return null;
  if (!scheduledTaskEventMatchesProject(schedule, thread.projectId)) return null;
  if (schedule.threadIds === undefined || schedule.threadIds.length === 0) return "event";
  const watched = new Set<string>(schedule.threadIds);
  const matches =
    schedule.includeDescendants === true
      ? thread.lineage.some((id) => watched.has(id))
      : watched.has(thread.threadId);
  return matches ? "event" : null;
}

export function automationOffForThread(
  task: Pick<ScheduledTask, "disabledThreadIds">,
  threadId: string,
): boolean {
  return task.disabledThreadIds?.some((id) => id === threadId) ?? false;
}

const RUN_OUTCOME_LABELS: Record<string, string> = {
  running: "Running",
  quiet: "Quiet",
  notified: "Notified",
  suppressed: "Suppressed",
  failed: "Failed",
  skipped: "Skipped",
  budget_stopped: "Stopped at its budget",
  capped: "Over its hourly cap",
};

export function runOutcomeLabel(run: Pick<ScheduledTaskRun, "status" | "skipCount">): string {
  const label = RUN_OUTCOME_LABELS[run.status] ?? run.status.split("_").join(" ");
  return run.status === "skipped" && (run.skipCount ?? 1) > 1
    ? `${label} ×${run.skipCount}`
    : label;
}
