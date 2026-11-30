import {
  CheckpointScopeId,
  CommandId,
  type OrchestrationV2Checkpoint,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as CheckpointService from "./CheckpointService.ts";
import * as EventSink from "./EventSink.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";

export class CheckpointCaptureExecutionError extends Schema.TaggedError<CheckpointCaptureExecutionError>()(
  "CheckpointCaptureExecutionError",
  {
    threadId: ThreadId,
    runId: RunId,
    scopeId: CheckpointScopeId,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const isCheckpointCaptureExecutionError = Schema.is(CheckpointCaptureExecutionError);

export interface CheckpointCaptureServiceV2Shape {
  readonly execute: (input: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly scopeId: CheckpointScopeId;
  }) => Effect.Effect<void, CheckpointCaptureExecutionError>;
  /** Release a finished run when its capture has exhausted the outbox retry budget. */
  readonly releasePending: CheckpointCaptureServiceV2Shape["execute"];
}

export class CheckpointCaptureServiceV2 extends Context.Service<
  CheckpointCaptureServiceV2,
  CheckpointCaptureServiceV2Shape
>()("t3/orchestration-v2/CheckpointCaptureService/CheckpointCaptureServiceV2") {}

export const layer: Layer.Layer<
  CheckpointCaptureServiceV2,
  never,
  | CheckpointService.CheckpointServiceV2
  | EventSink.EventSinkV2
  | IdAllocator.IdAllocatorV2
  | ProjectionStore.ProjectionStoreV2
  | ThreadCommandExecutor.ThreadCommandExecutor
> = Layer.effect(
  CheckpointCaptureServiceV2,
  Effect.gen(function* () {
    const checkpoints = yield* CheckpointService.CheckpointServiceV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const ids = yield* IdAllocator.IdAllocatorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const commands = yield* ThreadCommandExecutor.ThreadCommandExecutor;

    const execute = Effect.fn("orchestrationV2.checkpointCapture.execute")(function* (input: {
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly scopeId: CheckpointScopeId;
    }) {
      const { run, rootNode, scope, providerThread, preservedCheckpointOrdinals, sideChat } =
        yield* projections.getCheckpointCaptureContext(input.threadId, input);
      // Stopped runs remain terminal; their checkpoint is the next message's rollback point.
      const stopped = run?.status === "interrupted" || run?.status === "cancelled";

      // At-least-once retries also see runs whose failed capture was already released.
      if (
        run !== undefined &&
        ((run.status === "completed" && run.checkpointPending !== true) ||
          (stopped && run.checkpointId !== null))
      ) {
        return;
      }
      // Rollback uses the same lane and can precede a capture retry; preserve the restored workspace and discarded run.
      if (run?.status === "rolled_back") {
        return;
      }

      if (
        run === undefined ||
        (run.status !== "waiting" && run.checkpointPending !== true && !stopped) ||
        rootNode === undefined ||
        scope === undefined ||
        rootNode.checkpointScopeId !== scope.id ||
        providerThread === undefined
      ) {
        return yield* new CheckpointCaptureExecutionError({
          threadId: input.threadId,
          runId: input.runId,
          scopeId: input.scopeId,
          cause: "The persisted checkpoint capture target is incomplete or was discarded.",
        });
      }

      const capturedAt = yield* DateTime.now;
      const baselineOrdinalWithinScope = Math.max(0, run.ordinal - 1);
      const isPreserved = (ordinalWithinScope: number) =>
        preservedCheckpointOrdinals.includes(ordinalWithinScope);
      // A scope opened by a checkout change starts at its own baseline, not at thread start.
      const scopeStartOrdinal = scope.baselineOrdinalWithinScope ?? 0;
      // The baselines this capture materializes are attributed to the run materializing them. The
      // thread's scope may already be a later run's: one queued meanwhile, or sent after Stop.
      const materializeBaseline = (ordinalWithinScope: number) =>
        checkpoints.materializeBaselineCheckpoint({
          scope,
          ordinalWithinScope,
          nodeId: rootNode.id,
          capturedAt: run.requestedAt,
          forceMissing: sideChat,
        });
      const threadStartCheckpoint =
        baselineOrdinalWithinScope === scopeStartOrdinal || isPreserved(scopeStartOrdinal)
          ? null
          : yield* materializeBaseline(scopeStartOrdinal);
      const baselineCheckpoint = isPreserved(baselineOrdinalWithinScope)
        ? null
        : yield* materializeBaseline(baselineOrdinalWithinScope);
      const checkpoint = yield* checkpoints.capture({
        scope,
        runId: run.id,
        nodeId: rootNode.id,
        ordinalWithinScope: run.ordinal,
        appRunOrdinal: run.ordinal,
        capturedAt,
        forceMissing: sideChat,
      });
      const commandId = CommandId.make(`command:effect:checkpoint.capture:${run.id}`);
      const captureEvents: ReadonlyArray<OrchestrationV2DomainEvent> = [
        ...(threadStartCheckpoint === null
          ? []
          : [
              {
                id: yield* ids.allocate.event({ threadId: input.threadId, commandId }),
                type: "checkpoint.captured" as const,
                threadId: input.threadId,
                nodeId: threadStartCheckpoint.nodeId,
                driver: providerThread.driver,
                providerInstanceId: run.providerInstanceId,
                occurredAt: capturedAt,
                payload: threadStartCheckpoint,
              },
            ]),
        ...(baselineCheckpoint === null
          ? []
          : [
              {
                id: yield* ids.allocate.event({ threadId: input.threadId, commandId }),
                type: "checkpoint.captured" as const,
                threadId: input.threadId,
                nodeId: baselineCheckpoint.nodeId,
                driver: providerThread.driver,
                providerInstanceId: run.providerInstanceId,
                occurredAt: capturedAt,
                payload: baselineCheckpoint,
              },
            ]),
        {
          id: yield* ids.allocate.event({ threadId: input.threadId, commandId }),
          type: "checkpoint.captured",
          threadId: input.threadId,
          runId: run.id,
          nodeId: rootNode.id,
          driver: providerThread.driver,
          providerInstanceId: run.providerInstanceId,
          occurredAt: capturedAt,
          payload: checkpoint,
        },
        {
          id: yield* ids.allocate.event({ threadId: input.threadId, commandId }),
          type: "turn-item.updated",
          threadId: input.threadId,
          runId: run.id,
          nodeId: rootNode.id,
          driver: providerThread.driver,
          providerInstanceId: run.providerInstanceId,
          occurredAt: capturedAt,
          payload: makeCheckpointTurnItem({
            idAllocator: ids,
            run,
            rootNode,
            providerThread,
            checkpoint,
            completedAt: capturedAt,
          }),
        },
      ];
      yield* commands.withLock(
        input.threadId,
        Effect.gen(function* () {
          const { runs } = yield* projections.getThreadRecords(input.threadId, ["runs"], {
            runIds: [run.id],
          });
          const current = runs[0];
          if (
            current?.checkpointPending === true &&
            current.activeAttemptId !== run.activeAttemptId
          ) {
            return yield* new CheckpointCaptureExecutionError({
              ...input,
              cause: "The checkpoint target changed during capture.",
            });
          }
          if (
            current === undefined ||
            current.activeAttemptId !== run.activeAttemptId ||
            current.checkpointId !== null ||
            current.status === "rolled_back" ||
            (current.checkpointPending !== true &&
              current.status !== "waiting" &&
              current.status !== "interrupted" &&
              current.status !== "cancelled")
          )
            return;
          const legacyWaiting = current.status === "waiting";
          const {
            checkpointPending: _pending,
            delegatedCompletion: _cohort,
            ...settledRun
          } = current;
          yield* eventSink.commitCommand({
            commandId,
            threadId: input.threadId,
            commandType: "checkpoint.capture",
            acceptedAt: capturedAt,
            effects: [],
            events: [
              ...captureEvents,
              {
                id: yield* ids.allocate.event({ threadId: input.threadId, commandId }),
                type: "run.updated",
                threadId: input.threadId,
                runId: run.id,
                nodeId: rootNode.id,
                providerInstanceId: run.providerInstanceId,
                occurredAt: capturedAt,
                payload: legacyWaiting
                  ? {
                      ...settledRun,
                      status: "completed",
                      completedAt: capturedAt,
                      checkpointId: checkpoint.id,
                    }
                  : { ...settledRun, checkpointId: checkpoint.id },
              },
              ...(legacyWaiting
                ? [
                    {
                      id: yield* ids.allocate.event({ threadId: input.threadId, commandId }),
                      type: "node.updated" as const,
                      threadId: input.threadId,
                      runId: run.id,
                      nodeId: rootNode.id,
                      providerInstanceId: run.providerInstanceId,
                      occurredAt: capturedAt,
                      payload: {
                        ...rootNode,
                        status: "completed" as const,
                        completedAt: capturedAt,
                        checkpointScopeId: scope.id,
                      },
                    },
                  ]
                : []),
            ],
          });
        }),
      );
    });

    return CheckpointCaptureServiceV2.of({
      releasePending: Effect.fn("CheckpointCaptureServiceV2.releasePending")(function (input) {
        return commands
          .withLock(
            input.threadId,
            Effect.gen(function* () {
              const { runs } = yield* projections.getThreadRecords(input.threadId, ["runs"], {
                runIds: [input.runId],
              });
              const run = runs[0];
              if (run?.checkpointPending !== true) return;
              const { checkpointPending: _pending, delegatedCompletion: _cohort, ...payload } = run;
              const now = yield* DateTime.now;
              const commandId = CommandId.make(
                `command:effect:checkpoint.capture:${run.id}:release`,
              );
              yield* eventSink.commitCommand({
                commandId,
                threadId: input.threadId,
                commandType: "checkpoint.capture.release",
                acceptedAt: now,
                effects: [],
                events: [
                  {
                    id: yield* ids.allocate.event({ threadId: input.threadId, commandId }),
                    type: "run.updated",
                    threadId: input.threadId,
                    runId: run.id,
                    providerInstanceId: run.providerInstanceId,
                    occurredAt: now,
                    payload,
                  },
                ],
              });
            }),
          )
          .pipe(
            Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.void }),
            Effect.mapError((cause) => new CheckpointCaptureExecutionError({ ...input, cause })),
          );
      }),
      execute: Effect.fn("CheckpointCaptureServiceV2.execute")(function (input) {
        return execute(input).pipe(
          Effect.mapError((cause) =>
            isCheckpointCaptureExecutionError(cause)
              ? cause
              : new CheckpointCaptureExecutionError({ ...input, cause }),
          ),
        );
      }),
    });
  }),
);

function makeCheckpointTurnItem(input: {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly run: OrchestrationV2Run;
  readonly rootNode: OrchestrationV2ExecutionNode;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly checkpoint: OrchestrationV2Checkpoint;
  readonly completedAt: DateTime.Utc;
}): OrchestrationV2TurnItem {
  return {
    id: input.idAllocator.derive.turnItemFromProviderItem({
      driver: input.providerThread.driver,
      nativeItemId: `checkpoint:${input.checkpoint.id}`,
    }),
    threadId: input.run.threadId,
    runId: input.run.id,
    nodeId: input.rootNode.id,
    providerThreadId: input.providerThread.id,
    providerTurnId: input.rootNode.providerTurnId,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: input.run.ordinal * 100 + 99,
    status: "completed",
    title: null,
    startedAt: input.completedAt,
    completedAt: input.completedAt,
    updatedAt: input.completedAt,
    type: "checkpoint",
    checkpointId: input.checkpoint.id,
    scopeId: input.checkpoint.scopeId,
    files: input.checkpoint.files,
  };
}
