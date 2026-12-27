import {
  EnvironmentId,
  GroupId,
  ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
  ThreadId,
  type Group,
  type GroupProjection,
} from "@weave/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, onTestFinished } from "vite-plus/test";

import { scopeThreadRef, scopedThreadKey } from "../environment/index.ts";
import type { EnvironmentThreadShell } from "../state/models.ts";
import { arcKey, createThreadStandingAtoms } from "../state/threadStandings.ts";
import {
  arcAttention,
  knownGroups,
  threadActivities,
  threadAsks,
  withThreadActivity,
} from "./threadActivity.ts";

const home = EnvironmentId.make("home");
const away = EnvironmentId.make("away");
const live = new Set([home, away]);

function shell(
  id: string,
  status: string | null,
  extra: Partial<Record<keyof EnvironmentThreadShell, unknown>> = {},
) {
  return {
    environmentId: home,
    id: ThreadId.make(id),
    title: id,
    archivedAt: null,
    settledOverride: null,
    updatedAt: "2026-01-01T00:00:00.000Z",
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
    delegatedFrom: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    latestRun: null,
    runtime: status === null ? null : { status, updatedAt: "2026-01-01T00:00:00.000Z" },
    ...extra,
  } as unknown as EnvironmentThreadShell;
}
const under = (parent: string, id: string, status: string | null, extra = {}) =>
  shell(id, status, {
    lineage: { parentThreadId: parent, relationshipToParent: "subagent", rootThreadId: parent },
    ...extra,
  });
const key = (id: string, environmentId = home) =>
  scopedThreadKey(scopeThreadRef(environmentId, ThreadId.make(id)));

describe("what a thread and its helpers do", () => {
  const waitsOnThread = { blockedOnThreadWait: true };
  it.each<[string, EnvironmentThreadShell[], string | undefined]>([
    ["a running turn", [shell("t", "running")], "working"],
    ["a queued turn", [shell("t", "queued")], "waiting"],
    ["a provider that waits", [shell("t", "waiting")], "waiting"],
    [
      "a turn that waits for a separate thread",
      [shell("t", "running", waitsOnThread), shell("other", "running")],
      "waiting",
    ],
    [
      "a turn that waits for its running helper",
      [shell("t", "running", waitsOnThread), under("t", "helper", "running")],
      "working",
    ],
    [
      "a helper's helper that runs",
      [shell("t", null), under("t", "helper", "queued"), under("helper", "deep", "running")],
      "working",
    ],
    [
      "a provider's own subagent that has no thread",
      [shell("t", "idle", { pendingBackgroundTasks: [{ taskId: "a", kind: "subagent" }] })],
      "working",
    ],
    [
      "a subagent whose thread is queued",
      [
        shell("t", "idle", {
          pendingBackgroundTasks: [
            { taskId: "a", kind: "subagent", childThreadId: ThreadId.make("helper") },
          ],
        }),
        under("t", "helper", "queued"),
      ],
      "waiting",
    ],
    [
      "nothing left to run",
      [shell("t", "completed"), under("t", "helper", "completed")],
      undefined,
    ],
  ])("reads %s", (_, threads, activity) => {
    expect(threadActivities(threads, live).get(key("t"))).toBe(activity);
  });

  it("claims no live work for a computer out of reach, but still for helpers elsewhere", () => {
    const parent = shell("t", "running");
    const onlyAway = new Set([away]);
    expect(threadActivities([parent], onlyAway).get(key("t"))).toBe("unknown");
    expect(threadActivities([shell("rest", "completed")], onlyAway).size).toBe(0);
    const helper = shell("helper", "running", {
      environmentId: away,
      delegatedFrom: { environmentId: home, threadId: "t" },
    });
    expect(threadActivities([parent, helper], onlyAway).get(key("t"))).toBe("working");
  });

  it("counts helpers into a thread's own status without hiding what it asks", () => {
    expect(withThreadActivity("ready", "working")).toBe("working");
    expect(withThreadActivity("working", "waiting")).toBe("waiting");
    expect(withThreadActivity("working", "unknown")).toBe("ready");
    expect(withThreadActivity("approval", "working")).toBe("approval");
    expect(withThreadActivity("failed", "working")).toBe("failed");
    // This client is still launching it, so no list of threads knows its runtime.
    expect(withThreadActivity("preparing", undefined)).toBe("preparing");
  });
});

const groupId = (n: number) => GroupId.make(`00000000-0000-4000-8000-00000000000${n}`);
const group = (n: number, status: string, extra: Partial<Group> = {}) =>
  ({
    id: groupId(n),
    name: `G${n}`,
    kind: n === 1 ? "initiative" : "goal",
    parentId: n === 1 ? null : groupId(1),
    homeProject: { environmentId: home, projectId: "p" },
    order: n,
    notes: "",
    notesEditedAt: null,
    status,
    statusChangedAt: null,
    leadThread: null,
    trackerLinks: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...extra,
  }) as unknown as Group;
const member = (n: number, thread: string) => ({
  id: `${n}:${thread}`,
  groupId: groupId(n),
  thread: scopeThreadRef(home, ThreadId.make(thread)),
  relation: "member",
  order: 0,
});
const project = (groups: Group[], memberships: ReturnType<typeof member>[]) =>
  ({ sequence: 1, groups, memberships }) as unknown as GroupProjection;

describe("what an arc asks for", () => {
  const here = (projection: GroupProjection) => knownGroups(new Map([[home, projection]]));
  const scope = { live, questionsOn: [] };
  const asks = (projection: GroupProjection, threads: EnvironmentThreadShell[] = []) =>
    arcAttention(projection, home, projection.groups[0]!, threads, scope, here(projection));

  it("counts a goal marked for the user that no thread works on", () => {
    expect(asks(project([group(1, "active"), group(2, "needs_you")], []))).toEqual({
      needsYou: [groupId(2)],
      blocked: [],
      stop: null,
    });
  });

  it("counts a goal and its asking thread once, and a loose asking thread by itself", () => {
    const projection = project(
      [group(1, "active"), group(2, "active"), group(3, "blocked")],
      [member(1, "a"), member(2, "a"), member(1, "b")],
    );
    const asking = { hasPendingUserInput: true };
    expect(
      asks(projection, [shell("a", "running", asking), shell("b", "running", asking)]),
    ).toEqual({
      needsYou: [`${key("a")}:input`, `${key("b")}:input`],
      blocked: [groupId(3)],
      stop: null,
    });
  });

  it("says that the user stopped its lead, until the lead or a helper of it goes on", () => {
    const stoppedAt = "2026-01-02T10:00:00.000Z";
    const projection = project(
      [
        group(1, "active", { leadThread: scopeThreadRef(home, ThreadId.make("lead")) }),
        group(2, "active"),
      ],
      [member(2, "lead")],
    );
    const lead = shell("lead", "idle", {
      latestRun: { status: "interrupted", completedAt: "2026-01-02T10:00:02.000Z" },
      latestRunStoppedByUserAt: stoppedAt,
    });
    const stopOf = (...threads: EnvironmentThreadShell[]) => asks(projection, threads).stop;
    expect(stopOf(lead)).toEqual({ text: "Stopped by you", at: stoppedAt });
    // Its turn had ended by itself; the stop cut a helper, which no list has to hold.
    const resting = shell("lead", "completed", {
      latestRun: { status: "completed", completedAt: "2026-01-02T09:55:00.000Z" },
      latestRunHelpersStoppedByUserAt: stoppedAt,
    });
    expect(stopOf(resting)).toEqual({ text: "Stopped by you", at: stoppedAt });
    expect(stopOf(resting, under("lead", "helper", "running"))).toBeNull();
    // A helper stopped on its own thread is no stop of the arc.
    const helper = under("lead", "helper", "interrupted", {
      latestRun: { status: "interrupted", completedAt: "2026-01-02T10:00:02.000Z" },
      latestRunStoppedByUserAt: stoppedAt,
    });
    const { latestRunHelpersStoppedByUserAt: _, ...untouched } = resting;
    expect(stopOf(untouched as EnvironmentThreadShell, helper)).toBeNull();
    expect(stopOf(shell("lead", "running"))).toBeNull();
    expect(stopOf(lead, under("lead", "helper", "running"))).toBeNull();
    const reported = { ...projection.groups[1]!, reportedAt: "2026-01-02T10:05:00.000Z" };
    const after = { ...projection, groups: [projection.groups[0]!, reported] };
    expect(asks(after, [lead]).stop).toBeNull();
  });

  it("leaves out what a computer out of reach last asked, its own or passed up", () => {
    const projection = project([group(1, "active")], [member(1, "a"), member(1, "b")]);
    const threads = [
      shell("a", "running", { hasPendingApprovals: true }),
      shell("b", "running", { blockedOnThreadWait: true, pendingSubagentRequest: "approval" }),
      shell("helper", "running", {
        environmentId: away,
        hasPendingApprovals: true,
        delegatedFrom: { environmentId: home, threadId: "b" },
      }),
    ];
    const needs = (reachable: EnvironmentId[]) =>
      arcAttention(
        projection,
        home,
        projection.groups[0]!,
        threads,
        { live: new Set(reachable), questionsOn: [] },
        here(projection),
      ).needsYou;
    expect(needs([home, away])).toEqual([
      `${key("a")}:approval`,
      `${key("helper", away)}:approval`,
    ]);
    expect(needs([home])).toEqual([`${key("a")}:approval`]);
    expect(needs([away])).toEqual([]);
  });

  const question = (id: string, about?: number) => ({
    kind: "question",
    ref: id,
    key: id,
    title: id,
    state: "open",
    ...(about && { targetGroupId: groupId(about) }),
  });
  const waiting = (id: string, items: ReturnType<typeof question>[], extra = {}) =>
    shell(id, null, {
      waiting: items,
      waitingCounts: { question: items.length, task: 0 },
      ...extra,
    });
  const count = (
    projection: GroupProjection,
    threads: EnvironmentThreadShell[],
    known = here(projection),
  ) => {
    const all = { live, questionsOn: [home, away] };
    return arcAttention(projection, home, projection.groups[0]!, threads, all, known).needsYou
      .length;
  };

  it("counts each question, approval and failed thread as one", () => {
    const projection = project(
      [group(1, "active"), group(2, "active")],
      [member(1, "loose"), member(2, "a"), member(2, "failed")],
    );
    const three = [question("q1", 2), question("q2", 2), question("q3", 2)];
    expect(count(projection, [waiting("a", three)])).toBe(3);
    expect(count(projection, [waiting("a", three, { hasPendingApprovals: true })])).toBe(4);
    const failed = shell("failed", "failed");
    expect(count(projection, [waiting("a", three), failed])).toBe(4);
    // One about the arc itself, and two that say nothing of what they are about.
    const loose = [question("q1", 1), question("q2"), question("q3")];
    expect(count(projection, [waiting("a", three), waiting("loose", loose), failed])).toBe(7);
  });

  it("asks once for a new chat whose message never went out, until Retry", () => {
    const asks = (heldByRestart: "not-sent" | undefined, lastErrorCode: string | null) =>
      threadAsks(
        [
          shell("export", "failed", {
            heldByRestart,
            runtime: { status: "failed", lastErrorCode, updatedAt: "2026-01-01T00:00:00.000Z" },
            latestRun: { status: "failed", completedAt: "2026-01-01T00:00:00.000Z" },
          }),
        ],
        { threads: [], live, questionsOn: [home] },
      ).map(({ text }) => text);
    const setupFailed = ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE;
    expect(asks("not-sent", setupFailed)).toEqual(["export: Not sent"]);
    expect(asks(undefined, setupFailed)).toEqual(["export stopped on an error"]);
    // Two different things: the turn before it failed, and a restart holds the next message.
    expect(asks("not-sent", null)).toEqual(["export stopped on an error", "export: Not sent"]);
  });

  it("names the row a waiting task opens", () => {
    const task = shell("a", null, {
      waiting: [{ ...question("t1"), kind: "task" }],
      waitingCounts: { question: 0, task: 1 },
    });
    expect(threadAsks([task], { threads: [task], live, questionsOn: [home] })).toMatchObject([
      { kind: "task", rowKey: `${key("a")}:tasks:t1` },
    ]);
  });

  it("counts a mark without a question once, with or without a thread that says why", () => {
    const projection = project([group(1, "active"), group(2, "needs_you")], [member(2, "a")]);
    expect(count(projection, [waiting("a", [])])).toBe(1);
    expect(count(projection, [waiting("a", [question("q1")])])).toBe(1);
    expect(count(projection, [waiting("a", [question("q1"), question("q2")])])).toBe(2);
  });

  it("leaves a question to the arc it is about", () => {
    const groups = [group(1, "active"), group(2, "active", { kind: "initiative", parentId: null })];
    const projection = project(groups, [member(1, "a"), member(2, "a")]);
    const threads = [waiting("a", [question("q1", 2)])];
    expect(count(projection, threads)).toBe(0);
    expect(count(project(groups.toReversed(), [...projection.memberships] as never), threads)).toBe(
      1,
    );
  });

  it("counts what the helpers of its threads ask, but leaves their failures to their parent", () => {
    const projection = project([group(1, "active"), group(2, "done")], [member(2, "a")]);
    const lineage = { parentThreadId: "a", relationshipToParent: "subagent", rootThreadId: "a" };
    const deep = { ...lineage, parentThreadId: "helper" };
    const threads = [
      waiting("a", []),
      waiting("helper", [question("q1")], { lineage }),
      waiting("deep", [question("q2")], { lineage: deep, runtime: { status: "failed" } }),
    ];
    expect(count(projection, threads)).toBe(2);
  });

  it("reads what a question is about on the question's own computer", () => {
    const projection = project(
      [group(1, "active")],
      [{ ...member(1, "b"), thread: scopeThreadRef(away, ThreadId.make("b")) }],
    );
    const threads = [waiting("b", [question("q1", 5)], { environmentId: away })];
    const there = project([group(5, "active")], []);
    const both = new Map([
      [home, projection],
      [away, there],
    ]);
    expect(count(projection, threads, knownGroups(both))).toBe(0);
    // The same id on this computer is another group.
    const same = project([group(1, "active"), group(5, "active")], [
      ...projection.memberships,
    ] as never);
    expect(count(same, threads)).toBe(1);
  });

  it("counts a finished arc as an open one, because closing it answers nothing", () => {
    const threads = [waiting("a", [question("q1", 2), question("q2")])];
    const links = [member(1, "a"), member(2, "a")];
    for (const status of ["active", "done"])
      expect(count(project([group(1, status), group(2, "done")], links), threads)).toBe(2);
  });
});

it("wakes a heading only when one of its own threads or arcs says something new", () => {
  const threadShellsAtom = Atom.make([shell("a", null), shell("b", null)]);
  const projection = (status: string) =>
    project([group(1, "active"), group(2, status)], [member(1, "a"), member(2, "a")]);
  const projectionsAtom = Atom.make<ReadonlyMap<EnvironmentId, GroupProjection>>(
    new Map([[home, projection("active")]]),
  );
  const standings = createThreadStandingAtoms({
    threadShellsAtom,
    liveEnvironmentIdsAtom: Atom.make<ReadonlySet<EnvironmentId>>(live),
    projectionsAtom,
    waitingCardsEnvironmentIdsAtom: Atom.make<ReadonlyArray<EnvironmentId>>([]),
  });
  const registry = AtomRegistry.make();
  onTestFinished(() => registry.dispose());
  const wakes = [0, 0, 0, 0];
  for (const [index, atom] of [
    standings.activitiesAmong([key("a")]),
    standings.goalsAmong([key("b")]),
    standings.attentionAmong([arcKey(home, "another")]),
    standings.attentionAmong([arcKey(home, groupId(1))]),
  ].entries()) {
    onTestFinished(registry.subscribe<unknown>(atom, () => (wakes[index]! += 1)));
    registry.get<unknown>(atom);
  }
  registry.set(threadShellsAtom, [shell("a", null), shell("b", "running")]);
  registry.set(projectionsAtom, new Map([[home, projection("blocked")]]));
  expect(wakes).toEqual([0, 0, 0, 1]);
  registry.set(threadShellsAtom, [shell("a", "running"), shell("b", "running")]);
  expect(wakes).toEqual([1, 0, 0, 1]);
});

it("wakes a row only when its own thread's goals or arcs say something new", () => {
  const projection = (note: string, status: string, name = "G1") =>
    project(
      [group(1, "active", { name }), group(2, status), group(3, "active", { notes: note })],
      [member(1, "a"), member(2, "a"), member(3, "b"), member(1, "b")],
    );
  const projectionsAtom = Atom.make<ReadonlyMap<EnvironmentId, GroupProjection>>(
    new Map([[home, projection("old", "active")]]),
  );
  const standings = createThreadStandingAtoms({
    threadShellsAtom: Atom.make([shell("a", null), shell("b", null)]),
    liveEnvironmentIdsAtom: Atom.make<ReadonlySet<EnvironmentId>>(live),
    projectionsAtom,
    waitingCardsEnvironmentIdsAtom: Atom.make<ReadonlyArray<EnvironmentId>>([]),
  });
  const registry = AtomRegistry.make();
  onTestFinished(() => registry.dispose());
  const wakes: Record<string, number> = {};
  const watch = (label: string, atom: Atom.Atom<unknown>) => {
    wakes[label] = 0;
    onTestFinished(registry.subscribe(atom, () => (wakes[label]! += 1)));
    registry.get(atom);
  };
  for (const id of ["a", "b"]) {
    const ref = scopeThreadRef(home, ThreadId.make(id));
    watch(`goals ${id}`, standings.openGoalsAtom(ref));
    watch(`arcs ${id}`, standings.arcsAtom(ref));
  }
  watch("attention", standings.arcAttentionAtom(home, groupId(1)));

  registry.set(projectionsAtom, new Map([[home, projection("new", "active")]]));
  expect(wakes).toEqual({ "goals a": 0, "arcs a": 0, "goals b": 0, "arcs b": 0, attention: 0 });

  registry.set(projectionsAtom, new Map([[home, projection("new", "blocked")]]));
  expect(wakes).toEqual({ "goals a": 1, "arcs a": 0, "goals b": 0, "arcs b": 0, attention: 1 });
});
