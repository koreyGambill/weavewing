import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  RunId,
  ThreadId,
  type OrchestrationV2Command,
  GroupId,
  type GroupCommand,
} from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { localCliIdentity } from "../mcp/McpInvocationContext.ts";
import * as Groups from "../orchestration-v2/groups/GroupService.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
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

it.effect("hides arcs, goals and folders of another profile from an agent", () =>
  Effect.gen(function* () {
    yield* setUp;
    const groups = yield* Groups.GroupService;
    const [arc, goal, folder, target] = [1, 2, 3, 4].map((n) =>
      GroupId.make(`00000000-0000-4000-8000-00000000000${n}`),
    ) as [GroupId, GroupId, GroupId, GroupId];
    const mine = yield* start("mine", { homeProfileId: personal });
    const other = yield* start("other");
    let count = 0;
    const dispatch = (commands: ReadonlyArray<GroupCommand>, thread?: ThreadId) =>
      groups.dispatch(
        { commandId: CommandId.make(`groups-${++count}`), commands },
        thread === undefined
          ? { kind: "user" }
          : { kind: "thread", environmentId, threadId: thread },
      );
    const create = (groupId: GroupId, rest: object) =>
      ({ type: "group.create", groupId, name: "Harbour", ...rest }) as GroupCommand;
    yield* dispatch([
      create(arc, { kind: "initiative", homeProjectId: projectId, homeProfileId: personal }),
      create(goal, { kind: "goal", parentId: arc }),
      create(folder, { homeProjectId: projectId }),
      { type: "membership.add", groupId: arc, threadId: mine },
    ]);
    const seen = Effect.map(groups.list(), (list) => list.groups.map(({ id }) => id).toSorted());
    assert.deepEqual(yield* seen, [arc, goal, folder]);
    assert.deepEqual(yield* seen.pipe(as({ thread: mine })), [arc, goal]);
    assert.deepEqual(yield* seen.pipe(as({ thread: other })), [folder]);
    assert.deepEqual(yield* seen.pipe(as({ postingIdentity: "someone" })), [folder]);
    const { memberships } = yield* groups.list().pipe(as({ thread: other }));
    assert.deepEqual(memberships, []);

    // Every way to name one of them says that there is none.
    assert.isUndefined(yield* groups.goal(goal).pipe(as({ thread: other })));
    assert.isDefined(yield* groups.goal(goal).pipe(as({ thread: mine })));
    const refusals = [
      groups.history({ initiativeId: arc }),
      groups.reviews(goal),
      groups.validateGoalAssignment(goal),
      dispatch([{ type: "group.set-notes", groupId: goal, notes: "Changed" }], other),
      dispatch([create(target, { kind: "goal", parentId: arc })], other),
      dispatch([{ type: "group.move", groupId: folder, parentId: arc }], other),
    ];
    for (const refused of refusals)
      assert.equal(
        (yield* Effect.flip(refused.pipe(as({ thread: other })))).reason,
        "group-not-found",
      );
    // Nor can an agent bring a thread of another profile into its own arc.
    assert.equal(
      (yield* Effect.flip(
        dispatch([{ type: "membership.add", groupId: arc, threadId: other }], mine).pipe(
          as({ thread: mine }),
        ),
      )).reason,
      "thread-not-found",
    );
    yield* dispatch([{ type: "group.set-notes", groupId: goal, notes: "Mine" }], mine).pipe(
      as({ thread: mine }),
    );
    assert.equal((yield* groups.goal(goal))?.notes, "Mine");
  }).pipe(Effect.provide(layer)),
);
