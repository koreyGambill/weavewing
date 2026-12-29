import { useAtomValue } from "@effect/atom-react";
import { minuteTickMs } from "@weave/client-runtime/clock";
import type { EnvironmentId } from "@weave/contracts";
import { muteCommand, mutedText, muteMenu, type MuteChoice } from "@weave/shared/channelMute";
import { Atom } from "effect/reactivity";

import { useNowMinute } from "../../hooks/useNowMinute";
import { usePrimarySettings } from "../../hooks/useSettings";
import { readLocalApi } from "../../localApi";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { channelDispatch, type ChannelEntry } from "../../state/channels";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { reportGroupMutation } from "../sidebar/useGroupMutation";
import {
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
} from "../ui/menu";

const STILL_IN_BANNER = "Urgent alerts still show at the top";

const hasMuteTimes = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) =>
      get(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities
        .channelMute === true,
  ),
);
const haveMuteTimes = Atom.family((key: string) =>
  Atom.make((get) =>
    (JSON.parse(key) as EnvironmentId[]).every((environmentId) => get(hasMuteTimes(environmentId))),
  ),
);
const environmentsKey = (entries: readonly ChannelEntry[]) =>
  JSON.stringify(entries.map(({ environmentId }) => environmentId));

/** What a menu offers for these channels now, read when it opens. */
export const readMuteMenu = (entries: readonly ChannelEntry[]) =>
  muteMenu(
    entries.map(({ channel }) => channel),
    appAtomRegistry.get(haveMuteTimes(environmentsKey(entries))),
  );

export function useChannelMute() {
  const dispatch = useAtomCommand(channelDispatch, { reportFailure: false });
  return async (entries: readonly ChannelEntry[], choice: MuteChoice) => {
    const nowMs = Date.now();
    await Promise.all(
      entries.map(async ({ environmentId, channel }) => {
        const hasTimes = appAtomRegistry.get(hasMuteTimes(environmentId));
        const input = muteCommand(channel, choice, { hasTimes, nowMs });
        reportGroupMutation(
          await dispatch({ environmentId, input }),
          choice === "unmute" ? "Could not unmute channel" : "Could not mute channel",
        );
      }),
    );
  };
}

/** Opens the menu of a channel's row in the list. */
export function useChannelRowMenu() {
  const mute = useChannelMute();
  return async (entries: readonly ChannelEntry[], position: { x: number; y: number }) => {
    const { now, lengths, keepsBanner } = readMuteMenu(entries);
    const choice = await readLocalApi()?.contextMenu.show<MuteChoice | "for" | "note">(
      [
        now,
        ...(lengths.length > 0
          ? [{ id: "for" as const, label: "Mute for…", children: lengths }]
          : []),
        ...(keepsBanner
          ? [{ id: "note" as const, label: STILL_IN_BANNER, disabled: true, separatorBefore: true }]
          : []),
      ],
      position,
    );
    if (choice && choice !== "for" && choice !== "note") await mute(entries, choice);
  };
}

/** The same entries inside the open channel's menu. */
export function ChannelMuteItems({ entries }: { entries: readonly ChannelEntry[] }) {
  const mute = useChannelMute();
  const hasTimes = useAtomValue(haveMuteTimes(environmentsKey(entries)));
  const { now, lengths, keepsBanner } = muteMenu(
    entries.map(({ channel }) => channel),
    hasTimes,
  );
  return (
    <>
      <MenuItem onClick={() => void mute(entries, now.id)}>{now.label}</MenuItem>
      {lengths.length > 0 ? (
        <MenuSub>
          <MenuSubTrigger>Mute for…</MenuSubTrigger>
          <MenuSubPopup>
            {lengths.map(({ id, label }) => (
              <MenuItem key={id} onClick={() => void mute(entries, id)}>
                {label}
              </MenuItem>
            ))}
          </MenuSubPopup>
        </MenuSub>
      ) : null}
      {keepsBanner ? (
        <MenuGroup>
          <MenuGroupLabel>{STILL_IN_BANNER}</MenuGroupLabel>
        </MenuGroup>
      ) : null}
    </>
  );
}

/** "Muted until 14:30", or null for a channel that is not muted. */
export function useMutedText(channel: ChannelEntry["channel"]) {
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const now = minuteTickMs(useNowMinute());
  return mutedText(channel, (iso) => formatUpcomingTimestamp(iso, timestampFormat, now));
}
