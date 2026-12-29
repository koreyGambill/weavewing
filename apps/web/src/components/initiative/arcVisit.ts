import type { EnvironmentId, GroupId } from "@weave/contracts";
import * as Schema from "effect/Schema";

import { getLocalStorageItem, setLocalStorageItem } from "../../hooks/useLocalStorage";

const HOUR_MS = 60 * 60_000;
/** Whoever returns sooner has not been away: the news of the visit before stays. */
const SAME_VISIT_MS = HOUR_MS / 2;

const ArcVisit = Schema.Struct({
  /** What the news of the visit are counted from; null on the first visit. */
  since: Schema.NullOr(Schema.Finite),
  /** The newest thing seen here, by the server's clock like `since`. The next visit counts from it. */
  until: Schema.NullOr(Schema.Finite),
  /** When the arc was last on screen, by this device's clock. */
  seenAt: Schema.Finite,
});
type ArcVisit = typeof ArcVisit.Type;

const key = (environmentId: EnvironmentId, arcId: GroupId) =>
  `weave:arc-visit:${environmentId}:${arcId}`;

/** The visit that begins now, on this device. */
export function nextArcVisit(before: ArcVisit | null, now: number): ArcVisit {
  if (before === null) return { since: null, until: null, seenAt: now };
  const returns = now - before.seenAt < SAME_VISIT_MS;
  return { ...before, since: returns ? before.since : (before.until ?? before.since), seenAt: now };
}

function readArcVisit(environmentId: EnvironmentId, arcId: GroupId) {
  try {
    return getLocalStorageItem(key(environmentId, arcId), ArcVisit);
  } catch {
    // An unreadable memory is none.
    return null;
  }
}

export const beginArcVisit = (environmentId: EnvironmentId, arcId: GroupId, now: number) =>
  nextArcVisit(readArcVisit(environmentId, arcId), now);

const later = (a: number | null, b: number | null) =>
  a === null || b === null ? (a ?? b) : Math.max(a, b);

/** Keeps what was seen. Another window may have seen more, so it never moves back. */
export function rememberArcVisit(environmentId: EnvironmentId, arcId: GroupId, visit: ArcVisit) {
  const known = readArcVisit(environmentId, arcId);
  const since = later(visit.since, known?.since ?? null);
  const until = later(visit.until, known?.until ?? null);
  try {
    setLocalStorageItem(key(environmentId, arcId), { ...visit, since, until }, ArcVisit);
  } catch {
    // Without storage every visit is the first.
  }
}

/** When the news begin: at the newest thing seen before, or a day ago on the first visit. */
export const newsSince = ({ since, seenAt }: ArcVisit) => since ?? seenAt - 24 * HOUR_MS;
