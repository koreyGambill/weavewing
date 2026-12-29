import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import {
  mergeChannelPosts,
  useChannelScrollback,
  type SourcedPost,
  type ScrollbackReadHandler,
} from "./useChannelScrollback";
import {
  ALERTS_VIEW,
  ChannelBrowserHeader,
  ChannelBrowserSidebar,
  ChannelName,
  channelGroups,
  channelViewKey,
} from "./ChannelBrowser";
import { ChannelMuteItems } from "./ChannelMute";
import { minuteTickMs } from "@weave/client-runtime/clock";
import { channelMarkdownPreview } from "./channelMarkdownPreview";
import {
  alertReadThrough,
  isChannelPostSnoozed,
  newAnswersText,
} from "@weave/shared/feedPostState";
import { channelPostTime } from "./channelPostTime";
import type { ViewCountProps } from "../../views/ViewCount";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useAtomValue } from "@effect/atom-react";
import {
  type EnvironmentId,
  ThreadId,
  type ChannelDispatchInput,
  type ChannelPost,
  type ChannelPostInput,
  type ScopedThreadRef,
} from "@weave/contracts";
import { resolveSnoozePresets } from "@weave/client-runtime/state/thread-settled";
import { useNavigate } from "@tanstack/react-router";
import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import { openInitiative } from "../initiative/openInitiative";
import { useOpenThread } from "../ThreadOpenLink";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { createContext, memo, useContext, useRef, useState } from "react";

import {
  channelBellAttentionAtom,
  channelDispatch,
  channelPost,
  channelPosts,
  channelsAtom,
  type ChannelEntry,
} from "../../state/channels";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  ClockIcon,
  EyeIcon,
  ListFilterIcon,
  MonitorIcon,
  SettingsIcon,
  CalendarClockIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  ArrowUpRightIcon,
  FlagIcon,
  GlobeIcon,
  MessageSquareIcon,
  TriangleAlertIcon,
  UserIcon,
  BotIcon,
  CircleHelpIcon,
  BellIcon,
  ScrollTextIcon,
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
  sideToolDayHeading,
  formatSideToolTime,
  useSideToolPreferences,
} from "../SideToolFrame";
import { Badge } from "../ui/badge";
import { messageRevealNavigation } from "~/lib/assistantCitationNavigation";
import { Button, InlineButton } from "../ui/button";
import { useSideAreaThreadRef } from "../threadToolsHost";
import { useThreadShell, useThreadTitles } from "../../state/entities";
import { scheduledTaskTitlesByEnvironmentAtom } from "../../state/scheduledTasks";
import { channelSender, channelSenderThread } from "./channelSender";
import { ChannelSettings, ConfirmDelete, ChannelWriteDialog } from "./ChannelSettings";
import { PostIncident } from "./PostIncident";
import { ChannelPostPage } from "./ChannelPostPage";
import { ChannelPostReplies, OutsideBadge } from "./ChannelPostReplies";
import { FeedLinkDialog } from "./FeedLinkDialog";
import { feedNameAtom } from "./feedListener";
import { listenerPausedText, listenerWithoutFolderText } from "@weave/shared/feedListenerNotice";
import { addressesFeedName } from "@weave/shared/feedAddress";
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
import { ThreadSymbol, ThreadTitle } from "../ThreadTitle";
import { toastManager } from "../ui/toast";
import { reportGroupMutation } from "../sidebar/useGroupMutation";

type Entry = ChannelEntry;
type PostAction = Extract<ChannelDispatchInput, { type: "channel.post-action" }>["action"];
const PAGE_SIZE = 50;

type PostsQuery = Parameters<typeof channelPosts>[0];
const feedAccess = Atom.family((key: string) =>
  Atom.make(
    (get) =>
      new Map(
        (JSON.parse(key) as Entry["environmentId"][]).map((environmentId) => [
          environmentId,
          {
            write: get(channelDispatch.permissionAtom(environmentId)),
            post: get(channelPost.permissionAtom(environmentId)),
          },
        ]),
      ),
  ),
);

const feedHeads = Atom.family((key: string) =>
  Atom.make((get) => (JSON.parse(key) as PostsQuery[]).map((target) => get(channelPosts(target)))),
);

type Filter = "all" | "unacknowledged" | "flagged" | "snoozed" | "dismissed";

const EVENT_KINDS = {
  "goal-finished": { label: "Goal finished", Icon: TargetIcon },
  "initiative-done": { label: "Arc done", Icon: MilestoneIcon },
} as const;
const GOAL_CHECK_KIND = { label: "Goal check", Icon: TargetIcon } as const;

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
  const alertEntries = entries.filter((item) => item.channel.kind === "alerts");
  const showingPost = notificationId !== null || postId !== null;
  const requested = alertEnvironment
    ? alertEntries.find((item) => item.environmentId === alertEnvironment)
    : key === ALERTS_VIEW
      ? alertEntries[0]
      : entries.find((item) => item.key === key);
  const entry = requested ?? entries[0];
  if (showingPost && !requested) {
    return (
      <section aria-label="Feed" className="flex min-w-0 flex-1 flex-col">
        <div className="px-2 py-1">
          <Button size="sm" variant="ghost" onClick={() => openChannels()}>
            Back to feed
          </Button>
        </div>
        <SideToolEmpty>The post's channel is unavailable.</SideToolEmpty>
      </section>
    );
  }
  if (!entry) return <SideToolEmpty>No channels available.</SideToolEmpty>;
  const selected = channelViewKey(entry) === ALERTS_VIEW ? alertEntries : [entry];
  return (
    <FeedThreadContext value={threadRef}>
      <ChannelFeed
        key={channelViewKey(entry)}
        selected={selected}
        targetEntry={showingPost ? requested : undefined}
        entries={entries}
        notificationId={notificationId}
        postId={postId}
      />
    </FeedThreadContext>
  );
}

function ChannelFeed({
  selected,
  targetEntry,
  entries,
  notificationId,
  postId,
}: {
  selected: readonly Entry[];
  targetEntry: Entry | undefined;
  entries: readonly Entry[];
  notificationId: string | null;
  postId: number | null;
}) {
  const channel = selected[0]!.channel;
  const alerts = channel.kind === "alerts";
  const combined = alerts && selected.length > 1;
  const [machineFilter, setMachineFilter] = useState<ReadonlySet<Entry["environmentId"]>>(
    () => new Set(),
  );
  const included = selected.filter(({ environmentId }) => machineFilter.has(environmentId));
  const allMachines = included.length === 0 || included.length === selected.length;
  const selectedMachines = allMachines ? selected : included;
  const [filter, setFilter] = useState<Filter>("all");
  const [thisThread, setThisThread] = useState(false);
  const sideThread = useSideAreaThreadRef();
  const besideThread = selectedMachines.some(
    (item) => item.environmentId === sideThread?.environmentId,
  )
    ? sideThread
    : null;
  const besideTitle = useThreadShell(besideThread)?.title ?? "This thread";
  if (thisThread && besideThread === null) setThisThread(false);
  const threadFilter = thisThread ? besideThread : null;
  const narrowed = filter !== "all" || threadFilter !== null;
  const [search, setSearch] = useState("");
  const [settingsEntryKey, setSettingsEntryKey] = useState<string | null>(null);
  const [writeDialog, setWriteDialog] = useState<
    { mode: "create" } | { mode: "post"; key: string } | null
  >(null);
  const [publishedKeys, setPublishedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [posting, setPosting] = useState(false);
  const [readThrough, setReadThrough] = useState<ReadonlyMap<string, number>>(() => new Map());
  if (selected.some(({ key }) => !readThrough.has(key))) {
    const next = new Map(readThrough);
    for (const { key, channel } of selected) {
      if (!next.has(key)) next.set(key, channel.readThroughPostId ?? 0);
    }
    setReadThrough(next);
  }
  const seenAlerts = useRef(new Set<string>());
  const lastMarked = useRef(new Map<string, number>());
  const utc = useSideToolPreferences((state) => state.utc);
  const setUtc = useSideToolPreferences((state) => state.setUtc);
  const now = minuteTickMs(useNowMinute());

  const machines = [...new Map(entries.map((item) => [item.environmentId, item])).values()];
  const access = useAtomValue(
    feedAccess(JSON.stringify(machines.map(({ environmentId }) => environmentId).sort())),
  );
  const creatable = machines
    .filter(({ environmentId }) => access.get(environmentId)?.write)
    .map(({ environmentId, machineLabel }) => ({ environmentId, label: machineLabel }));
  const settingsEntry = entries.find(
    (item) => item.key === settingsEntryKey && access.get(item.environmentId)?.write,
  );
  const publishEntry =
    writeDialog?.mode === "post"
      ? entries.find((item) => item.key === writeDialog.key && access.get(item.environmentId)?.post)
      : undefined;
  const activeEntries = targetEntry ? [targetEntry] : selectedMachines;
  const readable = activeEntries.filter(
    (item) => threadFilter === null || item.environmentId === threadFilter.environmentId,
  );
  const targets = targetEntry
    ? []
    : readable.map((item) => ({
        key: item.key,
        target: {
          environmentId: item.environmentId,
          input: {
            channelId: item.channel.id,
            ...(filter === "unacknowledged" ? { unacknowledged: true } : {}),
            ...(filter === "flagged" ? { flagged: true } : {}),
            ...(threadFilter ? { threadId: threadFilter.threadId } : {}),
            limit: PAGE_SIZE,
          },
        },
        revision: item.channel.postsRevision ?? item.channel.latestPostAt,
      }));
  const heads = useAtomValue(feedHeads(JSON.stringify(targets.map(({ target }) => target))));
  const results = targets.map((source, index) => ({ ...source, result: heads[index]! }));
  const ready = new Set(
    results
      .filter(({ result }) => AsyncResult.isSuccess(result) && !result.waiting)
      .map(({ key }) => key),
  );
  const sources = results.map(({ result, ...source }) => ({
    ...source,
    latest: AsyncResult.getOrElse(result, () => null),
  }));
  const dispatch = useAtomCommand(channelDispatch, { reportFailure: false });
  const publish = useAtomCommand(channelPost, { reportFailure: false });

  const mutate = useStableCallback(
    async (environmentId: Entry["environmentId"], input: ChannelDispatchInput) => {
      const answer = await dispatch({ environmentId, input });
      reportGroupMutation(answer, "Could not update channel");
      return answer._tag === "Success";
    },
  );

  const markRead = useStableCallback((entry: Entry, postId: number | undefined) => {
    const { environmentId, channel, key } = entry;
    const previous = lastMarked.current.get(key) ?? 0;
    if (
      !access.get(environmentId)?.write ||
      postId === undefined ||
      postId <= Math.max(previous, channel.readThroughPostId ?? 0)
    )
      return;
    lastMarked.current.set(key, postId);
    void mutate(environmentId, { type: "channel.mark-read", channelId: channel.id, postId }).then(
      (ok) => {
        if (!ok && lastMarked.current.get(key) === postId) lastMarked.current.set(key, previous);
      },
    );
  });

  const markAllRead = ({ item, id }: { item: Entry; id: number }) => {
    markRead(item, id);
    const { id: channelId, unreadAnswers } = item.channel;
    if (unreadAnswers)
      void mutate(item.environmentId, {
        type: "channel.mark-answers-read",
        channelId,
        answerId: unreadAnswers.answerId,
      });
  };

  const soleEntry = activeEntries.length === 1 ? activeEntries[0] : undefined;
  const markTargetRead = (item: Entry, id: number | undefined) => {
    const previous = Math.max(
      item.channel.readThroughPostId ?? 0,
      lastMarked.current.get(item.key) ?? 0,
    );
    if (id === previous + 1) markRead(item, id);
  };
  const canRead = !targetEntry && !narrowed && !search.trim();
  const onRead = useStableCallback<Parameters<ScrollbackReadHandler>, void>(
    (reading, getReadPages) => {
      if (!canRead) return;
      if (!alerts) {
        if (soleEntry && ready.has(soleEntry.key) && reading.atBottom)
          markRead(soleEntry, reading.newestId);
        return;
      }
      for (const key of reading.visibleKeys()) seenAlerts.current.add(key);
      for (const { key, page } of getReadPages()) {
        const item = readable.find((entry) => entry.key === key);
        if (!item || !ready.has(key)) continue;
        const cursor = Math.max(
          item.channel.readThroughPostId ?? 0,
          lastMarked.current.get(key) ?? 0,
        );
        markRead(
          item,
          alertReadThrough(page, cursor, now, (post) =>
            seenAlerts.current.has(`${key}:${post.id}`),
          ),
        );
      }
    },
  );
  const {
    posts,
    viewport,
    onScroll,
    loadOlder,
    returnToLatest,
    getReadPages,
    gap,
    hasOlder,
    isLoading,
    loadFailed,
  } = useChannelScrollback({
    sources,
    active: !targetEntry,
    searching: Boolean(search.trim()),
    onRead,
  });

  const submitChannel = async (name: string, environmentId: Entry["environmentId"]) => {
    const result = await dispatch({ environmentId, input: { type: "channel.create", name } });
    if (result._tag === "Success") {
      const created = await Effect.runPromise(
        AtomRegistry.toStream(appAtomRegistry, channelsAtom).pipe(
          Stream.map((items) =>
            items.find(
              (item) => item.environmentId === environmentId && item.channel.name === name,
            ),
          ),
          Stream.filter((item): item is Entry => item !== undefined),
          Stream.runHead,
          Effect.timeoutOption("5 seconds"),
          Effect.map(Option.flatten),
        ),
      );
      if (Option.isSome(created)) selectChannel(created.value.key);
    }
    return result;
  };

  const submitPost = async (
    item: Entry,
    title: string,
    body: string,
    importance: ChannelPostInput["importance"],
  ) => {
    setPosting(true);
    const result = await publish({
      environmentId: item.environmentId,
      input: {
        name: item.channel.name,
        channelId: item.channel.id,
        title,
        body,
        ...(importance ? { importance } : {}),
      },
    });
    if (result._tag === "Success") {
      const key = `${item.key}:${result.value.id}`;
      setPublishedKeys((current) => new Set([...current, key]));
    }
    setPosting(false);
    return result;
  };

  const filters = [
    { value: "all", label: "All posts" },
    ...(alerts || channel.settings.mustAcknowledge || filter === "unacknowledged"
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

  const selectChannel = (key: string) =>
    useChannelSelection.setState({
      key,
      alertEnvironment: null,
      notificationId: null,
      postId: null,
    });
  const create = creatable.length ? () => setWriteDialog({ mode: "create" }) : undefined;
  const canChange = ({ environmentId }: Entry) => access.get(environmentId)?.write === true;
  const browser = { entries, selected, select: selectChannel, create, canChange };
  const guidance = soleEntry?.channel.settings.guidance;
  const readPages =
    canRead && alerts ? getReadPages() : sources.map(({ key, latest }) => ({ key, page: latest }));
  const markable = canRead
    ? readable.flatMap((item) => {
        const page = readPages.find(({ key }) => key === item.key)?.page;
        if (!page || !ready.has(item.key) || !access.get(item.environmentId)?.write) return [];
        const id = alerts
          ? alertReadThrough(page, item.channel.readThroughPostId ?? 0, now)
          : page.posts[0]?.id;
        return id === undefined ? [] : [{ item, id }];
      })
    : [];
  const writable = activeEntries.filter((item) => access.get(item.environmentId)?.write);
  const postable = activeEntries.filter((item) => access.get(item.environmentId)?.post);
  const startPost = (item: Entry) => setWriteDialog({ mode: "post", key: item.key });

  return (
    <section aria-label="Feed" className="@container/side-tool flex min-h-0 min-w-0 flex-1">
      <ChannelBrowserSidebar {...browser} />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <ChannelBrowserHeader {...browser} />
        <SideToolStrip
          name="Feed"
          search={{ value: search, onChange: setSearch, label: "Search posts" }}
          filter={
            <div className="flex shrink-0 items-center gap-0.5">
              <Menu>
                <FeedMenuTrigger label="Filter posts" Icon={ListFilterIcon} active={narrowed} />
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
              <Menu>
                <FeedMenuTrigger label="Display" Icon={EyeIcon} active={utc} />
                <MenuPopup align="end">
                  <MenuCheckboxItem checked={utc} onCheckedChange={setUtc} closeOnClick>
                    Show UTC
                  </MenuCheckboxItem>
                </MenuPopup>
              </Menu>
              {writable.length || postable.length ? (
                <Menu>
                  <FeedMenuTrigger label="Channel settings" Icon={SettingsIcon} />
                  <MenuPopup align="end">
                    {writable.map((item) => (
                      <MenuItem key={item.key} onClick={() => setSettingsEntryKey(item.key)}>
                        {combined ? `Settings · ${item.machineLabel}` : "Settings"}
                      </MenuItem>
                    ))}
                    {writable.length > 0 ? <ChannelMuteItems entries={writable} /> : null}
                    {markable.length > 0 ? (
                      <MenuItem onClick={() => markable.forEach(markAllRead)}>
                        Mark all read
                      </MenuItem>
                    ) : null}
                    {postable.map((item) => (
                      <MenuItem key={item.key} onClick={() => startPost(item)}>
                        {combined ? `New post · ${item.machineLabel}` : "New post"}
                      </MenuItem>
                    ))}
                  </MenuPopup>
                </Menu>
              ) : null}
            </div>
          }
          actions={null}
          overflowActions={null}
        />
        {combined && !targetEntry ? (
          <div
            role="group"
            aria-label="Alert machines"
            className="flex shrink-0 flex-wrap gap-1 border-b px-2 py-1.5"
          >
            <Button
              variant="contrast-outline"
              size="sm-pill"
              aria-pressed={allMachines}
              onClick={() => setMachineFilter(new Set())}
            >
              All machines
            </Button>
            {selected.map(({ environmentId, machineLabel }) => (
              <Button
                key={environmentId}
                variant="contrast-outline"
                size="sm-pill"
                className="max-w-full"
                aria-pressed={!allMachines && machineFilter.has(environmentId)}
                onClick={() => {
                  const next = new Set(included.map((entry) => entry.environmentId));
                  if (allMachines) next.clear();
                  if (next.has(environmentId)) next.delete(environmentId);
                  else next.add(environmentId);
                  setMachineFilter(next.size === selected.length ? new Set() : next);
                }}
              >
                <MonitorIcon aria-hidden />
                <span className="min-w-0 truncate">{machineLabel}</span>
              </Button>
            ))}
          </div>
        ) : null}
        {narrowed && !targetEntry ? (
          <div className="flex min-w-0 shrink-0 flex-wrap gap-1 border-b px-2 py-1">
            {filter !== "all" ? (
              <Badge
                variant="info-outline"
                size="control"
                render={<button type="button" />}
                aria-label={`Clear ${filters.find(({ value }) => value === filter)?.label} filter`}
                onClick={() => setFilter("all")}
              >
                {filters.find(({ value }) => value === filter)?.label}
                <XIcon aria-hidden />
              </Badge>
            ) : null}
            {threadFilter ? (
              <Badge
                variant="info-outline"
                size="control"
                className="max-w-full min-w-0"
                aria-label={`Showing only ${besideTitle}. Show all threads`}
                render={<button type="button" />}
                onClick={() => setThisThread(false)}
              >
                <ThreadTitle thread={threadFilter}>This thread: {besideTitle}</ThreadTitle>
                <XIcon aria-hidden />
              </Badge>
            ) : null}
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
        {soleEntry?.channel.listenerWithoutFolder === undefined ? null : (
          <ListenerWithoutFolder
            environmentId={soleEntry.environmentId}
            threadId={ThreadId.make(soleEntry.channel.listenerWithoutFolder)}
          />
        )}
        {soleEntry?.channel.listenerPausedAfter === undefined ? null : (
          <div
            role="status"
            className="flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2 text-xs text-warning-foreground"
          >
            <span className="min-w-40 flex-1">
              {listenerPausedText(soleEntry.channel.listenerPausedAfter)}
            </span>
            {access.get(soleEntry.environmentId)?.write ? (
              <Button
                size="sm-pill"
                variant="contrast-outline"
                onClick={() =>
                  void mutate(soleEntry.environmentId, {
                    type: "channel.resume-listener",
                    channelId: soleEntry.channel.id,
                  })
                }
              >
                Let it go on
              </Button>
            ) : null}
          </div>
        )}
        {targetEntry ? (
          <ChannelPostTarget
            entry={targetEntry}
            notificationId={notificationId}
            postId={postId}
            canWrite={access.get(targetEntry.environmentId)?.write === true}
            markRead={(id) => markTargetRead(targetEntry, id)}
            mutate={mutate}
            utc={utc}
          />
        ) : (
          <>
            {soleEntry?.channel.unreadAnswers ? (
              // Floats, so an answer that arrives moves nothing, and waits while one on screen settles.
              <div className="relative z-10 h-0 shrink-0">
                <div className="absolute start-1/2 top-2 -translate-x-1/2 rounded-full bg-popover transition-opacity delay-500 duration-150 starting:opacity-0">
                  <Button
                    size="sm-pill"
                    variant="outline"
                    onClick={() =>
                      openChannels(
                        soleEntry.key,
                        null,
                        null,
                        soleEntry.channel.unreadAnswers!.postId,
                      )
                    }
                  >
                    {newAnswersText(soleEntry.channel.unreadAnswers.count)}
                  </Button>
                </div>
              </div>
            ) : null}
            <div
              ref={viewport}
              data-feed-scroller
              aria-label="Channel scrollback"
              className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto [overflow-anchor:none]"
              onScroll={(event) => onScroll(event.currentTarget)}
            >
              {isLoading || (hasOlder && !search.trim()) ? (
                <Button size="sm" variant="ghost" disabled={isLoading} onClick={loadOlder}>
                  {isLoading
                    ? "Loading older posts…"
                    : loadFailed
                      ? "Retry loading older posts"
                      : "Load older posts"}
                </Button>
              ) : null}
              {posts.length > 0 ? (
                <PostList
                  entries={readable}
                  posts={posts}
                  filter={filter}
                  utc={utc}
                  search={search}
                  readThrough={readThrough}
                  publishedKeys={publishedKeys}
                  showNew={!posting}
                  hasOlder={hasOlder || isLoading}
                  access={access}
                  mutate={mutate}
                />
              ) : sources.every(({ latest }) => latest === null) ? (
                <SideToolEmpty>
                  {results.some(({ result }) => AsyncResult.isFailure(result))
                    ? "Could not load posts."
                    : "Loading posts…"}
                </SideToolEmpty>
              ) : (
                <>
                  <SideToolEmpty>
                    {threadFilter && filter === "all" && !search.trim()
                      ? `Nothing about ${besideTitle} in ${channel.name}.`
                      : narrowed || search.trim()
                        ? "No posts match this view."
                        : alerts
                          ? "No alerts in this view."
                          : "No posts in this channel yet."}
                  </SideToolEmpty>
                  {threadFilter ? (
                    <div className="flex justify-center px-2">
                      <Button size="sm" variant="outline" onClick={() => setThisThread(false)}>
                        Show all threads
                      </Button>
                    </div>
                  ) : soleEntry && postable.length === 1 && filter === "all" && !search.trim() ? (
                    <div className="flex justify-center px-2">
                      <Button size="sm" variant="outline" onClick={() => startPost(soleEntry)}>
                        New post
                      </Button>
                    </div>
                  ) : null}
                </>
              )}
              {sources.length > 1 &&
              sources.some(({ latest }) => latest === null) &&
              sources.some(({ latest }) => latest !== null) ? (
                <div role="status" className="px-3 py-2 text-xs text-muted-foreground">
                  {results.some(({ result }) => AsyncResult.isFailure(result))
                    ? "Some machines could not load posts."
                    : "Loading posts from other machines…"}
                </div>
              ) : null}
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
      {writeDialog?.mode === "create" ? (
        <ChannelWriteDialog
          mode="create"
          alerts={false}
          machines={creatable}
          preferredMachine={soleEntry?.environmentId}
          close={() => setWriteDialog(null)}
          submit={submitChannel}
        />
      ) : publishEntry ? (
        <ChannelWriteDialog
          mode="post"
          alerts={alerts}
          close={() => setWriteDialog(null)}
          submit={(title, body, importance) => submitPost(publishEntry, title, body, importance)}
        />
      ) : null}
      {settingsEntry ? (
        <ChannelSettings
          environmentId={settingsEntry.environmentId}
          channel={settingsEntry.channel}
          mutate={(input) => mutate(settingsEntry.environmentId, input)}
          close={() => setSettingsEntryKey(null)}
        />
      ) : null}
    </section>
  );
}

function FeedMenuTrigger({
  label,
  Icon,
  active = false,
}: {
  label: string;
  Icon: typeof EyeIcon;
  active?: boolean;
}) {
  return (
    <Tooltip>
      <MenuTrigger
        render={
          <TooltipTrigger
            render={
              <Button size="icon-sm" variant={active ? "secondary" : "ghost"} aria-label={label} />
            }
          />
        }
      >
        <Icon aria-hidden />
      </MenuTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

type PostListProps = {
  entries: readonly Entry[];
  posts: readonly SourcedPost[];
  filter: Filter;
  utc: boolean;
  search: string;
  access: ReadonlyMap<Entry["environmentId"], { write: boolean }>;
  mutate: (environmentId: Entry["environmentId"], input: ChannelDispatchInput) => Promise<boolean>;
};

function PostList({
  posts,
  readThrough,
  hasOlder = false,
  publishedKeys,
  showNew = true,
  entries,
  access,
  filter,
  utc,
  search,
  mutate,
}: PostListProps & {
  readThrough?: ReadonlyMap<string, number>;
  hasOlder?: boolean;
  publishedKeys?: ReadonlySet<string>;
  showNew?: boolean;
}) {
  const byKey = new Map(entries.map((item) => [item.key, item]));
  const query = search.trim().toLowerCase();
  const now = minuteTickMs(useNowMinute());
  const visible = posts
    .filter(({ sourceKey, post }) => {
      if (query && !`${post.title}\n${post.body}`.toLowerCase().includes(query)) return false;
      if (filter === "dismissed") return !!post.alert?.dismissedAt;
      if (post.alert?.dismissedAt) return false;
      const snoozed = isChannelPostSnoozed(post, now);
      if (filter === "snoozed") return snoozed;
      if (snoozed) return false;
      if (filter === "flagged") return post.flagged;
      if (filter === "unacknowledged") {
        return (
          (byKey.get(sourceKey)?.channel.settings.mustAcknowledge ||
            post.alert?.requiresAcknowledgment) &&
          post.acknowledgedAt === null
        );
      }
      return true;
    })
    .toReversed();
  const senderThreads = visible.flatMap(({ sourceKey, post }) => {
    const { environmentId } = byKey.get(sourceKey)!;
    const thread = channelSenderThread(post.author, environmentId);
    const saved = reminderThread(post, environmentId);
    return [thread, saved].filter((ref) => ref !== null);
  });
  const threadTitles = useThreadTitles(senderThreads);
  const taskTitles = useAtomValue(scheduledTaskTitlesByEnvironmentAtom);
  if (visible.length === 0) return <SideToolEmpty>No posts match this view.</SideToolEmpty>;
  const days = visible.map(({ post }) => sideToolDayHeading(post.createdAt, now, utc));
  const reachedReadCursor = new Set(
    hasOlder && readThrough
      ? posts
          .filter(({ post, sourceKey }) => post.id <= (readThrough.get(sourceKey) ?? 0))
          .map(({ sourceKey }) => sourceKey)
      : [],
  );
  const newKey =
    showNew && readThrough
      ? visible.find(
          ({ key, sourceKey, post }) =>
            post.id > (readThrough.get(sourceKey) ?? 0) &&
            !publishedKeys?.has(key) &&
            (!hasOlder || reachedReadCursor.has(sourceKey)),
        )?.key
      : undefined;
  return visible.map(({ key, sourceKey, post }, index) => {
    const { environmentId, channel, machineLabel } = byKey.get(sourceKey)!;
    const sender = channelSender(post.author, environmentId, threadTitles, taskTitles, post);
    const savedIn = reminderThread(post, environmentId);
    return (
      <div key={key} data-channel-post={post.id} data-channel-post-key={key} className="min-w-0">
        {days[index]?.label && days[index]?.key !== days[index - 1]?.key ? (
          <div className="border-b px-3 py-1 text-xs font-medium text-muted-foreground">
            {days[index]?.label}
          </div>
        ) : null}
        {key === newKey ? <NewLine /> : null}
        <PostMessage
          environmentId={environmentId}
          machineLabel={channel.kind === "alerts" ? machineLabel : undefined}
          channelId={channel.id}
          mustAcknowledge={channel.settings.mustAcknowledge}
          canWrite={access.get(environmentId)?.write === true}
          mutate={mutate}
          post={post}
          senderName={sender.name}
          senderKind={sender.kind}
          senderOutside={sender.outside}
          senderId={sender.id}
          reminderThreadTitle={
            savedIn ? (threadTitles.get(scopedThreadKey(savedIn)) ?? "its thread") : null
          }
          snoozed={isChannelPostSnoozed(post, now)}
        />
      </div>
    );
  });
}

function reminderThread(post: ChannelPost, environmentId: EnvironmentId) {
  return post.reminder && post.alert?.threadId
    ? scopeThreadRef(environmentId, ThreadId.make(post.alert.threadId))
    : null;
}

/** The message a due reminder is about: its thread and how it starts. Opens the thread there. */
function SavedMessageLink({
  environmentId,
  threadId,
  threadTitle,
  reminder: { messageId, excerpt },
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  threadTitle: string;
  reminder: NonNullable<ChannelPost["reminder"]>;
}) {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      aria-label={`Open message in ${threadTitle}${excerpt ? `: ${excerpt}` : ""}`}
      className="group/saved my-1 block w-full min-w-0 cursor-pointer rounded-sm text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      onClick={() => void navigate(messageRevealNavigation(environmentId, threadId, messageId))}
    >
      <span className="block truncate text-xs text-muted-foreground group-hover/saved:underline">
        {threadTitle}
      </span>
      {excerpt ? (
        <span className="line-clamp-2 text-foreground group-hover/saved:underline">{excerpt}</span>
      ) : null}
    </button>
  );
}

function NewLine() {
  return (
    <div className="flex items-center gap-2 px-3 pt-2 text-xs font-medium text-info-foreground">
      New
      <span aria-hidden className="h-px flex-1 bg-info/40" />
    </div>
  );
}

function ChannelPostTarget({
  entry,
  notificationId,
  postId,
  canWrite,
  markRead,
  mutate,
  utc,
}: Pick<PostListProps, "mutate" | "utc"> & {
  entry: Entry;
  canWrite: boolean;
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
      data-feed-scroller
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
          entries={[entry]}
          posts={mergeChannelPosts([{ key: entry.key, posts: [post] }])}
          filter={
            post.alert?.dismissedAt
              ? "dismissed"
              : isChannelPostSnoozed(post, now)
                ? "snoozed"
                : "all"
          }
          search=""
          utc={utc}
          access={new Map([[entry.environmentId, { write: canWrite }]])}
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

/** Says why messages wait when only the owner can help: the listening thread has no folder. */
function ListenerWithoutFolder({
  environmentId,
  threadId,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
}) {
  const openThread = useOpenThread();
  const thread = scopeThreadRef(environmentId, threadId);
  const title = useThreadShell(thread)?.title;
  return (
    <div
      role="status"
      className="flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2 text-xs text-warning-foreground"
    >
      <span className="min-w-40 flex-1">{listenerWithoutFolderText(title)}</span>
      <Button size="sm-pill" variant="contrast-outline" onClick={() => openThread(thread)}>
        Open thread
      </Button>
    </div>
  );
}

/** Said with its symbol, because a script can have any name, also yours or the app's. */
const BY_YOUR_SCRIPT = "Written by your script";

// Takes channel fields rather than the entry, which each channel list update replaces.
const PostMessage = memo(function PostMessage({
  environmentId,
  machineLabel,
  channelId,
  mustAcknowledge,
  post,
  senderName,
  senderKind,
  senderOutside,
  senderId,
  reminderThreadTitle,
  snoozed,
  canWrite,
  mutate,
}: Pick<PostListProps, "mutate"> & {
  canWrite: boolean;
  machineLabel?: string | undefined;
  environmentId: Entry["environmentId"];
  channelId: Entry["channel"]["id"];
  mustAcknowledge: boolean;
  post: ChannelPost;
  senderName: string;
  senderKind: ReturnType<typeof channelSender>["kind"];
  senderOutside: boolean;
  senderId: string | null;
  reminderThreadTitle: string | null;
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
  const { goalCheck } = post;
  const event = post.event ?? goalCheck;
  const senderThread = channelSenderThread(post.author, environmentId);
  const thread = post.alert?.threadId ?? event?.threadId ?? senderThread?.threadId ?? null;
  // New answers open with their post. Those that arrive later wait in its line, so nothing moves.
  const [answering, setAnswering] = useState(post.newAnswersFrom !== undefined);
  const [pageFailed, setPageFailed] = useState(false);
  const eventKind = post.event ? EVENT_KINDS[post.event.kind] : goalCheck ? GOAL_CHECK_KIND : null;
  const openThread = (threadId: string) =>
    openThreadRef(scopeThreadRef(environmentId, ThreadId.make(threadId)));
  const feedName = useAtomValue(feedNameAtom(environmentId));
  const addressed =
    !post.alert && addressesFeedName(`${post.title}\n\n${post.body ?? ""}`, feedName);
  // An event's headline often opens with the kind that already stands above it.
  const headline = eventKind
    ? post.title.replace(`${eventKind.label}: `, "")
    : addressed && post.title.toLowerCase().startsWith(`@${feedName} `)
      ? post.title.slice(feedName.length + 2)
      : post.title;
  const subjectInHeadline = event !== undefined && headline.includes(event.subject);
  const openSubject = goalCheck?.arcId
    ? () => openInitiative(environmentId, goalCheck.arcId!, { goalId: goalCheck.groupId })
    : post.event?.threadId
      ? () => openThread(post.event!.threadId!)
      : undefined;
  // The post's own link asks first like body links: its label is the poster's to write.
  const link = parseFeedDestination(post.link);
  const action = (value: PostAction) =>
    mutate(environmentId, {
      type: "channel.post-action",
      channelId,
      postId: post.id,
      action: value,
    });
  const overrideAlert = post.alert?.requiresAcknowledgment === true;
  const needsAck = (mustAcknowledge || overrideAlert) && post.acknowledgedAt === null;
  // A feed post that this reader can acknowledge says so beside its button instead.
  const showsPending = needsAck && (post.alert !== undefined || !canWrite);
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
      Automation: CalendarClockIcon,
      Script: ScrollTextIcon,
      System: BellIcon,
      User: UserIcon,
      Outside: GlobeIcon,
      Unknown: CircleHelpIcon,
    }[senderKind];
  const copyPost = () => copyToClipboard(`${post.title}\n\n${post.body}`, "post");
  const toggleFlag = () => void action({ type: post.flagged ? "unflag" : "flag" });
  const flagLabel = post.flagged ? "Unflag post" : "Flag post";
  const repeatCount = post.alert?.repeatCount ?? 0;
  const repeat = post.repeat;
  return (
    <article
      aria-label={post.title}
      className={`group/post grid min-w-0 grid-cols-[24px_minmax(0,1fr)] items-start gap-2.5 border-b border-l-2 px-3 py-3 wrap-anywhere ${needsAck ? "border-l-warning" : "border-l-transparent"}`}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <span
              aria-hidden
              className="grid size-6 place-items-center rounded-md bg-muted text-muted-foreground"
            />
          }
        >
          <ThreadSymbol
            thread={event ? null : senderThread}
            className="size-4.5"
            fallback={<SenderIcon className="size-3.5" />}
          />
        </TooltipTrigger>
        {senderKind === "Script" ? <TooltipPopup>{BY_YOUR_SCRIPT}</TooltipPopup> : null}
      </Tooltip>
      <div className="min-w-0">
        <div className="flex min-h-6 min-w-0 items-center gap-1 text-xs text-muted-foreground">
          <div className="flex min-w-0 flex-1 items-center gap-x-1.5">
            <span className="sr-only">
              {senderKind === "Script" ? BY_YOUR_SCRIPT : `${senderKind} sender`}:{" "}
            </span>
            {event && eventKind ? (
              <span className="flex min-w-0 items-baseline gap-x-1">
                <span className="shrink-0">{eventKind.label}</span>
                {subjectInHeadline ? null : (
                  <>
                    <span aria-hidden>·</span>
                    <span className="min-w-0 truncate">
                      <EventSubject open={openSubject}>{event.subject}</EventSubject>
                    </span>
                  </>
                )}
              </span>
            ) : senderThread ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      className="min-w-0 cursor-pointer truncate hover:text-foreground hover:underline"
                      onClick={() => openThread(senderThread.threadId)}
                    />
                  }
                >
                  {senderName}
                </TooltipTrigger>
                <TooltipPopup>Open thread {senderName}</TooltipPopup>
              </Tooltip>
            ) : (
              <span className="min-w-0 truncate">{senderName}</span>
            )}
            {senderOutside ? (
              <Tooltip>
                <TooltipTrigger render={<span className="inline-flex shrink-0" />}>
                  <OutsideBadge />
                </TooltipTrigger>
                <TooltipPopup className="max-w-xs">
                  Posted from outside this machine, through a sign-in or by a linked machine. Agents
                  here treat it as untrusted.
                </TooltipPopup>
              </Tooltip>
            ) : null}
            {machineLabel ? (
              // Takes only what the sender leaves: who wrote matters more than where.
              <span className="inline-flex max-w-max min-w-3 flex-1 items-center gap-1">
                <MonitorIcon aria-hidden className="size-3 shrink-0" />
                <span className="truncate">{machineLabel}</span>
              </span>
            ) : null}
            {post.kept ? (
              <span className="shrink-0">
                updated <PostTime value={post.kept.at} utc={utc} firstAt={post.createdAt} />
              </span>
            ) : (
              <PostTime value={post.createdAt} utc={utc} />
            )}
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
            {canWrite && !post.alert ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={`Answer ${post.title}`}
                      aria-expanded={answering}
                      onClick={() => setAnswering(!answering)}
                    />
                  }
                >
                  <MessageSquareIcon aria-hidden />
                </TooltipTrigger>
                <TooltipPopup>Answer</TooltipPopup>
              </Tooltip>
            ) : null}
            <Menu>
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
                {canWrite && !overrideAlert ? (
                  <>
                    {!post.alert || post.acknowledgedAt ? (
                      <MenuItem
                        onClick={() =>
                          void action({
                            type: post.acknowledgedAt ? "unacknowledge" : "acknowledge",
                          })
                        }
                      >
                        {post.acknowledgedAt
                          ? post.alert
                            ? "Mark unread"
                            : "Unacknowledge"
                          : "Acknowledge"}
                      </MenuItem>
                    ) : null}
                    <MenuItem onClick={toggleFlag}>{post.flagged ? "Unflag" : "Flag"}</MenuItem>
                    {post.alert ? (
                      <>
                        {snoozed ? (
                          <MenuItem onClick={() => void action({ type: "unsnooze" })}>
                            Unsnooze
                          </MenuItem>
                        ) : null}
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
        <div className="text-sm leading-snug font-semibold text-foreground">
          <PostOutcome post={post} />
          {addressed ? (
            <span className="me-1.5 inline-flex align-[1px]">
              <Badge size="sm" variant="info">
                @{feedName}
              </Badge>
            </span>
          ) : null}
          {event && subjectInHeadline ? (
            <>
              {headline.slice(0, headline.indexOf(event.subject))}
              <EventSubject open={openSubject}>{event.subject}</EventSubject>
              {headline.slice(headline.indexOf(event.subject) + event.subject.length)}
            </>
          ) : (
            headline
          )}
        </div>
        {post.flagged || showsPending || repeatCount > 0 || repeat ? (
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            {post.flagged ? (
              <span className="inline-flex items-center gap-1">
                <FlagIcon aria-hidden className="size-3" />
                Flagged
              </span>
            ) : null}
            {showsPending ? (
              <span className="text-warning-foreground">Needs acknowledgment</span>
            ) : null}
            {repeatCount > 0 ? <span>{repeatCount + 1} occurrences</span> : null}
            {repeat ? (
              <span>
                Posted {repeat.occurrences} times, last{" "}
                <PostTime value={repeat.lastSeenAt} utc={utc} postedAt={post.createdAt} />
              </span>
            ) : null}
          </div>
        ) : null}
        <PostIncident
          environmentId={environmentId}
          post={post}
          onEnd={canWrite ? () => void action({ type: "end-incident" }) : undefined}
        />
        {post.reminder && thread && reminderThreadTitle !== null ? (
          <SavedMessageLink
            environmentId={environmentId}
            threadId={ThreadId.make(thread)}
            threadTitle={reminderThreadTitle}
            reminder={post.reminder}
          />
        ) : null}
        {post.kept?.failedAt ? (
          <p className="text-xs">
            Update failed at <PostTime value={post.kept.failedAt} utc={utc} />: {post.kept.problem}{" "}
            This is from <PostTime value={post.kept.at} utc={utc} />.
          </p>
        ) : null}
        {post.page && !pageFailed ? (
          <ChannelPostPage
            environmentId={environmentId}
            page={post.page}
            title={post.title}
            onFailed={() => setPageFailed(true)}
            onOpenLink={(url) => setLinkPrompt(parseFeedDestination(url))}
          />
        ) : post.body ? (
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
        {goalCheck && thread ? (
          <div className="mt-1 text-xs">
            <InlineButton onClick={() => openThread(thread)}>
              <span className="underline decoration-muted-foreground/50">Agent’s thread</span>
            </InlineButton>
          </div>
        ) : null}
        {link ? (
          <div className="mt-1 text-xs">
            <InlineButton className="max-w-full" onClick={() => setLinkPrompt(link)}>
              <span className="min-w-0 truncate underline decoration-muted-foreground/50">
                {post.linkLabel ?? "Open link"}
              </span>
              <ArrowUpRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            </InlineButton>
          </div>
        ) : post.link ? (
          <div className="text-xs text-muted-foreground">{post.linkLabel ?? post.link}</div>
        ) : null}
        {inlineAlertActions ? (
          <div className="mt-1.5 mb-1 flex flex-wrap gap-1">
            {needsAck ? (
              <Button
                size="sm-pill"
                variant="contrast-outline"
                onClick={() => void action({ type: "acknowledge" })}
              >
                <CheckIcon aria-hidden />
                Acknowledge
              </Button>
            ) : null}
            {snoozed || overrideAlert ? null : (
              <Menu
                onOpenChange={(open) => {
                  if (open) refreshPresets();
                }}
              >
                <MenuTrigger render={<Button size="sm-pill" variant="outline" />}>
                  <ClockIcon aria-hidden className="hidden @min-[340px]/side-tool:block" />
                  Snooze
                  <ChevronDownIcon aria-hidden />
                </MenuTrigger>
                <MenuPopup>{snoozeItems}</MenuPopup>
              </Menu>
            )}
          </div>
        ) : null}
        {needsAck && canWrite && !post.alert ? (
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-warning-foreground">
            <span className="font-medium">Waiting for you</span>
            <Button
              size="sm-pill"
              variant="contrast-outline"
              onClick={() => void action({ type: "acknowledge" })}
            >
              <CheckIcon aria-hidden />
              Acknowledge
            </Button>
          </div>
        ) : null}
        <ChannelPostReplies
          environmentId={environmentId}
          postTitle={post.title}
          postedAt={post.createdAt}
          replies={post.replies ?? NO_REPLIES}
          newAnswersFrom={post.newAnswersFrom}
          onSeen={(answerId) =>
            mutate(environmentId, {
              type: "channel.mark-answers-read",
              channelId,
              postId: post.id,
              answerId,
            })
          }
          taken={post.taken}
          refusedBy={post.refusedBy}
          open={answering}
          setOpen={setAnswering}
          canWrite={canWrite}
          send={(body) => action({ type: "reply", body })}
          onOpenLink={setLinkPrompt}
        />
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

const NO_REPLIES: NonNullable<ChannelPost["replies"]> = [];

/** What an event post is about, as a link to it where there is one to open. */
function EventSubject({ open, children }: { open: (() => void) | undefined; children: string }) {
  return open ? (
    <button
      type="button"
      className="cursor-pointer text-start decoration-muted-foreground/50 hover:underline"
      onClick={open}
    >
      {children}
    </button>
  ) : (
    children
  );
}

function PostTime({
  value,
  utc,
  postedAt,
  firstAt,
}: {
  value: string;
  utc: boolean;
  postedAt?: string;
  /** When a post that is renewed in place was first written, told only on pointing. */
  firstAt?: string;
}) {
  const full = formatSideToolTime(value, utc);
  return (
    <Tooltip>
      <TooltipTrigger
        render={<time dateTime={value} className="shrink-0 whitespace-nowrap tabular-nums" />}
      >
        {channelPostTime(value, utc, postedAt)}
      </TooltipTrigger>
      <TooltipPopup>
        {full}
        {firstAt ? <span className="block">First: {formatSideToolTime(firstAt, utc)}</span> : null}
      </TooltipPopup>
    </Tooltip>
  );
}

/** Says how it went. Success stays quiet, and amber is left to posts that wait for the reader. */
function PostOutcome({ post }: { post: ChannelPost }) {
  if (post.alert) {
    const urgent = post.alert.importance === "urgent";
    const handled = post.acknowledgedAt !== null || post.alert.dismissedAt !== null;
    return (
      <span
        className={
          urgent
            ? "text-destructive-foreground"
            : handled
              ? "text-muted-foreground"
              : "text-warning-foreground"
        }
      >
        {urgent ? "P0" : "P1"} ·{" "}
      </span>
    );
  }
  switch (post.outcome) {
    case "none":
      return null;
    case "ok":
      return (
        <>
          <CheckIcon
            aria-hidden
            className="me-1 inline size-3.5 align-[-2px] text-success-foreground"
          />
          <span className="sr-only">Succeeded: </span>
        </>
      );
    case "warn":
      return (
        <>
          <TriangleAlertIcon
            aria-hidden
            className="me-1 inline size-3.5 align-[-2px] text-muted-foreground"
          />
          <span className="sr-only">Warning: </span>
        </>
      );
    case "fail":
      return <span className="text-destructive-foreground">Failed: </span>;
  }
}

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
  const selected = entries.find((item) => item.key === key);
  const selectedKey = selected ? channelViewKey(selected) : (key ?? ALERTS_VIEW);
  return (
    <div className="flex min-h-0 flex-col overflow-auto">
      {channelGroups(entries)
        .flatMap(({ rows }) => rows)
        .map((row) => {
          const key = channelViewKey(row[0]!);
          return (
            <div key={key} className="grid grid-cols-[minmax(0,1fr)]">
              <Button
                size="sm-multiline"
                variant="ghost-toggle"
                aria-pressed={selectedKey === key}
                onClick={() => openChannels(key)}
              >
                <ChevronDownIcon aria-hidden className="invisible" />
                <span className="flex min-w-0 flex-1 items-center gap-1 text-left">
                  <ChannelName entries={row} qualified />
                </span>
              </Button>
            </div>
          );
        })}
    </div>
  );
}
