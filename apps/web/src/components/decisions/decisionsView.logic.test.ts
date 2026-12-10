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
  history: [],
  scopes: [
    { scope: { kind: "thread" }, threadCount: 1 },
    { scope: project, threadCount: 7 },
    { scope: { kind: "everywhere" }, threadCount: 23 },
  ],
  sources: [],
  newThread: { text: "", bytes: 0, maxBytes: 2_000, estimatedTokens: 0, shown: [] },
  ...fields,
});

describe("groupByReach", () => {
  it("groups narrowest first, newest first within a group, and drops empty groups", () => {
    const groups = groupByReach(
      overview({
        inForce: [
          decision(4, { kind: "everywhere" }, { source: { threadId: other } }),
          decision(12, project, { source: { threadId: other } }),
          decision(19, project),
          decision(21, { kind: "thread" }),
          decision(23, { kind: "thread" }),
        ],
      }),
    );
    expect(
      groups.map(({ label, reach, decisions }) => [label, reach, decisions.map(({ id }) => id)]),
    ).toEqual([
      ["This thread", "only here", ["D-23", "D-21"]],
      ["Project Checkout service", "reaches 7 threads", ["D-19", "D-12"]],
      ["Everywhere", "reaches all 23 threads", ["D-4"]],
    ]);
    expect(
      groupByReach(overview({ inForce: [decision(2, project)] })).map(({ kind }) => kind),
    ).toEqual(["project"]);
  });

  it("keeps a row withdrawn here in its place, and lists a row once when the server has it too", () => {
    const withdrawn = decision(12, project, { state: "withdrawn" });
    const groups = groupByReach(overview({ inForce: [decision(19, project)] }), [withdrawn]);
    expect(groups[0]?.decisions.map(({ id }) => id)).toEqual(["D-19", "D-12"]);
    const listed = groupByReach(overview({ inForce: [decision(12, project)] }), [withdrawn]);
    expect(listed[0]?.decisions).toEqual([decision(12, project)]);
  });

  it("says how far Withdraw reaches", () => {
    const [group] = groupByReach(overview({ inForce: [decision(1, project)] }));
    expect(withdrawHelp(group!)).toBe(
      "Stop applying it in the 7 threads of Checkout service, from each one's next turn.",
    );
  });
});

describe("inForceSummary", () => {
  it("counts received decisions and this thread's awaiting ones only", () => {
    expect(
      inForceSummary(
        overview({
          inForce: [decision(1, project, { source: { threadId: other } }), decision(2, project)],
          history: [
            decision(3, { kind: "thread" }, { state: "awaiting" }),
            decision(4, project, { state: "awaiting", source: { threadId: other } }),
          ],
        }),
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
    expect(formatDecisionTime(at(2026, 11, 10, 13, 45), now)).toBe("now");
    expect(formatDecisionTime(at(2026, 11, 10, 13, 5), now)).toBe("40m");
    expect(formatDecisionTime(at(2026, 11, 10, 11, 30), now)).toBe("2h");
    expect(formatDecisionTime(at(2026, 11, 9, 16, 40), now)).toBe("Yesterday");
    expect(formatDecisionTime(at(2026, 11, 8, 10, 14), now)).toBe("Tue");
    expect(formatDecisionTime(at(2026, 11, 2, 9, 31), now)).toBe("2 Dec");
    expect(formatDecisionTime(at(2025, 10, 3, 15, 2), now)).toBe("3 Nov 2025");
  });

  it("reads minutes across midnight rather than Yesterday", () => {
    const justAfterMidnight = new Date(2026, 11, 10, 0, 10).getTime();
    expect(formatDecisionTime(at(2026, 11, 9, 23, 30), justAfterMidnight)).toBe("40m");
  });

  it("reads expiry as a short date, and until replaced as such", () => {
    const decided = at(2026, 11, 10, 13, 5);
    expect(formatDecisionUntil({ kind: "replaced" }, decided)).toBe("Until replaced");
    expect(formatDecisionUntil({ kind: "date", at: at(2026, 11, 24, 0, 0) }, decided)).toBe(
      "Until 24 Dec",
    );
    expect(formatDecisionUntil({ kind: "date", at: at(2027, 0, 5, 0, 0) }, decided)).toBe(
      "Until 5 Jan 2027",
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
  it("names thread-only, awaiting and over-cap decisions", () => {
    expect(
      newThreadLeftOut(
        overview({
          inForce: [decision(1, { kind: "thread" }), decision(2, project), decision(3, project)],
          history: [decision(5, { kind: "thread" }, { state: "awaiting" })],
          newThread: { text: "", bytes: 0, maxBytes: 2_000, estimatedTokens: 0, shown: ["D-2"] },
        }),
        here,
      ),
    ).toEqual({ threadOnly: ["D-1"], awaiting: ["D-5"], overCap: ["D-3"] });
  });
});
