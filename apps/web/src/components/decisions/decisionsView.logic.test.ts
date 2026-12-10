import {
  ProjectId,
  ThreadId,
  type Decision,
  type DecisionOverview,
  type DecisionScope,
} from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  formatDecisionTime,
  formatDecisionUntil,
  groupByReach,
  historyBadge,
  inForceSummary,
  newThreadLeftOut,
  newThreadSize,
  reconcileInForce,
  withdrawHelp,
} from "./decisionsView.logic";

const here = ThreadId.make("here");
const other = ThreadId.make("other");
const project: DecisionScope = {
  kind: "project",
  projectId: ProjectId.make("project"),
  label: "Checkout service",
};

const decision = (
  number: number,
  scope: DecisionScope,
  overrides: Partial<Decision> = {},
): Decision => ({
  id: `D-${number}`,
  text: `Decision ${number}`,
  scope,
  expiry: { kind: "replaced" },
  source: { threadId: here },
  state: "confirmed",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  ...overrides,
});

const overview = (fields: Partial<DecisionOverview>): DecisionOverview => ({
  inForce: [],
  awaiting: [],
  scopes: [
    { scope: { kind: "thread" }, threadCount: 1 },
    { scope: project, threadCount: 7 },
    { scope: { kind: "everywhere" }, threadCount: 23 },
  ],
  sources: [],
  newThread: { text: "", bytes: 0, maxBytes: 2_000, estimatedTokens: 0, shown: [] },
  ...fields,
});

const scopes = overview({}).scopes;

describe("groupByReach", () => {
  it("groups narrowest first, newest first within a group, and drops empty groups", () => {
    const groups = groupByReach(
      [
        decision(4, { kind: "everywhere" }, { source: { threadId: other } }),
        decision(12, project, { source: { threadId: other } }),
        decision(19, project),
        decision(21, { kind: "thread" }),
        decision(23, { kind: "thread" }),
      ],
      scopes,
    );
    expect(
      groups.map(({ label, reach, decisions }) => [label, reach, decisions.map(({ id }) => id)]),
    ).toEqual([
      ["This thread", "only here", ["D-23", "D-21"]],
      ["Project Checkout service", "reaches 7 threads", ["D-19", "D-12"]],
      ["Everywhere", "reaches all 23 threads", ["D-4"]],
    ]);
    expect(groupByReach([decision(2, project)], scopes).map(({ kind }) => kind)).toEqual([
      "project",
    ]);
  });

  it("strips invisible characters from a project's name", () => {
    const hidden: DecisionScope = { ...project, label: "Check\u200bout\u202e" };
    expect(groupByReach([decision(2, hidden)], [{ scope: hidden, threadCount: 2 }])[0]?.label).toBe(
      "Project Checkout",
    );
  });

  it("says how far Withdraw reaches", () => {
    const [group] = groupByReach([decision(1, project)], scopes);
    expect(withdrawHelp(group!)).toBe(
      "Stop applying it in the 7 threads of Checkout service, from each one's next turn.",
    );
  });
});

const at = (iso: string) => ({ updatedAt: iso });
const T0 = "2026-12-10T10:00:00.000Z";
const T1 = "2026-12-10T10:01:00.000Z";
const T2 = "2026-12-10T10:02:00.000Z";

describe("reconcileInForce", () => {
  const listed = decision(12, project, at(T0));
  const withdrawnHere = {
    decision: decision(12, project, { state: "withdrawn", ...at(T1) }),
    withdrawn: true,
    at: 1_000,
  };
  const restoredHere = {
    decision: decision(12, project, at(T2)),
    withdrawn: false,
    at: 2_000,
  };
  const ids = (result: ReturnType<typeof reconcileInForce>) => ({
    rows: result.rows.map(({ id }) => id),
    withdrawn: [...result.withdrawn],
  });

  it("keeps a row withdrawn here in place, once, after the server stops listing it", () => {
    expect(ids(reconcileInForce([listed], 500, { "D-12": withdrawnHere }))).toEqual({
      rows: ["D-12"],
      withdrawn: ["D-12"],
    });
    expect(ids(reconcileInForce([], 1_500, { "D-12": withdrawnHere }))).toEqual({
      rows: ["D-12"],
      withdrawn: ["D-12"],
    });
  });

  it("shows a row as in force again once the server lists a newer copy", () => {
    const restoredElsewhere = decision(12, project, at(T2));
    expect(ids(reconcileInForce([restoredElsewhere], 3_000, { "D-12": withdrawnHere }))).toEqual({
      rows: ["D-12"],
      withdrawn: [],
    });
  });

  it("shows an undone row from the Undo's result until a later overview decides", () => {
    expect(ids(reconcileInForce([], 1_500, { "D-12": restoredHere }))).toEqual({
      rows: ["D-12"],
      withdrawn: [],
    });
    expect(ids(reconcileInForce([], 2_500, { "D-12": restoredHere }))).toEqual({
      rows: [],
      withdrawn: [],
    });
    expect(ids(reconcileInForce([listed], 2_500, { "D-12": restoredHere }))).toEqual({
      rows: ["D-12"],
      withdrawn: [],
    });
  });
});

describe("inForceSummary", () => {
  it("counts applying rows, received ones, and this thread's awaiting ones", () => {
    expect(
      inForceSummary(
        [decision(1, project, { source: { threadId: other } }), decision(2, project)],
        { awaiting: ["D-3"] },
        here,
      ),
    ).toEqual({ total: 2, fromOtherThreads: 1, awaiting: 1 });
  });
});

describe("historyBadge", () => {
  it("names every state and marks only confirmed as in force", () => {
    expect(
      (["confirmed", "withdrawn", "replaced", "expired", "awaiting"] as const).map((state) =>
        historyBadge({ state }),
      ),
    ).toEqual([
      { label: "In force", inForce: true },
      { label: "Withdrawn", inForce: false },
      { label: "Replaced", inForce: false },
      { label: "Expired", inForce: false },
      { label: "Awaiting you", inForce: false },
    ]);
  });
});

describe("formatDecisionTime", () => {
  const now = new Date(2026, 11, 10, 13, 45).getTime();
  const at = (...parts: [number, number, number, number, number]) =>
    new Date(...parts).toISOString();

  it("reads minutes and hours today, then Yesterday, a weekday and a short date", () => {
    expect(formatDecisionTime(at(2026, 11, 10, 13, 45), now, false)).toBe("now");
    expect(formatDecisionTime(at(2026, 11, 10, 13, 5), now, false)).toBe("40m");
    expect(formatDecisionTime(at(2026, 11, 10, 11, 30), now, false)).toBe("2h");
    expect(formatDecisionTime(at(2026, 11, 9, 16, 40), now, false)).toBe("Yesterday");
    expect(formatDecisionTime(at(2026, 11, 8, 10, 14), now, false)).toBe("Tue");
    expect(formatDecisionTime(at(2026, 11, 2, 9, 31), now, false)).toBe("2 Dec");
    expect(formatDecisionTime(at(2025, 10, 3, 15, 2), now, false)).toBe("3 Nov 2025");
  });

  it("reads minutes across midnight rather than Yesterday", () => {
    const justAfterMidnight = new Date(2026, 11, 10, 0, 10).getTime();
    expect(formatDecisionTime(at(2026, 11, 9, 23, 30), justAfterMidnight, false)).toBe("40m");
  });

  it("reads expiry as a short date, and until replaced as such", () => {
    const decided = at(2026, 11, 10, 13, 5);
    expect(formatDecisionUntil({ kind: "replaced" }, decided, false)).toBe("Until replaced");
    expect(formatDecisionUntil({ kind: "date", at: at(2026, 11, 24, 0, 0) }, decided, false)).toBe(
      "Until 24 Dec",
    );
    expect(formatDecisionUntil({ kind: "date", at: at(2027, 0, 5, 0, 0) }, decided, false)).toBe(
      "Until 5 Jan 2027",
    );
  });

  it("counts days and dates in UTC when the side tools show UTC", () => {
    // 01:00 UTC on 24 Dec is still 23 Dec in any zone west of UTC.
    const earlyUtc = "2026-12-24T01:00:00.000Z";
    const utcNoon = Date.parse("2026-12-24T12:00:00.000Z");
    expect(formatDecisionTime(earlyUtc, utcNoon, true)).toBe("11h");
    expect(formatDecisionTime("2026-12-02T01:00:00.000Z", utcNoon, true)).toBe("2 Dec");
    expect(formatDecisionUntil({ kind: "date", at: earlyUtc }, earlyUtc, true)).toBe(
      "Until 24 Dec",
    );
  });
});

describe("newThreadSize", () => {
  it("states bytes against the cap with a meter, then tokens", () => {
    expect(
      newThreadSize({
        text: "",
        bytes: 715,
        maxBytes: 2_000,
        estimatedTokens: 179,
        shown: ["D-4", "D-12", "D-18", "D-19"],
      }),
    ).toEqual({
      percent: 36,
      bytes: "715 of 2,000 bytes",
      tokens: "about 179 tokens",
      decisions: "4 decisions",
    });
    expect(
      newThreadSize({ text: "", bytes: 2_400, maxBytes: 2_000, estimatedTokens: 1, shown: [] })
        .percent,
    ).toBe(100);
  });
});

describe("newThreadLeftOut", () => {
  it("names one thread-only, awaiting and over-cap decision in the singular", () => {
    expect(
      newThreadLeftOut(
        overview({
          inForce: [decision(1, { kind: "thread" }), decision(2, project), decision(3, project)],
          awaiting: ["D-5"],
          newThread: { text: "", bytes: 0, maxBytes: 2_000, estimatedTokens: 0, shown: ["D-2"] },
        }),
      ),
    ).toEqual([
      "D-1 applies to this thread only.",
      "D-5 awaits your confirmation.",
      "D-3 doesn't fit under the size cap. Only a thread with Weave's decision tools is told to read the full list.",
    ]);
  });

  it("names several in the plural, and nothing when nothing is left out", () => {
    expect(
      newThreadLeftOut(
        overview({
          inForce: [decision(1, { kind: "thread" }), decision(2, { kind: "thread" })],
          awaiting: ["D-5", "D-6"],
        }),
      ),
    ).toEqual(["D-1, D-2 apply to this thread only.", "D-5, D-6 await your confirmation."]);
    expect(newThreadLeftOut(overview({}))).toEqual([]);
  });
});
