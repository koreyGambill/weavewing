import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, ThreadId } from "./baseSchemas.ts";

/** The most prompts a turn age counts exactly; past it the age reads as "99+ turns ago". */
export const USER_TURN_AGE_LIMIT = 99;

/** The most threads, and times per thread, one turn-age read accepts. */
export const USER_TURN_AGES_MAX_THREADS = 100;
export const USER_TURN_AGES_MAX_TIMES = 100;

/** Times in each thread to measure, such as when a question was asked. */
export const ThreadUserTurnAgesInput = Schema.Struct({
  threads: Schema.Array(
    Schema.Struct({
      threadId: ThreadId,
      at: Schema.Array(IsoDateTime).check(Schema.isMaxLength(USER_TURN_AGES_MAX_TIMES)),
    }),
  ).check(Schema.isMaxLength(USER_TURN_AGES_MAX_THREADS)),
});
export type ThreadUserTurnAgesInput = typeof ThreadUserTurnAgesInput.Type;

/**
 * For each requested thread, in request order, how many prompts the user wrote in it after each
 * time in `at`, in the same order. Only prompts a person typed count, not agent, system, resume
 * or scheduled messages. A count past `USER_TURN_AGE_LIMIT` is `USER_TURN_AGE_LIMIT + 1`, and
 * null means unknown: the thread is gone or the time is not a time.
 */
export const ThreadUserTurnAges = Schema.Struct({
  threads: Schema.Array(
    Schema.Struct({
      threadId: ThreadId,
      turns: Schema.Array(Schema.NullOr(NonNegativeInt)),
    }),
  ),
});
export type ThreadUserTurnAges = typeof ThreadUserTurnAges.Type;

/**
 * A turn age as compact secondary text: "This turn", "1 turn ago", "N turns ago" or "99+ turns
 * ago". Null for an unknown age, so a caller shows nothing rather than a guess.
 */
export function userTurnAgeLabel(turns: number | null | undefined): string | null {
  if (turns === null || turns === undefined) return null;
  if (turns === 0) return "This turn";
  if (turns === 1) return "1 turn ago";
  return turns > USER_TURN_AGE_LIMIT ? `${USER_TURN_AGE_LIMIT}+ turns ago` : `${turns} turns ago`;
}
