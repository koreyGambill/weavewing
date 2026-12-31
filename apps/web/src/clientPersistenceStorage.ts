import { migrateSidebarRowItems } from "@weave/contracts/settings";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";
import { ClientSettingsSchema, type ClientSettings } from "@weave/contracts";

import { getLocalStorageItem, setLocalStorageItem } from "./hooks/useLocalStorage";

const StoredClientSettings = Schema.Unknown.pipe(
  Schema.decodeTo(ClientSettingsSchema, {
    // ClientSettingsSchema validates the migrated value as it decodes.
    decode: SchemaGetter.transform(
      (input) => migrateSidebarRowItems(input) as typeof ClientSettingsSchema.Encoded,
    ),
    encode: SchemaGetter.transform((settings) => settings),
  }),
);

const storedJson = Schema.fromJsonString(StoredClientSettings);
/** Null for text that is damaged. */
export const decodeClientSettings = (text: string): ClientSettings | null =>
  Option.getOrNull(Schema.decodeUnknownOption(storedJson)(text));
export const encodeClientSettings = Schema.encodeSync(Schema.fromJsonString(ClientSettingsSchema));

const CLIENT_SETTINGS_STORAGE_KEY = "weave:client-settings:v1";

function hasWindow(): boolean {
  return typeof window !== "undefined";
}

export function readBrowserClientSettings(): ClientSettings | null {
  if (!hasWindow()) {
    return null;
  }

  return getLocalStorageItem(CLIENT_SETTINGS_STORAGE_KEY, StoredClientSettings);
}

export function writeBrowserClientSettings(settings: ClientSettings): void {
  if (!hasWindow()) {
    return;
  }

  setLocalStorageItem(CLIENT_SETTINGS_STORAGE_KEY, settings, ClientSettingsSchema);
}

/** Storage events fire only for other tabs' writes; a null key means storage was cleared. */
export function subscribeBrowserClientSettingsWrites(onChange: () => void): () => void {
  if (!hasWindow()) {
    return () => undefined;
  }
  const handleStorage = (event: StorageEvent) => {
    if (event.key === CLIENT_SETTINGS_STORAGE_KEY || event.key === null) {
      onChange();
    }
  };
  const target = window;
  target.addEventListener("storage", handleStorage);
  return () => target.removeEventListener("storage", handleStorage);
}
