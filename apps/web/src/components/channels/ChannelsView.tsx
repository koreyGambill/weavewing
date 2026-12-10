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
} from "@weave/contracts";
import { resolveSnoozePresets } from "@weave/client-runtime/state/thread-settled";
import { readLocalApi } from "../../localApi";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { memo, useRef, useState } from "react";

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
  ChevronDownIcon,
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
import { useSideAreaThreadRef } from "../threadToolsHost";
import { useThreadShell } from "../../state/entities";
import { ChannelSettings, ConfirmDelete, ChannelWriteDialog } from "./ChannelSettings";
import { FeedLinkDialog } from "./FeedLinkDialog";
import { parseFeedDestination, type FeedDestination } from "@weave/shared/feedLinkDestination";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuItemDetail,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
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

function ChannelName({ entry }: { entry: Entry }) {
  const { channel, label } = entry;
  const urgent = channel.unacknowledgedAlerts?.urgent ?? 0;
  const total = urgent + (channel.unacknowledgedAlerts?.important ?? 0);
  const muted = channel.settings.unreadDot === "muted";
  const dot = channel.unreadCount > 0 && !muted;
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
        <TooltipPopup>
          {[label, total > 0 ? alertCountLabel(total) : null, muted ? "Muted" : null]
            .filter(Boolean)
            .join(" · ")}
        </TooltipPopup>
      </Tooltip>
      {muted ? (
        <>
          <BellOffIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
          <span className="sr-only">Muted</span>
        </>
      ) : null}
      {total > 0 ? (
        <>
          <span
            aria-hidden
            className={urgent ? "text-destructive-foreground" : "text-warning-foreground"}
          >
            {total}
          </span>
          <span className="sr-only">{alertCountLabel(total)}</span>
        </>
      ) : channel.settings.mustAcknowledge && channel.unacknowledgedCount > 0 ? (
        <>
          <span aria-hidden>{channel.unacknowledgedCount}</span>
          <span className="sr-only">
            {channel.unacknowledgedCount} unacknowledged{" "}
            {channel.unacknowledgedCount === 1 ? "post" : "posts"}
          </span>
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
  const label =
    total === 1
      ? "1 post needs acknowledgment"
      : total
        ? `${total} posts need acknowledgment`
        : "Unread channel posts";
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
          className={`pointer-events-none absolute -right-1 -top-1 size-2 rounded-full ring-2 ring-background ${color}`}
        />
      ) : (
        <span
          aria-hidden
          data-view-mark
          className={`pointer-events-none absolute -right-2 -top-2 rounded-full px-1 text-3xs ring-2 ring-background ${critical ? "bg-destructive/20 text-destructive-foreground" : "bg-warning/20 text-warning-foreground"}`}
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
  // This thread follows the side area's thread and combines with the other filters.
  const [thisThread, setThisThread] = useState(false);
  const sideThread = useSideAreaThreadRef();
  const besideThread = sideThread?.environmentId === environmentId ? sideThread : null;
  const besideTitle = useThreadShell(besideThread)?.title ?? "This thread";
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
    resetHistory,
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

  const alertCount =
    (channel.unacknowledgedAlerts?.urgent ?? 0) + (channel.unacknowledgedAlerts?.important ?? 0);
  const picker = (
    <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] @min-[480px]/side-tool:hidden">
      <Menu>
        <MenuTrigger
          render={
            <Button
              variant="ghost"
              size="sm"
              aria-label="Switch channel"
              aria-description={alertCount > 0 ? alertCountLabel(alertCount) : undefined}
            />
          }
        >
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
    <section aria-label="Feed" className="@container/side-tool flex min-h-0 min-w-0 flex-1">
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
          name="Feed"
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
                    resetHistory();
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
                    resetHistory();
                    setThisThread(checked);
                  }}
                >
                  Only this thread
                  {besideThread ? <MenuItemDetail>{besideTitle}</MenuItemDetail> : null}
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
        {threadFilter !== null ? (
          <div className="flex min-w-0 shrink-0 border-b px-2 py-1">
            <Badge
              variant="info-outline"
              size="control"
              className="max-w-full min-w-0"
              aria-label={`Showing only ${besideTitle}. Show all threads`}
              render={<button type="button" />}
              onClick={() => {
                resetHistory();
                setThisThread(false);
              }}
            >
              <span className="min-w-0 truncate">This thread: {besideTitle}</span>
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
              {isLoading ? (
                <SideToolEmpty>Loading older posts…</SideToolEmpty>
              ) : latest && hasOlder && !search.trim() ? (
                <Button size="sm" variant="ghost" onClick={loadOlder}>
                  {loadFailed ? "Retry loading older posts" : "Load older posts"}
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
                          : entries.length === 1 && channel.kind === "alerts"
                            ? "No custom channels yet. Alerts is empty."
                            : "No posts in this channel yet."}
                    </SideToolEmpty>
                    {threadFilter !== null ? (
                      <div className="flex justify-center px-2">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            resetHistory();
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
  return visible.map((post, index) => (
    <div key={post.id} data-channel-post={post.id} className="min-w-0">
      {days[index]?.label && days[index]?.key !== days[index - 1]?.key ? (
        <div className="border-b px-3 py-1 text-xs text-muted-foreground">{days[index]?.label}</div>
      ) : null}
      {post.id === newId ? <NewLine /> : null}
      <PostMessage
        environmentId={props.entry.environmentId}
        channelId={props.entry.channel.id}
        mustAcknowledge={props.entry.channel.settings.mustAcknowledge}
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

// Takes channel fields rather than the entry, which each channel list update replaces.
const PostMessage = memo(function PostMessage({
  environmentId,
  channelId,
  mustAcknowledge,
  post,
  snoozed,
  canWrite,
  mutate,
}: Pick<PostListProps, "canWrite" | "mutate"> & {
  environmentId: Entry["environmentId"];
  channelId: Entry["channel"]["id"];
  mustAcknowledge: boolean;
  post: ChannelPost;
  snoozed: boolean;
}) {
  const preview = channelMarkdownPreview(post.body);
  const longPost = preview !== post.body;
  const [collapsed, setCollapsed] = useState(longPost);
  const showPreview = collapsed && longPost;
  const [deleting, setDeleting] = useState(false);
  const [linkPrompt, setLinkPrompt] = useState<FeedDestination | null>(null);
  const [presets, setPresets] = useState<ReturnType<typeof resolveSnoozePresets>>([]);
  const { copyToClipboard } = useCopyToClipboard({
    target: "post",
    onCopy: () => toastManager.add({ type: "success", title: "Copied post" }),
    onError: (error) =>
      toastManager.add({ type: "error", title: "Could not copy", description: error.message }),
  });
  const navigate = useNavigate();
  const utc = useSideToolPreferences((state) => state.utc);
  const thread = post.alert?.threadId ?? post.event?.threadId ?? null;
  const eventKind = post.event ? EVENT_KINDS[post.event.kind] : null;
  const openThread = (threadId: string) =>
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId: ThreadId.make(threadId) },
    });
  // The post's own link asks first like body links: its label is the poster's to write.
  const link = parseFeedDestination(post.link);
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
    mutate({ type: "channel.post-action", channelId, postId: post.id, action: value });
  const outcome = post.alert
    ? post.alert.importance === "urgent"
      ? "P0"
      : "P1"
    : post.outcome === "none"
      ? null
      : post.outcome;
  const needsAck = mustAcknowledge && post.acknowledgedAt === null;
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
    canWrite && post.alert && !post.alert.dismissedAt && (needsAck || !snoozed);
  return (
    <article
      className={`min-w-0 border-b px-3 py-2 [overflow-wrap:anywhere] ${needsAck ? "border-l-2 border-l-warning" : ""}`}
    >
      <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
        {post.event && eventKind ? (
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            <eventKind.Icon aria-hidden className="size-3.5 shrink-0" />
            <span className="shrink-0">{eventKind.label}</span>
            <span aria-hidden>·</span>
            {thread ? (
              <button
                type="button"
                className="min-w-0 cursor-pointer text-start text-foreground wrap-anywhere hover:underline"
                onClick={() => openThread(thread)}
              >
                {post.event.subject}
              </button>
            ) : (
              <span className="min-w-0 text-foreground wrap-anywhere">{post.event.subject}</span>
            )}
          </span>
        ) : (
          <span className="min-w-0 flex-1 wrap-anywhere">{post.author.id}</span>
        )}
        <SideToolTime value={post.createdAt} utc={utc} />
        <Menu
          onOpenChange={(open) => {
            if (open && post.alert) refreshPresets();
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
            {longPost ? (
              <MenuItem onClick={() => setCollapsed(!collapsed)}>
                {showPreview ? "Show full" : "Collapse"}
              </MenuItem>
            ) : null}
            <MenuItem onClick={() => copyToClipboard(`${post.title}\n\n${post.body}`)}>
              Copy
            </MenuItem>
            {thread ? <MenuItem onClick={() => openThread(thread)}>Open thread</MenuItem> : null}
            {link ? <MenuItem onClick={() => setLinkPrompt(link)}>Open link</MenuItem> : null}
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
      {inlineAlertActions ? (
        <div className="-ms-2 flex gap-1">
          {needsAck ? (
            <Button size="xs" variant="ghost" onClick={() => void action({ type: "acknowledge" })}>
              Acknowledge
            </Button>
          ) : null}
          {snoozed ? null : (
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
          open={openLink}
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
    </article>
  );
});

/** Displays the expandable channel shortcuts. */
export function ChannelRailEntries({ named }: { named: boolean }) {
  const entries = useAtomValue(channelsAtom);
  const expanded = useChannelRail((state) => state.expanded);
  const toggle = useChannelRail((state) => state.toggle);
  const { key } = useChannelSelection();
  return (
    <>
      {named && entries.length > 0 ? (
        <div className="flex min-h-0 flex-col overflow-auto">
          <Button size="sm" variant="ghost" onClick={toggle} aria-expanded={expanded}>
            <ChevronDownIcon className={expanded ? "rotate-180" : undefined} />
            <span className="min-w-0 flex-1 text-left">
              {expanded ? "Hide channels" : "Show channels"}
            </span>
          </Button>
          {expanded
            ? entries.map((entry) => (
                <div key={entry.key} className="grid grid-cols-[minmax(0,1fr)]">
                  <Button
                    size="sm"
                    variant="ghost-toggle"
                    aria-pressed={key === entry.key}
                    onClick={() => openChannels(entry.key)}
                  >
                    <ChevronDownIcon aria-hidden className="invisible" />
                    <span className="flex min-w-0 flex-1 items-center gap-1 text-left">
                      <ChannelName entry={entry} />
                    </span>
                  </Button>
                </div>
              ))
            : null}
        </div>
      ) : null}
    </>
  );
}
