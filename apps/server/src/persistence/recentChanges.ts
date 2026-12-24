import {
  isListedThreadLineage,
  type ApplicationProjectEvent,
  type ApplicationStoredEvent,
  type ThreadId,
} from "@weave/contracts";

/** The last event about one thread or project, without its body. */
export type RecentChange =
  | { readonly sequence: number; readonly event: { readonly threadId: ThreadId } }
  | Pick<ApplicationProjectEvent, "sequence" | "aggregateKind" | "aggregateId" | "type">;

export interface RecentChanges {
  /** Oldest first. */
  readonly changes: ReadonlyArray<RecentChange>;
  /** The newest event they cover. */
  readonly through: number;
  /** Whether a thread entered or left the settled ones, or one of those changed. */
  readonly settledMoved: boolean;
}

/** Reading this many changed threads costs about as much as reading the whole list. */
const CHANGES_KEPT = 200;

function movesSettled(stored: ApplicationStoredEvent): boolean {
  if ("aggregateKind" in stored) return false;
  const { event } = stored;
  if (event.type === "thread.unsettled") return true;
  return (
    event.type.startsWith("thread.") &&
    event.type !== "thread.visited" &&
    event.type !== "thread.marked-unread" &&
    "settledOverride" in event.payload &&
    event.payload.settledOverride === "settled" &&
    isListedThreadLineage(event.payload.lineage)
  );
}

/**
 * Remembers which threads and projects changed last, one entry each, so a client that was away for
 * thousands of events can be told the few things to read again. Whatever it cannot vouch for it
 * answers with null.
 */
export function makeRecentChanges() {
  /** The one that changed longest ago comes first. */
  const latest = new Map<string, RecentChange>();
  /** Every change after this sequence is remembered. */
  let completeAfter = Number.POSITIVE_INFINITY;
  let through = -1;
  let settledMovedAt = 0;

  /** Takes events that have committed, in commit order. */
  const record = (stored: ApplicationStoredEvent) => {
    const { sequence } = stored;
    if (sequence !== through + 1) {
      // Events in between were not reported here, so nothing before this one is certain.
      latest.clear();
      completeAfter = sequence - 1;
    }
    through = sequence;
    const project = "aggregateKind" in stored;
    const key = project ? `project:${stored.aggregateId}` : `thread:${stored.event.threadId}`;
    latest.delete(key);
    latest.set(
      key,
      project
        ? {
            sequence,
            aggregateKind: stored.aggregateKind,
            aggregateId: stored.aggregateId,
            type: stored.type,
          }
        : { sequence, event: { threadId: stored.event.threadId } },
    );
    if (movesSettled(stored)) settledMovedAt = sequence;
    if (latest.size > CHANGES_KEPT) {
      const [oldest, { sequence: forgotten }] = latest.entries().next().value!;
      latest.delete(oldest);
      completeAfter = forgotten;
    }
  };

  /** For events that may still be taken back: the next one recorded starts over. */
  const forget = () => {
    latest.clear();
    through = -1;
  };

  const since = (afterSequence: number): RecentChanges | null =>
    afterSequence < completeAfter || afterSequence > through
      ? null
      : {
          changes: [...latest.values()].filter(({ sequence }) => sequence > afterSequence),
          through,
          settledMoved: settledMovedAt > afterSequence,
        };

  return { record, forget, since };
}
