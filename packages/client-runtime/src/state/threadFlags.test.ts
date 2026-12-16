import {
  THREAD_FLAG_ROWS_LIMIT,
  type EnvironmentId,
  type GroupId,
  type MessageId,
  type ThreadFlag,
  type ThreadId,
} from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  goalCappedFlagThreads,
  goalFlagIndex,
  goalFlags,
  earlierThreadFlags,
  threadFlagMarkInput,
  threadFlagRowsCapped,
  type GoalFlagThread,
} from "./threadFlags.ts";

const ENV = "env-a" as EnvironmentId;
const GOAL = "00000000-0000-4000-8000-000000000001" as GroupId;

const shell = (id: string, extra: Partial<GoalFlagThread> = {}): GoalFlagThread => ({
  environmentId: ENV,
  id: id as ThreadId,
  title: `Thread ${id}`,
  archivedAt: null,
  ...extra,
});

describe("threadFlagMarkInput", () => {
  it("saves a passage as a bookmark, never a to-do", () => {
    const anchor = {
      messageId: "m1" as MessageId,
      start: 4,
      end: 9,
      text: "hello",
      prefix: "say ",
      suffix: "",
    };
    expect(threadFlagMarkInput("t1" as ThreadId, { messageId: "m1" as MessageId, anchor })).toEqual(
      { threadId: "t1", messageId: "m1", action: "flag", todo: false, anchor },
    );
    expect(threadFlagMarkInput("t1" as ThreadId, { messageId: "c1" as MessageId })).toEqual({
      threadId: "t1",
      messageId: "c1",
      action: "flag",
      todo: false,
    });
  });
});

const row = (
  ref: string,
  state: "open" | "received" | "dismissed",
  targetGroupId?: GroupId,
  since = "2026-01-01T00:00:00.000Z",
) => ({
  ref,
  reason: `${ref} reason`,
  state,
  since,
  ...(targetGroupId === undefined ? {} : { targetGroupId }),
});

describe("goalFlagIndex", () => {
  it("keeps received and dismissed flags findable from their goal, open ones first", () => {
    const threads = [
      shell("a", {
        waitingFlags: [
          row("F1", "received", GOAL, "2026-01-02T00:00:00.000Z"),
          row("F2", "dismissed", GOAL, "2026-01-03T00:00:00.000Z"),
        ],
      }),
      shell("b", { waitingFlags: [row("F1", "open", GOAL), row("F2", "open")] }),
      shell("c", {
        archivedAt: "2026-01-02T00:00:00.000Z",
        waitingFlags: [row("F1", "open", GOAL)],
      }),
    ];
    const flags = goalFlags(goalFlagIndex(threads), ENV, GOAL);
    expect(flags.map((entry) => `${entry.thread.threadId}:${entry.flag.ref}`)).toEqual([
      "b:F1",
      "a:F2",
      "a:F1",
    ]);
    expect(goalFlagIndex(threads)).toBe(goalFlagIndex(threads));
    expect(goalFlags(goalFlagIndex(threads), "env-b" as EnvironmentId, GOAL)).toEqual([]);
  });

  it("lists a goal with only dismissed flags", () => {
    const threads = [shell("a", { waitingFlags: [row("F1", "dismissed", GOAL)] })];
    expect(goalFlags(goalFlagIndex(threads), ENV, GOAL).map((entry) => entry.flag.state)).toEqual([
      "dismissed",
    ]);
  });
});

describe("goalCappedFlagThreads", () => {
  const full = (targetGroupId?: GroupId) =>
    Array.from({ length: THREAD_FLAG_ROWS_LIMIT }, (_, index) =>
      row(`F${index + 1}`, "received", index === 0 ? targetGroupId : undefined),
    );

  it("names the goal's capped threads, which may hide older goal flags", () => {
    const threads = [
      shell("listed", { waitingFlags: full(GOAL) }),
      shell("member", { waitingFlags: full() }),
      shell("other", { waitingFlags: full() }),
      shell("short", { waitingFlags: [row("F1", "open", GOAL)] }),
    ];
    const capped = goalCappedFlagThreads(goalFlagIndex(threads), ENV, GOAL, ["member" as ThreadId]);
    expect(capped.map((thread) => thread.id)).toEqual(["listed", "member"]);
  });
});

const flag = (id: string, extra: Partial<ThreadFlag> = {}, goal = true): ThreadFlag => ({
  id,
  reason: `${id} reason`,
  source: { kind: "passage" },
  ...(goal ? { targetGroupId: GOAL } : {}),
  createdAt: "2026-01-01T00:00:00.000Z",
  runId: null,
  ...extra,
});

describe("earlierThreadFlags", () => {
  it("lists every flag a full shell left out, goal or none, open ones first, never a listed one", () => {
    const listed = Array.from({ length: THREAD_FLAG_ROWS_LIMIT }, (_, index) =>
      row(`F${index + 10}`, "received"),
    );
    expect(threadFlagRowsCapped(listed)).toBe(true);
    expect(threadFlagRowsCapped(listed.slice(1))).toBe(false);
    const earlier = earlierThreadFlags(listed, [
      flag("F1", { receivedAt: "2026-01-02T00:00:00.000Z" }, false),
      flag("F2", { createdAt: "2026-01-03T00:00:00.000Z" }, false),
      flag("F3", {
        createdAt: "2026-01-04T00:00:00.000Z",
        dismissedAt: "2026-01-05T00:00:00.000Z",
      }),
      flag("F10"),
    ]);
    expect(earlier.map((entry) => `${entry.ref}:${entry.state}`)).toEqual([
      "F2:open",
      "F3:dismissed",
      "F1:received",
    ]);
  });
});
