import {
  ProjectId,
  ThreadId,
  type Decision,
  type DecisionOverview,
  type DecisionScope,
  type ThreadRecordEntry,
} from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  formatDecisionExactTime,
  formatDecisionTime,
  formatDecisionUntil,
  groupByReach,
  historyBadge,
  newThreadLeftOut,
  newThreadSize,
  overridesHeadline,
  overridesSummary,
  reconcileInForce,
  restoreOffer,
  retireChanges,
  splitByDuration,
  withdrawHelp,
  withdrawnNote,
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

describe("withdrawnNote", () => {
  it("says an override ended, and anything else was withdrawn", () => {
    expect(withdrawnNote({ kind: "thread", threadCount: 1 }, true)).toBe(
      "Ended just now. This thread drops it from its next turn.",
    );
    expect(withdrawnNote({ kind: "project", threadCount: 7 })).toBe(
      "Withdrawn just now. The 7 threads it reached drop it from their next turn.",
    );
  });
});

describe("retireChanges and reconcileInForce", () => {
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
  const shown = (
    inForce: ReadonlyArray<Decision>,
    dataUpdatedAt: number,
    changes: Record<string, typeof withdrawnHere>,
  ) => {
    const result = reconcileInForce(inForce, retireChanges(inForce, dataUpdatedAt, changes));
    return { rows: result.rows.map(({ id }) => id), withdrawn: [...result.withdrawn] };
  };

  it("keeps a row withdrawn here in place, once, after the server stops listing it", () => {
    expect(shown([listed], 500, { "D-12": withdrawnHere })).toEqual({
      rows: ["D-12"],
      withdrawn: ["D-12"],
    });
    expect(shown([], 1_500, { "D-12": withdrawnHere })).toEqual({
      rows: ["D-12"],
      withdrawn: ["D-12"],
    });
  });

  it("retires a withdraw once the server lists a newer copy in force", () => {
    const restoredElsewhere = decision(12, project, at(T2));
    expect(retireChanges([restoredElsewhere], 3_000, { "D-12": withdrawnHere })).toEqual({});
    expect(shown([restoredElsewhere], 3_000, { "D-12": withdrawnHere })).toEqual({
      rows: ["D-12"],
      withdrawn: [],
    });
  });

  it("shows an undone row from the Undo's result until a later overview retires it", () => {
    expect(shown([], 1_500, { "D-12": restoredHere })).toEqual({
      rows: ["D-12"],
      withdrawn: [],
    });
    expect(retireChanges([], 2_500, { "D-12": restoredHere })).toEqual({});
    expect(shown([listed], 2_500, { "D-12": restoredHere })).toEqual({
      rows: ["D-12"],
      withdrawn: [],
    });
  });

  it("keeps an undone row when a stale overview arrives in the Undo's millisecond", () => {
    expect(shown([], restoredHere.at, { "D-12": restoredHere })).toEqual({
      rows: ["D-12"],
      withdrawn: [],
    });
  });

  it("retires an Undo as soon as the server lists it at least as new, in any millisecond", () => {
    const restored = decision(12, project, at(T2));
    expect(retireChanges([restored], restoredHere.at, { "D-12": restoredHere })).toEqual({});
    expect(retireChanges([restored], restoredHere.at - 1, { "D-12": restoredHere })).toEqual({});
    expect(retireChanges([listed], restoredHere.at, { "D-12": restoredHere })).toEqual({
      "D-12": restoredHere,
    });
  });

  it("returns the same changes when nothing retires", () => {
    const changes = { "D-12": withdrawnHere };
    expect(retireChanges([], 1_500, changes)).toBe(changes);
  });
});

const dated = { expiry: { kind: "date", at: "2026-12-20T00:00:00.000Z" } } as const;
const entry = (threadId: ThreadId, until?: string) =>
  ({
    kind: "instruction",
    threadId,
    ...(until === undefined ? {} : { until }),
  }) as ThreadRecordEntry;

describe("splitByDuration", () => {
  it("puts guidance with an end date in overrides and guidance without one in permanent", () => {
    const temporary = decision(1, project, dated);
    const standing = decision(2, project);
    const ending = entry(here, "2026-12-20T00:00:00.000Z");
    const open = entry(here);
    expect(splitByDuration([temporary, standing], [ending, open])).toEqual({
      overrides: { rows: [temporary], records: [ending] },
      permanent: { rows: [standing], records: [open] },
    });
  });
});

describe("overridesSummary", () => {
  it("counts only overrides, received ones, and every proposal", () => {
    const summary = overridesSummary(
      [
        decision(1, project, { ...dated, source: { threadId: other } }),
        decision(2, project, dated),
        decision(3, project),
      ],
      {
        awaiting: ["D-4"],
        record: {
          inForce: [entry(here, "2026-12-20T00:00:00.000Z"), entry(other), entry(here)],
          proposed: [entry(here)],
        },
      },
      here,
    );
    expect(summary).toEqual({ total: 3, fromOtherThreads: 1, awaiting: 2 });
    expect(overridesHeadline(summary)).toBe("3 overrides apply");
    expect(overridesHeadline({ total: 1 })).toBe("1 override applies");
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
    expect(formatDecisionTime(at(2026, 11, 10, 13, 45), now, undefined)).toBe("now");
    expect(formatDecisionTime(at(2026, 11, 10, 13, 5), now, undefined)).toBe("40m");
    expect(formatDecisionTime(at(2026, 11, 10, 11, 30), now, undefined)).toBe("2h");
    expect(formatDecisionTime(at(2026, 11, 9, 16, 40), now, undefined)).toBe("Yesterday");
    expect(formatDecisionTime(at(2026, 11, 8, 10, 14), now, undefined)).toBe("Tue");
    expect(formatDecisionTime(at(2026, 11, 2, 9, 31), now, undefined)).toBe("2 Dec");
    expect(formatDecisionTime(at(2025, 10, 3, 15, 2), now, undefined)).toBe("3 Nov 2025");
  });

  it("reads minutes across midnight rather than Yesterday", () => {
    const justAfterMidnight = new Date(2026, 11, 10, 0, 10).getTime();
    expect(formatDecisionTime(at(2026, 11, 9, 23, 30), justAfterMidnight, undefined)).toBe("40m");
  });

  it("reads expiry as a short date, and until replaced as such", () => {
    const decided = at(2026, 11, 10, 13, 5);
    expect(formatDecisionUntil({ kind: "replaced" }, decided, undefined)).toBe("Until replaced");
    expect(
      formatDecisionUntil({ kind: "date", at: at(2026, 11, 24, 0, 0) }, decided, undefined),
    ).toBe("Until 24 Dec");
    expect(
      formatDecisionUntil({ kind: "date", at: at(2027, 0, 5, 0, 0) }, decided, undefined),
    ).toBe("Until 5 Jan 2027");
  });

  it("counts days and dates in the time zone it is given", () => {
    // 23:30 UTC on 23 Dec is already 24 Dec in Tokyo, whatever zone the test runs in.
    const lateUtc = "2026-12-23T23:30:00.000Z";
    const nextUtcNoon = Date.parse("2026-12-24T12:00:00.000Z");
    expect(formatDecisionTime(lateUtc, nextUtcNoon, "UTC")).toBe("Yesterday");
    expect(formatDecisionTime(lateUtc, nextUtcNoon, "Asia/Tokyo")).toBe("12h");
    expect(formatDecisionUntil({ kind: "date", at: lateUtc }, lateUtc, "UTC")).toBe("Until 23 Dec");
    expect(formatDecisionUntil({ kind: "date", at: lateUtc }, lateUtc, "Asia/Tokyo")).toBe(
      "Until 24 Dec",
    );
    expect(formatDecisionExactTime(lateUtc, "UTC")).toBe("Wed, 23 Dec 2026, 23:30 UTC");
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

describe("restoreOffer", () => {
  const now = Date.parse("2026-12-10T00:00:00.000Z");
  const withdrawn = {
    state: "withdrawn" as const,
    scope: project,
    expiry: { kind: "replaced" as const },
  };

  it("offers Restore on a withdrawn decision, naming the reach it returns to", () => {
    expect(restoreOffer(withdrawn, now)).toEqual({
      kind: "available",
      help: "Put it back in force for project Checkout service, with the same wording, scope and end date. Threads it reaches receive it from their next turn.",
    });
  });

  it("offers nothing on a decision that was not withdrawn", () => {
    expect(restoreOffer({ ...withdrawn, state: "confirmed" }, now)).toEqual({ kind: "none" });
    expect(restoreOffer({ ...withdrawn, state: "discarded" }, now)).toEqual({ kind: "none" });
  });

  it("says why a withdrawn decision past its end date can't be restored", () => {
    expect(
      restoreOffer({ ...withdrawn, expiry: { kind: "date", at: "2026-12-09T00:00:00.000Z" } }, now),
    ).toEqual({ kind: "blocked", reason: "Can't restore: its end date has passed." });
    expect(
      restoreOffer({ ...withdrawn, expiry: { kind: "date", at: "2026-12-11T00:00:00.000Z" } }, now)
        .kind,
    ).toBe("available");
  });
});
