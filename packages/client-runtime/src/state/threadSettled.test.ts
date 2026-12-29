import { ThreadId } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { hasUnseenRestartCut, hasUnseenRunFailure, canHaveDelegates } from "./threadSettled.ts";

const lead = ThreadId.make("lead");

describe("canHaveDelegates", () => {
  it("is true for a lead or fork and false for a subagent", () => {
    expect(
      canHaveDelegates({
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: lead },
      }),
    ).toBe(true);
    expect(
      canHaveDelegates({
        lineage: { parentThreadId: lead, relationshipToParent: "fork", rootThreadId: lead },
      }),
    ).toBe(true);
    expect(
      canHaveDelegates({
        lineage: { parentThreadId: lead, relationshipToParent: "subagent", rootThreadId: lead },
      }),
    ).toBe(false);
  });
});

it("keeps a failed or cut-off turn new until the user opens the chat", () => {
  const seen = (lastVisitedAt: string | null, status: "failed" | "cancelled", cut?: true) => {
    const thread = {
      latestRun: { status, completedAt: "2026-12-27T05:00:00.000Z" },
      ...(cut === undefined ? {} : { latestRunCutOffByRestart: cut }),
      lastVisitedAt,
    } as unknown as Parameters<typeof hasUnseenRestartCut>[0];
    return [hasUnseenRunFailure(thread), hasUnseenRestartCut(thread)];
  };
  const [before, after] = ["2026-12-27T04:59:00.000Z", "2026-12-27T05:01:00.000Z"];
  expect(seen(before, "cancelled", true)).toEqual([false, true]);
  expect(seen(null, "cancelled", true)).toEqual([false, true]);
  expect(seen(after, "cancelled", true)).toEqual([false, false]);
  // The user's own stop, and a server from before the field, say nothing.
  expect(seen(before, "cancelled")).toEqual([false, false]);
  expect(seen(before, "failed")).toEqual([true, false]);
  expect(seen(after, "failed")).toEqual([false, false]);
});
