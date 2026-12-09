import { minuteTickMs } from "@weave/client-runtime/clock";
import { isChannelPostSnoozed } from "./channelPostState";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import type { ViewCountProps } from "../../views/ViewCount";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { isWebUrl } from "../../browser/webUrl";
import { useAtomValue } from "@effect/atom-react";
import { ThreadId, type ChannelDispatchInput, type ChannelPost } from "@weave/contracts";
import { resolveSnoozePresets } from "@weave/client-runtime/state/thread-settled";
import { readLocalApi } from "../../localApi";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { memo, useRef, useState } from "react";

import {
  channelBellAttentionAtom,
  channelDispatch,
  channelPost,
  channelPosts,
  channelsAtom,
} from "../../state/channels";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useAtomCommand } from "../../state/use-atom-command";
import { ChevronDownIcon, EllipsisIcon, UserRoundIcon } from "lucide-react";
import { openChannels, useChannelRail, useChannelSelection } from "./channelNavigation";
import { WaitingThreadsList } from "../waiting/threadList/WaitingOnYouRow";
import { waitingThreadsAtom } from "../waiting/threadList/waitingOnYou";
import ChatMarkdown from "../ChatMarkdown";
import {
  SideToolEmpty,
  SideToolStrip,
  SideToolTime,
  SideToolUtcToggle,
  useSideToolCopy,
  useSideToolPreferences,
} from "../SideToolFrame";
import { Button } from "../ui/button";
import { ChannelSettings, ConfirmDelete, ChannelWriteDialog } from "./ChannelSettings";
import {
  Menu,
  MenuItem,
  MenuItemDetail,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "../ui/menu";
import { toastManager } from "../ui/toast";
import { reportGroupMutation } from "../sidebar/useGroupMutation";

type Entry = Atom.Type<typeof channelsAtom>[number];
type PostAction = Extract<ChannelDispatchInput, { type: "channel.post-action" }>["action"];
const PAGE_SIZE = 50;
const MAX_MOUNTED_POSTS = 100;

type Filter = "all" | "unacknowledged" | "flagged" | "snoozed" | "dismissed";

function ChannelName({ entry }: { entry: Entry }) {
  const { channel, label } = entry;
  const urgent = channel.unacknowledgedAlerts?.urgent ?? 0;
  const total = urgent + (channel.unacknowledgedAlerts?.important ?? 0);
  const dot = channel.unreadCount > 0 && channel.settings.unreadDot !== "muted";
  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <span
              className={
                channel.unreadCount ? "min-w-0 truncate font-semibold" : "min-w-0 truncate"
              }
            />
          }
        >
          {label}
        </TooltipTrigger>
        <TooltipPopup>{label}</TooltipPopup>
      </Tooltip>
      {total > 0 ? (
        <>
          <span
            aria-hidden
            className={urgent ? "text-destructive-foreground" : "text-warning-foreground"}
          >
            {total}
          </span>
          <span className="sr-only">{total} unacknowledged alerts</span>
        </>
      ) : channel.settings.mustAcknowledge && channel.unacknowledgedCount > 0 ? (
        <>
          <span aria-hidden>{channel.unacknowledgedCount}</span>
          <span className="sr-only">{channel.unacknowledgedCount} unacknowledged posts</span>
        </>
      ) : dot ? (
        <>
          <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-muted-foreground" />
          <span className="sr-only">Unread posts</span>
        </>
      ) : null}
    </>
  );
}

/** Shows eligible channel attention in the rail, picker and overflow menu. */
export function ChannelsMark({ mark }: Pick<ViewCountProps, "mark">) {
  const { critical, warning, unreadPosts } = useAtomValue(channelBellAttentionAtom);
  const total = critical + warning;
  if (!total && !unreadPosts) return null;
  const amount = total > 99 ? "99+" : total;
  const label = total ? `${total} posts need acknowledgment` : "Unread channel posts";
  if (!mark) return <MenuItemDetail>{total ? amount : label}</MenuItemDetail>;
  const dot = mark === "dot" || !total;
  const color = critical ? "bg-destructive" : warning ? "bg-warning" : "bg-muted-foreground";
  return (
    <>
      <span className="sr-only">{label}</span>
      {dot ? (
        <span
          aria-hidden
          data-view-mark
          className={`absolute -right-1 -top-1 size-2 rounded-full ring-2 ring-background ${color}`}
        />
      ) : (
        <span
          aria-hidden
          data-view-mark
          className={`absolute -right-2 -top-2 rounded-full px-1 text-3xs ring-2 ring-background ${critical ? "bg-destructive/20 text-destructive-foreground" : "bg-warning/20 text-warning-foreground"}`}
        >
          {amount}
        </span>
      )}
    </>
  );
}

/** Hosts the selected channel and its scrollback in the side tool. */
export function ChannelsView() {
  const entries = useAtomValue(channelsAtom);
  const { key, alertEnvironment, notificationId, postId } = useChannelSelection();
  const threads = useAtomValue(waitingThreadsAtom);
  if (key === "waiting")
    return (
      <section aria-label="Waiting" className="min-h-0 flex-1 overflow-auto">
        <div className="px-2">
          <Button size="sm" variant="ghost" onClick={() => openChannels()}>
            Open Channels
          </Button>
        </div>
        {threads.waiting.length || threads.onAgent.length ? (
          <WaitingThreadsList threads={threads} />
        ) : (
          <SideToolEmpty>No threads are waiting.</SideToolEmpty>
        )}
      </section>
    );
  const entry = alertEnvironment
    ? entries.find(
        (item) => item.channel.kind === "alerts" && item.environmentId === alertEnvironment,
      )
    : (entries.find((item) => item.key === key) ?? entries[0]);
  if (!entry) return <SideToolEmpty>No channels available.</SideToolEmpty>;
  return (
    <ChannelFeed
      key={entry.key}
      entry={entry}
      entries={entries}
      notificationId={notificationId}
      postId={postId}
    />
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
  const postFilters =
    filter === "unacknowledged"
      ? { unacknowledged: true }
      : filter === "flagged"
        ? { flagged: true }
        : {};
  const query = channelPosts({
    environmentId,
    input: { channelId: channel.id, ...postFilters, limit: PAGE_SIZE },
  });
  const readPosts = useAtomQueryRunner(channelPosts);
  const result = useAtomValue(query);
  const canWrite = useAtomValue(channelDispatch.permissionAtom(environmentId));
  const dispatch = useAtomCommand(channelDispatch, { reportFailure: false });
  const publish = useAtomCommand(channelPost, { reportFailure: false });
  const canPost = useAtomValue(channelPost.permissionAtom(environmentId));
  const [writeDialog, setWriteDialog] = useState<"create" | "post" | null>(null);
  const utc = useSideToolPreferences((state) => state.utc);
  const setUtc = useSideToolPreferences((state) => state.setUtc);
  const [search, setSearch] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [older, setOlder] = useState<readonly number[]>([]);
  const [earlierWindow, setEarlierWindow] = useState(false);
  const historyAtom = Atom.make((get) =>
    older.map((before) =>
      get(
        channelPosts({
          environmentId,
          input: { channelId: channel.id, before, ...postFilters, limit: PAGE_SIZE },
        }),
      ),
    ),
  );
  const history = useAtomValue(historyAtom);
  const pages = history.map((page) => AsyncResult.getOrElse(page, () => null));
  const [readThrough] = useState(channel.readThroughPostId ?? null);
  const lastMarkedPostId = useRef(readThrough ?? 0);
  const latest = AsyncResult.getOrElse(result, () => null);
  const latestId = latest?.posts[0]?.id;
  const loaded = new Map<number, ChannelPost>();
  for (const page of [latest, ...pages]) {
    for (const post of page?.posts ?? []) {
      if (!loaded.has(post.id)) loaded.set(post.id, post);
    }
  }
  const newestFirst = [...loaded.values()].toSorted((left, right) => right.id - left.id);
  const shown = earlierWindow
    ? newestFirst.slice(-MAX_MOUNTED_POSTS)
    : newestFirst.slice(0, MAX_MOUNTED_POSTS);
  const oldest = older.length ? pages.at(-1) : latest;
  const pendingOlder = older.length > 0 && !oldest;
  const olderCursor = oldest?.nextCursor;
  const scroll = useRef<HTMLDivElement | null>(null);
  const pinned = useRef(true);
  const prependAnchor = useRef<{ postId: string; top: number } | null>(null);
  const mutate = async (input: ChannelDispatchInput) => {
    const answer = await dispatch({ environmentId, input });
    reportGroupMutation(answer, "Could not update channel");
    return answer._tag === "Success";
  };

  const markRead = (target: number | undefined) => {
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
  };

  const markAllRead = async () => {
    if (filter === "all") {
      markRead(latestId);
      return;
    }
    const page = await readPosts({ environmentId, input: { channelId: channel.id, limit: 1 } });
    if (page._tag === "Success") markRead(page.value.posts[0]?.id);
  };

  const loadOlder = (viewport: HTMLDivElement | null) => {
    if (!viewport || olderCursor == null || !latestId || older.includes(olderCursor)) return;
    const viewportTop = viewport.getBoundingClientRect().top;
    const firstVisible = [...viewport.querySelectorAll<HTMLElement>("[data-channel-post]")].find(
      (node) => node.getBoundingClientRect().bottom > viewportTop,
    );
    if (firstVisible?.dataset.channelPost) {
      prependAnchor.current = {
        postId: firstVisible.dataset.channelPost,
        top: firstVisible.getBoundingClientRect().top,
      };
    }
    pinned.current = false;
    if (newestFirst.length >= MAX_MOUNTED_POSTS) setEarlierWindow(true);
    // Keep a page anchored at the original head as the live page moves forward.
    setOlder(older.length ? [...older, olderCursor] : [latestId + 1, olderCursor]);
  };

  const onFeedMounted = (viewport: HTMLDivElement | null) => {
    scroll.current = viewport;
    if (!viewport || !latestId) return;
    const anchor = prependAnchor.current;
    if (anchor && !pendingOlder) {
      const node = viewport.querySelector<HTMLElement>(`[data-channel-post="${anchor.postId}"]`);
      if (node) viewport.scrollTop += node.getBoundingClientRect().top - anchor.top;
      prependAnchor.current = null;
    } else if (pinned.current) {
      viewport.scrollTop = viewport.scrollHeight;
    }
    if (pinned.current && !earlierWindow && filter === "all" && !search.trim()) markRead(latestId);
  };

  const filters = [
    { value: "all", label: "All posts" },
    { value: "unacknowledged", label: "Unacknowledged" },
    { value: "flagged", label: "Flagged" },
    ...(channel.kind === "alerts"
      ? ([
          { value: "snoozed", label: "Snoozed" },
          { value: "dismissed", label: "Dismissed" },
        ] as const)
      : []),
  ] as const;

  const picker = (
    <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] @min-[480px]/side-tool:hidden">
      <Menu>
        <MenuTrigger render={<Button variant="ghost" size="sm" aria-label="Switch channel" />}>
          <ChannelName entry={entry} />
        </MenuTrigger>
        <MenuPopup>
          {entries.map((item) => (
            <MenuItem
              key={item.key}
              onClick={() =>
                useChannelSelection.setState({
                  key: item.key,
                  alertEnvironment: null,
                  notificationId: null,
                  postId: null,
                })
              }
            >
              <ChannelName entry={item} />
            </MenuItem>
          ))}
        </MenuPopup>
      </Menu>
    </div>
  );

  return (
    <section aria-label="Channels" className="@container/side-tool flex min-h-0 min-w-0 flex-1">
      <nav
        aria-label="Channel list"
        className="hidden w-32 shrink-0 overflow-auto border-r p-1 @min-[480px]/side-tool:block"
      >
        {entries.map((item) => (
          <div key={item.key} className="grid grid-cols-[minmax(0,1fr)]">
            <Button
              size="sm"
              variant="ghost-toggle"
              aria-pressed={item.key === entry.key}
              onClick={() =>
                useChannelSelection.setState({
                  key: item.key,
                  alertEnvironment: null,
                  notificationId: null,
                  postId: null,
                })
              }
            >
              <ChannelName entry={item} />
            </Button>
          </div>
        ))}
      </nav>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <SideToolStrip
          name="Channels"
          views={picker}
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
                {filter !== "all" ? (
                  <span aria-hidden className="size-1.5 rounded-full bg-primary" />
                ) : null}
              </MenuTrigger>
              <MenuPopup>
                <MenuRadioGroup
                  value={filter}
                  onValueChange={(value) => {
                    const next = filters.find((item) => item.value === value);
                    if (!next) return;
                    prependAnchor.current = null;
                    pinned.current = true;
                    setOlder([]);
                    setEarlierWindow(false);
                    setFilter(next.value);
                  }}
                >
                  {filters.map(({ value, label }) => (
                    <MenuRadioItem key={value} value={value} closeOnClick>
                      {label}
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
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
                        disabled={filter === "all" && !latestId}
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
                <MenuItem
                  disabled={filter === "all" && !latestId}
                  onClick={() => void markAllRead()}
                >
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
        {guidance ? (
          <p
            aria-label="Guidance for agents"
            className="shrink-0 border-b px-3 py-2 text-xs text-muted-foreground wrap-anywhere"
          >
            {guidance}
          </p>
        ) : null}
        {notificationId !== null || postId !== null ? (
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
          <div
            ref={onFeedMounted}
            aria-label="Channel scrollback"
            className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto [overflow-anchor:none]"
            onScroll={(event) => {
              const viewport = event.currentTarget;
              pinned.current =
                viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 32;
              if (pinned.current && !earlierWindow && filter === "all" && !search.trim())
                markRead(latestId);
              if (!pinned.current && viewport.scrollTop <= 16 && !pendingOlder) loadOlder(viewport);
            }}
          >
            {earlierWindow ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  pinned.current = true;
                  setEarlierWindow(false);
                  setOlder([]);
                }}
              >
                Back to latest posts
              </Button>
            ) : null}
            {olderCursor != null ? (
              <Button size="sm" variant="ghost" onClick={() => loadOlder(scroll.current)}>
                Load older posts
              </Button>
            ) : !earlierWindow && newestFirst.length > MAX_MOUNTED_POSTS ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  pinned.current = false;
                  setEarlierWindow(true);
                  if (scroll.current) scroll.current.scrollTop = 0;
                }}
              >
                Show earlier posts
              </Button>
            ) : null}
            {pendingOlder ? (
              <SideToolEmpty>
                {history.some(AsyncResult.isFailure)
                  ? "Could not load older posts."
                  : "Loading older posts…"}
              </SideToolEmpty>
            ) : null}
            {latest ? (
              shown.length === 0 ? (
                <SideToolEmpty>
                  {filter !== "all" || search.trim()
                    ? "No posts match this view."
                    : entries.length === 1 && channel.kind === "alerts"
                      ? "No feeds yet. Alerts is empty."
                      : "No posts in this channel yet."}
                </SideToolEmpty>
              ) : (
                <PostList
                  entry={entry}
                  posts={shown}
                  filter={filter}
                  utc={utc}
                  search={search}
                  readThrough={readThrough}
                  hasOlder={olderCursor != null || pendingOlder}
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
        )}
      </div>
      {writeDialog ? (
        <ChannelWriteDialog
          mode={writeDialog}
          alerts={channel.kind === "alerts"}
          close={() => setWriteDialog(null)}
          submit={(title, body, importance) =>
            writeDialog === "create"
              ? dispatch({ environmentId, input: { type: "channel.create", name: title } })
              : publish({
                  environmentId,
                  input: { name: channel.name, title, body, ...(importance ? { importance } : {}) },
                })
          }
        />
      ) : null}
      {settingsOpen ? (
        <ChannelSettings channel={channel} mutate={mutate} close={() => setSettingsOpen(false)} />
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
  ...props
}: PostListProps & {
  posts: readonly ChannelPost[];
  readThrough?: number | null;
  hasOlder?: boolean;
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
      if (props.filter === "unacknowledged") return post.acknowledgedAt === null;
      return true;
    })
    .toReversed();
  if (visible.length === 0) return <SideToolEmpty>No posts match this view.</SideToolEmpty>;
  const days = visible.map((post) =>
    new Date(post.createdAt).toLocaleDateString(
      undefined,
      props.utc ? { timeZone: "UTC" } : undefined,
    ),
  );
  const newId =
    readThrough !== undefined && (!hasOlder || posts.some((post) => post.id <= (readThrough ?? 0)))
      ? visible.find((post) => post.id > (readThrough ?? 0))?.id
      : undefined;
  return visible.map((post, index) => (
    <div key={post.id} data-channel-post={post.id} className="min-w-0">
      {days[index] !== days[index - 1] ? (
        <div className="border-b px-3 py-1 text-xs text-muted-foreground">{days[index]}</div>
      ) : null}
      {post.id === newId ? <NewLine /> : null}
      <PostMessage
        entry={props.entry}
        canWrite={props.canWrite}
        mutate={props.mutate}
        post={post}
        snoozed={isChannelPostSnoozed(post, now)}
      />
    </div>
  ));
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

const PostMessage = memo(function PostMessage({
  entry,
  post,
  snoozed,
  canWrite,
  mutate,
}: Pick<PostListProps, "entry" | "canWrite" | "mutate"> & { post: ChannelPost; snoozed: boolean }) {
  const { channel, environmentId } = entry;
  const [collapsed, setCollapsed] = useState(
    () => post.body.length > 600 || post.body.split("\n").length > 8,
  );
  const [deleting, setDeleting] = useState(false);
  const [presets, setPresets] = useState<ReturnType<typeof resolveSnoozePresets>>([]);
  const copy = useSideToolCopy();
  const navigate = useNavigate();
  const utc = useSideToolPreferences((state) => state.utc);
  const thread = post.alert?.threadId;
  const link = post.link && isWebUrl(post.link) ? post.link : undefined;
  const openLink = (url: string) => {
    void readLocalApi()
      ?.shell.openExternal(url)
      .catch((error: unknown) => {
        toastManager.add({
          type: "error",
          title: "Could not open link",
          ...(error instanceof Error ? { description: error.message } : {}),
        });
      });
  };
  const action = (value: PostAction) =>
    mutate({ type: "channel.post-action", channelId: channel.id, postId: post.id, action: value });
  const outcome = post.alert
    ? post.alert.importance === "urgent"
      ? "P0"
      : "P1"
    : post.outcome === "none"
      ? null
      : post.outcome;
  const needsAck = channel.settings.mustAcknowledge && post.acknowledgedAt === null;
  return (
    <article
      className={`min-w-0 border-b px-3 py-2 [overflow-wrap:anywhere] ${needsAck ? "border-l-2 border-l-warning" : ""}`}
    >
      <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 wrap-anywhere">{post.author.id}</span>
        <SideToolTime value={post.createdAt} utc={utc} />
        <Menu
          onOpenChange={(open) => {
            if (open && post.alert)
              setPresets(
                resolveSnoozePresets(new Date(), {
                  presets: [
                    { kind: "after", minutes: 60 },
                    { kind: "at", day: "tomorrow", time: "09:00" },
                    { kind: "after", minutes: 7 * 24 * 60 },
                  ],
                }),
              );
          }}
        >
          <MenuTrigger
            render={
              <Button size="icon-xs" variant="ghost" aria-label={`Actions for ${post.title}`} />
            }
          >
            <EllipsisIcon aria-hidden />
          </MenuTrigger>
          <MenuPopup>
            {post.body ? (
              <MenuItem onClick={() => setCollapsed(!collapsed)}>
                {collapsed ? "Show full" : "Collapse"}
              </MenuItem>
            ) : null}
            <MenuItem onClick={() => void copy.copy(`${post.title}\n\n${post.body}`)}>
              Copy
            </MenuItem>
            {thread ? (
              <MenuItem
                onClick={() =>
                  void navigate({
                    to: "/$environmentId/$threadId",
                    params: { environmentId, threadId: ThreadId.make(thread) },
                  })
                }
              >
                Open thread
              </MenuItem>
            ) : null}
            {link ? (
              <MenuItem
                onClick={() => {
                  openLink(link);
                }}
              >
                Open link
              </MenuItem>
            ) : null}
            {canWrite ? (
              <>
                <MenuItem
                  onClick={() =>
                    void action({ type: post.acknowledgedAt ? "unacknowledge" : "acknowledge" })
                  }
                >
                  {post.acknowledgedAt ? "Unacknowledge" : "Acknowledge"}
                </MenuItem>
                <MenuItem onClick={() => void action({ type: post.flagged ? "unflag" : "flag" })}>
                  {post.flagged ? "Unflag" : "Flag"}
                </MenuItem>
                {post.alert ? (
                  <>
                    {snoozed ? (
                      <MenuItem onClick={() => void action({ type: "unsnooze" })}>
                        Unsnooze
                      </MenuItem>
                    ) : (
                      presets.map((preset) => (
                        <MenuItem
                          key={preset.id}
                          onClick={() =>
                            void action({ type: "snooze", until: preset.snoozedUntil })
                          }
                        >
                          Snooze {preset.label.toLowerCase()}
                        </MenuItem>
                      ))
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
      {post.flagged || needsAck ? (
        <div className="text-xs text-muted-foreground">
          {[post.flagged ? "Flagged" : "", needsAck ? "Needs acknowledgment" : ""]
            .filter(Boolean)
            .join(" · ")}
        </div>
      ) : null}
      {post.body ? (
        collapsed ? (
          <>
            <p className="line-clamp-3 whitespace-pre-wrap text-sm text-muted-foreground">
              {post.body.slice(0, 600)}
            </p>
            <Button size="xs" variant="ghost" onClick={() => setCollapsed(false)}>
              Show full
            </Button>
          </>
        ) : (
          <ChatMarkdown
            text={post.body}
            cwd={undefined}
            environmentId={environmentId}
            parseRawHtml={false}
            untrustedContent
          />
        )
      ) : null}
      {link ? (
        <a
          className="text-xs text-primary underline"
          onClick={(event) => {
            if (
              event.metaKey ||
              event.ctrlKey ||
              event.shiftKey ||
              event.altKey ||
              event.button !== 0
            )
              return;
            event.preventDefault();
            openLink(link);
          }}
          href={link}
          target="_blank"
          rel="noopener noreferrer"
        >
          {post.linkLabel ?? "Open link"}
        </a>
      ) : null}
      {deleting ? (
        <ConfirmDelete
          title="Delete post?"
          close={() => setDeleting(false)}
          remove={() => action({ type: "delete" })}
        />
      ) : null}
    </article>
  );
});

/** Displays the expandable channel shortcuts and the independent waiting list. */
export function ChannelRailEntries({ named }: { named: boolean }) {
  const entries = useAtomValue(channelsAtom);
  const threads = useAtomValue(waitingThreadsAtom);
  const expanded = useChannelRail((state) => state.expanded);
  const toggle = useChannelRail((state) => state.toggle);
  const { key } = useChannelSelection();
  return (
    <>
      {named && entries.length > 0 ? (
        <div className="flex min-h-0 flex-col overflow-auto">
          <Button size="sm" variant="ghost" onClick={toggle} aria-expanded={expanded}>
            <ChevronDownIcon className={expanded ? "rotate-180" : undefined} />
            {expanded ? "Hide channels" : "Show channels"}
          </Button>
          {expanded
            ? entries.map((entry) => (
                <div key={entry.key} className="flex">
                  <Button
                    size="sm"
                    variant="ghost-toggle"
                    aria-pressed={key === entry.key}
                    onClick={() => openChannels(entry.key)}
                  >
                    <ChannelName entry={entry} />
                  </Button>
                </div>
              ))
            : null}
        </div>
      ) : null}
      {threads.waiting.length > 0 || threads.onAgent.length > 0 ? (
        <Tooltip disabled={named}>
          <TooltipTrigger
            render={
              <Button
                size={named ? "sm" : "icon-sm"}
                variant="ghost-toggle"
                aria-label="Waiting"
                aria-pressed={key === "waiting"}
                onClick={() => openChannels("waiting")}
              />
            }
          >
            <UserRoundIcon />
            {named ? <span className="min-w-0 truncate">Waiting</span> : null}
          </TooltipTrigger>
          <TooltipPopup side="left">Waiting</TooltipPopup>
        </Tooltip>
      ) : null}
    </>
  );
}
