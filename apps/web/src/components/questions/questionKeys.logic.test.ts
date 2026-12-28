import type { ThreadQuestion } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { placeInOrder, questionPanelKeyAction } from "./questionKeys.logic";

const question = (
  id: string,
  state: ThreadQuestion["state"],
  extra: Partial<ThreadQuestion> = {},
): ThreadQuestion => ({
  id,
  prompt: `Prompt ${id}`,
  options: [
    { id: "a", label: "Alpha", description: "" },
    { id: "b", label: "Beta", description: "" },
  ],
  recommendedOptionIds: ["a"],
  multiSelect: false,
  state,
  createdAt: "2026-09-04T12:00:00.000Z",
  closedAt: state === "open" || state === "deferred" ? null : "2026-09-04T12:10:00.000Z",
  answer: null,
  answeredBy: null,
  replacedBy: null,
  ...extra,
});

describe("question keys", () => {
  const order = [
    question("Q3", "open"),
    question("Q4", "open", {
      multiSelect: true,
      answer: { chosenOptionIds: ["a"], notes: "", submittedAt: null },
    }),
    question("Q5", "open", {
      answer: { chosenOptionIds: ["a"], notes: "", submittedAt: null },
    }),
    question("Q6", "open", {
      answer: { chosenOptionIds: ["a"], notes: "", submittedAt: null },
      sentInMessageId: "message-1" as ThreadQuestion["sentInMessageId"],
    }),
    question("Q2", "deferred"),
    question("Q1", "answered"),
  ];

  it.each([
    ["j", "Q3", { type: "select", id: "Q4" }],
    ["k", "Q4", { type: "select", id: "Q3" }],
    ["k", "Q3", null],
    ["J", "Q1", null],
    ["j", null, { type: "select", id: "Q3" }],
    ["2", "Q3", { type: "choose", id: "Q3", chosenOptionIds: ["b"] }],
    // A multi-select toggles; the recommendation is never chosen for the user.
    ["2", "Q4", { type: "choose", id: "Q4", chosenOptionIds: ["a", "b"] }],
    ["1", "Q4", { type: "choose", id: "Q4", chosenOptionIds: [] }],
    ["3", "Q3", null],
    ["1", "Q2", { type: "choose", id: "Q2", chosenOptionIds: ["a"] }],
    ["1", "Q1", null],
    ["n", "Q3", { type: "defer", id: "Q3" }],
    ["n", "Q2", null],
    // Choosing the chosen option again clears it, single-select included.
    ["1", "Q5", { type: "choose", id: "Q5", chosenOptionIds: [] }],
    ["2", "Q5", { type: "choose", id: "Q5", chosenOptionIds: ["b"] }],
    // A sent answer is read-only until its message is edited or cancelled.
    ["1", "Q6", null],
    ["n", "Q6", null],
    ["Escape", "Q3", { type: "close" }],
    ["x", "Q3", null],
  ] as const)("maps %s on %s", (key, selectedId, action) => {
    expect(questionPanelKeyAction({ key, order, selectedId })).toEqual(action);
  });

  it("chooses on a question the agent withdrew, not on one the user dismissed", () => {
    const closed = [
      question("Q7", "withdrawn"),
      question("Q8", "withdrawn", { userChangedAt: "2026-11-24T12:01:00.000Z" }),
    ];
    expect(questionPanelKeyAction({ key: "1", order: closed, selectedId: "Q7" })).toEqual({
      type: "choose",
      id: "Q7",
      chosenOptionIds: ["a"],
    });
    expect(questionPanelKeyAction({ key: "1", order: closed, selectedId: "Q8" })).toBeNull();
    // It no longer waits, so there is nothing to defer.
    expect(questionPanelKeyAction({ key: "n", order: closed, selectedId: "Q7" })).toBeNull();
  });
});

describe("the place in the list", () => {
  const place = { key: "Q2", order: ["Q1", "Q2", "Q3", "Q4"] };

  it.each([
    ["starts at the first row", ["Q1", "Q2"], null, "Q1", "Q1"],
    ["goes on from a row that is still listed", ["Q1", "Q2", "Q3"], place, "Q3", "Q1"],
    ["goes on beside a row that left", ["Q1", "Q3", "Q4"], place, "Q3", "Q1"],
    ["skips followers that left too", ["Q1", "Q4"], place, "Q4", "Q1"],
    ["ends where nothing follows", ["Q1"], place, null, "Q1"],
    ["starts over in another list", ["T1", "T2"], place, "T1", "T1"],
    ["finds nothing in an empty list", [], place, null, null],
  ] as const)("%s", (_, order, from, down, up) => {
    expect(placeInOrder(order, from, 1)).toBe(down);
    expect(placeInOrder(order, from, -1)).toBe(up);
  });
});
