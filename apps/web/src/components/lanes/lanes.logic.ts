import { goalAskDetail } from "@weave/client-runtime/goal-brief";
import { goalBroken, goalFinished, goalSettled, STOPPED_BY_YOU } from "@weave/client-runtime/goals";
import type { WorkStatus } from "@weave/client-runtime/work-status";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import type {
  EnvironmentId,
  GoalLane,
  GoalLanes,
  GoalLaneState,
  Group,
  GroupProjection,
  ScopedThreadRef,
} from "@weave/contracts";
import * as Equal from "effect/Equal";
import { AsyncResult } from "effect/reactivity";
import type { ArcLine, ArcView } from "../initiative/arcView.logic";

export const LANES: ReadonlyArray<{ readonly id: GoalLane; readonly name: string }> = [
  { id: "design", name: "Design" },
  { id: "build", name: "Build" },
  { id: "review", name: "Review" },
  { id: "landed", name: "Landed" },
  { id: "live", name: "Live" },
  { id: "done", name: "Done" },
];
const laneAt = (lane: GoalLane) => LANES.findIndex(({ id }) => id === lane);
export const laneName = (lane: GoalLane) => LANES[laneAt(lane)]!.name;

export const laneKey = (environmentId: EnvironmentId, id: string) => `${environmentId}:${id}`;

/** A goal as its card shows it. */
export interface LaneCard {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly arc: Group;
  /** Which of the arc colours it wears. */
  readonly hue: number;
  readonly goal: Group;
  readonly parent: Group | undefined;
  readonly line: ArcLine;
  /** The threads linked to it as its helpers, on any computer. */
  readonly members: readonly ScopedThreadRef[];
  readonly state: GoalLaneState | undefined;
  /** Its computer did not say again where it is, so its lane is how it last stood. */
  readonly lastKnown: boolean;
  /** The first and last lane it covers; null while nobody can say. */
  readonly span: { readonly from: number; readonly to: number } | null;
  /** Lanes it is in too, with others between, which may mean that it is two goals. */
  readonly apart: readonly GoalLane[];
}

/** Lanes next to each other hold one wide card. Past a gap the card stays in the earlier ones. */
export function laneSpan(lanes: readonly GoalLane[]): Pick<LaneCard, "span" | "apart"> {
  const [first, ...rest] = lanes.map(laneAt).toSorted((a, b) => a - b);
  if (first === undefined) return { span: null, apart: [] };
  let to = first;
  const apart: GoalLane[] = [];
  for (const at of rest)
    if (at === to + 1 && apart.length === 0) to = at;
    else apart.push(LANES[at]!.id);
  return { span: { from: first, to }, apart };
}

/** The threads that help with each goal, by its key. */
export type GoalMembers = ReadonlyMap<string, readonly ScopedThreadRef[]>;

/**
 * Reads the links themselves, because a kept arc view stays as it is when only they change. Every
 * snapshot is new as a whole, so the ones before stay while they still say the same.
 */
export function goalMembers(
  before: GoalMembers,
  sources: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly projection: Pick<GroupProjection, "memberships">;
  }>,
): GoalMembers {
  const members = new Map<string, ScopedThreadRef[]>();
  for (const { environmentId, projection } of sources)
    for (const { groupId, thread, relation } of projection.memberships) {
      if (relation !== "member") continue;
      const key = laneKey(environmentId, groupId);
      const own = members.get(key);
      if (own) own.push(thread);
      else members.set(key, [thread]);
    }
  return Equal.equals(before, members) ? before : members;
}

/** An arc's goals as cards. Dropped ones are not work that is anywhere, so they have none. */
export function arcCards(
  view: ArcView,
  hue: number,
  states: ReadonlyMap<string, GoalLaneState>,
  members: GoalMembers,
  lastKnown = false,
): LaneCard[] {
  const { environmentId, initiative, rows } = view.section;
  const goals = new Map<string, Group>(rows.map(({ goal }) => [goal.id, goal]));
  return view.lines.flatMap((line): LaneCard[] => {
    const { goal } = line.row;
    if (goal.status === "dropped") return [];
    const key = laneKey(environmentId, goal.id);
    const state = states.get(key);
    // The goal's own word is newer than an answer that is still on its way.
    const lanes =
      goal.status === "done"
        ? (["done"] as const)
        : (state?.lanes.filter((lane) => lane !== "done") ?? []);
    return [
      {
        key,
        environmentId,
        arc: initiative,
        hue,
        goal,
        parent: goal.parentId === null ? undefined : goals.get(goal.parentId),
        line,
        members: members.get(key) ?? [],
        state,
        lastKnown: lastKnown && state !== undefined && !goalFinished(goal.status),
        ...laneSpan(lanes),
      },
    ];
  });
}

const URGENCY: Partial<Record<WorkStatus, number>> = {
  "needs you": 0,
  broken: 0,
  blocked: 1,
  working: 2,
};
const finishedAt = ({ goal }: LaneCard) => goal.statusChangedAt ?? goal.updatedAt;

/** What needs someone first, and otherwise the order the arc keeps, so that cards hold still. */
function sortCards(cards: readonly LaneCard[]) {
  const rank = ({ line }: LaneCard) => URGENCY[line.status] ?? 3;
  return cards.toSorted((a, b) =>
    goalSettled(a.goal) && goalSettled(b.goal)
      ? finishedAt(b).localeCompare(finishedAt(a))
      : rank(a) - rank(b),
  );
}

/** The cards a folded lane shows: the first ones, and every goal that no longer holds. */
export const foldedCards = (cards: readonly LaneCard[], limit: number) =>
  cards.filter(({ goal }, at) => at < limit || goalBroken(goal));

/** Lanes side by side that share a card, or a single lane. */
interface LaneBlock {
  readonly from: number;
  readonly to: number;
  /** The cards that cover more than one of its lanes. They stand above the others. */
  readonly wide: readonly LaneCard[];
  readonly columns: ReadonlyArray<{ readonly lane: GoalLane; readonly cards: readonly LaneCard[] }>;
}

export interface LaneBoard {
  readonly blocks: readonly LaneBlock[];
  readonly unknown: readonly LaneCard[];
  /** A card in two lanes counts in both. */
  readonly counts: ReadonlyArray<{ readonly lane: GoalLane; readonly cards: readonly LaneCard[] }>;
}

export function laneBoard(given: readonly LaneCard[]): LaneBoard {
  const cards = sortCards(given);
  const joined = LANES.map(() => false);
  for (const { span } of cards)
    if (span) for (let at = span.from; at < span.to; at++) joined[at] = true;
  const blocks: LaneBlock[] = [];
  for (let from = 0; from < LANES.length; from++) {
    let to = from;
    while (joined[to]) to++;
    const [start, end] = [from, to];
    blocks.push({
      from: start,
      to: end,
      wide: cards.filter(
        ({ span }) => span && span.from !== span.to && span.from >= start && span.to <= end,
      ),
      columns: LANES.slice(start, end + 1).map(({ id }, index) => ({
        lane: id,
        cards: cards.filter(
          ({ span }) => span?.from === start + index && span.to === start + index,
        ),
      })),
    });
    from = to;
  }
  return {
    blocks,
    unknown: cards.filter(({ span }) => span === null),
    counts: LANES.map(({ id }, at) => ({
      lane: id,
      cards: cards.filter(
        ({ goal, span, apart }) =>
          // One that no longer holds stands there, but counts as finished nowhere.
          !(id === "done" && goalBroken(goal)) &&
          ((span && span.from <= at && at <= span.to) || apart.includes(id)),
      ),
    })),
  };
}

export interface CardSays {
  readonly tone: "ask" | "bad" | "work" | "quiet";
  readonly text: string;
  /** When it happened, for what is over. */
  readonly at?: string;
  readonly more?: number;
  /** The symbol it takes where the goal's own status has none to show. */
  readonly mark?: WorkStatus;
}

const DOING = {
  design: "designed",
  research: "researched",
  implementation: "built",
  review: "reviewed",
  test: "tested",
  landing: "landed",
  release: "released",
  install: "installed",
  other: "worked on",
} as const;
const NOUN = {
  design: "Design",
  research: "Research",
  implementation: "Build",
  review: "Review",
  test: "Test",
  landing: "Landing",
  release: "Release",
  install: "Install",
  other: "Work",
} as const;

const listed = (words: readonly string[]) =>
  words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

function lastSaid({ kind, result, at, reported }: NonNullable<GoalLaneState["last"]>): CardSays {
  if (result === "failed")
    return {
      tone: "bad",
      text: kind === "review" ? "Review found problems" : `${NOUN[kind]} failed`,
      at,
    };
  if (!reported) return { tone: "quiet", text: `${NOUN[kind]} ended without a report`, at };
  // A delivery counts only when its agent says that it worked.
  if (result === undefined && (kind === "landing" || kind === "release" || kind === "install"))
    return { tone: "quiet", text: `${NOUN[kind]} reported without a result`, at };
  if (result === "skipped") return { tone: "quiet", text: `${NOUN[kind]} skipped`, at };
  const word = DOING[kind];
  if (result === "partial") return { tone: "quiet", text: `Partly ${word}`, at };
  return {
    tone: "quiet",
    text:
      result === "passed" && (kind === "review" || kind === "test")
        ? `${NOUN[kind]} passed`
        : `${word[0]!.toUpperCase()}${word.slice(1)}`,
    at,
  };
}

/** The one line under a goal's name: what stops it, else who is on it, else what happened last. */
export function cardSays({
  line,
  goal,
  environmentId,
  members,
  state,
  lastKnown,
}: LaneCard): CardSays {
  const { note, status } = line;
  const asOf = (said: CardSays): CardSays =>
    lastKnown
      ? {
          ...said,
          tone: "quiet",
          text: `Last known: ${said.text[0]!.toLowerCase()}${said.text.slice(1)}`,
        }
      : said;
  if (note?.kind === "ask") {
    const [ask, ...rest] = note.asks;
    return {
      tone: "ask",
      text: ask
        ? goalAskDetail(ask, undefined).text
        : (note.need ?? "Needs you, without saying why"),
      more: rest.length,
    };
  }
  if (note?.kind === "halted")
    return { tone: status === "blocked" ? "bad" : "quiet", text: note.text };
  if (note?.kind === "broken") return { tone: "bad", text: "No longer holds" };
  if (goal.status === "done")
    return { tone: "quiet", text: "Done", at: goal.statusChangedAt ?? goal.updatedAt };
  const running = state?.running ?? [];
  if (running.length > 0) {
    const doing = [...new Set(running.flatMap(({ kind }) => (kind ? [DOING[kind]] : [])))];
    return asOf({
      tone: "work",
      text: doing.length > 0 ? `Being ${listed(doing)}` : "Being worked on",
    });
  }
  // Only this app knows of turns on another computer.
  if (status === "working") return { tone: "work", text: "Being worked on" };
  if (state?.stoppedAt)
    return asOf({ tone: "quiet", text: STOPPED_BY_YOU, at: state.stoppedAt, mark: "paused" });
  if (note?.kind === "failed")
    return { tone: "bad", text: `Check failed: ${note.text}`, more: note.more };
  if (state?.last) return asOf(lastSaid(state.last));
  return {
    tone: "quiet",
    text: members.some((thread) => thread.environmentId !== environmentId)
      ? "Its agents are on another computer"
      : members.length > 0
        ? "Its agents have not said how far it is"
        : "Nobody has started it",
  };
}

/** `2 build, 1 landed`, for a header and for a reader who cannot see the columns. */
export const countsText = ({ counts, unknown }: LaneBoard) =>
  [
    ...counts.flatMap(({ lane, cards }) =>
      cards.length > 0 ? [`${cards.length} ${laneName(lane).toLowerCase()}`] : [],
    ),
    ...(unknown.length > 0 ? [`${unknown.length} without a stage`] : []),
  ].join(", ");

/** Arcs past this many start folded, so that a long list opens at once and stays easy to scan. */
const OPEN_ARCS = 8;

/** The sections that are open until someone folds them: the first few that still have work. */
export function openAtFirst(
  sections: ReadonlyArray<{ readonly key: string; readonly cards: readonly LaneCard[] }>,
): ReadonlySet<string> {
  return new Set(
    sections
      .filter(({ cards }) => cards.some(({ goal }) => !goalSettled(goal)))
      .slice(0, OPEN_ARCS)
      .map(({ key }) => key),
  );
}

type Threads = ReadonlyMap<string, Pick<EnvironmentThreadShell, "lineage" | "delegatedFrom">>;

/** The thread that this one helps, on whichever computer it is, as far up as this app knows. */
function topThread(thread: ScopedThreadRef, threads: Threads) {
  const seen = new Set<string>();
  let at = thread;
  for (;;) {
    const key = laneKey(at.environmentId, at.threadId);
    const shell = threads.get(key);
    if (!shell || seen.has(key)) return key;
    seen.add(key);
    const { parentThreadId, relationshipToParent } = shell.lineage;
    if (shell.delegatedFrom) at = shell.delegatedFrom;
    else if (relationshipToParent === "subagent" && parentThreadId)
      at = { environmentId: at.environmentId, threadId: parentThreadId };
    else return key;
  }
}

/**
 * The cards of each thread that works on them, itself or through helpers. A goal's own computer says
 * who worked on it there, and the goal's links name its threads on other computers.
 */
export function cardsByThread(cards: readonly LaneCard[], threads: Threads) {
  const byThread = new Map<string, LaneCard[]>();
  for (const card of cards) {
    const { environmentId, state, members } = card;
    const tops = new Set(
      [...(state?.roots ?? []).map((threadId) => ({ environmentId, threadId })), ...members].map(
        (thread) => topThread(thread, threads),
      ),
    );
    for (const key of tops) {
      const own = byThread.get(key);
      if (own) own.push(card);
      else byThread.set(key, [card]);
    }
  }
  return byThread;
}

/** Whether a thread works on it that this app cannot see, so nobody may say that there is none. */
export const worksElsewhere = ({ environmentId, members }: LaneCard, threads: Threads) =>
  members.some(
    (thread) => thread.environmentId !== environmentId && !threads.has(topThread(thread, threads)),
  );

/**
 * Changes when a goal or its links do, or when a turn of a linked thread is queued, starts or ends.
 * What an agent does within a turn moves no goal, so it asks for nothing.
 */
export function lanesVersion(
  environmentId: EnvironmentId,
  { groups, memberships }: Pick<GroupProjection, "groups" | "memberships">,
  threads: ReadonlyArray<Pick<EnvironmentThreadShell, "environmentId" | "id" | "latestRun">>,
) {
  const linked = new Set(
    memberships.flatMap(({ thread }) =>
      thread.environmentId === environmentId ? [thread.threadId] : [],
    ),
  );
  return [
    ...groups.map(
      ({ id, updatedAt, reportedSequence }) => `${id} ${updatedAt} ${reportedSequence}`,
    ),
    ...memberships.map(({ id, updatedAt }) => `${id} ${updatedAt}`),
    ...threads.flatMap(({ id, latestRun: run, ...thread }) =>
      run && thread.environmentId === environmentId && linked.has(id)
        ? [
            `${run.runId} ${run.status === "queued"} ${run.startedAt === null} ${run.completedAt === null}`,
          ]
        : [],
    ),
  ].join();
}

export interface GoalLanesRead {
  readonly states: ReadonlyMap<string, GoalLaneState>;
  /** Computers whose first answer is still on its way. */
  readonly loading: boolean;
  /** Computers that did not answer, such as those with an older Weavewing. */
  readonly failed: readonly EnvironmentId[];
  /** Computers whose last answer is shown because a newer one could not be read. */
  readonly lastKnown: readonly EnvironmentId[];
  /** Computers that are asked again while their last answer shows. */
  readonly checking: readonly EnvironmentId[];
}

export function lanesRead(
  answers: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly result: AsyncResult.AsyncResult<GoalLanes, unknown>;
  }>,
): GoalLanesRead {
  const states = new Map<string, GoalLaneState>();
  const failed: EnvironmentId[] = [];
  const lastKnown: EnvironmentId[] = [];
  const checking: EnvironmentId[] = [];
  let loading = false;
  for (const { environmentId, result } of answers) {
    const answer = AsyncResult.getOrElse(result, () => null);
    for (const goal of answer?.goals ?? []) states.set(laneKey(environmentId, goal.goalId), goal);
    // A failure stands until an answer comes, also while the next try is under way.
    if (AsyncResult.isFailure(result))
      if (answer !== null) lastKnown.push(environmentId);
      else if (result.waiting) loading = true;
      else failed.push(environmentId);
    else if (answer === null) loading = true;
    else if (result.waiting) checking.push(environmentId);
  }
  return { states, loading, failed, lastKnown, checking };
}

export function cardMatches({ goal, arc }: LaneCard, query: string) {
  const texts = [
    goal.name,
    arc.name,
    ...goal.trackerLinks.flatMap(({ key, title }) => [key, title]),
  ];
  return texts.some((text) => text?.toLowerCase().includes(query));
}
