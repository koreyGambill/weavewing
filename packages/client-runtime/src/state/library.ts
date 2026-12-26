import type { EnvironmentId, LibraryEntry, LibrarySearchResult } from "@weave/contracts";

export interface ScopedLibraryEntry extends LibraryEntry {
  readonly environmentId: EnvironmentId;
}

/** One environment's part of a search. */
export interface LibrarySource {
  readonly status: "waiting" | "failed" | "idle";
  readonly answered: boolean;
  /** One per key, newest first. */
  readonly entries: ReadonlyArray<ScopedLibraryEntry>;
  /** Null once everything that environment holds is here. */
  readonly nextCursor: string | null;
  /** Everything newer than this is here; null with `nextCursor`. */
  readonly reached: string | null;
  /** The first page is unfinished there: it is asked for again before any later one. */
  readonly looking: boolean;
}

export type LibrarySources = ReadonlyMap<EnvironmentId, LibrarySource>;

export const NEW_LIBRARY_SOURCE: LibrarySource = {
  status: "idle",
  answered: false,
  entries: [],
  nextCursor: null,
  reached: null,
  looking: false,
};

/** Rows one page holds, and the most an environment fetches ahead of the others. */
export const LIBRARY_PAGE_ROWS = 50;

/** Adds a page to an environment's earlier ones, or starts over with a first one. */
export function addLibraryPage(
  source: LibrarySource,
  environmentId: EnvironmentId,
  { entries, nextCursor, reached, looking }: LibrarySearchResult,
  first: boolean,
): LibrarySource {
  const byKey = new Map(first ? [] : source.entries.map((entry) => [entry.key, entry]));
  // Pages go back in time, so the first of a key is its newest.
  for (const entry of entries)
    if (!byKey.has(entry.key)) byKey.set(entry.key, { ...entry, environmentId });
  return {
    status: "idle",
    answered: true,
    entries: [...byKey.values()],
    nextCursor,
    reached,
    looking,
  };
}

/**
 * Puts a newer first page on top of the pages already here, which go on from their own cursor. Null
 * when more was made since than the page holds, so that something between them is missing.
 */
export function refreshLibraryPages(
  source: LibrarySource,
  environmentId: EnvironmentId,
  page: LibrarySearchResult,
): LibrarySource | null {
  const { reached, looking } = page;
  const newestKnown = source.entries[0]?.at;
  if (!looking && (reached === null || newestKnown === undefined))
    return addLibraryPage(source, environmentId, page, true);
  if (!looking && newestKnown! < reached!) return null;
  const fresh = page.entries.map((entry) => ({ ...entry, environmentId }));
  const keys = new Set(fresh.map(({ key }) => key));
  // What the page covers and no longer lists is gone.
  const kept = source.entries.filter(
    (entry) => !keys.has(entry.key) && (looking || reached === null || entry.at <= reached),
  );
  return { ...source, status: "idle", entries: [...fresh, ...kept].sort(inOrder) };
}

interface Place {
  readonly at: string;
  readonly environmentId: EnvironmentId;
}

/** Newest first, then by environment, which keeps its own order for entries of the same time. */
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

/**
 * Splits what is here at the point the list can go to for now: past it, the next page of an
 * environment that still answers may add rows. `next` are the pages that move that point on.
 */
function split(sources: LibrarySources) {
  const open = [...sources].flatMap(([environmentId, source]) =>
    source.nextCursor === null ||
    source.reached === null ||
    source.status === "failed" ||
    source.looking
      ? []
      : [{ ...source, environmentId, at: source.reached, cursor: source.nextCursor }],
  );
  const [end] = [...open].sort(inOrder);
  const ready = (entry: Place) => end === undefined || inOrder(entry, end) <= 0;
  return {
    ready: [...sources.values()].flatMap(({ entries }) => entries.filter(ready)).sort(inOrder),
    next: open.filter(
      ({ entries }) => entries.filter((entry) => !ready(entry)).length < LIBRARY_PAGE_ROWS,
    ),
  };
}

export const libraryRowId = (entry: Pick<ScopedLibraryEntry, "environmentId" | "key">) =>
  `${entry.environmentId} ${entry.key}`;

/**
 * The list after `shown`, which loses no row. Held, its rows stay where they are: new ones only
 * join below them, and `late` counts those that belong further up. Otherwise each goes to its place.
 */
export function arrangeLibrary(
  sources: LibrarySources,
  shown: ReadonlyArray<ScopedLibraryEntry>,
  held: boolean,
): { readonly rows: ReadonlyArray<ScopedLibraryEntry>; readonly late: number } {
  const kept = shown.filter(({ environmentId }) => sources.has(environmentId));
  const known = new Set(kept.map(libraryRowId));
  const last = kept.at(-1);
  const fresh = split(sources).ready.filter((entry) => !known.has(libraryRowId(entry)));
  if (!held) return { rows: [...kept, ...fresh].sort(inOrder), late: 0 };
  const below = fresh.filter((entry) => last === undefined || inOrder(entry, last) >= 0);
  return { rows: [...kept, ...below], late: fresh.length - below.length };
}

/** The pages the list needs before it can go on, from every environment that can send one now. */
export const nextLibraryPages = (
  sources: LibrarySources,
): ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly cursor: string }> =>
  split(sources).next.map(({ environmentId, cursor }) => ({ environmentId, cursor }));
