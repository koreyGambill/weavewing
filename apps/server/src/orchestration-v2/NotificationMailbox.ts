import {
  latestProviderTurnForAttempt,
  type MessageId,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
} from "@weave/contracts";
import { isBufferedProviderNotification } from "@weave/shared/queuedRunOrder";

export { isBufferedProviderNotification };

/**
 * Whether Stop holds a queued run carrying this message. Stop cancels a buffered notification
 * outright and a delegated-task completion with its cohort, so only the rest stay queued.
 */
export function stopHoldsQueuedMessage(
  message: Parameters<typeof isBufferedProviderNotification>[0],
): boolean {
  return !isBufferedProviderNotification(message) && message.delegatedCompletion === undefined;
}

/**
 * Whether the message joined this run while its turn was running. Only the provider's acceptance
 * then says that the agent got it: the end of the run does not. The message's own item records how
 * it was sent, also for runs that an older version wrote.
 */
export function steeredInto(
  run: Pick<OrchestrationV2Run, "id" | "userMessageId">,
  turnItems: OrchestrationV2ThreadProjection["turnItems"],
  messageId: MessageId,
): boolean {
  return (
    run.userMessageId !== messageId &&
    turnItems.some(
      (item) =>
        item.type === "user_message" &&
        item.messageId === messageId &&
        item.runId === run.id &&
        (item.inputIntent === "steer" || item.inputIntent === "promoted_queued_to_steer"),
    )
  );
}

/**
 * Whether a report whose delivery is still open has to be sent again. Acceptance and receipts
 * cannot commit atomically; reuse message ids for at-least-once delivery.
 */
export function isUndeliveredMailboxSteer(
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "messages" | "runs" | "providerTurns" | "turnItems"
  >,
  messageId: MessageId,
): boolean {
  const message = projection.messages.find((candidate) => candidate.id === messageId);
  if (message?.delegatedCompletion === undefined) return false;
  const run = projection.runs.find((candidate) => candidate.id === message.runId);
  return (
    run !== undefined &&
    run.userMessageId !== message.id &&
    (steeredInto(run, projection.turnItems, message.id) ||
      !run.inputMessageIds?.includes(message.id)) &&
    (["completed", "failed", "interrupted", "cancelled", "rolled_back"].includes(run.status) ||
      latestProviderTurnForAttempt(projection.providerTurns, run.activeAttemptId)?.status ===
        "completed")
  );
}
