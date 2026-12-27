import type {
  EnvironmentId,
  GroupId,
  ProjectId,
  ThreadId,
  TrackedAnswerWaitingRow,
  WaitingItemSummary,
} from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  filterWaitingLists,
  splitSnoozedThreads,
  flaggedLabel,
  waitingBadge,
  waitingFilterThreads,
  waitingTabCount,
  waitingToolLists,
  type WaitingToolSource,
} from "./waitingTool.logic";

const ENV = "env-a" as EnvironmentId;
const OFF_ENV = "env-off" as EnvironmentId;

const item = (
  kind: WaitingItemSummary["kind"],
  ref: string,
  state: WaitingItemSummary["state"] = "open",
  extra: Partial<WaitingItemSummary> = {},
): WaitingItemSummary => ({
  kind,
  ref,
  key: ref.toLowerCase(),
  title: `${ref} title`,
  state,
  ...extra,
});

const thread = (
  id: string,
  updatedAtMs: number,
  extra: Partial<WaitingToolSource> = {},
): WaitingToolSource => ({
  environmentId: ENV,
  id: id as ThreadId,
  projectId: "project-1" as ProjectId,
  title: `Thread ${id}`,
  updatedAt: new Date(updatedAtMs).toISOString(),
  archivedAt: null,
  running: false,
  ...extra,
});

const refs = (rows: ReadonlyArray<{ readonly threadKey: string; readonly ref: string }>) =>
  rows.map((row) => `${row.threadKey.split(":")[1]}/${row.ref}`);

describe("waitingToolLists", () => {
  it("lists only the open successor of a reopened correction", () => {
    const lists = waitingToolLists(
      [
        thread("corrections", 1, {
          waiting: [
            item("question", "Q1", "replaced"),
            item("question", "Q2", "replaced"),
            item("question", "Q1", "open", { key: "Q3" }),
          ],
        }),
      ],
      [ENV],
    );
    expect(refs(lists.questions)).toEqual(["corrections/Q1"]);
    expect(lists.questions[0]?.itemKey).toBe("Q3");
    expect(lists.deferred).toEqual([]);
  });

  it("skips empty threads before sorting and keeps threads with only answers", () => {
    let timestampReads = 0;
    const empty = {
      ...thread("empty", 1),
      get updatedAt() {
        timestampReads++;
        return "2026-01-01T00:00:00Z";
      },
    };
    const answered = thread("answered", 2, {
      waitingAnswers: [
        { ref: "A1" as TrackedAnswerWaitingRow["ref"], title: "Ready", state: "answered" },
      ],
    });
    expect(refs(waitingToolLists([empty, answered], [ENV]).answers)).toEqual(["answered/A1"]);
    expect(timestampReads).toBe(0);
  });

  const lists = waitingToolLists(
    [
      thread("older", 1, {
        running: true,
        waiting: [item("question", "Q1"), item("task", "T1"), item("question", "Q2", "deferred")],
      }),
      thread("newer", 2, {
        running: true,
        waiting: [
          item("question", "Q5"),
          item("question", "Q6", "open", { sent: true }),
          item("question", "Q7", "discussing"),
          item("task", "T3", "open", { sent: true }),
        ],
        waitingAnswers: [
          {
            ref: "A1" as TrackedAnswerWaitingRow["ref"],
            title: "Read me",
            state: "answered",
            since: "2026-12-09T09:00:00.000Z",
          },
          { ref: "A2" as TrackedAnswerWaitingRow["ref"], title: "Owed", state: "owed" },
        ],
      }),
      thread("stopped", 0, {
        waiting: [item("question", "Q9", "open", { since: "2026-12-09T08:00:00.000Z" })],
      }),
      thread("archived", 3, { archivedAt: "2026-01-01", waiting: [item("question", "Q1")] }),
      thread("off", 3, { environmentId: OFF_ENV, waiting: [item("question", "Q1")] }),
    ],
    [ENV],
  );

  it("lists only what waits on the user, across threads, newest thread first", () => {
    expect(refs(lists.answers)).toEqual(["newer/A1"]);
    expect(refs(lists.tasks)).toEqual(["older/T1"]);
    expect(refs(lists.deferred)).toEqual(["older/Q2"]);
  });

  it("puts questions whose thread has stopped first", () => {
    expect(refs(lists.questions)).toEqual(["stopped/Q9", "newer/Q5", "older/Q1"]);
    expect(lists.questions.map((row) => row.blocksThread)).toEqual([true, false, false]);
  });

  it("carries when each row started waiting, and null from older servers", () => {
    expect(lists.questions.map((row) => row.since)).toEqual([
      "2026-12-09T08:00:00.000Z",
      null,
      null,
    ]);
    expect(lists.answers.map((row) => row.since)).toEqual(["2026-12-09T09:00:00.000Z"]);
  });

  it("filters to one thread and offers each thread with a row", () => {
    expect(refs(filterWaitingLists(lists, "env-a:older").questions)).toEqual(["older/Q1"]);
    expect(filterWaitingLists(lists, "env-a:older").answers).toEqual([]);
    expect(waitingFilterThreads(lists).map((entry) => entry.title)).toEqual([
      "Thread stopped",
      "Thread newer",
      "Thread older",
    ]);
  });

  it("lists a design group as one row, badged once, that opens its first choice waiting on you", () => {
    const grouped = waitingToolLists(
      [
        thread("design", 1, {
          waiting: [
            item("question", "Q1", "open", { sent: true, group: "G1" }),
            item("question", "Q2", "open", { group: "G1" }),
            item("question", "Q3", "open", { group: "G1" }),
            item("question", "Q4"),
          ],
        }),
      ],
      [ENV],
    );
    expect(
      grouped.questions.map((row) => [
        row.ref,
        row.groupChoices,
        row.itemKey,
        row.group,
        row.key.split(":").at(-1),
      ]),
    ).toEqual([
      ["G1", "Q2, Q3", "q2", "G1", "G1"],
      ["Q4", undefined, "q4", undefined, "q4"],
    ]);
    expect(waitingBadge(grouped).count).toBe(2);
  });

  it("marks a row whose draft, or one of its group's, has not gone out", () => {
    const lists = waitingToolLists(
      [
        thread("drafts", 1, {
          waiting: [
            item("question", "Q1", "open", { group: "G1" }),
            item("question", "Q2", "open", { group: "G1", drafted: true }),
            item("question", "Q3", "open", { drafted: true }),
            item("question", "Q4"),
          ],
        }),
      ],
      [ENV],
    );
    expect(lists.questions.map((row) => [row.ref, row.drafted])).toEqual([
      ["G1", true],
      ["Q3", true],
      ["Q4", undefined],
    ]);
  });

  it("keys a group's open row and its set-aside row apart", () => {
    const split = waitingToolLists(
      [
        thread("design", 1, {
          waiting: [
            item("question", "Q1", "open", { group: "G1" }),
            item("question", "Q2", "deferred", { group: "G1" }),
          ],
        }),
      ],
      [ENV],
    );
    expect(split.questions.map((row) => row.ref)).toEqual(["G1"]);
    expect(split.deferred.map((row) => row.ref)).toEqual(["G1"]);
    expect(split.deferred[0]!.key).not.toBe(split.questions[0]!.key);
  });

  it("badges questions and tasks but not answers, flagging a stopped thread", () => {
    expect(waitingBadge(lists)).toMatchObject({ count: 4, blocking: true });
    expect(waitingBadge(filterWaitingLists(lists, "env-a:newer"))).toMatchObject({
      count: 1,
      blocking: false,
    });
  });
});

describe("proposed decisions and instructions", () => {
  // A real shell carries these counts; Collaboration must ignore them.
  const proposed = { pendingDecisionCount: 2, recordDraftCount: 1 };
  const deciding = thread("deciding", 3, { ...proposed, waiting: [item("question", "Q1")] });
  const onlyProposing = thread("proposing", 2, { ...proposed, waiting: [] });

  it("leaves them out of every list, the thread filter and the badge", () => {
    const lists = waitingToolLists([deciding, onlyProposing], [ENV]);
    expect(refs(lists.questions)).toEqual(["deciding/Q1"]);
    expect(waitingFilterThreads(lists).map((entry) => entry.key)).toEqual(["env-a:deciding"]);
    expect(waitingBadge(lists)).toEqual({
      count: 1,
      blocking: true,
      label: "1 question",
      flagged: 0,
    });
    expect(waitingBadge(waitingToolLists([onlyProposing], [ENV]))).toEqual({
      count: 0,
      blocking: false,
      label: "",
      flagged: 0,
    });
  });
});

describe("snoozed threads", () => {
  const WAKE = "2026-03-01T12:00:00.000Z";
  const BEFORE = "2026-03-01T11:00:00.000Z";
  const AFTER = "2026-03-01T12:00:01.000Z";
  const awakeThread = thread("awake", 1, {
    waiting: [item("question", "Q1"), item("task", "T1")],
  });
  const sleeping = thread("sleeping", 2, {
    snoozedUntil: WAKE,
    waiting: [item("question", "Q2"), item("question", "Q3", "deferred"), item("task", "T2")],
    waitingAnswers: [
      { ref: "A1" as TrackedAnswerWaitingRow["ref"], title: "Ready", state: "answered" },
    ],
  });

  it("leaves a snoozed thread's rows out of the badge, its tone and its breakdown", () => {
    const { awake, snoozed } = splitSnoozedThreads(
      waitingToolLists([awakeThread, sleeping], [ENV]),
      BEFORE,
    );
    expect(waitingBadge(awake)).toEqual({
      count: 2,
      blocking: true,
      label: "1 question, 1 task",
      flagged: 0,
    });
    expect(refs(snoozed.questions)).toEqual(["sleeping/Q2"]);
    expect(refs(snoozed.deferred)).toEqual(["sleeping/Q3"]);
    expect(refs(snoozed.answers)).toEqual(["sleeping/A1"]);
    expect(waitingTabCount(awake, "answers")).toBe(0);
  });

  it("counts nothing while every waiting thread is snoozed, and keeps its rows apart to show", () => {
    const lists = waitingToolLists([sleeping], [ENV]);
    const { awake, snoozed } = splitSnoozedThreads(lists, BEFORE);
    expect(waitingBadge(awake)).toEqual({ count: 0, blocking: false, label: "", flagged: 0 });
    expect(waitingFilterThreads(awake)).toEqual([]);
    expect(waitingTabCount(snoozed, "questions")).toBe(1);
    expect(waitingTabCount(snoozed, "tasks")).toBe(1);
    expect(waitingBadge(snoozed).count).toBe(2);
  });

  it("returns a thread's rows once its snooze ends", () => {
    const lists = waitingToolLists([awakeThread, sleeping], [ENV]);
    const { awake, snoozed } = splitSnoozedThreads(lists, AFTER);
    expect(awake).toBe(lists);
    expect(waitingBadge(awake).count).toBe(4);
    expect(waitingTabCount(snoozed, "questions")).toBe(0);
  });

  it("treats a thread with no snooze time as awake", () => {
    const lists = waitingToolLists(
      [thread("cleared", 1, { snoozedUntil: null, waiting: [item("question", "Q1")] })],
      [ENV],
    );
    expect(splitSnoozedThreads(lists, BEFORE).awake).toBe(lists);
  });
});

describe("flagged passages", () => {
  const flag = (
    ref: string,
    state: "open" | "received" | "dismissed",
    extra: { readonly targetGroupId?: GroupId } = {},
  ) => ({ ref, reason: `${ref} reason`, state, since: "2026-01-01T00:00:00.000Z", ...extra });
  const lists = waitingToolLists(
    [
      thread("only-flags", 2, {
        waitingFlags: [
          flag("F3", "open", { targetGroupId: "goal-1" as GroupId }),
          flag("F2", "received"),
          flag("F1", "dismissed"),
        ],
      }),
      thread("asks", 1, { waiting: [item("question", "Q1")] }),
    ],
    [ENV],
  );

  it("lists open flags under Flagged and keeps received and dismissed ones apart", () => {
    expect(refs(lists.flags)).toEqual(["only-flags/F3"]);
    expect(lists.flags[0]).toMatchObject({
      tab: "flags",
      title: "F3 reason",
      itemKey: "F3",
      flagState: "open",
      targetGroupId: "goal-1",
    });
    expect(lists.settledFlags.map((row) => `${row.ref}:${row.flagState}`)).toEqual([
      "F2:received",
      "F1:dismissed",
    ]);
    // A flag keeps its row key as it moves between the lists, so its open row stays open.
    expect(lists.settledFlags[0]!.key).toBe("env-a:only-flags:flags:F2");
  });

  it("counts open flags on their tab and apart from the rail badge's count", () => {
    expect(waitingTabCount(lists, "flags")).toBe(1);
    expect(waitingBadge(lists)).toEqual({
      count: 1,
      blocking: true,
      label: "1 question",
      flagged: 1,
    });
    // The thread filter offers a thread with only flags, after threads with questions.
    expect(waitingFilterThreads(lists).map((entry) => entry.key)).toEqual([
      "env-a:asks",
      "env-a:only-flags",
    ]);
    expect(filterWaitingLists(lists, "env-a:asks").settledFlags).toEqual([]);
  });

  it("marks a thread with only flags quietly, with no count or urgency", () => {
    const onlyFlags = waitingToolLists(
      [thread("only-flags", 1, { waitingFlags: [flag("F1", "open"), flag("F2", "dismissed")] })],
      [ENV],
    );
    expect(waitingBadge(onlyFlags)).toEqual({
      count: 0,
      blocking: false,
      label: "",
      flagged: 1,
    });
    expect(flaggedLabel(1)).toBe("1 flagged for you");
  });

  it("leaves a snoozed thread's flags out of the quiet mark until it wakes", () => {
    const sleeping = thread("sleeping", 1, {
      snoozedUntil: "2026-03-01T12:00:00.000Z",
      waitingFlags: [flag("F1", "open")],
    });
    const lists = waitingToolLists([sleeping], [ENV]);
    expect(waitingBadge(splitSnoozedThreads(lists, "2026-03-01T11:00:00.000Z").awake).flagged).toBe(
      0,
    );
    expect(waitingBadge(splitSnoozedThreads(lists, "2026-03-01T12:00:01.000Z").awake).flagged).toBe(
      1,
    );
  });
});
