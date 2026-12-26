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

  it("keeps amber for what needs the user, and red for what is blocked or no longer holds", () => {
    const toned = (tone: string) => looks.filter(([, look]) => look.tone === tone);
    expect(toned("warning").map(([status]) => status)).toEqual(["needs you"]);
    expect(toned("error").map(([status]) => status)).toEqual(["blocked", "broken"]);
  });
});

describe("a goal's status", () => {
  const standing = (
    status: "active" | "blocked" | "paused" | "needs_you" | "done" | "dropped" | null,
    states: readonly AssignmentState[] = [],
    statusReason?: string,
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
      goal: { status, statusReason, homeProject: { environmentId } },
      status: { kind: status === "needs_you" ? "marked" : "open", count: 0 },
      requests: [],
      assignments,
      runtime: goalRuntime(assignments),
    } as unknown as GoalBriefRow & Parameters<typeof goalWorkStatusText>[0];
    const mark = goalWorkStatus(row, { threads: [], live: new Set([environmentId]) });
    return [mark, goalWorkStatusText(row, mark)];
  };

  it.each([
    ["active", [], "open", "Open, nobody is working on it"],
    ["active", ["completed"], "open", "Open, nobody is working on it"],
    ["active", ["unknown"], "open", "Open, and nobody is known to be working on it"],
    ["active", ["queued"], "waiting", "Waiting: an agent is on it, but not running"],
    [null, ["running"], "working", "Working: 1 running"],
    ["active", ["needs input"], "needs you", "Needs you: a thread waits for your answer"],
    ["needs_you", [], "needs you", "Needs you, without saying why"],
    ["needs_you", [], "needs you", "Needs you: Pick a provider", "Pick a provider"],
    ["blocked", ["running"], "blocked", "Blocked: Waits for the store", "Waits for the store"],
    ["paused", [], "paused", "Paused"],
    ["done", ["running"], "done", "Done"],
    ["dropped", [], "dropped", "Dropped"],
    ["dropped", [], "dropped", "Dropped: Nobody uses it", "Nobody uses it"],
  ] as const)(
    "recorded %s with threads %j reads %s",
    (recorded, states, mark, text, reason?: string) => {
      expect(standing(recorded, states, reason)).toEqual([mark, text]);
    },
  );
});

describe("a thread's status", () => {
  const quiet = { needsYou: false, activity: undefined, finished: false, goals: [] };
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
    ["claims no new reply from a computer out of reach", { finished: true, live: false }, "open"],
    [
      "keeps what held a thread up on a computer out of reach",
      { finished: true, live: false, ...goals("paused") },
      "paused",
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
