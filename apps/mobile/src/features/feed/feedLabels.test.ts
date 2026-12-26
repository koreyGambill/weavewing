import { Channel } from "@weave/contracts";
import { Schema } from "effect";
import { expect, it } from "vite-plus/test";
import { feedBellLabel, feedChannelCount, feedPostRepeatLabel, feedPostSender } from "./feedLabels";

const channel = Schema.decodeSync(Channel)({
  id: "ebfe481b-1075-488b-a572-4b88a8a15c22",
  slug: "reports",
  name: "Reports",
  kind: "feed",
  settings: {
    unreadDot: "muted",
    notify: "never",
    historyDays: 30,
    raiseBell: false,
    mustAcknowledge: false,
  },
  unreadHasIssues: false,
  unreadCount: 1,
  unacknowledgedCount: 2,
  latestPostAt: null,
});

it("shows acknowledgment counts for Alerts and must-acknowledge channels even when muted", () => {
  expect(feedChannelCount({ ...channel, kind: "alerts" })).toBe("2 to acknowledge");
  const mustAck = { ...channel, settings: { ...channel.settings, mustAcknowledge: true } };
  expect(feedChannelCount(mustAck)).toBe("2 to acknowledge");
  expect(feedChannelCount({ ...mustAck, unacknowledgedCount: 0 })).toBeNull();
});

it("shows only unread counts for unmuted ordinary channels", () => {
  expect(feedChannelCount(channel)).toBeNull();
  expect(
    feedChannelCount({ ...channel, settings: { ...channel.settings, unreadDot: "list-only" } }),
  ).toBe("1 unread");
});

it("speaks only nonzero counts and distinguishes unread from acknowledgment", () => {
  expect(feedBellLabel({ urgent: 0, important: 0, unread: 0 }, 0, false)).toBe("Feed");
  expect(feedBellLabel({ urgent: 0, important: 2, unread: 0 }, 1, false)).toBe(
    "Feed, 2 important to acknowledge, 1 unread",
  );
});

it("says a failing stream could not load instead of implying nothing is waiting", () => {
  expect(feedBellLabel({ urgent: 0, important: 0, unread: 0 }, 0, true)).toBe(
    "Feed, could not load",
  );
  expect(feedBellLabel({ urgent: 1, important: 0, unread: 0 }, 0, true)).toBe(
    "Feed, 1 urgent to acknowledge",
  );
});

it("marks a post made through a Post to feeds grant as from outside", () => {
  const author = { kind: "system", id: "Sam's agents" } as const;
  expect(feedPostSender({ author })).toBe("Sam's agents");
  expect(
    feedPostSender({ author, postedThrough: { kind: "feed-grant", name: "Sam's agents" } }),
  ).toBe("Outside · Sam's agents · feed grant");
  const weave = { kind: "system", id: "weave" } as const;
  expect(feedPostSender({ author: weave, origin: "outside" })).toBe("Outside · weave");
  expect(
    feedPostSender({
      author: { kind: "system", id: "weave\n\u202e from here" },
      origin: "outside",
    }),
  ).toBe("Outside · weave from here");
  expect(feedPostSender({ author: weave, origin: "here" })).toBe("weave");
  // Stored before origins were kept: it neither passes for Weavewing nor counts as outside.
  expect(feedPostSender({ author: weave })).toBe("Unknown sender");
});

it.each([
  { origin: "here", expected: "Your reminder" },
  { origin: undefined, expected: "Unknown sender" },
  { origin: "outside", expected: "Outside · bookmark:5ba6c1f0" },
] as const)("names a due reminder only on a post from here: $origin", ({ origin, expected }) => {
  const author = { kind: "system", id: "bookmark:5ba6c1f0" } as const;
  expect(feedPostSender({ author, ...(origin === undefined ? {} : { origin }) })).toBe(expected);
});

it("labels a folded report with its count and last time, adding the date once it is another day", () => {
  const createdAt = "2026-12-01T09:00:00";
  const at = (value: string) =>
    new Date(value).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  expect(feedPostRepeatLabel({ createdAt })).toBeNull();
  expect(
    feedPostRepeatLabel({
      createdAt,
      repeat: { occurrences: 3, lastSeenAt: "2026-12-01T10:15:00" },
    }),
  ).toBe(`Posted 3 times, last ${at("2026-12-01T10:15:00")}`);
  expect(
    feedPostRepeatLabel({
      createdAt,
      repeat: { occurrences: 2, lastSeenAt: "2026-12-02T08:00:00" },
    }),
  ).toBe(
    `Posted 2 times, last ${new Date("2026-12-02T08:00:00").toLocaleDateString()} ${at("2026-12-02T08:00:00")}`,
  );
});
