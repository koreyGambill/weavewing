import { createContext } from "react";
import { createStore } from "zustand/vanilla";

interface ThreadHandoff {
  /**
   * Key of the thread or draft whose conversation is drawn, null when the page draws none, and
   * undefined before any chat page has mounted.
   */
  readonly presentedKey: string | null | undefined;
  /** True while the page already names the next thread but its conversation has not replaced the last. */
  readonly opening: boolean;
  /** The field the user went to while a thread was opening; its composer must not take focus from it. */
  readonly claimedFocus: EventTarget | null;
}

/** Which conversation the main view really shows. The route runs ahead of it while a thread opens. */
export const threadHandoffStore = createStore<ThreadHandoff>(() => ({
  presentedKey: undefined,
  opening: false,
  claimedFocus: null,
}));

export const isThreadOpening = () => threadHandoffStore.getState().opening;

let readAddressKey: (() => string | null) | null = null;

/** Lets the chat layout say which thread the address names, until it unmounts. */
export function followAddress(read: () => string | null) {
  readAddressKey = read;
  return () => {
    if (readAddressKey === read) readAddressKey = null;
  };
}

/** The thread or draft the address names, also while another one is still drawn. */
export const addressedThreadKey = () => readAddressKey?.() ?? null;

/**
 * Whether the conversation that is drawn is the one the address names. A click changes the address
 * at once, a moment before the page starts `opening`, and what is typed then is not for the last one.
 */
export const isNamedThreadDrawn = () =>
  readAddressKey === null ||
  readAddressKey() === (threadHandoffStore.getState().presentedKey ?? null);

/**
 * Asks, when an event arrives, whether the surrounding conversation is being replaced. Its window
 * listeners, shortcuts and menu actions must then do nothing: the page names another thread.
 * Stable, so a switch re-renders nothing. Outside the main conversation it is always false.
 */
export const OutgoingConversationCheck = createContext<() => boolean>(() => false);
