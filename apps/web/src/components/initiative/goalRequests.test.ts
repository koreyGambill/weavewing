import { EnvironmentId, GroupId, ThreadId, type WaitingItemSummary } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";
import { waitingToolLists } from "../questions/waitingTool.logic";
import {
  distinctRequests,
  goalRequestIndex,
  goalUnavailableLinks,
  groupRequests,
  type GoalRequestScope,
  type GoalRequestThread,
} from "@weave/client-runtime/goal-requests";

const live = EnvironmentId.make("env-live");
const other = EnvironmentId.make("env-other");
const quiet = EnvironmentId.make("env-questions-off");
const offline = EnvironmentId.make("env-offline");
const goal = GroupId.make("00000000-0000-4000-8000-00000000000a");
const sibling = GroupId.make("00000000-0000-4000-8000-00000000000b");
const initiative = GroupId.make("00000000-0000-4000-8000-00000000000c");
const scope: GoalRequestScope = {
  live: new Set([live, other, quiet]),
  questionsOn: [live, other],
};

const question = (
  ref: string,
  tag?: GroupId,
  extra: Partial<WaitingItemSummary> = {},
): WaitingItemSummary => ({
  kind: "question",
  ref,
  key: `key-${ref}`,
  title: `Title ${ref}`,
  state: "open",
  since: "2026-12-13T10:00:00.000Z",
  ...(tag ? { targetGroupId: tag } : {}),
  ...extra,
});
const shell = (
  id: string,
  items: WaitingItemSummary[],
  environmentId = live,
  extra: Partial<GoalRequestThread> = {},
): GoalRequestThread => ({
  environmentId,
  id: ThreadId.make(id),
  title: `Thread ${id}`,
  archivedAt: null,
  runtime: null,
  waiting: items,
  waitingCounts: {
    question: items.filter((i) => i.kind === "question" && i.state === "open" && !i.sent).length,
    task: 0,
  },
  ...extra,
});
const ids = (threads: GoalRequestThread[], group: GroupId, environmentId = live) =>
  groupRequests(goalRequestIndex(threads, scope), environmentId, group).map(
    (request) => request.id,
  );

describe("goal request index", () => {
  it("attributes only explicitly tagged questions, never untagged ones in a linked thread", () => {
    const threads = [shell("helper", [question("Q1", goal), question("Q2")])];
    expect(ids(threads, goal)).toEqual([`${live}:helper:key-Q1`]);
  });

  it("counts only unanswered questions: not sent, deferred, discussing, settled, dismissed or archived", () => {
    const threads = [
      shell("a", [
        question("Q1", goal, { sent: true }),
        question("Q2", goal, { state: "deferred" }),
        question("Q3", goal, { state: "settled", settledBy: "user" }),
        question("Q4", goal, { state: "discussing" }),
        question("Q5", goal, { state: "dismissed" }),
      ]),
      shell("b", [question("Q1", goal)], live, { archivedAt: "2026-12-13T00:00:00.000Z" }),
    ];
    expect(ids(threads, goal)).toEqual([]);
  });

  it("keeps the same ref apart across threads, and the same group id apart across environments", () => {
    const threads = [
      shell("a", [question("Q1", goal)]),
      shell("b", [question("Q1", goal)]),
      shell("a", [question("Q1", goal)], other),
    ];
    expect(ids(threads, goal)).toEqual([`${live}:a:key-Q1`, `${live}:b:key-Q1`]);
    expect(ids(threads, goal, other)).toEqual([`${other}:a:key-Q1`]);
  });

  it("keeps initiative-only tags off goals", () => {
    const threads = [shell("lead", [question("Q7", initiative)])];
    expect(ids(threads, goal)).toEqual([]);
    expect(ids(threads, initiative)).toEqual([`${live}:lead:key-Q7`]);
  });

  it("counts each tagged design choice on its own and opens it on its group's row", () => {
    const choice = { group: "G1", groupTitle: "Pick a layout" };
    const threads = [
      shell("design", [
        question("Q1", goal, choice),
        question("Q2", goal, choice),
        question("Q3", sibling, choice),
        question("Q4", undefined, choice),
      ]),
    ];
    const index = goalRequestIndex(threads, scope);
    const lists = waitingToolLists(
      [{ ...threads[0]!, projectId: "project" as never, updatedAt: "", running: false }],
      [live],
    );
    const row = lists.questions[0]!.key;
    expect(groupRequests(index, live, goal)).toEqual([
      expect.objectContaining({ ref: "Q1", title: "Title Q1", rowKey: row, questionId: "key-Q1" }),
      expect.objectContaining({ ref: "Q2", title: "Title Q2", rowKey: row, questionId: "key-Q2" }),
    ]);
    expect(groupRequests(index, live, sibling).map((request) => request.ref)).toEqual(["Q3"]);
    // Three tagged choices, three questions; the untagged one counts nowhere.
    expect(
      distinctRequests([groupRequests(index, live, goal), groupRequests(index, live, sibling)]),
    ).toHaveLength(3);
  });

  it("counts each question once across the lists it appears in", () => {
    const requests = groupRequests(
      goalRequestIndex([shell("a", [question("Q1", goal)])], scope),
      live,
      goal,
    );
    expect(distinctRequests([requests, requests])).toHaveLength(1);
  });

  it("puts questions that stop their thread first, then the longest waiting", () => {
    const running = {
      status: "running" as const,
      activeRunId: null,
      providerInstanceId: "test" as never,
      providerName: null,
      lastError: null,
      updatedAt: "2026-12-13T10:00:00.000Z",
    };
    const threads = [
      shell("busy", [question("Q1", goal, { since: "2026-12-13T09:00:00.000Z" })], live, {
        runtime: running,
      }),
      shell("late", [question("Q2", goal, { since: "2026-12-13T11:00:00.000Z" })]),
      shell("early", [question("Q3", goal, { since: "2026-12-13T10:00:00.000Z" })]),
    ];
    expect(ids(threads, goal)).toEqual([
      `${live}:early:key-Q3`,
      `${live}:late:key-Q2`,
      `${live}:busy:key-Q1`,
    ]);
  });

  it("reads nothing from environments that are offline or have agent questions off", () => {
    expect(ids([shell("mac", [question("Q1", goal)], offline)], goal, offline)).toEqual([]);
    expect(ids([shell("box", [question("Q1", goal)], quiet)], goal, quiet)).toEqual([]);
  });

  it("names linked threads it cannot fully read, apart from ones with nothing tagged", () => {
    const capped = shell("busy", [question("Q1")], live, {
      waitingCounts: { question: 40, task: 0 },
    });
    const index = goalRequestIndex([capped, shell("quiet", [question("Q1")])], scope);
    const link = (threadId: string, environmentId = live, loaded = true) => ({
      thread: { environmentId, threadId: ThreadId.make(threadId) },
      loaded,
    });
    expect(
      goalUnavailableLinks(
        [
          link("mac", offline, false),
          link("box", quiet),
          link("new", live, false),
          link("busy"),
          link("quiet"),
        ],
        scope,
        index,
      ).map(({ thread, reason }) => [thread.threadId, reason]),
    ).toEqual([
      ["mac", "offline"],
      ["box", "questions off"],
      ["new", "not loaded"],
      ["busy", "truncated"],
    ]);
  });
});
