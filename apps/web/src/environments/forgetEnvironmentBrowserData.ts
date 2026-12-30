import {
  DROPDOWN_BROWSER_PROFILE_ID,
  type EnvironmentId,
  resolveBrowserProfiles,
} from "@weave/contracts";

import { previewBridge } from "../components/preview/previewBridge";
import { ensureClientSettingsHydrated, getClientSettings } from "../hooks/useSettings";

/** Deletes the desktop browser's sign-ins and files for a server. Each server has its own. */
export async function forgetEnvironmentBrowserData(environmentId: EnvironmentId): Promise<void> {
  const bridge = previewBridge;
  if (!bridge) return;
  // Before the settings are loaded, only the built-in profiles are known.
  await ensureClientSettingsHydrated();
  await Promise.all(
    [
      ...resolveBrowserProfiles(getClientSettings().browserProfiles).map(({ id }) => id),
      DROPDOWN_BROWSER_PROFILE_ID,
    ].flatMap((id) => [
      bridge.clearCookies(environmentId, id),
      bridge.clearCache(environmentId, id),
    ]),
  );
}
