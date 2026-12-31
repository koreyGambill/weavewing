import { flushSync } from "react-dom";

/**
 * Opens a layer with a field over the page and gives it the keyboard while the shortcut is still
 * handled. A key pressed right after it would otherwise reach the message box behind, where Enter
 * sends. The layer itself takes the keyboard when its field cannot, such as a disabled one.
 */
export function openField(open: () => void, layer: string): void {
  flushSync(open);
  const opened = document.querySelector<HTMLElement>(layer);
  opened?.querySelector("input")?.focus({ preventScroll: true });
  if (!opened?.contains(document.activeElement)) opened?.focus({ preventScroll: true });
}
