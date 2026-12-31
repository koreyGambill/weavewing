import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { EventId, MessageId, type ThreadId } from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadReplies from "../orchestration-v2/ThreadReplies.ts";
import { actingFor, backgroundCaller, theUser } from "./callerHome.ts";
import { caller, hidden, makeLayer, peer, SECRET, seed } from "./twoProfiles.testkit.ts";

// Replies between threads, over the real services and a database that holds two profiles.

const world = <A, E>(
  work: Effect.Effect<A, E, Effect.Services<ReturnType<typeof steps>> | SqlClient.SqlClient>,
) =>
  Effect.gen(function* () {
    const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
      prefix: "weave-replies-",
    });
    return yield* seed(root).pipe(Effect.andThen(work), Effect.provide(makeLayer(root)));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

/** `peer` asked `hidden`, whose first message stands for the question. */
const steps = Effect.fnUntraced(function* () {
  const sql = yield* SqlClient.SqlClient;
  const sink = yield* EventSink.EventSinkV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const question = MessageId.make(`said:${hidden}`);
  yield* sql`INSERT INTO thread_reply_requests ${sql.insert({
    message_id: question,
    sender_thread_id: peer,
    target_thread_id: hidden,
    created_at: "2026-12-29T09:00:00.000Z",
  })}`;
  return {
    replies: yield* ThreadReplies.ThreadReplies,
    question,
    /** Moves the asked thread to the first profile. */
    move: sql`UPDATE orchestration_v2_projection_threads
      SET payload_json = json_remove(payload_json, '$.homeProfileId') WHERE thread_id = ${hidden}`,
    /** The asked thread's turn says this and ends. */
    end: Effect.fnUntraced(function* (text: string) {
      const now = yield* DateTime.now;
      const { runs, messages } = yield* threads.getThreadRecords(hidden, ["runs", "messages"]);
      const run = runs[0]!;
      const write = (event: object) =>
        sink.write({
          events: [{ threadId: hidden, runId: run.id, occurredAt: now, ...event } as never],
        });
      yield* write({
        id: EventId.make("answer"),
        type: "message.updated",
        payload: {
          ...messages.find(({ id }) => id === question)!,
          id: MessageId.make("answer"),
          role: "assistant",
          createdBy: "agent",
          text,
        },
      });
      yield* write({
        id: EventId.make("ended"),
        type: "run.updated",
        payload: { ...run, status: "completed", startedAt: now, completedAt: now },
      });
    }, actingFor(theUser)),
    /** What the thread hears next. */
    heard: (threadId: ThreadId) =>
      sink.stream({ threadId, eventType: "message.updated" }).pipe(
        Stream.filter(
          ({ event }) =>
            event.type === "message.updated" && event.payload.notification !== undefined,
        ),
        Stream.runHead,
        Effect.timeout("10 seconds"),
        Effect.map((found) => JSON.stringify(Option.getOrThrow(found))),
      ),
  };
});

it.live("passes on a reply that was owed when the server stopped", () =>
  world(
    Effect.gen(function* () {
      const { replies, end, heard } = yield* steps();
      yield* backgroundCaller(replies.start());
      yield* end(`The answer, ${SECRET}`);
      assert.include(yield* heard(peer), `The answer, ${SECRET}`);
    }).pipe(Effect.scoped),
  ),
);

it.live("tells the asker that no reply comes once the asked thread has moved", () =>
  world(
    Effect.gen(function* () {
      const { replies, question, move, end, heard } = yield* steps();
      yield* move;
      yield* replies.followCommitted(question).pipe(actingFor({ threadId: peer }));
      yield* end("The office answer");
      const told = yield* heard(peer);
      assert.include(told, "No reply will come");
      assert.notInclude(told, "The office answer");
    }),
  ),
);

it.live("names no thread of another profile in the note about a question to several", () =>
  world(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* (yield* ThreadReplies.ThreadReplies)
        .askThreads({
          threadId: peer,
          threadIds: [caller, hidden],
          text: "Are you done?",
          requestId: "question",
        } as never)
        .pipe(actingFor(theUser));
      const notes = JSON.stringify(
        yield* sql`SELECT payload_json FROM orchestration_v2_projection_turn_items
          WHERE thread_id = ${peer} AND turn_item_id LIKE 'thread-ask:%'`,
      );
      assert.include(notes, "A thread");
      assert.include(notes, SECRET);
      assert.notInclude(notes, "Office thread");
    }),
  ),
);
