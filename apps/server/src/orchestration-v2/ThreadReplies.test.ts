import {
  EnvironmentId,
  MessageId,
  OrchestratorMcpFailure,
  type OrchestrationV2Run,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2ThreadProjection,
  ProjectId,
  RunId,
  ThreadId,
} from "@weave/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import * as TestClock from "effect/testing/TestClock";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { ActsFor } from "../profiles/callerHome.ts";
import type { DispatchedCommand } from "../profiles/wordsOf.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import { DispatchModeLimit } from "./DispatchModeLimit.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as ThreadReplies from "./ThreadReplies.ts";

type Dispatch = Extract<DispatchedCommand, { type: "message.dispatch" }>;

const sender = ThreadId.make("thread:replies:sender");
const target = ThreadId.make("thread:replies:target");
const projectId = ProjectId.make("project:replies");
const request = {
  messageId: MessageId.make("message:replies:request"),
  senderThreadId: sender,
  targetThreadId: target,
};

const run = (id: string, status: OrchestrationV2Run["status"]) =>
  ({ id: RunId.make(id), status }) as OrchestrationV2Run;

interface World {
  /** What each wait on the target ends with, in order; a wait past the end never ends. */
  readonly waits: Array<{ readonly ends: OrchestrationV2Run }>;
  /** Holds every wait on the target open until the test completes it. */
  readonly working?: Deferred.Deferred<void>;
  messageRunId: RunId;
  targetDeleted: boolean;
  /** The target is the sender's delegated task, so its reply comes from a child. */
  targetDelegatedBySender?: boolean;
  /** The target is another thread's delegated task. */
  targetDelegatedElsewhere?: boolean;
  answerText?: string;
  priorAnswers?: readonly string[];
  askedByUser?: boolean;
  crashAfterReplyCommit?: boolean;
  peerCall?: PeerMcpClient.PeerMcpClient["Service"]["call"];
  /** The turn's input messages from other threads, numbered in this order. */
  numbered?: readonly MessageId[];
  numberedPeer?: EnvironmentId;
  /** The asking thread's state, and what happens to it. */
  sender?: { archivedAt: string | null; deletedAt: string | null };
  readonly senderEvents?: Queue.Queue<OrchestrationV2StoredEvent>;
  readonly senderWatched?: Deferred.Deferred<void>;
  /** The mode limit the delivery ran under. */
  deliveryLimit?: { readonly modes: unknown };
  /** The target thread's runs, where a reply reads them. */
  runs?: readonly OrchestrationV2Run[];
  /** Runs instead of the first dispatch, which then fails. */
  refuseFirst?: (command: Dispatch) => Effect.Effect<void>;
  /** Replaces the wait for an undelivered steer. */
  awaitSteer?: Effect.Effect<void>;
}

const threadsFor = (
  world: World,
  waited: Ref.Ref<ReadonlyArray<RunId | undefined>>,
  delivered: Deferred.Deferred<Dispatch>,
  sql: SqlClient.SqlClient,
) =>
  Layer.mock(ThreadManagement.ThreadManagementService)({
    getThreadRecords: ((
      threadId: ThreadId,
      _fields: unknown,
      filter?: { readonly messageIds?: ReadonlyArray<MessageId> },
    ) =>
      Effect.succeed({
        thread: {
          id: threadId,
          projectId,
          title: threadId === target ? "Builder" : "Lead",
          deletedAt: threadId === target && world.targetDeleted ? "deleted" : null,
          archivedAt: null,
          ...(threadId === sender ? world.sender : {}),
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
          delegatedFrom:
            threadId === target && world.targetDelegatedBySender
              ? { environmentId: "environment:replies", threadId: sender, title: "Lead" }
              : threadId === target && world.targetDelegatedElsewhere
                ? { environmentId: "environment:elsewhere", threadId: "thread:far", title: "Far" }
                : undefined,
        },
        messages:
          threadId === target
            ? [
                ...(filter?.messageIds ?? []).map((id) => ({
                  id,
                  runId: world.messageRunId,
                  role: "user",
                  text: "do it",
                  createdBy: world.askedByUser === true ? "user" : "agent",
                  ...(world.numbered?.includes(id)
                    ? {
                        origin: {
                          kind: "thread",
                          ...(world.numberedPeer === undefined
                            ? {}
                            : { environmentId: world.numberedPeer, reply: "expected" }),
                        },
                      }
                    : {}),
                })),
                ...[...(world.priorAnswers ?? []), world.answerText ?? "Done: shipped it."].map(
                  (text, index) => ({
                    id: MessageId.make(`message:replies:answer:${index}`),
                    runId: RunId.make("run:replies:steered"),
                    role: "assistant",
                    text,
                    createdAt: DateTime.makeUnsafe(index),
                    updatedAt: DateTime.makeUnsafe(index),
                  }),
                ),
              ]
            : [],
        runs: world.runs ?? [],
        turnItems: [],
        providerTurns: [],
      })) as never,
    waitForThread: (input) =>
      Ref.updateAndGet(waited, (runs) => [...runs, input.runId]).pipe(
        Effect.tap(() =>
          world.working === undefined ? Effect.void : Deferred.await(world.working),
        ),
        Effect.flatMap((runs) => {
          const next = world.waits[runs.length - 1];
          return next === undefined
            ? Effect.never
            : Effect.succeed({
                threadId: target,
                run: next.ends,
                timedOut: false,
              });
        }),
      ),
    hasReceipt: () => Effect.succeed(false),
    getThreadEventSequence: () => Effect.succeed(0),
    streamStoredEventsFrom: () =>
      Stream.fromQueue(world.senderEvents!).pipe(
        Stream.onStart(Deferred.succeed(world.senderWatched!, undefined)),
      ),
    dispatch: (command) =>
      Effect.gen(function* () {
        const refuse = world.refuseFirst;
        if (refuse !== undefined) {
          delete world.refuseFirst;
          yield* refuse(command as Dispatch);
          return yield* new Orchestrator.OrchestratorProjectionError({ threadId: sender });
        }
        if (world.crashAfterReplyCommit !== undefined) {
          yield* sql`INSERT INTO test_reply_deliveries (message_id) VALUES (${(command as Dispatch).messageId}) ON CONFLICT DO NOTHING`.pipe(
            Effect.orDie,
          );
        }
        world.deliveryLimit = { modes: yield* DispatchModeLimit };
        yield* Deferred.succeed(delivered, command as Dispatch);
        if (world.crashAfterReplyCommit) return yield* Effect.never;
        return { sequence: 1 } as never;
      }),
  });

const environment = Layer.mock(ServerEnvironment.ServerEnvironment)({
  getEnvironmentId: Effect.succeed(EnvironmentId.make("environment:replies")),
});

/** One server lifetime over the test's database; it ends when `use` returns. */
const serve = <A, E>(
  world: World,
  use: (
    replies: ThreadReplies.ThreadReplies["Service"],
    delivered: Deferred.Deferred<Dispatch>,
    waited: Ref.Ref<ReadonlyArray<RunId | undefined>>,
  ) => Effect.Effect<A, E, Scope.Scope | SqlClient.SqlClient>,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const delivered = yield* Deferred.make<Dispatch>();
    const waited = yield* Ref.make<ReadonlyArray<RunId | undefined>>([]);
    const scope = yield* Scope.make();
    const context = yield* Layer.buildWithScope(
      ThreadReplies.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            threadsFor(world, waited, delivered, sql),
            environment,
            Layer.mock(EventSink.EventSinkV2)({}),
            world.awaitSteer === undefined
              ? EffectOutbox.layer
              : Layer.mock(EffectOutbox.EffectOutboxV2)({ awaitSettled: () => world.awaitSteer! }),
            Layer.mock(PeerMcpClient.PeerMcpClient)(
              world.peerCall === undefined ? {} : { call: world.peerCall },
            ),
          ),
        ),
      ),
      scope,
    );
    return yield* use(Context.get(context, ThreadReplies.ThreadReplies), delivered, waited).pipe(
      Effect.provideService(Scope.Scope, scope),
      Effect.ensuring(Scope.close(scope, Exit.void)),
    );
  }).pipe(Effect.provideService(ThreadReplies.ReplyRetrySchedule, Schedule.recurs(0)));

const admit = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO thread_reply_requests (message_id, sender_thread_id, target_thread_id, created_at)
    VALUES (${request.messageId}, ${sender}, ${target}, '2026-11-07T00:00:00Z')
  `;
});

const twoProfiles = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO profiles VALUES ('work', 'Work', 's', 'c', 0, 1, 'x', 'x'),
    ('personal', 'Personal', 's', 'c', 1, 0, 'x', 'x')`;
});

/** The stored home of a thread. The rest of the row is what the table asks for. */
const storeHome = Effect.fn("test.storeHome")(function* (threadId: ThreadId, home: string | null) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO orchestration_v2_projection_threads
    (thread_id, project_id, title, default_provider, provider_instance_id, runtime_mode,
      interaction_mode, created_at, updated_at, payload_json)
    VALUES (${threadId}, ${projectId}, 'Thread', 'codex', 'codex', 'full-access', 'default',
      '2026-11-07', '2026-11-07', json_object('homeProfileId', ${home}))`;
});

describe("ThreadReplies", () => {
  it.effect("tells the asker only that no reply comes once a move put a wall between them", () =>
    Effect.gen(function* () {
      yield* twoProfiles;
      yield* storeHome(sender, null);
      yield* storeHome(target, "personal");
      yield* admit;
      const world: World = {
        waits: [{ ends: run("run:replies:steered", "completed") }],
        messageRunId: RunId.make("run:replies:steered"),
        targetDeleted: false,
        answerText: "The private answer",
      };
      const sent = yield* serve(world, (replies, delivered) =>
        replies.followCommitted(request.messageId).pipe(Effect.andThen(Deferred.await(delivered))),
      );
      expect(sent.threadId).toBe(sender);
      expect(sent.text).toContain("No reply will come");
      const crossed = JSON.stringify(sent);
      expect(crossed).not.toContain("The private answer");
      expect(crossed).not.toContain("Builder");
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("sends no words that a move overtook while they were written", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* twoProfiles;
      yield* storeHome(sender, null);
      yield* storeHome(target, null);
      yield* admit;
      const begunAt: Array<unknown> = [];
      const world: World = {
        waits: [{ ends: run("run:replies:steered", "completed") }],
        messageRunId: RunId.make("run:replies:steered"),
        targetDeleted: false,
        answerText: "The private answer",
        // The write itself refuses, as the store does once the asked thread has moved.
        refuseFirst: Effect.fnUntraced(function* (command) {
          begunAt.push(command.wordsOf);
          yield* sql`UPDATE orchestration_v2_projection_threads
            SET payload_json = '{"homeProfileId":"personal"}' WHERE thread_id = ${target}`;
        }, Effect.orDie),
      };
      const sent = yield* serve(world, (replies, delivered) =>
        replies.followCommitted(request.messageId).pipe(Effect.andThen(Deferred.await(delivered))),
      );
      expect(begunAt).toEqual([{ by: "thread reply", begunAt: 0 }]);
      expect(sent.text).toContain("No reply will come");
      expect(JSON.stringify(sent)).not.toContain("The private answer");
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect.each([
    ...[false, true].flatMap((remote) =>
      (
        [
          { status: "completed", reply: null, answer: " \n[react 1:ack]\n " },
          { status: "completed", reply: null, answer: "[quiet]" },
          { status: "completed", reply: null, answer: "[react 0:ack]" },
          { status: "completed", reply: null, answer: "[react 1:replied]" },
          {
            status: "completed",
            reply: "Answer: X",
            answer: "[react 1:ack]",
            priorAnswers: ["Answer: X"],
          },
          { status: "failed", reply: "failed.", answer: "[react 1:ack]" },
          { status: "cancelled", reply: "was stopped.", answer: "[react 1:ack]" },
          {
            status: "completed",
            reply: "Decision needed.",
            answer: "Decision needed.",
          },
        ] as const
      ).map((outcome) => ({ remote, priorAnswers: [], acknowledged: undefined, ...outcome })),
    ),
    {
      remote: true,
      status: "completed",
      reply: null,
      answer: "[react 1:ack]\nThis part answers a different requester.",
      priorAnswers: [],
      acknowledged: true,
    },
    {
      remote: true,
      status: "completed",
      reply: "Here is the result.",
      answer: "[react 2:ack]\nHere is the result.",
      priorAnswers: [],
      acknowledged: false,
    },
    {
      remote: true,
      status: "completed",
      reply: "The report is ready.",
      answer: "[react 1:ack]\nThe report is ready.",
      priorAnswers: [],
      acknowledged: undefined,
    },
  ] as const)(
    "closes reaction-only requests and forwards visible replies or unsuccessful outcomes (remote=$remote, status=$status)",
    ({ remote, status, reply, answer, priorAnswers, acknowledged }) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const finished = yield* Deferred.make<Fiber.Fiber<unknown, unknown>>();
        const observeDelivery: Statement.Transformer = (statement, _sql, fiber) =>
          statement.compile()[0].includes("UPDATE thread_reply_requests SET delivered_at")
            ? Deferred.succeed(finished, fiber).pipe(Effect.as(statement))
            : Effect.succeed(statement);
        const world: World = {
          waits: [{ ends: run("run:replies:steered", status) }],
          messageRunId: RunId.make("run:replies:steered"),
          targetDeleted: false,
          answerText: answer,
          priorAnswers,
          peerCall: ((call) =>
            Effect.succeed(
              call.tool === "weave_thread_send"
                ? {
                    threadId: target,
                    messageId: request.messageId,
                    runId: world.messageRunId,
                    status: "running",
                    delivery: "started",
                  }
                : call.tool === "weave_thread_wait"
                  ? {
                      threadId: target,
                      runId: world.messageRunId,
                      status,
                      timedOut: false,
                      ...(acknowledged === undefined
                        ? {}
                        : { acknowledgedReplyMessageIds: acknowledged ? [request.messageId] : [] }),
                    }
                  : {
                      thread: { title: "Remote builder" },
                      items: [
                        ...(acknowledged === undefined
                          ? []
                          : [
                              {
                                type: "user_message",
                                messageId: request.messageId,
                                runId: world.messageRunId,
                              },
                            ]),
                        ...(call.arguments.afterPosition === undefined && priorAnswers.length > 0
                          ? priorAnswers
                          : [answer]
                        ).map((text) => ({
                          type: "assistant_message",
                          runId: world.messageRunId,
                          text,
                        })),
                      ],
                      hasMore:
                        call.arguments.afterPosition === undefined && priorAnswers.length > 0,
                      nextPosition:
                        call.arguments.afterPosition === undefined && priorAnswers.length > 0
                          ? 1
                          : null,
                      ...(acknowledged === undefined ? {} : { earlierPosition: null }),
                    },
            )) as PeerMcpClient.PeerMcpClient["Service"]["call"],
        };
        yield* serve(world, (replies, delivered) =>
          Effect.gen(function* () {
            if (remote) {
              yield* replies.sendRemote({
                senderThreadId: sender,
                environmentId: EnvironmentId.make("environment:remote"),
                limits: { runtimeMode: "approval-required", interactionMode: "plan" },
                input: { threadId: target, message: "do it", clientRequestId: "fwd:quiet" },
              });
            } else {
              yield* admit;
              yield* replies.followCommitted(request.messageId);
            }
            expect(Exit.isSuccess(yield* Fiber.await(yield* Deferred.await(finished)))).toBe(true);
            expect(yield* Deferred.isDone(delivered)).toBe(reply !== null);
            if (reply !== null) {
              const dispatched = yield* Deferred.await(delivered);
              expect(dispatched.text).toBe(reply);
              expect(dispatched.notification?.outcome).toBe(status);
            }
            expect(
              yield* sql`SELECT message_id FROM thread_reply_requests WHERE delivered_at IS NULL`,
            ).toHaveLength(0);
            expect(yield* replies.owes({ threadId: target, to: sender })).toBe(false);
          }),
        ).pipe(Effect.provideService(Statement.CurrentTransformer, observeDelivery));
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("recovers a remote send accepted before its receipt and deduplicates its reply", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE test_reply_deliveries (message_id TEXT PRIMARY KEY)`;
      const sent = yield* Deferred.make<void>();
      const accepted = new Set<string>();
      const remoteEnvironment = EnvironmentId.make("environment:remote");
      const limits = { runtimeMode: "approval-required", interactionMode: "plan" } as const;
      const input = { threadId: target, message: "do it", clientRequestId: "fwd:trusted" };
      const world: World = {
        waits: [],
        messageRunId: RunId.make("run:remote"),
        targetDeleted: false,
        crashAfterReplyCommit: true,
        peerCall: ((call) =>
          Effect.gen(function* () {
            expect(call.environmentId).toBe(remoteEnvironment);
            expect(call.limits).toEqual(limits);
            if (call.tool === "weave_thread_send") {
              expect(call.arguments.reply).toBe(false);
              expect(
                yield* sql`SELECT message_id FROM thread_reply_requests WHERE delivered_at IS NULL`.pipe(
                  Effect.orDie,
                ),
              ).toHaveLength(1);
              accepted.add(String(call.arguments.clientRequestId));
              yield* Deferred.succeed(sent, undefined);
              return yield* Effect.never;
            }
            return yield* Effect.die("must recover before waiting");
          })) as PeerMcpClient.PeerMcpClient["Service"]["call"],
      };
      yield* serve(world, (replies) =>
        Effect.gen(function* () {
          const fiber = yield* replies
            .sendRemote({ senderThreadId: sender, environmentId: remoteEnvironment, limits, input })
            .pipe(Effect.forkScoped);
          yield* Effect.raceFirst(Deferred.await(sent), Fiber.join(fiber));
        }),
      );
      world.peerCall = ((call) =>
        Effect.sync(() => {
          expect(call.limits).toEqual(limits);
          if (call.tool === "weave_thread_send") {
            accepted.add(String(call.arguments.clientRequestId));
            return {
              threadId: target,
              messageId: request.messageId,
              runId: RunId.make("run:remote"),
              status: "running",
              delivery: "started",
            };
          }
          if (call.tool === "weave_thread_wait")
            return {
              threadId: target,
              runId: RunId.make("run:remote"),
              status: "completed",
              timedOut: false,
            };
          return {
            thread: { title: "Remote builder" },
            items: [
              { type: "assistant_message", runId: RunId.make("run:remote"), text: "Remote done." },
            ],
            hasMore: false,
            nextPosition: null,
          };
        })) as PeerMcpClient.PeerMcpClient["Service"]["call"];
      const reply = yield* serve(world, (replies, delivered) =>
        replies.start().pipe(Effect.andThen(Deferred.await(delivered))),
      );
      expect(reply.text).toContain("Remote done.");
      expect(reply.notification?.source).toMatchObject({
        environmentId: remoteEnvironment,
        threadId: target,
      });
      expect(reply.origin).toMatchObject({
        kind: "thread",
        event: "reply",
        environmentId: remoteEnvironment,
        threadId: target,
      });
      world.crashAfterReplyCommit = false;
      yield* serve(world, (replies, delivered) =>
        replies.start().pipe(Effect.andThen(Deferred.await(delivered))),
      );
      expect(accepted.size).toBe(1);
      expect(yield* sql`SELECT message_id FROM test_reply_deliveries`).toHaveLength(1);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("brings no answer of a linked computer to a thread that moved to another profile", () =>
    Effect.gen(function* () {
      yield* twoProfiles;
      yield* storeHome(sender, "personal");
      const acting: Array<unknown> = [];
      const world: World = {
        waits: [],
        messageRunId: RunId.make("run:remote"),
        targetDeleted: false,
        // The link refuses whoever does not belong to the first profile.
        peerCall: ((call) =>
          Effect.gen(function* () {
            acting.push(yield* ActsFor);
            if (call.tool === "weave_thread_send")
              return {
                threadId: target,
                messageId: request.messageId,
                runId: RunId.make("run:remote"),
                status: "running",
                delivery: "started",
              };
            return yield* new OrchestratorMcpFailure({
              code: "capability_denied",
              message: "Linked computers can't be reached from this profile.",
            });
          })) as PeerMcpClient.PeerMcpClient["Service"]["call"],
      };
      const sent = yield* serve(world, (replies, delivered) =>
        replies
          .sendRemote({
            senderThreadId: sender,
            environmentId: EnvironmentId.make("environment:remote"),
            limits: { runtimeMode: "approval-required", interactionMode: "plan" },
            input: { threadId: target, message: "do it", clientRequestId: "fwd:moved" },
          })
          .pipe(Effect.andThen(Deferred.await(delivered))),
      );
      expect(acting.at(-1)).toEqual({ threadId: sender });
      expect(sent.text).toContain("Unable to receive its reply");
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect.each([
    { code: "capability_denied", message: "Link revoked" },
    { code: "thread_not_sendable", message: "The agent is waiting for the user" },
  ] as const)("finishes a send refused as $code without retrying it after restart", (refusal) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      let calls = 0;
      const world: World = {
        waits: [],
        messageRunId: RunId.make("run:remote"),
        targetDeleted: false,
        peerCall: () =>
          Effect.suspend(() => {
            calls++;
            return Effect.fail(new OrchestratorMcpFailure(refusal));
          }),
      };
      yield* serve(world, (replies) =>
        Effect.gen(function* () {
          const result = yield* replies
            .sendRemote({
              senderThreadId: sender,
              environmentId: EnvironmentId.make("environment:remote"),
              limits: { runtimeMode: "approval-required", interactionMode: "plan" },
              input: { threadId: target, message: "do it", clientRequestId: "fwd:revoked" },
            })
            .pipe(Effect.exit);
          expect(Exit.isFailure(result)).toBe(true);
          expect(
            yield* sql`SELECT message_id FROM thread_reply_requests WHERE delivered_at IS NULL`,
          ).toHaveLength(0);
        }),
      );
      yield* serve(world, (replies) => replies.start());
      expect(calls).toBe(1);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("replies once the run that took a moved message ends", () =>
    Effect.gen(function* () {
      const working = yield* Deferred.make<void>();
      const world: World = {
        waits: [],
        working,
        messageRunId: RunId.make("run:replies:queued"),
        targetDeleted: false,
      };
      world.waits.push(
        {
          // A merged queue placeholder retires while its message moves to the delivering run.
          get ends() {
            world.messageRunId = RunId.make("run:replies:steered");
            return {
              ...run("run:replies:queued", "cancelled"),
              mergedIntoRunId: world.messageRunId,
            };
          },
        },
        { ends: run("run:replies:steered", "completed") },
      );
      yield* serve(world, (replies, delivered, waited) =>
        Effect.gen(function* () {
          expect(yield* replies.owes({ threadId: target, to: sender })).toBe(false);
          expect(yield* replies.followCommitted(request.messageId)).toBe(false);
          expect(yield* Deferred.isDone(delivered)).toBe(false);
          expect(yield* Ref.get(waited)).toEqual([]);
          yield* admit;
          expect(yield* replies.followCommitted(request.messageId)).toBe(true);
          expect(yield* replies.owes({ threadId: target, to: sender })).toBe(true);
          expect(yield* replies.owes({ threadId: sender, to: target })).toBe(false);
          yield* Deferred.succeed(working, undefined);
          const reply = yield* Deferred.await(delivered);
          expect(yield* Ref.get(waited)).toEqual([
            RunId.make("run:replies:queued"),
            RunId.make("run:replies:steered"),
          ]);
          expect(reply).toMatchObject({
            threadId: sender,
            messageId: ThreadReplies.replyMessageId(request.messageId),
            commandId: `server:thread-reply:${request.messageId}`,
            notification: {
              source: { kind: "thread_reply", threadId: target },
              outcome: "completed",
              summary: "Reply from Builder",
            },
            dispatchMode: { type: "queue_after_active" },
          });
          expect(reply.text).toContain("Done: shipped it.");
          expect(reply.origin).toMatchObject({
            kind: "thread",
            event: "reply",
            environmentId: "environment:replies",
            threadId: target,
          });
          expect(reply.origin).not.toHaveProperty("relationship");
          expect(reply).not.toHaveProperty("senderThreadId");
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect.each(
    [false, true].flatMap((remote) =>
      (["thread.unarchived", "thread.deleted"] as const).map((then) => ({ remote, then })),
    ),
  )("keeps a reply for an archived thread until $then (remote=$remote)", ({ remote, then }) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const ended = yield* Deferred.make<Fiber.Fiber<unknown, unknown>>();
      const observe: Statement.Transformer = (statement, _sql, fiber) =>
        statement.compile()[0].includes("UPDATE thread_reply_requests SET delivered_at")
          ? Deferred.succeed(ended, fiber).pipe(Effect.as(statement))
          : Effect.succeed(statement);
      const world: World = {
        waits: [{ ends: run("run:replies:steered", "completed") }],
        messageRunId: RunId.make("run:replies:steered"),
        targetDeleted: false,
        sender: { archivedAt: "archived", deletedAt: null },
        senderEvents: yield* Queue.unbounded<OrchestrationV2StoredEvent>(),
        senderWatched: yield* Deferred.make<void>(),
        peerCall: ((call) =>
          Effect.succeed(
            call.tool === "weave_thread_send"
              ? {
                  threadId: target,
                  messageId: request.messageId,
                  runId: world.messageRunId,
                  status: "running",
                  delivery: "started",
                }
              : call.tool === "weave_thread_wait"
                ? {
                    threadId: target,
                    runId: world.messageRunId,
                    status: "completed",
                    timedOut: false,
                  }
                : {
                    thread: { title: "Remote builder" },
                    items: [
                      {
                        type: "assistant_message",
                        runId: world.messageRunId,
                        text: "Done: shipped it.",
                      },
                    ],
                    hasMore: false,
                    nextPosition: null,
                  },
          )) as PeerMcpClient.PeerMcpClient["Service"]["call"],
      };
      const open = sql`SELECT message_id FROM thread_reply_requests WHERE delivered_at IS NULL`;
      yield* serve(world, (replies, delivered) =>
        Effect.gen(function* () {
          if (remote)
            yield* replies.sendRemote({
              senderThreadId: sender,
              environmentId: EnvironmentId.make("environment:remote"),
              limits: { runtimeMode: "approval-required", interactionMode: "plan" },
              input: { threadId: target, message: "do it", clientRequestId: "fwd:archived" },
            });
          else {
            yield* admit;
            yield* replies.followCommitted(request.messageId);
          }
          yield* Deferred.await(world.senderWatched!);
          expect(yield* open).toHaveLength(1);
          expect(yield* Deferred.isDone(delivered)).toBe(false);

          const deleted = then === "thread.deleted";
          world.sender = {
            archivedAt: deleted ? "archived" : null,
            deletedAt: deleted ? "deleted" : null,
          };
          yield* Queue.offer(world.senderEvents!, {
            event: { type: then },
          } as OrchestrationV2StoredEvent);
          yield* Fiber.await(yield* Deferred.await(ended));
          expect(yield* open).toHaveLength(0);
          expect(yield* Deferred.isDone(delivered)).toBe(!deleted);
          if (deleted) return;
          const reply = yield* Deferred.await(delivered);
          expect(reply.text).toBe("Done: shipped it.");
          // Archived again just before it is recorded, it is refused and waits once more.
          expect(reply.onlyIfOpen).toBe(true);
        }),
      ).pipe(Effect.provideService(Statement.CurrentTransformer, observe));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("delivers without the asking call's mode limit", () =>
    Effect.gen(function* () {
      const world: World = {
        waits: [{ ends: run("run:replies:steered", "completed") }],
        messageRunId: RunId.make("run:replies:steered"),
        targetDeleted: false,
      };
      yield* admit;
      yield* serve(world, (replies, delivered) =>
        Effect.gen(function* () {
          yield* replies.followCommitted(request.messageId).pipe(
            Effect.provideService(DispatchModeLimit, {
              runtimeMode: "approval-required",
              interactionMode: "default",
            }),
          );
          yield* Deferred.await(delivered);
          expect(world.deliveryLimit).toEqual({ modes: undefined });
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("resumes an undelivered request after a restart", () =>
    Effect.gen(function* () {
      const world: World = {
        waits: [],
        messageRunId: RunId.make("run:replies:steered"),
        targetDeleted: false,
        targetDelegatedBySender: true,
      };
      // The send commits, then the server stops before its caller starts the follower.
      yield* admit;
      yield* serve(world, () => Effect.void);
      world.waits.push({ ends: run("run:replies:steered", "failed") });
      const reply = yield* serve(world, (replies, delivered) =>
        replies.start().pipe(Effect.andThen(Deferred.await(delivered))),
      );
      expect(reply.messageId).toBe(ThreadReplies.replyMessageId(request.messageId));
      expect(reply.notification?.outcome).toBe("failed");
      expect(reply.text).toBe("failed.");
      expect(reply.origin).toMatchObject({ kind: "thread", relationship: "child" });
      expect(reply.origin).not.toHaveProperty("parent");
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("a reply from another thread's delegated task names that thread", () =>
    Effect.gen(function* () {
      const world: World = {
        waits: [{ ends: run("run:replies:steered", "completed") }],
        messageRunId: RunId.make("run:replies:steered"),
        targetDeleted: false,
        targetDelegatedElsewhere: true,
      };
      yield* admit;
      const reply = yield* serve(world, (replies, delivered) =>
        replies.start().pipe(Effect.andThen(Deferred.await(delivered))),
      );
      expect(reply.origin).toMatchObject({
        kind: "thread",
        event: "reply",
        parent: { environmentId: "environment:elsewhere", threadId: "thread:far", title: "Far" },
      });
      expect(reply.origin).not.toHaveProperty("relationship");
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("retries a reply committed before acknowledgement with the same message id", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE test_reply_deliveries (message_id TEXT PRIMARY KEY)`;
      const world: World = {
        waits: [{ ends: run("run:replies:steered", "completed") }],
        messageRunId: RunId.make("run:replies:steered"),
        targetDeleted: false,
        crashAfterReplyCommit: true,
      };
      yield* admit;
      yield* serve(world, (replies, delivered) =>
        replies.followCommitted(request.messageId).pipe(Effect.andThen(Deferred.await(delivered))),
      );
      world.crashAfterReplyCommit = false;
      yield* serve(world, (replies, delivered) =>
        replies.start().pipe(Effect.andThen(Deferred.await(delivered))),
      );
      expect(yield* sql`SELECT message_id FROM test_reply_deliveries`).toEqual([
        { message_id: ThreadReplies.replyMessageId(request.messageId) },
      ]);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect.each([
    { askedByUser: false, outcome: "failed", text: "may not have received the message" },
    { askedByUser: true, outcome: "completed", text: "Done: shipped it." },
  ])(
    "answers $outcome when a restart holds the request (asked by the user: $askedByUser)",
    ({ askedByUser, outcome, text }) =>
      Effect.gen(function* () {
        const sent = run("run:replies:steered", "completed");
        const world: World = {
          waits: [{ ends: sent }],
          messageRunId: sent.id,
          targetDeleted: false,
          runs: [{ ...sent, status: "queued", queueHeld: true, heldByRestart: "maybe-received" }],
          askedByUser,
        };
        yield* admit;
        const reply = yield* serve(world, (replies, delivered) =>
          replies.start().pipe(Effect.andThen(Deferred.await(delivered))),
        );
        expect(reply.notification?.outcome).toBe(outcome);
        expect(reply.text).toContain(text);
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("tells the sender when the thread is deleted before it replies", () =>
    Effect.gen(function* () {
      const world: World = {
        waits: [],
        messageRunId: RunId.make("run:replies:steered"),
        targetDeleted: true,
      };
      yield* admit;
      const reply = yield* serve(world, (replies, delivered) =>
        replies.followCommitted(request.messageId).pipe(Effect.andThen(Deferred.await(delivered))),
      );
      expect(reply.notification?.outcome).toBe("failed");
      expect(reply.text).toContain("was deleted before it replied");
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("tells the sender when the thread is deleted while a steer never settles", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const looked = yield* Deferred.make<void>();
      const world: World = {
        waits: [{ ends: run("run:replies:steered", "failed") }],
        messageRunId: RunId.make("run:replies:steered"),
        targetDeleted: false,
        awaitSteer: Deferred.succeed(looked, undefined).pipe(Effect.andThen(Effect.never)),
      };
      yield* admit;
      yield* sql`
        INSERT INTO orchestration_v2_effect_outbox
          (effect_id, command_id, thread_id, effect_type, status, payload_json, attempt_count,
           available_at, created_at, updated_at)
        VALUES ('effect:replies:steer', 'command:replies:steer', ${target}, 'provider-turn.steer',
          'pending', ${JSON.stringify({ messageId: request.messageId })}, 0,
          '2026-11-07T00:00:00Z', '2026-11-07T00:00:00Z', '2026-11-07T00:00:00Z')
      `;
      const reply = yield* serve(world, (replies, delivered) =>
        Effect.gen(function* () {
          yield* replies.followCommitted(request.messageId);
          yield* Deferred.await(looked);
          world.targetDeleted = true;
          yield* TestClock.adjust("11 minutes");
          return yield* Deferred.await(delivered);
        }),
      );
      expect(reply.text).toContain("was deleted before it replied");
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  const closedWithoutReply = (world: World) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const closed = yield* Deferred.make<Fiber.Fiber<unknown, unknown>>();
      const observe: Statement.Transformer = (statement, _sql, fiber) =>
        statement.compile()[0].includes("UPDATE thread_reply_requests SET delivered_at")
          ? Deferred.succeed(closed, fiber).pipe(Effect.as(statement))
          : Effect.succeed(statement);
      return yield* serve(world, (replies, delivered) =>
        Effect.gen(function* () {
          yield* replies.start();
          yield* Fiber.await(yield* Deferred.await(closed));
          expect(
            yield* sql`SELECT message_id FROM thread_reply_requests WHERE delivered_at IS NULL`,
          ).toHaveLength(0);
          return !(yield* Deferred.isDone(delivered));
        }),
      ).pipe(Effect.provideService(Statement.CurrentTransformer, observe));
    });

  const recordAnswer = (
    inThread: ThreadId,
    replyTo: string,
    from: { readonly threadId?: string; readonly environmentId?: string } = {},
  ) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        INSERT INTO orchestration_v2_projection_messages
          (message_id, thread_id, role, streaming, created_at, updated_at, payload_json)
        VALUES ('message:replies:by-hand', ${inThread}, 'user', 0, '2026-11-07', '2026-11-07',
          ${JSON.stringify({ text: "On it.", origin: { kind: "thread", replyToMessageId: replyTo, threadId: target, environmentId: "environment:replies", ...from } })})
      `;
    });

  it.effect.each([
    { inThread: sender, replyTo: request.messageId, closes: true },
    { inThread: sender, replyTo: "message:replies:another", closes: false },
    { inThread: ThreadId.make("thread:replies:other"), replyTo: request.messageId, closes: false },
    // Only the asked thread can answer for itself.
    {
      inThread: sender,
      replyTo: request.messageId,
      from: { threadId: "thread:replies:stranger" },
      closes: false,
    },
    {
      inThread: sender,
      replyTo: request.messageId,
      from: { environmentId: "environment:elsewhere" },
      closes: false,
    },
  ])(
    "an explicit replyTo to $replyTo in $inThread from $from closes the request: $closes",
    ({ closes, inThread, replyTo, from }) =>
      Effect.gen(function* () {
        yield* admit;
        yield* recordAnswer(inThread, replyTo, from);
        const silent = yield* closedWithoutReply({
          waits: [{ ends: run("run:replies:steered", "completed") }],
          messageRunId: RunId.make("run:replies:steered"),
          targetDeleted: false,
        });
        expect(silent).toBe(closes);
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect.each([
    { reactions: "2:ack", closes: true },
    { reactions: "1:ack", closes: false },
  ])(
    "[react $reactions] above text for the user closes the second message: $closes",
    ({ closes, reactions }) =>
      Effect.gen(function* () {
        yield* admit;
        const first = MessageId.make("message:replies:first");
        const silent = yield* closedWithoutReply({
          waits: [
            {
              ends: {
                ...run("run:replies:steered", "completed"),
                inputMessageIds: [first, request.messageId],
              },
            },
          ],
          messageRunId: RunId.make("run:replies:steered"),
          targetDeleted: false,
          numbered: [first, request.messageId],
          answerText: `[react ${reactions}]\n\nThe build is installed.`,
        });
        expect(silent).toBe(closes);
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect.each([
    { link: "contextRewindOfRunId", reactions: "1:ack", closes: true },
    { link: "contextRewindOfRunId", reactions: "2:ack", closes: false },
    { link: "restartContinuationOfRunId", reactions: "1:ack", closes: true },
  ] as const)(
    "[react $reactions] in a run linked by $link closes the request the turn read first: $closes",
    ({ closes, link, reactions }) =>
      Effect.gen(function* () {
        yield* admit;
        const summary = MessageId.make("message:replies:summary");
        const rewound = {
          ...run("run:replies:rewound", "completed"),
          userMessageId: request.messageId,
        };
        const silent = yield* closedWithoutReply({
          waits: [
            {
              ends: {
                ...run("run:replies:steered", "completed"),
                userMessageId: summary,
                [link]: rewound.id,
              },
            },
          ],
          runs: [rewound],
          messageRunId: rewound.id,
          targetDeleted: false,
          numbered: [request.messageId, summary],
          answerText: `[react ${reactions}]\n\nThe build is installed.`,
        });
        expect(silent).toBe(closes);
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect.each([
    { asked: 1, priorAnswers: [], reply: null },
    { asked: 1, priorAnswers: ["Looking at the build."], reply: null },
    { asked: 2, priorAnswers: [], reply: "finished." },
    { asked: 2, priorAnswers: ["Answer: X"], reply: "Answer: X" },
  ])(
    "a closing [react 1:ack] after $priorAnswers answers message $asked with $reply",
    ({ asked, priorAnswers, reply }) =>
      Effect.gen(function* () {
        yield* admit;
        const other = MessageId.make("message:replies:other");
        const numbered = asked === 1 ? [request.messageId, other] : [other, request.messageId];
        const world: World = {
          waits: [
            {
              ends: { ...run("run:replies:steered", "completed"), inputMessageIds: numbered },
            },
          ],
          messageRunId: RunId.make("run:replies:steered"),
          targetDeleted: false,
          numbered,
          priorAnswers,
          answerText: "[react 1:ack]",
        };
        if (reply === null) return expect(yield* closedWithoutReply(world)).toBe(true);
        const sent = yield* serve(world, (replies, delivered) =>
          replies.start().pipe(Effect.andThen(Deferred.await(delivered))),
        );
        expect(sent.text).toBe(reply);
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect.each([
    { status: "cancelled", text: "was stopped." },
    { status: "interrupted", text: "was stopped." },
    { status: "failed", text: "failed." },
  ] as const)("a turn that ended $status is reported without its unfinished text", (ended) =>
    Effect.gen(function* () {
      yield* admit;
      const reply = yield* serve(
        {
          waits: [{ ends: run("run:replies:steered", ended.status) }],
          messageRunId: RunId.make("run:replies:steered"),
          targetDeleted: false,
          answerText: "Let me look first.",
        },
        (replies, delivered) => replies.start().pipe(Effect.andThen(Deferred.await(delivered))),
      );
      expect(reply.text).toBe(ended.text);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  /** A linked thread whose queued message moved from the first turn to the second. */
  const movedRemotely = (waited: Array<unknown>, settleSteer = false): World => ({
    waits: [],
    messageRunId: RunId.make("run:remote:queued"),
    targetDeleted: false,
    peerCall: ((call) =>
      Effect.sync(() => {
        if (call.tool === "weave_thread_send")
          return {
            threadId: target,
            messageId: "message:there",
            runId: "run:remote:queued",
            status: "queued",
            delivery: "queued",
          };
        if (call.tool === "weave_thread_wait") {
          waited.push(call.arguments);
          const { runId } = call.arguments;
          return {
            threadId: target,
            runId,
            status:
              runId === "run:remote:queued" ? (settleSteer ? "failed" : "cancelled") : "completed",
            timedOut: settleSteer && waited.length === 1,
            ...(settleSteer && waited.length > 1 ? { acknowledgedReplyMessageIds: [] } : {}),
          };
        }
        const item = (type: string, runId: string, text: string, messageId: string) => ({
          type,
          runId,
          text,
          messageId,
        });
        return {
          thread: { title: "Remote builder" },
          items: [
            item("user_message", "run:remote:reads", "do it", "message:there"),
            item("assistant_message", "run:remote:reads", "Yes, go ahead.", "message:answer"),
            item("assistant_message", "run:remote:later", "Good evening.", "message:later"),
          ],
          hasMore: false,
          nextPosition: null,
          ...(settleSteer ? { earlierPosition: null } : {}),
        };
      })) as PeerMcpClient.PeerMcpClient["Service"]["call"],
  });
  const askRemotely = {
    senderThreadId: sender,
    environmentId: EnvironmentId.make("environment:remote"),
    limits: { runtimeMode: "approval-required", interactionMode: "plan" },
    input: { threadId: target, message: "do it", clientRequestId: "fwd:moved" },
  } as const;

  it.effect("bounds the history it reads when a linked thread keeps adding pages", () =>
    Effect.gen(function* () {
      let pages = 0;
      const world: World = {
        ...movedRemotely([]),
        peerCall: ((call) =>
          Effect.sync(() => {
            if (call.tool === "weave_thread_send")
              return { threadId: target, messageId: "message:there", runId: "run:remote:reads" };
            if (call.tool === "weave_thread_wait")
              return {
                threadId: target,
                runId: "run:remote:reads",
                status: "completed",
                timedOut: false,
              };
            pages += 1;
            return {
              thread: { title: "Remote builder" },
              items: [],
              hasMore: pages <= 10,
              nextPosition: pages <= 10 ? pages * 100 : null,
            };
          })) as PeerMcpClient.PeerMcpClient["Service"]["call"],
      };
      const reply = yield* serve(world, (replies, delivered) =>
        replies.sendRemote(askRemotely).pipe(Effect.andThen(Deferred.await(delivered))),
      );
      expect(pages).toBe(10);
      expect(reply.text).toContain("history limit");
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect.each([
    { history: "complete", continuation: undefined, acknowledged: [request.messageId] },
    {
      history: "missing",
      continuation: RunId.make("run:replies:missing"),
      acknowledged: undefined,
    },
  ])(
    "a peer wait settles the steer before returning acknowledgements with $history history",
    ({ continuation, acknowledged }) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const waiting = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const result = yield* Deferred.make<ReadonlyArray<MessageId> | undefined>();
        const peer = EnvironmentId.make("environment:remote");
        const inputIds = [MessageId.make("message:other-request"), request.messageId];
        const ended = {
          ...run("run:replies:steered", "completed"),
          inputMessageIds: inputIds,
          ...(continuation === undefined ? {} : { restartContinuationOfRunId: continuation }),
        };
        yield* sql`
        INSERT INTO orchestration_v2_effect_outbox
          (effect_id, command_id, thread_id, effect_type, status, payload_json, attempt_count,
           available_at, created_at, updated_at)
        VALUES ('effect:replies:peer-steer', 'command:replies:peer-steer', ${target}, 'provider-turn.steer',
          'pending', ${JSON.stringify({ messageId: request.messageId })}, 0,
          '2026-11-07T00:00:00Z', '2026-11-07T00:00:00Z', '2026-11-07T00:00:00Z')
      `;
        yield* serve(
          {
            waits: [],
            messageRunId: ended.id,
            targetDeleted: false,
            numbered: inputIds,
            numberedPeer: peer,
            answerText: "[react 2:ack]\n\nThe other request has a visible answer.",
            awaitSteer: Deferred.succeed(waiting, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
            ),
          },
          (replies) =>
            Effect.gen(function* () {
              yield* Effect.forkScoped(
                replies
                  .linkedReplyAcknowledgements(target, ended, peer)
                  .pipe(Effect.tap((ids) => Deferred.succeed(result, ids))),
              );
              yield* Deferred.await(waiting);
              expect(yield* Deferred.isDone(result)).toBe(false);
              yield* Deferred.succeed(release, undefined);
              expect(yield* Deferred.await(result)).toEqual(acknowledged);
            }),
        );
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect.each([false, true])(
    "a linked thread replies from the turn its message moved to (settling a steer: %s)",
    (settleSteer) =>
      Effect.gen(function* () {
        const waited: Array<unknown> = [];
        const reply = yield* serve(movedRemotely(waited, settleSteer), (replies, delivered) =>
          replies.sendRemote(askRemotely).pipe(Effect.andThen(Deferred.await(delivered))),
        );
        expect(reply.text).toBe("Yes, go ahead.");
        expect(waited).toEqual(
          [
            "run:remote:queued",
            ...(settleSteer ? ["run:remote:queued"] : []),
            "run:remote:reads",
          ].map((runId) => ({
            threadId: target,
            runId,
            timeoutMs: 50_000,
          })),
        );
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("a linked thread's explicit replyTo closes the request", () =>
    Effect.gen(function* () {
      yield* recordAnswer(sender, "message:there", { environmentId: "environment:remote" });
      const sql = yield* SqlClient.SqlClient;
      const closed = yield* Deferred.make<Fiber.Fiber<unknown, unknown>>();
      const observe: Statement.Transformer = (statement, _sql, fiber) =>
        statement.compile()[0].includes("UPDATE thread_reply_requests SET delivered_at")
          ? Deferred.succeed(closed, fiber).pipe(Effect.as(statement))
          : Effect.succeed(statement);
      yield* serve(movedRemotely([]), (replies, delivered) =>
        Effect.gen(function* () {
          yield* replies.sendRemote(askRemotely);
          yield* Fiber.await(yield* Deferred.await(closed));
          expect(yield* Deferred.isDone(delivered)).toBe(false);
          expect(
            yield* sql`SELECT message_id FROM thread_reply_requests WHERE delivered_at IS NULL`,
          ).toHaveLength(0);
        }),
      ).pipe(Effect.provideService(Statement.CurrentTransformer, observe));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect.each([
    { ends: "while helpers still run", held: false, reply: "Yes, go ahead." },
    { ends: "stopped between a rewind and its continuation", held: true, reply: "was stopped." },
  ])("replies once when the turn that read the message ends $ends", ({ held, reply }) =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("project:late");
      const lead = ThreadId.make("thread:lead");
      const helper = ThreadId.make("thread:helper");
      const asked = MessageId.make("message:asked");
      const answering = RunId.make("run:answering");
      const later = RunId.make("run:later");
      const at = (seconds: number) => DateTime.makeUnsafe(seconds * 1_000);
      const run = (id: RunId, ordinal: number, end: number) => ({
        id,
        ordinal,
        status: "completed",
        startedAt: at(end - 1),
        completedAt: at(end),
      });
      const answer = (runId: RunId, text: string) => ({
        id: MessageId.make(`answer:${runId}`),
        runId,
        role: "assistant",
        text,
        createdAt: at(1),
        updatedAt: at(1),
      });
      const subagents = [
        { id: "older", runId: "run:older", status: "running" },
        { id: "own", runId: answering, status: "running" },
      ];
      const delivered = yield* Deferred.make<string>();
      let replies = 0;
      const rewound = {
        ...run(RunId.make("run:rewound"), 4, 20),
        contextRewindOfRunId: answering,
      };
      const closed = yield* Deferred.make<Fiber.Fiber<unknown, unknown>>();
      let continuation: object = { ...rewound, status: "queued", queueHeld: true };
      const orchestrator = Layer.mock(Orchestrator.OrchestratorV2)({
        getThreadEventSequence: () => Effect.succeed(0),
        restartContinuationPending: () => Effect.succeed(false),
        delegatedTaskResultPending: () => Effect.succeed(false),
        streamStoredEventsFrom: () => Stream.never,
        getThreadRecords: (threadId, _fields, filter) =>
          Effect.succeed({
            thread: {
              id: threadId,
              projectId,
              title: threadId === lead ? "Lead" : "Helper",
              deletedAt: null,
              archivedAt: null,
              modelSelection: { instanceId: "codex", model: "gpt-6-luna" },
              lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
            },
            runs: [run(answering, 2, 10), run(later, 3, 10_000), ...(held ? [continuation] : [])],
            subagents,
            providerThreads: [],
            providerTurns: [],
            turnItems:
              held && filter?.turnItemRunId === answering
                ? [{ type: "run_interrupt_request", runId: answering }]
                : [],
            messages: [
              { id: asked, runId: answering, role: "user", text: "May I?" },
              answer(answering, "Yes, go ahead."),
              answer(later, "Good evening. Everything is installed."),
            ].filter(
              (message) =>
                (filter?.messageRunIds === undefined ||
                  filter.messageRunIds.includes(message.runId)) &&
                (filter?.messageRoles === undefined ||
                  filter.messageRoles.includes(message.role as "user")),
            ),
          } as unknown as OrchestrationV2ThreadProjection),
        dispatch: (command) =>
          Effect.sync(() => replies++).pipe(
            Effect.andThen(
              Deferred.succeed(delivered, (command as { readonly text: string }).text),
            ),
            Effect.as({ sequence: 1 } as never),
          ),
      });
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        INSERT INTO thread_reply_requests (message_id, sender_thread_id, target_thread_id, created_at)
        VALUES (${asked}, ${helper}, ${lead}, '2026-12-25T00:00:00Z')
      `;
      const layer = ThreadReplies.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            ThreadManagement.layer.pipe(
              Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
              Layer.provide(orchestrator),
              Layer.provide(ServerSettings.layerTest()),
              Layer.provide(CommandReceiptStore.layer),
            ),
            Layer.mock(ServerEnvironment.ServerEnvironment)({
              getEnvironmentId: Effect.succeed(EnvironmentId.make("environment:late")),
            }),
            EffectOutbox.layer,
            Layer.mock(EventSink.EventSinkV2)({}),
            Layer.mock(PeerMcpClient.PeerMcpClient)({}),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const service = yield* ThreadReplies.ThreadReplies;
        yield* service.followCommitted(asked);
        expect(yield* Deferred.await(delivered)).toBe(reply);
        // The user resumes the queue, and the continuation ends after the asker heard back.
        continuation = { ...rewound, status: "completed" };
        yield* Fiber.await(yield* Deferred.await(closed));
        yield* service.followCommitted(asked);
        expect(replies).toBe(1);
      }).pipe(
        Effect.provide(layer),
        Effect.provideService(ThreadReplies.ReplyRetrySchedule, Schedule.recurs(0)),
        Effect.provideService(Statement.CurrentTransformer, (statement, _sql, fiber) =>
          statement.compile()[0].includes("UPDATE thread_reply_requests SET delivered_at")
            ? Deferred.succeed(closed, fiber).pipe(Effect.as(statement))
            : Effect.succeed(statement),
        ),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );
});
