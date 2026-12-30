import { useSyncExternalStore, type KeyboardEvent } from "react";

// What can lie over the page and hold the keyboard.
const WINDOW = '[role="dialog"], [role="alertdialog"], [data-dropdown-terminal]';
const ALERT = "[data-incident-size], [data-incident-label]";
const OPEN_DIALOG = ':is([role="dialog"], [role="alertdialog"])[data-open]';
// Settings, Usage and the command palette give way to the feed. These stay, or typed text is lost.
const STAYS =
  ':is([data-slot="dialog-popup"]:not([data-app-modal]), [data-slot="alert-dialog-popup"], [data-slot="sheet-popup"])[data-open]';

export const windowStays = () => document.querySelector(STAYS) !== null;

// Dialogs open all over the app. Each takes the focus, and gives it back when it goes.
const onFocusMove = (look: () => void) => {
  const listening = new AbortController();
  for (const move of ["focusin", "focusout"])
    document.addEventListener(move, look, { signal: listening.signal });
  return () => listening.abort();
};
export const useWindowStays = () => useSyncExternalStore(onFocusMove, windowStays);

/** What has the focus in an open window, if anything does. */
export const focusInWindow = () => {
  const active = document.activeElement;
  return active instanceof HTMLElement && active.closest(WINDOW) ? active : null;
};

/** A press on an alert leaves the keyboard in the window below, so typing there goes on. */
export const keepFocusInWindow = (event: { preventDefault: () => void }) => {
  if (focusInWindow()) event.preventDefault();
};

/** While a window covers the title bar, its label lies behind and a second one shows above. */
export const shownAlert = () =>
  ["[data-incident-size]", ".incident-label-above-window [data-incident-label]", ALERT]
    .map((alert) => document.querySelector<HTMLElement>(alert))
    .find((alert) => alert?.checkVisibility()) ?? undefined;

// Where the focus was in the window below, to go back there.
let cameFrom: HTMLElement | null = null;

export function goBackFromAlert() {
  const place = cameFrom;
  cameFrom = null;
  if (place === null) return false;
  const usable = place.isConnected && place.checkVisibility() && !place.matches(":disabled");
  // The place went away with what was typed or chosen there, but its window may still be open.
  const back = usable ? place : [...document.querySelectorAll<HTMLElement>(OPEN_DIALOG)].at(-1);
  back?.focus({ preventScroll: true });
  return back !== undefined;
}

/** A ref for what can hold the keyboard. Before it goes, the window below gets the focus back. */
export const givesFocusBack = (alert: HTMLElement | null) => {
  if (alert) return () => void (alert.contains(document.activeElement) && goBackFromAlert());
};

/**
 * Tab stays inside an open window, so the key that moves between areas leads from there to the
 * alert above it. From the alert the key goes on, counted from where the user was.
 */
export function moveToAlert() {
  const from = focusInWindow();
  const alert = shownAlert();
  if (from && alert) {
    cameFrom = from;
    alert.focus({ preventScroll: true });
    return true;
  }
  if (document.activeElement?.closest(ALERT)) goBackFromAlert();
  return false;
}

/** Escape, and Tab past the alert's last control, lead back to the window below. */
export function leaveAlert(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "Tab" && event.key !== "Escape") return;
  const stops = [...event.currentTarget.querySelectorAll("a, button")];
  const at = stops.indexOf(event.target as Element);
  if (event.key === "Tab" && (event.shiftKey ? at > 0 : at < stops.length - 1)) return;
  if (!goBackFromAlert()) return;
  event.preventDefault();
  event.stopPropagation();
}
