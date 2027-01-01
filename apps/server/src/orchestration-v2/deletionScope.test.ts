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
  const lend = (source: string, target: string) =>
    sql`INSERT INTO orchestration_v2_projection_context_transfers ${sql.insert({
      context_transfer_id: `${source}:${target}`,
      source_thread_id: source,
      target_thread_id: target,
      type: "fork",
      status: "consumed",
      updated_at: "2026-06-10T12:00:00.000Z",
      payload_json: "{}",
    })}`;
  const thread = Effect.fn("test.thread")(function* (
    name: string,
    project: ProjectId,
    made: {
      readonly sideChatOf?: string;
      readonly helperOf?: string;
      readonly forkOf?: string;
      readonly deleted?: true;
      readonly minute?: number;
    } = {},
  ) {
    const at = `2026-06-10T12:${String(made.minute ?? (minute += 1)).padStart(2, "0")}:00.000Z`;
    const source = made.sideChatOf ?? made.forkOf;
    const parentThreadId = source ?? made.helperOf ?? null;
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
            made.helperOf !== undefined ? "subagent" : source === undefined ? null : "fork",
          ...(made.sideChatOf === undefined ? {} : { sideChat: true }),
        },
      }),
    })}`;
    if (source !== undefined) yield* lend(source, name);
  });
  const read = readDeletionScope(sql);
  const parts = (target: Parameters<typeof read>[0]) =>
    Effect.map(read(target), ({ threads }) =>
      Object.fromEntries(threads.map(({ id, part }) => [id, part])),
    );
  return { thread, read, parts, lend };
});

it.effect("leaves the side chats and helpers of a thread that was moved away", () =>
  Effect.gen(function* () {
    const { thread, parts } = yield* world;
    // Moves of earlier versions took the thread alone and left these in the old project.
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
    assert.deepEqual(Object.keys(yield* parts(targets[1])), ["earlier", "chat", "here"]);
    assert.deepEqual(yield* parts({ threadId: ThreadId.make("nobody") }), {});
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect.each([
  ["at the same moment", () => 1],
  ["after a clock that ran backwards", (age: number) => 50 - age],
  ["one after another", (age: number) => age],
] as const)("puts children before their parents, made %s", ([, minuteOf]) =>
  Effect.gen(function* () {
    const { thread, read, lend } = yield* world;
    // Ids that sort from parent to child and from child to parent, so neither hides a mistake.
    const made = [
      ["m-root", {}],
      ["a-chat", { sideChatOf: "m-root" }],
      ["z-chat-below", { sideChatOf: "a-chat" }],
      ["z-helper", { helperOf: "m-root" }],
      ["a-helper-below", { helperOf: "z-helper" }],
      ["z-fork", { forkOf: "m-root" }],
      // Gone already, but the next one shows its pages and those of the root.
      ["between", { forkOf: "z-fork", deleted: true }],
      ["a-fork-below", { forkOf: "between" }],
      // Subagents have no transfer, so only their parent is known.
      ["gone-helper", { helperOf: "m-root", deleted: true }],
      ["gone-below", { helperOf: "gone-helper", deleted: true }],
      ["z-under-gone", { helperOf: "gone-below" }],
      // This one's conversation went to a subagent of another thread. Only the transfer knows it.
      ["m-lender", {}],
    ] as const;
    for (const [age, [name, relation]] of made.entries())
      yield* thread(name, garden, { ...relation, minute: minuteOf(age) });
    yield* lend("m-lender", "z-helper");
    const inProject = (yield* read({ projectId: garden })).threads.map(({ id }) => String(id));
    assert.lengthOf(inProject, made.length - 3);
    const inThread = (yield* read({ threadId: ThreadId.make("m-root") })).threads.map(({ id }) =>
      String(id),
    );
    assert.deepEqual(inThread, ["z-chat-below", "a-chat", "m-root"]);
    for (const [child, parent] of [
      ["a-chat", "m-root"],
      ["z-chat-below", "a-chat"],
      ["z-helper", "m-root"],
      ["a-helper-below", "z-helper"],
      ["z-fork", "m-root"],
      ["a-fork-below", "z-fork"],
      ["z-under-gone", "m-root"],
      ["z-helper", "m-lender"],
    ] as const)
      assert.isBelow(inProject.indexOf(child), inProject.indexOf(parent), `${child}, ${parent}`);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("finds an order even if threads name each other", () =>
  Effect.gen(function* () {
    const { thread, read } = yield* world;
    yield* thread("one", garden, { forkOf: "two" });
    yield* thread("two", garden, { forkOf: "one" });
    assert.lengthOf((yield* read({ projectId: garden })).threads, 2);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);
