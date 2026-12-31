/**
 * Keeps the keyboard in the drop-down. It covers the chat, so focus that falls back to the message
 * box behind it would send an agent what was typed for a shell.
 */
const PANEL_SELECTOR = "[data-dropdown-terminal]";
/** A web page of the drop-down is drawn over the window, outside the panel. */
const OWN_SELECTOR = `${PANEL_SELECTOR}, [data-preview-over-dropdown]`;
/** Whatever opens from it, such as a menu, a dialog or the command palette. */
const LAYER_SELECTOR =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-base-ui-portal], [data-context-menu], [data-slot$="backdrop"]';

const BAR_SELECTOR = ".dropdown-terminal-titlebar";

interface OpenDropdown {
  readonly panel: HTMLElement;
  readonly focusTile: () => void;
  last: HTMLElement | null;
}

let dropdown: OpenDropdown | null = null;
let held = false;

export const isInDropdown = (element: Element) => element.closest(OWN_SELECTOR) !== null;

/** A web page takes the keyboard inside a frame of its own, without a focus event here. */
const isPage = (element: Element | null) => element?.matches("webview, iframe") === true;

/** Whether the open drop-down has the keyboard, or had it before a layer or nothing took it. */
export function dropdownHoldsFocus(): boolean {
  if (!dropdown) return false;
  const active = document.activeElement;
  if (active && isPage(active) && isInDropdown(active)) held = true;
  return held;
}

/** The open drop-down's panel while it holds the keyboard. */
export const focusedDropdown = () => (dropdownHoldsFocus() ? dropdown!.panel : null);

/** The keyboard goes behind the open drop-down because the user asked for that. */
export function releaseDropdownFocus() {
  held = false;
}

const isUsable = (element: HTMLElement) =>
  element.isConnected &&
  // A button in the bar only opened what is gone now, and typing into it does nothing.
  element.closest(BAR_SELECTOR) === null &&
  // A page can go away with its tile, and the keyboard with it.
  !isPage(element) &&
  !element.matches(":disabled") &&
  element.closest('[hidden], [inert], [data-closed], [aria-hidden="true"]') === null &&
  element.getClientRects().length > 0;

/** Gives the keyboard back to what had it in the drop-down, else its focused tile, else its panel. */
export function focusDropdown(): boolean {
  if (!dropdown || !dropdownHoldsFocus()) return false;
  const { panel, last, focusTile } = dropdown;
  if (last && last !== panel && isUsable(last)) {
    last.focus({ preventScroll: true });
    if (document.activeElement && isInDropdown(document.activeElement)) return true;
  }
  panel.focus({ preventScroll: true });
  focusTile();
  return true;
}

/** Gives the keyboard back a frame later if nothing has it, such as after a layer or tile is gone. */
export function restoreDropdownFocus() {
  requestAnimationFrame(() => {
    if (document.activeElement === document.body) focusDropdown();
  });
}

/**
 * Gives the keyboard to the tile in use after a menu of the bar, or to the panel without one. A
 * user who went elsewhere while the menu closed stays there.
 */
export function returnToDropdownTile() {
  if (!dropdown) return;
  const active = document.activeElement;
  if (
    active &&
    active !== document.body &&
    active !== dropdown.panel &&
    !active.closest(`${LAYER_SELECTOR}, ${BAR_SELECTOR}`)
  )
    return;
  dropdown.panel.focus({ preventScroll: true });
  dropdown.focusTile();
}

const pathElements = (event: Event) =>
  event.composedPath().filter((entry): entry is Element => entry instanceof Element);

/** Follows the keyboard while `panel` is open. `focusTile` focuses the tile in use, if there is one. */
export function startDropdownFocus(panel: HTMLElement, focusTile: () => void): () => void {
  const opened: OpenDropdown = { panel, focusTile, last: null };
  dropdown = opened;
  held = false;
  let tabbing = false;
  let pressedBar = false;
  const onFocusIn = (event: FocusEvent) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const from = event.relatedTarget instanceof Element ? event.relatedTarget : null;
    const isAsked = tabbing || pressedBar || from?.closest(BAR_SELECTOR);
    pressedBar = false;
    if (isInDropdown(target)) {
      held = true;
      // A closing layer goes back to the button that once opened one, even after the tile has it.
      if (!isAsked && target.matches("button") && target.closest(BAR_SELECTOR)) {
        focusDropdown();
        return;
      }
      const [inner] = event.composedPath();
      opened.last = inner instanceof HTMLElement ? inner : null;
      return;
    }
    if (!dropdownHoldsFocus() || target.closest(LAYER_SELECTOR)) return;
    const isChatBehind =
      target.closest("[data-workspace-area]") !== null &&
      target.closest("[data-side-area], [data-terminal-owner]") === null;
    // A closing layer hands its focus to whatever had it earlier, which may be the message box.
    if (isChatBehind && !tabbing) focusDropdown();
    else held = false;
  };
  const onPointerDown = (event: PointerEvent) => {
    const path = pathElements(event);
    pressedBar = path.some((element) => element.matches(BAR_SELECTOR));
    if (path.some((element) => element.matches(OWN_SELECTOR))) held = true;
    else if (!path.some((element) => element.matches(LAYER_SELECTOR))) held = false;
  };
  const onKeyDown = (event: KeyboardEvent) => {
    tabbing = event.key === "Tab";
    // An element that had the keyboard can vanish without telling anyone.
    if (held && !tabbing && document.activeElement === document.body) focusDropdown();
  };
  const onKeyUp = () => {
    tabbing = false;
  };
  // The window loses the keyboard to a page, and gets it back when the page goes away.
  const onWindowBlur = () => void dropdownHoldsFocus();
  window.addEventListener("blur", onWindowBlur);
  window.addEventListener("focus", restoreDropdownFocus);
  document.addEventListener("focusin", onFocusIn, true);
  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("keyup", onKeyUp, true);
  return () => {
    window.removeEventListener("blur", onWindowBlur);
    window.removeEventListener("focus", restoreDropdownFocus);
    document.removeEventListener("focusin", onFocusIn, true);
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("keyup", onKeyUp, true);
    if (dropdown !== opened) return;
    dropdown = null;
    held = false;
  };
}
