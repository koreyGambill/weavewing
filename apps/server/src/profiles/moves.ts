import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

/** How often work is built again after a move before its caller's own retry takes over. */
const REBUILDS = 2;

/** The count of moves that the work under way began with. */
export const BegunAt = Context.Reference<number | undefined>("weave/profiles/BegunAt", {
  defaultValue: () => undefined,
});

/** A thread, arc or folder changed its profile since the work that wanted to write began. */
export class ThreadsMovedError extends Schema.TaggedError<ThreadsMovedError>()(
  "ThreadsMovedError",
  {},
) {
  override get message(): string {
    return "Threads are being moved to another profile. Try again.";
  }
}

/** How often anything changed its profile. */
export const moveCount = Effect.fnUntraced(function* (sql: SqlClient.SqlClient) {
  const [row] = yield* sql<{ readonly moves: number }>`SELECT moves FROM profile_moves`;
  return row?.moves ?? 0;
});

/** Raises the count, in the transaction that changes a profile. Threads have a trigger for it. */
export const countMove = (sql: SqlClient.SqlClient) =>
  sql`UPDATE profile_moves SET moves = moves + 1`;

/** For the transaction that writes: fails when something has moved since `begunAt`. */
export const requireUnmoved = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  begunAt: number | undefined,
) {
  if (begunAt !== undefined && (yield* moveCount(sql)) !== begunAt)
    return yield* new ThreadsMovedError();
});

/**
 * Runs work that reads homes, or words of several threads, and then writes what it made of them.
 * Nothing it writes commits once something has moved since it began, and it then starts again.
 */
export const whileUnmoved =
  (sql: SqlClient.SqlClient) =>
  <A, E, R>(work: Effect.Effect<A, E, R>) => {
    const from = (
      rebuilds: number,
    ): Effect.Effect<A, E | Effect.Error<ReturnType<typeof moveCount>>, R> =>
      Effect.flatMap(moveCount(sql), (begunAt) =>
        work.pipe(
          Effect.provideService(BegunAt, begunAt),
          Effect.catch((error) =>
            Effect.flatMap(moveCount(sql), (now) =>
              now === begunAt || rebuilds === 0 ? Effect.fail(error) : from(rebuilds - 1),
            ),
          ),
        ),
      );
    return from(REBUILDS);
  };
