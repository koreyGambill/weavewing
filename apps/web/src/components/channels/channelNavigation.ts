import { create } from "zustand";
import { persist } from "zustand/middleware";

import { useToolSidebarStore } from "../../toolSidebarStore";
import { useChannelPreferences } from "./channelPreferences";

/** The selection shared by the dock, bell rail and command palette. */
export const useChannelSelection = create<{
  key: string | null;
  alertEnvironment: string | null;
  notificationId: string | null;
  postId: number | null;
}>()(() => {
  const { opensWith, lastChannel } = useChannelPreferences.getState();
  return {
    key: opensWith === "last" ? lastChannel : null,
    alertEnvironment: null,
    notificationId: null,
    postId: null,
  };
});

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

/** Opens Channels, on a particular one or as this device likes it. */
export function openChannels(
  key: string | null = null,
  alertEnvironment: string | null = null,
  notificationId: string | null = null,
  postId: number | null = null,
) {
  const { opensWith, lastChannel } = useChannelPreferences.getState();
  const anywhere = key === null && alertEnvironment === null && opensWith === "last";
  useChannelSelection.setState({
    key: anywhere ? lastChannel : key,
    alertEnvironment,
    notificationId,
    postId,
  });
  useToolSidebarStore.getState().dispatch({ type: "show", view: "inbox" });
}

/** Opens Channels on one message, where a mark or a reminder leads. */
export const openChannelPost = (environmentId: string, channelId: string, postId: number) =>
  openChannels(`${environmentId}:${channelId}`, null, null, postId);
