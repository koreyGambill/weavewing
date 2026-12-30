import type { ProfileId, ThreadId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { callerHome, refuseCaller } from "./callerHome.ts";

declare const declared: unique symbol;
/** A read that says whose words it holds. Only `makeReads` makes one, so none can be forgotten. */
type Declared<Read> = Read & { readonly [declared]: true };
export type DeclaredReads<Shape> = { readonly [Name in keyof Shape]: Declared<Shape[Name]> };

type Method = (...args: ReadonlyArray<never>) => unknown;
type Result<Read extends Method> =
  ReturnType<Read> extends Effect.Effect<infer A, unknown, unknown> ? A : never;
/** A read whose first argument names the thread. Any other would pass the wall unasked. */
type OfThread<Read extends Method> = Parameters<Read>[0] extends
  | ThreadId
  | { readonly threadId: ThreadId }
  ? Read
  : never;
interface Homed {
  readonly homeProfileId?: ProfileId;
}

/** The thread a read names: its first argument, or the `threadId` of that. */
const named = (first: unknown): ThreadId | undefined =>
  typeof first === "string"
    ? (first as ThreadId)
    : (first as { readonly threadId?: ThreadId } | undefined)?.threadId;

/**
 * The kinds of reads a store can have. Titles, excerpts, file names and error texts are content,
 * and so are counts and times that tell something about another profile.
 */
export const makeReads = <E>(wall: {
  readonly getHome: (threadId: ThreadId) => Effect.Effect<Homed | null, E>;
  readonly hasProfiles: Effect.Effect<boolean, E>;
  readonly elsewhere: (home: ProfileId | undefined) => Effect.Effect<ReadonlySet<ThreadId>, E>;
  readonly notFound: (threadId: ThreadId) => E;
}) => {
  type Anything = Effect.Effect<unknown, E>;
  const admits = Effect.fnUntraced(function* (threadId: ThreadId | undefined) {
    const caller = yield* callerHome(wall.getHome, wall.hasProfiles, threadId);
    if (caller === undefined) return true;
    if (threadId === undefined) return yield* Effect.die("A read for an agent names no thread.");
    if (caller.threadId === threadId) return true;
    const thread = yield* wall.getHome(threadId);
    return thread === null || thread.homeProfileId === caller.homeProfileId;
  });
  return {
    /** Of one thread. Behind the wall it is as unknown as one that does not exist. */
    ofThread: <Read extends Method>(
      read: OfThread<Read> & Read,
      ...absent: ReadonlyArray<Result<Read>>
    ) =>
      ((...args) => {
        const threadId = named(args[0]);
        return Effect.flatMap(admits(threadId), (admitted) =>
          admitted
            ? (read(...args) as Anything)
            : absent.length > 0
              ? Effect.succeed(absent[0])
              : Effect.fail(wall.notFound(threadId!)),
        );
      }) as Read as Declared<Read>,
    /** Of the thread that the result names, whatever the read was asked by. */
    ofOwner: <Read extends Method>(
      read: Read,
      owner: (found: NonNullable<Result<Read>>) => ThreadId,
    ) =>
      ((...args) =>
        Effect.flatMap(read(...args) as Anything, (found) =>
          found === null
            ? Effect.succeed(null)
            : Effect.map(admits(owner(found as NonNullable<Result<Read>>)), (admitted) =>
                admitted ? found : null,
              ),
        )) as Read as Declared<Read>,
    /** `ofThread` for a stream. */
    ofThreadStream: <Read extends Method>(read: OfThread<Read> & Read) =>
      ((...args) =>
        Stream.unwrap(
          Effect.flatMap(admits(named(args[0])), (admitted) =>
            admitted
              ? Effect.succeed(read(...args) as Stream.Stream<unknown, E>)
              : Effect.fail(wall.notFound(named(args[0])!)),
          ),
        )) as Read as Declared<Read>,
    /** Of several threads. `within` leaves out those that `isKnown` does not let the caller know. */
    ofThreads: <Read extends Method>(
      read: Read,
      within: (result: Result<Read>, isKnown: (threadId: ThreadId) => boolean) => Result<Read>,
    ) =>
      ((...args) =>
        Effect.gen(function* () {
          const caller = yield* callerHome(wall.getHome, wall.hasProfiles);
          const result = (yield* read(...args) as Anything) as Result<Read>;
          if (caller === undefined || !(yield* wall.hasProfiles)) return result;
          const hidden = yield* wall.elsewhere(caller.homeProfileId);
          return within(result, (threadId) => !hidden.has(threadId));
        })) as Read as Declared<Read>,
    /** Of every profile. An agent's work gets it only inside `actingFor(theServer("reason"))`. */
    forServer: <Read extends Method | Effect.Effect<unknown, E>>(read: Read) =>
      (typeof read === "function"
        ? (...args: ReadonlyArray<never>) =>
            Effect.andThen(refuseCaller(wall.hasProfiles), read(...args) as Anything)
        : Effect.andThen(
            refuseCaller(wall.hasProfiles),
            read as Anything,
          )) as Read as Declared<Read>,
    /** What the wall itself is made of, and writes. It tells nobody's words. */
    ofNobody: <Read>(read: Read) => read as Declared<Read>,
  };
};
