import type { DesktopReminder } from "@weave/contracts";
import { addSilenced } from "@weave/shared/nextEvent";
import { useEffect } from "react";

import {
  getClientSettings,
  persistClientSettingsPatch,
  useClientSettings,
} from "../../hooks/useSettings";
import { inputSoundDataUrl } from "../../threadNotifications";
import { useToolSidebarStore } from "../../toolSidebarStore";
import { markJoined, useJoinedMeetings } from "./joinedMeetings";
import { announcesInMenuBar } from "./NextEvent";
import { useUpcomingEvents } from "./useUpcomingEvents";

const openCalendar = () =>
  useToolSidebarStore.getState().dispatch({ type: "show", view: "calendar" });

/** The theme's colors as the browser computes them, for a page that has no theme of its own. */
function cardTheme(): DesktopReminder["theme"] {
  const probe = document.createElement("span");
  document.body.append(probe);
  const color = (name: string) => {
    probe.style.color = `var(${name})`;
    return getComputedStyle(probe).color;
  };
  const theme = {
    dark: document.documentElement.classList.contains("dark"),
    background: color("--popover"),
    foreground: color("--popover-foreground"),
    muted: color("--color-muted-foreground"),
    border: color("--border"),
    primary: color("--primary"),
    primaryForeground: color("--primary-foreground"),
  };
  probe.remove();
  return theme;
}

/** Keeps the desktop app's own announcements supplied, and carries out what is chosen there. */
export function NextEventHost() {
  const showNext = useClientSettings((settings) => settings.showNextEvent) && announcesInMenuBar();
  const remind = useClientSettings((settings) => settings.remindMeetingStart);
  const wanted = window.desktopBridge?.setNextEvents !== undefined && (showNext || remind);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- listens to the desktop app while the window is open
  useEffect(
    () =>
      window.desktopBridge?.onNextEventAction?.((action) => {
        if (action.type === "open-calendar") openCalendar();
        else if (action.type === "joined") markJoined(action.key);
        else if (action.type === "turn-off")
          void persistClientSettingsPatch({ showNextEvent: false });
        else
          void persistClientSettingsPatch({
            silencedMeetings: addSilenced(getClientSettings().silencedMeetings, action.series),
          });
      }),
    [],
  );
  return wanted ? <DesktopSupply showNext={showNext} remind={remind} /> : null;
}

function DesktopSupply({
  showNext,
  remind,
}: {
  readonly showNext: boolean;
  readonly remind: boolean;
}) {
  const silenced = useClientSettings((settings) => settings.silencedMeetings);
  const events = useUpcomingEvents();
  const joined = useJoinedMeetings();
  // The list is new every minute, which also tells the desktop app that a window still brings it.
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- keeps the desktop app's copy of the list, in another process, in step
  useEffect(() => {
    if (events === null) return;
    let current = true;
    const send = async () => {
      const reminder = remind
        ? { silenced, theme: cardTheme(), sound: await inputSoundDataUrl().catch(() => null) }
        : null;
      if (!current) return;
      const list = { events, showNext, joined: [...joined], reminder };
      if (await window.desktopBridge?.setNextEvents?.(list)) openCalendar();
    };
    void send().catch(() => undefined);
    return () => {
      current = false;
    };
  }, [events, showNext, remind, silenced, joined]);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- stops the desktop app's announcements when both switches are off
  useEffect(
    () => () => void window.desktopBridge?.setNextEvents?.(null).catch(() => undefined),
    [],
  );
  return null;
}
