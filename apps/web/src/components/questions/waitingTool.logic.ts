import type {
  EnvironmentId,
  ProjectId,
  ScopedThreadRef,
  ThreadQuestionSnoozeWake,
  TrackedAnswerWaitingRow,
  WaitingItemSummary,
} from "@weave/contracts";

import { collapseWaitingGroups, waitingRowKey } from "@weave/client-runtime/design-groups";
import { effectiveSnoozed } from "@weave/client-runtime/state/thread-settled";

export const WAITING_TABS = ["questions", "answers", "tasks", "decisions"] as const;
export type WaitingTab = (typeof WAITING_TABS)[number];

/** The few shell fields the Waiting tool reads, so streaming fields never reach it. */
export interface WaitingToolSource {
  readonly environmentId: EnvironmentId;
  readonly id: ScopedThreadRef["threadId"];
  readonly projectId: ProjectId;
  readonly title: string;
  /** ISO time of the thread's last change. */
  readonly updatedAt: string;
  readonly archivedAt: unknown;
  /** A run is going or queued, so the thread is not stopped on what waits. */
  readonly running: boolean;
  readonly waiting?: ReadonlyArray<WaitingItemSummary> | undefined;
  readonly waitingAnswers?: ReadonlyArray<TrackedAnswerWaitingRow> | undefined;
  readonly pendingDecisionCount?: number | undefined;
  readonly recordDraftCount?: number | undefined;
  /**
   * When the thread's own snooze ends, unless the thread has raised its hand since; null while it
   * is not snoozed. Whether that time has passed is left to the reader's clock.
   */
  readonly snoozedUntil?: string | null | undefined;
}

export interface WaitingToolRow {
  /** Unique across threads and tabs. */
  readonly key: string;
  readonly tab: WaitingRowTab;
  readonly thread: ScopedThreadRef;
  readonly threadKey: string;
  readonly threadTitle: string;
  readonly projectId: ProjectId;
  /** The per-thread label, such as Q3, T2 or A1. */
  readonly ref: string;
  /** The owning store's id: question id, list item id or ask id. */
  readonly itemKey: string;
  readonly title: string;
  /** When it started waiting: asked, or answered for an answer. Null from older servers. */
  readonly since: string | null;
  /** Question only: its design group, which the row stands for whole; `itemKey` is the choice to open. */
  readonly group?: string;
  /** The choices of a design group listed in this row, such as "Q4, Q5", so its G ref explains itself. */
  readonly groupChoices?: string;
  /** Question only: its thread has stopped with this question open, so nothing moves until you act. */
  readonly blocksThread: boolean;
  /** A set-aside question only: how it comes back. Absent, it waits for you to reopen it. */
  readonly snooze?: ThreadQuestionSnoozeWake;
  /** Its thread's snooze, as {@link WaitingToolSource.snoozedUntil}; null while not snoozed. */
  readonly snoozedUntil: string | null;
}

/** A thread whose decisions or thread record proposals await the user, from its shell's counts. */
export interface WaitingDecisionThread {
  readonly threadKey: string;
  readonly thread: ScopedThreadRef;
  readonly threadTitle: string;
  readonly projectId: ProjectId;
  /** Decisions awaiting confirmation. */
  readonly decisions: number;
  /** Thread record proposals awaiting review. */
  readonly proposals: number;
  /** Its thread's snooze, as {@link WaitingToolSource.snoozedUntil}; null while not snoozed. */
  readonly snoozedUntil: string | null;
}

/** The rows of the question, answer and task tabs; Decisions lists threads instead. */
export type WaitingRowTab = Exclude<WaitingTab, "decisions">;

export interface WaitingToolLists {
  readonly questions: ReadonlyArray<WaitingToolRow>;
  /** Questions you set aside; listed apart so they can be reopened, never counted. */
  readonly deferred: ReadonlyArray<WaitingToolRow>;
  readonly answers: ReadonlyArray<WaitingToolRow>;
  readonly tasks: ReadonlyArray<WaitingToolRow>;
  readonly decisions: ReadonlyArray<WaitingDecisionThread>;
}

function designGroupChoices(members: ReadonlyArray<{ readonly ref: string }>): string {
  return members.length <= 3
    ? members.map((member) => member.ref).join(", ")
    : `${members.length} choices`;
}

const waitsOnUser = (item: WaitingItemSummary) => item.state === "open" && item.sent !== true;

/** Whether a thread has any items that could contribute to the Waiting lists. */
export function hasWaitingItems(
  thread: Pick<
    WaitingToolSource,
    "waiting" | "waitingAnswers" | "pendingDecisionCount" | "recordDraftCount"
  >,
) {
  return Boolean(
    thread.waiting?.length ||
    thread.waitingAnswers?.length ||
    thread.pendingDecisionCount ||
    thread.recordDraftCount,
  );
}

/**
 * Everything waiting on the user across unarchived threads: where waiting cards are on, open
 * questions with the ones that stop a thread first, unread tracked answers and open tasks; and in
 * every environment, the threads with decisions or record proposals awaiting the user. Each tab
 * lists the most recently changed threads first and keeps each thread's own order.
 */
export function waitingToolLists(
  threads: ReadonlyArray<WaitingToolSource>,
  enabledEnvironmentIds: ReadonlyArray<EnvironmentId>,
): WaitingToolLists {
  const sorted = threads
    .filter((thread) => hasWaitingItems(thread) && thread.archivedAt === null)
    .toSorted((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const questions: WaitingToolRow[] = [];
  const deferred: WaitingToolRow[] = [];
  const answers: WaitingToolRow[] = [];
  const tasks: WaitingToolRow[] = [];
  const decisions: WaitingDecisionThread[] = [];
  for (const thread of sorted) {
    const ref = { environmentId: thread.environmentId, threadId: thread.id };
    const threadKey = `${thread.environmentId}:${thread.id}`;
    const pendingDecisions = thread.pendingDecisionCount ?? 0;
    const proposals = thread.recordDraftCount ?? 0;
    if (pendingDecisions + proposals > 0)
      decisions.push({
        threadKey,
        thread: ref,
        threadTitle: thread.title,
        projectId: thread.projectId,
        decisions: pendingDecisions,
        proposals,
        snoozedUntil: thread.snoozedUntil ?? null,
      });
    if (!enabledEnvironmentIds.includes(thread.environmentId)) continue;
    const row = (
      tab: WaitingRowTab,
      item: {
        readonly ref: string;
        readonly key: string;
        readonly title: string;
        readonly since?: string | undefined;
        readonly group?: string | undefined;
        readonly snooze?: ThreadQuestionSnoozeWake | undefined;
        readonly members?: ReadonlyArray<{ readonly ref: string }> | undefined;
      },
      blocksThread = false,
      setAside = false,
    ): WaitingToolRow => ({
      key: waitingRowKey(threadKey, tab, item, setAside),
      tab,
      thread: ref,
      threadKey,
      threadTitle: thread.title,
      projectId: thread.projectId,
      ref: item.ref,
      itemKey: item.key,
      title: item.title,
      since: item.since ?? null,
      ...(item.group === undefined ? {} : { group: item.group }),
      ...(item.members === undefined ? {} : { groupChoices: designGroupChoices(item.members) }),
      blocksThread,
      ...(setAside && item.snooze !== undefined ? { snooze: item.snooze } : {}),
      snoozedUntil: thread.snoozedUntil ?? null,
    });
    const waiting = thread.waiting ?? [];
    for (const item of collapseWaitingGroups(
      waiting.filter((item) => item.kind === "question" && waitsOnUser(item)),
    ))
      questions.push(row("questions", item, !thread.running));
    for (const item of collapseWaitingGroups(
      waiting.filter((item) => item.kind === "question" && item.state === "deferred"),
    ))
      deferred.push(row("questions", item, false, true));
    for (const item of waiting)
      if (item.kind === "task" && waitsOnUser(item)) tasks.push(row("tasks", item));
    for (const answer of thread.waitingAnswers ?? []) {
      if (answer.state === "answered")
        answers.push(
          row("answers", {
            ref: answer.ref,
            key: answer.ref,
            title: answer.title,
            since: answer.since,
          }),
        );
    }
  }
  return {
    questions: questions.toSorted((a, b) => Number(b.blocksThread) - Number(a.blocksThread)),
    deferred,
    answers,
    tasks,
    decisions,
  };
}

/** Only the rows of one thread, or every row when `threadKey` is null. */
export function filterWaitingLists(
  lists: WaitingToolLists,
  threadKey: string | null,
): WaitingToolLists {
  if (threadKey === null) return lists;
  const only = <Row extends { readonly threadKey: string }>(rows: ReadonlyArray<Row>) =>
    rows.filter((row) => row.threadKey === threadKey);
  return {
    questions: only(lists.questions),
    deferred: only(lists.deferred),
    answers: only(lists.answers),
    tasks: only(lists.tasks),
    decisions: only(lists.decisions),
  };
}

const NO_ROWS: WaitingToolLists = {
  questions: [],
  deferred: [],
  answers: [],
  tasks: [],
  decisions: [],
};

/**
 * The rows of threads that are awake at `now`, and apart the rows of threads still snoozed then.
 * With nothing snoozed, `awake` is `lists` itself.
 */
export function splitSnoozedThreads(
  lists: WaitingToolLists,
  now: string,
): { readonly awake: WaitingToolLists; readonly snoozed: WaitingToolLists } {
  const snoozed = (row: { readonly snoozedUntil: string | null }) =>
    row.snoozedUntil !== null &&
    effectiveSnoozed(
      { snoozedUntil: row.snoozedUntil, hasPendingApprovals: false, hasPendingUserInput: false },
      { now },
    );
  const all = [
    ...lists.questions,
    ...lists.deferred,
    ...lists.answers,
    ...lists.tasks,
    ...lists.decisions,
  ];
  if (!all.some(snoozed)) return { awake: lists, snoozed: NO_ROWS };
  const part = (keep: boolean) => {
    const only = <Row extends { readonly snoozedUntil: string | null }>(rows: ReadonlyArray<Row>) =>
      rows.filter((row) => snoozed(row) !== keep);
    return {
      questions: only(lists.questions),
      deferred: only(lists.deferred),
      answers: only(lists.answers),
      tasks: only(lists.tasks),
      decisions: only(lists.decisions),
    };
  };
  return { awake: part(true), snoozed: part(false) };
}

/** What one tab counts: its rows, set-aside questions left out, or its decisions and proposals. */
export function waitingTabCount(lists: WaitingToolLists, tab: WaitingTab): number {
  if (tab !== "decisions") return lists[tab].length;
  const totals = waitingDecisionTotals(lists);
  return totals.decisions + totals.proposals;
}

/** The threads the filter offers: each thread with a row, in list order. */
export function waitingFilterThreads(
  lists: WaitingToolLists,
): ReadonlyArray<{ readonly key: string; readonly title: string; readonly ref: ScopedThreadRef }> {
  const threads = new Map<string, { key: string; title: string; ref: ScopedThreadRef }>();
  for (const row of [
    ...lists.questions,
    ...lists.answers,
    ...lists.tasks,
    ...lists.decisions,
    ...lists.deferred,
  ])
    if (!threads.has(row.threadKey))
      threads.set(row.threadKey, { key: row.threadKey, title: row.threadTitle, ref: row.thread });
  return [...threads.values()];
}

/** How many decisions and record proposals the listed threads hold, each counted once. */
export function waitingDecisionTotals(lists: Pick<WaitingToolLists, "decisions">) {
  let decisions = 0;
  let proposals = 0;
  for (const thread of lists.decisions) {
    decisions += thread.decisions;
    proposals += thread.proposals;
  }
  return { decisions, proposals };
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/**
 * The rail badge: questions, tasks, decisions to confirm and record proposals to review, not
 * answers to read, which never stop an agent. `blocking` is set while a question stops a thread.
 * `label` names each part of `count`, for its tooltip and screen readers.
 */
export function waitingBadge(lists: WaitingToolLists): {
  readonly count: number;
  readonly blocking: boolean;
  readonly label: string;
} {
  const { decisions, proposals } = waitingDecisionTotals(lists);
  const parts = [
    lists.questions.length > 0 ? plural(lists.questions.length, "question", "questions") : null,
    lists.tasks.length > 0 ? plural(lists.tasks.length, "task", "tasks") : null,
    decisions > 0 ? plural(decisions, "decision to confirm", "decisions to confirm") : null,
    proposals > 0
      ? plural(proposals, "record proposal to review", "record proposals to review")
      : null,
  ].filter((part) => part !== null);
  return {
    count: lists.questions.length + lists.tasks.length + decisions + proposals,
    blocking: lists.questions.some((row) => row.blocksThread),
    label: parts.join(", "),
  };
}

const sameRow = (a: WaitingToolRow, b: WaitingToolRow) =>
  a.key === b.key &&
  a.ref === b.ref &&
  a.title === b.title &&
  a.since === b.since &&
  a.group === b.group &&
  a.groupChoices === b.groupChoices &&
  a.threadTitle === b.threadTitle &&
  a.projectId === b.projectId &&
  a.blocksThread === b.blocksThread &&
  a.snoozedUntil === b.snoozedUntil &&
  JSON.stringify(a.snooze) === JSON.stringify(b.snooze);

const sameRows = (a: ReadonlyArray<WaitingToolRow>, b: ReadonlyArray<WaitingToolRow>) =>
  a.length === b.length && a.every((row, index) => sameRow(row, b[index]!));

const sameDecisionThreads = (
  a: ReadonlyArray<WaitingDecisionThread>,
  b: ReadonlyArray<WaitingDecisionThread>,
) =>
  a.length === b.length &&
  a.every((row, index) => {
    const other = b[index]!;
    return (
      row.threadKey === other.threadKey &&
      row.threadTitle === other.threadTitle &&
      row.projectId === other.projectId &&
      row.decisions === other.decisions &&
      row.proposals === other.proposals &&
      row.snoozedUntil === other.snoozedUntil
    );
  });

export const sameWaitingLists = (a: WaitingToolLists, b: WaitingToolLists) =>
  sameRows(a.questions, b.questions) &&
  sameRows(a.deferred, b.deferred) &&
  sameRows(a.answers, b.answers) &&
  sameRows(a.tasks, b.tasks) &&
  sameDecisionThreads(a.decisions, b.decisions);
