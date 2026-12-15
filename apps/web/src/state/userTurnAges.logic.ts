import { scopedThreadKey } from "@weave/client-runtime/environment";
import {
  USER_TURN_AGES_MAX_THREADS,
  USER_TURN_AGES_MAX_TIMES,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
} from "@weave/contracts";

/** A time in a thread whose turn age a surface shows, such as when a question was asked. */
export interface TurnAgeRequest {
  readonly thread: ScopedThreadRef;
  /** ISO time; absent from older servers, so it has no age. */
  readonly at: string | null | undefined;
}

/** One environment's read: each thread with the times to measure in it. */
export type TurnAgeGroup = readonly [
  EnvironmentId,
  ReadonlyArray<readonly [ThreadId, ReadonlyArray<string>]>,
];

/** The time as the server stores it, or null when it is not a time. */
const normalizedTurnAgeTime = (at: string | null | undefined): string | null => {
  if (at === null || at === undefined) return null;
  const ms = Date.parse(at);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
};

/**
 * The requests as one read per environment, sorted and without repeats so the same rows always
 * make the same read, and cut to what one read accepts.
 */
export function groupTurnAgeRequests(
  requests: ReadonlyArray<TurnAgeRequest>,
): ReadonlyArray<TurnAgeGroup> {
  const byEnvironment = new Map<EnvironmentId, Map<ThreadId, Set<string>>>();
  for (const { thread, at } of requests) {
    const time = normalizedTurnAgeTime(at);
    if (time === null) continue;
    let threads = byEnvironment.get(thread.environmentId);
    if (threads === undefined) {
      threads = new Map();
      byEnvironment.set(thread.environmentId, threads);
    }
    let times = threads.get(thread.threadId);
    if (times === undefined) {
      times = new Set();
      threads.set(thread.threadId, times);
    }
    times.add(time);
  }
  return [...byEnvironment]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([environmentId, threads]): TurnAgeGroup => [
      environmentId,
      [...threads]
        .toSorted(([a], [b]) => a.localeCompare(b))
        .slice(0, USER_TURN_AGES_MAX_THREADS)
        .map(([threadId, times]) => [
          threadId,
          [...times].toSorted().slice(-USER_TURN_AGES_MAX_TIMES),
        ]),
    ]);
}

/** The key a turn age is kept under in the map `useUserTurnAges` returns. */
export const turnAgeKey = (thread: ScopedThreadRef, at: string) =>
  `${scopedThreadKey(thread)}@${at}`;

/** How many prompts the user typed in `thread` since `at`, or null while unknown. */
export function turnAgeOf(
  ages: ReadonlyMap<string, number>,
  thread: ScopedThreadRef,
  at: string | null | undefined,
): number | null {
  const time = normalizedTurnAgeTime(at);
  return time === null ? null : (ages.get(turnAgeKey(thread, time)) ?? null);
}
