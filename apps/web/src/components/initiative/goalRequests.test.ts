import { EnvironmentId, GroupId, ThreadId, type WaitingItemSummary } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";
import { waitingToolLists } from "../questions/waitingTool.logic";
import {
  distinctRequests,
  goalRequestIndex,
  goalUnavailableLinks,
  type GoalRequestThread,
} from "./goalRequests";

const live = EnvironmentId.make("env-live");
const other = EnvironmentId.make("env-other");
const offline = EnvironmentId.make("env-offline");
const goal = GroupId.make("00000000-0000-4000-8000-00000000000a");
const sibling = GroupId.make("00000000-0000-4000-8000-00000000000b");
const initiative = GroupId.make("00000000-0000-4000-8000-00000000000c");
const lives = new Set([live, other]);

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
const refs = (threads: GoalRequestThread[], group: GroupId) =>
  (goalRequestIndex(threads, lives).byGroup.get(group) ?? []).map((request) => request.key);

describe("goal request index", () => {
  it("attributes only explicitly tagged questions, never untagged ones in a linked thread", () => {
    const threads = [shell("helper", [question("Q1", goal), question("Q2")])];
    expect(refs(threads, goal)).toEqual([`${live}:helper:questions:key-Q1`]);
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
    expect(refs(threads, goal)).toEqual([]);
  });

  it("keeps the same ref in different threads and environments apart", () => {
    const threads = [
      shell("a", [question("Q1", goal)]),
      shell("b", [question("Q1", goal)]),
      shell("a", [question("Q1", goal)], other),
    ];
    expect(refs(threads, goal)).toEqual([
      `${live}:a:questions:key-Q1`,
      `${live}:b:questions:key-Q1`,
      `${other}:a:questions:key-Q1`,
    ]);
  });

  it("keeps initiative-only tags off goals", () => {
    const threads = [shell("lead", [question("Q7", initiative)])];
    expect(refs(threads, goal)).toEqual([]);
    expect(refs(threads, initiative)).toEqual([`${live}:lead:questions:key-Q7`]);
  });

  it("opens a tagged design choice on its group row without its untagged siblings", () => {
    const choice = { group: "G1", groupTitle: "Pick a layout" };
    const items = [question("Q1", goal, choice), question("Q2", sibling, choice)];
    const threads = [shell("design", items)];
    const [request] = goalRequestIndex(threads, lives).byGroup.get(goal) ?? [];
    const lists = waitingToolLists(
      [{ ...threads[0]!, projectId: "project" as never, updatedAt: "", running: false }],
      [live],
    );
    expect(request).toMatchObject({ key: lists.questions[0]!.key, ref: "Q1", title: "Title Q1" });
    expect(refs(threads, sibling)).toEqual([lists.questions[0]!.key]);
    expect(
      refs(
        [shell("design", [question("Q1", undefined, choice), question("Q2", goal, choice)])],
        goal,
      ),
    ).toHaveLength(1);
  });

  it("counts each Waiting row once across the lists it appears in", () => {
    const requests =
      goalRequestIndex([shell("a", [question("Q1", goal)])], lives).byGroup.get(goal) ?? [];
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
    expect(refs(threads, goal)).toEqual([
      `${live}:early:questions:key-Q3`,
      `${live}:late:questions:key-Q2`,
      `${live}:busy:questions:key-Q1`,
    ]);
  });

  it("reads nothing from environments that are not live", () => {
    expect(refs([shell("mac", [question("Q1", goal)], offline)], goal)).toEqual([]);
  });

  it("names linked threads it cannot fully read, apart from ones with nothing tagged", () => {
    const capped = shell("busy", [question("Q1")], live, {
      waitingCounts: { question: 40, task: 0 },
    });
    const index = goalRequestIndex([capped, shell("quiet", [question("Q1")])], lives);
    const link = (threadId: string, environmentId = live, loaded = true) => ({
      thread: { environmentId, threadId: ThreadId.make(threadId) },
      loaded,
    });
    expect(
      goalUnavailableLinks(
        [link("mac", offline, false), link("new", live, false), link("busy"), link("quiet")],
        lives,
        index,
      ).map(({ thread, reason }) => [thread.threadId, reason]),
    ).toEqual([
      ["mac", "offline"],
      ["new", "not loaded"],
      ["busy", "truncated"],
    ]);
  });
});
