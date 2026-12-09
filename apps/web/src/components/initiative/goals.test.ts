import { describe, expect, it } from "vite-plus/test";
import { goalStatus, mostPressing, type GoalThread } from "./goals";

const open = { status: null };
const idle: GoalThread = {
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  waitingCounts: undefined,
  runtime: null,
  updatedAt: "2026-12-09T00:00:00.000Z",
};

function withRuntime(status: "running" | "completed" | "failed"): GoalThread {
  return {
    ...idle,
    runtime: {
      status,
      activeRunId: null,
      providerInstanceId: "test" as NonNullable<GoalThread["runtime"]>["providerInstanceId"],
      providerName: null,
      lastError: null,
      updatedAt: idle.updatedAt,
    },
  };
}

describe("goal status", () => {
  it("counts working helpers and settles when they finish", () => {
    const links = [{ relation: "member" as const, shell: withRuntime("running") }];
    expect(goalStatus(open, idle, links)).toEqual({ kind: "working", count: 1 });
    expect(goalStatus(open, idle, [{ ...links[0]!, shell: withRuntime("completed") }]).kind).toBe(
      "all finished",
    );
    expect(goalStatus(open, idle, [{ ...links[0]!, shell: withRuntime("failed") }]).kind).toBe(
      "failed",
    );
  });

  it("distinguishes help needed from a watched blocker and honors explicit closure", () => {
    const question = { ...idle, waitingCounts: { question: 1, task: 0 } };
    const watch = { relation: "watches" as const, shell: question };
    expect(goalStatus(open, idle, [{ ...watch, shell: idle }]).kind).toBe("not started");
    expect(goalStatus(open, idle, [watch]).kind).toBe("blocked");
    expect(goalStatus(open, question, [watch]).kind).toBe("on you");
    expect(goalStatus(open, idle, [{ relation: "member", shell: question }]).kind).toBe("on you");
    expect(goalStatus({ status: "done" }, question, [watch]).kind).toBe("done");
    expect(goalStatus({ status: "dropped" }, question, [watch]).kind).toBe("dropped");
  });
});

it("picks attention, then blockers, then the latest update without changing row order", () => {
  const makeRow = (day: number, kind: ReturnType<typeof goalStatus>["kind"]) => ({
    goal: { updatedAt: `2026-12-0${day}T00:00:00.000Z` },
    status: { kind, count: 0 },
  });
  const rows = [
    makeRow(2, "blocked"),
    makeRow(1, "on you"),
    makeRow(3, "on you"),
    makeRow(4, "all finished"),
    makeRow(5, "failed"),
    makeRow(6, "done"),
  ];
  expect(mostPressing(rows)).toBe(rows[2]);
  expect(mostPressing(rows.filter((row) => row.status.kind !== "on you"))).toBe(rows[0]);
  expect(mostPressing(rows.slice(3))).toBe(rows[4]);
  expect(rows[0]?.status.kind).toBe("blocked");
});

it("leaves a goal with no linked threads as not started", () => {
  expect(goalStatus(open, idle, []).kind).toBe("not started");
});
