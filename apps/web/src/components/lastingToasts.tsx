import type { Atom } from "effect/reactivity";
import type { ReactNode } from "react";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { stackedThreadToast, toastManager } from "./ui/toast";

/**
 * Keeps one notice open for each entry until the entry goes. One that says something new appears
 * again, also if the user closed it before.
 */
export function keepToasts<Entry>(
  entries: Atom.Atom<ReadonlyArray<Entry>>,
  describe: (entry: Entry) => {
    readonly key: string;
    /** All that the notice says, to tell when that changes. */
    readonly says: string;
    readonly title: string;
    readonly description: ReactNode;
  },
): () => void {
  const shown = new Map<string, { readonly id: string; readonly says: string }>();
  return appAtomRegistry.subscribe(
    entries,
    (current) => {
      const now = new Map(current.map(describe).map((notice) => [notice.key, notice]));
      for (const [key, { id, says }] of shown) {
        if (now.get(key)?.says === says) continue;
        toastManager.close(id);
        shown.delete(key);
      }
      for (const [key, { says, title, description }] of now) {
        if (shown.has(key)) continue;
        const id = toastManager.add(
          stackedThreadToast({ type: "warning", title, timeout: 0, description }),
        );
        shown.set(key, { id, says });
      }
    },
    { immediate: true },
  );
}
