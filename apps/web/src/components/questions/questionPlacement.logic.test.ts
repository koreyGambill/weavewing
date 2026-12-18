import type { ThreadQuestion, WaitingItemSummary } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { TimelineEntry } from "../../session-logic";
import { waitingQuestionIds, withUnplacedQuestionCards } from "./questionPlacement.logic";

const CREATED_AT = "2026-11-25T10:00:00.000Z";
const LATER_AT = "2026-11-25T10:05:00.000Z";
const THREAD_KEY = "env-1:t1";

const questions = (id: string, questionIds: ReadonlyArray<string>) =>
  ({
    id,
    kind: "thread-questions",
    createdAt: LATER_AT,
    runId: null,
    questionIds,
  }) as TimelineEntry;

const message = (id: string, itemId: string, createdAt = CREATED_AT) =>
  ({
    id,
    kind: "message",
    createdAt,
    message: { id, role: "assistant", text: "hi", createdAt, streaming: false },
    projectedItem: { item: { id: itemId } },
  }) as unknown as TimelineEntry;

const handoffNotice = (threadId: string, createdAt = CREATED_AT) =>
  ({
    id: `thread-handoff:notice:${threadId}`,
    kind: "event",
    createdAt,
    projectedItem: { item: { id: `thread-handoff:notice:${threadId}` } },
  }) as unknown as TimelineEntry;

const waitingItem = (
  kind: WaitingItemSummary["kind"],
  key: string,
  state: WaitingItemSummary["state"],
): WaitingItemSummary => ({
  kind,
  ref: key,
  key,
  title: key,
  state,
});

describe("waitingQuestionIds", () => {
  it("keeps open, deferred, and discussing questions and excludes dismissed/closed/non-questions", () => {
    expect(
      waitingQuestionIds([
        waitingItem("question", "Q1", "open"),
        waitingItem("question", "Q2", "deferred"),
        waitingItem("question", "Q3", "discussing"),
        waitingItem("question", "Q4", "dismissed"),
        waitingItem("question", "Q5", "settled"),
        waitingItem("question", "Q6", "replaced"),
        waitingItem("task", "T1", "open"),
      ]),
    ).toEqual(["Q1", "Q2", "Q3"]);
    expect(waitingQuestionIds(undefined)).toEqual([]);
  });

  it("gives a design group one id, its first choice waiting on the user, so it gets one card", () => {
    expect(
      waitingQuestionIds([
        { ...waitingItem("question", "Q1", "discussing"), group: "G1" },
        { ...waitingItem("question", "Q2", "open"), group: "G1" },
        waitingItem("question", "Q3", "open"),
        { ...waitingItem("question", "Q4", "open"), group: "G1" },
      ]),
    ).toEqual(["Q2", "Q3"]);
  });
});

describe("withUnplacedQuestionCards", () => {
  it("anchors a reopened handoff at the original question and leaves ordinary replacements alone", () => {
    const original: ThreadQuestion = {
      id: "Q1",
      prompt: "Make a choice",
      options: [],
      recommendedOptionIds: [],
      multiSelect: false,
      state: "replaced",
      createdAt: CREATED_AT,
      closedAt: LATER_AT,
      answer: { chosenOptionIds: [], notes: "First answer", submittedAt: LATER_AT },
      answeredBy: "user",
      replacedBy: "Q2",
    };
    const workspace = [
      original,
      { ...original, id: "Q2", replacedBy: "Q3" },
      { ...original, id: "Q3", state: "open", replacedBy: null, answer: null },
      { ...original, id: "Q4", replacedBy: "Q5" },
      { ...original, id: "Q5", prompt: "A different choice", state: "open", replacedBy: null },
    ] satisfies ThreadQuestion[];
    const notice = handoffNotice("t1");
    expect(
      withUnplacedQuestionCards([notice], ["Q3", "Q5"], false, THREAD_KEY, workspace),
    ).toMatchObject([notice, { questionIds: ["Q1"] }, { questionIds: ["Q5"] }]);
    const anchored = [notice, questions("asked", ["Q1"])];
    expect(withUnplacedQuestionCards(anchored, ["Q3"], false, THREAD_KEY, workspace)).toBe(
      anchored,
    );
  });

  it("places carried-over questions right after the handoff boundary", () => {
    const imported = message("t1:000000", "thread-handoff:turn-item:t1:000000", CREATED_AT);
    const notice = handoffNotice("t1", CREATED_AT);
    const localReply = message("local-1", "item-local-1", LATER_AT);
    const entries = [imported, notice, localReply];

    expect(withUnplacedQuestionCards(entries, ["Q7"], true, THREAD_KEY)).toEqual([
      imported,
      notice,
      {
        id: `questions:handoff:${THREAD_KEY}:Q7`,
        kind: "thread-questions",
        createdAt: CREATED_AT,
        runId: null,
        questionIds: ["Q7"],
      },
      localReply,
    ]);
  });

  it("emits one timeline row per carried-over question with thread-scoped ids", () => {
    const imported = message("t1:000000", "thread-handoff:turn-item:t1:000000", CREATED_AT);
    const entries = [imported];

    expect(withUnplacedQuestionCards(entries, ["Q7", "Q8"], false, THREAD_KEY)).toEqual([
      imported,
      {
        id: `questions:handoff:${THREAD_KEY}:Q7`,
        kind: "thread-questions",
        createdAt: CREATED_AT,
        runId: null,
        questionIds: ["Q7"],
      },
      {
        id: `questions:handoff:${THREAD_KEY}:Q8`,
        kind: "thread-questions",
        createdAt: CREATED_AT,
        runId: null,
        questionIds: ["Q8"],
      },
    ]);

    const otherThreadEntries = withUnplacedQuestionCards(entries, ["Q7"], false, "env-2:t2");
    expect(otherThreadEntries[1]?.id).toBe("questions:handoff:env-2:t2:Q7");
    expect(otherThreadEntries[1]?.id).not.toBe(`questions:handoff:${THREAD_KEY}:Q7`);
  });

  it("does not duplicate questions already placed by a local question_ask tool item", () => {
    const imported = message("t1:000000", "thread-handoff:turn-item:t1:000000", CREATED_AT);
    const localAsk = questions("tool-ask-8", ["Q8"]);
    const entries = [imported, localAsk];

    expect(withUnplacedQuestionCards(entries, ["Q7", "Q8"], true, THREAD_KEY)).toEqual([
      imported,
      {
        id: `questions:handoff:${THREAD_KEY}:Q7`,
        kind: "thread-questions",
        createdAt: CREATED_AT,
        runId: null,
        questionIds: ["Q7"],
      },
      localAsk,
    ]);
  });

  it("places one unplaced row per waiting question at the start when history is complete without a handoff", () => {
    const local = message("local-1", "item-local-1", CREATED_AT);
    const entries = [local];

    expect(withUnplacedQuestionCards(entries, ["Q7", "Q8"], true, THREAD_KEY)).toEqual([
      {
        id: `questions:unplaced:${THREAD_KEY}:Q7`,
        kind: "thread-questions",
        createdAt: CREATED_AT,
        runId: null,
        questionIds: ["Q7"],
      },
      {
        id: `questions:unplaced:${THREAD_KEY}:Q8`,
        kind: "thread-questions",
        createdAt: CREATED_AT,
        runId: null,
        questionIds: ["Q8"],
      },
      local,
    ]);
  });

  it("waits for earlier history to load when no handoff boundary is present", () => {
    const local = message("local-1", "item-local-1", CREATED_AT);
    const entries = [local];

    expect(withUnplacedQuestionCards(entries, ["Q7"], false, THREAD_KEY)).toBe(entries);
  });

  it("returns entries unchanged when nothing is unplaced", () => {
    const entries = [questions("tool-ask-1", ["Q1"])];
    expect(withUnplacedQuestionCards(entries, ["Q1"], true, THREAD_KEY)).toBe(entries);
    expect(withUnplacedQuestionCards(entries, [], true, THREAD_KEY)).toBe(entries);
  });
});
