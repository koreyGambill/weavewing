import type { ScopedThreadRef } from "@weave/contracts";

import { scopedThreadKey } from "@weave/client-runtime/environment";

import { useRightPanelStore } from "../../rightPanelStore";
import { useToolSidebarStore } from "../../toolSidebarStore";
import { focusWaitingThread } from "./waitingToolState";

/**
 * Opens Waiting on the first question of the thread that owns it, wherever the request came from.
 * Pass `arriving` when the caller is also navigating to `ref`, so the view settles on arrival
 * instead of closing with the route change. This keeps a cross-thread pending question reachable
 * from every "waiting on you" indicator, even one shown while another thread is in view.
 */
export function openThreadQuestions(ref: ScopedThreadRef, arriving = false) {
  focusWaitingThread(scopedThreadKey(ref));
  useToolSidebarStore
    .getState()
    .dispatch({ type: "show", view: "questions", thread: ref, arriving });
}

/**
 * Keeps Waiting open beside `ref` while the caller navigates there, leaving its tab and open row as
 * they are, so a row opened from another thread stays open on arrival.
 */
export function keepWaitingOpenOn(ref: ScopedThreadRef) {
  useToolSidebarStore
    .getState()
    .dispatch({ type: "show", view: "questions", thread: ref, arriving: true });
}

/** Opens the Waiting tool, which lists what waits on the user across every thread. */
export function openWaitingTool() {
  useToolSidebarStore.getState().dispatch({ type: "show", view: "questions" });
}

/** Opens Waiting as a tile beside the thread's chat, on that thread's first question. */
export function openWaitingTile(ref: ScopedThreadRef) {
  focusWaitingThread(scopedThreadKey(ref));
  useRightPanelStore.getState().open(ref, "questions", "tile-2");
}
