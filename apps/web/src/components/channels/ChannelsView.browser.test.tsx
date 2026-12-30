import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  GroupId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  ThreadId,
  WS_METHODS,
  type Channel,
  type ChannelDispatchInput,
  type ChannelPost,
  type ChannelPostsInput,
  type ChannelPublishInput,
  type ScheduledTask,
  type ScheduledTaskUpsertInput,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS, DEFAULT_SERVER_SETTINGS } from "@weave/contracts/settings";
import { feedLinkPrompt, parseFeedDestination } from "@weave/shared/feedLinkDestination";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type { Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent, type Locator } from "vite-plus/test/browser";

import "~/components/ChatView";
import "~/index.css";
import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { selectActiveRightPanelSurface, useRightPanelStore } from "~/rightPanelStore";
import { useToolSidebarStore } from "~/toolSidebarStore";
import {
  answerRpc,
  answerStream,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";
import { arcSection } from "../initiative/arcSection";
import { isCommandPaletteOpen, openCommandPalette } from "../../commandPaletteBus";
import { useChannelDrafts } from "./channelDrafts";
import { openChannels, useChannelSelection } from "./channelNavigation";
import { useChannelPreferences } from "./channelPreferences";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { serverEnvironment } from "~/state/server";
import { waitingThreadsAtom } from "../waiting/threadList/waitingOnYou";
import type { WaitingThreads } from "../waiting/threadList/waitingThreads.logic";

// A settable waiting list, so a test can put threads in it without seeding server settings.
vi.mock(import("../waiting/threadList/waitingOnYou"), async (original) => {
  const [actual, { Atom }, { NO_WAITING_THREADS }] = await Promise.all([
    original(),
    import("effect/reactivity"),
    import("../waiting/threadList/waitingThreads.logic"),
  ]);
  return {
    ...actual,
    waitingThreadsAtom: Atom.make<WaitingThreads>(NO_WAITING_THREADS).pipe(Atom.keepAlive),
  };
});

vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, unknown> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

const feed: Channel = {
  id: "00000000-0000-4000-8000-000000000001" as Channel["id"],
  kind: "feed",
  slug: "backups",
  name: "Backups",
  latestPostAt: "2026-12-01T10:00:00.000Z",
  unreadCount: 0,
  unreadHasIssues: false,
  unacknowledgedCount: 0,
  postsRevision: 1,
  settings: {
    unreadDot: "list-only",
    notify: "every-post",
    historyDays: 90,
    raiseBell: false,
    mustAcknowledge: false,
  },
};

function post(id: number, fields?: Partial<ChannelPost>): ChannelPost {
  return {
    id: id as ChannelPost["id"],
    channelId: feed.id,
    author: { kind: "system", id: "reporter" },
    createdAt: "2026-12-01T10:00:00.000Z",
    title: `Backup report ${id}`,
    body: "",
    outcome: "none",
    flagged: false,
    acknowledgedAt: null,
    acknowledgedBy: null,
    ...fields,
  };
}

/** Mounts the app with the Feed open on `channels`, answering posts from `posts`. */
async function mountFeed(
  channels: readonly Channel[],
  posts: readonly ChannelPost[],
  thread = threadWithHistory("feed-host", 1),
  others: ReadonlyArray<ReturnType<typeof threadWithHistory>> = [],
  environment?: Parameters<typeof installFakeEnvironment>[1],
) {
  const stack = new AsyncDisposableStack();
  try {
    const dispatched: ChannelDispatchInput[] = [];
    // While set, dispatches wait on it, so a test can see the UI mid-save.
    let held: Promise<void> | undefined;
    const holdDispatches = () => {
      let resolve = () => {};
      held = new Promise<void>((done) => {
        resolve = done;
      });
      return {
        [Symbol.dispose]: () => {
          held = undefined;
          resolve();
        },
      };
    };
    const emitChannels = (next: readonly Channel[]) => act(() => channelStream.emit(next));
    const postQueries: ChannelPostsInput[] = [];
    // While set, answers to matching post queries wait on it.
    let slow: { matches: (input: ChannelPostsInput) => boolean; until: Promise<void> } | undefined;
    let release = () => {};
    // A test that fails before it lets go would hold up the next one.
    stack.defer(() => release());
    const holdPosts = (matches: (input: ChannelPostsInput) => boolean) => {
      let resolve = () => {};
      slow = {
        matches,
        until: new Promise<void>((done) => {
          resolve = done;
        }),
      };
      release = () => {
        slow = undefined;
        resolve();
      };
      return release;
    };
    const channelStream = stack.use(answerStream<readonly Channel[]>(WS_METHODS.channelsSubscribe));
    await channelStream.emit(channels);
    stack.use(
      answerRpc(WS_METHODS.channelsPosts, (input: ChannelPostsInput) =>
        Effect.promise(async () => {
          postQueries.push(input);
          if (slow?.matches(input)) await slow.until;
          // Pages newest first like the server: `before` is exclusive and the cursor is the page's oldest id.
          const limit = input.limit ?? 50;
          const matching = posts
            .filter(
              (item) =>
                item.channelId === input.channelId &&
                (input.before === undefined || item.id < input.before) &&
                (input.postId === undefined || item.id === input.postId) &&
                (!input.unacknowledged ||
                  (item.acknowledgedAt === null &&
                    !item.alert?.dismissedAt &&
                    !item.alert?.snoozedUntil)) &&
                (!input.flagged || item.flagged) &&
                (!input.threadId ||
                  item.event?.threadId === input.threadId ||
                  (item.author.kind === "agent" && item.author.id === input.threadId)),
            )
            .toSorted((a, b) => b.id - a.id);
          const page = matching.slice(0, limit);
          return {
            posts: page,
            nextCursor: matching.length > limit ? (page.at(-1)?.id ?? null) : null,
          };
        }),
      ),
    );
    stack.use(
      answerRpc(WS_METHODS.channelsDispatch, (input: ChannelDispatchInput) =>
        Effect.promise(async () => {
          dispatched.push(input);
          await held;
        }),
      ),
    );
    const { innerWidth, innerHeight } = window;
    stack.defer(() => page.viewport(innerWidth, innerHeight));
    await page.viewport(1280, 800);
    useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
    useChannelPreferences.setState(useChannelPreferences.getInitialState());
    useChannelSelection.setState(useChannelSelection.getInitialState());
    useChannelDrafts.setState({ drafts: {} });
    stack.use(installFakeEnvironment([thread, ...others], environment));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
    );
    await router.load();
    stack.use(await render(<AppRoot router={router} />, { router: false }));
    await expect.element(page.getByRole("tab", { name: "Main chat" })).toBeVisible();
    await act(() => {
      openChannels(channels[0] ? `${ENVIRONMENT_ID}:${channels[0].id}` : null);
      useToolSidebarStore.getState().dispatch({ type: "resize", width: 560 });
    });
    const feedRegion = page.getByRole("region", { name: "Channels" });
    return {
      stack: stack.move(),
      dispatched,
      holdDispatches,
      holdPosts,
      postQueries,
      emitChannels,
      feed: feedRegion,
      router,
    };
  } finally {
    await stack.disposeAsync();
  }
}

/** Opens the menu behind a message's "…" button, which shows once the pointer is on the message. */
async function openMore(feedRegion: Locator, title: string) {
  const article = feedRegion.getByRole("article", { name: title, exact: true });
  await article.hover();
  await article.getByRole("button", { name: "More", exact: true }).click();
}

const second: Channel = {
  ...feed,
  id: "00000000-0000-4000-8000-000000000022" as Channel["id"],
  slug: "deploys",
  name: "Deploys",
};
const seenThrough = (channel: Channel, id: number, unreadCount = 0): Channel => ({
  ...channel,
  readThroughPostId: id as NonNullable<Channel["readThroughPostId"]>,
  unreadCount,
});
/** A message counts as seen only after a while on screen. */
const SEEN = { timeout: 5_000 };
const titles = (feedRegion: Locator) =>
  feedRegion
    .getByRole("article")
    .elements()
    .map((article) => article.getAttribute("aria-label"));

it("names the post in its delete confirmation", async () => {
  const mounted = await mountFeed([feed], [post(1, { title: "Nightly backup" })]);
  await using _app = mounted.stack;
  await openMore(mounted.feed, "Nightly backup");
  await page.getByRole("menuitem", { name: "Delete" }).click();
  const dialog = page.getByRole("dialog", { name: "Delete message?" });
  await expect
    .element(dialog)
    .toHaveAccessibleDescription("“Nightly backup” will be deleted permanently.");
  await dialog.getByRole("button", { name: "Delete" }).click();
  await vi.waitFor(() =>
    expect(mounted.dispatched).toContainEqual({
      type: "channel.post-action",
      channelId: feed.id,
      postId: 1,
      action: { type: "delete" },
    }),
  );
});

it("confirms a copied post with a toast", async () => {
  using clipboard = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  const mounted = await mountFeed([feed], [post(1, { title: "Nightly backup", body: "All good" })]);
  await using _app = mounted.stack;
  await openMore(mounted.feed, "Nightly backup");
  await page.getByRole("menuitem", { name: "Copy text" }).click();
  await vi.waitFor(() => expect(clipboard).toHaveBeenCalledWith("Nightly backup\n\nAll good"));
  await expect.element(page.getByText("Copied message")).toBeVisible();
});

it("names agents and scheduled tasks from their environment and copies the source ID", async () => {
  const threadId = "thread:project:backup:9d1c7337-4d40-4bb9-96af-463eca37e122";
  const taskId = "scheduled-task:c2a0b0e1-a800-4fef-aeb9-df6384f59faa";
  using summaries = answerStream(WS_METHODS.scheduledTasksSubscribeSummaries);
  appAtomRegistry.refresh(
    serverEnvironment.scheduledTaskSummariesLive({ environmentId: ENVIRONMENT_ID, input: {} }),
  );
  const mounted = await mountFeed(
    [feed],
    [
      post(1, {
        title: "Archive completed",
        author: { kind: "system", id: `task:${taskId}` },
        origin: "here",
      }),
      post(2, { title: "Release verified", author: { kind: "agent", id: threadId } }),
      post(3, { title: "Old report", author: { kind: "agent", id: "thread:deleted" } }),
      post(4, { title: "Backup approved", author: { kind: "user", id: "Ada Rivera" } }),
      // A program that signed in under a task's name does not pass for the task.
      post(5, {
        title: "Archive skipped",
        author: { kind: "system", id: `task:${taskId}` },
        origin: "outside",
      }),
      post(6, { title: "Archive from before", author: { kind: "system", id: "weave" } }),
    ],
    { ...threadWithHistory(threadId, 1), title: "Release engineer" },
  );
  await using _app = mounted.stack;
  await act(() =>
    summaries.emit({
      tasks: [{ id: taskId, title: "Nightly archive", threadId: null, enabled: true }],
    }),
  );
  const task = mounted.feed.getByRole("article").filter({ hasText: "Archive completed" });
  await expect.element(task.getByText("Nightly archive")).toBeVisible();
  await expect.element(task.getByText("Automation sender:")).toBeInTheDocument();
  await expect.element(mounted.feed.getByText("Release engineer")).toBeVisible();
  await expect.element(mounted.feed.getByText("Unknown agent")).toBeVisible();
  await expect.element(mounted.feed.getByText("You", { exact: true })).toBeVisible();
  expect(task.element().textContent).not.toContain(taskId);
  const program = mounted.feed.getByRole("article").filter({ hasText: "Archive skipped" });
  await expect.element(program.getByText("Outside", { exact: true })).toBeVisible();
  expect(program.element().textContent).not.toContain("Nightly archive");
  const unrecorded = mounted.feed.getByRole("article").filter({ hasText: "Archive from before" });
  await expect.element(unrecorded.getByText("Unknown sender", { exact: true })).toBeVisible();
  using clipboard = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  await openMore(mounted.feed, "Archive completed");
  await page.getByRole("menuitem", { name: "Copy sender ID" }).click();
  expect(clipboard).toHaveBeenCalledExactlyOnceWith(`task:${taskId}`);
});

it("mixes all channels by time and opens one from its name", async () => {
  const mounted = await mountFeed(
    [feed, second],
    [
      post(1, { title: "Backup one", createdAt: "2026-12-01T10:00:00.000Z" }),
      post(1, {
        title: "Deploy one",
        channelId: second.id,
        createdAt: "2026-12-01T10:05:00.000Z",
      }),
      post(2, { title: "Backup two", createdAt: "2026-12-01T10:10:00.000Z" }),
    ],
  );
  await using _app = mounted.stack;
  await mounted.feed.getByRole("button", { name: /^All/ }).click();
  await vi.waitFor(() =>
    expect(titles(mounted.feed)).toEqual(["Backup one", "Deploy one", "Backup two"]),
  );
  await expect
    .element(mounted.feed.getByRole("textbox", { name: "Pick a channel to write in it" }))
    .toBeDisabled();
  await mounted.feed
    .getByRole("article", { name: "Deploy one" })
    .getByRole("button", { name: "# Deploys" })
    .click();
  await vi.waitFor(() => expect(titles(mounted.feed)).toEqual(["Deploy one"]));
});

it("marks a channel read once its newest message stayed on screen, unless the user does it by hand", async () => {
  const news = [post(1), post(2), post(3)];
  const reads = (dispatched: readonly ChannelDispatchInput[]) =>
    dispatched.filter(({ type }) => type === "channel.mark-read");
  {
    const mounted = await mountFeed([seenThrough(feed, 1, 2)], news);
    await using _app = mounted.stack;
    await expect.element(mounted.feed.getByText("New", { exact: true })).toBeVisible();
    expect(
      mounted.feed.getByRole("article", { name: "Backup report 2" }).element().textContent,
    ).toContain("Unread.");
    await vi.waitFor(
      () =>
        expect(reads(mounted.dispatched)).toEqual([
          { type: "channel.mark-read", channelId: feed.id, postId: 3 },
        ]),
      SEEN,
    );
    // The line stays where reading began, while the dots go once the server knows.
    await mounted.emitChannels([seenThrough(feed, 3)]);
    await expect.element(mounted.feed.getByText("New", { exact: true })).toBeVisible();
    await expect.element(mounted.feed.getByText("Unread.")).not.toBeInTheDocument();
  }
  const mounted = await mountFeed([seenThrough(feed, 1, 2)], news);
  await using _app = mounted.stack;
  await act(() => useChannelPreferences.setState({ readsBy: "hand" }));
  const newest = mounted.feed.getByRole("article", { name: "Backup report 3" });
  await newest.hover();
  expect(reads(mounted.dispatched)).toEqual([]);
  // Saved on the server, so it holds after the window closes.
  await newest.getByRole("button", { name: "Mark as read up to here" }).click();
  await vi.waitFor(() =>
    expect(reads(mounted.dispatched)).toEqual([
      { type: "channel.mark-read", channelId: feed.id, postId: 3 },
    ]),
  );
});

it("marks everything read in a channel with more news than is loaded", async () => {
  const mounted = await mountFeed(
    [seenThrough(feed, 1, 119)],
    Array.from({ length: 120 }, (_, index) => post(index + 1)),
  );
  await using _app = mounted.stack;
  await act(() => useChannelPreferences.setState({ readsBy: "hand" }));
  await mounted.feed.getByRole("button", { name: "Mark all as read" }).click();
  await vi.waitFor(() =>
    expect(mounted.dispatched).toContainEqual({
      type: "channel.mark-read",
      channelId: feed.id,
      postId: 120,
    }),
  );
});

it("says how many channels with news a narrow panel has no room for, and lists those first", async () => {
  const channels = Array.from({ length: 9 }, (_, index) =>
    seenThrough(
      {
        ...second,
        id: `00000000-0000-4000-8000-0000000001${index + 10}` as Channel["id"],
        name: `Reports ${index + 1}`,
      },
      1,
      index % 2 === 0 ? 1 : 0,
    ),
  );
  const mounted = await mountFeed(channels, []);
  await using _app = mounted.stack;
  const pills = mounted.feed.getByRole("group", { name: "Channels" });
  const panel = pills.element().closest<HTMLElement>("section")!;
  panel.style.width = "300px";
  panel.style.flex = "none";
  const more = mounted.feed.getByRole("button", { name: /more channels, \d with new messages/ });
  await expect.element(more).toBeVisible();
  // Tab skips what the two rows cut off.
  expect(pills.element().querySelectorAll("button[inert]").length).toBeGreaterThan(0);
  const [hidden, news] = more.element().textContent!.match(/\d+/g)!.map(Number);
  await more.click();
  const names = pills
    .getByRole("button")
    .elements()
    .slice(1)
    .map((pill) => pill.textContent!);
  expect(names.slice(0, 5).every((name) => name.includes("unread"))).toBe(true);
  expect(names.slice(-hidden!).filter((name) => name.includes("unread"))).toHaveLength(news!);
  // The chosen channel stays in the two rows, also without news of its own.
  const chosen = pills.getByRole("button", { name: names.at(-1)!, exact: true });
  await chosen.click();
  await mounted.feed.getByRole("button", { name: "Less", exact: true }).click();
  await expect.element(chosen).toBeInViewport();
  expect(chosen.element().hasAttribute("inert")).toBe(false);
});

it("shows an answer at its own time, writes to the channel and answers a message", async () => {
  const posted: ChannelPublishInput[] = [];
  using _posts = answerRpc(WS_METHODS.channelsPost, (input: ChannelPublishInput) =>
    Effect.sync(() => {
      posted.push(input);
      return post(9, { title: input.title });
    }),
  );
  const mounted = await mountFeed(
    [feed],
    [
      post(1, {
        title: "Which columns does it have?",
        createdAt: "2026-12-01T10:00:00.000Z",
        replies: [
          {
            id: 4,
            author: { kind: "user", id: "local-user" },
            body: "Name and price.",
            createdAt: "2026-12-01T10:20:00.000Z",
          },
        ],
      }),
      post(2, { title: "Backup two", createdAt: "2026-12-01T10:10:00.000Z" }),
    ],
  );
  await using _app = mounted.stack;
  await vi.waitFor(() =>
    expect(titles(mounted.feed)).toEqual([
      "Which columns does it have?",
      "Backup two",
      "Answer to Which columns does it have?",
    ]),
  );
  await userEvent.type(
    mounted.feed.getByRole("textbox", { name: "Message # Backups" }),
    "Hold it{Shift>}{Enter}{/Shift}until noon{Enter}",
  );
  await vi.waitFor(() =>
    expect(posted).toMatchObject([{ channelId: feed.id, title: "Hold it", body: "until noon" }]),
  );
  const question = mounted.feed.getByRole("article", { name: "Backup two", exact: true });
  await question.hover();
  await question.getByRole("button", { name: "Answer" }).click();
  await userEvent.type(
    mounted.feed.getByRole("textbox", { name: "Answer Backup two" }),
    "Thanks{Enter}",
  );
  await vi.waitFor(() =>
    expect(mounted.dispatched).toContainEqual({
      type: "channel.post-action",
      channelId: feed.id,
      postId: 2,
      action: { type: "reply", body: "Thanks" },
    }),
  );
  await expect
    .element(mounted.feed.getByRole("textbox", { name: "Message # Backups" }))
    .toBeVisible();
});

it("narrows messages to words to show and to hide, and to the saved ones", async () => {
  const mounted = await mountFeed(
    [feed],
    [
      post(1, { title: "shop went live" }),
      post(2, { title: "website went live", flagged: true }),
      post(3, { title: "shop is building" }),
    ],
  );
  await using _app = mounted.stack;
  const search = mounted.feed.getByRole("textbox", { name: "Search Backups" });
  await search.fill("live");
  await vi.waitFor(() =>
    expect(titles(mounted.feed)).toEqual(["shop went live", "website went live"]),
  );
  await mounted.feed.getByRole("button", { name: "Show only these" }).click();
  await userEvent.type(search, "website");
  await mounted.feed.getByRole("button", { name: "Hide these" }).click();
  await vi.waitFor(() => expect(titles(mounted.feed)).toEqual(["shop went live"]));
  await mounted.feed.getByRole("button", { name: "Remove live" }).click();
  await vi.waitFor(() =>
    expect(titles(mounted.feed)).toEqual(["shop went live", "shop is building"]),
  );
  await userEvent.type(search, "{Backspace}");
  await mounted.feed.getByRole("button", { name: "Saved" }).click();
  await vi.waitFor(() => expect(titles(mounted.feed)).toEqual(["website went live"]));
});

it("catches up channel by channel and saves only when it closes", async () => {
  const third: Channel = {
    ...second,
    id: "00000000-0000-4000-8000-000000000023" as Channel["id"],
    name: "Costs",
  };
  const mounted = await mountFeed(
    [seenThrough(feed, 1, 1), seenThrough(second, 0, 1), seenThrough(third, 1)],
    [
      post(2, { title: "Backup two" }),
      post(1, { title: "Deploy one", channelId: second.id }),
      post(1, { title: "Costs one", channelId: third.id }),
    ],
  );
  await using _app = mounted.stack;
  await mounted.feed.getByRole("button", { name: "Catch up" }).click();
  const deck = mounted.feed.getByRole("dialog", { name: "Catch up" });
  const reads = () => mounted.dispatched.filter(({ type }) => type === "channel.mark-read");
  await expect.element(deck.getByText("1 of 2")).toBeVisible();
  await expect.element(deck.getByText("Backup two")).toBeVisible();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(deck.getByText("2 of 2")).toBeVisible();
  await expect.element(deck.getByText("Deploy one")).toBeVisible();
  await deck.getByRole("button", { name: "Undo" }).click();
  await expect.element(deck.getByText("1 of 2")).toBeVisible();
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(deck.getByText("Deploy one")).toBeVisible();
  await deck.getByRole("button", { name: /Mark read/ }).click();
  await expect.element(deck.getByText("1 read, 1 kept unread")).toBeVisible();
  // Neither the cards nor the messages behind them count as read before that.
  expect(reads()).toEqual([]);
  await userEvent.keyboard("{Escape}");
  await expect.element(deck).not.toBeInTheDocument();
  await vi.waitFor(() =>
    expect(reads()).toContainEqual({ type: "channel.mark-read", channelId: second.id, postId: 1 }),
  );

  // Leaving halfway keeps what was not decided.
  await mounted.feed.getByRole("button", { name: "Catch up" }).click();
  await deck.getByRole("button", { name: "Back" }).click();
  await expect.element(deck).not.toBeInTheDocument();
  expect(reads()).toHaveLength(1);
  await expect.element(mounted.feed.getByRole("button", { name: "Catch up" })).toHaveFocus();
});

it("keeps edits while the settings show another channel, and saves each to its own", async () => {
  const mounted = await mountFeed([feed, second], [post(1)]);
  await using _app = mounted.stack;
  await mounted.feed.getByRole("button", { name: "Channel settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Channel settings" });
  const channels = dialog.getByRole("navigation", { name: "Channels to set" });
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("Archive");
  await channels.getByRole("button", { name: "# Deploys" }).click();
  await expect
    .element(dialog.getByRole("textbox", { name: "Name", exact: true }))
    .toHaveValue("Deploys");
  await dialog.getByRole("spinbutton", { name: "Keep messages (days)" }).fill("30");
  await dialog.getByRole("button", { name: "Save" }).click();
  await vi.waitFor(() =>
    expect(mounted.dispatched).toContainEqual({
      type: "channel.set-settings",
      channelId: second.id,
      settings: { ...second.settings, historyDays: 30 },
      keepUnreadDot: true,
    }),
  );
  expect(mounted.dispatched.map(({ type }) => type)).not.toContain("channel.rename");
  await channels.getByRole("button", { name: "# Backups" }).click();
  await expect
    .element(dialog.getByRole("textbox", { name: "Name", exact: true }))
    .toHaveValue("Archive");
  await dialog.getByRole("button", { name: "Save" }).click();
  await vi.waitFor(() =>
    expect(mounted.dispatched).toContainEqual({
      type: "channel.rename",
      channelId: feed.id,
      name: "Archive",
    }),
  );
  await expect.element(dialog).toBeVisible();
});

it("draws a long channel in parts and holds still while older messages come", async () => {
  const mounted = await mountFeed(
    [feed],
    Array.from({ length: 300 }, (_, index) => post(index + 1)),
  );
  await using _app = mounted.stack;
  await expect.element(mounted.feed.getByText("Backup report 300")).toBeVisible();
  const viewport = mounted.feed
    .getByLabelText("Messages", { exact: true })
    .element() as HTMLElement;
  const drawn = () => mounted.feed.getByRole("article").elements().length;
  expect(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop).toBeLessThan(2);
  expect(drawn()).toBe(50);
  // One step at a time, each from the top of what is drawn.
  const reachTop = async (count: number) => {
    const first = viewport.querySelector<HTMLElement>("[data-channel-post-key]")!;
    await act(() => {
      viewport.scrollTop = 0;
      viewport.dispatchEvent(new Event("scroll"));
    });
    const before = first.getBoundingClientRect().top;
    await vi.waitFor(() => expect(drawn()).toBeGreaterThanOrEqual(count));
    expect(Math.abs(first.getBoundingClientRect().top - before)).toBeLessThan(2);
  };
  await reachTop(100);
  await reachTop(150);
  await act(() => {
    viewport.scrollTop = viewport.scrollHeight;
    viewport.dispatchEvent(new Event("scroll"));
  });
  await vi.waitFor(() => expect(drawn()).toBe(60));
  await expect.element(mounted.feed.getByText("Backup report 300")).toBeVisible();
});

/** A new answer under a post. It is reported as seen together with the messages around it. */
const newAnswer = {
  replies: [
    {
      id: 7,
      author: { kind: "agent" as const, id: "feed-host" },
      body: "An answer",
      createdAt: "2026-12-01T10:00:00.000Z",
    },
  ],
  newAnswersFrom: 7,
};
const answersSeen = (dispatched: readonly ChannelDispatchInput[]) =>
  dispatched.filter(({ type }) => type === "channel.mark-answers-read").length;
const readsIn = (dispatched: readonly ChannelDispatchInput[], channel: Channel = feed) =>
  dispatched.flatMap((input) =>
    input.type === "channel.mark-read" && input.channelId === channel.id ? [input.postId] : [],
  );
const reports = (count: number, fields?: Partial<ChannelPost>) =>
  Array.from({ length: count }, (_, index) => post(index + 1, fields));

it("opens at the first of 200 new messages and reads only those that were seen", async () => {
  const mounted = await mountFeed(
    [seenThrough(feed, 100, 200)],
    [...reports(299), post(300, newAnswer)],
  );
  await using _app = mounted.stack;
  const first = mounted.feed.getByRole("article", { name: "Backup report 101", exact: true });
  await expect.element(first).toBeInViewport();
  await expect.element(mounted.feed.getByText("New", { exact: true })).toBeInViewport();
  const jump = mounted.feed.getByRole("button", { name: "Jump to newest · 200 new" });
  await expect.element(jump).toBeVisible();
  await vi.waitFor(() => expect(readsIn(mounted.dispatched).length).toBeGreaterThan(0), SEEN);

  await jump.click();
  await expect
    .element(mounted.feed.getByRole("article", { name: "Backup report 300", exact: true }))
    .toBeInViewport();
  await expect.element(jump).not.toBeInTheDocument();
  await vi.waitFor(() => expect(answersSeen(mounted.dispatched)).toBe(1), SEEN);
  expect(Math.max(...readsIn(mounted.dispatched))).toBeLessThan(150);

  await mounted.feed.getByRole("button", { name: "More for channels" }).click();
  await page.getByRole("menuitem", { name: "Mark all as read" }).click();
  await vi.waitFor(() => expect(readsIn(mounted.dispatched)).toContain(300));
});

it("opens at the first new message also when the channels come later than the page", async () => {
  const mounted = await mountFeed([], reports(100));
  await using _app = mounted.stack;
  await mounted.emitChannels([seenThrough(feed, 40, 60)]);
  await expect
    .element(mounted.feed.getByRole("article", { name: "Backup report 41", exact: true }))
    .toBeInViewport();
  await expect
    .element(mounted.feed.getByRole("button", { name: "Jump to newest · 60 new" }))
    .toBeVisible();
});

const minutes = (id: number) => new Date(Date.UTC(2026, 10, 1) + id * 60_000).toISOString();
const spread = (count: number) =>
  reports(count).map((item) => ({ ...item, createdAt: minutes(item.id) }));
const drawnIds = (feedRegion: Locator) =>
  [
    ...feedRegion
      .element()
      .querySelectorAll<HTMLElement>("[data-feed-scroller] [data-channel-post-key]"),
  ].map((row) => Number(row.dataset.channelPostKey!.split(":")[2]));
const isUnbroken = (ids: readonly number[]) =>
  ids.every((id, index) => index === 0 || id === ids[index - 1]! + 1);

it("opens 1,000 messages back with one page and loads the rest as the reader gets there", async () => {
  const mounted = await mountFeed([seenThrough(feed, 100, 1_000)], spread(1_100));
  await using _app = mounted.stack;
  const article = (id: number) =>
    mounted.feed.getByRole("article", { name: `Backup report ${id}`, exact: true });
  await expect.element(article(101)).toBeInViewport();
  const older = () => mounted.postQueries.filter(({ before }) => before !== undefined);
  expect(older()).toEqual([expect.objectContaining({ before: 181, limit: 100 })]);
  const viewport = mounted.feed
    .getByLabelText("Messages", { exact: true })
    .element() as HTMLElement;
  const ids = () => drawnIds(mounted.feed);
  const scrollTo = (top: number) =>
    act(() => {
      viewport.scrollTop = top;
      viewport.dispatchEvent(new Event("scroll"));
    });
  await vi.waitFor(async () => {
    await scrollTo(viewport.scrollHeight);
    expect(Math.max(...ids())).toBeGreaterThan(300);
  }, SEEN);
  expect(Math.max(...ids())).toBeLessThan(1_000);
  expect(isUnbroken(ids())).toBe(true);

  await mounted.feed.getByRole("button", { name: "Jump to newest · 1000 new" }).click();
  await expect.element(article(1_100)).toBeInViewport();
  expect(Math.min(...ids())).toBe(1_051);
  const asked = older().length;
  await vi.waitFor(async () => {
    await scrollTo(0);
    expect(Math.min(...ids())).toBeLessThan(950);
  }, SEEN);
  expect(isUnbroken(ids())).toBe(true);
  expect(older().length).toBeLessThan(asked + 8);
});

it("shares a fixed number of messages among many channels with old news", async () => {
  const channels = Array.from({ length: 30 }, (_, index) =>
    seenThrough(
      { ...feed, id: `00000000-0000-4000-8000-0000000002${index + 10}` as Channel["id"] },
      10,
      290,
    ),
  );
  const mounted = await mountFeed(
    [],
    channels.flatMap(({ id }) => spread(300).map((item) => ({ ...item, channelId: id }))),
  );
  await using _app = mounted.stack;
  await mounted.emitChannels(channels);
  await expect.element(mounted.feed.getByRole("button", { name: /^Jump to newest/ })).toBeVisible();
  const loaded = mounted.postQueries
    .filter(({ before }) => before !== undefined)
    .reduce((sum, { limit }) => sum + limit!, 0);
  expect(loaded).toBeGreaterThan(0);
  expect(loaded).toBeLessThanOrEqual(500);
});

it("goes on below the last loaded message without another scroll, and stops at a jump", async () => {
  const mounted = await mountFeed([], spread(600));
  await using _app = mounted.stack;
  const release = mounted.holdPosts(({ before }) => before === 281);
  await mounted.emitChannels([seenThrough(feed, 100, 500)]);
  await act(() => openChannels(`${ENVIRONMENT_ID}:${feed.id}`));
  const ids = () => drawnIds(mounted.feed);
  await vi.waitFor(() => expect(ids()).toContain(101));
  const viewport = mounted.feed
    .getByLabelText("Messages", { exact: true })
    .element() as HTMLElement;
  await vi.waitFor(async () => {
    await act(() => {
      viewport.scrollTop = viewport.scrollHeight;
      viewport.dispatchEvent(new Event("scroll"));
    });
    expect(mounted.feed.getByText("Loading newer messages…").query()).not.toBeNull();
  }, SEEN);
  expect(Math.max(...ids())).toBe(180);
  release();
  await vi.waitFor(() => expect(Math.max(...ids())).toBeGreaterThan(180));

  const hold = mounted.holdPosts(({ before }) => before !== undefined);
  await vi.waitFor(async () => {
    await act(() => {
      viewport.scrollTop = viewport.scrollHeight;
      viewport.dispatchEvent(new Event("scroll"));
    });
    expect(mounted.feed.getByText("Loading newer messages…").query()).not.toBeNull();
  }, SEEN);
  await mounted.feed.getByRole("button", { name: /^Jump to newest/ }).click();
  await vi.waitFor(() => expect(Math.max(...ids())).toBe(600));
  mounted.postQueries.length = 0;
  hold();
  await expect.element(mounted.feed.getByRole("button", { name: "Older messages" })).toBeEnabled();
  expect(mounted.postQueries).toEqual([]);
});

it("goes on drawing and reading below the first new messages", async () => {
  const mounted = await mountFeed(
    [seenThrough(feed, 100, 200)],
    reports(300).map((item) => ({ ...item, ...(item.id > 101 ? newAnswer : {}) })),
  );
  await using _app = mounted.stack;
  const viewport = mounted.feed
    .getByLabelText("Messages", { exact: true })
    .element() as HTMLElement;
  await expect
    .element(mounted.feed.getByRole("article", { name: "Backup report 101", exact: true }))
    .toBeInViewport();
  const highest = () =>
    Math.max(
      ...[...viewport.querySelectorAll<HTMLElement>("[data-channel-post-key]")].map((row) =>
        Number(row.dataset.channelPostKey!.split(":")[2]),
      ),
    );
  const drawn = highest();
  expect(drawn).toBeLessThan(200);
  const before = viewport.scrollTop;
  await act(() => {
    viewport.scrollTop = viewport.scrollHeight - viewport.clientHeight - 300;
    viewport.dispatchEvent(new Event("scroll"));
  });
  await vi.waitFor(() => expect(highest()).toBeGreaterThan(drawn));
  // Reaching the last drawn message is not the end, so nothing jumps there.
  expect(viewport.scrollTop).toBeGreaterThan(before);
  expect(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop).toBeGreaterThan(500);
  const passed = answersSeen(mounted.dispatched);
  await vi.waitFor(() => expect(answersSeen(mounted.dispatched)).toBeGreaterThan(passed), SEEN);
  // What was skipped on the way holds the position back.
  expect(Math.max(0, ...readsIn(mounted.dispatched))).toBeLessThan(150);
});

it("takes over what another device has read and never falls behind it", async () => {
  const mounted = await mountFeed(
    [seenThrough(feed, 10, 50)],
    reports(60).map((item) => (item.id === 12 ? { ...item, ...newAnswer } : item)),
  );
  await using _app = mounted.stack;
  const first = mounted.feed.getByRole("article", { name: "Backup report 11", exact: true });
  await expect.element(first).toBeInViewport();
  expect(first.element().textContent).toContain("Unread.");
  await mounted.emitChannels([seenThrough(feed, 40, 20)]);
  const before = mounted.dispatched.length;
  await vi.waitFor(() => expect(first.element().textContent).not.toContain("Unread."));
  await expect
    .element(mounted.feed.getByRole("button", { name: "Jump to newest · 21 new" }))
    .toBeVisible();
  await vi.waitFor(() => expect(answersSeen(mounted.dispatched)).toBe(1), SEEN);
  expect(readsIn(mounted.dispatched.slice(before))).toEqual([]);
  // The page stays where this device reads.
  await expect.element(first).toBeInViewport();
});

it("keeps a position for each channel while all of them show together", async () => {
  const at = (minute: number) => `2026-12-01T10:${String(minute).padStart(2, "0")}:00.000Z`;
  const mounted = await mountFeed(
    [seenThrough(feed, 0, 40), seenThrough(second, 0, 1)],
    [
      ...Array.from({ length: 40 }, (_, index) => post(index + 1, { createdAt: at(index) })),
      post(1, { title: "Deploy one", channelId: second.id, createdAt: at(59) }),
    ],
  );
  await using _app = mounted.stack;
  await act(() => openChannels(null));
  await mounted.feed.getByRole("button", { name: "Jump to newest · 41 new" }).click();
  await vi.waitFor(() => expect(readsIn(mounted.dispatched, second)).toEqual([1]), SEEN);
  expect(readsIn(mounted.dispatched)).not.toContain(40);
});

it("keeps a quiet channel's old messages in All and says what is missing of a busy one", async () => {
  const mounted = await mountFeed(
    [seenThrough(feed, 100), seenThrough(second, 1)],
    [
      ...reports(100),
      post(1, {
        title: "Deploy one",
        channelId: second.id,
        createdAt: "2026-11-01T10:00:00.000Z",
      }),
    ],
  );
  await using _app = mounted.stack;
  await act(() => openChannels(null));
  await expect.element(mounted.feed.getByText("Backup report 100")).toBeVisible();
  expect(titles(mounted.feed)).toContain("Deploy one");
  expect(titles(mounted.feed)).not.toContain("Backup report 5");
  const load = mounted.feed.getByRole("button", { name: "Load older messages of # Backups" });
  await vi.waitFor(async () => {
    await act(() => (load.query() as HTMLElement | null)?.click());
    expect(titles(mounted.feed)).toContain("Backup report 1");
  });
  await expect.element(load).not.toBeInTheDocument();
});

it("shows every saved message, however old", async () => {
  const mounted = await mountFeed(
    [seenThrough(feed, 300)],
    [...reports(300).filter(({ id }) => id !== 5), post(5, { title: "Keep this", flagged: true })],
  );
  await using _app = mounted.stack;
  await mounted.feed.getByRole("button", { name: "Saved", exact: true }).click();
  await vi.waitFor(() => expect(titles(mounted.feed)).toEqual(["Keep this"]));
});

it("lists the alerts that wait and those that are snoozed", async () => {
  const alerts: Channel = {
    ...seenThrough(feed, 4),
    kind: "alerts",
    name: "Alerts",
    settings: { ...feed.settings, mustAcknowledge: true },
  };
  const alert = {
    importance: "important" as const,
    threadId: null,
    dismissedAt: null,
    snoozedUntil: null,
    repeatCount: 0,
  };
  const acknowledged = { acknowledgedAt: "2026-12-01T11:00:00.000Z" };
  const mounted = await mountFeed(
    [alerts],
    [
      post(1, { title: "Waits", alert }),
      post(2, { title: "Known", alert, ...acknowledged }),
      post(3, {
        title: "Sleeps",
        alert: { ...alert, snoozedUntil: "2099-01-01T00:00:00.000Z" },
      }),
      post(4, {
        title: "Dealt",
        ...acknowledged,
        alert: { ...alert, dismissedAt: "2026-12-01T11:00:00.000Z" },
      }),
    ],
  );
  await using _app = mounted.stack;
  const filters = mounted.feed.getByRole("group", { name: "Messages to show" });
  await expect.element(mounted.feed.getByText("Dealt with")).toBeVisible();
  await filters.getByRole("button", { name: "Waiting for you" }).click();
  await vi.waitFor(() => expect(titles(mounted.feed)).toEqual(["Waits"]));
  await filters.getByRole("button", { name: "Snoozed" }).click();
  await vi.waitFor(() => expect(titles(mounted.feed)).toEqual(["Sleeps"]));
  await expect.element(mounted.feed.getByText(/^Snoozed until/)).toBeVisible();
  expect(mounted.feed.getByRole("button", { name: "Acknowledge" }).query()).toBeNull();
});

it("keeps a draft for each channel and each message being answered", async () => {
  const mounted = await mountFeed(
    [seenThrough(feed, 1), seenThrough(second, 1)],
    [post(1), post(1, { title: "Deploy one", channelId: second.id })],
  );
  await using _app = mounted.stack;
  const field = (name: string) => mounted.feed.getByRole("textbox", { name, exact: true });
  const open = (channel: Channel) => act(() => openChannels(`${ENVIRONMENT_ID}:${channel.id}`));
  await field("Message # Backups").fill("Half a thought");
  await open(second);
  await expect.element(field("Message # Deploys")).toHaveValue("");
  await open(feed);
  await expect.element(field("Message # Backups")).toHaveValue("Half a thought");
  const answer = async () => {
    await mounted.feed.getByRole("article", { name: "Backup report 1", exact: true }).hover();
    await mounted.feed.getByRole("button", { name: "Answer", exact: true }).click();
  };
  await answer();
  await expect.element(field("Answer Backup report 1")).toHaveValue("");
  await field("Answer Backup report 1").fill("Half an answer");
  await mounted.feed.getByRole("button", { name: "Stop answering" }).click();
  await expect.element(field("Message # Backups")).toHaveValue("Half a thought");
  // Read again as after a reload.
  await act(async () => {
    const stored = localStorage.getItem("weave:channel-drafts:v1")!;
    useChannelDrafts.setState({ drafts: {} });
    localStorage.setItem("weave:channel-drafts:v1", stored);
    await useChannelDrafts.persist.rehydrate();
  });
  await expect.element(field("Message # Backups")).toHaveValue("Half a thought");
  await answer();
  await expect.element(field("Answer Backup report 1")).toHaveValue("Half an answer");
});

it("keeps the reader's place when a message changes its height", async () => {
  const long = Array.from({ length: 120 }, (_, line) => `Line ${line + 1}`).join("\n\n");
  const mounted = await mountFeed(
    [feed],
    Array.from({ length: 40 }, (_, index) =>
      post(index + 1, index === 39 ? { body: long } : undefined),
    ),
  );
  await using _app = mounted.stack;
  await expect.element(mounted.feed.getByText("Backup report 40")).toBeVisible();
  const viewport = mounted.feed
    .getByLabelText("Messages", { exact: true })
    .element() as HTMLElement;
  const rows = () => [...viewport.querySelectorAll<HTMLElement>("[data-channel-post-key]")];
  const left = () => viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
  await vi.waitFor(() => expect(left()).toBeLessThan(2));

  // At the end, a page that loads taller keeps the newest message in view.
  const height = viewport.scrollHeight;
  rows().at(-2)!.style.minHeight = "400px";
  await vi.waitFor(() => expect(viewport.scrollHeight).toBeGreaterThan(height + 200));
  await vi.waitFor(() => expect(left()).toBeLessThan(2));

  // What the reader opens there stays under the pointer.
  const more = mounted.feed.getByRole("button", { name: "Show more" });
  const top = rows().at(-1)!.getBoundingClientRect().top;
  await act(() => (more.element() as HTMLElement).click());
  await expect.element(mounted.feed.getByRole("button", { name: "Show less" })).toBeInTheDocument();
  await vi.waitFor(() => expect(left()).toBeGreaterThan(200));
  expect(Math.abs(rows().at(-1)!.getBoundingClientRect().top - top)).toBeLessThan(2);

  // Further up, a message that grows above moves nothing.
  await act(() => {
    viewport.scrollTop = 900;
    viewport.dispatchEvent(new Event("scroll"));
  });
  const edge = viewport.getBoundingClientRect().top;
  const reading = rows().find((row) => row.getBoundingClientRect().bottom > edge)!;
  const before = reading.getBoundingClientRect().top;
  const scrolled = viewport.scrollTop;
  rows()[0]!.style.minHeight = "500px";
  await vi.waitFor(() => expect(viewport.scrollTop).toBeGreaterThan(scrolled + 200));
  expect(Math.abs(reading.getBoundingClientRect().top - before)).toBeLessThan(2);
});

describe("answers to the user", () => {
  const reply = (id: number, body: string) => ({
    id,
    author: { kind: "agent" as const, id: "feed-host" },
    body,
    createdAt: `2026-12-01T10:${id}:00.000Z`,
  });
  const question = post(1, {
    title: "How much is it?",
    author: { kind: "user", id: "local-user" },
    replies: [reply(13, "Seen before"), reply(15, "187.70"), reply(16, "Or 190")],
    newAnswersFrom: 15,
  });
  const answered = {
    ...seenThrough(feed, 1),
    unreadAnswers: { count: 2, postId: 1, answerId: 16 },
  } as Channel;
  const seen = (dispatched: readonly ChannelDispatchInput[]) =>
    dispatched.filter(({ type }) => type === "channel.mark-answers-read");

  it("reports the last one seen once it stayed in a visible window", async () => {
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    using _visibility = visibility;
    const mounted = await mountFeed([answered], [question]);
    await using _app = mounted.stack;
    const last = mounted.feed.getByRole("article").filter({ hasText: "Or 190" });
    await expect.element(last).toBeVisible();
    expect(last.element().textContent).toContain("Unread.");
    expect(seen(mounted.dispatched)).toEqual([]);
    visibility.mockReturnValue("visible");
    await act(() => document.dispatchEvent(new Event("visibilitychange")));
    await vi.waitFor(
      () =>
        expect(seen(mounted.dispatched).at(-1)).toEqual({
          type: "channel.mark-answers-read",
          channelId: feed.id,
          postId: 1,
          answerId: 16,
        }),
      SEEN,
    );
  });
});

it("tells a script from the user by its symbol, and says how old a kept message is", async () => {
  const mounted = await mountFeed(
    [feed],
    [
      post(1, {
        title: "Two pull requests wait",
        // A script can take any name.
        author: { kind: "system", id: "You" },
        origin: "outside",
        script: true,
        kept: {
          at: "2026-12-01T12:00:00.000Z",
          failedAt: "2026-12-01T13:00:00.000Z",
          problem: "The network was down.",
        },
      }),
    ],
  );
  await using _app = mounted.stack;
  const kept = mounted.feed.getByRole("article", { name: "Two pull requests wait" });
  await expect.element(kept.getByText("Written by your script:")).toBeInTheDocument();
  await expect.element(kept.getByText(/^updated/)).toBeVisible();
  await expect.element(kept.getByText(/^Update failed .*The network was down\./)).toBeVisible();
  expect(kept.getByText("Outside", { exact: true }).query()).toBeNull();
  expect(
    [...kept.element().querySelectorAll("time")].map((time) => time.getAttribute("datetime")),
  ).toEqual(["2026-12-01T12:00:00.000Z", "2026-12-01T13:00:00.000Z", "2026-12-01T12:00:00.000Z"]);
});

it("says who took a message, and lets a paused listener go on", async () => {
  const mounted = await mountFeed(
    [{ ...feed, listenerPausedAfter: 10 }],
    [
      post(1, {
        title: "Which columns does it have?",
        taken: { threadId: "feed-host", passedTo: "export-lead" },
      }),
      post(2, { title: "@sam from a careful agent", refusedBy: "feed-host" }),
    ],
    { ...threadWithHistory("feed-host", 1), title: "Front desk" },
    [{ ...threadWithHistory("export-lead", 1), title: "Invoice export" }],
  );
  await using _app = mounted.stack;
  await expect
    .element(mounted.feed.getByText("Front desk took this and passed it to Invoice export."))
    .toBeVisible();
  await expect
    .element(
      mounted.feed.getByText(
        "Didn’t wake Front desk: its permissions are wider than this agent’s.",
      ),
    )
    .toBeVisible();
  await expect.element(mounted.feed.getByText(/paused after 10 messages/)).toBeVisible();
  await mounted.feed.getByRole("button", { name: "Let it go on" }).click();
  await vi.waitFor(() =>
    expect(mounted.dispatched).toContainEqual({
      type: "channel.resume-listener",
      channelId: feed.id,
    }),
  );
});

it("says why messages wait for a thread without a folder and opens it", async () => {
  const desk = { ...threadWithHistory("front-desk", 1), title: "Front desk" };
  const mounted = await mountFeed(
    [{ ...feed, listenerWithoutFolder: "front-desk" }],
    [],
    threadWithHistory("feed-host", 1),
    [desk],
  );
  await using _app = mounted.stack;
  await expect
    .element(mounted.feed.getByText(/Front desk can’t start, because its folder could not be/))
    .toBeVisible();
  await mounted.feed.getByRole("button", { name: "Open thread" }).click();
  const host = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("feed-host"));
  await vi.waitFor(() =>
    expect(
      JSON.stringify(
        selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, host),
      ),
    ).toContain("front-desk"),
  );
  await mounted.emitChannels([feed]);
  await expect.element(page.getByText(/Messages wait\./)).not.toBeInTheDocument();
});

it("keeps outside messages from waking a listener until the owner allows it", async () => {
  const saved: ScheduledTaskUpsertInput[] = [];
  const listener: ScheduledTask = {
    id: ScheduledTaskId.make(`feed-listener:${feed.id}`),
    title: `Listens to ${feed.name}`,
    prompt: "Answer or pass it on.",
    enabled: true,
    schedule: { type: "event", event: "channel_post", channelId: feed.id, listen: "addressed" },
    projectId: ProjectId.make("project-feeds"),
    threadId: ThreadId.make("feed-host"),
    threadMode: "continue",
    workspaceStrategy: { type: "root" },
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    createdBy: "user",
    creationSource: "web",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    nextRunAt: null,
    lastRunAt: null,
    lastRunStatus: "never",
    lastRunError: null,
    runCount: 0,
  };
  using _tasks = answerRpc(WS_METHODS.scheduledTasksUpsert, (input: ScheduledTaskUpsertInput) =>
    Effect.sync(() => {
      saved.push(input);
      return { task: listener };
    }),
  );
  using _settings = answerRpc(WS_METHODS.serverUpdateSettings, () =>
    Effect.succeed(DEFAULT_SERVER_SETTINGS),
  );
  using tasks = answerStream(WS_METHODS.scheduledTasksSubscribe);
  // Settings opened before this test may have asked for the tasks without an answer.
  appAtomRegistry.refresh(
    serverEnvironment.scheduledTasksLive({ environmentId: ENVIRONMENT_ID, input: {} }),
  );
  await tasks.emit({ tasks: [listener] });
  const mounted = await mountFeed(
    [feed],
    [],
    { ...threadWithHistory("feed-host", 1), title: "Front desk" },
    [],
    { feedListeners: true },
  );
  await using _app = mounted.stack;
  await mounted.feed.getByRole("button", { name: "Channel settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Channel settings" });
  await expect
    .element(dialog.getByText("Without your name this thread hears nothing."))
    .toBeVisible();
  const outside = dialog.getByRole("checkbox", { name: "Let messages from outside wake it" });
  await expect.element(outside).not.toBeChecked();
  // A listener without a name does not keep the channel's other settings from saving.
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await vi.waitFor(() =>
    expect(mounted.dispatched.map(({ type }) => type)).toContain("channel.set-settings"),
  );
  expect(saved).toEqual([]);
  await expect.element(dialog.getByText(/They could then start work in this thread/)).toBeVisible();
  await dialog.getByRole("textbox", { name: "Your name in channels" }).fill("@Sam");
  await outside.click();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await vi.waitFor(() =>
    expect(mounted.dispatched).toContainEqual({
      type: "channel.set-listener-outside",
      channelId: feed.id,
      threadId: "feed-host",
    }),
  );
  expect(saved).toMatchObject([{ id: listener.id, threadId: "feed-host" }]);
  await tasks.emit({ tasks: [] });
});

it("acknowledges and snoozes an alert, and keeps one that was dealt with", async () => {
  const alerts: Channel = {
    ...feed,
    id: "00000000-0000-4000-8000-000000000004" as Channel["id"],
    kind: "alerts",
    slug: "alerts",
    name: "Alerts",
    settings: { ...feed.settings, mustAcknowledge: true },
  };
  const alert = post(7, {
    channelId: alerts.id,
    title: "Disk almost full",
    body: "Nine of ten gigabytes are used.",
    link: "https://example.com/disk",
    linkLabel: "Open the report",
    alert: {
      importance: "important",
      threadId: null,
      dismissedAt: null,
      snoozedUntil: null,
      repeatCount: 2,
    },
  });
  const handled = post(6, {
    ...alert,
    id: 6,
    title: "Disk cleaned",
    acknowledgedAt: "2026-12-01T11:00:00.000Z",
    alert: { ...alert.alert!, repeatCount: 0, dismissedAt: "2026-12-01T11:00:00.000Z" },
  });
  const mounted = await mountFeed([alerts], [handled, alert]);
  await using _app = mounted.stack;
  await expect.element(mounted.feed.getByText("3 times")).toBeVisible();
  // Amber is left to the alert that still waits.
  const amber = (title: string) =>
    mounted.feed
      .getByRole("article", { name: title })
      .element()
      .querySelectorAll(".text-warning-foreground").length;
  expect(amber("Disk almost full")).toBe(1);
  expect(amber("Disk cleaned")).toBe(0);
  await expect.element(mounted.feed.getByText("Dealt with")).toBeVisible();
  await mounted.feed.getByRole("button", { name: "Acknowledge", exact: true }).click();
  await openMore(mounted.feed, "Disk almost full");
  await page.getByRole("menuitem", { name: "Snooze" }).hover();
  await page.getByRole("menuitem", { name: /hour/ }).first().click();
  await vi.waitFor(() => {
    const actions = mounted.dispatched.flatMap((input) =>
      input.type === "channel.post-action" && input.postId === 7 ? [input.action.type] : [],
    );
    expect(actions).toEqual(["acknowledge", "snooze"]);
  });
});

it("says which message a due reminder means and opens it there", async () => {
  const saved = { ...threadWithHistory("saved-thread", 1), title: "Price check" };
  const messageId = MessageId.make("saved-message");
  const reminder = (id: number, excerpt?: string) =>
    post(id, {
      title: "Reminder: saved message",
      author: { kind: "system", id: `bookmark:${id}` },
      reminder: { messageId, ...(excerpt === undefined ? {} : { excerpt }) },
      alert: {
        importance: "important",
        threadId: saved.id,
        dismissedAt: null,
        snoozedUntil: null,
        repeatCount: 0,
      },
    });
  const mounted = await mountFeed(
    [{ ...feed, kind: "alerts", slug: "alerts", name: "Alerts" }],
    [reminder(1), reminder(2, "Two products were rounded wrongly.")],
    undefined,
    [saved],
  );
  await using _app = mounted.stack;
  // One raised before reminders carried the message's start still names its thread.
  await expect
    .element(page.getByRole("button", { name: "Open message in Price check", exact: true }))
    .toBeVisible();
  await userEvent.click(
    page.getByRole("button", {
      name: "Open message in Price check: Two products were rounded wrongly.",
    }),
  );
  await expect.poll(() => mounted.router.state.location.pathname).toContain(saved.id);
  expect(mounted.router.state.location.hash).not.toBe("");
});

it("shows how often a folded report was posted and when it was last seen", async () => {
  const lastSeenAt = "2026-12-15T12:30:00.000Z";
  const mounted = await mountFeed(
    [feed],
    [post(1, { title: "main is green", repeat: { occurrences: 3, lastSeenAt } }), post(2)],
  );
  await using _app = mounted.stack;
  const repeated = mounted.feed.getByText(/^3 times, last/);
  await expect.element(repeated).toBeVisible();
  expect(repeated.element().querySelector("time")?.getAttribute("datetime")).toBe(lastSeenAt);
  expect(mounted.feed.getByText(/^\d+ times/).elements()).toHaveLength(1);
});

it("shows tables in messages without the chat table copy button", async () => {
  const body = "| Task | Status |\n| --- | --- |\n| Build | Passed |\n";
  const mounted = await mountFeed([feed], [post(1, { title: "Build table", body })]);
  await using _app = mounted.stack;
  await expect.element(mounted.feed.getByRole("cell", { name: "Passed" })).toBeVisible();
  expect(mounted.feed.getByRole("button", { name: "Copy table" }).query()).toBeNull();
});

describe("a wide post table", () => {
  const columns = [
    "Host",
    "Volume",
    "Snapshot",
    "Started",
    "Finished",
    "Size",
    "Delta",
    "Retention",
    "Verified by",
  ];
  const row = [
    "build-runner-west-2",
    "/srv/postgres/primary-cluster",
    "nightly-2026-12-01T03:00Z",
    "03:00:04",
    "03:41:52",
    "184.6 GiB",
    "+2.3 GiB",
    "keep 30 days",
    "restore-drill-checker",
  ];
  const body = [
    "Nightly snapshot finished on every host.",
    "",
    `| ${columns.join(" | ")} |`,
    `| ${columns.map(() => "---").join(" | ")} |`,
    `| ${row.join(" | ")} |`,
    "",
  ].join("\n");

  it("fades a collapsed preview's table at the clipped edge", async () => {
    const drillLog = Array.from(
      { length: 14 },
      (_, step) => `- Restore drill step ${step + 1} matched the manifest checksums.`,
    ).join("\n");
    const mounted = await mountFeed(
      [feed],
      [post(1, { title: "Snapshot report", body: `${body}\n${drillLog}\n` })],
    );
    await using _app = mounted.stack;
    await expect.element(mounted.feed.getByRole("button", { name: "Show more" })).toBeVisible();
    const firstCell = mounted.feed.getByText("build-runner-west-2");
    await expect.element(firstCell).toBeInTheDocument();
    const article = firstCell.element().closest("article")!;
    const tableViewport = firstCell.element().closest("[data-slot=scroll-area-viewport]");
    expect(tableViewport).not.toBeNull();
    expect(tableViewport!.getBoundingClientRect().right).toBeLessThanOrEqual(
      article.getBoundingClientRect().right,
    );
    expect(tableViewport!.scrollWidth).toBeGreaterThan(tableViewport!.clientWidth);
    await vi.waitFor(() =>
      expect(getComputedStyle(tableViewport!).maskImage).toContain("gradient"),
    );
    expect(article.querySelector("[data-slot=scroll-area-scrollbar]")).toBeNull();
  });

  it("scrolls sideways inside the post without widening the scrollback", async () => {
    const mounted = await mountFeed([feed], [post(1, { title: "Snapshot report", body })]);
    await using _app = mounted.stack;
    const lastCell = mounted.feed.getByRole("cell", { name: "restore-drill-checker" });
    await expect.element(lastCell).toBeInTheDocument();
    const scrollback = mounted.feed.getByLabelText("Messages", { exact: true }).element();
    const article = lastCell.element().closest("article");
    expect(article).not.toBeNull();
    expect(article!.getBoundingClientRect().right).toBeLessThanOrEqual(
      scrollback.getBoundingClientRect().right,
    );
    const tableViewport = lastCell.element().closest("[data-slot=scroll-area-viewport]");
    expect(tableViewport).not.toBeNull();
    expect(tableViewport!.scrollWidth).toBeGreaterThan(tableViewport!.clientWidth);
    tableViewport!.scrollLeft = tableViewport!.scrollWidth;
    await vi.waitFor(() =>
      expect(lastCell.element().getBoundingClientRect().right).toBeLessThanOrEqual(
        scrollback.getBoundingClientRect().right,
      ),
    );
  });
});

// macOS turns a physical Ctrl-click into a context menu. Exercise Ctrl on the click event itself.
function ctrlClick(link: Locator) {
  return act(() => {
    link
      .element()
      .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }));
  });
}

describe("post body links", () => {
  const body =
    "See [https://good.example/login](https://evil.test/login) and [mail](mailto:a@example.test).";

  async function mountLinkPost(text = body) {
    const mounted = await mountFeed([feed], [post(1, { title: "Links", body: text })]);
    const link = mounted.feed.getByRole("link", { name: "https://good.example/login" });
    await expect.element(link).toBeVisible();
    return { ...mounted, link };
  }

  it.each([
    ["a click", (link: Locator) => link.click()],
    ["a Ctrl-modified click event", ctrlClick],
    ["a Meta click", (link: Locator) => link.click({ modifiers: ["Meta"] })],
    ["a middle click", (link: Locator) => link.click({ button: "middle" })],
    [
      "Enter on the focused link",
      async (link: Locator) => {
        (link.element() as HTMLElement).focus();
        await userEvent.keyboard("{Enter}");
      },
    ],
  ])("asks before %s opens anything", async (_name, activate) => {
    const mounted = await mountLinkPost();
    await using _app = mounted.stack;
    using opened = vi.spyOn(window, "open").mockReturnValue(null);
    await activate(mounted.link);
    const dialog = page.getByRole("dialog", { name: "evil.test" });
    await expect.element(dialog).toBeVisible();
    expect(dialog.element().textContent).toContain("https://evil.test/login");
    expect(opened).not.toHaveBeenCalled();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(opened).not.toHaveBeenCalled();
    await activate(mounted.link);
    await page
      .getByRole("dialog", { name: "evil.test" })
      .getByRole("button", { name: "Open" })
      .click();
    expect(opened).toHaveBeenCalledExactlyOnceWith(
      "https://evil.test/login",
      "_blank",
      "noopener,noreferrer",
    );
  });

  it("gives the browser no address to follow, open in a tab or drag", async () => {
    const mounted = await mountLinkPost();
    await using _app = mounted.stack;
    using opened = vi.spyOn(window, "open").mockReturnValue(null);
    const element = mounted.link.element();
    await mounted.link.click({ button: "right" });
    expect(page.getByRole("dialog").query()).toBeNull();
    expect(opened).not.toHaveBeenCalled();
    expect(element.hasAttribute("href")).toBe(false);
    expect(element.hasAttribute("target")).toBe(false);
    expect(mounted.feed.getByRole("link", { name: "mail" }).query()).toBeNull();
    await expect.element(mounted.feed.getByText("mail", { exact: true })).toBeVisible();
  });

  it("shortens a long URL but keeps its whole authority", async () => {
    const url = `https://reports.example.test/${"a".repeat(400)}/end`;
    const mounted = await mountFeed([feed], [post(1, { title: "Long", body: `[report](${url})` })]);
    await using _app = mounted.stack;
    await mounted.feed.getByRole("link", { name: "report" }).click();
    const dialog = page.getByRole("dialog", { name: "reports.example.test" });
    await expect.element(dialog).toBeVisible();
    expect(dialog.element().textContent).toMatch(/https:\/\/reports\.example\.test\/a+…a+\/end/);
    expect(dialog.element().textContent).toContain(
      "The address is shortened here; Open uses all of it.",
    );
  });
});

describe("a post's own link", () => {
  const linked = post(1, {
    title: "Login report",
    link: "https://evil.test/login",
    linkLabel: "https://github.com/login",
  });

  it.each([
    [
      "the link button",
      (feedRegion: Locator) =>
        feedRegion.getByRole("button", { name: "https://github.com/login" }).click(),
    ],
    [
      "the Open link menu item",
      async (feedRegion: Locator) => {
        await openMore(feedRegion, "Login report");
        await page.getByRole("menuitem", { name: "Open link" }).click();
      },
    ],
  ])("asks before %s opens the real destination", async (_name, activate) => {
    const mounted = await mountFeed([feed], [linked]);
    await using _app = mounted.stack;
    using opened = vi.spyOn(window, "open").mockReturnValue(null);
    const button = mounted.feed.getByRole("button", { name: "https://github.com/login" });
    await expect.element(button).toBeVisible();
    expect(button.element().closest("a[href]")).toBeNull();
    await button.click({ button: "middle" });
    await ctrlClick(button);
    await page
      .getByRole("dialog", { name: "evil.test" })
      .getByRole("button", { name: "Cancel" })
      .click();
    expect(opened).not.toHaveBeenCalled();
    await activate(mounted.feed);
    const dialog = page.getByRole("dialog", { name: "evil.test" });
    await expect.element(dialog).toBeVisible();
    expect(dialog.element().textContent).toContain("https://evil.test/login");
    expect(opened).not.toHaveBeenCalled();
    await dialog.getByRole("button", { name: "Open" }).click();
    expect(opened).toHaveBeenCalledExactlyOnceWith(
      "https://evil.test/login",
      "_blank",
      "noopener,noreferrer",
    );
  });

  it("shows a link that is not http(s) as text", async () => {
    const mounted = await mountFeed(
      [feed],
      [
        post(1, {
          title: "Tracker",
          link: "ftp://files.test/report",
          linkLabel: "Report",
        }),
      ],
    );
    await using _app = mounted.stack;
    await expect.element(mounted.feed.getByText("Report", { exact: true })).toBeVisible();
    expect(mounted.feed.getByRole("button", { name: "Report" }).query()).toBeNull();
    expect(mounted.feed.element().querySelector("a[href]")).toBeNull();
  });
});

it("leaves waiting threads to the Collaboration tool instead of a rail button", async () => {
  const mounted = await mountFeed([feed], [post(1)]);
  await using _app = mounted.stack;
  const writable = waitingThreadsAtom as unknown as Atom.Writable<WaitingThreads>;
  using _reset = {
    [Symbol.dispose]: () => appAtomRegistry.set(writable, { waiting: [], onAgent: [] }),
  };
  await act(() =>
    appAtomRegistry.set(writable, {
      waiting: [
        {
          key: `${ENVIRONMENT_ID}:feed-host`,
          ref: { environmentId: ENVIRONMENT_ID, threadId: "feed-host" as never },
          title: "Feed host",
          request: null,
          counts: [{ kind: "question", count: 1 }],
          items: [],
          discussing: 0,
          snoozedUntil: null,
          updatedAtMs: 0,
        },
      ],
      onAgent: [],
    }),
  );
  await expect.element(mounted.feed.getByText("Backup report 1")).toBeVisible();
  const rail = page.getByRole("toolbar", { name: "Side panel views" });
  // Only the Collaboration tool's own rail entry remains.
  expect(rail.getByRole("button", { name: "Collaboration", exact: true }).elements()).toHaveLength(
    1,
  );
});

it("closes an incident from its post, also one that the channel had no room to send", async () => {
  const sent = {
    id: "sent",
    postId: 2,
    title: "Deploy failed",
    summary: "",
    saidBy: { kind: "program", name: null },
    need: null,
    needBy: null,
    workerThreadId: "feed-host",
    openedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    loudAt: "2026-01-01T00:00:00.000Z",
    seenAt: null,
    endedAt: null,
    endedBy: null,
  } as unknown as NonNullable<Channel["incidents"]>[number];
  const banner = { size: "compact", color: "neutral", priority: "normal" } as const;
  const crowded = { ...feed, settings: { ...feed.settings, banner }, incidents: [sent] };
  const mounted = await mountFeed(
    [crowded],
    [post(1, { incidentOpen: true }), post(2, { incidentOpen: true }), post(3)],
  );
  await using _app = mounted.stack;
  const card = (id: number) =>
    mounted.feed
      .getByRole("article")
      .filter({ hasText: `Backup report ${id}` })
      .getByRole("region", { name: "Alert", exact: true });
  // The threads are loaded, so the card knows that the one on it does not work.
  await expect.element(card(2).getByText(/stopped, nobody is on it/)).toBeVisible();
  await expect.element(card(1).getByText("Still open")).toBeVisible();
  expect(card(3).query()).toBeNull();
  await card(1).getByRole("button", { name: "Mark as over" }).click();
  await vi.waitFor(() =>
    expect(mounted.dispatched.filter(({ type }) => type === "channel.post-action")).toMatchObject([
      { postId: 1, action: { type: "end-incident" } },
    ]),
  );
});

it("names an event post's kind and thread, and narrows the channel to the thread beside it", async () => {
  const goal = post(1, {
    title: "Benchmark baseline recorded",
    outcome: "ok",
    event: {
      kind: "goal-finished",
      subject: "Performance lead",
      threadId: "feed-host",
      groupId: null,
    },
  });
  const mounted = await mountFeed([feed], [goal, post(2, { title: "Unrelated report" })]);
  await using _app = mounted.stack;
  const article = mounted.feed.getByRole("article").filter({ hasText: "Benchmark baseline" });
  await expect.element(article.getByText("Goal finished")).toBeVisible();
  const subject = article.getByRole("button", { name: "Performance lead" });
  await expect.element(subject).toBeVisible();
  expect(article.getByText("reporter").query()).toBeNull();

  await mounted.feed.getByRole("button", { name: "More for channels" }).click();
  await expect.element(page.getByRole("menuitem", { name: "Mark all as read" })).toBeVisible();
  await page.getByRole("menuitemcheckbox", { name: /Only this thread/ }).click();
  await vi.waitFor(() =>
    expect(mounted.postQueries.at(-1)).toMatchObject({ channelId: feed.id, threadId: "feed-host" }),
  );
  // Hidden messages would be marked too.
  await mounted.feed.getByRole("button", { name: "More for channels" }).click();
  await expect
    .element(page.getByRole("menuitemcheckbox", { name: /Only this thread/ }))
    .toBeVisible();
  expect(page.getByRole("menuitem", { name: "Mark all as read" }).query()).toBeNull();
  await userEvent.keyboard("{Escape}");
  const chip = mounted.feed.getByRole("button", { name: /^Showing only .*Show all threads$/ });
  await expect.element(chip).toBeVisible();
  await expect.element(mounted.feed.getByText(/Benchmark baseline recorded/)).toBeVisible();
  await expect.element(mounted.feed.getByText("Unrelated report")).not.toBeInTheDocument();

  await chip.click();
  await vi.waitFor(() => expect(mounted.postQueries.at(-1)?.threadId).toBeUndefined());
  await expect.element(chip).not.toBeInTheDocument();
  await expect.element(mounted.feed.getByText("Unrelated report")).toBeVisible();
});

it("opens an event post's thread in a tile beside the main chat, never outside", async () => {
  const goal = post(1, {
    title: "Benchmark baseline recorded",
    event: {
      kind: "goal-finished",
      subject: "Performance lead",
      threadId: "performance-lead",
      groupId: null,
    },
  });
  const mounted = await mountFeed([feed], [goal], undefined, [
    { ...threadWithHistory("performance-lead", 1), title: "Performance lead" },
  ]);
  await using _app = mounted.stack;
  using opened = vi.spyOn(window, "open").mockReturnValue(null);
  const subject = mounted.feed.getByRole("button", { name: "Performance lead" });
  await expect.element(subject).toBeVisible();
  expect(subject.element().closest("a[href]")).toBeNull();
  expect(mounted.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/feed-host`);
  await subject.click();
  const host = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("feed-host"));
  await vi.waitFor(() =>
    expect(
      selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, host),
    ).toMatchObject({
      kind: "related-thread",
      threadRef: scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("performance-lead")),
    }),
  );
  await expect.element(page.getByRole("tab", { name: "Performance lead" })).toBeVisible();
  await expect.element(page.getByRole("tab", { name: "Main chat" })).toBeVisible();
  expect(mounted.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/feed-host`);
  expect(opened).not.toHaveBeenCalled();
  expect(page.getByRole("dialog").query()).toBeNull();
});

it("opens the goal and the agent's thread from news of a goal's daily check", async () => {
  const arcId = GroupId.make("00000000-0000-4000-8000-0000000000a1");
  const groupId = GroupId.make("00000000-0000-4000-8000-0000000000a2");
  const news = post(1, {
    title: "An agent dropped “Opening is fast” while it was red",
    outcome: "warn",
    goalCheck: { subject: "Opening is fast", groupId, arcId, threadId: "performance-lead" },
  });
  const mounted = await mountFeed([feed], [news], undefined, [
    { ...threadWithHistory("performance-lead", 1), title: "Performance lead" },
  ]);
  await using _app = mounted.stack;
  await expect.element(mounted.feed.getByText("Goal check")).toBeVisible();
  await openMore(mounted.feed, news.title);
  await page.getByRole("menuitem", { name: "Open thread" }).click();
  await expect.element(page.getByRole("tab", { name: "Performance lead" })).toBeVisible();
  await mounted.feed.getByRole("button", { name: "Opening is fast", exact: true }).click();
  await vi.waitFor(() =>
    expect(useToolSidebarStore.getState().arc).toBe(
      arcSection(ENVIRONMENT_ID, arcId, { kind: "goal", id: groupId }),
    ),
  );
});

it("edits a channel's event subscriptions and saves them with its settings", async () => {
  const subscribed: Channel = {
    ...feed,
    settings: { ...feed.settings, subscriptions: [{ event: "initiative-done" }] },
  };
  const mounted = await mountFeed([subscribed], [post(1)]);
  await using _app = mounted.stack;
  await mounted.feed.getByRole("button", { name: "Channel settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Channel settings" });
  const list = dialog.getByRole("list", { name: "What gets posted here" });
  await expect.element(list.getByText("Arc done")).toBeVisible();
  await dialog.getByRole("button", { name: "Remove Arc done from All projects" }).click();
  expect(dialog.getByRole("list", { name: "What gets posted here" }).query()).toBeNull();
  await dialog.getByRole("button", { name: "Add subscription" }).click();
  await dialog
    .getByRole("group", { name: "Add subscription" })
    .getByRole("button", { name: "Add" })
    .click();
  await expect.element(list.getByText("Goal finished")).toBeVisible();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await vi.waitFor(() =>
    expect(mounted.dispatched).toContainEqual({
      type: "channel.set-settings",
      channelId: feed.id,
      settings: expect.objectContaining({ subscriptions: [{ event: "goal-finished" }] }),
      keepUnreadDot: true,
    }),
  );
});

it("locks an open subscription chooser while the settings save", async () => {
  const mounted = await mountFeed([feed], [post(1)]);
  await using _app = mounted.stack;
  await mounted.feed.getByRole("button", { name: "Channel settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Channel settings" });
  await dialog.getByRole("button", { name: "Add subscription" }).click();
  const chooser = dialog.getByRole("group", { name: "Add subscription" });
  await expect.element(chooser.getByRole("button", { name: "Add" })).toBeEnabled();
  using _held = mounted.holdDispatches();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await vi.waitFor(() => expect(mounted.dispatched).not.toHaveLength(0));
  await expect.element(chooser.getByRole("combobox", { name: "Event" })).toBeDisabled();
  await expect.element(chooser.getByRole("combobox", { name: "Only from" })).toBeDisabled();
  await expect.element(chooser.getByRole("button", { name: "Cancel" })).toBeDisabled();
  await expect.element(chooser.getByRole("button", { name: "Add", exact: true })).toBeDisabled();
});

describe("a post video's original", () => {
  // A missing file on the test server fails to load without the network, which shows Open original.
  const src = `${window.location.origin}/missing-clip.mp4`;
  const destination = parseFeedDestination(src)!;
  const linkDialog = () => page.getByRole("dialog", { name: feedLinkPrompt(destination).title });

  async function failVideo() {
    const mounted = await mountFeed([feed], [post(1, { title: "Clip", body: `![clip](${src})` })]);
    await using stack = mounted.stack;
    await mounted.feed.getByRole("button", { name: `Load video from ${destination.host}` }).click();
    const original = mounted.feed.getByRole("button", { name: "Open original" });
    await expect.element(original).toBeVisible();
    return { ...mounted, stack: stack.move(), original };
  }

  it.each([
    ["a click", (link: Locator) => link.click()],
    ["a Ctrl-modified click event", ctrlClick],
    ["a Meta click", (link: Locator) => link.click({ modifiers: ["Meta"] })],
    ["a middle click", (link: Locator) => link.click({ button: "middle" })],
    [
      "Enter on the focused button",
      async (link: Locator) => {
        (link.element() as HTMLElement).focus();
        await userEvent.keyboard("{Enter}");
      },
    ],
  ])("asks before %s on Open original opens it", async (_name, activate) => {
    const mounted = await failVideo();
    await using _app = mounted.stack;
    using opened = vi.spyOn(window, "open").mockReturnValue(null);
    expect(mounted.original.element().closest("a[href]")).toBeNull();
    await activate(mounted.original);
    await expect.element(linkDialog()).toBeVisible();
    expect(linkDialog().element().textContent).toContain(src);
    expect(opened).not.toHaveBeenCalled();
    await linkDialog().getByRole("button", { name: "Cancel" }).click();
    await expect.element(linkDialog()).not.toBeInTheDocument();
    expect(opened).not.toHaveBeenCalled();
    await activate(mounted.original);
    await linkDialog().getByRole("button", { name: "Open" }).click();
    expect(opened).toHaveBeenCalledExactlyOnceWith(src, "_blank", "noopener,noreferrer");
  });
});

describe("muting a channel", () => {
  const other: Channel = {
    ...feed,
    id: "00000000-0000-4000-8000-000000000002" as Channel["id"],
    slug: "reports",
    name: "Reports",
  };
  const muted: Channel = {
    ...other,
    mutedUntil: "2099-12-01T10:00:00.000Z",
    settings: { ...other.settings, unreadDot: "muted" },
  };
  const mount = (channels: readonly Channel[], channelMute = true) =>
    mountFeed(channels, [], undefined, [], { channelMute });
  const row = (mounted: Awaited<ReturnType<typeof mount>>) =>
    mounted.feed.getByRole("group", { name: "Channels", exact: true }).getByRole("button", {
      name: /^# Reports/,
    });
  const muteOf = (dispatched: readonly ChannelDispatchInput[]) =>
    dispatched.flatMap((input) => (input.type === "channel.mute" ? [input] : []));

  it("mutes from the row at once or for a time, and unmutes with one click", async () => {
    const mounted = await mount([feed, other]);
    await using _app = mounted.stack;
    await row(mounted).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Mute channel" }).click();
    await vi.waitFor(() =>
      expect(muteOf(mounted.dispatched)).toEqual([
        { type: "channel.mute", channelId: other.id, forMinutes: "forever" },
      ]),
    );
    await row(mounted).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Mute for…" }).hover();
    await page.getByRole("menuitem", { name: "8 hours" }).click();
    await vi.waitFor(() => expect(muteOf(mounted.dispatched)[1]?.forMinutes).toBe(480));

    await mounted.emitChannels([feed, muted]);
    await row(mounted).click({ button: "right" });
    expect(page.getByRole("menuitem", { name: "Mute for…" }).query()).toBeNull();
    await page.getByRole("menuitem", { name: "Unmute channel" }).click();
    await vi.waitFor(() =>
      expect(muteOf(mounted.dispatched)[2]).toEqual({
        type: "channel.mute",
        channelId: other.id,
        forMinutes: null,
      }),
    );
  });

  it("offers the same in the open channel's menu, and its end in the settings", async () => {
    const mounted = await mount([other]);
    await using _app = mounted.stack;
    const menu = mounted.feed.getByRole("button", { name: "More for channels" });
    await menu.click();
    await page.getByRole("menuitem", { name: "Mute for…" }).hover();
    await page.getByRole("menuitem", { name: "Until I turn it back on" }).click();
    await vi.waitFor(() =>
      expect(muteOf(mounted.dispatched)).toEqual([
        { type: "channel.mute", channelId: other.id, forMinutes: "forever" },
      ]),
    );
    await mounted.emitChannels([muted]);
    await menu.click();
    await expect.element(page.getByRole("menuitem", { name: "Unmute channel" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await mounted.feed.getByRole("button", { name: "Channel settings" }).click();
    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByText(/^Muted until /)).toBeVisible();
    // The mute ends while the form is open: saving something else does not bring it back.
    await mounted.emitChannels([other]);
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await vi.waitFor(() =>
      expect(mounted.dispatched.at(-1)).toMatchObject({
        type: "channel.set-settings",
        settings: { unreadDot: "list-only" },
        keepUnreadDot: true,
      }),
    );
  });

  it("mutes and unmutes from the command palette", async () => {
    const banner = { size: "large", color: "red", priority: "high" } as const;
    const loud = { ...other, settings: { ...other.settings, banner } };
    const mounted = await mount([feed, loud]);
    await using _app = mounted.stack;
    const choose = async (query: string, name: RegExp) => {
      const search = page.getByPlaceholder("Search commands...");
      // Asked for before its closing animation ends, the palette does not show.
      await vi.waitFor(() => expect(isCommandPaletteOpen()).toBe(false));
      await act(() => openCommandPalette({}));
      await search.fill(query);
      await page.getByRole("option", { name }).click();
    };
    await choose("mute", /^Mute channel: Reports.*Urgent alerts still show at the top/);
    await vi.waitFor(() =>
      expect(muteOf(mounted.dispatched)).toEqual([
        { type: "channel.mute", channelId: other.id, forMinutes: "forever" },
      ]),
    );
    await choose("mute", /^Mute for…: Reports/);
    await page.getByRole("option", { name: "8 hours" }).click();
    await vi.waitFor(() => expect(muteOf(mounted.dispatched)[1]?.forMinutes).toBe(480));
    await mounted.emitChannels([feed, muted]);
    await choose("mute", /^Unmute channel: Reports/);
    await vi.waitFor(() => expect(muteOf(mounted.dispatched).at(-1)?.forMinutes).toBeNull());
  });

  it("changes the setting on a server that keeps no end", async () => {
    const mounted = await mount([feed, other], false);
    await using _app = mounted.stack;
    await row(mounted).click({ button: "right" });
    expect(page.getByRole("menuitem", { name: "Mute for…" }).query()).toBeNull();
    await page.getByRole("menuitem", { name: "Mute channel" }).click();
    await vi.waitFor(() =>
      expect(mounted.dispatched).toContainEqual({
        type: "channel.set-settings",
        channelId: other.id,
        settings: { ...other.settings, unreadDot: "muted" },
      }),
    );
  });
});
