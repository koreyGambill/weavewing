// A browser can refuse its storage, already when it is asked for it. This window then keeps
// everything in memory, and only the next one starts without it.

export const ofWindow = () => sessionStorage;
export const ofBrowser = () => localStorage;

export function readStored(storage: () => Storage, key: string): string | null {
  try {
    return storage().getItem(key);
  } catch {
    return null;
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
