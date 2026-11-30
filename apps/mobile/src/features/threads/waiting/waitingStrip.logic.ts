import {
  isWaitingItemState,
  waitingTotal,
  waitingTotalWithAnswers,
  type WaitingCounts,
  type WaitingItemKind,
  type WaitingItemSummary,
} from "@t3tools/contracts";

const WAITING_KINDS: ReadonlyArray<WaitingItemKind> = ["question", "qa", "task"];

export const WAITING_KIND_LABEL: Record<WaitingItemKind, { one: string; many: string }> = {
  question: { one: "question", many: "questions" },
  qa: { one: "change to check", many: "changes to check" },
  task: { one: "task", many: "tasks" },
};

export const WAITING_KIND_HEADING: Record<WaitingItemKind, string> = {
  question: "Questions",
  qa: "QA",
  task: "Tasks",
};

export interface WaitingSummary {
  readonly counts: ReadonlyArray<{ readonly kind: WaitingItemKind; readonly count: number }>;
  readonly discussing: number;
  /** Tracked answers the user has not read yet. */
  readonly answersToRead?: number;
  /** Tracked asks the agent still owes an answer. */
  readonly owedAnswers?: number;
  readonly total: number;
  /** Items still waiting that the thread's capped rows do not list. */
  readonly unlisted: number;
}

export function trackedAnswerCountLabel(count: number, status: "to read" | "owed"): string {
  return `${count} ${count === 1 ? "answer" : "answers"} ${status}`;
}

/**
 * What the strip says, or null when nothing waits on the user, nothing is being discussed and
 * no answer is owed. Every number comes from the exact counts, never from how many rows the
 * thread lists. Pass the number of shell answer rows, or null once all answers are loaded.
 */
export function waitingSummary(
  rows: ReadonlyArray<WaitingItemSummary> | undefined,
  counts: WaitingCounts | undefined,
  listedAnswers: number | null = 0,
): WaitingSummary | null {
  if (counts === undefined) return null;
  const live = (rows ?? []).filter((row) => isWaitingItemState(row.state));
  // An older server omits `discussing` and `live`; the rows stand in for the first, and without
  // the second nothing claims that rows are missing. It omits `answer` and `owed` too, which
  // then count nothing.
  const discussing = counts.discussing ?? live.filter((row) => row.state === "discussing").length;
  const total = waitingTotalWithAnswers(counts);
  const owedAnswers = counts.owed ?? 0;
  if (total === 0 && discussing === 0 && owedAnswers === 0) return null;
  return {
    counts: WAITING_KINDS.flatMap((kind) =>
      counts[kind] > 0 ? [{ kind, count: counts[kind] }] : [],
    ),
    discussing,
    ...(counts.answer ? { answersToRead: counts.answer } : {}),
    ...(owedAnswers ? { owedAnswers } : {}),
    total,
    unlisted:
      (counts.live === undefined ? 0 : Math.max(0, counts.live - live.length)) +
      (listedAnswers === null
        ? 0
        : Math.max(0, (counts.answer ?? 0) + owedAnswers - listedAnswers)),
  };
}

/**
 * The thread's rows with its question rows replaced by `questionRows`, every open and deferred
 * question the client has loaded, since the thread's own rows are capped. Without them the rows
 * are kept as they are.
 */
export function withQuestionRows(
  rows: ReadonlyArray<WaitingItemSummary> | undefined,
  questionRows: ReadonlyArray<WaitingItemSummary> | undefined,
): ReadonlyArray<WaitingItemSummary> | undefined {
  if (questionRows === undefined) return rows;
  return [...questionRows, ...(rows ?? []).filter((row) => row.kind !== "question")];
}

/** The still-waiting rows by kind, in the strip's order; empty kinds are left out. */
export function groupWaitingRows(
  rows: ReadonlyArray<WaitingItemSummary> | undefined,
): ReadonlyArray<{
  readonly kind: WaitingItemKind;
  readonly items: ReadonlyArray<WaitingItemSummary>;
}> {
  const live = (rows ?? []).filter((row) => isWaitingItemState(row.state));
  return WAITING_KINDS.flatMap((kind) => {
    const items = live.filter((item) => item.kind === kind);
    return items.length === 0 ? [] : [{ kind, items }];
  });
}

/** Per-kind counts in words, such as "1 question, 2 tasks". */
export function waitingCountsPhrase(counts: WaitingCounts): string {
  return WAITING_KINDS.flatMap((kind) =>
    counts[kind] > 0
      ? [
          `${counts[kind]} ${counts[kind] === 1 ? WAITING_KIND_LABEL[kind].one : WAITING_KIND_LABEL[kind].many}`,
        ]
      : [],
  ).join(", ");
}

/** A thread row's spoken waiting count, such as "3 waiting on you: 1 question, 2 tasks". */
export function waitingBadgeLabel(counts: WaitingCounts | undefined): string | null {
  const total = waitingTotal(counts);
  return counts === undefined || total === 0
    ? null
    : `${total} waiting on you: ${waitingCountsPhrase(counts)}`;
}

/** Why a listed row is not counted as waiting on the user, if it is not. */
export function waitingRowNote(row: WaitingItemSummary): string | null {
  if (row.sent === true) return "Answer queued";
  if (row.state === "deferred") return "Deferred";
  if (row.state === "discussing") return "Discussing";
  if (row.state === "problem") return "Agent fixing";
  return null;
}

/** `landingId/changeId` back into its parts; null for a key without a change id. */
export function qaKeyParts(
  key: string,
): { readonly landingId: string; readonly changeId: string } | null {
  const slash = key.indexOf("/");
  if (slash <= 0 || slash === key.length - 1) return null;
  return { landingId: key.slice(0, slash), changeId: key.slice(slash + 1) };
}
