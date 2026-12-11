import type { ThreadQuestion, ThreadWorkspace } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  draftedAnswersForComposer,
  misfiledQuestionResponses,
  questionAnswerForComposer,
  questionResponseKind,
} from "./threadQuestionComposer.ts";

const question = (answer: ThreadQuestion["answer"], extra: Partial<ThreadQuestion> = {}) =>
  ({
    id: "Q1",
    prompt: "Which database?",
    options: [
      { id: "pg", label: "Postgres", description: "" },
      { id: "lite", label: "SQLite", description: "" },
    ],
    recommendedOptionIds: [],
    multiSelect: false,
    state: "open",
    createdAt: "2026-09-04T12:00:00.000Z",
    closedAt: null,
    answer,
    answeredBy: null,
    replacedBy: null,
    ...extra,
  }) satisfies ThreadQuestion;
const draft = (chosenOptionIds: string[], draftRevision: number) => ({
  chosenOptionIds,
  notes: "",
  submittedAt: null,
  draftRevision,
});
const workspace = (questions: ThreadQuestion[], revision = 1) =>
  ({ questions, revision }) as unknown as ThreadWorkspace;

describe("questionAnswerForComposer", () => {
  it("takes the draft the newest save returned over the one the card rendered", () => {
    const shown = question(draft(["pg"], 2));
    const result = questionAnswerForComposer("t1", shown, {
      saved: workspace([question(draft(["lite"], 5))]),
    });
    expect(result).toMatchObject({ choice: "SQLite", answerRevision: 5 });
  });

  it("uses the rendered draft when nothing was written since", () => {
    expect(
      questionAnswerForComposer("t1", question(draft(["pg"], 2)), { saved: null }),
    ).toMatchObject({ choice: "Postgres", answerRevision: 2 });
  });

  it("adds nothing when the save failed or the draft is empty", () => {
    expect(questionAnswerForComposer("t1", question(draft(["pg"], 2)), null)).toBeNull();
    expect(
      questionAnswerForComposer("t1", question(draft(["pg"], 2)), {
        saved: workspace([question(draft([], 6))]),
      }),
    ).toBeNull();
    expect(questionAnswerForComposer("t1", question(null), { saved: null })).toBeNull();
  });
});

describe("draftedAnswersForComposer", () => {
  const open = (
    id: string,
    answer: ThreadQuestion["answer"],
    extra: Partial<ThreadQuestion> = {},
  ) => question(answer, { id, prompt: `Prompt ${id}`, ...extra });

  it("queues every unsent draft from the newer of the shown and saved workspaces", () => {
    const shown = workspace([open("Q1", draft(["pg"], 2)), open("Q2", null)], 4);
    const saved = workspace(
      [
        open("Q1", draft(["lite"], 5)),
        open("Q2", { ...draft([], 5), notes: "typed" }),
        open("Q3", draft(["pg"], 3), {
          sentInMessageId: "m1" as ThreadQuestion["sentInMessageId"],
        }),
        // The agent withdrew Q4, which stays answerable; the user dismissed Q5.
        open("Q4", draft(["pg"], 3), { state: "withdrawn" }),
        open("Q5", draft(["pg"], 3), {
          state: "withdrawn",
          userChangedAt: "2026-09-04T12:05:00.000Z",
        }),
      ],
      5,
    );
    expect(
      draftedAnswersForComposer("t1", shown, { saved })?.map((record) => [
        record.questionId,
        record.choice || record.note,
      ]),
    ).toEqual([
      ["Q1", "SQLite"],
      ["Q2", "typed"],
      ["Q4", "Postgres"],
    ]);
    // An older save result loses to the workspace the panel already shows.
    expect(
      draftedAnswersForComposer("t1", shown, { saved: workspace([], 3) })?.map(
        (record) => record.questionId,
      ),
    ).toEqual(["Q1"]);
  });

  it("queues only a design group's choices, each reading as its prompt, pick and note", () => {
    const shown = workspace([
      open("Q1", draft(["pg"], 2)),
      open("Q2", { ...draft(["lite"], 2), notes: "Smaller to ship." }),
      open("Q3", draft(["pg"], 2)),
    ]);
    expect(
      draftedAnswersForComposer("t1", shown, { saved: null }, new Set(["Q2", "Q3"]))?.map(
        ({ questionId, question, choice, note }) => ({ questionId, question, choice, note }),
      ),
    ).toEqual([
      { questionId: "Q2", question: "Prompt Q2", choice: "SQLite", note: "Smaller to ship." },
      { questionId: "Q3", question: "Prompt Q3", choice: "Postgres", note: "" },
    ]);
  });

  it("queues nothing when a save failed", () => {
    expect(
      draftedAnswersForComposer("t1", workspace([open("Q1", draft(["pg"], 2))]), null),
    ).toBeNull();
  });
});

describe("questionResponseKind", () => {
  const response = (chosenOptionIds: string[], notes: string) => ({
    chosenOptionIds,
    notes,
    submittedAt: null,
  });
  const freeText = (answer: ThreadQuestion["answer"]) => question(answer, { options: [] });

  it.each([
    ["a pick", question(response(["pg"], "")), false, "answer"],
    ["a pick with a note", question(response(["pg"], "Why not both?")), false, "answer"],
    [
      "a note alone on a question with options",
      question(response([], "Why?")),
      false,
      "discussion",
    ],
    ["a free-text note", freeText(response([], "Postgres")), false, "answer"],
    ["a free-text note kept open", freeText(response([], "Postgres")), true, "discussion"],
    [
      "a note alone once the agent withdrew it",
      question(response([], "Why?"), { state: "withdrawn" }),
      false,
      "answer",
    ],
    ["a blank note", question(response([], "  ")), false, null],
    ["no draft", question(null), false, null],
  ] as const)("reads %s", (_name, shown, keepOpen, kind) => {
    expect(questionResponseKind(shown, keepOpen)).toBe(kind);
  });
});

describe("misfiledQuestionResponses", () => {
  it("moves an answer left with only a note to a discussion, and a picked discussion to an answer", () => {
    const noted = question({ ...draft([], 2), notes: "Why?" }, { id: "Q1" });
    const picked = question(draft(["pg"], 2), { id: "Q2" });
    const freeText = question({ ...draft([], 2), notes: "Postgres" }, { id: "Q3", options: [] });
    const { toDiscussion, toAnswer } = misfiledQuestionResponses(
      [noted, picked, freeText],
      new Set(["Q1", "Q3"]),
      new Set(["Q2"]),
    );
    expect(toDiscussion.map((entry) => entry.id)).toEqual(["Q1"]);
    expect(toAnswer.map((entry) => entry.id)).toEqual(["Q2"]);
  });
});
