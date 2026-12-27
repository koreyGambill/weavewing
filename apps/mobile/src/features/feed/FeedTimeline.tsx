import { LegendList } from "@legendapp/list/react-native";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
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
import { AsyncResult, Atom } from "effect/reactivity";
import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Alert, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppText as Text } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import { Button } from "../../components/ui/Button";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { useNowAfter, useNowMinuteMs } from "../../lib/clock";
import { useThreadShell } from "../../state/entities";
import { feedPosts } from "../../state/feed";
import { INBOX_SNOOZE_PRESETS, type InboxThreadTarget } from "../inbox/inbox.logic";
import { FeedPostBody } from "./FeedPostBody";
import { confirmFeedDestination, revealFeedLinkControls } from "./openFeedLink";
import {
  feedFilterOptions,
  nextSnoozeWake,
  postMatchesFeedFilter,
  type FeedFilter,
} from "./feed.logic";
import { updateFeed } from "./updateFeed";
import { feedPostRepeatLabel, feedPostSender } from "./feedLabels";

import { feedNewDivider, mergeFeedPages, reconcileFeedHead } from "./feedScrollback";

type PostAction = Extract<ChannelDispatchInput, { type: "channel.post-action" }>["action"];

interface TimelineProps {
  navigation?: ReactNode;
  channel: Channel;
  environmentId: EnvironmentId;
  canManage: boolean;
  onThread: (target: InboxThreadTarget) => void;
}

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

export function FeedTimeline(props: TimelineProps) {
  const [filter, setFilter] = useState<FeedFilter>("all");
  const [readThrough] = useState(props.channel.readThroughPostId);
  const filters = feedFilterOptions(props.channel, filter);
  const filterLabel = filters.find(({ value }) => value === filter)?.label;
  const controls = (
    <>
      {props.navigation}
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
  return (
    <TimelineList
      key={filter}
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
  onThread,
  filter,
  readThrough,
}: TimelineProps & {
  controls: ReactNode;
  guidance: ReactNode;
  filter: FeedFilter;
  readThrough: number | null | undefined;
}) {
  const [cursors, setCursors] = useState<readonly number[]>([]);
  const [listVersion, setListVersion] = useState(0);
  const registry = useContext(RegistryContext);
  const revision = channel.postsRevision ?? channel.latestPostAt;
  const lastRevision = useRef(revision);
  const [atBottom, setAtBottom] = useState(true);
  const insets = useSafeAreaInsets();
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
  const newest = posts[0]?.id;
  const unread =
    filter === "all" &&
    atBottom &&
    !gap &&
    window !== null &&
    canManage &&
    newest !== undefined &&
    newest > (channel.readThroughPostId ?? 0)
      ? newest
      : null;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- persist the read position while the newest post is visible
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
  const latest = () => {
    if (head) setSettled(reconcileFeedHead(null, head, true));
    setCursors([]);
    setAtBottom(true);
    setListVersion((previous) => previous + 1);
  };
  // Laid out like FitSheet with a footer: the list's automatic inset clears the translucent iOS
  // header, and the controls stay pinned below it, where a list scrolled to its end opens.
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <LegendList
        key={listVersion}
        renderScrollComponent={NativeScrollView}
        initialScrollAtEnd
        maintainScrollAtEnd
        alignItemsAtEnd
        estimatedItemSize={150}
        contentInsetAdjustmentBehavior="automatic"
        style={{ flex: 1 }}
        contentContainerClassName="gap-3 px-4 py-3"
        maintainVisibleContentPosition
        data={[...posts].reverse()}
        extraData={{ expanded, firstUnread, canManage, now }}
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
            ) : cursor != null && !lastPage.result.waiting ? (
              <Button label="Load older posts" onPress={loadOlder} />
            ) : null}
          </View>
        }
        ListEmptyComponent={
          <Text className="text-foreground-secondary">
            {AsyncResult.isFailure(headResult) ||
            pages.some(({ result }) => AsyncResult.isFailure(result))
              ? "Could not load posts."
              : AsyncResult.isInitial(headResult) ||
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
          const action = (value: PostAction) =>
            void updateFeed(environmentId, {
              type: "channel.post-action",
              channelId: channel.id,
              postId: post.id,
              action: value,
            }).then((ok) => {
              if (ok) {
                registry.refresh(headAtom);
                for (const { atom } of pages) registry.refresh(atom);
              }
            });
          const long = post.body.length > 800 || post.body.split("\n").length > 12;
          const full = expanded.has(post.id);
          const toggle = () =>
            setExpanded((previous) => {
              const next = new Set(previous);
              if (next.has(post.id)) next.delete(post.id);
              else next.add(post.id);
              return next;
            });
          const destination = parseFeedDestination(post.link);
          const linkLabel = post.linkLabel ?? "Open link";
          const openThread = post.alert?.threadId ? ThreadId.make(post.alert.threadId) : null;
          return (
            <View className="gap-2">
              {!older || day(older) !== day(post) ? (
                <Text className="text-center text-foreground-secondary">{day(post)}</Text>
              ) : null}
              {post.id === firstUnread ? (
                <Text className="border-b border-primary text-center text-primary-text">New</Text>
              ) : null}
              <View className="gap-2 rounded-xl bg-secondary p-3">
                <PostMetadata
                  post={post}
                  channel={channel}
                  environmentId={environmentId}
                  now={now}
                />
                <Text selectable className="font-weave-medium">
                  {post.title}
                </Text>
                {post.reminder && openThread ? (
                  <SavedMessage
                    environmentId={environmentId}
                    threadId={openThread}
                    excerpt={post.reminder.excerpt}
                  />
                ) : null}
                {post.body ? <FeedPostBody body={post.body} collapsed={long && !full} /> : null}
                {long ? (
                  <Button
                    label={full ? "Show less" : "Show full"}
                    size="compact"
                    tone="text"
                    onPress={toggle}
                  />
                ) : null}
                <View className="flex-row flex-wrap gap-1">
                  <Button
                    label="Copy"
                    size="compact"
                    tone="text"
                    onPress={() => copyTextWithHaptic(`${post.title}\n${post.body}`)}
                  />
                  {destination ? (
                    <Pressable
                      accessibilityRole="link"
                      accessibilityLabel={`${destination.host}, ${revealFeedLinkControls(linkLabel)}`}
                      onPress={() => confirmFeedDestination(destination)}
                      className="max-w-full self-start rounded-xl px-3 py-1.5 active:opacity-70"
                    >
                      <Text className="font-weave-medium text-primary-text">
                        {destination.host}
                      </Text>
                      <Text numberOfLines={1} className="text-sm text-foreground-secondary">
                        {revealFeedLinkControls(linkLabel)}
                      </Text>
                    </Pressable>
                  ) : null}
                  {openThread ? (
                    <Button
                      label={post.reminder ? "Open message" : "Open thread"}
                      size="compact"
                      tone="text"
                      onPress={() =>
                        onThread({
                          environmentId,
                          threadId: openThread,
                          ...(post.reminder ? { messageId: post.reminder.messageId } : {}),
                        })
                      }
                    />
                  ) : null}
                  {canManage ? (
                    <PostActions key={post.id} post={post} now={now} action={action} />
                  ) : null}
                </View>
              </View>
            </View>
          );
        }}
      />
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
        {controls}
      </View>
    </View>
  );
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
  const threadId = override ? post.alert?.threadId : null;
  const shell = useThreadShell(
    threadId ? scopeThreadRef(environmentId, ThreadId.make(threadId)) : null,
  );
  return (
    <Text className="text-sm text-foreground-secondary">
      {[
        override ? shell?.title.trim() || "Agent" : feedPostSender(post),
        new Date(post.createdAt).toLocaleTimeString([], {
          hour: "numeric",
          minute: "2-digit",
        }),
        { none: null, ok: "Passed", warn: "Warning", fail: "Failed" }[post.outcome],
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
  );
}

function PostActions({
  post,
  now,
  action,
}: {
  post: ChannelPost;
  now: number;
  action: (value: PostAction) => void;
}) {
  const [choosingSnooze, setChoosingSnooze] = useState(false);
  const items: { label: string; value: PostAction }[] = [
    {
      label: post.acknowledgedAt ? "Undo acknowledge" : "Acknowledge",
      value: { type: post.acknowledgedAt ? "unacknowledge" : "acknowledge" },
    },
    {
      label: post.flagged ? "Undo flag" : "Flag",
      value: { type: post.flagged ? "unflag" : "flag" },
    },
  ];
  if (post.alert) {
    items.push({
      label: post.alert.dismissedAt ? "Restore" : "Dismiss",
      value: { type: post.alert.dismissedAt ? "restore" : "dismiss" },
    });
  }
  const snoozed = post.alert?.snoozedUntil && Date.parse(post.alert.snoozedUntil) > now;
  const actions = [
    ...items.map(({ label, value }) => ({ label, run: () => action(value) })),
    ...(post.alert
      ? [
          snoozed
            ? { label: "Unsnooze", run: () => action({ type: "unsnooze" }) }
            : { label: "Snooze", run: () => setChoosingSnooze(true) },
        ]
      : []),
    {
      label: "Delete post",
      run: () =>
        Alert.alert("Delete post?", `“${post.title}” will be deleted permanently.`, [
          { text: "Cancel", style: "cancel" },
          { text: "Delete", style: "destructive", onPress: () => action({ type: "delete" }) },
        ]),
    },
  ];
  if (post.alert?.requiresAcknowledgment) {
    return post.acknowledgedAt ? null : (
      <Button label="Acknowledge" size="compact" onPress={() => action({ type: "acknowledge" })} />
    );
  }
  if (choosingSnooze) {
    const presets = resolveSnoozePresets(new Date(now), { presets: INBOX_SNOOZE_PRESETS });
    return (
      <View className="flex-row flex-wrap gap-1">
        {presets.map((preset) => (
          <Button
            key={preset.id}
            label={preset.label}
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
    );
  }
  return (
    <Menu
      actions={actions.map(({ label }, index) => ({ id: String(index), title: label }))}
      onPressAction={({ nativeEvent }) => actions[Number(nativeEvent.event)]?.run()}
      accessible
      accessibilityRole="button"
      accessibilityLabel={`Actions for ${post.title}`}
    >
      <Text className="min-h-11 px-4 py-2 text-primary-text">Actions</Text>
    </Menu>
  );
}
