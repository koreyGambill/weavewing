import { flushSync } from "react-dom";

/**
 * Opens a field over the page and gives it the keyboard while the shortcut is still handled. A key
 * pressed right after it would otherwise reach the message box behind, where Enter sends.
 */
export function openField(open: () => void, field: string): void {
  flushSync(open);
  document.querySelector<HTMLElement>(field)?.focus({ preventScroll: true });
}
