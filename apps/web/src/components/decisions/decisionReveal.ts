import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { DecisionId, ScopedThreadRef } from "@weave/contracts";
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
  /** Thread record entries asked for, by scoped thread key: an entry UUID per thread. */
  readonly entries: Readonly<Record<string, string>>;
}>(() => ({ requests: {}, entries: {} }));

function showDecisionsPanel(threadRef: ScopedThreadRef) {
  useThreadContextSidebarStore.getState().show("decisions", { thread: threadRef });
  // The panel focuses the requested item once it shows, so the side area keeps its heading
  // from taking focus after it.
  takeSideAreaFocusRequest(sideAreaOpenRequests());
}

/**
 * Opens the thread's Decisions panel on one decision. The panel takes the request once its
 * list has loaded, so it lands on the decision however the panel was closed before.
 */
export function openDecisionInPanel(threadRef: ScopedThreadRef, id: DecisionId) {
  clearRecordEntryFocusRequest(threadRef);
  focusDecision(threadRef, id);
  showDecisionsPanel(threadRef);
}

/**
 * Opens the thread's Decisions panel on one thread record entry, by its UUID, in the Thread record
 * tab among the entries in force.
 */
export function openRecordEntryInPanel(threadRef: ScopedThreadRef, entryId: string) {
  const key = scopedThreadKey(threadRef);
  clearDecisionFocusRequest(threadRef);
  useDecisionFocusStore.setState(({ entries }) => ({ entries: { ...entries, [key]: entryId } }));
  showDecisionsPanel(threadRef);
}

/** The thread record entry the thread's Decisions panel was asked to show, until it clears it. */
export function useRecordEntryFocusRequest(threadRef: ScopedThreadRef): string | null {
  const key = scopedThreadKey(threadRef);
  return useDecisionFocusStore((state) => state.entries[key] ?? null);
}

export function clearRecordEntryFocusRequest(threadRef: ScopedThreadRef) {
  const key = scopedThreadKey(threadRef);
  useDecisionFocusStore.setState(({ entries }) => {
    if (!(key in entries)) return { entries };
    const { [key]: _cleared, ...rest } = entries;
    return { entries: rest };
  });
}

/** Asks the thread's open Decisions panel to show one awaiting decision's card. */
export function focusDecision(threadRef: ScopedThreadRef, id: DecisionId) {
  useDecisionFocusStore.setState(({ requests }) => ({
    requests: { ...requests, [scopedThreadKey(threadRef)]: { id, at: Date.now() } },
  }));
}

/** The decision the thread's Decisions panel was asked to show, until the panel clears it. */
export function useDecisionFocusRequest(threadRef: ScopedThreadRef): DecisionFocusRequest | null {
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

/** Drops the thread's request when it asks for `id`, which no longer awaits the user. */
export function settleDecisionFocusRequest(threadRef: ScopedThreadRef, id: DecisionId) {
  const key = scopedThreadKey(threadRef);
  if (useDecisionFocusStore.getState().requests[key]?.id === id)
    clearDecisionFocusRequest(threadRef);
}
