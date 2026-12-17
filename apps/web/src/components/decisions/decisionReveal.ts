import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { DecisionId, ScopedThreadRef } from "@weave/contracts";
import { useEffect } from "react";
import { create } from "zustand";

import {
  sideAreaOpenRequests,
  takeSideAreaFocusRequest,
  useToolSidebarStore,
} from "../../toolSidebarStore";

/** A request to show one decision, and when it was made, so a panel can tell stale data from it. */
export interface DecisionFocusRequest {
  /** Null asks for the proposals still awaiting the user, without naming one. */
  readonly id: DecisionId | null;
  readonly at: number;
}

const useDecisionFocusStore = create<{
  readonly requests: Readonly<Record<string, DecisionFocusRequest>>;
  /** Thread record entries asked for, by scoped thread key: an entry UUID per thread. */
  readonly entries: Readonly<Record<string, string>>;
  /** Scoped thread keys whose Overrides was asked to open on History. */
  readonly history: ReadonlySet<string>;
}>(() => ({ requests: {}, entries: {}, history: new Set() }));

/**
 * Opens Context's Overrides on `ref`, so its review and editing act on that thread. Pass
 * `arriving` when also navigating to `ref`, so the side area settles on arrival instead of closing
 * with the route change.
 */
export function openThreadInstructions(ref: ScopedThreadRef, arriving = false) {
  useToolSidebarStore.getState().dispatch({
    type: "show",
    view: "details",
    section: "details:instructions",
    thread: ref,
    arriving,
  });
}

function showDecisionsPanel(threadRef: ScopedThreadRef) {
  openThreadInstructions(threadRef);
  // The panel focuses the requested item once it shows, so the side area keeps its heading
  // from taking focus after it.
  takeSideAreaFocusRequest(sideAreaOpenRequests());
}

/**
 * Opens Context's Overrides on the thread, on one decision. The panel takes the request once its
 * list has loaded, so it lands on the decision however the panel was closed before.
 */
export function openDecisionInPanel(threadRef: ScopedThreadRef, id: DecisionId) {
  clearRecordEntryFocusRequest(threadRef);
  clearOverrideHistoryRequest(threadRef);
  focusDecision(threadRef, id);
  showDecisionsPanel(threadRef);
}

/**
 * Opens Context's Overrides on the thread, on one thread record entry, by its UUID, in the Thread record
 * tab among the entries in force.
 */
export function openRecordEntryInPanel(threadRef: ScopedThreadRef, entryId: string) {
  const key = scopedThreadKey(threadRef);
  clearDecisionFocusRequest(threadRef);
  clearOverrideHistoryRequest(threadRef);
  useDecisionFocusStore.setState(({ entries }) => ({ entries: { ...entries, [key]: entryId } }));
  showDecisionsPanel(threadRef);
}

/**
 * The thread record entry the thread's Decisions panel was asked to show, until it clears it. Only
 * an `active` view, the side panel's visible Overrides, sees it.
 */
export function useRecordEntryFocusRequest(
  threadRef: ScopedThreadRef,
  active: boolean,
): string | null {
  const key = scopedThreadKey(threadRef);
  return useDecisionFocusStore((state) => (active ? (state.entries[key] ?? null) : null));
}

export function clearRecordEntryFocusRequest(threadRef: ScopedThreadRef) {
  clearEntryRequest(scopedThreadKey(threadRef));
}

function clearEntryRequest(key: string) {
  useDecisionFocusStore.setState(({ entries }) => {
    if (!(key in entries)) return { entries };
    const { [key]: _cleared, ...rest } = entries;
    return { entries: rest };
  });
}

/**
 * Opens Context's Overrides on the thread's History, where agents' override changes are listed. It
 * replaces any decision or entry the panel was asked to show and has not shown yet.
 */
export function openOverrideHistory(threadRef: ScopedThreadRef) {
  const key = scopedThreadKey(threadRef);
  clearDecisionFocusRequest(threadRef);
  clearRecordEntryFocusRequest(threadRef);
  useDecisionFocusStore.setState(({ history }) => ({ history: new Set([...history, key]) }));
  openThreadInstructions(threadRef);
}

/** Whether the thread's visible Overrides was asked to open on History, until it clears it. */
export function useOverrideHistoryRequest(threadRef: ScopedThreadRef, active: boolean): boolean {
  const key = scopedThreadKey(threadRef);
  return useDecisionFocusStore((state) => active && state.history.has(key));
}

export function clearOverrideHistoryRequest(threadRef: ScopedThreadRef) {
  const key = scopedThreadKey(threadRef);
  useDecisionFocusStore.setState(({ history }) => {
    if (!history.has(key)) return { history };
    const next = new Set(history);
    next.delete(key);
    return { history: next };
  });
}

/** Opens Instructions on what awaits the user, even when the panel is already showing History. */
export function openPendingDecisions(thread: ScopedThreadRef, arriving = false) {
  clearRecordEntryFocusRequest(thread);
  clearOverrideHistoryRequest(thread);
  focusDecision(thread, null);
  openThreadInstructions(thread, arriving);
}

function focusDecision(threadRef: ScopedThreadRef, id: DecisionId | null) {
  useDecisionFocusStore.setState(({ requests }) => ({
    requests: { ...requests, [scopedThreadKey(threadRef)]: { id, at: Date.now() } },
  }));
}

const mountedPanels = new Map<string, number>();

/**
 * The decision the thread's Decisions panel was asked to show, until the panel clears it. Only an
 * `active` view, the side panel's visible Overrides, sees or releases it: a tile or a hidden tab
 * on the same thread leaves it to that view.
 */
export function useDecisionFocusRequest(
  threadRef: ScopedThreadRef,
  active: boolean,
): DecisionFocusRequest | null {
  const key = scopedThreadKey(threadRef);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- release the shared request only after the last view showing it closes, allowing StrictMode to replay its mount
  useEffect(() => {
    if (!active) return;
    mountedPanels.set(key, (mountedPanels.get(key) ?? 0) + 1);
    return () => {
      const remaining = (mountedPanels.get(key) ?? 1) - 1;
      if (remaining > 0) {
        mountedPanels.set(key, remaining);
        return;
      }
      mountedPanels.delete(key);
      const entry = useDecisionFocusStore.getState().entries[key];
      if (entry !== undefined)
        queueMicrotask(() => {
          if (!mountedPanels.has(key) && useDecisionFocusStore.getState().entries[key] === entry)
            clearEntryRequest(key);
        });
      const request = useDecisionFocusStore.getState().requests[key];
      if (!request) return;
      queueMicrotask(() => {
        if (!mountedPanels.has(key) && useDecisionFocusStore.getState().requests[key] === request)
          clearRequest(key);
      });
    };
  }, [key, active]);
  return useDecisionFocusStore((state) => (active ? (state.requests[key] ?? null) : null));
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
