import { create } from "zustand";
import { persist } from "zustand/middleware";

import { useToolSidebarStore } from "../../toolSidebarStore";

/** The selection shared by the dock, bell rail and command palette. */
export const useChannelSelection = create<{
  key: string | null;
  alertEnvironment: string | null;
}>()(() => ({ key: null, alertEnvironment: null }));

/** The rail remembers whether to show channels below the bell. */
export const useChannelRail = create<{ expanded: boolean; toggle: () => void }>()(
  persist(
    (set) => ({
      expanded: false,
      toggle: () => set((state) => ({ expanded: !state.expanded })),
    }),
    { name: "weave:channel-rail" },
  ),
);

/** Opens the Channels dock, optionally on a particular feed or waiting list. */
export function openChannels(key: string | null = null, alertEnvironment: string | null = null) {
  useChannelSelection.setState({ key, alertEnvironment });
  useToolSidebarStore.getState().dispatch({ type: "show", view: "inbox" });
}
