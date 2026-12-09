import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { isWebUrl } from "../../browser/webUrl";
import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  ThreadId,
  type ChannelDispatchInput,
  type ChannelPost,
} from "@weave/contracts";
import { resolveSnoozePresets } from "@weave/client-runtime/state/thread-settled";
import { readLocalApi } from "../../localApi";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { useRef, useState } from "react";

import { channelDispatch, channelPost, channelPosts, channelsAtom } from "../../state/channels";
import { useEnvironmentScope } from "../../state/session";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useAtomCommand } from "../../state/use-atom-command";
import { ChevronDownIcon, UserRoundIcon } from "lucide-react";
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
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { reportGroupMutation } from "../sidebar/useGroupMutation";

type Entry = Atom.Type<typeof channelsAtom>[number];
type PostAction = Extract<ChannelDispatchInput, { type: "channel.post-action" }>["action"];
type Filter = "all" | "unacknowledged" | "flagged" | "snoozed" | "dismissed";

function attention(entry: Entry) {
  const { channel } = entry;
  const urgent = channel.unacknowledgedAlerts?.urgent ?? 0;
  const important = channel.unacknowledgedAlerts?.important ?? 0;
  return {
    urgent,
    total: urgent + important,
    dot: channel.unreadCount > 0 && channel.settings.unreadDot !== "muted",
  };
}

function ChannelName({ entry }: { entry: Entry }) {
  const { channel } = entry;
  const { urgent, total, dot } = attention(entry);
  return (
    <>
      <span className={channel.unreadCount ? "min-w-0 truncate font-semibold" : "min-w-0 truncate"}>
        {channel.name}
      </span>
      {total > 0 ? (
        <span
          className={urgent ? "text-destructive" : "text-warning"}
          aria-label={`${total} unacknowledged alerts`}
        >
          {total}
        </span>
      ) : channel.settings.mustAcknowledge && channel.unacknowledgedCount > 0 ? (
        <span aria-label={`${channel.unacknowledgedCount} unacknowledged posts`}>
          {channel.unacknowledgedCount}
        </span>
      ) : dot ? (
        <span
          aria-label="Unread posts"
          className="size-1.5 shrink-0 rounded-full bg-muted-foreground"
        />
      ) : null}
    </>
  );
}

/** Shows alert severity and unread feed activity on the bell. */
export function ChannelsMark() {
  const entries = useAtomValue(channelsAtom);
  const total = entries.reduce((sum, entry) => sum + attention(entry).total, 0);
  if (total > 0) {
    const urgent = entries.some((entry) => attention(entry).urgent > 0);
    return (
      <span
        data-view-mark
        aria-label={`${total} unacknowledged alerts`}
        className={`absolute -right-2 -top-2 rounded-full px-1 text-3xs ring-2 ring-background ${urgent ? "bg-destructive text-white" : "bg-warning text-black"}`}
      >
        {total > 99 ? "99+" : total}
      </span>
    );
  }
  return entries.some(
    (entry) =>
      attention(entry).dot &&
      (entry.channel.settings.unreadDot === "bell-and-list" || entry.channel.settings.raiseBell),
  ) ? (
    <span
      data-view-mark
      aria-label="Unread channel posts"
      className="absolute -right-1 -top-1 size-2 rounded-full bg-muted-foreground ring-2 ring-background"
    />
  ) : null;
}

/** Hosts the selected channel and its scrollback in the side tool. */
export function ChannelsView() {
  const entries = useAtomValue(channelsAtom);
  const { key, alertEnvironment, notificationId, postId } = useChannelSelection();
  const threads = useAtomValue(waitingThreadsAtom);
  if (key === "waiting")
    return (
      <section aria-label="Waiting" className="min-h-0 flex-1 overflow-auto">
        <WaitingThreadsList threads={threads} />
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
  const guidance =
    "guidance" in channel.settings && typeof channel.settings.guidance === "string"
      ? channel.settings.guidance
      : null;
  const query = channelPosts({ environmentId, input: { channelId: channel.id, limit: 50 } });
  const result = useAtomValue(query);
  const commandAllowed = useAtomValue(channelDispatch.permissionAtom(environmentId));
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canWrite = commandAllowed && canOperate;
  const dispatch = useAtomCommand(channelDispatch, { reportFailure: false });
  const publish = useAtomCommand(channelPost, { reportFailure: false });
  const canPost = useAtomValue(channelPost.permissionAtom(environmentId));
  const [writeDialog, setWriteDialog] = useState<"create" | "post" | null>(null);
  const utc = useSideToolPreferences((state) => state.utc);
  const setUtc = useSideToolPreferences((state) => state.setUtc);
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [older, setOlder] = useState<readonly number[]>([]);
  const [readThrough] = useState(channel.readThroughPostId ?? null);
  const opened = useRef(false);
  const latest = AsyncResult.getOrElse(result, () => null);
  const latestId = latest?.posts[0]?.id;
  const mutate = async (input: ChannelDispatchInput) => {
    const answer = await dispatch({ environmentId, input });
    reportGroupMutation(answer, "Could not update channel");
    return answer._tag === "Success";
  };

  const onFeedMounted = (viewport: HTMLDivElement | null) => {
    if (!viewport || !latestId || opened.current) return;
    opened.current = true;
    viewport.scrollTop = viewport.scrollHeight;
    if (canWrite) {
      void mutate({ type: "channel.mark-read", channelId: channel.id, postId: latestId });
    }
  };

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
              <MenuTrigger render={<Button size="sm" variant="ghost" aria-label="Filter posts" />}>
                Filter
              </MenuTrigger>
              <MenuPopup>
                {(
                  [
                    ["all", "All posts"],
                    ["unacknowledged", "Unacknowledged"],
                    ["flagged", "Flagged"],
                    ...(channel.kind === "alerts"
                      ? ([
                          ["snoozed", "Snoozed"],
                          ["dismissed", "Dismissed"],
                        ] as const)
                      : []),
                  ] as const
                ).map(([value, label]) => (
                  <MenuItem key={value} onClick={() => setFilter(value)}>
                    {label}
                    {filter === value ? " ✓" : ""}
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
          }
          actions={
            <>
              <SideToolUtcToggle utc={utc} onChange={setUtc} />
              {canWrite || canPost ? (
                <Menu>
                  <MenuTrigger render={<Button size="sm" variant="ghost" />}>Create</MenuTrigger>
                  <MenuPopup>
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
            mutate={mutate}
            utc={utc}
          />
        ) : (
          <div
            ref={onFeedMounted}
            className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto"
            onScroll={(event) => {
              if (event.currentTarget.scrollTop > 16) return;
              const cursor = Number(
                event.currentTarget.querySelector<HTMLElement>("[data-channel-load-older]")?.dataset
                  .channelLoadOlder,
              );
              if (Number.isInteger(cursor) && cursor > 0) {
                setOlder((current) => (current.includes(cursor) ? current : [cursor, ...current]));
              } else if (older.length === 0 && latest?.nextCursor != null) {
                setOlder([latest.nextCursor]);
              }
            }}
          >
            {older.length === 0 && latest?.nextCursor != null ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  if (latest.nextCursor !== null) setOlder([latest.nextCursor]);
                }}
              >
                Load older posts
              </Button>
            ) : null}
            {older.map((before, index) => (
              <OlderPosts
                key={before}
                entry={entry}
                before={before}
                readThrough={readThrough}
                filter={filter}
                utc={utc}
                search={search}
                first={index === 0}
                canWrite={canWrite}
                mutate={mutate}
                onOlder={(cursor) => setOlder((current) => [cursor, ...current])}
              />
            ))}
            {latest ? (
              latest.posts.length === 0 ? (
                <SideToolEmpty>
                  {entries.length === 1 && channel.kind === "alerts"
                    ? "No feeds yet. Alerts is empty."
                    : "No posts in this channel yet."}
                </SideToolEmpty>
              ) : (
                <PostList
                  entry={entry}
                  posts={latest.posts}
                  filter={filter}
                  utc={utc}
                  search={search}
                  readThrough={readThrough}
                  hasOlder={latest.nextCursor !== null}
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

function OlderPosts({
  before,
  first,
  readThrough,
  onOlder,
  ...props
}: PostListProps & {
  before: number;
  first: boolean;
  readThrough: number | null;
  onOlder: (before: number) => void;
}) {
  const result = useAtomValue(
    channelPosts({
      environmentId: props.entry.environmentId,
      input: { channelId: props.entry.channel.id, before, limit: 50 },
    }),
  );
  const page = AsyncResult.getOrElse(result, () => null);
  if (!page)
    return (
      <SideToolEmpty>
        {AsyncResult.isFailure(result) ? "Could not load older posts." : "Loading older posts…"}
      </SideToolEmpty>
    );
  return (
    <>
      {first && page.nextCursor !== null ? (
        <Button
          data-channel-load-older={page.nextCursor}
          size="sm"
          variant="ghost"
          onClick={() => {
            if (page.nextCursor !== null) onOlder(page.nextCursor);
          }}
        >
          Load older posts
        </Button>
      ) : null}
      <PostList
        {...props}
        posts={page.posts}
        readThrough={readThrough}
        hasOlder={page.nextCursor !== null}
      />
      {readThrough !== null &&
      before > readThrough &&
      page.posts[0] &&
      page.posts[0].id <= readThrough ? (
        <NewLine />
      ) : null}
    </>
  );
}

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
  const now = useNowMinute();
  const visible = posts
    .filter((post) => {
      if (query && !`${post.title}\n${post.body}`.toLowerCase().includes(query)) return false;
      if (props.filter === "dismissed") return !!post.alert?.dismissedAt;
      if (post.alert?.dismissedAt) return false;
      const snoozed = (post.alert?.snoozedUntil ?? "") > now;
      if (props.filter === "snoozed") return snoozed;
      if (snoozed) return false;
      if (props.filter === "flagged") return post.flagged;
      if (props.filter === "unacknowledged") return post.acknowledgedAt === null;
      return true;
    })
    .toReversed();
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
    <div key={post.id} className="min-w-0">
      {days[index] !== days[index - 1] ? (
        <div className="border-b px-3 py-1 text-xs text-muted-foreground">{days[index]}</div>
      ) : null}
      {post.id === newId ? <NewLine /> : null}
      <PostMessage {...props} post={post} />
    </div>
  ));
}

function NewLine() {
  return <div className="border-t border-warning px-3 text-xs text-warning">New</div>;
}

function ChannelPostTarget({
  entry,
  notificationId,
  postId,
  canWrite,
  mutate,
  utc,
}: Pick<PostListProps, "entry" | "canWrite" | "mutate" | "utc"> & {
  notificationId: string | null;
  postId: number | null;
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
  const now = useNowMinute();
  return (
    <div className="min-h-0 flex-1 overflow-auto">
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
              : (post.alert?.snoozedUntil ?? "") > now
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

function PostMessage({
  entry,
  post,
  canWrite,
  mutate,
}: Pick<PostListProps, "entry" | "canWrite" | "mutate"> & { post: ChannelPost }) {
  const { channel, environmentId } = entry;
  const [collapsed, setCollapsed] = useState(
    post.body.length > 600 || post.body.split("\n").length > 8,
  );
  const [deleting, setDeleting] = useState(false);
  const [presets, setPresets] = useState<ReturnType<typeof resolveSnoozePresets>>([]);
  const copy = useSideToolCopy();
  const navigate = useNavigate();
  const utc = useSideToolPreferences((state) => state.utc);
  const thread = post.alert?.threadId;
  const link = post.link && isWebUrl(post.link) ? post.link : undefined;
  const now = useNowMinute();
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
            ⋯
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
                  void readLocalApi()?.shell.openExternal(link);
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
                    {post.alert.snoozedUntil && post.alert.snoozedUntil > now ? (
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
                ? "text-destructive"
                : outcome === "P1" || outcome === "warn"
                  ? "text-warning"
                  : "text-success"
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
            const api = readLocalApi();
            if (!api) return;
            event.preventDefault();
            void api.shell.openExternal(link);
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
}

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
