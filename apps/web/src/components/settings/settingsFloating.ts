import { useMatches } from "@tanstack/react-router";
import * as Schema from "effect/Schema";

import { getLocalStorageItem, useLocalStorage } from "../../hooks/useLocalStorage";
import { useMediaQuery } from "../../hooks/useMediaQuery";

const SETTINGS_FLOATING_STORAGE_KEY = "weave:settings-floating";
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

/** Reads the same state as `useSettingsFloating` from outside React, for an open Settings page. */
export function isSettingsFloatingNow(): boolean {
  try {
    return (
      getLocalStorageItem(SETTINGS_FLOATING_STORAGE_KEY, Schema.Boolean) === true &&
      window.matchMedia(SETTINGS_FLOAT_MEDIA_QUERY).matches
    );
  } catch {
    return false;
  }
}
