import { useAtomValue } from "@effect/atom-react";
import { minuteTickMs } from "@weave/client-runtime/clock";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import type { AtomCommandResult } from "@weave/client-runtime/state/runtime";
import {
  ThreadId,
  type ChannelDispatchInput,
  type ChannelPost,
  type ChannelPostInput,
  type ChannelPostsInput,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@weave/contracts";
import {
  channelFlow,
  isOwnMessage,
  isUnreadMessage,
  matchesSearch,
  postFromText,
  searchWord,
  type FlowMessage,
  type SearchWord,
} from "@weave/shared/channelFlow";
import { listenerPausedText, listenerWithoutFolderText } from "@weave/shared/feedListenerNotice";
import {
  alertReadThrough,
  answersReadThrough,
  channelReadState,
  isChannelPostSnoozed,
  newAnswers,
  readUpTo,
  unreadPostCount,
  type ChannelReadState,
} from "@weave/shared/feedPostState";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import * as Stream from "effect/Stream";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  EllipsisIcon,
  LayersIcon,
  SettingsIcon,
  XIcon,
} from "lucide-react";
import {
  useDeferredValue,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
} from "react";
import { flushSync } from "react-dom";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useStableCallback } from "../../hooks/useStableCallback";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import {
  channelBellAttentionAtom,
  channelDispatch,
  channelHeads,
  channelPost,
  channelPosts,
  channelsAtom,
  type ChannelEntry,
} from "../../state/channels";
import { useThreadShell } from "../../state/entities";
import { useAtomCommand } from "../../state/use-atom-command";
import type { ViewCountProps } from "../../views/ViewCount";
import { reportGroupMutation } from "../sidebar/useGroupMutation";
import { SideToolEmpty, useSideToolPreferences } from "../SideToolFrame";
import { useOpenThread } from "../ThreadOpenLink";
import { useSideAreaThreadRef } from "../threadToolsHost";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuItemDetail,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ChannelComposer } from "./ChannelComposer";
import { CatchUp } from "./CatchUp";
import { FeedThreadContext, type MutateChannel } from "./ChannelMessage";
import { MessageList, type ChannelAccess } from "./ChannelMessageList";
import { ChannelMuteItems } from "./ChannelMute";
import { openChannels, useChannelRail, useChannelSelection } from "./channelNavigation";
import { ChannelCount, ChannelList, ChannelPills } from "./ChannelPicker";
import { ALERTS_VIEW, channelRows, channelViewKey, type ChannelRow } from "./channelRows";
import { ChannelSearch } from "./ChannelSearch";
import { ChannelWriteDialog } from "./ChannelDialogs";
import { useChannelPreferences } from "./channelPreferences";
import { ChannelSettings } from "./ChannelSettings";
import { mergeChannelPosts } from "./channelScrollback";
import { useChannelScrollback, visiblePostKeys } from "./useChannelScrollback";
import { useChannelVisit, useSeenPosts } from "./channelVisit";
import { WithHint } from "./WithHint";
import { useSearchHighlight } from "./useSearchHighlight";
import { useSeenOnScreen } from "./useSeenOnScreen";

type Entry = ChannelEntry;
const PAGE_SIZE = 50;
/** Each channel brings its own page to "All", so a page is shorter there. */
const PAGE_SIZE_TOGETHER = 20;
const WAITS_FOR_ALL_MS = 1000;
/** The way back to the first new message can take several pages. */
const WAITS_TO_OPEN_MS = 4000;
/** How close to the last drawn message the reader gets before the next ones are drawn. */
const DRAWS_BELOW_AT = 600;
/** What still shows of the messages before the first new one. */
const BEFORE_NEW = 10;
/** The most a server sends at once, for lists that the server filters. */
const LARGEST_PAGE = 100;
/** Each message takes a while to draw, so older ones wait until the reader scrolls towards them. */
const DRAWN = 60;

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

type Tab = "all" | "unread" | "waiting" | "snoozed" | "todo" | "saved";
const TABS = [
  { value: "all", label: "Everything" },
  { value: "unread", label: "Unread" },
  { value: "todo", label: "To do" },
  { value: "saved", label: "Saved" },
] as const;
const ALERT_TABS = [
  ...TABS.slice(0, 2),
  { value: "waiting", label: "Waiting for you" },
  { value: "snoozed", label: "Snoozed" },
  ...TABS.slice(2),
] as const;
/** These show every message of their kind, however old, so each asks the server on its own. */
const WHOLE_LISTS: Partial<Record<Tab, Partial<ChannelPostsInput>>> = {
  waiting: { unacknowledged: true, limit: LARGEST_PAGE },
  snoozed: { limit: LARGEST_PAGE },
  todo: { todo: true, limit: LARGEST_PAGE },
  saved: { flagged: true, limit: LARGEST_PAGE },
};

/** Hosts all channels, or the selected one, in the side tool. */
export function ChannelsView({ threadRef = null }: { threadRef?: ScopedThreadRef | null }) {
  const entries = useAtomValue(channelsAtom);
  useChannelVisit(entries);
  const { key, alertEnvironment, notificationId, postId } = useChannelSelection();
  const alertEntries = entries.filter((item) => item.channel.kind === "alerts");
  const requested = alertEnvironment
    ? alertEntries.find((item) => item.environmentId === alertEnvironment)
    : key === ALERTS_VIEW
      ? alertEntries[0]
      : entries.find((item) => item.key === key);
  if ((notificationId !== null || postId !== null) && !requested) {
    return (
      <section aria-label="Channels" className="flex min-w-0 flex-1 flex-col">
        <div className="px-2 py-1">
          <Button size="sm" variant="ghost" onClick={() => openChannels()}>
            Show all channels
          </Button>
        </div>
        <SideToolEmpty>The message’s channel is unavailable.</SideToolEmpty>
      </section>
    );
  }
  if (entries.length === 0) return <SideToolEmpty>No channels available.</SideToolEmpty>;
  const selectedKey = requested ? channelViewKey(requested) : null;
  const target =
    requested && (notificationId !== null || postId !== null)
      ? { entry: requested, notificationId, postId }
      : null;
  return (
    <FeedThreadContext value={threadRef}>
      <ChannelsPage entries={entries} selectedKey={selectedKey} target={target} />
    </FeedThreadContext>
  );
}

type Target = { entry: Entry; notificationId: string | null; postId: number | null };

const selectChannel = (key: string | null) => {
  useChannelSelection.setState({ key, alertEnvironment: null, notificationId: null, postId: null });
  useChannelPreferences.setState({ lastChannel: key });
};

function ChannelsPage({
  entries,
  selectedKey,
  target,
}: {
  entries: readonly Entry[];
  selectedKey: string | null;
  target: Target | null;
}) {
  const [typed, setTyped] = useState("");
  // The list follows when it can, so typing never waits for it.
  const searchedFor = useDeferredValue(typed);
  const [words, setWords] = useState<readonly SearchWord[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [catchingUp, setCatchingUp] = useState(false);
  // The button stays while it has the focus, which comes back to it from Catch up.
  const catchUpButton = useRef<HTMLButtonElement>(null);
  const [onCatchUp, setOnCatchUp] = useState(false);
  const [writeDialog, setWriteDialog] = useState<"channel" | "alert" | null>(null);
  const utc = useSideToolPreferences((state) => state.utc);
  const apart = useChannelPreferences((state) => state.apart);
  const machines = [...new Map(entries.map((item) => [item.environmentId, item])).values()];
  const access = useAtomValue(
    feedAccess(JSON.stringify(machines.map(({ environmentId }) => environmentId).sort())),
  );
  const dispatch = useAtomCommand(channelDispatch, { reportFailure: false });
  const publish = useAtomCommand(channelPost, { reportFailure: false });
  const mutate = useStableCallback(
    async (environmentId: Entry["environmentId"], input: ChannelDispatchInput) => {
      const answer = await dispatch({ environmentId, input });
      reportGroupMutation(answer, "Could not update channel");
      return answer._tag === "Success";
    },
  );

  const rows = channelRows(entries);
  // News would otherwise move the channels while the user reaches for one.
  const [order, setOrder] = useState<readonly string[]>(() => rows.map(({ key }) => key));
  if (rows.some(({ key }) => !order.includes(key)))
    setOrder([...order, ...rows.map(({ key }) => key).filter((key) => !order.includes(key))]);
  rows.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
  const row = rows.find(({ key }) => key === selectedKey) ?? null;
  const canChange = ({ environmentId }: Entry) => access.get(environmentId)?.write === true;
  const picker = { rows, selected: selectedKey, select: selectChannel, canChange };
  const writable = (row?.entries ?? []).filter(canChange);
  const creatable = machines
    .filter(canChange)
    .map(({ environmentId, machineLabel }) => ({ environmentId, label: machineLabel }));
  const alertEntries = row?.alerts
    ? row.entries.filter(({ environmentId }) => access.get(environmentId)?.post)
    : [];
  const [thisThread, setThisThread] = useState(false);
  const sideThread = useSideAreaThreadRef();
  const besideTitle = useThreadShell(sideThread)?.title ?? "This thread";
  if (thisThread && sideThread === null) setThisThread(false);
  const threadFilter = thisThread ? sideThread : null;
  const tabs = (row?.alerts ? ALERT_TABS : TABS).filter(
    ({ value }) =>
      value !== "todo" ||
      (row?.entries ?? entries).some(({ channel }) => channelReadState(channel).single),
  );
  const [chosenTab, setTab] = useState<Tab>("all");
  const tab = tabs.some(({ value }) => value === chosenTab) ? chosenTab : "all";
  const conversation = useRef<ConversationActions>(null);
  // Opening a conversation once more leads to what is new in it, wherever the reader went since.
  const [opening, setOpening] = useState(0);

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

  const post = (item: Entry, input: Pick<ChannelPostInput, "title" | "body" | "importance">) =>
    publish({
      environmentId: item.environmentId,
      input: { name: item.channel.name, channelId: item.channel.id, ...input },
    });

  const readable = target
    ? [target.entry]
    : (row?.entries ?? entries.filter((item) => !apart.includes(channelViewKey(item)))).filter(
        (item) => threadFilter === null || item.environmentId === threadFilter.environmentId,
      );
  const news = rows.some(({ unread }) => unread > 0);
  return (
    <section
      aria-label="Channels"
      className="@container/side-tool relative flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <div
        inert={catchingUp}
        className="inert:invisible grid shrink-0 grid-cols-[minmax(0,1fr)] gap-2 border-b px-3 pt-2.5 pb-1.5"
      >
        <div className="flex min-w-0 items-start gap-1.5">
          <ChannelSearch
            label={row ? `Search ${row.name}` : "Search all channels"}
            typed={typed}
            words={words}
            onTyped={setTyped}
            onWords={setWords}
          />
          <Menu>
            <MenuTrigger
              render={<Button size="icon" variant="ghost" aria-label="More for channels" />}
            >
              <EllipsisIcon aria-hidden />
            </MenuTrigger>
            <MenuPopup align="end">
              {target || threadFilter || WHOLE_LISTS[tab] ? null : (
                <MenuItem onClick={() => conversation.current?.markAllRead()}>
                  Mark all as read
                </MenuItem>
              )}
              {writable.length > 0 ? <ChannelMuteItems entries={writable} /> : null}
              <MenuCheckboxItem
                checked={threadFilter !== null}
                disabled={sideThread === null}
                closeOnClick
                onCheckedChange={setThisThread}
              >
                Only this thread
                {sideThread ? <MenuItemDetail>{besideTitle}</MenuItemDetail> : null}
              </MenuCheckboxItem>
              {alertEntries.length > 0 || creatable.length > 0 ? <MenuSeparator /> : null}
              {alertEntries.length > 0 ? (
                <MenuItem onClick={() => setWriteDialog("alert")}>New alert</MenuItem>
              ) : null}
              {creatable.length > 0 ? (
                <MenuItem onClick={() => setWriteDialog("channel")}>New channel</MenuItem>
              ) : null}
            </MenuPopup>
          </Menu>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label="Channel settings"
                  onClick={() => setSettingsOpen(true)}
                />
              }
            >
              <SettingsIcon aria-hidden />
            </TooltipTrigger>
            <TooltipPopup>Settings</TooltipPopup>
          </Tooltip>
        </div>
        <ChannelPills {...picker} />
        {threadFilter ? (
          <div className="flex min-w-0">
            <Badge
              variant="info-outline"
              size="control"
              className="max-w-full min-w-0"
              aria-label={`Showing only ${besideTitle}. Show all threads`}
              render={<button type="button" />}
              onClick={() => setThisThread(false)}
            >
              <span className="min-w-0 truncate">Only {besideTitle}</span>
              <XIcon aria-hidden />
            </Badge>
          </div>
        ) : null}
        <div
          role="group"
          aria-label="Messages to show"
          className="flex flex-wrap items-center gap-x-2.5 gap-y-1 @min-[360px]/side-tool:gap-x-3.5"
        >
          {tabs.map(({ value, label }) => (
            <button
              key={value}
              type="button"
              aria-pressed={tab === value}
              className="cursor-pointer border-b-2 border-transparent py-0.5 text-xs whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-pressed:border-primary aria-pressed:text-foreground"
              onClick={() => setTab(value)}
            >
              {label}
            </button>
          ))}
          {news || onCatchUp ? (
            <div className="ms-auto">
              <Button
                ref={catchUpButton}
                size="xs"
                variant="outline"
                aria-label="Catch up"
                title="Catch up"
                onFocus={() => setOnCatchUp(true)}
                onBlur={() => setOnCatchUp(false)}
                onClick={() => {
                  if (news) setCatchingUp(true);
                }}
              >
                {/* In a narrow panel the word would need a line of its own. */}
                <LayersIcon aria-hidden className="@min-[360px]/side-tool:hidden" />
                <span className="hidden @min-[360px]/side-tool:inline">Catch up</span>
              </Button>
            </div>
          ) : null}
        </div>
      </div>
      <div inert={catchingUp} className="flex min-h-0 flex-1 inert:invisible">
        <ChannelList {...picker} />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {row && !row.alerts ? (
            <ChannelNotices
              entry={row.entries[0]!}
              canWrite={writable.length > 0}
              mutate={mutate}
            />
          ) : null}
          {target ? (
            <TargetMessage target={target} access={access} mutate={mutate} utc={utc} />
          ) : (
            <Conversation
              key={`${selectedKey ?? "all"}:${WHOLE_LISTS[tab] ? tab : ""}:${opening}`}
              openAtNew={() => setOpening((current) => current + 1)}
              actions={conversation}
              covered={catchingUp}
              together={row === null}
              row={row}
              rows={rows}
              readable={readable}
              access={access}
              tab={tab}
              typed={searchedFor}
              words={words}
              threadId={threadFilter?.threadId}
              utc={utc}
              mutate={mutate}
              post={post}
            />
          )}
        </div>
      </div>
      {writeDialog === "channel" ? (
        <ChannelWriteDialog
          mode="create"
          alerts={false}
          machines={creatable}
          preferredMachine={row?.entries.length === 1 ? row.entries[0]!.environmentId : undefined}
          close={() => setWriteDialog(null)}
          submit={submitChannel}
        />
      ) : writeDialog === "alert" && alertEntries.length > 0 ? (
        <ChannelWriteDialog
          mode="post"
          alerts
          machines={alertEntries.map(({ environmentId, machineLabel }) => ({
            environmentId,
            label: machineLabel,
          }))}
          close={() => setWriteDialog(null)}
          submit={(title, body, importance, environmentId) =>
            post(
              alertEntries.find((entry) => entry.environmentId === environmentId)!,
              {
                title,
                body,
                ...(importance ? { importance } : {}),
              },
            )
          }
        />
      ) : null}
      {settingsOpen ? (
        <ChannelSettings
          rows={rows}
          openOn={writable[0]?.key ?? null}
          canChange={canChange}
          mutate={mutate}
          create={creatable.length > 0 ? () => setWriteDialog("channel") : undefined}
          close={() => setSettingsOpen(false)}
        />
      ) : null}
      {catchingUp ? (
        <CatchUp
          rows={rows}
          access={access}
          utc={utc}
          mutate={mutate}
          close={() => {
            flushSync(() => {
              setOnCatchUp(true);
              setCatchingUp(false);
            });
            catchUpButton.current?.focus({ preventScroll: true });
          }}
        />
      ) : null}
    </section>
  );
}

/** What a channel says about itself: its guidance, and why its listening thread waits. */
function ChannelNotices({
  entry: { channel, environmentId },
  canWrite,
  mutate,
}: {
  entry: Entry;
  canWrite: boolean;
  mutate: MutateChannel;
}) {
  return (
    <>
      {channel.settings.guidance ? (
        <WithHint hint={channel.settings.guidance}>
          <p
            aria-label="Guidance for agents"
            className="shrink-0 truncate border-b px-3 py-1 text-xs text-muted-foreground"
          >
            {channel.settings.guidance}
          </p>
        </WithHint>
      ) : null}
      {channel.listenerWithoutFolder === undefined ? null : (
        <ListenerWithoutFolder
          environmentId={environmentId}
          threadId={ThreadId.make(channel.listenerWithoutFolder)}
        />
      )}
      {channel.listenerPausedAfter === undefined ? null : (
        <div
          role="status"
          className="flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2 text-xs text-warning-foreground"
        >
          <span className="min-w-40 flex-1">{listenerPausedText(channel.listenerPausedAfter)}</span>
          {canWrite ? (
            <Button
              size="sm-pill"
              variant="contrast-outline"
              onClick={() =>
                void mutate(environmentId, {
                  type: "channel.resume-listener",
                  channelId: channel.id,
                })
              }
            >
              Let it go on
            </Button>
          ) : null}
        </div>
      )}
    </>
  );
}

type ReadStates = ReadonlyMap<string, ChannelReadState>;
type ConversationActions = { markAllRead: () => void };

function Conversation({
  actions,
  openAtNew,
  covered,
  together,
  row,
  rows,
  readable,
  access,
  tab,
  typed,
  words,
  threadId,
  utc,
  mutate,
  post,
}: {
  actions: Ref<ConversationActions>;
  openAtNew: () => void;
  /** Something lies over the messages, so nobody sees them. */
  covered: boolean;
  together: boolean;
  row: ChannelRow | null;
  rows: readonly ChannelRow[];
  readable: readonly Entry[];
  access: ChannelAccess;
  tab: Tab;
  typed: string;
  words: readonly SearchWord[];
  threadId: ThreadId | undefined;
  utc: boolean;
  mutate: MutateChannel;
  post: (
    entry: Entry,
    input: Pick<ChannelPostInput, "title" | "body">,
  ) => Promise<AtomCommandResult<Pick<ChannelPost, "id">, unknown>>;
}) {
  const now = minuteTickMs(useNowMinute());
  const readsBySeeing = useChannelPreferences((state) => state.readsBy === "seeing");
  // Where reading stood when the page opened, so the "New" line stays while the dots fade.
  const [openedAt, setOpenedAt] = useState<ReadStates>(() => new Map());
  const states = new Map(
    readable.map(({ key, channel }) => [key, channelReadState(channel)] as const),
  );
  if (readable.some(({ key }) => !openedAt.has(key)))
    setOpenedAt(new Map([...states, ...openedAt]));
  const [answering, setAnswering] = useState<{ key: string; post: ChannelPost } | null>(null);
  const seen = useRef(new Set<string>());
  const marked = useRef(new Map<string, { id: number; revision: number | undefined }>());

  const whole = WHOLE_LISTS[tab];
  const targets = readable.map((item) => ({
    key: item.key,
    target: {
      environmentId: item.environmentId,
      input: {
        channelId: item.channel.id,
        ...(threadId ? { threadId } : {}),
        limit: together ? PAGE_SIZE_TOGETHER : PAGE_SIZE,
        ...whole,
      },
    },
    revision: item.channel.postsRevision ?? item.channel.latestPostAt,
    opensThere: !whole,
    reachTo: whole ? 0 : readUpTo(openedAt.get(item.key) ?? states.get(item.key)!),
    alerts: item.channel.kind === "alerts",
  }));
  const heads = useAtomValue(channelHeads(JSON.stringify(targets.map(({ target }) => target))));
  // Drawing each channel as it arrives would draw "All" once per channel.
  const [started, setStarted] = useState(false);
  const [waited, setWaited] = useState(false);
  if (!started && heads.every((result) => !AsyncResult.isInitial(result))) setStarted(true);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- a slow machine holds the others back only this long
  useEffect(() => {
    const start = window.setTimeout(() => setStarted(true), WAITS_FOR_ALL_MS);
    const show = window.setTimeout(() => setWaited(true), WAITS_TO_OPEN_MS);
    return () => {
      window.clearTimeout(start);
      window.clearTimeout(show);
    };
  }, []);
  const sources = targets.map((source, index) => ({
    ...source,
    latest: started ? AsyncResult.getOrElse(heads[index]!, () => null) : null,
  }));
  const failed = heads.some((result) => AsyncResult.isFailure(result));
  const search = searchWord(typed);
  const searched = search ? [...words, search] : words;
  const filtering = tab !== "all" || searched.length > 0;
  const [opened, setOpened] = useState(false);
  const [room, setRoom] = useState(DRAWN);
  // The last drawn message, or null while the newest ones are drawn.
  const [drawnTo, setDrawnTo] = useState<Pick<FlowMessage, "key" | "at"> | null>(null);
  const moreBelow = drawnTo !== null && !filtering;
  const waiting = useRef(0);
  const drawOlder = useStableCallback((fetches: boolean) => {
    const draws = waiting.current > 0;
    if (draws || fetches) setRoom((current) => current + DRAWN);
    return draws;
  });
  const byKey = new Map(readable.map((item) => [item.key, item]));
  const markRead = (entry: Entry, id: number | undefined) => {
    const { environmentId, channel, key } = entry;
    // The server may stop at a snoozed alert, so a change in the channel asks again.
    const last = marked.current.get(key);
    const asked = last && last.revision === channel.postsRevision ? last.id : 0;
    const before = Math.max(asked, states.get(key)!.position);
    if (!access.get(environmentId)?.write || id === undefined || id <= before) return;
    marked.current.set(key, { id, revision: channel.postsRevision });
    void mutate(environmentId, {
      type: "channel.mark-read",
      channelId: channel.id,
      postId: id,
    }).then((saved) => {
      if (!saved) marked.current.delete(key);
    });
  };
  const answersMarked = useRef(new Map<string, number>());
  /** Marks each post's new answers read up to the first one that was not seen, in whatever order. */
  const advanceAnswers = () => {
    for (const { key: postKey, sourceKey, post, reply } of flow) {
      const entry = byKey.get(sourceKey);
      if (reply || !entry || !access.get(entry.environmentId)?.write) continue;
      const fresh = newAnswers(post.replies, post.newAnswersFrom).map(({ id }) => id);
      const answerId = answersReadThrough(
        fresh,
        new Set(fresh.filter((id) => seen.current.has(`${postKey}:${id}`))),
      );
      if (answerId === undefined || answerId <= (answersMarked.current.get(postKey) ?? 0)) continue;
      answersMarked.current.set(postKey, answerId);
      void mutate(entry.environmentId, {
        type: "channel.mark-answers-read",
        channelId: post.channelId,
        postId: post.id,
        answerId,
      }).then((saved) => {
        if (!saved) answersMarked.current.delete(postKey);
      });
    }
  };
  const advance = useStableCallback((getPages: typeof getReadPages) => {
    if (!readsBySeeing || covered || threadId || whole || !opened) return;
    for (const { key, page } of getPages()) {
      const entry = byKey.get(key);
      const state = states.get(key);
      if (!entry || !state || state.single) continue;
      // Only as far as every message was seen, so none is lost between two that were.
      markRead(
        entry,
        alertReadThrough(
          page,
          state.position,
          now,
          (post) => isOwnMessage(post) || seen.current.has(`${key}:${post.id}`),
        ),
      );
    }
  });
  const {
    posts,
    atEnd,
    reached,
    reachedKeys,
    hole,
    isComplete,
    loadNewer,
    isLoadingNewer,
    missing,
    loadMissing,
    startAt,
    viewport,
    content,
    onPress,
    onScroll,
    loadOlder,
    toLatest,
    getReadPages,
    hasOlder,
    isLoading,
    loadFailed,
  } = useChannelScrollback({
    sources,
    active: opened,
    filter: tab === "unread" || searched.length > 0 ? JSON.stringify([tab, searched]) : null,
    drawn: `${opened}:${room}:${drawnTo?.key}`,
    moreBelow,
    drawOlder,
    onRead: advance,
  });

  const flow = channelFlow(posts);
  const { awaited, tell } = useSeenPosts(flow, byKey, access, mutate, now);
  // Only what the server knows as read loses its dot, so another device shows the same.
  const isUnread = (message: FlowMessage) => {
    const state = states.get(message.sourceKey);
    return state !== undefined && isUnreadMessage(message, state);
  };
  const unread = flow.filter(isUnread).map(({ key }) => key);
  // While some are not loaded, only the server knows how many there are.
  const unreadCount = !isComplete
    ? readable.reduce(
        (sum, { channel }) => sum + unreadPostCount(channel) + (channel.unreadAnswers?.count ?? 0),
        0,
      )
    : unread.length;

  // Reading fades a message's dot. In the Unread tab it stays until the user leaves the tab.
  const [kept, setKept] = useState<{ tab: Tab; keys: ReadonlySet<string> }>({
    tab: "all",
    keys: new Set(),
  });
  if (kept.tab !== tab || (tab === "unread" && unread.some((key) => !kept.keys.has(key))))
    setKept({
      tab,
      keys:
        tab === "unread" ? new Set([...(kept.tab === tab ? kept.keys : []), ...unread]) : new Set(),
    });

  useSeenOnScreen(
    viewport,
    readsBySeeing && !covered && opened ? awaited.map(({ key }) => key) : [],
    (keys) => {
      for (const key of keys) seen.current.add(key);
      tell(seen.current);
      advanceAnswers();
      advance(getReadPages);
    },
  );

  const shown = flow.filter((message) => {
    const { post, reply } = message;
    if (tab === "unread" && !kept.keys.has(message.key)) return false;
    if (whole && reply !== null) return false;
    if (tab === "saved" && !post.flagged) return false;
    if (tab === "todo" && post.mark !== "todo") return false;
    if (tab === "snoozed" && !isChannelPostSnoozed(post, now)) return false;
    const entry = byKey.get(message.sourceKey);
    return matchesSearch(
      reply ? reply.body : `${post.title}\n${post.body}\n${entry?.channel.name ?? ""}`,
      searched,
    );
  });
  const drawnAt = moreBelow ? shown.findIndex(({ key }) => key === drawnTo.key) : -1;
  // Nothing shows across a hole: from the "New" line up to it, from the newest message back to it.
  const beforeHole = hole
    ? shown.findLastIndex(({ at }) => Date.parse(at) <= hole.from)
    : shown.length - 1;
  const afterHole =
    hole && !moreBelow && !filtering
      ? Math.max(
          0,
          shown.findIndex(({ at }) => Date.parse(at) >= hole.to),
        )
      : 0;
  const drawnEnd = !moreBelow
    ? shown.length
    : // Its time stands in for a message that was deleted.
      (drawnAt !== -1
        ? drawnAt
        : shown.findLastIndex(({ at }) => Date.parse(at) <= Date.parse(drawnTo.at))) + 1;
  const undrawn = opened ? Math.max(afterHole, drawnEnd - room) : 0;
  const drawn = opened ? shown.slice(undrawn, drawnEnd) : [];
  const gapAt = hole ? drawn.findIndex(({ at }) => Date.parse(at) > hole.from) : -1;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- tells the scroll handler how many loaded messages wait to be drawn
  useLayoutEffect(() => {
    waiting.current = undrawn - afterHole;
  }, [undrawn, afterHole]);
  // Answers stop being new as they are read, so those the page opened with are kept for the line.
  const [newAnswerKeys, setNewAnswerKeys] = useState<ReadonlySet<string>>(() => new Set());
  const isNew = (message: FlowMessage) =>
    message.reply
      ? opened
        ? newAnswerKeys.has(message.key)
        : isUnread(message)
      : // Without the posts before it, the first new one that is loaded is not the first one.
        reachedKeys.has(message.sourceKey) &&
        openedAt.has(message.sourceKey) &&
        isUnreadMessage(message, openedAt.get(message.sourceKey)!);
  const newKey = filtering ? undefined : flow.find(isNew)?.key;
  const drawFrom = (from: number, count: number) => {
    const last = Math.min(from + count - 1, beforeHole);
    setDrawnTo(last < shown.length - 1 ? shown[last]! : null);
    setRoom(Math.max(DRAWN, last - from + 1));
  };
  const open = useStableCallback(() => {
    const first = shown.findIndex(({ key }) => key === newKey);
    setNewAnswerKeys(new Set(flow.filter((m) => m.reply && isUnread(m)).map(({ key }) => key)));
    if (first !== -1) drawFrom(Math.max(0, first - BEFORE_NEW), DRAWN + BEFORE_NEW);
    startAt(first === -1 ? null : shown[first]!.key);
    setOpened(true);
  });
  // Before the channels came there is nothing to open, and a slow one may come after the others.
  const complete =
    sources.length > 0 && reached && heads.every((result) => !AsyncResult.isInitial(result));
  const ready = started && (complete || waited);
  const settled = useRef(false);
  const moved = useRef(false);
  const noteMove = () => {
    moved.current = true;
  };
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- places the viewport once the posts down to the first new one are there
  useLayoutEffect(() => {
    if (!ready || settled.current) return;
    if (!opened || !moved.current) open();
    settled.current = complete;
  }, [ready, complete, opened, open]);
  const drawBelow = useStableCallback((node: HTMLElement, last: number) => {
    if (!moreBelow || node.scrollHeight - node.clientHeight - node.scrollTop > DRAWS_BELOW_AT)
      return;
    if (drawnEnd <= last) drawFrom(undrawn, drawn.length + DRAWN);
    else loadNewer();
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- a viewport at the last drawn message cannot scroll on by itself once more came
  useEffect(() => {
    if (viewport.current) drawBelow(viewport.current, beforeHole);
  }, [viewport, beforeHole, drawBelow]);
  const jump = () => {
    setDrawnTo(null);
    setRoom(DRAWN);
    toLatest();
  };
  useSearchHighlight(
    viewport,
    searched.filter(({ hide }) => !hide).map(({ text }) => text),
    drawn.map(({ key }) => key).join(),
  );

  const writeTo = row && !row.alerts ? row.entries[0]! : null;
  const canPost = writeTo !== null && access.get(writeTo.environmentId)?.post === true;
  const answerTo = answering ? byKey.get(answering.key) : undefined;
  const answer = useStableCallback((key: string, post: ChannelPost) => setAnswering({ key, post }));
  const openChannel = useStableCallback((key: string) => selectChannel(key));
  const send = async (text: string) => {
    if (answering && answerTo) {
      const sent = await mutate(answerTo.environmentId, {
        type: "channel.post-action",
        channelId: answerTo.channel.id,
        postId: answering.post.id,
        action: { type: "reply", body: text },
      });
      if (sent) setAnswering(null);
      return sent;
    }
    if (!writeTo) return false;
    const result = await post(writeTo, postFromText(text));
    reportGroupMutation(result, "Could not send message");
    if (result._tag !== "Success") return false;
    jump();
    return true;
  };
  const canWrite = ({ environmentId }: Entry) => access.get(environmentId)?.write === true;
  const markAllRead = () => {
    const pages = getReadPages();
    for (const { key, latest } of sources) {
      const entry = byKey.get(key);
      if (!entry) continue;
      const newest = latest?.posts[0]?.id;
      if (states.get(key)?.single) {
        // The server leaves only what is snoozed, however much of the rest is loaded here.
        if (newest !== undefined && canWrite(entry))
          void mutate(entry.environmentId, {
            type: "channel.mark-read",
            channelId: entry.channel.id,
            postId: newest,
            everything: true,
          });
      } else if (entry.channel.kind === "feed") markRead(entry, newest);
      else
        for (const { page } of pages.filter((item) => item.key === key))
          markRead(entry, alertReadThrough(page, states.get(key)!.position, now));
      const answers = entry.channel.unreadAnswers;
      if (answers && canWrite(entry))
        void mutate(entry.environmentId, {
          type: "channel.mark-answers-read",
          channelId: entry.channel.id,
          answerId: answers.answerId,
        });
    }
  };
  useImperativeHandle(actions, () => ({ markAllRead }));
  const canMarkAll = !threadId && readable.some(canWrite);
  // At the end, what the reader jumped over is out of sight, so a line says that it is there.
  const atNewest = opened && !filtering && !threadId && atEnd && !moreBelow;
  const waits = flow
    .filter(
      (message) =>
        isUnread(message) && (message.reply !== null || !isChannelPostSnoozed(message.post, now)),
    )
    .map(({ key }) => key);
  const waitCount = isComplete ? waits.length : unreadCount;
  const [unreadAbove, setUnreadAbove] = useState(0);
  const waitKeys = waits.join();
  const lastDrawn = drawn.at(-1)?.key;
  const countAbove = useStableCallback(() => {
    if (!atNewest || !viewport.current) return setUnreadAbove(0);
    const visible = visiblePostKeys(viewport.current);
    setUnreadAbove(waitCount - waits.filter((key) => visible.has(key)).length);
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- which rows show at the end is known only once they are laid out
  useLayoutEffect(countAbove, [countAbove, atNewest, waitCount, waitKeys, lastDrawn]);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- another size of the window or of a message shows other rows
  useLayoutEffect(() => {
    if (!viewport.current || !content.current) return;
    // After the scrollback, which follows the size first and keeps the newest message in sight.
    return observeResize([viewport.current, content.current], countAbove);
  }, [viewport, content, countAbove]);
  const loaded = opened && sources.some(({ latest }) => latest !== null);
  const incomplete = sources.some(({ latest }) => latest === null);
  return (
    <>
      <div
        ref={viewport}
        data-feed-scroller
        aria-label="Messages"
        className="relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto pt-4 pb-2.5 [overflow-anchor:none]"
        onClickCapture={onPress}
        onPointerDownCapture={noteMove}
        onWheelCapture={noteMove}
        onKeyDownCapture={noteMove}
        onScroll={(event) => {
          const node = event.currentTarget;
          onScroll(node);
          if (filtering) return;
          const left = node.scrollHeight - node.clientHeight - node.scrollTop;
          if (moreBelow) drawBelow(node, beforeHole);
          else if (left <= 32) setRoom(DRAWN);
        }}
      >
        <div ref={content}>
          {isLoading || undrawn > 0 || (hasOlder && (!filtering || whole)) ? (
            <div className="flex justify-center">
              <Button size="xs" variant="ghost" disabled={isLoading} onClick={loadOlder}>
                {isLoading
                  ? "Loading older messages…"
                  : loadFailed
                    ? "Try again"
                    : "Older messages"}
              </Button>
            </div>
          ) : null}
          {shown.length > 0 ? (
            <MessageList
              messages={drawn}
              newKey={newKey}
              markAllRead={unread.length > 0 && canMarkAll ? markAllRead : undefined}
              missing={filtering ? undefined : missing}
              loadMissing={loadMissing}
              gapKey={filtering ? drawn[gapAt]?.key : undefined}
              loadGap={loadNewer}
              entries={byKey}
              rows={rows}
              together={together}
              isUnread={isUnread}
              access={access}
              utc={utc}
              mutate={mutate}
              answer={answer}
              openChannel={openChannel}
            />
          ) : (
            <SideToolEmpty>
              {!loaded
                ? failed
                  ? "Could not load messages."
                  : "Loading messages…"
                : searched.length > 0
                  ? "No message matches this search."
                  : EMPTY_TABS[tab]}
            </SideToolEmpty>
          )}
          {opened && moreBelow && drawnEnd > beforeHole ? (
            <div className="flex justify-center">
              <Button size="xs" variant="ghost" disabled={isLoadingNewer} onClick={loadNewer}>
                {isLoadingNewer ? "Loading newer messages…" : "Newer messages"}
              </Button>
            </div>
          ) : null}
          {loaded && incomplete ? (
            <div role="status" className="px-4 py-2 text-xs text-muted-foreground">
              {failed ? "Some channels could not load." : "Loading the other channels…"}
            </div>
          ) : null}
        </div>
      </div>
      {opened && !filtering && (!atEnd || moreBelow) ? (
        // Floats, so news that arrives moves nothing.
        <div className="relative z-10 h-0 shrink-0">
          <div className="absolute inset-x-0 bottom-2 flex justify-center">
            <div className="rounded-full bg-popover shadow-md">
              <Button size="sm-pill" variant="outline" onClick={jump}>
                <ArrowDownIcon aria-hidden />
                Jump to newest
                {unreadCount > 0 ? ` · ${unreadCount} new` : null}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
      {atNewest && unreadAbove > 0 ? (
        // Takes room of its own, because a message with something over it never counts as seen.
        <div
          role="group"
          aria-label="Unread messages above"
          className="flex shrink-0 flex-wrap items-center justify-center gap-x-1 border-t px-3 py-1"
        >
          <Button size="xs" variant="ghost" onClick={openAtNew}>
            <ArrowUpIcon aria-hidden />
            {unreadAbove} unread above
          </Button>
          {canMarkAll ? (
            <Button size="xs" variant="ghost" onClick={markAllRead}>
              Mark all as read
            </Button>
          ) : null}
        </div>
      ) : null}
      {(row?.alerts && !answering) || (writeTo && !canPost && !answering) ? null : (
        <ChannelComposer
          channelName={writeTo ? writeTo.channel.name : null}
          draftKey={
            answering
              ? `${answering.key}:${answering.post.id}`
              : writeTo && canPost
                ? writeTo.key
                : null
          }
          answering={answering?.post ?? null}
          stopAnswering={() => setAnswering(null)}
          send={send}
        />
      )}
    </>
  );
}

const EMPTY_TABS = {
  all: "No messages yet.",
  unread: "You have read everything.",
  waiting: "Nothing waits for you.",
  snoozed: "Nothing is snoozed.",
  todo: "Nothing to do.",
  saved: "Nothing saved yet.",
} as const;

/** One message on its own, where a notification or link led to it. */
function TargetMessage({
  target: { entry, notificationId, postId },
  access,
  mutate,
  utc,
}: {
  target: Target;
  access: ChannelAccess;
  mutate: MutateChannel;
  utc: boolean;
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
  const showChannel = () => selectChannel(channelViewKey(entry));
  const viewport = useRef<HTMLDivElement>(null);
  const { environmentId, channel } = entry;
  const messages = post ? channelFlow(mergeChannelPosts([{ key: entry.key, posts: [post] }])) : [];
  const state = channelReadState(channel);
  const now = minuteTickMs(useNowMinute());
  const { awaited, tell } = useSeenPosts(
    messages,
    new Map([[entry.key, entry]]),
    access,
    mutate,
    now,
  );
  const readsBySeeing = useChannelPreferences((state) => state.readsBy === "seeing");
  const seen = useRef(new Set<string>());
  const unread = messages.filter((message) => isUnreadMessage(message, state));
  useSeenOnScreen(viewport, readsBySeeing ? awaited.map(({ key }) => key) : [], (keys) => {
    for (const key of keys) seen.current.add(key);
    if (!post || !access.get(environmentId)?.write) return;
    tell(seen.current);
    // The read position may not jump over messages that nobody has seen.
    const postKey = messages.find(({ reply }) => reply === null)?.key;
    if (
      !state.single &&
      channel.kind === "feed" &&
      keys.includes(postKey!) &&
      post.id === state.position + 1
    )
      void mutate(environmentId, {
        type: "channel.mark-read",
        channelId: channel.id,
        postId: post.id,
      });
    const fresh = newAnswers(post.replies, post.newAnswersFrom).map(({ id }) => id);
    const answerId = answersReadThrough(
      fresh,
      new Set(fresh.filter((id) => seen.current.has(`${postKey}:${id}`))),
    );
    if (answerId !== undefined)
      void mutate(environmentId, {
        type: "channel.mark-answers-read",
        channelId: channel.id,
        postId: post.id,
        answerId,
      });
  });
  return (
    <div ref={viewport} data-feed-scroller className="min-h-0 flex-1 overflow-auto">
      <div className="px-2 pt-2 pb-3">
        <Button size="sm" variant="outline" onClick={showChannel}>
          Show the whole channel
        </Button>
      </div>
      {post ? (
        <MessageList
          messages={messages}
          entries={new Map([[entry.key, entry]])}
          rows={channelRows([entry])}
          together
          isUnread={(message) => unread.includes(message)}
          newKey={undefined}
          access={access}
          utc={utc}
          mutate={mutate}
          answer={showChannel}
          openChannel={showChannel}
        />
      ) : (
        <SideToolEmpty>
          {AsyncResult.isFailure(result)
            ? "Could not load the message."
            : page
              ? "This message is unavailable."
              : "Loading the message…"}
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
      {channelRows(entries).map((row) => (
        <div key={row.key} className="grid grid-cols-[minmax(0,1fr)]">
          <Button
            size="sm-multiline"
            variant="ghost-toggle"
            aria-pressed={key === row.key}
            onClick={() => openChannels(row.key)}
          >
            <ChevronDownIcon aria-hidden className="invisible" />
            <span className="flex min-w-0 flex-1 items-center gap-1 text-left">
              <span
                className={cn(
                  "min-w-0 flex-1 wrap-anywhere whitespace-normal",
                  row.unread > 0 && "font-semibold",
                )}
              >
                {row.name}
                {row.machine ? ` · ${row.machine}` : ""}
              </span>
              <ChannelCount row={row} />
            </span>
          </Button>
        </div>
      ))}
    </div>
  );
}
