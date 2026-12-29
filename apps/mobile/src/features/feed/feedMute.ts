import type { Channel, EnvironmentId } from "@weave/contracts";
import { muteCommand, mutedText, muteMenu, type MuteChoice } from "@weave/shared/channelMute";

import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import { feedUpcomingTime } from "./feedLabels";
import { updateFeed } from "./updateFeed";

/** "Mute channel" and "Mute for…", or "Unmute channel", for a row's menu and the open channel's. */
export function feedMuteItems(
  host: { readonly environmentId: EnvironmentId; readonly hasMuteTimes: boolean },
  channel: Channel,
): readonly AppBarMenuItem[] {
  const { now, lengths, keepsBanner } = muteMenu([channel], host.hasMuteTimes);
  const mute = (choice: MuteChoice) => () =>
    void updateFeed(
      host.environmentId,
      muteCommand(channel, choice, { hasTimes: host.hasMuteTimes, nowMs: Date.now() }),
    );
  return [
    {
      id: now.id,
      title: now.label,
      // The phone itself has no banner.
      ...(keepsBanner ? { subtitle: "Urgent alerts still show on the desktop" } : {}),
      icon: now.id === "unmute" ? "bell" : "bell.slash",
      onPress: mute(now.id),
    },
    ...(lengths.length === 0
      ? []
      : [
          {
            id: "for",
            title: "Mute for…",
            icon: "clock",
            items: lengths.map(({ id, label }) => ({
              id: `for:${id}`,
              title: label,
              onPress: mute(id),
            })),
          },
        ]),
  ];
}

export const feedMutedText = (channel: Channel, now: Date) =>
  mutedText(channel, (iso) => feedUpcomingTime(iso, now));
