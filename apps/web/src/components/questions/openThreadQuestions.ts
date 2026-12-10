import type { ScopedThreadRef } from "@weave/contracts";

import { useToolSidebarStore } from "../../toolSidebarStore";

/**
 * Opens the Questions view for the thread that owns the questions, wherever the request came from.
 * Pass `arriving` when the caller is also navigating to `ref`, so the view settles on arrival
 * instead of closing with the route change. This keeps a cross-thread pending question reachable
 * from every "waiting on you" indicator, even one shown while another thread is in view.
 */
export function openThreadQuestions(ref: ScopedThreadRef, arriving = false) {
  useToolSidebarStore
    .getState()
    .dispatch({ type: "show", view: "questions", thread: ref, arriving });
}

/** Opens the Waiting tool, which lists what waits on the user across every thread. */
export function openWaitingTool() {
  useToolSidebarStore.getState().dispatch({ type: "show", view: "questions" });
}
