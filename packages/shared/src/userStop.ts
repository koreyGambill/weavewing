/** A goal's helper as its newest turn left it. */
export interface HelperTurn {
  readonly live: boolean;
  readonly endedAt: string | null;
  readonly status: string | undefined;
  /** The user's stop reached the turn before it ended. */
  readonly stopped: boolean;
}

/**
 * The helper that the user's stop cut last, while nobody has worked on the goal since. One that
 * just finished as the stop came says nothing either way.
 */
export function userStop<T extends HelperTurn>(
  helpers: readonly T[],
  reportedAt: string | undefined,
): T | null {
  if (helpers.some(({ live }) => live)) return null;
  const time = (at: string | null | undefined) => (at ? Date.parse(at) : 0);
  const last = helpers
    .filter(({ stopped, status }) => !stopped || status === "interrupted" || status === "cancelled")
    .reduce<T | null>((a, b) => (a && time(a.endedAt) >= time(b.endedAt) ? a : b), null);
  return last?.stopped && time(reportedAt) < time(last.endedAt) ? last : null;
}
