import {
  isWaitingItemState,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadFlagWaitingRow,
  waitingTotalWithAnswers,
  type WaitingCounts,
  type WaitingItemKind,
  type WaitingItemSummary,
} from "@weave/contracts";
import {
  byWaitingUrgency,
  threadWaitingAsk,
  threadWaitingAttention,
  waitingCards,
  type ThreadWaitingAttention,
  type WaitingAttentionSource,
} from "@weave/client-runtime/waiting-attention";
import {
  collapseWaitingGroups,
  type WaitingDisplayItem,
} from "@weave/client-runtime/design-groups";
import { effectiveSnoozed } from "@weave/client-runtime/state/thread-settled";

const WAITING_KINDS: ReadonlyArray<WaitingItemKind> = ["question", "task"];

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
  const unlistedItems = counts.live === undefined ? 0 : Math.max(0, counts.live - live.length);
  const unlistedAnswers =
    listedAnswers === null ? 0 : Math.max(0, (counts.answer ?? 0) + owedAnswers - listedAnswers);
  return {
    counts: WAITING_KINDS.flatMap((kind) =>
      counts[kind] > 0 ? [{ kind, count: counts[kind] }] : [],
    ),
    discussing,
    ...(counts.answer ? { answersToRead: counts.answer } : {}),
    ...(owedAnswers ? { owedAnswers } : {}),
    total,
    unlisted: unlistedItems + unlistedAnswers,
  };
}

/** What the row above the composer can open for the current thread. */
export type LocalControlKind = "questions" | "answers" | "tasks" | "marks" | "flags" | "goals";

export interface LocalControlTab {
  readonly kind: LocalControlKind;
  readonly label: string;
  /** The number of items on this control, always above zero. */
  readonly count: number;
  /** What the control's sheet holds, for screen readers. */
  readonly spoken: string;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** Only populated shortcuts appear. Deferred and owed items remain in Collaboration. */
export function localControlTabs(input: {
  readonly summary: WaitingSummary | null;
  /** The thread's open to-do bookmarks not snoozed. */
  readonly marks: number;
  readonly flags?: number;
  readonly goals?: number;
}): ReadonlyArray<LocalControlTab> {
  const { summary } = input;
  const countOf = (kind: WaitingItemKind) =>
    summary?.counts.find((entry) => entry.kind === kind)?.count ?? 0;
  const tabs: LocalControlTab[] = [];
  const asked = countOf("question");
  if (asked > 0) {
    tabs.push({
      kind: "questions",
      label: "Questions",
      count: asked,
      spoken: plural(asked, "question", "questions"),
    });
  }
  const toRead = summary?.answersToRead ?? 0;
  if (toRead > 0) {
    tabs.push({
      kind: "answers",
      label: "Answers",
      count: toRead,
      spoken: trackedAnswerCountLabel(toRead, "to read"),
    });
  }
  const todo = countOf("task");
  if (todo > 0) {
    tabs.push({
      kind: "tasks",
      label: "Tasks",
      count: todo,
      spoken: plural(todo, "task", "tasks"),
    });
  }
  if (input.flags) {
    tabs.push({
      kind: "flags",
      label: "Flags",
      count: input.flags,
      spoken: flaggedPhrase(input.flags),
    });
  }
  if (input.marks > 0) {
    tabs.push({
      kind: "marks",
      label: "Marks",
      count: input.marks,
      spoken: plural(input.marks, "open mark", "open marks"),
    });
  }
  if (input.goals) {
    tabs.push({
      kind: "goals",
      label: "Goals",
      count: input.goals,
      spoken: plural(input.goals, "goal", "goals"),
    });
  }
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

const isActionable = (item: WaitingItemSummary) => item.state === "open" && item.sent !== true;

/**
 * `groups` with only the rows waiting on the user to act, leaving kinds left empty out. A design
 * group's row stays while any of its choices waits on the user.
 */
export function actionableWaitingGroups(
  groups: ReturnType<typeof groupWaitingRows>,
): ReturnType<typeof groupWaitingRows> {
  return groups.flatMap((group) => {
    const items = group.items.filter((item) =>
      (item.members ?? [item]).some((member) => isActionable(member)),
    );
    return items.length === 0 ? [] : [{ kind: group.kind, items }];
  });
}

/** How many items waiting on the user `groups` list, counting each design group's choices. */
export function listedActionableCount(groups: ReturnType<typeof groupWaitingRows>): number {
  return groups.reduce(
    (total, group) =>
      total +
      group.items.reduce(
        (sum, item) =>
          sum + (item.members ?? [item]).filter((member) => isActionable(member)).length,
        0,
      ),
    0,
  );
}

/**
 * A thread row's spoken attention, such as "3 waiting on you: 1 question, 2 tasks". Null when the
 * row's own status, such as Approval, already says all of it.
 */
export function waitingBadgeLabel(attention: ThreadWaitingAttention): string | null {
  return waitingCards(attention) === 0
    ? null
    : `${attention.total} waiting on you: ${waitingAttentionPhrase(attention)}`;
}

/** Why a listed row is not counted as waiting on the user, if it is not. */
export function waitingRowNote(row: WaitingItemSummary): string | null {
  if (row.sent === true) return "Answer queued";
  if (row.state === "deferred") return "Deferred";
  if (row.state === "discussing") return "Discussing";
  return null;
}

const ATTENTION_PARTS: ReadonlyArray<{
  readonly key: Exclude<keyof ThreadWaitingAttention, "total" | "request">;
  readonly one: string;
  readonly many: string;
}> = [
  { key: "questions", one: "question", many: "questions" },
  { key: "tasks", one: "task", many: "tasks" },
  { key: "answers", one: "answer to read", many: "answers to read" },
];

const REQUEST_PHRASE = {
  approval: "1 approval",
  input: "1 answer needed to go on",
  held: "1 message held back",
} as const;

/** What needs the user in words, such as "1 approval, 2 tasks". */
export function waitingAttentionPhrase(attention: ThreadWaitingAttention): string {
  return [
    ...(attention.request === null ? [] : [REQUEST_PHRASE[attention.request]]),
    ...ATTENTION_PARTS.flatMap(({ key, one, many }) =>
      attention[key] > 0 ? [`${attention[key]} ${attention[key] === 1 ? one : many}`] : [],
    ),
  ].join(", ");
}

/**
 * The thread list's count of what waits on the user in every awake thread, or null while nothing
 * does and nothing is flagged. Flags and snoozed threads never count: while only they hold
 * something the entry stays without a number. Offline machines count from their last known
 * numbers, which the label says.
 */
export function waitingEverywhere(input: {
  readonly allThreads: number;
  /** Awake threads with anything needing the user. */
  readonly threads: number;
  /** Snoozed threads with anything needing the user, which never count. */
  readonly snoozedThreads: number;
  /** Open flagged passages in awake threads. */
  readonly flagged: number;
  /** Enabled machines that are offline. */
  readonly offline: ReadonlyArray<string>;
}): {
  readonly count: string | null;
  readonly label: string;
  readonly stale: string | null;
} | null {
  const stale =
    input.offline.length === 0
      ? null
      : `Last known counts from ${input.offline.join(", ")}, offline now`;
  const staleNote = stale === null ? "" : `. ${stale}`;
  const { flagged } = input;
  const flaggedNote = flagged === 0 ? "" : `, ${flaggedPhrase(flagged)}`;
  if (input.allThreads === 0) {
    if (flagged > 0) return { count: null, label: `${flaggedPhrase(flagged)}${staleNote}`, stale };
    if (input.snoozedThreads === 0) return null;
    return {
      count: null,
      label: `${input.snoozedThreads} snoozed ${input.snoozedThreads === 1 ? "thread" : "threads"}, not counted${staleNote}`,
      stale,
    };
  }
  const threads = Math.max(input.threads, 1);
  return {
    count: `${input.allThreads}`,
    label: `${input.allThreads} waiting on you in ${threads} ${threads === 1 ? "thread" : "threads"}${flaggedNote}${staleNote}`,
    stale,
  };
}

/** Open flagged passages in words, such as "2 flagged for you". */
export const flaggedPhrase = (flagged: number) => `${flagged} flagged for you`;

/** A thread's open flagged passages, which its Collaboration lists without counting them. */
export const openFlagCount = (flags: ReadonlyArray<ThreadFlagWaitingRow> | undefined) =>
  (flags ?? []).filter((flag) => flag.state === "open").length;

export interface WaitingThreadRow {
  readonly key: string;
  readonly ref: ScopedThreadRef;
  readonly title: string;
  readonly attention: ThreadWaitingAttention;
  /** The most urgent thing it waits for, in its own words; absent when it gave none. */
  readonly ask?: { readonly text: string; readonly more: number };
  /** Whether the thread has stopped on it. */
  readonly stopped: boolean;
  /** Open flagged passages, never part of `attention`. */
  readonly flagged: number;
  /**
   * When the thread's own snooze ends, unless it has raised its hand since; null while it is not
   * snoozed. Whether that time has passed is left to the reader's clock.
   */
  readonly snoozedUntil: string | null;
}

const ASK_WORDS = 20;

function firstWords(text: string): string {
  const words = text.trim().split(/\s+/);
  return words.length <= ASK_WORDS ? words.join(" ") : `${words.slice(0, ASK_WORDS).join(" ")}…`;
}

/**
 * The unarchived threads with something waiting on the user or flagged for them, the ones that have
 * stopped first and then the most recently changed, counted the way the shared totals count them; flags count apart.
 * Snoozed threads stay in; readers split them out.
 */
export function waitingThreadRows(
  shells: Iterable<
    WaitingAttentionSource & {
      readonly title: string;
      readonly updatedAt: string;
      readonly waiting?: ReadonlyArray<WaitingItemSummary> | undefined;
      readonly waitingFlags?: ReadonlyArray<ThreadFlagWaitingRow> | undefined;
      /** As {@link WaitingThreadRow.snoozedUntil}. */
      readonly snoozedUntil?: string | null | undefined;
    }
  >,
  options: {
    readonly waitingCardsEnvironmentIds: ReadonlyArray<EnvironmentId>;
    /** The questions each thread's unsent message already answers, by thread key. */
    readonly answersInMessage?: ReadonlyMap<string, ReadonlySet<string>>;
  },
): ReadonlyArray<WaitingThreadRow> {
  const enabled = new Set(options.waitingCardsEnvironmentIds);
  const rows: Array<WaitingThreadRow & { readonly updatedAtMs: number }> = [];
  for (const shell of shells) {
    if (shell.archivedAt !== null) continue;
    const key = `${shell.environmentId}:${shell.id}`;
    const cardsOn = enabled.has(shell.environmentId);
    const attention = threadWaitingAttention(shell, cardsOn);
    // Flags show where waiting cards do, as the thread's Collaboration lists them.
    const flagged = cardsOn ? openFlagCount(shell.waitingFlags) : 0;
    if (attention.total === 0 && flagged === 0) continue;
    // A helper's request counts on its parent, so its own row speaks for its cards alone.
    const asking =
      attention.request === null
        ? { waiting: shell.waiting, waitingCounts: shell.waitingCounts }
        : shell;
    const ask =
      attention.total === 0
        ? null
        : threadWaitingAsk(asking, cardsOn, options.answersInMessage?.get(key));
    rows.push({
      key,
      ref: { environmentId: shell.environmentId, threadId: shell.id },
      title: shell.title,
      attention,
      ...(ask === null ? {} : { ask: { text: firstWords(ask.text), more: ask.more } }),
      stopped: attention.request !== null,
      flagged,
      snoozedUntil: shell.snoozedUntil ?? null,
      updatedAtMs: Date.parse(shell.updatedAt),
    });
  }
  return rows
    .sort((a, b) => byWaitingUrgency(a, b))
    .map(({ updatedAtMs: _updatedAtMs, ...row }) => row);
}

const ATTENTION_KEYS = ["request", "questions", "tasks", "answers"] as const;

export const sameWaitingThreadRows = (
  a: ReadonlyArray<WaitingThreadRow>,
  b: ReadonlyArray<WaitingThreadRow>,
) =>
  a.length === b.length &&
  a.every((row, index) => {
    const other = b[index]!;
    return (
      row.key === other.key &&
      row.title === other.title &&
      row.ask?.text === other.ask?.text &&
      row.ask?.more === other.ask?.more &&
      row.stopped === other.stopped &&
      row.snoozedUntil === other.snoozedUntil &&
      row.flagged === other.flagged &&
      ATTENTION_KEYS.every((key) => row.attention[key] === other.attention[key])
    );
  });

/**
 * The rows of threads awake at `now`, and apart those still snoozed then. With nothing snoozed,
 * `awake` is `rows` itself.
 */
export function splitSnoozedWaitingRows(
  rows: ReadonlyArray<WaitingThreadRow>,
  now: string,
): {
  readonly awake: ReadonlyArray<WaitingThreadRow>;
  readonly snoozed: ReadonlyArray<WaitingThreadRow>;
} {
  const snoozed = (row: WaitingThreadRow) =>
    row.snoozedUntil !== null &&
    effectiveSnoozed(
      { snoozedUntil: row.snoozedUntil, hasPendingApprovals: false, hasPendingUserInput: false },
      { now },
    );
  if (!rows.some(snoozed)) return { awake: rows, snoozed: [] };
  return {
    awake: rows.filter((row) => !snoozed(row)),
    snoozed: rows.filter(snoozed),
  };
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
