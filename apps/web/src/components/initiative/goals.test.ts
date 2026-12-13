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
  goalInitiative,
  goalLinkedThreads,
  goalStale,
  goalStatus,
  initiativeGoals,
  goalStatusCounts,
  subgoalFinishOffer,
  subgoalProgress,
  subgoalSummary,
  visibleGoalRows,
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

it("counts goals by recorded status, most pressing first, with no status counted as open", () => {
  const statuses = ["done", null, "active", "needs_you", "active", "later", null, "dropped"];
  expect(
    goalStatusCounts(statuses.map((status) => ({ status }))).map(({ label, count }) => [
      label,
      count,
    ]),
  ).toEqual([
    ["needs you", 1],
    ["active", 2],
    ["open", 2],
    ["done", 1],
    ["dropped", 1],
    ["later", 1],
  ]);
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

describe("nested goals", () => {
  const environmentId = EnvironmentId.make("env-1");
  const at = "2026-12-09T00:00:00.000Z";
  const id = (n: number) => GroupId.make(`00000000-0000-4000-8000-00000000000${n}`);
  const group = (
    n: number,
    kind: Group["kind"],
    parent: number | null,
    order: number,
    status: Group["status"] = null,
  ): Group => ({
    id: id(n),
    name: `G${n}`,
    parentId: parent === null ? null : id(parent),
    homeProject: { environmentId, projectId: ProjectId.make("project-1") },
    kind,
    order,
    notes: "",
    notesEditedAt: null,
    status,
    statusChangedAt: null,
    leadThread: null,
    briefRef: null,
    trackerLinks: [],
    createdAt: at,
    updatedAt: at,
  });
  const initiative = group(1, "initiative", null, 0, "active");
  const helper = ThreadId.make("nested-helper");
  const projection = (groups: Group[]): GroupProjection => ({
    sequence: 1,
    groups,
    memberships: [
      {
        id: GroupMembershipId.make("00000000-0000-4000-8000-000000000009"),
        groupId: id(4),
        thread: { environmentId, threadId: helper },
        relation: "member",
        order: 0,
        addedBy: { kind: "user" },
        createdAt: at,
        updatedAt: at,
      },
    ],
  });
  const tree = [
    initiative,
    group(5, "goal", 1, 1),
    group(2, "goal", 1, 0),
    group(4, "goal", 3, 0, "done"),
    group(3, "goal", 2, 0),
    group(6, "goal", 2, 1, "dropped"),
  ];

  it("lists subgoals after their parent with depth, keeping every open goal", () => {
    const rows = initiativeGoals(projection(tree), initiative, [], new Set([environmentId]));
    expect(rows.map(({ goal, depth }) => [goal.name, depth])).toEqual([
      ["G2", 0],
      ["G3", 1],
      ["G4", 2],
      ["G6", 1],
      ["G5", 0],
    ]);
    expect(goalStatusCounts(rows.map(({ goal }) => goal))).toEqual([
      { status: null, count: 3, label: "open" },
      { status: "done", count: 1, label: "done" },
      { status: "dropped", count: 1, label: "dropped" },
    ]);
    expect(goalLinkedThreads(projection(tree), initiative)).toEqual([
      { environmentId, threadId: helper },
    ]);
    expect(goalInitiative(tree, tree[3]!)?.id).toBe(initiative.id);
  });

  it("offers to finish a parent only once every subgoal is finished, until dismissed", () => {
    const rows = (groups: Group[]) =>
      initiativeGoals(projection(groups), initiative, [], new Set([environmentId]));
    const offer = (groups: Group[], goal: number, dismissed: string | null = null) =>
      subgoalFinishOffer(
        rows(groups).find((row) => row.goal.id === id(goal))!,
        dismissed,
      );
    expect(offer(tree, 2)).toBeNull();
    expect(offer(tree, 3)).toMatchObject({ count: 1, done: 1, dropped: 0 });
    const finishedChildren = tree.map((goal) =>
      goal.id === id(3) ? { ...goal, status: "done" as const } : goal,
    );
    const ready = offer(finishedChildren, 2);
    expect(ready).toMatchObject({ count: 3, done: 2, dropped: 1 });
    expect(offer(finishedChildren, 2, ready!.signature)).toBeNull();
    // A finished child does not settle its parent while a grandchild is still open.
    const openGrandchild = finishedChildren.map((goal) =>
      goal.id === id(4) ? { ...goal, status: null } : goal,
    );
    expect(offer(openGrandchild, 2)).toBeNull();
    // Reopening a subgoal and settling it again asks again despite the earlier Not yet.
    const settledAgain = finishedChildren.map((goal) =>
      goal.id === id(4) ? { ...goal, statusChangedAt: "2026-12-10T00:00:00.000Z" } : goal,
    );
    expect(offer(settledAgain, 2, ready!.signature)).toMatchObject({ count: 3 });
    const droppedInstead = finishedChildren.map((goal) =>
      goal.id === id(4) ? { ...goal, status: "dropped" as const } : goal,
    );
    expect(offer(droppedInstead, 2, ready!.signature)).toMatchObject({ done: 1, dropped: 2 });
    expect(offer([...finishedChildren, group(7, "goal", 2, 2)], 2, ready!.signature)).toBeNull();
    expect(offer(finishedChildren, 5)).toBeNull();
    expect(
      offer(
        finishedChildren.map((goal) => (goal.id === id(2) ? { ...goal, status: "done" } : goal)),
        2,
      ),
    ).toBeNull();
  });
  it("words subgoal progress and the finish offer without counting dropped as done", () => {
    const goals = (...statuses: Group["status"][]) =>
      statuses.map((status, index) => group(index + 2, "goal", 1, index, status));
    expect(subgoalProgress(goals("done", null, "dropped"))).toEqual({
      done: 1,
      dropped: 1,
      total: 3,
      label: "1/3 done · 1 dropped",
      detail: "1 of 3 subgoals done, 1 dropped, 1 open",
    });
    expect(subgoalProgress(goals("done", "done")).label).toBe("2/2 done");
    expect(subgoalSummary({ done: 2, dropped: 0 })).toBe("Both subgoals are done.");
    expect(subgoalSummary({ done: 1, dropped: 0 })).toBe("Its subgoal is done.");
    expect(subgoalSummary({ done: 3, dropped: 0 })).toBe("All 3 subgoals are done.");
    expect(subgoalSummary({ done: 1, dropped: 2 })).toBe(
      "Its subgoals are settled: 1 done, 2 dropped.",
    );
    expect(subgoalSummary({ done: 0, dropped: 2 })).toBe(
      "Its subgoals are settled: none done, 2 dropped.",
    );
  });

  it("keeps open subgoals visible under dimmed finished ancestors when finished goals are hidden", () => {
    const groups = [
      initiative,
      group(2, "goal", 1, 0, "done"),
      group(3, "goal", 2, 0, "dropped"),
      group(4, "goal", 3, 0),
      group(5, "goal", 2, 1, "done"),
      group(6, "goal", 1, 1),
    ];
    const rows = initiativeGoals(projection(groups), initiative, [], new Set([environmentId]));
    const names = (showFinished: boolean) =>
      visibleGoalRows(rows, showFinished).map(({ row, context }) => [row.goal.name, context]);
    expect(names(false)).toEqual([
      ["G2", true],
      ["G3", true],
      ["G4", false],
      ["G6", false],
    ]);
    expect(names(true)).toEqual(rows.map(({ goal }) => [goal.name, false]));
  });
});
