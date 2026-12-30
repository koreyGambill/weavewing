import { LegendList } from "@legendapp/list/react-native";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationReadScope,
  ThreadId,
  type Channel,
  type ChannelDispatchInput,
  type ChannelPost,
  type ChannelPostsInput,
  type ChannelPostsPage,
  type EnvironmentId,
} from "@weave/contracts";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { listenerPausedText, listenerWithoutFolderText } from "@weave/shared/feedListenerNotice";
import { truncate } from "@weave/shared/String";
import { parseFeedDestination } from "@weave/shared/feedLinkDestination";
import { pickSnoozePreset, resolveSnoozePresets } from "@weave/client-runtime/state/thread-settled";
import { newAnswers, newAnswersText } from "@weave/shared/feedPostState";
import { AsyncResult, Atom } from "effect/reactivity";
import { useContext, useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import { AccessibilityInfo, Alert, Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import { Button } from "../../components/ui/Button";
import { IconButton } from "../../components/ui/IconButton";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { isAppActive, useAppActive } from "../../lib/appState";
import { cn } from "../../lib/cn";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { useNowAfter, useNowMinuteMs } from "../../lib/clock";
import { useThreadShell } from "../../state/entities";
import { feedPosts } from "../../state/feed";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScopeDenied } from "../../state/session";
import { INBOX_SNOOZE_PRESETS, type InboxThreadTarget } from "../inbox/inbox.logic";
import { FeedAuthorName } from "./FeedAuthorName";
import { FeedPageView, FeedWholePage } from "./FeedPageView";
import { FeedPostBody } from "./FeedPostBody";
import { useFeedPage } from "./useFeedPage";
import { FeedPostPage } from "./FeedPostPage";
import { FeedWoke } from "./FeedWoke";
import { FeedWritePage } from "./FeedWritePage";
import { confirmFeedDestination, revealFeedLinkControls } from "./openFeedLink";
import {
  feedFilterOptions,
  nextSnoozeWake,
  postMatchesFeedFilter,
  type FeedFilter,
  openFeedPages,
  showsFeedPages,
} from "./feed.logic";
import { FeedUnsentLine } from "./FeedUnsentText";
import { useUnsentFeedTexts } from "./feedUnsent";
import { updateFeed } from "./updateFeed";
import { SEEN_AFTER_MS } from "./useAnswersSeen";
import {
  feedAnswerPreview,
  feedAuthorName,
  feedAuthorThread,
  feedDayLabel,
  feedPostRepeatLabel,
} from "./feedLabels";

import {
  feedMarkAllRead,
  feedNewDivider,
  feedReadThrough,
  feedStart,
  mergeFeedPages,
  reconcileFeedHead,
  type SeenPosts,
} from "./feedScrollback";

type PostAction = Extract<ChannelDispatchInput, { type: "channel.post-action" }>["action"];

/**
 * What stands over a channel: a post with its answers, by its id, a new post, or a post's page over
 * the whole sheet, which goes back to where it was opened.
 */
export type FeedPage = number | "new" | { readonly whole: number; readonly back: number | null };

interface TimelineProps {
  channel: Channel;
  environmentId: EnvironmentId;
  canManage: boolean;
  /** False while its computer is away: what was loaded stays readable. */
  connected: boolean;
  /** The channel was deleted while something was being written in it. */
  gone: boolean;
  page: FeedPage | null;
  onPage: (page: FeedPage | null) => void;
  onThread: (target: InboxThreadTarget) => void;
}

/** A post counts as on screen with its first line. */
const ANY_PART = { viewAreaCoveragePercentThreshold: 0 };
/**
 * It was seen once all of it was there, or once it filled half of the screen. The list first
 * guesses how tall posts are, so a moment has to pass, or too many count.
 */
const SEEN = { viewAreaCoveragePercentThreshold: 50, minimumViewTime: 300 };
/** All of the post, with the answer at its end. */
const WHOLE = { itemVisiblePercentThreshold: 100 };

const pagesAtom = Atom.family((key: string) =>
  Atom.make((get) => {
    const { environmentId, input, cursors } = JSON.parse(key) as {
      environmentId: EnvironmentId;
      input: ChannelPostsInput;
      cursors: readonly number[];
    };
    return cursors.map((before) => {
      const atom = feedPosts({
        environmentId,
        input: { ...input, before },
      });
      return { before, atom, result: get(atom) };
    });
  }),
);

/** While older posts load, the list can give another post's `item`; its `key` is always right. */
type Viewable = { readonly viewableItems: ReadonlyArray<{ readonly key: string }> };
const postIds = ({ viewableItems }: Viewable) => viewableItems.map(({ key }) => Number(key));

export function FeedTimeline(props: TimelineProps) {
  const [filter, setFilter] = useState<FeedFilter>("all");
  const [readThrough] = useState(props.channel.readThroughPostId);
  const filters = feedFilterOptions(props.channel, filter);
  const filterLabel = filters.find(({ value }) => value === filter)?.label;
  const controls = (
    <>
      {props.channel.kind === "alerts" ? (
        <Menu
          actions={filters.map(({ value, label }) => ({
            id: value,
            title: label,
            state: value === filter ? "on" : "off",
          }))}
          onPressAction={({ nativeEvent }) => {
            const selected = filters.find(({ value }) => value === nativeEvent.event);
            if (selected) setFilter(selected.value);
          }}
          accessible
          accessibilityRole="button"
          accessibilityLabel={`Filter posts, ${filterLabel}`}
          style={{ alignSelf: "flex-start" }}
        >
          <Text className="min-h-11 py-2 text-primary-text">{filterLabel} posts</Text>
        </Menu>
      ) : (
        <SegmentedControl role="tab" options={filters} selected={filter} onSelect={setFilter} />
      )}
    </>
  );
  // Starting anew drops the posts it had, so none show once the computer has refused them.
  const refused = useEnvironmentScopeDenied(props.environmentId, AuthOrchestrationReadScope);
  return (
    <TimelineList
      key={`${filter}:${refused}`}
      refused={refused}
      {...props}
      controls={controls}
      guidance={
        props.channel.settings.guidance ? (
          <Text className="text-sm text-foreground-secondary">
            {props.channel.settings.guidance}
          </Text>
        ) : null
      }
      filter={filter}
      readThrough={readThrough}
    />
  );
}

function TimelineList({
  controls,
  guidance,
  channel,
  environmentId,
  canManage,
  connected,
  gone,
  page,
  onPage,
  onThread,
  filter,
  refused,
  readThrough,
}: TimelineProps & {
  controls: ReactNode;
  guidance: ReactNode;
  filter: FeedFilter;
  /** The computer said that this phone may not read there. */
  refused: boolean;
  readThrough: number | null | undefined;
}) {
  const [cursors, setCursors] = useState<readonly number[]>([]);
  const [listVersion, setListVersion] = useState(0);
  const registry = useContext(RegistryContext);
  const revision = channel.postsRevision ?? channel.latestPostAt;
  const lastRevision = useRef(revision);
  const [atBottom, setAtBottom] = useState(true);
  // Where the list starts, once its posts are there. A list that starts anew does so at its end.
  const [start, setStart] = useState<number | "end" | null>(filter === "all" ? null : "end");
  const [seen, setSeen] = useState<SeenPosts | null>(null);
  const [inView, setInView] = useState<readonly number[]>([]);
  const [counted, setCounted] = useState(inView);
  const active = useAppActive();
  // Under another page, or while the app is not in front, the list goes on moving, but only what it
  // shows afterwards is seen.
  if (page === null && active && inView !== counted) {
    setCounted(inView);
    if (inView.length > 0)
      setSeen({
        first: Math.min(seen?.first ?? Infinity, ...inView),
        last: Math.max(seen?.last ?? 0, ...inView),
      });
  }
  const [unshowable, setUnshowable] = useState<ReadonlySet<string>>(() => new Set());
  const insets = useSafeAreaInsets();
  const barOverlap = useBarOverlap();
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(() => new Set());
  const input: ChannelPostsInput = {
    channelId: channel.id,
    ...(filter === "unacknowledged" || filter === "flagged" ? { [filter]: true } : {}),
  };
  const headAtom = feedPosts({ environmentId, input });
  const headResult = useAtomValue(headAtom);
  const received = AsyncResult.getOrElse(headResult, () => null);
  const [settled, setSettled] = useState<ReturnType<typeof reconcileFeedHead> | null>(null);
  const window =
    received && received !== settled?.received
      ? reconcileFeedHead(settled, received, atBottom && cursors.length === 0)
      : settled;
  if (window !== settled) {
    setSettled(window);
    if (received?.nextCursor === null && cursors.length > 0) setCursors([]);
  }
  // The last head page received, kept while a refetch fails.
  const head = window?.received;
  const gap = window?.gap === true;
  const bridges = window?.bridges ?? [];
  const olderCursors =
    head?.nextCursor === null
      ? []
      : [...new Set([...bridges.map(({ before }) => before), ...cursors])].sort((a, b) => b - a);
  const pages = useAtomValue(
    pagesAtom(JSON.stringify({ environmentId, input, cursors: olderCursors })),
  );
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- invalidate the live and retained RPC pages when the channel changes
  useEffect(() => {
    if (lastRevision.current === revision) return;
    lastRevision.current = revision;
    registry.refresh(headAtom);
    for (const { atom } of pages) registry.refresh(atom);
  }, [headAtom, pages, registry, revision]);
  const [lastPages, setLastPages] = useState<{
    snapshot: typeof pages;
    good: ReadonlyMap<number, ChannelPostsPage>;
  } | null>(null);
  const good =
    lastPages?.snapshot === pages
      ? lastPages.good
      : new Map(
          pages.flatMap(({ before, result }) => {
            const page = AsyncResult.getOrElse(result, () => null) ?? lastPages?.good.get(before);
            return page ? [[before, page] as const] : [];
          }),
        );
  if (lastPages?.snapshot !== pages) setLastPages({ snapshot: pages, good });
  const older = pages.map(
    ({ before }) =>
      good.get(before) ?? bridges.find((bridge) => bridge.before === before)?.initialPage,
  );
  const lastPage = pages.at(-1) ?? { atom: headAtom, result: headResult };
  const failed = [{ atom: headAtom, result: headResult }, ...pages].filter(({ result }) =>
    AsyncResult.isFailure(result),
  );
  const cursor = pages.length ? older.at(-1)?.nextCursor : head?.nextCursor;
  const settledPosts = mergeFeedPages([
    ...(!gap && head ? [head] : []),
    ...older.flatMap((page) => (page ? [page] : [])),
  ]);
  const now = useFeedNow(settledPosts);
  const posts = settledPosts.filter((post) => postMatchesFeedFilter(post, filter, now));
  const lastFailed = failed.length > 0;
  if (start === null && window !== null) {
    const found = feedStart({
      posts,
      readThrough,
      cursor,
      olderPages: cursors.length,
      failed: lastFailed,
    });
    if (found !== "older") {
      setStart(found);
      if (found !== "end") setAtBottom(false);
    } else if (cursor != null && !cursors.includes(cursor) && !lastPage.result.waiting)
      setCursors([...cursors, cursor]);
  }
  // Away, it would be lost; it is told once the computer is back.
  const unread =
    filter === "all" && !gap && canManage && connected && !gone && page === null
      ? feedReadThrough({
          kind: channel.kind,
          shown: posts,
          posts: settledPosts,
          readThrough: channel.readThroughPostId,
          cursor,
          seen,
          now,
        })
      : null;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- persist the read position once posts were on screen
  useEffect(() => {
    if (unread !== null)
      void updateFeed(environmentId, {
        type: "channel.mark-read",
        channelId: channel.id,
        postId: unread,
      });
  }, [environmentId, channel.id, unread]);
  const day = (post: ChannelPost) => new Date(post.createdAt).toLocaleDateString();
  const divider = filter === "all" ? feedNewDivider(settledPosts, readThrough, cursor) : undefined;
  const firstUnread =
    divider === undefined ? undefined : posts.findLast((post) => post.id >= divider)?.id;
  const loadOlder = () => {
    if (cursor != null && !lastPage.result.waiting) {
      setCursors((previous) => (previous.includes(cursor) ? previous : [...previous, cursor]));
    }
  };
  const restartAtEnd = () => {
    setStart("end");
    setSeen(null);
    setInView([]);
    setWhole([]);
    setAtBottom(true);
    setListVersion((previous) => previous + 1);
  };
  const latest = () => {
    if (head) setSettled(reconcileFeedHead(null, head, true));
    setCursors([]);
    restartAtEnd();
  };
  const [onScreen, setOnScreen] = useState<readonly number[] | null>(null);
  const [whole, setWhole] = useState<readonly number[]>([]);
  // The list keeps the first ones it is given.
  const [viewability] = useState(() => [
    {
      viewabilityConfig: { id: "open", ...ANY_PART },
      onViewableItemsChanged: (info: Viewable) => setOnScreen(postIds(info)),
    },
    {
      viewabilityConfig: { id: "seen", ...SEEN },
      onViewableItemsChanged: (info: Viewable) => setInView(postIds(info)),
    },
    {
      viewabilityConfig: { id: "whole", ...WHOLE },
      onViewableItemsChanged: (info: Viewable) => setWhole(postIds(info)),
    },
  ]);
  const newest = channel.unreadAnswers;
  // By answer: whether the two lines under its post hold it.
  const [fits, setFits] = useState<ReadonlyMap<number, boolean>>(() => new Map());
  const newestPost = posts.find((post) => post.id === newest?.postId);
  const newestShort = newestPost && shortNewAnswer(newestPost);
  // Those lines settle it in a moment, so buttons for it would only flash up.
  const settlesItself =
    canManage &&
    newest?.count === 1 &&
    whole.includes(newest.postId) &&
    // The channel hears of an answer before its posts are read again.
    (newestPost?.replies?.some(({ id }) => id === newest.answerId) !== true ||
      (newestShort !== undefined && fits.get(newestShort.id) !== false));
  // Until the list has said what is on screen, that is not known.
  const answersBeyond =
    newest !== undefined && connected && !gone && onScreen !== null && !settlesItself
      ? newest
      : null;
  const markAll =
    filter === "all" && canManage && connected && !gone
      ? feedMarkAllRead({
          kind: channel.kind,
          newest: head?.posts[0]?.id,
          shown: posts,
          posts: settledPosts,
          readThrough: channel.readThroughPostId,
          cursor,
          onScreen,
          now,
        })
      : null;
  const canMarkAll = markAll !== null || (filter === "all" && canManage && answersBeyond !== null);
  const [marking, setMarking] = useState(false);
  const markAllRead = async () => {
    const channelId = channel.id;
    setMarking(true);
    const ok =
      (markAll === null ||
        (await updateFeed(
          environmentId,
          { type: "channel.mark-read", channelId, postId: markAll, everything: true },
          false,
        ))) &&
      (newest === undefined ||
        (await updateFeed(
          environmentId,
          { type: "channel.mark-answers-read", channelId, answerId: newest.answerId },
          false,
        )));
    setMarking(false);
    if (!ok) return;
    AccessibilityInfo.announceForAccessibility("Marked as read");
    if (markAll !== null) latest();
  };
  const seesAnswers = canManage && connected && !gone && page === null && active;
  const openPages = openFeedPages([...posts].reverse(), onScreen);
  const pageFailed = (attachmentId: string) => {
    if (unshowable.has(attachmentId)) return;
    // Two pages can fail before the next render, for example when the system ends both views.
    setUnshowable((previous) => new Set([...previous, attachmentId]));
    // The post gives back the page's frame. At its end, the list would keep its place past the
    // shorter content and stand empty, so it starts there again with the right sizes.
    if (atBottom) restartAtEnd();
  };
  const refresh = () => {
    registry.refresh(headAtom);
    for (const { atom } of pages) registry.refresh(atom);
  };
  const act = (post: ChannelPost, value: PostAction) =>
    void updateFeed(environmentId, {
      type: "channel.post-action",
      channelId: channel.id,
      postId: post.id,
      action: value,
    }).then((ok) => {
      if (ok) refresh();
    });
  const sentPost = () => {
    onPage(null);
    // The user comes back to what they just wrote.
    setCursors([]);
    restartAtEnd();
    registry.refresh(headAtom);
  };
  const pagePostId =
    typeof page === "object" ? (page?.whole ?? null) : page === "new" ? null : page;
  const openPost = useOpenPost({
    environmentId,
    channelId: channel.id,
    postId: pagePostId,
    loaded: settledPosts.find((post) => post.id === pagePostId),
    revision,
  });
  const shownPost = openPost.post;
  // They count as seen at once, so the channel keeps showing which ones were new.
  const [newFrom, setNewFrom] = useState<ReadonlyMap<number, number>>(() => new Map());
  const arrived = [...settledPosts, ...(shownPost ? [shownPost] : [])].flatMap(
    ({ id, newAnswersFrom }) =>
      newAnswersFrom === undefined || newFrom.has(id) ? [] : [[id, newAnswersFrom] as const],
  );
  if (arrived.length > 0) setNewFrom(new Map([...newFrom, ...arrived]));
  const unsent = useUnsentFeedTexts().filter(
    (text) => text.environmentId === environmentId && text.channelId === channel.id,
  );
  // The list clears the translucent iOS header with padding, which it counts when it opens at its
  // end; with an automatic inset the last post ended below the pinned controls.
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <View
        className="flex-1"
        accessibilityElementsHidden={page !== null}
        importantForAccessibility={page === null ? "auto" : "no-hide-descendants"}
      >
        <View className="flex-1">
          <LegendList
            // It takes its first position from the posts it starts with.
            key={start === null ? "loading" : listVersion}
            renderScrollComponent={NativeScrollView}
            {...(typeof start === "number"
              ? {
                  initialScrollIndex: {
                    index: Math.max(
                      0,
                      posts.length - 1 - posts.findLastIndex((post) => post.id >= start),
                    ),
                    viewOffset: barOverlap,
                  },
                }
              : { initialScrollAtEnd: true })}
            maintainScrollAtEnd
            alignItemsAtEnd
            estimatedItemSize={150}
            contentInsetAdjustmentBehavior="never"
            style={{ flex: 1 }}
            contentContainerClassName="px-4"
            contentContainerStyle={{ paddingTop: barOverlap + 12 }}
            maintainVisibleContentPosition
            data={start === null ? [] : [...posts].reverse()}
            extraData={{
              expanded,
              firstUnread,
              canManage,
              now,
              unshowable,
              open: openPages.join(),
              newFrom,
              seesAnswers,
              whole,
              fits,
            }}
            viewabilityConfigCallbackPairs={viewability}
            keyExtractor={(post) => String(post.id)}
            onStartReached={loadOlder}
            onStartReachedThreshold={0.3}
            onScroll={({ nativeEvent }) =>
              setAtBottom(
                nativeEvent.contentSize.height -
                  nativeEvent.layoutMeasurement.height -
                  nativeEvent.contentOffset.y <=
                  24,
              )
            }
            scrollEventThrottle={100}
            ListHeaderComponent={
              <View className="gap-2">
                {guidance}
                {failed.length > 0 ? (
                  <Button
                    label="Retry loading posts"
                    onPress={() => {
                      for (const { atom } of failed) registry.refresh(atom);
                    }}
                  />
                ) : cursor != null || (cursor === undefined && pages.length > 0) ? (
                  // It keeps its height while it cannot be used, or the posts below would move.
                  <Button
                    label="Load older posts"
                    disabled={lastPage.result.waiting}
                    onPress={loadOlder}
                  />
                ) : olderCursors.length > 0 ? (
                  <View className="h-12" />
                ) : null}
              </View>
            }
            ListEmptyComponent={
              <Text className="text-foreground-secondary">
                {AsyncResult.isFailure(headResult) ||
                pages.some(({ result }) => AsyncResult.isFailure(result))
                  ? "Could not load posts."
                  : start === null ||
                      AsyncResult.isInitial(headResult) ||
                      pages.some(({ result }) => AsyncResult.isInitial(result))
                    ? "Loading posts…"
                    : cursor != null
                      ? "None in recent posts. Load older posts to look further back."
                      : filter === "flagged"
                        ? "No flagged posts."
                        : filter === "unacknowledged"
                          ? "No posts to acknowledge."
                          : filter === "snoozed"
                            ? "No snoozed alerts."
                            : filter === "dismissed"
                              ? "No dismissed alerts."
                              : "No posts yet."}
              </Text>
            }
            renderItem={({ item: post, index }) => {
              const older = posts[posts.length - index];
              const toggle = () =>
                setExpanded((previous) => {
                  const next = new Set(previous);
                  if (next.has(post.id)) next.delete(post.id);
                  else next.add(post.id);
                  return next;
                });
              return (
                <View className="gap-2 pb-3">
                  {!older || day(older) !== day(post) ? (
                    <Text className="text-center text-foreground-secondary">
                      {feedDayLabel(post.createdAt, new Date(now))}
                    </Text>
                  ) : null}
                  {post.id === firstUnread ? (
                    <Text className="border-b border-primary text-center text-primary-text">
                      New
                    </Text>
                  ) : null}
                  <PostCard
                    key={post.id}
                    post={post}
                    channel={channel}
                    environmentId={environmentId}
                    canManage={canManage}
                    now={now}
                    newFrom={newFrom.get(post.id)}
                    fits={fits}
                    onFits={(answerId, value) =>
                      setFits((previous) => new Map([...previous, [answerId, value]]))
                    }
                    whole={seesAnswers && whole.includes(post.id)}
                    full={expanded.has(post.id)}
                    onToggle={toggle}
                    action={(value) => act(post, value)}
                    onAnswers={() => onPage(post.id)}
                    onShowWhole={() => onPage({ whole: post.id, back: null })}
                    pageFailed={post.page !== undefined && unshowable.has(post.page.attachmentId)}
                    onPageFailed={pageFailed}
                    pageOpen={openPages.includes(post.id)}
                    onThread={onThread}
                  />
                </View>
              );
            }}
          />
          {/* Over the list, so that nothing moves when they come and go. */}
          <View
            pointerEvents="box-none"
            className="absolute inset-x-4 bottom-2 flex-row flex-wrap-reverse justify-center gap-2"
          >
            {answersBeyond === null ? null : (
              <FloatingButton
                label={newAnswersText(answersBeyond.count)}
                hint="Opens the oldest one"
                onPress={() => onPage(answersBeyond.postId)}
              />
            )}
            {canMarkAll ? (
              <FloatingButton
                label="Mark all read"
                busy={marking}
                onPress={() => void markAllRead()}
              />
            ) : null}
          </View>
        </View>
        <View
          className="gap-2 bg-sheet px-4 pt-3"
          style={{ paddingBottom: Math.max(insets.bottom, 16) }}
        >
          <ListenerNotices
            channel={channel}
            environmentId={environmentId}
            canManage={canManage}
            onThread={onThread}
          />
          {gap ? <Button label="New posts, back to latest" onPress={latest} /> : null}
          {connected && !refused ? null : (
            <Text className="text-sm text-foreground-secondary">
              {refused
                ? "This phone may no longer read posts on this computer."
                : posts.length > 0
                  ? "The computer is not connected. These are the posts from before."
                  : "The computer is not connected."}
            </Text>
          )}
          {unsent.map((text) => (
            <FeedUnsentLine
              key={String(text.page)}
              unsent={text}
              onPress={() => onPage(text.page)}
            />
          ))}
          <View className="flex-row items-center gap-3">
            <View className="min-w-0 flex-1">{controls}</View>
            {canManage && channel.kind === "feed" ? (
              <IconButton
                variant="primary"
                icon="square.and.pencil"
                accessibilityLabel={`New post in ${channel.name}`}
                onPress={() => onPage("new")}
              />
            ) : null}
          </View>
        </View>
      </View>
      {page === null ? null : (
        // Over the channel rather than in its place, so going back finds the same scroll position.
        <View className="absolute inset-0 bg-sheet">
          {page === "new" ? (
            <FeedWritePage
              channel={channel}
              environmentId={environmentId}
              connected={connected}
              gone={gone}
              onSent={sentPost}
            />
          ) : shownPost === undefined ? (
            <Text
              className="px-4 text-foreground-secondary"
              style={{ paddingTop: barOverlap + 12 }}
            >
              {openPost.gone
                ? "This post was deleted."
                : openPost.failed
                  ? "Could not load the post."
                  : "Loading the post…"}
            </Text>
          ) : typeof page === "object" ? (
            <WholePage
              post={shownPost}
              environmentId={environmentId}
              onFailed={() => {
                if (shownPost.page) pageFailed(shownPost.page.attachmentId);
                onPage(page.back);
              }}
            />
          ) : (
            <FeedPostPage
              key={shownPost.id}
              post={shownPost}
              channel={channel}
              environmentId={environmentId}
              canManage={canManage}
              connected={connected}
              gone={gone || openPost.gone}
              now={now}
              newFrom={newFrom.get(shownPost.id)}
              onSent={refresh}
            >
              <PostCard
                post={shownPost}
                channel={channel}
                environmentId={environmentId}
                canManage={canManage && !gone && !openPost.gone}
                now={now}
                full
                pageFailed={
                  shownPost.page !== undefined && unshowable.has(shownPost.page.attachmentId)
                }
                onPageFailed={pageFailed}
                action={(value) => act(shownPost, value)}
                onShowWhole={() => onPage({ whole: shownPost.id, back: shownPost.id })}
                onThread={onThread}
              />
            </FeedPostPage>
          )}
        </View>
      )}
    </View>
  );
}

function WholePage({
  post,
  environmentId,
  onFailed,
}: Pick<TimelineProps, "environmentId"> & {
  readonly post: ChannelPost;
  readonly onFailed: () => void;
}) {
  const barOverlap = useBarOverlap();
  const cleaned = useFeedPage(environmentId, post.page);
  return cleaned ? (
    <FeedWholePage cleaned={cleaned} title={post.title} onFailed={onFailed} />
  ) : (
    <View className="px-4" style={{ paddingTop: barOverlap + 12 }}>
      <FeedPostBody body={post.body} />
    </View>
  );
}

/**
 * The open post as it is now. When the loaded pages no longer hold it, the server says whether it
 * was deleted; until then, and after, it stays as it was last seen.
 */
function useOpenPost(input: {
  readonly environmentId: EnvironmentId;
  readonly channelId: Channel["id"];
  readonly postId: number | null;
  readonly loaded: ChannelPost | undefined;
  /** Changes with every post, answer and deletion in the channel. */
  readonly revision: number | string | null;
}) {
  const { environmentId, channelId, postId, loaded, revision } = input;
  const lookup = useEnvironmentQuery(
    postId === null || loaded !== undefined
      ? null
      : feedPosts({ environmentId, input: { channelId, postId } }),
  );
  const lastRevision = useRef(revision);
  const refresh = useEffectEvent(lookup.refresh);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- reads the post again when the channel changes
  useEffect(() => {
    if (lastRevision.current === revision) return;
    lastRevision.current = revision;
    refresh();
  }, [revision]);
  const found = lookup.data?.posts.find((post) => post.id === postId);
  const current = loaded ?? found;
  const [seen, setSeen] = useState(current);
  if (current !== undefined && current !== seen) setSeen(current);
  return {
    post: current ?? (seen?.id === postId ? seen : undefined),
    gone: loaded === undefined && found === undefined && lookup.successResult !== null,
    failed: lookup.error !== null,
  };
}

/** Says why messages wait for the thread that listens here, and offers the way on. */
function ListenerNotices({
  channel,
  environmentId,
  canManage,
  onThread,
}: Pick<TimelineProps, "channel" | "environmentId" | "canManage" | "onThread">) {
  const { listenerPausedAfter, listenerWithoutFolder } = channel;
  const thread =
    listenerWithoutFolder === undefined
      ? null
      : scopeThreadRef(environmentId, ThreadId.make(listenerWithoutFolder));
  const title = useThreadShell(thread)?.title;
  return (
    <>
      {thread ? (
        <View className="flex-row items-center gap-3">
          <Text className="flex-1 text-sm text-warning-foreground">
            {listenerWithoutFolderText(title && truncate(title, 30))}
          </Text>
          <Button label="Open thread" size="compact" onPress={() => onThread(thread)} />
        </View>
      ) : null}
      {listenerPausedAfter === undefined ? null : (
        <View className="flex-row items-center gap-3">
          <Text className="flex-1 text-sm text-warning-foreground">
            {listenerPausedText(listenerPausedAfter)}
            {canManage ? null : " You can let it go on in the desktop app."}
          </Text>
          {canManage ? (
            <Button
              label="Let it go on"
              size="compact"
              onPress={() =>
                void updateFeed(environmentId, {
                  type: "channel.resume-listener",
                  channelId: channel.id,
                })
              }
            />
          ) : null}
        </View>
      )}
    </>
  );
}

/**
 * The minute clock, advanced the moment each snooze in `posts` ends, because the server
 * wakes a snooze at its exact time and keeps its `snoozedUntil`.
 */
function useFeedNow(posts: readonly ChannelPost[]) {
  const minute = useNowMinuteMs();
  const [floor, setFloor] = useState(minute);
  const base = Math.max(minute, floor);
  const now = Math.max(base, useNowAfter(nextSnoozeWake(posts, base)));
  // Each pass moves the deadline to the next later snooze, so this settles.
  if (now !== floor) setFloor(now);
  return now;
}

/** The message a due reminder is about: its thread and how it starts. */
function SavedMessage({
  environmentId,
  threadId,
  excerpt,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly excerpt: string | undefined;
}) {
  const shell = useThreadShell(scopeThreadRef(environmentId, threadId));
  return (
    <View>
      {shell ? (
        <Text className="text-sm text-foreground-secondary" numberOfLines={1}>
          {shell.title}
        </Text>
      ) : null}
      {excerpt ? <Text numberOfLines={2}>{excerpt}</Text> : null}
    </View>
  );
}

// Amber is left to what waits for the reader, so a warning stays grey.
const OUTCOMES = {
  none: null,
  ok: { label: "Passed", color: "text-adaptive-emerald-700-300" },
  warn: { label: "Warning", color: "text-foreground-secondary" },
  fail: { label: "Failed", color: "text-danger-foreground" },
};

function PostMetadata({
  post,
  channel,
  environmentId,
  now,
}: {
  readonly post: ChannelPost;
  readonly channel: Channel;
  readonly environmentId: EnvironmentId;
  readonly now: number;
}) {
  const override = post.alert?.requiresAcknowledgment === true;
  const threadId = override ? post.alert?.threadId : feedAuthorThread(post.author);
  const shell = useThreadShell(
    threadId ? scopeThreadRef(environmentId, ThreadId.make(threadId)) : null,
  );
  const outcome = OUTCOMES[post.outcome];
  return (
    <>
      {/* A script can have any name, also yours or the app's. */}
      {post.script === true ? (
        <SymbolView
          name="doc.text"
          size={15}
          tintColorClassName="accent-foreground-muted"
          accessibilityLabel="Written by your script"
        />
      ) : null}
      <Text className="min-w-0 flex-1 text-sm text-foreground-secondary">
        {outcome === null ? null : (
          <Text className={cn("font-weave-bold", outcome.color)}>{outcome.label} · </Text>
        )}
        {[
          override ? shell?.title.trim() || "Agent" : feedAuthorName(post, shell?.title),
          new Date(post.kept?.at ?? post.createdAt).toLocaleTimeString([], {
            hour: "numeric",
            minute: "2-digit",
          }),
          feedPostRepeatLabel(post),
          post.alert?.importance === "urgent" ? "P0" : post.alert ? "P1" : null,
          post.flagged ? "Flagged" : null,
          post.acknowledgedAt
            ? "Acknowledged"
            : channel.kind === "alerts" || channel.settings.mustAcknowledge
              ? "Needs acknowledgment"
              : null,
          post.alert?.dismissedAt ? "Dismissed" : null,
          post.alert?.snoozedUntil && Date.parse(post.alert.snoozedUntil) > now ? "Snoozed" : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      </Text>
    </>
  );
}

/** One post: who and how it went, its title and text, and what can be done with it. */
function PostCard({
  post,
  channel,
  environmentId,
  canManage,
  now,
  newFrom,
  fits,
  onFits,
  whole = false,
  full,
  onToggle,
  onAnswers,
  pageFailed,
  onPageFailed,
  onShowWhole,
  pageOpen = true,
  action,
  onThread,
}: Pick<TimelineProps, "channel" | "environmentId" | "canManage" | "onThread"> & {
  readonly post: ChannelPost;
  readonly now: number;
  /** The first answer that was new since the channel was opened, seen by now or not. */
  readonly newFrom?: number | undefined;
  /** By answer: whether the two lines under its post hold it. */
  readonly fits?: ReadonlyMap<number, boolean>;
  readonly onFits?: (answerId: number, fits: boolean) => void;
  /** All of the post is on screen, and the user can see it. */
  readonly whole?: boolean;
  readonly full: boolean;
  /** Absent where the post always stands in full. */
  readonly onToggle?: () => void;
  /** Absent where the answers already stand below the post. */
  readonly onAnswers?: () => void;
  readonly pageFailed: boolean;
  /** The post's page turned out not to be showable, after its frame stood there. */
  readonly onPageFailed: (attachmentId: string) => void;
  /** Opens the post's page over the whole sheet. */
  readonly onShowWhole: () => void;
  /** False for a page too far from the screen to be worth a browser. */
  readonly pageOpen?: boolean;
  readonly action: (value: PostAction) => void;
}) {
  const [choosingSnooze, setChoosingSnooze] = useState(false);
  const page = useFeedPage(
    environmentId,
    pageFailed || !showsFeedPages(Platform.OS) ? undefined : post.page,
  );
  const [hadFrame] = useState(page !== null);
  const failedPage = hadFrame && page === null && !pageFailed ? post.page?.attachmentId : undefined;
  const reportFailed = useEffectEvent(onPageFailed);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the page is read outside React, and its list has to be measured again when it fails
  useEffect(() => {
    if (failedPage !== undefined) reportFailed(failedPage);
  }, [failedPage]);
  const showsPage = post.page !== undefined && page !== null;
  const long = !showsPage && (post.body.length > 800 || post.body.split("\n").length > 12);
  const destination = parseFeedDestination(post.link);
  const linkLabel = post.linkLabel ?? "Open link";
  const openThread = post.alert?.threadId ? ThreadId.make(post.alert.threadId) : null;
  // What the post is there for stands on it; the rest waits in its menu.
  const acknowledges =
    canManage &&
    !post.acknowledgedAt &&
    (channel.kind === "alerts" || channel.settings.mustAcknowledge);
  const answers = post.replies?.length ?? 0;
  const newestAnswer = post.replies?.at(-1);
  const fresh = newAnswers(post.replies, newFrom).length;
  const preview = newestAnswer && feedAnswerPreview(newestAnswer.body);
  const short = shortNewAnswer(post);
  const seenAnswer = whole && short && fits?.get(short.id) ? short.id : undefined;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- tells the server that the answer below the post was on screen
  useEffect(() => {
    if (seenAnswer === undefined) return;
    const timer = setTimeout(() => {
      if (isAppActive())
        void updateFeed(environmentId, {
          type: "channel.mark-answers-read",
          channelId: channel.id,
          postId: post.id,
          answerId: seenAnswer,
        });
    }, SEEN_AFTER_MS);
    return () => clearTimeout(timer);
  }, [environmentId, channel.id, post.id, seenAnswer]);
  const answersText =
    fresh > 0 ? newAnswersText(fresh) : answers === 1 ? "1 answer" : `${answers} answers`;
  const showsAnswers = onAnswers && !post.alert && (canManage || answers > 0);
  const presets = resolveSnoozePresets(new Date(now), { presets: INBOX_SNOOZE_PRESETS });
  return (
    <View className="gap-2 rounded-2xl border border-border bg-card p-3.5">
      <View className="flex-row items-start gap-2">
        <PostMetadata post={post} channel={channel} environmentId={environmentId} now={now} />
        <PostMenu
          post={post}
          now={now}
          canManage={canManage}
          acknowledges={acknowledges}
          action={action}
          onSnooze={() => setChoosingSnooze(true)}
        />
      </View>
      <Text selectable className="font-weave-bold text-lg text-foreground">
        {post.title}
      </Text>
      {post.reminder && openThread ? (
        <SavedMessage
          environmentId={environmentId}
          threadId={openThread}
          excerpt={post.reminder.excerpt}
        />
      ) : null}
      {post.page && page !== null ? (
        <FeedPageView
          page={post.page}
          cleaned={page}
          open={pageOpen}
          onShowWhole={onShowWhole}
          title={post.title}
          body={post.body}
          onFailed={() => {
            if (post.page) onPageFailed(post.page.attachmentId);
          }}
        />
      ) : post.body ? (
        <FeedPostBody body={post.body} collapsed={long && !full} />
      ) : null}
      <FeedWoke environmentId={environmentId} message={post} />
      {newestAnswer && showsAnswers ? (
        <Pressable
          accessibilityRole="button"
          accessibilityHint="Shows all answers"
          onPress={onAnswers}
          className="rounded-xl bg-subtle px-3 py-2 active:opacity-70"
        >
          <Text numberOfLines={2} className="text-sm text-foreground">
            <FeedAuthorName environmentId={environmentId} message={newestAnswer} />
            {`  ${preview}`}
          </Text>
          {short && onFits ? (
            // iOS reports the same lines whether or not it cut them off, so an uncut copy tells.
            <View
              pointerEvents="none"
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              className="absolute inset-x-3 top-2 opacity-0"
            >
              <Text
                className="text-sm"
                onTextLayout={({ nativeEvent }) => onFits(short.id, nativeEvent.lines.length <= 2)}
              >
                <FeedAuthorName environmentId={environmentId} message={newestAnswer} />
                {`  ${preview}`}
              </Text>
            </View>
          ) : null}
        </Pressable>
      ) : null}
      {(long && onToggle) || destination || openThread || acknowledges || showsAnswers ? (
        <View className="flex-row flex-wrap items-center gap-2">
          {acknowledges ? (
            <Button
              label="Acknowledge"
              tone="primary"
              size="compact"
              onPress={() => action({ type: "acknowledge" })}
            />
          ) : null}
          {showsAnswers ? (
            <Button
              label={answers === 0 ? "Answer" : answersText}
              accessibilityLabel={
                answers === 0 ? `Answer ${post.title}` : `${answersText} to ${post.title}`
              }
              tone="outline"
              size="compact"
              onPress={onAnswers}
            />
          ) : null}
          {long && onToggle ? (
            <Button
              label={full ? "Show less" : "Show full"}
              tone="outline"
              size="compact"
              onPress={onToggle}
            />
          ) : null}
          {openThread ? (
            <Button
              label={post.reminder ? "Open message" : "Open thread"}
              tone="outline"
              size="compact"
              onPress={() =>
                onThread({
                  environmentId,
                  threadId: openThread,
                  ...(post.reminder ? { messageId: post.reminder.messageId } : {}),
                })
              }
            />
          ) : null}
          {destination ? (
            <Pressable
              accessibilityRole="link"
              accessibilityLabel={`${destination.host}, ${revealFeedLinkControls(linkLabel)}`}
              onPress={() => confirmFeedDestination(destination)}
              className="min-h-11 max-w-full justify-center active:opacity-70"
            >
              <Text className="font-weave-medium text-primary-text">{destination.host}</Text>
              <Text numberOfLines={1} className="text-sm text-foreground-secondary">
                {revealFeedLinkControls(linkLabel)}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {choosingSnooze ? (
        <View className="flex-row flex-wrap gap-1">
          {presets.map((preset) => (
            <Button
              key={preset.id}
              label={preset.label}
              tone="outline"
              size="compact"
              onPress={() => {
                const picked = pickSnoozePreset({
                  shown: presets,
                  id: preset.id,
                  now: new Date(),
                  presets: INBOX_SNOOZE_PRESETS,
                });
                if (picked) action({ type: "snooze", until: picked.snoozedUntil });
                setChoosingSnooze(false);
              }}
            />
          ))}
          <Button
            label="Cancel snooze"
            size="compact"
            tone="text"
            onPress={() => setChoosingSnooze(false)}
          />
        </View>
      ) : null}
    </View>
  );
}

/** A post's only new answer, when it is in plain words and stands in the lines under the post. */
const shortNewAnswer = (post: ChannelPost) => {
  const [answer, second] = newAnswers(post.replies, post.newAnswersFrom);
  return answer !== undefined &&
    second === undefined &&
    answer === post.replies?.at(-1) &&
    feedAnswerPreview(answer.body) === answer.body.trim()
    ? answer
    : undefined;
};

function FloatingButton(props: {
  readonly label: string;
  readonly hint?: string;
  readonly busy?: boolean;
  readonly onPress: () => void;
}) {
  const busy = props.busy === true;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityHint={props.hint}
      accessibilityState={{ disabled: busy, busy }}
      disabled={busy}
      onPress={props.onPress}
      className="min-h-11 justify-center rounded-full border border-foreground/20 bg-card-alt px-5 py-2 shadow-md shadow-black/10 active:opacity-70"
    >
      {/* Two of them would cover a third of the posts at the largest text. */}
      <Text maxFontSizeMultiplier={1.6} className="text-center font-weave-medium text-foreground">
        {props.label}
      </Text>
    </Pressable>
  );
}

/** Copy, and for who may change posts the rest, except what the post shows as its own button. */
function PostMenu({
  post,
  now,
  canManage,
  acknowledges,
  action,
  onSnooze,
}: {
  readonly post: ChannelPost;
  readonly now: number;
  readonly canManage: boolean;
  readonly acknowledges: boolean;
  readonly action: (value: PostAction) => void;
  readonly onSnooze: () => void;
}) {
  const set = (label: string, value: PostAction) => ({
    id: value.type as string,
    label,
    run: () => action(value),
  });
  const snoozed = post.alert?.snoozedUntil && Date.parse(post.alert.snoozedUntil) > now;
  // An agent's request past the muting can only be acknowledged.
  const changes = canManage && post.alert?.requiresAcknowledgment !== true;
  const actions = [
    { id: "copy", label: "Copy", run: () => copyTextWithHaptic(`${post.title}\n${post.body}`) },
    ...(changes
      ? [
          ...(post.acknowledgedAt
            ? [set("Undo acknowledge", { type: "unacknowledge" })]
            : acknowledges
              ? []
              : [set("Acknowledge", { type: "acknowledge" })]),
          post.flagged ? set("Undo flag", { type: "unflag" }) : set("Flag", { type: "flag" }),
          ...(post.alert
            ? [
                post.alert.dismissedAt
                  ? set("Restore", { type: "restore" })
                  : set("Dismiss", { type: "dismiss" }),
                snoozed
                  ? set("Unsnooze", { type: "unsnooze" })
                  : { id: "snooze", label: "Snooze", run: onSnooze },
              ]
            : []),
          {
            id: "delete",
            label: "Delete post",
            run: () =>
              Alert.alert("Delete post?", `“${post.title}” will be deleted permanently.`, [
                { text: "Cancel", style: "cancel" },
                { text: "Delete", style: "destructive", onPress: () => action({ type: "delete" }) },
              ]),
          },
        ]
      : []),
  ];
  return (
    <Menu
      actions={actions.map(({ id, label }) => ({ id, title: label }))}
      // The post can change while its menu is open; an action it no longer offers does nothing.
      onPressAction={({ nativeEvent }) => actions.find(({ id }) => id === nativeEvent.event)?.run()}
      accessible
      accessibilityRole="button"
      accessibilityLabel={`Actions for ${post.title}`}
    >
      <View className="-my-3 -mr-3 h-11 w-11 items-center justify-center">
        <SymbolView name="ellipsis" size={17} tintColorClassName="accent-foreground-muted" />
      </View>
    </Menu>
  );
}
