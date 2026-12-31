import { PROFILE_CLIENT_SETTING_KEYS, type ProfileId } from "@weave/contracts";
import { type ClientSettings, DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import * as Struct from "effect/Struct";

import { decodeClientSettings, encodeClientSettings } from "../clientPersistenceStorage";
import {
  APPLIED_DEFAULT_APPEARANCE_STORAGE_PREFIX,
  APPLIED_DEFAULT_THEME_STORAGE_PREFIX,
  THEME_APPEARANCE_MODE_STORAGE_KEY,
  THEME_FOLLOW_SYSTEM_STORAGE_KEY,
  THEME_HALVES_STORAGE_KEY,
  THEME_STORAGE_KEY,
} from "../themePalette";
import {
  clientSettingsKeyOf as keyOf,
  ofBrowser,
  profileKeyOf,
  readStored,
  storedKeys,
  writeStored,
} from "./profileStorage";

const KEY = /^weave:client-settings:profile:(.+):v1$/;

/** What a further profile has for itself on this device. The first one's stay in today's file. */
type OwnSettings = Pick<ClientSettings, (typeof PROFILE_CLIENT_SETTING_KEYS)[number]>;
const ownPartOf = (settings: ClientSettings): OwnSettings =>
  Struct.pick(settings, PROFILE_CLIENT_SETTING_KEYS);

const known = new Map<string, OwnSettings | null>();
const joined = new Map<string, { stored: ClientSettings; own: OwnSettings; all: ClientSettings }>();

function readOwn(id: string): OwnSettings | null {
  const before = known.get(id);
  if (before !== undefined) return before;
  const text = readStored(ofBrowser, keyOf(id));
  // Damaged, it starts with the defaults: another profile's settings would be worse.
  const own =
    text === null ? null : ownPartOf(decodeClientSettings(text) ?? DEFAULT_CLIENT_SETTINGS);
  known.set(id, own);
  return own;
}

export const hasOwnClientSettings = (id: string) => readOwn(id) !== null;

/** The settings of a profile on this device. `stored` holds the device's and the first profile's. */
export function clientSettingsOf(id: string | null, stored: ClientSettings): ClientSettings {
  const own = id === null ? null : readOwn(id);
  if (id === null || own === null) return stored;
  const last = joined.get(id);
  if (last?.stored === stored && last.own === own) return last.all;
  const all = { ...stored, ...own };
  joined.set(id, { stored, own, all });
  return all;
}

/** What of a profile's settings belongs into `stored`: the same object if nothing changed there. */
export function storedPartOf(
  id: string | null,
  settings: ClientSettings,
  stored: ClientSettings,
): ClientSettings {
  if (id === null || !hasOwnClientSettings(id)) return settings;
  const next = { ...settings, ...ownPartOf(stored) };
  return Struct.keys(next).every((key) => next[key] === stored[key]) ? stored : next;
}

export function keepOwnClientSettings(id: string | null, settings: ClientSettings) {
  if (id !== null && hasOwnClientSettings(id)) known.set(id, ownPartOf(settings));
}

export function writeOwnClientSettings(id: string, settings: ClientSettings) {
  const own = { ...DEFAULT_CLIENT_SETTINGS, ...ownPartOf(settings) };
  writeStored(ofBrowser, keyOf(id), encodeClientSettings(own));
}

/** The first profile's theme, and which default themes it has already taken over. */
const themeKeys = () => [
  THEME_STORAGE_KEY,
  THEME_FOLLOW_SYSTEM_STORAGE_KEY,
  THEME_APPEARANCE_MODE_STORAGE_KEY,
  THEME_HALVES_STORAGE_KEY,
  ...storedKeys().filter(
    (key) =>
      !key.includes("@") &&
      (key.startsWith(APPLIED_DEFAULT_THEME_STORAGE_PREFIX) ||
        key.startsWith(APPLIED_DEFAULT_APPEARANCE_STORAGE_PREFIX)),
  ),
];

/** Gives a profile this device sees for the first time its settings. */
export function startOwnClientSettings(
  id: ProfileId,
  from: "fresh" | "copy",
  stored: ClientSettings,
) {
  const settings = from === "copy" ? stored : DEFAULT_CLIENT_SETTINGS;
  known.set(id, ownPartOf(settings));
  writeOwnClientSettings(id, settings);
  if (from === "copy")
    for (const key of themeKeys())
      writeStored(ofBrowser, profileKeyOf(key, id), readStored(ofBrowser, key));
}

/** Another tab changed a profile's settings, or cleared everything. */
export function subscribeOwnClientSettings(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const read = ({ key }: StorageEvent) => {
    const id = key === null ? null : KEY.exec(key)?.[1];
    if (id === undefined) return;
    if (id === null) known.clear();
    else known.delete(id);
    onChange();
  };
  const target = window;
  target.addEventListener("storage", read);
  return () => target.removeEventListener("storage", read);
}

export function __resetOwnClientSettingsForTests() {
  known.clear();
  joined.clear();
}
