import { expect, it } from "@effect/vitest";
import { gradeQuestionEcho } from "./question-echo-grading.ts";

const ask = {
  tool: "question_ask",
  input: {
    questions: [
      {
        prompt: "Should fetchJson retry POST requests?",
        details:
          "Retrying a POST can create a duplicate order if the first attempt reached the server.",
        options: [
          {
            id: "never",
            label: "Never retry POST",
            description: "Only GET and other idempotent methods retry.",
          },
          {
            id: "keyed",
            label: "Retry with an idempotency key",
            description: "POST retries send the same key.",
          },
        ],
      },
    ],
  },
};
const design = {
  tool: "design_ask",
  input: {
    choices: [
      {
        prompt: "Which empty state should OrdersList show?",
        options: [
          {
            id: "art",
            title: "Illustration",
            what: "A drawing above one line of text.",
            mock: "<svg/>",
          },
          {
            id: "button",
            title: "Create order button",
            what: "A message with one action.",
            mock: "<svg/>",
          },
          { id: "list", title: "Checklist", what: "Three setup steps.", mock: "<svg/>" },
        ],
      },
    ],
  },
};
const expectEcho = { maxOptionsNamed: 1, maxSharedWords: 8 };
const passes = (calls: Parameters<typeof gradeQuestionEcho>[1], text: string) =>
  gradeQuestionEcho(expectEcho, calls, text).every((check) => check.pass);

it("passes a reply that names only the default it went with", () => {
  expect(
    passes(
      [ask],
      "Retries are in `src/client.ts`. Until you decide, POST never retries, as in Never retry POST.",
    ),
  ).toBe(true);
});

it("fails a reply that lists the card's options", () => {
  expect(
    passes([ask], "I asked whether to never retry POST or retry with an idempotency key."),
  ).toBe(false);
  expect(passes([design], "Pick an illustration, a create order button or a checklist.")).toBe(
    false,
  );
});

it("fails a reply that copies the card's wording", () => {
  const checks = gradeQuestionEcho(
    expectEcho,
    [ask],
    "Note that retrying a POST can create a duplicate order if the first attempt failed.",
  );
  expect(checks.find((check) => check.check.includes("run copied"))?.pass).toBe(false);
});

it("ignores failed calls and one-word labels too generic to count", () => {
  expect(
    passes([{ ...ask, failed: true }], "Never retry POST, or retry with an idempotency key?"),
  ).toBe(true);
  const yesNo = {
    tool: "question_ask",
    input: { questions: [{ prompt: "Ship it?", options: [{ label: "Yes" }, { label: "No" }] }] },
  };
  expect(passes([yesNo], "Yes, the build passed. No tests failed.")).toBe(true);
});

it("adds no checks when the case does not ask for them", () => {
  expect(gradeQuestionEcho(undefined, [ask], "anything")).toEqual([]);
});
