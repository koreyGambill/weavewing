import {
  type ScheduledTaskId,
  type ScheduledTaskSummary,
  scheduledWakeLabel,
  type ThreadId,
  type VcsStatusResult,
} from "@weave/contracts";
import {
  automationAppliesTo,
  automationOffForThread,
  type AutomationThreadContext,
} from "@weave/client-runtime/automations";
import type { ThreadPullRequestBadge } from "@weave/client-runtime/thread-pull-requests";

import {
  compareNextFiring,
  type NextFiring,
  nextFiring,
  nextFiringLabel,
} from "../automations/automationsTool.logic";
import { resolveDisplayedThreadPr } from "../ThreadStatusIndicators";

/**
 * The open pull request found for the thread's branch, for a thread whose shell links none. The
 * row's branch picker can show a ref the thread has not recorded yet, such as while a checkout
 * is in flight; until the two agree, the branch's pull request may belong to the other ref.
 */
export function resolveComposerRowBranchPullRequest(input: {
  readonly threadBranch: string | null;
  /** The ref the row's branch picker shows; undefined while no picker shows one. */
  readonly pickerBranch: string | null | undefined;
  readonly gitStatus: Pick<VcsStatusResult, "refName" | "pr"> | null;
}) {
  if (input.pickerBranch !== undefined && input.pickerBranch !== input.threadBranch) return null;
  return resolveDisplayedThreadPr({ threadBranch: input.threadBranch, gitStatus: input.gitStatus });
}

/** What the pull request chip reads: `#42`, and how many more the thread links. */
export interface ComposerRowPullRequestText {
  readonly primary: string;
  readonly more: number;
  /** The chip's whole value, such as `#42 +2`, shared by the chip and its ⋯ row. */
  readonly value: string;
}

/** The chip's text for the PR the thread shows, or null when it shows none. */
export function resolveComposerRowPullRequestText(input: {
  readonly badge: ThreadPullRequestBadge | null;
  readonly number: number | undefined;
}): ComposerRowPullRequestText | null {
  const { badge, number } = input;
  if (number === undefined) {
    if (badge?.kind !== "stack") return null;
    const primary = String(badge.layers);
    return { primary, more: 0, value: primary };
  }
  const more = badge === null ? 0 : badge.kind === "stack" ? badge.layers - 1 : badge.others;
  const primary = `#${number}`;
  return { primary, more, value: more > 0 ? `${primary} +${more}` : primary };
}

export interface ComposerRowAutomation {
  readonly id: ScheduledTaskId;
  readonly title: string;
  /**
   * `started` for the automation that created the thread, `targets` for one that sends to it,
   * `event` for a rule whose event filter reaches it.
   */
  readonly relation: "started" | "targets" | "event";
  /** False while the automation is paused. */
  readonly enabled: boolean;
  readonly next: NextFiring;
}

type ThreadAutomationSource = Pick<
  ScheduledTaskSummary,
  | "id"
  | "title"
  | "threadId"
  | "enabled"
  | "schedule"
  | "nextRunAt"
  | "disabledThreadIds"
  | "wake"
  | "wakeError"
>;

function composerAutomation(
  task: ThreadAutomationSource,
  relation: ComposerRowAutomation["relation"],
): ComposerRowAutomation {
  return {
    id: task.id,
    title: task.title,
    relation,
    enabled: task.enabled,
    next: nextFiring(task),
  };
}

/**
 * The automations that reach a thread: the one that started it first, then each task that sends
 * to it, then each event rule whose filter matches it and is not switched off there, once each.
 * `tasks` is null until the environment's list arrives, and a starter that list does not hold has
 * been deleted, so neither offers a chip that opens nothing.
 */
export function resolveThreadAutomations(input: {
  readonly threadId: ThreadId;
  readonly startedByTaskId: ScheduledTaskId | null | undefined;
  readonly tasks: ReadonlyArray<ThreadAutomationSource> | null;
  /** The thread's project and ancestors; null leaves event rules out. */
  readonly thread: AutomationThreadContext | null;
}): ReadonlyArray<ComposerRowAutomation> {
  const { threadId, startedByTaskId, thread } = input;
  if (input.tasks === null) return [];
  const tasks = input.tasks.filter((task) => task.wake !== true);
  const starter = startedByTaskId ? tasks.find((task) => task.id === startedByTaskId) : undefined;
  const started = starter ? [composerAutomation(starter, "started")] : [];
  const others = tasks.filter((task) => task.id !== startedByTaskId);
  const targeting = others
    .filter((task) => task.threadId === threadId)
    .map((task) => composerAutomation(task, "targets"));
  const events =
    thread === null
      ? []
      : others
          .filter(
            (task) =>
              task.threadId !== threadId &&
              task.schedule !== undefined &&
              automationAppliesTo({ threadId: task.threadId, schedule: task.schedule }, thread) ===
                "event" &&
              !automationOffForThread(task, thread.threadId),
          )
          .map((task) => composerAutomation(task, "event"));
  return [...started, ...targeting, ...events];
}

export interface ComposerRowAutomationsSummary {
  readonly count: number;
  /**
   * The soonest firing, such as `Nightly in 13h`; a lone automation that is not armed shows its
   * title instead, and several such show nothing.
   */
  readonly next: string | null;
  /** For the tooltip and accessible name. */
  readonly description: string;
}

/** When an automation fires next, as a phrase after its title, such as `in 13h`. */
export function automationNextPhrase(next: NextFiring, nowMs: number): string | null {
  return next.kind === "none" ? null : nextFiringLabel(next, nowMs).toLowerCase();
}

export function summarizeComposerRowAutomations(
  automations: ReadonlyArray<ComposerRowAutomation>,
  nowMs: number,
): ComposerRowAutomationsSummary | null {
  const [first] = automations;
  if (first === undefined) return null;
  const soonest = automations
    .filter((automation) => automation.next.kind !== "none")
    .toSorted((a, b) => compareNextFiring(a.next, b.next))[0];
  const phrase = soonest ? automationNextPhrase(soonest.next, nowMs) : null;
  const firing = soonest && phrase ? `${soonest.title} ${phrase}` : null;
  const count = automations.length;
  const next = firing ?? (count === 1 ? first.title : null);
  const description =
    count === 1
      ? `Automation: ${first.title}, ${
          phrase === null ? automationRelationLabel(first).toLowerCase() : `fires ${phrase}`
        }`
      : `Automations: ${automations.map((automation) => automation.title).join(", ")}${
          firing === null ? "" : `. Next: ${firing}`
        }`;
  return { count, next, description };
}

/** How an automation relates to the thread, and whether it is paused. */
export function automationRelationLabel(
  automation: Pick<ComposerRowAutomation, "relation" | "enabled">,
): string {
  const relation =
    automation.relation === "started"
      ? "Started this thread"
      : automation.relation === "targets"
        ? "Sends here"
        : "Runs on its events";
  return automation.enabled ? relation : `${relation} · paused`;
}

/** A wake an agent set on this thread: what it waits on, and its time when it has one. */
export interface ComposerRowWake {
  readonly id: ScheduledTaskId;
  readonly title: string;
  /** The ISO time a timed wake fires at; null for a wake that waits on an event. */
  readonly at: string | null;
  /** The event an untimed wake waits on, such as `When task review finishes`. */
  readonly event: string | null;
  /** Why the wake could not fire; it stays until cancelled. Null for a pending wake. */
  readonly failed: string | null;
}

/** The thread's pending wakes, timed ones soonest first, then those that wait on an event. */
export function resolveThreadWakes(
  threadId: ThreadId,
  tasks: ReadonlyArray<ThreadAutomationSource> | null,
): ReadonlyArray<ComposerRowWake> {
  if (tasks === null) return [];
  return (
    tasks
      // A wake with no run ahead either failed, and shows why, or is done and about to go.
      .filter(
        (task) =>
          task.wake === true &&
          task.threadId === threadId &&
          (task.nextRunAt !== null || task.wakeError !== undefined),
      )
      .map((task) => ({
        id: task.id,
        title: task.title,
        at: task.schedule?.type === "once" ? task.schedule.runAt : null,
        event: task.schedule === undefined ? null : scheduledWakeLabel(task.schedule),
        failed: task.nextRunAt === null ? (task.wakeError ?? null) : null,
      }))
      .toSorted(
        (a, b) =>
          Number(a.failed !== null) - Number(b.failed !== null) ||
          (a.at === null || b.at === null
            ? Number(a.at === null) - Number(b.at === null)
            : Date.parse(a.at) - Date.parse(b.at)),
      )
  );
}

/** What a wake waits on, in words: `in 2h` for a timed one, or its event. */
export function wakeWaitsOnPhrase(wake: ComposerRowWake, nowMs: number): string {
  if (wake.failed !== null) return "Failed";
  if (wake.at !== null) return nextFiringLabel({ kind: "at", at: Date.parse(wake.at) }, nowMs);
  return wake.event ?? "Waiting";
}

export function summarizeComposerRowWakes(
  wakes: ReadonlyArray<ComposerRowWake>,
  nowMs: number,
): { readonly count: number; readonly next: string; readonly description: string } | null {
  const [first] = wakes;
  if (first === undefined) return null;
  const next = wakeWaitsOnPhrase(first, nowMs);
  const list = wakes.map((wake) => `${wake.title} (${wakeWaitsOnPhrase(wake, nowMs)})`);
  return {
    count: wakes.length,
    next: next.charAt(0).toLowerCase() + next.slice(1),
    description: `${wakes.length === 1 ? "Wake" : `${wakes.length} wakes`}: ${list.join(", ")}`,
  };
}
