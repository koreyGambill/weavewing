import { EnvironmentId } from "@weave/contracts";
import { expect, it } from "vite-plus/test";
import {
  feedAnswerPreview,
  feedAuthorName,
  feedAuthorThread,
  feedBellLabel,
  feedDayLabel,
  feedPostRepeatLabel,
  feedPostSender,
  feedRefusedText,
  feedTakenText,
  offlineFeedText,
} from "./feedLabels";

it("speaks only nonzero counts and distinguishes unread from acknowledgment", () => {
  expect(feedBellLabel({ urgent: 0, important: 0, unread: 0, legacyUnread: 0 }, false)).toBe(
    "Channels",
  );
  expect(feedBellLabel({ urgent: 0, important: 2, unread: 1, legacyUnread: 0 }, false)).toBe(
    "Channels, 2 important to acknowledge, 1 unread",
  );
});

it("says a failing stream could not load instead of implying nothing is waiting", () => {
  expect(feedBellLabel({ urgent: 0, important: 0, unread: 0, legacyUnread: 0 }, true)).toBe(
    "Channels, could not load",
  );
  expect(feedBellLabel({ urgent: 1, important: 0, unread: 0, legacyUnread: 0 }, true)).toBe(
    "Channels, 1 urgent to acknowledge",
  );
});

const offlineFeed = (urgent: number, important: number, unread: number) => ({
  environmentId: EnvironmentId.make("acme"),
  label: "acme",
  lastKnown: { urgent, important, unread, legacyUnread: 0 },
});

it("says that an offline computer's counts are the last known ones", () => {
  const one = offlineFeed(1, 0, 0);
  expect(feedBellLabel(one.lastKnown, false, [one])).toBe(
    "Channels, 1 urgent to acknowledge, last known counts from acme, offline now",
  );
  expect(
    feedBellLabel({ urgent: 0, important: 0, unread: 0, legacyUnread: 0 }, false, [
      { ...one, lastKnown: null },
    ]),
  ).toBe("Channels, can't reach acme");
});

it.each([
  [offlineFeed(1, 0, 4), " 1 urgent alert was waiting when the connection was lost."],
  [
    offlineFeed(2, 1, 0),
    " 2 urgent alerts and 1 important post were waiting when the connection was lost.",
  ],
  [offlineFeed(0, 0, 3), " 3 unread posts were waiting when the connection was lost."],
  [offlineFeed(0, 0, 0), " Nothing was waiting when the connection was lost."],
  [{ ...offlineFeed(0, 0, 0), lastKnown: null }, ""],
])("says what an unreachable Feed last asked for: %j", (feed, waiting) => {
  expect(offlineFeedText(feed)).toBe(`Can't reach acme.${waiting}`);
});

it("marks a post made through a Post to feeds grant as from outside", () => {
  const author = { kind: "system", id: "Sam's agents" } as const;
  expect(feedPostSender({ author })).toBe("Sam's agents");
  expect(
    feedPostSender({ author, postedThrough: { kind: "feed-grant", name: "Sam's agents" } }),
  ).toBe("Outside · Sam's agents · channel grant");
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

it("names the day of a post by how long ago it was", () => {
  const now = new Date(2026, 0, 2, 0, 5);
  const label = (...day: [number, number, number, number]) =>
    feedDayLabel(new Date(...day).toISOString(), now);
  expect(label(2026, 0, 2, 0)).toBe("Today");
  expect(label(2026, 0, 1, 23)).toBe("Yesterday");
  expect(label(2025, 11, 30, 9)).toBe("Tue, Dec 30, 2025");
});

it("names an agent by its thread, the user as You, and what came from outside as such", () => {
  const agent = { author: { kind: "agent", id: "agent:mcp:1" }, origin: "here" } as const;
  expect(feedAuthorThread(agent.author)).toBe("mcp:1");
  expect(feedAuthorName(agent, "Plan the budget")).toBe("Plan the budget");
  expect(feedAuthorName(agent, undefined)).toBe("An agent");
  expect(feedAuthorName({ ...agent, origin: "outside" }, "Plan the budget")).toBe(
    "Outside · Plan the budget",
  );
  const user = { author: { kind: "user", id: "local-user" }, origin: "here" } as const;
  expect(feedAuthorName(user, undefined)).toBe("You");
});

it("says who took a post, who got it from there and who was not woken", () => {
  expect(feedTakenText("Plan the budget", undefined)).toBe("Plan the budget took this.");
  expect(feedTakenText("Plan the budget", null)).toBe(
    "Plan the budget took this and passed it to a deleted thread.",
  );
  expect(feedRefusedText("Plan the budget")).toBe(
    "Didn’t wake Plan the budget: its permissions are wider than this agent’s.",
  );
});

it("shortens an answer to plain text", () => {
  for (const [body, text] of [
    ["**187.70** is left, *not* 600.00.", "187.70 is left, not 600.00."],
    ["## Left\n\n- Food: `187.70`\n- Home: -40.00", "Left Food: 187.70 Home: -40.00"],
    [
      "See [the report](https://example.test/a) and snake_case, 3 * 4",
      "See the report and snake_case, 3 * 4",
    ],
    ["> Quoted\n1. One", "Quoted One"],
  ] as const)
    expect(feedAnswerPreview(body)).toBe(text);
  expect(feedAnswerPreview("word ".repeat(1_000)).length).toBeLessThan(500);
});
