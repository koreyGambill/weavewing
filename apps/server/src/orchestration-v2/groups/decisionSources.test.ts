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
import * as SqlClient from "effect/sql/SqlClient";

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

const cardRecord = (questionId: string) => ({
  version: 1,
  contextId: "ctx_1",
  kind: "artifact-answer",
  label: questionId,
  artifactId: "thread-questions",
  questionId,
  answerRevision: 1,
  title: "Questions",
  artifactVersion: 1,
  question: "When do we ship?",
  choice: "Monday",
  note: "After the demo",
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
      ["quoting", `${quote}\n> Ship on Friday\nor earlier\n\nMonday then`],
      ["only-quote", "- > Ship on Friday\nor earlier"],
      ["only-label", "[Ship on Friday](weave-context://v1/thread/ctx_1)"],
      ["label", "Not [Ship on Friday](weave-context://v1/thread/ctx_1) but Monday"],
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
              records: [cardRecord("Q1")],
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
      "[…] Fine by me\n[…]\n\nMonday then",
      "quoting",
    ]);
    expect(yield* byMessage("card")).toEqual(["yours", "Monday\nAfter the demo", "card"]);
    const [, long] = (yield* byMessage("long"))!;
    expect(long).toMatch(/word…$/);
    expect(yield* byMessage("label")).toEqual(["yours", "Not […] but Monday", "label"]);
    for (const id of ["only-quote", "only-label"])
      expect([id, ...(yield* byMessage(id))!]).toEqual([id, "only_quote", undefined, undefined]);
    for (const id of ["from-agent", "from-thread", "scheduled"])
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

it.effect("takes only what the user sent on the very card a decision names", () =>
  Effect.gen(function* () {
    const said = MessageId.make("said");
    const card = MessageId.make("card");
    const rewound = MessageId.make("rewound-card");
    const context = { version: 1, records: [cardRecord("Q1")] };
    yield* storeUserMessage(threadId, said, "Make it Monday");
    yield* storeUserMessage(threadId, card, "", { payload: { context } });
    yield* storeUserMessage(threadId, rewound, "", {
      runStatus: "rolled_back",
      payload: { context },
    });
    const byAgent = {
      answeredBy: "agent",
      answer: { chosenOptionIds: ["fri"], notes: "", submittedAt: at },
    } as const;
    const ask = (...questions: ThreadQuestion[]) =>
      read(decision({ questionRef: "Q1" }), questions);
    const answered = ["yours", "Monday\nAfter the demo", card];
    const sent = question("Q1", { sentInMessageId: card });
    expect(yield* ask(sent)).toEqual(answered);
    // A correction answers another card, so it backs only a decision that names that one.
    const corrected = question("Q2", { ...byAgent, settledFromMessageId: said });
    expect(yield* ask({ ...sent, state: "replaced", replacedBy: "Q2" }, corrected)).toEqual(
      answered,
    );
    const unanswered = { answer: null, answeredBy: null } as const;
    const asked = question("Q1", { ...unanswered, state: "replaced", replacedBy: "Q2" });
    expect((yield* ask(asked, corrected))![0]).toBe("not_yours");
    expect((yield* ask(question("Q1", { ...unanswered, state: "open" })))![0]).toBe("not_yours");
    // What the card says of its answer proves nothing without the user's message that holds it.
    for (const sentInMessageId of [rewound, said, MessageId.make("gone")])
      expect((yield* ask(question("Q1", { sentInMessageId })))![0]).toBe("unavailable");
    expect((yield* ask(question("Q1", {})))![0]).toBe("unavailable");
    const before = { recordedAt: "1960-01-01T00:00:00.000Z" };
    expect((yield* read(decision({ questionRef: "Q1" }, before), [sent]))![0]).toBe("unavailable");
    expect((yield* ask(question("Q1", byAgent)))![0]).toBe("not_yours");
    // The server noted which message the agent read the answer from.
    expect(yield* ask(question("Q1", { ...byAgent, settledFromMessageId: said }))).toEqual([
      "yours",
      "Make it Monday",
      said,
    ]);
    expect((yield* ask())![0]).toBe("unavailable");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("reads every decision's message at once and gives each its own", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const ids = ["one", "two", "three"];
    yield* Effect.forEach(ids, (id) => storeUserMessage(threadId, MessageId.make(id), `Say ${id}`));
    let reads = 0;
    const counted = new Proxy(sql, {
      apply: (target, self, args: Parameters<typeof sql>) => {
        if (String(args[0]).includes("AS delivered")) reads++;
        return Reflect.apply(target, self, args);
      },
    });
    const bases = yield* readDecisionSources({
      decisions: ids.map((messageId, index) =>
        decision(
          { messageId },
          { id: GoalDecisionId.make(`00000000-0000-4000-8000-00000000000${index + 1}`) },
        ),
      ),
      readable: () => threadId,
      questions: () => [],
    }).pipe(Effect.provideService(SqlClient.SqlClient, counted));
    expect(bases.map(({ words }) => words?.text)).toEqual(["Say one", "Say two", "Say three"]);
    expect(reads).toBe(1);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);
