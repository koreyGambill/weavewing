import { EnvironmentId, ThreadId, type WaitingCounts } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  threadWaitingAttention,
  waitingAttentionParts,
  waitingAttentionTotals,
  type WaitingAttentionSource,
} from "./waitingAttention.ts";

const local = EnvironmentId.make("env-local");
const remote = EnvironmentId.make("env-remote");
const counts = (fields: Partial<WaitingCounts>): WaitingCounts => ({
  question: 0,
  task: 0,
  ...fields,
});
const shell = (
  id: string,
  fields: Partial<WaitingAttentionSource> = {},
): WaitingAttentionSource => ({
  environmentId: local,
  id: ThreadId.make(id),
  archivedAt: null,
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

describe("waitingAttentionTotals", () => {
  const current = { environmentId: local, threadId: ThreadId.make("current") };

  it("counts this thread inside every thread's total", () => {
    const totals = waitingAttentionTotals(
      [
        shell("current", { waitingCounts: counts({ question: 1 }), pendingDecisionCount: 1 }),
        shell("other", { waitingCounts: counts({ task: 2 }), recordDraftCount: 1 }),
        shell("remote", {
          environmentId: remote,
          waitingCounts: counts({ question: 4 }),
          pendingDecisionCount: 2,
        }),
        shell("archived", { archivedAt: "2026-12-01T00:00:00.000Z", pendingDecisionCount: 5 }),
        shell("quiet"),
      ],
      { waitingCardsEnvironmentIds: [local], current },
    );
    expect(totals).toEqual({ thisThread: 2, allThreads: 7, threads: 3 });
  });

  it("reads zero here while other threads still wait", () => {
    expect(
      waitingAttentionTotals(
        [shell("current"), shell("other", { waitingCounts: counts({ question: 7 }) })],
        { waitingCardsEnvironmentIds: [local], current },
      ),
    ).toEqual({ thisThread: 0, allThreads: 7, threads: 1 });
  });

  it("keeps an archived current thread in every thread's total", () => {
    expect(
      waitingAttentionTotals(
        [shell("current", { archivedAt: "2026-12-01T00:00:00.000Z", recordDraftCount: 2 })],
        { waitingCardsEnvironmentIds: [local], current },
      ),
    ).toEqual({ thisThread: 2, allThreads: 2, threads: 1 });
  });
});
