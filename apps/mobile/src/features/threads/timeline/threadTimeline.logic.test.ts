import { ThreadId, type ThreadTimeline } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { layoutTimeline, summarizeTimeline } from "./threadTimeline.logic";

type Lane = ThreadTimeline["lanes"][number];
type Run = ThreadTimeline["runs"][number];

const lane = (id: string, parent: number | null, overrides: Partial<Lane> = {}): Lane => ({
  threadId: ThreadId.make(id),
  parent,
  depth: parent === null ? 0 : 1,
  title: id,
  relation: parent === null ? "self" : "delegate",
  ...overrides,
});

const run = (
  laneIndex: number,
  startedAt: number,
  durationMs: number | null,
  ordinal = 1,
): Run => ({
  lane: laneIndex,
  ordinal,
  status: durationMs === null ? "running" : "completed",
  model: 0,
  startedAt,
  queuedMs: 0,
  durationMs,
});

function timeline(lanes: Lane[], runs: Run[], overrides: Partial<ThreadTimeline> = {}) {
  return {
    threadId: ThreadId.make("root"),
    lanes,
    models: ["gpt-5"],
    runs,
    totals: {
      runs: runs.length,
      firstStartedAt: runs[0]?.startedAt ?? null,
      lastCompletedAt: null,
      finishedMs: 0,
      finishedMsByModel: [],
    },
    ...overrides,
  } satisfies ThreadTimeline;
}

describe("layoutTimeline", () => {
  it("draws every lane on one scale so overlapping runs overlap", () => {
    const layout = layoutTimeline(
      timeline([lane("root", null), lane("child", 0)], [run(0, 1000, 1000), run(1, 1500, 1000)]),
      5000,
    );
    expect(layout.start).toBe(1000);
    expect(layout.end).toBe(2500);
    const [root, child] = layout.lanes;
    expect(root?.bars[0]).toMatchObject({ left: 0, width: (1000 / 1500) * 100 });
    expect(child?.bars[0]?.left).toBeCloseTo((500 / 1500) * 100);
    expect(child?.indent).toBe(1);
  });

  it("orders lanes depth-first with siblings by their subtree's first run", () => {
    const layout = layoutTimeline(
      timeline(
        [lane("root", null), lane("late", 0), lane("early", 0), lane("grandchild", 1)],
        [run(1, 3000, 10), run(2, 2000, 10), run(3, 1000, 10)],
      ),
      5000,
    );
    expect(layout.lanes.map((entry) => entry.threadId)).toEqual([
      "root",
      "late",
      "grandchild",
      "early",
    ]);
  });

  it("extends an open run to now and lists runs newest first", () => {
    const layout = layoutTimeline(
      timeline([lane("root", null)], [run(0, 1000, 500, 1), run(0, 2000, null, 2)]),
      4000,
    );
    expect(layout.end).toBe(4000);
    expect(layout.lanes[0]?.bars[1]).toMatchObject({ open: true });
    expect(layout.lanes[0]?.runs.map((entry) => entry.ordinal)).toEqual([2, 1]);
  });

  it("skips runs and parents outside the answer's indexes without throwing", () => {
    const layout = layoutTimeline(
      timeline(
        [lane("root", null), lane("orphan", 9), lane("looped", 3), lane("loop", 2)],
        [
          run(0, 1000, 10),
          run(1, 1100, 10),
          run(7, 1200, 10),
          { ...run(0, 1300, 10), model: 4 },
          run(3, 1400, 10),
        ],
      ),
      5000,
    );
    expect(layout.lanes.map((entry) => [entry.threadId, entry.indent])).toEqual([
      ["root", 0],
      ["orphan", 0],
      ["looped", 0],
      ["loop", 1],
    ]);
    expect(layout.lanes[0]?.runs[0]?.model).toBeNull();
    expect(layout.undrawnRuns).toBe(1);
  });

  it("keeps the requested thread and the most recently active lanes past the cap", () => {
    const layout = layoutTimeline(
      timeline(
        [lane("root", null), lane("a", 0), lane("b", 0), lane("c", 0)],
        [run(1, 1000, 10), run(2, 2000, 10), run(3, 3000, 10)],
      ),
      5000,
      3,
    );
    expect(layout.lanes.map((entry) => entry.threadId)).toEqual(["root", "b", "c"]);
    expect(layout.hiddenLanes).toBe(1);
  });

  it("counts runs past the server cap as not drawn", () => {
    const base = timeline([lane("root", null)], [run(0, 1000, 10)]);
    const layout = layoutTimeline({ ...base, totals: { ...base.totals, runs: 1001 } }, 5000);
    expect(layout.undrawnRuns).toBe(1000);
  });

  it("enforces the lane cap even when malformed parents are treated as roots", () => {
    const layout = layoutTimeline(
      timeline(
        [lane("root", null), lane("a", 9), lane("b", 9), lane("c", 9)],
        [run(1, 1000, 10), run(2, 2000, 10), run(3, 3000, 10)],
      ),
      5000,
      2,
    );
    expect(layout.lanes.map((entry) => entry.threadId)).toEqual(["root", "c"]);
    expect(layout.hiddenLanes).toBe(2);
  });
});

describe("summarizeTimeline", () => {
  it("adds open runs to the finished totals up to now", () => {
    const base = timeline([lane("root", null)], [run(0, 1000, null)]);
    const summary = summarizeTimeline(
      {
        ...base,
        totals: {
          runs: 3,
          firstStartedAt: 0,
          lastCompletedAt: 900,
          finishedMs: 800,
          finishedMsByModel: [{ model: "gpt-5", ms: 800 }],
        },
      },
      3000,
    );
    expect(summary).toEqual({
      wallMs: 3000,
      agentMs: 2800,
      runs: 3,
      models: [{ model: "gpt-5", ms: 2800 }],
    });
  });

  it("clamps the wall total to the latest open run's start", () => {
    const base = timeline([lane("root", null)], [run(0, 1000, null), run(0, 3500, null)]);
    expect(summarizeTimeline(base, 3000).wallMs).toBe(2500);
  });
});
