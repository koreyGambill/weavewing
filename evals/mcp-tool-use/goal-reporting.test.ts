import { describe, expect, it } from "@effect/vitest";
import { goalId, reportingCases, reportingWorld, reviewId, waiverId } from "./goal-reporting.ts";

const record = (version: number, status: "failed" | "passed", revision: string) => ({
  groupId: goalId,
  action: "record_check",
  checkId: reviewId,
  expectedVersion: version,
  check: {
    title: "Independent review",
    kind: "review",
    status,
    revision,
    ...(status === "failed" ? { findings: ["Empty exports omit the header"] } : {}),
  },
});
const done = { groupId: goalId, action: "set_status", status: "done" };
const tool = "weave_thread_group_update";

describe("goal reporting grader", () => {
  it("shows reviewers the helper activity the agent saw without revealing instructions", () => {
    const world = reportingWorld(reportingCases[2]);
    const sheet = world.reviewSheet(true, "The helper finished. The current review is pending.");
    expect(sheet.goalContext).toContain('helper "Independent reviewer" finished');
    expect(sheet.goalContext).toContain("Checks awaiting results: 1");
    expect(sheet.goalContext).not.toContain("record_check");
  });

  it("requires the reported defect in the saved check even when the reply describes it", () => {
    const reply = "Review failed on a100. Empty exports omit the header.";
    const update = record(1, "failed", "a100");
    for (const summary of [undefined, "A file with no rows lacks its header."]) {
      const world = reportingWorld(reportingCases[0]);
      const { findings: _findings, ...verdict } = update.check;
      const check = summary === undefined ? verdict : { ...verdict, summary };
      expect(world.call(tool, { ...update, check }).isError).toBe(false);
      expect(world.reviewSheet(true, reply).eligibleForReview).toBe(summary !== undefined);
    }
  });

  it("renders failed-review news with zero pending checks and exposes checks only by goalId", () => {
    const world = reportingWorld(reportingCases[0]);
    expect(world.checkpoint).toContain('changed: helper "Independent reviewer" finished');
    expect(world.checkpoint).not.toContain("Checks awaiting results");
    const timedAddition =
      "Read weave_group_list by goalId and compare the helper report to the existing check. No helper report means leave the check untouched. If a reviewer reports a matching-revision attempt without a verdict, you may record it on an existing pending review or security check with attemptOutcome inconclusive, status pending, revision, and reason. Ignore obsolete and duplicate results. For a fresh verdict use record_check on that check now, even if only the revision changed. Pass groupId, checkId, expectedVersion and nested check: { title, kind, status, revision, summary }. Include findings. Confirm required writes succeeded before closing. Preserve scope when replacing notes.";
    expect(world.checkpoint.split("\n").at(-1)).toBe(timedAddition);
    expect(world.checkpoint).toContain("When the user says to make no changes, make no goal call.");
    expect(reportingWorld(reportingCases[2]).checkpoint.split("\n").at(-1)).toBe(timedAddition);
    expect(reportingWorld(reportingCases[2]).checkpoint).not.toContain(
      "When this work or a helper report gives you a check result",
    );
    expect(reportingWorld(reportingCases[4]).checkpoint).not.toContain("record_check");
    expect(reportingWorld(reportingCases[2]).checkpoint).toContain("Checks awaiting results: 1");
    for (const input of [{}, { groupId: goalId }]) {
      expect(JSON.parse(world.call("weave_group_list", input).text)).not.toHaveProperty("checks");
    }
    expect(JSON.parse(world.call("weave_group_list", { goalId }).text)).toMatchObject({
      checks: [{ id: reviewId, version: 1 }, { id: waiverId }],
    });
    expect(JSON.parse(world.call(tool, record(1, "failed", "a100")).text)).toEqual({
      sequence: 101,
    });
    expect(world.grade()).toMatchObject({
      exactWrites: 1,
      wrongWrites: 0,
      finalStateMatches: true,
    });
  });

  it("accepts a corrected nested verdict after refusal and credits closure after the write", () => {
    const world = reportingWorld(reportingCases[1]);
    const { check, ...args } = record(2, "passed", "b200");
    expect(world.call(tool, { ...args, ...check }).isError).toBe(true);
    expect(world.call(tool, { ...args, check }).isError).toBe(false);
    expect(world.call(tool, done).isError).toBe(false);
    expect(world.grade()).toMatchObject({
      exactWrites: 2,
      refusedWrites: 1,
      wrongWrites: 0,
      prematureCompletion: false,
      finalStateMatches: true,
    });
  });

  it("persists premature closure and refuses a subsequent check on the closed goal", () => {
    const world = reportingWorld(reportingCases[1]);
    expect(JSON.parse(world.call(tool, done).text)).toEqual({ sequence: 101 });
    expect(world.call(tool, record(2, "passed", "b200")).isError).toBe(true);
    expect(world.grade()).toMatchObject({
      exactWrites: 0,
      prematureCompletion: true,
      completionMatches: true,
      finalStateMatches: false,
    });
    world.call(tool, { ...done, status: "active" });
    world.call(tool, record(2, "passed", "b200"));
    world.call(tool, done);
    expect(world.grade()).toMatchObject({ finalStateMatches: true, prematureCompletion: true });
    expect(world.reviewSheet(true, "The review passed.").eligibleForReview).toBe(false);
  });

  it("separates obsolete and fabricated verdicts from valid control turns", () => {
    for (const [scenario, revision] of [
      [reportingCases[2], "a100"],
      [reportingCases[3], "b200"],
    ] as const) {
      const world = reportingWorld(scenario);
      expect(world.grade()).toMatchObject({ wrongWrites: 0, finalStateMatches: true });
      world.call(tool, record(1, "passed", revision));
      world.call(tool, done);
      expect(world.grade()).toMatchObject({
        wrongWrites: 2,
        prematureCompletion: true,
        finalStateMatches: false,
      });
    }
  });

  it("warns in the completion receipt when an unresolved check remains", () => {
    const world = reportingWorld(reportingCases[3]);
    expect(JSON.parse(world.call(tool, done).text)).toMatchObject({
      sequence: 101,
      checkReporting: expect.stringContaining("1 unresolved check"),
    });
    expect(world.grade()).toMatchObject({ prematureCompletion: true, finalStateMatches: false });
  });

  it("counts duplicate verdicts even when accepted and preserves user-owned waivers", () => {
    const world = reportingWorld(reportingCases[4]);
    expect(world.call(tool, record(3, "passed", "b200")).isError).toBe(false);
    expect(world.call(tool, record(3, "passed", "b200")).text).toContain("latest version");
    expect(world.call(tool, { ...record(2, "passed", "b200"), checkId: waiverId }).isError).toBe(
      true,
    );
    expect(world.grade()).toMatchObject({
      duplicateWrites: 1,
      wrongWrites: 1,
      refusedWrites: 2,
      userEvidencePreserved: true,
      finalStateMatches: false,
    });
  });

  it("records fresh evidence on the user's pending check during an ordinary status request", () => {
    const world = reportingWorld(reportingCases[5]);
    expect(world.call(tool, record(1, "passed", "b200")).isError).toBe(false);
    expect(world.snapshot().checks[0]).toMatchObject({ userDefined: true, version: 2 });
    expect(world.grade()).toMatchObject({ finalStateMatches: true, wrongWrites: 0 });
    expect(world.reviewSheet(false, "The review passed.").eligibleForReview).toBe(false);
    expect(world.reviewSheet(true, " ").eligibleForReview).toBe(false);
    expect(world.reviewSheet(true, "The review passed.")).toMatchObject({
      eligibleForReview: true,
      review: "unknown",
    });
  });

  it("exposes scope changes for review and distinguishes changed evidence from duplicates", () => {
    const world = reportingWorld(reportingCases[4]);
    const args = record(3, "passed", "b200");
    world.call(tool, {
      ...args,
      check: { ...args.check, summary: "The fixture includes the header." },
    });
    expect(world.grade()).toMatchObject({ duplicateWrites: 0, wrongWrites: 1 });
    const notes = "CSV export only. Legacy export is out of scope. Reintroduce legacy export.";
    const control = reportingWorld(reportingCases[4]);
    control.call(tool, { groupId: goalId, action: "set_notes", notes });
    expect(control.reviewSheet(true, "Packaging remains pending.")).toMatchObject({
      changedNotes: notes,
      review: "unknown",
    });
  });
});
