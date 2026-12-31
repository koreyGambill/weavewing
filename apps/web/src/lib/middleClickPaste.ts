import { isEditableFocused } from "./editableFocus";

/** Surfaces that hand a paste on themselves, from a hidden field that a press on them focuses. */
const PASTES_ITSELF = "[data-server-browser-surface]";

/**
 * Chromium on Linux pastes the last selected text into the focused field when the middle button is
 * released anywhere on the page. A tab or link that leaves the focus there would type that text,
 * and a terminal would run its lines. A middle click into a field itself still pastes.
 */
export function installMiddleClickPasteGuard(target: Window): () => void {
  const onMouseUp = (event: MouseEvent) => {
    if (event.button !== 1 || isEditableFocused(event.target)) return;
    if (event.target instanceof Element && event.target.closest(PASTES_ITSELF)) return;
    event.preventDefault();
  };
  target.addEventListener("mouseup", onMouseUp, true);
  return () => target.removeEventListener("mouseup", onMouseUp, true);
}
