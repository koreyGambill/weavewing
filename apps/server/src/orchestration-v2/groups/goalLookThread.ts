import {
  CommandId,
  MessageId,
  type OrchestrationV2Command,
  type OrchestrationV2Run,
  ThreadId,
} from "@weave/contracts";

import { restartContinuationMessageId } from "../restartContinuationMessage.ts";

const THREAD_PREFIX = "goal-look:";
/** Whether the thread takes one look at a goal. Only the server creates threads under this name. */
export const isGoalLookThread = (threadId: ThreadId) => threadId.startsWith(THREAD_PREFIX);

/**
 * A look's thread, commands and message are named after the look, so starting it again after a crash
 * names the same ones and changes nothing.
 */
export const goalLookThreadId = (lookId: string) => ThreadId.make(`${THREAD_PREFIX}${lookId}`);
export const goalLookMessageId = (lookId: string) => MessageId.make(`goal-look:${lookId}`);
export const goalLookCommandId = (lookId: string, step: string) =>
  CommandId.make(`server:goal-look:${lookId}:${step}`);

/**
 * Whether a message is the one that starts its thread's look, or goes on with it after a restart.
 * A look takes no other, from nobody: what it finds must be its own.
 */
export const isGoalLookMessage = ({
  threadId,
  messageId,
  createdBy,
  creationSource,
  restartContinuationOfRunId: source,
}: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>) =>
  createdBy !== "user" &&
  creationSource === "server" &&
  (messageId === goalLookMessageId(threadId.slice(THREAD_PREFIX.length)) ||
    (source !== undefined && messageId === restartContinuationMessageId(source)));

type LookRun = Pick<
  OrchestrationV2Run,
  "id" | "userMessageId" | "inputMessageIds" | "restartContinuationOfRunId"
>;
/**
 * Whether `run` is the turn the server started for this look, or that turn going on after a
 * restart. A turn that any other message started or joined is not the look.
 */
export function isGoalLookRun(
  run: LookRun | undefined,
  runs: ReadonlyArray<LookRun>,
  lookId: string,
) {
  let current = run;
  for (let left = runs.length; current !== undefined && left > 0; left--) {
    const own = [current.userMessageId, goalLookMessageId(lookId)];
    if (current.inputMessageIds?.some((id) => !own.includes(id))) return false;
    if (current.userMessageId === goalLookMessageId(lookId)) return true;
    const source = current.restartContinuationOfRunId;
    if (source === undefined || current.userMessageId !== restartContinuationMessageId(source))
      return false;
    current = runs.find(({ id }) => id === source);
  }
  return false;
}
