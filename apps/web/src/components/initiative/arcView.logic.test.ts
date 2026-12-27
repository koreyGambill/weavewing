import type { GoalRequestScope } from "@weave/client-runtime/goal-requests";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import {
  EnvironmentId,
  GoalCheckId,
  GroupId,
  GroupMembershipId,
  ProjectId,
  ThreadId,
  type GoalCheck,
  type Group,
  type GroupMembership,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";
import { arcProgress } from "./arcPage.logic";
import { arcView, arcWaiting, createArcViews, keepArcViews, listedGoals } from "./arcView.logic";
import { closeArcQuestion } from "./closeArc";
import {
  filterInitiatives,
  initiativeSections,
  type InitiativeFilter,
} from "./initiativeBrowser.logic";

const environmentId = EnvironmentId.make("env");
const at = "2026-12-01T00:00:00.000Z";
const scope: GoalRequestScope = { live: new Set([environmentId]), questionsOn: [environmentId] };
const idOf = (id: number) =>
  GroupId.make(`00000000-0000-4000-8000-${String(id).padStart(12, "0")}`);
const group = (id: number, parent: number | null, extra: Partial<Group> = {}): Group => ({
  id: idOf(id),
  name: `Goal ${id}`,
  parentId: parent === null ? null : idOf(parent),
  homeProject: { environmentId, projectId: ProjectId.make("project") },
  kind: parent === null ? "initiative" : "goal",
  order: id,
  notes: "",
  notesEditedAt: null,
  status: null,
  statusChangedAt: null,
  leadThread: null,
  briefRef: null,
  trackerLinks: [],
  createdAt: at,
  updatedAt: at,
  ...extra,
});
const check = (id: number, title: string, status: GoalCheck["status"]): GoalCheck => ({
  id: GoalCheckId.make(`00000000-0000-4000-8000-${String(id).padStart(12, "0")}`),
  title,
  kind: "verification",
  status,
  version: 1,
  recordedBy: { kind: "user" },
  recordedAt: at,
  withdrawn: false,
});
/** A thread that asks about each of these goals; `hidden` more wait than it lists. */
const asker = (id: string, goals: readonly number[], hidden = 0) =>
  ({
    environmentId,
    id: ThreadId.make(id),
    title: id,
    archivedAt: null,
    runtime: null,
    hasQueuedRun: false,
    updatedAt: at,
    lineage: { parentThreadId: null },
    waiting: goals.map((goal, index) => ({
      kind: "question",
      ref: `Q${index + 1}`,
      key: `${id}-${index}`,
      title: `About ${goal}?`,
      state: "open",
      since: at,
      targetGroupId: idOf(goal),
    })),
    waitingCounts: { question: goals.length + hidden, task: 0 },
  }) as unknown as EnvironmentThreadShell;
const member = (goal: number, thread: string): GroupMembership => ({
  id: GroupMembershipId.make(`00000000-0000-4000-8000-9${String(goal).padStart(11, "0")}`),
  groupId: idOf(goal),
  thread: { environmentId, threadId: ThreadId.make(thread) },
  relation: "member",
  order: 0,
  addedBy: { kind: "user" },
  createdAt: at,
  updatedAt: at,
});

const viewsOf = (
  groups: readonly Group[],
  threads: readonly EnvironmentThreadShell[] = [],
  memberships: readonly GroupMembership[] = [],
) =>
  initiativeSections(
    environmentId,
    // Every snapshot comes from the server as new objects.
    structuredClone({ sequence: 1, groups: [...groups], memberships: [...memberships] }),
    threads,
    scope,
    null,
    undefined,
  ).map((section) => arcView(section, threads, scope, new Set()));
const listed = (
  view: ReturnType<typeof arcView>,
  options: Partial<Parameters<typeof listedGoals>[1]> = {},
) => {
  const ids = listedGoals(view, {
    matching: null,
    finishedShown: false,
    selected: null,
    ...options,
  });
  return view.lines.filter(({ row }) => ids.has(row.goal.id)).map(({ row }) => row.goal.name);
};

it("counts what waits in an arc by question, on finished goals and in a closed arc too", () => {
  const goals = [
    group(2, 1),
    group(3, 1, { status: "done" }),
    group(4, 1, { status: "needs_you" }),
  ];
  const threads = [asker("a", [2, 2, 3, 1])];
  for (const status of ["active", "done"] as const) {
    const [view] = viewsOf([group(1, null, { status }), ...goals], threads);
    // Two on goal 2, one on the finished goal, one about the arc, and one mark that names nothing.
    expect(view!.needsYou).toBe(5);
    expect(view!.own).toHaveLength(1);
    // The finished goal asks, so it does not wait behind the finished ones.
    expect(listed(view!)).toEqual(["Goal 2", "Goal 3", "Goal 4"]);
  }
});

it("says what a goal marked as needing you needs", () => {
  const asking = group(2, 1, { status: "needs_you", statusReason: "Pick a provider" });
  expect(viewsOf([group(1, null), asking])[0]!.lines[0]).toMatchObject({
    note: { kind: "ask", asks: [], need: "Pick a provider" },
    statusText: "Needs you: Pick a provider",
  });
});

it("gathers what an arc waits on, each ask once, with its goal, and its blocked goals", () => {
  const [view] = viewsOf(
    [
      group(1, null),
      group(2, 1),
      group(3, 1, { status: "needs_you", statusReason: "Pick a provider" }),
      group(4, 1, { status: "blocked", statusReason: "No printer." }),
    ],
    [asker("a", [2, 1, 2])],
  );
  const { needsYou, blocked } = arcWaiting(view!);
  expect(needsYou.map(({ goal, ask, need }) => [goal?.name, ask?.text, need])).toEqual([
    [undefined, "About 1?", null],
    ["Goal 2", "About 2?", null],
    ["Goal 2", "About 2?", null],
    ["Goal 3", undefined, "Pick a provider"],
  ]);
  expect(blocked).toEqual([
    { goal: expect.objectContaining({ name: "Goal 4" }), reason: "No printer." },
  ]);
});

it("finds goals by their status words and leaves only what needs the user", () => {
  const views = viewsOf(
    [
      group(1, null, { name: "Shop" }),
      group(2, 1),
      group(3, 1, { status: "needs_you" }),
      group(4, 1, { status: "blocked", statusReason: "No printer." }),
      group(5, 1, { status: "done", notes: "Nothing here needs you." }),
      group(6, 1, { name: "Open the doors" }),
      group(7, null, { name: "Quiet arc" }),
      group(8, 7),
      group(9, null, { name: "Asks for itself" }),
      group(10, 9),
    ],
    [asker("a", [2, 9])],
  );
  const found = (query: string, filter: InitiativeFilter = "all") =>
    filterInitiatives(
      views.map(({ section }) => section),
      false,
      filter,
      query,
      (section) => views.find((view) => view.section === section)!,
    ).map(({ section, rows }) => [section.initiative.name, ...rows.map(({ goal }) => goal.name)]);
  expect(found("needs you")).toEqual([["Shop", "Goal 2", "Goal 3", "Goal 5"]]);
  for (const word of ["blocked", "block"]) expect(found(word)).toEqual([["Shop", "Goal 4"]]);
  for (const word of ["done", "finished"]) expect(found(word)).toEqual([["Shop", "Goal 5"]]);
  // Nearly every goal is open, so the word finds only names.
  expect(found("open")).toEqual([["Shop", "Open the doors"]]);
  expect(found("", "needs you")).toEqual([["Shop", "Goal 2", "Goal 3"], ["Asks for itself"]]);
  expect(found("goal 3", "needs you")).toEqual([["Shop", "Goal 3"]]);
});

it("leads to every question that still waits, also deep under finished goals, and to no other", () => {
  const groups = [
    group(1, null),
    group(2, 1, { status: "done" }),
    group(3, 2, { status: "done" }),
    group(4, 3, { status: "done" }),
    group(5, 1, { status: "done" }),
    group(6, 1),
  ];
  const asking = asker("a", [4, 5, 5, 4]);
  // Dismissed, answered and sent ones ask for nothing. A dismissed one leaves the list altogether.
  const [first, snoozed, sent, last] = asking.waiting!;
  const waiting = [first!, { ...snoozed!, state: "deferred" }, { ...sent!, sent: true }, last!];
  const [view] = viewsOf(groups, [{ ...asking, waiting } as EnvironmentThreadShell]);
  expect(listed(view!)).toEqual(["Goal 2", "Goal 3", "Goal 4", "Goal 6"]);
  expect(view!.lines.map(({ note }) => (note?.kind === "ask" ? note.asks.length : 0))).toEqual([
    0, 0, 2, 0, 0,
  ]);
});

it("says the count may be short when a thread lists fewer questions than wait", () => {
  const groups = [group(1, null), group(2, 1)];
  const sure = viewsOf(groups, [asker("a", [2])], [member(2, "a")])[0]!;
  expect(sure).toMatchObject({ unsure: false, unloaded: false });
  const cut = viewsOf(groups, [asker("a", [2], 3)], [member(2, "a")])[0]!;
  expect(cut).toMatchObject({ unsure: true });
  const missing = viewsOf(groups, [], [member(2, "a")])[0]!;
  expect(missing).toMatchObject({ unsure: false, unloaded: true });
});

it("sets a goal apart by its question, then its hold-up, then its failed check", () => {
  const failing = { checks: [check(1, "Prints", "failed"), check(2, "Cuts", "failed")] };
  const held = { status: "blocked" as const, statusReason: "No printer." };
  const [view] = viewsOf(
    [
      group(1, null),
      group(2, 1, { ...failing, ...held }),
      group(3, 1, { ...failing, ...held }),
      group(4, 1, failing),
      group(5, 1, { ...failing, status: "done" }),
      group(6, 1),
    ],
    [asker("a", [2])],
  );
  expect(view!.lines.map(({ note }) => note)).toEqual([
    expect.objectContaining({ kind: "ask" }),
    { kind: "halted", text: "No printer." },
    { kind: "failed", text: "Prints", more: 1 },
    null,
    null,
  ]);
});

it("lists a finished goal that no longer holds, until it is open again", () => {
  const keepChecking = { state: "wrong" } as NonNullable<Group["keepChecking"]>;
  const goals = (status: Group["status"]) => [
    group(1, null),
    group(2, 1),
    group(3, 1, { status, keepChecking }),
    group(4, 1, { status: "done", keepChecking: { ...keepChecking, state: "unsure" } }),
  ];
  const [red] = viewsOf(goals("done"));
  expect(red!.lines.map(({ note }) => note)).toEqual([null, { kind: "broken" }, null]);
  expect(listed(red!)).toEqual(["Goal 2", "Goal 3"]);
  expect(arcProgress(red!.section.rows).text).toBe("1 of 3 goals done");
  // A question on it is counted, but does not stand in for what is wrong.
  const [asked] = viewsOf(goals("done"), [asker("a", [3])]);
  expect(asked!.needsYou).toBe(1);
  expect(asked!.lines[1]).toMatchObject({ status: "broken", note: { kind: "broken" } });
  const [open] = viewsOf(goals("active"));
  expect(open!.lines[1]!.note).toBeNull();
});

it("lists what a search finds with the goals above it", () => {
  const [view] = viewsOf([group(1, null), group(2, 1), group(3, 2), group(4, 3), group(5, 1)]);
  expect(listed(view!, { matching: new Set([idOf(4)]) })).toEqual(["Goal 2", "Goal 3", "Goal 4"]);
});

it("keeps every arc but the one that changed", () => {
  const groups = [group(1, null), group(2, 1), group(10, null), group(11, 10)];
  const before = viewsOf(groups);
  expect(keepArcViews(before, viewsOf(groups))).toBe(before);
  const renamed = groups.map((entry) =>
    entry.id === idOf(11) ? { ...entry, name: "Renamed" } : entry,
  );
  const after = keepArcViews(before, viewsOf(renamed));
  expect(after[0]).toBe(before[0]);
  expect(after[1]!.section.rows[0]!.goal.name).toBe("Renamed");
  const asked = keepArcViews(before, viewsOf(groups, [asker("a", [2])]));
  expect(asked[0]).not.toBe(before[0]);
  expect(asked[1]).toBe(before[1]);
  // The words and the time stay, but the line must open the approval that waits now.
  const approving = (id: string) => ({
    ...asker("a", []),
    hasPendingApprovals: true,
    source: { pendingRuntimeRequest: { id, kind: "command", createdAt: DateTime.makeUnsafe(at) } },
  });
  const waitsOn = (id: string) =>
    viewsOf(groups, [approving(id) as unknown as EnvironmentThreadShell], [member(2, "a")]);
  const first = waitsOn("request-1");
  expect(keepArcViews(first, waitsOn("request-1"))).toBe(first);
  expect(keepArcViews(first, waitsOn("request-2"))[0]!.lines[0]!.note).toMatchObject({
    asks: [{ requestId: "request-2" }],
  });
});

it("reads again only the arcs a changed thread is about", () => {
  const readViews = createArcViews();
  const projection = {
    sequence: 1,
    groups: [group(1, null), group(2, 1), group(10, null), group(11, 10)],
    memberships: [member(2, "worker")],
  };
  const read = (...threads: EnvironmentThreadShell[]) => [
    ...readViews([{ environmentId, projection }], threads, scope).values(),
  ];
  const [worker, other] = [asker("worker", []), asker("other", [])];
  const before = read(worker, other);
  const unrelated = read(worker, { ...other, title: "Renamed" });
  expect(unrelated[0]).toBe(before[0]);
  expect(unrelated[1]).toBe(before[1]);
  const working = read({ ...worker, title: "Renamed" }, other);
  expect(working[0]!.section.rows[0]!.links[0]!.shell!.title).toBe("Renamed");
  expect(working[1]).toBe(before[1]);
  const asked = read(worker, asker("other", [11]));
  expect(asked[1]!.needsYou).toBe(1);
});

it("asks before closing an arc only when something is left, and says how much", () => {
  const nothing = { goals: 0, asks: 0, unsure: false };
  expect(closeArcQuestion("Labels", nothing)).toBeNull();
  expect(closeArcQuestion("Labels", { goals: 5, asks: 1, unsure: false })).toBe(
    'Close "Labels"?\n5 goals are not finished, and 1 thing needs you. They stay in the arc, and you can reopen it.',
  );
  expect(closeArcQuestion("Labels", { ...nothing, asks: 2, unsure: true })).toContain(
    "At least 2 things need you.",
  );
  expect(closeArcQuestion("Labels", { ...nothing, unsure: true })).toContain(
    "not every thread can be checked",
  );
});
