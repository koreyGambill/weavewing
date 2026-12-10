import type { AutomationThreadContext } from "@weave/client-runtime/automations";
import {
  type EnvironmentId,
  type ProjectId,
  type ScheduledTask,
  type ScheduledTaskSchedule,
  scheduledTaskEventProjectIds,
  scheduledWakeLabel,
} from "@weave/contracts";

import { formatRelativeElapsed } from "../../timestampFormat";
import {
  type AutomationRowModel,
  type AutomationStatusFilter,
  automationSections,
} from "./automationsView.logic";

export interface AutomationEntry {
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask;
}

export interface AutomationListRow extends AutomationRowModel {
  readonly environmentId: EnvironmentId;
}

export interface AutomationList {
  /** The rules that can still fire, soonest first. */
  readonly rules: ReadonlyArray<AutomationListRow>;
  /** Thread scope only: rules switched off for the open thread. */
  readonly off: ReadonlyArray<AutomationListRow>;
  /** One-time rules a person made that already ran. */
  readonly finished: ReadonlyArray<AutomationListRow>;
  /** Wakes agents set for themselves, kept apart from the rules a person keeps. */
  readonly oneOffs: ReadonlyArray<AutomationListRow>;
}

/**
 * Whether an agent set this to wake itself once: a one-time run or a wait for a thread, a task or
 * a landing, made through the agent scheduling tool. People's rules and recurring check-ins are not.
 */
export function isAgentOneOff(task: Pick<ScheduledTask, "createdBy" | "schedule">): boolean {
  return (
    task.createdBy === "agent" &&
    (task.schedule.type === "once" || scheduledWakeLabel(task.schedule) !== null)
  );
}

/** A one-off that can no longer fire: it ran, or its time passed while it was paused. */
export function isSpentOneOff(
  task: Pick<ScheduledTask, "schedule" | "enabled" | "nextRunAt" | "lastRunAt" | "lastRunStatus">,
  nowMs: number,
): boolean {
  if (task.lastRunStatus === "running") return false;
  if (task.schedule.type === "once") {
    const due = Date.parse(task.schedule.runAt);
    return task.nextRunAt === null && (task.lastRunAt !== null || (!task.enabled && due < nowMs));
  }
  return task.nextRunAt === null && task.lastRunAt !== null;
}

/** When a rule fires next, as the list sorts and labels it. */
export type NextFiring =
  | { readonly kind: "at"; readonly at: number }
  | { readonly kind: "turns"; readonly left: number }
  | { readonly kind: "event" }
  | { readonly kind: "webhook" }
  | { readonly kind: "none" };

/** A summary from an older server may lack the schedule; it then fires only at `nextRunAt`. */
export function nextFiring(task: {
  readonly enabled: boolean;
  readonly schedule?: ScheduledTaskSchedule | undefined;
  readonly nextRunAt?: string | null | undefined;
  readonly turnCount?: number | undefined;
}): NextFiring {
  if (!task.enabled) return { kind: "none" };
  const at = task.nextRunAt == null ? Number.NaN : Date.parse(task.nextRunAt);
  if (!Number.isNaN(at)) return { kind: "at", at };
  const everyTurns = task.schedule?.type === "event" ? (task.schedule.everyTurns ?? 1) : 1;
  if (everyTurns > 1) {
    return { kind: "turns", left: Math.max(1, everyTurns - (task.turnCount ?? 0)) };
  }
  if (task.schedule?.type === "event") return { kind: "event" };
  if (task.schedule?.type === "webhook") return { kind: "webhook" };
  return { kind: "none" };
}

const FIRING_RANK = { at: 0, turns: 1, event: 2, webhook: 3, none: 4 } as const;

/**
 * Soonest first: timed runs by time, counted turn rules by turns left, then event rules, webhooks,
 * and rules that will not fire.
 */
export function compareNextFiring(a: NextFiring, b: NextFiring): number {
  const rank = FIRING_RANK[a.kind] - FIRING_RANK[b.kind];
  if (rank !== 0) return rank;
  if (a.kind === "at" && b.kind === "at") return a.at - b.at;
  return a.kind === "turns" && b.kind === "turns" ? a.left - b.left : 0;
}

function compareFiring(left: AutomationListRow, right: AutomationListRow): number {
  return (
    compareNextFiring(nextFiring(left.task), nextFiring(right.task)) ||
    left.task.title.localeCompare(right.task.title)
  );
}

/** "In 13h", or "Now" for a run that is due. */
function untilLabel(at: number, nowMs: number): string {
  const ms = at - nowMs;
  if (ms < 60_000) return "Now";
  return `In ${formatRelativeElapsed(ms).value}`;
}

/** The list's Next column: when the rule fires, in words. */
export function nextFiringLabel(firing: NextFiring, nowMs: number): string {
  switch (firing.kind) {
    case "at":
      return untilLabel(firing.at, nowMs);
    case "turns":
      return firing.left === 1 ? "Next turn" : `In ${firing.left} turns`;
    case "event":
      return "On event";
    case "webhook":
      return "On request";
    case "none":
      return "Not scheduled";
  }
}

/** The list's Last run column: when it last ran and how that went. */
export function lastRunLabel(
  task: Pick<ScheduledTask, "lastRunAt" | "lastRunStatus">,
  nowMs: number,
): { readonly text: string; readonly tone: "failed" | "skipped" | "running" | "plain" } {
  if (task.lastRunStatus === "running") return { text: "Running", tone: "running" };
  if (task.lastRunAt === null) return { text: "Never", tone: "plain" };
  const elapsed = formatRelativeElapsed(Math.max(0, nowMs - Date.parse(task.lastRunAt)));
  const ago = elapsed.suffix === null ? elapsed.value : `${elapsed.value} ${elapsed.suffix}`;
  if (task.lastRunStatus === "failed") return { text: `Failed ${ago}`, tone: "failed" };
  if (task.lastRunStatus === "skipped") return { text: `Skipped ${ago}`, tone: "skipped" };
  return { text: ago.charAt(0).toUpperCase() + ago.slice(1), tone: "plain" };
}

/**
 * Every environment's automations in one list ordered by next firing. A thread scope keeps only
 * the automations that reach that thread, in its own environment.
 */
export function automationList(
  entries: ReadonlyArray<AutomationEntry>,
  options: {
    readonly thread: {
      readonly environmentId: EnvironmentId;
      readonly context: AutomationThreadContext;
    } | null;
    readonly filter: string;
    readonly status: AutomationStatusFilter;
    readonly nowMs: number;
  },
): AutomationList {
  const byEnvironment = new Map<EnvironmentId, ScheduledTask[]>();
  for (const { environmentId, task } of entries) {
    if (options.thread !== null && options.thread.environmentId !== environmentId) continue;
    const tasks = byEnvironment.get(environmentId) ?? [];
    tasks.push(task);
    byEnvironment.set(environmentId, tasks);
  }
  const rules: AutomationListRow[] = [];
  const off: AutomationListRow[] = [];
  const finished: AutomationListRow[] = [];
  const oneOffs: AutomationListRow[] = [];
  for (const [environmentId, tasks] of byEnvironment) {
    const sections = automationSections(tasks, {
      thread: options.thread?.context ?? null,
      filter: options.filter,
      status: options.status,
    });
    const place = (rows: ReadonlyArray<AutomationRowModel>, into: AutomationListRow[]) => {
      for (const row of rows) {
        (isAgentOneOff(row.task) ? oneOffs : into).push({ ...row, environmentId });
      }
    };
    place(sections.on, rules);
    place(sections.off, off);
    place(sections.completed, finished);
  }
  rules.sort(compareFiring);
  off.sort(compareFiring);
  finished.sort((a, b) => (b.task.lastRunAt ?? "").localeCompare(a.task.lastRunAt ?? ""));
  oneOffs.sort((a, b) => {
    const spent =
      Number(isSpentOneOff(a.task, options.nowMs)) - Number(isSpentOneOff(b.task, options.nowMs));
    return spent !== 0 ? spent : compareFiring(a, b);
  });
  return { rules, off, finished, oneOffs };
}

/** Which threads a rule reaches, in words: a thread, a project, or every project. */
export function automationScopeLabel(
  task: Pick<ScheduledTask, "schedule" | "threadId" | "projectId">,
  context: {
    readonly contextThreadId: string | undefined;
    readonly projectTitles: ReadonlyMap<ProjectId, string>;
  },
): string {
  const event = task.schedule.type === "event" ? task.schedule : null;
  const threads = event?.threadIds ?? [];
  if (threads.length > 0) {
    if (threads.length > 1) return `${threads.length} threads`;
    return threads[0] === context.contextThreadId ? "This thread" : "One thread";
  }
  if (event !== null) {
    const projects = scheduledTaskEventProjectIds(event);
    const [only] = projects;
    if (only === undefined) return "All projects";
    if (projects.length > 1) return `${projects.length} projects`;
    return context.projectTitles.get(only) ?? "Selected project";
  }
  if (task.threadId !== null) {
    return task.threadId === context.contextThreadId ? "This thread" : "One thread";
  }
  return context.projectTitles.get(task.projectId) ?? "Project";
}
