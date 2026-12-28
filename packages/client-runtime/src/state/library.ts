import type { EnvironmentId, LibraryEntry, LibrarySearchResult } from "@weave/contracts";

export interface ScopedLibraryEntry extends LibraryEntry {
  readonly environmentId: EnvironmentId;
}

/** One environment's part of a search. */
export interface LibrarySource {
  /**
   * `slow` is a later page nobody waits for any longer. `offline` keeps what was found before its
   * computer went away, and asks for no more.
   */
  readonly status: "waiting" | "slow" | "failed" | "idle" | "offline";
  readonly answered: boolean;
  /** One per key, in the search's order. */
  readonly entries: ReadonlyArray<ScopedLibraryEntry>;
  /** Null once everything that environment holds is here. */
  readonly nextCursor: string | null;
  /** Everything that comes before this is here; null with `nextCursor`. */
  readonly reached: string | null;
  /** The first page is unfinished there: it is asked for again before any later one. */
  readonly looking: boolean;
  /** Questions without an answer in its documents; null until it said. */
  readonly unanswered: LibrarySearchResult["unanswered"] | null;
}

export type LibrarySources = ReadonlyMap<EnvironmentId, LibrarySource>;

export const NEW_LIBRARY_SOURCE: LibrarySource = {
  status: "idle",
  answered: false,
  entries: [],
  nextCursor: null,
  reached: null,
  looking: false,
  unanswered: null,
};

/** Rows one page holds, and the most an environment fetches ahead of the others. */
export const LIBRARY_PAGE_ROWS = 50;

/** Adds a page to an environment's earlier ones, or starts over with a first one. */
export function addLibraryPage(
  source: LibrarySource,
  environmentId: EnvironmentId,
  { entries, nextCursor, reached, looking, unanswered }: LibrarySearchResult,
  first: boolean,
): LibrarySource {
  const byKey = new Map(first ? [] : source.entries.map((entry) => [entry.key, entry]));
  // Pages follow the order, so the first of a key is the one that counts.
  for (const entry of entries)
    if (!byKey.has(entry.key)) byKey.set(entry.key, { ...entry, environmentId });
  return {
    status: "idle",
    answered: true,
    entries: [...byKey.values()],
    nextCursor,
    reached,
    looking,
    unanswered: unanswered ?? source.unanswered,
  };
}

/**
 * Puts a newer first page on top of the pages already here, which go on from their own cursor. Null
 * when more was made since than the page holds, so that something between them is missing. Only for
 * a search that lists the newest first.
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
  return {
    ...source,
    status: "idle",
    entries: [...fresh, ...kept].sort(newestFirst),
    unanswered: page.unanswered ?? source.unanswered,
  };
}

interface Place {
  readonly at: string;
  readonly environmentId: EnvironmentId;
}

/** Newest first, then by environment, which keeps its own order for entries of the same time. */
const newestFirst = (left: Place, right: Place) =>
  left.at !== right.at
    ? left.at < right.at
      ? 1
      : -1
    : left.environmentId < right.environmentId
      ? -1
      : left.environmentId > right.environmentId
        ? 1
        : 0;

const orderOf = (oldest: boolean) =>
  oldest ? (left: Place, right: Place) => newestFirst(right, left) : newestFirst;

/**
 * Splits what is here at the point the list can go to for now: past it, the next page of an
 * environment that still answers may add rows. `next` are the pages that move that point on.
 */
function split(sources: LibrarySources, oldest: boolean) {
  const inOrder = orderOf(oldest);
  const open = [...sources].flatMap(([environmentId, source]) =>
    source.nextCursor === null ||
    source.reached === null ||
    source.status === "failed" ||
    source.status === "slow" ||
    source.status === "offline" ||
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

/** Whether a source would list something of this time if it still had it. */
const covers = (
  { answered, looking, status, reached }: LibrarySource,
  at: string,
  oldest: boolean,
) =>
  answered &&
  !looking &&
  status !== "failed" &&
  status !== "offline" &&
  (reached === null || (oldest ? at < reached : at > reached));

/**
 * The list after `shown`, without what its computer no longer lists. Held, its rows stay where they are: new ones only
 * join below them, and `late` counts those that belong further up. Otherwise each goes to its place.
 * A row shows what is known of it last, such as a document's newer version.
 */
export function arrangeLibrary(
  sources: LibrarySources,
  shown: ReadonlyArray<ScopedLibraryEntry>,
  held: boolean,
  oldest = false,
): { readonly rows: ReadonlyArray<ScopedLibraryEntry>; readonly late: number } {
  const inOrder = orderOf(oldest);
  const latest = new Map(
    [...sources.values()].flatMap(({ entries }) =>
      entries.map((entry) => [libraryRowId(entry), entry] as const),
    ),
  );
  const kept = shown
    .filter((entry) => {
      const source = sources.get(entry.environmentId);
      return (
        source !== undefined &&
        (latest.has(libraryRowId(entry)) || !covers(source, entry.at, oldest))
      );
    })
    .map((entry) => {
      const now = latest.get(libraryRowId(entry));
      return now === undefined ? entry : held ? { ...now, at: entry.at } : now;
    });
  const known = new Set(kept.map(libraryRowId));
  const last = kept.at(-1);
  const fresh = split(sources, oldest).ready.filter((entry) => !known.has(libraryRowId(entry)));
  if (!held) return { rows: [...kept, ...fresh].sort(inOrder), late: 0 };
  const below = fresh.filter((entry) => last === undefined || inOrder(entry, last) >= 0);
  return { rows: [...kept, ...below], late: fresh.length - below.length };
}

/** The pages the list needs before it can go on, from every environment that can send one now. */
export const nextLibraryPages = (
  sources: LibrarySources,
  oldest = false,
): ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly cursor: string }> =>
  split(sources, oldest).next.map(({ environmentId, cursor }) => ({ environmentId, cursor }));
