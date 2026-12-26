import type { EnvironmentId, LibraryEntry, LibrarySearchResult } from "@weave/contracts";

export interface ScopedLibraryEntry extends LibraryEntry {
  readonly environmentId: EnvironmentId;
}

export interface LibraryPages {
  readonly entries: ReadonlyArray<ScopedLibraryEntry>;
  /** Null once everything that environment holds is here. */
  readonly nextCursor: string | null;
  /** Everything newer than this is here; null with `nextCursor`. */
  readonly reached: string | null;
  /** The first page is unfinished there: it is asked for again before any later one. */
  readonly looking: boolean;
}

/** What each environment has answered for one search. */
export type LibraryPagesByEnvironment = ReadonlyMap<EnvironmentId, LibraryPages>;

/** Adds a page to an environment's earlier ones; its first page starts them. */
export function addLibraryPage(
  pages: LibraryPagesByEnvironment,
  environmentId: EnvironmentId,
  result: LibrarySearchResult,
  first: boolean,
): LibraryPagesByEnvironment {
  const earlier = first ? [] : (pages.get(environmentId)?.entries ?? []);
  const known = new Set(earlier.map((entry) => entry.key));
  return new Map(pages).set(environmentId, {
    entries: [
      ...earlier,
      ...result.entries
        .filter((entry) => !known.has(entry.key))
        .map((entry) => ({ ...entry, environmentId })),
    ],
    nextCursor: result.nextCursor,
    reached: result.reached,
    looking: result.looking,
  });
}

interface Place {
  readonly at: string;
  readonly environmentId: EnvironmentId;
}

/**
 * The list's one order: newest first, then by environment. Within an environment, entries of the
 * same time keep the order it gave them.
 */
const inOrder = (left: Place, right: Place) =>
  left.at !== right.at
    ? left.at < right.at
      ? 1
      : -1
    : left.environmentId < right.environmentId
      ? -1
      : left.environmentId > right.environmentId
        ? 1
        : 0;

/** Where the list ends for now: past it, this environment's next page may add rows. */
const listEnd = (pages: LibraryPagesByEnvironment) =>
  [...pages]
    .flatMap(([environmentId, { reached, nextCursor, looking }]) =>
      reached === null || nextCursor === null
        ? []
        : [{ at: reached, environmentId, cursor: nextCursor, looking }],
    )
    .sort(inOrder)
    .at(0);

/** One list over every environment, newest first, that later pages only ever extend. */
export function visibleLibraryEntries(
  pages: LibraryPagesByEnvironment,
): ReadonlyArray<ScopedLibraryEntry> {
  const end = listEnd(pages);
  return [...pages.values()]
    .flatMap(({ entries }) => entries)
    .filter((entry) => end === undefined || inOrder(entry, end) <= 0)
    .sort(inOrder);
}

/** The next page the list needs before it can go on, unless its environment has to finish the first. */
export function nextLibraryPage(
  pages: LibraryPagesByEnvironment,
): { readonly environmentId: EnvironmentId; readonly cursor: string } | null {
  const end = listEnd(pages);
  return end === undefined || end.looking
    ? null
    : { environmentId: end.environmentId, cursor: end.cursor };
}
