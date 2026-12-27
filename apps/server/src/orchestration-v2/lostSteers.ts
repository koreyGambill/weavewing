import type {
  MessageId,
  OrchestrationV2ConversationMessage,
  OrchestrationV2ExecutionNode,
  OrchestrationV2HeldByRestart,
  OrchestrationV2ProviderTurn,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  OrchestrationV2TurnItem,
} from "@weave/contracts";
import type { IdAllocatorV2Derive } from "@weave/provider-core/server/IdAllocator";
import type * as DateTime from "effect/DateTime";

import type { OrchestrationEffectV2 } from "./EffectOutbox.ts";
import { isOverrideSteer } from "./overrideSteer.ts";

type UserMessageItem = Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }>;

/** A message that a restart kept from the turn it was sent into, with the queued run that holds it. */
export interface HeldSteer {
  readonly run: OrchestrationV2Run;
  readonly attempt: OrchestrationV2RunAttempt;
  readonly rootNode: OrchestrationV2ExecutionNode;
  readonly message: OrchestrationV2ConversationMessage;
  readonly item: UserMessageItem;
}

/**
 * Finds the user's messages that ending turns may not have got, and moves each into a held run of
 * its own. A delivery nobody picked up was never sent. One that had started, or that the provider
 * still marks as unread, may have arrived. Any other message did. Returns the ending runs without
 * the messages they lose.
 */
export function holdLostSteers(input: {
  readonly ending: ReadonlyArray<OrchestrationV2Run>;
  readonly lastRunOrdinal: number;
  readonly attempts: ReadonlyArray<OrchestrationV2RunAttempt>;
  /** Turns of the ending runs' current attempts, ended ones included. */
  readonly providerTurns: ReadonlyArray<Pick<OrchestrationV2ProviderTurn, "runAttemptId">>;
  readonly items: ReadonlyArray<OrchestrationV2TurnItem>;
  readonly messages: ReadonlyMap<MessageId, OrchestrationV2ConversationMessage>;
  /** Steers and steering restarts that were not settled when the server ended. */
  readonly deliveries: ReadonlyArray<Pick<OrchestrationEffectV2, "request" | "attemptCount">>;
  readonly isUserPrompt: (message: OrchestrationV2ConversationMessage) => boolean;
  readonly derive: IdAllocatorV2Derive;
  readonly now: DateTime.Utc;
}): {
  readonly ending: ReadonlyArray<OrchestrationV2Run>;
  readonly held: ReadonlyArray<HeldSteer>;
} {
  const { derive, now } = input;
  const held: Array<HeldSteer> = [];
  const ending = input.ending.map((run) => {
    const own = input.items
      .filter(
        (item): item is UserMessageItem => item.type === "user_message" && item.runId === run.id,
      )
      .toSorted((a, b) => a.ordinal - b.ordinal);
    const attempt = input.attempts.find((candidate) => candidate.id === run.activeAttemptId);
    // This turn ended to start again with the message, which then leads the run.
    const restartedFor =
      attempt?.reason === "steering_restart" &&
      !input.providerTurns.some((turn) => turn.runAttemptId === attempt.id)
        ? run.userMessageId
        : undefined;
    const reasonFor = (item: UserMessageItem): OrchestrationV2HeldByRestart | undefined => {
      const delivery = input.deliveries.find(({ request }) =>
        item.messageId === restartedFor
          ? request.type === "provider-turn.restart" && request.runId === run.id
          : request.type === "provider-turn.steer" && request.messageId === item.messageId,
      );
      if (delivery?.attemptCount === 0) return "not-sent";
      return delivery !== undefined || item.messageId === restartedFor || item.status === "pending"
        ? "maybe-received"
        : undefined;
    };
    const lost = own.flatMap((item) => {
      const message = input.messages.get(item.messageId);
      if (
        (item.inputIntent !== "steer" && item.inputIntent !== "promoted_queued_to_steer") ||
        item.declinedRequestId !== undefined ||
        message === undefined ||
        !input.isUserPrompt(message) ||
        isOverrideSteer(message.origin)
      )
        return [];
      const reason = reasonFor(item);
      return reason === undefined ? [] : [{ item, message, reason }];
    });
    const kept = own.filter((item) => !lost.some((entry) => entry.item === item));
    if (lost.length === 0 || kept[0] === undefined) return run;

    for (const { item, message, reason } of lost) {
      const ordinal = input.lastRunOrdinal + held.length + 1;
      const runId = derive.run({ threadId: run.threadId, ordinal });
      const rootNodeId = derive.rootNode({ runId });
      const attemptId = derive.runAttempt({ runId, attemptOrdinal: 1 });
      const { providerInstanceId, modelSelection, providerThreadId } = run;
      const steered = input.deliveries.find(
        ({ request }) =>
          request.type === "provider-turn.steer" && request.messageId === item.messageId,
      )?.request;
      const waiting = { status: "pending" as const, startedAt: null, completedAt: null };
      held.push({
        run: {
          id: runId,
          threadId: run.threadId,
          ordinal,
          providerInstanceId,
          modelSelection:
            (steered?.type === "provider-turn.steer" ? steered.modelSelection : undefined) ??
            modelSelection,
          providerThreadId,
          userMessageId: item.messageId,
          rootNodeId,
          activeAttemptId: attemptId,
          status: "queued",
          queueHeld: true,
          heldByRestart: reason,
          requestedAt: message.createdAt,
          startedAt: null,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        },
        attempt: {
          id: attemptId,
          runId,
          attemptOrdinal: 1,
          rootNodeId,
          providerInstanceId,
          providerThreadId: providerThreadId!,
          providerTurnId: null,
          reason: "initial",
          ...waiting,
        },
        rootNode: {
          id: rootNodeId,
          threadId: run.threadId,
          runId,
          parentNodeId: null,
          rootNodeId,
          kind: "root_turn",
          countsForRun: true,
          providerThreadId,
          providerTurnId: null,
          nativeItemRef: null,
          runtimeRequestId: null,
          checkpointScopeId: null,
          ...waiting,
        },
        message: { ...message, runId, nodeId: rootNodeId, updatedAt: now },
        item: {
          ...item,
          runId,
          nodeId: rootNodeId,
          providerTurnId: null,
          inputIntent: "queued_turn",
          updatedAt: now,
          ...waiting,
        },
      });
    }
    const gone = new Set(lost.map(({ item }) => item.messageId));
    return {
      ...run,
      ...(gone.has(run.userMessageId)
        ? // A steering restart listed only its own message, so the earlier ones come from the thread.
          {
            userMessageId: kept[0].messageId,
            inputMessageIds: kept.map(({ messageId }) => messageId),
          }
        : { inputMessageIds: run.inputMessageIds?.filter((id) => !gone.has(id)) }),
    };
  });
  return { ending, held };
}
