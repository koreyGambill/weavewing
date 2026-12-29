import {
  GroupId,
  type GoalEvidenceReport,
  type Group,
  type GroupHistoryPage,
} from "@weave/contracts";
import { expect, it } from "@effect/vitest";

import { goalMovedAt, goalNews } from "./goalNews.ts";

const hour = (at: number) => `2026-01-01T${String(at).padStart(2, "0")}:00:00.000Z`;
const SINCE = Date.parse(hour(9));
const goal = (fields: Partial<Group> = {}) =>
  ({
    id: GroupId.make("00000000-0000-4000-8000-000000000001"),
    name: "Payment page",
    kind: "goal",
    status: "active",
    notes: "",
    ...fields,
  }) as Group;

type Entry = GroupHistoryPage["entries"][number];
/** A report made at the given hour. */
const said = (
  at: number,
  summary: string,
  report: Partial<GoalEvidenceReport> = {},
  goalId = goal().id,
) =>
  ({
    sequence: at,
    occurredAt: hour(at),
    changes: [],
    evidence: { goalId, report: { kind: "implementation", summary, ...report } },
  }) as unknown as Entry;
/** `reports` come oldest first. */
const tell = (goalNow: Group, reports: Entry[] = [], failedAt: string | null = null) =>
  goalNews([{ goal: goalNow, failedAt }], reports.toReversed(), SINCE).map(
    ({ kind, text, sequence }) => [kind, text, sequence],
  );
const failure = { kind: "review", result: "failed" } as const;

it("tells the first sentence of the newest report since then, with its number", () => {
  const reports = [
    said(10, "First draft"),
    said(11, "The basket loads in 0.9 seconds now. Phones come next.\nDetails"),
  ];
  expect(tell(goal(), reports)).toEqual([["progress", "The basket loads in 0.9 seconds now.", 11]]);
  expect(tell(goal())).toEqual([]);
});

it.each([
  "Both commits need fixes before landing.",
  "Second review rejects bc56ec98b0 on report delivery and turn settlement.",
  "Installed at 00:22 on 25 December and verified by the installer.",
  "The label follow-up is merged with the fifth batch",
  "Reviewed.",
  "",
])("says nothing itself where a report tells only of the process: %s", (summary) => {
  expect(tell(goal(), [said(10, summary)])).toEqual([["progress", null, 10]]);
});

it.each([
  "Installed since noon: a closed turn no longer stops the chat from following.",
  "If this ships, a merged list can lose its last row",
  "Reports are now merged into one message, so you read less.",
])("keeps a sentence that says what is different: %s", (summary) => {
  expect(tell(goal(), [said(10, summary)])[0]![1]).toBe(summary);
});

it("says that something works only once it is delivered or the goal is done", () => {
  const built = said(10, "Guests can pay", { result: "passed" });
  expect(tell(goal(), [built])[0]![0]).toBe("progress");
  const live = said(11, "It is live", { kind: "install", result: "passed" });
  expect(tell(goal(), [built, live])).toEqual([["works", "It is live", 11]]);
  const partly = said(11, "Half is live", { kind: "install", result: "partial" });
  expect(tell(goal(), [built, partly])[0]![0]).toBe("progress");
  expect(tell(goal({ status: "done", statusChangedAt: hour(11) }), [built])).toEqual([
    ["works", "Guests can pay", 10],
  ]);
});

it("tells a failure only until something was built or checked again after it", () => {
  const failed = said(10, "Cards leak", failure);
  const wrong = [["wrong", "Cards leak", 10]];
  expect(tell(goal(), [failed])).toEqual(wrong);
  // Work that changes nothing does not overtake it.
  expect(tell(goal(), [failed, said(11, "Three ideas", { kind: "design" })])).toEqual(wrong);

  const built = said(11, "The log keeps no cards");
  const now = [["progress", "The log keeps no cards", 11]];
  expect(tell(goal(), [failed, built])).toEqual(now);
  const again = { kind: "review", result: "passed" } as const;
  expect(tell(goal(), [failed, said(11, "Checked again", again)])[0]![0]).toBe("progress");
  const broken = said(11, "The build broke", { result: "failed" });
  expect(tell(goal(), [failed, broken])).toEqual([["wrong", "The build broke", 11]]);
  const partly = said(11, "Half is done", { result: "partial" });
  expect(tell(goal(), [failed, partly])).toEqual(wrong);
});

it("keeps a failure when what went well since then is about something else", () => {
  const card = said(10, "Cards leak", { ...failure, subject: "Card security" });
  const wrong = [["wrong", "Cards leak", 10]];
  const good = (subject?: string) =>
    said(11, "Fine", { kind: "review", result: "passed", ...(subject ? { subject } : {}) });
  expect(tell(goal(), [card, good("Layout")])).toEqual(wrong);
  expect(tell(goal(), [card, said(11, "Built", { subject: "Layout" })])).toEqual(wrong);
  expect(tell(goal(), [card, good("card security ")])[0]![0]).toBe("progress");
  expect(tell(goal(), [card, good()])[0]![0]).toBe("progress");
});

it("tells of a failure after a goal was done, not of one before", () => {
  const done = goal({ status: "done", statusChangedAt: hour(11) });
  const release = said(12, "Released", { kind: "release", result: "passed", subject: "Release" });
  const install = said(13, "It does not start", {
    kind: "install",
    result: "failed",
    subject: "Install",
  });
  expect(tell(done, [release, install])).toEqual([["wrong", "It does not start", 13]]);
  expect(tell(done, [said(10, "Cards leak", failure), release])[0]![0]).toBe("works");
});

it("tells of a stop by an error only while nothing was reported after it", () => {
  const stopped = [["wrong", "The work stopped with an error.", null]];
  expect(tell(goal(), [said(10, "Halfway")], hour(11))).toEqual(stopped);
  expect(tell(goal(), [said(10, "Halfway"), said(12, "Goes on")], hour(11))[0]![1]).toBe("Goes on");
  expect(tell(goal(), [], hour(8))).toEqual([]);
});

it("calls a goal stuck only when it is blocked or paused, and says why", () => {
  const paused = {
    status: "paused",
    statusReason: "Waits for the new logo",
    statusChangedAt: hour(10),
  } as const;
  expect(tell(goal(paused), [said(10, "Halfway")])).toEqual([
    ["stuck", "Waits for the new logo", null],
  ]);
  expect(tell(goal({ statusChangedAt: hour(10) }))).toEqual([]);
});

it("tells of a dropped goal and of one that no longer holds", () => {
  const notes = "Only 2 of 40 shops asked for it.";
  expect(tell(goal({ status: "dropped", statusChangedAt: hour(10), notes }))).toEqual([
    ["dropped", notes, null],
  ]);
  expect(tell(goal({ status: "dropped", statusChangedAt: hour(8), notes }))).toEqual([]);
  const keepChecking = {
    state: "wrong",
    answers: [{ verdict: "wrong", at: hour(10), sentence: "The page is slow again." }],
  } as unknown as NonNullable<Group["keepChecking"]>;
  const broken = goal({ status: "done", statusChangedAt: hour(1), keepChecking });
  expect(goalMovedAt(broken)).toBe(Date.parse(hour(10)));
  expect(tell(broken)).toEqual([["wrong", "The page is slow again.", null]]);
});

it("names a goal whose reports could not be read", () => {
  expect(tell(goal({ reportedAt: hour(10) }))).toEqual([["progress", null, null]]);
  expect(tell(goal({ reportedAt: hour(8) }))).toEqual([]);
  const done = (at: number) =>
    goal({ reportedAt: hour(10), status: "done", statusChangedAt: hour(at) });
  expect(tell(done(11))).toEqual([["works", null, null]]);
  // It may tell of a failure.
  expect(tell(done(9))).toEqual([["progress", null, null]]);
});

it("puts what needs a look first, and the newest first within that", () => {
  const id = (n: number) => GroupId.make(`00000000-0000-4000-8000-00000000000${n}`);
  const news = goalNews(
    [
      { goal: goal({ id: id(1), name: "A" }) },
      { goal: goal({ id: id(2), name: "B" }) },
      { goal: goal({ id: id(3), name: "D" }) },
    ],
    [
      said(12, "Newer", {}, id(2)),
      said(11, "Broken", failure, id(3)),
      said(10, "Older", {}, id(1)),
    ],
    SINCE,
  );
  expect(news.map(({ goal: { name } }) => name)).toEqual(["D", "B", "A"]);
  expect(goalMovedAt(goal({ reportedAt: hour(10), statusChangedAt: hour(8) }))).toBe(
    Date.parse(hour(10)),
  );
  expect(goalMovedAt(goal())).toBe(-Infinity);
});
