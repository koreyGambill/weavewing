import type { WaitingCounts } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { threadWaitingAttention, waitingAttentionParts } from "./waitingAttention.ts";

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
      questions: 2,
      tasks: 1,
      answers: 3,
      total: 6,
    });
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
