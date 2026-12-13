import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { DecisionId, ScopedThreadRef } from "@weave/contracts";
import { create } from "zustand";

import { useThreadContextSidebarStore } from "../../threadContextSidebarStore";

const useDecisionFocusStore = create<{
  readonly requests: Readonly<Record<string, DecisionId>>;
}>(() => ({ requests: {} }));

/**
 * Opens the thread's Decisions panel on one decision. The panel takes the request once its
 * list has loaded, so it lands on the decision however the panel was closed before.
 */
export function openDecisionInPanel(threadRef: ScopedThreadRef, id: DecisionId) {
  useDecisionFocusStore.setState(({ requests }) => ({
    requests: { ...requests, [scopedThreadKey(threadRef)]: id },
  }));
  useThreadContextSidebarStore.getState().show("decisions", { thread: threadRef });
}

/** The decision the thread's Decisions panel was asked to show, until the panel clears it. */
export function useDecisionFocusRequest(threadRef: ScopedThreadRef): DecisionId | null {
  const key = scopedThreadKey(threadRef);
  return useDecisionFocusStore((state) => state.requests[key] ?? null);
}

export function clearDecisionFocusRequest(threadRef: ScopedThreadRef) {
  const key = scopedThreadKey(threadRef);
  useDecisionFocusStore.setState(({ requests }) => {
    if (!(key in requests)) return { requests };
    const { [key]: _cleared, ...rest } = requests;
    return { requests: rest };
  });
}
