import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import {
  groupSidebarThreadFamilies,
  sectionSidebarFamilies,
} from "@weave/client-runtime/state/sidebar-grouping";

import {
  layoutSidebarArcs,
  placeShownEntries,
  sidebarAreasOf,
  type SidebarArcLayout,
  type SidebarArcThread,
  sidebarThreadKeysByRecency,
} from "./sidebarArcs.logic";

/** What a sort leaves alone: the headings, so only threads move, or nothing. */
export type SidebarSortScope = "threads" | "everything";

const keyOf = (thread: SidebarArcThread) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

/** Families of a thread and its forks, in the order given. */
const familiesOf = <T extends SidebarArcThread>(threads: readonly T[]) =>
  groupSidebarThreadFamilies(threads).reduce<T[][]>((families, { thread, depth }) => {
    if (depth === 0) families.push([thread]);
    else families.at(-1)!.push(thread);
    return families;
  }, []);

/** The root of the list and each folder, with its entries and the threads below them. */
const levelsOf = <T extends SidebarArcThread>({ entries, loose }: SidebarArcLayout<T>) =>
  new Map([
    [null, { entries, threads: loose }] as const,
    ...sidebarAreasOf(entries).map(
      ({ id, entries, threads }) => [id, { entries, threads }] as const,
    ),
  ]);

/** Puts `sorted` in the places its ids have in `order`, and adds those that have none. */
function fillPlaces(order: readonly string[], sorted: readonly string[]) {
  const moving = new Set(sorted);
  const next = [...sorted];
  const filled = order.map((id) => (moving.has(id) ? next.shift()! : id));
  return [...filled, ...next];
}

/** The hand orders after sorting once by recency, as `Order: Recency` counts it. */
export function sortSidebarByRecency<T extends SidebarArcThread>(input: {
  /** The list as Fixed shows it, with the threads a filter hides. */
  readonly layout: Parameters<typeof layoutSidebarArcs<T>>[0];
  /** Heads the threads below the arcs, where a heading's place follows its first thread. */
  readonly sectionOf: ((thread: T) => { readonly key: string; readonly label: string }) | null;
  readonly threadOrder: readonly string[];
  readonly scope: SidebarSortScope;
}): {
  threadOrder: string[];
  entryOrder: string[];
  /** Whose hand place each thread outside the arcs now has, where headings stay. */
  placeOf: Map<string, string>;
} {
  const { sectionOf, scope } = input;
  const layout = { ...input.layout, heldOrder: null };
  const byRecency = sidebarThreadKeysByRecency(layout.threads, layout.runStartsMove);
  const recent = levelsOf(layoutSidebarArcs({ ...layout, order: "recency" }));
  const recentIds = [...recent.values()].flatMap(({ entries }) => entries.map(({ id }) => id));

  if (scope === "everything") {
    const sorted = new Set([...recentIds, ...byRecency]);
    return {
      threadOrder: fillPlaces(input.threadOrder, byRecency),
      // Recency lists every thread below the headings, so none keeps a place among them.
      entryOrder: [...recentIds, ...layout.entryOrder.filter((id) => !sorted.has(id))],
      placeOf: new Map(),
    };
  }

  const shown = levelsOf(layoutSidebarArcs({ ...layout, order: "fixed" }));
  const swapped = new Map<string, string>();
  const placeOf = new Map<string, string>();
  const below: string[] = [];
  for (const [folderId, level] of shown) {
    const families = familiesOf(recent.get(folderId)?.threads ?? []);
    const places = level.entries.filter(({ kind }) => kind === "thread");
    for (const [index, { id }] of places.entries()) swapped.set(id, keyOf(families[index]![0]!));
    const byHand = [
      ...places.map(({ id }) => id),
      ...familiesOf(level.threads).map(([head]) => keyOf(head!)),
    ];
    for (const [index, [head]] of families.entries()) placeOf.set(keyOf(head!), byHand[index]!);
    if (sectionOf === null) continue;
    const sections = new Map(
      sectionSidebarFamilies(families, sectionOf).map(({ key, items }) => [key, items]),
    );
    for (const { key } of sectionSidebarFamilies(familiesOf(level.threads), sectionOf)) {
      below.push(...sections.get(key)!.map(keyOf));
    }
  }
  const inSections = new Set(below);
  return {
    threadOrder: fillPlaces(input.threadOrder, [
      ...below,
      ...byRecency.filter((key) => !inSections.has(key)),
    ]),
    entryOrder: [...shown.values()]
      .map(({ entries }) => entries.map(({ id }) => id))
      .reduce(placeShownEntries, [...layout.entryOrder])
      .map((id) => swapped.get(id) ?? id),
    placeOf,
  };
}
