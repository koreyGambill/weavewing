import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import { arcGoals } from "@weave/client-runtime/goals";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { groupSidebarThreadFamilies } from "@weave/client-runtime/state/sidebar-grouping";
import { threadNeedsUser } from "@weave/client-runtime/thread-activity";
import {
  threadRequest,
  threadWaitingAsk,
  threadWaitingAttention,
} from "@weave/client-runtime/waiting-attention";
import { type WorkStatus, workStatusRank } from "@weave/client-runtime/work-status";
import type {
  EnvironmentId,
  Group,
  GroupCommand,
  GroupId,
  GroupMembership,
} from "@weave/contracts";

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
  readonly threads: readonly T[];
  /** Threads that belong here too, but show under another heading. */
  readonly elsewhere: readonly T[];
  readonly goals: SidebarArcGoals;
}

export interface SidebarArcGoals {
  readonly done: number;
  readonly total: number;
  /** Its unfinished goals, for the words a heading keeps in its tooltip. */
  readonly open: ReadonlyArray<Pick<Group, "id" | "name" | "status" | "statusReason">>;
}

/** A thread the user placed among the arcs, rather than below them. */
export interface SidebarPlacedThread<T> {
  readonly kind: "thread";
  /** The thread's key. */
  readonly id: string;
  readonly thread: T;
  /** Its forks, which move with it. */
  readonly forks: readonly T[];
}

/** A folder: a label over the arcs and threads it holds. */
export interface SidebarArcArea<T> {
  readonly kind: "area";
  readonly id: string;
  readonly group: Group;
  /** Its arcs, the folders in it, and the threads placed among them. */
  readonly entries: ReadonlyArray<SidebarEntry<T>>;
  /** The threads below its entries. */
  readonly threads: readonly T[];
}

export type SidebarEntry<T> = SidebarArc<T> | SidebarArcArea<T> | SidebarPlacedThread<T>;

export const sidebarArcsOf = <T>(entries: ReadonlyArray<SidebarEntry<T>>): SidebarArc<T>[] =>
  entries.flatMap((entry) =>
    entry.kind === "arc" ? [entry] : entry.kind === "area" ? sidebarArcsOf(entry.entries) : [],
  );

/** Every folder, each before the ones in it. */
export const sidebarAreasOf = <T>(entries: ReadonlyArray<SidebarEntry<T>>): SidebarArcArea<T>[] =>
  entries.flatMap((entry) =>
    entry.kind === "area" ? [entry, ...sidebarAreasOf(entry.entries)] : [],
  );

/** The threads whose rows these entries list. */
export const sidebarEntryThreads = <T>(entries: ReadonlyArray<SidebarEntry<T>>): T[] =>
  entries.flatMap((entry) =>
    entry.kind === "thread"
      ? [entry.thread, ...entry.forks]
      : entry.kind === "arc"
        ? entry.threads
        : [...sidebarEntryThreads(entry.entries), ...entry.threads],
  );

export interface SidebarArcLayout<T> {
  readonly entries: ReadonlyArray<SidebarEntry<T>>;
  /** The arc that lists each thread, by thread key. */
  readonly homes: ReadonlyMap<string, GroupId>;
  /** Threads under no arc and in no folder. */
  readonly loose: readonly T[];
}

/** What the layout reads of a server's groups. */
export interface SidebarProjection {
  readonly groups: readonly Group[];
  readonly memberships: ReadonlyArray<
    Pick<GroupMembership, "groupId" | "relation" | "thread" | "order">
  >;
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

interface SidebarOrdering {
  readonly order: "recency" | "fixed";
  readonly newThreads: "top" | "bottom";
  readonly manualOrder: readonly string[];
}

/** Orders arcs, folders or loose threads. Fixed puts one with no place yet at the end chosen. */
function orderSidebarEntries<E extends Sortable>(
  entries: readonly E[],
  { order, newThreads, manualOrder }: SidebarOrdering,
): E[] {
  const oldestFirst = (a: E, b: E) => a.createdAt - b.createdAt || a.id.localeCompare(b.id);
  if (order === "recency") {
    return entries.toSorted((a, b) => b.movedAt - a.movedAt || oldestFirst(a, b));
  }
  const rank = new Map(manualOrder.map((id, index) => [id, index]));
  const top = newThreads === "top";
  const placeOf = ({ id }: E) => rank.get(id) ?? (top ? -1 : manualOrder.length);
  return entries.toSorted(
    (a, b) => placeOf(a) - placeOf(b) || (top ? oldestFirst(b, a) : oldestFirst(a, b)),
  );
}

/**
 * Gives the groups of a copied computer ids of their own, as a copy keeps the ids of the original and
 * its threads belong only under its own arcs. The first computer with an id keeps it, which is why
 * those that answer go first. `original` finds the group a new id stands for.
 */
function apartFromCopies(projections: Iterable<SidebarProjection>) {
  const taken = new Set<string>();
  const originals = new Map<string, Group>();
  const apart = [...projections].map((projection) => {
    const { groups, memberships } = projection;
    if (!groups.some(({ id }) => taken.has(id))) {
      for (const { id } of groups) taken.add(id);
      return projection;
    }
    const ids = new Map(
      groups.map(({ id, homeProject }) => [
        id,
        taken.has(id) ? (`${homeProject.environmentId}:${id}` as GroupId) : id,
      ]),
    );
    const own = <I extends GroupId | null>(id: I) => (id === null ? id : (ids.get(id) ?? id)) as I;
    for (const { id } of groups) taken.add(id);
    return {
      groups: groups.map((group) => {
        const id = own(group.id);
        if (id === group.id) return group;
        originals.set(id, group);
        return { ...group, id, parentId: own(group.parentId) };
      }),
      memberships: memberships.map((link) => ({ ...link, groupId: own(link.groupId) })),
    };
  });
  return { projections: apart, original: (group: Group) => originals.get(group.id) ?? group };
}

/**
 * Lists each thread once: under the arc the user chose, one it leads, its starter's, or the first
 * open one, and in its own folder or else its arc's. Activity decides none of it, so a thread never
 * moves to another heading as it runs.
 */
export function layoutSidebarArcs<T extends SidebarArcThread>(input: {
  readonly projections: Iterable<SidebarProjection>;
  readonly threads: readonly T[];
  /** Threads another section lists, such as Pinned, which can still lead an arc. */
  readonly listedElsewhere: readonly T[];
  readonly order: "recency" | "fixed";
  /** Whether threads are listed under their arcs, or only sorted into folders. */
  readonly byArc: boolean;
  readonly folders: "hidden" | "with-threads" | "all";
  /** Where Fixed puts what it has no place for yet. */
  readonly newThreads: "top" | "bottom";
  readonly manualOrder: readonly string[];
  /** The hand order of arcs and folders, and of the threads the user placed among them. */
  readonly entryOrder: readonly string[];
  /** Whether threads may sit among the arcs, which sections of threads leave no room for. */
  readonly placesThreads: boolean;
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
  const { projections, original } = apartFromCopies(input.projections);
  const groups = new Map(projections.flatMap(({ groups }) => groups.map((g) => [g.id, g])));
  const allGroups = [...groups.values()];
  const rankOf = (group: Group) => (group.status === "paused" ? 1 : 0);
  const arcs = [...groups.values()]
    .filter(
      ({ kind, status }) => kind === "initiative" && status !== "done" && status !== "dropped",
    )
    .toSorted(
      (a, b) =>
        // A copy can still name threads of the original, which stay under their own arc.
        Number(original(a) !== a) - Number(original(b) !== b) ||
        rankOf(a) - rankOf(b) ||
        a.order - b.order ||
        a.createdAt.localeCompare(b.createdAt) ||
        a.id.localeCompare(b.id),
    );
  const folders =
    input.folders === "hidden"
      ? []
      : [...groups.values()]
          .filter(({ kind, status }) => kind === "group" && status !== "done")
          .toSorted((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  const areaIds = new Set<string>(folders.map(({ id }) => id));
  const areaOf = (group: Group) => {
    const seen = new Set<string>();
    let parent = group.parentId;
    while (parent !== null && !seen.has(parent)) {
      if (areaIds.has(parent)) return parent;
      seen.add(parent);
      parent = groups.get(parent)?.parentId ?? null;
    }
    return null;
  };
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
  const ownFolder = (key: string) =>
    folders.find(({ id }) => memberRank.get(id)?.has(key))?.id ?? null;

  const home = new Map<string, GroupId>();
  const place = (key: string, trail: ReadonlySet<string>): GroupId | undefined => {
    const placed = home.get(key);
    if (placed !== undefined) return placed;
    const own = ownFolder(key);
    const every = arcs.filter((arc) => belongs(arc, key));
    const joined = own === null ? every : every.filter((arc) => areaOf(arc) === own);
    const led = joined.find((arc) => leadKey(arc) === key);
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
  const arcThreads = (arc: SidebarArc<T>) => (arc.threads.length > 0 ? arc.threads : arc.elsewhere);
  const threadsOf = (entry: SidebarEntry<T>): readonly T[] =>
    entry.kind === "thread"
      ? [entry.thread, ...entry.forks]
      : entry.kind === "arc"
        ? arcThreads(entry)
        : [...entry.entries.flatMap(threadsOf), ...entry.threads];
  const sorted = <E extends SidebarEntry<T>>(entries: readonly E[]) =>
    settle(
      orderSidebarEntries(
        entries.map((entry) => ({
          ...sortable(
            entry.id,
            entry.kind === "thread" ? entry.thread.createdAt : entry.group.createdAt,
            threadsOf(entry),
          ),
          entry,
        })),
        { ...input, manualOrder: input.entryOrder },
      ),
    ).map(({ entry }) => entry);
  const placedIds = new Set(order === "fixed" && input.placesThreads ? input.entryOrder : []);
  // Splits what no arc lists into the threads placed among the arcs and the ones below them.
  const level = (threads: readonly T[]) => {
    const placed: Array<SidebarPlacedThread<T> & { readonly forks: T[] }> = [];
    const below: T[] = [];
    let list = below;
    for (const { thread, depth } of groupSidebarThreadFamilies(sortedThreads(threads))) {
      const id = threadKeyOf(thread);
      if (depth > 0) list.push(thread);
      else if (placedIds.has(id)) {
        list = [];
        placed.push({ kind: "thread", id, thread, forks: list });
      } else {
        list = below;
        list.push(thread);
      }
    }
    return { placed, below };
  };
  const sortedThreads = (threads: readonly T[]) =>
    settle(
      orderSidebarEntries(
        threads.map((thread) => ({
          ...sortable(threadKeyOf(thread), thread.createdAt, [thread]),
          thread,
        })),
        input,
      ),
    ).map(({ thread }) => thread);

  const manualRank = new Map(manualOrder.map((id, index) => [id, index]));
  const placeOf = (key: string) =>
    manualRank.get(key) ?? (input.newThreads === "top" ? -1 : manualOrder.length);
  const listedArcs = input.byArc ? arcs : [];
  const shownArcs = listedArcs.flatMap((group): SidebarArc<T>[] => {
    const ranks = memberRank.get(group.id);
    const last = Number.MAX_SAFE_INTEGER;
    const steady = (a: string, b: string) =>
      (ranks?.get(a) ?? last) - (ranks?.get(b) ?? last) ||
      byKey.get(a)!.createdAt.localeCompare(byKey.get(b)!.createdAt) ||
      a.localeCompare(b);
    const inOrder =
      order === "fixed"
        ? (a: string, b: string) => placeOf(a) - placeOf(b) || steady(a, b)
        : steady;
    const listed = (keys: readonly string[], compare: typeof steady) =>
      keys.toSorted(compare).map((key) => byKey.get(key)!);
    const threads = listed(
      [...here].filter((key) => home.get(key) === group.id),
      inOrder,
    );
    const elsewhere = listed(
      [...byKey.keys()].filter(
        (key) => belongs(group, key) && !(here.has(key) && home.get(key) === group.id),
      ),
      steady,
    );
    if (threads.length + elsewhere.length === 0) return [];
    return [
      {
        kind: "arc",
        id: group.id,
        group: original(group),
        threads,
        elsewhere,
        goals: arcGoals(allGroups, group),
      },
    ];
  });

  const folderOf = (key: string, seen: ReadonlySet<string> = new Set()): string | null => {
    const arc = arcs.find(({ id }) => id === home.get(key));
    const folder = ownFolder(key) ?? (arc === undefined ? null : areaOf(arc));
    if (folder !== null || arc !== undefined || seen.has(key)) return folder;
    // A fork the user never filed goes where its parent is.
    const thread = byKey.get(key);
    const { parentThreadId = null, relationshipToParent } = thread?.lineage ?? {};
    if (thread === undefined || parentThreadId === null || relationshipToParent !== "fork")
      return null;
    const parent = threadKeyOf({ environmentId: thread.environmentId, id: parentThreadId });
    return here.has(parent) ? folderOf(parent, new Set([...seen, key])) : null;
  };
  const unplaced = input.threads.filter((thread) => !input.byArc || !home.has(threadKeyOf(thread)));
  const areasIn = (parentId: string | null): SidebarArcArea<T>[] =>
    folders
      .filter((group) => areaOf(group) === parentId)
      .flatMap((group): SidebarArcArea<T>[] => {
        const { id } = group;
        const held = [
          ...shownArcs.filter((arc) => areaOf(groups.get(arc.id as GroupId)!) === id),
          ...areasIn(id),
        ];
        const threads = unplaced.filter((thread) => folderOf(threadKeyOf(thread)) === id);
        const inside = level(threads);
        if (held.length + threads.length === 0 && input.folders !== "all") return [];
        return [
          {
            kind: "area",
            id,
            group: original(group),
            entries: sorted<SidebarEntry<T>>([...held, ...inside.placed]),
            threads: inside.below,
          },
        ];
      });
  const outside = level(unplaced.filter((thread) => folderOf(threadKeyOf(thread)) === null));
  return {
    homes: home,
    entries: sorted<SidebarEntry<T>>([
      ...areasIn(null),
      ...shownArcs.filter((arc) => areaOf(groups.get(arc.id as GroupId)!) === null),
      ...outside.placed,
    ]),
    loose: outside.below,
  };
}

/** The groups as they will be once the server has filed threads in folders, or taken them out. */
export const projectionsAfter = (
  projections: readonly SidebarProjection[],
  { environmentId, commands }: SidebarGroupChange,
): SidebarProjection[] =>
  commands.reduce<SidebarProjection[]>(
    (current, command) => {
      if (command.type !== "membership.add" && command.type !== "membership.remove") return current;
      const { groupId } = command;
      const thread = { environmentId, threadId: command.threadId };
      return current.map((projection) => {
        const holds = projection.groups.some(
          ({ id, homeProject }) => id === groupId && homeProject.environmentId === environmentId,
        );
        if (!holds) return projection;
        const others = projection.memberships.filter(
          (member) =>
            member.groupId !== groupId ||
            member.relation !== "member" ||
            scopedThreadKey(member.thread) !== scopedThreadKey(thread),
        );
        const added = { groupId, thread, relation: "member" as const, order: others.length };
        return {
          ...projection,
          memberships: command.type === "membership.add" ? [...others, added] : others,
        };
      });
    },
    [...projections],
  );

export interface SidebarGroupChange {
  readonly environmentId: EnvironmentId;
  readonly commands: readonly GroupCommand[];
}

export interface SidebarRowPlace {
  readonly folderId: string | null;
  /** The arc that lists it, or null among the threads no arc lists. */
  readonly arcId: string | null;
  /** Whether it is a fork listed with its parent, which decides its place. */
  readonly follows: boolean;
}

/** Where each row is, by thread key. Asked of the layout after a change, it is where a drop lands. */
export function sidebarRowPlaces<T extends SidebarArcThread>(
  layout: SidebarArcLayout<T>,
): Map<string, SidebarRowPlace> {
  const places = new Map<string, SidebarRowPlace>();
  const plain = (threads: readonly T[], folderId: string | null) => {
    for (const { thread, depth } of groupSidebarThreadFamilies(threads))
      places.set(threadKeyOf(thread), { folderId, arcId: null, follows: depth > 0 });
  };
  const visit = (entries: ReadonlyArray<SidebarEntry<T>>, folderId: string | null) => {
    for (const entry of entries) {
      if (entry.kind === "thread") plain([entry.thread, ...entry.forks], folderId);
      else if (entry.kind === "arc") {
        for (const thread of entry.threads)
          places.set(threadKeyOf(thread), { folderId, arcId: entry.id, follows: false });
      } else {
        visit(entry.entries, entry.id);
        plain(entry.threads, entry.id);
      }
    }
  };
  visit(layout.entries, null);
  plain(layout.loose, null);
  return places;
}

export interface SidebarFiling {
  /** Null where every row stays in its folder. */
  readonly change: SidebarGroupChange | null;
  readonly folderId: string | null;
  readonly places: ReadonlyMap<string, SidebarRowPlace>;
}

/**
 * What files threads in a folder, or in none, and where their rows then are. The layout answers
 * that, so a drop shows and does the same thing. Null where they would not all end up together.
 */
export function planSidebarFiling(input: {
  readonly keys: readonly string[];
  readonly toId: string | null;
  readonly threads: readonly SidebarArcThread[];
  /** The commands that leave a thread in this folder alone; null where the user may not. */
  readonly file: (keys: readonly string[], toId: string | null) => SidebarGroupChange | null;
  readonly placesAfter: (change: SidebarGroupChange | null) => ReadonlyMap<string, SidebarRowPlace>;
}): SidebarFiling | null {
  const { keys, toId, file, placesAfter } = input;
  const before = placesAfter(null);
  const leaving = keys.filter((key) => before.get(key)?.folderId !== toId);
  let change = leaving.length === 0 ? null : file(leaving, toId);
  if (leaving.length > 0 && change === null) return null;
  let places = change === null ? before : placesAfter(change);
  // A fork beside its parent goes along, also where it is filed by itself or the arc holds it.
  const forks = input.threads.filter(({ lineage }) => lineage.relationshipToParent === "fork");
  const isBeside = (key: string, other: string) =>
    before.get(key)?.folderId === before.get(other)?.folderId &&
    before.get(key)?.arcId === before.get(other)?.arcId;
  const moved = new Set(leaving);
  for (const parent of moved) {
    for (const { id, environmentId, lineage } of forks) {
      const key = threadKeyOf({ id, environmentId });
      const from = threadKeyOf({ id: lineage.parentThreadId!, environmentId });
      if (from === parent && isBeside(key, parent)) moved.add(key);
    }
  }
  const left = [...moved].filter(
    (key) =>
      !leaving.includes(key) && places.get(key)?.folderId !== places.get(leaving[0]!)?.folderId,
  );
  if (left.length > 0) {
    change = file([...leaving, ...left], toId);
    if (change === null) return null;
    places = placesAfter(change);
  }
  const folderId = places.get(keys[0]!)?.folderId;
  if (
    folderId === undefined ||
    [...keys, ...moved].some((key) => places.get(key)?.folderId !== folderId)
  )
    return null;
  const stays = keys.every((key) => before.get(key)?.folderId === folderId);
  return { change: stays ? null : change, folderId, places };
}

/**
 * Gives what a section shows a place in the hand order where it has none, beside what it shows
 * next to. What is placed never moves, so a filtered list cannot disturb the threads it hides.
 */
export function placeShownEntries(order: readonly string[], shown: readonly string[]): string[] {
  const next = [...order];
  const placed = new Set(order);
  for (const [index, id] of shown.entries()) {
    if (placed.has(id)) continue;
    const previous = shown[index - 1];
    const following = shown.find((candidate) => placed.has(candidate));
    const at =
      previous !== undefined
        ? next.indexOf(previous) + 1
        : following !== undefined
          ? next.indexOf(following)
          : next.length;
    next.splice(at, 0, id);
    placed.add(id);
  }
  return next;
}

/** What a drag can land beside or in, measured down the list. */
export interface SidebarDropBlock {
  readonly id: string;
  readonly kind: "arc" | "area" | "thread";
  /** The folder it is in, or null outside every folder. */
  readonly folderId: string | null;
  readonly top: number;
  /** Where its own heading or row ends. */
  readonly headingBottom: number;
  /** Where everything it shows ends. */
  readonly bottom: number;
  /** A folder only: where the last thing in it that a drag can land beside ends. */
  readonly entriesBottom: number;
  readonly collapsed: boolean;
}

export interface SidebarEntryDrop {
  readonly folderId: string | null;
  /** The entry it lands beside, or null in a folder with no entries. */
  readonly beside: { readonly id: string; readonly side: "before" | "after" } | null;
  /** Where the line that shows it goes. */
  readonly top: number;
}

/**
 * Where an arc, a folder or a thread lands for a pointer at `y`: beside the entry under it, or in
 * the folder whose name or threads are under it. Null where it already is.
 */
export function resolveSidebarEntryDrop(
  blocks: readonly SidebarDropBlock[],
  dragged: {
    readonly id: string;
    readonly kind: SidebarDropBlock["kind"];
    /** Whether a dragged folder may go into another; one that holds a folder may not. */
    readonly nests?: boolean;
  },
  y: number,
): SidebarEntryDrop | null {
  const level = (folderId: string | null) => blocks.filter((block) => block.folderId === folderId);
  const at = (candidates: readonly SidebarDropBlock[]) =>
    candidates.find((block) => y < block.bottom) ?? candidates.at(-1);
  const beside = (block: SidebarDropBlock, side: "before" | "after"): SidebarEntryDrop | null => {
    const siblings = level(block.folderId);
    const index = siblings.indexOf(block);
    const other = siblings[index + (side === "before" ? -1 : 1)];
    if (block.id === dragged.id || other?.id === dragged.id) return null;
    return {
      folderId: block.folderId,
      beside: { id: block.id, side },
      top: side === "before" ? block.top : block.bottom,
    };
  };
  const middle = (block: SidebarDropBlock, bottom: number) => block.top + (bottom - block.top) / 2;
  const resolveIn = (folderId: string | null): SidebarEntryDrop | null => {
    const outer = at(level(folderId));
    if (outer === undefined) return null;
    if (outer.kind !== "area" || y >= outer.bottom) {
      return beside(outer, y < middle(outer, outer.headingBottom) ? "before" : "after");
    }
    // Folders go one level deep.
    const enters =
      dragged.kind !== "area" ||
      (dragged.nests === true && folderId === null && outer.id !== dragged.id);
    if (!enters) return beside(outer, y < middle(outer, outer.bottom) ? "before" : "after");
    const edge = (outer.headingBottom - outer.top) / 4;
    if (y < outer.top + edge) return beside(outer, "before");
    if (outer.collapsed && y >= outer.headingBottom - edge) return beside(outer, "after");
    const inside = level(outer.id);
    const first = inside[0];
    if (first === undefined) return { folderId: outer.id, beside: null, top: outer.headingBottom };
    if (outer.collapsed) {
      // Its entries are out of sight, so it goes to their end.
      return inside.some(({ id }) => id === dragged.id)
        ? null
        : {
            folderId: outer.id,
            beside: { id: inside.at(-1)!.id, side: "after" },
            top: outer.headingBottom,
          };
    }
    if (y < first.top) return beside(first, "before");
    if (y >= outer.entriesBottom) return beside(inside.at(-1)!, "after");
    return resolveIn(outer.id);
  };
  return resolveIn(null);
}

const insertEntries = (
  order: readonly string[],
  ids: readonly string[],
  beside: SidebarEntryDrop["beside"],
): string[] => {
  const others = order.filter((id) => !ids.includes(id));
  const at = beside === null ? -1 : others.indexOf(beside.id);
  const index = at === -1 ? others.length : at + (beside?.side === "after" ? 1 : 0);
  return [...others.slice(0, index), ...ids, ...others.slice(index)];
};

/**
 * Moves entries beside another in a hand order, together and in the order given. Beside a thread
 * below the arcs, the threads above that place join the hand order, so nothing else moves.
 */
export function moveSidebarEntries(
  order: readonly string[],
  ids: readonly string[],
  beside: SidebarEntryDrop["beside"],
  level: { readonly entries: readonly string[]; readonly below: readonly string[] },
): string[] {
  const index = beside === null ? -1 : level.below.indexOf(beside.id);
  if (index === -1) return insertEntries(order, ids, beside);
  const stays = (id: string) => !ids.includes(id);
  const above = level.below.slice(0, beside?.side === "after" ? index + 1 : index).filter(stays);
  const last = level.entries.findLast(stays);
  const after = (id: string | undefined) =>
    id === undefined ? null : { id, side: "after" as const };
  return insertEntries(insertEntries(order, above, after(last)), ids, after(above.at(-1) ?? last));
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
  readonly blocked: number;
  readonly working: number;
  /** Runs that ended since the user last looked. */
  readonly finished: number;
  readonly goals: Pick<SidebarArcGoals, "done" | "total">;
  readonly paused: boolean;
  /** What a stop by the user says, while the arc stands at it. */
  readonly stopped: string | null;
}

export interface SidebarArcSummaryPart {
  readonly tone: "need" | "blocked" | "working" | "finished" | "quiet";
  readonly text: string;
}

/** How an arc's work is going, most pressing first; empty when there is nothing to say. */
export function sidebarArcSummary(facts: SidebarArcFacts): SidebarArcSummaryPart[] {
  const { needsYou, blocked, working, finished, goals, paused, stopped } = facts;
  const parts: SidebarArcSummaryPart[] = [];
  if (needsYou > 0) {
    parts.push({ tone: "need", text: arcNeedsText(needsYou) });
  }
  if (blocked > 0) parts.push({ tone: "blocked", text: `${blocked} blocked` });
  if (working > 0) parts.push({ tone: "working", text: `${working} working` });
  if (finished > 0) {
    parts.push({
      tone: "finished",
      text: `${finished} new ${finished === 1 ? "reply" : "replies"}`,
    });
  }
  if (paused) parts.push({ tone: "quiet", text: "Paused" });
  if (stopped !== null) parts.push({ tone: "quiet", text: stopped });
  if (goals.total > 0) {
    parts.push({
      tone: "quiet",
      text: `${goals.done} of ${goals.total} goals done`,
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
  thread: Parameters<typeof threadNeedsUser>[0],
  status: SidebarThreadStatus,
  waitingCardsEnabled: boolean,
): SidebarNeed | null {
  if (!threadNeedsUser(thread, waitingCardsEnabled)) return null;
  const attention = threadWaitingAttention(thread, waitingCardsEnabled);
  const ask = threadWaitingAsk(thread, waitingCardsEnabled);
  if (ask !== null) {
    const { request, text, more } = ask;
    return { tone: request === "approval" ? "approve" : "ask", text, more };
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
  if (status === "failed") return { tone: "fail", text: "Stopped on an error", more: 0 };
  if (status === "limited") return { tone: "limit", text: "Hit a usage limit", more: 0 };
  return null;
}

/** One thing a row's thread waits on the user for, and how many of it wait. */
export interface SidebarNeedKind {
  readonly kind: "approval" | "held" | "question" | "error" | "limit";
  readonly count: number;
}

type NeedSource = Parameters<typeof threadNeedsUser>[0] & Parameters<typeof threadRequest>[0];

/**
 * Everything a thread waits on the user for, in the order to deal with it. A thread stops on one
 * approval at a time, so only questions count higher.
 */
export function sidebarNeedKinds(
  thread: NeedSource,
  status: SidebarThreadStatus,
  waitingCardsEnabled: boolean,
): readonly SidebarNeedKind[] {
  const { request, questions, tasks, answers } = threadWaitingAttention(
    thread,
    waitingCardsEnabled,
  );
  const asked = request === "input" ? 1 + (threadRequest(thread)?.more ?? 0) : 0;
  const counts: readonly SidebarNeedKind[] = [
    { kind: "approval", count: request === "approval" ? 1 : 0 },
    { kind: "held", count: request === "held" ? 1 : 0 },
    { kind: "question", count: asked + questions + tasks + answers },
    { kind: "error", count: status === "failed" ? 1 : 0 },
    { kind: "limit", count: status === "limited" ? 1 : 0 },
  ];
  return counts.filter(({ count }) => count > 0);
}

/**
 * Whether a reply is news beside the questions a thread waits on: its run began after the last of
 * them was asked. A question asked during that run is as new as the reply, and says more.
 */
export function replyFollowsQuestions(
  thread: Pick<EnvironmentThreadShell, "latestRun" | "pendingUserInputAt" | "waiting">,
): boolean {
  const began = Date.parse(thread.latestRun?.startedAt ?? thread.latestRun?.requestedAt ?? "");
  const asked = [
    ...(thread.pendingUserInputAt == null ? [] : [thread.pendingUserInputAt]),
    ...(thread.waiting ?? []).flatMap((item) =>
      item.state === "open" && item.sent !== true ? [item.since ?? ""] : [],
    ),
  ].map((at) => Date.parse(at));
  // An older server gives a question no time; it then counts as new.
  return asked.length > 0 && asked.every((at) => at < began);
}

/**
 * The next of `keys` in list order that `needs` the user, starting over at the end. The current
 * one comes last, so it is the answer only when nothing else needs them.
 */
export function nextNeedingKey(
  keys: readonly string[],
  current: string | null,
  needs: (key: string) => boolean,
): string | null {
  const from = current === null ? 0 : keys.indexOf(current) + 1;
  return [...keys.slice(from), ...keys.slice(0, from)].find(needs) ?? null;
}

/** The need to show for a closed arc, and how many of its threads have one. */
export function mostUrgentNeed<K>(
  needs: ReadonlyArray<{ readonly of: K; readonly need: SidebarNeed }>,
) {
  const [first, ...others] = needs;
  if (first === undefined) return null;
  const urgent = others.reduce(
    (best, next) => (NEED_RANK[next.need.tone] < NEED_RANK[best.need.tone] ? next : best),
    first,
  );
  return { ...urgent, threads: needs.length };
}

export interface SidebarArcSymbol<T> {
  readonly thread: T;
  readonly state: WorkStatus | null;
  /** Runs now, also while its mark says something more pressing. */
  readonly running: boolean;
  /** Its state is what held it up when its computer last answered. */
  readonly lastKnown?: boolean | undefined;
}

/** Orders an arc's symbols so the few that fit are the ones to look at. */
export function orderArcSymbols<T>(
  symbols: ReadonlyArray<SidebarArcSymbol<T>>,
): SidebarArcSymbol<T>[] {
  return symbols.toSorted((a, b) => workStatusRank(a.state) - workStatusRank(b.state));
}

/** The one mark on a closed folder: its most urgent thread. Waiting and paused ones stay quiet. */
export function sidebarFolderStatus(
  symbols: ReadonlyArray<Pick<SidebarArcSymbol<unknown>, "state">>,
): WorkStatus | null {
  const [first] = symbols
    .map(({ state }) => state)
    .toSorted((a, b) => workStatusRank(a) - workStatusRank(b));
  return first === "waiting" || first === "paused" || first === "open" ? null : (first ?? null);
}

/** Whether a status over these threads is only what was last known. */
export const onlyLastKnown = (
  symbols: ReadonlyArray<Pick<SidebarArcSymbol<unknown>, "state" | "lastKnown">>,
  status: WorkStatus,
) => symbols.every(({ state, lastKnown }) => state !== status || lastKnown === true);

/** How many things need the user in an arc or a folder: each question is one. */
export const arcNeedsText = (count: number) => `${count} ${count === 1 ? "needs" : "need"} you`;

/** What an arc's tooltip lists under its counts before it only says how many more there are. */
const DETAILS_SHOWN = 5;

/**
 * Why an arc asks for attention, one line each: the thread that waits and its question, then goals
 * nobody else speaks for, then what blocks the rest.
 */
export function sidebarArcDetails(input: {
  readonly needs: ReadonlyArray<{ readonly title: string; readonly need: SidebarNeed }>;
  readonly goals: SidebarArcGoals["open"];
}): string[] {
  const lines = [
    ...input.needs.map(
      ({ title, need }) => `${title}: ${need.text}${need.more > 0 ? ` (+${need.more})` : ""}`,
    ),
    ...input.goals.flatMap((goal) =>
      goal.status === "needs_you" ? [`${goal.name}: ${goal.statusReason ?? "needs you"}`] : [],
    ),
    ...input.goals.flatMap((goal) =>
      goal.status === "blocked" ? [`${goal.name}: ${goal.statusReason ?? "blocked"}`] : [],
    ),
  ];
  const more = lines.length - DETAILS_SHOWN;
  return more > 1 ? [...lines.slice(0, DETAILS_SHOWN), `and ${more} more`] : lines;
}

/** Symbols under a closed folder, and how many of them a narrow list still shows. */
export const SYMBOLS_SHOWN_FOLDER = 6;
export const SYMBOLS_SHOWN_NARROW = 3;

/** Where a closed folder must mark a status itself, as no symbol in sight does: at any width, or narrow. */
export function folderMarkNeeded(
  symbols: ReadonlyArray<Pick<SidebarArcSymbol<unknown>, "state">>,
  status: WorkStatus,
): "always" | "narrow" | null {
  const at = symbols.findIndex(({ state }) => state === status);
  if (at === -1 || at >= SYMBOLS_SHOWN_FOLDER) return "always";
  return at >= SYMBOLS_SHOWN_NARROW ? "narrow" : null;
}
