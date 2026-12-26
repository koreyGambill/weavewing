import {
  EnvironmentId,
  GroupId,
  GoalDecisionId,
  GoalCheckId,
  type GoalCheck,
  type GoalDecision,
  GroupTrackerLinkId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
  type Group,
  type GroupHistoryPage,
} from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";
import { findGoalCompletion } from "./goalCompletion.logic";
import {
  changedCheckVersions,
  describeGoalActivity,
  recordingTurnTarget,
} from "./goalHistory.logic";

const at = "2026-01-01T00:00:00.000Z";
const goal: Group = {
  id: GroupId.make("00000000-0000-4000-8000-000000000001"),
  name: "Migrate data",
  parentId: GroupId.make("00000000-0000-4000-8000-000000000002"),
  homeProject: { environmentId: EnvironmentId.make("env"), projectId: ProjectId.make("project") },
  kind: "goal",
  order: 0,
  notes: "",
  notesEditedAt: null,
  status: "active",
  statusChangedAt: null,
  leadThread: null,
  briefRef: null,
  trackerLinks: [],
  createdAt: at,
  updatedAt: at,
};
const lines = (before: Group, after: Group) =>
  describeGoalActivity({ entity: "group", before, after }, new Map()).summaries;

describe("activity summaries", () => {
  it("shows a plan that was set, replaced or cleared, with what it replaced", () => {
    const planned = (...names: string[]) => ({
      ...goal,
      plan: { at, phases: names.map((name) => ({ name, kind: "review" as const })) },
    });
    const changed = (before: Group, after: Group) =>
      describeGoalActivity({ entity: "group", before, after }, new Map());
    expect(changed(planned("Review"), planned("Review", "Second look"))).toEqual({
      summaries: ["Migrate data · Phases planned"],
      details: [{ label: "Planned phases", before: "Review", after: "Review, then Second look" }],
    });
    expect(lines(planned("Review"), goal)).toEqual(["Migrate data · Plan cleared"]);
    const cleared = { ...goal, plan: { at, phases: [], cleared: true as const } };
    const asked = planned("Review");
    expect(lines(planned("Review"), cleared)).toEqual(["Migrate data · Plan cleared"]);
    expect(
      lines(cleared, { ...asked, plan: { ...asked.plan, decidedBy: "user" as const } }),
    ).toEqual(["Migrate data · Phases planned, as you asked, its agent says"]);
    const again = { ...asked, plan: { ...asked.plan, at: `${at}+`, decidedBy: "user" as const } };
    expect(lines(asked, again)).toEqual([
      "Migrate data · Phases planned, as you asked, its agent says",
    ]);
    expect(lines(again, { ...again, order: 1 })).toEqual(["Migrate data · Order changed"]);
    expect(lines(goal, cleared)).toEqual(["Migrate data · Plan cleared"]);
  });

  it("describes a check waiver with its prior status and reason", () => {
    const check: GoalCheck = {
      id: GoalCheckId.make("00000000-0000-4000-8000-000000000003"),
      title: "Review",
      kind: "review",
      status: "failed",
      withdrawn: false,
      version: 1,
      recordedBy: { kind: "user" },
      recordedAt: at,
    };
    const before = { ...goal, checks: [check] };
    const waived: GoalCheck = { ...check, version: 2, status: "waived", reason: "Accepted risk" };
    const after = { ...goal, checks: [waived] };
    expect(describeGoalActivity({ entity: "group", before, after }, new Map())).toEqual({
      summaries: ["Migrate data · Check updated · Review (waived)"],
      details: [
        {
          label: "Check · Review · Version 2",
          before: "Version 1 · Review · failed",
          after: "Version 2 · Review · waived\nReason: Accepted risk",
        },
      ],
    });
    expect(
      changedCheckVersions({
        entity: "group",
        before,
        after: { ...before, notes: "Unrelated edit", checks: [{ ...check }] },
      }),
    ).toEqual([]);
    expect(changedCheckVersions({ entity: "group", before: null, after })).toEqual([]);
    expect(changedCheckVersions({ entity: "group", before: null, after: before })).toEqual([
      { before: null, after: check },
    ]);
  });

  it("names the reason a goal was paused or blocked", () => {
    const paused = { ...goal, status: "paused" as const, statusReason: "Release freeze" };
    expect(lines(goal, paused)).toEqual(["Migrate data · Marked paused: Release freeze"]);
    const blocked = { ...paused, status: "blocked" as const, statusReason: "Waiting on ops" };
    expect(lines(paused, blocked)).toEqual(["Migrate data · Marked blocked: Waiting on ops"]);
  });

  it("describes a reworded reason while the status stays", () => {
    const paused = { ...goal, status: "paused" as const, statusReason: "Release freeze" };
    expect(lines(paused, { ...paused, statusReason: "Freeze until Monday" })).toEqual([
      "Migrate data · Reason changed: Freeze until Monday",
    ]);
  });

  it("describes a resume without repeating the cleared reason", () => {
    const paused = { ...goal, status: "paused" as const, statusReason: "Release freeze" };
    expect(lines(paused, goal)).toEqual(["Migrate data · Marked active"]);
  });
});

const env = EnvironmentId.make("env");
const lead = ThreadId.make("lead-thread");
const turn = { runId: RunId.make("run-1"), userMessageId: MessageId.make("message-1") };

describe("recordingTurnTarget", () => {
  const threads = [{ environmentId: env, id: lead, title: "Lead" }];
  const actor = { kind: "thread" as const, environmentId: env, threadId: lead };

  it("opens the message that started the actor thread's recording run", () => {
    expect(recordingTurnTarget({ actor, recordingTurn: turn }, threads)).toEqual({
      thread: { environmentId: env, threadId: lead },
      messageId: turn.userMessageId,
    });
  });

  it("offers no turn without a recorded run, a thread actor, or a known thread", () => {
    expect(recordingTurnTarget({ actor }, threads)).toBeNull();
    expect(
      recordingTurnTarget({ actor: { kind: "user" }, recordingTurn: turn }, threads),
    ).toBeNull();
    expect(
      recordingTurnTarget({ actor: { kind: "system" }, recordingTurn: turn }, threads),
    ).toBeNull();
    expect(recordingTurnTarget({ actor, recordingTurn: turn }, [])).toBeNull();
    const elsewhere = { ...actor, environmentId: EnvironmentId.make("other-env") };
    expect(recordingTurnTarget({ actor: elsewhere, recordingTurn: turn }, threads)).toBeNull();
  });
});

describe("findGoalCompletion", () => {
  const initiativeId = GroupId.make("00000000-0000-4000-8000-000000000004");
  const later = "2026-01-02T00:00:00.000Z";
  const ticket = {
    id: GroupTrackerLinkId.make("00000000-0000-4000-8000-000000000003"),
    tracker: "example",
    target: "ticket" as const,
    key: "EX-42",
    createdAt: at,
    updatedAt: at,
  };
  const done: Group = {
    ...goal,
    status: "done",
    statusChangedAt: at,
    notes: "Original note",
    trackerLinks: [ticket],
  };
  const change = (
    sequence: number,
    before: Group | null,
    after: Group,
  ): GroupHistoryPage["entries"][number] => ({
    sequence,
    occurredAt: after.updatedAt,
    actor: { kind: "user" },
    changes: [{ entity: "group", before, after }],
  });

  it("keeps the decision in force at completion even after a later correction", () => {
    const original: GoalDecision = {
      id: GoalDecisionId.make("10000000-0000-4000-8000-000000000001"),
      kind: "design",
      choice: "Keep the drawer open",
      rationale: "Protect the draft",
      decidedBy: "user",
      recordedBy: { kind: "user" },
      recordedAt: at,
      version: 1,
      withdrawn: false,
    };
    const withdrawn = {
      ...original,
      id: GoalDecisionId.make("10000000-0000-4000-8000-000000000002"),
      withdrawn: true,
    };
    const first = { ...done, decisions: [original, withdrawn] };
    const revised = { ...original, choice: "Close only on Escape", version: 2, recordedAt: later };
    const latest = { ...first, decisions: [revised, withdrawn] };
    const result = findGoalCompletion(
      [change(2, first, latest), change(1, goal, first)],
      initiativeId,
      latest,
    );
    expect(result?.decisions).toEqual([original]);
    const edit = describeGoalActivity({ entity: "group", before: first, after: latest }, new Map());
    expect(edit.details).toEqual([{ label: "Decision revised", before: original, after: revised }]);
    expect(edit.summaries.join(" ")).toContain("Decision revised");
    for (const [before, after, label] of [
      [goal, first, "Decision recorded"],
      [
        first,
        { ...first, decisions: [{ ...original, version: 2, withdrawn: true }] },
        "Decision withdrawn",
      ],
      [{ ...first, decisions: [{ ...original, withdrawn: true }] }, latest, "Decision restored"],
    ] as const) {
      expect(
        describeGoalActivity({ entity: "group", before, after }, new Map()).details.map(
          (item) => item.label,
        ),
      ).toContain(label);
    }
  });

  it("recovers the latest real completion for the goal after it reopens", () => {
    const revised = { ...done, notes: "Revised note", trackerLinks: [], updatedAt: later };
    const reopened = { ...revised, status: "active" as const, statusChangedAt: later };
    const sibling = { ...goal, id: goal.parentId! };
    const foreign = {
      ...done,
      homeProject: { ...goal.homeProject, environmentId: EnvironmentId.make("other-env") },
    };
    const completion = {
      ...change(2, goal, done),
      actor: { kind: "thread" as const, environmentId: env, threadId: lead },
      recordingTurn: turn,
    };
    expect(
      findGoalCompletion(
        [
          change(6, { ...foreign, status: "active" }, foreign),
          change(5, sibling, { ...sibling, status: "done" }),
          change(4, revised, reopened),
          change(3, done, revised),
          completion,
          change(1, goal, { ...done, notes: "An earlier completion" }),
        ],
        initiativeId,
        reopened,
      ),
    ).toEqual({
      goal: {
        environmentId: goal.homeProject.environmentId,
        groupId: goal.id,
        initiativeId,
        parentId: goal.parentId,
      },
      sequence: completion.sequence,
      actor: completion.actor,
      recordingTurn: turn,
      occurredAt: at,
      notes: "Original note",
      tickets: [ticket],
      decisions: [],
    });
  });

  it("keeps the original parent when a completed subgoal is promoted", () => {
    const promoted = { ...done, parentId: initiativeId };
    const completion = findGoalCompletion([change(1, goal, done)], initiativeId, promoted);
    expect(completion?.goal).toEqual({
      groupId: goal.id,
      environmentId: goal.homeProject.environmentId,
      parentId: goal.parentId,
      initiativeId,
    });
  });

  it("recovers the most recent completion across a move and reopen", () => {
    const moved = { ...goal, parentId: initiativeId };
    const older = change(1, moved, { ...done, parentId: initiativeId });
    const latest = change(2, goal, { ...done, notes: "New outcome" });
    expect(findGoalCompletion([latest, older], initiativeId, moved)?.notes).toBe("New outcome");
  });

  it("uses the event sequence to look back even when completion timestamps coincide", () => {
    const entries = [
      change(3, goal, done),
      change(2, done, goal),
      change(1, goal, { ...done, notes: "First result" }),
    ];
    expect(findGoalCompletion(entries, initiativeId, done, 3)?.notes).toBe("First result");
    expect(findGoalCompletion(entries, initiativeId, done, 1)).toBeNull();
  });

  it("does not substitute an earlier completion or an initial done snapshot", () => {
    const current = { ...done, statusChangedAt: later, updatedAt: later };
    expect(
      findGoalCompletion(
        [change(3, done, current), change(2, null, current), change(1, goal, done)],
        initiativeId,
        current,
      ),
    ).toBeNull();
  });
});
