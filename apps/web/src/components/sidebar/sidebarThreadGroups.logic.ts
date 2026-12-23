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
  /** Set when it lands among arcs and folders, beside this one. */
  readonly beside?: { readonly id: string; readonly side: "before" | "after" } | null;
  /** Set when a move to another folder also lands before `beforeKey`, not only somewhere in it. */
  readonly placed?: boolean;
}

type SidebarGroupHit =
  | { readonly kind: "header"; readonly groupId: string | null }
  | {
      readonly kind: "thread";
      readonly key: string;
      readonly after: boolean;
      readonly groupId?: string | null;
    };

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

/**
 * Moves threads, in the order given, into a group or Ungrouped as one block at a position. A
 * `beforeKey` that is itself moving resolves to the next shown thread that stays put.
 */
function placeSidebarThreads(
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

/** The longest group name a thread's server accepts. */
export const MAX_SIDEBAR_THREAD_GROUP_NAME_LENGTH = 64;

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
