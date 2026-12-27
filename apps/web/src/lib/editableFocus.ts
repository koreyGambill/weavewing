const EDITABLE_SELECTOR = [
  "input",
  "textarea",
  "select",
  '[contenteditable=""]',
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
  '[role="textbox"]',
].join(",");

// Fields that take no typed text, and terminals, which send their keys to a program.
const NO_TEXT_SELECTOR = [
  "select",
  ...["button", "checkbox", "color", "file", "image", "radio", "range", "reset", "submit"].map(
    (type) => `input[type="${type}"]`,
  ),
  "[data-terminal-owner]",
  ".xterm",
].join(",");

function focusedElement(target: EventTarget | null): Element | null {
  let element = target instanceof Element ? target : null;
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
  return element;
}

/** Includes focused descendants of open shadow roots, whose key events target the host. */
export function isEditableFocused(target: EventTarget | null = document.activeElement): boolean {
  return focusedElement(target)?.closest(EDITABLE_SELECTOR) != null;
}

/** Whether a key pressed at `target` would be typed as text there. */
export function isTextFieldFocused(target: EventTarget | null): boolean {
  return isEditableFocused(target) && focusedElement(target)?.closest(NO_TEXT_SELECTOR) == null;
}
