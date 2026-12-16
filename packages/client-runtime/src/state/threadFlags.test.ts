import type { EnvironmentId, GroupId, MessageId, ThreadId } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  goalFlagIndex,
  goalFlags,
  threadFlagMarkInput,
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

describe("goalFlagIndex", () => {
  it("keeps received flags findable from their goal and drops dismissed and archived ones", () => {
    const row = (
      ref: string,
      state: "open" | "received" | "dismissed",
      targetGroupId?: GroupId,
    ) => ({
      ref,
      reason: `${ref} reason`,
      state,
      since: "2026-01-01T00:00:00.000Z",
      ...(targetGroupId === undefined ? {} : { targetGroupId }),
    });
    const threads = [
      shell("a", { waitingFlags: [row("F1", "received", GOAL), row("F2", "dismissed", GOAL)] }),
      shell("b", { waitingFlags: [row("F1", "open", GOAL), row("F2", "open")] }),
      shell("c", {
        archivedAt: "2026-01-02T00:00:00.000Z",
        waitingFlags: [row("F1", "open", GOAL)],
      }),
    ];
    const flags = goalFlags(goalFlagIndex(threads), ENV, GOAL);
    expect(flags.map((entry) => `${entry.thread.threadId}:${entry.flag.ref}`)).toEqual([
      "b:F1",
      "a:F1",
    ]);
    expect(goalFlagIndex(threads)).toBe(goalFlagIndex(threads));
    expect(goalFlags(goalFlagIndex(threads), "env-b" as EnvironmentId, GOAL)).toEqual([]);
  });
});
