import type { ProfileId, ThreadId } from "@weave/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { StartedByService, unstatedCallers } from "./unstatedCallers.ts";
import { isLocalCli, localCliThread, McpInvocationContext } from "../mcp/McpInvocationContext.ts";

/** A thread, whose profile is read when it is needed, or a stored profile; the first has no id. */
type KeptActor =
  | { readonly threadId: ThreadId }
  | { readonly homeProfileId: ProfileId | undefined };
type Actor =
  | KeptActor
  /** The user, or the server itself for the reason it gives. No profile limits either. */
  | { readonly unlimited: "user" | { readonly because: string } }
  /** Background work that said nothing; see `backgroundCaller`. */
  | { readonly unstated: true };

export const theUser: Actor = { unlimited: "user" };
/**
 * The server's own work, which must see every profile. Give the reason in words. Use it only where
 * nothing it reads reaches an agent, and otherwise name the thread or profile the work is for.
 * `callers.test.ts` lists every place.
 */
export const theServer = (because: string): Actor => ({ unlimited: { because } });

/**
 * Whom the current work is for. A request of the user's app and a tool call say it on arrival. Set
 * it around work that goes on after them or starts by itself, such as an automation's run. Where no
 * profile was stored, set the first one, never nothing.
 */
export const ActsFor = Context.Reference<Actor | undefined>("weave/profiles/ActsFor", {
  defaultValue: () => undefined,
});

/** States whom work is for; see `ActsFor`. */
export const actingFor = (actor: Actor) => Effect.provideService(ActsFor, actor);

const isKept = (actor: Actor | undefined): actor is KeptActor =>
  actor !== undefined && ("threadId" in actor || "homeProfileId" in actor);
/** The server states its own work inside an agent's call too, so that counts before the call. */
const isServer = (actor: Actor | undefined) =>
  actor !== undefined && "unlimited" in actor && actor.unlimited !== "user";

/** Whether the server works for itself, so that nobody's profile is meant. */
export const isServerWork = Effect.map(ActsFor, isServer);

/** Whether the current work is an agent's, and so kept to a profile. */
export const isKeptToProfile = Effect.gen(function* () {
  const actor = yield* ActsFor;
  if (isServer(actor)) return false;
  return Option.isSome(yield* Effect.serviceOption(McpInvocationContext)) || isKept(actor);
});

/** Runs work in the background for whoever starts it, or marks that nobody was named. */
export const backgroundCaller = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  Effect.updateService(work, ActsFor, (actor) => actor ?? ({ unstated: true } as const));

class UnstatedCallerError extends Schema.TaggedError<UnstatedCallerError>()("UnstatedCallerError", {
  place: Schema.String,
  agents: Schema.optional(Schema.Literal(true)),
}) {
  override get message(): string {
    return this.agents === true
      ? `An agent's work in ${this.place} reads what belongs to every profile. Say why with theServer.`
      : `Work in ${this.place} reads what belongs to a profile without saying whom it is for. Set ActsFor.`;
  }
}

/** The spans around the current work, innermost first. */
const place = Effect.map(Effect.option(Effect.currentSpan), (span) => {
  const names: Array<string> = [];
  for (let at = Option.getOrUndefined(span); at?._tag === "Span" && names.length < 4;)
    (names.push(at.name), (at = Option.getOrUndefined(at.parent) as typeof at));
  return names.join(" < ") || "an unnamed place";
});
const reported = new Set<string>();

/** Fails with a second profile. With one it works as before, and is logged once per place. */
const refuse = Effect.fnUntraced(function* <E, R>(
  hasProfiles: Effect.Effect<boolean, E, R>,
  agents?: true,
) {
  const error = new UnstatedCallerError({ place: yield* place, agents });
  if (unstatedCallers.alwaysFail || (yield* hasProfiles)) return yield* Effect.die(error);
  if (reported.has(error.place)) return;
  reported.add(error.place);
  yield* Effect.logWarning(error.message);
});
const isUnstated = (actor: Actor | undefined) =>
  actor !== undefined
    ? Effect.succeed("unstated" in actor)
    : unstatedCallers.alwaysFail
      ? StartedByService
      : Effect.succeed(true);

/** Refuses what holds every profile to an agent's work, and to work that states nobody. */
export const refuseCaller = Effect.fnUntraced(function* <E, R>(
  hasProfiles: Effect.Effect<boolean, E, R>,
) {
  if (yield* isKeptToProfile) yield* refuse(hasProfiles, true);
  else if (yield* isUnstated(yield* ActsFor)) yield* refuse(hasProfiles);
});

/**
 * The profile the current work is kept to. Undefined for the user's own work and the server's,
 * which no profile limits. An outside program, a linked computer and a command line that names no
 * thread have no profile of their own and count as the first.
 */
export const callerHome = Effect.fnUntraced(function* <E, R>(
  getThread: (
    threadId: ThreadId,
  ) => Effect.Effect<{ readonly homeProfileId?: ProfileId } | null, E, R>,
  hasProfiles: Effect.Effect<boolean, E, R>,
  /** The thread it is asked about. Its own agent, or a single profile, needs no home read. */
  about?: ThreadId,
) {
  const stated = yield* ActsFor;
  if (isServer(stated)) return undefined;
  const scope = Option.getOrUndefined(yield* Effect.serviceOption(McpInvocationContext));
  const actor = scope === undefined ? stated : undefined;
  if (scope === undefined && !isKept(actor)) {
    if (yield* isUnstated(actor)) yield* refuse(hasProfiles);
    return undefined;
  }
  if (isKept(actor) && "homeProfileId" in actor)
    return { threadId: undefined, homeProfileId: actor.homeProfileId };
  const threadId =
    (isKept(actor) && "threadId" in actor ? actor.threadId : undefined) ??
    scope?.thread?.threadId ??
    (isLocalCli(scope?.client) ? localCliThread(scope?.client) : undefined);
  if (about !== undefined && (threadId === about || !(yield* hasProfiles)))
    return { threadId: about, homeProfileId: undefined };
  const thread = threadId === undefined ? null : yield* getThread(threadId);
  return { threadId, homeProfileId: thread?.homeProfileId };
});
