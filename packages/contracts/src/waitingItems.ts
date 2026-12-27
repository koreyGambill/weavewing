import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, RetiredKey, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { GroupId } from "./groups.ts";
import {
  ThreadQuestionSnoozeWake,
  questionCorrectionChains,
  threadQuestionListTitle,
  threadQuestionTitle,
  type ListItem,
  type ThreadDesignGroup,
  type ThreadQuestion,
} from "./threadWorkspace.ts";
import type { TrackedAnswerWaitingRow } from "./trackedAnswers.ts";

/** What waits on the user: an agent's question or a task only the user can do. */
export const WaitingItemKind = Schema.Literals(["question", "task"]);
export type WaitingItemKind = typeof WaitingItemKind.Type;

/** What the user sees; each kind maps its own storage onto these. */
export const WaitingItemState = Schema.Literals([
  /** Waiting on the user. */
  "open",
  /** Question only: set aside, out of the count. */
  "deferred",
  /** The user sent a message about it; waiting on the agent. */
  "discussing",
  /** Answered, confirmed or done. */
  "settled",
  /** Closed without an answer; for a task, cancelled. */
  "dismissed",
  /** Question only. */
  "replaced",
]);
export type WaitingItemState = typeof WaitingItemState.Type;

export const WaitingItemSummary = Schema.Struct({
  kind: WaitingItemKind,
  /** Per-thread display ref such as Q3 or T2. A corrected question keeps its original ref. */
  ref: TrimmedNonEmptyString,
  /** The owning store's identity: the latest question id or list item id. */
  key: TrimmedNonEmptyString,
  title: Schema.String,
  state: WaitingItemState,
  settledBy: Schema.optional(Schema.Literals(["user", "agent"])),
  /** A user message carries its answer and its turn has not finished, so it waits on nobody. */
  sent: Schema.optional(Schema.Literal(true)),
  /** Question only: the user picked or wrote something that no message carries yet. */
  drafted: Schema.optional(Schema.Literal(true)),
  /** Question only: discussed after the user deferred it, so the agent hears both. */
  deferred: Schema.optional(Schema.Literal(true)),
  /** Question only: when a deferred question the user snoozed comes back. */
  snooze: Schema.optional(ThreadQuestionSnoozeWake),
  /** When the user last deferred, dismissed or reopened it. */
  userChangedAt: Schema.optional(IsoDateTime),
  /** When the agent asked it. Absent from older servers. */
  since: Schema.optional(IsoDateTime),
  /**
   * Question only: its design group. Each choice keeps its own row and its own place in the
   * counts; a client that shows the group as one item collapses its rows itself.
   */
  group: Schema.optional(TrimmedNonEmptyString),
  /** Question only: its design group's title, which names the group where it shows as one item. */
  groupTitle: Schema.optional(TrimmedNonEmptyString),
  /**
   * Question only: the initiative or goal the question was explicitly tagged with, as stored; it
   * may name a group since closed or gone. Unrelated to the design group in `group`.
   */
  targetGroupId: Schema.optional(GroupId),
});
export type WaitingItemSummary = typeof WaitingItemSummary.Type;

/**
 * Exact numbers for a thread's waiting items, which stay right when the listed rows are capped.
 * `question` and `task` count items waiting on the user: `open` and not `sent`. Every number
 * counts rows, one per question even within a design group, because clients show "+N more" as
 * a count minus the rows they list.
 */
export const WaitingCounts = Schema.Struct({
  question: NonNegativeInt,
  /** The retired Q&A kind; mobile builds from before its removal require the count. */
  qa: RetiredKey(0),
  task: NonNegativeInt,
  // Absent on a thread stored before they were kept, until its startup rebuild; a client then
  // derives them from the rows it has, so a missing number never reads as zero.
  /** Items the user is discussing, which wait on the agent. */
  discussing: Schema.optional(NonNegativeInt),
  /** Questions still waiting on someone: open, sent, deferred or discussing. */
  liveQuestions: Schema.optional(NonNegativeInt),
  /** Every item still waiting on someone, of any kind; rows past the cap are this minus those listed. */
  live: Schema.optional(NonNegativeInt),
  answer: Schema.optional(NonNegativeInt),
  owed: Schema.optional(NonNegativeInt),
});
export type WaitingCounts = typeof WaitingCounts.Type;

/** The most waiting rows a thread lists for display; counts stay exact past it. */
export const WAITING_ITEMS_LIMIT = 30;

const WAITING_KINDS: ReadonlyArray<WaitingItemKind> = ["question", "task"];

/** Open, deferred and discussing items are still waiting on someone. */
export const isWaitingItemState = (state: WaitingItemState): boolean =>
  state === "open" || state === "deferred" || state === "discussing";

/** Whether the item counts as waiting on the user. */
const waitingOnUser = (item: WaitingItemSummary): boolean =>
  item.state === "open" && item.sent !== true;

const waitingItemCounts = (items: ReadonlyArray<WaitingItemSummary>): WaitingCounts => {
  const counts = { question: 0, task: 0, discussing: 0, liveQuestions: 0, live: 0 };
  for (const item of items) {
    if (!isWaitingItemState(item.state)) continue;
    counts.live += 1;
    if (waitingOnUser(item)) counts[item.kind] += 1;
    if (item.state === "discussing") counts.discussing += 1;
    if (item.kind === "question") counts.liveQuestions += 1;
  }
  return counts;
};

export const waitingTotal = (counts: WaitingCounts | undefined): number =>
  counts === undefined ? 0 : counts.question + counts.task;

/** Counts items waiting on the user, including unread tracked answers. */
export const waitingTotalWithAnswers = (counts: WaitingCounts | undefined): number =>
  waitingTotal(counts) + (counts?.answer ?? 0);

export const sameWaitingCounts = (a: WaitingCounts | undefined, b: WaitingCounts | undefined) =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.question === b.question &&
    a.task === b.task &&
    a.discussing === b.discussing &&
    a.liveQuestions === b.liveQuestions &&
    a.answer === b.answer &&
    a.owed === b.owed &&
    a.live === b.live);

// What a capped list keeps first: what waits on the user, then on the agent, then set aside.
const capRank = (item: WaitingItemSummary) =>
  waitingOnUser(item) ? 0 : item.state === "discussing" ? 1 : 2;

const byKindThenOrder = <T extends { readonly item: WaitingItemSummary; readonly index: number }>(
  a: T,
  b: T,
) => WAITING_KINDS.indexOf(a.item.kind) - WAITING_KINDS.indexOf(b.item.kind) || a.index - b.index;

/** At most `limit` of the items still waiting, preferring what waits on the user, grouped by kind. */
function capWaiting(
  items: ReadonlyArray<WaitingItemSummary>,
  limit: number,
): ReadonlyArray<WaitingItemSummary> {
  return items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => isWaitingItemState(item.state))
    .sort((a, b) => capRank(a.item) - capRank(b.item) || a.index - b.index)
    .slice(0, limit)
    .sort(byKindThenOrder)
    .map(({ item }) => item);
}

/**
 * The thread's mirror from every item its stores report. Server logic reads its questions,
 * so every question is kept, closed ones the user changed included; tasks still
 * waiting are capped at `WAITING_ITEMS_LIMIT`, because only the display reads them.
 */
export function waitingMirror(
  items: ReadonlyArray<WaitingItemSummary>,
  answers: ReadonlyArray<TrackedAnswerWaitingRow> = [],
): {
  readonly waiting: ReadonlyArray<WaitingItemSummary>;
  readonly waitingCounts: WaitingCounts;
  readonly waitingAnswers?: ReadonlyArray<TrackedAnswerWaitingRow>;
} {
  const ranked = [
    ...items.flatMap((item) =>
      item.kind !== "question" && isWaitingItemState(item.state)
        ? [{ rank: capRank(item), item }]
        : [],
    ),
    ...answers.map((answer) => ({
      rank: answer.state === "answered" ? 0 : answer.state === "owed" ? 1 : 2,
      answer,
    })),
  ]
    .sort((a, b) => a.rank - b.rank)
    .slice(0, WAITING_ITEMS_LIMIT);
  const others = new Set(ranked.flatMap((part) => ("item" in part ? [part.item] : [])));
  const waitingAnswers = ranked.flatMap((part) => ("answer" in part ? [part.answer] : []));
  const counts = waitingItemCounts(items);
  const answer = answers.filter((row) => row.state === "answered").length;
  return {
    waiting: items
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => item.kind === "question" || others.has(item))
      .sort(byKindThenOrder)
      .map(({ item }) => item),
    waitingCounts:
      answers.length === 0
        ? counts
        : {
            ...counts,
            answer,
            owed: answers.length - answer,
          },
    ...(waitingAnswers.length > 0 ? { waitingAnswers } : {}),
  };
}

/** The rows a thread lists for display: at most `WAITING_ITEMS_LIMIT` still waiting. */
export const waitingDisplayRows = (
  waiting: ReadonlyArray<WaitingItemSummary>,
): ReadonlyArray<WaitingItemSummary> => capWaiting(waiting, WAITING_ITEMS_LIMIT);

const sameItem = (a: WaitingItemSummary, b: WaitingItemSummary) =>
  a.kind === b.kind &&
  a.ref === b.ref &&
  a.key === b.key &&
  a.title === b.title &&
  a.state === b.state &&
  a.settledBy === b.settledBy &&
  a.sent === b.sent &&
  a.drafted === b.drafted &&
  a.deferred === b.deferred &&
  JSON.stringify(a.snooze) === JSON.stringify(b.snooze) &&
  a.userChangedAt === b.userChangedAt &&
  a.since === b.since &&
  a.group === b.group &&
  a.groupTitle === b.groupTitle &&
  a.targetGroupId === b.targetGroupId;

export const sameWaitingItems = (
  a: ReadonlyArray<WaitingItemSummary>,
  b: ReadonlyArray<WaitingItemSummary>,
): boolean => a.length === b.length && a.every((item, index) => sameItem(item, b[index]!));

export const sameWaitingAnswers = (
  a: ReadonlyArray<TrackedAnswerWaitingRow>,
  b: ReadonlyArray<TrackedAnswerWaitingRow>,
): boolean =>
  a.length === b.length &&
  a.every((row, index) => {
    const other = b[index];
    return (
      row.ref === other?.ref &&
      row.title === other.title &&
      row.state === other.state &&
      row.since === other.since
    );
  });

const holdsDraft = (answer: ThreadQuestion["answer"]) =>
  answer !== null &&
  answer.submittedAt === null &&
  (answer.chosenOptionIds.length > 0 || answer.notes.trim() !== "");

/**
 * A thread workspace's questions as waiting rows: every open or deferred one, marked sent while
 * a user message carries its answer and discussing while the user took it into chat, plus each
 * one the user withdrew. A withdrawn question stays while the user's dismissal is unreported
 * history, so the agent's next user-message turn can name it and the timeline can show it.
 */
export const questionWaitingItems = (workspace: {
  readonly questions: ReadonlyArray<ThreadQuestion>;
  readonly designGroups?: ReadonlyArray<ThreadDesignGroup> | undefined;
}): ReadonlyArray<WaitingItemSummary> => {
  const corrections = questionCorrectionChains(workspace.questions);
  return workspace.questions.flatMap((question): ReadonlyArray<WaitingItemSummary> => {
    const groupTitle = question.design
      ? workspace.designGroups?.find((group) => group.id === question.design?.groupId)?.title
      : undefined;
    const common = {
      kind: "question" as const,
      ref: corrections.get(question.id)?.prior[0]?.id ?? question.id,
      key: question.id,
      title: threadQuestionListTitle(question.prompt),
      since: question.createdAt,
      ...(question.userChangedAt ? { userChangedAt: question.userChangedAt } : {}),
      ...(question.design ? { group: question.design.groupId } : {}),
      ...(groupTitle === undefined ? {} : { groupTitle }),
      ...(question.targetGroupId === undefined ? {} : { targetGroupId: question.targetGroupId }),
    };
    if (question.state === "open" || question.state === "deferred")
      return [
        {
          ...common,
          state: question.discussedInMessageId ? "discussing" : question.state,
          ...(question.sentInMessageId ? { sent: true as const } : {}),
          ...(!question.sentInMessageId &&
          !question.discussedInMessageId &&
          holdsDraft(question.answer)
            ? { drafted: true as const }
            : {}),
          ...(question.discussedInMessageId && question.state === "deferred"
            ? { deferred: true as const }
            : {}),
          ...(question.state === "deferred" && question.snooze
            ? { snooze: question.snooze.wake }
            : {}),
        },
      ];
    return question.state === "withdrawn" && question.userChangedAt
      ? [{ ...common, state: "dismissed", settledBy: "user" }]
      : [];
  });
};

/** A thread workspace's open user tasks as waiting rows, discussing while the user took one into chat. */
export const taskWaitingItems = (workspace: {
  readonly items: ReadonlyArray<ListItem>;
}): ReadonlyArray<WaitingItemSummary> =>
  workspace.items.flatMap((item) =>
    item.owner === "you" && item.state === "open"
      ? [
          {
            kind: "task" as const,
            ref: item.ref ?? "T",
            key: item.id,
            title: threadQuestionTitle(item.text),
            since: item.createdAt,
            state: item.discussedInMessageId ? ("discussing" as const) : ("open" as const),
          },
        ]
      : [],
  );
