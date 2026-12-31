import { dropdownHoldsFocus } from "~/lib/dropdownFocus";
import { isInSideChatPane } from "~/lib/sideChatPane";

import { shouldRefocusComposerOnWindowFocus } from "../ChatView.logic";
import {
  TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR,
  TYPE_TO_FOCUS_INTERACTIVE_SELECTOR,
} from "./composerFocusRedirect";

/** Whether the keyboard is nowhere the user would miss it, with nothing open over the chat. */
function yieldsToComposer(): boolean {
  return (
    document.querySelector("[data-mcp-app-fullscreen]") === null &&
    document.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR) === null &&
    !dropdownHoldsFocus() &&
    !isInSideChatPane(document.activeElement) &&
    shouldRefocusComposerOnWindowFocus(document.activeElement)
  );
}

/** A control the user reached with the keyboard, where Enter is meant for it. A clicked one is not. */
const isKeyboardControl = (element: Element | null) =>
  element?.matches(TYPE_TO_FOCUS_INTERACTIVE_SELECTOR) === true &&
  element.matches(":focus-visible");

const MODIFIERS = new Set(["Alt", "AltGraph", "Control", "Meta", "Shift"]);

/** A letter or a paste, which a button has no use for. Space presses the button. */
function isForMessage({ key, altKey, ctrlKey, metaKey }: KeyboardEvent): boolean {
  if (altKey) return false;
  if (ctrlKey || metaKey) return key.toLowerCase() === "v";
  return (key.length === 1 && key !== " ") || key === "Dead";
}

/**
 * Puts the caret in the message box when the user returns to the window with nothing else focused.
 * The window also reports a return when a web page that had the keyboard goes away.
 *
 * A control reached with the keyboard keeps it, or Enter would send the draft instead of pressing
 * it. The first key says what the user came back for: a letter or a paste still goes to the message.
 */
export function refocusComposerOnWindowReturn(focusComposer: () => void): () => void {
  let frame: number | null = null;
  const end = () => {
    if (frame !== null) window.cancelAnimationFrame(frame);
    frame = null;
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("pointerdown", onPointerDown, true);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (MODIFIERS.has(event.key)) return;
    end();
    // Focused before the key does its work, so the browser puts the letter or the paste there.
    if (!event.defaultPrevented && isForMessage(event) && yieldsToComposer()) focusComposer();
  };
  // The press that brought the user back comes before the caret has moved, and does not count.
  const onPointerDown = () => {
    if (frame === null) end();
  };
  const onWindowFocus = () => {
    end();
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    // Wait an extra frame after window focus so the composer treats focus as an expansion request.
    frame = window.requestAnimationFrame(() => {
      frame = window.requestAnimationFrame(() => {
        frame = null;
        const yields = yieldsToComposer();
        if (yields && isKeyboardControl(document.activeElement)) return;
        end();
        if (yields) focusComposer();
      });
    });
  };
  window.addEventListener("focus", onWindowFocus);
  return () => {
    window.removeEventListener("focus", onWindowFocus);
    end();
  };
}
