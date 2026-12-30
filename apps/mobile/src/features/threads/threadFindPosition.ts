import type { LegendListRef } from "@legendapp/list/react-native";
import type { ThreadFindMatch } from "@weave/client-runtime/state/thread-find";
import type { OrchestrationV2SearchThreadResult } from "@weave/contracts";

import type { ThreadFeedEntry } from "../../lib/threadActivity";

type ThreadFindSpot = Pick<ThreadFindMatch, "entryId" | "occurrence">;

/** What the reader has in front of them, by where each match about stands. */
export interface ThreadFindView {
  /** The first place below the screen; undefined at the thread's end. */
  readonly end: ThreadFindSpot | undefined;
  readonly sideOf: (match: ThreadFindSpot) => "above" | "here" | "below";
}

export const THREAD_END_VIEW: ThreadFindView = { end: undefined, sideOf: () => "above" };

// About what fits in a line of a phone. Only the share of the whole counts, not the lines.
const LINE_LENGTH = 45;
const BLANK_LINE = 0.6;
const HALF_LINE = 12;

/**
 * How far down its message each match about stands, from 0 to 1. The phone cannot measure where
 * text stands, so this goes by the lines the text would wrap to.
 */
export function threadFindShares(text: string, query: string): readonly number[] {
  // The address of a link takes no room, and the server does not search it.
  const shown = text.replace(/\]\([^)\n]*\)/g, "]").toLowerCase();
  const word = query.toLowerCase();
  if (word === "") return [];
  const found: number[] = [];
  let lines = 0;
  for (const line of shown.split("\n")) {
    for (let at = line.indexOf(word); at !== -1; at = line.indexOf(word, at + word.length))
      found.push(lines + Math.floor(at / LINE_LENGTH) + 0.5);
    lines += line.trim() === "" ? BLANK_LINE : Math.ceil(line.length / LINE_LENGTH);
  }
  return found.map((line) => Math.min(1, line / lines));
}

function sharesIn(feed: ReadonlyArray<ThreadFeedEntry>, query: string) {
  const known = new Map<string, readonly number[]>();
  return (entryId: string) => {
    let shares = known.get(entryId);
    if (shares === undefined) {
      const entry = feed.find(({ id }) => id === entryId);
      shares = entry?.type === "message" ? threadFindShares(entry.message.text, query) : [];
      known.set(entryId, shares);
    }
    return shares;
  };
}

/** The server can count a match the plain text does not show; it stands with the last known one. */
const shareAt = (shares: readonly number[], occurrence: number) =>
  shares[Math.min(occurrence, shares.length - 1)] ?? 0;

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
  query: string,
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
  // A row cut off at the bottom is the first of those below the screen, for what it has there.
  let endRow = Math.max(0, state.indexByKey(anchor.key) ?? 0);
  while (
    endRow < rows.length &&
    state.positionAtIndex(endRow) + state.sizeAtIndex(endRow) <= bottom + 1
  )
    endRow += 1;
  const { standsAt, shownAt } = rowsOfEntries(feed, rows);
  const sharesOf = sharesIn(feed, query);
  const sideOf: ThreadFindView["sideOf"] = ({ entryId, occurrence }) => {
    const row = shownAt.get(entryId);
    if (row === undefined) return (standsAt.get(entryId) ?? -1) >= endRow ? "below" : "above";
    const start = state.positionAtIndex(row);
    const size = state.sizeAtIndex(row);
    if (start >= top - 1 && start + size <= bottom + 1) return "here";
    const at = start + size * shareAt(sharesOf(entryId), occurrence);
    return at < top ? "above" : at + HALF_LINE > bottom ? "below" : "here";
  };
  const endEntry = feed.find(
    (entry) => entry.type === "message" && standsAt.get(entry.id)! >= endRow,
  );
  return {
    end: endEntry && {
      entryId: endEntry.id,
      occurrence: sharesOf(endEntry.id).filter(
        (_, occurrence) => sideOf({ entryId: endEntry.id, occurrence }) !== "below",
      ).length,
    },
    sideOf,
  };
}

/** How far down its message `match` about stands, from 0 to 1. */
export const threadFindShare = (
  feed: ReadonlyArray<ThreadFeedEntry>,
  query: string,
  { entryId, occurrence }: ThreadFindSpot,
) => shareAt(sharesIn(feed, query)(entryId), occurrence);

/** Room above a match in a long message, so that it is read with what leads to it. */
const MATCH_CONTEXT = 120;

/** Where the top of a row goes, from the top of the list, to show what stands at `share` of it. */
export function threadFindRowOffset(rowSize: number, share: number): number {
  const within = rowSize * share;
  return THREAD_FIND_CLEARANCE + Math.min(MATCH_CONTEXT, within) - within;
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
    : [
        {
          entryId: match.entryId,
          runId: match.runId,
          startIndex: activeIndex - match.occurrence,
          count: match.occurrence + 1,
        },
      ];
}

/** Counts from the screen. `result` answers for the last match before the view's end. */
export function countThreadFindFromView(
  result: OrchestrationV2SearchThreadResult,
  view: ThreadFindView,
): ThreadFindCounts {
  const total = result.totalMatches;
  // Everything the server does not name before the first entry is above the screen, unless it had
  // nothing to name there and started over at the last match, which is below.
  let passed = 0;
  let first: number | null = null;
  let last = 0;
  for (const { entryId, startIndex, count } of namedEntries(result))
    for (let occurrence = 0; occurrence < count; occurrence += 1) {
      const index = startIndex + occurrence;
      const side = view.sideOf({ entryId, occurrence });
      if (side === "below") break;
      passed = Math.max(passed, index + 1);
      if (side === "above") continue;
      first ??= index;
      last = index + 1;
    }
  const from = result.activeIndex < passed ? result.activeIndex + 1 : passed;
  return first === null
    ? { above: passed, here: 0, below: total - passed, total, from }
    : { above: first, here: last - first, below: total - last, total, from };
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
