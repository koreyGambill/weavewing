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
  goalStripCounts,
  initiativeRequests,
  subgoalFinishOffer,
  subgoalProgress,
  subgoalSummary,
  visibleGoalRows,
  type GoalThread,
} from "./goals";
import type { GoalRequest } from "./goalRequests";

const open = { status: null };
const environmentId = EnvironmentId.make("env-1");
const idle: GoalThread = { runtime: null, updatedAt: "2026-12-09T00:00:00.000Z" };
const asked: GoalRequest = {
  id: `${environmentId}:helper:q-1`,
  rowKey: `${environmentId}:helper:questions:q-1`,
  questionId: "q-1",
  thread: { environmentId, threadId: ThreadId.make("helper") },
  threadTitle: "Helper",
  ref: "Q1",
  title: "Which host?",
  blocking: true,
  since: null,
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

function shellOf(
  id: ThreadId,
  base: GoalThread,
  questions: ReadonlyArray<{ ref: string; tag?: string }> = [],
) {
  return {
    ...base,
    environmentId,
    id,
    title: `Thread ${id}`,
    archivedAt: null,
    waiting: questions.map(({ ref, tag }) => ({
      kind: "question" as const,
      ref,
      key: `key-${ref}`,
      title: `Title ${ref}`,
      state: "open" as const,
      ...(tag ? { targetGroupId: GroupId.make(tag) } : {}),
    })),
    waitingCounts: { question: questions.length, task: 0 },
  };
}

type Link = { relation: "member" | "watches"; shell: GoalThread | undefined };

function statusOf(
  goal: { status: Group["status"] },
  links: readonly Link[],
  requests: readonly GoalRequest[] = [],
) {
  return goalStatus(goal, links, requests);
}

describe("goal status", () => {
  it("counts working helpers and settles when they finish", () => {
    const links = [{ relation: "member" as const, shell: withRuntime("running") }];
    expect(statusOf(open, links)).toEqual({ kind: "working", count: 1 });
    expect(statusOf(open, [{ ...links[0]!, shell: withRuntime("completed") }]).kind).toBe(
      "all finished",
    );
    expect(statusOf(open, [{ ...links[0]!, shell: withRuntime("failed") }]).kind).toBe("failed");
  });

  it("reads on you from tagged questions, even over a recorded active, and honors closure", () => {
    expect(statusOf(open, [], [asked])).toEqual({ kind: "on you", count: 1 });
    expect(statusOf({ status: "active" }, [], [asked])).toEqual({ kind: "on you", count: 1 });
    expect(statusOf({ status: "done" }, [], [asked]).kind).toBe("done");
    expect(statusOf({ status: "dropped" }, [], [asked]).kind).toBe("dropped");
    expect(statusOf({ status: "active" }, []).kind).toBe("active");
  });

  it("reads marked, not on you, for a needs-you mark with no tagged question", () => {
    expect(statusOf({ status: "needs_you" }, []).kind).toBe("marked");
    expect(statusOf({ status: "needs_you" }, [{ relation: "member", shell: idle }]).kind).toBe(
      "marked",
    );
    expect(statusOf({ status: "needs_you" }, [], [asked]).kind).toBe("on you");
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
  expect(statusOf(open, []).kind).toBe("not started");
});

describe("goal status with missing thread data", () => {
  const member = (shell: GoalThread | undefined) => ({ relation: "member" as const, shell });

  it("reads unknown, never all finished, when a helper's data is missing", () => {
    expect(statusOf(open, [member(undefined)]).kind).toBe("unknown");
    expect(statusOf(open, [member(withRuntime("completed")), member(undefined)]).kind).toBe(
      "unknown",
    );
    expect(
      statusOf(open, [member(withRuntime("completed")), { relation: "watches", shell: undefined }])
        .kind,
    ).toBe("unknown");
  });

  it("still reports what the loaded threads prove when others are missing", () => {
    expect(statusOf(open, [member(withRuntime("running")), member(undefined)])).toEqual({
      kind: "working",
      count: 1,
    });
    expect(statusOf(open, [member(withRuntime("failed")), member(undefined)]).kind).toBe("failed");
    expect(statusOf({ status: "done" }, [member(undefined)]).kind).toBe("done");
  });

  it("reads all finished only when every linked thread is loaded and settled", () => {
    expect(
      statusOf(open, [
        member(withRuntime("completed")),
        member(idle),
        { relation: "watches", shell: idle },
      ]).kind,
    ).toBe("all finished");
  });
});

describe("initiative goals", () => {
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
  const finished = shellOf(helperId, withRuntime("completed"));
  const scopeOf = (live: ReadonlySet<EnvironmentId>) => ({ live, questionsOn: [environmentId] });
  const scope = scopeOf(new Set([environmentId]));
  const initiativeStatusOf = (threads: (typeof finished)[], live: ReadonlySet<EnvironmentId>) =>
    initiativeGoals(projection, environmentId, initiative, threads, scopeOf(live))[0]?.status.kind;

  it("reads unknown while the helper's shell has not arrived", () => {
    expect(initiativeStatusOf([], new Set([environmentId]))).toBe("unknown");
  });

  it("reads unknown for a cached helper on an environment that is not live", () => {
    expect(initiativeStatusOf([finished], new Set())).toBe("unknown");
  });

  it("reads all finished once the live environment lists the settled helper", () => {
    expect(initiativeStatusOf([finished], new Set([environmentId]))).toBe("all finished");
  });

  it("attributes questions by their tags, never by which thread asked them", () => {
    const leadId = ThreadId.make("lead");
    const led = {
      ...projection,
      groups: [
        { ...initiative, leadThread: { environmentId, threadId: leadId } },
        projection.groups[1]!,
      ],
    };
    const untagged = shellOf(helperId, withRuntime("completed"), [{ ref: "Q1" }]);
    const lead = shellOf(leadId, idle, [{ ref: "Q7", tag: initiativeId }]);
    const stranger = shellOf(ThreadId.make("stranger"), idle, [{ ref: "Q2", tag: goalId }]);
    const threads = [untagged, lead, stranger];
    const [row] = initiativeGoals(led, environmentId, led.groups[0]!, threads, scope);
    expect(row?.requests.map((request) => request.ref)).toEqual(["Q2"]);
    expect(row?.status).toEqual({ kind: "on you", count: 1 });
    const page = initiativeRequests(led, environmentId, led.groups[0]!, threads, scope);
    expect(page.requests.map((request) => request.ref).toSorted()).toEqual(["Q2", "Q7"]);
    expect(page.incomplete).toBe(false);
    // The same tags read from another environment's projection name other groups.
    const elsewhere = EnvironmentId.make("env-2");
    expect(
      initiativeGoals(led, elsewhere, led.groups[0]!, threads, {
        live: new Set([environmentId, elsewhere]),
        questionsOn: [environmentId, elsewhere],
      })[0]?.requests,
    ).toEqual([]);
  });

  it("counts distinct tagged questions in the strip, marks apart, and flags unread links", () => {
    const both = shellOf(ThreadId.make("both"), idle, [{ ref: "Q3", tag: goalId }]);
    const marked = { ...projection.groups[1]!, status: "needs_you" as const };
    const rows = initiativeGoals(
      { ...projection, groups: [initiative, marked] },
      environmentId,
      initiative,
      [finished, both],
      scope,
    );
    expect(goalStripCounts(rows)).toMatchObject({ onYou: 1, marked: 0, incomplete: false });
    const unread = initiativeGoals(
      { ...projection, groups: [initiative, marked] },
      environmentId,
      initiative,
      [],
      scope,
    );
    expect(goalStripCounts(unread)).toMatchObject({ onYou: 0, marked: 1, incomplete: true });
    expect(goalStripCounts(unread).recorded).toEqual([]);
  });

  it("leaves tags on closed or unknown groups out of goals and counts", () => {
    const done = { ...projection.groups[1]!, status: "done" as const };
    const closedTag = shellOf(ThreadId.make("closed"), idle, [{ ref: "Q4", tag: goalId }]);
    const unknownTag = shellOf(ThreadId.make("unknown"), idle, [
      { ref: "Q5", tag: "00000000-0000-4000-8000-0000000000ff" },
    ]);
    const closed = { ...projection, groups: [initiative, done] };
    const threads = [finished, closedTag, unknownTag];
    const rows = initiativeGoals(closed, environmentId, initiative, threads, scope);
    expect(rows[0]?.status.kind).toBe("done");
    expect(rows[0]?.requests).toEqual([]);
    expect(goalStripCounts(rows).onYou).toBe(0);
    expect(initiativeRequests(closed, environmentId, initiative, threads, scope).requests).toEqual(
      [],
    );
  });

  it("counts an open grandchild under a finished parent once, apart from another initiative", () => {
    const parentId = "00000000-0000-4000-8000-000000000011";
    const childId = "00000000-0000-4000-8000-000000000012";
    const otherInitiativeId = "00000000-0000-4000-8000-000000000013";
    const otherGoalId = "00000000-0000-4000-8000-000000000014";
    const nested: GroupProjection = {
      sequence: 1,
      memberships: [],
      groups: [
        initiative,
        { ...group(parentId, "goal", initiativeId), status: "done" },
        group(childId, "goal", parentId),
        group(otherInitiativeId, "initiative", null),
        group(otherGoalId, "goal", otherInitiativeId),
      ],
    };
    const asker = shellOf(ThreadId.make("asker"), idle, [
      { ref: "Q1", tag: childId },
      { ref: "Q2", tag: otherGoalId },
      { ref: "Q3", tag: initiativeId },
    ]);
    const rows = initiativeGoals(nested, environmentId, initiative, [asker], scope);
    const byName = new Map(rows.map((row) => [row.goal.name, row]));
    // The finished parent stays out of every count; its open child carries the question.
    expect(byName.get(parentId)?.requests).toEqual([]);
    expect(byName.get(childId)).toMatchObject({ depth: 1, status: { kind: "on you", count: 1 } });
    expect(byName.get(childId)?.requests).toEqual([
      expect.objectContaining({
        ref: "Q1",
        rowKey: `${environmentId}:asker:questions:key-Q1`,
        questionId: "key-Q1",
      }),
    ]);
    expect(goalStripCounts(rows).onYou).toBe(1);
    expect(
      initiativeRequests(nested, environmentId, initiative, [asker], scope)
        .requests.map((request) => request.ref)
        .toSorted(),
    ).toEqual(["Q1", "Q3"]);
    const other = nested.groups.find((entry) => entry.id === otherInitiativeId)!;
    expect(
      initiativeRequests(nested, environmentId, other, [asker], scope).requests.map(
        (request) => request.ref,
      ),
    ).toEqual(["Q2"]);
  });

  it("drops every tag of a finished initiative, even on its open goals", () => {
    const shipped = { ...initiative, status: "done" as const };
    const tagged = shellOf(ThreadId.make("tagged"), idle, [
      { ref: "Q1", tag: goalId },
      { ref: "Q2", tag: initiativeId },
    ]);
    const done = { ...projection, groups: [shipped, projection.groups[1]!] };
    const threads = [finished, tagged];
    expect(initiativeGoals(done, environmentId, shipped, threads, scope)[0]?.requests).toEqual([]);
    expect(initiativeRequests(done, environmentId, shipped, threads, scope).requests).toEqual([]);
  });

  it("says counts may be short when questions are off or the lead cannot be read", () => {
    const tagged = shellOf(ThreadId.make("tagged"), idle, [{ ref: "Q1", tag: goalId }]);
    const off = { live: new Set([environmentId]), questionsOn: [] };
    const rows = initiativeGoals(projection, environmentId, initiative, [finished, tagged], off);
    expect(rows[0]?.requests).toEqual([]);
    expect(rows[0]?.unreadable).toBe("questions off");
    expect(goalStripCounts(rows)).toMatchObject({ onYou: 0, incomplete: true });
    expect(
      initiativeRequests(projection, environmentId, initiative, [finished, tagged], off),
    ).toEqual({ requests: [], incomplete: true });
    const led = { ...initiative, leadThread: { environmentId, threadId: ThreadId.make("gone") } };
    const withLead = { ...projection, groups: [led, projection.groups[1]!] };
    expect(
      initiativeRequests(withLead, environmentId, led, [finished, tagged], scope),
    ).toMatchObject({ requests: [expect.objectContaining({ ref: "Q1" })], incomplete: true });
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
    const shell = shellOf(threadId, { ...idle, updatedAt: later(hour) });
    const [row] = initiativeGoals(projection, environmentId, initiative, [shell], {
      live: new Set([environmentId]),
      questionsOn: [environmentId],
    });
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
    const rows = initiativeGoals(projection(tree), environmentId, initiative, [], {
      live: new Set([environmentId]),
      questionsOn: [environmentId],
    });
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
      initiativeGoals(projection(groups), environmentId, initiative, [], {
        live: new Set([environmentId]),
        questionsOn: [environmentId],
      });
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
    const rows = initiativeGoals(projection(groups), environmentId, initiative, [], {
      live: new Set([environmentId]),
      questionsOn: [environmentId],
    });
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
