import { useAtomValue } from "@effect/atom-react";
import { collectLimitAccounts } from "@weave/shared/usageLimits";
import * as Schema from "effect/Schema";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { environmentPresentations } from "../../state/presentation";

export const SIDEBAR_USAGE_PINS_KEY = "weave:sidebar-usage-pins:v1";
const SidebarUsagePinsSchema = Schema.NullOr(
  Schema.Struct({ pinned: Schema.Array(Schema.String) }),
);

/** Which limit accounts the sidebar chart shows, shared by the chart and the Usage panel. */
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
