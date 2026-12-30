import { useSideToolPreferences } from "./SideToolFrame";
import {
  AuthOrchestrationReadScope,
  AuthStandardClientScopes,
  MAX_CHANNEL_BODY_BYTES,
  ThreadId,
  WS_METHODS,
  type Channel,
  type ChannelPost,
  type ChannelPostsInput,
  type ChannelList,
  type ChannelPostInput,
  type ChannelDispatchInput,
} from "@weave/contracts";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { openCommandPalette } from "~/commandPaletteBus";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { RemoteMediaGate } from "./chat/RemoteMediaGate";
import { environmentSession } from "~/state/session";
import { serverEnvironment } from "~/state/server";
import { openInbox } from "./inbox/openInbox";
import { openChannels } from "./channels/channelNavigation";
import { openWaitingView } from "./waiting/threadList/WaitingOnYouRow";
import { useToolSidebarStore } from "~/toolSidebarStore";
import {
  ENVIRONMENT_ID,
  answerRpc,
  answerStream,
  setFakeAutoLoadRemoteMedia,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { selectActiveRightPanelSurface, useRightPanelStore } from "~/rightPanelStore";
import { mountApp, channelTimestamp, alertChannel, alertPost } from "./ToolSidebar.testkit";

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

async function mountActionableFeedAlert() {
  await using scope = new AsyncDisposableStack();
  const commands: ChannelDispatchInput[] = [];
  let post: ChannelPost | null = {
    ...alertPost,
    link: "https://example.com/report",
    alert: { ...alertPost.alert!, threadId: "channel-source" },
    body: "A post with **Markdown**.",
  };
  const list = scope.use(answerStream<ChannelList>(WS_METHODS.channelsSubscribe));
  let revision = 0;
  scope.use(
    answerRpc(WS_METHODS.channelsPosts, () =>
      Effect.sync(() => ({ posts: post ? [post] : [], nextCursor: null })),
    ),
  );
  scope.use(
    answerRpc(WS_METHODS.channelsDispatch, (input: ChannelDispatchInput) =>
      Effect.sync(() => {
        commands.push(input);
        if (input.type !== "channel.post-action" || !post) return;
        switch (input.action.type) {
          case "acknowledge":
            post = { ...post, acknowledgedAt: channelTimestamp, acknowledgedBy: post.author };
            break;
          case "unacknowledge":
            post = { ...post, acknowledgedAt: null, acknowledgedBy: null };
            break;
          case "flag":
          case "unflag":
            post = { ...post, flagged: input.action.type === "flag" };
            break;
          case "snooze":
          case "unsnooze":
            if (post.alert) {
              post = {
                ...post,
                alert: {
                  ...post.alert,
                  snoozedUntil: input.action.type === "snooze" ? input.action.until : null,
                },
              };
            }
            break;
          case "dismiss":
          case "restore":
            if (post.alert) {
              post = {
                ...post,
                alert: {
                  ...post.alert,
                  dismissedAt: input.action.type === "dismiss" ? channelTimestamp : null,
                },
              };
            }
            break;
          case "delete":
            post = null;
            break;
        }
      }).pipe(
        Effect.andThen(() =>
          input.type === "channel.post-action"
            ? Effect.promise(() => list.emit([{ ...alertChannel, postsRevision: ++revision }]))
            : Effect.void,
        ),
      ),
    ),
  );
  const { stack, screen, router } = await mountApp(
    [threadWithHistory("channel", 1), threadWithHistory("channel-source", 1)],
    1280,
  );
  scope.use(stack);
  await list.emit([{ ...alertChannel, postsRevision: revision }]);
  await act(() => openChannels(`${ENVIRONMENT_ID}:${alertChannel.id}`));
  const feed = screen.getByRole("region", { name: "Feed" });
  const action = async (name: string | RegExp) => {
    await feed.getByRole("button", { name: "Actions for Backup failed" }).click();
    await page.getByRole("menuitem", { name, exact: true }).click();
  };
  return { commands, screen, router, feed, action, resources: scope.move() };
}

it("marks the opened feed read while its alert still needs acknowledgment", async () => {
  const { commands, screen, feed, action, resources } = await mountActionableFeedAlert();
  await using _app = resources;
  const bell = screen.getByRole("button", { name: "Feed", exact: true });
  await expect
    .element(bell.getByText("1 post needs acknowledgment", { exact: true }))
    .toBeInTheDocument();
  const picker = feed.getByRole("button", { name: /^Switch channel:/ });
  await expect
    .element(picker)
    .toHaveAccessibleName(/^Switch channel: Alerts.*1 unacknowledged alert$/);
  await picker.click();
  await expect
    .element(page.getByRole("menuitem", { name: /Alerts.*1 unacknowledged alert$/ }))
    .toBeVisible();
  await userEvent.keyboard("{Escape}");
  await act(() => useToolSidebarStore.getState().dispatch({ type: "resize", width: 560 }));
  await expect
    .element(
      feed
        .getByRole("navigation", { name: "Channel list" })
        .getByRole("button", { name: /Alerts.*1 unacknowledged alert$/ }),
    )
    .toBeVisible();
  await expect.element(feed.getByText("New", { exact: true })).toBeVisible();
  await expect.element(feed.getByText("Markdown", { exact: true })).toBeVisible();
  expect(feed.getByRole("button", { name: "Show full" }).query()).toBeNull();
  await vi.waitFor(() =>
    expect(commands).toContainEqual({
      type: "channel.mark-read",
      channelId: alertChannel.id,
      postId: alertPost.id,
    }),
  );
  await expect.element(screen.getByText("Needs acknowledgment")).toBeVisible();
  await feed.getByRole("button", { name: "Acknowledge", exact: true }).click();
  await expect.element(screen.getByText("Needs acknowledgment")).not.toBeInTheDocument();
  await action("Mark unread");
  await expect.element(screen.getByText("Needs acknowledgment")).toBeVisible();
  await action("Flag");
  await expect.element(screen.getByText("Flagged", { exact: true })).toBeVisible();
  await action("Unflag");
  await expect.element(screen.getByText("Flagged", { exact: true })).not.toBeInTheDocument();
});

it("copies a Feed report and opens its link and source thread", async () => {
  const { router, action, resources } = await mountActionableFeedAlert();
  await using _app = resources;
  using clipboard = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  using open = vi.spyOn(window, "open").mockReturnValue(null);
  await action("Copy");
  await vi.waitFor(() => expect(clipboard.mock.calls[0]?.[0]).toMatch(/^Backup failed/));
  await action("Open link");
  const confirmation = page.getByRole("dialog", { name: "example.com" });
  await expect.element(confirmation).toBeVisible();
  expect(open).not.toHaveBeenCalled();
  await confirmation.getByRole("button", { name: "Open" }).click();
  expect(open).toHaveBeenCalledWith("https://example.com/report", "_blank", "noopener,noreferrer");
  await action("Open thread");
  const host = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("channel"));
  expect(
    selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, host),
  ).toMatchObject({
    kind: "related-thread",
    threadRef: scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("channel-source")),
  });
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/channel`);
});

it("snoozes, dismisses, restores, and deletes a Feed alert", async () => {
  const { screen, feed, action, resources } = await mountActionableFeedAlert();
  await using _app = resources;
  const filter = async (name: string) => {
    await feed.getByRole("button", { name: "Filter posts" }).click();
    await page.getByRole("menuitemradio", { name, exact: true }).click();
  };
  await feed.getByRole("button", { name: "Snooze", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Snooze .*hour/ }).click();
  await expect
    .element(screen.getByRole("button", { name: "Actions for Backup failed" }))
    .not.toBeInTheDocument();
  await filter("Snoozed");
  await action("Unsnooze");
  await filter("All posts");
  await action("Dismiss");
  await expect
    .element(screen.getByRole("button", { name: "Actions for Backup failed" }))
    .not.toBeInTheDocument();
  await filter("Dismissed");
  await action("Restore");
  await filter("All posts");
  await action("Delete");
  const confirmation = page.getByRole("dialog", { name: "Delete post?" });
  await expect.element(confirmation).toBeVisible();
  await confirmation.getByRole("button", { name: "Delete" }).click();
  await expect.element(screen.getByText("No alerts in this view.")).toBeVisible();
});

it("opens no channel streams without orchestration read scope", async () => {
  const subscribe = vi.fn(() => Stream.make([alertChannel]));
  using _list = answerRpc(WS_METHODS.channelsSubscribe, subscribe);
  const { stack, screen } = await mountApp(
    [threadWithHistory("limited", 1)],
    1280,
    `/${ENVIRONMENT_ID}/limited`,
    undefined,
    AuthStandardClientScopes.filter((scope) => scope !== AuthOrchestrationReadScope),
  );
  await using _app = stack;
  const session = environmentSession.sessionStateAtom(ENVIRONMENT_ID);
  await vi.waitFor(() => expect(appAtomRegistry.get(session)._tag).toBe("Success"));
  await screen.getByRole("button", { name: "Feed", exact: true }).click();
  await expect.element(screen.getByText("No channels available.")).toBeVisible();
  expect(subscribe).not.toHaveBeenCalled();
});

it("shows feed attention marks and saves channel settings to the owning environment", async () => {
  const feed: Channel = {
    id: "00000000-0000-4000-8000-000000000002" as Channel["id"],
    slug: "backups",
    name: "Backups",
    kind: "feed",
    settings: { ...alertChannel.settings, raiseBell: false },
    unreadCount: 1,
    unreadHasIssues: true,
    unacknowledgedCount: 3,
    latestPostAt: null,
  };
  const quiet: Channel = {
    ...feed,
    id: "00000000-0000-4000-8000-000000000003" as Channel["id"],
    name: "Quiet",
    slug: "quiet",
    settings: { ...feed.settings, mustAcknowledge: false, unreadDot: "muted" },
  };
  const save = vi.fn((_input: ChannelDispatchInput) => Effect.void);
  using _list = answerRpc(WS_METHODS.channelsSubscribe, () => Stream.make([feed, quiet]));
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({ posts: [], nextCursor: null }),
  );
  using _dispatch = answerRpc(WS_METHODS.channelsDispatch, save);
  const { stack, screen } = await mountApp([threadWithHistory("feeds", 1)], 1280);
  await using _app = stack;
  const bell = screen.getByRole("button", { name: "Feed", exact: true });
  await expect.element(bell.getByText("Unread channel posts", { exact: true })).toBeInTheDocument();
  await bell.click();
  await act(() => useToolSidebarStore.getState().dispatch({ type: "resize", width: 560 }));
  const channelList = screen.getByRole("navigation", { name: "Channel list" });
  await expect.element(channelList.getByText("3 unacknowledged posts")).toBeInTheDocument();
  await expect
    .element(channelList.getByText("Unread posts", { exact: true }))
    .not.toBeInTheDocument();
  await screen
    .getByRole("region", { name: "Feed" })
    .getByRole("button", { name: "Channel settings", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Channel settings" });
  await dialog.getByRole("checkbox", { name: "Must acknowledge" }).click();
  await dialog.getByRole("checkbox", { name: "Raise the bell" }).click();
  await dialog.getByLabelText("Unread dot").click();
  await page.getByRole("option", { name: "List only" }).click();
  await dialog.getByLabelText("Notify", { exact: true }).click();
  await page.getByRole("option", { name: "Failures and warnings" }).click();
  await dialog.getByLabelText("Keep history (days)").fill("30");
  await dialog.getByRole("button", { name: "Save settings" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(save).toHaveBeenCalledWith({
    type: "channel.set-settings",
    channelId: feed.id,
    settings: {
      mustAcknowledge: false,
      historyDays: 30,
      notify: "failures-and-warnings",
      raiseBell: true,
      unreadDot: "list-only",
    },
    keepUnreadDot: false,
  });
});

it("renders channel post file references without workspace chips or media loads", async () => {
  const metadata = vi.fn(() => Effect.never);
  const assets = vi.fn((_input: { resource: { _tag: string } }) => Effect.never);
  using _metadata = answerRpc(WS_METHODS.filesystemGetMetadata, metadata);
  using _assets = answerRpc(WS_METHODS.assetsCreateUrl, assets);
  using _list = answerRpc(WS_METHODS.channelsSubscribe, () => Stream.make([alertChannel]));
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({
      posts: [
        {
          ...alertPost,
          body: "[Absolute file](/workspace/render/report.txt) [Relative file](./report.txt) `/workspace/render/report.txt`\n\n![Local image](/workspace/render/chart.png)",
        },
      ],
      nextCursor: null,
    }),
  );
  const { stack, screen } = await mountApp([threadWithHistory("post-files", 1)], 1280);
  await using _app = stack;
  await screen.getByRole("button", { name: "Feed", exact: true }).click();
  const feed = screen.getByRole("region", { name: "Feed" });
  await expect.element(feed.getByText("Relative file", { exact: true })).toBeVisible();
  await expect.element(feed.getByText("Absolute file", { exact: true })).toBeVisible();
  await expect.element(feed.getByText("Image unavailable · Local image")).toBeVisible();
  expect(feed.element().querySelectorAll("a, img")).toHaveLength(0);
  expect(feed.element().querySelector("code")?.textContent).toBe("/workspace/render/report.txt");
  expect(metadata).not.toHaveBeenCalled();
  expect(assets.mock.calls.filter(([input]) => input.resource._tag === "media-file")).toHaveLength(
    0,
  );
});

it("renders channel post labels literally and opens only safe web links", async () => {
  const title = "**Post** <b>title</b>";
  const linkLabel = "**Report** <b>link</b>";
  const channelName = "**Feed** <b>name</b>";
  const channelId = "00000000-0000-4000-8000-000000000004" as Channel["id"];
  using _list = answerRpc(WS_METHODS.channelsSubscribe, () =>
    Stream.make([{ ...alertChannel, id: channelId, name: channelName }]),
  );
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({
      posts: [
        {
          ...alertPost,
          channelId,
          id: 43,
          title: "Unsafe target",
          link: "file:///workspace/render/report.txt",
          linkLabel: "Local target",
        },
        { ...alertPost, channelId, title, link: "https://example.com/report", linkLabel },
      ],
      nextCursor: null,
    }),
  );
  const { stack, screen } = await mountApp([threadWithHistory("post-labels", 1)], 1280);
  await using _app = stack;
  await screen.getByRole("button", { name: "Feed", exact: true }).click();
  const feed = screen.getByRole("region", { name: "Feed" });
  await expect
    .element(feed.getByRole("button", { name: "Actions for Unsafe target" }))
    .toBeVisible();
  const node = feed.element();
  expect(node.textContent).toContain(channelName);
  expect(node.textContent).toContain(title);
  expect(node.querySelectorAll("article a")).toHaveLength(0);
  expect(node.textContent).toContain("Local target");
  expect(feed.getByRole("button", { name: "Local target" }).query()).toBeNull();
  using opened = vi.spyOn(window, "open").mockReturnValue(null);
  await feed.getByRole("button", { name: linkLabel, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "example.com" });
  await expect.element(dialog).toBeVisible();
  expect(dialog.element().textContent).toContain("https://example.com/report");
  expect(opened).not.toHaveBeenCalled();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await feed.getByRole("button", { name: "Actions for Unsafe target" }).click();
  await expect.element(page.getByRole("menuitem", { name: "Copy", exact: true })).toBeVisible();
  expect(page.getByRole("menuitem", { name: "Open link" }).query()).toBeNull();
});

it("requires channel post image consent even after the same URL was approved in chat", async () => {
  const uri = "https://example.com/channel-chart.png";
  await using chat = await render(
    <RemoteMediaGate uri={uri} alt="Chat chart" kind="image">
      <span>Chat media loaded</span>
    </RemoteMediaGate>,
  );
  await chat.getByRole("button", { name: "Load image from example.com" }).click();
  await expect.element(chat.getByText("Chat media loaded")).toBeVisible();
  await chat.unmount();

  const channelId = "00000000-0000-4000-8000-000000000005" as Channel["id"];
  using _list = answerRpc(WS_METHODS.channelsSubscribe, () =>
    Stream.make([{ ...alertChannel, id: channelId }]),
  );
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({
      posts: [{ ...alertPost, channelId, body: `![Report chart](${uri})` }],
      nextCursor: null,
    }),
  );
  const { stack, screen } = await mountApp([threadWithHistory("post-media", 1)], 1280);
  await using _app = stack;
  await act(() => setFakeAutoLoadRemoteMedia(true));
  await vi.waitFor(() =>
    expect(
      appAtomRegistry.get(serverEnvironment.configValueAtom(ENVIRONMENT_ID))?.settings
        .autoLoadRemoteMedia,
    ).toBe(true),
  );
  await act(() => openInbox());
  const feed = screen.getByRole("region", { name: "Feed" });
  const load = feed.getByRole("button", { name: "Load image from example.com" });
  await expect.element(load).toBeVisible();
  expect(feed.element().querySelector("img")).toBeNull();
});

it.each([
  { thread: "an ordinary", looksOnly: undefined, held: false },
  { thread: "a looks-only", looksOnly: { readablePaths: [] }, held: true },
])("holds remote media in the answer of $thread thread: $held", async (testCase) => {
  const name = `media-${testCase.held ? "held" : "open"}`;
  const ordinary = threadWithHistory(name, 1);
  const thread = {
    ...ordinary,
    ...(testCase.looksOnly === undefined ? {} : { looksOnly: testCase.looksOnly }),
    items: ordinary.items.map((item) =>
      item.type === "assistant_message"
        ? { ...item, text: `![Chart](https://example.com/${name}.png)` }
        : item,
    ),
  };
  const { stack, screen } = await mountApp([thread], 1280);
  await using _app = stack;
  await act(() => setFakeAutoLoadRemoteMedia(true));
  const load = screen.getByRole("button", { name: "Load image from example.com" });
  if (testCase.held) {
    await vi.waitFor(() =>
      expect(
        appAtomRegistry.get(serverEnvironment.configValueAtom(ENVIRONMENT_ID))?.settings
          .autoLoadRemoteMedia,
      ).toBe(true),
    );
    await expect.element(load).toBeVisible();
    expect(screen.container.querySelector(`[src*="${name}"]`)).toBeNull();
  } else {
    await expect.element(load).not.toBeInTheDocument();
  }
});

it("opens the exact Alerts post by desktop notification ID", async () => {
  const id = "notification:exact";
  const read = vi.fn((input: ChannelPostsInput) =>
    Effect.succeed({
      posts: input.notificationId === id ? [{ ...alertPost, title: "The exact notification" }] : [],
      nextCursor: null,
    }),
  );
  using _list = answerRpc(WS_METHODS.channelsSubscribe, () => Stream.make([alertChannel]));
  using _posts = answerRpc(WS_METHODS.channelsPosts, read);
  const { stack, screen } = await mountApp([threadWithHistory("notification-target", 1)], 1280);
  await using _app = stack;
  await act(() => openInbox({ environmentId: ENVIRONMENT_ID, id }));
  await expect
    .element(screen.getByRole("button", { name: "Actions for The exact notification" }))
    .toBeVisible();
  expect(read).toHaveBeenCalledWith({ channelId: alertChannel.id, notificationId: id, limit: 1 });
});

it("opens the Collaboration tool from the waiting command, keeping its stored view id", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("waiting-title", 1)], 1280);
  await using _app = stack;
  await act(() => openWaitingView());
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expect
    .element(panel.getByRole("heading", { name: "Collaboration", exact: true }))
    .toBeVisible();
  expect(useToolSidebarStore.getState().view).toBe("questions");
  await screen.getByRole("button", { name: "Feed", exact: true }).click();
  await expect.element(panel.getByRole("heading", { name: "Feed", exact: true })).toBeVisible();
});

it("keeps raw HTML literal and allows only safe web links in channel Markdown bodies", async () => {
  const channelId = "00000000-0000-4000-8000-000000000015" as Channel["id"];
  const raw =
    '<script>report</script><img src="https://example.com/raw.png"><a href="https://example.com/">Raw link</a>';
  const body = [
    raw,
    "",
    "[Web](https://example.com/report) [HTTP](http://example.com/report)",
    "[Script](javascript:alert%281%29) [File](file:///workspace/report.txt)",
    "[Mail](mailto:report@example.com) [Editor](vscode://file/workspace/report.txt)",
  ].join("\n");
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({ posts: [{ ...alertPost, channelId, body }], nextCursor: null }),
  );
  const { stack, screen } = await mountApp([threadWithHistory("post-body-policy", 1)], 1280);
  await using _app = stack;
  await list.emit([{ ...alertChannel, id: channelId }]);
  await act(() => openInbox());
  const article = screen.getByRole("region", { name: "Feed" }).getByRole("article");
  await expect.element(article).toBeVisible();
  const node = article.element();
  expect(node.textContent).toContain(raw);
  expect(node.querySelectorAll("script,img")).toHaveLength(0);
  const links = [...node.querySelectorAll("a")];
  expect(links.map((link) => link.textContent)).toEqual(["Web", "HTTP"]);
  for (const link of links) {
    expect(link.hasAttribute("href")).toBe(false);
    expect(link.hasAttribute("target")).toBe(false);
  }
  for (const label of ["Script", "File", "Mail", "Editor"])
    expect(node.textContent).toContain(label);
  using opened = vi.spyOn(window, "open").mockReturnValue(null);
  for (const [label, url] of [
    ["Web", "https://example.com/report"],
    ["HTTP", "http://example.com/report"],
  ] as const) {
    await article.getByRole("link", { name: label, exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "example.com" });
    await expect.element(dialog).toBeVisible();
    expect(dialog.element().textContent).toContain(url);
    expect(opened).not.toHaveBeenCalled();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
  }
});

it("marks important Alerts red and returns to a quiet Feed badge when they clear", async () => {
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  const { stack, screen } = await mountApp([threadWithHistory("feed-colors", 1)], 1280);
  await using _app = stack;
  const feed: Channel = {
    ...alertChannel,
    id: "00000000-0000-4000-8000-000000000002" as Channel["id"],
    kind: "feed",
    name: "Updates",
    slug: "updates",
    unacknowledgedAlerts: { urgent: 0, important: 0 },
  };
  const bell = screen.getByRole("button", { name: "Feed", exact: true });
  const mark = () => bell.element().querySelector("[data-view-mark]");
  await list.emit([{ ...alertChannel, unacknowledgedAlerts: { urgent: 0, important: 1 } }, feed]);
  await vi.waitFor(() => expect(mark()?.className).toContain("bg-destructive"));
  await list.emit([feed]);
  await vi.waitFor(() => expect(mark()?.className).toContain("bg-muted-foreground"));
});

it("counts a suppressed unacknowledged post in its channel row without raising the bell", async () => {
  const feed: Channel = {
    id: "00000000-0000-4000-8000-000000000018" as Channel["id"],
    name: "Build reports",
    slug: "build-reports",
    kind: "feed",
    settings: { ...alertChannel.settings, raiseBell: true },
    unreadCount: 0,
    unreadHasIssues: false,
    unacknowledgedCount: 1,
    unacknowledgedAttentionCount: 0,
    latestPostAt: channelTimestamp,
  };
  const post: ChannelPost = {
    id: 1,
    channelId: feed.id,
    title: "Nightly build failed",
    body: "",
    outcome: "fail",
    author: { kind: "system", id: "build" },
    createdAt: channelTimestamp,
    flagged: false,
    acknowledgedAt: null,
    acknowledgedBy: null,
    notificationSuppressed: true,
  };
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({ posts: [post], nextCursor: null }),
  );
  using _dispatch = answerRpc(WS_METHODS.channelsDispatch, () => Effect.void);
  const { stack, screen } = await mountApp([threadWithHistory("suppressed-report", 1)], 1280);
  await using _app = stack;
  await list.emit([feed]);
  await act(() => {
    openInbox();
    useToolSidebarStore.getState().dispatch({ type: "resize", width: 560 });
  });
  const channelList = screen.getByRole("navigation", { name: "Channel list" });
  await expect
    .element(channelList.getByText("1 unacknowledged post", { exact: true }))
    .toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Actions for Nightly build failed" }))
    .toBeVisible();
  const bell = screen.getByRole("button", { name: "Feed", exact: true });
  expect(bell.element().querySelector("[data-view-mark]")).toBeNull();
});

it("keeps the Feed overflow count inline and opens Feed from the Collaboration tool", async () => {
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({ posts: [], nextCursor: null }),
  );
  const { stack, screen } = await mountApp([threadWithHistory("overflow-waiting", 1)], 1280);
  await using _app = stack;
  await list.emit([alertChannel]);
  await act(() => openWaitingView());
  const rail = screen.getByRole("toolbar", { name: "Side panel views" });
  const breakout = rail.element().querySelector("[data-channel-breakout]");
  const available = breakout?.parentElement?.parentElement;
  expect(available).toBeDefined();
  await act(() => {
    available!.style.flex = "none";
    available!.style.height = "36px";
  });
  await expect
    .element(rail.getByRole("button", { name: "Feed", exact: true }))
    .not.toBeInTheDocument();
  await rail.getByRole("button", { name: "More tools" }).click();
  const item = page.getByRole("menuitem", { name: /^Feed/ });
  await expect.element(item.getByText("1", { exact: true })).toBeVisible();
  expect(item.element().querySelector("[data-view-mark]")).toBeNull();
  await item.click();
  await expect.element(screen.getByRole("heading", { name: "Feed", exact: true })).toBeVisible();
});

it("finds Open Feed when the palette searches for channels", async () => {
  const { stack } = await mountApp([threadWithHistory("feed-command", 1)], 1280);
  await using _app = stack;
  await act(() => openCommandPalette());
  await userEvent.fill(page.getByPlaceholder("Search commands..."), ">channels");
  await expect.element(page.getByRole("option", { name: /Open Feed/ })).toBeVisible();
});

it("skips the New line for a just-published post from this Feed", async () => {
  const channel: Channel = {
    ...alertChannel,
    id: "00000000-0000-4000-8000-000000000021" as Channel["id"],
    name: "Release reports",
    slug: "release-reports",
    kind: "feed",
    unreadCount: 0,
    unacknowledgedCount: 0,
    readThroughPostId: null,
    postsRevision: 1,
  };
  let posts: ChannelPost[] = [];
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.sync(() => ({ posts, nextCursor: null })),
  );
  using _dispatch = answerRpc(WS_METHODS.channelsDispatch, () => Effect.void);
  using _publish = answerRpc(WS_METHODS.channelsPost, (input: ChannelPostInput) =>
    Effect.promise(async () => {
      const post: ChannelPost = {
        id: 1,
        channelId: channel.id,
        title: input.title,
        body: input.body ?? "",
        outcome: "none",
        author: { kind: "user", id: "local-user" },
        createdAt: channelTimestamp,
        flagged: false,
        acknowledgedAt: null,
        acknowledgedBy: null,
      };
      posts = [post];
      await list.emit([{ ...channel, postsRevision: 2 }]);
      return post;
    }),
  );
  const { stack, screen } = await mountApp([threadWithHistory("own-feed-post", 1)], 1280);
  await using _app = stack;
  await list.emit([channel]);
  await act(() => openChannels(`${ENVIRONMENT_ID}:${channel.id}`));
  await screen.getByRole("button", { name: "New post", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New post" });
  await dialog.getByRole("textbox", { name: "Title" }).fill("My published report");
  await dialog.getByRole("button", { name: "Publish post" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Actions for My published report" }))
    .toBeVisible();
  await expect.element(dialog).not.toBeInTheDocument();
  const line = screen.getByText("New", { exact: true });
  expect(line.query()).toBeNull();

  posts = [
    { ...posts[0]!, id: 2, title: "Agent report", author: { kind: "agent", id: "build" } },
    ...posts,
  ];
  await list.emit([{ ...channel, postsRevision: 3 }]);
  await expect.element(line).toBeVisible();
  expect(line.element().parentElement?.getAttribute("data-channel-post")).toBe("2");
});

it("formats Feed date dividers like post times across a UTC midnight", async () => {
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({
      posts: [
        { ...alertPost, id: 2, createdAt: "2026-12-09T00:01:00Z" },
        { ...alertPost, id: 1, createdAt: "2026-12-08T23:59:00Z" },
      ],
      nextCursor: null,
    }),
  );
  using _dispatch = answerRpc(WS_METHODS.channelsDispatch, () => Effect.void);
  const previousUtc = useSideToolPreferences.getState().utc;
  using _utc = { [Symbol.dispose]: () => useSideToolPreferences.getState().setUtc(previousUtc) };
  useSideToolPreferences.getState().setUtc(true);
  const { stack, screen } = await mountApp([threadWithHistory("feed-dividers", 1)], 1280);
  await using _app = stack;
  await list.emit([alertChannel]);
  await act(() => openInbox());
  for (const date of ["8 Dec", "9 Dec"]) {
    await expect.element(screen.getByText(date, { exact: true })).toBeVisible();
  }
  const posts = screen.getByRole("region", { name: "Feed" }).element();
  expect([...posts.querySelectorAll("article time")].map((time) => time.textContent)).toEqual([
    "23:59",
    "00:01",
  ]);
});

it("shows Feed excerpt links and media as text until expanded", async () => {
  const channelId = "00000000-0000-4000-8000-000000000022" as Channel["id"];
  const introduction = [
    "A report with **formatted text**.",
    "",
    "The first paragraph explains the result.",
    "",
    "The second paragraph puts the controls below the preview.",
    "",
    "[Open report](https://example.com/report)",
    "![Report chart](https://example.invalid/chart.png)",
    "",
  ].join("\n");
  const body = introduction + "x".repeat(MAX_CHANNEL_BODY_BYTES - introduction.length);
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({ posts: [{ ...alertPost, channelId, body }], nextCursor: null }),
  );
  using _dispatch = answerRpc(WS_METHODS.channelsDispatch, () => Effect.void);
  const { stack, screen } = await mountApp([threadWithHistory("inert-feed-preview", 1)], 1280);
  await using _app = stack;
  await list.emit([{ ...alertChannel, id: channelId }]);
  await act(() => openChannels(`${ENVIRONMENT_ID}:${channelId}`));
  const article = screen.getByRole("region", { name: "Feed" }).getByRole("article");
  const show = article.getByRole("button", { name: "Show full" });
  await expect.element(show).toBeVisible();
  const formattedPreview = article.getByText("formatted text", { exact: true });
  await expect.element(formattedPreview).toBeVisible();
  expect(formattedPreview.element().tagName).toBe("STRONG");
  const preview = formattedPreview.element().closest<HTMLElement>("[inert]");
  expect(preview).not.toBeNull();
  expect(preview?.contains(show.element())).toBe(false);
  expect(preview?.textContent).toContain("Open report");
  expect(preview?.textContent).toContain("Report chart");
  expect(preview?.querySelector("a,button,input,[tabindex]")).toBeNull();
  await expect.element(article.getByText("…", { exact: true })).toBeVisible();
  expect(article.element().textContent).not.toContain("x".repeat(600));

  await show.click();
  expect(article.element().textContent).toContain("x".repeat(600));
  const expandedLink = article.getByRole("link", { name: "Open report" });
  const expandedLoad = article.getByRole("button", { name: "Load image from example.invalid" });
  await expect.element(expandedLink).toBeInTheDocument();
  for (const target of [expandedLink, expandedLoad]) {
    (target.element() as HTMLElement).focus();
    expect(document.activeElement).toBe(target.element());
  }
  expect(expandedLink.element().hasAttribute("href")).toBe(false);
  expect(expandedLink.element().hasAttribute("target")).toBe(false);
  using opened = vi.spyOn(window, "open").mockReturnValue(null);
  await expandedLink.click();
  const dialog = page.getByRole("dialog", { name: "example.com" });
  await expect.element(dialog).toBeVisible();
  expect(dialog.element().textContent).toContain("https://example.com/report");
  expect(opened).not.toHaveBeenCalled();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await expandedLoad.click();
  await expect.element(expandedLoad).not.toBeInTheDocument();

  for (const width of [300, 560]) {
    await act(() => useToolSidebarStore.getState().dispatch({ type: "resize", width }));
    await vi.waitFor(() => {
      const panel = screen.getByRole("complementary", { name: "Side panel" }).element();
      expect(panel.getBoundingClientRect().width).toBeCloseTo(width, 0);
      const feed = screen.getByRole("region", { name: "Feed" }).element();
      expect(feed.scrollWidth).toBeLessThanOrEqual(feed.clientWidth);
    });
  }
  await article.getByRole("button", { name: "Collapse", exact: true }).click();
  await expect.element(show).toBeVisible();
  expect(article.element().textContent).not.toContain("x".repeat(600));
});

it("shows Feed table rows and code lines in excerpts without their controls", async () => {
  const channelId = "00000000-0000-4000-8000-000000000023" as Channel["id"];
  const table = [
    "The nightly report stayed within budget.",
    "",
    "| Service | Cost | Change | Owner |",
    "| --- | ---: | ---: | --- |",
    "| EC2 | $1,526.10 | +2% | platform |",
    "| S3 | $293.88 | -1% | storage |",
    "| CloudFront | $84.07 | +3% | edge |",
    "| Lambda | $12.40 | -3% | platform |",
    "| Other | $2.00 | +1% | shared |",
    "",
    "The next report arrives tomorrow.",
  ].join("\n");
  const build = [
    "The nightly build finished with the following steps:",
    "",
    "```text",
    "Compile sources",
    "Package artifacts",
    "Verify checksums",
    "Upload artifacts",
    "Test deployment",
    "Promote deployment",
    "```",
    "",
    "End of log.",
  ].join("\n");
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({
      posts: [
        { ...alertPost, id: 2, channelId, title: "Nightly build", body: build },
        { ...alertPost, id: 1, channelId, title: "Daily spend", body: table },
      ],
      nextCursor: null,
    }),
  );
  using _dispatch = answerRpc(WS_METHODS.channelsDispatch, () => Effect.void);
  const { stack, screen } = await mountApp(
    [threadWithHistory("structured-feed-excerpts", 1)],
    1280,
  );
  await using _app = stack;
  await list.emit([{ ...alertChannel, id: channelId }]);
  await act(() => openChannels(`${ENVIRONMENT_ID}:${channelId}`));
  const articles = screen.getByRole("region", { name: "Feed" }).getByRole("article");
  const report = articles.filter({ hasText: "Daily spend" });
  const log = articles.filter({ hasText: "Nightly build" });
  await expect.element(report.getByRole("button", { name: "Show full" })).toBeVisible();
  const reportExcerpt = report.element().querySelector<HTMLElement>("[inert]")!;
  const bodyRows = [...reportExcerpt.querySelectorAll("tbody tr")];
  expect(bodyRows.map((row) => row.querySelector("td")?.textContent)).toEqual([
    "EC2",
    "S3",
    "CloudFront",
  ]);
  // A cell wrapped inside its one token has a line box per fragment.
  const lineBoxes = [...reportExcerpt.querySelectorAll("th, td")].map((cell) => {
    const range = document.createRange();
    range.selectNodeContents(cell);
    return [cell.textContent, range.getClientRects().length];
  });
  expect(lineBoxes).toEqual(lineBoxes.map(([text]) => [text, 1]));
  expect(bodyRows[2]!.getBoundingClientRect().bottom).toBeLessThanOrEqual(
    reportExcerpt.getBoundingClientRect().bottom,
  );
  expect(reportExcerpt.querySelector("button")).toBeNull();
  const logExcerpt = log.element().querySelector<HTMLElement>("[inert]")!;
  const code = logExcerpt.querySelector("pre")!;
  expect(code.textContent).toContain("Compile sources\nPackage artifacts\nVerify checksums");
  expect(code.getBoundingClientRect().bottom).toBeLessThanOrEqual(
    logExcerpt.getBoundingClientRect().bottom,
  );
  expect(logExcerpt.querySelector("button")).toBeNull();

  await log.getByRole("button", { name: "Show full" }).click();
  await expect.element(log.getByRole("button", { name: "Copy code" })).toBeInTheDocument();
  await expect.element(log.getByText(/Promote deployment/)).toBeInTheDocument();
});
