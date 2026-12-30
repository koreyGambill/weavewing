import { RegistryContext } from "@effect/atom-react";
import {
  EnvironmentId,
  type Channel,
  type ChannelDispatchInput,
  type ChannelPost,
  type ChannelPostsInput,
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
        ({ id, channelId }) =>
          channelId === input.channelId &&
          (input.before === undefined || id < input.before) &&
          (input.postId === undefined || id === input.postId),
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

it("watches nothing behind Catch up", async () => {
  await using opened = await open(feed, [post(1), post(2)]);
  const { screen } = opened;
  expect(fixture.watched).toEqual([key(2)]);
  await screen.getByRole("button", { name: "Catch up" }).click();
  expect(fixture.watched).toEqual([]);
});

it("puts a card back that was swiped to read but cannot be", async () => {
  const alert = {
    importance: "important" as const,
    threadId: null,
    dismissedAt: null,
    snoozedUntil: "2099-01-01T00:00:00.000Z",
    repeatCount: 0,
  };
  await using opened = await open(alerts, [post(1), post(2, { alert })]);
  const { screen } = opened;
  await screen.getByRole("button", { name: "Catch up" }).click();
  await expect.element(screen.getByRole("button", { name: /^Mark all/ })).toBeDisabled();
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
