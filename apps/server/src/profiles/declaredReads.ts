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
/** The methods that cannot be `ofThread`: they name no thread, or cannot fail as the wall does. */
type Others<Shape, E> = {
  [Name in keyof Shape]: Shape[Name] extends Method
    ? [OfThread<Shape[Name]>] extends [never]
      ? Name
      : ReturnType<Shape[Name]> extends
            | Effect.Effect<unknown, infer F, unknown>
            | Stream.Stream<unknown, infer F, unknown>
        ? [E] extends [F]
          ? never
          : Name
        : Name
    : Name;
}[keyof Shape];
/** What a store says of its methods. Those it does not name are `ofThread`. */
interface Said<Shape> {
  /** They keep to the caller's profile inside, each in the way given. `callers.test.ts` lists them. */
  readonly checksItself?: { readonly [how: string]: ReadonlyArray<keyof Shape> };
  readonly forServer?: ReadonlyArray<keyof Shape>;
  readonly ofNobody?: ReadonlyArray<keyof Shape>;
  /** `ofThread`, with what each answers behind the wall. */
  readonly absent?: { readonly [Name in keyof Shape]?: unknown };
}
type Named<S> =
  | (S extends { readonly checksItself: infer How }
      ? Extract<How[keyof How], ReadonlyArray<unknown>>[number]
      : never)
  | (S extends { readonly forServer: ReadonlyArray<infer Name> } ? Name : never)
  | (S extends { readonly ofNobody: ReadonlyArray<infer Name> } ? Name : never)
  | (S extends { readonly absent: infer Absent } ? keyof Absent : never);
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
  /** The read where the wall is open, else the refusal. */
  const gate = (open: Effect.Effect<boolean, E>, read: unknown, refusal: Anything) =>
    Stream.isStream(read)
      ? Stream.unwrap(
          Effect.flatMap(open, (yes) =>
            yes ? Effect.succeed(read) : (refusal as Effect.Effect<never, E>),
          ),
        )
      : Effect.flatMap(open, (yes) => (yes ? (read as Anything) : refusal));
  const ofThread = <Read extends Method>(
    read: OfThread<Read> & Read,
    ...absent: ReadonlyArray<Result<Read>>
  ) =>
    ((...args) => {
      const threadId = named(args[0]);
      const refusal =
        absent.length > 0
          ? Effect.succeed(absent[0])
          : Effect.failSync(() => wall.notFound(threadId!));
      return gate(admits(threadId), read(...args), refusal);
    }) as Read as Declared<Read>;
  const forServer = <Read>(read: Read) => {
    const open = Effect.as(refuseCaller(wall.hasProfiles), true);
    return (typeof read === "function"
      ? (...args: ReadonlyArray<unknown>) => gate(open, read(...args), Effect.void)
      : gate(open, read, Effect.void)) as Read as Declared<Read>;
  };
  return {
    /** Of one thread. Behind the wall it is as unknown as one that does not exist. */
    ofThread,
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
    /** Of every profile, for the user. Other work has to say `theServer("reason")`. */
    forServer,
    /** What the wall itself is made of, and writes. It tells nobody's words. */
    ofNobody: <Read>(read: Read) => read as Declared<Read>,
    /** A whole store. It does not compile while a method that names no thread is not named here. */
    declareStore: <Shape extends object, const S extends Said<Shape>>(
      store: Shape,
      said: S &
        ([Exclude<Others<Shape, E>, Named<S>>] extends [never]
          ? unknown
          : { readonly undeclared: Exclude<Others<Shape, E>, Named<S>> }),
    ) => {
      const {
        checksItself = {},
        forServer: served = [],
        ofNobody = [],
        absent = {},
      }: Said<Shape> = said;
      const asIs = new Set<PropertyKey>([...ofNobody, ...Object.values(checksItself).flat()]);
      const declare = (name: string, read: unknown) =>
        asIs.has(name)
          ? read
          : new Set<PropertyKey>(served).has(name)
            ? forServer(read)
            : ofThread(
                read as never,
                ...(name in absent ? [absent[name as keyof Shape] as never] : []),
              );
      return Object.fromEntries(
        Object.entries(store).map(([name, read]) => [name, declare(name, read)]),
      ) as DeclaredReads<Shape>;
    },
  };
};
