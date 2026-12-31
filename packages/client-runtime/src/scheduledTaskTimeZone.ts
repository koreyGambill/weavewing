import * as DateTime from "effect/DateTime";

/**
 * Short label for the server zone a fixed-time schedule runs in. With a run time it names
 * that instant's offset (PST/PDT); without one it uses the generic name (PT).
 */
export function scheduleTimeZoneLabel(
  timeZone: string | undefined,
  runAt?: string | null,
): string | undefined {
  if (timeZone === undefined) return undefined;
  if (timeZone === "Etc/UTC" || timeZone === "UTC" || timeZone === "GMT") return "UTC";
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      timeZoneName: runAt ? "short" : "shortGeneric",
    }).formatToParts(runAt ? DateTime.toEpochMillis(DateTime.makeUnsafe(runAt)) : undefined);
    const start = parts.findIndex((part) => part.type === "timeZoneName");
    if (start === -1) return undefined;
    // The name ends the text. The iPhone's engine cuts it up: "GMT", then "+" and "9" as literals.
    return parts
      .slice(start)
      .map((part) => part.value)
      .join("");
  } catch {
    return undefined;
  }
}
