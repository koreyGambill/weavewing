import type { LegendListRef } from "@legendapp/list/react-native";
import type { ThreadFindMatch } from "@weave/client-runtime/state/thread-find";
import type { OrchestrationV2SearchThreadResult } from "@weave/contracts";

import type { ThreadFeedEntry } from "../../lib/threadActivity";

/**
 * What the reader has in front of them. The phone cannot tell where in a message a word stands, so
 * it goes by whole messages.
 */
export interface ThreadFindView {
  /** The first message below the screen; undefined at the thread's end. */
  readonly endId: string | undefined;
  readonly isBelow: (entryId: string) => boolean;
  /** All of it shows, or enough to fill half the screen. */
  readonly isSeen: (entryId: string) => boolean;
  /** Any of it shows. */
  readonly isTouched: (entryId: string) => boolean;
}

export const THREAD_END_VIEW: ThreadFindView = {
  endId: undefined,
  isBelow: () => false,
  isSeen: () => false,
  isTouched: () => false,
};

/** What the search bar covers below the header, with some room to spare. */
export const THREAD_FIND_CLEARANCE = 96;

/** What covers the list's edges. */
export interface ThreadFindCover {
  readonly top: number;
  readonly bottom: number;
}

/**
 * The row each entry stands in. A message folded away stands at its fold, and one in history that is
 * not loaded has no row: it is above everything.
 */
function rowsOfEntries(feed: ReadonlyArray<ThreadFeedEntry>, rows: ReadonlyArray<ThreadFeedEntry>) {
  const rowById = new Map(rows.map((row, index) => [row.id, index]));
  const standsAt = new Map<string, number>();
  const shownAt = new Map<string, number>();
  let next = 0;
  for (const entry of feed) {
    const own = rowById.get(entry.id);
    if (own === undefined) {
      if (entry.type !== "message") continue;
      let fold = next;
      while (
        fold < rows.length &&
        rows[fold]!.type !== "run-fold" &&
        rows[fold]!.type !== "message"
      )
        fold += 1;
      standsAt.set(entry.id, fold);
      continue;
    }
    next = own + 1;
    // A plan is found by its item, as is a message to another thread.
    const ids =
      entry.type === "activity-group"
        ? entry.activities.map(({ projectedItem }) => projectedItem.item.id)
        : entry.type === "sent-message"
          ? [entry.itemId]
          : [];
    for (const id of [entry.id, ...ids]) {
      standsAt.set(id, own);
      shownAt.set(id, own);
    }
  }
  return { standsAt, shownAt };
}

export function readThreadFindView(
  list: LegendListRef | null,
  feed: ReadonlyArray<ThreadFeedEntry>,
  cover: ThreadFindCover,
): ThreadFindView {
  const anchor = list?.anchorVisibleContent({ hold: false });
  const state = list?.getState();
  const anchorTop = anchor && state?.positionByKey(anchor.key);
  if (!anchor || !state || anchorTop === undefined) return THREAD_END_VIEW;
  const rows = state.data as ReadonlyArray<ThreadFeedEntry>;
  const edge = anchorTop + anchor.offset;
  const top = edge + cover.top;
  const bottom = Math.max(top, edge + state.scrollLength - cover.bottom);
  const seen = new Set<number>();
  const touched = new Set<number>();
  let endRow = rows.length;
  for (let row = Math.max(0, state.indexByKey(anchor.key) ?? 0); row < rows.length; row += 1) {
    const start = state.positionAtIndex(row);
    const end = start + state.sizeAtIndex(row);
    const shown = Math.min(end, bottom) - Math.max(start, top);
    if (shown > 0) touched.add(row);
    if (shown > 0 && (shown >= end - start - 1 || shown >= (bottom - top) / 2)) seen.add(row);
    else if (end > bottom) {
      endRow = row;
      break;
    }
  }
  const { standsAt, shownAt } = rowsOfEntries(feed, rows);
  const isIn = (among: ReadonlySet<number>) => (entryId: string) => {
    const row = shownAt.get(entryId);
    return row !== undefined && among.has(row);
  };
  return {
    endId: feed.find((entry) => entry.type === "message" && standsAt.get(entry.id)! >= endRow)?.id,
    isBelow: (entryId) => (standsAt.get(entryId) ?? -1) >= endRow,
    isSeen: isIn(seen),
    isTouched: isIn(touched),
  };
}

/** How many matches lie each way. `here` runs from the first on screen to the last. */
export interface ThreadFindCounts {
  readonly above: number;
  readonly here: number;
  readonly below: number;
  readonly total: number;
  /** The place among all matches that an offset in the next request counts from. */
  readonly from: number;
}

/** The entries with matches that the answer names. An older server names only the one asked for. */
function namedEntries({ navigation, match, activeIndex }: OrchestrationV2SearchThreadResult) {
  if (navigation) return navigation;
  return match === null
    ? []
    : [{ entryId: match.entryId, runId: match.runId, startIndex: activeIndex, count: 1 }];
}

/** Counts from the screen. `result` answers for the last match before the view's end. */
export function countThreadFindFromView(
  result: OrchestrationV2SearchThreadResult,
  view: ThreadFindView,
): ThreadFindCounts {
  const total = result.totalMatches;
  const entries = namedEntries(result);
  // With nothing above the view's end the server starts over at the last match, which is below it.
  const passed = entries.reduce(
    (most, entry) =>
      entry.startIndex > result.activeIndex || view.isBelow(entry.entryId)
        ? most
        : Math.max(most, Math.min(entry.startIndex + entry.count, total)),
    0,
  );
  const seen = entries.filter((entry) => entry.startIndex < passed && view.isSeen(entry.entryId));
  const above = Math.min(passed, ...seen.map((entry) => entry.startIndex));
  const end = Math.max(above, ...seen.map((entry) => entry.startIndex + entry.count));
  return seen.length === 0
    ? { above: passed, here: 0, below: total - passed, total, from: passed }
    : { above, here: end - above, below: total - end, total, from: passed };
}

/** Counts from the match the reader is at, which `result` answers for. */
export function countThreadFindFromMatch({
  activeIndex,
  totalMatches: total,
}: OrchestrationV2SearchThreadResult): ThreadFindCounts {
  return total === 0
    ? { above: 0, here: 0, below: 0, total, from: 0 }
    : { above: activeIndex, here: 0, below: total - 1 - activeIndex, total, from: activeIndex };
}

/**
 * The match that `presses` one way lead to, or null when none lies that way. From the screen the
 * first press goes to the nearest match on it, from a match to the next one.
 */
export function threadFindStepIndex(
  { above, here, below, total }: ThreadFindCounts,
  atMatch: boolean,
  direction: 1 | -1,
  presses: number,
): number | null {
  if (direction === 1)
    return here + below === 0 ? null : Math.min(total - 1, above + presses - (atMatch ? 0 : 1));
  return above + here === 0 ? null : Math.max(0, above + here - presses);
}

/** The match at `index`, when the answer names its entry. */
export function threadFindMatchAt(
  result: OrchestrationV2SearchThreadResult,
  index: number,
): ThreadFindMatch | null {
  if (index === result.activeIndex) return result.match;
  const entry = result.navigation?.find(
    ({ startIndex, count }) => index >= startIndex && index < startIndex + count,
  );
  return entry
    ? { entryId: entry.entryId, runId: entry.runId, occurrence: index - entry.startIndex }
    : null;
}
