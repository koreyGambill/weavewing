import type { ScopedThreadRef } from "@weave/contracts";
import * as Schema from "effect/Schema";

import { writeLocalStorageValue } from "../../hooks/useLocalStorage";

/** A thread workspace's stored choices by tile or tab id, such as a theme id or a tab's name. */
export const TILE_PREFERENCES = Schema.Record(Schema.String, Schema.String);
export const EMPTY_TILE_PREFERENCES: typeof TILE_PREFERENCES.Type = {};

const workspaceKey = (ref: ScopedThreadRef) => `${ref.environmentId}:${ref.threadId}`;
export const tileThemesKey = (ref: ScopedThreadRef) => `weave:tile-themes:${workspaceKey(ref)}`;
export const tabThemesKey = (ref: ScopedThreadRef) => `weave:tab-themes:${workspaceKey(ref)}`;
export const tabNamesKey = (ref: ScopedThreadRef) => `weave:tab-names:${workspaceKey(ref)}`;

/** Carries a tab's theme and name to the id the tab takes when it is renamed. */
export function moveTabPreferences(ref: ScopedThreadRef, from: string, to: string) {
  for (const key of [tabThemesKey(ref), tabNamesKey(ref)]) {
    writeLocalStorageValue(
      key,
      (stored) => {
        const value = stored[from];
        if (value === undefined) return stored;
        const { [from]: _moved, ...rest } = stored;
        return { ...rest, [to]: value };
      },
      EMPTY_TILE_PREFERENCES,
      TILE_PREFERENCES,
    );
  }
}
