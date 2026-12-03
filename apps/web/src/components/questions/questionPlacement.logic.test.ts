import { describe, expect, it } from "vite-plus/test";

import type { TimelineEntry } from "../../session-logic";
import { withUnplacedQuestionCards } from "./questionPlacement.logic";

const CREATED_AT = "2026-11-25T10:00:00.000Z";
const LATER_AT = "2026-11-25T10:05:00.000Z";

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

describe("withUnplacedQuestionCards", () => {
  it("places carried-over questions right after the handoff boundary", () => {
    const imported = message("t1:000000", "thread-handoff:turn-item:t1:000000", CREATED_AT);
    const notice = handoffNotice("t1", CREATED_AT);
    const localReply = message("local-1", "item-local-1", LATER_AT);
    const entries = [imported, notice, localReply];

    expect(withUnplacedQuestionCards(entries, ["Q7"], true)).toEqual([
      imported,
      notice,
      {
        id: "questions:handoff",
        kind: "thread-questions",
        createdAt: CREATED_AT,
        runId: null,
        questionIds: ["Q7"],
      },
      localReply,
    ]);
  });

  it("places carried-over questions at the end when there are no local turns after handoff", () => {
    const imported = message("t1:000000", "thread-handoff:turn-item:t1:000000", CREATED_AT);
    const entries = [imported];

    expect(withUnplacedQuestionCards(entries, ["Q7", "Q8"], false)).toEqual([
      imported,
      {
        id: "questions:handoff",
        kind: "thread-questions",
        createdAt: CREATED_AT,
        runId: null,
        questionIds: ["Q7", "Q8"],
      },
    ]);
  });

  it("does not duplicate questions already placed by a local question_ask tool item", () => {
    const imported = message("t1:000000", "thread-handoff:turn-item:t1:000000", CREATED_AT);
    const localAsk = questions("tool-ask-8", ["Q8"]);
    const entries = [imported, localAsk];

    expect(withUnplacedQuestionCards(entries, ["Q7", "Q8"], true)).toEqual([
      imported,
      {
        id: "questions:handoff",
        kind: "thread-questions",
        createdAt: CREATED_AT,
        runId: null,
        questionIds: ["Q7"],
      },
      localAsk,
    ]);
  });

  it("places unplaced waiting questions at the start when history is complete without a handoff", () => {
    const local = message("local-1", "item-local-1", CREATED_AT);
    const entries = [local];

    expect(withUnplacedQuestionCards(entries, ["Q7"], true)).toEqual([
      {
        id: "questions:start",
        kind: "thread-questions",
        createdAt: CREATED_AT,
        runId: null,
        questionIds: ["Q7"],
      },
      local,
    ]);
  });

  it("waits for earlier history to load when no handoff boundary is present", () => {
    const local = message("local-1", "item-local-1", CREATED_AT);
    const entries = [local];

    expect(withUnplacedQuestionCards(entries, ["Q7"], false)).toBe(entries);
  });

  it("returns entries unchanged when nothing is unplaced", () => {
    const entries = [questions("tool-ask-1", ["Q1"])];
    expect(withUnplacedQuestionCards(entries, ["Q1"], true)).toBe(entries);
    expect(withUnplacedQuestionCards(entries, [], true)).toBe(entries);
  });
});
