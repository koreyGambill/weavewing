import { dropdownHoldsFocus } from "~/lib/dropdownFocus";
import { isInSideChatPane } from "~/lib/sideChatPane";

import { shouldRefocusComposerOnWindowFocus } from "../ChatView.logic";

/**
 * Puts the caret in the message box when the user returns to the window with nothing else focused.
 * The window also reports a return when a web page that had the keyboard goes away.
 */
export function refocusComposerOnWindowReturn(focusComposer: () => void): () => void {
  let frame: number | null = null;
  const onWindowFocus = () => {
    if (frame !== null) window.cancelAnimationFrame(frame);
    // Wait an extra frame after window focus so the composer treats focus as an expansion request.
    frame = window.requestAnimationFrame(() => {
      frame = window.requestAnimationFrame(() => {
        frame = null;
        if (document.querySelector("[data-mcp-app-fullscreen]") !== null) return;
        if (
          !dropdownHoldsFocus() &&
          !isInSideChatPane(document.activeElement) &&
          shouldRefocusComposerOnWindowFocus(document.activeElement)
        ) {
          focusComposer();
        }
      });
    });
  };
  window.addEventListener("focus", onWindowFocus);
  return () => {
    window.removeEventListener("focus", onWindowFocus);
    if (frame !== null) window.cancelAnimationFrame(frame);
  };
}
