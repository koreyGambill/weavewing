import {
  isWaitingItemState,
  waitingTotalWithAnswers,
  type WaitingCounts,
  type WaitingItemKind,
  type WaitingItemSummary,
} from "@weave/contracts";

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
 * A waiting item as lists show it. A design group's choices show as one item, named and titled by
 * the group, that keeps its choices in `members` and stands where the first of them stood.
 */
export interface WaitingDisplayItem extends WaitingItemSummary {
  readonly members?: ReadonlyArray<WaitingItemSummary>;
}

/**
 * `items` with each design group's choices folded into one item. Its key is the choice to open
 * first, the first waiting on the user, and its state is that choice's.
 */
export function collapseWaitingGroups(
  items: ReadonlyArray<WaitingItemSummary>,
): ReadonlyArray<WaitingDisplayItem> {
  const members = new Map<string, WaitingItemSummary[]>();
  for (const item of items)
    if (item.group !== undefined)
      members.set(item.group, [...(members.get(item.group) ?? []), item]);
  const shown = new Set<string>();
  return items.flatMap((item): ReadonlyArray<WaitingDisplayItem> => {
    if (item.group === undefined) return [item];
    if (shown.has(item.group)) return [];
    shown.add(item.group);
    const choices = members.get(item.group) ?? [item];
    const lead =
      choices.find((choice) => choice.state === "open" && choice.sent !== true) ?? choices[0]!;
    return [{ ...lead, ref: item.group, title: item.groupTitle ?? lead.title, members: choices }];
  });
}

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
