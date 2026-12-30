import { create } from "zustand";
import { persist } from "zustand/middleware";

/** How channels show on this device. */
export const useChannelPreferences = create(
  persist<{
    /** Whether Channels opens with all of them or the one shown last. */
    opensWith: "all" | "last";
    lastChannel: string | null;
    readsBy: "seeing" | "hand";
    /** Channels left out of "All". */
    apart: readonly string[];
  }>(() => ({ opensWith: "all", lastChannel: null, readsBy: "seeing", apart: [] }), {
    name: "weave:channel-preferences",
  }),
);
