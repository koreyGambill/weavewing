import { MessageId, type TrackedAsk } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { closedAnswers, waitingAnswerRows, withReturnedAsks } from "./trackedAnswers.logic";

const ask = (overrides: Partial<TrackedAsk> & Pick<TrackedAsk, "id" | "state">): TrackedAsk => ({
  question: `Question ${overrides.id}?`,
  askedInMessageId: MessageId.make(`message-${overrides.id}`),
  createdAt: "2026-11-27T12:00:00.000Z",
  closedAt: null,
  answers: [],
  followUps: [],
  ...overrides,
});

describe("waitingAnswerRows", () => {
  it("lists the thread's rows without answers until its asks arrive", () => {
    expect(
      waitingAnswerRows(
        [{ ref: "A1", title: "Where is the cache?", state: "answered" }],
        undefined,
      ),
    ).toEqual([{ ref: "A1", title: "Where is the cache?", state: "answered", ask: null }]);
    expect(waitingAnswerRows(undefined, undefined)).toEqual([]);
  });

  it("lists every waiting ask, answers to read first and newest first, past the thread's capped rows", () => {
    const asks = [
      ask({ id: "A1", state: "owed", createdAt: "2026-11-27T10:00:00.000Z" }),
      ask({ id: "A2", state: "answered", createdAt: "2026-11-27T09:00:00.000Z" }),
      ask({ id: "A3", state: "closed" }),
      ask({ id: "A4", state: "withdrawn" }),
      ask({ id: "A5", state: "queued", createdAt: "2026-11-27T11:00:00.000Z" }),
    ];
    const rows = waitingAnswerRows([], asks);
    expect(rows.map((row) => [row.ref, row.state])).toEqual([
      ["A2", "answered"],
      ["A5", "queued"],
      ["A1", "owed"],
    ]);
    expect(rows[0]?.ask).toBe(asks[1]);
  });
});

it("lists only closed asks under History, most recently closed first", () => {
  const asks = [
    ask({ id: "A1", state: "closed", closedAt: "2026-11-27T10:00:00.000Z" }),
    ask({ id: "A2", state: "answered" }),
    ask({ id: "A3", state: "closed", closedAt: "2026-11-27T11:00:00.000Z" }),
  ];
  expect(closedAnswers(asks).map((entry) => entry.id)).toEqual(["A3", "A1"]);
  expect(closedAnswers(undefined)).toEqual([]);
});

describe("withReturnedAsks", () => {
  const answered = ask({ id: "A1", state: "answered" });
  const closed = { ...answered, state: "closed" as const, userChangedAt: "2026-11-27T13:00:00Z" };

  it("shows a closed ask before the thread's copy catches up", () => {
    expect(withReturnedAsks([answered], new Map([["A1", closed]]))).toEqual([closed]);
  });

  it("keeps the queried copy once it is as new as the returned one", () => {
    const reopened = { ...answered, userChangedAt: "2026-11-27T14:00:00Z" };
    const queried = { ...closed };
    expect(withReturnedAsks([reopened], new Map([["A1", closed]]))).toEqual([reopened]);
    expect(withReturnedAsks([queried], new Map([["A1", closed]]))?.[0]).toBe(queried);
  });
});
