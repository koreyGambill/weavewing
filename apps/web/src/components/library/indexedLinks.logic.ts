import type { LinkEntry, LinksSearchInput } from "@weave/contracts";

export type RangeChoice = "1d" | "7d" | "30d" | "all" | "custom";

/** The bounds a range covers, fixed when it is chosen so a cursor keeps matching its filter. */
export interface ChosenRange {
  readonly choice: RangeChoice;
  readonly bounds: Pick<LinksSearchInput, "since" | "until">;
}

export const ALL_TIME: ChosenRange = { choice: "all", bounds: {} };

/** A day picked in a date field, as the instant it starts, or nothing if unset. */
function dayStart(day: string, utc: boolean, offsetDays = 0): string | undefined {
  if (!day) return undefined;
  const date = new Date(`${day}T00:00:00${utc ? "Z" : ""}`);
  if (Number.isNaN(date.getTime())) return undefined;
  if (utc) date.setUTCDate(date.getUTCDate() + offsetDays);
  else date.setDate(date.getDate() + offsetDays);
  return date.toISOString();
}

/**
 * The range from the start of `from` through the end of `until`, either open, in UTC days when
 * times show in UTC and local days otherwise, so the days match the times the list shows.
 */
export function customRange(from: string, until: string, utc = false): ChosenRange["bounds"] {
  const since = dayStart(from, utc);
  // The until day is included, so the range ends as the next day starts.
  const before = dayStart(until, utc, 1);
  return {
    ...(since === undefined ? {} : { since }),
    ...(before === undefined ? {} : { until: before }),
  };
}

/** Whether a range limits anything; a custom range with no day picked does not. */
export function hasBounds(range: ChosenRange): boolean {
  return range.bounds.since !== undefined || range.bounds.until !== undefined;
}

/** Whether a range ends before it starts, which matches nothing. */
export function isInverted(range: ChosenRange): boolean {
  const { since, until } = range.bounds;
  return since !== undefined && until !== undefined && Date.parse(since) >= Date.parse(until);
}

/** Whether `added` falls inside a range; an undated row shows only while nothing bounds it. */
export function withinRange(added: string | undefined, range: ChosenRange): boolean {
  if (!hasBounds(range)) return true;
  if (!added) return false;
  const time = Date.parse(added);
  const { since, until } = range.bounds;
  return (
    (since === undefined || time >= Date.parse(since)) &&
    (until === undefined || time < Date.parse(until))
  );
}

/** A checklist ticket keeps its tracked state in place of an indexed duplicate on any page. */
export function pinnedTicketFilter(
  rows: ReadonlyArray<{ readonly kind: string; readonly label: string }>,
) {
  const tickets = new Set(rows.filter((row) => row.kind === "ticket").map((row) => row.label));
  return (entry: Pick<LinkEntry, "kind" | "target">) =>
    entry.kind === "ticket" && tickets.has(entry.target);
}
