import {
  EnvironmentId,
  GoalDecisionId,
  MessageId,
  ThreadId,
  type GoalDecision,
  type ThreadQuestion,
} from "@weave/contracts";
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
  }).pipe(Effect.map(([basis]) => basis));

it.effect("shows the user's message as they sent it, and nobody else's", () =>
  Effect.gen(function* () {
    const mixed = "> Ship on Friday\nDo not ship\n<blockquote>Now</blockquote>";
    const reference = "[Ship on Friday](weave-context://v1/thread/ctx_1)";
    const file = {
      type: "file",
      id: "file-1",
      name: "plan.txt",
      mimeType: "text/plain",
      sizeBytes: 4,
    };
    const messages: [string, string, Parameters<typeof storeUserMessage>[3]?][] = [
      ["mixed", mixed, { payload: { attachments: [file] } }],
      ["reference", reference],
      ["card", "", { payload: { context: { version: 1, records: [cardRecord("Q1")] } } }],
      ["long", "word ".repeat(20_000)],
      ["from-agent", "The user wants Friday", { payload: { createdBy: "agent" } }],
      ["from-thread", "Ship on Friday", { payload: { senderThreadId: "other" } }],
      ["scheduled", "Ship on Friday", { payload: { scheduledTaskId: "task" } }],
      ["rewound", "Friday", { runStatus: "rolled_back" }],
      ["queued", "Friday", { runStatus: "queued", started: false }],
    ];
    yield* Effect.forEach(messages, ([id, text, options]) =>
      storeUserMessage(threadId, MessageId.make(id), text, options),
    );
    const byMessage = (messageId: string) => read(decision({ messageId }));
    expect(yield* byMessage("mixed")).toMatchObject({
      state: "yours",
      message: { text: mixed, messageId: "mixed", attachments: [{ name: "plan.txt" }] },
    });
    expect((yield* byMessage("reference"))!.message!.text).toBe(reference);
    expect((yield* byMessage("long"))!.message!.text).toHaveLength(100_000);
    expect((yield* byMessage("card"))!.message!.answers).toEqual([
      { question: "When do we ship?", choice: "Monday", note: "After the demo" },
    ]);
    const states = (ids: string[]) =>
      Effect.forEach(ids, (id) => byMessage(id).pipe(Effect.map((basis) => basis!.state)));
    expect(yield* states(["from-agent", "from-thread", "scheduled"])).toEqual(
      Array(3).fill("not_yours"),
    );
    expect(yield* states(["rewound", "queued", "missing"])).toEqual(Array(3).fill("unavailable"));
    const elsewhere = yield* read(decision({ messageId: "mixed", threadId: "gone" }));
    expect(elsewhere!.state).toBe("unavailable");
    expect((yield* read(decision()))!.state).toBe("unnamed");
    expect((yield* read(decision({})))!.state).toBe("unnamed");
    // Their own record, or an agent's own choice, needs no message of theirs.
    expect(yield* read(decision(undefined, { recordedBy: { kind: "user" } }))).toBeUndefined();
    expect(yield* read(decision(undefined, { decidedBy: "agent" }))).toBeUndefined();
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("cannot rest on a message that still waited in the queue when it was recorded", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const id = MessageId.make("waited");
    yield* storeUserMessage(threadId, id, "Monday");
    yield* sql`UPDATE orchestration_v2_projection_runs
      SET payload_json = json_set(payload_json, '$.startedAt', '2030-01-01T00:10:00.000Z')`;
    const recorded = (recordedAt: string) => read(decision({ messageId: id }, { recordedAt }));
    expect((yield* recorded("2030-01-01T00:09:00.000Z"))!.state).toBe("unavailable");
    expect((yield* recorded("2030-01-01T00:11:00.000Z"))!.state).toBe("yours");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("takes only what the user sent on the very card a decision names", () =>
  Effect.gen(function* () {
    const said = MessageId.make("said");
    const card = MessageId.make("card");
    const rewound = MessageId.make("rewound-card");
    const context = {
      version: 1,
      records: [
        { ...cardRecord("Q1"), note: "> Ship on Friday" },
        { ...cardRecord("Q7"), contextId: "ctx_7" },
      ],
    };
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
    const answers = [{ question: "When do we ship?", choice: "Monday", note: "> Ship on Friday" }];
    const answered = { state: "yours", message: { text: "", messageId: card, answers } };
    const sent = question("Q1", { sentInMessageId: card });
    expect(yield* ask(sent)).toMatchObject(answered);
    // A correction answers another card, so it backs only a decision that names that one.
    const corrected = question("Q2", { ...byAgent, settledFromMessageId: said });
    expect(yield* ask({ ...sent, state: "replaced", replacedBy: "Q2" }, corrected)).toMatchObject(
      answered,
    );
    const unanswered = { answer: null, answeredBy: null } as const;
    const asked = question("Q1", { ...unanswered, state: "replaced", replacedBy: "Q2" });
    expect((yield* ask(asked, corrected))!.state).toBe("not_yours");
    expect((yield* ask(question("Q1", { ...unanswered, state: "open" })))!.state).toBe("not_yours");
    // What the card says of its answer proves nothing without the user's message that holds it.
    for (const sentInMessageId of [rewound, said, MessageId.make("gone")])
      expect((yield* ask(question("Q1", { sentInMessageId })))!.state).toBe("unavailable");
    expect((yield* ask(question("Q1", {})))!.state).toBe("unavailable");
    const before = { recordedAt: "1960-01-01T00:00:00.000Z" };
    expect((yield* read(decision({ questionRef: "Q1" }, before), [sent]))!.state).toBe(
      "unavailable",
    );
    expect((yield* ask(question("Q1", byAgent)))!.state).toBe("not_yours");
    // The server noted which message the agent read the answer from.
    expect(yield* ask(question("Q1", { ...byAgent, settledFromMessageId: said }))).toMatchObject({
      state: "yours",
      message: { text: "Make it Monday", messageId: said },
    });
    expect((yield* ask())!.state).toBe("unavailable");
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
        if (String(args[0]).includes("WITH delivered")) reads++;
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
    expect(bases.map(({ message }) => message?.text)).toEqual(["Say one", "Say two", "Say three"]);
    expect(reads).toBe(1);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);
