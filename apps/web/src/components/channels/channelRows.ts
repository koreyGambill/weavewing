import { unreadPostCount } from "@weave/shared/feedPostState";

import type { ChannelEntry } from "../../state/channels";

export const ALERTS_VIEW = "alerts";

/** One line of the channel list. The alerts of all machines share one. */
export type ChannelRow = {
  key: string;
  name: string;
  /** Set only where another machine has a channel of the same name. */
  machine: string | null;
  alerts: boolean;
  entries: readonly ChannelEntry[];
  muted: boolean;
  unread: number;
  /** Posts that wait for the user, and whether an urgent alert is among them. */
  waiting: number;
  urgent: boolean;
};

export function channelViewKey(entry: ChannelEntry) {
  return entry.channel.kind === "alerts" ? ALERTS_VIEW : entry.key;
}

function channelRow(entries: readonly ChannelEntry[], machine: string | null): ChannelRow {
  const first = entries[0]!;
  let unread = 0;
  let waiting = 0;
  let urgent = 0;
  for (const { channel } of entries) {
    if (channel.settings.unreadDot !== "muted")
      unread += unreadPostCount(channel) + (channel.unreadAnswers?.count ?? 0);
    urgent += channel.unacknowledgedAlerts?.urgent ?? 0;
    waiting +=
      (channel.unacknowledgedAlerts?.urgent ?? 0) + (channel.unacknowledgedAlerts?.important ?? 0);
    if (channel.kind === "feed" && channel.settings.mustAcknowledge)
      waiting += channel.unacknowledgedCount;
  }
  return {
    key: channelViewKey(first),
    name: first.channel.name,
    machine,
    alerts: first.channel.kind === "alerts",
    entries,
    muted: entries.every(({ channel }) => channel.settings.unreadDot === "muted"),
    unread,
    waiting,
    urgent: urgent > 0,
  };
}

const latest = ({ entries }: ChannelRow) => entries[0]!.channel.latestPostAt ?? "";

/** Alerts first, then unread channels, each group by its latest post. Muted ones stand last. */
export function channelRows(entries: readonly ChannelEntry[]): ChannelRow[] {
  const alerts = entries.filter(({ channel }) => channel.kind === "alerts");
  const feeds = entries.filter(({ channel }) => channel.kind === "feed");
  const names = new Map<string, number>();
  for (const { channel } of feeds) {
    const name = channel.name.toLowerCase();
    names.set(name, (names.get(name) ?? 0) + 1);
  }
  return [
    ...(alerts.length > 0 ? [channelRow(alerts, null)] : []),
    ...feeds
      .map((entry) =>
        channelRow(
          [entry],
          names.get(entry.channel.name.toLowerCase())! > 1 ? entry.machineLabel : null,
        ),
      )
      .toSorted(
        (a, b) =>
          Number(a.muted) - Number(b.muted) ||
          Number(b.unread > 0) - Number(a.unread > 0) ||
          latest(b).localeCompare(latest(a)),
      ),
  ];
}
