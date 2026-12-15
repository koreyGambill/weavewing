import { USER_TURN_AGES_MAX_TIMES } from "@weave/contracts";

/** The time as the server stores it, or null when it is not a time. */
const normalizedTime = (at: string | null | undefined): string | null => {
  if (at === null || at === undefined) return null;
  const ms = Date.parse(at);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
};

/**
 * The times to ask one thread's turn ages for: sorted and without repeats, so the same rows make
 * the same read, and the newest that one read accepts.
 */
export function turnAgeTimes(ats: ReadonlyArray<string | null | undefined>): ReadonlyArray<string> {
  const times = new Set<string>();
  for (const at of ats) {
    const time = normalizedTime(at);
    if (time !== null) times.add(time);
  }
  return [...times].sort().slice(-USER_TURN_AGES_MAX_TIMES);
}

/** The server's answer for `times` by time; a time it could not measure is left out. */
export function turnAgesByTime(
  times: ReadonlyArray<string>,
  turns: ReadonlyArray<number | null>,
): ReadonlyMap<string, number> {
  const ages = new Map<string, number>();
  times.forEach((time, index) => {
    const count = turns[index];
    if (count !== null && count !== undefined) ages.set(time, count);
  });
  return ages;
}

/** How many prompts the user typed since `at`, or null while unknown. */
export function turnAgeOf(
  ages: ReadonlyMap<string, number>,
  at: string | null | undefined,
): number | null {
  const time = normalizedTime(at);
  return time === null ? null : (ages.get(time) ?? null);
}
