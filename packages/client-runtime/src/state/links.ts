import type { LinksSearchInput } from "@weave/contracts";
import * as DateTime from "effect/DateTime";

/** The date ranges Links offers: the last 1, 7 or 30 days, everything, or explicit bounds. */
export type LinkDateRange =
  | "1d"
  | "7d"
  | "30d"
  | "all"
  | { readonly since?: string; readonly until?: string };

const PRESET_DAYS = { "1d": 1, "7d": 7, "30d": 30 } as const;

/**
 * The `since` and `until` fields for a range, measured back from `nowMs`. Compute them once
 * when the range is chosen and keep them while paging, or the cursor stops matching its filter.
 */
export function linkDateBounds(
  range: LinkDateRange,
  nowMs: number,
): Pick<LinksSearchInput, "since" | "until"> {
  if (range === "all") return {};
  if (typeof range === "object") {
    return {
      ...(range.since === undefined ? {} : { since: range.since }),
      ...(range.until === undefined ? {} : { until: range.until }),
    };
  }
  return {
    since: DateTime.formatIso(
      DateTime.subtract(DateTime.makeUnsafe(nowMs), { days: PRESET_DAYS[range] }),
    ),
  };
}
