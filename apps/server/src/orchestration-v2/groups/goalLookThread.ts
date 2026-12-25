import { CommandId, MessageId, type OrchestrationV2Run, ThreadId } from "@weave/contracts";

import { restartContinuationMessageId } from "../RestartContinuation.ts";

/**
 * A look's thread, commands and message are named after the look, so starting it again after a crash
 * names the same ones and changes nothing.
 */
export const goalLookThreadId = (lookId: string) => ThreadId.make(`goal-look:${lookId}`);
export const goalLookMessageId = (lookId: string) => MessageId.make(`goal-look:${lookId}`);
export const goalLookCommandId = (lookId: string, step: string) =>
  CommandId.make(`server:goal-look:${lookId}:${step}`);

type LookRun = Pick<OrchestrationV2Run, "id" | "userMessageId" | "restartContinuationOfRunId">;
/**
 * Whether `run` is the turn the server started for this look, or that turn going on after a
 * restart. A turn that any other message started in the same thread is not the look.
 */
export function isGoalLookRun(
  run: LookRun | undefined,
  runs: ReadonlyArray<LookRun>,
  lookId: string,
) {
  let current = run;
  for (let left = runs.length; current !== undefined && left > 0; left--) {
    if (current.userMessageId === goalLookMessageId(lookId)) return true;
    const source = current.restartContinuationOfRunId;
    if (source === undefined || current.userMessageId !== restartContinuationMessageId(source))
      return false;
    current = runs.find(({ id }) => id === source);
  }
  return false;
}
