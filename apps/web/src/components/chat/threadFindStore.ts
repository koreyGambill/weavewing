import type { ScopedThreadRef } from "@weave/contracts";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import type {
  PendingThreadFind,
  ThreadFindMatch,
  ThreadFindStart,
} from "@weave/client-runtime/state/thread-find";
import { create } from "zustand";

interface MatchPlace {
  readonly kind: "match";
  readonly match: ThreadFindMatch;
}

/**
 * Where find counts from. `view` is what is on screen. `match` is the one the reader went to.
 * `seek` waits for the server to name that match.
 */
export type ThreadFindPlace =
  | {
      readonly kind: "view";
      /** The first place below what is on screen; undefined at the thread's end. */
      readonly end: ThreadFindStart | undefined;
      /** Where the server searches back from: the first message at or after `end`. */
      readonly start: ThreadFindStart | undefined;
      /** A match nearer to `end`, asked from once the last answer lay below the view. */
      readonly nearer?: ThreadFindStart;
      /** The first and last match on screen. Those folded away between them count as here too. */
      readonly seen: { readonly first: MatchPlace; readonly last: MatchPlace } | null;
    }
  | MatchPlace
  | {
      readonly kind: "seek";
      readonly start?: ThreadFindStart;
      /** `last` is the last match of the whole thread. */
      readonly index?: number | "last";
    };

/** Down or up by one match. */
export type ThreadFindStep = 1 | -1;

/** Find is open in at most one thread: the one the chat view shows. */
export interface ThreadFindState {
  readonly threadKey: string | null;
  readonly query: string;
  readonly place: ThreadFindPlace;
  /** Steps taken before their counts were there, in their order. */
  readonly queuedSteps: readonly ThreadFindStep[];
  /** The reader has gone to a match, so find may open folds and scroll. Typing alone never does. */
  readonly moved: boolean;
  /** The end the reader stepped against, with how often; any move or other text clears it. */
  readonly end: { readonly side: "first" | "last"; readonly pushes: number } | null;
  readonly focusRequestId: number;
  /** Whether taking the keyboard selects the query, so that typing replaces it. */
  readonly focusSelects: boolean;
  /** Changes with every match the reader goes to. */
  readonly navigationId: number;
  /** The navigation whose match is on screen. */
  readonly shownNavigationId: number | null;
  /** The navigation whose match could not be loaded. */
  readonly unopenedNavigationId: number | null;
}

const THREAD_END: ThreadFindPlace = { kind: "view", end: undefined, start: undefined, seen: null };

export const CLOSED_THREAD_FIND: ThreadFindState = {
  threadKey: null,
  query: "",
  place: THREAD_END,
  queuedSteps: [],
  moved: false,
  end: null,
  focusRequestId: 0,
  focusSelects: true,
  navigationId: 0,
  shownNavigationId: null,
  unopenedNavigationId: null,
};

export const useThreadFindStore = create<ThreadFindState>(() => CLOSED_THREAD_FIND);

/** What find needs from the timeline that shows a thread. */
export interface ThreadFindTimeline {
  readonly threadKey: string;
  readonly readView: (query: string) => {
    /** The matches on screen, from the top down. */
    readonly visible: readonly Pick<ThreadFindMatch, "entryId" | "occurrence">[];
    /** The first place below what is on screen; undefined at the thread's end. */
    readonly end: ThreadFindStart | undefined;
    /** The first message at or after `end`, which the server knows even without a match in it. */
    readonly start: ThreadFindStart | undefined;
  };
  /**
   * Whether `match` stands at or after `place`. A match in folded work stands at its fold, and one
   * in history not loaded yet before everything.
   */
  readonly isAtOrAfter: (
    match: ThreadFindStart & Pick<ThreadFindMatch, "runId">,
    place: ThreadFindStart,
  ) => boolean;
  /** Opening find is manual navigation: it releases live follow. */
  readonly navigate: () => void;
}

/** The timelines on screen: a side chat can stand beside its main chat. */
const attachedTimelines = new Map<string, ThreadFindTimeline>();

export function threadFindTimelineFor(threadKey: string | null): ThreadFindTimeline | null {
  return threadKey === null ? null : (attachedTimelines.get(threadKey) ?? null);
}

/** Attaches the timeline showing a thread; returns the detach. */
export function attachThreadFindTimeline(timeline: ThreadFindTimeline): () => void {
  attachedTimelines.set(timeline.threadKey, timeline);
  return () => {
    if (attachedTimelines.get(timeline.threadKey) === timeline)
      attachedTimelines.delete(timeline.threadKey);
  };
}

function viewPlace(threadKey: string, query: string): ThreadFindPlace {
  const timeline = threadFindTimelineFor(threadKey);
  if (!timeline || !query.trim()) return THREAD_END;
  const { visible, end, start } = timeline.readView(query.trim());
  const [first] = visible;
  const last = visible.at(-1);
  const at = (seen: (typeof visible)[number]): MatchPlace => ({
    kind: "match",
    // What is on screen needs no run to be found by.
    match: { ...seen, runId: null },
  });
  return {
    kind: "view",
    end,
    start,
    seen: first && last ? { first: at(first), last: at(last) } : null,
  };
}

/**
 * Navigates the timeline showing the thread when find newly opens there. A
 * timeline that starts showing the thread later (a search result opened find
 * before the route switched or the thread painted) releases follow itself as
 * it opens on the thread.
 */
function announceOpening(previous: ThreadFindState, threadKey: string): void {
  if (previous.threadKey !== threadKey) threadFindTimelineFor(threadKey)?.navigate();
}

/** Opens find, or focuses its field again when already open. The thread stays where it is. */
export function openThreadFind(threadKey: string): void {
  const previous = useThreadFindStore.getState();
  announceOpening(previous, threadKey);
  useThreadFindStore.setState({
    ...(previous.threadKey === threadKey ? previous : CLOSED_THREAD_FIND),
    threadKey,
    focusRequestId: previous.focusRequestId + 1,
    focusSelects: true,
  });
}

/**
 * Opens find on `query` in the thread, such as at the message a search result
 * came from. The thread's view shows it once it is on screen.
 */
export function openThreadFindOnQuery(threadKey: string, find: PendingThreadFind): void {
  const previous = useThreadFindStore.getState();
  announceOpening(previous, threadKey);
  useThreadFindStore.setState({
    ...CLOSED_THREAD_FIND,
    threadKey,
    query: find.query,
    place: find.start ? { kind: "seek", start: find.start } : viewPlace(threadKey, find.query),
    moved: find.start !== undefined,
    focusRequestId: previous.focusRequestId + 1,
    focusSelects: false,
    navigationId: previous.navigationId + 1,
  });
}

export function setThreadFindQuery(threadKey: string, query: string): void {
  useThreadFindStore.setState({
    query,
    place: viewPlace(threadKey, query),
    queuedSteps: [],
    end: null,
  });
}

/**
 * Counts from what is on screen once the reader has scrolled away from the match they were at.
 * A match still on its way there stays the one to go to.
 */
export function followThreadFindView(threadKey: string): void {
  const find = useThreadFindStore.getState();
  const timeline = threadFindTimelineFor(threadKey);
  if (find.threadKey !== threadKey || !find.query.trim() || !timeline) return;
  if (find.place.kind === "seek") return;
  if (
    find.place.kind === "match" &&
    (find.shownNavigationId !== find.navigationId ||
      isOnScreen(timeline, find.query.trim(), find.place.match))
  )
    return;
  const place = viewPlace(threadKey, find.query);
  if (sameView(place, find.place)) return;
  useThreadFindStore.setState({ place, end: null });
}

/** Goes to no match any more: the reader stopped on the way, and stays where they are. */
export function leaveThreadFindMatch(threadKey: string): void {
  const { threadKey: openIn, query } = useThreadFindStore.getState();
  if (openIn !== threadKey) return;
  useThreadFindStore.setState({ place: viewPlace(threadKey, query), queuedSteps: [], end: null });
}

function isOnScreen(
  timeline: ThreadFindTimeline,
  query: string,
  match: Pick<ThreadFindMatch, "entryId" | "occurrence">,
) {
  return timeline
    .readView(query)
    .visible.some((seen) => seen.entryId === match.entryId && seen.occurrence === match.occurrence);
}

function sameView(a: ThreadFindPlace, b: ThreadFindPlace) {
  return (
    a.kind === "view" &&
    b.kind === "view" &&
    sameSpot(a.end, b.end) &&
    sameSpot(a.start, b.start) &&
    sameSpot(a.seen?.first.match, b.seen?.first.match) &&
    sameSpot(a.seen?.last.match, b.seen?.last.match)
  );
}

function sameSpot(a: ThreadFindStart | undefined, b: ThreadFindStart | undefined) {
  return a?.entryId === b?.entryId && a?.occurrence === b?.occurrence;
}

export function closeThreadFind(): void {
  useThreadFindStore.setState(CLOSED_THREAD_FIND);
}

/**
 * Find belongs to the thread it was opened in: a route showing anything else
 * closes it. Settings and Usage draw over the thread, so they keep it.
 */
export function retainThreadFindForRoute(route: {
  readonly modalPage: boolean;
  readonly threadRef: ScopedThreadRef | null;
}): void {
  if (route.modalPage) return;
  const { threadKey } = useThreadFindStore.getState();
  const shownKey = route.threadRef ? scopedThreadKey(route.threadRef) : null;
  if (threadKey !== null && threadKey !== shownKey) closeThreadFind();
}

/** Whether find is open in `thread`, as long as find is available there. */
export function useThreadFindOpen(thread: ScopedThreadRef | null, enabled: boolean): boolean {
  const openThreadKey = useThreadFindStore((state) => state.threadKey);
  return enabled && thread !== null && openThreadKey === scopedThreadKey(thread);
}
