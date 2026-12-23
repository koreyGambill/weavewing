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
}

/** Which conversation the main view really shows. The route runs ahead of it while a thread opens. */
export const threadHandoffStore = createStore<ThreadHandoff>(() => ({
  presentedKey: undefined,
  opening: false,
}));

export const isThreadOpening = () => threadHandoffStore.getState().opening;

/**
 * Asks, when an event arrives, whether the surrounding conversation is being replaced. Its window
 * listeners, shortcuts and menu actions must then do nothing: the page names another thread.
 * Stable, so a switch re-renders nothing. Outside the main conversation it is always false.
 */
export const OutgoingConversationCheck = createContext<() => boolean>(() => false);
