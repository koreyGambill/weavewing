import { Channel, EnvironmentId, type ChannelPost } from "@weave/contracts";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { act, Fragment, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";
import type { SelectableMarkdownTextProps } from "../../native/SelectableMarkdownText.types";
import { FeedSheet } from "./FeedSheet";
import { FeedTimeline } from "./FeedTimeline";
import { updateFeed } from "./updateFeed";

const channel = Schema.decodeSync(Channel)({
  id: "ebfe481b-1075-488b-a572-4b88a8a15c22",
  slug: "reports",
  name: "Channel <b>name</b>",
  kind: "feed",
  settings: {
    unreadDot: "list-only",
    notify: "never",
    historyDays: 30,
    raiseBell: false,
    mustAcknowledge: true,
    guidance: "Review the latest report.",
  },
  unreadHasIssues: false,
  unreadCount: 0,
  unacknowledgedCount: 0,
  latestPostAt: null,
});

const alertChannel = {
  ...channel,
  kind: "alerts",
  id: Schema.decodeSync(Channel.fields.id)("ec48047b-493a-4c3b-8ea6-5c142c2ab54b"),
} satisfies Channel;

const post: ChannelPost = {
  id: 1,
  channelId: channel.id,
  title: "Post **title**",
  body: "Markdown **body**\n\n```ts\n" + "const value = 1;\n".repeat(55) + "```",
  link: "https://example.test/report",
  linkLabel: "Link <b>label</b>",
  outcome: "none",
  author: { kind: "system", id: "automation" },
  createdAt: "2026-12-01T00:00:00Z",
  flagged: true,
  acknowledgedAt: null,
  acknowledgedBy: null,
};

const alertPost: ChannelPost = {
  ...post,
  channelId: alertChannel.id,
  alert: {
    importance: "important",
    threadId: null,
    dismissedAt: null,
    snoozedUntil: null,
    repeatCount: 0,
  },
};

vi.mock("react-native", () => ({
  Alert: { alert: vi.fn() },
  Linking: { openURL: vi.fn() },
  Platform: { OS: "ios" },
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  ScrollView: ({ children }: { children?: ReactNode }) => <section>{children}</section>,
}));
vi.mock("@legendapp/list/react-native", () => ({
  LegendList: ({
    data,
    renderItem,
  }: {
    data: readonly ChannelPost[];
    renderItem: (row: { item: ChannelPost; index: number }) => ReactNode;
  }) => (
    <section>
      {data.map((item, index) => (
        <Fragment key={item.id}>{renderItem({ item, index })}</Fragment>
      ))}
    </section>
  ),
}));
vi.mock("../../components/ui/Sheet", () => ({
  Sheet: ({ children }: { children?: ReactNode }) => <section>{children}</section>,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({ label, onPress }: { label: string; onPress?: () => void }) => (
    <button onClick={onPress}>{label}</button>
  ),
}));
vi.mock("../../components/ui/SegmentedControl", () => ({ SegmentedControl: () => null }));
vi.mock("../../components/ui/Menu", () => ({
  Menu: ({
    children,
    actions,
    onPressAction,
  }: {
    children?: ReactNode;
    actions: { id: string; title: string }[];
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
  }) => (
    <div>
      {children}
      {actions.map(({ id, title }) => (
        <button key={id} onClick={() => onPressAction({ nativeEvent: { event: id } })}>
          {title}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("../../native/NativeScrollViewMarker", () => ({ NativeScrollView: () => null }));
vi.mock("../../lib/clock", () => ({ useNowMinuteMs: () => 0 }));
vi.mock("../../lib/copyTextWithHaptic", () => ({ copyTextWithHaptic: vi.fn() }));
vi.mock("./updateFeed", () => ({ updateFeed: vi.fn(async () => false) }));
vi.mock("../../state/feed", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    feedPosts: ({ input }: { input: { channelId: Channel["id"] } }) =>
      Atom.make(() =>
        AsyncResult.success({
          posts: [input.channelId === alertChannel.id ? alertPost : post],
          nextCursor: null,
        }),
      ),
  };
});
vi.mock("../../native/SelectableMarkdownText", () => ({
  useReportMarkdownStyle: () => ({}),
  SelectableMarkdownText: (props: SelectableMarkdownTextProps) => {
    expect(props.untrusted).toBe(true);
    expect(props.resolveImageSource).toBeUndefined();
    expect(props.fileEmbedLabel).toBeUndefined();
    expect(props.fileContextMenu).toBeUndefined();
    expect(props.renderImage).toBeUndefined();
    return <div data-markdown={props.markdown} />;
  },
}));

it("passes only the post body to Markdown and keeps labels literal", () => {
  const environmentId = EnvironmentId.make("test-environment");
  const feed = renderToStaticMarkup(
    <FeedSheet
      environments={[
        {
          environmentId,
          label: "Example",
          channels: AsyncResult.success([channel]),
          legacy: false,
          canManage: false,
          inbox: null,
          failed: false,
          canUpdate: false,
        },
      ]}
      onClose={() => {}}
      onLegacy={() => {}}
    />,
  );
  const timeline = renderToStaticMarkup(
    <FeedTimeline
      channel={channel}
      environmentId={environmentId}
      canManage={false}
      onThread={() => {}}
    />,
  );
  expect(feed).toContain("Channel &lt;b&gt;name&lt;/b&gt;");
  expect(timeline).toContain("Post **title**");
  expect(timeline).toContain("Link &lt;b&gt;label&lt;/b&gt;");
  expect(timeline).toContain('data-markdown="Markdown **body**');
});

it("keeps the read-only timeline visible without write controls or a read dispatch", async () => {
  const environmentId = EnvironmentId.make("test-environment");
  const container = document.createElement("div");
  const root = createRoot(container);
  const environment = {
    environmentId,
    label: "Example",
    channels: AsyncResult.success([channel]),
    legacy: false,
    canManage: false,
    inbox: null,
    failed: false,
    canUpdate: false,
  };
  const render = (channelList: typeof environment.channels, canManage: boolean) =>
    act(async () =>
      root.render(
        <FeedSheet
          environments={[{ ...environment, channels: channelList, canManage }]}
          onClose={() => {}}
          onLegacy={() => {}}
        />,
      ),
    );
  await render(environment.channels, false);
  expect(container.textContent).not.toContain("New channel");
  expect(container.textContent).not.toContain("Back");
  const row = container.querySelector("button");
  expect(row).not.toBeNull();
  await act(async () => row?.click());
  expect(container.textContent).toContain("Review the latest report.");
  expect(container.textContent).toContain("Flagged");
  expect(container.textContent).toContain("Show full");
  expect(container.querySelector("[data-markdown]")?.getAttribute("data-markdown")).toBe(post.body);
  expect(container.textContent).toContain("Needs acknowledgment");
  expect(container.textContent).not.toContain("Settings");
  expect(container.textContent).not.toContain("Actions");
  expect(updateFeed).not.toHaveBeenCalled();
  await render(environment.channels, true);
  expect(updateFeed).toHaveBeenCalledWith(environmentId, {
    type: "channel.mark-read",
    channelId: channel.id,
    postId: post.id,
  });
  await render(AsyncResult.success([]), false);
  expect(container.textContent).not.toContain("Back");
  await act(async () => root.unmount());
});

it("offers the existing snooze durations before dispatching the selected one", async () => {
  vi.mocked(updateFeed).mockClear();
  const container = document.createElement("div");
  const root = createRoot(container);
  const environmentId = EnvironmentId.make("test-environment");
  await act(async () =>
    root.render(
      <FeedTimeline
        channel={{ ...alertChannel, readThroughPostId: post.id }}
        environmentId={environmentId}
        canManage
        onThread={() => {}}
      />,
    ),
  );
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((item) => item.textContent === label);
  const snooze = button("Snooze");
  expect(snooze).toBeDefined();
  await act(async () => snooze?.click());
  expect(updateFeed).not.toHaveBeenCalled();
  expect(button("In 1 hour")).toBeDefined();
  expect(button("Tomorrow")).toBeDefined();
  const week = button("In 1 week");
  expect(week).toBeDefined();
  await act(async () => week?.click());
  expect(updateFeed).toHaveBeenCalledWith(environmentId, {
    type: "channel.post-action",
    channelId: alertChannel.id,
    postId: alertPost.id,
    action: { type: "snooze", until: expect.any(String) },
  });
  await act(async () => root.unmount());
});
