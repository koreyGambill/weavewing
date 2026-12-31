import { useRouter } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useLayoutEffect } from "react";

import type { ComposerHandleRef } from "../../composerHandleContext";
import { isEditableFocused } from "../../lib/editableFocus";
import { isTerminalFocused } from "../../lib/terminalFocus";
import {
  addressedThreadKey,
  followAddress,
  isNamedThreadDrawn,
  isThreadOpening,
} from "../../threadHandoff";
import { threadKeyOfPathname } from "../../threadRoutes";
import { shouldTypeToFocusComposer } from "./composerFocusRedirect";

/**
 * Keeps what is typed after a thread was chosen and before its conversation is drawn. It never
 * reaches the thread before, a shortcut, or a third thread chosen meanwhile, and Enter sends
 * nothing. For the layout around every conversation: the first one is chosen while none is mounted.
 */
export function useHoldTypedAhead(enabled: boolean) {
  const { history } = useRouter();
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- window listeners ask for the address, which the router changes before the page follows
  useLayoutEffect(() => {
    const unfollow = followAddress(() => threadKeyOfPathname(history.location.pathname));
    // The reader can leave for a page without a conversation, where nothing else drops the letters.
    const unsubscribe = history.subscribe(() => {
      if (held !== null && held.key !== addressedThreadKey()) held = null;
    });
    return () => {
      unsubscribe();
      unfollow();
    };
  }, [history]);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- takes keys on the window while no conversation is there to take them
  useEffect(() => {
    if (!enabled) return;
    window.addEventListener("keydown", holdKey, true);
    return () => {
      window.removeEventListener("keydown", holdKey, true);
      held = null;
    };
  }, [enabled]);
}

/** Gives what `useHoldTypedAhead` kept to the message box of the thread it was typed for. */
export function useTypedAhead(input: {
  readonly enabled: boolean;
  /** The conversation on screen. */
  readonly drawnKey: string | null;
  readonly composerRef: ComposerHandleRef | null;
}) {
  const { enabled, drawnKey } = input;
  const hand = useEffectEvent((key: string | null) => {
    const text = takeHeld(key);
    if (text === null) return;
    input.composerRef?.current?.insertTextAtEnd(text, {
      // The reader has gone to another field, or the thread opened on its terminal.
      focus: !isEditableFocused(document.activeElement) && !isTerminalFocused(),
    });
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- hands the letters to the editor once the chosen conversation and its message box are mounted
  useEffect(() => {
    if (enabled) hand(drawnKey);
  }, [enabled, drawnKey]);
}

let held: { readonly key: string; readonly text: string } | null = null;

const isWaiting = () => isThreadOpening() || !isNamedThreadDrawn();

/** The letters for `key`, once it is drawn. Those for a thread that was left again are gone. */
function takeHeld(key: string | null): string | null {
  if (held === null || isWaiting()) return null;
  const { key: heldFor, text } = held;
  held = null;
  return heldFor === key ? text : null;
}

function holdKey(event: KeyboardEvent) {
  if (!isWaiting()) return;
  const key = addressedThreadKey();
  if (held !== null && held.key !== key) held = null;
  if (key === null) return;
  const text = held?.text ?? "";
  const next = textAfter(event, text);
  if (next === null) return;
  held = next === "" ? null : { key, text: next };
  event.preventDefault();
  event.stopImmediatePropagation();
}

/** What is typed so far with this key, or null when the key is not for the message. */
function textAfter(event: KeyboardEvent, text: string): string | null {
  if (shouldTypeToFocusComposer(event, { opening: true })) return text + event.key;
  if (text === "" || event.isComposing || event.metaKey || event.ctrlKey || event.altKey)
    return null;
  if (isEditableFocused(event.target)) return null;
  if (event.key === " ") return `${text} `;
  if (event.key === "Backspace") return text.slice(0, -1);
  return event.key === "Enter" ? text : null;
}
