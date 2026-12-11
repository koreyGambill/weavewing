import { threadQuestionSnoozeTurnsLeft, type ThreadQuestion } from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  closedQuestionOutcome,
  closedQuestionShownAnswer,
  replacedQuestionNote,
  threadQuestionSnoozeLabel,
  withCarriedNote,
} from "./threadQuestionCard.ts";

const question = (state: ThreadQuestion["state"], extra: Partial<ThreadQuestion> = {}) => ({
  id: "Q1",
  state,
  options: [
    { id: "a", label: "Exclude skills", description: "" },
    { id: "b", label: "Keep them", description: "" },
  ],
  answer: null,
  replacedBy: null,
  ...extra,
});
const answer = (chosenOptionIds: string[], notes = "") => ({
  chosenOptionIds,
  notes,
  submittedAt: "2026-11-24T12:00:00.000Z",
});

describe("closedQuestionOutcome", () => {
  it.each([
    ["an open question keeps its card", question("open"), null],
    ["a deferred question keeps its card", question("deferred", { answer: answer(["a"]) }), null],
    ["a choice", question("answered", { answer: answer(["a"]) }), "Exclude skills"],
    [
      "a choice and its note",
      question("answered", { answer: answer(["a", "b"], " check X ") }),
      "Exclude skills, Keep them · “check X”",
    ],
    ["a note alone", question("answered", { answer: answer([], "later") }), "“later”"],
    [
      "a note without its image markers",
      question("answered", { answer: answer(["a"], "check X [Q1 image 1]") }),
      "Exclude skills · “check X”",
    ],
    [
      "a note on one line with its whitespace collapsed",
      question("answered", { answer: answer(["a"], "check X\n\nthen   Y\tlater") }),
      "Exclude skills · “check X then Y later”",
    ],
    ["an answer with nothing recorded", question("answered"), "Answered"],
    // The badge says Dismissed, so the line does not repeat it.
    [
      "a dismissal",
      question("withdrawn", { answer: answer(["a"]), userChangedAt: "2026-09-04T12:06:00.000Z" }),
      "",
    ],
    ["a question the agent withdrew keeps its card", question("withdrawn"), null],
    // Its link to the replacement, in the badge's place, says Replaced by Q7.
    ["a replacement", question("replaced", { replacedBy: "Q7" }), ""],
    ["a replacement whose successor is unknown", question("replaced"), ""],
  ] as const)("shows %s", (_name, entry, outcome) => {
    expect(closedQuestionOutcome(entry)).toBe(outcome);
  });
});

describe("closedQuestionShownAnswer", () => {
  it.each([
    [
      "an answer's choice and trimmed note",
      question("answered", { answer: answer(["b"], " check X ") }),
      null,
      { chosenOptionIds: ["b"], notes: "check X", unsentNote: "" },
    ],
    [
      "an answer's note without its image markers",
      question("answered", { answer: answer(["b"], "check X [Q1 image 1]") }),
      null,
      { chosenOptionIds: ["b"], notes: "check X", unsentNote: "" },
    ],
    [
      "an answer with nothing recorded",
      question("answered"),
      null,
      { chosenOptionIds: [], notes: "", unsentNote: "" },
    ],
    // A draft left on a dismissed or replaced question was never sent: its note shows as unsent,
    // and its choice not at all, so neither reads as the answer.
    [
      "a dismissal's draft note as unsent",
      question("withdrawn", { answer: answer(["a"], " maybe ") }),
      null,
      { chosenOptionIds: [], notes: "", unsentNote: "maybe" },
    ],
    [
      "a replacement's draft note as unsent",
      question("replaced", { replacedBy: "Q7", answer: answer([], "why do we need it?") }),
      null,
      { chosenOptionIds: [], notes: "", unsentNote: "why do we need it?" },
    ],
    [
      "no draft choice on a replacement",
      question("replaced", { replacedBy: "Q7", answer: answer(["a"]) }),
      null,
      { chosenOptionIds: [], notes: "", unsentNote: "" },
    ],
    // Typed here while the question closed elsewhere, so the save was refused.
    [
      "a refused note on a replacement, over its saved draft",
      question("replaced", { replacedBy: "Q7", answer: answer([], "older") }),
      " typed after it closed ",
      { chosenOptionIds: [], notes: "", unsentNote: "typed after it closed" },
    ],
    [
      "a refused note apart from the answer",
      question("answered", { answer: answer(["b"], "check X") }),
      "also check Y",
      { chosenOptionIds: ["b"], notes: "check X", unsentNote: "also check Y" },
    ],
  ] as const)("shows %s", (_name, entry, localNote, shown) => {
    expect(closedQuestionShownAnswer(entry, localNote)).toEqual(shown);
  });
});

describe("replacedQuestionNote", () => {
  const old = (notes: string) => ({ id: "Q19", answer: answer([], notes) });

  it("offers the replaced question's note without its image markers", () => {
    expect(replacedQuestionNote(question("open"), "", old("why the proxy? [Q19 image 1]"))).toBe(
      "why the proxy?",
    );
    expect(replacedQuestionNote(question("deferred"), "", old("later"))).toBe("later");
  });

  it("offers nothing once the note is carried, without a note, or when the card is closed", () => {
    expect(
      replacedQuestionNote(question("open"), "mine\n\nwhy the proxy?", old("why the proxy?")),
    ).toBeNull();
    expect(replacedQuestionNote(question("open"), "", old("  "))).toBeNull();
    expect(replacedQuestionNote(question("open"), "", { id: "Q19", answer: null })).toBeNull();
    expect(replacedQuestionNote(question("open"), "", null)).toBeNull();
    expect(replacedQuestionNote(question("answered"), "", old("why"))).toBeNull();
    // Together they would pass the card's note limit, which the note box enforces.
    expect(replacedQuestionNote(question("open"), "x".repeat(15_999), old("why"))).toBeNull();
  });

  it("puts the carried note after the card's own, or alone", () => {
    expect(withCarriedNote("", "why")).toBe("why");
    expect(withCarriedNote("mine \n", "why")).toBe("mine\n\nwhy");
  });
});

describe("threadQuestionSnoozeLabel", () => {
  it("names the date of a timed wake that is not within the next six days", () => {
    using _now = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-11T12:00:00.000Z"));
    const month = new Intl.DateTimeFormat(undefined, { month: "short" }).format(
      Date.parse("2026-12-15T12:00:00.000Z"),
    );
    const label = (at: string) => threadQuestionSnoozeLabel({ until: "time", at });
    expect(label("2026-12-15T12:00:00.000Z")).not.toContain(month);
    expect(label("2026-12-17T11:00:00.000Z")).not.toContain(month);
    expect(label("2026-12-22T12:00:00.000Z")).toContain(month);
    expect(label("2026-12-10T12:00:00.000Z")).toContain(month);
  });

  it("counts down a turns snooze by the turns completed since it was set", () => {
    const snooze = {
      wake: { until: "turns" as const, turns: 5 },
      since: "2026-12-01T12:00:00.000Z",
    };
    const run = (status: string, completedAt: string | null) => ({
      status,
      completedAt: completedAt === null ? null : DateTime.makeUnsafe(completedAt),
    });
    const runs = [
      run("completed", "2026-12-01T11:00:00.000Z"),
      run("completed", "2026-12-01T12:05:00.000Z"),
      run("failed", "2026-12-01T12:06:00.000Z"),
      run("completed", "2026-12-01T12:10:00.000Z"),
      run("running", null),
    ];
    const label = (turnsLeft: number | null) => threadQuestionSnoozeLabel(snooze.wake, turnsLeft);
    expect(label(threadQuestionSnoozeTurnsLeft(snooze, runs))).toBe("Snoozed for 5 turns · 3 left");
    expect(label(null)).toBe("Snoozed for 5 turns");
    expect(
      threadQuestionSnoozeTurnsLeft({ ...snooze, wake: { until: "turns", turns: 1 } }, runs),
    ).toBe(0);
    expect(threadQuestionSnoozeTurnsLeft({ ...snooze, wake: { until: "needed" } }, runs)).toBe(
      null,
    );
  });
});
