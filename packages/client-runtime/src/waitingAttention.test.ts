import type { WaitingCounts } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { threadWaitingAttention, waitingAttentionParts } from "./waitingAttention.ts";

const counts = (fields: Partial<WaitingCounts>): WaitingCounts => ({
  question: 0,
  task: 0,
  ...fields,
});
describe("threadWaitingAttention", () => {
  it("counts each item waiting on the user once and leaves out what waits on others", () => {
    expect(
      threadWaitingAttention(
        {
          waitingCounts: counts({
            question: 2,
            task: 1,
            answer: 1,
            owed: 4,
            discussing: 3,
            liveQuestions: 6,
            live: 9,
          }),
          pendingDecisionCount: 2,
          recordDraftCount: 1,
        },
        true,
      ),
    ).toEqual({ questions: 2, tasks: 1, answers: 1, decisions: 2, proposals: 1, total: 7 });
  });

  it("keeps decisions and record proposals where waiting cards are off", () => {
    expect(
      threadWaitingAttention(
        { waitingCounts: counts({ question: 3 }), pendingDecisionCount: 1, recordDraftCount: 2 },
        false,
      ).total,
    ).toBe(3);
  });
});

describe("waitingAttentionParts", () => {
  it("lists each kind needing the user in the composer's order, proposals counted as decisions", () => {
    expect(
      waitingAttentionParts(
        threadWaitingAttention(
          {
            waitingCounts: counts({ question: 2, task: 1, answer: 3, owed: 4, discussing: 5 }),
            pendingDecisionCount: 1,
            recordDraftCount: 2,
          },
          true,
        ),
      ),
    ).toEqual([
      { kind: "questions", count: 2 },
      { kind: "answers", count: 3 },
      { kind: "tasks", count: 1 },
      { kind: "decisions", count: 3 },
    ]);
  });

  it("leaves out empty kinds, so only owed or discussing items list nothing", () => {
    expect(
      waitingAttentionParts(
        threadWaitingAttention({ waitingCounts: counts({ owed: 2, discussing: 1 }) }, true),
      ),
    ).toEqual([]);
    expect(
      waitingAttentionParts(
        threadWaitingAttention(
          { waitingCounts: counts({ question: 1 }), recordDraftCount: 1 },
          false,
        ),
      ),
    ).toEqual([{ kind: "decisions", count: 1 }]);
  });
});
