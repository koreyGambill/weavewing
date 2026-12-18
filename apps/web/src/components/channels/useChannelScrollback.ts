import type { ChannelPost, ChannelPostsPage } from "@weave/contracts";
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

export type SourcedPost = { sourceKey: string; key: string; post: ChannelPost };

export function mergeChannelPosts(
  sources: readonly { key: string; posts: readonly ChannelPost[] }[],
): SourcedPost[] {
  const rows = sources.flatMap(({ key, posts }) =>
    posts.map((post) => ({ sourceKey: key, key: `${key}:${post.id}`, post })),
  );
  if (sources.length <= 1) return rows;
  return rows.sort(
    (a, b) =>
      Date.parse(b.post.createdAt) - Date.parse(a.post.createdAt) ||
      a.sourceKey.localeCompare(b.sourceKey) ||
      b.post.id - a.post.id,
  );
}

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

function visiblePostKeys(viewport: HTMLElement): Set<string> {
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
};

function pageCursor(scrollback: Scrollback) {
  return (scrollback.history.at(-1)?.page ?? scrollback.head)?.nextCursor;
}

type ScrollbackReading = {
  atBottom: boolean;
  newestId: number | undefined;
  visibleKeys: () => ReadonlySet<string>;
};

export type ScrollbackReadHandler = (
  reading: ScrollbackReading,
  getReadPages: () => { key: string; page: ChannelPostsPage }[],
) => void;

/** Keeps each source's history beside its live head and anchors the merged viewport. */
export function useChannelScrollback({
  sources,
  onRead,
  active,
  searching,
}: {
  sources: readonly ScrollbackSource[];
  onRead: ScrollbackReadHandler;
  active: boolean;
  searching: boolean;
}) {
  const readPage = useAtomQueryRunner(channelPosts, { reportFailure: false });
  const [windows, setWindows] = useState<ReadonlyMap<string, Scrollback>>(() => new Map());
  const [pinned, setPinned] = useState(true);
  const [olderRequests, setOlderRequests] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const pending = useRef(new Map<string, symbol>());
  const viewport = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ key: string; top: number } | null>(null);

  if (sources.some(({ key, latest }) => latest && latest !== windows.get(key)?.received)) {
    const updated = new Map(windows);
    for (const { key, latest, revision } of sources) {
      const current = windows.get(key) ?? EMPTY_SCROLLBACK;
      if (latest && latest !== current.received)
        updated.set(key, reconcile(current, latest, pinned, revision));
    }
    setWindows(updated);
  }

  const posts = mergeChannelPosts(
    sources.map(({ key }) => ({
      key,
      posts: scrollbackPosts(windows.get(key) ?? EMPTY_SCROLLBACK),
    })),
  );
  const newest = posts[0];
  const revisions = JSON.stringify(
    sources.map(({ key, revision }) => [key, revision, windows.get(key)?.headRevision]),
  );
  const windowBoundary = newest
    ? `${posts.at(-1)?.key}:${newest.key}:${posts.length}:${revisions}`
    : null;
  const gap = sources.some(({ key }) => windows.get(key)?.gap);
  const hasOlder = sources.some(
    ({ key }) => pageCursor(windows.get(key) ?? EMPTY_SCROLLBACK) != null,
  );
  const isLoading = [...olderRequests.values()].includes(false);
  const loadFailed = [...olderRequests.values()].includes(true);

  const resetHistory = () => {
    pending.current.clear();
    anchor.current = null;
    setOlderRequests(new Map());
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

  const queryKey = JSON.stringify(sources.map(({ target }) => target));
  const startOver = useStableCallback(resetHistory);
  const firstQuery = useRef(queryKey);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- A new selection or filter starts its own paging and anchors before paint.
  useLayoutEffect(() => {
    if (firstQuery.current === queryKey) return;
    firstQuery.current = queryKey;
    startOver();
  }, [queryKey, startOver]);

  const rememberAnchor = useStableCallback((node: HTMLElement) => {
    const row = firstVisiblePost(node);
    anchor.current = row?.dataset.channelPostKey
      ? { key: row.dataset.channelPostKey, top: positionInViewport(row, node) }
      : null;
  });

  function updateOlderRequest(key: string, failed: boolean | null) {
    setOlderRequests((current) => {
      const next = new Map(current);
      if (failed === null) next.delete(key);
      else next.set(key, failed);
      return next;
    });
  }

  const fetchPage = async (
    { key, target, revision }: ScrollbackSource,
    before: number,
    append: boolean,
  ) => {
    const requestKey = `${key}:${before}`;
    if (pending.current.has(requestKey)) return;
    const token = Symbol();
    pending.current.set(requestKey, token);
    if (append) updateOlderRequest(key, false);
    const answer = await readPage({ ...target, input: { ...target.input, before } });
    if (pending.current.get(requestKey) !== token) return;
    pending.current.delete(requestKey);
    if (append) updateOlderRequest(key, answer._tag === "Success" ? null : true);
    if (answer._tag !== "Success") return;
    const page = { before, page: answer.value, revision };
    setWindows((current) => {
      const source = current.get(key);
      if (!source?.head || (append && pageCursor(source) !== before)) return current;
      const history = append
        ? [...source.history, page]
        : source.history.map((old) => (old.before === before ? page : old));
      return new Map(current).set(key, { ...source, history });
    });
  };

  const refreshVisibleHistory = useStableCallback((node: HTMLElement) => {
    if (gap) return;
    let visible: Set<string> | undefined;
    for (const source of sources) {
      const { key, revision } = source;
      const window = windows.get(key);
      if (!window) continue;
      const stale = window.history.filter(
        (page) => page.revision !== revision && !pending.current.has(`${key}:${page.before}`),
      );
      if (stale.length === 0) continue;
      if (visible === undefined) visible = visiblePostKeys(node);
      for (const post of window.head?.posts ?? []) visible.delete(`${key}:${post.id}`);
      for (const page of stale) {
        if (page.page.posts.some((post) => visible!.has(`${key}:${post.id}`))) {
          void fetchPage(source, page.before, false);
        }
      }
    }
  });

  const loadOlder = () => {
    const node = viewport.current;
    if (!node || searching || !hasOlder || isLoading) return;
    rememberAnchor(node);
    setPinned(false);
    for (const source of sources) {
      const { key } = source;
      const window = windows.get(key);
      const cursor = window && pageCursor(window);
      if (!window || cursor == null || (loadFailed && !olderRequests.get(key))) continue;
      // Keep this source's request boundary while its live head advances.
      const livePage = window.head;
      const head = livePage?.posts[0]?.id;
      if (livePage && head !== undefined && window.history.length === 0) {
        setWindows((current) => {
          const entry = current.get(key);
          if (!entry || entry.history.length > 0) return current;
          return new Map(current).set(key, {
            ...entry,
            history: [{ before: head + 1, page: livePage, revision: window.headRevision }],
          });
        });
      }
      void fetchPage(source, cursor, true);
    }
  };

  const getReadPages = () =>
    sources.flatMap(({ key, latest, revision }) => {
      const window = windows.get(key);
      if (!latest || !window?.head || window.gap || window.headRevision !== revision) return [];
      const posts = [...window.head.posts];
      let nextCursor = window.head.nextCursor;
      for (const { before, page, revision: loadedRevision } of window.history) {
        if (nextCursor === null || loadedRevision !== revision || before < nextCursor) continue;
        const boundary = nextCursor;
        if (page.nextCursor !== null && page.nextCursor >= boundary) continue;
        posts.push(...page.posts.filter(({ id }) => id < boundary));
        nextCursor = page.nextCursor;
      }
      return [{ key, page: { posts, nextCursor } }];
    });

  const reportRead = useStableCallback((node: HTMLElement, atBottom: boolean) => {
    if (gap) return;
    onRead(
      {
        atBottom,
        newestId: newest?.post.id,
        visibleKeys: () => visiblePostKeys(node),
      },
      getReadPages,
    );
  });

  const onScroll = (node: HTMLElement) => {
    if (!active || searching) return;
    const atBottom = node.scrollHeight - node.clientHeight - node.scrollTop <= 32;
    setPinned(atBottom && !gap);
    if (!atBottom || gap) rememberAnchor(node);
    reportRead(node, atBottom);
    refreshVisibleHistory(node);
    if (!atBottom && node.scrollTop <= 16 && olderRequests.size === 0) loadOlder();
  };

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- Restores the viewport anchor and bottom position after the rendered posts commit.
  useLayoutEffect(() => {
    const node = viewport.current;
    if (!active || searching || !node || windowBoundary === null) return;
    if (pinned && !gap) {
      node.scrollTop = node.scrollHeight;
      anchor.current = null;
    } else if (anchor.current && !isLoading) {
      const row = node.querySelector<HTMLElement>(
        `[data-channel-post-key="${CSS.escape(anchor.current.key)}"]`,
      );
      if (row) node.scrollTop += positionInViewport(row, node) - anchor.current.top;
      rememberAnchor(node);
    }
    reportRead(node, pinned);
    refreshVisibleHistory(node);
  }, [
    active,
    gap,
    isLoading,
    reportRead,
    pinned,
    refreshVisibleHistory,
    rememberAnchor,
    searching,
    windowBoundary,
  ]);

  return {
    posts,
    viewport,
    onScroll,
    loadOlder,
    returnToLatest: resetHistory,
    getReadPages,
    gap,
    hasOlder,
    isLoading,
    loadFailed,
  };
}
