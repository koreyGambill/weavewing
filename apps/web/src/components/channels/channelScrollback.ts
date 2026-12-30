import type { ChannelPost, ChannelPostsPage } from "@weave/contracts";

export type Revision = number | string | null;
type HistoryPage = { before: number; page: ChannelPostsPage; revision: Revision };
export type Scrollback = {
  received: ChannelPostsPage | null;
  head: ChannelPostsPage | null;
  // The channel revision the head was read at.
  headRevision: Revision;
  history: readonly HistoryPage[];
  /**
   * The posts around where reading stopped, up to the one with the ID `to`, while some between them
   * and the history are not loaded.
   */
  start: { pages: readonly HistoryPage[]; to: number } | null;
  gap: boolean;
};

export const EMPTY_SCROLLBACK: Scrollback = {
  received: null,
  head: null,
  headRevision: null,
  history: [],
  start: null,
  gap: false,
};

/** Where the posts that hang together with the newest one end. Null where nothing is older. */
export const pageCursor = ({ history, head }: Scrollback) =>
  (history.at(-1)?.page ?? head)?.nextCursor;

export const startCursor = ({ start }: Scrollback) => start?.pages.at(-1)?.page.nextCursor;

/** Keeps the live head's posts as history, so that older pages stay joined to it as it moves on. */
export function keepHead(current: Scrollback): Scrollback {
  const { head, history, headRevision } = current;
  const newest = head?.posts[0]?.id;
  return !head || newest === undefined || history.length > 0
    ? current
    : { ...current, history: [{ before: newest + 1, page: head, revision: headRevision }] };
}

/** Makes one history of both parts once nothing is missing between them. */
function join(current: Scrollback): Scrollback {
  const { start } = current;
  const cursor = pageCursor(current);
  if (!start || (cursor != null && start.to + 1 < cursor)) return current;
  if (cursor == null) return { ...current, start: null };
  const kept = keepHead(current);
  return { ...kept, history: [...kept.history, ...start.pages], start: null };
}

/**
 * What a page is loaded for: `older` posts below the history or below the start, the `start` itself,
 * `newer` ones above it, or one that is there `again` because the channel changed.
 */
export type PagePlace = "older" | "older-start" | "start" | "newer" | "again";

/** Adds a loaded page, or changes nothing where it no longer fits. */
export function addPage(current: Scrollback, place: PagePlace, page: HistoryPage): Scrollback {
  const { start, history } = current;
  if (!current.head) return current;
  if (place === "again") {
    const renew = (old: HistoryPage) => (old.before === page.before ? page : old);
    return {
      ...current,
      history: history.map(renew),
      start: start && { ...start, pages: start.pages.map(renew) },
    };
  }
  if (place === "older")
    return pageCursor(current) === page.before
      ? join({ ...current, history: [...history, page] })
      : current;
  const to = page.before - 1;
  if (place === "start")
    return start ? current : join({ ...current, start: { pages: [page], to } });
  if (!start) return current;
  if (place === "newer")
    return to > start.to
      ? join({ ...current, start: { pages: [page, ...start.pages], to } })
      : current;
  return startCursor(current) === page.before
    ? { ...current, start: { ...start, pages: [...start.pages, page] } }
    : current;
}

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
  return join({
    received,
    head: received,
    headRevision: revision,
    history: needsBridge
      ? [
          { before: previousHead + 1, page: current.head, revision: current.headRevision },
          ...current.history,
        ]
      : current.history,
    start: current.start,
    gap: false,
  });
}

/** Lists the scrollback newest first. The head is current for its range, so older copies of posts it dropped are left out. */
export function scrollbackPosts({ head, history, start }: Scrollback): ChannelPost[] {
  const headFloor = head?.posts.at(-1)?.id;
  const merged = new Map<number, ChannelPost>();
  for (const { page } of [...history, ...(start?.pages ?? [])].toReversed()) {
    for (const post of page.posts) {
      if (headFloor === undefined || post.id < headFloor) merged.set(post.id, post);
    }
  }
  for (const post of head?.posts ?? []) merged.set(post.id, post);
  return [...merged.values()].toSorted((a, b) => b.id - a.id);
}

const withoutStart = (scrollback: Scrollback): Scrollback => ({ ...scrollback, start: null });
/** The posts that hang together with the newest one, newest first. */
export const recentPosts = (scrollback: Scrollback) => scrollbackPosts(withoutStart(scrollback));
/** The posts around where reading stopped, newest first, while something is missing after them. */
export const startPosts = (scrollback: Scrollback) =>
  scrollback.start
    ? scrollbackPosts({ ...withoutStart(scrollback), head: null, history: scrollback.start.pages })
    : [];

/**
 * The runs of posts without a gap, each with where it ends below. Reading moves on only inside one.
 * `isFresh` leaves out pages that are too old to decide by.
 */
export function unbrokenPages(
  { head, headRevision, history, start }: Scrollback,
  isFresh: (revision: Revision) => boolean,
): ChannelPostsPage[] {
  const run = (first: Pick<HistoryPage, "page" | "revision">, rest: readonly HistoryPage[]) => {
    if (!isFresh(first.revision)) return [];
    const posts = [...first.page.posts];
    let { nextCursor } = first.page;
    for (const { before, page, revision } of rest) {
      if (nextCursor === null || !isFresh(revision) || before < nextCursor) continue;
      const boundary = nextCursor;
      if (page.nextCursor !== null && page.nextCursor >= boundary) continue;
      posts.push(...page.posts.filter(({ id }) => id < boundary));
      nextCursor = page.nextCursor;
    }
    return [{ posts, nextCursor }];
  };
  const [newest, ...older] = start?.pages ?? [];
  return [
    ...(head ? run({ page: head, revision: headRevision }, history) : []),
    ...(newest ? run(newest, older) : []),
  ];
}

export type SourcedPost = { sourceKey: string; key: string; post: ChannelPost };

/** When the oldest of these posts came. They stand newest first. */
export const oldestTime = (posts: readonly ChannelPost[]) => {
  const oldest = posts.at(-1);
  return oldest === undefined ? -Infinity : Date.parse(oldest.createdAt);
};

/** Every loaded post, newest first, also those older than what another source has loaded. */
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
