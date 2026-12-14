import type { GoalContextRecord, ScopedThreadRef } from "@weave/contracts";

import { useComposerDraftStore } from "../../composerDraftStore";
import { focusNearestComposer } from "../waiting/waitingItemComposer";

/**
 * Adds a goal's chip to the end of a thread's draft, keeping the words, files and other chips
 * already there, and focuses the composer. Nothing is sent; a goal already cited is not added
 * twice.
 */
export function citeGoalInComposer(
  threadRef: ScopedThreadRef,
  record: GoalContextRecord,
  from: HTMLElement | null,
) {
  const store = useComposerDraftStore.getState();
  const goals = store.getComposerDraft(threadRef)?.goals ?? [];
  if (!goals.some((goal) => goal.contextId === record.contextId))
    store.setGoals(threadRef, [...goals, record]);
  focusNearestComposer(from);
}
