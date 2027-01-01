import { assert, it, vi } from "@effect/vitest";
import {
  CommandId,
  EventId,
  ProjectId,
  RunId,
  ThreadId,
  type OrchestrationV2DomainEvent,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { TestClock } from "effect/testing";

import {
  layer,
  modelSelection,
  instanceId,
  personal,
  projectId as garden,
  setUp,
  start,
} from "../profiles/profiles.testkit.ts";
import { EventSinkV2 } from "./EventSink.ts";
import { OrchestratorV2, OrchestratorWorkspaceSelectionRejectedError } from "./Orchestrator.ts";
import { ThreadCommandExecutor } from "./ThreadCommandExecutor.ts";

const shed = ProjectId.make("shed");
const gone = ProjectId.make("gone");
const mine = ThreadId.make("mine");

/** A thread in the garden with everything that can hang below it. */
const world = Effect.gen(function* () {
  yield* setUp;
  const sql = yield* SqlClient.SqlClient;
  const sink = yield* EventSinkV2;
  const orchestrator = yield* OrchestratorV2;
  for (const id of [shed, gone])
    yield* sql`INSERT INTO projection_projects ${sql.insert({
      project_id: id,
      title: id,
      workspace_root: `/workspace/${id}`,
      scripts_json: "[]",
      created_at: "2026-06-10T12:00:00.000Z",
      updated_at: "2026-06-10T12:00:00.000Z",
      deleted_at: null,
    })}`;
  yield* start(mine, { homeProfileId: personal });
  const threadOf = (id: string) =>
    Effect.map(orchestrator.getThreadProjection(ThreadId.make(id)), ({ thread }) => thread);
  const write = (name: string, event: Record<string, unknown>) =>
    Effect.gen(function* () {
      const id = EventId.make(name);
      const occurredAt = yield* DateTime.now;
      yield* sink.write({
        commandId: CommandId.make(name),
        events: [
          {
            id,
            providerInstanceId: instanceId,
            occurredAt,
            ...event,
          } as OrchestrationV2DomainEvent,
        ],
      });
    });
  const below = Effect.fn("test.below")(function* (
    name: string,
    kind: "side-chat" | "helper" | "fork",
    at: {
      readonly parent?: string;
      readonly project?: ProjectId;
      readonly folder?: string;
      readonly deleted?: true;
    } = {},
  ) {
    const thread = {
      ...(yield* threadOf(mine)),
      id: ThreadId.make(name),
      title: name,
      projectId: at.project ?? garden,
      worktreePath: at.folder ?? null,
      branch: at.folder === undefined ? null : "own",
      deletedAt: at.deleted === undefined ? null : yield* DateTime.now,
      lineage: {
        parentThreadId: ThreadId.make(at.parent ?? mine),
        relationshipToParent: kind === "helper" ? ("subagent" as const) : ("fork" as const),
        rootThreadId: mine,
        ...(kind === "side-chat" ? { sideChat: true } : {}),
      },
    };
    yield* write(`made:${name}`, { type: "thread.created", threadId: thread.id, payload: thread });
  });
  const run = (name: string, status: "running" | "completed") =>
    Effect.gen(function* () {
      const threadId = ThreadId.make(name);
      const now = yield* DateTime.now;
      const id = RunId.make(`run:${name}`);
      yield* write(`${status}:${name}`, {
        type: "run.updated",
        threadId,
        runId: id,
        payload: {
          id,
          threadId,
          ordinal: 1,
          providerInstanceId: instanceId,
          modelSelection,
          providerThreadId: null,
          userMessageId: `message:${name}`,
          rootNodeId: null,
          activeAttemptId: null,
          status,
          requestedAt: now,
          startedAt: now,
          completedAt: status === "completed" ? now : null,
          checkpointId: null,
          contextHandoffId: null,
        },
      });
    });
  const move = (
    commandId: string,
    projectId = shed,
    worktreePath: string | null = null,
    from: string | null = null,
  ) =>
    orchestrator.dispatch({
      type: "thread.workspace.select",
      commandId: CommandId.make(commandId),
      threadId: mine,
      expected: { worktreePath: from, xwingEnvironmentId: null },
      worktreePath,
      branch: null,
      developmentEnvironment: null,
      projectId,
    });
  /** Each thread with its project and folder. */
  const places = (...names: ReadonlyArray<string>) =>
    Effect.map(
      Effect.forEach(names, (name) =>
        Effect.map(
          threadOf(name),
          (thread) => [name, [thread.projectId, thread.worktreePath]] as const,
        ),
      ),
      Object.fromEntries,
    );
  return { sql, below, run, move, places, threadOf };
});

it.effect(
  "takes side chats and helpers along to another project, and leaves their own folders",
  () =>
    Effect.gen(function* () {
      const { sql, below, move, places, threadOf } = yield* world;
      yield* below("chat", "side-chat");
      yield* below("helper", "helper");
      yield* below("helper-below", "helper", { parent: "helper" });
      yield* below("in-worktree", "helper", { folder: "/worktrees/own" });
      yield* below("stranded", "side-chat", { project: gone });
      yield* sql`UPDATE projection_projects SET deleted_at = '2026-06-10T12:00:00.000Z' WHERE project_id = ${gone}`;
      const before = yield* threadOf("chat");
      yield* TestClock.adjust("1 hour");

      const { storedEvents } = yield* move("go", shed, "/workspace/shed/beds");
      assert.deepEqual(
        yield* places(mine, "chat", "helper", "helper-below", "in-worktree", "stranded"),
        {
          mine: [shed, "/workspace/shed/beds"],
          chat: [shed, "/workspace/shed/beds"],
          helper: [shed, "/workspace/shed/beds"],
          "helper-below": [shed, "/workspace/shed/beds"],
          "in-worktree": [shed, "/worktrees/own"],
          stranded: [shed, "/workspace/shed/beds"],
        },
      );
      assert.equal((yield* threadOf("in-worktree")).branch, "own");
      assert.equal(storedEvents.length, 6);
      // They did nothing themselves, so lists keep their order.
      assert.deepEqual((yield* threadOf("chat")).updatedAt, before.updatedAt);
      assert.deepEqual(
        (yield* move("go", shed, "/workspace/shed/beds")).storedEvents,
        storedEvents,
      );
    }).pipe(Effect.provide(layer)),
);

it.effect("compares folders, not whether a thread names its project's folder", () =>
  Effect.gen(function* () {
    const { below, move, places } = yield* world;
    yield* below("named", "helper", { folder: "/workspace/project" });
    yield* below("unnamed", "helper");
    yield* move("to-worktree", garden, "/worktrees/mine");
    yield* move("go", shed, "/workspace/shed/beds", "/worktrees/mine");
    assert.deepEqual(yield* places(mine, "named", "unnamed"), {
      mine: [shed, "/workspace/shed/beds"],
      // Both worked in the old project's folder, and the thread didn't.
      named: [shed, "/workspace/project"],
      unnamed: [shed, "/workspace/project"],
    });
  }).pipe(Effect.provide(layer)),
);

it.effect("leaves forks, deleted ones and what somebody put elsewhere", () =>
  Effect.gen(function* () {
    const { sql, below, run, move, places, threadOf } = yield* world;
    yield* below("fork", "fork");
    yield* below("chat-of-fork", "side-chat", { parent: "fork" });
    yield* below("deleted", "helper", { deleted: true });
    yield* below("placed", "helper", { project: ProjectId.make("barn") });
    yield* sql`INSERT INTO projection_projects ${sql.insert({
      project_id: "barn",
      title: "barn",
      workspace_root: "/workspace/barn",
      scripts_json: "[]",
      created_at: "2026-06-10T12:00:00.000Z",
      updated_at: "2026-06-10T12:00:00.000Z",
      deleted_at: null,
    })}`;
    yield* below("below-placed", "helper", { parent: "placed" });
    // Moved to the first profile, whose agents must not learn of the new folder.
    yield* below("other-profile", "helper");
    yield* sql`UPDATE orchestration_v2_projection_threads
      SET payload_json = json_remove(payload_json, '$.homeProfileId')
      WHERE thread_id = 'other-profile'`;
    yield* below("below-other", "helper", { parent: "other-profile" });
    yield* below("chat", "side-chat");
    // What stays behind can't hold up the move either.
    yield* run("other-profile", "running");

    yield* move("go");
    assert.deepEqual(yield* places("fork", "chat-of-fork", "deleted", "placed", "below-placed"), {
      fork: [garden, null],
      "chat-of-fork": [garden, null],
      deleted: [garden, null],
      placed: ["barn", null],
      "below-placed": [garden, null],
    });
    assert.deepEqual(yield* places("other-profile", "below-other", "chat"), {
      "other-profile": [garden, null],
      "below-other": [garden, null],
      chat: [shed, null],
    });
    // No profile changes: the thread and its side chat stay in the one they were in.
    assert.equal((yield* threadOf(mine)).homeProfileId, personal);
    assert.equal((yield* threadOf("chat")).homeProfileId, personal);
    assert.isUndefined((yield* threadOf("other-profile")).homeProfileId);
  }).pipe(Effect.provide(layer)),
);

it.effect("moves nothing while one that goes along still works", () =>
  Effect.gen(function* () {
    const { below, run, move, places } = yield* world;
    yield* below("chat", "side-chat");
    yield* below("helper", "helper", { folder: "/worktrees/own" });
    yield* below("helper-below", "helper", { parent: "helper" });
    yield* run("helper-below", "running");
    const error = yield* Effect.flip(move("busy"));
    assert.instanceOf(error, OrchestratorWorkspaceSelectionRejectedError);
    assert.deepEqual(
      [error.reason, error.threadId, error.alongWith],
      ["work-in-progress", ThreadId.make("helper-below"), mine],
    );
    assert.deepEqual(yield* places(mine, "chat", "helper", "helper-below"), {
      mine: [garden, null],
      chat: [garden, null],
      helper: [garden, "/worktrees/own"],
      "helper-below": [garden, null],
    });
    yield* run("helper-below", "completed");
    yield* move("again");
    assert.deepEqual(yield* places("helper", "helper-below"), {
      helper: [shed, "/worktrees/own"],
      "helper-below": [shed, null],
    });
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "moves nothing when a helper starts another one meanwhile, rather than leave it behind",
  () =>
    Effect.gen(function* () {
      const { below, move, places } = yield* world;
      const locks = yield* ThreadCommandExecutor;
      yield* below("helper", "helper");
      // The helper gets its turn after the move read what goes along, and before the move locks it.
      const withLock = locks.withLock;
      let started = false;
      const startLate: typeof withLock = (id, effect) => {
        if (id !== "helper" || started) return withLock(id, effect);
        started = true;
        return below("late", "helper", { parent: "helper" }).pipe(
          Effect.orDie,
          Effect.andThen(withLock(id, effect)),
        );
      };
      using _lock = vi.spyOn(locks, "withLock").mockImplementation(startLate);
      const error = yield* Effect.flip(move("race"));
      assert.isTrue(started);
      assert.instanceOf(error, OrchestratorWorkspaceSelectionRejectedError);
      assert.deepEqual([error.reason, error.threadId], ["work-in-progress", ThreadId.make("late")]);
      assert.deepEqual(yield* places(mine, "helper", "late"), {
        mine: [garden, null],
        helper: [garden, null],
        late: [garden, null],
      });
      yield* move("again");
      assert.deepEqual(yield* places(mine, "helper", "late"), {
        mine: [shed, null],
        helper: [shed, null],
        late: [shed, null],
      });
    }).pipe(Effect.provide(layer)),
);
