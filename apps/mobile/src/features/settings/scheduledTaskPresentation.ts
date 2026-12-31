const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export function formatScheduledTaskInterval(everyMs: number): string {
  const units = [
    [7 * DAY, "week"],
    [DAY, "day"],
    [HOUR, "hour"],
    [MINUTE, "minute"],
    [1_000, "second"],
    [1, "millisecond"],
  ] as const;
  let remaining = everyMs;
  const parts: string[] = [];
  for (const [size, unit] of units) {
    const count = Math.floor(remaining / size);
    if (count === 0) continue;
    if (count === 1 && remaining === everyMs && remaining === size) return `Every ${unit}`;
    parts.push(`${count} ${unit}${count === 1 ? "" : "s"}`);
    remaining %= size;
  }
  return `Every ${parts.join(" ")}`;
}

function calendarDay(date: Date, timeZone: string | undefined): number {
  // Compare calendar days, not 24-hour spans: DST days can have 23 or 25 hours.
  const part = (options: Intl.DateTimeFormatOptions) =>
    Number(new Intl.DateTimeFormat("en-US", { ...options, timeZone }).format(date));
  return (
    Date.UTC(part({ year: "numeric" }), part({ month: "numeric" }) - 1, part({ day: "numeric" })) /
    DAY
  );
}

/** `timeZone` is the one the schedule beside it is written in; without it, the phone's. */
export function formatNextScheduledTaskRun(
  nextRunAt: string,
  now: number,
  timeZone?: string,
): string {
  const next = new Date(nextRunAt);
  const current = new Date(now);
  const remaining = next.getTime() - now;
  if (!Number.isFinite(remaining)) return "Next run unavailable";
  if (remaining <= 0) return "Next run due";

  const days = calendarDay(next, timeZone) - calendarDay(current, timeZone);
  if (days === 0) {
    if (remaining < MINUTE) return "Next run in less than a minute";
    const minutes = Math.round(remaining / MINUTE);
    const unit = minutes < 60 ? "minute" : "hour";
    const count = minutes < 60 ? minutes : Math.round(remaining / HOUR);
    return `Next run in ${count} ${unit}${count === 1 ? "" : "s"}`;
  }

  const time = next.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", timeZone });
  if (days === 1) return `Next run tomorrow at ${time}`;
  // The same weekday a week on would read as today, so it gets its date.
  if (days < 7) {
    return `Next run ${next.toLocaleDateString([], { weekday: "long", timeZone })} at ${time}`;
  }
  const date = next.toLocaleDateString([], {
    month: "short",
    day: "numeric",
    timeZone,
    ...(next.getFullYear() !== current.getFullYear() ? { year: "numeric" as const } : {}),
  });
  return `Next run ${date} at ${time}`;
}

interface WebhookDeliveryOutcome {
  readonly outcome: string;
  readonly pendingWindow?: boolean | undefined;
}

const WEBHOOK_DELIVERY_LABELS: Readonly<Record<string, string>> = {
  dispatch_failed: "Run failed",
  duplicate: "Duplicate",
  coalesced: "Coalesced",
  filtered: "Filtered",
  rejected_signature: "Bad signature",
  disabled: "Automation paused",
  rate_limited: "Rate limited",
  expired: "Too old",
};

export function webhookDeliveryLabel(delivery: WebhookDeliveryOutcome): string {
  if (delivery.outcome === "accepted") return delivery.pendingWindow ? "Opened window" : "Ran";
  return WEBHOOK_DELIVERY_LABELS[delivery.outcome] ?? delivery.outcome.replaceAll("_", " ");
}

export function webhookDeliveryLabelClassName(delivery: WebhookDeliveryOutcome): string {
  if (delivery.outcome === "dispatch_failed" || delivery.outcome === "rejected_signature") {
    return "text-danger-foreground";
  }
  return delivery.outcome === "accepted" && !delivery.pendingWindow
    ? "text-foreground"
    : "text-foreground-secondary";
}
