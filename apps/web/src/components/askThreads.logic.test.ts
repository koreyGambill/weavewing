import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { EnvironmentId, ThreadId } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { askCandidates, askEffect, askSummary } from "./askThreads.logic";

const here = EnvironmentId.make("here");
const away = EnvironmentId.make("away");

const thread = (id: string, over: object = {}) =>
  ({
    id: ThreadId.make(id),
    environmentId: here,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    interactionMode: "default",
    latestRun: null,
    runtime: null,
    ...over,
  }) as unknown as EnvironmentThreadShell;

const running = { runtime: { status: "running", activeRunId: "run" } };

describe("askEffect", () => {
  it("wakes a thread whose turn is over, even with a question still open", () => {
    expect(askEffect(thread("asked", { hasPendingUserInput: true }))).toBe("wakes");
    expect(askEffect(thread("idle"))).toBe("wakes");
    expect(askEffect(thread("busy", running))).toBe("working");
    expect(askEffect(thread("asking", { ...running, hasPendingUserInput: true }))).toBe("waiting");
    expect(askEffect(thread("approval", { ...running, hasPendingApprovals: true }))).toBe(
      "waiting",
    );
  });
});

describe("askCandidates", () => {
  it("leaves out the thread that collects the replies and threads on other computers", () => {
    const result = askCandidates(
      [thread("lead"), thread("helper"), thread("lead", { environmentId: away })],
      { environmentId: here, threadId: ThreadId.make("lead") },
    );
    expect(result.reachable.map(({ id }) => id)).toEqual(["helper"]);
    expect(result.elsewhere).toBe(1);
  });
});

describe("askSummary", () => {
  it("says how many threads wake up", () => {
    expect(askSummary(["wakes", "working", "wakes"]).text).toMatch(
      /^2 threads will wake up and use a turn each\. The others may need one, too\./,
    );
    expect(askSummary(["wakes"]).text).toContain("the agent in this thread uses a turn as well");
    expect(askSummary(["wakes"]).text).toMatch(/^1 thread will wake up and use a turn\./);
    expect(askSummary(["working"]).text).toMatch(/^No thread wakes up/);
  });

  it("refuses an empty choice and more than twenty threads", () => {
    expect(askSummary([]).sendable).toBe(false);
    expect(askSummary(Array(20).fill("working")).sendable).toBe(true);
    expect(askSummary(Array(21).fill("working"))).toEqual({
      text: "Choose at most 20 threads. You have 21.",
      sendable: false,
    });
  });
});
