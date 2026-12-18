import { expect, it } from "vite-plus/test";
import { matchAnswerPassages } from "./answerPassages.ts";

const saved = { id: "A1", n: 2, runId: "r1", text: "The Mac build passed." };
const message = (text: string) => ({ id: "m1", runId: "r1", text });

it("maps separate saved revisions to exact original offsets in reply order", () => {
  const second = { ...saved, id: "A2", n: 1, text: "Priya owns the rollout." };
  const text = "📦 Update. The Mac build passed. Priya owns the rollout. Next steps follow.";
  const matches = matchAnswerPassages(
    [{ ...message(text), id: "other", runId: "r2" }, message(text)],
    [second, saved],
  );
  expect(
    matches.map(({ id, n, messageId, start, end }) => [id, n, messageId, text.slice(start, end)]),
  ).toEqual([
    ["A1", 2, "m1", saved.text],
    ["A2", 1, "m1", second.text],
  ]);
});

it("leaves unclear, missing, repeated and overlapping passages to the saved reply", () => {
  const one = message(saved.text);
  expect(matchAnswerPassages([one, { ...one, id: "other" }], [saved])).toEqual([]);
  expect(matchAnswerPassages([one], [saved, { ...saved, id: "A2" }])).toEqual([]);
  expect(matchAnswerPassages([{ ...one, runId: null }], [{ ...saved, runId: null }])).toEqual([]);
  const longer = "The Mac build passed. Check the logs.";
  expect(
    matchAnswerPassages([message(longer)], [saved, { ...saved, id: "A2", text: longer }]),
  ).toEqual([]);
  for (const text of [
    "The build passed.",
    "The Mac build passed. The Mac build passed.",
    "> The Mac build passed.",
    "`The Mac build passed.`",
    "~~~\nThe Mac build passed.\n~~~",
    "[The Mac build passed.](https://example.org)",
    "It would be wrong to say The Mac build passed.",
  ])
    expect(matchAnswerPassages([message(text)], [saved])).toEqual([]);
});
