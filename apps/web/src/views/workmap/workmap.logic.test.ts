import {
  EnvironmentId,
  GroupId,
  GroupMembershipId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type Group,
  type GroupMembership,
  type GroupProjection,
  type ThreadPullRequestLink,
} from "@weave/contracts";
import { recordServerClock } from "@weave/client-runtime/clock";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { threadActivities, withThreadActivity } from "@weave/client-runtime/thread-activity";
import { describe, expect, it } from "vite-plus/test";

import { resolveSidebarRowStatus } from "../../components/Sidebar.logic";
import { sidebarThreadNeed } from "../../components/sidebar/sidebarArcs.logic";
import {
  buildInitiativeRows,
  buildWorkmap,
  latestRunTimeline,
  NO_INITIATIVE_LANE_KEY,
  WORKMAP_STALL_LIMIT_MS,
  type WorkmapModel,
  type WorkmapThreadInput,
} from "./workmap.logic";

const home = EnvironmentId.make("home");
const remote = EnvironmentId.make("remote");
const project = ProjectId.make("project");
const otherProject = ProjectId.make("other");
const time = "2026-01-01T00:00:00.000Z";
const now = Date.parse("2026-01-01T12:00:00.000Z");

function uuid(n: number) {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

function runtime(
  status: NonNullable<WorkmapThreadInput["runtime"]>["status"],
  updatedAt = time,
  extra: Partial<NonNullable<WorkmapThreadInput["runtime"]>> = {},
): NonNullable<WorkmapThreadInput["runtime"]> {
  return {
    status,
    activeRunId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: null,
    lastError: null,
    updatedAt,
    ...extra,
  };
}

function thread(id: string, overrides: Partial<WorkmapThreadInput> = {}): WorkmapThreadInput {
  return {
    environmentId: home,
    id: ThreadId.make(id),
    projectId: project,
    title: id,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: ThreadId.make(id) },
    delegatedFrom: null,
    runtime: runtime("running"),
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    goal: null,
    createdAt: time,
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
    ...overrides,
  };
}

function subagentOf(parent: string, id: string, overrides: Partial<WorkmapThreadInput> = {}) {
  return thread(id, {
    lineage: {
      parentThreadId: ThreadId.make(parent),
      relationshipToParent: "subagent",
      rootThreadId: ThreadId.make(parent),
    },
    ...overrides,
  });
}

function group(n: number, overrides: Partial<Group> = {}): Group {
  return {
    id: GroupId.make(uuid(n)),
    name: `Group ${n}`,
    homeProject: { environmentId: home, projectId: project },
    parentId: null,
    kind: "initiative",
    order: n,
    notes: "",
    notesEditedAt: null,
    status: "active",
    statusChangedAt: null,
    leadThread: null,
    briefRef: null,
    trackerLinks: [],
    createdAt: time,
    updatedAt: time,
    ...overrides,
  };
}

let membershipSeed = 0;
function member(
  target: Group,
  threadId: string,
  order = 0,
  relation: GroupMembership["relation"] = "member",
): GroupMembership {
  membershipSeed += 1;
  return {
    id: GroupMembershipId.make(uuid(1000 + membershipSeed)),
    groupId: target.id,
    thread: { environmentId: home, threadId: ThreadId.make(threadId) },
    relation,
    order,
    addedBy: { kind: "user" },
    createdAt: time,
    updatedAt: time,
  };
}

function projection(
  groups: ReadonlyArray<Group>,
  memberships: ReadonlyArray<GroupMembership>,
): ReadonlyMap<EnvironmentId, Pick<GroupProjection, "groups" | "memberships">> {
  return new Map([[home, { groups, memberships }]]);
}

const activitiesOf = (threads: ReadonlyArray<WorkmapThreadInput>, live = [home, remote]) =>
  threadActivities(threads as ReadonlyArray<EnvironmentThreadShell>, new Set(live));

function build(
  threads: ReadonlyArray<WorkmapThreadInput>,
  options: Partial<Parameters<typeof buildWorkmap>[0]> = {},
): WorkmapModel {
  return buildWorkmap({
    threads,
    activities: activitiesOf(threads),
    questionsOn: [home, remote],
    live: new Set([home, remote]),
    groups: new Map(),
    scope: null,
    showSettled: false,
    now,
    ...options,
  });
}

/** Each lane as its name and its rows, indented by depth. */
function outline(model: WorkmapModel) {
  return model.lanes.map((lane) => [
    lane.initiative?.name ?? "No initiative",
    lane.threads.map((entry) => `${"  ".repeat(entry.depth)}${entry.title}`),
  ]);
}

function row(model: WorkmapModel, title: string) {
  const found = model.lanes.flatMap((lane) => lane.threads).find((entry) => entry.title === title);
  if (!found) throw new Error(`no row ${title}`);
  return found;
}

describe("buildWorkmap lanes", () => {
  it("puts each initiative's threads in its own lane, in initiative order, before threads in none", () => {
    const ci = group(2, {
      name: "Faster CI",
      leadThread: { environmentId: home, threadId: ThreadId.make("lead") },
    });
    const design = group(1, { name: "Workflow design" });
    const model = build(
      [
        thread("loose", { createdAt: "2026-01-01T00:00:01.000Z" }),
        thread("second", { createdAt: "2026-01-01T00:00:00.500Z" }),
        thread("first", { createdAt: "2026-01-01T00:00:03.000Z" }),
        thread("lead", { createdAt: "2026-01-01T00:00:09.000Z" }),
        thread("cards"),
      ],
      {
        groups: projection(
          [ci, design],
          [
            member(ci, "second", 2),
            member(ci, "first", 1),
            member(ci, "lead", 5),
            member(design, "cards"),
          ],
        ),
      },
    );
    expect(outline(model)).toEqual([
      ["Workflow design", ["cards"]],
      ["Faster CI", ["lead", "first", "second"]],
      ["No initiative", ["loose"]],
    ]);
    expect(model.lanes.at(-1)?.key).toBe(NO_INITIATIVE_LANE_KEY);
    expect(row(model, "lead").lead).toBe(true);
    expect(row(model, "first").lead).toBe(false);
  });

  it("places a goal's members in the goal's initiative and lists their goals as work items", () => {
    const initiative = group(1, { name: "Faster CI" });
    const warm = group(2, { kind: "goal", parentId: initiative.id, name: "Warm cache", order: 2 });
    const measure = group(3, {
      kind: "goal",
      parentId: initiative.id,
      name: "Measure cold start",
      order: 1,
      status: "done",
    });
    const model = build(
      [
        thread("cache", {
          goal: { objective: "Cut setup to 30s", status: "active" },
        }),
      ],
      {
        groups: projection(
          [initiative, warm, measure],
          [member(warm, "cache"), member(measure, "cache")],
        ),
      },
    );
    expect(outline(model)).toEqual([["Faster CI", ["cache"]]]);
    expect(row(model, "cache").workItems).toEqual([
      { key: `goal:${measure.id}`, title: "Measure cold start", done: true, status: "done" },
      { key: `goal:${warm.id}`, title: "Warm cache", done: false, status: "open" },
      { key: "provider-goal", title: "Cut setup to 30s", done: false, status: "working" },
    ]);
  });

  it("ignores watches and plain groups outside any initiative, and survives a parent cycle", () => {
    const initiative = group(1, { name: "Faster CI" });
    const folder = group(2, { kind: "group", name: "Folder" });
    const loopA = group(3, { kind: "group" });
    const loopB = group(4, { kind: "group", parentId: loopA.id });
    const cyclic = { ...loopA, parentId: loopB.id };
    const model = build([thread("watcher"), thread("filed"), thread("looped")], {
      groups: projection(
        [initiative, folder, cyclic, loopB],
        [
          member(initiative, "watcher", 0, "watches"),
          member(folder, "filed"),
          member(cyclic, "looped"),
        ],
      ),
    });
    expect(outline(model)).toEqual([["No initiative", ["filed", "looped", "watcher"]]]);
  });

  it("nests subagents and delegated threads under their parent, in the parent's lane", () => {
    const initiative = group(1, { name: "Faster CI" });
    const model = build(
      [
        subagentOf("lead", "bench", { createdAt: "2026-01-01T00:00:02.000Z" }),
        subagentOf("bench", "probe"),
        thread("lead"),
        thread("reviewer", {
          environmentId: remote,
          projectId: otherProject,
          createdAt: "2026-01-01T00:00:01.000Z",
          delegatedFrom: { environmentId: home, threadId: ThreadId.make("lead"), title: "lead" },
        }),
        thread("orphan", {
          lineage: {
            parentThreadId: ThreadId.make("gone"),
            relationshipToParent: "subagent",
            rootThreadId: ThreadId.make("gone"),
          },
        }),
      ],
      { groups: projection([initiative], [member(initiative, "lead")]) },
    );
    expect(outline(model)).toEqual([
      ["Faster CI", ["lead", "  reviewer", "  bench", "    probe"]],
      ["No initiative", ["orphan"]],
    ]);
    expect(row(model, "bench")).toMatchObject({ parentKey: "home:lead", childCount: 1 });
    expect(row(model, "lead").childCount).toBe(2);
  });

  it("gives the same rows and order whatever order the threads arrive in", () => {
    const initiative = group(1);
    const a = thread("a", { createdAt: "2026-01-01T00:00:03.000Z" });
    const b = thread("b", { createdAt: "2026-01-01T00:00:01.000Z" });
    const c = subagentOf("a", "c");
    const d = subagentOf("a", "d");
    const e = thread("e");
    const groups = projection([initiative], [member(initiative, "a"), member(initiative, "e")]);
    const forward = build([a, b, c, d, e], { groups });
    expect(build([e, d, c, b, a], { groups })).toEqual(forward);
    expect(build([c, a, e, b, d], { groups })).toEqual(forward);
  });
});

describe("buildWorkmap scope and visibility", () => {
  it("keeps one project's threads and the delegated threads under them", () => {
    const model = build(
      [
        thread("mine"),
        thread("theirs", { projectId: otherProject }),
        thread("helper", {
          environmentId: remote,
          projectId: otherProject,
          delegatedFrom: { environmentId: home, threadId: ThreadId.make("mine"), title: "mine" },
        }),
      ],
      { scope: { environmentId: home, projectId: project } },
    );
    expect(outline(model)).toEqual([["No initiative", ["mine", "  helper"]]]);
  });

  it("leaves out archived, deleted and side-chat threads", () => {
    const model = build([
      thread("kept"),
      thread("archived", { archivedAt: time }),
      thread("deleted", { deletedAt: time }),
      thread("aside", {
        lineage: {
          parentThreadId: ThreadId.make("kept"),
          relationshipToParent: null,
          rootThreadId: ThreadId.make("kept"),
          sideChat: true,
        },
      }),
    ]);
    expect(outline(model)).toEqual([["No initiative", ["kept"]]]);
  });

  it("hides settled threads by default, counts them, and lifts their children to the top level", () => {
    const threads = [
      thread("done", { settledOverride: "settled" }),
      subagentOf("done", "still-going"),
    ];
    const hidden = build(threads);
    expect(outline(hidden)).toEqual([["No initiative", ["still-going"]]]);
    expect(hidden.hiddenSettledCount).toBe(1);
    const shown = build(threads, { showSettled: true });
    expect(outline(shown)).toEqual([["No initiative", ["done", "  still-going"]]]);
    expect(row(shown, "done").state).toBe("settled");
    expect(shown.hiddenSettledCount).toBe(0);
    const focused = build(threads, { focusKey: row(shown, "done").key });
    expect(outline(focused)).toEqual(outline(shown));
    const chain = build(
      [
        thread("root"),
        subagentOf("root", "done", { settledOverride: "settled" }),
        threads[1]!,
        subagentOf("still-going", "leaf"),
      ],
      {
        focusKey: row(shown, "still-going").key,
      },
    );
    expect(row(chain, "still-going").parentKey).toBeNull();
    expect(row(chain, "leaf").parentKey).toBe(row(chain, "still-going").key);
  });

  it("returns no lanes when nothing is in scope", () => {
    expect(
      build([thread("elsewhere", { projectId: otherProject })], {
        scope: { environmentId: home, projectId: project },
      }),
    ).toEqual({ lanes: [], stalledCount: 0, hiddenSettledCount: 0 });
  });
});

describe("buildWorkmap thread state", () => {
  it.each([
    ["a running turn", thread("t"), "working"],
    ["a run blocked on another thread", thread("t", { blockedOnThreadWait: true }), "waiting"],
    ["a queued turn", thread("t", { runtime: runtime("queued") }), "waiting"],
    ["a pending approval", thread("t", { hasPendingApprovals: true }), "needs-you"],
    [
      "a pending question form",
      thread("t", { hasPendingUserInput: true, runtime: null }),
      "needs-you",
    ],
    ["a failed run", thread("t", { runtime: runtime("failed") }), "needs-you"],
    [
      "an idle thread with an open question",
      thread("t", {
        runtime: runtime("completed"),
        waitingCounts: { question: 1, task: 0 },
      }),
      "needs-you",
    ],
    ["an idle thread with nothing open", thread("t", { runtime: runtime("completed") }), "idle"],
  ] as const)("reads %s as %s", (_name, input, state) => {
    expect(row(build([input]), "t").state).toBe(state);
  });

  it("shows an open question over whatever runs, just where the sidebar does", () => {
    const asking = {
      waitingCounts: { question: 1, task: 0 },
      latestRun: { status: "failed", completedAt: "2026-01-01T02:00:00.000Z" } as never,
    };
    const seen = "2026-01-01T03:00:00.000Z";
    const cases = [
      [thread("t", asking)],
      [thread("t", { ...asking, runtime: runtime("completed") }), subagentOf("t", "helper")],
      [thread("t", { blockedOnThreadWait: true, waitingCounts: { question: 0, task: 1 } })],
      [thread("t", { pendingSubagentRequest: "user_input" })],
      [thread("t", { runtime: runtime("failed"), latestRun: asking.latestRun })],
      [
        thread("t", {
          runtime: runtime("failed"),
          latestRun: asking.latestRun,
          lastVisitedAt: seen,
        }),
      ],
      [
        thread("t", {
          runtime: runtime("failed", time, { lastErrorClass: "usage_limit" }),
          latestRun: asking.latestRun,
          lastVisitedAt: seen,
        }),
      ],
      [thread("t")],
    ];
    const needs = (questionsOn: EnvironmentId[]) =>
      cases.map((threads) => {
        const [subject] = threads as [EnvironmentThreadShell];
        const status = withThreadActivity(
          resolveSidebarRowStatus(subject),
          activitiesOf(threads).get("home:t"),
        );
        const sidebar = sidebarThreadNeed(subject, status, questionsOn.length > 0) !== null;
        const workmap = row(build(threads, { questionsOn }), "t").status === "needs you";
        expect(workmap).toBe(sidebar);
        return workmap;
      });
    expect(needs([home])).toEqual([true, true, true, true, true, false, true, false]);
    expect(needs([])).toEqual([false, false, false, true, true, false, true, false]);
  });

  it("claims no work on a computer out of reach", () => {
    const threads = [thread("t")];
    expect(row(build(threads, { activities: activitiesOf(threads, [remote]) }), "t")).toMatchObject(
      {
        state: "unknown",
        status: "open",
      },
    );
  });

  it("keeps what held a thread up on a computer out of reach, but not what it asked", () => {
    const arc = group(1);
    const paused = group(2, { kind: "goal", parentId: arc.id, status: "paused" });
    const ended = { status: "completed", completedAt: "2026-01-01T02:00:00.000Z" } as never;
    const threads = [
      thread("held", { runtime: null, latestRun: ended, lastVisitedAt: time }),
      thread("asks", { runtime: null, waitingCounts: { question: 2, task: 0 } }),
    ];
    const away = {
      activities: activitiesOf(threads, []),
      live: new Set<EnvironmentId>(),
    };
    const groups = projection([arc, paused], [member(paused, "held")]);
    const known = build(threads, { ...away, groups });
    expect(row(known, "held")).toMatchObject({ status: "paused", live: false });
    expect(row(known, "asks")).toMatchObject({
      state: "unknown",
      status: "open",
      openQuestions: 0,
    });
    // Nothing says what the thread works on, so its ended turn is not called news.
    expect(row(build(threads, away), "held")).toMatchObject({ state: "unknown", status: "open" });
  });

  it("counts open questions from the rows when the server sent no counts", () => {
    const model = build([
      thread("t", {
        waiting: [
          { kind: "question", ref: "Q1", key: "q1", title: "Which cache?", state: "open" },
          { kind: "question", ref: "Q2", key: "q2", title: "Answered", state: "open", sent: true },
          { kind: "question", ref: "Q3", key: "q3", title: "Old", state: "settled" },
          { kind: "task", ref: "T1", key: "t1", title: "Sign in", state: "open" },
        ],
      }),
    ]);
    expect(row(model, "t").openQuestions).toBe(1);
  });
});

it("marks an idle thread with what holds its goal up, and only while the goal is open", () => {
  const arc = group(1);
  const goal = (n: number, status: Group["status"]) =>
    group(n, { kind: "goal", parentId: arc.id, status });
  const goals = [goal(2, "blocked"), goal(3, "paused"), goal(4, "active"), goal(5, "done")];
  const { lanes } = buildWorkmap({
    threads: goals.map(({ name }) =>
      thread(name, {
        runtime: null,
        ...(name === "Group 5" && {
          latestRun: { status: "completed", completedAt: "2026-01-01T02:00:00.000Z" } as never,
          lastVisitedAt: time,
        }),
      }),
    ),
    activities: new Map(),
    questionsOn: [],
    live: new Set([home]),
    groups: projection(
      [arc, ...goals],
      goals.map((entry) => member(entry, entry.name)),
    ),
    scope: null,
    showSettled: false,
    now,
  });
  expect(lanes[0]!.threads.map(({ state, status }) => [state, status])).toEqual([
    ["idle", "blocked"],
    ["idle", "paused"],
    ["idle", "open"],
    ["idle", "new reply"],
  ]);
  expect(
    lanes[0]!.threads.flatMap(({ workItems }) => workItems.map((item) => item.status)),
  ).toEqual(["blocked", "paused", "open", "done"]);
});

describe("buildWorkmap waits", () => {
  const blockedSince = (ms: number) => runtime("running", new Date(now - ms).toISOString());

  it("shows a helper's approval over the wait it has stalled in, which stays as detail", () => {
    const stuck = { blockedOnThreadWait: true, runtime: blockedSince(2 * WORKMAP_STALL_LIMIT_MS) };
    expect(row(build([thread("t", stuck)]), "t")).toMatchObject({
      status: "blocked",
      stalled: true,
    });
    expect(
      row(build([thread("t", { ...stuck, pendingSubagentRequest: "approval" })]), "t"),
    ).toMatchObject({ state: "needs-you", status: "needs you", stalled: true });
  });

  it("calls a wait stalled only while nothing runs below it and its computer answers", () => {
    const long = { blockedOnThreadWait: true, runtime: blockedSince(2 * WORKMAP_STALL_LIMIT_MS) };
    const helped = build([thread("t", long), subagentOf("t", "helper")]);
    expect(row(helped, "t")).toMatchObject({ status: "working", stalled: false });
    const asking = { ...long, waitingCounts: { question: 1, task: 0 } };
    expect(row(build([thread("t", asking), subagentOf("t", "helper")]), "t")).toMatchObject({
      status: "needs you",
      stalled: false,
    });
    const alone = [thread("t", long)];
    const away = build(alone, { activities: activitiesOf(alone, [remote]) });
    expect(row(away, "t")).toMatchObject({ state: "unknown", status: "open", stalled: false });
    expect([helped.stalledCount, away.stalledCount]).toEqual([0, 0]);
  });

  it("names the threads a blocked run waits on and links the ones on the map", () => {
    const model = build(
      [
        thread("waiter", {
          blockedOnThreadWait: true,
          runtime: blockedSince(60_000),
          awaitedThreads: [
            { threadId: ThreadId.make("shown"), delegated: false },
            { threadId: ThreadId.make("elsewhere"), delegated: true },
            { threadId: ThreadId.make("unknown"), delegated: false },
          ],
        }),
        thread("shown"),
        thread("elsewhere", { projectId: otherProject }),
      ],
      { scope: { environmentId: home, projectId: project } },
    );
    expect(row(model, "waiter")).toMatchObject({
      waitingSince: new Date(now - 60_000).toISOString(),
      stalled: false,
      waits: [
        {
          key: "home:shown",
          targetKey: "home:shown",
          title: "shown",
          delegated: false,
          failing: false,
        },
        {
          key: "home:elsewhere",
          targetKey: null,
          title: "elsewhere",
          delegated: true,
          failing: false,
        },
        {
          key: "home:unknown",
          targetKey: null,
          title: null,
          delegated: false,
          failing: false,
        },
      ],
    });
    expect(model.stalledCount).toBe(0);
  });

  it("marks a wait stalled once it passes the limit or its target fails", () => {
    const model = build([
      thread("old", {
        blockedOnThreadWait: true,
        runtime: blockedSince(WORKMAP_STALL_LIMIT_MS + 1),
      }),
      thread("at-limit", {
        blockedOnThreadWait: true,
        runtime: blockedSince(WORKMAP_STALL_LIMIT_MS),
      }),
      thread("on-failure", {
        blockedOnThreadWait: true,
        runtime: blockedSince(1_000),
        awaitedThreads: [{ threadId: ThreadId.make("broken"), delegated: false }],
      }),
      thread("broken", { runtime: runtime("failed") }),
      thread("idle-old", { runtime: runtime("completed", new Date(0).toISOString()) }),
    ]);
    expect(row(model, "old").stalled).toBe(true);
    expect(row(model, "at-limit").stalled).toBe(false);
    expect(row(model, "on-failure")).toMatchObject({ stalled: true, waits: [{ failing: true }] });
    expect(row(model, "idle-old")).toMatchObject({ stalled: false, waitingSince: null, waits: [] });
    expect(model.stalledCount).toBe(2);
  });
});

it("aligns latest runs on one time scale and keeps incomplete or invalid intervals unknown", () => {
  const stamp = (seconds: number) => new Date(now + seconds * 1000).toISOString();
  const row = (
    id: string,
    startedAt: string | null,
    completedAt: string | null,
    status: "running" | "waiting" | "completed" = "completed",
  ) => ({
    id: ThreadId.make(id),
    environmentId: home,
    latestRun: { startedAt, completedAt, status },
  });
  const threads = [
    row("completed", stamp(0), stamp(2)),
    row("waiting", stamp(1), null, "waiting"),
    row("missing-end", stamp(0), null),
    row("missing-start", null, stamp(4)),
    row("reversed", stamp(3), stamp(2)),
    row("invalid", "invalid", stamp(2)),
  ];
  expect([...latestRunTimeline(threads, now + 4000)]).toEqual([
    ["home:completed", { offset: 0, width: 50, durationMs: 2000, active: false }],
    ["home:waiting", { offset: 25, width: 75, durationMs: 3000, active: true }],
  ]);
  expect(latestRunTimeline(threads, now + 5000).get("home:waiting")).toEqual({
    offset: 20,
    width: 80,
    durationMs: 4000,
    active: true,
  });
  expect([...latestRunTimeline([row("new", stamp(1), null, "running")], now)]).toEqual([
    ["home:new", { offset: 0, width: 0, durationMs: 0, active: true }],
  ]);
});

it("aligns remote run timestamps with the client clock", () => {
  const environmentId = EnvironmentId.make("timeline-remote");
  recordServerClock(environmentId, {
    serverTimeMs: now + 5000,
    requestedAtMs: now,
    receivedAtMs: now,
  });
  const run = (seconds: number) => ({
    startedAt: new Date(now + seconds * 1000).toISOString(),
    completedAt: null,
    status: "running" as const,
  });
  expect([
    ...latestRunTimeline(
      [
        { id: ThreadId.make("local"), environmentId: home, latestRun: run(0) },
        { id: ThreadId.make("remote"), environmentId, latestRun: run(5) },
      ],
      now + 2000,
    ).values(),
  ]).toEqual([
    { offset: 0, width: 100, durationMs: 2000, active: true },
    { offset: 0, width: 100, durationMs: 2000, active: true },
  ]);
});

it("offers check starters only for an unambiguous exact member with an open persisted link", () => {
  const initiative = group(1);
  const goal = group(2, { kind: "goal", parentId: initiative.id });
  const other = group(3, { kind: "goal", parentId: initiative.id });
  const link: ThreadPullRequestLink = {
    host: "github.com",
    repository: "owner/repo",
    number: 1,
    url: "https://github.com/owner/repo/pull/1",
    source: "manual",
    linkedAt: time,
    stack: null,
    snapshot: {
      state: "open",
      title: "Change",
      headBranch: "change",
      baseBranch: "main",
      isDraft: false,
      updatedAt: time,
      syncedAt: time,
    },
  };
  const linked = { ...thread("work"), pullRequests: [link] };
  const assignment = member(goal, "work");
  const requestIndex = { byGroup: new Map(), truncated: new Set<string>() };
  function cue(
    threads: WorkmapThreadInput[],
    memberships: GroupMembership[] = [assignment],
    overrides: Partial<Group> = {},
    initiativeOverrides: Partial<Group> = {},
  ) {
    return buildInitiativeRows({
      threads,
      groups: projection(
        [{ ...initiative, ...initiativeOverrides }, { ...goal, ...overrides }, other],
        memberships,
      ),
      scope: null,
      requests: requestIndex,
    }).rows[0]?.goals[0]?.offerCheckStarters;
  }

  const shared = buildInitiativeRows({
    threads: [linked, thread("focus")],
    groups: projection([initiative, goal], [assignment, member(goal, "focus")]),
    scope: null,
    requests: requestIndex,
    flowKeys: new Set(["home:focus"]),
  }).rows[0]?.goals[0];
  expect(shared?.threads.map((t) => t.id)).toEqual(["focus"]);
  expect(shared?.offerCheckStarters).toBe(false);
  expect(cue([linked])).toBe(true);
  expect(cue([{ ...linked, pullRequests: [] }])).toBe(false);
  expect(cue([thread("work")])).toBe(false);
  expect(cue([{ ...linked, pullRequests: [{ ...link, source: "stack-dismissed" }] }])).toBe(false);
  expect(cue([{ ...linked, pullRequests: [link, { ...link, number: 2 }] }])).toBe(false);
  expect(cue([{ ...linked, environmentId: remote }, thread("work")])).toBe(false);
  expect(cue([linked], [{ ...assignment, relation: "watches" }])).toBe(false);
  expect(cue([linked], [])).toBe(false);
  expect(cue([linked], [assignment, member(other, "work")])).toBe(false);
  expect(cue([linked], [assignment], { status: "paused" })).toBe(false);
  expect(cue([linked], [assignment], {}, { status: "done" })).toBe(false);
  const paused = { ...other, status: "paused" as const };
  const nested = { ...goal, parentId: paused.id };
  const nestedRow = buildInitiativeRows({
    threads: [linked],
    groups: projection([initiative, paused, nested], [assignment]),
    scope: null,
    requests: requestIndex,
  }).rows[0]?.goals.find((item) => item.goal.id === nested.id);
  expect(nestedRow).toMatchObject({ allowCheckStarters: false, offerCheckStarters: false });
});
