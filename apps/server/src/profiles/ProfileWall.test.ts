import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  RunId,
  ThreadId,
  type OrchestrationV2Command,
} from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { localCliIdentity } from "../mcp/McpInvocationContext.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { as, layer, modelSelection, personal, setUp, start } from "./profiles.testkit.ts";

const text = "Message";
const message = (threadId: ThreadId, id: string) =>
  ({
    type: "message.dispatch",
    commandId: CommandId.make(id),
    threadId,
    messageId: MessageId.make(id),
    text,
    attachments: [],
    modelSelection,
    origin: { kind: "user" },
    createdBy: "agent",
    creationSource: "mcp",
    dispatchMode: { type: "start_immediately" },
  }) satisfies OrchestrationV2Command;

/** Stands in for the command that will move a thread. */
const move = (threadId: ThreadId, home: string | null) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`
      UPDATE orchestration_v2_projection_threads
      SET payload_json = CASE WHEN ${home} IS NULL
        THEN json_remove(payload_json, '$.homeProfileId')
        ELSE json_set(payload_json, '$.homeProfileId', ${home}) END
      WHERE thread_id = ${threadId}`,
  );

it.effect("keeps an agent to the threads of its own profile", () =>
  Effect.gen(function* () {
    yield* setUp;
    const engine = yield* OrchestratorV2;
    const mine = yield* start("mine", { homeProfileId: personal });
    const beside = yield* start("beside", { homeProfileId: personal });
    const other = yield* start("other");
    const listed = Effect.map(engine.listActiveThreads(), (all) =>
      all.map(({ id }) => id).toSorted(),
    );
    const sees = (threadId: ThreadId) =>
      Effect.map(engine.getThreadShell(threadId), (shell) => shell !== null);
    const reads = (threadId: ThreadId) =>
      Effect.map(Effect.exit(engine.getThreadRecords(threadId, ["messages"])), ({ _tag }) => _tag);

    // The user reaches everything, and each agent its own profile.
    assert.deepEqual(yield* listed, [beside, mine, other]);
    assert.deepEqual(yield* listed.pipe(as({ thread: mine })), [beside, mine]);
    assert.deepEqual(yield* listed.pipe(as({ thread: other })), [other]);
    for (const caller of [{ thread: mine }, { postingIdentity: localCliIdentity(mine) }]) {
      assert.isTrue(yield* sees(beside).pipe(as(caller)));
      assert.isFalse(yield* sees(other).pipe(as(caller)));
      assert.equal(yield* reads(beside).pipe(as(caller)), "Success");
      assert.equal(yield* reads(other).pipe(as(caller)), "Failure");
    }
    // What has no profile of its own counts as the first.
    for (const postingIdentity of [
      "someone",
      localCliIdentity(undefined),
      localCliIdentity("gone"),
    ]) {
      assert.isTrue(yield* sees(other).pipe(as({ postingIdentity })));
      assert.isFalse(yield* sees(mine).pipe(as({ postingIdentity })));
    }

    // A thread behind the wall fails exactly like one that does not exist.
    const failure = (threadId: ThreadId) =>
      engine.getThreadRecords(threadId, []).pipe(
        as({ thread: mine }),
        Effect.flip,
        Effect.map((error) => JSON.stringify(error)),
      );
    assert.equal(
      (yield* failure(other)).replaceAll(other, "x"),
      (yield* failure(ThreadId.make("unknown"))).replaceAll("unknown", "x"),
    );
  }).pipe(Effect.provide(layer)),
);

it.effect("lets no agent write across the wall, nor copy from behind it", () =>
  Effect.gen(function* () {
    yield* setUp;
    const engine = yield* OrchestratorV2;
    const sql = yield* SqlClient.SqlClient;
    const mine = yield* start("mine", { homeProfileId: personal });
    const beside = yield* start("beside", { homeProfileId: personal });
    const other = yield* start("other");
    const events = Effect.map(
      sql<{ n: number }>`SELECT COUNT(*) AS n FROM orchestration_v2_events`,
      ([row]) => row!.n,
    );
    const before = yield* events;
    const point = { threadId: other, runId: RunId.make("run") };
    const refused: ReadonlyArray<OrchestrationV2Command> = [
      message(other, "send"),
      { type: "thread.archive", commandId: CommandId.make("archive"), threadId: other },
      {
        type: "thread.fork",
        commandId: CommandId.make("fork"),
        sourceThreadId: other,
        targetThreadId: ThreadId.make("copy"),
        sourcePoint: point as never,
        createdBy: "agent",
        creationSource: "mcp",
      },
      {
        type: "thread.merge_back",
        commandId: CommandId.make("merge"),
        sourceThreadId: other,
        targetThreadId: mine,
        sourcePoint: point as never,
        createdBy: "agent",
        creationSource: "mcp",
      },
    ];
    for (const command of refused) {
      const error = yield* engine.dispatch(command).pipe(as({ thread: mine }), Effect.flip);
      assert.equal(error._tag, "OrchestratorProjectionError", command.type);
      assert.include(JSON.stringify(error), "ProjectionStoreThreadNotFoundError", command.type);
    }
    assert.equal(yield* events, before);

    // The same message goes to a thread of its own profile, and from the user to any.
    yield* engine.dispatch(message(beside, "to-beside")).pipe(as({ thread: mine }));
    yield* engine.dispatch(message(other, "from-user"));
  }).pipe(Effect.provide(layer)),
);

it.effect("counts a move from the next call on, for both sides", () =>
  Effect.gen(function* () {
    yield* setUp;
    const engine = yield* OrchestratorV2;
    const mine = yield* start("mine", { homeProfileId: personal });
    const other = yield* start("other");
    const mineSees = Effect.map(engine.getThreadShell(other), (shell) => shell !== null).pipe(
      as({ thread: mine }),
    );
    assert.isFalse(yield* mineSees);
    yield* move(mine, null);
    assert.isTrue(yield* mineSees);
    yield* move(other, personal);
    assert.isFalse(yield* mineSees);
  }).pipe(Effect.provide(layer)),
);
