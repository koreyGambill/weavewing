import { Channel, EnvironmentId, type ChannelPost } from "@weave/contracts";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";
import type { SelectableMarkdownTextProps } from "../../native/SelectableMarkdownText.types";
import { FeedSheet } from "./FeedSheet";
import { FeedTimeline } from "./FeedTimeline";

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
    mustAcknowledge: false,
  },
  unreadHasIssues: false,
  unreadCount: 0,
  unacknowledgedCount: 0,
  latestPostAt: null,
});

const post: ChannelPost = {
  id: 1,
  channelId: channel.id,
  title: "Post **title**",
  body: "Markdown **body**",
  link: "https://example.test/report",
  linkLabel: "Link <b>label</b>",
  outcome: "none",
  author: { kind: "system", id: "automation" },
  createdAt: "2026-12-01T00:00:00Z",
  flagged: false,
  acknowledgedAt: null,
  acknowledgedBy: null,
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
  }) => <section>{data.map((item, index) => renderItem({ item, index }))}</section>,
}));
vi.mock("../../components/ui/Sheet", () => ({
  Sheet: ({ children }: { children?: ReactNode }) => <section>{children}</section>,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({ label }: { label: string }) => <button>{label}</button>,
}));
vi.mock("../../components/ui/SegmentedControl", () => ({ SegmentedControl: () => null }));
vi.mock("../../components/ui/Menu", () => ({ Menu: () => null }));
vi.mock("../../native/NativeScrollViewMarker", () => ({ NativeScrollView: () => null }));
vi.mock("../../lib/clock", () => ({ useNowMinuteMs: () => 0 }));
vi.mock("../../lib/copyTextWithHaptic", () => ({ copyTextWithHaptic: vi.fn() }));
vi.mock("./updateFeed", () => ({ updateFeed: vi.fn() }));
vi.mock("../../state/feed", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    feedPosts: () => Atom.make(() => AsyncResult.success({ posts: [post], nextCursor: null })),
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
  expect(timeline).toContain('data-markdown="Markdown **body**"');
});
