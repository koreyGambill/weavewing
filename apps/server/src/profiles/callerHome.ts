import type { ProfileId, ThreadId } from "@weave/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { isLocalCli, localCliThread, McpInvocationContext } from "../mcp/McpInvocationContext.ts";

/** A thread, whose profile is read when it is needed, or a stored profile; the first has no id. */
type Actor = { readonly threadId: ThreadId } | { readonly homeProfileId: ProfileId | undefined };

/**
 * Set around work that goes on after the call or message that caused it, such as an automation's
 * run or a stored effect, with whom it is for. Without it such work would pass for the user's.
 * Where no profile was stored, set the first one, never nothing.
 */
export const ActsFor = Context.Reference<Actor | undefined>("weave/profiles/ActsFor", {
  defaultValue: () => undefined,
});

/** Whether the current work is an agent's, and so kept to a profile. */
export const isKeptToProfile = Effect.gen(function* () {
  return (
    Option.isSome(yield* Effect.serviceOption(McpInvocationContext)) ||
    (yield* ActsFor) !== undefined
  );
});

/**
 * The profile the current work is kept to. Undefined for the user's own work, which no profile
 * limits. An outside program, a linked computer and a command line that names no thread have no
 * profile of their own and count as the first.
 */
export const callerHome = Effect.fnUntraced(function* <E, R>(
  getThread: (
    threadId: ThreadId,
  ) => Effect.Effect<{ readonly homeProfileId?: ProfileId } | null, E, R>,
) {
  const scope = Option.getOrUndefined(yield* Effect.serviceOption(McpInvocationContext));
  const actor = scope === undefined ? yield* ActsFor : undefined;
  if (scope === undefined && actor === undefined) return undefined;
  if (actor !== undefined && "homeProfileId" in actor)
    return { threadId: undefined, homeProfileId: actor.homeProfileId };
  const threadId =
    actor?.threadId ??
    scope?.thread?.threadId ??
    (isLocalCli(scope?.client) ? localCliThread(scope?.client) : undefined);
  const thread = threadId === undefined ? null : yield* getThread(threadId);
  return { threadId, homeProfileId: thread?.homeProfileId };
});
