import type { ProfileId, ThreadId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { isLocalCli, localCliThread, McpInvocationContext } from "../mcp/McpInvocationContext.ts";

/**
 * The profile the calling agent belongs to, wrapped because the first profile has no id. Undefined
 * for the user's own work, which no profile limits. An outside program, a linked computer and a
 * command line that names no thread have no profile of their own and count as the first.
 */
export const callerHome = Effect.fnUntraced(function* <E, R>(
  getThread: (
    threadId: ThreadId,
  ) => Effect.Effect<{ readonly homeProfileId?: ProfileId } | null, E, R>,
) {
  const scope = Option.getOrUndefined(yield* Effect.serviceOption(McpInvocationContext));
  if (scope === undefined) return undefined;
  const threadId =
    scope.thread?.threadId ?? (isLocalCli(scope.client) ? localCliThread(scope.client) : undefined);
  const thread = threadId === undefined ? null : yield* getThread(threadId);
  return { threadId, homeProfileId: thread?.homeProfileId };
});
