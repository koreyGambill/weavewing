import { useClientSettings } from "~/hooks/useSettings";
import { formatFullTimestamp, formatShortTimestamp } from "~/timestampFormat";

/** A date with its time, on the 12 or 24 hour clock chosen in Settings. */
export function ExactTime({ at }: { readonly at: string | number }) {
  return formatFullTimestamp(
    at,
    useClientSettings((settings) => settings.timestampFormat),
  );
}

/** The time of day alone, on the same clock. */
export function TimeOfDay({ at }: { readonly at: string | number }) {
  return formatShortTimestamp(
    new Date(at).toISOString(),
    useClientSettings((settings) => settings.timestampFormat),
  );
}
