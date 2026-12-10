import { threadRuntimeIsActive } from "@weave/client-runtime/state/shell";
import { Atom } from "effect/reactivity";
import { create } from "zustand";

import { waitingCardsEnvironmentIdsAtom } from "../../state/threadQuestions";
import { environmentThreadShells } from "../../state/threads";
import {
  NO_WAITING_ROWS,
  sameWaitingLists,
  waitingToolLists,
  type WaitingTab,
} from "./waitingTool.logic";

/**
 * Every row of the Waiting tool, from the quiet shells the thread list already streams, so a
 * running agent's ticks never recompute it. It keeps its last value while no row changed, so
 * typing in a card, which changes no shell, re-renders nothing that reads it.
 */
export const waitingToolListsAtom = Atom.make((get) => {
  const enabled = get(waitingCardsEnvironmentIdsAtom);
  const next =
    enabled.length === 0
      ? NO_WAITING_ROWS
      : waitingToolLists(
          get(environmentThreadShells.quietThreadShellsAtom).map((shell) => ({
            environmentId: shell.environmentId,
            id: shell.id,
            projectId: shell.projectId,
            title: shell.title,
            updatedAt: shell.updatedAt,
            archivedAt: shell.archivedAt,
            running: threadRuntimeIsActive(shell.runtime) || shell.hasQueuedRun === true,
            waiting: shell.waiting,
            waitingAnswers: shell.waitingAnswers,
          })),
          enabled,
        );
  const previous = get.self<typeof next>();
  return previous._tag === "Some" && sameWaitingLists(previous.value, next) ? previous.value : next;
}).pipe(Atom.withLabel("web-waiting-tool-rows"));

interface WaitingToolState {
  readonly tab: WaitingTab;
  /** The one thread shown, by thread key, or null for every thread. */
  readonly threadKey: string | null;
  /** The row open under itself, by row key; one at a time. */
  readonly openKey: string | null;
  /** A thread whose first question opens once the list has it, from an indicator elsewhere. */
  readonly focusThreadKey: string | null;
}

/** Shared by every host of the tool, so the panel and a tile show the same tab and open row. */
export const useWaitingToolStore = create<WaitingToolState>(() => ({
  tab: "questions",
  threadKey: null,
  openKey: null,
  focusThreadKey: null,
}));

/**
 * Lands the Waiting tool on a thread's first question, as an indicator for that thread asks. A
 * filter on another thread would hide that question, so it shows every thread instead.
 */
export function focusWaitingThread(threadKey: string) {
  useWaitingToolStore.setState((state) => ({
    tab: "questions",
    threadKey: state.threadKey === threadKey ? threadKey : null,
    openKey: null,
    focusThreadKey: threadKey,
  }));
}
