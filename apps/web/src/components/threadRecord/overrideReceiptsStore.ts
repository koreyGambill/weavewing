import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { ScopedThreadRef } from "@weave/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "../../lib/storage";

// Enough threads for everyday use; the oldest dismissal drops first, and its receipts return once.
const MAX_THREADS = 300;

interface OverrideReceiptsState {
  /** Per scoped thread key, the newest activity sequence the user dismissed above the composer. */
  readonly seenThrough: Readonly<Record<string, number>>;
  readonly dismiss: (threadRef: ScopedThreadRef, sequence: number) => void;
}

/** Which agent override changes this device's user dismissed above each thread's composer. */
export const useOverrideReceiptsStore = create<OverrideReceiptsState>()(
  persist(
    (set) => ({
      seenThrough: {},
      dismiss: (threadRef, sequence) =>
        set(({ seenThrough }) => {
          const key = scopedThreadKey(threadRef);
          if ((seenThrough[key] ?? 0) >= sequence) return { seenThrough };
          const { [key]: _previous, ...rest } = seenThrough;
          const kept = Object.entries(rest).slice(-(MAX_THREADS - 1));
          return { seenThrough: { ...Object.fromEntries(kept), [key]: sequence } };
        }),
    }),
    {
      name: "weave:override-receipts",
      version: 1,
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: ({ seenThrough }) => ({ seenThrough }),
    },
  ),
);

export function useOverrideReceiptsSeenThrough(threadRef: ScopedThreadRef): number {
  return useOverrideReceiptsStore((state) => state.seenThrough[scopedThreadKey(threadRef)] ?? 0);
}
