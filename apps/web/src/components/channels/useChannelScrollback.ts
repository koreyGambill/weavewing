import type { ChannelPost, ChannelPostsPage } from "@weave/contracts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { getDocumentActivity } from "../../lib/documentActivity";
import { observeResize } from "../../lib/observeResize";
import { channelPosts } from "../../state/channels";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import {
  addPage,
  EMPTY_SCROLLBACK,
  keepHead,
  mergeChannelPosts,
  oldestTime,
  pageCursor,
  recentPosts,
  reconcile,
  scrollbackPosts,
  startCursor,
  startPosts,
  unbrokenPages,
  type PagePlace,
  type Revision,
  type Scrollback,
} from "./channelScrollback";

type Query = Parameters<typeof channelPosts>[0];
const SOURCES_PER_LOAD = 5;
/** How close to the top the reader gets before older posts come. */
const OLDER_AT = 200;
/** The most a server sends at once. */
const LARGEST_PAGE = 100;
/**
 * What opening loads at most beside the newest page of each channel, in all of them together. The
 * rest comes as the reader gets to it.
 */
const OPENING_POSTS = 500;
/** What a channel gets at least, however many share that. */
const SMALLEST_START = 10;
/** How many of the posts before the first new one come with it. */
const START_BEFORE = 20;
/** Leaves the end of the message before the first new one in view. */
const NEW_LINE_TOP = 48;

function postRows(viewport: HTMLElement): HTMLElement[] {
  return [...viewport.querySelectorAll<HTMLElement>("[data-channel-post-key]")];
}

/** Rows stack in document order, so bisection finds the first one ending below `top`. */
function firstRowEndingBelow(rows: readonly HTMLElement[], top: number): number {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (rows[middle]!.getBoundingClientRect().bottom > top) high = middle;
    else low = middle + 1;
  }
  return low;
}

function firstVisiblePost(viewport: HTMLElement) {
  const rows = postRows(viewport);
  return rows[firstRowEndingBelow(rows, viewport.getBoundingClientRect().top)];
}

function positionInViewport(row: HTMLElement, viewport: HTMLElement): number {
  return row.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
}

/** The rows that show at least in part. */
export function visiblePostKeys(viewport: HTMLElement): Set<string> {
  const { top, bottom } = viewport.getBoundingClientRect();
  const rows = postRows(viewport);
  const visible = new Set<string>();
  for (let index = firstRowEndingBelow(rows, top); index < rows.length; index++) {
    const row = rows[index]!;
    if (row.getBoundingClientRect().top >= bottom) break;
    visible.add(row.dataset.channelPostKey!);
  }
  return visible;
}

export type ScrollbackSource = {
  key: string;
  target: Query;
  latest: ChannelPostsPage | null;
  revision: Revision;
  /** The last read post. The conversation opens after it. */
  reachTo: number;
  /** False for a list that opens at its end, however much of it is new. */
  opensThere: boolean;
  /** Whether reading depends on more than the order of posts, as with snoozed alerts. */
  alerts: boolean;
};

type ReadPages = () => { key: string; page: ChannelPostsPage }[];

/** Keeps each source's history beside its live head and anchors the merged viewport. */
export function useChannelScrollback({
  sources,
  onRead,
  active,
  filter,
  drawn,
  moreBelow,
  drawOlder,
}: {
  sources: readonly ScrollbackSource[];
  /** Called when loaded posts or the place in them change, which may let reading move on. */
  onRead: (getReadPages: ReadPages) => void;
  active: boolean;
  /** Names the search or filter that narrows the posts, or null for the plain conversation. */
  filter: string | null;
  /** Names the rows that are drawn, so the viewport holds still when that changes. */
  drawn: string;
  /** Whether loaded posts below the drawn ones wait, so the bottom is not the end. */
  moreBelow: boolean;
  /** Draws loaded older rows and says whether there were any. Makes room for those being fetched. */
  drawOlder: (fetches: boolean) => boolean;
}) {
  const searching = filter !== null;
  const readPage = useAtomQueryRunner(channelPosts, { reportFailure: false });
  const [windows, setWindows] = useState<ReadonlyMap<string, Scrollback>>(() => new Map());
  const [pinned, setPinnedState] = useState(true);
  // The effects of one commit already need what the one before them decided.
  const pinnedNow = useRef(true);
  const setPinned = (next: boolean) => {
    pinnedNow.current = next;
    setPinnedState(next);
  };
  const [olderRequests, setOlderRequests] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  // The way back to where reading stopped: false while a page comes, true once one failed.
  const [reaching, setReaching] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const [newerRequests, setNewerRequests] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const openingPosts = useRef(OPENING_POSTS);
  const pending = useRef(new Map<string, symbol>());
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  // `start` holds the place the conversation opened at until the reader scrolls.
  const anchor = useRef<{ key: string; top: number; start?: true } | null>(null);
  const lastSize = useRef({ top: 0, height: 0, room: 0, atEnd: false });
  const newestKey = useRef<string | undefined>(undefined);
  const [atEnd, setAtEnd] = useState(true);
  // The reader pressed something in the list, so the next change of size is their own.
  const pressed = useRef(false);

  if (sources.some(({ key, latest }) => latest && latest !== windows.get(key)?.received)) {
    const updated = new Map(windows);
    for (const { key, latest, revision } of sources) {
      const current = windows.get(key) ?? EMPTY_SCROLLBACK;
      if (latest && latest !== current.received)
        updated.set(key, reconcile(current, latest, pinned, revision));
    }
    setWindows(updated);
  }

  const windowOf = (key: string) => windows.get(key) ?? EMPTY_SCROLLBACK;
  const posts = mergeChannelPosts(
    sources.map(({ key }) => ({ key, posts: scrollbackPosts(windowOf(key)) })),
  );
  // Between these two times, some messages are not loaded.
  const holes = sources.flatMap(({ key }) => {
    const window = windowOf(key);
    const start = startPosts(window)[0];
    return start
      ? [{ key, from: Date.parse(start.createdAt), to: oldestTime(recentPosts(window)) }]
      : [];
  });
  const hole =
    holes.length === 0
      ? null
      : {
          from: Math.min(...holes.map(({ from }) => from)),
          to: Math.max(...holes.map(({ to }) => to)),
        };
  const newest = posts[0];
  const revisions = JSON.stringify(
    sources.map(({ key, revision }) => [key, revision, windows.get(key)?.headRevision]),
  );
  const windowBoundary = newest
    ? `${posts.at(-1)?.key}:${newest.key}:${posts.length}:${drawn}:${filter}:${revisions}`
    : null;
  const gap = sources.some(({ key }) => windows.get(key)?.gap);
  // At the start, older posts are those before it. At the end, they are those before the newest.
  const olderCursor = (key: string) => {
    const window = windowOf(key);
    return moreBelow && window.start ? startCursor(window) : pageCursor(window);
  };
  const hasOlder = sources.some(({ key }) => olderCursor(key) != null);
  const isLoading = [...olderRequests.values()].includes(false);
  const loadFailed = [...olderRequests.values()].includes(true);
  /** Whether the first new post is loaded, together with what lies right before it. */
  const reaches = ({ key, reachTo }: ScrollbackSource) => {
    const window = windowOf(key);
    if (!window.head) return false;
    const cursor = pageCursor(window);
    return cursor == null || cursor <= reachTo || (startPosts(window)[0]?.id ?? 0) > reachTo;
  };
  const reached = sources.every(
    (source) =>
      source.latest === null ||
      !source.opensThere ||
      reaching.get(source.key) === true ||
      reaches(source),
  );
  const reachedKeys = new Set(sources.filter(reaches).map(({ key }) => key));
  /** Whether nothing new is missing, so that what is loaded can be counted. */
  const isComplete = sources.every(
    (source) => source.latest !== null && !windowOf(source.key).start && reaches(source),
  );
  // The oldest loaded post of each source that has older ones, where other sources go on above it.
  const missing = new Map(
    sources.flatMap(({ key }) => {
      const window = windowOf(key);
      const side = moreBelow && window.start ? startPosts(window) : recentPosts(window);
      const oldest = olderCursor(key) == null ? undefined : side.at(-1);
      const row = oldest && `${key}:${oldest.id}`;
      return row && row !== posts.at(-1)?.key ? [[row, key] as const] : [];
    }),
  );

  const resetHistory = () => {
    pending.current.clear();
    anchor.current = null;
    setOlderRequests(new Map());
    setNewerRequests(new Map());
    // Nothing goes back to where reading stopped any more. The reader is at the end.
    setReaching(new Map());
    openingPosts.current = 0;
    setPinned(true);
    setWindows(
      new Map(
        sources.map(({ key, latest, revision }) => [
          key,
          latest
            ? { ...EMPTY_SCROLLBACK, received: latest, head: latest, headRevision: revision }
            : EMPTY_SCROLLBACK,
        ]),
      ),
    );
  };

  const queryKey = JSON.stringify(sources.map(({ key, target }) => [key, target]));
  const startOver = useStableCallback(resetHistory);
  const firstQuery = useRef(queryKey);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- A new selection or filter starts its own paging and anchors before paint.
  useLayoutEffect(() => {
    if (firstQuery.current === queryKey) return;
    const before = new Map(JSON.parse(firstQuery.current) as [string, unknown][]);
    firstQuery.current = queryKey;
    // A channel that comes or goes leaves the reader where they are.
    const asksAnew = (JSON.parse(queryKey) as [string, unknown][]).some(
      ([key, target]) =>
        before.has(key) && JSON.stringify(before.get(key)) !== JSON.stringify(target),
    );
    if (asksAnew) {
      startOver();
      openingPosts.current = OPENING_POSTS;
    }
  }, [queryKey, startOver]);

  const shownFilter = useRef(filter);
  const leftAt = useRef<{ key: string; top: number } | null>(null);
  const changePinned = useStableCallback(setPinned);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- Another search or filter shows its newest match first, before paint.
  useLayoutEffect(() => {
    const before = shownFilter.current;
    if (before === filter) return;
    shownFilter.current = filter;
    if (before === null) leftAt.current = pinnedNow.current ? null : anchor.current;
    // Clearing the search leads back to where the reader was.
    anchor.current = filter === null ? leftAt.current : null;
    changePinned(anchor.current === null);
  }, [filter, changePinned]);

  const rememberAnchor = useStableCallback((node: HTMLElement) => {
    const row = firstVisiblePost(node);
    anchor.current = row?.dataset.channelPostKey
      ? { key: row.dataset.channelPostKey, top: positionInViewport(row, node) }
      : null;
  });

  function updateRequest(
    setRequests: typeof setOlderRequests,
    key: string,
    failed: boolean | null,
  ) {
    setRequests((current) => {
      const next = new Map(current);
      if (failed === null) next.delete(key);
      else next.set(key, failed);
      return next;
    });
  }

  const fetchPage = async (
    { key, target, revision }: ScrollbackSource,
    place: PagePlace,
    before: number,
    pageSize?: number,
    setRequests: typeof setOlderRequests | null = null,
  ) => {
    const requestKey = `${key}:${place}:${before}`;
    const limit = pageSize ?? target.input.limit;
    if (pending.current.has(requestKey)) return;
    const token = Symbol();
    pending.current.set(requestKey, token);
    if (setRequests) updateRequest(setRequests, key, false);
    const answer = await readPage({
      ...target,
      input: { ...target.input, before, ...(limit ? { limit } : {}) },
    });
    if (pending.current.get(requestKey) !== token) return;
    pending.current.delete(requestKey);
    if (setRequests) updateRequest(setRequests, key, answer._tag === "Success" ? null : true);
    if (answer._tag !== "Success") return;
    const page = { before, page: answer.value, revision };
    setWindows((current) => {
      const window = current.get(key);
      return window ? new Map(current).set(key, addPage(window, place, page)) : current;
    });
  };

  const refreshVisibleHistory = useStableCallback((node: HTMLElement) => {
    if (gap) return;
    let visible: Set<string> | undefined;
    for (const source of sources) {
      const { key, revision } = source;
      const window = windows.get(key);
      if (!window) continue;
      const stale = [...window.history, ...(window.start?.pages ?? [])].filter(
        (page) => page.revision !== revision && !pending.current.has(`${key}:again:${page.before}`),
      );
      if (stale.length === 0) continue;
      if (visible === undefined) visible = visiblePostKeys(node);
      for (const post of window.head?.posts ?? []) visible.delete(`${key}:${post.id}`);
      for (const page of stale) {
        const shown = ({ id, replies = [] }: ChannelPost) =>
          visible!.has(`${key}:${id}`) ||
          replies.some((reply) => visible!.has(`${key}:${id}:${reply.id}`));
        const unread = source.alerts && page.page.posts.some(({ id }) => id > source.reachTo);
        if (unread || page.page.posts.some(shown)) {
          // A shorter copy would leave a hole before the next page.
          const limit = Math.max(source.target.input.limit ?? 0, page.page.posts.length);
          void fetchPage(source, "again", page.before, limit);
        }
      }
    }
  });

  const fetchOlder = (source: ScrollbackSource) => {
    const { key } = source;
    const cursor = olderCursor(key);
    if (cursor == null) return;
    const atStart = moreBelow && windowOf(key).start !== null;
    if (!atStart) setWindows((current) => new Map(current).set(key, keepHead(current.get(key)!)));
    void fetchPage(source, atStart ? "older-start" : "older", cursor, undefined, setOlderRequests);
  };

  const fetchNewer = (source: ScrollbackSource, setRequests: typeof setOlderRequests) => {
    const { start } = windowOf(source.key);
    if (!start) return;
    void fetchPage(source, "newer", start.to + LARGEST_PAGE + 1, LARGEST_PAGE, setRequests);
  };

  /** Loads the posts after the start, where the reader has come to the last of them. */
  const loadNewer = () => {
    const first = holes.toSorted((a, b) => a.from - b.from).slice(0, SOURCES_PER_LOAD);
    for (const { key } of first)
      if (newerRequests.get(key) !== false)
        fetchNewer(
          sources.find((source) => source.key === key)!,
          setNewerRequests,
        );
  };

  // Every channel gets its share, so that opening never takes longer than that.
  const reachBack = useStableCallback(() => {
    const far = sources.filter(
      (source) =>
        source.latest &&
        windowOf(source.key).head &&
        !windowOf(source.key).gap &&
        !reaches(source) &&
        !reaching.has(source.key),
    );
    if (far.length === 0 || openingPosts.current <= 0) return;
    const share = Math.floor(openingPosts.current / far.length);
    for (const source of far) {
      const { key, reachTo, opensThere } = source;
      const window = windowOf(key);
      const between = pageCursor(window)! - reachTo + START_BEFORE;
      const size = Math.max(SMALLEST_START, Math.min(share, LARGEST_PAGE, between));
      openingPosts.current -= size;
      if (window.start) fetchNewer(source, setReaching);
      else if (!opensThere || between <= size) {
        setWindows((current) => new Map(current).set(key, keepHead(current.get(key)!)));
        void fetchPage(source, "older", pageCursor(window)!, size, setReaching);
      } else {
        const after = size - Math.min(START_BEFORE, size >> 1);
        void fetchPage(source, "start", reachTo + after + 1, size, setReaching);
      }
    }
  });
  const reachKey = JSON.stringify(sources.map(({ key, reachTo }) => [key, reachTo]));
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- fetches from the environment the posts around where reading stopped
  useEffect(reachBack, [reachBack, reachKey, windows, reaching]);

  /** Loads what is missing of one source, above the post it is missing at. */
  const loadMissing = (row: string) => {
    const node = viewport.current;
    const source = sources.find(({ key }) => key === missing.get(row));
    if (!node || !source || olderRequests.get(source.key) === false) return;
    const element = node.querySelector<HTMLElement>(`[data-channel-post-key="${CSS.escape(row)}"]`);
    if (element) anchor.current = { key: row, top: positionInViewport(element, node) };
    setPinned(false);
    drawOlder(true);
    fetchOlder(source);
  };

  const loadOlder = () => {
    const node = viewport.current;
    if (!node) return;
    // What is on its way back to where reading stopped goes through here already.
    const comes = isLoading || [...reaching.values()].includes(false);
    const fetches = !searching && hasOlder && !comes;
    rememberAnchor(node);
    const drew = drawOlder(fetches);
    if (!drew && !fetches) return;
    setPinned(false);
    if (drew) return;
    // The sources that reach back least hold the others' older posts back.
    const oldestOf = ({ key }: ScrollbackSource) => {
      const window = windowOf(key);
      return oldestTime(moreBelow && window.start ? startPosts(window) : recentPosts(window));
    };
    const shortest = sources
      .filter(({ key }) => olderCursor(key) != null)
      .toSorted((a, b) => oldestOf(b) - oldestOf(a))
      .slice(0, SOURCES_PER_LOAD);
    for (const source of shortest) {
      if (!loadFailed || olderRequests.get(source.key)) fetchOlder(source);
    }
  };

  const getReadPages: ReadPages = () =>
    sources.flatMap(({ key, latest, revision, alerts }) => {
      const window = windowOf(key);
      if (!latest || window.gap) return [];
      // An alert may have been snoozed since. Other posts only ever go.
      return unbrokenPages(window, (at) => !alerts || at === revision).map((page) => ({
        key,
        page,
      }));
    });

  const reportRead = useStableCallback(() => onRead(getReadPages));

  const restoreAnchor = useStableCallback((node: HTMLElement) => {
    if (!anchor.current || isLoading) return;
    const row = node.querySelector<HTMLElement>(
      `[data-channel-post-key="${CSS.escape(anchor.current.key)}"]`,
    );
    if (row) node.scrollTop += positionInViewport(row, node) - anchor.current.top;
    if (!row || !anchor.current.start) rememberAnchor(node);
  });

  const isAtBottom = (node: HTMLElement) =>
    !moreBelow && node.scrollHeight - node.clientHeight - node.scrollTop <= 32;
  const noteSize = useStableCallback((node: HTMLElement) => {
    lastSize.current = {
      top: node.scrollTop,
      height: node.scrollHeight,
      room: node.clientHeight,
      atEnd: isAtBottom(node) && !gap,
    };
    setAtEnd(lastSize.current.atEnd);
  });

  const onResize = useStableCallback((node: HTMLElement) => {
    const own = pressed.current;
    pressed.current = false;
    if (!active) return;
    if (own) {
      if (!isAtBottom(node)) setPinned(false);
      if (!pinnedNow.current) rememberAnchor(node);
    } else if (!pinnedNow.current || gap) restoreAnchor(node);
    else node.scrollTop = node.scrollHeight;
    noteSize(node);
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- keeps the scroll position in step when a page, a picture or a taller text field changes the room without a new message
  useLayoutEffect(() => {
    const node = viewport.current;
    if (!node || !content.current) return;
    return observeResize([node, content.current], () => onResize(node));
  }, [onResize]);

  const onPress = () => {
    pressed.current = true;
  };

  const onScroll = (node: HTMLElement) => {
    if (!active) return;
    const { top, height, room } = lastSize.current;
    // The browser tells of the list's own jump only with the next frame, maybe after a press. It
    // leads nowhere new, so the press still stands.
    if (node.scrollTop !== top) pressed.current = false;
    const resized = node.scrollHeight !== height || node.clientHeight !== room;
    if (anchor.current && (resized || (anchor.current.start && node.scrollTop === top))) {
      // Something above changed its height in the same moment. Its own event puts that right, from
      // where this scroll led.
      if (!anchor.current.start) anchor.current.top -= node.scrollTop - top;
      lastSize.current.top = node.scrollTop;
      return;
    }
    // The event of a jump may come only after the room shrank below it. The reader did not leave the
    // end then, and the new size brings them back to it.
    if (resized && pinnedNow.current && !gap && node.scrollTop >= top) return;
    const atBottom = isAtBottom(node);
    noteSize(node);
    setPinned(atBottom && !gap);
    if (!atBottom || gap) rememberAnchor(node);
    if (!searching) refreshVisibleHistory(node);
    const { top: from, bottom: to } = node.getBoundingClientRect();
    for (const line of node.querySelectorAll<HTMLElement>("[data-channel-missing]")) {
      const { top, bottom } = line.getBoundingClientRect();
      const row = line.dataset.channelMissing!;
      if (bottom > from && top < to && !olderRequests.has(missing.get(row)!)) loadMissing(row);
    }
    if (!atBottom && node.scrollTop <= OLDER_AT && olderRequests.size === 0) loadOlder();
  };

  const fillViewport = useStableCallback(loadOlder);
  const isBottom = useStableCallback(isAtBottom);

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- Restores the viewport anchor and bottom position after the rendered posts commit.
  useLayoutEffect(() => {
    const node = viewport.current;
    if (!active || !node || windowBoundary === null) return;
    const arrived = newestKey.current !== undefined && newestKey.current !== newest?.key;
    newestKey.current = newest?.key;
    // Who sees the end where the conversation opened follows it, unless they are elsewhere.
    if (arrived && anchor.current?.start && lastSize.current.atEnd && getDocumentActivity().focused)
      changePinned(true);
    if (pinnedNow.current && !gap) {
      node.scrollTop = node.scrollHeight;
      anchor.current = null;
    } else {
      restoreAnchor(node);
      if (!anchor.current?.start && !isLoading && !gap && isBottom(node)) changePinned(true);
    }
    noteSize(node);
    reportRead();
    if (searching) return;
    refreshVisibleHistory(node);
    if (node.scrollHeight <= node.clientHeight && olderRequests.size === 0) fillViewport();
  }, [
    active,
    changePinned,
    gap,
    isBottom,
    isLoading,
    newest?.key,
    noteSize,
    olderRequests,
    fillViewport,
    reportRead,
    refreshVisibleHistory,
    restoreAnchor,
    searching,
    windowBoundary,
  ]);

  /** Opens at a post, or at the end. Called once the posts down to it are loaded. */
  const startAt = (key: string | null) => {
    anchor.current = key === null ? null : { key, top: NEW_LINE_TOP, start: true };
    setPinned(key === null);
  };
  const toLatest = () => {
    if (gap) resetHistory();
    // What is still on its way was for the place the reader leaves.
    pending.current.clear();
    openingPosts.current = 0;
    setReaching(new Map());
    setOlderRequests(new Map());
    setNewerRequests(new Map());
    anchor.current = null;
    setPinned(true);
    const node = viewport.current;
    if (node) node.scrollTop = node.scrollHeight;
  };

  return {
    posts,
    atEnd,
    reached,
    reachedKeys,
    hole,
    isComplete,
    loadNewer,
    isLoadingNewer: [...newerRequests.values()].includes(false),
    missing,
    loadMissing,
    startAt,
    viewport,
    content,
    onPress,
    onScroll,
    loadOlder,
    toLatest,
    getReadPages,
    gap,
    hasOlder,
    isLoading,
    loadFailed,
  };
}
