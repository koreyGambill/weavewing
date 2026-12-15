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
  /** The same, by the control whose sheet would list them. */
  readonly unlistedBy: Readonly<Record<"questions" | "answers" | "tasks", number>>;
  /** Any question still waits on someone, so Questions has something to show. */
  readonly hasQuestions: boolean;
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
  const unlistedItems = counts.live === undefined ? 0 : Math.max(0, counts.live - live.length);
  const unlistedAnswers =
    listedAnswers === null ? 0 : Math.max(0, (counts.answer ?? 0) + owedAnswers - listedAnswers);
  const listedQuestions = live.filter((row) => row.kind === "question").length;
  // Counts without a live-question count cannot split the items, so each kind names all of them.
  const split = counts.live !== undefined && counts.liveQuestions !== undefined;
  return {
    counts: WAITING_KINDS.flatMap((kind) =>
      counts[kind] > 0 ? [{ kind, count: counts[kind] }] : [],
    ),
    discussing,
    ...(counts.answer ? { answersToRead: counts.answer } : {}),
    ...(owedAnswers ? { owedAnswers } : {}),
    total,
    unlisted: unlistedItems + unlistedAnswers,
    unlistedBy: {
      questions: split ? Math.max(0, counts.liveQuestions! - listedQuestions) : unlistedItems,
      answers: unlistedAnswers,
      tasks: split
        ? Math.max(0, counts.live! - counts.liveQuestions! - (live.length - listedQuestions))
        : unlistedItems,
    },
    hasQuestions:
      counts.liveQuestions === undefined ? listedQuestions > 0 : counts.liveQuestions > 0,
  };
}

/** What the row above the composer can open for the current thread. */
export type LocalControlKind = "questions" | "answers" | "tasks" | "decisions" | "goals";

export interface LocalControlTab {
  readonly kind: LocalControlKind;
  readonly label: string;
  /** What waits on the user, shown on the control; zero shows none. */
  readonly count: number;
  /** What the control's sheet holds, for screen readers. */
  readonly spoken: string;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

const spokenParts = (parts: ReadonlyArray<string | null>) =>
  parts.filter((part) => part !== null).join(", ") || "nothing waiting on you";

/**
 * The controls above the composer, in a fixed order, for what this thread alone has to show. A
 * kind with nothing to list has no control, so a thread with nothing gets no row at all.
 */
export function localControlTabs(input: {
  readonly summary: WaitingSummary | null;
  readonly groups: ReturnType<typeof groupWaitingRows>;
  readonly answerRows: number;
  readonly decisions: number;
  readonly proposals: number;
  readonly goals: boolean;
}): ReadonlyArray<LocalControlTab> {
  const { summary, groups } = input;
  const listed = (kind: WaitingItemKind) =>
    groups.find((group) => group.kind === kind)?.items ?? [];
  const listedIn = (kind: WaitingItemKind, state: WaitingItemSummary["state"]) =>
    listed(kind).filter((item) => item.state === state).length;
  const countOf = (kind: WaitingItemKind) =>
    summary?.counts.find((entry) => entry.kind === kind)?.count ?? 0;
  const tabs: LocalControlTab[] = [];
  if (summary !== null) {
    const asked = countOf("question");
    const talking = listedIn("question", "discussing");
    const deferred = listedIn("question", "deferred");
    if (asked + talking > 0 || listed("question").length > 0 || summary.hasQuestions) {
      tabs.push({
        kind: "questions",
        label: "Questions",
        count: asked,
        spoken: spokenParts([
          asked > 0 ? plural(asked, "question", "questions") : null,
          talking > 0 ? `${talking} discussing` : null,
          deferred > 0 ? `${deferred} deferred` : null,
        ]),
      });
    }
    // Answers owed wait on the agent, not the user, so they show without counting.
    const toRead = summary.answersToRead ?? 0;
    const owed = summary.owedAnswers ?? 0;
    if (toRead + owed + input.answerRows > 0) {
      tabs.push({
        kind: "answers",
        label: "Answers",
        count: toRead,
        spoken: spokenParts([
          toRead > 0 ? trackedAnswerCountLabel(toRead, "to read") : null,
          owed > 0 ? trackedAnswerCountLabel(owed, "owed") : null,
        ]),
      });
    }
    const todo = countOf("task");
    if (todo > 0 || listed("task").length > 0) {
      const talkingTasks = listedIn("task", "discussing");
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
        input.decisions > 0
          ? plural(input.decisions, "decision", "decisions") + " to confirm"
          : null,
        input.proposals > 0
          ? plural(input.proposals, "record proposal", "record proposals") + " to review"
          : null,
      ]),
    });
  }
  if (input.goals) tabs.push({ kind: "goals", label: "Goals", count: 0, spoken: "" });
  return tabs;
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

/**
 * The thread list's count of what waits on the user across every thread, or null while nothing
 * does. An offline machine's threads count from their last known numbers, which the label says.
 */
export function waitingEverywhere(input: {
  readonly allThreads: number;
  /** Threads with anything needing the user. */
  readonly threads: number;
  /** Enabled machines that are offline. */
  readonly offline: ReadonlyArray<string>;
}): { readonly count: string; readonly label: string; readonly stale: string | null } | null {
  if (input.allThreads === 0) return null;
  const threads = Math.max(input.threads, 1);
  const stale =
    input.offline.length === 0
      ? null
      : `Last known counts from ${input.offline.join(", ")}, offline now`;
  return {
    count: `${input.allThreads}`,
    label: `${input.allThreads} waiting on you in ${threads} ${threads === 1 ? "thread" : "threads"}${stale === null ? "" : `. ${stale}`}`,
    stale,
  };
}

export interface WaitingThreadRow {
  readonly key: string;
  readonly ref: ScopedThreadRef;
  readonly title: string;
  readonly attention: ThreadWaitingAttention;
}

/**
 * The unarchived threads with something waiting on the user, the most recently changed first,
 * counted the way the shared totals count them.
 */
export function waitingThreadRows(
  shells: Iterable<WaitingAttentionSource & { readonly title: string; readonly updatedAt: string }>,
  options: { readonly waitingCardsEnvironmentIds: ReadonlyArray<EnvironmentId> },
): ReadonlyArray<WaitingThreadRow> {
  const enabled = new Set(options.waitingCardsEnvironmentIds);
  const rows: Array<WaitingThreadRow & { readonly updatedAtMs: number }> = [];
  for (const shell of shells) {
    if (shell.archivedAt !== null) continue;
    const attention = threadWaitingAttention(shell, enabled.has(shell.environmentId));
    if (attention.total === 0) continue;
    rows.push({
      key: `${shell.environmentId}:${shell.id}`,
      ref: { environmentId: shell.environmentId, threadId: shell.id },
      title: shell.title,
      attention,
      updatedAtMs: Date.parse(shell.updatedAt),
    });
  }
  return rows
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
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
