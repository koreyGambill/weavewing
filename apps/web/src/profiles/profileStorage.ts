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

/** False when the browser didn't keep it, as with a full storage. Then only memory has it. */
export function writeStored(storage: () => Storage, key: string, value: string | null): boolean {
  try {
    if (value === null) storage().removeItem(key);
    else storage().setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export const clientSettingsKeyOf = (id: string) => `weave:client-settings:profile:${id}:v1`;

/**
 * Where a profile keeps something on this device: `further` is null for the first one, which keeps
 * today's names. It depends on nothing else, or one profile could read and change what another
 * keeps, for example while the storage is full. `index.html` does the same for the theme.
 */
export const profileKeyOf = (key: string, further: string | null) =>
  further === null ? key : `${key}@${further}`;
