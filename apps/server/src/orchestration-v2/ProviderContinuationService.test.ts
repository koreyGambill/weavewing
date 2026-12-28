import { EnvironmentId } from "@weave/contracts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2Notification,
} from "@weave/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as TestClock from "effect/testing/TestClock";

import * as IdAllocator from "@weave/provider-core/server/IdAllocator";
import * as ProviderContinuationRequests from "@weave/provider-core/server/ProviderContinuationRequests";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { isUndeliveredMailboxSteer } from "./NotificationMailbox.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderContinuationService from "./ProviderContinuationService.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

const threadId = ThreadId.make("thread-provider-continuation");
const providerThreadId = ProviderThreadId.make("provider-thread-continuation");
const driver = ProviderDriverKind.make("continuation-test");
const parentRunId = RunId.make("run-provider-continuation-parent");
const delegatedMessageId = MessageId.make("message-provider-continuation-delegated");
const projection = {
  thread: { archivedAt: null, deletedAt: null },
  messages: [],
  subagents: [],
} as unknown as OrchestrationV2ThreadProjection;

const request = (
  dispatchIfCurrent?: ProviderContinuationRequests.ProviderContinuationRequest["dispatchIfCurrent"],
  detail: string | null = null,
): ProviderContinuationRequests.ProviderContinuationRequest => ({
  threadId,
  providerThreadId,
  driver,
  detail,
  ...(dispatchIfCurrent === undefined ? {} : { dispatchIfCurrent }),
});

const delegatedProjection = (disposition: "open" | "stopped" | "disposed" = "open") =>
  ({
    ...projection,
    runs: [
      {
        id: parentRunId,
        delegatedCompletion: {
          disposition,
          nextGeneration: 2,
          delivery: {
            generation: 1,
            messageId: delegatedMessageId,
            taskIds: ["node-provider-continuation-first", "node-provider-continuation-second"],
          },
        },
      },
    ],
  }) as unknown as OrchestrationV2ThreadProjection;

const makeGuard = Effect.fnUntraced(function* (completed?: Deferred.Deferred<void>) {
  const generation = yield* Ref.make(0);
  const permit = yield* Semaphore.make(1);
  const capture = Effect.gen(function* () {
    const captured = yield* Ref.updateAndGet(generation, (value) => value + 1);
    return <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      permit
        .withPermit(
          Effect.gen(function* () {
            if ((yield* Ref.get(generation)) !== captured) return Option.none();
            return Option.some(yield* effect);
          }),
        )
        .pipe(
          completed === undefined
            ? (effect) => effect
            : Effect.ensuring(Deferred.succeed(completed, undefined)),
        );
  });
  return {
    capture,
    invalidate: permit.withPermit(Ref.update(generation, (value) => value + 1)),
  };
});

function layerTest(input: {
  readonly dispatched: Queue.Queue<unknown>;
  readonly getThreadRecords: () => Effect.Effect<OrchestrationV2ThreadProjection>;
  readonly beforeDispatch?: (threadId: ThreadId) => Effect.Effect<void>;
}) {
  const layerThreads = Layer.mock(ThreadManagementService.ThreadManagementService)({
    getThreadRecords: input.getThreadRecords,
    dispatch: (command) =>
      (
        ("threadId" in command ? input.beforeDispatch?.(command.threadId) : undefined) ??
        Effect.void
      ).pipe(Effect.andThen(Queue.offer(input.dispatched, command)), Effect.as({} as never)),
  });
  const layerWorker = ProviderContinuationService.layer.pipe(
    Layer.provide(
      Layer.succeed(ServerEnvironmentIdentity, {
        getEnvironmentId: Effect.succeed(EnvironmentId.make("environment:continuation")),
      }),
    ),
    Layer.provide(
      Layer.mergeAll(IdAllocator.layer, ProviderContinuationRequests.layer, layerThreads),
    ),
  );
  return Layer.merge(ProviderContinuationRequests.layer, layerWorker);
}

describe("ProviderContinuationService", () => {
  it.effect("recovers an unaccepted persisted steer using the same delivery identity", () =>
    Effect.gen(function* () {
      const dispatched = yield* Queue.unbounded<unknown>();
      const original = delegatedProjection();
      const interruptedRunId = RunId.make("interrupted-mailbox-run");
      const recovered = {
        ...original,
        runs: [
          ...original.runs,
          {
            id: interruptedRunId,
            status: "interrupted",
            userMessageId: MessageId.make("original-user-input"),
          },
        ],
        messages: [
          {
            id: delegatedMessageId,
            runId: interruptedRunId,
            delegatedCompletion: { parentRunId, generation: 1, taskIds: [] },
          },
        ],
        turnItems: [
          {
            type: "user_message",
            messageId: delegatedMessageId,
            runId: interruptedRunId,
            inputIntent: "steer",
          },
        ],
      } as unknown as OrchestrationV2ThreadProjection;
      yield* Effect.gen(function* () {
        const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
        yield* requests.offer({
          threadId,
          providerThreadId,
          driver,
          detail: null,
          delivery: "message_text",
          delegatedCompletion: { parentRunId, generation: 1, messageId: delegatedMessageId },
        });
        const command = (yield* Queue.take(dispatched)) as {
          messageId: MessageId;
          delegatedCompletion: { generation: number; taskIds: readonly string[] };
        };
        assert.equal(command.messageId, delegatedMessageId);
        assert.equal(command.delegatedCompletion.generation, 1);
        assert.equal(command.delegatedCompletion.taskIds.length, 2);
      }).pipe(
        Effect.provide(
          layerTest({ dispatched, getThreadRecords: () => Effect.succeed(recovered) }),
        ),
        Effect.scoped,
      );
    }),
  );

  it.effect("delivers a message_text wake as a real prompt, not a buffered wake", () => {
    return Effect.gen(function* () {
      const dispatched = yield* Queue.unbounded<unknown>();
      yield* Effect.gen(function* () {
        const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
        yield* requests.offer({
          threadId,
          providerThreadId,
          driver,
          detail: "Delegated task completed.",
          notification: {
            source: { kind: "monitor" },
            outcome: "updated",
            summary: "Monitor updated",
          },
          delivery: "message_text",
        });
        const command = (yield* Queue.take(dispatched)) as {
          readonly creationSource: string;
          readonly text: string;
          readonly notification: OrchestrationV2Notification;
        };
        assert.notEqual(command.creationSource, "provider");
        assert.equal(command.creationSource, "server");
        assert.equal(command.text, "Delegated task completed.");
        assert.deepEqual(command.notification, {
          source: { kind: "monitor" },
          outcome: "updated",
          summary: "Monitor updated",
        });
      }).pipe(
        Effect.provide(
          layerTest({ dispatched, getThreadRecords: () => Effect.succeed(projection) }),
        ),
        Effect.scoped,
      );
    });
  });

  it.effect("dispatches a current delegated completion as one server-owned queued message", () => {
    return Effect.gen(function* () {
      const dispatched = yield* Queue.unbounded<unknown>();
      yield* Effect.gen(function* () {
        const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
        yield* requests.offer({
          threadId,
          providerThreadId,
          driver,
          detail: null,
          delivery: "message_text",
          delegatedCompletion: {
            parentRunId,
            generation: 1,
            messageId: delegatedMessageId,
          },
        });
        const command = (yield* Queue.take(dispatched)) as {
          readonly createdBy: string;
          readonly creationSource: string;
          readonly delegatedCompletion: {
            readonly generation: number;
            readonly parentRunId: RunId;
            readonly taskIds: ReadonlyArray<string>;
          };
          readonly dispatchMode: { readonly type: string };
          readonly messageId: MessageId;
          readonly text: string;
        };
        assert.equal(command.createdBy, "agent");
        assert.equal(command.creationSource, "server");
        assert.deepEqual(command.dispatchMode, { type: "queue_after_active" });
        assert.equal(command.messageId, delegatedMessageId);
        assert.equal(command.delegatedCompletion.parentRunId, parentRunId);
        assert.equal(command.delegatedCompletion.generation, 1);
        assert.deepEqual(command.delegatedCompletion.taskIds, [
          "node-provider-continuation-first",
          "node-provider-continuation-second",
        ]);
        assert.include(command.text, "task_status");
      }).pipe(
        Effect.provide(
          layerTest({
            dispatched,
            getThreadRecords: () => Effect.succeed(delegatedProjection()),
          }),
        ),
        Effect.scoped,
      );
    });
  });

  it.effect.each([true, false])(
    "ends a helper task's wait for its wake after one attempt (sent: %s)",
    (sent) =>
      Effect.gen(function* () {
        const settled = yield* Queue.unbounded<unknown>();
        const attempts = yield* Ref.make(0);
        const layerThreads = Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadRecords: () => Effect.succeed(delegatedProjection()),
          dispatch: () =>
            Ref.update(attempts, (count) => count + 1).pipe(
              Effect.andThen(sent ? Effect.succeed({} as never) : Effect.die("provider removed")),
            ),
          recoverDelegatedTask: (settledThreadId, options) =>
            Effect.asVoid(Queue.offer(settled, [settledThreadId, options])),
        });
        const layerWorker = ProviderContinuationService.layer.pipe(
          Layer.provide(
            Layer.succeed(ServerEnvironmentIdentity, {
              getEnvironmentId: Effect.succeed(EnvironmentId.make("environment:continuation")),
            }),
          ),
          Layer.provide(
            Layer.mergeAll(IdAllocator.layer, ProviderContinuationRequests.layer, layerThreads),
          ),
        );
        yield* Effect.gen(function* () {
          const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
          yield* requests.offer({
            threadId,
            providerThreadId,
            driver,
            detail: null,
            delivery: "message_text",
            delegatedCompletion: { parentRunId, generation: 1, messageId: delegatedMessageId },
          });
          assert.deepEqual(yield* Queue.take(settled), [threadId, { wakeOffered: true }]);
          assert.equal(yield* Ref.get(attempts), 1);
        }).pipe(
          Effect.provide(Layer.merge(ProviderContinuationRequests.layer, layerWorker)),
          Effect.scoped,
        );
      }),
  );

  it.effect(
    "a project-disabled instance refuses a delegated-completion wake exactly once, disposes it, and never retries",
    () => {
      return Effect.gen(function* () {
        const attempts = yield* Ref.make(0);
        const cleared = yield* Ref.make(false);
        const disposed = yield* Queue.unbounded<unknown>();
        const layerThreads = Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadRecords: () => Effect.succeed(delegatedProjection()),
          dispatch: (command) => {
            if ((command as { type: string }).type === "message.dispatch") {
              return Ref.update(attempts, (count) => count + 1).pipe(
                Effect.andThen(
                  Effect.fail(
                    new ThreadManagementService.ThreadManagementProviderInstanceDisabledError({
                      projectId: ProjectId.make("project-provider-continuation-disabled"),
                      instanceId: ProviderInstanceId.make(
                        "instance-provider-continuation-disabled",
                      ),
                    }) as never,
                  ),
                ),
              );
            }
            return Queue.offer(disposed, command).pipe(Effect.as({} as never));
          },
        });
        const layerWorker = ProviderContinuationService.layer.pipe(
          Layer.provide(
            Layer.succeed(ServerEnvironmentIdentity, {
              getEnvironmentId: Effect.succeed(EnvironmentId.make("environment:continuation")),
            }),
          ),
          Layer.provide(
            Layer.mergeAll(IdAllocator.layer, ProviderContinuationRequests.layer, layerThreads),
          ),
        );

        yield* Effect.gen(function* () {
          const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
          yield* requests.offer({
            threadId,
            providerThreadId,
            driver,
            detail: null,
            delivery: "message_text",
            clearIfCurrent: () => Ref.set(cleared, true),
            delegatedCompletion: {
              parentRunId,
              generation: 1,
              messageId: delegatedMessageId,
            },
          });
          yield* Effect.yieldNow;
          assert.equal(yield* Ref.get(attempts), 1);
          assert.isTrue(yield* Ref.get(cleared));

          const dispositions = (yield* Queue.takeAll(disposed)) as ReadonlyArray<{
            type: string;
            taskId: string;
          }>;
          assert.deepEqual(
            dispositions.map((command) => command.taskId),
            ["node-provider-continuation-first", "node-provider-continuation-second"],
          );
          for (const command of dispositions) {
            assert.equal(command.type, "delegated_task.completion-delivery.dispose");
          }

          yield* TestClock.adjust("1 hour");
          yield* Effect.yieldNow;
          assert.equal(yield* Ref.get(attempts), 1);
          assert.equal(yield* Queue.size(disposed), 0);
        }).pipe(
          Effect.provide(Layer.merge(ProviderContinuationRequests.layer, layerWorker)),
          Effect.scoped,
        );
      });
    },
  );

  it.effect(
    "clears the adapter's sticky continuation flag when a non-delegated wake is refused",
    () => {
      return Effect.gen(function* () {
        const requested = yield* Ref.make(true);
        const layerThreads = Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadRecords: () => Effect.succeed(projection),
          dispatch: () =>
            Effect.fail(
              new ThreadManagementService.ThreadManagementProviderInstanceDisabledError({
                projectId: ProjectId.make("project-provider-continuation-disabled"),
                instanceId: ProviderInstanceId.make("instance-provider-continuation-disabled"),
              }) as never,
            ),
        });
        const layerWorker = ProviderContinuationService.layer.pipe(
          Layer.provide(
            Layer.succeed(ServerEnvironmentIdentity, {
              getEnvironmentId: Effect.succeed(EnvironmentId.make("environment:continuation")),
            }),
          ),
          Layer.provide(
            Layer.mergeAll(IdAllocator.layer, ProviderContinuationRequests.layer, layerThreads),
          ),
        );

        // ACP clears its sticky continuation flag on raw dispatch failure; pre-recovery would prevent that cleanup.
        const dispatchIfCurrent = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
          Effect.gen(function* () {
            const exit = yield* Effect.exit(effect);
            if (Exit.isFailure(exit)) {
              yield* Ref.set(requested, false);
              return yield* Effect.failCause(exit.cause);
            }
            return Option.some(exit.value);
          });

        yield* Effect.gen(function* () {
          const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
          yield* requests.offer(request(dispatchIfCurrent));
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          assert.isFalse(
            yield* Ref.get(requested),
            "a disabled instance must still clear the adapter's sticky offer flag",
          );
        }).pipe(
          Effect.provide(Layer.merge(ProviderContinuationRequests.layer, layerWorker)),
          Effect.scoped,
        );
      });
    },
  );

  it.effect(
    "clears a sticky continuation offer for an adapter whose dispatchIfCurrent does not self-clear on failure",
    () => {
      return Effect.gen(function* () {
        const wakeHeld = yield* Ref.make(true);
        const layerThreads = Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadRecords: () => Effect.succeed(projection),
          dispatch: () =>
            Effect.fail(
              new ThreadManagementService.ThreadManagementProviderInstanceDisabledError({
                projectId: ProjectId.make("project-provider-continuation-disabled"),
                instanceId: ProviderInstanceId.make("instance-provider-continuation-disabled"),
              }) as never,
            ),
        });
        const layerWorker = ProviderContinuationService.layer.pipe(
          Layer.provide(
            Layer.succeed(ServerEnvironmentIdentity, {
              getEnvironmentId: Effect.succeed(EnvironmentId.make("environment:continuation")),
            }),
          ),
          Layer.provide(
            Layer.mergeAll(IdAllocator.layer, ProviderContinuationRequests.layer, layerThreads),
          ),
        );

        // Muse forwards dispatch failures unchanged; clearIfCurrent must release its sticky wake flag.
        const dispatchIfCurrent = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
          Effect.asSome(effect);

        yield* Effect.gen(function* () {
          const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
          yield* requests.offer({
            ...request(dispatchIfCurrent),
            clearIfCurrent: () => Ref.set(wakeHeld, false),
          });
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          assert.isFalse(
            yield* Ref.get(wakeHeld),
            "a disabled instance must clear the offer via the explicit callback " +
              "when the adapter itself does not clear on dispatch failure",
          );
        }).pipe(
          Effect.provide(Layer.merge(ProviderContinuationRequests.layer, layerWorker)),
          Effect.scoped,
        );
      });
    },
  );

  it.effect(
    "clears a sticky continuation offer when a non-delegated wake dispatch fails generically",
    () => {
      return Effect.gen(function* () {
        const cleared = yield* Deferred.make<void>();
        const layerThreads = Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadRecords: () => Effect.succeed(projection),
          dispatch: (command) =>
            Effect.fail(
              new Orchestrator.OrchestratorDispatchError({
                commandId: CommandId.make(String(command.commandId)),
                commandType: command.type,
                cause: new Error("SQLITE_FULL: database or disk is full"),
              }),
            ),
        });
        const layerWorker = ProviderContinuationService.layer.pipe(
          Layer.provide(
            Layer.succeed(ServerEnvironmentIdentity, {
              getEnvironmentId: Effect.succeed(EnvironmentId.make("environment:continuation")),
            }),
          ),
          Layer.provide(
            Layer.mergeAll(IdAllocator.layer, ProviderContinuationRequests.layer, layerThreads),
          ),
        );

        yield* Effect.gen(function* () {
          const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
          yield* requests.offer({
            ...request(),
            clearIfCurrent: () => Deferred.succeed(cleared, undefined),
          });
          yield* Deferred.await(cleared);
        }).pipe(
          Effect.provide(Layer.merge(ProviderContinuationRequests.layer, layerWorker)),
          Effect.scoped,
        );
      });
    },
  );

  it.effect(
    "drops stopped and disposed delegated completions instead of reviving them after recovery",
    () => {
      return Effect.gen(function* () {
        for (const disposition of ["stopped", "disposed"] as const) {
          const dispatched = yield* Queue.unbounded<unknown>();
          yield* Effect.gen(function* () {
            const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
            yield* requests.offer({
              threadId,
              providerThreadId,
              driver,
              detail: null,
              delivery: "message_text",
              delegatedCompletion: {
                parentRunId,
                generation: 1,
                messageId: delegatedMessageId,
              },
            });
            yield* Effect.yieldNow;
            yield* Effect.yieldNow;
            assert.isTrue(Option.isNone(yield* Queue.poll(dispatched)));
          }).pipe(
            Effect.provide(
              layerTest({
                dispatched,
                getThreadRecords: () => Effect.succeed(delegatedProjection(disposition)),
              }),
            ),
            Effect.scoped,
          );
        }
      });
    },
  );

  it.effect("does not redispatch a persisted delegated completion message during recovery", () => {
    return Effect.gen(function* () {
      const dispatched = yield* Queue.unbounded<unknown>();
      yield* Effect.gen(function* () {
        const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
        yield* requests.offer({
          threadId,
          providerThreadId,
          driver,
          detail: null,
          delivery: "message_text",
          delegatedCompletion: {
            parentRunId,
            generation: 1,
            messageId: delegatedMessageId,
          },
        });
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        assert.isTrue(Option.isNone(yield* Queue.poll(dispatched)));
      }).pipe(
        Effect.provide(
          layerTest({
            dispatched,
            getThreadRecords: () =>
              Effect.succeed({
                ...delegatedProjection(),
                messages: [{ id: delegatedMessageId }],
              } as unknown as OrchestrationV2ThreadProjection),
          }),
        ),
        Effect.scoped,
      );
    });
  });

  it.effect("dispatches a current request exactly once", () => {
    return Effect.gen(function* () {
      const dispatched = yield* Queue.unbounded<unknown>();
      yield* Effect.gen(function* () {
        const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
        yield* requests.offer(request());
        yield* Queue.take(dispatched);
        yield* Effect.yieldNow;
        assert.isTrue(Option.isNone(yield* Queue.poll(dispatched)));
      }).pipe(
        Effect.provide(
          layerTest({ dispatched, getThreadRecords: () => Effect.succeed(projection) }),
        ),
        Effect.scoped,
      );
    });
  });

  it.effect("drops a request invalidated while projection is blocked", () => {
    return Effect.gen(function* () {
      const dispatched = yield* Queue.unbounded<unknown>();
      const projectionEntered = yield* Deferred.make<void>();
      const releaseProjection = yield* Deferred.make<void>();
      const guardCompleted = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
        const guard = yield* makeGuard(guardCompleted);
        const dispatchIfCurrent = yield* guard.capture;
        yield* requests.offer(request(dispatchIfCurrent));
        yield* Deferred.await(projectionEntered);
        yield* guard.invalidate;
        yield* Deferred.succeed(releaseProjection, undefined);
        yield* Deferred.await(guardCompleted);
        assert.isTrue(Option.isNone(yield* Queue.poll(dispatched)));
      }).pipe(
        Effect.provide(
          layerTest({
            dispatched,
            getThreadRecords: () =>
              Deferred.succeed(projectionEntered, undefined).pipe(
                Effect.andThen(Deferred.await(releaseProjection)),
                Effect.as(projection),
              ),
          }),
        ),
        Effect.scoped,
      );
    });
  });

  it.effect("does not revive an old request when a later generation is current", () => {
    return Effect.gen(function* () {
      const dispatched = yield* Queue.unbounded<unknown>();
      const firstProjectionEntered = yield* Deferred.make<void>();
      const releaseFirstProjection = yield* Deferred.make<void>();
      let projectionCalls = 0;
      yield* Effect.gen(function* () {
        const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
        const guard = yield* makeGuard();
        const first = yield* guard.capture;
        yield* requests.offer(request(first, "A"));
        yield* Deferred.await(firstProjectionEntered);
        const second = yield* guard.capture;
        yield* requests.offer(request(second, "B"));
        yield* Deferred.succeed(releaseFirstProjection, undefined);
        const command = yield* Queue.take(dispatched);
        assert.equal((command as { readonly text?: unknown }).text, "B");
        yield* Effect.yieldNow;
        assert.isTrue(Option.isNone(yield* Queue.poll(dispatched)));
      }).pipe(
        Effect.provide(
          layerTest({
            dispatched,
            getThreadRecords: () => {
              projectionCalls += 1;
              return projectionCalls === 1
                ? Deferred.succeed(firstProjectionEntered, undefined).pipe(
                    Effect.andThen(Deferred.await(releaseFirstProjection)),
                    Effect.as(projection),
                  )
                : Effect.succeed(projection);
            },
          }),
        ),
        Effect.scoped,
      );
    });
  });
  it.effect(
    "a wake held by another thread's parent lock does not delay other threads' wakes",
    () => {
      return Effect.gen(function* () {
        const dispatched = yield* Queue.unbounded<unknown>();
        const blockedChildId = ThreadId.make("thread-provider-continuation-blocked-child");
        const dispatchedAt = new Map<ThreadId, number>();
        yield* Effect.gen(function* () {
          const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
          yield* requests.offer({ ...request(), threadId: blockedChildId });
          yield* requests.offer(request());
          yield* TestClock.adjust("10 minutes");
          yield* Queue.take(dispatched);
          yield* Queue.take(dispatched);
          assert.equal(dispatchedAt.get(blockedChildId), 10 * 60 * 1000);
          assert.equal(dispatchedAt.get(threadId), 0);
        }).pipe(
          Effect.provide(
            layerTest({
              dispatched,
              getThreadRecords: () => Effect.succeed(projection),
              // Models the child's message intake waiting on its coordinator's dispatch lock.
              beforeDispatch: (dispatchThreadId) =>
                (dispatchThreadId === blockedChildId
                  ? Effect.sleep("10 minutes")
                  : Effect.void
                ).pipe(
                  Effect.andThen(Clock.currentTimeMillis),
                  Effect.map((now) => void dispatchedAt.set(dispatchThreadId, now)),
                ),
            }),
          ),
          Effect.scoped,
        );
      });
    },
  );
});

// The step reads only what it needs by key. This compares it with reading the lead's whole thread.
describe("ProviderContinuationService on a lead's stored thread", () => {
  const lead = ThreadId.make("thread:lead");
  const instanceId = ProviderInstanceId.make("codex");
  const at = DateTime.makeUnsafe("2026-12-27T00:00:00Z");
  const node = (name: string) => NodeId.make(`node:${name}`);
  const run = (name: string) => RunId.make(`run:${name}`);
  const reportId = MessageId.make("message:report");

  interface Report {
    readonly name: string;
    readonly taskIds: ReadonlyArray<string>;
    readonly disposition?: "stopped";
    /** The run that already carries the report, and how it got there. */
    readonly carrier?: {
      readonly status: "running" | "interrupted" | "completed";
      readonly turn: "running" | "completed";
      readonly steered: boolean;
    };
    readonly title: string | null;
  }
  const reports: ReadonlyArray<Report> = [
    { name: "one helper", taskIds: ["a"], title: "Task a" },
    {
      name: "several helpers, one failed",
      taskIds: ["b", "failed", "a"],
      title: "Task a, Task b, Task failed",
    },
    {
      name: "a group from two runs",
      taskIds: ["group-1", "group-2"],
      title: "Task group-1, Task group-2",
    },
    { name: "a follow-up task", taskIds: ["follow-up"], title: "Task follow-up" },
    {
      name: "a helper on another computer without a title",
      taskIds: ["remote"],
      title: "node:remote",
    },
    {
      name: "a report steered into a turn that was cut off",
      taskIds: ["a"],
      carrier: { status: "interrupted", turn: "running", steered: true },
      title: "Task a",
    },
    {
      name: "a report steered into a run that goes on after its turn ended",
      taskIds: ["a", "b"],
      carrier: { status: "running", turn: "completed", steered: true },
      title: "Task a, Task b",
    },
    {
      name: "a report steered into a turn that continues",
      taskIds: ["a"],
      carrier: { status: "running", turn: "running", steered: true },
      title: null,
    },
    {
      name: "a report that a run of its own brought",
      taskIds: ["a"],
      carrier: { status: "completed", turn: "completed", steered: false },
      title: null,
    },
    { name: "a stopped report", taskIds: ["a"], disposition: "stopped", title: null },
  ];

  it.effect.each(reports)("sends the same report as before for $name", (report) =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      let sequence = 0;
      const apply = (type: string, payload: object) =>
        store.apply({
          id: EventId.make(`event:${(sequence += 1)}`),
          type,
          threadId: lead,
          occurredAt: at,
          payload,
        } as OrchestrationV2DomainEvent);
      const modelSelection = { instanceId, model: "test" };
      yield* apply("thread.created", {
        id: lead,
        projectId: ProjectId.make("project:lead"),
        title: "Lead",
        providerInstanceId: instanceId,
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        activeProviderThreadId: null,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: lead },
        forkedFrom: null,
        createdBy: "user",
        creationSource: "web",
        createdAt: at,
        updatedAt: at,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      });
      let ordinal = 0;
      const addRun = Effect.fnUntraced(function* (
        name: string,
        status: string,
        turn: string,
        extra = {},
      ) {
        ordinal += 1;
        const attemptId = RunAttemptId.make(`attempt:${name}`);
        yield* apply("run.created", {
          id: run(name),
          threadId: lead,
          ordinal,
          providerInstanceId: instanceId,
          modelSelection,
          providerThreadId: null,
          userMessageId: MessageId.make(`message:${name}`),
          rootNodeId: null,
          activeAttemptId: attemptId,
          status,
          requestedAt: at,
          startedAt: at,
          completedAt: status === "running" ? null : at,
          checkpointId: null,
          contextHandoffId: null,
          ...extra,
        });
        yield* apply("provider-turn.updated", {
          id: ProviderTurnId.make(`turn:${name}`),
          providerThreadId,
          nodeId: node(name),
          runAttemptId: attemptId,
          nativeTurnRef: null,
          ordinal,
          status: turn,
          startedAt: at,
          completedAt: turn === "running" ? null : at,
        });
      });
      const addTask = (name: string, inRun: string, extra = {}) =>
        apply("subagent.updated", {
          id: node(name),
          threadId: lead,
          runId: run(inRun),
          parentNodeId: node(inRun),
          origin: "app_owned",
          createdBy: "agent",
          driver,
          providerInstanceId: instanceId,
          providerThreadId: null,
          childThreadId: ThreadId.make(`thread:child-${name}`),
          nativeTaskRef: null,
          prompt: "Do it",
          title: `Task ${name}`,
          model: null,
          status: "completed",
          result: "Done",
          startedAt: at,
          completedAt: at,
          updatedAt: at,
          ...extra,
        });

      // Runs, turns and helpers that this report has nothing to do with.
      for (const old of ["old-1", "old-2", "old-3"]) {
        yield* addRun(old, "completed", "running");
        yield* addTask(`other-${old}`, old, { status: "failed" });
      }
      yield* addRun("parent", "completed", "completed", {
        delegatedCompletion: {
          disposition: report.disposition ?? "open",
          nextGeneration: 3,
          delivery: { generation: 2, messageId: reportId, taskIds: report.taskIds.map(node) },
        },
      });
      yield* addRun("later", "completed", "completed");
      yield* addTask("a", "parent");
      yield* addTask("b", "parent");
      yield* addTask("failed", "parent", { status: "failed", result: null });
      yield* addTask("group-1", "parent", { completionGroup: "review" });
      yield* addTask("group-2", "old-2", { completionGroup: "review" });
      yield* addTask("follow-up", "later", {
        originalTaskId: node("a"),
        childThreadId: ThreadId.make("thread:child-a"),
      });
      yield* addTask("remote", "parent", {
        title: null,
        childThreadId: null,
        remoteChild: {
          environmentId: EnvironmentId.make("environment:other"),
          threadId: ThreadId.make("thread:remote-child"),
          label: "Laptop",
        },
      });
      const { carrier } = report;
      if (carrier !== undefined) {
        yield* addRun(
          "carrier",
          carrier.status,
          carrier.turn,
          carrier.steered ? {} : { userMessageId: reportId },
        );
        const text = "Report";
        yield* apply("message.updated", {
          id: reportId,
          threadId: lead,
          runId: run("carrier"),
          nodeId: null,
          createdBy: "agent",
          creationSource: "server",
          role: "user",
          text,
          attachments: [],
          streaming: false,
          delegatedCompletion: {
            parentRunId: run("parent"),
            generation: 2,
            taskIds: report.taskIds.map(node),
          },
          createdAt: at,
          updatedAt: at,
        });
        yield* apply("turn-item.updated", {
          id: TurnItemId.make("item:report"),
          threadId: lead,
          runId: run("carrier"),
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "completed",
          title: null,
          startedAt: at,
          completedAt: at,
          updatedAt: at,
          type: "user_message",
          messageId: reportId,
          createdBy: "agent",
          creationSource: "server",
          inputIntent: carrier.steered ? "steer" : "turn_start",
          text,
          attachments: [],
        });
      }

      // The report as the step built it from every record of the thread.
      const all = yield* store.getThreadRecords(lead, [
        "messages",
        "runs",
        "providerTurns",
        "subagents",
        "turnItems",
      ]);
      const cohort = all.runs.find(({ id }) => id === run("parent"))?.delegatedCompletion;
      const owed =
        cohort?.disposition === "open" &&
        (!all.messages.some(({ id }) => id === reportId) ||
          isUndeliveredMailboxSteer(all, reportId));
      const tasks = all.subagents.filter(({ id }) => cohort?.delivery?.taskIds.includes(id));
      const before = owed
        ? {
            kind: "subagent",
            event: tasks.some(({ status }) => status === "failed") ? "failed" : "completed",
            title: tasks.map((task) => task.title?.trim() || task.id).join(", "),
            threadId: tasks[0]?.remoteChild?.threadId ?? tasks[0]?.childThreadId,
            environmentId: tasks[0]?.remoteChild?.environmentId ?? "environment:continuation",
          }
        : null;
      assert.equal(before?.title ?? null, report.title);

      const dispatched = yield* Queue.unbounded<unknown>();
      const unfiltered: Array<string> = [];
      const layerThreads = Layer.mock(ThreadManagementService.ThreadManagementService)({
        getThreadRecords: (id, fields, filter) => {
          const keys: Record<string, unknown> = {
            runs: filter?.runIds,
            providerTurns: filter?.providerTurnAttemptIds,
            subagents: filter?.subagentIds,
          };
          unfiltered.push(...fields.filter((field) => field in keys && keys[field] === undefined));
          return store.getThreadRecords(id, fields, filter).pipe(Effect.orDie);
        },
        dispatch: (command) => Queue.offer(dispatched, command).pipe(Effect.as({} as never)),
      });
      const layerWorker = ProviderContinuationService.layer.pipe(
        Layer.provide(
          Layer.succeed(ServerEnvironmentIdentity, {
            getEnvironmentId: Effect.succeed(EnvironmentId.make("environment:continuation")),
          }),
        ),
        Layer.provide(layerThreads),
        Layer.provideMerge(ProviderContinuationRequests.layer),
        Layer.provide(IdAllocator.layer),
      );
      yield* Effect.gen(function* () {
        const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
        const wake = { threadId: lead, providerThreadId, driver, detail: null };
        yield* requests.offer({
          ...wake,
          delivery: "message_text",
          delegatedCompletion: {
            parentRunId: run("parent"),
            generation: 2,
            messageId: reportId,
          },
        });
        // One thread's requests run in order, so this one marks that the report's is done.
        const mark = MessageId.make("message:mark");
        yield* requests.offer({ ...wake, messageId: mark });
        const sent: Array<Record<string, unknown>> = [];
        while (sent.at(-1)?.["messageId"] !== mark)
          sent.push((yield* Queue.take(dispatched)) as Record<string, unknown>);
        sent.pop();
        assert.deepEqual(
          sent.map((command) => [
            command["origin"],
            command["messageId"],
            command["delegatedCompletion"],
          ]),
          before === null
            ? []
            : [
                [
                  before,
                  reportId,
                  {
                    parentRunId: run("parent"),
                    generation: 2,
                    taskIds: report.taskIds.map(node),
                  },
                ],
              ],
        );
        for (const id of before === null ? [] : report.taskIds)
          assert.include(String(sent[0]?.["text"]), node(id));
        assert.deepEqual(unfiltered, []);
      }).pipe(Effect.provide(layerWorker), Effect.scoped);
    }).pipe(
      Effect.provide(ProjectionStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))),
    ),
  );
});
