import {
  EnvironmentId,
  MessageId,
  type OrchestrationV2Command,
  type OrchestrationV2Run,
  type OrchestrationV2StoredEvent,
  ProjectId,
  RunId,
  ThreadId,
} from "@weave/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import * as TestClock from "effect/testing/TestClock";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as ThreadReplies from "./ThreadReplies.ts";

type Dispatch = Extract<OrchestrationV2Command, { type: "message.dispatch" }>;

const lead = ThreadId.make("thread:lead");
const projectId = ProjectId.make("project:ask");
const [builder, tester, writer] = ["builder", "tester", "writer"].map((name) =>
  ThreadId.make(`thread:${name}`),
) as [ThreadId, ThreadId, ThreadId];
const ask = "ask-1";
const collection = ThreadReplies.collectionId(lead, ask);
const runOf = (threadId: ThreadId) => RunId.make(`run:${threadId}`);

/** Threads whose turns end when the test says so, and what reaches the lead. */
const makeWorld = Effect.gen(function* () {
  const ends = new Map<ThreadId, Deferred.Deferred<OrchestrationV2Run>>();
  for (const id of [builder, tester, writer])
    ends.set(id, yield* Deferred.make<OrchestrationV2Run>());
  return {
    ends,
    answers: new Map<ThreadId, string>(),
    delivered: yield* Queue.unbounded<Dispatch>(),
    /** Each lookup of the request in its thread: one before its turn is awaited, one after. */
    located: yield* Queue.unbounded<ThreadId>(),
    sent: [] as Array<ThreadManagement.ThreadManagementSendInput>,
    refuses: undefined as ThreadId | undefined,
    /** Holds a send to this thread until the test lets go. */
    holds: undefined as
      | {
          readonly threadId: ThreadId;
          readonly reached: Deferred.Deferred<void>;
          readonly release: Deferred.Deferred<void>;
        }
      | undefined,
    receipts: new Map<string, "accepted" | "rejected">(),
    lead: { archivedAt: null as string | null, deletedAt: null as string | null },
    leadEvents: yield* PubSub.unbounded<OrchestrationV2StoredEvent>(),
    watched: yield* Queue.unbounded<void>(),
    end: (id: ThreadId, status: OrchestrationV2Run["status"] = "completed") =>
      Deferred.succeed(ends.get(id)!, { id: runOf(id), status } as OrchestrationV2Run),
  };
});
type World = Effect.Success<typeof makeWorld>;

const request = (threadId: ThreadId, of = collection, collector = lead) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO thread_reply_requests (message_id, sender_thread_id, target_thread_id, created_at)
      VALUES (${ThreadReplies.collectedMessageId(of, threadId)}, ${collector}, ${threadId}, '2026-12-26T00:00:00Z')
    `;
  });

const threadsFor = (world: World, sql: SqlClient.SqlClient) =>
  Layer.mock(ThreadManagement.ThreadManagementService)({
    getThreadShell: (threadId) =>
      Effect.succeed({
        id: threadId,
        projectId,
        title: threadId.slice("thread:".length),
        deletedAt: null,
        archivedAt: null,
        pendingRuntimeRequest: threadId === writer ? { kind: "user_input" } : null,
      } as never),
    getThreadRecords: ((
      threadId: ThreadId,
      _fields: unknown,
      filter?: { readonly messageIds?: ReadonlyArray<MessageId> },
    ) =>
      (filter?.messageIds === undefined ? Effect.void : Queue.offer(world.located, threadId)).pipe(
        Effect.as({
          thread: {
            id: threadId,
            projectId,
            title: threadId.slice("thread:".length),
            deletedAt: null,
            archivedAt: null,
            ...(threadId === lead ? world.lead : {}),
          },
          messages: [
            ...(filter?.messageIds ?? []).map((id) => ({
              id,
              runId: runOf(threadId),
              role: "user",
              text: "Are you done?",
            })),
            {
              id: MessageId.make(`message:answer:${threadId}`),
              runId: runOf(threadId),
              role: "assistant",
              text: world.answers.get(threadId) ?? "Ready.",
              createdAt: DateTime.makeUnsafe(1),
              updatedAt: DateTime.makeUnsafe(1),
            },
          ],
          turnItems: [],
          providerTurns: [],
        }),
      )) as never,
    waitForThread: ({ threadId }) =>
      Deferred.await(world.ends.get(threadId)!).pipe(
        Effect.map((run) => ({ threadId, run, timedOut: false })),
      ),
    sendToThread: (input) =>
      Effect.gen(function* () {
        if (input.threadId === world.refuses) {
          world.receipts.set(input.commandId, "rejected");
          return yield* new ThreadManagement.ThreadManagementThreadArchivedError({
            threadId: input.threadId,
          });
        }
        if (input.threadId === world.holds?.threadId) {
          yield* Deferred.succeed(world.holds.reached, undefined);
          yield* Deferred.await(world.holds.release);
        }
        if (world.receipts.has(input.commandId)) return {} as never;
        world.receipts.set(input.commandId, "accepted");
        world.sent.push(input);
        yield* sql`
          INSERT INTO thread_reply_requests (message_id, sender_thread_id, target_thread_id, created_at)
          VALUES (${input.messageId}, ${input.replyThreadId!}, ${input.threadId}, '2026-12-26T00:00:00Z')
        `.pipe(Effect.orDie);
        return {} as never;
      }),
    hasReceipt: (commandId) => Effect.sync(() => world.receipts.has(commandId)),
    commandAccepted: (commandId) => Effect.sync(() => world.receipts.get(commandId) === "accepted"),
    getThreadEventSequence: () => Effect.succeed(0),
    streamStoredEventsFrom: () =>
      Stream.unwrap(
        PubSub.subscribe(world.leadEvents).pipe(
          Effect.tap(() => Queue.offer(world.watched, undefined)),
          Effect.map((events) => Stream.fromSubscription(events)),
        ),
      ),
    dispatch: (command) =>
      Queue.offer(world.delivered, command as Dispatch).pipe(Effect.as({ sequence: 1 } as never)),
  });

/** One server lifetime over the test's database. */
const serve = <A, E>(
  world: World,
  use: (
    replies: ThreadReplies.ThreadReplies["Service"],
  ) => Effect.Effect<A, E, Scope.Scope | SqlClient.SqlClient>,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const scope = yield* Scope.make();
    const context = yield* Layer.buildWithScope(
      ThreadReplies.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            threadsFor(world, sql),
            Layer.mock(ServerEnvironment.ServerEnvironment)({
              getEnvironmentId: Effect.succeed(EnvironmentId.make("environment:ask")),
            }),
            EffectOutbox.layer,
            Layer.mock(PeerMcpClient.PeerMcpClient)({}),
          ),
        ),
      ),
      scope,
    );
    return yield* use(Context.get(context, ThreadReplies.ThreadReplies)).pipe(
      Effect.provideService(Scope.Scope, scope),
      Effect.ensuring(Scope.close(scope, Exit.void)),
    );
  }).pipe(Effect.provideService(ThreadReplies.ReplyRetrySchedule, Schedule.recurs(0)));

const open = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return (yield* sql<{ readonly target_thread_id: string }>`
    SELECT target_thread_id FROM thread_reply_requests
    WHERE delivered_at IS NULL ORDER BY message_id
  `).map((row) => row.target_thread_id);
});

describe("a question to several threads", () => {
  it.effect("wakes the sender once with every reply", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      world.answers.set(builder, "Built it.\nAll green.");
      yield* request(builder);
      yield* request(tester);
      yield* request(writer);
      yield* serve(world, (replies) =>
        Effect.gen(function* () {
          yield* replies.followCollection({ collection, collector: lead });
          yield* world.end(writer, "failed");
          yield* world.end(builder);
          yield* world.end(tester);
          const message = yield* Queue.take(world.delivered);
          expect(message.threadId).toBe(lead);
          expect(message.text).toContain("Replies from 3 of 3 threads");
          expect(message.text).toContain("> Built it.\n> All green.");
          expect(message.notification?.source).toMatchObject({
            kind: "thread_replies",
            replies: expect.arrayContaining([
              { threadId: builder, title: "builder", text: "Built it.\nAll green." },
              { threadId: writer, title: "writer", text: "", note: "failed before it answered." },
            ]),
            waitingFor: [],
          });
          expect(message.text).toMatch(/writer \(thread thread:writer\) failed/);
          expect(message.dispatchMode).toEqual({ type: "queue_after_active" });
        }),
      );
      expect(yield* Queue.size(world.delivered)).toBe(0);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("passes on what is there after five minutes and the rest when it comes", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* request(builder);
      yield* request(tester);
      yield* serve(world, (replies) =>
        Effect.gen(function* () {
          yield* replies.followCollection({ collection, collector: lead });
          yield* Queue.takeN(world.located, 2);
          yield* world.end(builder);
          expect(yield* Queue.take(world.located)).toBe(builder);
          yield* TestClock.adjust(ThreadReplies.COLLECT_MS - 1);
          expect(yield* Queue.size(world.delivered)).toBe(0);
          yield* TestClock.adjust(1);
          const early = yield* Queue.take(world.delivered);
          expect(early.text).toContain("Replies from 1 of 2 threads");
          expect(early.text).toContain("Not answered yet: tester.");
          expect(early.notification?.source).toMatchObject({
            waitingFor: [{ threadId: tester, title: "tester" }],
          });

          yield* world.end(tester);
          const late = yield* Queue.take(world.delivered);
          expect(late.text).toContain("tester (thread thread:tester) answered");
          expect(late.text).not.toContain("builder");
          expect(late.messageId).not.toBe(early.messageId);
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("does not repeat a reply after a stop between sending and recording it", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const world = yield* makeWorld;
      yield* request(builder);
      yield* request(tester);
      const replies = JSON.stringify({
        notification: {
          source: { kind: "thread_replies", ask: collection, replies: [{ threadId: builder }] },
        },
      });
      yield* sql`
        INSERT INTO orchestration_v2_projection_messages
          (message_id, thread_id, role, streaming, created_at, updated_at, payload_json)
        VALUES ('message:sent', ${lead}, 'user', 0, '2026-12-26T00:00:00Z', '2026-12-26T00:00:00Z', ${replies})
      `;
      yield* world.end(builder);
      yield* world.end(tester);
      yield* serve(world, (replies) =>
        Effect.gen(function* () {
          yield* replies.start();
          const message = yield* Queue.take(world.delivered);
          expect(message.text).toContain("tester (thread");
          expect(message.text).not.toContain("builder (thread");
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("sends the user's own words and names a thread that could not take them", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      world.refuses = tester;
      yield* serve(world, (replies) =>
        Effect.gen(function* () {
          const result = yield* replies.askThreads({
            threadId: lead,
            threadIds: [builder, tester, builder, lead, writer],
            text: "Are you done?",
            requestId: ask,
          });
          expect(result).toEqual({
            sentThreadIds: [builder, writer],
            failedThreadIds: [tester],
          });
          expect(world.sent.map(({ origin, createdBy }) => [origin.kind, createdBy])).toEqual([
            ["user", "user"],
            ["user", "user"],
          ]);
          expect(world.sent.every(({ senderThreadId }) => senderThreadId === undefined)).toBe(true);
          // The writer waits for the user, so the message waits for the user's answer.
          expect(world.sent.map(({ mode }) => mode)).toEqual(["auto", "queue"]);
          expect(yield* open).toEqual([builder, writer]);
          const { messageId } = world.sent[0]!;
          const owed = (collector: ThreadId, target: ThreadId) =>
            replies.collects({ messageId, collector, target });
          expect(yield* owed(lead, builder)).toBe(true);
          expect(yield* owed(tester, builder)).toBe(false);
          expect(yield* owed(lead, writer)).toBe(false);
          expect(world.sent[0]).toMatchObject(
            ThreadManagement.clientMessageAuthor({ kind: "user" }, "web"),
          );
          yield* world.end(builder);
          yield* world.end(writer);
          expect((yield* Queue.take(world.delivered)).text).toContain(
            "Replies from 2 of 2 threads",
          );
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("keeps two questions apart, however alike their ids are", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      const longer = ThreadReplies.collectionId(lead, `${ask}:1`);
      const elsewhere = ThreadReplies.collectionId(tester, ask);
      expect(new Set([collection, longer, elsewhere]).size).toBe(3);
      yield* request(builder);
      yield* request(tester, longer);
      yield* request(writer, elsewhere, tester);
      yield* serve(world, (replies) =>
        Effect.gen(function* () {
          yield* replies.start();
          yield* world.end(builder);
          const first = yield* Queue.take(world.delivered);
          expect(first.threadId).toBe(lead);
          expect(first.text).toContain("Replies from 1 of 1 threads");
          expect(first.text).toContain("builder (thread");
          yield* world.end(writer);
          const other = yield* Queue.take(world.delivered);
          expect(other.threadId).toBe(tester);
          expect(other.text).toContain("writer (thread");
        }),
      );
      expect(yield* open).toEqual([tester]);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("a second try reaches only who was missed, and its reply is collected too", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      const input = {
        threadId: lead,
        threadIds: [builder, tester],
        text: "Are you done?",
        requestId: ask,
      };
      world.refuses = builder;
      yield* serve(world, (replies) =>
        Effect.gen(function* () {
          expect(yield* replies.askThreads(input)).toEqual({
            sentThreadIds: [tester],
            failedThreadIds: [builder],
          });
          world.refuses = undefined;
          expect(yield* replies.askThreads({ ...input, threadIds: [builder] })).toEqual({
            sentThreadIds: [builder],
            failedThreadIds: [],
          });
          yield* replies.askThreads(input);
          expect(world.sent.map(({ threadId }) => threadId)).toEqual([tester, builder]);
          yield* world.end(tester);
          yield* world.end(builder);
          expect((yield* Queue.take(world.delivered)).text).toContain(
            "Replies from 2 of 2 threads",
          );
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("follows what was sent when the sender goes away in between", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      const reached = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      world.holds = { threadId: tester, reached, release };
      yield* serve(world, (replies) =>
        Effect.gen(function* () {
          const asking = yield* Effect.forkChild(
            replies.askThreads({
              threadId: lead,
              threadIds: [builder, tester, writer],
              text: "Are you done?",
              requestId: ask,
            }),
          );
          yield* Deferred.await(reached);
          const stopping = yield* Effect.forkChild(Fiber.interrupt(asking), {
            startImmediately: true,
          });
          yield* Deferred.succeed(release, undefined);
          yield* Fiber.join(stopping);
          expect(world.sent.map(({ threadId }) => threadId)).toEqual([builder, tester]);
          yield* world.end(builder);
          yield* world.end(tester);
          expect((yield* Queue.take(world.delivered)).text).toContain(
            "Replies from 2 of 2 threads",
          );
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("keeps replies for an archived thread until it is opened again", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      world.lead.archivedAt = "archived";
      yield* request(builder);
      yield* world.end(builder);
      yield* serve(world, (replies) =>
        replies.start().pipe(Effect.andThen(Queue.take(world.watched))),
      );
      expect(yield* open).toEqual([builder]);
      // Also after a restart.
      yield* serve(world, (replies) =>
        Effect.gen(function* () {
          yield* replies.start();
          yield* Queue.take(world.watched);
          expect(yield* Queue.size(world.delivered)).toBe(0);
          world.lead.archivedAt = null;
          yield* PubSub.publish(world.leadEvents, {
            event: { type: "thread.unarchived" },
          } as OrchestrationV2StoredEvent);
          expect((yield* Queue.take(world.delivered)).text).toContain("builder (thread");
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("ends the requests of a deleted thread without a message", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      const ending = yield* Deferred.make<Fiber.Fiber<unknown, unknown>>();
      const observe: Statement.Transformer = (statement, _sql, fiber) =>
        statement.compile()[0].includes("UPDATE thread_reply_requests SET delivered_at")
          ? Deferred.succeed(ending, fiber).pipe(Effect.as(statement))
          : Effect.succeed(statement);
      world.lead.archivedAt = "archived";
      yield* request(builder);
      yield* world.end(builder);
      yield* serve(world, (replies) =>
        Effect.gen(function* () {
          yield* replies.followCollection({ collection, collector: lead });
          yield* Queue.take(world.watched);
          world.lead.deletedAt = "deleted";
          yield* PubSub.publish(world.leadEvents, {
            event: { type: "thread.deleted" },
          } as OrchestrationV2StoredEvent);
          yield* Fiber.await(yield* Deferred.await(ending));
          expect(yield* open).toEqual([]);
          expect(yield* Queue.size(world.delivered)).toBe(0);
        }),
      ).pipe(Effect.provideService(Statement.CurrentTransformer, observe));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );
});
