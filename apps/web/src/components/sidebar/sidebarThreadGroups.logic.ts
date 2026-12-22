import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/**
 * The user's own groups of active threads, keyed by scoped thread key so a group can span
 * projects and servers. Threads missing from `ungroupedOrder` top Ungrouped in recency order, or
 * join its end in fixed order.
 * Ungrouped is headerless above the groups until named, then sits before `groups[ungroupedIndex]`.
 */
export const SidebarThreadGroups = Schema.Struct({
  groups: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      collapsed: Schema.Boolean,
      threadKeys: Schema.Array(Schema.String),
    }),
  ),
  ungroupedOrder: Schema.Array(Schema.String),
  ungroupedCollapsed: Schema.Boolean,
  ungroupedName: Schema.NullOr(Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  ungroupedIndex: Schema.Number.pipe(Schema.withDecodingDefault(Effect.succeed(0))),
  /** Ungrouped's manual order under fixed thread order, kept apart so recency moves leave it be. */
  fixedUngroupedOrder: Schema.Array(Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
});
export type SidebarThreadGroups = typeof SidebarThreadGroups.Type;
export type SidebarThreadGroup = SidebarThreadGroups["groups"][number];

export const EMPTY_SIDEBAR_THREAD_GROUPS: SidebarThreadGroups = {
  groups: [],
  ungroupedOrder: [],
  ungroupedCollapsed: false,
  ungroupedName: null,
  ungroupedIndex: 0,
  fixedUngroupedOrder: [],
};

/**
 * The groups as one thread order sees them: under fixed order the two Ungrouped orders trade
 * places, so every edit reads and writes `ungroupedOrder`. Applying it twice restores the state.
 */
export function sidebarThreadGroupsForOrder(
  state: SidebarThreadGroups,
  order: "recency" | "fixed",
): SidebarThreadGroups {
  return order === "fixed"
    ? {
        ...state,
        ungroupedOrder: state.fixedUngroupedOrder,
        fixedUngroupedOrder: state.ungroupedOrder,
      }
    : state;
}

/** Whether Active follows the user's arrangement; without groups, only fixed order has one. */
export function hasSidebarManualThreadOrder(
  state: SidebarThreadGroups,
  order: "recency" | "fixed",
): boolean {
  return order === "fixed" || state.groups.length > 0;
}

export const DEFAULT_UNGROUPED_NAME = "Ungrouped";

/** A thread with its visible forks; the head key places the whole family. */
type Family = readonly string[];

export interface SidebarThreadGroupArrangement {
  readonly groups: ReadonlyArray<{
    readonly group: SidebarThreadGroup;
    readonly families: Family[];
  }>;
  readonly ungrouped: Family[];
  /** How many of the shown groups sit above Ungrouped. */
  readonly ungroupedAt: number;
  /** Ungrouped threads missing from `ungroupedOrder` follow the ordered ones instead of leading. */
  readonly freshAtEnd: boolean;
}

/** `groupId` null is Ungrouped; `beforeKey` null is the end of the container. */
export interface SidebarGroupDropTarget {
  readonly groupId: string | null;
  readonly beforeKey: string | null;
}

export type SidebarGroupHit =
  | { readonly kind: "header"; readonly groupId: string | null }
  | {
      readonly kind: "thread";
      readonly key: string;
      readonly after: boolean;
      readonly groupId?: string | null;
    };

/** Lays out active thread families, given in display order, into the user's groups. */
export function arrangeSidebarThreadGroups(
  state: SidebarThreadGroups,
  families: ReadonlyArray<Family>,
  // `keepGroupId` names a group the user is naming, which stays shown even when empty.
  options: {
    readonly hideEmptyGroups: boolean;
    readonly keepGroupId?: string | null;
    readonly threadOrder?: "recency" | "fixed";
    readonly newThreads?: "top" | "bottom";
  },
): SidebarThreadGroupArrangement {
  const familyByHead = new Map(families.map((family) => [family[0]!, family]));
  const visibleKeys = new Set(families.flat());
  const explicitKeys = new Set(state.groups.flatMap((group) => group.threadKeys));
  const grouped = new Set<string>();
  const groups = state.groups.map((group) => {
    const members: Family[] = [];
    for (const key of group.threadKeys) {
      if (!visibleKeys.has(key)) continue;
      const family = familyByHead.get(key) ?? [key];
      const visible = family.filter((member) => member === key || !explicitKeys.has(member));
      for (const member of visible) grouped.add(member);
      members.push(visible);
    }
    return { group, families: members };
  });
  const manualRank = new Map(state.ungroupedOrder.map((key, index) => [key, index]));
  const fresh: Family[] = [];
  const ranked: Family[] = [];
  for (const family of families) {
    const remaining = family.filter((key) => !grouped.has(key));
    const head = remaining[0];
    if (head === undefined) continue;
    (manualRank.has(head) ? ranked : fresh).push(remaining);
  }
  ranked.sort((left, right) => manualRank.get(left[0]!)! - manualRank.get(right[0]!)!);
  const ungroupedIndex = state.ungroupedName === null ? 0 : state.ungroupedIndex;
  const shown = groups
    .map((entry, index) => ({ entry, index }))
    .filter(
      ({ entry }) =>
        !options.hideEmptyGroups ||
        entry.families.length > 0 ||
        entry.group.id === options.keepGroupId,
    );
  const freshAtEnd = options.threadOrder === "fixed" && options.newThreads !== "top";
  // Fixed gives families oldest first, so the newest leads where new threads go on top.
  if (options.threadOrder === "fixed" && !freshAtEnd) fresh.reverse();
  return {
    groups: shown.map(({ entry }) => entry),
    ungrouped: freshAtEnd ? [...ranked, ...fresh] : [...fresh, ...ranked],
    ungroupedAt: shown.filter(({ index }) => index < ungroupedIndex).length,
    freshAtEnd,
  };
}

function containerFamilies(
  arrangement: SidebarThreadGroupArrangement,
  groupId: string | null,
): Family[] | undefined {
  return groupId === null
    ? arrangement.ungrouped
    : arrangement.groups.find((entry) => entry.group.id === groupId)?.families;
}

function locate(
  arrangement: SidebarThreadGroupArrangement,
  key: string,
  preferredGroup?: string | null,
) {
  const containers: Array<[string | null, Family[]]> = [
    ...arrangement.groups.map((entry) => [entry.group.id, entry.families] as [string, Family[]]),
    [null, arrangement.ungrouped],
  ];
  for (const [groupId, families] of containers) {
    if (preferredGroup !== undefined && groupId !== preferredGroup) continue;
    const index = families.findIndex((family) => family.includes(key));
    if (index !== -1) return { groupId, families, index, isHead: families[index]![0] === key };
  }
  return null;
}

/**
 * Where a dragged thread lands for a pointer hit, or null when nothing would change. A thread
 * not yet arranged, such as one dragged from Pinned or Settled, lands wherever it drops.
 */
export function resolveSidebarGroupDrop(
  arrangement: SidebarThreadGroupArrangement,
  draggedKey: string,
  hit: SidebarGroupHit,
  sourceGroup?: string | null,
): SidebarGroupDropTarget | null {
  const source = locate(arrangement, draggedKey, sourceGroup);
  if (source !== null && !source.isHead) return null;
  const headsWithout = (families: readonly Family[]) =>
    families.map((family) => family[0]!).filter((key) => key !== draggedKey);
  let target: SidebarGroupDropTarget;
  if (hit.kind === "header") {
    const families = containerFamilies(arrangement, hit.groupId);
    if (families === undefined) return null;
    target = { groupId: hit.groupId, beforeKey: headsWithout(families)[0] ?? null };
  } else {
    const over = locate(arrangement, hit.key, hit.groupId);
    if (over === null) return null;
    const head = over.families[over.index]![0]!;
    if (head === draggedKey) return null;
    // A fork row sits inside its family, so dropping there means after the family.
    const after = hit.after || !over.isHead;
    const heads = headsWithout(over.families);
    const beforeKey = after ? (heads[heads.indexOf(head) + 1] ?? null) : head;
    target = { groupId: over.groupId, beforeKey };
  }
  if (source === null) return target;
  const currentNext = source.families[source.index + 1]?.[0] ?? null;
  return target.groupId === source.groupId && target.beforeKey === currentNext ? null : target;
}

/** Moves a thread into a group or Ungrouped at a position. */
export function placeSidebarThread(
  state: SidebarThreadGroups,
  arrangement: SidebarThreadGroupArrangement,
  key: string,
  target: SidebarGroupDropTarget,
): SidebarThreadGroups {
  return placeSidebarThreads(state, arrangement, [key], target);
}

/**
 * Moves threads, in the order given, into a group or Ungrouped as one block at a position. A
 * `beforeKey` that is itself moving resolves to the next shown thread that stays put.
 */
export function placeSidebarThreads(
  state: SidebarThreadGroups,
  arrangement: SidebarThreadGroupArrangement,
  keys: readonly string[],
  target: SidebarGroupDropTarget,
  sourceGroupId?: string | null,
): SidebarThreadGroups {
  if (target.groupId !== null && !state.groups.some((group) => group.id === target.groupId)) {
    return state;
  }
  const moving = new Set(keys);
  if (moving.size === 0) return state;
  let beforeKey = target.beforeKey;
  if (beforeKey !== null && moving.has(beforeKey)) {
    const heads = (containerFamilies(arrangement, target.groupId) ?? []).map(
      (family) => family[0]!,
    );
    beforeKey = heads.slice(heads.indexOf(beforeKey) + 1).find((key) => !moving.has(key)) ?? null;
  }
  const block = [...moving];
  const insert = (list: readonly string[]) => {
    const next = list.filter((candidate) => !moving.has(candidate));
    const at = beforeKey === null ? -1 : next.indexOf(beforeKey);
    next.splice(at === -1 ? next.length : at, 0, ...block);
    return next;
  };
  const groups = state.groups.map((group) => {
    if (group.id === target.groupId) return { ...group, threadKeys: insert(group.threadKeys) };
    return (sourceGroupId === undefined || sourceGroupId === group.id) &&
      group.threadKeys.some((candidate) => moving.has(candidate))
      ? { ...group, threadKeys: group.threadKeys.filter((candidate) => !moving.has(candidate)) }
      : group;
  });
  if (target.groupId !== null) {
    return {
      ...state,
      groups,
      ungroupedOrder: state.ungroupedOrder.filter((candidate) => !moving.has(candidate)),
    };
  }
  // Shown threads take the new order in the slots shown threads held, so threads a filter or
  // a shelf hides keep their places.
  const shownBefore = arrangement.ungrouped.map((family) => family[0]!);
  const stored = new Set(state.ungroupedOrder);
  const fresh = shownBefore.filter((entry) => !stored.has(entry));
  const order = arrangement.freshAtEnd
    ? [...state.ungroupedOrder, ...fresh]
    : [...fresh, ...state.ungroupedOrder];
  const missing = block.filter((key) => !order.includes(key));
  if (missing.length > 0) {
    const at = beforeKey === null ? -1 : order.indexOf(beforeKey);
    order.splice(at === -1 ? order.length : at, 0, ...missing);
  }
  const shown = insert(shownBefore);
  const shownSet = new Set(shown);
  let next = 0;
  return {
    ...state,
    groups,
    ungroupedOrder: order.map((entry) => (shownSet.has(entry) ? shown[next++]! : entry)),
  };
}

function stepTarget(
  arrangement: SidebarThreadGroupArrangement,
  key: string,
  delta: -1 | 1,
  groupId?: string,
) {
  const source = locate(arrangement, key, groupId);
  if (source === null || !source.isHead) return null;
  const neighbor = source.families[source.index + delta];
  if (neighbor === undefined) return null;
  const beforeKey = delta === -1 ? neighbor[0]! : (source.families[source.index + 2]?.[0] ?? null);
  return { groupId: source.groupId, families: source.families, beforeKey };
}

/** Moves a thread one place up or down within its container; null at either end. */
export function stepSidebarThread(
  state: SidebarThreadGroups,
  arrangement: SidebarThreadGroupArrangement,
  key: string,
  delta: -1 | 1,
  groupId?: string,
): SidebarThreadGroups | null {
  const target = stepTarget(arrangement, key, delta, groupId);
  return target === null
    ? null
    : placeSidebarThreads(state, arrangement, [key], target, target.groupId);
}

/**
 * Moves threads within one project folder, whose families are given in display order. The new
 * order is written into Ungrouped's order, so the flat list keeps it; group membership stays.
 */
export function placeSidebarFolderThreads(
  state: SidebarThreadGroups,
  folder: ReadonlyArray<Family>,
  keys: readonly string[],
  beforeKey: string | null,
): SidebarThreadGroups {
  const placed = placeSidebarThreads(
    { ...state, groups: [] },
    { groups: [], ungrouped: [...folder], ungroupedAt: 0, freshAtEnd: true },
    keys,
    { groupId: null, beforeKey },
  );
  return { ...state, ungroupedOrder: placed.ungroupedOrder };
}

/** The folder or section a row was dragged from, when it names one; a thread shown twice needs it. */
function ownFolder(folders: SidebarThreadGroupArrangement, folderId: string | null | undefined) {
  return folders.groups.some((entry) => entry.group.id === folderId) ? folderId! : undefined;
}

/**
 * Where a dragged thread lands among project folders or Group by sections, given as groups; only
 * its own folder takes it.
 */
export function resolveSidebarFolderDrop(
  folders: SidebarThreadGroupArrangement,
  draggedKey: string,
  hit: SidebarGroupHit,
  sourceFolder?: string | null,
): SidebarGroupDropTarget | null {
  const from = ownFolder(folders, sourceFolder);
  const overFolder = hit.kind === "thread" ? ownFolder(folders, hit.groupId) : undefined;
  const over: SidebarGroupHit =
    hit.kind === "thread"
      ? {
          kind: "thread",
          key: hit.key,
          after: hit.after,
          ...(overFolder === undefined ? {} : { groupId: overFolder }),
        }
      : hit;
  const source = locate(folders, draggedKey, from);
  const target = resolveSidebarGroupDrop(folders, draggedKey, over, from);
  return source !== null && target?.groupId === source.groupId ? target : null;
}

/** Moves a thread one place up or down within its project folder; null at either end. */
export function stepSidebarFolderThread(
  state: SidebarThreadGroups,
  folders: SidebarThreadGroupArrangement,
  key: string,
  delta: -1 | 1,
  sourceFolder?: string,
): SidebarThreadGroups | null {
  const target = stepTarget(folders, key, delta, ownFolder(folders, sourceFolder));
  return target === null
    ? null
    : placeSidebarFolderThreads(state, target.families, [key], target.beforeKey);
}

const REMOTE_GROUP_ID_PREFIX = "remote:";

/**
 * Overlays the groups threads carry from their servers onto this machine's groups. A thread's
 * recorded group wins over local membership, matched by name; a name no local group has shows
 * as a group after the local ones. Threads with no recorded group keep their local place.
 */
export function withServerSidebarGroups(
  state: SidebarThreadGroups,
  serverGroupByKey: ReadonlyMap<string, string | null>,
  options: {
    /** Threads that may show a group this machine lacks; other unknown names stay hidden. */
    readonly shownKeys: ReadonlySet<string>;
    /** A group being named keeps its members here until the name is confirmed. */
    readonly keepGroupId?: string | null;
  },
): SidebarThreadGroups {
  if (serverGroupByKey.size === 0) return state;
  const kept = new Set(
    state.groups.find((group) => group.id === options.keepGroupId)?.threadKeys ?? [],
  );
  const localByName = new Map<string, SidebarThreadGroup>();
  for (const group of state.groups) {
    if (!localByName.has(group.name)) localByName.set(group.name, group);
  }
  const keysById = new Map(
    state.groups.map((group) => [
      group.id,
      group.threadKeys.filter((key) => {
        const recorded = kept.has(key) ? undefined : serverGroupByKey.get(key);
        return recorded === undefined || (recorded !== null && localByName.get(recorded) === group);
      }),
    ]),
  );
  const usedIds = new Set(state.groups.map((group) => group.id));
  const remote = new Map<string, SidebarThreadGroup & { threadKeys: string[] }>();
  for (const [key, name] of serverGroupByKey) {
    if (name === null || kept.has(key)) continue;
    const local = localByName.get(name);
    if (local !== undefined) {
      const keys = keysById.get(local.id)!;
      if (!keys.includes(key)) keys.push(key);
      continue;
    }
    if (!options.shownKeys.has(key)) continue;
    let group = remote.get(name);
    if (group === undefined) {
      let id = `${REMOTE_GROUP_ID_PREFIX}${name}`;
      while (usedIds.has(id)) id += "~";
      usedIds.add(id);
      group = { id, name, collapsed: false, threadKeys: [] };
      remote.set(name, group);
    }
    group.threadKeys.push(key);
  }
  return {
    ...state,
    groups: [
      ...state.groups.map((group) => {
        const keys = keysById.get(group.id)!;
        const unchanged =
          keys.length === group.threadKeys.length &&
          keys.every((key, index) => key === group.threadKeys[index]);
        return unchanged ? group : { ...group, threadKeys: keys };
      }),
      ...remote.values(),
    ],
  };
}

/**
 * What this machine keeps after an edit made on `withServerSidebarGroups` output: a group seen
 * only through a thread's server record stays unsaved until the user changes or moves it, and
 * then becomes a local group, along with the derived groups above it so the order holds.
 */
export function localSidebarThreadGroups(
  next: SidebarThreadGroups,
  view: SidebarThreadGroups,
  makeId: () => string,
): SidebarThreadGroups {
  const viewIndex = new Map(view.groups.map((group, index) => [group.id, index]));
  const isDerived = (group: SidebarThreadGroup) => group.id.startsWith(REMOTE_GROUP_ID_PREFIX);
  const adopted = next.groups.map((group, index) => {
    if (!isDerived(group)) return false;
    const before = viewIndex.get(group.id);
    if (before === undefined || view.groups[before] !== group) return true;
    return (view.groups[before - 1]?.id ?? null) !== (next.groups[index - 1]?.id ?? null);
  });
  const lastAdopted = adopted.lastIndexOf(true);
  if (next.groups.every((group) => !isDerived(group))) return next;
  return {
    ...next,
    groups: next.groups.flatMap((group, index) =>
      !isDerived(group) ? [group] : index <= lastAdopted ? [{ ...group, id: makeId() }] : [],
    ),
  };
}

/** The longest group name a thread's server accepts. */
export const MAX_SIDEBAR_THREAD_GROUP_NAME_LENGTH = 64;

/**
 * Threads an edit placed somewhere new: a different group, or into Ungrouped from nowhere, as
 * when a settled thread whose group is hidden drops into Ungrouped.
 */
export function changedSidebarThreadGroupNames(
  before: SidebarThreadGroups,
  after: SidebarThreadGroups,
): Map<string, { readonly from: string | null; readonly to: string | null }> {
  const locationByKey = (state: SidebarThreadGroups) => {
    const locations = new Map<string, string | null>();
    for (const group of state.groups) {
      for (const key of group.threadKeys) if (!locations.has(key)) locations.set(key, group.name);
    }
    for (const key of state.ungroupedOrder) if (!locations.has(key)) locations.set(key, null);
    return locations;
  };
  const previous = locationByKey(before);
  const next = locationByKey(after);
  const changed = new Map<string, { readonly from: string | null; readonly to: string | null }>();
  for (const [key, to] of next) {
    const from = previous.get(key);
    if (from !== to) changed.set(key, { from: from ?? null, to });
  }
  for (const [key, from] of previous) {
    if (from !== null && !next.has(key)) changed.set(key, { from, to: null });
  }
  return changed;
}

/**
 * The group to record on a thread's server for a placement change, or undefined to record
 * nothing: unnamed placeholder groups stay local, and an unchanged record is not resent.
 */
export function sidebarGroupToRecord(
  change: { readonly from: string | null; readonly to: string | null },
  recorded: string | null | undefined,
): string | null | undefined {
  const { from, to } = change;
  if (to !== null && isUnnamedSidebarThreadGroup(to)) return undefined;
  if (to === (recorded ?? null)) return undefined;
  // A thread leaving an unnamed group it never synced returns to its local place.
  if (recorded === undefined && from !== null && isUnnamedSidebarThreadGroup(from)) {
    return undefined;
  }
  return to;
}

/** The name of the group holding a thread, or null when it is in no group. */
export function sidebarThreadGroupNameOf(state: SidebarThreadGroups, key: string): string | null {
  return state.groups.find((group) => group.threadKeys.includes(key))?.name ?? null;
}

/** The group a thread belongs to, or null for Ungrouped. */

export function addSidebarThreadGroup(
  state: SidebarThreadGroups,
  input: { readonly id: string; readonly name: string; readonly threadKey?: string },
): SidebarThreadGroups {
  const { threadKey } = input;
  const without = (keys: readonly string[]) =>
    threadKey === undefined ? keys : keys.filter((key) => key !== threadKey);
  return {
    ...state,
    groups: [
      ...state.groups.map((group) =>
        threadKey !== undefined && group.threadKeys.includes(threadKey)
          ? { ...group, threadKeys: without(group.threadKeys) }
          : group,
      ),
      {
        id: input.id,
        name: input.name,
        collapsed: false,
        threadKeys: threadKey === undefined ? [] : [threadKey],
      },
    ],
    ungroupedOrder: without(state.ungroupedOrder),
  };
}

/** The name a new group starts with; leaving it, or nothing, means the group was never named. */
export const NEW_SIDEBAR_THREAD_GROUP_NAME = "New group";

export function isUnnamedSidebarThreadGroup(name: string): boolean {
  const trimmed = name.trim();
  return trimmed === "" || trimmed === NEW_SIDEBAR_THREAD_GROUP_NAME;
}

/**
 * Drops a group that was never named and puts any thread moved into it back where `previous`,
 * the state before the group was made, had it. Other changes made meanwhile stay.
 */
export function discardNewSidebarThreadGroup(
  state: SidebarThreadGroups,
  previous: SidebarThreadGroups,
  id: string,
): SidebarThreadGroups {
  const moved = state.groups.find((group) => group.id === id)?.threadKeys ?? [];
  const remaining = deleteSidebarThreadGroup(state, id);
  const keysByGroup = new Map(remaining.groups.map((group) => [group.id, [...group.threadKeys]]));
  const ungrouped = [...remaining.ungroupedOrder];
  const insertAt = (keys: string[], index: number, key: string) => {
    const at = keys.indexOf(key);
    if (at !== -1) keys.splice(at, 1);
    keys.splice(Math.min(index, keys.length), 0, key);
  };
  for (const key of moved) {
    const from = previous.groups.find((group) => group.threadKeys.includes(key));
    const fromKeys = from === undefined ? undefined : keysByGroup.get(from.id);
    if (from !== undefined && fromKeys !== undefined) {
      insertAt(fromKeys, from.threadKeys.indexOf(key), key);
      continue;
    }
    const index = previous.ungroupedOrder.indexOf(key);
    if (index !== -1) insertAt(ungrouped, index, key);
  }
  return {
    ...remaining,
    groups: remaining.groups.map((group) => ({
      ...group,
      threadKeys: keysByGroup.get(group.id) ?? group.threadKeys,
    })),
    ungroupedOrder: ungrouped,
  };
}

/** Renames a group; null renames Ungrouped. */
export function renameSidebarThreadGroup(
  state: SidebarThreadGroups,
  id: string | null,
  name: string,
): SidebarThreadGroups {
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_SIDEBAR_THREAD_GROUP_NAME_LENGTH) return state;
  if (id === null) return { ...state, ungroupedName: trimmed };
  // Groups match across machines by name, so two groups cannot share one.
  if (state.groups.some((group) => group.id !== id && group.name === trimmed)) return state;
  return {
    ...state,
    groups: state.groups.map((group) => (group.id === id ? { ...group, name: trimmed } : group)),
  };
}

export function deleteSidebarThreadGroup(
  state: SidebarThreadGroups,
  id: string,
): SidebarThreadGroups {
  const index = state.groups.findIndex((group) => group.id === id);
  return {
    ...state,
    groups: state.groups.filter((group) => group.id !== id),
    ungroupedIndex:
      index !== -1 && index < state.ungroupedIndex
        ? state.ungroupedIndex - 1
        : state.ungroupedIndex,
  };
}

/** Gives Ungrouped a header where it already sits, at the top, or takes the header away. */
export function setSidebarUngroupedHeader(
  state: SidebarThreadGroups,
  shown: boolean,
): SidebarThreadGroups {
  if (shown === (state.ungroupedName !== null)) return state;
  return shown
    ? { ...state, ungroupedName: DEFAULT_UNGROUPED_NAME, ungroupedIndex: 0 }
    : { ...state, ungroupedName: null, ungroupedIndex: 0, ungroupedCollapsed: false };
}

/** Toggles a group's collapse; null toggles Ungrouped. */
export function toggleSidebarThreadGroup(
  state: SidebarThreadGroups,
  id: string | null,
): SidebarThreadGroups {
  if (id === null) return { ...state, ungroupedCollapsed: !state.ungroupedCollapsed };
  return {
    ...state,
    groups: state.groups.map((group) =>
      group.id === id ? { ...group, collapsed: !group.collapsed } : group,
    ),
  };
}

/** The groups in display order, with null standing for a named Ungrouped. */
function sidebarGroupOrder(state: SidebarThreadGroups): Array<SidebarThreadGroup | null> {
  const order: Array<SidebarThreadGroup | null> = [...state.groups];
  if (state.ungroupedName !== null) {
    order.splice(Math.min(Math.max(state.ungroupedIndex, 0), order.length), 0, null);
  }
  return order;
}

/** Whether a group, or a named Ungrouped for null, can move one place by `delta`. */
export function canMoveSidebarThreadGroup(
  state: SidebarThreadGroups,
  id: string | null,
  delta: -1 | 1,
): boolean {
  const order = sidebarGroupOrder(state);
  const index = order.findIndex((group) => (group?.id ?? null) === id);
  return index !== -1 && index + delta >= 0 && index + delta < order.length;
}

/** Moves a group, or a named Ungrouped for null, one place up or down. */
export function moveSidebarThreadGroup(
  state: SidebarThreadGroups,
  id: string | null,
  delta: -1 | 1,
): SidebarThreadGroups {
  if (!canMoveSidebarThreadGroup(state, id, delta)) return state;
  const order = sidebarGroupOrder(state);
  const index = order.findIndex((group) => (group?.id ?? null) === id);
  [order[index], order[index + delta]] = [order[index + delta]!, order[index]!];
  const groups = order.filter((group): group is SidebarThreadGroup => group !== null);
  const ungroupedIndex = order.indexOf(null);
  return { ...state, groups, ungroupedIndex: ungroupedIndex === -1 ? 0 : ungroupedIndex };
}

export type SidebarGroupHitRow =
  | {
      readonly kind: "header" | "end";
      readonly groupId: string | null;
      readonly top: number;
      readonly bottom: number;
    }
  | {
      readonly kind: "thread";
      readonly key: string;
      readonly groupId?: string | null;
      readonly top: number;
      readonly bottom: number;
    };

// Lets a drop just under the last row still land at the end of Ungrouped.
const END_SLACK_PX = 8;

/** Maps a pointer's y to a header or the near half of a row, given rows in document order. */
export function resolveSidebarGroupHit(
  rows: readonly SidebarGroupHitRow[],
  y: number,
): SidebarGroupHit | null {
  const first = rows[0];
  const last = rows.at(-1);
  if (first === undefined || last === undefined) return null;
  if (y < first.top || y > last.bottom + END_SLACK_PX) return null;
  let hit: SidebarGroupHitRow | undefined;
  for (const row of rows) {
    if (row.kind === "end") continue;
    if (row.top > y) break;
    hit = row;
  }
  if (hit === undefined) return null;
  if (hit.kind === "thread") {
    return {
      kind: "thread",
      key: hit.key,
      after: y >= (hit.top + hit.bottom) / 2,
      ...(hit.groupId === undefined ? {} : { groupId: hit.groupId }),
    };
  }
  return { kind: "header", groupId: hit.groupId };
}

export interface SidebarShelfHit {
  readonly section: "pinned" | "settled";
  /** The list item the drop lands on, as dnd-kit's `over` would name it. */
  readonly overId: string;
}

// Lets a drop just above the Settled header, in the gap below the last group, still settle.
const SHELF_SLACK_PX = 4;

/**
 * The Pinned or Settled drop for a pointer outside the groups: above the first group is
 * Pinned, at a pinned row or else at the top; from the Settled header down is Settled.
 */
export function resolveSidebarShelfHit(input: {
  readonly y: number;
  readonly listTop: number;
  readonly firstGroupTop: number;
  readonly pinnedRows: ReadonlyArray<{
    readonly key: string;
    readonly top: number;
    readonly bottom: number;
  }>;
  readonly pinnedHeaderId: string;
  readonly settledTop: number | null;
  readonly settledHeaderId: string;
}): SidebarShelfHit | null {
  const { y } = input;
  if (y >= input.listTop - SHELF_SLACK_PX && y < input.firstGroupTop) {
    const row = input.pinnedRows.find((candidate) => y >= candidate.top && y < candidate.bottom);
    return { section: "pinned", overId: row?.key ?? input.pinnedHeaderId };
  }
  if (input.settledTop !== null && y >= input.settledTop - SHELF_SLACK_PX) {
    return { section: "settled", overId: input.settledHeaderId };
  }
  return null;
}

/**
 * Whether a group's closed header stands in for the open thread: the thread sits in the group
 * itself or in a group nested anywhere under it. `holdingGroupIds` are the groups listing the
 * thread; each walks up through `parentOf`.
 */
export function sidebarGroupHoldsThread(
  groupId: string,
  holdingGroupIds: Iterable<string>,
  parentOf: (groupId: string) => string | null | undefined,
): boolean {
  for (const start of holdingGroupIds) {
    const seen = new Set<string>();
    for (
      let id: string | null | undefined = start;
      id != null && !seen.has(id);
      id = parentOf(id)
    ) {
      if (id === groupId) return true;
      seen.add(id);
    }
  }
  return false;
}
