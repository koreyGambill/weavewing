import type { EnvironmentId, LibraryEntry, LibrarySearchResult } from "@weave/contracts";

export interface ScopedLibraryEntry extends LibraryEntry {
  readonly environmentId: EnvironmentId;
}

export interface LibraryPages {
  readonly entries: ReadonlyArray<ScopedLibraryEntry>;
  /** Null once everything that environment holds is here. */
  readonly nextCursor: string | null;
  /** Older things are still being read there, so asking again finds more. */
  readonly looking: boolean;
  /** Whether only the first page is here, which asking again may replace. */
  readonly onlyFirst: boolean;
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
    looking: result.looking,
    onlyFirst: first,
  });
}

/** The oldest time an unfinished environment has reached. Below it, its next page may add rows. */
function reachedTime(pages: LibraryPagesByEnvironment) {
  let reached = "";
  for (const { entries, nextCursor } of pages.values()) {
    const last = entries.at(-1)?.at;
    if (nextCursor !== null && last !== undefined && last > reached) reached = last;
  }
  return reached;
}

/** One list over every environment, newest first, that later pages only ever extend. */
export function visibleLibraryEntries(
  pages: LibraryPagesByEnvironment,
): ReadonlyArray<ScopedLibraryEntry> {
  const reached = reachedTime(pages);
  return [...pages.values()]
    .flatMap(({ entries }) => entries.filter((entry) => entry.at >= reached))
    .sort((left, right) => (left.at < right.at ? 1 : left.at > right.at ? -1 : 0));
}

/** The environments whose next page the list needs before it can go on. */
export function nextLibraryPages(
  pages: LibraryPagesByEnvironment,
): ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly cursor: string }> {
  const reached = reachedTime(pages);
  return [...pages].flatMap(([environmentId, { entries, nextCursor }]) =>
    nextCursor !== null && (entries.at(-1)?.at ?? reached) >= reached
      ? [{ environmentId, cursor: nextCursor }]
      : [],
  );
}
