import { useClientSettings } from "~/hooks/useSettings";
import { formatFullTimestamp } from "~/timestampFormat";

/** A date with its time, on the 12 or 24 hour clock chosen in Settings. */
export function ExactTime({ at }: { readonly at: string | number }) {
  return formatFullTimestamp(
    at,
    useClientSettings((settings) => settings.timestampFormat),
  );
}
