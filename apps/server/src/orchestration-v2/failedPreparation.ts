import {
  ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2TurnItem,
} from "@weave/contracts";
import type { IdAllocatorV2Derive } from "@weave/provider-core/server/IdAllocator";
import type * as DateTime from "effect/DateTime";

import { WORKSPACE_PREPARATION_INPUT } from "./ProjectionStore.ts";

type PreparationItem = Extract<OrchestrationV2TurnItem, { readonly type: "command_execution" }>;
type WithoutId<Event> = Event extends unknown ? Omit<Event, "id"> : never;

export interface RunPreparation {
  readonly run: OrchestrationV2Run;
  readonly attempt: OrchestrationV2RunAttempt;
  readonly rootNode: OrchestrationV2ExecutionNode;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly preparationItem: PreparationItem;
}

/** What a run whose workspace is prepared consists of, or null when a part is missing. */
export function findRunPreparation(
  projection: {
    readonly attempts: ReadonlyArray<OrchestrationV2RunAttempt>;
    readonly nodes: ReadonlyArray<OrchestrationV2ExecutionNode>;
    readonly providerThreads: ReadonlyArray<OrchestrationV2ProviderThread>;
    readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
  },
  run: OrchestrationV2Run,
): RunPreparation | null {
  const attempt = projection.attempts.find((candidate) => candidate.id === run.activeAttemptId);
  const rootNode = projection.nodes.find((candidate) => candidate.id === run.rootNodeId);
  const providerThread = projection.providerThreads.find(
    (candidate) => candidate.id === run.providerThreadId,
  );
  const preparationItem = projection.turnItems.find(
    (candidate): candidate is PreparationItem =>
      candidate.runId === run.id &&
      candidate.type === "command_execution" &&
      candidate.input === WORKSPACE_PREPARATION_INPUT,
  );
  return attempt === undefined ||
    rootNode === undefined ||
    providerThread === undefined ||
    preparationItem === undefined
    ? null
    : { run, attempt, rootNode, providerThread, preparationItem };
}

/** Ends a run whose workspace could not be prepared, in the state that offers Retry. */
export function failedPreparationEvents(input: {
  readonly preparation: RunPreparation;
  /** Items of the thread. A provider handoff that waits for this run ends with it. */
  readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
  readonly failure: OrchestrationV2ProviderFailure;
  readonly derive: IdAllocatorV2Derive;
  /** Position of the error in the thread. */
  readonly ordinal: number;
  readonly now: DateTime.Utc;
}): ReadonlyArray<WithoutId<OrchestrationV2DomainEvent>> {
  const { now } = input;
  const { run, attempt, rootNode, providerThread, preparationItem } = input.preparation;
  const scope = {
    threadId: run.threadId,
    runId: run.id,
    nodeId: rootNode.id,
    providerInstanceId: run.providerInstanceId,
    occurredAt: now,
  };
  const failed = { status: "failed" as const, completedAt: now };
  const title = "Workspace preparation failed";
  return [
    { ...scope, type: "run-attempt.updated", payload: { ...attempt, ...failed } },
    { ...scope, type: "node.updated", payload: { ...rootNode, ...failed } },
    ...input.turnItems.flatMap((item) =>
      item.runId === run.id && item.type === "handoff" && item.status === "running"
        ? [
            {
              ...scope,
              type: "turn-item.updated" as const,
              payload: { ...item, ...failed, updatedAt: now },
            },
          ]
        : [],
    ),
    {
      ...scope,
      type: "turn-item.updated",
      payload: {
        ...preparationItem,
        ...failed,
        title,
        output: input.failure.message,
        exitCode: 1,
        updatedAt: now,
      },
    },
    {
      ...scope,
      type: "turn-item.updated",
      payload: {
        id: input.derive.turnItemFromProviderItem({
          driver: providerThread.driver,
          nativeItemId: `workspace-preparation-failure:${run.id}`,
        }),
        threadId: run.threadId,
        runId: run.id,
        nodeId: rootNode.id,
        providerThreadId: providerThread.id,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: input.ordinal,
        ...failed,
        title,
        startedAt: now,
        updatedAt: now,
        type: "error",
        failure: {
          ...input.failure,
          code: ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
        },
      },
    },
    { ...scope, type: "run.updated", payload: { ...run, ...failed } },
  ];
}
