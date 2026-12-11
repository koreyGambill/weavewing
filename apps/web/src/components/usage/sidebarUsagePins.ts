import { useAtomValue } from "@effect/atom-react";
import { collectLimitAccounts } from "@weave/shared/usageLimits";
import * as Schema from "effect/Schema";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { environmentPresentations } from "../../state/presentation";

export const SIDEBAR_USAGE_PINS_KEY = "weave:sidebar-usage-pins:v1";
// Every field is optional so values saved before order and icons existed, `{ pinned }` or `null`,
// still read.
const SidebarUsagePinsSchema = Schema.NullOr(
  Schema.Struct({
    pinned: Schema.optional(Schema.Array(Schema.String)),
    order: Schema.optional(Schema.Array(Schema.String)),
    showIcons: Schema.optional(Schema.Boolean),
  }),
);

/** Which limit accounts the sidebar chart shows, in what order and with which marks. */
export function useSidebarUsagePins() {
  return useLocalStorage(SIDEBAR_USAGE_PINS_KEY, null, SidebarUsagePinsSchema);
}

/** The accounts the sidebar chart can show, from every environment whatever the panel selects. */
export function useSidebarLimitAccounts() {
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  return collectLimitAccounts(presentations, {
    includeUnavailable: true,
    preferWindowObservation: true,
  });
}
