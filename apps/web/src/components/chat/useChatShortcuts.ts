import { clearThreadSelectionFirst } from "../../threadSelectionStore";
import type { KeybindingCommand, ResolvedKeybindingsConfig } from "@weave/contracts";
import { useContext, useEffect, useEffectEvent } from "react";
import { OutgoingConversationCheck } from "../../threadHandoff";
import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { resolveChatShortcutCommand, type ShortcutMatchContext } from "../../keybindings";
import { isTerminalCloseConfirmPending } from "../../lib/terminalCloseConfirm";
import {
  preventRepeatedTerminalCloseShortcut,
  preventTerminalCloseShortcut,
} from "../../lib/terminalCloseShortcut";
import { isInSideChatPane, messageBoxPaneKey, relatedPaneKeyOf } from "../../lib/sideChatPane";
import { isLeaderSequenceEvent, registerCommands } from "../../shortcuts/dispatcher";
import { getTerminalFocusOwner, type TerminalFocusOwner } from "../../lib/terminalFocus";
import type { ComposerHandleRef } from "../../composerHandleContext";
import type { BranchToolbarHandle } from "../BranchToolbar";
import { holdLetterForMessage, messageTextFor } from "../questions/heldLetter";
import { shouldTypeToFocusComposer } from "./composerFocusRedirect";
import { composerShortcutCommands } from "./composerShortcuts";

/** Returning false lets the key event through untouched. */
type ChatShortcutHandler = (context: {
  readonly event: KeyboardEvent;
  readonly terminalFocusOwner: TerminalFocusOwner | null;
}) => boolean | void;

export type ChatShortcutCommands = Partial<Record<KeybindingCommand, ChatShortcutHandler>>;

/** Window-level commands the main chat still runs while focus is in its side chat pane. */
const SIDE_CHAT_PANE_COMMANDS: ReadonlySet<KeybindingCommand> = new Set([
  "workspace.tile.closeTab",
  "workspace.tile.closeAllTabs",
  "workspace.tile.maximize",
]);

interface ChatShortcutsInput {
  readonly enabled: boolean;
  /**
   * A side chat inside another chat leaves the window to the outer chat. It runs only
   * composer chords and find, for keys pressed inside `composerElement`.
   */
  readonly embedded?: boolean;
  readonly relatedPaneKey?: string | null;
  readonly composerElement?: HTMLElement | null;
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly scriptKeybindings: ResolvedKeybindingsConfig;
  readonly getShortcutContext: (target: EventTarget | null) => ShortcutMatchContext & {
    readonly modelPickerOpen: boolean;
  };
  readonly threadFindActive: boolean;
  /** Takes type-to-focus keys and the composer and branch toolbar chords. */
  readonly composerRef: ComposerHandleRef;
  readonly branchToolbarRef: { readonly current: BranchToolbarHandle | null };
  readonly closeThreadFind: () => void;
  readonly commands: ChatShortcutCommands;
  /** Handles commands not in `commands`, such as project scripts. */
  readonly fallback: (command: KeybindingCommand) => ChatShortcutHandler | undefined;
}

/**
 * The chat's window keyboard shortcuts, plus Escape closing thread find.
 * Listeners attach once; the effect events read the latest input, so handlers
 * act on the current render without re-registering on every change.
 */
export function useChatShortcuts(input: ChatShortcutsInput) {
  const isOutgoing = useContext(OutgoingConversationCheck);
  const composerCommands = composerShortcutCommands(input.composerRef, input.branchToolbarRef);
  const embedded = input.embedded === true;
  const composerElement = embedded ? (input.composerElement ?? null) : null;
  const ownsShortcut = (target: EventTarget | null, command?: KeybindingCommand) => {
    const owner = input.relatedPaneKey ?? null;
    if (command?.startsWith("workspace.")) return owner === null;
    return command?.startsWith("composer.") || command?.startsWith("modelPicker.")
      ? owner === messageBoxPaneKey(target)
      : owner === relatedPaneKeyOf(target);
  };
  const handleShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (isOutgoing()) return;
    const { keybindings } = input;
    if (preventRepeatedTerminalCloseShortcut(event, keybindings)) {
      event.stopPropagation();
      return;
    }
    if (input.threadFindActive && event.key === "Escape") return;
    if (isTerminalCloseConfirmPending() && preventTerminalCloseShortcut(event, keybindings)) {
      event.stopPropagation();
      return;
    }
    if (!input.enabled || isCommandPaletteOpen()) return;
    const inSideChatPane = isInSideChatPane(event.target);
    const terminalFocusOwner = getTerminalFocusOwner();
    if (event.defaultPrevented && terminalFocusOwner === null) return;
    let cachedContext: ReturnType<ChatShortcutsInput["getShortcutContext"]> | undefined;
    const readContext = () => {
      if (cachedContext === undefined) cachedContext = input.getShortcutContext(event.target);
      return cachedContext;
    };

    if (
      !inSideChatPane &&
      messageBoxPaneKey(event.target) === (input.relatedPaneKey ?? null) &&
      shouldTypeToFocusComposer(event)
    ) {
      const context = readContext();
      if (
        !context.terminalFocus &&
        !context.modelPickerOpen &&
        input.composerRef.current?.insertTextAtEnd(messageTextFor(event)) === true
      ) {
        holdLetterForMessage(null);
        event.preventDefault();
        event.stopPropagation();
        return;
      }
    }

    const command = resolveChatShortcutCommand(event, keybindings, input.scriptKeybindings, {
      ...(input.scriptKeybindings.length === 0
        ? {
            matchCommand: (candidate) =>
              inSideChatPane
                ? SIDE_CHAT_PANE_COMMANDS.has(candidate)
                : input.commands[candidate] !== undefined ||
                  composerCommands[candidate] !== undefined ||
                  input.fallback(candidate) !== undefined,
          }
        : {}),
      readContext,
    });
    if (
      !command ||
      !ownsShortcut(event.target, command) ||
      (inSideChatPane && !SIDE_CHAT_PANE_COMMANDS.has(command))
    )
      return;
    const run = input.commands[command] ?? composerCommands[command] ?? input.fallback(command);
    const clears = event.key === "Escape" && clearThreadSelectionFirst();
    if (!clears && (!run || run({ event, terminalFocusOwner }) === false)) return;
    event.preventDefault();
    event.stopPropagation();
  });
  // The leader dispatcher consumes a sequence's second key before the window listener sees it.
  const handleLeaderShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (isOutgoing() || !input.enabled) return false;
    if (isCommandPaletteOpen() || isInSideChatPane(event.target)) return false;
    const command = resolveChatShortcutCommand(event, input.keybindings, input.scriptKeybindings, {
      leader: true,
      readContext: () => input.getShortcutContext(event.target),
    });
    if (!command || !ownsShortcut(event.target, command)) return false;
    const run = input.commands[command] ?? composerCommands[command] ?? input.fallback(command);
    if (!run || run({ event, terminalFocusOwner: getTerminalFocusOwner() }) === false) return false;
    event.preventDefault();
  });
  const dismissFind = useEffectEvent((event: KeyboardEvent) => {
    if (
      isOutgoing() ||
      event.key !== "Escape" ||
      !input.threadFindActive ||
      !ownsShortcut(event.target) ||
      event.defaultPrevented ||
      event.isComposing ||
      event.keyCode === 229 ||
      isCommandPaletteOpen() ||
      isInSideChatPane(event.target)
    )
      return;
    const context = input.getShortcutContext(event.target);
    if (context.terminalFocus || context.previewFocus || context.modelPickerOpen) return;
    event.preventDefault();
    input.closeThreadFind();
  });
  const handleComposerShortcut = useEffectEvent((event: KeyboardEvent, leader = false) => {
    if (isOutgoing() || event.defaultPrevented || isCommandPaletteOpen()) return false;
    const command = resolveChatShortcutCommand(event, input.keybindings, input.scriptKeybindings, {
      leader,
      readContext: () => input.getShortcutContext(event.target),
    });
    const run = command
      ? (composerCommands[command] ??
        (command === "chat.find" ? input.commands[command] : undefined))
      : undefined;
    if (!run || run({ event, terminalFocusOwner: null }) === false) return false;
    event.preventDefault();
    event.stopPropagation();
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- attaches keydown listeners for chat shortcuts and find dismissal: on the window, or on an embedded chat's composer
  useEffect(() => {
    if (embedded) {
      if (composerElement === null) return;
      const onComposerKeyDown = (event: KeyboardEvent) => void handleComposerShortcut(event);
      composerElement.addEventListener("keydown", onComposerKeyDown, true);
      const unregisterLeader = registerCommands(
        {},
        {
          when: (event) =>
            isLeaderSequenceEvent(event) &&
            event.target instanceof Node &&
            composerElement.contains(event.target),
          onKeyDown: (event) => handleComposerShortcut(event, true),
        },
      );
      return () => {
        composerElement.removeEventListener("keydown", onComposerKeyDown, true);
        unregisterLeader();
      };
    }
    const onKeyDownCapture = (event: KeyboardEvent) => handleShortcut(event);
    const onKeyDown = (event: KeyboardEvent) => dismissFind(event);
    window.addEventListener("keydown", onKeyDownCapture, true);
    window.addEventListener("keydown", onKeyDown);
    const unregisterLeader = registerCommands(
      {},
      { when: isLeaderSequenceEvent, onKeyDown: (event) => handleLeaderShortcut(event) },
    );
    return () => {
      window.removeEventListener("keydown", onKeyDownCapture, true);
      window.removeEventListener("keydown", onKeyDown);
      unregisterLeader();
    };
  }, [composerElement, embedded]);
}
