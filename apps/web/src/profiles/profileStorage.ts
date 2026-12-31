// A browser can refuse its storage, already when it is asked for it. This window then keeps
// everything in memory, and only the next one starts without it.

/** The window's open profile; `profiles.ts` writes it, and `index.html` reads it before the app. */
export const WINDOW_KEY = "weave:open-profile:v1";
export const ofWindow = () => sessionStorage;
export const ofBrowser = () => localStorage;

export function readStored(storage: () => Storage, key: string): string | null {
  try {
    return storage().getItem(key);
  } catch {
    return null;
  }
}

export function storedKeys(): ReadonlyArray<string> {
  try {
    return Object.keys(ofBrowser());
  } catch {
    return [];
  }
}

export function writeStored(storage: () => Storage, key: string, value: string | null) {
  try {
    if (value === null) storage().removeItem(key);
    else storage().setItem(key, value);
  } catch {
    // Kept in memory.
  }
}

export const clientSettingsKeyOf = (id: string) => `weave:client-settings:profile:${id}:v1`;

/**
 * Where a profile keeps something on this device. The first profile keeps today's names, and so
 * does one this device has given no settings yet. `index.html` does the same for the theme.
 */
export const profileKeyOf = (key: string, id: string | null) =>
  id !== null && readStored(ofBrowser, clientSettingsKeyOf(id)) !== null ? `${key}@${id}` : key;
