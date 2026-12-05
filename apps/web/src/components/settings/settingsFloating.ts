import { useMatches } from "@tanstack/react-router";
import * as Schema from "effect/Schema";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useMediaQuery } from "../../hooks/useMediaQuery";

const SETTINGS_FLOATING_STORAGE_KEY = "t3code:settings-floating";
const SETTINGS_FLOAT_MEDIA_QUERY = "(min-width: 1024px)";

function isSettingsPage(pathname: string) {
  return pathname === "/settings" || pathname.startsWith("/settings/");
}

export function useSettingsFloatPreference() {
  return useLocalStorage(SETTINGS_FLOATING_STORAGE_KEY, false, Schema.Boolean);
}

export function useSettingsFloatAvailable() {
  return useMediaQuery(SETTINGS_FLOAT_MEDIA_QUERY);
}

export function useSettingsFloating() {
  const [floating] = useSettingsFloatPreference();
  const available = useSettingsFloatAvailable();
  const settingsOpen = useMatches({
    select: (matches) => matches.some((match) => isSettingsPage(match.pathname)),
  });
  return floating && available && settingsOpen;
}
