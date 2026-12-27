import type { WaitingCounts } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentThreadShell } from "./state/models.ts";
import {
  byWaitingUrgency,
  threadRequest,
  threadWaitingAttention,
  waitingAttentionParts,
  waitingCards,
  waitingListShell,
  type ThreadRequestSource,
} from "./waitingAttention.ts";

const counts = (fields: Partial<WaitingCounts>): WaitingCounts => ({
  question: 0,
  task: 0,
  ...fields,
});

// A thread row passes its whole shell, proposed decisions and instructions included.
const shell = {
  waitingCounts: counts({
    question: 2,
    task: 1,
    answer: 3,
    owed: 4,
    discussing: 5,
    liveQuestions: 6,
    live: 9,
  }),
  pendingDecisionCount: 2,
  recordDraftCount: 1,
};

describe("threadWaitingAttention", () => {
  it("counts questions, tasks and answers to read, not proposals or what waits on others", () => {
    expect(threadWaitingAttention(shell, true)).toEqual({
      request: null,
      questions: 2,
      tasks: 1,
      answers: 3,
      total: 6,
    });
  });

  it("counts a message held by a restart once, in its own words, with waiting cards off too", () => {
    const held = (heldByRestart: ThreadRequestSource["heldByRestart"]) => ({ heldByRestart });
    expect(threadRequest(held("not-sent"))?.text).toBe("Not sent: Weavewing restarted");
    expect(threadRequest(held("maybe-received"))?.text).toBe("Maybe not received");
    expect(threadWaitingAttention(held("not-sent"), false)).toMatchObject({
      request: "held",
      total: 1,
    });
    // An approval is more pressing, and one visit settles both.
    expect(
      threadWaitingAttention({ ...held("not-sent"), hasPendingApprovals: true }, false),
    ).toMatchObject({ request: "approval", total: 1 });
    expect(threadRequest(held(undefined))).toBeNull();
  });

  it("counts nothing where waiting cards are off, even with proposals waiting", () => {
    expect(threadWaitingAttention(shell, false).total).toBe(0);
  });
});

describe("waitingAttentionParts", () => {
  it("lists each kind needing the user in the composer's order", () => {
    expect(waitingAttentionParts(threadWaitingAttention(shell, true))).toEqual([
      { kind: "questions", count: 2 },
      { kind: "answers", count: 3 },
      { kind: "tasks", count: 1 },
    ]);
  });

  it("leaves out empty kinds, so only owed or discussing items list nothing", () => {
    expect(
      waitingAttentionParts(
        threadWaitingAttention({ waitingCounts: counts({ owed: 2, discussing: 1 }) }, true),
      ),
    ).toEqual([]);
  });
});

describe("a thread stopped on a request", () => {
  const lineage = (fields: object) =>
    ({
      parentThreadId: null,
      relationshipToParent: null,
      ...fields,
    }) as unknown as EnvironmentThreadShell["lineage"];
  const asks = (kind: string, fields: object = {}) =>
    ({ pendingRuntimeRequest: { kind, ...fields } }) as unknown as NonNullable<
      ThreadRequestSource["source"]
    >;

  it("counts once beside its open cards, however much it asks", () => {
    const approving = {
      ...shell,
      hasPendingApprovals: true,
      pendingSubagentRequest: "approval" as const,
      source: asks("command"),
    };
    const attention = threadWaitingAttention(approving, true);
    expect(attention).toMatchObject({ request: "approval", total: 7 });
    expect(waitingCards(attention)).toBe(6);
    const asking = {
      hasPendingUserInput: true,
      source: asks("user_input", { action: "Which color?", moreQuestions: 2 }),
    };
    expect(threadWaitingAttention(asking, true)).toMatchObject({ request: "input", total: 1 });
    expect(threadRequest(asking)).toEqual({ kind: "input", text: "Which color?", more: 2 });
  });

  it("counts where waiting cards are off, since it is no card", () => {
    expect(threadWaitingAttention({ ...shell, hasPendingUserInput: true }, false)).toMatchObject({
      request: "input",
      questions: 0,
      total: 1,
    });
  });

  it("counts a helper's or side chat's request on its parent only", () => {
    const child = (fields: object) => ({ hasPendingApprovals: true, lineage: lineage(fields) });
    const helper = child({ parentThreadId: "parent", relationshipToParent: "subagent" });
    const sideChat = child({
      parentThreadId: "parent",
      relationshipToParent: "fork",
      sideChat: true,
    });
    expect(threadWaitingAttention(helper, true).total).toBe(0);
    expect(threadWaitingAttention(sideChat, true).total).toBe(0);
    const parent = { pendingSubagentRequest: "approval" as const, lineage: lineage({}) };
    expect(threadWaitingAttention(parent, true)).toMatchObject({ request: "approval", total: 1 });
    expect(threadRequest(parent)?.text).toBe("Subagent needs approval");
  });

  it("leaves a task delegated from another computer to the parent that shows it", () => {
    const task = {
      environmentId: "here",
      id: "task",
      snoozedUntil: null,
      hasPendingApprovals: true,
      lineage: lineage({}),
    } as unknown as EnvironmentThreadShell;
    const total = (underParent: ReadonlySet<string>) =>
      threadWaitingAttention(waitingListShell(task, underParent), true).total;
    expect(total(new Set())).toBe(1);
    expect(total(new Set(["here:task"]))).toBe(0);
  });

  it("never repeats a secret card's words", () => {
    const source = asks("user_input", { action: "Paste the key", userOnly: true });
    expect(threadRequest({ hasPendingUserInput: true, source })?.text).toBe(
      "Waiting for your answer",
    );
  });

  it("comes before threads that only hold cards, however recently those changed", () => {
    const order = [
      { id: "card", stopped: false, updatedAtMs: 9 },
      { id: "older", stopped: true, updatedAtMs: 1 },
      { id: "newer", stopped: true, updatedAtMs: 2 },
    ].sort(byWaitingUrgency);
    expect(order.map(({ id }) => id)).toEqual(["newer", "older", "card"]);
  });
});
