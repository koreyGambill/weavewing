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

export function decisionCountLabel(count: number): string {
  return `${count} ${count === 1 ? "decision" : "decisions"} to confirm`;
}

/** What the composer's row can open for the current thread. */
export type LocalControlKind = "questions" | "tasks" | "decisions" | "goals";

export interface LocalControlTab {
  readonly kind: LocalControlKind;
  readonly label: string;
  /** What waits on the user, shown on the button; zero shows none. */
  readonly count: number;
  /** What the button's content is made of, for screen readers. */
  readonly spoken: string;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/**
 * The buttons above the composer, in a fixed order, for what this thread alone has to show. A
 * kind with nothing to show has no button, so a thread with nothing gets no row at all.
 */
export function localControlTabs(input: {
  readonly summary: WaitingStripSummary | null;
  readonly groups: ReturnType<typeof groupWaitingItems>;
  readonly answerRows: number;
  readonly decisions: number;
  readonly proposals: number;
  readonly goals: boolean;
}): ReadonlyArray<LocalControlTab> {
  const { summary, groups } = input;
  const listed = (kind: WaitingItemKind) =>
    groups.find((group) => group.kind === kind)?.items ?? [];
  const discussing = (kind: WaitingItemKind) =>
    listed(kind).filter((item) => item.state === "discussing").length;
  const countOf = (kind: WaitingItemKind) =>
    summary?.counts.find((entry) => entry.kind === kind)?.count ?? 0;
  const tabs: LocalControlTab[] = [];
  if (summary !== null) {
    const asked = countOf("question");
    const toRead = summary.answersToRead ?? 0;
    const owed = summary.owedAnswers ?? 0;
    const talking = discussing("question");
    if (
      asked + toRead + owed + talking + input.answerRows > 0 ||
      listed("question").length > 0 ||
      summary.hasQuestions
    ) {
      tabs.push({
        kind: "questions",
        label: "Questions",
        count: asked + toRead,
        spoken: spokenParts([
          asked > 0 ? plural(asked, "question", "questions") : null,
          toRead > 0 ? trackedAnswerCountLabel(toRead, "to read") : null,
          owed > 0 ? trackedAnswerCountLabel(owed, "owed") : null,
          talking > 0 ? `${talking} discussing` : null,
        ]),
      });
    }
    const todo = countOf("task");
    if (todo > 0 || listed("task").length > 0) {
      const talkingTasks = discussing("task");
      tabs.push({
        kind: "tasks",
        label: "Tasks",
        count: todo,
        spoken: spokenParts([
          todo > 0 ? plural(todo, "task", "tasks") : null,
          talkingTasks > 0 ? `${talkingTasks} discussing` : null,
        ]),
      });
    }
  }
  if (input.decisions + input.proposals > 0) {
    tabs.push({
      kind: "decisions",
      label: "Decisions",
      count: input.decisions + input.proposals,
      spoken: spokenParts([
        input.decisions > 0 ? decisionCountLabel(input.decisions) : null,
        input.proposals > 0 ? proposalCountLabel(input.proposals) : null,
      ]),
    });
  }
  if (input.goals) tabs.push({ kind: "goals", label: "Goals", count: 0, spoken: "" });
  return tabs;
}

const spokenParts = (parts: ReadonlyArray<string | null>) =>
  parts.filter((part) => part !== null).join(", ") || "nothing waiting on you";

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
