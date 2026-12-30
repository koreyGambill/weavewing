import { assert, it } from "@effect/vitest";
import { CommandId, MessageId, type ThreadId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { moveCount } from "./moves.ts";
import { layer, modelSelection, personal, setUp, start } from "./profiles.testkit.ts";
import type { ServerWriter, WordsOf } from "./wordsOf.ts";
import { unattributed } from "./wordsOf.testkit.ts";

/**
 * Whose words each writer passes on: those the reading thread holds itself, another thread's, a
 * linked computer's, or several sources'. A writer that is added needs an entry here to compile.
 */
const WRITERS: Readonly<Record<ServerWriter, "own" | "another" | "linked" | "several">> = {
  automation: "several",
  "background continuation": "own",
  "collected replies": "several",
  "comment answer": "another",
  "comment check": "another",
  "context rewind": "own",
  "context rewind summary": "own",
  "delegated completion": "own",
  "goal look": "several",
  "goal news": "several",
  "linked reply": "linked",
  "linked result": "linked",
  "mcp server enabled": "own",
  "monitoring advisory": "own",
  "no reply": "own",
  override: "own",
  "restart continuation": "own",
  "steer follow-up": "own",
  "subagent interim report": "another",
  "subagent question": "another",
  "subagent stall": "another",
  "thread reply": "several",
  "usage-limit recovery": "own",
};

const move = (threadId: ThreadId, home: string | null) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`
      UPDATE orchestration_v2_projection_threads
      SET payload_json = json_set(payload_json, '$.homeProfileId', ${home})
      WHERE thread_id = ${threadId}`,
  );

const message = (threadId: ThreadId, id: string) => ({
  type: "message.dispatch" as const,
  commandId: CommandId.make(id),
  threadId,
  messageId: MessageId.make(id),
  text: "Words",
  attachments: [],
  modelSelection,
  origin: { kind: "system" as const, event: "test" },
  createdBy: "agent" as const,
  creationSource: "server" as const,
  dispatchMode: { type: "queue_after_active" as const },
});

it.effect.each(
  Object.entries(WRITERS) as ReadonlyArray<[ServerWriter, (typeof WRITERS)[ServerWriter]]>,
)("%s reaches its thread, and not once whose words it holds has left", ([by, whose]) =>
  Effect.gen(function* () {
    yield* setUp;
    const sql = yield* SqlClient.SqlClient;
    const engine = yield* OrchestratorV2;
    const reader = yield* start("reader");
    const source = yield* start("source");
    const begunAt = yield* moveCount(sql);
    const wordsOf: WordsOf = {
      own: { by, threadId: reader },
      another: { by, threadId: source },
      linked: { by, homeProfileId: undefined },
      several: { by, begunAt },
    }[whose];
    const send = (id: string) =>
      Effect.map(
        Effect.exit(engine.dispatch({ ...message(reader, id), wordsOf })),
        ({ _tag }) => _tag,
      );
    assert.equal(yield* send("before"), "Success");
    // A linked computer's words belong to the first profile, so there the reader is what leaves.
    yield* move(whose === "linked" ? reader : source, personal);
    assert.equal(yield* send("after"), whose === "own" ? "Success" : "Failure");
  }).pipe(Effect.provide(layer)),
);

it.effect("refuses a message that a cast let through without saying whose words it holds", () =>
  Effect.gen(function* () {
    yield* setUp;
    const engine = yield* OrchestratorV2;
    const reader = yield* start("reader");
    const sent = yield* Effect.exit(engine.dispatch(unattributed(message(reader, "unsaid"))));
    assert.equal(sent._tag, "Failure");
  }).pipe(Effect.provide(layer)),
);
