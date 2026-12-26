import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";

/**
 * Lets subscribers that need the same read share the one that is running. One that has ended is
 * forgotten, so nothing is kept.
 *
 * A read is the same only if it starts from the same sequence, sends goals with or without their
 * plans alike, and was asked for when the events went equally far. Whoever was just told of a change must not join a read that began before it.
 */
export const makeSharedReads = <A, E>(scope: Scope.Scope) => {
  const running = new Map<string, Deferred.Deferred<A, E>>();
  return (from: number | "list", through: number, plans: boolean, read: Effect.Effect<A, E>) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.suspend(() => {
        const name = `${from} to ${through}${plans ? " with plans" : ""}`;
        const joined = running.get(name);
        if (joined !== undefined) return restore(Deferred.await(joined));
        const answer = Deferred.makeUnsafe<A, E>();
        running.set(name, answer);
        // In the service's scope: it goes on when the subscriber that began it leaves.
        return Effect.interruptible(read).pipe(
          Effect.onExit((exit) => {
            running.delete(name);
            return Deferred.done(answer, exit);
          }),
          Effect.forkIn(scope),
          Effect.andThen(restore(Deferred.await(answer))),
        );
      }),
    );
};
