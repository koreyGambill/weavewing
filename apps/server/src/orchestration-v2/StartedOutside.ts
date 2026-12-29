import type { OrchestrationV2ThreadShell, ThreadId } from "@weave/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { isLocalCli, localCliThread, McpInvocationContext } from "../mcp/McpInvocationContext.ts";

/** Set around work whose caller is gone, such as the run of a task that came from outside. */
export const StartedOutside = Context.Reference<boolean>("weave/orchestration-v2/StartedOutside", {
  defaultValue: () => false,
});

type OutsideMarks = Pick<OrchestrationV2ThreadShell, "linkOrigin" | "startedOutside">;

export const isOutsideThread = (thread: OutsideMarks | null) =>
  thread !== null && (thread.startedOutside === true || thread.linkOrigin !== undefined);

/**
 * Whether the current work comes from outside this machine: through any sign-in but its own
 * command line, from a thread that such a sign-in or a linked machine started, or from a task one
 * of them wrote. Work without an agent caller, such as the user's own, does not.
 */
export const callerIsOutside = Effect.fnUntraced(function* <E, R>(
  getThread: (threadId: ThreadId) => Effect.Effect<OutsideMarks | null, E, R>,
) {
  if (yield* StartedOutside) return true;
  const scope = Option.getOrUndefined(yield* Effect.serviceOption(McpInvocationContext));
  if (scope === undefined) return false;
  if (scope.thread === undefined) {
    if (!isLocalCli(scope.client)) return true;
    // An agent's shell names its thread, so work from outside keeps its mark through a command.
    const threadId = localCliThread(scope.client);
    return threadId !== undefined && isOutsideThread(yield* getThread(threadId));
  }
  return isOutsideThread(yield* getThread(scope.thread.threadId));
});
