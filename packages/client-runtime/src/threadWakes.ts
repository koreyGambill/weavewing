import {
  type ScheduledTaskId,
  type ScheduledTaskSummary,
  scheduledWakeLabel,
  type ThreadId,
} from "@weave/contracts";

import { readableMessageText } from "@weave/shared/composerContextReferences";
import { untilLabel } from "./relativeTime.ts";

/** A wake an agent set on this thread: what it waits on, and its time when it has one. */
export interface ThreadWake {
  readonly id: ScheduledTaskId;
  readonly title: string;
  /** The ISO time a timed wake fires at; null for a wake that waits on an event. */
  readonly at: string | null;
  /** The event an untimed wake waits on, such as `When task review finishes`. */
  readonly event: string | null;
  /** Why the wake could not fire; it stays until cancelled. Null for a pending wake. */
  readonly failed: string | null;
}

type ThreadWakeSource = Pick<
  ScheduledTaskSummary,
  "id" | "title" | "threadId" | "schedule" | "nextRunAt" | "wake" | "wakeError" | "message"
>;

/** What an untimed wake waits on, naming a watched thread by its title when the client knows it. */
function wakeEventLabel(
  schedule: NonNullable<ThreadWakeSource["schedule"]>,
  threadTitle: (threadId: ThreadId) => string | null,
): string | null {
  const wake = schedule.type === "interval" ? schedule.wakeWhen : undefined;
  const title = wake?.type === "thread_finished" ? threadTitle(wake.threadId) : null;
  return title ? `When thread “${title}” finishes` : scheduledWakeLabel(schedule);
}

/**
 * The thread's pending wakes, timed ones soonest first, then those that wait on an event.
 * `threadTitle` names a thread a wake waits on; without a title the wake shows the thread's id.
 */
export function resolveThreadWakes(
  threadId: ThreadId,
  tasks: ReadonlyArray<ThreadWakeSource> | null,
  threadTitle: (threadId: ThreadId) => string | null = () => null,
): ReadonlyArray<ThreadWake> {
  if (tasks === null) return [];
  // Hermes has no Array#toSorted, and the filtered copy is already a fresh array.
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
        event: task.schedule === undefined ? null : wakeEventLabel(task.schedule, threadTitle),
        failed: task.nextRunAt === null ? (task.wakeError ?? null) : null,
      }))
      .sort(
        (a, b) =>
          Number(a.failed !== null) - Number(b.failed !== null) ||
          (a.at === null || b.at === null
            ? Number(a.at === null) - Number(b.at === null)
            : Date.parse(a.at) - Date.parse(b.at)),
      )
  );
}

/** What a wake waits on, in words: `In 2h` for a timed one, or its event. */
function wakeWaitsOnPhrase(wake: ThreadWake, nowMs: number): string {
  if (wake.failed !== null) return "Failed";
  if (wake.at !== null) return untilLabel(Date.parse(wake.at), nowMs);
  return wake.event ?? "Waiting";
}

/**
 * The same phrase as it reads after a title, such as `in 2h` or `when task Review finishes`.
 * Only the first letter drops its capital, so task names and refs keep their own case.
 */
export function wakeWaitsOnDetail(wake: ThreadWake, nowMs: number): string {
  const phrase = wakeWaitsOnPhrase(wake, nowMs);
  return phrase.charAt(0).toLowerCase() + phrase.slice(1);
}

/** How many wakes, what the soonest waits on, and a description that lists them all. */
export function summarizeThreadWakes(
  wakes: ReadonlyArray<ThreadWake>,
  nowMs: number,
): { readonly count: number; readonly next: string; readonly description: string } | null {
  const [first] = wakes;
  if (first === undefined) return null;
  const list = wakes.map((wake) => `${wake.title} (${wakeWaitsOnPhrase(wake, nowMs)})`);
  return {
    count: wakes.length,
    next: wakeWaitsOnDetail(first, nowMs),
    description: `${wakes.length === 1 ? "Wake" : `${wakes.length} wakes`}: ${list.join(", ")}`,
  };
}

/** A message the user scheduled in a thread, as the row above its composer shows it. */
export interface ThreadScheduledMessage {
  readonly id: ScheduledTaskId;
  /** The ISO time it sends at. */
  readonly at: string;
  readonly preview: string;
  readonly attachmentCount: number;
  /** Why it could not send; it stays until it is sent again, edited or cancelled. */
  readonly failed: string | null;
}

/** The thread's scheduled messages, soonest first, then those that failed to send. */
export function resolveThreadScheduledMessages(
  threadId: ThreadId,
  tasks: ReadonlyArray<ThreadWakeSource> | null,
): ReadonlyArray<ThreadScheduledMessage> {
  if (tasks === null) return [];
  return tasks
    .flatMap((task) =>
      task.message === undefined ||
      task.threadId !== threadId ||
      task.schedule?.type !== "once" ||
      (task.nextRunAt === null && task.wakeError === undefined)
        ? []
        : [
            {
              id: task.id,
              at: task.schedule.runAt,
              preview: readableMessageText(task.message.preview),
              attachmentCount: task.message.attachmentCount,
              failed: task.nextRunAt === null ? (task.wakeError ?? null) : null,
            },
          ],
    )
    .sort(
      (a, b) =>
        Number(a.failed !== null) - Number(b.failed !== null) ||
        Date.parse(a.at) - Date.parse(b.at),
    );
}
