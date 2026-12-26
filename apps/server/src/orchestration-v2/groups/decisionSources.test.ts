import {
  EnvironmentId,
  GoalDecisionId,
  MessageId,
  ThreadId,
  type GoalDecision,
  type ThreadQuestion,
} from "@weave/contracts";
import { serializeAssistantCitation } from "@weave/shared/assistantCitations";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as Sqlite from "../../persistence/Sqlite.ts";
import { storeUserMessage } from "../currentUserMessage.testkit.ts";
import { readDecisionSources } from "./decisionSources.ts";

const environmentId = EnvironmentId.make("here");
const threadId = ThreadId.make("thread");
const at = "2030-01-01T00:00:00.000Z";

const decision = (
  source?: { messageId?: string; questionRef?: string; threadId?: string },
  fields: Partial<GoalDecision> = {},
): GoalDecision => ({
  id: GoalDecisionId.make("00000000-0000-4000-8000-000000000001"),
  version: 1,
  kind: "product",
  choice: "Ship it on Friday",
  rationale: "The user said so",
  decidedBy: "user",
  recordedBy: { kind: "thread", environmentId, threadId },
  recordedAt: at,
  withdrawn: false,
  ...(source === undefined
    ? {}
    : {
        source: {
          environmentId,
          threadId: ThreadId.make(source.threadId ?? threadId),
          ...(source.messageId ? { messageId: MessageId.make(source.messageId) } : {}),
          ...(source.questionRef ? { questionRef: source.questionRef } : {}),
        },
      }),
  ...fields,
});

const question = (id: string, fields: Partial<ThreadQuestion>): ThreadQuestion => ({
  id,
  prompt: "When do we ship?",
  options: [
    { id: "fri", label: "Friday", description: "" },
    { id: "mon", label: "Monday", description: "" },
  ],
  recommendedOptionIds: ["fri"],
  multiSelect: false,
  state: "answered",
  createdAt: at,
  closedAt: at,
  answer: { chosenOptionIds: ["mon"], notes: "After the demo", submittedAt: at },
  answeredBy: "user",
  replacedBy: null,
  ...fields,
});

const read = (record: GoalDecision, questions: readonly ThreadQuestion[] = []) =>
  readDecisionSources({
    decisions: [record],
    readable: (source) => (source.threadId === threadId ? threadId : null),
    questions: () => questions,
  }).pipe(
    Effect.map(([basis]) => basis && [basis.state, basis.words?.text, basis.words?.messageId]),
  );

it.effect("shows only what the user wrote as the user's words", () =>
  Effect.gen(function* () {
    const quote = serializeAssistantCitation({
      version: 1,
      environmentId,
      threadId,
      messageId: MessageId.make("reply"),
      text: "I recommend Friday",
      comment: "Fine by me",
      start: 0,
      end: 18,
      prefix: "",
      suffix: "",
    });
    const messages: [string, string, Parameters<typeof storeUserMessage>[3]?][] = [
      ["typed", "Monday, not Friday."],
      ["quoting", `${quote}\n> Ship on Friday\n> or earlier\nMonday then`],
      ["only-quote", "> Ship on Friday"],
      ["from-agent", "The user wants Friday", { payload: { createdBy: "agent" } }],
      ["from-thread", "Ship on Friday", { payload: { senderThreadId: "other" } }],
      ["scheduled", "Ship on Friday", { payload: { scheduledTaskId: "task" } }],
      ["rewound", "Friday", { runStatus: "rolled_back" }],
      ["queued", "Friday", { runStatus: "queued", started: false }],
      ["long", `${"word ".repeat(200)}`],
      [
        "card",
        "[Q1](weave-context://v1/artifact-answer/ctx_1)",
        {
          payload: {
            context: {
              version: 1,
              records: [
                {
                  version: 1,
                  contextId: "ctx_1",
                  kind: "artifact-answer",
                  label: "Q1",
                  artifactId: "thread-questions",
                  questionId: "Q1",
                  answerRevision: 1,
                  title: "Questions",
                  artifactVersion: 1,
                  question: "When do we ship?",
                  choice: "Monday",
                  note: "After the demo",
                },
              ],
            },
          },
        },
      ],
    ];
    yield* Effect.forEach(messages, ([id, text, options]) =>
      storeUserMessage(threadId, MessageId.make(id), text, options),
    );
    const byMessage = (messageId: string) => read(decision({ messageId }));
    expect(yield* byMessage("typed")).toEqual(["yours", "Monday, not Friday.", "typed"]);
    expect(yield* byMessage("quoting")).toEqual([
      "yours",
      "[…] Fine by me\n[…]\nMonday then",
      "quoting",
    ]);
    expect(yield* byMessage("card")).toEqual(["yours", "Monday\nAfter the demo", "card"]);
    const [, long] = (yield* byMessage("long"))!;
    expect(long).toMatch(/word…$/);
    for (const id of ["only-quote", "from-agent", "from-thread", "scheduled"])
      expect([id, ...(yield* byMessage(id))!]).toEqual([id, "not_yours", undefined, undefined]);
    for (const id of ["rewound", "queued", "missing"])
      expect([id, ...(yield* byMessage(id))!]).toEqual([id, "unavailable", undefined, undefined]);
    expect((yield* read(decision({ messageId: "typed", threadId: "gone" })))![0]).toBe(
      "unavailable",
    );
    expect((yield* read(decision()))![0]).toBe("unnamed");
    expect((yield* read(decision({})))![0]).toBe("unnamed");
    // Their own record, or an agent's own choice, needs no words of theirs.
    expect(yield* read(decision(undefined, { recordedBy: { kind: "user" } }))).toBeUndefined();
    expect(yield* read(decision(undefined, { decidedBy: "agent" }))).toBeUndefined();
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("takes the user's answer on a card, never its recommendation or an agent's version", () =>
  Effect.gen(function* () {
    const said = MessageId.make("said");
    yield* storeUserMessage(threadId, said, "Make it Monday");
    const byAgent = {
      answeredBy: "agent",
      answer: { chosenOptionIds: ["fri"], notes: "", submittedAt: at },
    } as const;
    const ask = (...questions: ThreadQuestion[]) =>
      read(decision({ questionRef: "Q1" }), questions);
    expect(yield* ask(question("Q1", { sentInMessageId: said }))).toEqual([
      "yours",
      "Monday\nAfter the demo",
      said,
    ]);
    expect((yield* ask(question("Q1", byAgent)))![0]).toBe("not_yours");
    // The server noted which message the agent read the answer from.
    expect(yield* ask(question("Q1", { ...byAgent, settledFromMessageId: said }))).toEqual([
      "yours",
      "Make it Monday",
      said,
    ]);
    expect(
      (yield* ask(question("Q1", { state: "open", answer: null, answeredBy: null })))![0],
    ).toBe("not_yours");
    expect(
      yield* ask(
        question("Q1", { state: "replaced", replacedBy: "Q2" }),
        question("Q2", { ...byAgent, settledFromMessageId: said }),
      ),
    ).toEqual(["yours", "Make it Monday", said]);
    expect((yield* ask())![0]).toBe("unavailable");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);
