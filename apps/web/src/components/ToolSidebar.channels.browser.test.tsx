import {
  ChannelError,
  AuthOrchestrationOperateScope,
  AuthStandardClientScopes,
  WS_METHODS,
  type Channel,
  type ChannelPost,
  type ChannelPostsInput,
  type ChannelPostsPage,
  type ChannelList,
  type ChannelPostInput,
  type ChannelDispatchInput,
} from "@weave/contracts";
import type * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { openInbox } from "./inbox/openInbox";
import { openChannels } from "./channels/channelNavigation";
import {
  ENVIRONMENT_ID,
  answerRpc,
  answerStream,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { act } from "../../test/render";
import { mountApp, alertChannel, alertPost } from "./ToolSidebar.testkit";

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

function historyPost(channelId: Channel["id"], id: number, title: string): ChannelPost {
  const { alert: _alert, ...post } = alertPost;
  return { ...post, channelId, id, title, body: "" };
}

it("creates an empty channel and shows typed creation failures and list-only defaults", async () => {
  const created: Channel = {
    ...alertChannel,
    id: "00000000-0000-4000-8000-000000000010" as Channel["id"],
    name: "New feed",
    slug: "new-feed",
    kind: "feed",
    unreadCount: 0,
    unacknowledgedCount: 0,
    settings: {
      ...alertChannel.settings,
      unreadDot: "list-only",
      mustAcknowledge: false,
      raiseBell: false,
    },
  };
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({ posts: [], nextCursor: null }),
  );
  using _dispatch = answerRpc(WS_METHODS.channelsDispatch, (input: ChannelDispatchInput) => {
    if (input.type !== "channel.create") return Effect.void;
    const reason =
      input.name === "Alerts"
        ? "channel-name-reserved"
        : input.name === "Existing"
          ? "channel-name-taken"
          : input.name === "Over capacity"
            ? "channel-limit"
            : null;
    return reason
      ? Effect.fail(new ChannelError({ reason }))
      : Effect.promise(() => list.emit([alertChannel, created]));
  });
  const { stack, screen } = await mountApp([threadWithHistory("create-channel", 1)], 1280);
  await using _app = stack;
  await list.emit([alertChannel]);
  await act(() => openChannels(`${ENVIRONMENT_ID}:${alertChannel.id}`));
  const panel = screen.getByRole("region", { name: "Feed" });
  await panel.getByRole("button", { name: "Create channel" }).click();
  const dialog = page.getByRole("dialog", { name: "New channel" });
  const name = dialog.getByRole("textbox", { name: "Name" });
  const create = dialog.getByRole("button", { name: "Create channel" });
  const submit = async () => {
    await expect.element(create).toBeEnabled();
    await act(() => (create.element() as HTMLButtonElement).click());
  };
  for (const [value, error] of [
    ["Existing", "A channel already uses that name."],
    ["Alerts", "That name is reserved for the built-in Alerts channel."],
    ["Over capacity", "This environment has reached its channel limit."],
  ]) {
    await name.fill(value!);
    await submit();
    await expect.element(dialog.getByRole("alert")).toHaveTextContent(error!);
  }
  await name.fill(created.name);
  await expect.element(dialog.getByRole("alert")).not.toBeInTheDocument();
  await submit();
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(panel.getByText("No posts in this channel yet.")).toBeVisible();
  const settings = async () => {
    await panel.getByRole("button", { name: "Channel settings" }).click();
    await page.getByRole("menuitem", { name: "Settings" }).click();
    return page.getByRole("dialog", { name: "Channel settings" });
  };
  const picker = panel.getByRole("button", { name: /^Switch channel:/ });
  await expect.element(picker.getByText(created.name, { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "New post", exact: true }).click();
  const firstPost = page.getByRole("dialog", { name: "New post" });
  await expect.element(firstPost).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(firstPost).not.toBeInTheDocument();
  const feed = await settings();
  await expect.element(feed.getByLabelText("Unread dot")).toHaveTextContent("List only");
  await expect.element(feed.getByRole("spinbutton", { name: "Posts per hour" })).toHaveValue(100);
  await userEvent.keyboard("{Escape}");
  await picker.click();
  await page.getByRole("menuitem", { name: /^Alerts/ }).click();
  const alerts = await settings();
  await expect.element(alerts.getByRole("textbox", { name: "Name" })).toBeDisabled();
  expect(alerts.getByRole("button", { name: "Delete channel" }).query()).toBeNull();
});

it("shows the channel's hourly limit without discarding a channel draft", async () => {
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({ posts: [], nextCursor: null }),
  );
  const post = vi.fn((_input: ChannelPostInput) =>
    Effect.fail(new ChannelError({ reason: "rate-limited", channel: "Alerts", postsPerHour: 20 })),
  );
  using _post = answerRpc(WS_METHODS.channelsPost, post);
  const { stack, screen } = await mountApp([threadWithHistory("publish-channel", 1)], 1280);
  await using _app = stack;
  await list.emit([alertChannel]);
  await act(() => openChannels(`${ENVIRONMENT_ID}:${alertChannel.id}`));
  await screen.getByRole("button", { name: "Channel settings" }).click();
  await page.getByRole("menuitem", { name: "New post" }).click();
  const dialog = page.getByRole("dialog", { name: "New post" });
  const title = dialog.getByRole("textbox", { name: "Title" });
  await title.fill("Backups need attention");
  await dialog.getByRole("button", { name: "Publish post" }).click();
  await expect
    .element(dialog.getByRole("alert"))
    .toHaveTextContent("Alerts takes at most 20 posts an hour. Try again later.");
  await expect.element(title).toHaveValue("Backups need attention");
  expect(post).toHaveBeenCalledWith(
    expect.objectContaining({ name: "Alerts", importance: "important" }),
  );
});

it("places the server read marker in older scrollback and refreshes that page on revision", async () => {
  const feed: Channel = {
    ...alertChannel,
    id: "00000000-0000-4000-8000-000000000011" as Channel["id"],
    name: "History",
    kind: "feed",
    readThroughPostId: 10,
    postsRevision: 1,
  };
  const fixture = (id: number, title: string): ChannelPost => ({
    ...alertPost,
    id,
    title,
    channelId: feed.id,
  });
  let older = fixture(11, "First unread report");
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  using _posts = answerRpc(WS_METHODS.channelsPosts, ({ before }: ChannelPostsInput) =>
    Effect.sync(() =>
      before
        ? { posts: [older, fixture(10, "Read report")], nextCursor: null }
        : { posts: [fixture(30, "Newest report")], nextCursor: 30 },
    ),
  );
  using _dispatch = answerRpc(WS_METHODS.channelsDispatch, () => Effect.void);
  const { stack, screen } = await mountApp([threadWithHistory("history", 1)], 1280);
  await using _app = stack;
  await list.emit([feed]);
  await screen.getByRole("button", { name: "Feed", exact: true }).click();
  await screen.getByRole("button", { name: "Load older posts" }).click();
  const line = screen.getByText("New", { exact: true });
  await expect.element(line).toBeVisible();
  expect(line.element().nextElementSibling?.textContent).toContain(older.title);
  older = fixture(11, "Revised unread report");
  await list.emit([{ ...feed, postsRevision: 2, readThroughPostId: 30 }]);
  await expect
    .element(screen.getByRole("button", { name: `Actions for ${older.title}` }))
    .toBeVisible();
  expect(line.element().nextElementSibling?.textContent).toContain(older.title);
});

it("rejects multiline and oversized guidance and shows saved guidance in the channel", async () => {
  const guidance = "Post here when the nightly build fails.";
  const channel: Channel = {
    ...alertChannel,
    id: "00000000-0000-4000-8000-000000000012" as Channel["id"],
    name: "Nightly builds",
    slug: "nightly-builds",
    kind: "feed",
    unreadCount: 0,
    unacknowledgedCount: 0,
  };
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({ posts: [], nextCursor: null }),
  );
  const save = vi.fn((input: ChannelDispatchInput) =>
    input.type === "channel.set-settings"
      ? Effect.promise(() => list.emit([{ ...channel, settings: input.settings }]))
      : Effect.void,
  );
  using _dispatch = answerRpc(WS_METHODS.channelsDispatch, save);
  const { stack, screen } = await mountApp([threadWithHistory("channel-guidance", 1)], 1280);
  await using _app = stack;
  await list.emit([channel]);
  await act(() => openChannels(`${ENVIRONMENT_ID}:${channel.id}`));
  await screen.getByRole("button", { name: "Channel settings" }).click();
  await page.getByRole("menuitem", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Channel settings" });
  const input = dialog.getByRole("textbox", { name: "Guidance for agents" });
  await expect.element(input).toBeVisible();
  const paste = (value: string) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", value);
    return input.element().dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData,
        bubbles: true,
        cancelable: true,
      }),
    );
  };
  expect(paste("First line\nSecond line")).toBe(false);
  await expect.element(dialog.getByRole("alert")).toHaveTextContent("Keep guidance on one line.");
  expect(paste("Hidden\u200Bcharacter")).toBe(false);
  await expect
    .element(dialog.getByRole("alert"))
    .toHaveTextContent("Remove control characters from the guidance.");
  expect(paste("x".repeat(281))).toBe(false);
  await expect.element(dialog.getByRole("alert")).toHaveTextContent("Use at most 280 characters.");
  await input.fill(guidance);
  await expect.element(dialog.getByText(`${guidance.length}/280`)).toBeVisible();
  await dialog.getByRole("button", { name: "Save settings" }).click();
  await expect.element(screen.getByText(guidance, { exact: true })).toBeVisible();
  expect(save).toHaveBeenCalledWith({
    type: "channel.set-settings",
    channelId: channel.id,
    settings: { ...channel.settings, guidance },
    keepUnreadDot: true,
  });
});

it("validates the Alerts posting limit and keeps acknowledgment required", async () => {
  using _list = answerRpc(WS_METHODS.channelsSubscribe, () => Stream.make([alertChannel]));
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({ posts: [], nextCursor: null }),
  );
  const save = vi.fn((_input: ChannelDispatchInput) => Effect.void);
  using _dispatch = answerRpc(WS_METHODS.channelsDispatch, save);
  const { stack, screen } = await mountApp([threadWithHistory("alerts-limit", 1)], 1280);
  await using _app = stack;
  await act(() => openInbox());
  const panel = screen.getByRole("region", { name: "Feed" });
  await panel.getByRole("button", { name: "Channel settings" }).click();
  await page.getByRole("menuitem", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Channel settings" });
  const limit = dialog.getByRole("spinbutton", { name: "Posts per hour" });
  await expect.element(limit).toHaveValue(20);
  const submit = dialog.getByRole("button", { name: "Save settings" });
  for (const value of ["0", "1.5", "601"]) {
    await limit.fill(value);
    await expect.element(limit).toBeInvalid();
    await submit.click();
    expect(save).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "channel.set-settings" }),
    );
  }
  await limit.fill("42");
  const acknowledgment = dialog.getByRole("checkbox", { name: "Must acknowledge" });
  await expect.element(acknowledgment).toBeChecked();
  await expect.element(acknowledgment).toBeDisabled();
  await submit.click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(save).toHaveBeenCalledWith({
    type: "channel.set-settings",
    channelId: alertChannel.id,
    settings: { ...alertChannel.settings, postsPerHour: 42, mustAcknowledge: true },
    keepUnreadDot: true,
  });
});

it("anchors prepended history and keeps one continuous list as the live page changes", async () => {
  const feed: Channel = {
    ...alertChannel,
    id: "00000000-0000-4000-8000-000000000013" as Channel["id"],
    name: "Long history",
    kind: "feed",
    settings: { ...alertChannel.settings, mustAcknowledge: false },
    postsRevision: 1,
    readThroughPostId: 10,
  };
  let rows = Array.from({ length: 60 }, (_, index) =>
    historyPost(feed.id, 60 - index, `History post ${60 - index}`),
  );
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  using _dispatch = answerRpc(WS_METHODS.channelsDispatch, () => Effect.void);
  const firstOlderPage = Deferred.makeUnsafe<void>();
  using _posts = answerRpc(WS_METHODS.channelsPosts, ({ before, limit = 50 }: ChannelPostsInput) =>
    (before === 11 ? Deferred.await(firstOlderPage) : Effect.void).pipe(
      Effect.map(() => {
        const eligible = rows.filter((post) => before === undefined || post.id < before);
        const posts = eligible.slice(0, limit);
        return { posts, nextCursor: eligible.length > limit ? posts.at(-1)!.id : null };
      }),
    ),
  );
  const { stack, screen } = await mountApp([threadWithHistory("scroll-history", 1)], 1280);
  await using _app = stack;
  await list.emit([feed]);
  await act(() => openInbox());
  await expect
    .element(screen.getByRole("button", { name: "Actions for History post 11", exact: true }))
    .toBeInTheDocument();
  const viewport = screen.getByLabelText("Channel scrollback").element();
  const position = () =>
    viewport.querySelector('[data-channel-post="11"]')!.getBoundingClientRect().top;
  await act(() => {
    viewport.scrollTop = 35;
  });
  const top = position();
  await act(() =>
    (
      screen.getByRole("button", { name: "Load older posts" }).element() as HTMLButtonElement
    ).click(),
  );
  // A scroll event while the page loads must not record a shifted anchor.
  await expect.element(screen.getByText("Loading older posts…")).toBeInTheDocument();
  await act(() => {
    viewport.dispatchEvent(new Event("scroll"));
  });
  Deferred.doneUnsafe(firstOlderPage, Effect.void);
  await expect
    .element(screen.getByRole("button", { name: "Actions for History post 1", exact: true }))
    .toBeInTheDocument();
  expect(Math.abs(position() - top)).toBeLessThanOrEqual(1);
  await screen.getByRole("button", { name: "Search posts" }).click();
  const search = screen.getByRole("searchbox", { name: "Search posts" });
  const anchor = position() - viewport.getBoundingClientRect().top;
  await search.fill("History post 60");
  await expect
    .element(screen.getByRole("button", { name: "Actions for History post 11", exact: true }))
    .not.toBeInTheDocument();
  await act(() => {
    viewport.scrollTop = 0;
    viewport.dispatchEvent(new Event("scroll"));
  });
  await search.clear();
  await expect
    .element(screen.getByRole("button", { name: "Actions for History post 11", exact: true }))
    .toBeInTheDocument();
  expect(Math.abs(position() - viewport.getBoundingClientRect().top - anchor)).toBeLessThanOrEqual(
    1,
  );
  const afterSearch = position();
  rows = [{ ...rows[0]!, id: 61, title: "History post 61" }, ...rows];
  await list.emit([{ ...feed, postsRevision: 2 }]);
  await expect
    .element(screen.getByRole("button", { name: "Actions for History post 61", exact: true }))
    .toBeInTheDocument();
  expect(viewport.querySelectorAll("[data-channel-post]")).toHaveLength(61);
  expect(Math.abs(position() - afterSearch)).toBeLessThanOrEqual(1);
  expect(screen.getByText("New", { exact: true }).elements()).toHaveLength(1);

  rows = [
    ...Array.from({ length: 60 }, (_, index) => ({
      ...rows[0]!,
      id: 121 - index,
      title: `History post ${121 - index}`,
    })),
    ...rows,
  ];
  await list.emit([{ ...feed, postsRevision: 3 }]);
  const back = screen.getByRole("button", { name: "New posts, back to latest" });
  await expect.element(back).toBeVisible();
  expect(viewport.contains(back.element())).toBe(false);
  expect(viewport.querySelectorAll("[data-channel-post]")).toHaveLength(61);
  expect(Math.abs(position() - afterSearch)).toBeLessThanOrEqual(1);
  await back.click();
  await expect
    .element(screen.getByRole("button", { name: "Actions for History post 121", exact: true }))
    .toBeInTheDocument();
  const ids = () =>
    [...viewport.querySelectorAll<HTMLElement>("[data-channel-post]")].map((row) =>
      Number(row.dataset.channelPost),
    );
  expect(ids()).toEqual(Array.from({ length: 50 }, (_, index) => 72 + index));
  for (const oldest of [22, 1]) {
    await act(() =>
      (
        screen.getByRole("button", { name: "Load older posts" }).element() as HTMLButtonElement
      ).click(),
    );
    await vi.waitFor(() => expect(ids()[0]).toBe(oldest));
  }
  expect(ids()).toEqual(Array.from({ length: 121 }, (_, index) => index + 1));
});

it("marks live posts read at the bottom and leaves arrivals unread while browsing history", async () => {
  const feed: Channel = {
    ...alertChannel,
    id: "00000000-0000-4000-8000-000000000014" as Channel["id"],
    name: "Live feed",
    kind: "feed",
    postsRevision: 1,
  };
  const post = (id: number) => ({ ...alertPost, channelId: feed.id, id, title: `Live post ${id}` });
  let rows = Array.from({ length: 20 }, (_, index) => post(20 - index));
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.sync(() => ({ posts: rows, nextCursor: null })),
  );
  const reads = vi.fn((_input: ChannelDispatchInput) => Effect.void);
  using _dispatch = answerRpc(WS_METHODS.channelsDispatch, reads);
  const { stack, screen } = await mountApp([threadWithHistory("live-read", 1)], 1280);
  await using _app = stack;
  await list.emit([feed]);
  await act(() => openInbox());
  const marked = (postId: number) => ({ type: "channel.mark-read", channelId: feed.id, postId });
  await vi.waitFor(() => expect(reads).toHaveBeenCalledWith(marked(20)));
  rows = [post(21), ...rows];
  await list.emit([{ ...feed, postsRevision: 2 }]);
  await vi.waitFor(() => expect(reads).toHaveBeenCalledWith(marked(21)));
  const viewport = screen.getByLabelText("Channel scrollback").element();
  await act(() => {
    viewport.scrollTop = 50;
    viewport.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
  rows = [post(22), ...rows];
  await list.emit([{ ...feed, postsRevision: 3 }]);
  await expect
    .element(screen.getByRole("button", { name: "Actions for Live post 22", exact: true }))
    .toBeInTheDocument();
  expect(reads).not.toHaveBeenCalledWith(marked(22));
  await screen.getByRole("button", { name: "Channel settings" }).click();
  await page.getByRole("menuitem", { name: "Mark all read" }).click();
  await vi.waitFor(() => expect(reads).toHaveBeenCalledWith(marked(22)));
  rows = [post(23), ...rows];
  await list.emit([{ ...feed, postsRevision: 4 }]);
  await expect
    .element(screen.getByRole("button", { name: "Actions for Live post 23", exact: true }))
    .toBeInTheDocument();
  await act(() => {
    viewport.scrollTop = viewport.scrollHeight;
    viewport.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
  await vi.waitFor(() => expect(reads).toHaveBeenCalledWith(marked(23)));
  await act(() => openChannels(`${ENVIRONMENT_ID}:${feed.id}`, null, null, 24));
  rows = [post(24), ...rows];
  await list.emit([{ ...feed, postsRevision: 5 }]);
  await vi.waitFor(() => expect(reads).toHaveBeenCalledWith(marked(24)));
});

it("queries retained history for flagged and unacknowledged posts and shows an empty result", async () => {
  using _list = answerRpc(WS_METHODS.channelsSubscribe, () => Stream.make([alertChannel]));
  using _dispatch = answerRpc(WS_METHODS.channelsDispatch, () => Effect.void);
  let resolveFiltered!: (page: ChannelPostsPage) => void;
  const filtered = new Promise<ChannelPostsPage>((resolve) => {
    resolveFiltered = resolve;
  });
  const read = vi.fn((input: ChannelPostsInput) =>
    input.unacknowledged
      ? Effect.promise(() => filtered)
      : Effect.succeed({
          posts: input.flagged
            ? [{ ...alertPost, id: 5, title: "Earlier flagged report", flagged: true }]
            : [{ ...alertPost, title: "Recent report" }],
          nextCursor: input.flagged ? 5 : null,
        }),
  );
  using _posts = answerRpc(WS_METHODS.channelsPosts, read);
  const { stack, screen } = await mountApp([threadWithHistory("server-filter", 1)], 1280);
  await using _app = stack;
  await act(() => openInbox());
  const filter = async (name: string) => {
    await screen.getByRole("button", { name: "Filter posts" }).click();
    await page.getByRole("menuitemradio", { name, exact: true }).click();
  };
  await filter("Flagged");
  await expect
    .element(screen.getByRole("button", { name: "Actions for Earlier flagged report" }))
    .toBeVisible();
  expect(read).toHaveBeenCalledWith(expect.objectContaining({ flagged: true }));
  const older = screen.getByRole("button", { name: "Load older posts" });
  await expect.element(older).toBeInTheDocument();
  await screen.getByRole("button", { name: "Search posts" }).click();
  const search = screen.getByRole("searchbox", { name: "Search posts" });
  await search.fill("flagged");
  await expect.element(older).not.toBeInTheDocument();
  await search.clear();
  await expect.element(older).toBeInTheDocument();
  await filter("Unacknowledged");
  await expect.element(screen.getByText("Loading posts…")).toBeVisible();
  expect(older.query()).toBeNull();
  resolveFiltered({ posts: [], nextCursor: null });
  await expect.element(screen.getByText("No posts match this view.")).toBeVisible();
  expect(read).toHaveBeenCalledWith(expect.objectContaining({ unacknowledged: true }));
});

it("lets a read-only connection browse channels without dispatching mutations", async () => {
  const readOnly = { ...alertChannel, id: "00000000-0000-4000-8000-000000000017" as Channel["id"] };
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({ posts: [{ ...alertPost, channelId: readOnly.id }], nextCursor: null }),
  );
  const dispatch = vi.fn(() => Effect.void);
  using _dispatch = answerRpc(WS_METHODS.channelsDispatch, dispatch);
  const { stack, screen } = await mountApp(
    [threadWithHistory("read-only-channel", 1)],
    1280,
    undefined,
    undefined,
    AuthStandardClientScopes.filter((scope) => scope !== AuthOrchestrationOperateScope),
  );
  await using _app = stack;
  await list.emit([readOnly]);
  await act(() => openInbox());
  const feed = screen.getByRole("region", { name: "Feed" });
  await feed.getByRole("button", { name: "Actions for Backup failed" }).click();
  await expect.element(page.getByRole("menuitem", { name: "Copy", exact: true })).toBeVisible();
  expect(page.getByRole("menuitem", { name: "Acknowledge", exact: true }).query()).toBeNull();
  await userEvent.keyboard("{Escape}");
  expect(feed.getByRole("button", { name: "Channel settings" }).query()).toBeNull();
  expect(feed.getByRole("button", { name: "Create channel" }).query()).toBeNull();
  await feed.getByRole("button", { name: "Display" }).click();
  await expect.element(page.getByRole("menuitemcheckbox", { name: "Show UTC" })).toBeVisible();
  expect(dispatch).not.toHaveBeenCalled();
});

it("reports rename errors and returns to Alerts after deleting the selected feed", async () => {
  let feed: Channel = {
    ...alertChannel,
    id: "00000000-0000-4000-8000-000000000016" as Channel["id"],
    name: "Old feed",
    slug: "old-feed",
    kind: "feed",
    unreadCount: 0,
    unacknowledgedCount: 0,
  };
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({ posts: [], nextCursor: null }),
  );
  using _dispatch = answerRpc(WS_METHODS.channelsDispatch, (input: ChannelDispatchInput) => {
    if (input.type === "channel.delete") return Effect.promise(() => list.emit([alertChannel]));
    if (input.type !== "channel.rename") return Effect.void;
    if (input.name === "Existing")
      return Effect.fail(new ChannelError({ reason: "channel-name-taken" }));
    feed = { ...feed, name: input.name };
    return Effect.promise(() => list.emit([alertChannel, feed]));
  });
  const { stack, screen } = await mountApp([threadWithHistory("rename-feed", 1)], 1280);
  await using _app = stack;
  await list.emit([alertChannel, feed]);
  await act(() => openChannels(`${ENVIRONMENT_ID}:${feed.id}`));
  const settings = async () => {
    await screen.getByRole("button", { name: "Channel settings" }).click();
    await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
    return page.getByRole("dialog", { name: "Channel settings" });
  };
  const dialog = await settings();
  const name = dialog.getByRole("textbox", { name: "Name" });
  await name.fill("Existing");
  await dialog.getByRole("button", { name: "Save settings" }).click();
  await expect.element(page.getByText("A channel already uses that name.")).toBeVisible();
  await name.fill("Renamed feed");
  await dialog.getByRole("button", { name: "Save settings" }).click();
  await expect
    .element(screen.getByRole("button", { name: /^Switch channel:/ }).getByText("Renamed feed"))
    .toBeVisible();
  await (await settings()).getByRole("button", { name: "Delete channel" }).click();
  await page
    .getByRole("dialog", { name: "Delete channel?" })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect.element(screen.getByText("No alerts in this view.")).toBeVisible();
});

it("keeps the expanded channel rail usable in a short window", async () => {
  const feeds: Channel[] = Array.from({ length: 20 }, (_, index) => ({
    ...alertChannel,
    id: `00000000-0000-4000-8000-${String(index + 100).padStart(12, "0")}` as Channel["id"],
    kind: "feed",
    name: `Rail feed ${index + 1}`,
    slug: `rail-feed-${index + 1}`,
    unreadCount: 0,
    unacknowledgedCount: 0,
    unacknowledgedAlerts: { important: 0, urgent: 0 },
  }));
  using _list = answerRpc(WS_METHODS.channelsSubscribe, () =>
    Stream.make([alertChannel, ...feeds]),
  );
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({ posts: [], nextCursor: null }),
  );
  const { stack, screen } = await mountApp([threadWithHistory("short-channel-rail", 1)], 1280);
  await using _app = stack;
  await page.viewport(1280, 460);
  const toolbar = screen.getByRole("toolbar", { name: "Side panel views" });
  await toolbar.getByRole("button", { name: "Show view names" }).click();
  const feed = toolbar.getByRole("button", { name: "Feed", exact: true });
  const show = toolbar.getByRole("button", { name: "Show channels" });
  await expect.element(show).toHaveAttribute("aria-expanded", "false");
  const button = show.element().getBoundingClientRect();
  const row = feed.element().getBoundingClientRect();
  expect(button.top).toBeCloseTo(row.top);
  expect(button.left).toBeGreaterThanOrEqual(row.right);
  expect(toolbar.element().getBoundingClientRect().right - button.right).toBeLessThan(10);
  await show.click();
  const hide = toolbar.getByRole("button", { name: "Hide channels" });
  await expect.element(hide).toHaveAttribute("aria-expanded", "true");
  await expect.element(toolbar.getByText("Rail feed 1", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("complementary", { name: "Side panel" }))
    .not.toBeInTheDocument();
  await hide.click();
  await expect.element(toolbar.getByText("Rail feed 1", { exact: true })).not.toBeInTheDocument();
  await show.click();
  const breakout = toolbar.element().querySelector("[data-channel-breakout]");
  const controls = toolbar.getByRole("button", { name: "Hide view names" });
  expect(breakout?.getBoundingClientRect().bottom).toBeLessThanOrEqual(
    controls.element().getBoundingClientRect().top,
  );
  await toolbar.getByRole("button", { name: "Rail feed 20", exact: true }).click();
  await expect
    .element(screen.getByRole("button", { name: /^Switch channel:/ }).getByText("Rail feed 20"))
    .toBeVisible();
});

it("retries an older channel page, keeps 250 posts contiguous, and marks read after pruning", async () => {
  const feed: Channel = {
    ...alertChannel,
    id: "00000000-0000-4000-8000-000000000019" as Channel["id"],
    name: "Release history",
    kind: "feed",
    settings: { ...alertChannel.settings, mustAcknowledge: false },
    postsRevision: 1,
  };
  const post = (id: number) => historyPost(feed.id, id, `Release post ${id}`);
  let rows = Array.from({ length: 250 }, (_, index) => post(250 - index));
  let shouldFail = true;
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  const read = vi.fn(({ before, limit = 50 }: ChannelPostsInput) => {
    if (before !== undefined && shouldFail) {
      return Effect.fail(new ChannelError({ reason: "storage" }));
    }
    return Effect.sync(() => {
      const eligible = rows.filter((item) => before === undefined || item.id < before);
      const posts = eligible.slice(0, limit);
      return { posts, nextCursor: eligible.length > limit ? posts.at(-1)!.id : null };
    });
  });
  using _posts = answerRpc(WS_METHODS.channelsPosts, read);
  const reads = vi.fn((_input: ChannelDispatchInput) => Effect.void);
  using _dispatch = answerRpc(WS_METHODS.channelsDispatch, reads);
  const { stack, screen } = await mountApp([threadWithHistory("release-history", 1)], 1280);
  await using _app = stack;
  await list.emit([feed]);
  await act(() => openInbox());
  const marked = (postId: number) => ({ type: "channel.mark-read", channelId: feed.id, postId });
  await vi.waitFor(() => expect(reads).toHaveBeenCalledWith(marked(250)));
  const press = async (name: string) => {
    const button = screen.getByRole("button", { name, exact: true });
    await vi.waitFor(() => expect(button.query(), name).not.toBeNull());
    await act(() => (button.element() as HTMLButtonElement).click());
  };
  const viewport = screen.getByLabelText("Channel scrollback").element();
  const ids = () =>
    [...viewport.querySelectorAll<HTMLElement>("[data-channel-post]")].map((row) =>
      Number(row.dataset.channelPost),
    );
  await press("Load older posts");
  await expect
    .element(screen.getByRole("button", { name: "Retry loading older posts" }))
    .toBeInTheDocument();
  shouldFail = false;
  await press("Retry loading older posts");
  await vi.waitFor(() => expect(ids()[0]).toBe(151));
  for (const oldest of [101, 51, 1]) {
    await press("Load older posts");
    await vi.waitFor(() => expect(ids()[0]).toBe(oldest));
  }
  await act(() => {
    viewport.scrollTop = viewport.scrollHeight;
    viewport.dispatchEvent(new Event("scroll"));
  });
  expect(ids()).toEqual(Array.from({ length: 250 }, (_, index) => index + 1));
  read.mockClear();
  rows = [post(251), ...rows];
  await list.emit([{ ...feed, postsRevision: 2 }]);
  await vi.waitFor(() => expect(reads).toHaveBeenCalledWith(marked(251)));
  expect(read).not.toHaveBeenCalledWith(expect.objectContaining({ before: 51 }));
  await act(() => {
    viewport.scrollTop = 0;
    viewport.dispatchEvent(new Event("scroll"));
  });
  await vi.waitFor(() =>
    expect(read).toHaveBeenCalledWith(expect.objectContaining({ before: 51 })),
  );
  await act(() => {
    viewport.scrollTop = viewport.scrollHeight;
    viewport.dispatchEvent(new Event("scroll"));
  });
  rows = [post(252), ...rows.slice(0, 29)];
  await list.emit([{ ...feed, postsRevision: 3 }]);
  await vi.waitFor(() => expect(ids()).toHaveLength(30));
  await vi.waitFor(() => expect(reads).toHaveBeenCalledWith(marked(252)));
  rows = [...Array.from({ length: 60 }, (_, index) => post(312 - index)), ...rows];
  await list.emit([{ ...feed, postsRevision: 4 }]);
  await vi.waitFor(() => expect(reads).toHaveBeenCalledWith(marked(312)));
  expect(ids()).toEqual(Array.from({ length: 50 }, (_, index) => 263 + index));
  expect(screen.getByRole("button", { name: "New posts, back to latest" }).query()).toBeNull();
});
