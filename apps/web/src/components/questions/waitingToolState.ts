import { scopedThreadKey } from "@weave/client-runtime/environment";
import { threadRuntimeIsActive } from "@weave/client-runtime/state/shell";
import type { ScopedThreadRef } from "@weave/contracts";
import { Atom } from "effect/reactivity";
import { create } from "zustand";

import {
  openerThreadScope,
  setPanelThreadScope,
  type PanelThreadScope,
} from "../../panelThreadScope";
import { waitingCardsEnvironmentIdsAtom } from "../../state/threadQuestions";
import { environmentThreadShells } from "../../state/threads";
import {
  hasWaitingItems,
  sameWaitingLists,
  waitingToolLists,
  type WaitingRowTab,
  type WaitingTab,
} from "./waitingTool.logic";

/**
 * Every row of the Waiting tool, from the quiet shells the thread list already streams, so a
 * running agent's ticks never recompute it and no thread is fetched for it. It keeps its last
 * value while no row changed, so typing in a card, which changes no shell, re-renders nothing that
 * reads it.
 */
export const waitingToolListsAtom = Atom.make((get) => {
  const enabled = get(waitingCardsEnvironmentIdsAtom);
  const next = waitingToolLists(
    get(environmentThreadShells.quietThreadShellsAtom)
      .filter(hasWaitingItems)
      .map((shell) => ({
        environmentId: shell.environmentId,
        id: shell.id,
        projectId: shell.projectId,
        title: shell.title,
        updatedAt: shell.updatedAt,
        archivedAt: shell.archivedAt,
        running: threadRuntimeIsActive(shell.runtime) || shell.hasQueuedRun === true,
        waiting: shell.waiting,
        waitingAnswers: shell.waitingAnswers,
        pendingDecisionCount: shell.pendingDecisionCount,
        recordDraftCount: shell.recordDraftCount,
      })),
    enabled,
  );
  const previous = get.self<typeof next>();
  return previous._tag === "Some" && sameWaitingLists(previous.value, next) ? previous.value : next;
}).pipe(Atom.withLabel("web-waiting-tool-rows"));

interface WaitingToolState {
  readonly tab: WaitingTab;
  /** The row open under itself, by row key; one at a time. */
  readonly openKey: string | null;
  /** In a design group's row, the choice it opened on, when a caller named one. */
  readonly openChoice: { readonly rowKey: string; readonly questionId: string } | null;
  /** A thread whose first question opens once the list has it, from an indicator elsewhere. */
  readonly focusThreadKey: string | null;
}

/** Shared by every host of the tool, so the panel and a tile show the same tab and open row. */
export const useWaitingToolStore = create<WaitingToolState>(() => ({
  tab: "questions",
  openKey: null,
  openChoice: null,
  focusThreadKey: null,
}));

/**
 * Lands the Waiting tool on `thread`'s first question, as an indicator for that thread asks, or on
 * `row` when the caller names one, or on `tab` with no row open. The tool lists that thread: as
 * `current` when it will be attached to it, else as a picked thread. A named row the list does not
 * show falls back to the thread's first question.
 */
export function focusWaitingThread(
  thread: ScopedThreadRef,
  attachedTo: ScopedThreadRef | null,
  target:
    | { readonly tab: WaitingRowTab; readonly key: string; readonly questionId?: string }
    | { readonly tab: WaitingRowTab; readonly key?: undefined } = { tab: "questions" },
) {
  setPanelThreadScope("questions", openerThreadScope(thread, attachedTo));
  const row = target.key === undefined ? null : target;
  useWaitingToolStore.setState({
    tab: target.tab,
    openKey: row?.key ?? null,
    openChoice:
      row?.questionId === undefined ? null : { rowKey: row.key, questionId: row.questionId },
    // Only Questions opens a thread's first row by itself; another tab would hold it open unseen.
    focusThreadKey: target.tab === "questions" ? scopedThreadKey(thread) : null,
  });
}

/**
 * Lands the Waiting tool on `thread`'s decisions, so whatever acts there acts on that thread; the
 * tool lists it as `current` when it will be attached to it, else as a picked thread.
 */
export function focusWaitingDecisions(thread: ScopedThreadRef, attachedTo: ScopedThreadRef | null) {
  setPanelThreadScope("questions", openerThreadScope(thread, attachedTo));
  useWaitingToolStore.setState({
    tab: "decisions",
    openKey: null,
    openChoice: null,
    focusThreadKey: null,
  });
}

/** Changes which threads the tool lists, from its filter, and closes the open row with it. */
export function chooseWaitingScope(scope: PanelThreadScope) {
  setPanelThreadScope("questions", scope);
  useWaitingToolStore.setState({ openKey: null, openChoice: null, focusThreadKey: null });
}
