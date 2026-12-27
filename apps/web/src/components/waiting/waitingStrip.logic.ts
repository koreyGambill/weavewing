import { questionCorrectionChains } from "@weave/client-runtime/state/thread-questions";
import {
  isWaitingItemState,
  questionWaitingItems,
  threadQuestionRefLabel,
  type ThreadQuestion,
  waitingTotalWithAnswers,
  type ThreadQuestionSnoozeWake,
  type TrackedAnswerWaitingRow,
  type WaitingCounts,
  type WaitingItemKind,
  type WaitingItemSummary,
} from "@weave/contracts";
import type { ThreadWaitingAttention } from "@weave/client-runtime/waiting-attention";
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
  /** The same, by the button whose area would list them. */
  readonly unlistedBy: Readonly<Record<"questions" | "answers" | "tasks", number>>;
  /** Any question still waits on someone, so the questions panel has something to show. */
  readonly hasQuestions: boolean;
}

/** The buttons above the composer: what in the current thread waits on the user to act. */
export type LocalControlKind = "questions" | "answers" | "tasks" | "marks";

/** What the area above the composer can show: a button's kind, or Goals from the row below. */
export type LocalAreaKind = LocalControlKind | "goals" | "scheduled";

export interface LocalControlTab {
  readonly kind: LocalControlKind;
  readonly label: string;
  /** What waits on the user, shown on the button. */
  readonly count: number;
  /** What the button's content is made of, for screen readers. */
  readonly spoken: string;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/**
 * The buttons above the composer, in a fixed order, for what this thread alone asks the user to
 * act on. Snoozed, discussed and owed items wait on someone else and live in Collaboration, so a
 * kind with nothing actionable has no button, and a caught-up thread gets no row at all.
 */
export function localControlTabs(input: {
  readonly summary: WaitingStripSummary | null;
  /** The thread's open personal to-dos that are not snoozed. */
  readonly marks: number;
}): ReadonlyArray<LocalControlTab> {
  const { summary } = input;
  const countOf = (kind: WaitingItemKind) =>
    summary?.counts.find((entry) => entry.kind === kind)?.count ?? 0;
  const tabs: LocalControlTab[] = [];
  const asked = countOf("question");
  if (asked > 0)
    tabs.push({
      kind: "questions",
      label: "Questions",
      count: asked,
      spoken: plural(asked, "question", "questions"),
    });
  const toRead = summary?.answersToRead ?? 0;
  if (toRead > 0)
    tabs.push({
      kind: "answers",
      label: "Answers",
      count: toRead,
      spoken: trackedAnswerCountLabel(toRead, "to read"),
    });
  const todo = countOf("task");
  if (todo > 0)
    tabs.push({
      kind: "tasks",
      label: "Tasks",
      count: todo,
      spoken: plural(todo, "task", "tasks"),
    });
  if (input.marks > 0)
    tabs.push({
      kind: "marks",
      label: "Marks",
      count: input.marks,
      spoken: plural(input.marks, "to-do", "to-dos"),
    });
  return tabs;
}

/** `groups` with only the items waiting on the user to act, leaving kinds left empty out. */
export function actionableWaitingGroups(
  groups: ReturnType<typeof groupWaitingItems>,
): ReturnType<typeof groupWaitingItems> {
  return groups.flatMap((group) => {
    const items = group.items.filter((item) => item.state === "open" && item.sent !== true);
    return items.length === 0 ? [] : [{ kind: group.kind, items }];
  });
}

const spokenParts = (parts: ReadonlyArray<string | null>) =>
  parts.filter((part) => part !== null).join(", ") || "nothing waiting on you";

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
  const liveTotal = counts.live ?? live.length;
  const unlistedItems = Math.max(0, liveTotal - live.length);
  const listedQuestions = live.filter((row) => row.kind === "question").length;
  const unlistedAnswers = Math.max(0, (counts.answer ?? 0) + owedAnswers - listedAnswers);
  return {
    counts: WAITING_KINDS.flatMap((kind) =>
      counts[kind] > 0 ? [{ kind, count: counts[kind] }] : [],
    ),
    discussing,
    ...(counts.answer ? { answersToRead: counts.answer } : {}),
    ...(owedAnswers ? { owedAnswers } : {}),
    total,
    unlisted: unlistedItems + unlistedAnswers,
    // Counts stored without a live-question count cannot split the items, so each kind names all.
    unlistedBy: {
      questions:
        counts.liveQuestions === undefined
          ? unlistedItems
          : Math.max(0, counts.liveQuestions - listedQuestions),
      answers: unlistedAnswers,
      tasks:
        counts.liveQuestions === undefined
          ? unlistedItems
          : Math.max(0, liveTotal - counts.liveQuestions - (live.length - listedQuestions)),
    },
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

/**
 * A thread row's spoken attention, such as "3 waiting on you: 1 question, 2 tasks".
 * It names every kind the row marks with an icon, in the same order.
 */
export function waitingAttentionLabel(attention: ThreadWaitingAttention): string {
  const parts = [
    attention.request === null
      ? null
      : attention.request === "approval"
        ? "1 approval"
        : attention.request === "held"
          ? "1 message held by a restart"
          : "1 answer needed to go on",
    attention.questions > 0 ? plural(attention.questions, "question", "questions") : null,
    attention.answers > 0 ? trackedAnswerCountLabel(attention.answers, "to read") : null,
    attention.tasks > 0 ? plural(attention.tasks, "task", "tasks") : null,
  ];
  return `${attention.total} waiting on you: ${spokenParts(parts)}`;
}

/**
 * Changes whenever a question or task in the mirror changes, so the thread's workspace read
 * follows them.
 */
export const waitingRefreshKey = (waiting: ReadonlyArray<WaitingItemSummary> | undefined) =>
  (waiting ?? []).map((item) => `${item.key}:${item.state}:${item.sent === true}`).join(",");

/** A row of a thread's Collaboration history: something here that no longer waits on the user. */
export interface CollaborationHistoryRow {
  readonly key: string;
  readonly ref: string;
  readonly title: string;
  /** Where it stands, such as "Answered", "Snoozed" or "Owed". */
  readonly status: string;
  /** A snoozed question's wake, so the row says how it comes back. */
  readonly snooze?: ThreadQuestionSnoozeWake;
}

const ITEM_STATUS: Record<WaitingItemKind, Record<WaitingItemSummary["state"], string>> = {
  question: {
    open: "Answer sent",
    deferred: "Snoozed",
    discussing: "Discussing",
    settled: "Answered",
    dismissed: "Dismissed",
    replaced: "Replaced",
  },
  task: {
    open: "Sent",
    deferred: "Snoozed",
    discussing: "Discussing",
    settled: "Done",
    dismissed: "Cancelled",
    replaced: "Replaced",
  },
};

/** The shell drops closed questions and caps the rest. Use the thread workspace for history. */
export function earlierQuestions(questions: readonly ThreadQuestion[]): CollaborationHistoryRow[] {
  const waiting = collaborationHistory("questions", questionWaitingItems({ questions }), undefined);
  const byId = new Map(waiting.map((row) => [row.key, row]));
  const corrections = questionCorrectionChains(questions);
  return questions.toReversed().flatMap((question): CollaborationHistoryRow[] => {
    const correction = corrections.get(question.id);
    if (correction !== undefined && correction.latest !== question) return [];
    const original = correction?.prior[0] ?? question;
    const { id, prompt, state } = question;
    const ref = threadQuestionRefLabel(original);
    if (state === "open" || state === "deferred") {
      const row = byId.get(id);
      return row ? [{ ...row, key: original.id, ref, title: prompt }] : [];
    }
    const status =
      state === "answered"
        ? "Answered"
        : state === "replaced"
          ? "Replaced"
          : question.userChangedAt
            ? "Dismissed"
            : "Withdrawn";
    return [{ key: original.id, ref, title: prompt, status }];
  });
}

export function collaborationHistory(
  tab: "questions" | "answers" | "tasks",
  waiting: ReadonlyArray<WaitingItemSummary> | undefined,
  answers: ReadonlyArray<TrackedAnswerWaitingRow> | undefined,
): ReadonlyArray<CollaborationHistoryRow> {
  if (tab === "answers")
    return (answers ?? [])
      .filter((answer) => answer.state !== "answered")
      .map((answer) => ({
        key: answer.ref,
        ref: answer.ref,
        title: answer.title,
        status: answer.state === "owed" ? "Owed" : "Queued",
      }));
  const kind: WaitingItemKind = tab === "questions" ? "question" : "task";
  return (waiting ?? [])
    .filter((item) => item.kind === kind && !(item.state === "open" && item.sent !== true))
    .map((item) => ({
      key: item.key,
      ref: item.ref,
      title: item.title,
      status: ITEM_STATUS[kind][item.state],
      ...(item.state === "deferred" && item.snooze !== undefined ? { snooze: item.snooze } : {}),
    }));
}
