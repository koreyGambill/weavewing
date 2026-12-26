import {
  EnvironmentId,
  GoalCheckId,
  GroupId,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
  type GoalCheck,
  type Group,
  type ThreadQuestion,
  type WaitingItemSummary,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  goalAskDetail,
  goalAskExcerpt,
  goalBrief,
  goalHiddenAsksLabel,
  goalLeadingAsks,
  goalAsks,
  goalLineAsk,
  goalLeadingChecks,
  goalNoteLead,
  goalProofLabel,
  goalTimeline,
  goalWorkStatus,
  goalWorkStatusText,
  goalsAsks,
  goalsAsksLabel,
  type GoalBriefRow,
  type GoalBriefThread,
} from "./goalBrief.ts";
import type { GoalRequest } from "./goalRequests.ts";
import { goalRuntime, type AssignmentState } from "./goalRuntime.ts";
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
  startedAt: string | null = null,
): GoalBriefRow["assignments"][number] => ({
  relation,
  state,
  at,
  link: {
    id: title,
    thread: { environmentId, threadId: ThreadId.make(title) },
    createdAt: ago(9000),
  },
  shell: { title },
  ...(startedAt === null ? {} : { live: { latestRun: { startedAt } as never } }),
});

/** A shell as the client lists it: what it asks, and the thread it works for. */
const shell = (
  id: string,
  asks: "approval" | "input" | null,
  over: { parent?: string; sideChat?: boolean; userOnly?: boolean; minutes?: number } = {},
): GoalBriefThread => ({
  environmentId,
  id: ThreadId.make(id),
  title: id,
  lineage: {
    parentThreadId: over.parent === undefined ? null : ThreadId.make(over.parent),
    relationshipToParent: over.parent === undefined ? null : "subagent",
    rootThreadId: ThreadId.make(over.parent ?? id),
    ...(over.sideChat ? { sideChat: true } : {}),
  },
  delegatedFrom: null,
  hasPendingApprovals: asks === "approval",
  hasPendingUserInput: asks === "input",
  source: {
    pendingRuntimeRequest:
      asks === null
        ? null
        : {
            id: RuntimeRequestId.make(`request-${id}`),
            kind: asks === "approval" ? "command" : "user_input",
            createdAt: DateTime.makeUnsafe(NOW - (over.minutes ?? 5) * 60_000),
            ...(over.userOnly ? { userOnly: true } : {}),
          },
  },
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
const context = (threads: ReadonlyArray<GoalBriefThread> = []) => ({
  now: NOW,
  threads,
  live: new Set([environmentId]),
});
const brief = (over?: Parameters<typeof row>[0], threads: ReadonlyArray<GoalBriefThread> = []) =>
  goalBrief(row(over), context(threads));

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

describe("a goal whose helper the user stopped", () => {
  const stoppedAt = ago(12);
  const cut: GoalBriefRow["assignments"][number] = {
    ...thread("cut", "interrupted", ago(10)),
    shell: {
      title: "cut",
      lineage: {
        parentThreadId: ThreadId.make("lead"),
        relationshipToParent: "subagent",
        rootThreadId: ThreadId.make("lead"),
      },
      latestRunStoppedByUserAt: stoppedAt,
    },
  };
  const says = (cutThread: typeof cut) => {
    const assignments = [cutThread];
    const shown = row({ assignments });
    const status = goalWorkStatus(shown, { threads: [], live: new Set([environmentId]) });
    return goalWorkStatusText({ ...shown, runtime: goalRuntime(assignments) }, status);
  };

  it("says so in its status, unless the helper is elsewhere or joined later", () => {
    expect(says(cut)).toBe("Stopped by you");
    const idle = "Open, nobody is working on it";
    expect(says({ ...cut, link: { ...cut.link, createdAt: ago(11) } })).toBe(idle);
    const there = { ...cut.link.thread, environmentId: EnvironmentId.make("env-2") };
    expect(says({ ...cut, link: { ...cut.link, thread: there } })).toBe(idle);
  });

  it("says so on its page below what the note still claims", () => {
    const shown = brief({
      goal: goal({ notes: "Being built.", notesEditedAt: ago(20) }),
      assignments: [cut],
    });
    expect(shown.now).toEqual({ text: "Stopped by you", at: stoppedAt, quiet: false });
    expect(shown.ran).toBeNull();
    expect(shown.note?.text).toBe("Being built.");
  });
});

describe("goalBrief", () => {
  const noted = (minutes: number, over: Partial<Group> = {}) =>
    goal({ notes: "Deployment is ready now.", notesEditedAt: ago(minutes), ...over });

  const running = [thread("Builder", "running", ago(200))];

  it("shows a current note's age only once it is an hour old", () => {
    const note = (minutes: number) => brief({ goal: noted(minutes), assignments: running }).note;
    expect(note(20)).toMatchObject({ text: "Deployment is ready now.", at: null, last: false });
    expect(note(90)).toMatchObject({ at: ago(90), last: false });
  });

  it("says nothing is running, and dates the last note however new it is", () => {
    const idle = brief({ goal: noted(4), assignments: [thread("Builder", "idle")] });
    expect(idle).toMatchObject({
      active: false,
      now: { text: "Nothing is running" },
      note: { at: ago(4), last: true, overtaken: false },
    });
    expect(brief({ goal: noted(4), assignments: running })).toMatchObject({
      active: true,
      now: null,
      note: { last: false },
    });
    // A queued thread is not running, so nothing may look as if it moves.
    const queued = brief({ goal: noted(4), assignments: [thread("Builder", "queued", ago(9))] });
    expect(queued.active).toBe(false);
  });

  it("calls a note overtaken when nobody confirmed it for a day while work went on", () => {
    const at = (activityAt: string) =>
      brief({ goal: noted(3000), activityAt, assignments: [thread("Old", "running", ago(4000))] });
    expect(at(ago(10)).note).toMatchObject({ last: true, overtaken: true });
    expect(at(ago(3500)).note).toMatchObject({ last: false, overtaken: false });
  });

  it("marks a note that says more than its first sentence", () => {
    const partial = (notes: string) =>
      brief({ goal: noted(4, { notes }), assignments: running }).note?.partial;
    expect(partial("Deployment is ready now.")).toBe(false);
    expect(partial("Deployment is ready now. The old form stays until January.")).toBe(true);
  });

  it("lets any thread started after the note overtake it, not only the first listed", () => {
    const old = { text: "Deployment is ready now.", at: ago(30), last: true, overtaken: true };
    expect(
      brief({
        goal: noted(30),
        assignments: [thread("Older", "running", ago(50)), thread("Newer", "queued", ago(10))],
      }).note,
    ).toMatchObject(old);
    expect(
      brief({ goal: noted(30), assignments: [thread("Older", "running", ago(50))] }).note?.last,
    ).toBe(false);
  });

  it("says a run failed after the note, and never lets the note look current again", () => {
    const failed = brief({
      goal: noted(30),
      assignments: [
        thread("Tidy up", "completed", ago(2), "member", ago(8)),
        thread("Deploy", "failed", ago(10), "member", ago(40)),
      ],
    });
    expect(failed.now?.text).toBe("Nothing is running");
    expect(failed.ran).toMatchObject({
      title: "Deploy",
      label: "failed",
      failed: true,
      at: ago(10),
    });
    expect(failed.note).toMatchObject({ at: ago(30), last: true, overtaken: true });
  });

  it("keeps a note its own run wrote before finishing, and drops one from before that run", () => {
    const after = (startedAt: string) =>
      brief({
        goal: noted(30),
        assignments: [thread("Deploy", "completed", ago(28), "member", startedAt)],
      });
    expect(after(ago(60))).toMatchObject({ ran: null, note: { overtaken: false } });
    expect(after(ago(29))).toMatchObject({
      ran: { label: "completed" },
      note: { overtaken: true },
    });
  });

  it("says how a goal was closed, with an older note kept as the last one", () => {
    const closed = brief({
      goal: noted(600, { status: "dropped", statusChangedAt: ago(5) }),
      assignments: [thread("Deploy", "failed", ago(9))],
    });
    expect(closed.now).toEqual({ text: "Dropped", at: ago(5), quiet: false });
    const explained = noted(600, { status: "dropped", statusReason: "Nobody uses it" });
    expect(brief({ goal: explained }).now?.text).toBe("Dropped: Nobody uses it");
    expect(closed.ran).toBeNull();
    expect(closed.note).toMatchObject({ at: ago(600), last: true });
    const fresh = brief({ goal: noted(6, { status: "done", statusChangedAt: ago(5) }) });
    expect(fresh.now?.text).toBe("Finished");
    expect(fresh.note).toMatchObject({ at: null, last: false });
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
    expect(threads.map(({ title }) => title)).toEqual(["Runner", "Queued"]);
    expect(status).toBe("working");
    expect(brief({ assignments: [thread("Queued", "queued")] }).status).toBe("waiting");
  });

  it("puts every approval first, never folds one, and names the request to open", () => {
    const assignments = [
      thread("Copy", "needs input", ago(1)),
      thread("Index", "needs input", ago(2)),
      thread("Switch", "needs approval", ago(9)),
      thread("Deploy", "needs approval", ago(8)),
      thread("Clean", "needs approval", ago(7)),
    ];
    const threads = [
      shell("Copy", "input"),
      shell("Index", "input"),
      shell("Switch", "approval", { minutes: 9 }),
      shell("Deploy", "approval", { minutes: 8 }),
      shell("Clean", "approval", { minutes: 7 }),
    ];
    const { asks, status, now } = brief({ requests: [question], assignments }, threads);
    expect(asks.map(({ text }) => text)).toEqual([
      "Switch wants your approval",
      "Deploy wants your approval",
      "Clean wants your approval",
      "Copy wants your input",
      "Index wants your input",
      question.title,
    ]);
    expect(asks[0]).toMatchObject({ requestId: "request-Switch", thread: { threadId: "Switch" } });
    expect(goalLeadingAsks(asks)).toHaveLength(3);
    expect(goalLeadingAsks(asks.slice(3))).toHaveLength(2);
    expect(status).toBe("needs you");
    expect(now).toMatchObject({ text: "Waiting on you" });
    const done = brief({ goal: goal({ status: "done" }), assignments }, threads);
    expect(done.asks).toEqual([]);
  });

  it("names, counts and opens the first of the same asks in a goal's line", () => {
    const away = EnvironmentId.make("env-2");
    const elsewhere = { environmentId: away, threadId: ThreadId.make("Far") };
    const assignments = [
      thread("Near", "needs approval", ago(1)),
      { ...thread("Far", "running"), link: { id: "Far", thread: elsewhere, createdAt: ago(9000) } },
    ];
    const far = { ...shell("Far", "approval", { minutes: 9 }), environmentId: away };
    const threads = [shell("Near", "approval", { minutes: 5 }), far];
    const everywhere = { threads, live: new Set([environmentId, away]) };
    const asks = goalAsks(row({ assignments, requests: [question] }), everywhere);
    expect(goalLineAsk(asks)).toMatchObject({
      text: "Far wants your approval",
      more: 2,
      ask: { requestId: "request-Far", thread: { environmentId: away, threadId: "Far" } },
    });
    expect(goalLineAsk(asks.slice(2))).toMatchObject({ text: `Q1 ${question.title}`, more: 0 });
    expect(goalLineAsk([])).toBeNull();
  });

  it("asks the open tasks of the goal's threads and their helpers, where cards are on", () => {
    const task = (key: string, state = "open") =>
      ({ kind: "task", ref: "T1", key, title: `Do ${key}`, state }) as WaitingItemSummary;
    const threads = [
      { ...shell("Builder", null), waiting: [task("t1"), task("t2", "done")] },
      { ...shell("Helper", null, { parent: "Builder" }), waiting: [task("t3")] },
      { ...shell("Stranger", null), waiting: [task("t4")] },
    ];
    const assignments = [thread("Builder", "completed")];
    const on = { assignments, questionsOn: [environmentId] };
    const { asks, status } = brief(on, threads);
    expect(asks).toMatchObject([
      { kind: "task", taskId: "t1", rowKey: "env-1:Builder:tasks:t1" },
      { kind: "task", taskId: "t3", rowKey: "env-1:Helper:tasks:t3" },
    ]);
    expect(status).toBe("needs you");
    expect(goalsAsksLabel(asks, false)).toBe("2 tasks for you");
    expect(brief({ ...on, questionsOn: [] }, threads).asks).toEqual([]);
    expect(brief({ ...on, goal: goal({ status: "done" }) }, threads).asks).toEqual([]);
  });

  it("puts the newest question that stops its thread first, and names what a fold hides", () => {
    const ask = (id: string, blocking: boolean, minutes: number): GoalRequest => ({
      ...question,
      id,
      title: id,
      blocking,
      since: ago(minutes),
    });
    const { asks } = brief({
      requests: [
        ask("old stop", true, 90),
        ask("new aside", false, 1),
        ask("new stop", true, 10),
        ask("old aside", false, 50),
      ],
    });
    expect(asks.map(({ text }) => text)).toEqual([
      "new stop",
      "old stop",
      "new aside",
      "old aside",
    ]);
    expect(goalHiddenAsksLabel(asks)).toBe("2 more questions");
    expect(goalHiddenAsksLabel(asks.slice(0, 3))).toBe("1 more question");
    expect(goalHiddenAsksLabel(asks.slice(0, 2))).toBeNull();
    const inputs = ["A", "B", "C"].map((id) => thread(id, "needs input", ago(1)));
    const mixed = brief(
      { requests: [question], assignments: inputs },
      ["A", "B", "C"].map((id) => shell(id, "input")),
    );
    expect(goalHiddenAsksLabel(mixed.asks)).toBe("2 more requests");
  });

  it("still asks a finished goal's question, though its threads no longer stop for it", () => {
    const finished = brief(
      {
        goal: goal({ status: "done" }),
        requests: [question],
        assignments: [thread("Switch", "needs approval", ago(9))],
      },
      [shell("Switch", "approval")],
    );
    expect(finished.status).toBe("done");
    expect(finished.asks.map(({ kind }) => kind)).toEqual(["question"]);
  });

  it("counts across goals exactly what their lists show, each once", () => {
    const threads = [shell("Switch", "approval")];
    const switching = { assignments: [thread("Switch", "needs approval", ago(9))] };
    const open = [row({ ...switching, requests: [question] }), row(switching)];
    const closed = row({ ...switching, requests: [question], goal: goal({ status: "done" }) });
    expect(goalsAsks([...open, closed], context(threads)).map(({ kind }) => kind)).toEqual([
      "approval",
      "question",
    ]);
  });

  it("finds an approval in a helper of a helper whose working parent alone is linked", () => {
    const assignments = [thread("Parent", "running", ago(20))];
    const threads = [
      shell("Parent", null),
      shell("Child", null, { parent: "Parent" }),
      shell("Grandchild", "approval", { parent: "Child" }),
      shell("Asker", "input", { parent: "Parent" }),
      shell("Secret", "input", { parent: "Parent", userOnly: true }),
      shell("Stranger", "approval"),
    ];
    const asking = brief({ assignments }, threads);
    expect(asking.asks).toMatchObject([
      { kind: "approval", requestId: "request-Grandchild", thread: { threadId: "Grandchild" } },
      { kind: "input", thread: { threadId: "Secret" } },
    ]);
    // Listed once even when the helper is linked too.
    const both = [...assignments, thread("Grandchild", "needs approval", ago(5))];
    expect(brief({ assignments: both }, threads).asks).toHaveLength(2);
    // Known only by what the parent passes up, it still shows.
    const passed = brief({ assignments: [thread("Parent", "needs approval", ago(5))] });
    expect(passed.asks).toMatchObject([
      { text: "A helper of Parent wants your approval", requestId: null },
    ]);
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
      need: null,
      blank: false,
    });
    const said = goal({ status: "needs_you", statusReason: "Pick a provider" });
    expect(brief({ goal: said })).toMatchObject({ need: "Pick a provider", unexplained: false });
    expect(
      goalTimeline({ goal: { ...said, statusChangedAt: ago(5) }, subgoals: [] })[0]!.text,
    ).toBe("Needs you: Pick a provider");
    expect(brief({ unreadable: "offline" })).toMatchObject({ unsure: true, blank: false });
    expect(brief({ assignments: [thread("Gone", "unknown")] }).now).toEqual({
      text: "Can't tell whether a thread is running",
      at: null,
      quiet: true,
    });
    expect(brief({ assignments: [thread("Past", "idle")] }).now).toMatchObject({
      text: "Nothing is running, and there is no note yet",
      quiet: true,
    });
    const past = brief({ assignments: [thread("Past", "completed", ago(5))] });
    expect(past).toMatchObject({
      now: { text: "Nothing is running" },
      note: null,
      ran: { title: "Past" },
    });
  });

  describe("helpers under a linked thread", () => {
    const away = EnvironmentId.make("env-2");
    const helper = (
      id: string,
      parent: string,
      status: "running" | "completed",
      minutes: number,
    ): GoalBriefThread => ({
      ...shell(id, null, { parent }),
      runtime: { status: status === "running" ? "running" : "idle" } as never,
      latestRun: { status, startedAt: ago(minutes), completedAt: ago(minutes) } as never,
    });
    const noted = goal({ notes: "Tests are green.", notesEditedAt: ago(20) });

    it("counts one at any depth, once, and lets it overtake the note", () => {
      const threads = [
        shell("Lead", null),
        helper("Middle", "Lead", "completed", 60),
        helper("Deep", "Middle", "running", 5),
      ];
      const shown = brief(
        {
          goal: noted,
          // Both the lead and the middle helper are linked, so Deep is reached twice.
          assignments: [
            thread("Lead", "completed", ago(60), "member", ago(70)),
            thread("Middle", "completed", ago(60), "member", ago(60)),
          ],
        },
        threads,
      );
      expect(shown.threads.map(({ title }) => title)).toEqual(["Deep"]);
      expect(shown).toMatchObject({ status: "working", now: null, note: { overtaken: true } });
    });

    it("calls one on an offline computer unknown, and asks nothing on its behalf", () => {
      const lead = {
        ...shell("Lead", null),
        runtime: { status: "waiting" } as never,
        pendingSubagentRequest: "approval" as const,
      };
      const far: GoalBriefThread = {
        ...helper("Far", "Lead", "running", 5),
        environmentId: away,
        hasPendingApprovals: true,
        delegatedFrom: { environmentId, threadId: ThreadId.make("Lead") } as never,
      };
      const member = {
        ...thread("Lead", "needs approval", ago(5)),
        live: lead as never,
      };
      const shown = brief({ goal: noted, assignments: [member] }, [lead, far]);
      expect(shown.asks).toEqual([]);
      expect(shown.status).toBe("waiting");
      expect(shown.now).toEqual({
        text: "Far is on a computer that is offline, so its state is unknown",
        at: null,
        quiet: true,
      });
      const back = goalBrief(row({ goal: noted, assignments: [member] }), {
        ...context([lead, far]),
        live: new Set([environmentId, away]),
      });
      expect(back.asks).toMatchObject([{ kind: "approval", thread: { environmentId: away } }]);
    });
  });

  it("never lets a queued run make the note current", () => {
    expect(
      brief({
        goal: goal({ notes: "Tests are green.", notesEditedAt: ago(1) }),
        assignments: [thread("Next", "queued", ago(5))],
      }).note,
    ).toMatchObject({ last: true });
  });

  it("names an archived thread as archived", () => {
    const shown = goalBrief(
      row({ assignments: [{ ...thread("old", "unknown"), shell: undefined }] }),
      { ...context(), archived: new Map([[`${environmentId}:old`, "Old work"]]) },
    );
    expect(shown.now?.text).toBe(
      "Nothing is running, Old work is archived, and there is no note yet",
    );
  });

  it("counts stops as threads and questions as questions", () => {
    const asks = goalsAsks(
      [row({ requests: [question], assignments: [thread("Builder", "needs approval")] })],
      context([shell("Builder", "approval")]),
    );
    expect(goalsAsksLabel(asks, false)).toBe("1 thread waiting on you · 1 question");
    expect(goalsAsksLabel(asks.slice(0, 1), false)).toBe("1 thread waiting on you");
    expect(goalsAsksLabel(asks.slice(1), true)).toBe("1+ on you");
    expect(goalsAsksLabel([], false)).toBeNull();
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
    goalProofLabel(goalBrief(row({ goal: shown, subgoals }), context()), shown);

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

  it("never calls checks on different versions all passed", () => {
    const at = (n: number, revision: string, over: Partial<GoalCheck> = {}) =>
      check(n, "passed", { revision, ...over });
    expect(label(goal({ checks: [at(1, "aaaaaaa"), at(2, "bbbbbbb")] }))).toBe(
      "2 checks passed, on different versions",
    );
    expect(label(goal({ checks: [at(1, "aaaaaaa"), at(2, "aaaaaaa")] }))).toBe(
      "All 2 checks passed",
    );
    expect(
      label(goal({ checks: [at(1, "aaaaaaa"), check(2, "failed", { revision: "bbbbbbb" })] })),
    ).toBe("1 of 2 checks passed");
    const testReport = { attachmentVersion: 1, testedRevision: "ccccccc" } as never;
    expect(label(goal({ checks: [at(1, "aaaaaaa", { testReport })] }))).toBe(
      "1 check passed, on different versions",
    );
    // Checks without a commit of their own speak for the ones their reports ran on.
    const reported = (n: number, testedRevision: string) =>
      check(n, "passed", { testReport: { attachmentVersion: 1, testedRevision } as never });
    expect(label(goal({ checks: [reported(1, "aaaaaaa"), reported(2, "bbbbbbb")] }))).toBe(
      "2 checks passed, on different versions",
    );
    expect(label(goal({ checks: [reported(1, "aaaaaaa"), at(2, "aaaaaaa")] }))).toBe(
      "All 2 checks passed",
    );
  });

  it("never lets a landed part read as the goal being done", () => {
    const landed = goal({ status: "active", checks: [check(1, "passed", { kind: "landing" })] });
    const parent = goal();
    expect(label(parent, [landed, goal({ status: "dropped" })])).toBe(
      "No checks yet · 0 of 1 parts done",
    );
    expect(goalBrief(row({ goal: landed }), context()).status).toBe("open");
  });

  it("leads with what is unproven on open work and with what passed on finished work", () => {
    const checks = [
      check(1, "passed"),
      check(2, "pending"),
      check(3, "running"),
      check(4, "failed"),
    ];
    const titles = (shown: Group) =>
      goalLeadingChecks(goalBrief(row({ goal: shown }), context())).map(({ title }) => title);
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

  it("tells when a goal was blocked, paused and resumed, and why", () => {
    const at = (status: Group["status"], statusReason?: string) =>
      goal({ status, ...(statusReason === undefined ? {} : { statusReason }) });
    const change = (sequence: number, minutes: number, before: Group, after: Group) => ({
      sequence,
      occurredAt: ago(minutes),
      changes: [{ entity: "group" as const, before, after }],
    });
    const blocked = goal({
      status: "blocked",
      statusReason: "The carrier has not approved us",
      statusChangedAt: ago(10),
    });
    const other = { ...at("paused", "Not this goal"), id: GroupId.make(uuid(7)) };
    const texts = (history: Parameters<typeof goalTimeline>[1]) =>
      goalTimeline({ goal: blocked, subgoals: [] }, history).map(({ text }) => text);
    expect(
      texts([
        change(5, 10, at("active"), blocked),
        change(4, 20, at("paused", "Release freeze"), at("active")),
        change(3, 30, at("active"), at("paused", "Release freeze")),
        change(2, 40, at(null), at("active")),
        change(1, 35, at(null), other),
      ]),
    ).toEqual([
      "Blocked: The carrier has not approved us",
      "Resumed",
      "Paused: Release freeze",
      "Added",
    ]);
    // Without the history, the latest change is still told.
    expect(texts([])).toEqual(["Blocked: The carrier has not approved us", "Added"]);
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

  it("cuts only a long question, at a word, so the rest can be asked for", () => {
    expect(goalAskExcerpt(full.prompt)).toBeNull();
    const long = "Should we keep the old rounding? ".repeat(12);
    const start = goalAskExcerpt(long)!;
    expect(start.length).toBeLessThanOrEqual(221);
    expect(long.startsWith(`${start.slice(0, -1)} `)).toBe(true);
  });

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
