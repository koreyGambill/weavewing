import { MessageId, type RunId } from "@weave/contracts";

/** The message that goes on with a run the server's restart interrupted. */
export const restartContinuationMessageId = (sourceRunId: RunId) =>
  MessageId.make(`message:restart-continuation:${sourceRunId}`);
