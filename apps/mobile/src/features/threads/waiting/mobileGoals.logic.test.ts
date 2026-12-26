import { initiativeGoals } from "@weave/client-runtime/goals";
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
  goalFlagLinks,
  goalLineDetail,
  goalSheetRows,
  goalSummaryParts,
} from "./mobileGoals.logic";

const environmentId = EnvironmentId.make("env-1");
const at = "2026-12-09T00:00:00.000Z";
const id = (n: number) => GroupId.make(`00000000-0000-4000-8000-00000000000${n}`);
const helper = ThreadId.make("helper");

function group(n: number, parent: number | null, status: Group["status"] = null): Group {
  return {
    id: id(n),
    name: `G${n}`,
    parentId: parent === null ? null : id(parent),
    homeProject: { environmentId, projectId: ProjectId.make("project-1") },
    kind: parent === null ? "initiative" : "goal",
    order: n,
    notes: "",
    notesEditedAt: null,
    status,
    statusChangedAt: null,
    leadThread: null,
    briefRef: null,
    trackerLinks: [],
    createdAt: at,
    updatedAt: at,
  };
}

function helperShell(waitingTag?: number) {
  return {
    environmentId,
    id: helper,
    title: "Helper",
    archivedAt: null,
    updatedAt: at,
    latestRun: null,
    runtime: {
      status: "running" as const,
      activeRunId: null,
      providerInstanceId: "test" as never,
      providerName: null,
      lastError: null,
      updatedAt: at,
    },
    waiting:
      waitingTag === undefined
        ? []
        : [
            {
              kind: "question" as const,
              ref: "Q1",
              key: "q-1",
              title: "Which host?",
              state: "open" as const,
              targetGroupId: id(waitingTag),
            },
          ],
    waitingCounts: { question: waitingTag === undefined ? 0 : 1, task: 0 },
  };
}

function rowsOf(groups: Group[], helperGoal: number, shells: ReturnType<typeof helperShell>[]) {
  const projection: GroupProjection = {
    sequence: 1,
    groups,
    memberships: [
      {
        id: GroupMembershipId.make("00000000-0000-4000-8000-000000000099"),
        groupId: id(helperGoal),
        thread: { environmentId, threadId: helper },
        relation: "member",
        order: 0,
        addedBy: { kind: "user" },
        createdAt: at,
        updatedAt: at,
      },
    ],
  };
  return initiativeGoals(projection, environmentId, groups[0]!, shells, {
    live: new Set([environmentId]),
    questionsOn: [environmentId],
  });
}

const names = (sheet: ReturnType<typeof goalSheetRows>) =>
  sheet.rows.map(({ row, context }) => `${row.goal.name}${context ? " (context)" : ""}`);

describe("goal sheet rows", () => {
  it("lists the goal with a running helper first and folds finished goals behind a count", () => {
    const groups = [group(1, null), group(2, 1), group(3, 1), group(4, 1, "done")];
    const rows = rowsOf(groups, 3, [helperShell()]);
    const hidden = goalSheetRows(rows, false);
    expect(names(hidden)).toEqual(["G3", "G2"]);
    expect(hidden.finished).toBe(1);
    expect(names(goalSheetRows(rows, true))).toEqual(["G3", "G2", "G4"]);
  });

  it("keeps a finished parent as dimmed context above its open subgoal", () => {
    const groups = [group(1, null), group(2, 1, "done"), group(3, 2), group(4, 1, "done")];
    const sheet = goalSheetRows(rowsOf(groups, 3, []), false);
    expect(names(sheet)).toEqual(["G2 (context)", "G3"]);
    expect(sheet.finished).toBe(2);
  });
});

describe("goal summary", () => {
  const context = { threads: [], live: new Set([environmentId]) };
  it("puts questions on you before working sessions, then open goals and paused ones", () => {
    const groups = [group(1, null), group(2, 1), group(3, 1, "paused")];
    const parts = goalSummaryParts(rowsOf(groups, 2, [helperShell(2)]), context);
    expect(parts).toEqual([
      { text: "1 on you", tone: "warning" },
      { text: "1 thread working", tone: "primary" },
      { text: "2 open goals", tone: "muted" },
      { text: "1 paused", tone: "muted" },
    ]);
  });

  it("says none open once every goal is finished", () => {
    const groups = [group(1, null), group(2, 1, "done")];
    expect(goalSummaryParts(rowsOf(groups, 2, []), context)).toEqual([
      { text: "none open", tone: "muted" },
    ]);
  });
});

describe("goalFlagLinks", () => {
  const thread = { environmentId, threadId: helper };
  const flag = (ref: string, state: "open" | "received" | "dismissed") => ({
    thread,
    threadTitle: "Release notes",
    flag: { ref, reason: `Send ${ref}`, state, since: at },
  });

  it("links each flag to its thread, open ones apart from received and dismissed ones", () => {
    const links = goalFlagLinks([
      flag("F3", "open"),
      flag("F2", "received"),
      flag("F1", "dismissed"),
    ]);
    expect(links.open).toEqual([
      { key: "env-1:helper:F3", thread, label: "F3 Send F3", note: "Release notes" },
    ]);
    expect(links.settled.map((link) => [link.label, link.note])).toEqual([
      ["F2 Send F2", "Release notes · Got it"],
      ["F1 Send F1", "Release notes · Dismissed"],
    ]);
  });
});

describe("goal line", () => {
  it("keeps a paused goal's reason beside the session still running on it", () => {
    const paused = { ...group(2, 1, "paused"), statusReason: "Release freeze" };
    const [running] = rowsOf([group(1, null), paused], 2, [helperShell()]);
    expect(goalLineDetail(running!)).toMatchObject({
      kind: "working",
      text: "Helper running",
      tone: "primary",
      halt: "Paused: Release freeze",
    });
    const [idle] = rowsOf([group(1, null), paused], 2, []);
    expect(goalLineDetail(idle!)).toMatchObject({ text: "Paused: Release freeze", halt: null });
  });

  it("says what a goal marked as needing the user needs", () => {
    const asking = { ...group(2, 1, "needs_you"), statusReason: "Pick a provider" };
    const [row] = rowsOf([group(1, null), asking], 2, []);
    expect(goalLineDetail(row!)).toMatchObject({ text: "Pick a provider", tone: "warning" });
  });

  it("keeps a blocked goal's status beside the question waiting on the user", () => {
    const [row] = rowsOf([group(1, null), group(2, 1, "blocked")], 2, [helperShell(2)]);
    expect(goalLineDetail(row!)).toMatchObject({ tone: "warning", halt: "Blocked" });
  });
});
