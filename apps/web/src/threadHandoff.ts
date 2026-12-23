import { createStore } from "zustand/vanilla";

interface ThreadHandoff {
  /** Key of the thread or draft whose conversation is on screen. */
  readonly presentedKey: string | null;
  /** True while the page already names the next thread but its conversation has not replaced the last. */
  readonly opening: boolean;
}

/** Which conversation the main view really shows. The route runs ahead of it while a thread opens. */
export const threadHandoffStore = createStore<ThreadHandoff>(() => ({
  presentedKey: null,
  opening: false,
}));

export const isThreadOpening = () => threadHandoffStore.getState().opening;
