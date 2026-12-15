import type { MessageFollowUp } from "@weave/contracts";

const isOpenTodo = (item: MessageFollowUp) => item.todo !== false && item.doneAt === null;

/** When an open to-do's reminder hides it, or null when nothing hides it now. */
export function snoozedUntil(item: MessageFollowUp, nowMs: number): string | null {
  return isOpenTodo(item) && item.remindAt !== undefined && Date.parse(item.remindAt) > nowMs
    ? item.remindAt
    : null;
}

/**
 * The open to-dos to act on now, in the list's order: a to-do snoozed with a reminder stays
 * hidden until the reminder is due or cancelled.
 */
export function activeFollowUps(
  items: ReadonlyArray<MessageFollowUp> | null | undefined,
  nowMs: number,
): ReadonlyArray<MessageFollowUp> {
  return (items ?? []).filter((item) => isOpenTodo(item) && snoozedUntil(item, nowMs) === null);
}

/** When the soonest snoozed open to-do comes back, or null while none is snoozed. */
export function nextFollowUpDueMs(
  items: ReadonlyArray<MessageFollowUp> | null | undefined,
  nowMs: number,
): number | null {
  let next: number | null = null;
  for (const item of items ?? []) {
    const until = snoozedUntil(item, nowMs);
    if (until === null) continue;
    const due = Date.parse(until);
    if (next === null || due < next) next = due;
  }
  return next;
}
