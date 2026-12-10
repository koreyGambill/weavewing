import type { ChannelPostsPage } from "@weave/contracts";
import { useLayoutEffect, useRef, useState } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { channelPosts } from "../../state/channels";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";

type Query = Parameters<typeof channelPosts>[0];
type Revision = number | string | null;
type HistoryPage = { before: number; page: ChannelPostsPage; revision: Revision };
export type Scrollback = {
  received: ChannelPostsPage | null;
  head: ChannelPostsPage | null;
  // The channel revision the head was read at.
  headRevision: Revision;
  history: readonly HistoryPage[];
  gap: boolean;
};

const EMPTY_SCROLLBACK: Scrollback = {
  received: null,
  head: null,
  headRevision: null,
  history: [],
  gap: false,
};

/** Folds a newly received live head into the scrollback, keeping read history while unpinned. */
export function reconcile(
  current: Scrollback,
  received: ChannelPostsPage,
  pinned: boolean,
  revision: Revision,
): Scrollback {
  if (!current.head || received.nextCursor === null) {
    return { ...EMPTY_SCROLLBACK, received, head: received, headRevision: revision };
  }
  const oldest = received.posts.at(-1)?.id;
  const historyHead = (current.history[0]?.page ?? current.head).posts[0]?.id;
  const gap = oldest !== undefined && historyHead !== undefined && oldest > historyHead;
  if (gap) {
    return pinned
      ? { ...EMPTY_SCROLLBACK, received, head: received, headRevision: revision }
      : { ...current, received, gap: true };
  }
  const previousHead = current.head.posts[0]?.id;
  const previousTail = current.head.posts.at(-1)?.id;
  const needsBridge =
    !pinned &&
    oldest !== undefined &&
    previousTail !== undefined &&
    previousHead !== undefined &&
    oldest > previousTail &&
    current.history.length === 0;
  return {
    received,
    head: received,
    headRevision: revision,
    history: needsBridge
      ? [
          { before: previousHead + 1, page: current.head, revision: current.headRevision },
          ...current.history,
        ]
      : current.history,
    gap: false,
  };
}

/** Lists the scrollback newest first. The head is current for its range, so older copies of posts it dropped are left out. */
export function scrollbackPosts(scrollback: Scrollback): ChannelPostsPage["posts"] {
  const headFloor = scrollback.head?.posts.at(-1)?.id;
  const merged = new Map<number, ChannelPostsPage["posts"][number]>();
  for (const { page } of scrollback.history.toReversed()) {
    for (const post of page.posts) {
      if (headFloor === undefined || post.id < headFloor) merged.set(post.id, post);
    }
  }
  for (const post of scrollback.head?.posts ?? []) merged.set(post.id, post);
  return [...merged.values()].toSorted((a, b) => b.id - a.id);
}

function postRows(viewport: HTMLElement): HTMLElement[] {
  return [...viewport.querySelectorAll<HTMLElement>("[data-channel-post]")];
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

function visiblePostIds(viewport: HTMLElement): Set<number> {
  const { top, bottom } = viewport.getBoundingClientRect();
  const rows = postRows(viewport);
  const visible = new Set<number>();
  for (let index = firstRowEndingBelow(rows, top); index < rows.length; index++) {
    const row = rows[index]!;
    if (row.getBoundingClientRect().top >= bottom) break;
    visible.add(Number(row.dataset.channelPost));
  }
  return visible;
}

/** Keeps paged history beside the live head and synchronizes scroll position after rows commit. */
export function useChannelScrollback({
  target,
  latest,
  revision,
  onRead,
  active,
  searching,
}: {
  target: Query;
  latest: ChannelPostsPage | null;
  revision: Revision;
  onRead: (postId: number | undefined) => void;
  active: boolean;
  searching: boolean;
}) {
  const readPage = useAtomQueryRunner(channelPosts, { reportFailure: false });
  const [window, setWindow] = useState(EMPTY_SCROLLBACK);
  const [pinned, setPinned] = useState(true);
  const [olderRequest, setOlderRequest] = useState<{ before: number; failed: boolean } | null>(
    null,
  );
  const pending = useRef(new Map<number, symbol>());
  const viewport = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ id: string; top: number } | null>(null);

  if (latest && latest !== window.received) {
    setWindow(reconcile(window, latest, pinned, revision));
  }

  const posts = scrollbackPosts(window);
  const newestId = posts[0]?.id;
  const oldestId = posts.at(-1)?.id;
  const windowBoundary = newestId === undefined ? null : `${oldestId}:${newestId}:${posts.length}`;
  const cursor = (window.history.at(-1)?.page ?? window.head)?.nextCursor;
  const isLoading = olderRequest !== null && !olderRequest.failed;

  const resetHistory = (head: ChannelPostsPage | null = null) => {
    pending.current.clear();
    anchor.current = null;
    setOlderRequest(null);
    setPinned(true);
    setWindow(
      head
        ? { ...EMPTY_SCROLLBACK, received: head, head, headRevision: revision }
        : EMPTY_SCROLLBACK,
    );
  };
  const returnToLatest = () => resetHistory(latest);

  const { before: _before, limit: _limit, ...filters } = target.input;
  const queryKey = JSON.stringify([target.environmentId, filters]);
  const startOver = useStableCallback(() => resetHistory());
  const firstQuery = useRef(queryKey);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- Another channel or filter starts its own history, so pages and anchors read for the old query are dropped before paint.
  useLayoutEffect(() => {
    if (firstQuery.current === queryKey) return;
    firstQuery.current = queryKey;
    startOver();
  }, [queryKey, startOver]);

  const rememberAnchor = useStableCallback((node: HTMLElement) => {
    const row = firstVisiblePost(node);
    anchor.current = row?.dataset.channelPost
      ? { id: row.dataset.channelPost, top: positionInViewport(row, node) }
      : null;
  });

  const fetchPage = async (before: number, append: boolean) => {
    if (pending.current.has(before)) return;
    const token = Symbol();
    pending.current.set(before, token);
    if (append) setOlderRequest({ before, failed: false });
    const answer = await readPage({ ...target, input: { ...target.input, before } });
    if (pending.current.get(before) !== token) return;
    pending.current.delete(before);
    if (answer._tag !== "Success") {
      if (append) setOlderRequest({ before, failed: true });
      return;
    }
    if (append) setOlderRequest(null);
    const page = { before, page: answer.value, revision };
    setWindow((current) => {
      if (!append) {
        return {
          ...current,
          history: current.history.map((old) => (old.before === before ? page : old)),
        };
      }
      const oldest = current.history.at(-1)?.page ?? current.head;
      if (oldest?.nextCursor !== before || !current.head) return current;
      return { ...current, history: [...current.history, page] };
    });
  };

  const refreshVisibleHistory = useStableCallback(
    (node: HTMLElement, currentRevision: Revision) => {
      if (window.gap) return;
      const stale = window.history.filter(
        (page) => page.revision !== currentRevision && !pending.current.has(page.before),
      );
      if (stale.length === 0) return;
      const visible = visiblePostIds(node);
      for (const post of window.head?.posts ?? []) visible.delete(post.id);
      for (const page of stale) {
        if (page.page.posts.some((post) => visible.has(post.id)))
          void fetchPage(page.before, false);
      }
    },
  );

  const loadOlder = () => {
    const node = viewport.current;
    if (!node || searching || cursor == null || isLoading) return;
    rememberAnchor(node);
    setPinned(false);
    const head = window.head?.posts[0]?.id;
    const livePage = window.head;
    const liveRevision = window.headRevision;
    // Keep the request's boundary while live posts advance the head.
    if (livePage && head !== undefined && window.history.length === 0) {
      setWindow((current) =>
        current.history.length === 0
          ? { ...current, history: [{ before: head + 1, page: livePage, revision: liveRevision }] }
          : current,
      );
    }
    void fetchPage(cursor, true);
  };

  const onScroll = (node: HTMLElement) => {
    if (searching) return;
    const atBottom = node.scrollHeight - node.clientHeight - node.scrollTop <= 32;
    setPinned(atBottom && !window.gap);
    if (atBottom && !window.gap) onRead(newestId);
    else rememberAnchor(node);
    refreshVisibleHistory(node, revision);
    if (!atBottom && node.scrollTop <= 16 && !olderRequest) loadOlder();
  };

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- Restores the viewport anchor and bottom position after the rendered posts commit.
  useLayoutEffect(() => {
    const node = viewport.current;
    if (!active || searching || !node || windowBoundary === null) return;
    if (pinned && !window.gap) {
      node.scrollTop = node.scrollHeight;
      anchor.current = null;
      onRead(newestId);
    } else if (anchor.current && !isLoading) {
      const row = node.querySelector<HTMLElement>(`[data-channel-post="${anchor.current.id}"]`);
      if (row) node.scrollTop += positionInViewport(row, node) - anchor.current.top;
      rememberAnchor(node);
    }
    refreshVisibleHistory(node, revision);
  }, [
    active,
    isLoading,
    newestId,
    onRead,
    pinned,
    refreshVisibleHistory,
    rememberAnchor,
    revision,
    searching,
    window.gap,
    windowBoundary,
  ]);

  return {
    posts,
    viewport,
    onScroll,
    loadOlder,
    returnToLatest,
    gap: window.gap,
    hasOlder: cursor != null,
    isLoading,
    loadFailed: olderRequest?.failed === true,
  };
}
