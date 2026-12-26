import { waitingRowKey } from "@weave/client-runtime/design-groups";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { ScopedThreadRef } from "@weave/contracts";

import { useRightPanelStore } from "../../rightPanelStore";
import { readThreadShell } from "../../state/entities";
import { readSelectedThreadRef } from "../../threadContextSidebar";
import { readSideAreaContext, useToolSidebarStore } from "../../toolSidebarStore";
import { revealQuestionInChat } from "./questionReveal";
import type { WaitingRowTab } from "./waitingTool.logic";
import { focusWaitingThread } from "./waitingToolState";

/**
 * Opens Waiting on the thread's first question, or on `row` when the caller names one or only a
 * tab. Pass
 * `arriving` when also navigating to `ref`, so the view settles on arrival instead of closing with
 * the route change, keeping a cross-thread question reachable from any "waiting on you" indicator.
 */
export function openThreadQuestions(
  ref: ScopedThreadRef,
  arriving = false,
  row?:
    | { readonly tab: WaitingRowTab; readonly key: string; readonly questionId?: string }
    | { readonly tab: WaitingRowTab; readonly key?: undefined },
) {
  // The side area attaches Waiting to the selected thread: a focused side chat's, say.
  const attachedTo = readSelectedThreadRef(arriving ? ref : readSideAreaContext().route);
  useToolSidebarStore
    .getState()
    .dispatch({ type: "show", view: "questions", thread: ref, arriving });
  focusWaitingThread(ref, attachedTo, row);
}

/**
 * Keeps Waiting open beside `ref` while the caller navigates there, leaving its tab and open row as
 * they are, so a row opened from another thread stays open on arrival.
 */
export function keepWaitingOpenOn(ref: ScopedThreadRef) {
  useToolSidebarStore
    .getState()
    .dispatch({ type: "show", view: "questions", thread: ref, arriving: true, keepScope: true });
}

/** Opens the Waiting tool on the thread it is attached to; its filter widens it to every thread. */
export function openWaitingTool() {
  useToolSidebarStore.getState().dispatch({ type: "show", view: "questions" });
}

/** Opens Waiting as a tile beside the thread's chat, on `tab`, by default its questions. */
export function openWaitingTile(ref: ScopedThreadRef, tab: WaitingRowTab = "questions") {
  showWaitingTile(ref, { tab });
}

function showWaitingTile(ref: ScopedThreadRef, target: Parameters<typeof focusWaitingThread>[2]) {
  useRightPanelStore.getState().open(ref, "questions", "tile-2");
  // A tile belongs to the thread whose tiles hold it.
  focusWaitingThread(ref, ref, target);
}

/**
 * Goes to a question's card: in the thread's chat where it is loaded, or else, for one that still
 * waits, in Questions at once. A closed question has no other card, so the chat loads turns to it.
 */
export function openQuestionCard(ref: ScopedThreadRef, questionId: string) {
  const threadKey = scopedThreadKey(ref);
  const item = readThreadShell(ref)?.waiting?.find(
    ({ kind, state, sent, key, ref }) =>
      kind === "question" &&
      state === "open" &&
      !sent &&
      (key === questionId || ref === questionId),
  );
  revealQuestionInChat(
    threadKey,
    questionId,
    () =>
      showWaitingTile(ref, {
        tab: "questions",
        ...(item && { key: waitingRowKey(threadKey, "questions", item), questionId: item.key }),
      }),
    item === undefined,
  );
}
