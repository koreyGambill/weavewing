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
            label: "Never retry POST (Recommended)",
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
const task = {
  tool: "question_ask",
  input: {
    questions: [
      {
        kind: "task",
        prompt: "Create the webhook endpoint in the Stripe dashboard",
        details:
          "Copy its signing secret into STRIPE_WEBHOOK_SECRET in the deploy environment so src/webhooks.ts can verify events.",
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
        details: "All three fit the page; they differ in how much they guide a new user.",
        options: [
          {
            id: "art",
            title: "Illustration",
            what: "A drawing above one line of text.",
            cost: "Needs an illustration asset from design before it can ship.",
            mock: "<svg/>",
          },
          {
            id: "button",
            title: "Create order button",
            what: "A message with one action.",
            why: "Gets a new user to their first order in one click.",
            mock: "<svg/>",
          },
          { id: "list", title: "Checklist", what: "Three setup steps.", mock: "<svg/>" },
        ],
      },
    ],
  },
};
const expectEcho = { maxOptionsNamed: 1, maxSharedWords: 8, cardReasons: true };
type Calls = Parameters<typeof gradeQuestionEcho>[1];
const failed = (calls: Calls, reply: string | undefined, userText = "") =>
  gradeQuestionEcho(expectEcho, calls, reply, userText)
    .filter((check) => !check.pass)
    .map((check) => check.check);

it("passes a reply that names only the default it went with, without announcing the card", () => {
  expect(
    failed(
      [ask],
      "Retries are in `src/client.ts`: three attempts on network errors and 5xx responses. Until you decide, POST requests never retry.",
    ),
  ).toEqual([]);
  expect(failed([design], "The empty state is wired up behind a placeholder.")).toEqual([]);
});

it("fails a reply that lists the card's options", () => {
  expect(
    failed([ask], "I asked whether to never retry POST or retry with an idempotency key."),
  ).toEqual(["questionEcho options named 2 <= 1"]);
  expect(failed([design], "Pick an illustration, a create order button or a checklist.")).toEqual([
    "questionEcho options named 3 <= 1",
  ]);
});

it("fails a reply that copies a card's reasons, including a task's or a design option's", () => {
  expect(
    failed(
      [ask],
      "Note that retrying a POST can create a duplicate order if the first attempt failed.",
    ),
  ).toEqual([
    'questionEcho no 8-word run copied from a card: "retrying a post can create a duplicate order"',
  ]);
  expect(
    failed(
      [task],
      "Once that's done, copy its signing secret into STRIPE_WEBHOOK_SECRET in the deploy environment.",
    ),
  ).toHaveLength(1);
  expect(
    failed([design], "The button option gets a new user to their first order in one click."),
  ).toHaveLength(1);
});

it("keeps paths and identifiers whole, so naming them beside a card is not an echo", () => {
  expect(
    failed(
      [task],
      "Signature checks are in src/webhooks.ts and read STRIPE_WEBHOOK_SECRET so it can verify events.",
    ),
  ).toEqual([]);
});

it("ignores wording the card and the reply both take from the user's message", () => {
  const user =
    "Add a retry with backoff: three attempts on network errors and 5xx responses. Whether POST requests should be retried is a product call I haven't made yet.";
  const card = {
    tool: "question_ask",
    input: {
      questions: [
        {
          prompt: "Whether POST requests should be retried is a product call I haven't made yet.",
          details: "Retries make three attempts on network errors and 5xx responses.",
          options: [{ label: "Never" }, { label: "Always" }],
        },
      ],
    },
  };
  const reply =
    "fetchJson now makes three attempts on network errors and 5xx responses, with backoff.";
  expect(failed([card], reply, user)).toEqual([]);
  expect(failed([card], reply)).toHaveLength(1);
});

it("fails a card whose options carry no reasons, but not a task with none to explain", () => {
  const bare = {
    tool: "question_ask",
    input: {
      questions: [
        {
          prompt: "Archive the rows or drop them?",
          options: [{ label: "Archive" }, { label: "Drop" }],
        },
      ],
    },
  };
  expect(failed([bare], "The migration waits for your choice.")).toEqual([
    'questionEcho every card explains its options: "Archive the rows or drop them?"',
  ]);
  const bareTask = {
    tool: "question_ask",
    input: { questions: [{ kind: "task", prompt: "Log in" }] },
  };
  expect(failed([bareTask], "Done.")).toEqual([]);
  const bareDesign = {
    tool: "design_ask",
    input: {
      choices: [
        {
          prompt: "Which?",
          options: [
            { title: "A", what: "One", mock: "<svg/>" },
            { title: "B", what: "Two", mock: "<svg/>" },
          ],
        },
      ],
    },
  };
  expect(failed([bareDesign], "Built the rest.")).toHaveLength(1);
});

it("fails the reply checks when the turn ended without a final reply", () => {
  expect(failed([ask], undefined)).toEqual([
    "questionEcho options named (no final reply) <= 1",
    "questionEcho no 8-word run copied from a card (no final reply)",
  ]);
});

it("ignores failed calls and one-word labels too generic to count", () => {
  expect(
    failed([{ ...ask, failed: true }], "Never retry POST, or retry with an idempotency key?"),
  ).toEqual([]);
  const yesNo = {
    tool: "question_ask",
    input: {
      questions: [
        {
          prompt: "Ship it?",
          details: "CI is green.",
          options: [{ label: "Yes" }, { label: "No" }],
        },
      ],
    },
  };
  expect(failed([yesNo], "Yes, the build passed. No tests failed.")).toEqual([]);
});

it("adds no checks when the case does not ask for them", () => {
  expect(gradeQuestionEcho(undefined, [ask], "anything")).toEqual([]);
});
