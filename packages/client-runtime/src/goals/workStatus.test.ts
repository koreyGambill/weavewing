import { EnvironmentId, GroupId, ThreadId, type GroupProjection } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { scopedThreadKey } from "../environment/index.ts";
import { goalWorkStatus, goalWorkStatusText, type GoalBriefRow } from "./goalBrief.ts";
import { goalRuntime, type AssignmentState } from "./goalRuntime.ts";
import { openGoalsByThread } from "./goals.ts";
import { threadWorkStatus, WORK_STATUS, type WorkStatus } from "./workStatus.ts";

const environmentId = EnvironmentId.make("env-1");
const link = (id: string) => ({ id, thread: { environmentId, threadId: ThreadId.make(id) } });

const looks = Object.entries(WORK_STATUS) as [WorkStatus, (typeof WORK_STATUS)[WorkStatus]][];

describe("the look of a status", () => {
  it("gives every status its own shape and word, so color is never the only signal", () => {
    expect(new Set(looks.map(([, { paths }]) => paths.join(" "))).size).toBe(looks.length);
    expect(new Set(looks.map(([, { word }]) => word)).size).toBe(looks.length);
  });

  it("keeps amber for what needs the user, and red for blocked", () => {
    const toned = (tone: string) => looks.filter(([, look]) => look.tone === tone);
    expect(toned("warning").map(([status]) => status)).toEqual(["needs you"]);
    expect(toned("error").map(([status]) => status)).toEqual(["blocked"]);
  });
});

describe("a goal's status", () => {
  const standing = (
    status: "active" | "blocked" | "paused" | "needs_you" | "done" | "dropped" | null,
    states: readonly AssignmentState[] = [],
    live: ReadonlySet<EnvironmentId> = new Set([environmentId]),
  ) => {
    const assignments = states.map((state, index) => ({
      relation: "member" as const,
      state,
      at: null,
      link: link(`thread-${index}`),
      shell: { title: `Thread ${index}` },
      live: {},
    }));
    const row = {
      goal: {
        homeProject: { environmentId },
        status,
        statusReason: status === "blocked" ? "Waits for the app store" : undefined,
      },
      status: { kind: status === "needs_you" ? "marked" : "open", count: 0 },
      requests: [],
      assignments,
      runtime: goalRuntime(assignments),
    } as unknown as GoalBriefRow & Parameters<typeof goalWorkStatusText>[0];
    const mark = goalWorkStatus(row, { threads: [], live });
    return [mark, goalWorkStatusText(row, mark, live)];
  };

  it.each([
    ["active", [], "open", "Open, nobody is working on it"],
    ["active", ["completed"], "open", "Open, nobody is working on it"],
    ["active", ["unknown"], "open", "Open, and nobody is known to be working on it"],
    ["active", ["queued"], "waiting", "Waiting: an agent is on it, but not running"],
    [null, ["running"], "working", "Working: 1 running"],
    ["active", ["needs input"], "needs you", "Needs you: a thread waits for your answer"],
    ["needs_you", [], "needs you", "Needs you, without saying why"],
    ["blocked", ["running"], "blocked", "Blocked: Waits for the app store"],
    ["paused", [], "paused", "Paused"],
    ["done", ["running"], "done", "Done"],
    ["dropped", [], "dropped", "Dropped"],
  ] as const)("recorded %s with threads %j reads %s", (recorded, states, mark, text) => {
    expect(standing(recorded, states)).toEqual([mark, text]);
  });

  it.each([
    ["needs_you", "open", "State unknown, its computer is offline"],
    ["active", "open", "State unknown, its computer is offline"],
    [
      "blocked",
      "blocked",
      "Blocked: Waits for the app store (last known, its computer is offline)",
    ],
    ["paused", "paused", "Paused (last known, its computer is offline)"],
    ["done", "done", "Done"],
  ] as const)("recorded %s on a computer out of reach reads %s", (recorded, mark, text) => {
    expect(standing(recorded, [], new Set())).toEqual([mark, text]);
  });
});

describe("a thread's status", () => {
  const quiet = { needsYou: false, activity: undefined, finished: false, goals: [], live: true };
  const goals = (...statuses: string[]) => ({ goals: statuses.map((status) => ({ status })) });

  it.each<[string, Partial<Parameters<typeof threadWorkStatus>[0]>, WorkStatus | null]>([
    [
      "keeps the check for done, and marks an unopened turn as news",
      { finished: true },
      "new reply",
    ],
    ["never says working of a computer out of reach", { activity: "unknown" }, "open"],
    ["says nothing about a thread at rest", goals("active"), null],
    [
      "shows a blocked goal over a finished turn",
      { finished: true, ...goals("blocked") },
      "blocked",
    ],
    ["shows a paused goal over a finished turn", { finished: true, ...goals("paused") }, "paused"],
    [
      "shows a blocked goal while its thread runs",
      { activity: "working", ...goals("blocked") },
      "blocked",
    ],
    [
      "shows working while another goal can go on",
      { activity: "working", ...goals("blocked", "active") },
      "working",
    ],
    ["shows blocked once that work stops", goals("blocked", "active"), "blocked"],
    [
      "shows a running thread of a paused goal",
      { activity: "working", ...goals("paused") },
      "working",
    ],
    [
      "puts the user first",
      { needsYou: true, activity: "working", ...goals("blocked") },
      "needs you",
    ],
    ["never needs you from a computer out of reach", { needsYou: true, live: false }, "open"],
    [
      "keeps a paused goal of a computer out of reach over its finished turn",
      { finished: true, live: false, ...goals("paused") },
      "paused",
    ],
    [
      "keeps a reply that came before its computer went away",
      { finished: true, live: false },
      "new reply",
    ],
    [
      "claims no news while a computer out of reach never said which goals it has",
      { finished: true, live: false, goalsKnown: false },
      "open",
    ],
    [
      "trusts a computer in reach before its goals load",
      { finished: true, goalsKnown: false },
      "new reply",
    ],
  ])("%s", (_, thread, status) => {
    expect(threadWorkStatus({ ...quiet, ...thread })).toBe(status);
  });
});

it("finds a thread's unfinished goals only in open arcs, and never for a watcher", () => {
  const id = (n: number) => GroupId.make(`00000000-0000-4000-8000-00000000000${n}`);
  const group = (n: number, parent: number | null, status: string | null) => ({
    id: id(n),
    parentId: parent === null ? null : id(parent),
    kind: parent === null ? "initiative" : "goal",
    status,
  });
  const member = (n: number, thread: string, relation = "member") => ({
    ...link(thread),
    groupId: id(n),
    relation,
  });
  const projection = {
    groups: [
      group(1, null, "active"),
      group(2, 1, "blocked"),
      group(3, 1, "done"),
      group(4, null, "done"),
      group(5, 4, "active"),
    ],
    memberships: [
      member(2, "worker"),
      member(3, "worker"),
      member(5, "worker"),
      member(2, "watcher", "watches"),
    ],
  } as unknown as GroupProjection;
  const goalsOf = (thread: string) =>
    openGoalsByThread(projection)
      .get(scopedThreadKey(link(thread).thread))
      ?.map((goal) => goal.id) ?? [];
  expect(goalsOf("worker")).toEqual([id(2)]);
  expect(goalsOf("watcher")).toEqual([]);
});
