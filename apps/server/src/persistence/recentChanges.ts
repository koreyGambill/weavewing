import type { ApplicationProjectEvent, ThreadId } from "@weave/contracts";

/** The last event this process wrote about one thread or project, without its body. */
export type RecentChange =
  | { readonly sequence: number; readonly event: { readonly threadId: ThreadId } }
  | Pick<ApplicationProjectEvent, "sequence" | "aggregateKind" | "aggregateId" | "type">;

/** Far more than one transaction writes, and than commits between reading the head and asking. */
const REPLACED_KEPT = 4_096;

/**
 * Remembers which threads and projects changed since this process first wrote an event. One entry
 * each, so a client that was away for thousands of events can be told the few things to read again.
 * Whatever it cannot vouch for it answers with null.
 */
export function makeRecentChanges() {
  const latest = new Map<string, RecentChange>();
  /** What the newest writes replaced, oldest first, to look behind one or take it back. */
  let replaced: Array<{
    readonly sequence: number;
    readonly key: string;
    readonly previous: RecentChange | undefined;
  }> = [];
  /** Every event after this sequence is remembered. Null until the first write. */
  let completeAfter: number | null = null;
  let lastWritten = 0;

  const forget = (before: number) => {
    latest.clear();
    replaced = [];
    completeAfter = before;
  };

  /** Call right after the insert, before its transaction commits. */
  const record = (change: RecentChange) => {
    const { sequence } = change;
    // A rollback gives its numbers back, so the changes it had made never happened.
    while (replaced.length > 0 && replaced.at(-1)!.sequence >= sequence) {
      const { key, previous } = replaced.pop()!;
      if (previous === undefined) latest.delete(key);
      else latest.set(key, previous);
      lastWritten = sequence - 1;
    }
    // Any other step is an event that something else wrote, about a thread unknown here.
    if (completeAfter === null || sequence !== lastWritten + 1) forget(sequence - 1);
    const key =
      "aggregateKind" in change
        ? `project:${change.aggregateId}`
        : `thread:${change.event.threadId}`;
    replaced.push({ sequence, key, previous: latest.get(key) });
    if (replaced.length > 2 * REPLACED_KEPT) replaced = replaced.slice(-REPLACED_KEPT);
    latest.set(key, change);
    lastWritten = sequence;
  };

  /** What changed after one sequence up to `through`, a committed one, oldest first. */
  const between = (input: {
    readonly afterSequence: number;
    readonly through: number;
  }): ReadonlyArray<RecentChange> | null => {
    const { afterSequence, through } = input;
    if (completeAfter === null || afterSequence < completeAfter || through > lastWritten) {
      return null;
    }
    // Newer writes may still roll back, and hide what their threads did up to `through`.
    const asOfThrough = new Map<string, RecentChange | undefined>();
    let index = replaced.length;
    while (index > 0 && replaced[index - 1]!.sequence > through) {
      index -= 1;
      asOfThrough.set(replaced[index]!.key, replaced[index]!.previous);
    }
    if (index === 0 && through < lastWritten && (replaced[0]?.sequence ?? 0) > through + 1) {
      return null;
    }
    const changes: Array<RecentChange> = [];
    for (const [key, newest] of latest) {
      const change = asOfThrough.has(key) ? asOfThrough.get(key) : newest;
      if (change !== undefined && change.sequence > afterSequence) changes.push(change);
    }
    return changes.sort((left, right) => left.sequence - right.sequence);
  };

  return { record, between };
}
