import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { DecisionId, ScopedThreadRef } from "@weave/contracts";
import { useEffect } from "react";
import { create } from "zustand";

import { useThreadContextSidebarStore } from "../../threadContextSidebarStore";
import { sideAreaOpenRequests, takeSideAreaFocusRequest } from "../../toolSidebarStore";

/** A request to show one decision, and when it was made, so a panel can tell stale data from it. */
export interface DecisionFocusRequest {
  readonly id: DecisionId;
  readonly at: number;
}

const useDecisionFocusStore = create<{
  readonly requests: Readonly<Record<string, DecisionFocusRequest>>;
}>(() => ({ requests: {} }));

/**
 * Opens the thread's Decisions panel on one decision. The panel takes the request once its
 * list has loaded, so it lands on the decision however the panel was closed before.
 */
export function openDecisionInPanel(threadRef: ScopedThreadRef, id: DecisionId) {
  focusDecision(threadRef, id);
  useThreadContextSidebarStore.getState().show("decisions", { thread: threadRef });
  // The panel focuses the decision's card once it shows, so the side area keeps its heading
  // from taking focus after it.
  takeSideAreaFocusRequest(sideAreaOpenRequests());
}

/** Asks the thread's open Decisions panel to show one awaiting decision's card. */
export function focusDecision(threadRef: ScopedThreadRef, id: DecisionId) {
  useDecisionFocusStore.setState(({ requests }) => ({
    requests: { ...requests, [scopedThreadKey(threadRef)]: { id, at: Date.now() } },
  }));
}

const mountedPanels = new Map<string, number>();

/** The decision the thread's Decisions panel was asked to show, until the panel clears it. */
export function useDecisionFocusRequest(threadRef: ScopedThreadRef): DecisionFocusRequest | null {
  const key = scopedThreadKey(threadRef);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- release the shared request only after the last view closes, allowing StrictMode to replay its mount
  useEffect(() => {
    mountedPanels.set(key, (mountedPanels.get(key) ?? 0) + 1);
    return () => {
      const remaining = (mountedPanels.get(key) ?? 1) - 1;
      if (remaining > 0) {
        mountedPanels.set(key, remaining);
        return;
      }
      mountedPanels.delete(key);
      const request = useDecisionFocusStore.getState().requests[key];
      if (!request) return;
      queueMicrotask(() => {
        if (!mountedPanels.has(key) && useDecisionFocusStore.getState().requests[key] === request)
          clearRequest(key);
      });
    };
  }, [key]);
  return useDecisionFocusStore((state) => state.requests[key] ?? null);
}

export function clearDecisionFocusRequest(threadRef: ScopedThreadRef) {
  clearRequest(scopedThreadKey(threadRef));
}

function clearRequest(key: string) {
  useDecisionFocusStore.setState(({ requests }) => {
    if (!(key in requests)) return { requests };
    const { [key]: _cleared, ...rest } = requests;
    return { requests: rest };
  });
}

/** Drops the thread's request when it asks for `id`, which no longer awaits the user. */
export function settleDecisionFocusRequest(threadRef: ScopedThreadRef, id: DecisionId) {
  const key = scopedThreadKey(threadRef);
  if (useDecisionFocusStore.getState().requests[key]?.id === id)
    clearDecisionFocusRequest(threadRef);
}
