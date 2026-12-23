import { ProviderInstanceId, RuntimeRequestId } from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  approvalsDeclinedBySend,
  clearApprovalsForQueuedSteer,
  type DeclineAnswer,
  declineQuestion,
} from "./approvalGuard.ts";
import type { ThreadStructure } from "./models.ts";
import type { ApprovalResponder, ThreadPendingApproval } from "./threadRequests.ts";

const first: ThreadPendingApproval = {
  requestId: RuntimeRequestId.make("first"),
  requestKind: "command",
  createdAt: "2026-12-22T00:00:00Z",
  detail: "npm test",
  responseCapability: "live",
};
const second = { ...first, requestId: RuntimeRequestId.make("second") };
const feedback = { ...first, supportsFeedback: true };
const gone = { ...first, responseCapability: "not_resumable" as const };
const codex = { instanceId: "codex" };

describe("the approvals a send declines", () => {
  it.each([
    ["a steer declines every one", [first, second], {}, ["first", "second"]],
    ["a restart declines them", [first], { dispatchMode: "restart" }, ["first"]],
    ["a queued message declines none", [first], { dispatchMode: "queue" }, []],
    ["one for another provider declines none", [first], { selection: { instanceId: "c" } }, []],
    ["feedback answers only the first", [feedback, second], {}, ["first"]],
    ["one nobody can answer is not declined", [gone], {}, []],
    [
      "an access change restarts the turn even when queued",
      [first],
      { dispatchMode: "queue", changesAccessLevel: true },
      ["first"],
    ],
  ] as const)("%s", (_case, approvals, overrides, expected) => {
    const declined = approvalsDeclinedBySend({
      approvals,
      activeRun: { providerInstanceId: "codex" },
      selection: codex,
      dispatchMode: "steer",
      changesAccessLevel: false,
      ...overrides,
    });
    expect(declined.map((approval) => approval.requestId)).toEqual(expected);
  });

  it("names the tool call, and offers the queue only where it keeps the call waiting", () => {
    const question = declineQuestion([first], { canQueue: true });
    expect(question.message).toContain("let it run a command");
    expect(question.message).toContain("Queue the message");
    expect(question.calls).toEqual([{ id: "first", action: "Run a command", detail: "npm test" }]);
    expect(declineQuestion([first, second], { canQueue: false }).message).not.toContain("Queue");
  });
});

describe("steering a queued message over a waiting approval", () => {
  const selection = { instanceId: ProviderInstanceId.make("claude"), model: "model" };
  const queued = { id: "queued", status: "queued", modelSelection: selection } as never;
  const projection = (activeSteeringInterruptsTools: boolean) =>
    ({
      thread: { activeProviderThreadId: null },
      runs: [{ id: "active", status: "running", ordinal: 1, modelSelection: selection }, queued],
      messages: [],
      providerThreads: [],
      providerSessions: [
        {
          status: "running",
          capabilities: { turns: { supportsActiveSteering: true, activeSteeringInterruptsTools } },
        },
      ],
      runtimeRequests: [
        {
          id: first.requestId,
          kind: "command",
          status: "pending",
          createdAt: DateTime.makeUnsafe(0),
          responseCapability: { type: "live" },
        },
      ],
      turnItems: [],
    }) as unknown as ThreadStructure;

  it.each<{
    interrupts: boolean;
    answer: DeclineAnswer;
    asked: number;
    declined: number;
    sends: boolean;
  }>([
    { interrupts: true, answer: "decline", asked: 1, declined: 1, sends: true },
    { interrupts: true, answer: "answer", asked: 1, declined: 0, sends: false },
    { interrupts: false, answer: "answer", asked: 0, declined: 0, sends: true },
  ])("interrupts=$interrupts answer=$answer sends=$sends", async (row) => {
    const ask = vi.fn(async () => row.answer);
    const respond = vi.fn<ApprovalResponder>(async () => AsyncResult.success(undefined));
    const cleared = await clearApprovalsForQueuedSteer({
      projection: projection(row.interrupts),
      run: queued,
      ask,
      respond,
    });
    expect(cleared).toBe(row.sends);
    expect(ask).toHaveBeenCalledTimes(row.asked);
    expect(respond).toHaveBeenCalledTimes(row.declined);
  });
});
