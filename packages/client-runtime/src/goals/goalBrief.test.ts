import {
  EnvironmentId,
  GoalCheckId,
  GroupId,
  ProjectId,
  ThreadId,
  type GoalCheck,
  type Group,
  type ThreadQuestion,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  goalAskDetail,
  goalBrief,
  goalLeadingChecks,
  goalNoteLead,
  goalProofLabel,
  goalTimeline,
  type GoalBriefRow,
} from "./goalBrief.ts";
import type { GoalRequest } from "./goalRequests.ts";
import type { AssignmentState } from "./goalRuntime.ts";
import { goalStatus } from "./goals.ts";

const environmentId = EnvironmentId.make("env-1");
const NOW = Date.parse("2026-12-20T12:00:00.000Z");
const ago = (minutes: number) => DateTime.formatIso(DateTime.makeUnsafe(NOW - minutes * 60_000));
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const goal = (over: Partial<Group> = {}): Group => ({
  id: GroupId.make(uuid(1)),
  name: "Ship it",
  parentId: GroupId.make(uuid(9)),
  homeProject: { environmentId, projectId: ProjectId.make("project-1") },
  kind: "goal",
  order: 0,
  notes: "",
  notesEditedAt: null,
  status: null,
  statusChangedAt: null,
  leadThread: null,
  briefRef: null,
  trackerLinks: [],
  createdAt: ago(9000),
  updatedAt: ago(9000),
  ...over,
});

const check = (n: number, status: GoalCheck["status"], over: Partial<GoalCheck> = {}) =>
  ({
    id: GoalCheckId.make(uuid(100 + n)),
    title: `Check ${n}`,
    kind: "test",
    status,
    version: 1,
    recordedBy: { kind: "user" },
    recordedAt: ago(100 - n),
    withdrawn: false,
    ...over,
  }) satisfies GoalCheck;

const thread = (
  title: string,
  state: AssignmentState,
  at: string | null = null,
  relation: "member" | "watches" = "member",
): GoalBriefRow["assignments"][number] => ({
  relation,
  state,
  at,
  link: { id: title, thread: { environmentId, threadId: ThreadId.make(title) } },
  shell: { title },
});

const question: GoalRequest = {
  id: "env-1:asker:q-1",
  rowKey: "env-1:asker:questions:q-1",
  questionId: "q-1",
  thread: { environmentId, threadId: ThreadId.make("asker") },
  threadTitle: "Asker",
  ref: "Q1",
  title: "How late should an order be before the…",
  blocking: true,
  since: ago(5),
};

const row = (over: Partial<GoalBriefRow> & { goal?: Group } = {}): GoalBriefRow => {
  const shown = over.goal ?? goal();
  const requests = over.requests ?? [];
  return {
    goal: shown,
    status: goalStatus(shown, requests),
    requests,
    assignments: [],
    subgoals: [],
    unavailable: [],
    unreadable: null,
    activityAt: null,
    ...over,
  };
};
const brief = (over?: Parameters<typeof row>[0]) => goalBrief(row(over), NOW);

describe("goalNoteLead", () => {
  it.each([
    ["The draft is ready. Next is review.", "The draft is ready. Next is review."],
    ["The first draft is ready now. Next is review.", "The first draft is ready now."],
    ["Done. All tests pass on both phones. More.", "Done. All tests pass on both phones."],
    [
      "It covers old formats, e.g. the 2019 export file. Then more.",
      "It covers old formats, e.g. the 2019 export file.",
    ],
    ["## Status\n\n- Copying the last table\n- Then switch", "Copying the last table"],
    ["Next steps:\n1. Rebuild the index", "Rebuild the index"],
    ["## Only a heading", "Only a heading"],
    ["  \n ", ""],
  ])("reads %j as %j", (notes, lead) => {
    expect(goalNoteLead(notes)).toBe(lead);
  });
});

describe("goalBrief", () => {
  it("shows a note's age only once it is an hour old", () => {
    const noted = (minutes: number) =>
      brief({ goal: goal({ notes: "Testing the copy.", notesEditedAt: ago(minutes) }) }).now;
    expect(noted(20)).toEqual({ text: "Testing the copy.", at: null, quiet: false });
    expect(noted(90)).toEqual({ text: "Testing the copy.", at: ago(90), quiet: false });
  });

  it("mutes a note nobody confirmed for a day while work went on", () => {
    const goalWithNote = goal({ notes: "Testing the copy.", notesEditedAt: ago(3000) });
    expect(brief({ goal: goalWithNote, activityAt: ago(10) }).now).toMatchObject({ quiet: true });
    expect(brief({ goal: goalWithNote, activityAt: ago(4000) }).now).toMatchObject({
      quiet: false,
    });
  });

  it("lets a thread started after the note speak first, and keeps the note with its age", () => {
    const noted = goal({ notes: "Testing the copy.", notesEditedAt: ago(30) });
    const newer = brief({ goal: noted, assignments: [thread("Builder", "running", ago(10))] });
    expect(newer.now).toBeNull();
    expect(newer.earlier).toEqual({ text: "Testing the copy.", at: ago(30) });
    const older = brief({ goal: noted, assignments: [thread("Builder", "running", ago(50))] });
    expect(older.now).toMatchObject({ text: "Testing the copy." });
    expect(older.earlier).toBeNull();
  });

  it("puts running threads first and never counts a watching one", () => {
    const { threads, status } = brief({
      assignments: [
        thread("Queued", "queued"),
        thread("Runner", "running"),
        thread("Watcher", "running", null, "watches"),
        thread("Past", "completed"),
      ],
    });
    expect(threads.map(({ shell }) => shell?.title)).toEqual(["Runner", "Queued"]);
    expect(status).toBe("working");
    expect(brief({ assignments: [thread("Queued", "queued")] }).status).toBe("open");
  });

  it("asks for approvals before questions, and for nothing once the goal is closed", () => {
    const assignments = [thread("Switch", "needs approval"), thread("Copy", "needs input")];
    const asking = brief({ requests: [question], assignments });
    expect(asking.asks.map(({ kind }) => kind)).toEqual(["approval", "input", "question"]);
    expect(asking.status).toBe("needs you");
    expect(asking.now).toMatchObject({ text: "Waiting on you", quiet: false });
    const done = brief({ goal: goal({ status: "done" }), assignments });
    expect(done.asks).toEqual([]);
    expect(done.status).toBe("done");
  });

  it("keeps a block's reason while a question also waits", () => {
    const blocked = goal({
      status: "blocked",
      statusReason: "No staging access",
      statusChangedAt: ago(60),
    });
    expect(brief({ goal: blocked }).status).toBe("blocked");
    const both = brief({ goal: blocked, requests: [question] });
    expect(both.status).toBe("needs you");
    expect(both.now).toMatchObject({ text: "Blocked: No staging access", at: ago(60) });
  });

  it("never reads a gap as good news", () => {
    expect(brief({ goal: goal({ status: "needs_you" }) })).toMatchObject({
      status: "needs you",
      unexplained: true,
      asks: [],
      blank: false,
    });
    expect(brief({ unreadable: "offline" })).toMatchObject({ unsure: true, blank: false });
    expect(brief({ assignments: [thread("Gone", "unknown")] }).now).toEqual({
      text: "Can't tell whether a thread is running",
      at: null,
      quiet: true,
    });
    expect(brief({ assignments: [thread("Past", "completed")] }).now).toMatchObject({
      text: "Nothing running, and no note yet",
      quiet: true,
    });
  });

  it("is blank only when nothing at all is recorded", () => {
    expect(brief().blank).toBe(true);
    expect(brief({ goal: goal({ notes: "Started." }) }).blank).toBe(false);
    expect(brief({ goal: goal({ checks: [check(1, "pending")] }) }).blank).toBe(false);
    expect(brief({ goal: goal({ status: "done" }) }).blank).toBe(false);
  });
});

describe("goal proof", () => {
  const label = (shown: Group, subgoals: Group[] = []) =>
    goalProofLabel(goalBrief(row({ goal: shown, subgoals }), NOW), shown);

  it("counts only checks that still have to pass", () => {
    expect(label(goal({ checks: [check(1, "passed"), check(2, "failed")] }))).toBe(
      "1 of 2 checks passed",
    );
    expect(
      label(goal({ checks: [check(1, "passed"), check(2, "waived"), check(3, "skipped")] })),
    ).toBe("1 check passed");
    expect(label(goal({ checks: [check(1, "waived")] }))).toBe("No check left to pass");
    expect(label(goal({ checks: [check(1, "passed", { withdrawn: true })] }))).toBe(
      "No checks yet",
    );
    expect(label(goal({ status: "done" }))).toBe("Finished without checks");
  });

  it("never lets a landed part read as the goal being done", () => {
    const landed = goal({ status: "active", checks: [check(1, "passed", { kind: "landing" })] });
    const parent = goal();
    expect(label(parent, [landed, goal({ status: "dropped" })])).toBe(
      "No checks yet · 0 of 1 parts",
    );
    expect(goalBrief(row({ goal: landed }), NOW).status).toBe("open");
  });

  it("leads with what is unproven on open work and with what passed on finished work", () => {
    const checks = [
      check(1, "passed"),
      check(2, "pending"),
      check(3, "running"),
      check(4, "failed"),
    ];
    const titles = (shown: Group) =>
      goalLeadingChecks(goalBrief(row({ goal: shown }), NOW)).map(({ title }) => title);
    expect(titles(goal({ checks }))).toEqual(["Check 4", "Check 3", "Check 2"]);
    expect(
      titles(goal({ status: "done", checks: [check(1, "passed"), check(2, "waived")] })),
    ).toEqual(["Check 1", "Check 2"]);
  });
});

describe("goalTimeline", () => {
  it("runs newest first and leaves out everything still waiting", () => {
    const landing = check(5, "passed", { kind: "landing" });
    const part = goal({
      id: GroupId.make(uuid(2)),
      name: "Server",
      status: "done",
      statusChangedAt: ago(20),
      checks: [landing],
    });
    const steps = goalTimeline({
      goal: goal({
        status: "done",
        statusChangedAt: ago(1),
        checks: [
          check(1, "failed", { recordedAt: ago(30) }),
          check(2, "pending"),
          check(3, "running"),
          check(4, "passed", { withdrawn: true }),
        ],
      }),
      subgoals: [part, goal({ id: GroupId.make(uuid(3)), name: "Phone", status: "active" })],
    });
    expect(steps.map(({ text, tone }) => [text, tone])).toEqual([
      ["Finished", "plain"],
      ["Server · part done", "part"],
      ["Check 1", "failed"],
      ["Added", "plain"],
    ]);
    expect(steps[1]!.proof).toBe(landing);
  });

  it("keeps Added last when everything was recorded at once", () => {
    const at = ago(9000);
    const steps = goalTimeline({
      goal: goal({ checks: [check(1, "passed", { recordedAt: at })] }),
      subgoals: [],
    });
    expect(steps.map(({ text }) => text)).toEqual(["Check 1", "Added"]);
  });
});

describe("goalAskDetail", () => {
  const ask = brief({ requests: [question] }).asks[0]!;
  const full: ThreadQuestion = {
    id: "q-1",
    prompt: "How late should an order be before the driver is warned?",
    options: [
      { id: "a", label: "5 minutes", description: "" },
      { id: "b", label: "10 minutes", description: "" },
    ],
    recommendedOptionIds: ["b"],
    multiSelect: false,
    state: "open",
    createdAt: ago(5),
    closedAt: null,
    answer: null,
    answeredBy: null,
    replacedBy: null,
  };

  it("replaces the shortened title once the thread's questions arrive", () => {
    expect(goalAskDetail(ask, undefined)).toEqual({ text: question.title, suggestion: null });
    expect(goalAskDetail(ask, [{ ...full, id: "q-2" }])).toEqual({
      text: question.title,
      suggestion: null,
    });
    expect(goalAskDetail(ask, [full])).toEqual({ text: full.prompt, suggestion: "10 minutes" });
    expect(goalAskDetail(ask, [{ ...full, recommendedOptionIds: [] }]).suggestion).toBeNull();
  });
});
