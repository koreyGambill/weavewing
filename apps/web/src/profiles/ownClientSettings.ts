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

const known = new Map<string, OwnSettings>();
const joined = new Map<string, { stored: ClientSettings; own: OwnSettings; all: ClientSettings }>();

/** What the storage holds, null for nothing. Damaged, it is the defaults, never another profile's. */
function readSaved(id: string): OwnSettings | null {
  const text = readStored(ofBrowser, keyOf(id));
  return text === null ? null : ownPartOf(decodeClientSettings(text) ?? DEFAULT_CLIENT_SETTINGS);
}

/** Whether this device has given the profile its settings, and they were kept. */
export const hasStartedClientSettings = (id: string) => readStored(ofBrowser, keyOf(id)) !== null;

function readOwn(id: string): OwnSettings {
  const own = known.get(id) ?? readSaved(id) ?? ownPartOf(DEFAULT_CLIENT_SETTINGS);
  known.set(id, own);
  return own;
}

/** The settings of a profile on this device. `stored` holds the device's and the first profile's. */
export function clientSettingsOf(further: string | null, stored: ClientSettings): ClientSettings {
  if (further === null) return stored;
  const own = readOwn(further);
  const last = joined.get(further);
  if (last?.stored === stored && last.own === own) return last.all;
  const all = { ...stored, ...own };
  joined.set(further, { stored, own, all });
  return all;
}

/** The same with what another tab may have saved meanwhile. */
export const savedClientSettingsOf = (id: string, stored: ClientSettings): ClientSettings => ({
  ...stored,
  ...(readSaved(id) ?? readOwn(id)),
});

/** What of a further profile's settings belongs into `stored`: the same object if nothing changed. */
export function storedPartOf(settings: ClientSettings, stored: ClientSettings): ClientSettings {
  const next = { ...settings, ...ownPartOf(stored) };
  return Struct.keys(next).every((key) => next[key] === stored[key]) ? stored : next;
}

export const keepOwnClientSettings = (id: string, settings: ClientSettings) =>
  void known.set(id, ownPartOf(settings));

export function writeOwnClientSettings(id: string, settings: ClientSettings) {
  const own = { ...DEFAULT_CLIENT_SETTINGS, ...ownPartOf(settings) };
  if (!writeStored(ofBrowser, keyOf(id), encodeClientSettings(own)))
    console.error("[CLIENT_SETTINGS] The browser did not keep a profile's settings.", {
      operation: "write",
    });
}

/** One tab at a time, from reading to writing. Without locks, as over plain http, it just runs. */
export function withOwnClientSettings<A>(id: string, change: () => Promise<A>): Promise<A> {
  const { locks } = globalThis.navigator as Partial<Navigator>;
  return locks === undefined ? change() : locks.request(keyOf(id), change);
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
