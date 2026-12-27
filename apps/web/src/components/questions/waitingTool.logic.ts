import type {
  EnvironmentId,
  ProjectId,
  ScopedThreadRef,
  ThreadFlagWaitingRow,
  ThreadQuestionSnoozeWake,
  TrackedAnswerWaitingRow,
  WaitingItemSummary,
} from "@weave/contracts";

import { collapseWaitingGroups, waitingRowKey } from "@weave/client-runtime/design-groups";
import { effectiveSnoozed } from "@weave/client-runtime/state/thread-settled";
import type { ThreadRequest } from "@weave/client-runtime/waiting-attention";

export const WAITING_TABS = ["questions", "answers", "tasks", "flags"] as const;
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
  readonly waitingFlags?: ReadonlyArray<ThreadFlagWaitingRow> | undefined;
  /** What the thread has stopped on until the user approves or answers. */
  readonly request?: ThreadRequest | null | undefined;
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
  /** Question only: your draft on it, or on a choice of its group, has not gone out. */
  readonly drafted?: true;
  /** A set-aside question only: how it comes back. Absent, it waits for you to reopen it. */
  readonly snooze?: ThreadQuestionSnoozeWake;
  /** Its thread's snooze, as {@link WaitingToolSource.snoozedUntil}; null while not snoozed. */
  readonly snoozedUntil: string | null;
  /** Flag only: open, received with Got it, or dismissed. */
  readonly flagState?: ThreadFlagWaitingRow["state"];
  /** Flag only: the goal it was flagged for. */
  readonly targetGroupId?: string;
}

/** A thread that has stopped until the user approves or answers in it. */
export interface WaitingRequestRow extends Pick<
  WaitingToolRow,
  "key" | "thread" | "threadKey" | "threadTitle" | "projectId" | "snoozedUntil"
> {
  readonly request: ThreadRequest;
}

/** The rows of the question, answer, task and flag tabs. */
export type WaitingRowTab = WaitingTab;

export interface WaitingToolLists {
  /** Threads that have stopped, shown above the questions and counted with them. */
  readonly requests: ReadonlyArray<WaitingRequestRow>;
  readonly questions: ReadonlyArray<WaitingToolRow>;
  /** Questions you set aside; listed apart so they can be reopened, never counted. */
  readonly deferred: ReadonlyArray<WaitingToolRow>;
  readonly answers: ReadonlyArray<WaitingToolRow>;
  readonly tasks: ReadonlyArray<WaitingToolRow>;
  /** Open flags: passages an agent flagged for you to act on later. */
  readonly flags: ReadonlyArray<WaitingToolRow>;
  /** Flags you received or dismissed; listed apart so they can be undone or restored, never counted. */
  readonly settledFlags: ReadonlyArray<WaitingToolRow>;
}

function designGroupChoices(members: ReadonlyArray<{ readonly ref: string }>): string {
  return members.length <= 3
    ? members.map((member) => member.ref).join(", ")
    : `${members.length} choices`;
}

const waitsOnUser = (item: WaitingItemSummary) => item.state === "open" && item.sent !== true;

/** Whether a thread has any items that could contribute to the Waiting lists. */
export function hasWaitingItems(
  thread: Pick<WaitingToolSource, "waiting" | "waitingAnswers" | "waitingFlags">,
) {
  return Boolean(
    thread.waiting?.length || thread.waitingAnswers?.length || thread.waitingFlags?.length,
  );
}

/**
 * Everything waiting on the user across unarchived threads: threads stopped on a request, and the
 * cards where waiting cards are on. Newest thread changes first, questions that stop a thread before others.
 */
export function waitingToolLists(
  threads: ReadonlyArray<WaitingToolSource>,
  enabledEnvironmentIds: ReadonlyArray<EnvironmentId>,
): WaitingToolLists {
  const sorted = threads
    .filter((thread) => thread.archivedAt === null && (thread.request || hasWaitingItems(thread)))
    .toSorted((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const requests: WaitingRequestRow[] = [];
  const questions: WaitingToolRow[] = [];
  const deferred: WaitingToolRow[] = [];
  const answers: WaitingToolRow[] = [];
  const tasks: WaitingToolRow[] = [];
  const flags: WaitingToolRow[] = [];
  const settledFlags: WaitingToolRow[] = [];
  for (const thread of sorted) {
    const ref = { environmentId: thread.environmentId, threadId: thread.id };
    const threadKey = `${thread.environmentId}:${thread.id}`;
    if (thread.request)
      requests.push({
        key: `${threadKey}:request`,
        thread: ref,
        threadKey,
        threadTitle: thread.title,
        projectId: thread.projectId,
        request: thread.request,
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
        readonly drafted?: true | undefined;
        readonly members?:
          | ReadonlyArray<{ readonly ref: string; readonly drafted?: true | undefined }>
          | undefined;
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
      ...(item.drafted || item.members?.some((member) => member.drafted)
        ? { drafted: true as const }
        : {}),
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
    for (const flag of thread.waitingFlags ?? []) {
      const flagRow: WaitingToolRow = {
        ...row("flags", { ref: flag.ref, key: flag.ref, title: flag.reason, since: flag.since }),
        flagState: flag.state,
        ...(flag.targetGroupId === undefined ? {} : { targetGroupId: flag.targetGroupId }),
      };
      (flag.state === "open" ? flags : settledFlags).push(flagRow);
    }
  }
  return {
    requests,
    questions: questions.toSorted((a, b) => Number(b.blocksThread) - Number(a.blocksThread)),
    deferred,
    answers,
    tasks,
    flags,
    settledFlags,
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
    requests: only(lists.requests),
    questions: only(lists.questions),
    deferred: only(lists.deferred),
    answers: only(lists.answers),
    tasks: only(lists.tasks),
    flags: only(lists.flags),
    settledFlags: only(lists.settledFlags),
  };
}

const NO_ROWS: WaitingToolLists = {
  requests: [],
  questions: [],
  deferred: [],
  answers: [],
  tasks: [],
  flags: [],
  settledFlags: [],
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
    ...lists.requests,
    ...lists.questions,
    ...lists.deferred,
    ...lists.answers,
    ...lists.tasks,
    ...lists.flags,
    ...lists.settledFlags,
  ];
  if (!all.some(snoozed)) return { awake: lists, snoozed: NO_ROWS };
  const part = (keep: boolean) => {
    const only = <Row extends { readonly snoozedUntil: string | null }>(rows: ReadonlyArray<Row>) =>
      rows.filter((row) => snoozed(row) !== keep);
    return {
      requests: only(lists.requests),
      questions: only(lists.questions),
      deferred: only(lists.deferred),
      answers: only(lists.answers),
      tasks: only(lists.tasks),
      flags: only(lists.flags),
      settledFlags: only(lists.settledFlags),
    };
  };
  return { awake: part(true), snoozed: part(false) };
}

/**
 * One listed flag row of each thread whose shell lists as many flags as it ever lists, in list
 * order, so the thread's older flags can be read on request and shown like it.
 */
export function cappedFlagThreads(
  lists: Pick<WaitingToolLists, "flags" | "settledFlags">,
  cappedThreadKeys: ReadonlySet<string>,
): ReadonlyArray<WaitingToolRow> {
  const threads = new Map<string, WaitingToolRow>();
  for (const row of [...lists.flags, ...lists.settledFlags])
    if (cappedThreadKeys.has(row.threadKey) && !threads.has(row.threadKey))
      threads.set(row.threadKey, row);
  return [...threads.values()];
}

/** Flags a full shell left out, as rows like `like`, a listed flag row of the same thread. */
export function earlierFlagRows(
  like: WaitingToolRow,
  flags: ReadonlyArray<ThreadFlagWaitingRow>,
): ReadonlyArray<WaitingToolRow> {
  return flags.map((flag) => ({
    key: waitingRowKey(like.threadKey, "flags", { key: flag.ref }),
    tab: "flags",
    thread: like.thread,
    threadKey: like.threadKey,
    threadTitle: like.threadTitle,
    projectId: like.projectId,
    ref: flag.ref,
    itemKey: flag.ref,
    title: flag.reason,
    since: flag.since,
    blocksThread: false,
    snoozedUntil: like.snoozedUntil,
    flagState: flag.state,
    ...(flag.targetGroupId === undefined ? {} : { targetGroupId: flag.targetGroupId }),
  }));
}

/** What one tab counts: its rows, stopped threads with the questions, and nothing set aside. */
export function waitingTabCount(lists: WaitingToolLists, tab: WaitingTab): number {
  return lists[tab].length + (tab === "questions" ? lists.requests.length : 0);
}

/** How many threads besides `threadKey` have something in the tab. */
export function otherWaitingThreads(
  lists: WaitingToolLists,
  tab: WaitingTab,
  threadKey: string,
): number {
  const rows = [...lists[tab], ...(tab === "questions" ? lists.requests : [])];
  return new Set(rows.map((row) => row.threadKey).filter((key) => key !== threadKey)).size;
}

/** The threads the filter offers: each thread with a row, in list order. */
export function waitingFilterThreads(
  lists: WaitingToolLists,
): ReadonlyArray<{ readonly key: string; readonly title: string; readonly ref: ScopedThreadRef }> {
  const threads = new Map<string, { key: string; title: string; ref: ScopedThreadRef }>();
  for (const row of [
    ...lists.requests,
    ...lists.questions,
    ...lists.answers,
    ...lists.tasks,
    ...lists.flags,
    ...lists.deferred,
    ...lists.settledFlags,
  ])
    if (!threads.has(row.threadKey))
      threads.set(row.threadKey, { key: row.threadKey, title: row.threadTitle, ref: row.thread });
  return [...threads.values()];
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/**
 * The rail badge: stopped threads, questions and tasks, never answers, proposals or flags, which
 * hold up no agent. `blocking` is set while a request or a question stops a thread; `label` names each part of `count`.
 * `flagged` counts open flags apart, for a quiet mark that never adds to `count` or its urgency.
 */
export function waitingBadge(lists: WaitingToolLists): {
  readonly count: number;
  readonly blocking: boolean;
  readonly label: string;
  readonly flagged: number;
} {
  const parts = [
    lists.requests.length > 0
      ? plural(lists.requests.length, "stopped thread", "stopped threads")
      : null,
    lists.questions.length > 0 ? plural(lists.questions.length, "question", "questions") : null,
    lists.tasks.length > 0 ? plural(lists.tasks.length, "task", "tasks") : null,
  ].filter((part) => part !== null);
  return {
    count: lists.requests.length + lists.questions.length + lists.tasks.length,
    blocking: lists.requests.length > 0 || lists.questions.some((row) => row.blocksThread),
    label: parts.join(", "),
    flagged: lists.flags.length,
  };
}

/** The quiet mark's words, such as "2 flagged for you". */
export const flaggedLabel = (flagged: number) => `${flagged} flagged for you`;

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
  a.drafted === b.drafted &&
  a.snoozedUntil === b.snoozedUntil &&
  a.flagState === b.flagState &&
  a.targetGroupId === b.targetGroupId &&
  JSON.stringify(a.snooze) === JSON.stringify(b.snooze);

const sameRequests = (a: ReadonlyArray<WaitingRequestRow>, b: ReadonlyArray<WaitingRequestRow>) =>
  a.length === b.length &&
  a.every((row, index) => {
    const other = b[index]!;
    return (
      row.key === other.key &&
      row.threadTitle === other.threadTitle &&
      row.projectId === other.projectId &&
      row.snoozedUntil === other.snoozedUntil &&
      row.request.kind === other.request.kind &&
      row.request.text === other.request.text &&
      row.request.more === other.request.more
    );
  });

/** The rows from the one after `openKey` round to it, so stepping through them visits each once. */
export function rowsAfter(
  rows: ReadonlyArray<WaitingToolRow>,
  openKey: string | null,
): ReadonlyArray<WaitingToolRow> {
  const at = rows.findIndex((row) => row.key === openKey) + 1;
  return [...rows.slice(at), ...rows.slice(0, at)];
}

const sameRows = (a: ReadonlyArray<WaitingToolRow>, b: ReadonlyArray<WaitingToolRow>) =>
  a.length === b.length && a.every((row, index) => sameRow(row, b[index]!));

export const sameWaitingLists = (a: WaitingToolLists, b: WaitingToolLists) =>
  sameRequests(a.requests, b.requests) &&
  sameRows(a.questions, b.questions) &&
  sameRows(a.deferred, b.deferred) &&
  sameRows(a.answers, b.answers) &&
  sameRows(a.tasks, b.tasks) &&
  sameRows(a.flags, b.flags) &&
  sameRows(a.settledFlags, b.settledFlags);
