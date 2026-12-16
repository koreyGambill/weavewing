import type { EnvironmentId, ThreadId, WaitingCounts } from "@weave/contracts";

/** The thread-shell fields that say what waits on the user; both clients' shells carry them. */
export interface WaitingAttentionSource {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly archivedAt: string | null;
  readonly waitingCounts?: WaitingCounts | undefined;
}

/**
 * What waits on the user in one thread, each item once: open unsent questions (one per question,
 * even inside a design group), open tasks, and tracked answers to read. Deferred, discussing, sent
 * and owed items wait on someone else, so they are left out. Proposed decisions and instructions
 * wait quietly in the thread's Instructions, so they are left out too.
 */
export interface ThreadWaitingAttention {
  readonly questions: number;
  readonly tasks: number;
  readonly answers: number;
  readonly total: number;
}

const NOTHING: ThreadWaitingAttention = { questions: 0, tasks: 0, answers: 0, total: 0 };

/** Counts one thread, only where waiting cards are on, as the strip shows them. */
export function threadWaitingAttention(
  shell: Pick<WaitingAttentionSource, "waitingCounts">,
  waitingCardsOn: boolean,
): ThreadWaitingAttention {
  const counts = waitingCardsOn ? shell.waitingCounts : undefined;
  const questions = counts?.question ?? 0;
  const tasks = counts?.task ?? 0;
  const answers = counts?.answer ?? 0;
  const total = questions + tasks + answers;
  return total === 0 ? NOTHING : { questions, tasks, answers, total };
}

/** A kind a thread row marks with its own icon, as the composer's buttons name them. */
export type WaitingAttentionKind = "questions" | "answers" | "tasks";

export interface WaitingAttentionPart {
  readonly kind: WaitingAttentionKind;
  readonly count: number;
}

/** The kinds needing the user in the composer's order, each with its count; empty kinds are left out. */
export function waitingAttentionParts(
  attention: ThreadWaitingAttention,
): ReadonlyArray<WaitingAttentionPart> {
  const parts: ReadonlyArray<WaitingAttentionPart> = [
    { kind: "questions", count: attention.questions },
    { kind: "answers", count: attention.answers },
    { kind: "tasks", count: attention.tasks },
  ];
  return parts.filter((part) => part.count > 0);
}
