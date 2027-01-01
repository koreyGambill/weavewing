import { assert, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as Sqlite from "../persistence/Sqlite.ts";
import { readDeletionScope } from "./deletionScope.ts";

const garden = ProjectId.make("garden");
const shed = ProjectId.make("shed");

const world = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  let minute = 0;
  const thread = Effect.fn("test.thread")(function* (
    name: string,
    project: ProjectId,
    made: {
      readonly sideChatOf?: string;
      readonly helperOf?: string;
      readonly deleted?: true;
    } = {},
  ) {
    const at = `2026-06-10T12:${String((minute += 1)).padStart(2, "0")}:00.000Z`;
    const parentThreadId = made.sideChatOf ?? made.helperOf ?? null;
    yield* sql`INSERT INTO orchestration_v2_projection_threads ${sql.insert({
      thread_id: name,
      project_id: project,
      title: name,
      default_provider: "codex",
      runtime_mode: "full-access",
      interaction_mode: "default",
      created_at: at,
      updated_at: at,
      deleted_at: made.deleted === undefined ? null : at,
      payload_json: JSON.stringify({
        lineage: {
          parentThreadId,
          relationshipToParent:
            made.helperOf !== undefined
              ? "subagent"
              : made.sideChatOf === undefined
                ? null
                : "fork",
          ...(made.sideChatOf === undefined ? {} : { sideChat: true }),
        },
      }),
    })}`;
    if (made.sideChatOf !== undefined)
      yield* sql`INSERT INTO orchestration_v2_projection_context_transfers ${sql.insert({
        context_transfer_id: `to:${name}`,
        source_thread_id: made.sideChatOf,
        target_thread_id: name,
        type: "fork",
        status: "consumed",
        updated_at: at,
        payload_json: "{}",
      })}`;
  });
  const read = readDeletionScope(sql);
  const parts = (target: Parameters<typeof read>[0]) =>
    Effect.map(read(target), ({ threads }) =>
      Object.fromEntries(threads.map(({ id, part }) => [id, part])),
    );
  return { thread, read, parts };
});

it.effect("leaves the side chats and helpers of a thread that was moved away", () =>
  Effect.gen(function* () {
    const { thread, parts } = yield* world;
    // The move takes the thread alone, and what belongs to it stays in the old project.
    yield* thread("moved", shed);
    yield* thread("its-chat", garden, { sideChatOf: "moved" });
    yield* thread("its-helper", garden, { helperOf: "moved" });
    yield* thread("helper-below", garden, { helperOf: "its-helper" });
    assert.deepEqual(yield* parts({ projectId: garden }), {});

    yield* thread("here", garden);
    yield* thread("chat", garden, { sideChatOf: "here" });
    yield* thread("helper", garden, { helperOf: "here" });
    yield* thread("helper-of-helper", garden, { helperOf: "helper" });
    yield* thread("gone", garden, { deleted: true });
    yield* thread("left-over", garden, { helperOf: "gone" });
    assert.deepEqual(yield* parts({ projectId: garden }), {
      here: "thread",
      chat: "side-chat",
      helper: "helper",
      "helper-of-helper": "helper",
      "left-over": "helper",
    });
    // Its new project takes the side chat along, as deleting the thread itself does.
    assert.deepEqual(yield* parts({ projectId: shed }), {
      moved: "thread",
      "its-chat": "side-chat",
    });
    assert.deepEqual(yield* parts({ threadId: ThreadId.make("moved") }), {
      moved: "thread",
      "its-chat": "side-chat",
    });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("stands for every side chat, but not for helpers, which agents start all the time", () =>
  Effect.gen(function* () {
    const { thread, read, parts } = yield* world;
    yield* thread("here", garden);
    yield* thread("chat", garden, { sideChatOf: "here" });
    const targets = [{ projectId: garden }, { threadId: ThreadId.make("here") }] as const;
    const confirmed = Effect.forEach(targets, (target) =>
      Effect.map(read(target), (scope) => scope.confirmed),
    );
    const first = yield* confirmed;
    assert.equal(first[0], first[1]);
    yield* thread("helper", garden, { helperOf: "here" });
    assert.deepEqual(yield* confirmed, first);
    yield* thread("earlier", garden, { sideChatOf: "chat" });
    const second = yield* confirmed;
    assert.notEqual(second[0], first[0]);
    assert.equal(second[0], second[1]);
    // Newest first, so that children come before their parents.
    assert.deepEqual(Object.keys(yield* parts(targets[1])), ["earlier", "chat", "here"]);
    assert.deepEqual(yield* parts({ threadId: ThreadId.make("nobody") }), {});
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);
