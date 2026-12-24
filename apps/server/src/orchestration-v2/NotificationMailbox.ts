import {
  latestProviderTurnForAttempt,
  type MessageId,
  type OrchestrationV2ThreadProjection,
} from "@weave/contracts";
import { isBufferedProviderNotification } from "@weave/shared/queuedRunOrder";

export { isBufferedProviderNotification };

/** Every message about helpers waiting for an approval or gone silent has an id starting with this. */
export const STALL_NOTICE_MESSAGE_PREFIX = "message:delegated-task-stall:";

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
