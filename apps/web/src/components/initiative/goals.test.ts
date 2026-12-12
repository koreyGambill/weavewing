import {
  EnvironmentId,
  GroupId,
  GroupMembershipId,
  ProjectId,
  ThreadId,
  type Group,
  type GroupProjection,
} from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  GOAL_CONFIRMATION_LIMIT_MS,
  goalStale,
  goalStatus,
  initiativeGoals,
  mostPressing,
  type GoalThread,
} from "./goals";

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
    expect(goalStatus({ status: "active" }, idle, []).kind).toBe("active");
    expect(goalStatus({ status: "needs_you" }, idle, []).kind).toBe("on you");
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

describe("goal status with missing thread data", () => {
  const member = (shell: GoalThread | undefined) => ({ relation: "member" as const, shell });

  it("reads unknown, never all finished, when a helper's data is missing", () => {
    expect(goalStatus(open, idle, [member(undefined)]).kind).toBe("unknown");
    expect(goalStatus(open, idle, [member(withRuntime("completed")), member(undefined)]).kind).toBe(
      "unknown",
    );
    expect(
      goalStatus(open, idle, [
        member(withRuntime("completed")),
        { relation: "watches", shell: undefined },
      ]).kind,
    ).toBe("unknown");
  });

  it("still reports what the loaded threads prove when others are missing", () => {
    const question = { ...idle, waitingCounts: { question: 1, task: 0 } };
    expect(goalStatus(open, idle, [member(question), member(undefined)]).kind).toBe("on you");
    expect(goalStatus(open, idle, [member(withRuntime("running")), member(undefined)])).toEqual({
      kind: "working",
      count: 1,
    });
    expect(goalStatus(open, idle, [member(withRuntime("failed")), member(undefined)]).kind).toBe(
      "failed",
    );
    expect(goalStatus({ status: "done" }, idle, [member(undefined)]).kind).toBe("done");
  });

  it("reads all finished only when every linked thread is loaded and settled", () => {
    expect(
      goalStatus(open, idle, [
        member(withRuntime("completed")),
        member(idle),
        { relation: "watches", shell: idle },
      ]).kind,
    ).toBe("all finished");
  });
});

describe("initiative goals", () => {
  const environmentId = EnvironmentId.make("env-1");
  const at = "2026-12-09T00:00:00.000Z";
  const group = (id: string, kind: Group["kind"], parentId: string | null): Group => ({
    id: GroupId.make(id),
    name: id,
    parentId: parentId === null ? null : GroupId.make(parentId),
    homeProject: { environmentId, projectId: ProjectId.make("project-1") },
    kind,
    order: 0,
    notes: "",
    notesEditedAt: null,
    status: null,
    statusChangedAt: null,
    leadThread: null,
    briefRef: null,
    trackerLinks: [],
    createdAt: at,
    updatedAt: at,
  });
  const initiativeId = "00000000-0000-4000-8000-000000000001";
  const goalId = "00000000-0000-4000-8000-000000000002";
  const initiative = group(initiativeId, "initiative", null);
  const helperId = ThreadId.make("helper");
  const projection: GroupProjection = {
    sequence: 1,
    groups: [initiative, group(goalId, "goal", initiativeId)],
    memberships: [
      {
        id: GroupMembershipId.make("00000000-0000-4000-8000-000000000003"),
        groupId: GroupId.make(goalId),
        thread: { environmentId, threadId: helperId },
        relation: "member",
        order: 0,
        addedBy: { kind: "user" },
        createdAt: at,
        updatedAt: at,
      },
    ],
  };
  const finished = { ...withRuntime("completed"), environmentId, id: helperId };
  const statusOf = (threads: (typeof finished)[], live: ReadonlySet<EnvironmentId>) =>
    initiativeGoals(projection, initiative, threads, live)[0]?.status.kind;

  it("reads unknown while the helper's shell has not arrived", () => {
    expect(statusOf([], new Set([environmentId]))).toBe("unknown");
  });

  it("reads unknown for a cached helper on an environment that is not live", () => {
    expect(statusOf([finished], new Set())).toBe("unknown");
  });

  it("reads all finished once the live environment lists the settled helper", () => {
    expect(statusOf([finished], new Set([environmentId]))).toBe("all finished");
  });
});

describe("goal staleness", () => {
  const added = "2026-12-01T00:00:00.000Z";
  const hour = 60 * 60 * 1000;
  const later = (ms: number) => new Date(Date.parse(added) + ms).toISOString();
  const goal = { status: null, notesEditedAt: null, createdAt: added };
  const now = Date.parse(added) + GOAL_CONFIRMATION_LIMIT_MS + hour;

  it("goes stale once a day passes without confirmation while the initiative has activity", () => {
    expect(goalStale(goal, later(hour), now)).toBe(true);
    expect(goalStale(goal, later(hour), Date.parse(added) + GOAL_CONFIRMATION_LIMIT_MS)).toBe(
      false,
    );
  });

  it("stays fresh without activity since the last confirmation", () => {
    expect(goalStale(goal, null, now)).toBe(false);
    const confirmed = {
      ...goal,
      confirmed: { at: later(2 * hour), by: { kind: "user" } as const },
    };
    expect(goalStale(confirmed, later(hour), now)).toBe(false);
  });

  it("is not stale after a recent confirmation, or once the goal is closed", () => {
    const confirmed = {
      ...goal,
      confirmed: { at: later(GOAL_CONFIRMATION_LIMIT_MS), by: { kind: "user" } as const },
    };
    expect(goalStale(confirmed, later(GOAL_CONFIRMATION_LIMIT_MS + 1), now)).toBe(false);
    expect(goalStale({ ...goal, status: "done" }, later(hour), now)).toBe(false);
    expect(goalStale({ ...goal, status: "dropped" }, later(hour), now)).toBe(false);
    expect(goalStale({ ...goal, status: "active" }, later(hour), now)).toBe(true);
    expect(goalStale({ ...goal, status: "needs_you" }, later(hour), now)).toBe(true);
  });

  it("dates activity from the initiative's threads for each row", () => {
    const environmentId = EnvironmentId.make("env-1");
    const initiativeId = GroupId.make("00000000-0000-4000-8000-000000000001");
    const base = {
      homeProject: { environmentId, projectId: ProjectId.make("project-1") },
      order: 0,
      notes: "",
      notesEditedAt: null,
      status: null,
      statusChangedAt: null,
      leadThread: null,
      briefRef: null,
      trackerLinks: [],
      createdAt: added,
      updatedAt: added,
    };
    const initiative: Group = {
      ...base,
      id: initiativeId,
      name: "I",
      parentId: null,
      kind: "initiative",
    };
    const goalRecord: Group = {
      ...base,
      id: GroupId.make("00000000-0000-4000-8000-000000000002"),
      name: "G",
      parentId: initiativeId,
      kind: "goal",
    };
    const threadId = ThreadId.make("lead");
    const projection: GroupProjection = {
      sequence: 1,
      groups: [initiative, goalRecord],
      memberships: [
        {
          id: GroupMembershipId.make("00000000-0000-4000-8000-000000000003"),
          groupId: initiativeId,
          thread: { environmentId, threadId },
          relation: "member",
          order: 0,
          addedBy: { kind: "user" },
          createdAt: added,
          updatedAt: added,
        },
      ],
    };
    const shell = { ...idle, updatedAt: later(hour), environmentId, id: threadId };
    const [row] = initiativeGoals(projection, initiative, [shell], new Set([environmentId]));
    expect(row?.activityAt).toBe(later(hour));
    expect(goalStale(row!.goal, row!.activityAt, now)).toBe(true);
  });
});
