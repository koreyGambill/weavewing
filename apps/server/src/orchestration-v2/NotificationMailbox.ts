import {
  latestProviderTurnForAttempt,
  type MessageId,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import { isBufferedProviderNotification } from "@t3tools/shared/queuedRunOrder";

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

/** Acceptance and receipts cannot commit atomically; reuse message ids for at-least-once delivery. */
export function isUndeliveredMailboxSteer(
  projection: Pick<OrchestrationV2ThreadProjection, "messages" | "runs" | "providerTurns">,
  messageId: MessageId,
): boolean {
  const message = projection.messages.find((candidate) => candidate.id === messageId);
  if (message?.delegatedCompletion === undefined) return false;
  const run = projection.runs.find((candidate) => candidate.id === message.runId);
  return (
    run !== undefined &&
    run.userMessageId !== message.id &&
    !run.inputMessageIds?.includes(message.id) &&
    (["completed", "failed", "interrupted", "cancelled", "rolled_back"].includes(run.status) ||
      latestProviderTurnForAttempt(projection.providerTurns, run.activeAttemptId)?.status ===
        "completed")
  );
}
