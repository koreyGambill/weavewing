import { Channel, EnvironmentId, type ChannelPost } from "@weave/contracts";
import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { neutralizeUntrustedMarkdown, parseMarkdownDocument } from "../../lib/markdownDocument";
import {
  feedAttention,
  feedCount,
  feedFilterOptions,
  isMissingChannelSubscription,
  postMatchesFeedFilter,
  rememberFeedAttention,
  sumFeedAttention,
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
  ).toEqual({ urgent: 2, important: 16, unread: 12 });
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
