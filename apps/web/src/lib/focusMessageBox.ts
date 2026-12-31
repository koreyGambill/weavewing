import { isNamedThreadDrawn } from "../threadHandoff";

/**
 * Puts the cursor in the open thread's message box. A thread that opens takes it by itself, but one
 * that was open already does not. A touch screen would bring up its keyboard, so there it does nothing.
 */
export function focusMessageBox() {
  if (!isNamedThreadDrawn() || window.matchMedia("(pointer: coarse)").matches) return;
  document
    .querySelector<HTMLElement>('[data-chat-composer-thread] [contenteditable="true"]')
    ?.focus({ preventScroll: true });
}
