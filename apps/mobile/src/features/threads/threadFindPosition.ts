import type { LegendListRef } from "@legendapp/list/react-native";
import type { ThreadFindMatch } from "@weave/client-runtime/state/thread-find";
import type { OrchestrationV2SearchThreadResult } from "@weave/contracts";

import type { ThreadFeedEntry } from "../../lib/threadActivity";

export type ThreadFindSpot = Pick<ThreadFindMatch, "entryId" | "occurrence">;

/** What the reader has in front of them, by where each match about stands. */
export interface ThreadFindView {
  /** The first place below the screen; undefined at the thread's end. */
  readonly end: ThreadFindSpot | undefined;
  /** In doubt a match is here, so that one the reader can see never counts as above or below. */
  readonly sideOf: (match: ThreadFindSpot) => "above" | "here" | "below";
  /** Whether the reader sees it for certain, so that going to it needs no scrolling. */
  readonly shows: (match: ThreadFindSpot) => boolean;
}

export const THREAD_END_VIEW: ThreadFindView = {
  end: undefined,
  sideOf: () => "above",
  shows: () => false,
};

// Heights in the default text size, as the thread draws Markdown. Only their proportions count.
const TEXT = { length: 45, height: 23 };
const HEADING = { length: 36, height: 42 };
// Code keeps to its lines and scrolls sideways.
const CODE_LINE = 23;
// What a list item measures more than its lines do.
const LIST_ITEM = 3;
const CODE_EDGE = 36;
const TABLE_ROW = 38;
const GAP = 8;

const FENCE = /^\s*(`{3,}|~{3,})/;
const TABLE = /^\s*\|.*\|\s*$/;
const LIST = /^\s*([-+*]|\d{1,9}[.)])\s/;
const TABLE_RULE = /^[|\-: \t]+$/;

/**
 * How far down its message each match about stands, from 0 to 1. The phone cannot measure where
 * text stands, so this adds up what each line of the Markdown takes.
 */
export function threadFindShares(text: string, query: string): readonly number[] {
  const word = query.toLowerCase();
  if (word === "") return [];
  const found: number[] = [];
  let top = 0;
  let fence: string | null = null;
  // The address of a link takes no room, and the server does not search it.
  for (const line of text
    .replace(/\]\([^)\n]*\)/g, "]")
    .toLowerCase()
    .split("\n")) {
    const mark: string | undefined = FENCE.exec(line)?.[1];
    if (mark !== undefined && (fence === null || mark.startsWith(fence))) {
      fence = fence === null ? mark : null;
      top += CODE_EDGE;
      continue;
    }
    const wraps =
      fence === null && !TABLE.test(line) ? (/^#{1,6} /.test(line) ? HEADING : TEXT) : null;
    const height =
      fence !== null
        ? CODE_LINE
        : line.trim() === ""
          ? GAP
          : wraps !== null
            ? Math.ceil(line.length / wraps.length) * wraps.height +
              (LIST.test(line) ? LIST_ITEM : 0)
            : TABLE_RULE.test(line)
              ? 0
              : TABLE_ROW;
    for (let at = line.indexOf(word); at !== -1; at = line.indexOf(word, at + word.length))
      found.push(
        top + (wraps === null ? height / 2 : (Math.floor(at / wraps.length) + 0.5) * wraps.height),
      );
    top += height;
  }
  return found.map((place) => Math.min(1, place / top));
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

/** How far off the estimate of a place can be: a few lines, and more in a longer message. */
const doubtIn = (rowSize: number) => Math.min(140, Math.max(48, rowSize * 0.05));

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
  /** Null for a row that was never drawn, and so is not on screen: the list has no height for it. */
  const boundsOf = (row: number) => {
    const start: number | undefined = state.positionAtIndex(row);
    const size: number | undefined = state.sizeAtIndex(row);
    return start === undefined || size === undefined ? null : { start, size, end: start + size };
  };
  // A row cut off at the bottom is the first of those below the screen, for what it has there.
  let endRow = Math.max(0, state.indexByKey(anchor.key) ?? 0);
  while (endRow < rows.length && (boundsOf(endRow)?.end ?? Infinity) <= bottom + 1) endRow += 1;
  const { standsAt, shownAt } = rowsOfEntries(feed, rows);
  const sharesOf = sharesIn(feed, query);
  /** Where a match stands in a row on screen; null for one that is elsewhere. */
  const placeOf = ({ entryId, occurrence }: ThreadFindSpot) => {
    const row = shownAt.get(entryId);
    const bounds = row === undefined ? null : boundsOf(row);
    if (bounds === null || bounds.end <= top || bounds.start >= bottom) return null;
    return {
      whole: bounds.start >= top - 1 && bounds.end <= bottom + 1,
      at: bounds.start + bounds.size * shareAt(sharesOf(entryId), occurrence),
      doubt: doubtIn(bounds.size),
    };
  };
  const sideOf: ThreadFindView["sideOf"] = (match) => {
    const place = placeOf(match);
    if (place === null) return (standsAt.get(match.entryId) ?? -1) >= endRow ? "below" : "above";
    if (place.whole) return "here";
    if (place.at < top - place.doubt) return "above";
    return place.at > bottom + place.doubt ? "below" : "here";
  };
  const shows: ThreadFindView["shows"] = (match) => {
    const place = placeOf(match);
    if (place === null || place.whole) return place !== null;
    const margin = Math.min(place.doubt, (bottom - top) / 4);
    return place.at >= top + margin && place.at <= bottom - margin;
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
    shows,
  };
}

/** How far down its message `match` about stands, from 0 to 1. */
const threadFindShare = (
  feed: ReadonlyArray<ThreadFeedEntry>,
  query: string,
  { entryId, occurrence }: ThreadFindSpot,
) => shareAt(sharesIn(feed, query)(entryId), occurrence);

/**
 * Where the top of a row goes, from the top of the list, for what stands at `share` of it to come to
 * the middle of the `room` below the search bar. A row that starts further down shows from its start,
 * as does one the list never drew, whose size it does not know.
 */
export function threadFindRowOffset(
  rowSize: number | undefined,
  share: number,
  room: number,
): number {
  return THREAD_FIND_CLEARANCE + Math.min(0, room / 2 - (rowSize ?? 0) * share);
}

// The list measures a row it has not drawn before within a frame or two of drawing it.
const MEASURE_FRAMES = 20;

/**
 * Scrolls to where a match stands in its row. `feed` is read now, not when the match was named: a
 * thread that has just opened can get to know the match before it has the message.
 */
export async function landOnThreadFindMatch({
  list,
  index,
  feed,
  query,
  match,
  room,
  cancelled,
}: {
  readonly list: Pick<LegendListRef, "getState" | "scrollToIndex">;
  readonly index: number;
  readonly feed: ReadonlyArray<ThreadFeedEntry>;
  readonly query: string;
  readonly match: ThreadFindSpot;
  /** The height left free below the search bar. */
  readonly room: () => number;
  readonly cancelled: AbortSignal;
}): Promise<void> {
  const share = threadFindShare(feed, query, match);
  const sizeOf = (): number | undefined => list.getState().sizeAtIndex(index);
  const land = async () => {
    const viewOffset = threadFindRowOffset(sizeOf(), share, room());
    await list.scrollToIndex({ index, animated: false, viewPosition: 0, viewOffset });
    return viewOffset;
  };
  const landedAt = await land();
  for (let frame = 0; sizeOf() === undefined && frame < MEASURE_FRAMES; frame += 1)
    await new Promise((resolve) => requestAnimationFrame(resolve));
  if (cancelled.aborted) return;
  if (Math.abs(threadFindRowOffset(sizeOf(), share, room()) - landedAt) > 1) await land();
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

/** `result` as if it had been asked for `match`, or null when it does not name that entry. */
export function threadFindAnswerAt(
  result: OrchestrationV2SearchThreadResult,
  match: ThreadFindMatch,
): OrchestrationV2SearchThreadResult | null {
  const entry = result.navigation?.find(({ entryId }) => entryId === match.entryId);
  return entry && match.occurrence < entry.count
    ? { ...result, activeIndex: entry.startIndex + match.occurrence, match }
    : null;
}

/**
 * What the server's answer before the counts says about one way: the nearest match, null when none
 * lies there, undefined while that is not certain. From the screen, `view` tells what the reader sees.
 */
export function nearestThreadFindMatch(
  { above, below }: NonNullable<OrchestrationV2SearchThreadResult["nearest"]>,
  view: ThreadFindView | null,
  direction: 1 | -1,
): ThreadFindMatch | null | undefined {
  const found = direction === 1 ? below : above;
  if (view === null) return found;
  // Nothing that way is an end only when a match lies the other way. A word without any is not found.
  if (above === undefined || (found === null && !(direction === 1 ? above : below)))
    return undefined;
  const side = above === null ? "above" : view.sideOf(above);
  // Of the matches on screen this names the last. The first of them, for a step down, takes the counts.
  return side === "above" || (side === "here" && direction === -1) ? found : undefined;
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
