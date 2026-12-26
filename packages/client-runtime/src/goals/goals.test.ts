import {
  CommandId,
  EnvironmentId,
  GroupId,
  GroupMembershipId,
  ProjectId,
  ThreadId,
  type Group,
  type GroupProjection,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import {
  GOAL_CONFIRMATION_LIMIT_MS,
  goalInitiative,
  goalLinkedThreads,
  goalNow,
  goalStale,
  goalStatus,
  initiativeGoals,
  goalStatusCounts,
  goalSettled,
  goalStripCounts,
  initiativeGoalTree,
  initiativeRequests,
  isLastKnown,
  keepLastKnownGroups,
  repeatableCommandIds,
  threadGoals,
  subgoalFinishOffer,
  subgoalProgress,
  subgoalSummary,
  decisionSourcesVersion,
  visibleGoalRows,
  type GoalThread,
} from "./goals.ts";
import { goalsAsks } from "./goalBrief.ts";
import type { GoalRequest } from "./goalRequests.ts";
import {
  assignmentSections,
  assignmentState,
  goalAssignments,
  goalAttention,
  goalRuntime,
  goalRuntimeLabel,
  prioritizeGoalRows,
} from "./goalRuntime.ts";

const open = { status: null };
/** What waits on the user by question tags alone, with no thread asking for approval. */
const onYou = (rows: Parameters<typeof goalsAsks>[0]) =>
  goalsAsks(rows, { threads: [], live: new Set() }).length;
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

function withRuntime(status: NonNullable<GoalThread["runtime"]>["status"]): GoalThread {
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

function statusOf(goal: { status: Group["status"] }, requests: readonly GoalRequest[] = []) {
  return goalStatus(goal, requests);
}

type Link = { relation: "member" | "watches"; live: GoalThread | undefined };
const member = (live: GoalThread | undefined): Link => ({ relation: "member", live });
const runtimeOf = (links: readonly Link[]) => goalRuntime(goalAssignments(links));

describe("goal status", () => {
  it("reads on you from tagged questions, even over a recorded active, and honors closure", () => {
    expect(statusOf(open, [asked])).toEqual({ kind: "on you", count: 1 });
    expect(statusOf({ status: "active" }, [asked])).toEqual({ kind: "on you", count: 1 });
    expect(statusOf({ status: "done" }, [asked]).kind).toBe("done");
    expect(statusOf({ status: "dropped" }, [asked]).kind).toBe("dropped");
  });

  it("reads marked, not on you, for a needs-you mark with no tagged question", () => {
    expect(statusOf({ status: "needs_you" }).kind).toBe("marked");
    expect(statusOf({ status: "needs_you" }, [asked]).kind).toBe("on you");
  });

  it("leaves a recorded active goal open, never running, whatever its helpers do", () => {
    expect(statusOf({ status: "active" })).toEqual({ kind: "open", count: 0 });
    expect(runtimeOf([])).toMatchObject({ helpers: 0, running: 0 });
  });
});

describe("goal runtime", () => {
  it("counts only truly running helpers as running, apart from queued, starting and waiting", () => {
    const runtime = runtimeOf([
      member(withRuntime("running")),
      member(withRuntime("queued")),
      member(withRuntime("starting")),
      member(withRuntime("waiting")),
      { relation: "watches", live: withRuntime("running") },
    ]);
    expect(runtime).toMatchObject({ running: 1, queued: 1, starting: 1, waiting: 1, helpers: 4 });
    expect(goalRuntimeLabel(runtime)).toBe("1 running · 1 starting · 1 queued · 1 waiting");
  });

  it("reads a run blocked on another thread as waiting, not running", () => {
    const blocked = { ...withRuntime("running"), blockedOnThreadWait: true };
    expect(assignmentState(blocked)).toBe("waiting");
    expect(runtimeOf([member(blocked)]).running).toBe(0);
  });

  it("reads a running turn stopped on an approval or input as needing the user, not running", () => {
    const running = withRuntime("running");
    const approval = { ...running, hasPendingApprovals: true };
    const input = { ...running, hasPendingUserInput: true };
    const subagent = { ...running, pendingSubagentRequest: "approval" as const };
    expect(assignmentState(subagent)).toBe("running");
    const blocked = { ...subagent, blockedOnThreadWait: true };
    expect([approval, input, blocked].map(assignmentState)).toEqual([
      "needs approval",
      "needs input",
      "needs approval",
    ]);
    const runtime = runtimeOf([member(approval), member(input), member(running)]);
    expect(runtime.running).toBe(1);
    expect(goalRuntimeLabel(runtime)).toBe("1 needs approval · 1 needs input · 1 running");
    expect(goalAttention(open, false, runtimeOf([member(approval)]))).toBe(0);
  });

  it("keeps a helper awaiting delegated work under Now, including a child approval", () => {
    const parked = {
      ...withRuntime("idle"),
      pendingBackgroundTasks: [
        { taskId: "child", kind: "subagent" as const, childThreadId: ThreadId.make("child") },
      ],
    };
    expect(assignmentState(parked)).toBe("waiting");
    expect(assignmentState({ ...parked, pendingSubagentRequest: "approval" })).toBe(
      "needs approval",
    );
    expect(assignmentState({ ...parked, pendingBackgroundTasks: [] })).toBe("idle");
  });

  it("reports a failed helper as its last run outcome and never as a goal status", () => {
    const failed = [member(withRuntime("failed"))];
    expect(runtimeOf(failed)).toMatchObject({ running: 0, lastOutcome: { state: "failed" } });
    expect(statusOf(open).kind).toBe("open");
  });

  it("reads unknown, never finished, when a helper's live data is missing", () => {
    const runtime = runtimeOf([member(withRuntime("completed")), member(undefined)]);
    expect(runtime).toMatchObject({ unknown: 1, running: 0 });
    expect(runtimeOf([member(withRuntime("running")), member(undefined)]).running).toBe(1);
  });

  it("lists live assignments first, then past ones newest first, then unknown ones", () => {
    const at = (hour: number) => `2026-12-09T0${hour}:00:00.000Z`;
    const ended = (hour: number): GoalThread => ({
      ...idle,
      latestRun: {
        runId: `run-${hour}` as never,
        status: "completed",
        requestedAt: at(hour),
        startedAt: at(hour),
        completedAt: at(hour),
        assistantMessageId: null,
      },
    });
    const order = goalAssignments([
      { name: "older", live: ended(1) },
      { name: "gone", live: undefined },
      { name: "newer", live: ended(3) },
      { name: "now", live: withRuntime("queued") },
    ]).map((link) => [link.name, link.state]);
    expect(order).toEqual([
      ["now", "queued"],
      ["newer", "completed"],
      ["older", "completed"],
      ["gone", "unknown"],
    ]);
  });

  it("keeps threads of unknown state apart from finished runs", () => {
    const sections = assignmentSections(
      goalAssignments([
        { name: "done", live: withRuntime("completed") },
        { name: "gone", live: undefined },
        { name: "now", live: withRuntime("running") },
      ]),
    );
    const names = (list: ReadonlyArray<{ name: string }>) => list.map(({ name }) => name);
    expect([names(sections.live), names(sections.unknown), names(sections.past)]).toEqual([
      ["now"],
      ["gone"],
      ["done"],
    ]);
  });
});

describe("goal priority", () => {
  const row = (
    id: string,
    parentId: string | null,
    order: number,
    attention: number,
    latestAt: string | null,
  ) => ({ goal: { id, parentId, order }, attention, latest: latestAt ? { at: latestAt } : null });

  it("puts needs-you, then running, then idle, then halted, then finished goals first", () => {
    const rows = [
      row("finished", null, 0, 5, null),
      row("blocked", null, 1, 4, null),
      row("idle", null, 2, 3, null),
      row("running", null, 3, 1, null),
      row("asks", null, 4, 0, null),
    ];
    expect(prioritizeGoalRows(rows).map((r) => r.goal.id)).toEqual([
      "asks",
      "running",
      "idle",
      "blocked",
      "finished",
    ]);
  });

  it("keeps subgoals under their parent and lifts a parent by its most pressing subgoal", () => {
    const rows = [
      row("a", null, 0, 3, "2026-12-09T01:00:00.000Z"),
      row("b", null, 1, 3, "2026-12-09T02:00:00.000Z"),
      row("b1", "b", 0, 3, null),
      row("c", null, 2, 3, null),
      row("c1", "c", 0, 0, null),
    ];
    expect(prioritizeGoalRows(rows).map((r) => r.goal.id)).toEqual(["c", "c1", "b", "b1", "a"]);
  });

  it("keeps recorded order between equally pressing goals with no activity", () => {
    const rows = [row("second", null, 1, 3, null), row("first", null, 0, 3, null)];
    expect(prioritizeGoalRows(rows).map((r) => r.goal.id)).toEqual(["first", "second"]);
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
  const helperStateOf = (threads: (typeof finished)[], live: ReadonlySet<EnvironmentId>) =>
    initiativeGoals(projection, environmentId, initiative, threads, scopeOf(live))[0]
      ?.assignments[0]?.state;

  it("reads the helper unknown while its shell has not arrived", () => {
    expect(helperStateOf([], new Set([environmentId]))).toBe("unknown");
  });

  it("reads a cached helper on an environment that is not live as unknown", () => {
    expect(helperStateOf([finished], new Set())).toBe("unknown");
  });

  it("reads the helper's last run once the live environment lists it, leaving the goal open", () => {
    expect(helperStateOf([finished], new Set([environmentId]))).toBe("completed");
    const [row] = initiativeGoals(projection, environmentId, initiative, [finished], scope);
    expect(row?.status.kind).toBe("open");
  });

  it("dates a goal by its newest helper run or status change, never by its creation", () => {
    const later = "2026-12-10T00:00:00.000Z";
    const latestOf = (threads: (typeof finished)[], statusChangedAt: string | null = null) =>
      initiativeGoals(
        {
          ...projection,
          groups: [initiative, { ...projection.groups[1]!, statusChangedAt }],
        },
        environmentId,
        initiative,
        threads,
        scope,
      )[0]?.latest;
    expect(latestOf([])).toBeNull();
    const ended = shellOf(helperId, {
      ...withRuntime("completed"),
      latestRun: {
        runId: "run-1" as never,
        status: "completed",
        requestedAt: at,
        startedAt: at,
        completedAt: at,
        assistantMessageId: null,
      },
    });
    expect(latestOf([ended])).toEqual({ at, kind: "past run" });
    expect(latestOf([ended], later)).toEqual({ at: later, kind: "status" });
    const started = shellOf(helperId, {
      ...withRuntime("running"),
      runtime: { ...withRuntime("running").runtime!, activityStartedAt: later },
    });
    expect(latestOf([started], at)).toEqual({ at: later, kind: "live run" });
  });

  it("never marks the goal failed when its helper's run failed", () => {
    const failed = shellOf(helperId, withRuntime("failed"));
    const [row] = initiativeGoals(projection, environmentId, initiative, [failed], scope);
    expect(row?.status.kind).toBe("open");
    expect(row?.runtime.lastOutcome?.state).toBe("failed");
    expect(row?.attention).toBe(3);
  });

  describe("what is happening now", () => {
    const later = "2026-12-10T00:00:00.000Z";
    const nowOf = (threads: (typeof finished)[], goal: Partial<Group> = {}) =>
      goalNow(
        initiativeGoals(
          { ...projection, groups: [initiative, { ...projection.groups[1]!, ...goal }] },
          environmentId,
          initiative,
          threads,
          scope,
        )[0]!,
      );
    const ranAt = (status: "completed" | "failed", completedAt: string) =>
      shellOf(helperId, {
        ...withRuntime(status),
        latestRun: {
          runId: "run-1" as never,
          status,
          requestedAt: at,
          startedAt: at,
          completedAt,
          assistantMessageId: null,
        },
      });

    it("names the session working now with when its run started", () => {
      const running = shellOf(helperId, {
        ...withRuntime("running"),
        runtime: { ...withRuntime("running").runtime!, activityStartedAt: later },
      });
      expect(nowOf([running], { status: "active" })).toEqual({
        kind: "working",
        text: "Thread helper running",
        environmentId,
        at: later,
        live: true,
      });
    });

    it("tells a session stopped on the user and one waiting on other work from working", () => {
      expect(
        nowOf([shellOf(helperId, { ...withRuntime("running"), hasPendingApprovals: true })]),
      ).toMatchObject({ kind: "needs you", text: "Thread helper needs approval" });
      expect(nowOf([shellOf(helperId, withRuntime("queued"))])).toMatchObject({
        kind: "waiting",
        text: "Thread helper queued",
      });
      expect(nowOf([shellOf(helperId, withRuntime("waiting"))])).toMatchObject({
        kind: "waiting",
        text: "Thread helper waiting",
      });
    });

    it("says paused or blocked with the reason once no session is live", () => {
      expect(
        nowOf([finished], { status: "blocked", statusReason: "Needs staging access" }),
      ).toMatchObject({ kind: "blocked", text: "Blocked: Needs staging access" });
      expect(nowOf([], { status: "paused" })).toMatchObject({ kind: "paused", text: "Paused" });
    });

    it("reports a finished run as the session's outcome, never the goal's", () => {
      const now = nowOf([ranAt("completed", later)], { status: "active" });
      expect(now).toEqual({
        kind: "idle",
        text: "Thread helper last run completed",
        at: later,
        live: false,
      });
      expect(nowOf([ranAt("failed", later)]).text).toBe("Thread helper last run failed");
    });

    it("shows the lead's note when it is newer than the last run", () => {
      const noted = { notes: "Paging works.\nScroll restore still jumps.", notesEditedAt: later };
      expect(nowOf([ranAt("completed", at)], noted)).toMatchObject({
        kind: "note",
        text: "Paging works.",
        at: later,
      });
      expect(nowOf([ranAt("completed", later)], { ...noted, notesEditedAt: at }).text).toBe(
        "Thread helper last run completed",
      );
    });

    it("says unknown or nothing linked rather than inventing activity", () => {
      expect(nowOf([])).toMatchObject({ kind: "unknown", text: "Thread state unknown" });
      expect(
        goalNow(
          initiativeGoals(
            { ...projection, memberships: [] },
            environmentId,
            initiative,
            [],
            scope,
          )[0]!,
        ),
      ).toEqual({ kind: "idle", text: "No thread linked", at: null, live: false });
    });

    it("says done only from the goal's recorded status", () => {
      expect(
        nowOf([ranAt("completed", later)], { status: "done", statusChangedAt: later }),
      ).toEqual({ kind: "done", text: "Done", at: later, live: false });
    });
  });

  it("counts open goals apart from workload, naming only paused or blocked statuses", () => {
    const rows = initiativeGoals(
      {
        ...projection,
        groups: [
          initiative,
          { ...projection.groups[1]!, status: "active" },
          {
            ...group("00000000-0000-4000-8000-000000000006", "goal", initiativeId),
            status: "paused",
          },
        ],
      },
      environmentId,
      initiative,
      [shellOf(helperId, withRuntime("queued"))],
      scope,
    );
    expect(goalStripCounts(rows)).toMatchObject({
      working: 0,
      open: 2,
      recorded: [{ status: "paused", count: 1, label: "paused" }],
    });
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
    expect(page).toMatchObject({ unreadable: null, unavailable: [] });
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
    expect(goalStripCounts(rows)).toMatchObject({ marked: 0, incomplete: false });
    expect(onYou(rows)).toBe(1);
    const unread = initiativeGoals(
      { ...projection, groups: [initiative, marked] },
      environmentId,
      initiative,
      [],
      scope,
    );
    expect(goalStripCounts(unread)).toMatchObject({ marked: 1, incomplete: true });
    expect(onYou(unread)).toBe(0);
    expect(goalStripCounts(unread).recorded).toEqual([]);
  });

  it("counts each running helper thread once, leaving out watchers and finished goals", () => {
    const secondId = "00000000-0000-4000-8000-000000000004";
    const doneId = "00000000-0000-4000-8000-000000000005";
    const watcherId = ThreadId.make("watcher");
    const link = projection.memberships[0]!;
    const linkTo = (
      id: number,
      groupId: string,
      threadId: ThreadId,
      relation: "member" | "watches",
    ) => ({
      ...link,
      id: GroupMembershipId.make(`00000000-0000-4000-8000-00000000001${id}`),
      groupId: GroupId.make(groupId),
      thread: { environmentId, threadId },
      relation,
    });
    const rows = initiativeGoals(
      {
        ...projection,
        groups: [
          ...projection.groups,
          group(secondId, "goal", initiativeId),
          { ...group(doneId, "goal", initiativeId), status: "done" },
        ],
        memberships: [
          link,
          linkTo(1, secondId, helperId, "member"),
          linkTo(2, secondId, watcherId, "watches"),
          linkTo(3, doneId, ThreadId.make("late"), "member"),
        ],
      },
      environmentId,
      initiative,
      [
        shellOf(helperId, withRuntime("running")),
        shellOf(watcherId, withRuntime("running")),
        shellOf(ThreadId.make("late"), withRuntime("running")),
      ],
      scope,
    );
    expect(rows.map((row) => row.runtime.running)).toEqual([1, 1, 1]);
    expect(goalStripCounts(rows)).toMatchObject({ working: 1, open: 2 });
  });

  it("keeps a finished goal's question on its row and out of open counts, and unknown tags out", () => {
    const done = { ...projection.groups[1]!, status: "done" as const };
    const closedTag = shellOf(ThreadId.make("closed"), idle, [{ ref: "Q4", tag: goalId }]);
    const unknownTag = shellOf(ThreadId.make("unknown"), idle, [
      { ref: "Q5", tag: "00000000-0000-4000-8000-0000000000ff" },
    ]);
    const closed = { ...projection, groups: [initiative, done] };
    const threads = [finished, closedTag, unknownTag];
    const rows = initiativeGoals(closed, environmentId, initiative, threads, scope);
    expect(rows[0]?.status.kind).toBe("done");
    expect(rows[0]?.requests.map(({ ref }) => ref)).toEqual(["Q4"]);
    expect(onYou(rows)).toBe(0);
    expect(
      initiativeRequests(closed, environmentId, initiative, threads, scope).requests.map(
        ({ ref }) => ref,
      ),
    ).toEqual(["Q4"]);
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
    expect(onYou(rows)).toBe(1);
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

  it("keeps every question of a finished initiative, as closing it answers none", () => {
    const shipped = { ...initiative, status: "done" as const };
    const tagged = shellOf(ThreadId.make("tagged"), idle, [
      { ref: "Q1", tag: goalId },
      { ref: "Q2", tag: initiativeId },
    ]);
    const done = { ...projection, groups: [shipped, projection.groups[1]!] };
    const threads = [finished, tagged];
    const [row] = initiativeGoals(done, environmentId, shipped, threads, scope);
    expect(row?.status).toEqual({ kind: "on you", count: 1 });
    expect(
      initiativeRequests(done, environmentId, shipped, threads, scope)
        .requests.map(({ ref }) => ref)
        .toSorted(),
    ).toEqual(["Q1", "Q2"]);
  });

  it("says counts may be short when questions are off or the lead cannot be read", () => {
    const tagged = shellOf(ThreadId.make("tagged"), idle, [{ ref: "Q1", tag: goalId }]);
    const off = { live: new Set([environmentId]), questionsOn: [] };
    const rows = initiativeGoals(projection, environmentId, initiative, [finished, tagged], off);
    expect(rows[0]?.requests).toEqual([]);
    expect(rows[0]?.unreadable).toBe("questions off");
    expect(goalStripCounts(rows)).toMatchObject({ incomplete: true });
    expect(onYou(rows)).toBe(0);
    expect(
      initiativeRequests(projection, environmentId, initiative, [finished, tagged], off),
    ).toMatchObject({ requests: [], unreadable: "questions off" });
    const led = { ...initiative, leadThread: { environmentId, threadId: ThreadId.make("gone") } };
    const withLead = { ...projection, groups: [led, projection.groups[1]!] };
    expect(
      initiativeRequests(withLead, environmentId, led, [finished, tagged], scope),
    ).toMatchObject({
      requests: [{ ref: "Q1" }],
      unreadable: null,
      unavailable: [{ thread: led.leadThread, reason: "not loaded" }],
    });
  });
});

describe("goal staleness", () => {
  const added = "2026-12-01T00:00:00.000Z";
  const hour = 60 * 60 * 1000;
  const later = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(Date.parse(added) + ms));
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
      label: "1/3 parts · 1 dropped",
      detail: "1 of 3 parts done, 1 dropped, 1 open",
    });
    expect(subgoalProgress(goals("done", "done")).label).toBe("2/2 parts");
    expect(subgoalSummary({ done: 2, dropped: 0 })).toBe("Both parts are done.");
    expect(subgoalSummary({ done: 1, dropped: 0 })).toBe("Its part is done.");
    expect(subgoalSummary({ done: 3, dropped: 0 })).toBe("All 3 parts are done.");
    expect(subgoalSummary({ done: 1, dropped: 2 })).toBe(
      "Its parts are settled: 1 done, 2 dropped.",
    );
    expect(subgoalSummary({ done: 0, dropped: 2 })).toBe(
      "Its parts are settled: none done, 2 dropped.",
    );
  });

  it("counts a finished goal that no longer holds as open everywhere", () => {
    const broken = {
      ...group(3, "goal", 2, 0, "done"),
      keepChecking: { state: "wrong" } as NonNullable<Group["keepChecking"]>,
    };
    const groups = [initiative, group(2, "goal", 1, 0), broken, group(4, "goal", 2, 1, "done")];
    const rows = initiativeGoals(projection(groups), environmentId, initiative, [], {
      live: new Set([environmentId]),
      questionsOn: [environmentId],
    });
    expect(visibleGoalRows(rows, false).map(({ row }) => row.goal.id)).toEqual([id(2), id(3)]);
    // It is open, but nothing the agents recorded calls it so.
    expect(goalStripCounts(rows)).toMatchObject({ open: 2, recorded: [] });
    expect(rows[1]!.attention).toBeLessThan(rows[0]!.attention);
    expect(subgoalProgress(rows[0]!.subgoals).label).toBe("1/2 parts");
    expect(subgoalFinishOffer(rows[0]!, null)).toBeNull();
    // While it is open again, the check says nothing about it.
    expect(goalSettled({ ...broken, status: "active" })).toBe(false);
    expect(
      goalSettled({ ...broken, keepChecking: { ...broken.keepChecking, state: "unsure" } }),
    ).toBe(true);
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
    // A question on a finished goal still waits, so its goal and those above it show.
    const asking = rows.map((row) =>
      row.goal.name === "G5" ? { ...row, requests: [asked] } : row,
    );
    expect(visibleGoalRows(asking, false).map(({ row }) => row.goal.name)).toEqual([
      "G2",
      "G3",
      "G4",
      "G5",
      "G6",
    ]);
  });

  it("looks at each group once, however many arcs and goals ask for their tree", () => {
    let looks = 0;
    const arcs = [initiative, group(6, "initiative", null, 1)];
    const goals = [group(3, "goal", 2, 0), group(4, "goal", 1, 1), group(2, "goal", 1, 0)];
    const groups = [...arcs, ...goals, group(7, "goal", 6, 0)].map((entry) =>
      Object.defineProperty({ ...entry }, "kind", { get: () => (looks++, entry.kind) }),
    );
    const names = (arc: Group) => initiativeGoalTree(groups, arc).map(({ goal }) => goal.name);
    expect(arcs.map(names)).toEqual([["G2", "G3", "G4"], ["G7"]]);
    expect(looks).toBe(groups.length);
  });
});

describe("thread goals", () => {
  const at = "2026-12-09T00:00:00.000Z";
  const id = (n: number) => GroupId.make(`00000000-0000-4000-8000-00000000010${n}`);
  const lead = { environmentId, threadId: ThreadId.make("lead") };
  const helper = { environmentId, threadId: ThreadId.make("helper") };
  const group = (
    n: number,
    kind: Group["kind"],
    parent: number | null,
    status: Group["status"] = null,
  ): Group => ({
    id: id(n),
    name: `G${n}`,
    parentId: parent === null ? null : id(parent),
    homeProject: { environmentId, projectId: ProjectId.make("project-1") },
    kind,
    order: n,
    notes: "",
    notesEditedAt: null,
    status,
    statusChangedAt: null,
    leadThread: kind === "initiative" ? lead : null,
    briefRef: null,
    trackerLinks: [],
    createdAt: at,
    updatedAt: at,
  });
  const membership = (goal: number, relation: "member" | "watches") => ({
    id: GroupMembershipId.make(`00000000-0000-4000-8000-00000000020${goal}`),
    groupId: id(goal),
    thread: helper,
    relation,
    order: 0,
    addedBy: { kind: "user" as const },
    createdAt: at,
    updatedAt: at,
  });
  const projection = (
    groups: Group[],
    memberships: ReturnType<typeof membership>[] = [],
  ): GroupProjection => ({ sequence: 1, groups, memberships });
  const topLevel = {
    lineage: { rootThreadId: lead.threadId, parentThreadId: null, relationshipToParent: null },
    delegatedFrom: null,
  } as const;
  const subagent = {
    lineage: {
      rootThreadId: lead.threadId,
      parentThreadId: lead.threadId,
      relationshipToParent: "subagent",
    },
    delegatedFrom: null,
  } as const;

  it("gives a top-level lead the goals of its open initiatives, skipping finished ones", () => {
    const view = threadGoals(
      projection([
        group(1, "initiative", null),
        group(2, "goal", 1),
        group(3, "goal", 2),
        group(4, "initiative", null, "done"),
        group(5, "goal", 4),
      ]),
      lead,
      topLevel,
    );
    expect(view?.kind).toBe("lead");
    expect(view?.kind === "lead" && view.goals.map((goal) => goal.id)).toEqual([id(2), id(3)]);
  });

  it("shows a fork the goals it leads, without inheriting the parent's goals", () => {
    const fork = {
      lineage: {
        rootThreadId: helper.threadId,
        parentThreadId: helper.threadId,
        relationshipToParent: "fork",
      },
      delegatedFrom: null,
    } as const;
    const groups = projection([group(1, "initiative", null), group(2, "goal", 1)]);
    expect(threadGoals(groups, lead, fork)?.kind).toBe("lead");
    expect(
      threadGoals(groups, lead, { ...fork, lineage: { ...fork.lineage, sideChat: true } }),
    ).toBeNull();
    expect(threadGoals(groups, helper, fork)).toBeNull();
  });

  it("shows nothing for a lead whose initiatives have no goals, or for a side chat of it", () => {
    expect(threadGoals(projection([group(1, "initiative", null)]), lead, topLevel)).toBeNull();
    const withGoal = projection([group(1, "initiative", null), group(2, "goal", 1)]);
    expect(
      threadGoals(withGoal, lead, {
        ...topLevel,
        lineage: { ...topLevel.lineage, sideChat: true },
      }),
    ).toBeNull();
  });

  it("gives a subagent member its open goal with the initiative's lead, never a watched goal", () => {
    const groups = [group(1, "initiative", null), group(2, "goal", 1), group(3, "goal", 1)];
    const view = threadGoals(
      projection(groups, [membership(2, "watches"), membership(3, "member")]),
      helper,
      subagent,
    );
    expect(view).toMatchObject({ kind: "helping", goal: { id: id(3) }, lead });
    expect(
      threadGoals(projection(groups, [membership(2, "watches")]), helper, subagent),
    ).toBeNull();
  });

  it("treats a delegated thread as a helper and a top-level member as neither", () => {
    const linked = projection(
      [group(1, "initiative", null), group(2, "goal", 1)],
      [membership(2, "member")],
    );
    const delegated = {
      ...topLevel,
      delegatedFrom: { environmentId, threadId: lead.threadId, title: "Lead" },
    };
    expect(threadGoals(linked, helper, delegated)?.kind).toBe("helping");
    expect(threadGoals(linked, helper, topLevel)).toBeNull();
  });

  it("drops a helper's goal once it is done", () => {
    const done = projection(
      [group(1, "initiative", null), group(2, "goal", 1, "done")],
      [membership(2, "member")],
    );
    expect(threadGoals(done, helper, subagent)).toBeNull();
  });
});

it("keeps the groups of a computer that says nothing as last known, and drops them once it refuses", () => {
  const groups = [{ status: "needs_you" }, { status: "blocked" }];
  const said = { sequence: 1, groups, memberships: [] } as unknown as GroupProjection;
  const answered = keepLastKnownGroups(new Map(), [[environmentId, said]]);
  expect(answered.get(environmentId)).toBe(said);

  const silent = keepLastKnownGroups(answered, [[environmentId, null]]);
  const kept = silent.get(environmentId)!;
  expect(kept.groups.every(isLastKnown)).toBe(true);
  // The user may have answered by now, but what held a goal up is still the best guess.
  expect(kept.groups.map(({ status }) => status)).toEqual(["active", "blocked"]);
  // The same object while nothing changes, so no arc is worked out again.
  expect(keepLastKnownGroups(silent, [[environmentId, null]]).get(environmentId)).toBe(kept);
  // Reconnected, but the answer is still the one from before.
  expect(keepLastKnownGroups(silent, [[environmentId, said]]).get(environmentId)).toBe(kept);
  const anew = { ...said };
  expect(keepLastKnownGroups(silent, [[environmentId, anew]]).get(environmentId)).toBe(anew);

  const refused = keepLastKnownGroups(silent, [[environmentId, "refused"]]);
  expect(refused.size).toBe(0);
  expect(keepLastKnownGroups(refused, [[environmentId, null]]).size).toBe(0);
  expect(keepLastKnownGroups(silent, []).size).toBe(0);
});

it("gives a decision sent again after a failure the same id, and any other a new one", () => {
  let count = 0;
  const ids = repeatableCommandIds(() => CommandId.make(`id-${++count}`));
  const groupId = GroupId.make("00000000-0000-4000-8000-000000000001");
  const look = { type: "group.check-now", groupId, seen: { id: "watch", revision: 1 } } as const;
  expect(ids.idFor([look])).toBe("id-1");
  expect(ids.idFor([{ ...look }])).toBe("id-1");
  expect(ids.idFor([{ ...look, seen: { id: "watch", revision: 2 } }])).toBe("id-2");
  ids.succeeded();
  expect(ids.idFor([{ ...look, seen: { id: "watch", revision: 2 } }])).toBe("id-3");
});

it("reads a decision's source again once its thread is changed or gone, not while it works", () => {
  const thread = { environmentId, threadId: ThreadId.make("source") };
  const goal = {
    decisions: [{ id: "d", version: 1, source: thread }],
  } as unknown as Pick<Group, "decisions">;
  const run = (completedAt: string | null, updatedAt: string, status = "completed") => ({
    latestRun: { runId: "run-1", status, completedAt } as never,
    updatedAt,
  });
  const version = (shell: ReturnType<typeof run> | null) =>
    decisionSourcesVersion(goal, () => shell);
  const settled = version(run("at 1", "at 1"));
  expect(version(run("at 1", "at 1"))).toBe(settled);
  const others = [run("at 1", "at 2"), run("at 1", "at 1", "rolled_back"), null].map(version);
  expect(new Set([settled, ...others]).size).toBe(4);
  expect(version(run(null, "at 1", "running"))).toBe(version(run(null, "at 2", "running")));
});
