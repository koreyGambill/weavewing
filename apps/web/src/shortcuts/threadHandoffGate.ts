import type { KeybindingCommand } from "@weave/contracts";

import { resolveShortcutCommand } from "../keybindings";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { primaryServerKeybindingsAtom } from "../state/server";
import { isThreadOpening } from "../threadHandoff";

const MODIFIER_KEYS = new Set(["Alt", "Control", "Meta", "Shift"]);
/** Places that act on the page or on a thread they name, never on the conversation. */
const NAVIGATION_SELECTOR =
  "[data-app-sidebar], [data-sidebar-control], [data-workspace-global-controls]";

const isNavigationCommand = (command: KeybindingCommand) =>
  command === "thread.next" ||
  command === "thread.previous" ||
  command.startsWith("thread.jump.") ||
  command.startsWith("navigation.");

const isInNavigation = (target: EventTarget | null) =>
  target instanceof Element && target.closest(NAVIGATION_SELECTOR) !== null;

function gateKeyDown(event: KeyboardEvent) {
  if (!isThreadOpening() || MODIFIER_KEYS.has(event.key)) return;
  const command = resolveShortcutCommand(event, appAtomRegistry.get(primaryServerKeybindingsAtom), {
    matchCommand: isNavigationCommand,
  });
  // Text typed in a sidebar field still arrives; only listeners are skipped.
  if (command === null) event.stopImmediatePropagation();
}

function gateInput(event: Event) {
  if (!isThreadOpening() || isInNavigation(event.target)) return;
  event.preventDefault();
  event.stopImmediatePropagation();
}

/** Menu actions for the conversation; ending a resize must still get through. */
export const isGatedMenuAction = (action: string) =>
  isThreadOpening() &&
  action !== "workspace.tile.resize.release" &&
  (action.startsWith("workspace.tile.") || action.startsWith("composer."));

// Installed on import, so it precedes every listener a component adds to the window: while a
// thread opens the header names one thread and the mounted conversation is another, and no input
// may reach either.
if (typeof window !== "undefined") {
  window.addEventListener("keydown", gateKeyDown, true);
  for (const type of ["paste", "beforeinput", "drop", "pointerdown", "click", "submit"]) {
    window.addEventListener(type, gateInput, true);
  }
}
