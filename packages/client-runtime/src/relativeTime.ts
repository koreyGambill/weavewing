export type RelativeTimeParts = { value: string; suffix: string | null };

/** A duration in its largest whole unit: `just now`, then minutes, hours and days, with `ago`. */
export function formatRelativeElapsed(elapsedMs: number): RelativeTimeParts {
  const seconds = Math.floor(elapsedMs / 1000);
  if (seconds < 60) return { value: "just now", suffix: null };
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return { value: `${minutes}m`, suffix: "ago" };
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return { value: `${hours}h`, suffix: "ago" };
  const days = Math.floor(hours / 24);
  return { value: `${days}d`, suffix: "ago" };
}

/** "In 13h", or "Now" for a time that is due. */
export function untilLabel(at: number, nowMs: number): string {
  const ms = at - nowMs;
  if (ms < 60_000) return "Now";
  return `In ${formatRelativeElapsed(ms).value}`;
}

const DATE_FROM_MS = 28 * 24 * 60 * 60_000;

/** How long ago a message came, or null from four weeks on, when its date says more. */
export function messageAge(at: string, nowMs: number): string | null {
  const elapsed = nowMs - Date.parse(at);
  if (!(elapsed < DATE_FROM_MS)) return null;
  const { value, suffix } = formatRelativeElapsed(Math.max(0, elapsed));
  return suffix ? `${value} ${suffix}` : value;
}
