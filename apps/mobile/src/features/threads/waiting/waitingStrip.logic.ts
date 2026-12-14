import {
  isWaitingItemState,
  type EnvironmentId,
  type ScopedThreadRef,
  waitingTotal,
  waitingTotalWithAnswers,
  type WaitingCounts,
  type WaitingItemKind,
  type WaitingItemSummary,
} from "@weave/contracts";
import {
  threadWaitingAttention,
  type ThreadWaitingAttention,
  type WaitingAttentionSource,
} from "@weave/client-runtime/waiting-attention";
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

/**
 * The still-waiting rows by kind, in the strip's order, each design group as one row; empty kinds
 * are left out.
 */
export function groupWaitingRows(
  rows: ReadonlyArray<WaitingItemSummary> | undefined,
): ReadonlyArray<{
  readonly kind: WaitingItemKind;
  readonly items: ReadonlyArray<WaitingDisplayItem>;
}> {
  const live = (rows ?? []).filter((row) => isWaitingItemState(row.state));
  return WAITING_KINDS.flatMap((kind) => {
    const items = collapseWaitingGroups(live.filter((item) => item.kind === kind));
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
  return null;
}

const ATTENTION_PARTS: ReadonlyArray<{
  readonly key: Exclude<keyof ThreadWaitingAttention, "total">;
  readonly one: string;
  readonly many: string;
}> = [
  { key: "questions", one: "question", many: "questions" },
  { key: "tasks", one: "task", many: "tasks" },
  { key: "answers", one: "answer to read", many: "answers to read" },
  { key: "decisions", one: "decision", many: "decisions" },
  { key: "proposals", one: "draft to review", many: "drafts to review" },
];

/** What needs the user in words, such as "1 question, 2 decisions". */
export function waitingAttentionPhrase(attention: ThreadWaitingAttention): string {
  return ATTENTION_PARTS.flatMap(({ key, one, many }) =>
    attention[key] > 0 ? [`${attention[key]} ${attention[key] === 1 ? one : many}`] : [],
  ).join(", ");
}

export interface WaitingScopeLabel {
  readonly count: string;
  readonly label: string;
}

export interface WaitingScopeStrip {
  readonly thisThread: WaitingScopeLabel;
  readonly allThreads: WaitingScopeLabel;
  /** What waits on the agent in this thread, which the counts leave out. */
  readonly notes: ReadonlyArray<string>;
  /** Names the offline machines whose threads count from their last known numbers, else null. */
  readonly stale: string | null;
}

/**
 * The strip's This thread and All threads labels, or null when nothing anywhere needs the user
 * and nothing in this thread waits on the agent. All threads always includes this thread, so
 * this thread can read 0 while others need the user.
 */
export function waitingScopeStrip(input: {
  readonly thisThread: ThreadWaitingAttention;
  readonly allThreads: number;
  /** Threads with anything needing the user. */
  readonly threads: number;
  /** Enabled machines that are offline; their threads count from their last known numbers. */
  readonly offline: ReadonlyArray<string>;
  readonly summary: WaitingSummary | null;
}): WaitingScopeStrip | null {
  const here = input.thisThread.total;
  const all = Math.max(input.allThreads, here);
  const threads = Math.max(input.threads, here > 0 ? 1 : 0);
  const notes = [
    ...(input.summary?.owedAnswers
      ? [trackedAnswerCountLabel(input.summary.owedAnswers, "owed")]
      : []),
    ...(input.summary && input.summary.discussing > 0
      ? [`${input.summary.discussing} discussing`]
      : []),
  ];
  if (all === 0 && notes.length === 0) return null;
  const phrase = waitingAttentionPhrase(input.thisThread);
  const stale =
    input.offline.length === 0
      ? null
      : `Last known counts from ${input.offline.join(", ")}, offline now`;
  return {
    thisThread: {
      count: `${here}`,
      label:
        here === 0
          ? "This thread: nothing waiting on you"
          : `This thread: ${here} waiting on you: ${phrase}`,
    },
    allThreads: {
      count: `${all}`,
      label: `All threads: ${all} waiting on you in ${threads} ${threads === 1 ? "thread" : "threads"}${here > 0 ? ", including this one" : ""}${stale === null ? "" : `. ${stale}`}`,
    },
    notes,
    stale,
  };
}

export interface WaitingThreadRow {
  readonly key: string;
  readonly ref: ScopedThreadRef;
  readonly title: string;
  readonly isCurrent: boolean;
  readonly attention: ThreadWaitingAttention;
}

/**
 * The threads the All threads count covers, this thread first and then the most recently
 * changed, counted the way the shared totals count them.
 */
export function waitingThreadRows(
  shells: Iterable<WaitingAttentionSource & { readonly title: string; readonly updatedAt: string }>,
  options: {
    readonly waitingCardsEnvironmentIds: ReadonlyArray<EnvironmentId>;
    readonly current: ScopedThreadRef | null;
  },
): ReadonlyArray<WaitingThreadRow> {
  const enabled = new Set(options.waitingCardsEnvironmentIds);
  const rows: Array<WaitingThreadRow & { readonly updatedAtMs: number }> = [];
  for (const shell of shells) {
    const isCurrent =
      options.current !== null &&
      shell.id === options.current.threadId &&
      shell.environmentId === options.current.environmentId;
    if (shell.archivedAt !== null && !isCurrent) continue;
    const attention = threadWaitingAttention(shell, enabled.has(shell.environmentId));
    if (attention.total === 0) continue;
    rows.push({
      key: `${shell.environmentId}:${shell.id}`,
      ref: { environmentId: shell.environmentId, threadId: shell.id },
      title: shell.title,
      isCurrent,
      attention,
      updatedAtMs: Date.parse(shell.updatedAt),
    });
  }
  return rows
    .sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent) || b.updatedAtMs - a.updatedAtMs)
    .map(({ updatedAtMs: _updatedAtMs, ...row }) => row);
}

interface WaitingEnvironment {
  readonly environmentLabel: string;
  readonly isEnabled: boolean;
  readonly connectionState: string;
}

/**
 * Enabled machines that are not connected. The client keeps their last shells, so their threads
 * still count, from the numbers they last sent; disabled machines hold no shells and never count.
 */
export function offlineEnvironmentLabels(
  environments: ReadonlyArray<WaitingEnvironment>,
): ReadonlyArray<string> {
  return environments
    .filter(({ isEnabled, connectionState }) => isEnabled && connectionState !== "connected")
    .map(({ environmentLabel }) => environmentLabel);
}

/** Each enabled machine's name for labelling thread rows, or null when only one is enabled. */
export function waitingMachineLabels(
  environments: ReadonlyArray<WaitingEnvironment & { readonly environmentId: EnvironmentId }>,
): ReadonlyMap<EnvironmentId, string> | null {
  const enabled = environments.filter(({ isEnabled }) => isEnabled);
  return enabled.length > 1
    ? new Map(
        enabled.map(({ environmentId, environmentLabel }) => [environmentId, environmentLabel]),
      )
    : null;
}
