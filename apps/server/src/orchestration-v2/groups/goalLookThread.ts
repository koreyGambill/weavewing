import { CommandId, MessageId, ThreadId } from "@weave/contracts";

/**
 * A look's thread, commands and message are named after the look, so starting it again after a crash
 * names the same ones and changes nothing.
 */
export const goalLookThreadId = (lookId: string) => ThreadId.make(`goal-look:${lookId}`);
export const goalLookMessageId = (lookId: string) => MessageId.make(`goal-look:${lookId}`);
export const goalLookCommandId = (lookId: string, step: string) =>
  CommandId.make(`server:goal-look:${lookId}:${step}`);
