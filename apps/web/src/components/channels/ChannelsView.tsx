import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useChannelScrollback } from "./useChannelScrollback";
import { minuteTickMs } from "@weave/client-runtime/clock";
import { channelMarkdownPreview } from "./channelMarkdownPreview";
import { isChannelPostSnoozed } from "./channelPostState";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import type { ViewCountProps } from "../../views/ViewCount";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useAtomValue } from "@effect/atom-react";
import {
  ThreadId,
  type ChannelDispatchInput,
  type ChannelPost,
  type ChannelPostInput,
  type ScopedThreadRef,
} from "@weave/contracts";
import { resolveSnoozePresets } from "@weave/client-runtime/state/thread-settled";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { useOpenThread } from "../ThreadOpenLink";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { createContext, memo, useContext, useRef, useState } from "react";

import {
  channelBellAttentionAtom,
  channelDispatch,
  channelPost,
  channelPosts,
  channelsAtom,
} from "../../state/channels";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  BellOffIcon,
  CalendarClockIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  FlagIcon,
  GlobeIcon,
  UserIcon,
  BotIcon,
  BellIcon,
  EllipsisIcon,
  MilestoneIcon,
  TargetIcon,
  XIcon,
} from "lucide-react";
import { openChannels, useChannelRail, useChannelSelection } from "./channelNavigation";
import ChatMarkdown from "../ChatMarkdown";
import {
  SideToolEmpty,
  SideToolStrip,
  SideToolTime,
  SideToolUtcToggle,
  formatSideToolDay,
  useSideToolPreferences,
} from "../SideToolFrame";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { useSideAreaThreadRef } from "../threadToolsHost";
import { useThreadShell, useThreadTitles } from "../../state/entities";
import { scheduledTaskTitlesByEnvironmentAtom } from "../../state/scheduledTasks";
import { channelSender, channelSenderThread } from "./channelSender";
import { ChannelSettings, ConfirmDelete, ChannelWriteDialog } from "./ChannelSettings";
import { FeedLinkDialog } from "./FeedLinkDialog";
import { parseFeedDestination, type FeedDestination } from "@weave/shared/feedLinkDestination";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { ThreadTitle } from "../ThreadTitle";
import { toastManager } from "../ui/toast";
import { reportGroupMutation } from "../sidebar/useGroupMutation";

type Entry = Atom.Type<typeof channelsAtom>[number];
type PostAction = Extract<ChannelDispatchInput, { type: "channel.post-action" }>["action"];
const PAGE_SIZE = 50;

type Filter = "all" | "unacknowledged" | "flagged" | "snoozed" | "dismissed";

const EVENT_KINDS = {
  "goal-finished": { label: "Goal finished", Icon: TargetIcon },
  "initiative-done": { label: "Initiative done", Icon: MilestoneIcon },
} as const;

function alertCountLabel(count: number): string {
  return `${count} unacknowledged ${count === 1 ? "alert" : "alerts"}`;
}

function ChannelName({ entry, qualified = false }: { entry: Entry; qualified?: boolean }) {
  const { channel } = entry;
  const urgent = channel.unacknowledgedAlerts?.urgent ?? 0;
  const alerts = urgent + (channel.unacknowledgedAlerts?.important ?? 0);
  const pending = alerts || (channel.settings.mustAcknowledge ? channel.unacknowledgedCount : 0);
  const muted = channel.settings.unreadDot === "muted";
  const unread = muted ? 0 : channel.unreadCount;
  return (
    <>
      <span
        className={`min-w-0 flex-1 whitespace-normal text-start wrap-anywhere ${unread ? "font-semibold" : ""}`}
      >
        {qualified ? entry.label : channel.name}
      </span>
      {muted ? (
        <>
          <BellOffIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
          <span className="sr-only">Muted</span>
        </>
      ) : null}
      {unread > 0 ? (
        <span className="shrink-0 tabular-nums text-muted-foreground">
          {unread}
          <span className="sr-only"> unread</span>
        </span>
      ) : null}
      {pending > 0 ? (
        <span
          className={`shrink-0 tabular-nums ${urgent ? "text-destructive-foreground" : "text-warning-foreground"}`}
        >
          <span aria-hidden>{pending}</span>
          <span className="sr-only">
            {alerts
              ? alertCountLabel(alerts)
              : `${pending} unacknowledged ${pending === 1 ? "post" : "posts"}`}
          </span>
        </span>
      ) : null}
    </>
  );
}

/** Shows eligible channel attention in the rail, picker and overflow menu. */
export function ChannelsMark({ mark }: Pick<ViewCountProps, "mark">) {
  const { alerts, pendingPosts, unreadPosts } = useAtomValue(channelBellAttentionAtom);
  const total = alerts + pendingPosts;
  if (!total && !unreadPosts) return null;
  const amount = total > 99 ? "99+" : total;
  const label =
    total === 1
      ? "1 post needs acknowledgment"
      : total
        ? `${total} posts need acknowledgment`
        : "Unread channel posts";
  if (!mark) return <MenuItemDetail>{total ? amount : label}</MenuItemDetail>;
  const dot = mark === "dot" || !total;
  const color = alerts ? "bg-destructive" : "bg-muted-foreground";
  return (
    <>
      <span className="sr-only">{label}</span>
      {dot ? (
        <span
          aria-hidden
          data-view-mark
          className={`pointer-events-none absolute -right-1 -top-1 size-2 rounded-full ring-2 ring-background ${color}`}
        />
      ) : (
        <span
          aria-hidden
          data-view-mark
          className={`pointer-events-none absolute -right-2 -top-2 rounded-full px-1 text-3xs ring-2 ring-background ${alerts ? "bg-destructive text-white" : "bg-muted-foreground/20 text-foreground"}`}
        >
          {amount}
        </span>
      )}
    </>
  );
}

/** The thread on screen beside the Feed, where a confirmed pull request link may open. */
const FeedThreadContext = createContext<ScopedThreadRef | null>(null);

/** Hosts the selected channel and its scrollback in the side tool. */
export function ChannelsView({ threadRef = null }: { threadRef?: ScopedThreadRef | null }) {
  const entries = useAtomValue(channelsAtom);
  const { key, alertEnvironment, notificationId, postId } = useChannelSelection();
  const entry = alertEnvironment
    ? entries.find(
        (item) => item.channel.kind === "alerts" && item.environmentId === alertEnvironment,
      )
    : (entries.find((item) => item.key === key) ?? entries[0]);
  if (!entry) return <SideToolEmpty>No channels available.</SideToolEmpty>;
  return (
    <FeedThreadContext value={threadRef}>
      <ChannelFeed
        key={entry.key}
        entry={entry}
        entries={entries}
        notificationId={notificationId}
        postId={postId}
      />
    </FeedThreadContext>
  );
}

function ChannelFeed({
  entry,
  entries,
  notificationId,
  postId,
}: {
  entry: Entry;
  entries: readonly Entry[];
  notificationId: string | null;
  postId: number | null;
}) {
  const { environmentId, channel } = entry;
  const guidance = channel.settings.guidance;
  const [filter, setFilter] = useState<Filter>("all");
  // This thread follows the side area's thread and combines with the other filters.
  const [thisThread, setThisThread] = useState(false);
  const sideThread = useSideAreaThreadRef();
  const besideThread = sideThread?.environmentId === environmentId ? sideThread : null;
  const besideTitle = useThreadShell(besideThread)?.title ?? "This thread";
  // With no thread beside the Feed the switch has nothing to follow, so it turns off.
  if (thisThread && besideThread === null) setThisThread(false);
  const threadFilter = thisThread && besideThread ? besideThread.threadId : null;
  const narrowed = filter !== "all" || threadFilter !== null;
  const postFilters = {
    ...(filter === "unacknowledged"
      ? { unacknowledged: true }
      : filter === "flagged"
        ? { flagged: true }
        : {}),
    ...(threadFilter === null ? {} : { threadId: threadFilter }),
  };
  const target = {
    environmentId,
    input: { channelId: channel.id, ...postFilters, limit: PAGE_SIZE },
  };
  const result = useAtomValue(channelPosts(target));
  const readPosts = useAtomQueryRunner(channelPosts);
  const canWrite = useAtomValue(channelDispatch.permissionAtom(environmentId));
  const dispatch = useAtomCommand(channelDispatch, { reportFailure: false });
  const publish = useAtomCommand(channelPost, { reportFailure: false });
  const [publishedIds, setPublishedIds] = useState<ReadonlySet<number>>(() => new Set());
  const [posting, setPosting] = useState(false);
  const canPost = useAtomValue(channelPost.permissionAtom(environmentId));
  const [writeDialog, setWriteDialog] = useState<"create" | "post" | null>(null);
  const utc = useSideToolPreferences((state) => state.utc);
  const setUtc = useSideToolPreferences((state) => state.setUtc);
  const [search, setSearch] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [readThrough] = useState(channel.readThroughPostId ?? null);
  const lastMarkedPostId = useRef(readThrough ?? 0);
  const latest = AsyncResult.getOrElse(result, () => null);
  const latestId = latest?.posts[0]?.id;
  const mutate = async (input: ChannelDispatchInput) => {
    const answer = await dispatch({ environmentId, input });
    reportGroupMutation(answer, "Could not update channel");
    return answer._tag === "Success";
  };

  const markRead = useStableCallback((target: number | undefined) => {
    if (
      !canWrite ||
      target === undefined ||
      target <= Math.max(lastMarkedPostId.current, channel.readThroughPostId ?? 0)
    )
      return;
    const previous = lastMarkedPostId.current;
    lastMarkedPostId.current = target;
    void mutate({ type: "channel.mark-read", channelId: channel.id, postId: target }).then((ok) => {
      if (!ok && lastMarkedPostId.current === target) lastMarkedPostId.current = previous;
    });
  });

  const markAllRead = async () => {
    if (!narrowed) {
      markRead(latestId);
      return;
    }
    const page = await readPosts({ environmentId, input: { channelId: channel.id, limit: 1 } });
    if (page._tag === "Success") markRead(page.value.posts[0]?.id);
  };

  const showingPost = notificationId !== null || postId !== null;
  const onRead = useStableCallback((id: number | undefined) => {
    if (latest && !narrowed && !search.trim()) markRead(id);
  });
  const {
    posts,
    viewport,
    onScroll,
    loadOlder,
    returnToLatest,
    gap,
    hasOlder,
    isLoading,
    loadFailed,
  } = useChannelScrollback({
    target,
    latest,
    active: !showingPost,
    searching: Boolean(search.trim()),
    revision: channel.postsRevision ?? channel.latestPostAt,
    onRead,
  });

  const submitChannel = async (name: string) => {
    const result = await dispatch({ environmentId, input: { type: "channel.create", name } });
    if (result._tag === "Success") {
      const created = await Effect.runPromise(
        AtomRegistry.toStream(appAtomRegistry, channelsAtom).pipe(
          Stream.map((entries) =>
            entries.find(
              (item) => item.environmentId === environmentId && item.channel.name === name,
            ),
          ),
          Stream.filter((item): item is Entry => item !== undefined),
          Stream.runHead,
          Effect.timeoutOption("5 seconds"),
          Effect.map(Option.flatten),
        ),
      );
      if (Option.isSome(created)) {
        useChannelSelection.setState({
          key: created.value.key,
          alertEnvironment: null,
          notificationId: null,
          postId: null,
        });
      }
    }
    return result;
  };

  const submitPost = async (
    title: string,
    body: string,
    importance: ChannelPostInput["importance"],
  ) => {
    setPosting(true);
    const result = await publish({
      environmentId,
      input: { name: channel.name, title, body, ...(importance ? { importance } : {}) },
    });
    if (result._tag === "Success") {
      const id = result.value.id;
      setPublishedIds((current) => new Set([...current, id]));
    }
    setPosting(false);
    return result;
  };

  // Without required acknowledgment every post is unacknowledged, so the filter selects nothing.
  const filters = [
    { value: "all", label: "All posts" },
    ...(channel.settings.mustAcknowledge || filter === "unacknowledged"
      ? ([{ value: "unacknowledged", label: "Unacknowledged" }] as const)
      : []),
    { value: "flagged", label: "Flagged" },
    ...(channel.kind === "alerts"
      ? ([
          { value: "snoozed", label: "Snoozed" },
          { value: "dismissed", label: "Dismissed" },
        ] as const)
      : []),
  ] as const;

  const machines = new Map<Entry["environmentId"], Entry[]>();
  for (const item of entries) {
    const group = machines.get(item.environmentId);
    if (group) group.push(item);
    else machines.set(item.environmentId, [item]);
  }
  const selectChannel = (item: Entry) =>
    useChannelSelection.setState({
      key: item.key,
      alertEnvironment: null,
      notificationId: null,
      postId: null,
    });

  return (
    <section aria-label="Feed" className="@container/side-tool flex min-h-0 min-w-0 flex-1">
      <nav
        aria-label="Channel list"
        className="hidden w-36 shrink-0 border-r @min-[480px]/side-tool:block"
      >
        <ScrollArea scrollFade scrollFadePadding={false} viewportTabIndex={-1}>
          <div className="p-1">
            {[...machines].map(([machine, items]) => (
              <div key={machine} className="grid grid-cols-[minmax(0,1fr)]">
                {items[0]?.machineLabel ? (
                  <div className="px-2 pt-2 pb-1 text-xs text-muted-foreground wrap-anywhere">
                    {items[0].machineLabel}
                  </div>
                ) : null}
                {items.map((item) => (
                  <Button
                    key={item.key}
                    size="sm-multiline"
                    variant="ghost-toggle"
                    aria-pressed={item.key === entry.key}
                    onClick={() => selectChannel(item)}
                  >
                    <ChannelName entry={item} />
                  </Button>
                ))}
              </div>
            ))}
          </div>
        </ScrollArea>
      </nav>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="grid shrink-0 grid-cols-[minmax(0,1fr)] border-b px-2 py-1 @min-[480px]/side-tool:hidden">
          <Menu>
            <MenuTrigger render={<Button variant="ghost" size="sm-multiline" />}>
              <span className="sr-only">Switch channel: </span>
              <ChannelName entry={entry} qualified />
              <ChevronDownIcon aria-hidden />
            </MenuTrigger>
            <MenuPopup align="start">
              {[...machines].map(([machine, items]) => (
                <MenuGroup key={machine}>
                  {items[0]?.machineLabel ? (
                    <MenuGroupLabel className="wrap-anywhere">
                      {items[0].machineLabel}
                    </MenuGroupLabel>
                  ) : null}
                  {items.map((item) => (
                    <MenuItem
                      key={item.key}
                      aria-current={item.key === entry.key ? "true" : undefined}
                      onClick={() => selectChannel(item)}
                    >
                      <ChannelName entry={item} />
                      {item.key === entry.key ? <CheckIcon aria-hidden /> : null}
                    </MenuItem>
                  ))}
                </MenuGroup>
              ))}
            </MenuPopup>
          </Menu>
        </div>
        <SideToolStrip
          name="Feed"
          search={{ value: search, onChange: setSearch, label: "Search posts" }}
          filter={
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label="Filter posts"
                    aria-description={filters.find(({ value }) => value === filter)?.label}
                  />
                }
              >
                Filter
                {narrowed ? (
                  <span aria-hidden className="size-1.5 rounded-full bg-primary" />
                ) : null}
              </MenuTrigger>
              <MenuPopup>
                <MenuRadioGroup
                  value={filter}
                  onValueChange={(value) => {
                    const next = filters.find((item) => item.value === value);
                    if (!next) return;
                    if (next.value === filter) return;
                    setFilter(next.value);
                  }}
                >
                  {filters.map(({ value, label }) => (
                    <MenuRadioItem key={value} value={value} closeOnClick>
                      {label}
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
                <MenuSeparator />
                <MenuCheckboxItem
                  checked={threadFilter !== null}
                  disabled={besideThread === null}
                  closeOnClick
                  onCheckedChange={(checked) => {
                    setThisThread(checked);
                  }}
                >
                  Only this thread
                  {besideThread ? (
                    <MenuItemDetail>
                      <ThreadTitle thread={besideThread}>{besideTitle}</ThreadTitle>
                    </MenuItemDetail>
                  ) : null}
                </MenuCheckboxItem>
              </MenuPopup>
            </Menu>
          }
          actions={
            <>
              <SideToolUtcToggle utc={utc} onChange={setUtc} />
              {canWrite || canPost ? (
                <Menu>
                  <MenuTrigger render={<Button size="sm" variant="ghost" />}>Actions</MenuTrigger>
                  <MenuPopup>
                    {canWrite ? (
                      <MenuItem
                        disabled={!narrowed && !latestId}
                        onClick={() => void markAllRead()}
                      >
                        Mark all read
                      </MenuItem>
                    ) : null}
                    {canWrite ? (
                      <MenuItem onClick={() => setWriteDialog("create")}>New channel</MenuItem>
                    ) : null}
                    {canPost ? (
                      <MenuItem onClick={() => setWriteDialog("post")}>New post</MenuItem>
                    ) : null}
                  </MenuPopup>
                </Menu>
              ) : null}
              {canWrite ? (
                <Button size="sm" variant="ghost" onClick={() => setSettingsOpen(true)}>
                  Settings
                </Button>
              ) : null}
            </>
          }
          overflowActions={
            <>
              {canWrite ? (
                <MenuItem disabled={!narrowed && !latestId} onClick={() => void markAllRead()}>
                  Mark all read
                </MenuItem>
              ) : null}
              {canWrite ? (
                <MenuItem onClick={() => setSettingsOpen(true)}>Settings</MenuItem>
              ) : null}
              {canWrite ? (
                <MenuItem onClick={() => setWriteDialog("create")}>New channel</MenuItem>
              ) : null}
              {canPost ? (
                <MenuItem onClick={() => setWriteDialog("post")}>New post</MenuItem>
              ) : null}
              <MenuItem onClick={() => setUtc(!utc)}>
                {utc ? "Show local time" : "Show UTC"}
              </MenuItem>
            </>
          }
        />
        {threadFilter !== null ? (
          <div className="flex min-w-0 shrink-0 border-b px-2 py-1">
            <Badge
              variant="info-outline"
              size="control"
              className="max-w-full min-w-0"
              aria-label={`Showing only ${besideTitle}. Show all threads`}
              render={<button type="button" />}
              onClick={() => {
                setThisThread(false);
              }}
            >
              <ThreadTitle thread={besideThread}>This thread: {besideTitle}</ThreadTitle>
              <XIcon aria-hidden />
            </Badge>
          </div>
        ) : null}
        {guidance ? (
          <p
            aria-label="Guidance for agents"
            className="shrink-0 border-b bg-background px-3 py-2 text-xs text-muted-foreground wrap-anywhere"
          >
            {guidance}
          </p>
        ) : null}
        {showingPost ? (
          <ChannelPostTarget
            entry={entry}
            notificationId={notificationId}
            postId={postId}
            canWrite={canWrite}
            markRead={markRead}
            mutate={mutate}
            utc={utc}
          />
        ) : (
          <>
            <div
              ref={viewport}
              aria-label="Channel scrollback"
              className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto [overflow-anchor:none]"
              onScroll={(event) => onScroll(event.currentTarget)}
            >
              {/* Loading keeps the button's slot so the rows the reader is anchored to stay put. */}
              {isLoading || (latest && hasOlder && !search.trim()) ? (
                <Button size="sm" variant="ghost" disabled={isLoading} onClick={loadOlder}>
                  {isLoading
                    ? "Loading older posts…"
                    : loadFailed
                      ? "Retry loading older posts"
                      : "Load older posts"}
                </Button>
              ) : null}
              {latest ? (
                posts.length === 0 ? (
                  <>
                    <SideToolEmpty>
                      {threadFilter !== null && filter === "all" && !search.trim()
                        ? `Nothing about ${besideTitle} in ${channel.name}.`
                        : narrowed || search.trim()
                          ? "No posts match this view."
                          : channel.kind === "alerts"
                            ? "No alerts in this view."
                            : "No posts in this channel yet."}
                    </SideToolEmpty>
                    {threadFilter !== null ? (
                      <div className="flex justify-center px-2">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setThisThread(false);
                          }}
                        >
                          Show all threads
                        </Button>
                      </div>
                    ) : canPost && filter === "all" && !search.trim() ? (
                      <div className="flex justify-center px-2">
                        <Button size="sm" variant="outline" onClick={() => setWriteDialog("post")}>
                          New post
                        </Button>
                      </div>
                    ) : null}
                  </>
                ) : (
                  <PostList
                    entry={entry}
                    posts={posts}
                    filter={filter}
                    utc={utc}
                    search={search}
                    readThrough={readThrough}
                    publishedIds={publishedIds}
                    showNew={!posting}
                    hasOlder={hasOlder || isLoading}
                    canWrite={canWrite}
                    mutate={mutate}
                  />
                )
              ) : (
                <SideToolEmpty>
                  {AsyncResult.isFailure(result) ? "Could not load posts." : "Loading posts…"}
                </SideToolEmpty>
              )}
            </div>
            {gap ? (
              <div className="shrink-0 border-t px-2 py-1">
                <Button size="sm" variant="ghost" onClick={returnToLatest}>
                  New posts, back to latest
                </Button>
              </div>
            ) : null}
          </>
        )}
      </div>
      {writeDialog ? (
        <ChannelWriteDialog
          mode={writeDialog}
          alerts={channel.kind === "alerts"}
          close={() => setWriteDialog(null)}
          submit={(title, body, importance) =>
            writeDialog === "create" ? submitChannel(title) : submitPost(title, body, importance)
          }
        />
      ) : null}
      {settingsOpen ? (
        <ChannelSettings
          environmentId={environmentId}
          channel={channel}
          mutate={mutate}
          close={() => setSettingsOpen(false)}
        />
      ) : null}
    </section>
  );
}

type PostListProps = {
  entry: Entry;
  filter: Filter;
  utc: boolean;
  search: string;
  canWrite: boolean;
  mutate: (input: ChannelDispatchInput) => Promise<boolean>;
};

function PostList({
  posts,
  readThrough,
  hasOlder = false,
  publishedIds,
  showNew = true,
  ...props
}: PostListProps & {
  posts: readonly ChannelPost[];
  readThrough?: number | null;
  hasOlder?: boolean;
  publishedIds?: ReadonlySet<number>;
  showNew?: boolean;
}) {
  const query = props.search.trim().toLowerCase();
  const now = minuteTickMs(useNowMinute());
  const visible = posts
    .filter((post) => {
      if (query && !`${post.title}\n${post.body}`.toLowerCase().includes(query)) return false;
      if (props.filter === "dismissed") return !!post.alert?.dismissedAt;
      if (post.alert?.dismissedAt) return false;
      const snoozed = isChannelPostSnoozed(post, now);
      if (props.filter === "snoozed") return snoozed;
      if (snoozed) return false;
      if (props.filter === "flagged") return post.flagged;
      if (props.filter === "unacknowledged")
        return props.entry.channel.settings.mustAcknowledge && post.acknowledgedAt === null;
      return true;
    })
    .toReversed();
  const environmentId = props.entry.environmentId;
  const senderThreads = visible.flatMap((post) => {
    const thread = channelSenderThread(post.author, environmentId);
    return thread ? [thread] : [];
  });
  const threadTitles = useThreadTitles(senderThreads);
  const taskTitles = useAtomValue(scheduledTaskTitlesByEnvironmentAtom);
  if (visible.length === 0) return <SideToolEmpty>No posts match this view.</SideToolEmpty>;
  const days = visible.map((post) => {
    const date = new Date(post.createdAt);
    const label = formatSideToolDay(date, props.utc);
    const key = !label ? "" : props.utc ? date.toISOString().slice(0, 10) : date.toDateString();
    return { label, key };
  });
  const newId =
    showNew &&
    readThrough !== undefined &&
    (!hasOlder || posts.some((post) => post.id <= (readThrough ?? 0)))
      ? visible.find((post) => post.id > (readThrough ?? 0) && !publishedIds?.has(post.id))?.id
      : undefined;
  return visible.map((post, index) => {
    const sender = channelSender(
      post.author,
      environmentId,
      threadTitles,
      taskTitles,
      post.postedThrough,
    );
    return (
      <div key={post.id} data-channel-post={post.id} className="min-w-0">
        {days[index]?.label && days[index]?.key !== days[index - 1]?.key ? (
          <div className="border-b px-3 py-1 text-xs text-muted-foreground">
            {days[index]?.label}
          </div>
        ) : null}
        {post.id === newId ? <NewLine /> : null}
        <PostMessage
          environmentId={props.entry.environmentId}
          channelId={props.entry.channel.id}
          mustAcknowledge={props.entry.channel.settings.mustAcknowledge}
          canWrite={props.canWrite}
          mutate={props.mutate}
          post={post}
          senderName={sender.name}
          senderKind={sender.kind}
          senderId={sender.id}
          snoozed={isChannelPostSnoozed(post, now)}
        />
      </div>
    );
  });
}

function NewLine() {
  return <div className="border-t border-warning px-3 text-xs text-warning-foreground">New</div>;
}

function ChannelPostTarget({
  entry,
  notificationId,
  postId,
  canWrite,
  markRead,
  mutate,
  utc,
}: Pick<PostListProps, "entry" | "canWrite" | "mutate" | "utc"> & {
  notificationId: string | null;
  postId: number | null;
  markRead: (id: number | undefined) => void;
}) {
  const result = useAtomValue(
    channelPosts({
      environmentId: entry.environmentId,
      input: {
        channelId: entry.channel.id,
        ...(notificationId !== null ? { notificationId } : postId !== null ? { postId } : {}),
        limit: 1,
      },
    }),
  );
  const page = AsyncResult.getOrElse(result, () => null);
  const post = page?.posts[0];
  const now = minuteTickMs(useNowMinute());
  return (
    <div
      className="min-h-0 flex-1 overflow-auto"
      ref={(node) => {
        if (node && entry.channel.kind === "feed") markRead(post?.id);
      }}
    >
      <Button size="sm" variant="ghost" onClick={() => openChannels(entry.key)}>
        Back to feed
      </Button>
      {post ? (
        <PostList
          entry={entry}
          posts={[post]}
          filter={
            post.alert?.dismissedAt
              ? "dismissed"
              : isChannelPostSnoozed(post, now)
                ? "snoozed"
                : "all"
          }
          search=""
          utc={utc}
          canWrite={canWrite}
          mutate={mutate}
        />
      ) : (
        <SideToolEmpty>
          {AsyncResult.isFailure(result)
            ? "Could not load post."
            : page
              ? "This post is unavailable."
              : "Loading post…"}
        </SideToolEmpty>
      )}
    </div>
  );
}

// Takes channel fields rather than the entry, which each channel list update replaces.
const PostMessage = memo(function PostMessage({
  environmentId,
  channelId,
  mustAcknowledge,
  post,
  senderName,
  senderKind,
  senderId,
  snoozed,
  canWrite,
  mutate,
}: Pick<PostListProps, "canWrite" | "mutate"> & {
  environmentId: Entry["environmentId"];
  channelId: Entry["channel"]["id"];
  mustAcknowledge: boolean;
  post: ChannelPost;
  senderName: string;
  senderKind: ReturnType<typeof channelSender>["kind"];
  senderId: string | null;
  snoozed: boolean;
}) {
  const preview = channelMarkdownPreview(post.body);
  const longPost = preview !== post.body;
  const [collapsed, setCollapsed] = useState(longPost);
  const showPreview = collapsed && longPost;
  const [deleting, setDeleting] = useState(false);
  const [linkPrompt, setLinkPrompt] = useState<FeedDestination | null>(null);
  const feedThread = useContext(FeedThreadContext);
  const [presets, setPresets] = useState<ReturnType<typeof resolveSnoozePresets>>([]);
  const { copyToClipboard } = useCopyToClipboard<"post" | "sender">({
    target: "post",
    onCopy: (kind) =>
      toastManager.add({
        type: "success",
        title: kind === "sender" ? "Copied sender ID" : "Copied post",
      }),
    onError: (error) =>
      toastManager.add({ type: "error", title: "Could not copy", description: error.message }),
  });
  const openThreadRef = useOpenThread();
  const utc = useSideToolPreferences((state) => state.utc);
  const thread = post.alert?.threadId ?? post.event?.threadId ?? null;
  const eventKind = post.event ? EVENT_KINDS[post.event.kind] : null;
  const openThread = (threadId: string) =>
    openThreadRef(scopeThreadRef(environmentId, ThreadId.make(threadId)));
  // The post's own link asks first like body links: its label is the poster's to write.
  const link = parseFeedDestination(post.link);
  const action = (value: PostAction) =>
    mutate({ type: "channel.post-action", channelId, postId: post.id, action: value });
  const outcome = post.alert
    ? post.alert.importance === "urgent"
      ? "P0"
      : "P1"
    : post.outcome === "none"
      ? null
      : post.outcome;
  const overrideAlert = post.alert?.requiresAcknowledgment === true;
  const needsAck = (mustAcknowledge || overrideAlert) && post.acknowledgedAt === null;
  const refreshPresets = () =>
    setPresets(
      resolveSnoozePresets(new Date(), {
        presets: [
          { kind: "after", minutes: 60 },
          { kind: "at", day: "tomorrow", time: "09:00" },
          { kind: "after", minutes: 7 * 24 * 60 },
        ],
      }),
    );
  const snoozeItems = presets.map((preset) => (
    <MenuItem
      key={preset.id}
      onClick={() => void action({ type: "snooze", until: preset.snoozedUntil })}
    >
      Snooze {preset.label.toLowerCase()}
    </MenuItem>
  ));
  const inlineAlertActions =
    canWrite && post.alert && !post.alert.dismissedAt && (needsAck || (!overrideAlert && !snoozed));
  const SenderIcon =
    eventKind?.Icon ??
    {
      Agent: BotIcon,
      "Scheduled task": CalendarClockIcon,
      System: BellIcon,
      User: UserIcon,
      Outside: GlobeIcon,
    }[senderKind];
  const copyPost = () => copyToClipboard(`${post.title}\n\n${post.body}`, "post");
  const toggleFlag = () => void action({ type: post.flagged ? "unflag" : "flag" });
  const flagLabel = post.flagged ? "Unflag post" : "Flag post";
  const repeatCount = post.alert?.repeatCount ?? 0;
  const repeat = post.repeat;
  return (
    <article
      className={`group/post grid min-w-0 grid-cols-[26px_minmax(0,1fr)] items-start gap-2 border-b border-l-2 px-2 py-2 wrap-anywhere hover:bg-muted/30 ${needsAck ? "border-l-warning" : "border-l-transparent"}`}
    >
      <span
        aria-hidden
        className="grid size-[26px] place-items-center rounded-md bg-muted text-muted-foreground"
      >
        <SenderIcon className="size-3.5" />
      </span>
      <div className="min-w-0">
        <div className="flex min-w-0 items-start gap-1 text-xs text-muted-foreground">
          <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
            <span className="sr-only">{senderKind} sender: </span>
            {post.event && eventKind ? (
              <span className="min-w-0 font-semibold text-foreground">
                <span>{eventKind.label}</span> <span aria-hidden>·</span>{" "}
                {thread ? (
                  <button
                    type="button"
                    className="cursor-pointer text-start hover:underline"
                    onClick={() => openThread(thread)}
                  >
                    {post.event.subject}
                  </button>
                ) : (
                  post.event.subject
                )}
              </span>
            ) : senderId ? (
              <Tooltip>
                <TooltipTrigger render={<span className="min-w-0 font-semibold text-foreground" />}>
                  {senderName}
                </TooltipTrigger>
                <TooltipPopup className="max-w-xs wrap-anywhere">{senderId}</TooltipPopup>
              </Tooltip>
            ) : (
              <span className="min-w-0 font-semibold text-foreground">{senderName}</span>
            )}
            {senderKind === "Outside" ? (
              <Tooltip>
                <TooltipTrigger render={<Badge size="sm" variant="warning" />}>
                  via feed grant
                </TooltipTrigger>
                <TooltipPopup className="max-w-xs">
                  Posted from outside this machine through a Post to feeds grant. Agents here treat
                  it as untrusted.
                </TooltipPopup>
              </Tooltip>
            ) : null}
            <SideToolTime value={post.createdAt} utc={utc} />
          </div>
          <div className="flex shrink-0 items-center">
            <div className="hidden @min-[360px]/side-tool:flex [@media(hover:hover)_and_(pointer:fine)]:opacity-0 [@media(hover:hover)_and_(pointer:fine)]:group-hover/post:opacity-100 [@media(hover:hover)_and_(pointer:fine)]:group-focus-within/post:opacity-100">
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label="Copy post"
                      onClick={copyPost}
                    />
                  }
                >
                  <CopyIcon aria-hidden />
                </TooltipTrigger>
                <TooltipPopup>Copy post</TooltipPopup>
              </Tooltip>
              {canWrite && !overrideAlert ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={flagLabel}
                        onClick={toggleFlag}
                      />
                    }
                  >
                    <FlagIcon aria-hidden />
                  </TooltipTrigger>
                  <TooltipPopup>{flagLabel}</TooltipPopup>
                </Tooltip>
              ) : null}
            </div>
            <Menu
              onOpenChange={(open) => {
                if (open && post.alert) refreshPresets();
              }}
            >
              <Tooltip>
                <MenuTrigger
                  render={
                    <TooltipTrigger
                      render={
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label={`Actions for ${post.title}`}
                        />
                      }
                    />
                  }
                >
                  <EllipsisIcon aria-hidden />
                </MenuTrigger>
                <TooltipPopup>Post actions</TooltipPopup>
              </Tooltip>
              <MenuPopup>
                {longPost ? (
                  <MenuItem onClick={() => setCollapsed(!collapsed)}>
                    {showPreview ? "Show full" : "Collapse"}
                  </MenuItem>
                ) : null}
                <MenuItem onClick={copyPost}>Copy</MenuItem>
                {senderId ? (
                  <MenuItem onClick={() => copyToClipboard(senderId, "sender")}>
                    Copy sender ID
                  </MenuItem>
                ) : null}
                {thread ? (
                  <MenuItem onClick={() => openThread(thread)}>Open thread</MenuItem>
                ) : null}
                {link ? <MenuItem onClick={() => setLinkPrompt(link)}>Open link</MenuItem> : null}
                {canWrite && overrideAlert && needsAck ? (
                  <MenuItem onClick={() => void action({ type: "acknowledge" })}>
                    Acknowledge
                  </MenuItem>
                ) : null}
                {canWrite && !overrideAlert ? (
                  <>
                    <MenuItem
                      onClick={() =>
                        void action({ type: post.acknowledgedAt ? "unacknowledge" : "acknowledge" })
                      }
                    >
                      {post.acknowledgedAt
                        ? post.alert
                          ? "Mark unread"
                          : "Unacknowledge"
                        : "Acknowledge"}
                    </MenuItem>
                    <MenuItem onClick={toggleFlag}>{post.flagged ? "Unflag" : "Flag"}</MenuItem>
                    {post.alert ? (
                      <>
                        {snoozed ? (
                          <MenuItem onClick={() => void action({ type: "unsnooze" })}>
                            Unsnooze
                          </MenuItem>
                        ) : (
                          snoozeItems
                        )}
                        <MenuItem
                          onClick={() =>
                            void action({ type: post.alert?.dismissedAt ? "restore" : "dismiss" })
                          }
                        >
                          {post.alert.dismissedAt ? "Restore" : "Dismiss"}
                        </MenuItem>
                      </>
                    ) : null}
                    <MenuItem onClick={() => setDeleting(true)}>Delete</MenuItem>
                  </>
                ) : null}
              </MenuPopup>
            </Menu>
          </div>
        </div>
        <div className="text-sm font-medium">
          {outcome ? (
            <span
              className={
                outcome === "P0" || outcome === "fail"
                  ? "text-destructive-foreground"
                  : outcome === "P1" || outcome === "warn"
                    ? "text-warning-foreground"
                    : "text-success-foreground"
              }
            >
              {outcome} ·{" "}
            </span>
          ) : null}
          {post.title}
        </div>
        {post.flagged || needsAck || repeatCount > 0 || repeat ? (
          <div className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
            {post.flagged || needsAck ? (
              <span>
                {[post.flagged ? "Flagged" : "", needsAck ? "Needs acknowledgment" : ""]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            ) : null}
            {repeatCount > 0 ? <span>{repeatCount + 1} occurrences</span> : null}
            {repeat ? (
              <span>
                Posted {repeat.occurrences} times · last{" "}
                <SideToolTime value={repeat.lastSeenAt} utc={utc} />
              </span>
            ) : null}
          </div>
        ) : null}
        {inlineAlertActions ? (
          <div className="-ms-2 flex gap-1">
            {needsAck ? (
              <Button
                size="xs"
                variant="ghost"
                onClick={() => void action({ type: "acknowledge" })}
              >
                Acknowledge
              </Button>
            ) : null}
            {snoozed || overrideAlert ? null : (
              <Menu
                onOpenChange={(open) => {
                  if (open) refreshPresets();
                }}
              >
                <MenuTrigger render={<Button size="xs" variant="ghost" />}>
                  Snooze
                  <ChevronDownIcon aria-hidden />
                </MenuTrigger>
                <MenuPopup>{snoozeItems}</MenuPopup>
              </Menu>
            )}
          </div>
        ) : null}
        {post.body ? (
          <>
            <div
              className={showPreview ? "max-h-128 overflow-clip" : undefined}
              inert={showPreview || undefined}
            >
              <ChatMarkdown
                text={showPreview ? preview : post.body}
                cwd={undefined}
                environmentId={environmentId}
                parseRawHtml={false}
                untrustedContent
                readOnlyExcerpt={showPreview}
                tableCopy={false}
                onOpenUntrustedLink={setLinkPrompt}
              />
            </div>
            {showPreview ? (
              <div className="text-sm leading-none text-muted-foreground" aria-hidden>
                …
              </div>
            ) : null}
            {longPost ? (
              <div className="-ms-2">
                <Button size="xs" variant="ghost" onClick={() => setCollapsed(!collapsed)}>
                  {showPreview ? "Show full" : "Collapse"}
                </Button>
              </div>
            ) : null}
          </>
        ) : null}
        {link ? (
          <div className="-ms-2">
            <Button size="xs" variant="link" onClick={() => setLinkPrompt(link)}>
              {post.linkLabel ?? "Open link"}
            </Button>
          </div>
        ) : post.link ? (
          <div className="text-xs text-muted-foreground">{post.linkLabel ?? post.link}</div>
        ) : null}
        {linkPrompt ? (
          <FeedLinkDialog
            destination={linkPrompt}
            close={() => setLinkPrompt(null)}
            // A post reaches pull requests only through its own environment's access.
            thread={feedThread?.environmentId === environmentId ? feedThread : null}
          />
        ) : null}
        {deleting ? (
          <ConfirmDelete
            title="Delete post?"
            name={post.title}
            close={() => setDeleting(false)}
            remove={() => action({ type: "delete" })}
          />
        ) : null}
      </div>
    </article>
  );
});

export function ChannelRailToggle() {
  const entries = useAtomValue(channelsAtom);
  const expanded = useChannelRail((state) => state.expanded);
  const toggle = useChannelRail((state) => state.toggle);
  if (entries.length === 0) return null;
  const label = expanded ? "Hide channels" : "Show channels";
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-sm"
            variant="ghost"
            onClick={toggle}
            aria-label={label}
            aria-expanded={expanded}
          />
        }
      >
        <ChevronDownIcon aria-hidden className={expanded ? "rotate-180" : undefined} />
      </TooltipTrigger>
      <TooltipPopup side="left">{label}</TooltipPopup>
    </Tooltip>
  );
}

export function ChannelRailEntries() {
  const entries = useAtomValue(channelsAtom);
  const expanded = useChannelRail((state) => state.expanded);
  const { key } = useChannelSelection();
  if (!expanded || entries.length === 0) return null;
  return (
    <div className="flex min-h-0 flex-col overflow-auto">
      {entries.map((entry) => (
        <div key={entry.key} className="grid grid-cols-[minmax(0,1fr)]">
          <Button
            size="sm-multiline"
            variant="ghost-toggle"
            aria-pressed={key === entry.key}
            onClick={() => openChannels(entry.key)}
          >
            <ChevronDownIcon aria-hidden className="invisible" />
            <span className="flex min-w-0 flex-1 items-center gap-1 text-left">
              <ChannelName entry={entry} qualified />
            </span>
          </Button>
        </div>
      ))}
    </div>
  );
}
