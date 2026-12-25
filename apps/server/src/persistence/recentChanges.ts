import type { ApplicationProjectEvent, ThreadId } from "@weave/contracts";
import { turnItemCanChangeUserWait } from "@weave/shared/agentAwareness";

/** The parts of an event that say what it changed, as published or as read from the log. */
export type ChangeEvent =
  | Pick<ApplicationProjectEvent, "sequence" | "aggregateKind" | "aggregateId" | "type">
  | {
      readonly sequence: number;
      readonly event: {
        readonly threadId: ThreadId;
        readonly type: string;
        /** Only an item's own type is read. */
        readonly payload: unknown;
      };
    };

/** Whether an event only adds to a thread's transcript. The shell leaves these out for a subagent. */
export function isTranscriptUpdate(stored: ChangeEvent): boolean {
  if ("aggregateKind" in stored) return false;
  const { event } = stored;
  return (
    event.type === "node.updated" ||
    event.type === "provider-turn.updated" ||
    event.type === "message.updated" ||
    (event.type === "turn-item.updated" &&
      !turnItemCanChangeUserWait(event.payload as { readonly type: string }))
  );
}

/** The last event about one thread or project, without its body. */
export type RecentChange =
  | { readonly sequence: number; readonly event: { readonly threadId: ThreadId } }
  | Pick<ApplicationProjectEvent, "sequence" | "aggregateKind" | "aggregateId" | "type">;

interface Remembered {
  readonly change: RecentChange;
  /** Its last event that was no transcript update, or 0 when that is no longer remembered. */
  readonly otherAt: number;
}

export interface RecentChanges {
  /** Oldest first. */
  readonly changes: ReadonlyArray<Remembered>;
  /** The newest event they cover. */
  readonly through: number;
}

/** Reading this many changed threads costs about as much as reading the whole list. */
const CHANGES_KEPT = 200;

/**
 * Remembers which threads and projects changed last, one entry each, so a client that was away for
 * thousands of events can be told the few things to read again. Whatever it cannot vouch for it
 * answers with null.
 */
export function makeRecentChanges() {
  /** The one that changed longest ago comes first. */
  const latest = new Map<string, Remembered>();
  /** Every change after this sequence is remembered. */
  let completeAfter = Number.POSITIVE_INFINITY;
  let through = -1;

  /** Takes events that have committed, in commit order. */
  const record = (stored: ChangeEvent) => {
    const { sequence } = stored;
    if (sequence !== through + 1) {
      // Events in between were not reported here, so nothing before this one is certain.
      latest.clear();
      completeAfter = sequence - 1;
    }
    through = sequence;
    const project = "aggregateKind" in stored;
    const key = project ? `project:${stored.aggregateId}` : `thread:${stored.event.threadId}`;
    const otherAt = isTranscriptUpdate(stored) ? (latest.get(key)?.otherAt ?? 0) : sequence;
    latest.delete(key);
    latest.set(key, {
      change: project
        ? {
            sequence,
            aggregateKind: stored.aggregateKind,
            aggregateId: stored.aggregateId,
            type: stored.type,
          }
        : { sequence, event: { threadId: stored.event.threadId } },
      otherAt,
    });
    if (latest.size > CHANGES_KEPT) {
      const [oldest, forgotten] = latest.entries().next().value!;
      latest.delete(oldest);
      completeAfter = forgotten.change.sequence;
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
          changes: [...latest.values()].filter(({ change }) => change.sequence > afterSequence),
          through,
        };

  return { record, forget, since };
}
