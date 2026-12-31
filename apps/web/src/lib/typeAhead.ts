const COMPOSER = "[data-chat-composer-thread]";

/**
 * Holds the keyboard while a shortcut prepares a new thread, so that no key reaches the message box
 * of the old one, where Enter sends. The new box gets what was typed once it takes the keyboard.
 */
export function typeAhead(opening: Promise<unknown>): void {
  const before = document.activeElement;
  const oldComposer = document.querySelector(COMPOSER);
  const field = document.createElement("textarea");
  field.className = "sr-only";
  field.setAttribute("aria-label", "Message for the new thread");
  field.addEventListener("keydown", (event) => {
    // Nothing is there to send to yet.
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) event.preventDefault();
  });
  field.addEventListener("blur", ({ relatedTarget }) => {
    // The window lost the keyboard, not this field.
    if (document.activeElement === field) return;
    const text = field.value;
    queueMicrotask(() => {
      field.remove();
      const composer = relatedTarget instanceof Element ? relatedTarget.closest(COMPOSER) : null;
      if (text === "" || composer === null || composer === oldComposer) return;
      // As typed text, so the caret ends up behind it and the next key goes on from there.
      if (document.activeElement === relatedTarget) document.execCommand("insertText", false, text);
    });
  });
  document.body.append(field);
  field.focus({ preventScroll: true });
  void opening.finally(() => {
    if (document.activeElement !== field || document.querySelector(COMPOSER) !== oldComposer)
      return;
    // No new thread came, so the old message box goes on.
    if (before instanceof HTMLElement && before !== document.body)
      before.focus({ preventScroll: true });
    else field.blur();
  });
}
