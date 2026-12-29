import { assert, it } from "@effect/vitest";
import {
  CommandId,
  GroupId,
  MessageId,
  type GroupCommand,
  type OrchestrationV2Command,
  type ProfileId,
  ThreadId,
} from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";

import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import * as Groups from "../orchestration-v2/groups/GroupService.ts";
import { threadsElsewhere } from "./homes.ts";
import { moveCount, whileUnmoved } from "./moves.ts";
import {
  as,
  environmentId,
  layer,
  modelSelection,
  personal,
  projectId,
  setUp,
  start,
} from "./profiles.testkit.ts";

const SECRET = "Zephyrquartz";

const message = (threadId: ThreadId, id: string, text: string) =>
  ({
    type: "message.dispatch",
    commandId: CommandId.make(id),
    threadId,
    messageId: MessageId.make(id),
    text,
    attachments: [],
    modelSelection,
    origin: { kind: "system", event: "test" },
    createdBy: "agent",
    creationSource: "server",
    dispatchMode: { type: "queue_after_active" },
  }) satisfies OrchestrationV2Command;

/** Stands in for the command that will move a thread. */
const move = (threadId: ThreadId, home: ProfileId | null) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`
      UPDATE orchestration_v2_projection_threads
      SET payload_json = CASE WHEN ${home} IS NULL
        THEN json_remove(payload_json, '$.homeProfileId')
        ELSE json_set(payload_json, '$.homeProfileId', ${home}) END
      WHERE thread_id = ${threadId}`,
  );

const texts = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const engine = yield* OrchestratorV2;
    const { messages } = yield* engine.getThreadRecords(threadId, ["messages"]);
    return messages.map(({ text }) => text).join("\n");
  });

/** Whether a thread's stored messages hold the words that must not cross. */
const holdsSecret = Effect.fnUntraced(function* (sql: SqlClient.SqlClient, threadId: ThreadId) {
  const rows = yield* sql`
    SELECT 1 FROM orchestration_v2_projection_messages
    WHERE thread_id = ${threadId} AND instr(payload_json, ${SECRET}) > 0`;
  return rows.length > 0;
});

/**
 * Runs `work` and moves `leaving` away right before its nth statement outside a transaction, as a
 * move of its own can only commit there. Answers whether the work got that far, and whether the
 * secret stood in `target` when the thread left.
 */
const movedBefore = Effect.fnUntraced(function* <A, E, R>(
  nth: number,
  leaving: ThreadId,
  target: ThreadId,
  work: Effect.Effect<A, E, R>,
) {
  const sql = yield* SqlClient.SqlClient;
  let seen = 0;
  let stoodThen: boolean | undefined;
  const step: Statement.Transformer = (statement) =>
    Effect.gen(function* () {
      const inside = yield* Effect.serviceOption(sql.transactionService);
      if (Option.isNone(inside) && ++seen === nth)
        yield* Effect.gen(function* () {
          stoodThen = yield* holdsSecret(sql, target);
          yield* move(leaving, null);
        }).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.provideService(Statement.CurrentTransformer, undefined),
          Effect.orDie,
        );
      return statement;
    });
  const exit = yield* work.pipe(
    Effect.provideService(Statement.CurrentTransformer, step),
    Effect.exit,
  );
  return { exit, reached: seen >= nth, stoodThen, stands: yield* holdsSecret(sql, target) };
});

/** Tries every moment a move can fall into, each in a database of its own. */
const atEveryStatement = <E, R>(attempt: (nth: number) => Effect.Effect<boolean, E, R>) =>
  Effect.gen(function* () {
    let nth = 1;
    while (yield* attempt(nth)) nth += 1;
    assert.isAbove(nth, 3, "the work read something first");
  });

it.live("an agent's message never lands in a thread that has left", () =>
  atEveryStatement((nth) =>
    Effect.gen(function* () {
      yield* setUp;
      const engine = yield* OrchestratorV2;
      const mine = yield* start("mine", { homeProfileId: personal });
      const beside = yield* start("beside", { homeProfileId: personal });
      const { exit, reached, stoodThen, stands } = yield* movedBefore(
        nth,
        beside,
        beside,
        engine
          .dispatch({ ...message(beside, "sent", SECRET), creationSource: "mcp" })
          .pipe(as({ thread: mine })),
      );
      // Nothing is written after the move, and the sender is told whether it arrived.
      assert.equal(stands, stoodThen ?? true, `statement ${nth}`);
      assert.equal(stands, exit._tag === "Success", `statement ${nth}`);
      return reached;
    }).pipe(Effect.provide(layer)),
  ),
);

it.live("a repeated command tells nothing of a thread that left before the answer", () =>
  atEveryStatement((nth) =>
    Effect.gen(function* () {
      yield* setUp;
      const engine = yield* OrchestratorV2;
      const sql = yield* SqlClient.SqlClient;
      const mine = yield* start("mine", { homeProfileId: personal });
      const beside = yield* start("beside", { homeProfileId: personal });
      const again = engine
        .dispatch({ ...message(beside, "repeated", SECRET), creationSource: "mcp" })
        .pipe(as({ thread: mine }));
      yield* again;
      const before = yield* moveCount(sql);
      const { exit, reached } = yield* movedBefore(nth, beside, beside, again);
      if ((yield* moveCount(sql)) > before) assert.equal(exit._tag, "Failure", `statement ${nth}`);
      return reached;
    }).pipe(Effect.provide(layer)),
  ),
);

it.live("a message made of several threads' words is written again without one that left", () =>
  atEveryStatement((nth) =>
    Effect.gen(function* () {
      yield* setUp;
      const engine = yield* OrchestratorV2;
      const sql = yield* SqlClient.SqlClient;
      const mine = yield* start("mine", { homeProfileId: personal });
      const beside = yield* start("beside", { homeProfileId: personal });
      yield* engine.dispatch({ ...message(beside, "said", SECRET), creationSource: "web" });
      const { exit, reached, stoodThen, stands } = yield* movedBefore(
        nth,
        beside,
        mine,
        whileUnmoved(sql)((begunAt) =>
          Effect.gen(function* () {
            const gone = (yield* threadsElsewhere(sql, personal, [beside])).size > 0;
            const words = gone ? "Nothing from the other one" : yield* texts(beside);
            yield* engine.dispatch({
              ...message(mine, "quotes", words),
              wordsOf: { by: "collected replies", begunAt },
            });
          }),
        ),
      );
      // It arrives either way, with the words only if it was written before the move.
      assert.equal(exit._tag, "Success", `statement ${nth}`);
      assert.equal(stands, stoodThen ?? true, `statement ${nth}`);
      return reached;
    }).pipe(Effect.provide(layer)),
  ),
);

it.live("a new thread's first message is made again without a thread that left", () =>
  atEveryStatement((nth) =>
    Effect.gen(function* () {
      yield* setUp;
      const engine = yield* OrchestratorV2;
      const sql = yield* SqlClient.SqlClient;
      const beside = yield* start("beside", { homeProfileId: personal });
      yield* engine.dispatch({ ...message(beside, "said", SECRET), creationSource: "web" });
      const fresh = ThreadId.make("fresh");
      const { exit, reached, stoodThen, stands } = yield* movedBefore(
        nth,
        beside,
        fresh,
        whileUnmoved(sql)((begunAt) =>
          Effect.gen(function* () {
            const gone = (yield* threadsElsewhere(sql, personal, [beside])).size > 0;
            const text = gone ? "Nothing from the other one" : yield* texts(beside);
            yield* engine.dispatch({
              type: "thread.create",
              commandId: CommandId.make("create-fresh"),
              threadId: fresh,
              projectId,
              homeProfileId: personal,
              title: "Fresh",
              modelSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              createdBy: "agent",
              creationSource: "mcp",
              wordsOf: { by: "automation", homeProfileId: personal, begunAt },
              initialMessage: {
                messageId: MessageId.make("first"),
                origin: { kind: "scheduled-task", title: "Task" },
                text,
                attachments: [],
                workspaceStrategy: { type: "root" },
              },
            });
          }),
        ),
      );
      assert.equal(exit._tag, "Success", `statement ${nth}`);
      assert.equal(stands, stoodThen ?? true, `statement ${nth}`);
      return reached;
    }).pipe(Effect.provide(layer)),
  ),
);

it.effect("stops after a few tries while threads keep moving", () =>
  Effect.gen(function* () {
    yield* setUp;
    const sql = yield* SqlClient.SqlClient;
    const engine = yield* OrchestratorV2;
    const mine = yield* start("mine");
    let builds = 0;
    const exit = yield* whileUnmoved(sql)((begunAt) =>
      Effect.gen(function* () {
        builds += 1;
        yield* move(mine, builds % 2 === 0 ? null : personal);
        yield* engine.dispatch({
          ...message(mine, `try-${builds}`, "text"),
          wordsOf: { by: "collected replies", begunAt },
        });
      }),
    ).pipe(Effect.exit);
    assert.equal(exit._tag, "Failure");
    assert.equal(builds, 3);
    assert.equal(yield* texts(mine), "");
  }).pipe(Effect.provide(layer)),
);

it.effect("counts what changes a profile, and nothing while there is only one", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* setUp;
    const groups = yield* Groups.GroupService;
    const engine = yield* OrchestratorV2;
    const counted = Effect.fnUntraced(function* <A, E, R>(work: Effect.Effect<A, E, R>) {
      const before = yield* moveCount(sql);
      yield* work;
      return (yield* moveCount(sql)) - before;
    });
    const mine = yield* start("mine", { homeProfileId: personal });
    assert.equal(yield* counted(start("new", { homeProfileId: personal })), 0);
    assert.equal(
      yield* counted(engine.dispatch({ ...message(mine, "m", "x"), creationSource: "web" })),
      0,
    );
    const [arc, goal, other] = [1, 2, 3].map((n) =>
      GroupId.make(`00000000-0000-4000-8000-00000000000${n}`),
    ) as [GroupId, GroupId, GroupId];
    let n = 0;
    const change = (...commands: ReadonlyArray<GroupCommand>) =>
      groups.dispatch({ commandId: CommandId.make(`g${++n}`), commands }, { kind: "user" });
    const create = (groupId: GroupId, rest: object) =>
      ({ type: "group.create", groupId, name: groupId, ...rest }) as GroupCommand;
    const arcIn = (groupId: GroupId, home: object) =>
      create(groupId, { kind: "initiative", homeProjectId: projectId, ...home });
    assert.equal(
      yield* counted(
        change(
          arcIn(arc, { homeProfileId: personal }),
          create(goal, { kind: "goal", parentId: arc }),
          arcIn(other, {}),
        ),
      ),
      0,
    );
    assert.equal(yield* counted(move(mine, null)), 1);
    assert.equal(
      yield* counted(
        change({ type: "group.move", groupId: goal, parentId: other } as GroupCommand),
      ),
      1,
    );
    assert.equal(yield* counted(sql`DELETE FROM profiles`), 2);
    assert.equal(yield* counted(move(mine, personal)), 0);
    assert.isDefined(environmentId);
  }).pipe(Effect.provide(layer)),
);
