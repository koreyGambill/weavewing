import type { Channel } from "@weave/contracts";

type Settings = Channel["settings"];

/** What of a channel is news to the user, and whether that also pops up. */
export type NotifyChoice = {
  /** `me` is answers to the user, failures and warnings. The rest shows in the list alone. */
  about: "all" | "me";
  popUps: boolean;
};

/** Behind a mute from before servers told, what showed is unknown. New channels show everything. */
const shownDot = ({ unreadDot, dotWhenUnmuted }: Settings) =>
  dotWhenUnmuted ?? (unreadDot === "list-only" ? "list-only" : "bell-and-list");

/** One choice out of the two settings that are stored, which older apps still show and change. */
export function notifyChoice(settings: Settings): NotifyChoice {
  const all = settings.notify === "every-post" || shownDot(settings) === "bell-and-list";
  return { about: all ? "all" : "me", popUps: settings.notify !== "never" };
}

/**
 * Whether ordinary messages count but do not pop up. No choice makes this, but older versions could
 * store it, and it stays until the user chooses anew.
 */
export const popUpsLeaveOutOrdinary = (settings: Settings) =>
  settings.notify === "failures-and-warnings" && notifyChoice(settings).about === "all";

/** Stores a choice as the same pair each time. A mute stays, with the choice behind it where the server keeps one. */
export function withNotifyChoice(settings: Settings, { about, popUps }: NotifyChoice): Settings {
  const dot = about === "all" ? "bell-and-list" : "list-only";
  return {
    ...settings,
    notify: !popUps ? "never" : about === "all" ? "every-post" : "failures-and-warnings",
    unreadDot: settings.unreadDot === "muted" ? "muted" : dot,
    dotWhenUnmuted: dot,
  };
}

/**
 * What a settings form saves. A choice left alone stays whatever another device made of it since. An
 * older server is told what this device knows of it by now.
 */
export function savedNotifySettings(opened: Settings, chosen: Settings, current: Settings) {
  const dotUntouched = chosen.unreadDot === opened.unreadDot;
  if (
    dotUntouched &&
    chosen.dotWhenUnmuted === opened.dotWhenUnmuted &&
    chosen.notify === opened.notify
  ) {
    const { notify, unreadDot } = current;
    return { settings: { ...chosen, notify, unreadDot }, keepUnreadDot: true, keepNotify: true };
  }
  // An older server takes the choice from `unreadDot` alone.
  return {
    settings: chosen,
    keepUnreadDot: dotUntouched || current.dotWhenUnmuted !== undefined,
  };
}

/** An older server has no place for a choice behind a mute. It does not count issues either. */
export const isNotifyChoiceLocked = ({ settings, newIssueCount }: Channel) =>
  settings.unreadDot === "muted" && newIssueCount === undefined;

/**
 * How many unread posts of a channel count at the button that opens Channels. An older server only
 * says whether there is a failure or warning among them.
 */
export const postsForButton = (channel: Channel, unread: number) =>
  notifyChoice(channel.settings).about === "all"
    ? unread
    : (channel.newIssueCount ?? Number(channel.unreadHasIssues));
