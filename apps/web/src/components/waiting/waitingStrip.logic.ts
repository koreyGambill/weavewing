import {
  isWaitingItemState,
  waitingTotalWithAnswers,
  type WaitingCounts,
  type WaitingItemKind,
  type WaitingItemSummary,
} from "@weave/contracts";
import {
  collapseWaitingGroups,
  type WaitingDisplayItem,
} from "@weave/client-runtime/design-groups";

const WAITING_KINDS: ReadonlyArray<WaitingItemKind> = ["question", "task"];

export const WAITING_KIND_LABEL: Record<WaitingItemKind, { one: string; many: string }> = {
  question: { one: "question", many: "questions" },
  task: { one: "task", many: "tasks" },
};

export const WAITING_KIND_HEADING: Record<WaitingItemKind, string> = {
  question: "Questions",
  task: "Tasks",
};

/** What the strip says: per-kind counts, discussions, and rows the capped list leaves out. */
export interface WaitingStripSummary {
  readonly counts: ReadonlyArray<{ readonly kind: WaitingItemKind; readonly count: number }>;
  readonly discussing: number;
  readonly answersToRead?: number;
  readonly owedAnswers?: number;
  readonly total: number;
  /** Items still waiting that the thread's capped rows do not list. */
  readonly unlisted: number;
  /** Any question still waits on someone, so the questions panel has something to show. */
  readonly hasQuestions: boolean;
}

/** The summary of a thread whose only waiting items are outside the mirror, such as decisions. */
export const NOTHING_WAITING: WaitingStripSummary = {
  counts: [],
  discussing: 0,
  total: 0,
  unlisted: 0,
  hasQuestions: false,
};

export function decisionCountLabel(count: number): string {
  return `${count} ${count === 1 ? "decision" : "decisions"} to confirm`;
}

/**
 * The strip's numbers. An older server mirrors no decision count, so the decisions this client
 * listed for the thread stand in for it, in both counts and in the number of threads waiting.
 */
export function waitingStripCounts(input: {
  readonly attention: {
    readonly thisThread: number;
    readonly allThreads: number;
    readonly threads: number;
  };
  readonly pendingDecisionCount: number | undefined;
  readonly listedDecisions: number;
}) {
  const mirrored = input.pendingDecisionCount ?? 0;
  const decisions = Math.max(mirrored, input.listedDecisions);
  const unmirrored = decisions - mirrored;
  return {
    decisions,
    thisThread: input.attention.thisThread + unmirrored,
    allThreads: input.attention.allThreads + unmirrored,
    threads: input.attention.threads + (unmirrored > 0 && input.attention.thisThread === 0 ? 1 : 0),
  };
}

/** Nothing in the thread to list: no count, discussion or owed answer. */
export const nothingToListHere = (thisThread: number, summary: WaitingStripSummary) =>
  thisThread === 0 && summary.total === 0 && summary.discussing === 0 && !summary.owedAnswers;

export function proposalCountLabel(count: number): string {
  return `${count} ${count === 1 ? "record proposal" : "record proposals"} to review`;
}

export function trackedAnswerCountLabel(count: number, status: "to read" | "owed"): string {
  return `${count} ${count === 1 ? "answer" : "answers"} ${status}`;
}

/**
 * Null when nothing waits on the user and nothing is being discussed, so the strip hides. Every
 * number comes from the exact counts, never from how many rows the thread lists.
 */
export function waitingStripSummary(
  rows: ReadonlyArray<WaitingItemSummary> | undefined,
  counts: WaitingCounts | undefined,
  listedAnswers = 0,
): WaitingStripSummary | null {
  if (counts === undefined) return null;
  const live = (rows ?? []).filter((row) => isWaitingItemState(row.state));
  // Counts stored before these numbers were kept lack them until the startup rebuild; the rows
  // then stand in, as they did before the numbers existed.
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
      Math.max(0, (counts.live ?? live.length) - live.length) +
      Math.max(0, (counts.answer ?? 0) + owedAnswers - listedAnswers),
    hasQuestions: hasLiveQuestions(rows, counts),
  };
}

/** Any question still waits on someone, from the exact count or, before it exists, the rows. */
export const hasLiveQuestions = (
  rows: ReadonlyArray<WaitingItemSummary> | undefined,
  counts: WaitingCounts | undefined,
): boolean =>
  counts?.liveQuestions === undefined
    ? (rows ?? []).some((row) => row.kind === "question" && isWaitingItemState(row.state))
    : counts.liveQuestions > 0;

/**
 * The thread's still-waiting items by kind, in the strip's order, each design group as one item;
 * empty kinds are left out.
 */
export function groupWaitingItems(
  waiting: ReadonlyArray<WaitingItemSummary> | undefined,
): ReadonlyArray<{
  readonly kind: WaitingItemKind;
  readonly items: ReadonlyArray<WaitingDisplayItem>;
}> {
  const live = (waiting ?? []).filter((item) => isWaitingItemState(item.state));
  return WAITING_KINDS.flatMap((kind) => {
    const items = collapseWaitingGroups(live.filter((item) => item.kind === kind));
    return items.length === 0 ? [] : [{ kind, items }];
  });
}

/** The row chip's accessible label, such as "3 waiting on you: 1 question, 2 tasks". */
export function waitingChipLabel(counts: WaitingCounts): string {
  const parts = WAITING_KINDS.flatMap((kind) =>
    counts[kind] > 0
      ? [
          `${counts[kind]} ${counts[kind] === 1 ? WAITING_KIND_LABEL[kind].one : WAITING_KIND_LABEL[kind].many}`,
        ]
      : [],
  );
  if (counts.answer) parts.push(`${counts.answer} ${counts.answer === 1 ? "answer" : "answers"}`);
  return `${waitingTotalWithAnswers(counts)} waiting on you: ${parts.join(", ")}`;
}

/**
 * Changes whenever a question or task in the mirror changes, so the thread's workspace read
 * follows them.
 */
export const waitingRefreshKey = (waiting: ReadonlyArray<WaitingItemSummary> | undefined) =>
  (waiting ?? []).map((item) => `${item.ref}:${item.state}:${item.sent === true}`).join(",");
