import { collapseWaitingGroups } from "@weave/client-runtime/design-groups";
import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import { initiativeGoalTree } from "@weave/client-runtime/goals";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { threadWaitingAttention } from "@weave/client-runtime/waiting-attention";
import type { Group, GroupProjection } from "@weave/contracts";
import type { SidebarOrder } from "@weave/contracts/settings";

import type { SidebarThreadStatus } from "../Sidebar.logic";

export type SidebarArcThread = Pick<
  EnvironmentThreadShell,
  | "id"
  | "environmentId"
  | "projectId"
  | "createdAt"
  | "lineage"
  | "latestRun"
  | "latestUserAuthoredMessageAt"
  | "pendingUserInputAt"
  | "waiting"
>;

export interface SidebarArc<T> {
  readonly kind: "arc";
  readonly id: string;
  readonly group: Group;
  /** The lead when this arc lists it, always the first of `threads`. */
  readonly lead: T | null;
  /** The lead when another arc or section lists it; the heading opens it. */
  readonly leadElsewhere: T | null;
  readonly threads: readonly T[];
  /** Threads that belong here too, but show under another heading. */
  readonly elsewhere: readonly T[];
  readonly goals: { readonly done: number; readonly total: number };
}

/** A plain group: a label over the arcs and threads it holds. */
export interface SidebarArcArea<T> {
  readonly kind: "area";
  readonly id: string;
  readonly group: Group;
  readonly arcs: readonly SidebarArc<T>[];
  readonly threads: readonly T[];
}

export interface SidebarArcLayout<T> {
  readonly entries: ReadonlyArray<SidebarArc<T> | SidebarArcArea<T>>;
  /** The arc that lists each thread, by thread key. */
  readonly homes: ReadonlyMap<string, string>;
  /** Threads in no arc and no plain group. */
  readonly loose: readonly T[];
}

const threadKeyOf = (thread: Pick<SidebarArcThread, "id" | "environmentId">) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

const time = (value: string | null | undefined) => {
  const parsed = value == null ? Number.NaN : Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
};

/**
 * When a thread last did something the user would look for: they wrote to it, its run ended, or
 * it asked for something. Agent steps never count, so a working thread stays where it is.
 */
function sidebarThreadMovedAt(thread: SidebarArcThread, runStarts: boolean): number {
  return Math.max(
    runStarts ? time(thread.latestRun?.requestedAt) : 0,
    time(thread.createdAt),
    time(
      thread.latestUserAuthoredMessageAt === undefined
        ? thread.latestRun?.requestedAt
        : thread.latestUserAuthoredMessageAt,
    ),
    time(thread.latestRun?.completedAt),
    time(thread.pendingUserInputAt),
    ...(thread.waiting ?? []).map((item) =>
      item.state === "open" && item.sent !== true ? time(item.since) : 0,
    ),
  );
}

interface Sortable {
  readonly id: string;
  readonly createdAt: number;
  readonly movedAt: number;
}

/** Orders arcs, plain groups or loose threads. By hand, ids not yet placed go last, oldest first. */
function orderSidebarEntries<E extends Sortable>(
  entries: readonly E[],
  order: SidebarOrder,
  manual: readonly string[],
): E[] {
  const oldestFirst = (a: E, b: E) => a.createdAt - b.createdAt || a.id.localeCompare(b.id);
  const rank = new Map(manual.map((id, index) => [id, index]));
  return entries.toSorted((a, b) => {
    switch (order) {
      case "newest":
        return oldestFirst(b, a);
      case "oldest":
        return oldestFirst(a, b);
      case "recency":
        return b.movedAt - a.movedAt || oldestFirst(a, b);
      case "manual":
        return (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) || oldestFirst(a, b);
    }
  });
}

/**
 * Sorts threads under their arcs, each thread once. A thread shows under the arc the user chose
 * for it. Without a choice, it shows under an arc it leads before one it only belongs to, then beside the thread that started it, then in the first open arc by
 * the arcs' own order. None of that depends on activity, so a thread never changes arcs as it runs.
 */
export function layoutSidebarArcs<T extends SidebarArcThread>(input: {
  readonly projections: Iterable<GroupProjection>;
  readonly threads: readonly T[];
  /** Threads another section lists, such as Pinned, which can still lead an arc. */
  readonly listedElsewhere: readonly T[];
  readonly order: SidebarOrder;
  readonly manualOrder: readonly string[];
  /** Recency also counts a run starting, for one plain list that shows how long each has worked. */
  readonly runStartsMove: boolean;
  /** The arc the user chose to list a thread under, by thread key. */
  readonly chosenArcs: Readonly<Record<string, string>>;
  /** The ids on screen while the pointer is over the list, which then keep their places. */
  readonly heldOrder: readonly string[] | null;
}): SidebarArcLayout<T> {
  const { order, manualOrder, heldOrder } = input;
  const settle = <E extends { readonly id: string }>(entries: readonly E[]) =>
    heldOrder === null ? entries : holdSidebarOrder(heldOrder, entries);
  const projections = [...input.projections];
  const groups = new Map(projections.flatMap(({ groups }) => groups.map((g) => [g.id, g])));
  const rankOf = (group: Group) => (group.status === "paused" ? 1 : 0);
  const arcs = [...groups.values()]
    .filter(
      ({ kind, status }) => kind === "initiative" && status !== "done" && status !== "dropped",
    )
    .toSorted(
      (a, b) =>
        rankOf(a) - rankOf(b) ||
        a.order - b.order ||
        a.createdAt.localeCompare(b.createdAt) ||
        a.id.localeCompare(b.id),
    );
  const areaIds = new Set(
    [...groups.values()].filter(({ kind }) => kind === "group").map(({ id }) => id),
  );
  const byKey = new Map(
    [...input.threads, ...input.listedElsewhere].map((t) => [threadKeyOf(t), t]),
  );
  const here = new Set(input.threads.map(threadKeyOf));

  const memberRank = new Map<string, Map<string, number>>();
  for (const { memberships } of projections) {
    for (const { groupId, relation, thread, order: rank } of memberships) {
      if (relation !== "member") continue;
      const members = memberRank.get(groupId) ?? new Map<string, number>();
      members.set(scopedThreadKey(thread), rank);
      memberRank.set(groupId, members);
    }
  }
  const leadKey = (arc: Group) => (arc.leadThread ? scopedThreadKey(arc.leadThread) : null);
  const belongs = (arc: Group, key: string) =>
    leadKey(arc) === key || memberRank.get(arc.id)?.has(key) === true;

  const home = new Map<string, string>();
  const place = (key: string, trail: ReadonlySet<string>): string | undefined => {
    const placed = home.get(key);
    if (placed !== undefined) return placed;
    const led = arcs.find((arc) => leadKey(arc) === key);
    const joined = arcs.filter((arc) => belongs(arc, key));
    const thread = byKey.get(key);
    const parentId = thread?.lineage.parentThreadId ?? null;
    const parentKey =
      thread && parentId
        ? threadKeyOf({ environmentId: thread.environmentId, id: parentId })
        : null;
    const parentHome =
      led === undefined && parentKey !== null && here.has(parentKey) && !trail.has(parentKey)
        ? place(parentKey, new Set([...trail, key]))
        : undefined;
    const arc =
      joined.find(({ id }) => id === input.chosenArcs[key]) ??
      led ??
      joined.find(({ id }) => id === parentHome) ??
      joined.find((candidate) => {
        const lead = leadKey(candidate);
        return (
          lead !== null && here.has(lead) && arcs.find((a) => leadKey(a) === lead) === candidate
        );
      }) ??
      joined[0];
    if (arc !== undefined) home.set(key, arc.id);
    return arc?.id;
  };
  for (const key of here) place(key, new Set([key]));

  const sortable = (id: string, createdAt: string, threads: readonly T[]) => ({
    id,
    createdAt: time(createdAt),
    movedAt: Math.max(
      0,
      ...threads.map((thread) => sidebarThreadMovedAt(thread, input.runStartsMove)),
    ),
  });
  const sorted = <E extends { id: string; group: Group }>(
    entries: readonly E[],
    threadsOf: (entry: E) => readonly T[],
  ) =>
    settle(
      orderSidebarEntries(
        entries.map((entry) => ({
          ...sortable(entry.id, entry.group.createdAt, threadsOf(entry)),
          entry,
        })),
        order,
        manualOrder,
      ),
    ).map(({ entry }) => entry);
  const sortedThreads = (threads: readonly T[]) =>
    settle(
      orderSidebarEntries(
        threads.map((thread) => ({
          ...sortable(threadKeyOf(thread), thread.createdAt, [thread]),
          thread,
        })),
        order,
        manualOrder,
      ),
    ).map(({ thread }) => thread);

  const shownArcs = arcs.flatMap((group): SidebarArc<T>[] => {
    const lead = leadKey(group);
    const ranks = memberRank.get(group.id);
    const threads = [...here]
      .filter((key) => home.get(key) === group.id)
      .toSorted(
        (a, b) =>
          Number(b === lead) - Number(a === lead) ||
          (ranks?.get(a) ?? Infinity) - (ranks?.get(b) ?? Infinity) ||
          byKey.get(a)!.createdAt.localeCompare(byKey.get(b)!.createdAt) ||
          a.localeCompare(b),
      )
      .map((key) => byKey.get(key)!);
    const elsewhere = [...byKey.keys()]
      .filter((key) => belongs(group, key) && !(here.has(key) && home.get(key) === group.id))
      .map((key) => byKey.get(key)!);
    const leadThread = lead === null ? null : (byKey.get(lead) ?? null);
    const leadHere = leadThread !== null && threads[0] === leadThread;
    if (threads.length === 0 && leadThread === null) return [];
    const goals = initiativeGoalTree([...groups.values()], group).filter(
      ({ goal }) => goal.status !== "dropped",
    );
    return [
      {
        kind: "arc",
        id: group.id,
        group,
        lead: leadHere ? leadThread : null,
        leadElsewhere: leadHere ? null : leadThread,
        threads,
        elsewhere,
        goals: {
          done: goals.filter(({ goal }) => goal.status === "done").length,
          total: goals.length,
        },
      },
    ];
  });

  const areaOf = (group: Group) => {
    const seen = new Set<string>();
    let parent = group.parentId;
    let area: string | null = null;
    while (parent !== null && !seen.has(parent)) {
      seen.add(parent);
      if (areaIds.has(parent)) area = parent;
      parent = groups.get(parent)?.parentId ?? null;
    }
    return area;
  };
  const threadArea = (key: string) => {
    for (const id of areaIds) {
      if (memberRank.get(id)?.has(key)) return areaOf(groups.get(id)!) ?? id;
    }
    return null;
  };
  const arcThreads = (arc: SidebarArc<T>) =>
    arc.threads.length > 0 ? arc.threads : arc.leadElsewhere ? [arc.leadElsewhere] : [];
  const unplaced = input.threads.filter((thread) => !home.has(threadKeyOf(thread)));
  const areas = [...areaIds].flatMap((id): SidebarArcArea<T>[] => {
    const held = shownArcs.filter((arc) => areaOf(arc.group) === id);
    const threads = unplaced.filter((thread) => threadArea(threadKeyOf(thread)) === id);
    if (held.length + threads.length === 0) return [];
    return [
      {
        kind: "area",
        id,
        group: groups.get(id)!,
        arcs: sorted(held, arcThreads),
        threads: sortedThreads(threads),
      },
    ];
  });
  return {
    homes: home,
    entries: sorted<SidebarArc<T> | SidebarArcArea<T>>(
      [...areas, ...shownArcs.filter((arc) => areaOf(arc.group) === null)],
      (entry) =>
        entry.kind === "arc"
          ? arcThreads(entry)
          : [...entry.arcs.flatMap(arcThreads), ...entry.threads],
    ),
    loose: sortedThreads(unplaced.filter((thread) => threadArea(threadKeyOf(thread)) === null)),
  };
}

/** Moves one id beside another in a hand order, starting from the order on screen. */
export function moveSidebarEntry(
  shown: readonly string[],
  id: string,
  target: string,
  side: "before" | "after",
): string[] {
  if (id === target) return [...shown];
  const next = shown.filter((candidate) => candidate !== id);
  const at = next.indexOf(target);
  next.splice(at === -1 ? next.length : at + (side === "after" ? 1 : 0), 0, id);
  return next;
}

/** Keeps entries where they are on screen; ones that were not there go last. */
function holdSidebarOrder<E extends { readonly id: string }>(
  held: readonly string[],
  entries: readonly E[],
): E[] {
  const rank = new Map(held.map((id, index) => [id, index]));
  const last = held.length;
  return entries.toSorted((a, b) => (rank.get(a.id) ?? last) - (rank.get(b.id) ?? last));
}

export interface SidebarArcFacts {
  readonly needsYou: number;
  readonly working: number;
  /** Runs that ended since the user last looked. */
  readonly finished: number;
  readonly goals: { readonly done: number; readonly total: number };
  readonly paused: boolean;
}

export interface SidebarArcSummaryPart {
  readonly tone: "need" | "working" | "finished" | "quiet";
  readonly text: string;
}

/** How an arc's work is going, most pressing first; empty when there is nothing to say. */
export function sidebarArcSummary(facts: SidebarArcFacts): SidebarArcSummaryPart[] {
  const { needsYou, working, finished, goals, paused } = facts;
  const parts: SidebarArcSummaryPart[] = [];
  if (needsYou > 0) {
    parts.push({ tone: "need", text: `${needsYou} ${needsYou === 1 ? "needs" : "need"} you` });
  }
  if (working > 0) parts.push({ tone: "working", text: `${working} working` });
  if (finished > 0) parts.push({ tone: "finished", text: `${finished} finished` });
  if (paused) parts.push({ tone: "quiet", text: "Paused" });
  if (goals.total > 0) {
    parts.push({
      tone: "quiet",
      text: goals.done === goals.total ? "All goals done" : `${goals.done} of ${goals.total} goals`,
    });
  }
  return parts;
}

export type SidebarNeedTone = "ask" | "approve" | "limit" | "fail";

export interface SidebarNeed {
  readonly tone: SidebarNeedTone;
  readonly text: string;
  /** Other things the same thread waits on the user for. */
  readonly more: number;
}

const NEED_RANK: Record<SidebarNeedTone, number> = { approve: 0, ask: 1, fail: 2, limit: 3 };

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

/** What a thread needs from the user, in its own words where it gave some; null when nothing. */
export function sidebarThreadNeed(
  thread: Pick<EnvironmentThreadShell, "waiting" | "waitingCounts">,
  status: SidebarThreadStatus,
  waitingCardsEnabled: boolean,
): SidebarNeed | null {
  const attention = threadWaitingAttention(thread, waitingCardsEnabled);
  const [first] = waitingCardsEnabled
    ? collapseWaitingGroups(
        (thread.waiting ?? []).filter((item) => item.state === "open" && item.sent !== true),
      )
    : [];
  if (status === "approval") {
    return { tone: "approve", text: "Approve the next step", more: attention.total };
  }
  if (first !== undefined) {
    const covered = first.members?.length ?? 1;
    return { tone: "ask", text: first.title, more: Math.max(0, attention.total - covered) };
  }
  if (attention.total > 0) {
    const { questions, tasks, answers } = attention;
    const text = [
      questions > 0 ? plural(questions, "question") : null,
      tasks > 0 ? plural(tasks, "task") : null,
      answers > 0 ? `${plural(answers, "answer")} to read` : null,
    ]
      .filter((part) => part !== null)
      .join(", ");
    return { tone: "ask", text, more: 0 };
  }
  if (status === "input") return { tone: "ask", text: "Waiting for your answer", more: 0 };
  if (status === "failed") return { tone: "fail", text: "Stopped on an error", more: 0 };
  if (status === "limited") return { tone: "limit", text: "Hit a usage limit", more: 0 };
  return null;
}

/** The need to show for a closed arc, and how many of its threads have one. */
export function mostUrgentNeed<K>(
  needs: ReadonlyArray<{ readonly of: K; readonly need: SidebarNeed }>,
) {
  const [first] = needs.toSorted((a, b) => NEED_RANK[a.need.tone] - NEED_RANK[b.need.tone]);
  return first === undefined ? null : { ...first, threads: needs.length };
}

export interface SidebarArcSymbol<T> {
  readonly thread: T;
  readonly state: "need" | "working" | "finished" | "quiet";
}

const SYMBOL_RANK = { need: 0, working: 1, finished: 3, quiet: 4 } as const;

/** Orders an arc's symbols so the few that fit are the ones to look at: needs, working, the lead. */
export function orderArcSymbols<T>(
  symbols: ReadonlyArray<SidebarArcSymbol<T>>,
  lead: T | null,
): SidebarArcSymbol<T>[] {
  const rank = ({ thread, state }: SidebarArcSymbol<T>) =>
    thread === lead ? Math.min(2, SYMBOL_RANK[state]) : SYMBOL_RANK[state];
  return symbols.toSorted((a, b) => rank(a) - rank(b));
}
