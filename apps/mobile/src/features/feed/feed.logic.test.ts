import { Channel, EnvironmentId, type ChannelPost } from "@weave/contracts";
import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { neutralizeUntrustedMarkdown, parseMarkdownDocument } from "../../lib/markdownDocument";
import {
  channelNeed,
  feedAttention,
  feedCount,
  feedFilterOptions,
  feedSections,
  isMissingChannelSubscription,
  postMatchesFeedFilter,
  rememberFeedAttention,
  sumFeedAttention,
  openFeedPages,
} from "./feed.logic";

const channelId = Schema.decodeSync(Channel.fields.id)("ebfe481b-1075-488b-a572-4b88a8a15c22");

describe("Feed post boundaries", () => {
  it.each([
    'Before <img src="https://example.test/track"> after',
    '<video src="file:///private/report"/>',
    "<div>\n![track](https://example.test/track)\n</div>",
    "![track](https://example.test/track)",
    "![private](file:///private/report)",
    "![track][image]\n\n[image]: https://example.test/track",
    String.raw`\\![track](https://example.test/track)`,
  ])("prevents active content in %s", (body) => {
    const sanitized = neutralizeUntrustedMarkdown(body);
    expect(sanitized).not.toBeNull();
    const document = parseMarkdownDocument(sanitized ?? "");
    expect(JSON.stringify(document)).not.toMatch(/"type":"(?:html|image|imageReference)"/);
  });

  it("preserves inline code, fenced code and angle-bracket autolinks", () => {
    const markdown = [
      "`Array<string>` and `!items[0]`",
      "",
      "```ts",
      "const values: Array<string> = !items[0];",
      "```",
      "",
      "<https://example.test/report>",
    ].join("\n");
    expect(neutralizeUntrustedMarkdown(markdown)).toBe(markdown);
  });

  it("uses the legacy inbox only when the subscription method is missing", () => {
    expect(isMissingChannelSubscription("Error: Unknown request tag: channels.subscribe")).toBe(
      true,
    );
    expect(isMissingChannelSubscription("Permission denied for channels.subscribe")).toBe(false);
    expect(isMissingChannelSubscription("Unknown request tag: channels.posts")).toBe(false);
  });
});

it("keeps urgent and important counts distinct and excludes muted or quiet channels", () => {
  const base = {
    id: channelId,
    slug: "reports",
    name: "Reports",
    kind: "feed",
    settings: {
      unreadDot: "bell-and-list",
      notify: "never",
      historyDays: 30,
      raiseBell: true,
      mustAcknowledge: true,
    },
    unreadHasIssues: false,
    unreadCount: 12,
    unacknowledgedCount: 9,
    latestPostAt: null,
  } satisfies Channel;
  expect(
    feedAttention([
      { ...base, kind: "alerts", unacknowledgedAlerts: { urgent: 2, important: 3 } },
      { ...base, unacknowledgedAttentionCount: 0 },
      { ...base, unacknowledgedAttentionCount: 4 },
      base,
      { ...base, settings: { ...base.settings, unreadDot: "muted" } },
      { ...base, settings: { ...base.settings, raiseBell: false } },
      { ...base, settings: { ...base.settings, mustAcknowledge: false } },
    ]),
  ).toEqual({ urgent: 2, important: 39, unread: 60 });
});

it("counts new answers to the user, but not as something to acknowledge", () => {
  const settings = {
    unreadDot: "list-only" as "list-only" | "muted",
    notify: "never" as const,
    historyDays: 30,
    raiseBell: false,
    mustAcknowledge: false,
  };
  const channel = {
    id: channelId,
    slug: "budget",
    name: "budget",
    kind: "feed",
    settings,
    unreadHasIssues: false,
    unreadCount: 3,
    unacknowledgedCount: 0,
    latestPostAt: null,
    unreadAnswers: { count: 2, postId: 1, answerId: 9 },
  } satisfies Channel;
  const muted = { ...channel, settings: { ...settings, unreadDot: "muted" as const } };
  const strict = { ...channel, settings: { ...settings, mustAcknowledge: true } };
  expect(feedAttention([channel])).toEqual({ urgent: 0, important: 0, unread: 2 });
  const shown = { ...channel, settings: { ...settings, unreadDot: "bell-and-list" as const } };
  expect(feedAttention([shown])).toEqual({ urgent: 0, important: 0, unread: 5 });
  expect(feedAttention([{ ...channel, newIssueCount: 1 }])).toEqual({
    urgent: 0,
    important: 0,
    unread: 3,
  });
  expect(feedAttention([muted])).toEqual({ urgent: 0, important: 0, unread: 0 });
  expect(channelNeed(channel)).toMatchObject({ section: "unread", count: 5, acknowledges: false });
  expect(channelNeed(muted)).toMatchObject({ section: "quiet", count: 0 });
  expect(channelNeed(strict)).toMatchObject({ section: "unread", count: 2, acknowledges: false });
  expect(channelNeed({ ...strict, unacknowledgedCount: 4 })).toMatchObject({
    section: "acknowledge",
    count: 4,
    acknowledges: true,
  });
});

it("counts a post marked as unread by hand at the button and in the list, as the web does", () => {
  const channel = {
    id: channelId,
    kind: "feed",
    settings: { unreadDot: "bell-and-list", notify: "never", mustAcknowledge: false },
    unreadCount: 0,
    newPostCount: 1,
    unacknowledgedCount: 0,
  } as Channel;
  expect(feedAttention([channel]).unread).toBe(1);
  expect(channelNeed(channel)).toMatchObject({ section: "unread", count: 1 });
});

it("counts what must be acknowledged also when it may not pop up", () => {
  const channel = {
    id: channelId,
    kind: "feed",
    settings: { unreadDot: "list-only", notify: "never", raiseBell: false, mustAcknowledge: true },
    unreadCount: 0,
    unacknowledgedCount: 1,
    unacknowledgedAttentionCount: 0,
  } as Channel;
  expect(feedAttention([channel]).important).toBe(1);
});

it("moves snoozed and dismissed alerts out of the active timeline", () => {
  const now = Date.parse("2026-12-01T00:00:00Z");
  const awake: ChannelPost = {
    id: 1,
    channelId,
    author: { kind: "system", id: "workflow" },
    title: "Report",
    body: "",
    outcome: "warn",
    createdAt: "2026-12-01T00:00:00Z",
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
  const snoozed = { ...awake, alert: { ...awake.alert!, snoozedUntil: "2026-12-01T01:00:00Z" } };
  const dismissed = { ...awake, alert: { ...awake.alert!, dismissedAt: awake.createdAt } };
  expect(postMatchesFeedFilter(awake, "all", now)).toBe(true);
  expect(postMatchesFeedFilter(snoozed, "all", now)).toBe(false);
  expect(postMatchesFeedFilter(snoozed, "snoozed", now)).toBe(true);
  expect(postMatchesFeedFilter(snoozed, "all", now + 3_600_000)).toBe(true);
  expect(postMatchesFeedFilter(dismissed, "flagged", now)).toBe(false);
  expect(postMatchesFeedFilter(dismissed, "dismissed", now)).toBe(true);
});

describe("feedFilterOptions", () => {
  const settings = {
    unreadDot: "list-only",
    notify: "never",
    historyDays: 30,
    raiseBell: false,
    mustAcknowledge: false,
  } as const;
  const values = (...args: Parameters<typeof feedFilterOptions>) =>
    feedFilterOptions(...args).map(({ value }) => value);

  it("offers Unacknowledged only where posts need acknowledgment", () => {
    expect(values({ kind: "feed", settings }, "all")).toEqual(["all", "flagged"]);
    expect(
      values({ kind: "feed", settings: { ...settings, mustAcknowledge: true } }, "all"),
    ).toEqual(["all", "unacknowledged", "flagged"]);
    expect(
      values({ kind: "alerts", settings: { ...settings, mustAcknowledge: true } }, "all"),
    ).toEqual(["all", "unacknowledged", "flagged", "snoozed", "dismissed"]);
  });

  it("keeps Unacknowledged while it is selected after acknowledgment is turned off", () => {
    expect(values({ kind: "feed", settings }, "unacknowledged")).toEqual([
      "all",
      "unacknowledged",
      "flagged",
    ]);
  });
});

it("adds an older server's unread alerts to what is urgent elsewhere", () => {
  const newer = { urgent: 1, important: 0, unread: 7, legacyUnread: 0 };
  const older = { urgent: 0, important: 0, unread: 0, legacyUnread: 4 };
  expect(feedCount(sumFeedAttention([newer, older]))).toBe(5);
  expect(feedCount(sumFeedAttention([{ ...newer, urgent: 0 }, older]))).toBe(11);
});

describe("remembered Feed counts", () => {
  const environmentId = EnvironmentId.make("acme");
  const attention = { urgent: 1, important: 0, unread: 2, legacyUnread: 0 };
  const known = rememberFeedAttention(new Map(), [{ environmentId, attention }]);

  it("keeps an offline or loading computer's counts until it sends new ones", () => {
    const offline = rememberFeedAttention(known, [{ environmentId, attention: null }]);
    expect(offline).toBe(known);
    const cleared = { urgent: 0, important: 0, unread: 0, legacyUnread: 0 };
    expect(rememberFeedAttention(offline, [{ environmentId, attention: cleared }])).toEqual(
      new Map([[environmentId, cleared]]),
    );
  });

  it("forgets a computer that is gone and invents nothing for one never read", () => {
    expect(rememberFeedAttention(known, []).size).toBe(0);
    expect(rememberFeedAttention(new Map(), [{ environmentId, attention: null }]).size).toBe(0);
  });

  it("returns the same map while the counts are equal", () => {
    expect(rememberFeedAttention(known, [{ environmentId, attention: { ...attention } }])).toBe(
      known,
    );
  });
});

describe("the channel list", () => {
  const settings = {
    unreadDot: "bell-and-list" as const,
    notify: "never" as const,
    historyDays: 30,
    raiseBell: true,
    mustAcknowledge: false,
  };
  const channel = (name: string, over: Partial<Channel> = {}) => ({
    channel: {
      id: channelId,
      slug: name,
      name,
      kind: "feed",
      settings,
      unreadHasIssues: false,
      unreadCount: 0,
      unacknowledgedCount: 0,
      latestPostAt: null,
      ...over,
    } as Channel,
  });
  const listed = (...entries: ReturnType<typeof channel>[]) =>
    feedSections(entries).map(({ title, rows }) => [
      title,
      ...rows.map((row) => `${row.channel.name} ${row.need.count}`),
    ]);
  const alerts = (name: string, over: Partial<Channel>) =>
    channel(name, { kind: "alerts", ...over });

  it("puts what needs the user first, then new posts, newest first, then the rest", () => {
    expect(
      listed(
        channel("quiet"),
        channel("older", { unreadCount: 9, latestPostAt: "2026-12-27T10:00:00.000Z" }),
        channel("newer", { unreadCount: 1, latestPostAt: "2026-12-28T10:00:00.000Z" }),
        channel("approve", {
          settings: { ...settings, mustAcknowledge: true },
          unacknowledgedCount: 1,
          unreadCount: 4,
          latestPostAt: "2026-12-28T11:00:00.000Z",
        }),
        alerts("alerts", {
          unacknowledgedCount: 2,
          unacknowledgedAlerts: { urgent: 1, important: 1 },
          latestPostAt: "2026-12-20T10:00:00.000Z",
        }),
      ),
    ).toEqual([
      ["Needs you", "alerts 2", "approve 1"],
      ["New posts", "newer 1", "older 9"],
      ["Nothing new", "quiet 0"],
    ]);
    expect(listed(channel("quiet"))).toEqual([["Nothing new", "quiet 0"]]);
  });

  it("keeps a muted channel quiet, with what waits to be acknowledged, unless an agent insists", () => {
    const muted = { settings: { ...settings, unreadDot: "muted" as const } };
    expect(
      listed(
        channel("reports", { ...muted, unreadCount: 5 }),
        alerts("alerts", { ...muted, unacknowledgedCount: 3 }),
      ),
    ).toEqual([["Nothing new", "reports 0", "alerts 3"]]);
    expect(
      listed(alerts("alerts", { ...muted, unacknowledgedCount: 3, pendingOverrideCount: 1 })),
    ).toEqual([["Needs you", "alerts 3"]]);
  });
});

it("opens the pages on screen and the next one on either side", () => {
  const page = { attachmentId: "a", height: 100 };
  // 2, 5 and 9 are posts without a page.
  const posts = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((id) =>
    [2, 5, 9].includes(id) ? { id } : { id, page },
  );
  expect(openFeedPages(posts, [4, 5])).toEqual([3, 4, 6]);
  expect(openFeedPages(posts, [2])).toEqual([1, 3]);
  expect(openFeedPages(posts, [1])).toEqual([1, 3]);
  // At its end before the list has spoken, and after a filter took away what it showed.
  expect(openFeedPages(posts, null)).toEqual([8]);
  expect(openFeedPages(posts, [77])).toEqual([8]);
  expect(openFeedPages([], [1])).toEqual([]);
});
