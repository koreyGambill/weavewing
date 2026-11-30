import type { VcsStatusResult } from "@t3tools/contracts";
import * as Equal from "effect/Equal";
import { AsyncResult, Atom } from "effect/reactivity";

/** Where a thread row shows an item: its title line, its details line, or nowhere. */
export const THREAD_ROW_PLACEMENTS = [
  { id: "title", label: "Title line" },
  { id: "details", label: "Details line" },
  { id: "hidden", label: "Hidden" },
] as const;

export type ThreadRowPlacement = (typeof THREAD_ROW_PLACEMENTS)[number]["id"];

// Ids are stored in client settings and mobile preferences, so never rename one.
export const THREAD_ROW_ITEMS = [
  { id: "pullRequests", label: "Pull requests", defaultPlacement: "details" },
  { id: "agents", label: "Agents working", defaultPlacement: "details" },
  { id: "changes", label: "Changes", defaultPlacement: "details" },
  { id: "branch", label: "Branch and worktree", defaultPlacement: "details" },
  { id: "terminal", label: "Running terminals", defaultPlacement: "title" },
  { id: "provider", label: "Provider", defaultPlacement: "title" },
  { id: "machine", label: "Machine", defaultPlacement: "title" },
  { id: "automation", label: "Automation", defaultPlacement: "title" },
  { id: "waiting", label: "Waiting on you", defaultPlacement: "title" },
] as const satisfies ReadonlyArray<{
  id: string;
  label: string;
  defaultPlacement: ThreadRowPlacement;
}>;

export const FIXED_THREAD_ROW_ITEMS = [
  { id: "glyph", label: "Thread glyph", defaultPlacement: "title" },
  { id: "project", label: "Project", defaultPlacement: "title" },
  { id: "activityTime", label: "Activity time", defaultPlacement: "title" },
] as const;

type FixedThreadRowItem = (typeof FIXED_THREAD_ROW_ITEMS)[number];

export type ThreadRowItem = (typeof THREAD_ROW_ITEMS)[number];
export type ThreadRowItemId = ThreadRowItem["id"];

/**
 * A client's stored row choices. Both hold only what differs from the defaults: `placements` maps
 * item ids to placements, and `order` lists item ids, empty for the default order. Unknown ids and
 * placements are ignored, so a client never fails on choices a newer one stored.
 */
export interface ThreadRowItemSettings {
  readonly placements: Readonly<Record<string, string>>;
  readonly order: ReadonlyArray<string>;
}

export interface ThreadRowLayout {
  /** Items on the title line, in the chosen order. */
  readonly title: ReadonlyArray<ThreadRowItemId>;
  /** Items on the details line, in the chosen order; empty while the details line is off. */
  readonly details: ReadonlyArray<ThreadRowItemId>;
}

const PLACEMENT_IDS = new Set<string>(THREAD_ROW_PLACEMENTS.map((placement) => placement.id));
const ITEM_BY_ID = new Map<string, ThreadRowItem>(THREAD_ROW_ITEMS.map((item) => [item.id, item]));

export function resolveThreadRowPlacement(
  placements: ThreadRowItemSettings["placements"],
  item: ThreadRowItem | FixedThreadRowItem,
): ThreadRowPlacement {
  const stored = placements[item.id];
  return stored !== undefined && PLACEMENT_IDS.has(stored)
    ? (stored as ThreadRowPlacement)
    : item.defaultPlacement;
}

/** Every item in the chosen order: stored ids first, then items the order does not name yet. */
export function orderedThreadRowItems(
  order: ThreadRowItemSettings["order"],
): ReadonlyArray<ThreadRowItem> {
  const ordered: ThreadRowItem[] = [];
  const seen = new Set<string>();
  for (const id of order) {
    const item = ITEM_BY_ID.get(id);
    if (item === undefined || seen.has(id)) continue;
    seen.add(id);
    ordered.push(item);
  }
  for (const item of THREAD_ROW_ITEMS) {
    if (!seen.has(item.id)) ordered.push(item);
  }
  return ordered;
}

export function resolveThreadRowLayout(
  settings: ThreadRowItemSettings,
  detailsLine: boolean,
): ThreadRowLayout {
  const title: ThreadRowItemId[] = [];
  const details: ThreadRowItemId[] = [];
  for (const item of orderedThreadRowItems(settings.order)) {
    const placement = resolveThreadRowPlacement(settings.placements, item);
    if (placement === "title") title.push(item.id);
    else if (placement === "details" && detailsLine) details.push(item.id);
  }
  return { title, details };
}

/** Stores only placements that differ from the default, so a later default change reaches everyone else. */
export function setThreadRowPlacement(
  placements: ThreadRowItemSettings["placements"],
  item: ThreadRowItem | FixedThreadRowItem,
  placement: ThreadRowPlacement,
): Record<string, string> {
  const { [item.id]: _previous, ...rest } = placements;
  return placement === item.defaultPlacement ? rest : { ...rest, [item.id]: placement };
}

/** Moves one item by `steps` places, clamped to the list's ends; the default order stores as []. */
export function moveThreadRowItem(
  order: ThreadRowItemSettings["order"],
  id: ThreadRowItemId,
  steps: number,
): string[] {
  const ids: string[] = orderedThreadRowItems(order).map((item) => item.id);
  const from = ids.indexOf(id);
  const to = Math.min(Math.max(from + steps, 0), ids.length - 1);
  ids.splice(from, 1);
  ids.splice(to, 0, id);
  const isDefault = ids.every((itemId, position) => THREAD_ROW_ITEMS[position]?.id === itemId);
  return isDefault ? [] : ids;
}

export function isDefaultThreadRowItems(settings: ThreadRowItemSettings): boolean {
  return (
    [...THREAD_ROW_ITEMS, ...FIXED_THREAD_ROW_ITEMS].every(
      (item) => resolveThreadRowPlacement(settings.placements, item) === item.defaultPlacement,
    ) &&
    orderedThreadRowItems(settings.order).every((item, index) => THREAD_ROW_ITEMS[index] === item)
  );
}

type CheckoutStatusAtom = Atom.Atom<
  AsyncResult.AsyncResult<Pick<VcsStatusResult, "workingTree" | "branchChanges"> | null, unknown>
>;

/**
 * A checkout's changed lines from its VCS status atom, on its branch when known. Edits that leave
 * the counts unchanged do not re-render readers. Null while loading or with nothing changed.
 */
export const checkoutDiffAtom = Atom.family((status: CheckoutStatusAtom) =>
  Atom.map(status, (result) => {
    const data = AsyncResult.getOrElse(result, () => null);
    if (data === null) return null;
    const { insertions, deletions } = data.branchChanges ?? data.workingTree;
    return insertions + deletions === 0 ? null : { insertions, deletions };
  }).pipe(Atom.withEquality(Equal.equals)),
);

export const NO_CHECKOUT_DIFF_ATOM: ReturnType<typeof checkoutDiffAtom> = Atom.make(null);
