import type { Channel, ChannelDispatchInput } from "@weave/contracts";
import * as DateTime from "effect/DateTime";

const HOUR_MS = 3_600_000;
/** "forever" lasts until someone turns the channel back on. */
export type MuteChoice = "1h" | "8h" | "24h" | "forever" | "unmute";

const LENGTHS = [
  { id: "1h", label: "1 hour", ms: HOUR_MS },
  { id: "8h", label: "8 hours", ms: 8 * HOUR_MS },
  { id: "24h", label: "24 hours", ms: 24 * HOUR_MS },
  { id: "forever", label: "Until I turn it back on", ms: null },
] as const;

type MuteItem = { readonly id: MuteChoice; readonly label: string };

export const isChannelMuted = (channel: Pick<Channel, "settings">) =>
  channel.settings.unreadDot === "muted";

/** Whether an urgent alert or a failure in this channel shows as a banner on the desktop. */
export const hasBanner = ({ settings }: Pick<Channel, "settings">) =>
  settings.banner !== undefined && settings.banner.size !== "off";

/** The menu entries that mute channels, or the one that ends it. Servers from before `channelMute` know no end. */
export function muteMenu(
  channels: readonly Pick<Channel, "settings">[],
  hasTimes: boolean,
): {
  readonly now: MuteItem;
  readonly lengths: readonly MuteItem[];
  /** Muting leaves open alerts in the desktop's banner, which the menu then says. */
  readonly keepsBanner: boolean;
} {
  if (channels.length > 0 && channels.every(isChannelMuted))
    return { now: { id: "unmute", label: "Unmute channel" }, lengths: [], keepsBanner: false };
  return {
    now: { id: "forever", label: "Mute channel" },
    lengths: hasTimes ? LENGTHS.map(({ id, label }) => ({ id, label })) : [],
    keepsBanner: channels.some(hasBanner),
  };
}

export function muteCommand(
  channel: Pick<Channel, "id" | "settings">,
  choice: MuteChoice,
  options: { readonly hasTimes: boolean; readonly nowMs: number },
): ChannelDispatchInput {
  if (!options.hasTimes)
    return {
      type: "channel.set-settings",
      channelId: channel.id,
      settings: { ...channel.settings, unreadDot: choice === "unmute" ? "bell-and-list" : "muted" },
    };
  const ms = LENGTHS.find(({ id }) => id === choice)?.ms ?? null;
  return {
    type: "channel.mute",
    channelId: channel.id,
    until:
      choice === "unmute"
        ? null
        : ms === null
          ? "forever"
          : DateTime.formatIso(DateTime.makeUnsafe(options.nowMs + ms)),
  };
}

/** "Muted", with its end if it has one, or null. */
export const mutedText = (
  channel: Pick<Channel, "settings" | "mutedUntil">,
  formatTime: (iso: string) => string,
) =>
  !isChannelMuted(channel)
    ? null
    : channel.mutedUntil === undefined || channel.mutedUntil === "forever"
      ? "Muted"
      : `Muted until ${formatTime(channel.mutedUntil)}`;

/**
 * What a settings form saves for "Unread dot". Left alone, it is the channel's own by now, so a mute
 * that began or ended while the form was open stays as it is.
 */
export const savedUnreadDot = (
  opened: Channel["settings"]["unreadDot"],
  chosen: Channel["settings"]["unreadDot"],
  current: Channel["settings"]["unreadDot"],
) => (chosen === opened ? current : chosen);
