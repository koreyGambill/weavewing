import type { EnvironmentId, ScopedThreadRef, ThreadId, WaitingCounts } from "@weave/contracts";

/** The thread-shell fields that say what waits on the user; both clients' shells carry them. */
export interface WaitingAttentionSource {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly archivedAt: string | null;
  readonly waitingCounts?: WaitingCounts | undefined;
  readonly recordDraftCount?: number | undefined;
  readonly pendingDecisionCount?: number | undefined;
}

/**
 * What waits on the user in one thread, each item once: open unsent questions (one per question,
 * even inside a design group), open tasks, tracked answers to read, decisions awaiting
 * confirmation, and thread-record proposals. Deferred, discussing, sent and owed items wait on
 * someone else, so they are left out.
 */
export interface ThreadWaitingAttention {
  readonly questions: number;
  readonly tasks: number;
  readonly answers: number;
  readonly decisions: number;
  readonly proposals: number;
  readonly total: number;
}

const NOTHING: ThreadWaitingAttention = {
  questions: 0,
  tasks: 0,
  answers: 0,
  decisions: 0,
  proposals: 0,
  total: 0,
};

/**
 * Counts one thread. Questions, tasks and answers count only where waiting cards are on, as the
 * strip shows them; decisions and record proposals show either way, so they always count.
 */
export function threadWaitingAttention(
  shell: Omit<WaitingAttentionSource, "environmentId" | "id" | "archivedAt">,
  waitingCardsOn: boolean,
): ThreadWaitingAttention {
  const counts = waitingCardsOn ? shell.waitingCounts : undefined;
  const questions = counts?.question ?? 0;
  const tasks = counts?.task ?? 0;
  const answers = counts?.answer ?? 0;
  const decisions = shell.pendingDecisionCount ?? 0;
  const proposals = shell.recordDraftCount ?? 0;
  const total = questions + tasks + answers + decisions + proposals;
  return total === 0 ? NOTHING : { questions, tasks, answers, decisions, proposals, total };
}

/** A kind a thread row marks with its own icon, as the composer's buttons name them. */
export type WaitingAttentionKind = "questions" | "answers" | "tasks" | "decisions";

export interface WaitingAttentionPart {
  readonly kind: WaitingAttentionKind;
  readonly count: number;
}

/**
 * The kinds needing the user in the composer's order, each with its count; empty kinds are left
 * out. Record proposals count as decisions, as the composer's Decisions button holds both.
 */
export function waitingAttentionParts(
  attention: ThreadWaitingAttention,
): ReadonlyArray<WaitingAttentionPart> {
  const parts: ReadonlyArray<WaitingAttentionPart> = [
    { kind: "questions", count: attention.questions },
    { kind: "answers", count: attention.answers },
    { kind: "tasks", count: attention.tasks },
    { kind: "decisions", count: attention.decisions + attention.proposals },
  ];
  return parts.filter((part) => part.count > 0);
}

export interface WaitingAttentionTotals {
  /** What waits on the user in the current thread; zero without one. */
  readonly thisThread: number;
  /** What waits on the user across every unarchived thread, always including the current one. */
  readonly allThreads: number;
  /** How many threads have something waiting on the user. */
  readonly threads: number;
}

/**
 * The strip's two numbers, from shells the client already streams, so no thread is fetched. An
 * archived current thread still counts toward every thread, so "All threads" never reads less
 * than "This thread".
 */
export function waitingAttentionTotals(
  shells: Iterable<WaitingAttentionSource>,
  options: {
    readonly waitingCardsEnvironmentIds: ReadonlyArray<EnvironmentId>;
    readonly current: ScopedThreadRef | null;
  },
): WaitingAttentionTotals {
  const enabled = new Set(options.waitingCardsEnvironmentIds);
  let thisThread = 0;
  let allThreads = 0;
  let threads = 0;
  for (const shell of shells) {
    const isCurrent =
      options.current !== null &&
      shell.id === options.current.threadId &&
      shell.environmentId === options.current.environmentId;
    if (shell.archivedAt !== null && !isCurrent) continue;
    const { total } = threadWaitingAttention(shell, enabled.has(shell.environmentId));
    if (isCurrent) thisThread = total;
    if (total === 0) continue;
    allThreads += total;
    threads += 1;
  }
  return { thisThread, allThreads, threads };
}
