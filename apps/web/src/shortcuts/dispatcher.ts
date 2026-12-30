import type { KeybindingCommand, ResolvedKeybindingsConfig } from "@weave/contracts";

import { createLeaderHandler } from "./leader";

import { resolveShortcutCommand, type ShortcutMatchContext } from "../keybindings";
import { isEditableFocused, isTextFieldFocused } from "../lib/editableFocus";
import { isPreviewFocused } from "../lib/previewFocus";
import { isTerminalFocused } from "../lib/terminalFocus";
import { isModelPickerOpen } from "../modelPickerVisibility";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { primaryServerKeybindingsAtom } from "../state/server";

/** Return `false` to let the next scope handle the event. */
export type CommandHandler = (event: KeyboardEvent) => boolean | void;

export type CommandHandlers = Partial<Record<KeybindingCommand, CommandHandler>>;

export interface CommandScopeOptions {
  /** Read at event time; a scope whose guard fails is skipped. */
  readonly when?: (event: KeyboardEvent) => boolean;
  /** When-clause context the dispatcher cannot know (terminalOpen, previewOpen), read at event time. */
  readonly context?: () => Partial<ShortcutMatchContext>;
  readonly keybindings?: () => ResolvedKeybindingsConfig;
  /** A question to confirm holds back every command, except where this allows the scope's own. */
  readonly whileConfirming?: () => boolean;
  /** For shortcuts that are not keybinding commands (Escape, "/"); runs before command lookup. */
  readonly onKeyDown?: CommandHandler;
  /**
   * Run in the capture phase, ahead of focused widgets that consume the key
   * themselves (the terminal encodes Ctrl+Shift+T and stops propagation).
   */
  readonly capture?: boolean;
  /**
   * Hear every bubbling keydown after the scopes ran, with whether one of them
   * (or the page) consumed it. Observers never consume. For listeners that react to keys other
   * scopes may also handle, such as scroll keys.
   */
  readonly observe?: (event: KeyboardEvent, consumed: boolean) => void;
}

let leaderWaiting = false;
const leaderWaitingListeners = new Set<() => void>();
/** Whether the leader key was pressed and the key after it has not come yet. */
export const isLeaderWaiting = () => leaderWaiting;
export function subscribeLeaderWaiting(listener: () => void): () => void {
  leaderWaitingListeners.add(listener);
  return () => leaderWaitingListeners.delete(listener);
}

const leaderEvents = new WeakSet<KeyboardEvent>();
export const isLeaderSequenceEvent = (event: KeyboardEvent) => leaderEvents.has(event);
const readKeybindings = () =>
  captureScopes.findLast((scope) => scope.options.keybindings)?.options.keybindings?.() ??
  appAtomRegistry.get(primaryServerKeybindingsAtom);
const leader = createLeaderHandler({
  keybindings: readKeybindings,
  platform: () => navigator.platform,
  changed: (active) => {
    leaderWaiting = active;
    for (const listener of leaderWaitingListeners) listener();
  },
});

interface CommandScope {
  readonly commands: CommandHandlers;
  readonly options: CommandScopeOptions;
}

// Within each list the newest scope wins.
const globalScopes: CommandScope[] = [];
const captureScopes: CommandScope[] = [];
const observerScopes: CommandScope[] = [];

function readFocusContext(event: KeyboardEvent): Partial<ShortcutMatchContext> {
  return {
    terminalFocus: isTerminalFocused(),
    previewFocus: isPreviewFocused(),
    editableFocus: isEditableFocused(event.target),
    modelPickerOpen: isModelPickerOpen(),
  };
}

function isInsideConfirmation(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[role="alertdialog"]') !== null;
}

function scopeCommandHandler(scope: CommandScope, event: KeyboardEvent) {
  const { commands, options } = scope;
  const command = resolveShortcutCommand(
    event,
    options.keybindings?.() ?? appAtomRegistry.get(primaryServerKeybindingsAtom),
    {
      leader: leaderEvents.has(event),
      matchCommand: (candidate) => commands[candidate] !== undefined,
      readContext: () => ({ ...readFocusContext(event), ...options.context?.() }),
    },
  );
  return command === null ? undefined : commands[command];
}

function runScope(scope: CommandScope, event: KeyboardEvent): boolean {
  const { options } = scope;
  if (options.when && !options.when(event)) return false;
  if (options.onKeyDown && options.onKeyDown(event) !== false) return true;
  const handler = scopeCommandHandler(scope, event);
  if (handler === undefined) return false;
  if (isInsideConfirmation(event.target) && !options.whileConfirming?.()) {
    event.preventDefault();
    return true;
  }
  return handler(event) !== false;
}

/**
 * Whether a bubble-phase command is bound to this keydown, for widgets that would otherwise
 * consume it. Capture scopes have already run (and declined) by the time a widget sees it.
 */
export function hasCommandForKeyDown(event: KeyboardEvent): boolean {
  return globalScopes.some(
    (scope) =>
      (!scope.options.when || scope.options.when(event)) &&
      scopeCommandHandler(scope, event) !== undefined,
  );
}

function runScopes(scopes: readonly CommandScope[], event: KeyboardEvent): boolean {
  for (let index = scopes.length - 1; index >= 0; index -= 1) {
    if (event.defaultPrevented) return true;
    const scope = scopes[index];
    if (scope && runScope(scope, event)) return true;
  }
  return false;
}

/** A key with a command stays one where its handler declines, such as `h` in the leftmost tile. */
const isTextAfterLeader = (event: KeyboardEvent) =>
  isTextFieldFocused(event.target) &&
  resolveShortcutCommand(event, readKeybindings(), {
    leader: true,
    readContext: () => readFocusContext(event),
  }) === null;

function dispatchCaptureKeyDown(event: KeyboardEvent): void {
  if (event.defaultPrevented) return;
  if (event.isComposing) {
    if (isTextFieldFocused(event.target)) leader.cancel();
    return;
  }
  if (event.target instanceof Element && event.target.closest("[data-keybinding-capture]")) {
    // A recorder owns every key, including ones bound to palette and app shortcuts.
    leader.cancel();
    return;
  }
  if (
    event.target instanceof Element &&
    event.target.closest('[role="dialog"], [role="alertdialog"], [role="menu"]')
  ) {
    leader.cancel();
    runScopes(captureScopes, event);
    return;
  }
  let result = leader.handle(event);
  if (result === "passthrough") return;
  if (result === "sequence") {
    leaderEvents.add(event);
    const ran = runScopes(captureScopes, event) || runScopes(globalScopes, event);
    if (!ran && isTextAfterLeader(event)) {
      // The leader has stopped waiting, so this is an ordinary key from here on.
      leaderEvents.delete(event);
      result = null;
    }
  }
  if (result !== null) {
    event.preventDefault();
    event.stopImmediatePropagation();
    return;
  }
  runScopes(captureScopes, event);
}

function dispatchKeyDown(event: KeyboardEvent): void {
  const consumed = runScopes(globalScopes, event) || event.defaultPrevented;
  for (const scope of observerScopes.slice()) scope.options.observe?.(event, consumed);
}

let keydownInstalled = false;
function ensureKeydownListener() {
  if (keydownInstalled || typeof window === "undefined") return;
  keydownInstalled = true;
  window.addEventListener("keydown", dispatchCaptureKeyDown, true);
  window.addEventListener("keydown", dispatchKeyDown);
  window.addEventListener("blur", leader.cancel);
  window.addEventListener(
    "keyup",
    (event) => {
      if (event.key === "Control") leader.releaseControl();
    },
    true,
  );
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) leader.cancel();
  });
}

function pushScope(list: CommandScope[], scope: CommandScope): () => void {
  ensureKeydownListener();
  list.push(scope);
  return () => {
    const index = list.lastIndexOf(scope);
    if (index !== -1) list.splice(index, 1);
  };
}

/** App-global commands, registered once at module level or bootstrap. */
export function registerCommands(
  commands: CommandHandlers,
  options: CommandScopeOptions = {},
): () => void {
  const scopes = options.observe ? observerScopes : options.capture ? captureScopes : globalScopes;
  return pushScope(scopes, { commands, options });
}

/** Return `false` to let the next older handler take the action. */
type MenuActionHandler = () => boolean | void;
const menuActionHandlers = new Map<string, MenuActionHandler[]>();
let menuActionInstalled = false;

export function hasMenuAction(action: string): boolean {
  return (menuActionHandlers.get(action)?.length ?? 0) > 0;
}

export function dispatchMenuAction(action: string): void {
  const handlers = menuActionHandlers.get(action);
  if (!handlers) return;
  for (let index = handlers.length - 1; index >= 0; index -= 1) {
    if (handlers[index]?.() !== false) return;
  }
}

function ensureMenuActionListener() {
  if (menuActionInstalled || typeof window === "undefined") return;
  const bridge = window.desktopBridge;
  if (typeof bridge?.onMenuAction !== "function") return;
  menuActionInstalled = true;
  bridge.onMenuAction(dispatchMenuAction);
}

/** Desktop menu actions; the newest handler that does not decline an action takes it. */
export function registerMenuAction(action: string, handler: MenuActionHandler): () => void {
  ensureMenuActionListener();
  const handlers = menuActionHandlers.get(action) ?? [];
  handlers.push(handler);
  menuActionHandlers.set(action, handlers);
  return () => {
    const index = handlers.lastIndexOf(handler);
    if (index !== -1) handlers.splice(index, 1);
  };
}
