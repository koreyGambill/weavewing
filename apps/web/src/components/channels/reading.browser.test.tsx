import { RegistryContext } from "@effect/atom-react";
import {
  EnvironmentId,
  type Channel,
  type ChannelDispatchInput,
  type ChannelPost,
  type ChannelPostsInput,
  type MessageFollowUpUpdateInput,
} from "@weave/contracts";
import type { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { channelsAtom, type ChannelEntry } from "~/state/channels";
import { act, render } from "../../../test/render";
import { ChannelsView } from "./ChannelsView";
import { openChannels, useChannelSelection } from "./channelNavigation";
import { useChannelPreferences } from "./channelPreferences";

// Every way the page marks something as read, as docs/internals/channel-reading.md lists them. What
// counts as seen has its own tests, so here the test says which messages were.
const fixture = vi.hoisted(() => ({
  posts: [] as ChannelPost[],
  dispatched: [] as ChannelDispatchInput[],
  marked: [] as MessageFollowUpUpdateInput[],
  mayWrite: true,
  watched: [] as readonly string[],
  see: (_keys: readonly string[]) => {},
}));

vi.mock(import("./useSeenOnScreen"), () => ({
  useSeenOnScreen: (_viewport, keys, onSeen) => {
    fixture.watched = keys;
    fixture.see = onSeen;
  },
}));

vi.mock(import("~/state/channels"), async (original) => {
  const [actual, { AsyncResult, Atom }] = await Promise.all([
    original(),
    import("effect/reactivity"),
  ]);
  const answer = (key: string) => {
    const { input } = JSON.parse(key) as { input: ChannelPostsInput };
    const matching = fixture.posts
      .filter(
        ({ id, channelId, mark }) =>
          channelId === input.channelId &&
          (input.before === undefined || id < input.before) &&
          (input.postId === undefined || id === input.postId) &&
          (input.todo !== true || mark === "todo"),
      )
      .toSorted((a, b) => b.id - a.id);
    const posts = matching.slice(0, input.limit ?? 50);
    return {
      posts,
      nextCursor: matching.length > posts.length ? (posts.at(-1)?.id ?? null) : null,
    };
  };
  const pages = Atom.family((key: string) =>
    Atom.make(() => AsyncResult.success(answer(key))).pipe(Atom.setIdleTTL(0)),
  );
  const writable = Atom.make(() => fixture.mayWrite).pipe(Atom.setIdleTTL(0));
  return {
    ...actual,
    channelsAtom: Atom.make<ChannelEntry[]>([]).pipe(Atom.keepAlive) as never,
    channelPosts: ((target: unknown) => pages(JSON.stringify(target))) as never,
    channelHeads: Atom.family((key: string) =>
      Atom.make((get) =>
        (JSON.parse(key) as unknown[]).map((target) => get(pages(JSON.stringify(target)))),
      ),
    ) as never,
    channelPost: { ...actual.channelPost, permissionAtom: () => writable },
    channelDispatch: {
      ...actual.channelDispatch,
      permissionAtom: () => writable,
      run: async (_registry, { input }) => {
        fixture.dispatched.push(input);
        return AsyncResult.success(undefined);
      },
    },
  };
});

vi.mock(import("~/state/messageFollowUps"), async (original) => {
  const [actual, { AsyncResult, Atom }] = await Promise.all([
    original(),
    import("effect/reactivity"),
  ]);
  const allowed = Atom.make(true);
  return {
    ...actual,
    messageFollowUpsUpdate: { ...actual.messageFollowUpsUpdate, permissionAtom: () => allowed },
    useMessageFollowUpUpdate: () => async (_environment, input) => {
      fixture.marked.push(input);
      return AsyncResult.success(undefined) as never;
    },
  };
});

const machine = EnvironmentId.make("studio");
const feed: Channel = {
  id: "00000000-0000-4000-8000-000000000031" as Channel["id"],
  kind: "feed",
  slug: "backups",
  name: "Backups",
  latestPostAt: "2026-12-01T10:00:00.000Z",
  unreadCount: 3,
  unreadHasIssues: false,
  unacknowledgedCount: 0,
  postsRevision: 1,
  readThroughPostId: 1,
  settings: {
    unreadDot: "bell-and-list",
    notify: "never",
    historyDays: 90,
    raiseBell: false,
    mustAcknowledge: false,
  },
};
const alerts: Channel = { ...feed, kind: "alerts", slug: "alerts", name: "Alerts" };
const entry = (channel: Channel): ChannelEntry => ({
  environmentId: machine,
  machineLabel: "Studio",
  channel,
  label: channel.name,
  key: `${machine}:${channel.id}`,
});
const post = (id: number, fields?: Partial<ChannelPost>): ChannelPost => ({
  id,
  channelId: feed.id,
  author: { kind: "system", id: "reporter" },
  createdAt: `2026-12-01T10:${String(id % 60).padStart(2, "0")}:00.000Z`,
  title: `Report ${id}`,
  body: "",
  outcome: "none",
  flagged: false,
  acknowledgedAt: null,
  acknowledgedBy: null,
  ...fields,
});
const reply = (id: number) => ({
  id,
  author: { kind: "agent" as const, id: "agent" },
  body: `Answer ${id}`,
  createdAt: "2026-12-01T10:30:00.000Z",
});
const key = (...ids: number[]) => [`${machine}:${feed.id}`, ...ids].join(":");
const read = (postId: number) => ({ type: "channel.mark-read", channelId: feed.id, postId });
const answersRead = (postId: number, answerId: number) => ({
  type: "channel.mark-answers-read",
  channelId: feed.id,
  postId,
  answerId,
});
/** On a server that keeps for single posts whether they are read. */
const single = (fields?: Partial<Channel>): Channel => ({
  ...feed,
  seenPosts: [],
  unreadPosts: [],
  newPostCount: 3,
  ...fields,
});
const seen = (...posts: (number | { postId: number; mark: number })[]) => ({
  type: "channel.mark-seen",
  channelId: feed.id,
  posts: posts.map((item) => (typeof item === "number" ? { postId: item } : item)),
});
const byHand = (postId: number, isSeen: boolean) => ({
  type: "channel.mark-post",
  channelId: feed.id,
  postId,
  seen: isSeen,
});
const readAll = (postId: number) => ({ ...read(postId), everything: true });
/** A message marked as unread, each time with a mark of its own. */
const marked = (postId: number, mark = -postId) => ({ postId, mark }) as never;
const emit = (channel: Channel) =>
  act(() =>
    appAtomRegistry.set(channelsAtom as unknown as Atom.Writable<ChannelEntry[]>, [entry(channel)]),
  );
const see = (...keys: string[]) => act(() => fixture.see(keys));

/** Opens the page on a channel. What the test changed goes back when it ends. */
async function open(
  channel: Channel,
  posts: ChannelPost[],
  { postId = null, shows = posts.at(-1)!.title }: { postId?: number | null; shows?: string } = {},
) {
  await using stack = new AsyncDisposableStack();
  stack.defer(() => {
    fixture.mayWrite = true;
    fixture.watched = [];
    useChannelPreferences.setState(useChannelPreferences.getInitialState());
  });
  fixture.dispatched.length = 0;
  fixture.marked.length = 0;
  fixture.posts = posts;
  appAtomRegistry.set(channelsAtom as unknown as Atom.Writable<ChannelEntry[]>, [entry(channel)]);
  useChannelSelection.setState(useChannelSelection.getInitialState());
  openChannels(channel.kind === "alerts" ? "alerts" : entry(channel).key, null, null, postId);
  const container = document.createElement("div");
  container.style.cssText = "display:flex;width:480px;height:700px";
  const screen = stack.use(
    await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <ChannelsView />
      </RegistryContext.Provider>,
      { container },
    ),
  );
  await expect
    .element(screen.getByRole("article", { name: shows, exact: true }).first())
    .toBeInTheDocument();
  const opened = stack.move();
  return { screen, [Symbol.asyncDispose]: () => opened.disposeAsync() };
}

it("reads messages in order and stops at the first one that was not seen", async () => {
  await using _page = await open(
    feed,
    [1, 2, 3, 4, 5].map((id) => post(id)),
  );
  await see(key(3), key(4));
  expect(fixture.dispatched).toEqual([]);
  await see(key(2));
  expect(fixture.dispatched).toEqual([read(4)]);
  await see(key(5));
  expect(fixture.dispatched.at(-1)).toEqual(read(5));
});

it("passes the user's own messages, which are never new", async () => {
  const own = { author: { kind: "user" as const, id: "local-user" } };
  await using _page = await open(feed, [post(1), post(2), post(3, own), post(4)]);
  expect(fixture.watched).toEqual([key(2), key(4)]);
  await see(key(2));
  expect(fixture.dispatched).toEqual([read(3)]);
});

it("does not read past a snoozed alert", async () => {
  const alert = {
    importance: "important" as const,
    threadId: null,
    dismissedAt: null,
    snoozedUntil: null,
    repeatCount: 0,
  };
  await using _page = await open(alerts, [
    post(1, { alert }),
    post(2, { alert }),
    post(3, { alert: { ...alert, snoozedUntil: "2099-01-01T00:00:00.000Z" } }),
    post(4, { alert }),
  ]);
  await see(key(2), key(3), key(4));
  expect(fixture.dispatched).toEqual([read(2)]);
});

it("reads from where reading stopped while the newest messages are far away", async () => {
  const far = { ...feed, readThroughPostId: 100, unreadCount: 900 };
  const posts = Array.from({ length: 1_000 }, (_, index) =>
    post(index + 1, {
      createdAt: new Date(Date.UTC(2026, 10, 1) + index * 60_000).toISOString(),
    }),
  );
  await using _page = await open(far, posts, { shows: "Report 101" });
  await see(key(101), key(102), key(104), key(1_000));
  expect(fixture.dispatched).toEqual([read(102)]);
});

it("reads answers up to the first one that was not seen, in whatever order they were", async () => {
  const answered = post(1, { replies: [reply(11), reply(12), reply(13)], newAnswersFrom: 11 });
  await using _page = await open(feed, [answered]);
  await see(key(1, 12));
  await see(key(1, 13));
  expect(fixture.dispatched).toEqual([]);
  await see(key(1, 11));
  expect(fixture.dispatched).toEqual([answersRead(1, 13)]);
});

it("reads a single message only where it was seen itself, not with its answer", async () => {
  const answered = post(2, { replies: [reply(11)], newAnswersFrom: 11 });
  await using _page = await open(feed, [answered], { postId: 2 });
  await vi.waitFor(() => expect(fixture.watched).toEqual([key(2), key(2, 11)]));
  await see(key(2, 11));
  expect(fixture.dispatched).toEqual([answersRead(2, 11)]);
  await see(key(2));
  expect(fixture.dispatched).toContainEqual(read(2));
});

it("does not let a single message jump over older ones", async () => {
  await using _page = await open(feed, [post(4)], { postId: 4 });
  await vi.waitFor(() => expect(fixture.watched).toEqual([key(4)]));
  await see(key(4));
  expect(fixture.dispatched).toEqual([]);
});

it("watches nothing when the user marks messages by hand, in a list or alone", async () => {
  useChannelPreferences.setState({ readsBy: "hand" });
  const answered = post(2, { replies: [reply(11)], newAnswersFrom: 11 });
  {
    await using _page = await open(feed, [post(1), answered]);
    expect(fixture.watched).toEqual([]);
  }
  useChannelPreferences.setState({ readsBy: "hand" });
  await using _page = await open(feed, [answered], { postId: 2 });
  expect(fixture.watched).toEqual([]);
  expect(fixture.dispatched).toEqual([]);
});

it("marks by hand up to a message or an answer", async () => {
  useChannelPreferences.setState({ readsBy: "hand" });
  await using opened = await open(feed, [
    post(1),
    post(2, { replies: [reply(11), reply(12)], newAnswersFrom: 11 }),
    post(3),
  ]);
  const { screen } = opened;
  const mark = async (name: string, index = 0) => {
    const article = screen.getByRole("article", { name, exact: true }).nth(index);
    await article.hover();
    await article.getByRole("button", { name: "Mark as read up to here" }).click();
  };
  await mark("Report 2");
  await mark("Answer to Report 2", 0);
  expect(fixture.dispatched).toEqual([read(2), answersRead(2, 11)]);
});

it("marks a whole channel read, however much of it is loaded", async () => {
  useChannelPreferences.setState({ readsBy: "hand" });
  const unread = { ...feed, unreadAnswers: { count: 1, postId: 2, answerId: 12 } };
  await using opened = await open(
    unread,
    Array.from({ length: 400 }, (_, index) => post(index + 1)).toReversed(),
  );
  const { screen } = opened;
  await screen.getByRole("button", { name: "More for channels" }).click();
  await page.getByRole("menuitem", { name: "Mark all as read" }).click();
  expect(fixture.dispatched).toEqual([
    read(400),
    { type: "channel.mark-answers-read", channelId: feed.id, answerId: 12 },
  ]);
});

it("marks nothing for a user who may only read", async () => {
  fixture.mayWrite = false;
  await using opened = await open(feed, [post(1), post(2)]);
  const { screen } = opened;
  await see(key(2));
  expect(screen.getByRole("button", { name: "Mark all as read" }).query()).toBeNull();
  expect(fixture.dispatched).toEqual([]);
});

it("marks nothing for a user who may only read, message by message", async () => {
  using _time = visits();
  fixture.mayWrite = false;
  await using opened = await open(single(), [post(1), post(2)]);
  await see(key(2));
  await opened.screen.getByRole("article", { name: "Report 2", exact: true }).hover();
  await expect.element(opened.screen.getByRole("button", { name: "More" })).toBeVisible();
  expect(opened.screen.getByRole("button", { name: /^Mark as/ }).elements()).toEqual([]);
  expect(fixture.dispatched).toEqual([]);
});

it("watches nothing behind Catch up", async () => {
  await using opened = await open(feed, [post(1), post(2)]);
  const { screen } = opened;
  expect(fixture.watched).toEqual([key(2)]);
  await screen.getByRole("button", { name: "Catch up" }).click();
  expect(fixture.watched).toEqual([]);
});

/** Lets the page believe that time went by, and hides its window. */
function visits() {
  let ahead = 0;
  const real = performance.now.bind(performance);
  const clock = vi.spyOn(performance, "now").mockImplementation(() => real() + ahead);
  const visibility = vi.spyOn(document, "visibilityState", "get");
  const show = (state: DocumentVisibilityState) =>
    act(() => {
      visibility.mockReturnValue(state);
      document.dispatchEvent(new Event("visibilitychange"));
    });
  const pass = (seconds: number) => {
    ahead += seconds * 1000;
  };
  // What an earlier test left behind belongs to an earlier visit.
  pass(60);
  return {
    pass,
    lookAway: async (seconds: number) => {
      await show("hidden");
      pass(seconds);
      await show("visible");
    },
    [Symbol.dispose]: () => {
      clock.mockRestore();
      visibility.mockRestore();
    },
  };
}
const alertFields = {
  importance: "important" as const,
  threadId: null,
  dismissedAt: null,
  snoozedUntil: null,
  repeatCount: 0,
};
const snoozedAlert = { ...alertFields, snoozedUntil: "2099-01-01T00:00:00.000Z" };
const tool = async ({ screen }: Awaited<ReturnType<typeof open>>, name: string, button: string) => {
  const article = screen.getByRole("article", { name, exact: true });
  await article.hover();
  await article.getByRole("button", { name: button, exact: true }).click();
};

it("reads each message that was seen, whatever lies before it", async () => {
  using _time = visits();
  await using _page = await open(
    single(),
    [1, 2, 3, 4].map((id) => post(id)),
  );
  await see(key(3), key(4));
  expect(fixture.dispatched).toEqual([seen(3, 4)]);
});

it("reads the alerts around a snoozed one, which stays new", async () => {
  using _time = visits();
  await using _page = await open(single({ kind: "alerts", slug: "alerts", name: "Alerts" }), [
    post(2, { alert: alertFields }),
    post(3, { alert: snoozedAlert }),
    post(4, { alert: alertFields }),
  ]);
  expect(fixture.watched).toEqual([key(2), key(4)]);
  await see(key(2), key(4));
  expect(fixture.dispatched).toEqual([seen(2, 4)]);
});

it("reads a single message from a link without reading older ones", async () => {
  using _time = visits();
  await using _page = await open(single(), [post(4)], { postId: 4 });
  await vi.waitFor(() => expect(fixture.watched).toEqual([key(4)]));
  await see(key(4));
  expect(fixture.dispatched).toEqual([seen(4)]);
});

it("marks one message as read or unread by hand", async () => {
  using _time = visits();
  useChannelPreferences.setState({ readsBy: "hand" });
  await using opened = await open(single(), [post(1), post(2), post(3)]);
  await tool(opened, "Report 3", "Mark as read");
  await tool(opened, "Report 1", "Mark as unread");
  expect(fixture.dispatched).toEqual([byHand(3, true), byHand(1, false)]);
});

it("keeps what was marked as unread until a later visit sees it", async () => {
  using time = visits();
  const posts = [post(1), post(2)];
  const read2 = single({ readThroughPostId: 2, unreadCount: 0 });
  const unread1 = { ...read2, unreadPosts: [marked(1)] };
  {
    await using _page = await open(read2, posts);
    await emit(unread1);
    expect(fixture.watched).toEqual([]);
    await time.lookAway(3);
    expect(fixture.watched).toEqual([]);
  }
  time.pass(3);
  {
    await using _page = await open(unread1, posts);
    expect(fixture.watched).toEqual([]);
  }
  time.pass(30);
  await using _page = await open(unread1, posts);
  expect(fixture.watched).toEqual([key(1)]);
  await see(key(1));
  expect(fixture.dispatched).toEqual([seen({ postId: 1, mark: -1 })]);
});

it("holds back a mark from another device, also on a message that was not loaded", async () => {
  using time = visits();
  const all = single({ readThroughPostId: 400, unreadCount: 0 });
  const posts = Array.from({ length: 400 }, (_, index) => post(index + 1));
  {
    await using _page = await open(all, posts, { shows: "Report 400" });
    await emit({ ...all, unreadPosts: [marked(20)] });
  }
  time.pass(3);
  // Now it is on screen for the first time.
  await using _page = await open({ ...all, unreadPosts: [marked(20)] }, posts, {
    shows: "Report 20",
  });
  expect(fixture.watched).toEqual([]);
});

it("leaves the visit to the page after a reload", async () => {
  using _time = visits();
  sessionStorage.removeItem("weave:channel-visit");
  await using _page = await open(single({ unreadPosts: [marked(1)] }), [post(1), post(2)]);
  window.dispatchEvent(new Event("pagehide"));
  expect(sessionStorage.getItem("weave:channel-visit")).toContain(`["${entry(feed).key}",[-1]]`);
});

it("takes a message marked once more for a new mark", async () => {
  using _time = visits();
  const channel = single({ readThroughPostId: 2, unreadCount: 0, unreadPosts: [marked(1)] });
  await using _page = await open(channel, [post(1), post(2)]);
  await vi.waitFor(() => expect(fixture.watched).toEqual([key(1)]));
  await emit({ ...channel, unreadPosts: [marked(1, -7)] });
  expect(fixture.watched).toEqual([]);
});

it("begins a new visit when the window was out of sight for a while", async () => {
  using time = visits();
  const read2 = single({ readThroughPostId: 2, unreadCount: 0 });
  await using _page = await open(read2, [post(1), post(2)]);
  await emit({ ...read2, unreadPosts: [marked(1)] });
  await time.lookAway(30);
  expect(fixture.watched).toEqual([key(1)]);
  // Marked during this new visit, so it waits for the next one.
  await emit({ ...read2, unreadPosts: [marked(1), marked(2)] });
  expect(fixture.watched).toEqual([key(1)]);
});

it("opens at a message marked as unread, however far before the read position", async () => {
  using _time = visits();
  await using opened = await open(
    single({ readThroughPostId: 400, unreadCount: 0, unreadPosts: [marked(20)] }),
    Array.from({ length: 400 }, (_, index) =>
      post(index + 1, {
        createdAt: new Date(Date.UTC(2026, 10, 1) + index * 60_000).toISOString(),
      }),
    ),
    { shows: "Report 20" },
  );
  const row = document.querySelector(`[data-channel-post-key="${key(20)}"]`)!;
  expect(row.textContent).toContain("New");
  const text = (name: string) =>
    opened.screen.getByRole("article", { name, exact: true }).element().textContent;
  expect(text("Report 20")).toContain("Unread.");
  expect(text("Report 21")).not.toContain("Unread.");
});

it("marks all as read in one step, also what was marked as unread", async () => {
  using _time = visits();
  useChannelPreferences.setState({ readsBy: "hand" });
  await using opened = await open(
    single({ readThroughPostId: 400, unreadCount: 0, unreadPosts: [marked(390)] }),
    Array.from({ length: 400 }, (_, index) => post(index + 1)),
  );
  await opened.screen.getByRole("button", { name: "More for channels" }).click();
  await page.getByRole("menuitem", { name: "Mark all as read" }).click();
  expect(fixture.dispatched).toEqual([readAll(400)]);
});

it("reads alerts past a snoozed one from Catch up, and says how long ago that was decided", async () => {
  using time = visits();
  await using opened = await open(single({ kind: "alerts", slug: "alerts", name: "Alerts" }), [
    post(2, { alert: snoozedAlert }),
    post(3, { alert: alertFields }),
  ]);
  const { screen } = opened;
  await screen.getByRole("button", { name: "Catch up" }).click();
  await screen.getByRole("button", { name: /^Mark all 3 read/ }).click();
  await expect.element(screen.getByRole("button", { name: "Done" })).toBeVisible();
  time.pass(90);
  await screen.getByRole("button", { name: "Done" }).click();
  await vi.waitFor(() => expect(fixture.dispatched).toMatchObject([readAll(3)]));
  const [{ decidedMsAgo }] = fixture.dispatched as unknown as [{ decidedMsAgo: number }];
  expect(decidedMsAgo).toBeGreaterThanOrEqual(90_000);
});

it("takes a message as a to-do and finishes it, as a mark like any other", async () => {
  using _time = visits();
  await using opened = await open(single(), [
    post(1),
    post(2, { mark: "todo" }),
    post(3, { mark: "done" }),
    post(4, { mark: "saved", flagged: true }),
  ]);
  const { screen } = opened;
  await tool(opened, "Report 1", "To do");
  await tool(opened, "Report 2", "Done");
  await tool(opened, "Report 3", "To do again");
  await tool(opened, "Report 4", "Remove from saved");
  await tool(opened, "Report 1", "Save");
  const more = screen.getByRole("article", { name: "Report 2", exact: true });
  await more.hover();
  await more.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Remove from to do" }).click();
  const mark = (id: number) => ({
    threadId: `channel:${feed.id}`,
    messageId: `channel-post:${feed.id}:${id}`,
  });
  expect(fixture.marked).toEqual([
    { ...mark(1), action: "flag", todo: true },
    { ...mark(2), action: "done" },
    { ...mark(3), action: "reopen" },
    { ...mark(4), action: "unflag" },
    { ...mark(1), action: "flag", todo: false },
    { ...mark(2), action: "unflag" },
  ]);
  await screen.getByRole("button", { name: "To do", exact: true, pressed: false }).first().click();
  await expect.element(screen.getByRole("article", { name: "Report 1" })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("article", { name: "Report 2" })).toBeInTheDocument();
});

it("offers neither to-dos nor marking as unread on an older server", async () => {
  using _time = visits();
  await using opened = await open(feed, [post(1), post(2)]);
  const { screen } = opened;
  await tool(opened, "Report 1", "Save");
  expect(screen.getByRole("button", { name: "To do", exact: true }).query()).toBeNull();
  expect(screen.getByRole("button", { name: "Mark as unread" }).query()).toBeNull();
  expect(fixture.dispatched).toEqual([
    { type: "channel.post-action", channelId: feed.id, postId: 1, action: { type: "flag" } },
  ]);
});

it("puts a card back that was swiped to read but cannot be", async () => {
  await using opened = await open(alerts, [post(1), post(2, { alert: snoozedAlert })]);
  const { screen } = opened;
  await screen.getByRole("button", { name: "Catch up" }).click();
  await expect.element(screen.getByRole("button", { name: /^Mark all/ })).toBeDisabled();
  await expect.element(screen.getByText(/the oldest new one is snoozed/)).toBeVisible();
  const card = document.querySelector<HTMLElement>(".cursor-grab")!;
  using _capture = vi.spyOn(card, "setPointerCapture").mockImplementation(() => undefined);
  const drag = (type: string, clientX: number) =>
    act(() => {
      card.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, clientX }));
    });
  await drag("pointerdown", 100);
  await drag("pointermove", 300);
  expect(card.style.transform).toContain("translateX(200px)");
  await drag("pointerup", 300);
  expect(card.style.transform).toContain("translateX(0px)");
});

it("says at the newest message what is unread above, and leads back to it", async () => {
  using _time = visits();
  const posts = Array.from({ length: 300 }, (_, index) =>
    post(index + 1, {
      createdAt: new Date(Date.UTC(2026, 10, 1) + index * 60_000).toISOString(),
    }),
  );
  const channel = single({ readThroughPostId: 100, unreadCount: 200, newPostCount: 200 });
  await using opened = await open(channel, posts, { shows: "Report 101" });
  const { screen } = opened;
  const above = screen.getByRole("group", { name: "Unread messages above" });
  expect(above.query()).toBeNull();
  await screen.getByRole("button", { name: /^Jump to newest/ }).click();
  await expect.element(screen.getByRole("article", { name: "Report 300" })).toBeVisible();
  // The newest ones are new, too, but the reader has them on screen.
  const shown = () => Number(/^(\d+) unread above/.exec(above.element().textContent ?? "")?.[1]);
  await expect.element(above).toBeVisible();
  expect(shown()).toBeGreaterThan(150);
  expect(shown()).toBeLessThan(200);
  // Nothing lies over the last message.
  const last = screen.getByRole("article", { name: "Report 300" }).element();
  await vi.waitFor(() =>
    expect(last.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      above.element().getBoundingClientRect().top + 1,
    ),
  );
  // A taller window shows more of them, so fewer are above.
  const before = shown();
  const box = screen
    .getByRole("region", { name: "Channels", exact: true })
    .element().parentElement!;
  box.style.height = "1000px";
  await vi.waitFor(() => expect(shown()).toBeLessThan(before - 5));
  box.style.height = "700px";
  await vi.waitFor(() => expect(shown()).toBe(before));
  await above.getByRole("button", { name: /unread above$/ }).click();
  await expect.element(screen.getByRole("article", { name: "Report 101" })).toBeVisible();
  expect(document.querySelector(`[data-channel-post-key="${key(101)}"]`)!.textContent).toContain(
    "New",
  );
  expect(above.query()).toBeNull();

  await screen.getByRole("button", { name: /^Jump to newest/ }).click();
  await above.getByRole("button", { name: "Mark all as read" }).click();
  expect(fixture.dispatched).toEqual([readAll(300)]);
  await emit({ ...channel, readThroughPostId: 300, unreadCount: 0, newPostCount: 0 } as never);
  await expect.element(above).not.toBeInTheDocument();
});

it("says nothing at the newest message while all that is new is on screen", async () => {
  using _time = visits();
  await using opened = await open(single({ newPostCount: 2 }), [post(1), post(2), post(3)]);
  expect(opened.screen.getByRole("group", { name: "Unread messages above" }).query()).toBeNull();
});

it("leaves the name and the time free in a narrow panel, with the other actions in the menu", async () => {
  using _time = visits();
  await using opened = await open(
    single(),
    [1, 2, 3, 4].map((id) => post(id, { author: { kind: "system", id: `A longer name ${id}` } })),
  );
  const { screen } = opened;
  const panel = screen.getByRole("region", { name: "Channels", exact: true }).element();
  const catchUp = screen.getByRole("button", { name: "Catch up" }).element();
  const filters = screen.getByRole("group", { name: "Messages to show" }).element();
  const inOneLine = () => filters.getBoundingClientRect().height < 40;
  panel.parentElement!.style.width = "300px";
  await vi.waitFor(() => expect(panel.getBoundingClientRect().width).toBe(300));
  expect(catchUp.textContent).toBe("Catch up");
  expect(inOneLine()).toBe(true);
  for (const id of [1, 3]) {
    const row = screen.getByRole("article", { name: `Report ${id}`, exact: true });
    await row.hover();
    const more = row.getByRole("button", { name: "More" });
    await expect.element(more).toBeVisible();
    await expect.element(row.getByRole("button", { name: "To do" })).toBeVisible();
    await expect.element(row.getByRole("button", { name: "Answer" })).not.toBeInTheDocument();
    const bar = more.element().closest("[data-thread-find-ignore]")!.getBoundingClientRect();
    const list = document.querySelector("[data-feed-scroller]")!.getBoundingClientRect();
    expect(bar.top).toBeGreaterThanOrEqual(list.top);
    for (const part of row.element().querySelectorAll("[class*=items-baseline] > *")) {
      const { left, right, top, bottom } = part.getBoundingClientRect();
      const apart =
        right <= bar.left || left >= bar.right || bottom <= bar.top + 1 || top >= bar.bottom - 1;
      expect(
        apart || right - left < 2,
        `${part.textContent} ends at ${bottom} and begins at ${top}, the buttons at ${bar.top} to ${bar.bottom}`,
      ).toBe(true);
    }
  }
  const row = screen.getByRole("article", { name: "Report 3", exact: true });
  await row.getByRole("button", { name: "More" }).click();
  await expect.element(page.getByRole("menuitem", { name: "Answer" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Mark as read" }).click();
  expect(fixture.dispatched).toEqual([byHand(3, true)]);
});
