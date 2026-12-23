import {
  EnvironmentId,
  GroupId,
  ThreadId,
  type Group,
  type GroupProjection,
} from "@weave/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, onTestFinished } from "vite-plus/test";

import { scopeThreadRef, scopedThreadKey } from "../environment/index.ts";
import type { EnvironmentThreadShell } from "../state/models.ts";
import { arcKey, createThreadStandingAtoms } from "../state/threadStandings.ts";
import { arcAttention, threadActivities, withThreadActivity } from "./threadActivity.ts";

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
const under = (parent: string, id: string, status: string | null) =>
  shell(id, status, {
    lineage: { parentThreadId: parent, relationshipToParent: "subagent", rootThreadId: parent },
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
  const scope = { live, questionsOn: [] };
  const asks = (projection: GroupProjection, threads: EnvironmentThreadShell[] = []) =>
    arcAttention(projection, home, projection.groups[0]!, threads, scope);

  it("counts a goal marked for the user that no thread works on", () => {
    expect(asks(project([group(1, "active"), group(2, "needs_you")], []))).toEqual({
      needsYou: [groupId(2)],
      blocked: [],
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
    ).toEqual({ needsYou: [groupId(2), key("b")], blocked: [groupId(3)] });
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
      arcAttention(projection, home, projection.groups[0]!, threads, {
        live: new Set(reachable),
        questionsOn: [],
      }).needsYou;
    expect(needs([home, away])).toEqual([key("a"), key("b")]);
    expect(needs([home])).toEqual([key("a")]);
    expect(needs([away])).toEqual([]);
  });

  it("asks nothing once the arc is finished", () => {
    expect(asks(project([group(1, "done"), group(2, "needs_you")], []))).toEqual({
      needsYou: [],
      blocked: [],
    });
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
