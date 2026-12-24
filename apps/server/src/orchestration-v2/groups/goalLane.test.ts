import { assert, describe, it } from "@effect/vitest";
import {
  GoalCheckId,
  RunId,
  ThreadId,
  type GoalCheck,
  type GoalEvidenceReport,
} from "@weave/contracts";
import { goalLane, type LaneRun } from "./goalLane.ts";
import type { PhaseResult } from "./phaseTimeline.ts";

const at = (minute: number) => `2026-01-01T08:${String(minute).padStart(2, "0")}:00.000Z`;
const run = (
  id: string,
  role: LaneRun["role"],
  endedAt: number | null,
  shared = false,
): LaneRun => ({
  id: RunId.make(id),
  threadId: ThreadId.make(`thread-${id}`),
  role,
  endedAt: endedAt === null ? null : at(endedAt),
  shared,
});
const said = (
  sequence: number,
  minute: number,
  report: Partial<GoalEvidenceReport>,
  runId = `run-${sequence}`,
): PhaseResult => ({
  sequence,
  at: at(minute),
  runId: RunId.make(runId),
  thread: null,
  startedAt: at(0),
  completion: false,
  outdated: false,
  report: { kind: "implementation", summary: "Said so", ...report },
});
const lane = (input: Partial<Parameters<typeof goalLane>[0]>) =>
  goalLane({ status: "active", checks: [], runs: [], results: [], ...input });
const lanes = (input: Parameters<typeof lane>[0]) => lane(input).lanes;
const passed = { result: "passed" } as const;
const gap = { number: 1, text: "Empty exports fail", state: "not_fixed" } as const;

describe("goalLane", () => {
  it("says nothing about a goal whose agents never said what they do", () => {
    assert.deepEqual(lane({ runs: [run("talk", null, null)] }), {
      lanes: [],
      last: null,
      unfixed: 0,
      running: [{ threadId: ThreadId.make("thread-talk"), kind: null }],
    });
    assert.deepEqual(lanes({ results: [said(1, 1, { kind: "other" })] }), []);
  });

  it("stands where someone works, in every lane where someone does", () => {
    const built = said(1, 1, {});
    assert.deepEqual(lanes({ results: [built] }), ["build"]);
    assert.deepEqual(
      lanes({ results: [built], runs: [run("a", "review", null), run("b", "design", null)] }),
      ["design", "review"],
    );
  });

  it("stays in review while a finding is open and its builder fixes it", () => {
    const review = said(2, 2, { kind: "review", result: "failed", findings: [gap] });
    const fixing = [run("a", "implementation", null)];
    const open = lane({ results: [said(1, 1, {}), review], runs: fixing });
    assert.deepEqual([open.lanes, open.unfixed], [["build", "review"], 1]);
    const fixed = said(3, 3, { fixes: [{ finding: 1, state: "fixed" }] });
    assert.deepEqual(lanes({ results: [said(1, 1, {}), review, fixed], runs: fixing }), ["build"]);
  });

  it("is as far as its last delivery that worked, until something is built or found after it", () => {
    const landed = [said(1, 1, {}), said(2, 2, { kind: "landing", ...passed })];
    const checked = said(3, 3, { kind: "review", ...passed });
    assert.deepEqual(lanes({ results: landed }), ["landed"]);
    assert.deepEqual(lanes({ results: [...landed, checked] }), ["landed"]);
    assert.deepEqual(lanes({ results: [...landed, said(3, 3, { kind: "install", ...passed })] }), [
      "live",
    ]);
    assert.deepEqual(lanes({ results: [...landed, said(3, 3, {})] }), ["build"]);
    assert.deepEqual(
      lanes({ results: [...landed, said(3, 3, { kind: "test", findings: [gap] })] }),
      ["review"],
    );
    for (const result of [{}, { result: "failed" }] as const)
      assert.deepEqual(
        lanes({ results: [said(1, 1, {}), said(2, 2, { kind: "landing", ...result })] }),
        ["build"],
      );
  });

  it("is not carried further by a delivery that is partial or about a completion since reopened", () => {
    const review = said(1, 1, { kind: "review", ...passed });
    const late = {
      ...said(2, 2, { kind: "install", ...passed }),
      completion: true,
      outdated: true,
    };
    assert.deepEqual(lane({ results: [review, late] }).lanes, ["review"]);
    assert.equal(lane({ results: [review, late] }).last?.kind, "review");
    const partly = said(2, 2, { kind: "install", result: "partial" });
    assert.deepEqual(lanes({ results: [review, partly] }), ["review"]);
    const landed = said(2, 2, { kind: "landing", ...passed });
    assert.deepEqual(lanes({ results: [landed, { ...partly, sequence: 3, at: at(3) }] }), [
      "landed",
    ]);
  });

  it("is not moved by the turn of a late report on a completion since reopened", () => {
    const review = said(1, 1, { kind: "review", ...passed });
    const late = {
      ...said(2, 2, { kind: "install", ...passed }, "both"),
      completion: true,
      outdated: true,
    };
    const results = [review, late];
    const working = lane({ results, runs: [run("both", "implementation", null, true)] });
    assert.deepEqual([working.lanes, working.running], [["review"], []]);
    const ended = lane({ results, runs: [run("both", "implementation", 3)] });
    assert.deepEqual([ended.lanes, ended.last?.kind], [["review"], "review"]);
  });

  it("stays in review past a landing until every finding is settled", () => {
    const review = said(1, 1, { kind: "review", findings: [gap] });
    const landed = said(2, 2, { kind: "landing", ...passed });
    assert.deepEqual(lanes({ results: [review, landed] }), ["review"]);
    const settled = said(3, 3, { kind: "other", fixes: [{ finding: 1, state: "fixed" }] });
    assert.deepEqual(lanes({ results: [review, landed, settled] }), ["landed"]);
  });

  it("believes a correction over the result it corrects", () => {
    const wrong = said(2, 2, { kind: "landing", ...passed });
    const right = said(3, 3, { kind: "landing", result: "failed", correctsSequence: 2 });
    assert.deepEqual(lanes({ results: [said(1, 1, {}), wrong, right] }), ["build"]);
  });

  it("counts a turn of a thread with several goals only where it reported", () => {
    const runs = [run("both", "review", null, true)];
    assert.deepEqual(lane({ runs }).running, []);
    assert.deepEqual(lanes({ runs, results: [said(1, 1, { kind: "review" }, "both")] }), [
      "review",
    ]);
  });

  it("reads a landing recorded as a check, and leaves a done goal alone", () => {
    const check: GoalCheck = {
      id: GoalCheckId.make("00000000-0000-4000-8000-000000000001"),
      title: "Landed",
      kind: "landing",
      status: "passed",
      version: 1,
      recordedBy: { kind: "user" },
      recordedAt: at(5),
      withdrawn: false,
    };
    const results = [said(1, 1, {})];
    assert.deepEqual(lanes({ results, checks: [check] }), ["landed"]);
    assert.deepEqual(lanes({ results, checks: [{ ...check, withdrawn: true }] }), ["build"]);
    assert.deepEqual(lanes({ results, status: "done" }), ["done"]);
  });
});
