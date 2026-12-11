import type {
  EnvironmentId,
  ProjectId,
  ThreadId,
  TrackedAnswerWaitingRow,
  WaitingItemSummary,
} from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  ALL_THREADS_SCOPE,
  filterWaitingLists,
  THIS_THREAD_SCOPE,
  waitingBadge,
  waitingFilterThreads,
  waitingScopeThreadKey,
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
      grouped.questions.map((row) => [row.ref, row.itemKey, row.group, row.key.split(":").at(-1)]),
    ).toEqual([
      ["G1", "q2", "G1", "G1"],
      ["Q4", "q4", undefined, "q4"],
    ]);
    expect(waitingBadge(grouped).count).toBe(2);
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
    expect(waitingBadge(lists)).toEqual({ count: 4, blocking: true });
    expect(waitingBadge(filterWaitingLists(lists, "env-a:newer"))).toEqual({
      count: 1,
      blocking: false,
    });
  });
});

describe("waitingScopeThreadKey", () => {
  it("shows the thread on screen by default, and every thread when none is open", () => {
    expect(waitingScopeThreadKey(THIS_THREAD_SCOPE, "env-a:one")).toBe("env-a:one");
    expect(waitingScopeThreadKey(THIS_THREAD_SCOPE, null)).toBeNull();
  });

  it("keeps All threads across a move to another thread", () => {
    expect(waitingScopeThreadKey(ALL_THREADS_SCOPE, "env-a:one")).toBeNull();
    expect(waitingScopeThreadKey(ALL_THREADS_SCOPE, "env-a:two")).toBeNull();
  });

  it("keeps a picked thread until another thread is on screen, then follows it", () => {
    const picked = { kind: "thread", threadKey: "env-a:other", chosenOn: "env-a:one" } as const;
    expect(waitingScopeThreadKey(picked, "env-a:one")).toBe("env-a:other");
    expect(waitingScopeThreadKey(picked, "env-a:two")).toBe("env-a:two");
  });
});
