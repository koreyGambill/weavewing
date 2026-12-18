import { RegistryContext } from "@effect/atom-react";
import {
  EnvironmentId,
  type Channel,
  type ChannelDispatchInput,
  type ChannelPost,
  type ChannelPostsInput,
  type ChannelPostsPage,
} from "@weave/contracts";
import type { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { channelsAtom, type ChannelEntry } from "~/state/channels";
import { act, render } from "../../../test/render";
import { ChannelsView } from "./ChannelsView";
import { ALERTS_VIEW } from "./ChannelBrowser";
import { openChannels, useChannelSelection } from "./channelNavigation";

const fixture = vi.hoisted(() => ({
  dispatch:
    vi.fn<(target: { environmentId: EnvironmentId; input: ChannelDispatchInput }) => void>(),
  posts:
    vi.fn<
      (target: { environmentId: EnvironmentId; input: ChannelPostsInput }) => ChannelPostsPage
    >(),
}));

// The normal Feed state supplies scoped atoms. Give it two hosts with identical IDs and cursors.
vi.mock(import("~/state/channels"), async (original) => {
  const [actual, { AsyncResult, Atom }] = await Promise.all([
    original(),
    import("effect/reactivity"),
  ]);
  const pages = Atom.family((key: string) =>
    Atom.make(() =>
      AsyncResult.success(
        fixture.posts(JSON.parse(key) as Parameters<typeof actual.channelPosts>[0]),
      ),
    ).pipe(Atom.setIdleTTL(0)),
  );
  const writable = Atom.make(true);
  return {
    ...actual,
    channelsAtom: Atom.make<ChannelEntry[]>([]).pipe(Atom.keepAlive) as never,
    channelPosts: ((target: Parameters<typeof actual.channelPosts>[0]) =>
      pages(JSON.stringify(target))) as never,
    channelDispatch: {
      ...actual.channelDispatch,
      permissionAtom: () => writable,
      run: async (_registry, target) => {
        fixture.dispatch(target);
        return AsyncResult.success(undefined);
      },
    },
  };
});

const studio = EnvironmentId.make("studio");
const laptop = EnvironmentId.make("laptop");

const channel: Channel = {
  id: "00000000-0000-4000-8000-000000000001" as Channel["id"],
  name: "Alerts",
  slug: "alerts",
  kind: "alerts",
  unreadCount: 0,
  unreadHasIssues: false,
  unacknowledgedCount: 1,
  latestPostAt: "2026-12-18T10:00:00Z",
  settings: {
    unreadDot: "bell-and-list",
    notify: "every-post",
    historyDays: 90,
    mustAcknowledge: true,
    raiseBell: true,
  },
};

function entry(environmentId: EnvironmentId, machineLabel: string, channel: Channel): ChannelEntry {
  return {
    environmentId,
    machineLabel,
    channel,
    label: `${channel.name} · ${machineLabel}`,
    key: `${environmentId}:${channel.id}`,
  };
}

function post(title: string, time: string, id = 7): ChannelPost {
  return {
    id,
    channelId: channel.id,
    title,
    body: "",
    createdAt: time,
    outcome: "none",
    author: { kind: "system", id: "monitor" },
    flagged: false,
    acknowledgedAt: null,
    acknowledgedBy: null,
    alert: {
      importance: "important",
      threadId: null,
      dismissedAt: null,
      snoozedUntil: null,
      repeatCount: 0,
    },
  };
}

it("browses one Alerts feed and scopes paging, filtering, actions and notification targets by machine", async () => {
  fixture.dispatch.mockReset();
  fixture.posts.mockReset();
  const custom: Channel = {
    ...channel,
    kind: "feed",
    slug: "builds",
    name: "Builds",
    id: "00000000-0000-4000-8000-000000000002" as Channel["id"],
    unacknowledgedCount: 0,
  };
  appAtomRegistry.set(channelsAtom as unknown as Atom.Writable<ChannelEntry[]>, [
    entry(studio, "Studio", channel),
    entry(laptop, "Laptop", channel),
    entry(studio, "Studio", custom),
    entry(laptop, "Laptop", custom),
  ]);
  useChannelSelection.setState(useChannelSelection.getInitialState());
  fixture.posts.mockImplementation(({ environmentId, input }) => {
    if (input.channelId === custom.id) return { posts: [], nextCursor: null };
    const remote = environmentId === laptop;
    const current = remote
      ? post("Laptop alert", "2026-12-18T09:00:00Z")
      : post("Studio alert", "2026-12-18T10:00:00Z");
    if (input.notificationId) return { posts: [current], nextCursor: null };
    if (input.before === undefined) return { posts: [current], nextCursor: current.id };
    return {
      posts: [
        remote
          ? post("Earlier Laptop alert", "2026-12-18T07:00:00Z", 4)
          : post("Earlier Studio alert", "2026-12-18T08:00:00Z", 4),
      ],
      nextCursor: null,
    };
  });

  const container = document.createElement("div");
  container.style.cssText = "display:flex;width:380px;height:440px";
  await using screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <ChannelsView />
    </RegistryContext.Provider>,
    { container },
  );
  await expect.element(screen.getByRole("article", { name: "Studio alert" })).toBeVisible();
  const fetches = fixture.posts.mock.calls.length;
  await screen.rerender(
    <RegistryContext.Provider value={appAtomRegistry}>
      <ChannelsView />
    </RegistryContext.Provider>,
  );
  expect(fixture.posts).toHaveBeenCalledTimes(fetches);

  const picker = screen.getByRole("button", { name: /^Switch channel: Alerts/ });
  await picker.click();
  await expect.element(page.getByRole("menuitem", { name: /^Alerts/ })).toBeVisible();
  expect(page.getByRole("menuitem", { name: "Builds" }).all()).toHaveLength(2);
  await userEvent.keyboard("{Escape}");

  const studioRow = screen.getByRole("article", { name: "Studio alert", exact: true });
  const laptopRow = screen.getByRole("article", { name: "Laptop alert", exact: true });
  await expect.element(studioRow.getByText("Studio", { exact: true })).toBeVisible();
  await expect.element(laptopRow.getByText("Laptop", { exact: true })).toBeVisible();
  expect(
    screen
      .getByRole("article")
      .all()
      .map((row) => row.element().textContent),
  ).toEqual([expect.stringContaining("Laptop alert"), expect.stringContaining("Studio alert")]);

  await screen.getByRole("button", { name: "Load older posts" }).click();
  await expect
    .element(screen.getByRole("article", { name: "Earlier Laptop alert", exact: true }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("article", { name: "Earlier Studio alert", exact: true }))
    .toBeVisible();
  for (const environmentId of [studio, laptop]) {
    expect(fixture.posts).toHaveBeenCalledWith({
      environmentId,
      input: { channelId: channel.id, limit: 50, before: 7 },
    });
  }

  const machines = screen.getByRole("group", { name: "Alert machines" });
  await machines.getByRole("button", { name: "Laptop", exact: true }).click();
  await expect.element(studioRow).not.toBeInTheDocument();
  await laptopRow.getByRole("button", { name: "Acknowledge" }).click();
  expect(
    fixture.dispatch.mock.calls
      .map(([target]) => target)
      .filter(({ input }) => input.type === "channel.post-action"),
  ).toEqual([
    {
      environmentId: laptop,
      input: {
        channelId: channel.id,
        type: "channel.post-action",
        postId: 7,
        action: { type: "acknowledge" },
      },
    },
  ]);
  await machines.getByRole("button", { name: "All machines" }).click();
  await expect.element(studioRow).toBeVisible();

  await screen.getByRole("button", { name: "Create channel" }).click();
  const dialog = page.getByRole("dialog", { name: "New channel" });
  await dialog.getByRole("textbox", { name: "Name" }).fill("Deploys");
  await expect.element(dialog.getByRole("button", { name: "Create channel" })).toBeDisabled();
  await dialog.getByRole("combobox", { name: "Machine" }).click();
  await page.getByRole("option", { name: "Studio" }).click();
  await expect.element(dialog.getByRole("button", { name: "Create channel" })).toBeEnabled();
  await userEvent.keyboard("{Escape}");

  await act(() => openChannels(null, laptop, "laptop-notification"));
  await expect.element(laptopRow).toBeVisible();
  await expect.element(studioRow).not.toBeInTheDocument();
  expect(fixture.posts).toHaveBeenCalledWith({
    environmentId: laptop,
    input: { channelId: channel.id, notificationId: "laptop-notification", limit: 1 },
  });
});

it("keeps active post queries mounted and marks visible alerts on their own machine", async () => {
  fixture.dispatch.mockReset();
  fixture.posts.mockReset();
  const writable = channelsAtom as unknown as Atom.Writable<ChannelEntry[]>;
  appAtomRegistry.set(writable, [
    entry(studio, "Studio", { ...channel, kind: "feed" }),
    entry(laptop, "Laptop", channel),
  ]);
  useChannelSelection.setState({ ...useChannelSelection.getInitialState(), key: ALERTS_VIEW });
  fixture.posts.mockImplementation(({ environmentId }) => ({
    posts: [
      post(environmentId === laptop ? "Laptop unread" : "Studio unread", channel.latestPostAt!),
    ],
    nextCursor: null,
  }));
  const container = document.createElement("div");
  container.style.cssText = "display:flex;width:600px;height:600px";
  await using screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <ChannelsView />
    </RegistryContext.Provider>,
    { container },
  );
  await expect.element(screen.getByRole("article", { name: "Laptop unread" })).toBeVisible();
  expect(fixture.dispatch).toHaveBeenCalledExactlyOnceWith({
    environmentId: laptop,
    input: { type: "channel.mark-read", channelId: channel.id, postId: 7 },
  });
  await act(() =>
    appAtomRegistry.set(writable, [
      entry(studio, "Studio", channel),
      entry(laptop, "Laptop", { ...channel, readThroughPostId: 7 }),
    ]),
  );
  await expect.element(screen.getByRole("article", { name: "Studio unread" })).toBeVisible();
  expect(fixture.dispatch).toHaveBeenLastCalledWith({
    environmentId: studio,
    input: { type: "channel.mark-read", channelId: channel.id, postId: 7 },
  });
  const fetches = fixture.posts.mock.calls.length;
  await screen.rerender(
    <RegistryContext.Provider value={appAtomRegistry}>
      <ChannelsView />
    </RegistryContext.Provider>,
  );
  expect(fixture.posts).toHaveBeenCalledTimes(fetches);
});
