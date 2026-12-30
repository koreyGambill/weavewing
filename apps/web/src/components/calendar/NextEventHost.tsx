import { useEffect } from "react";

import { persistClientSettingsPatch, useClientSettings } from "../../hooks/useSettings";
import { useToolSidebarStore } from "../../toolSidebarStore";
import { announcesInMenuBar } from "./NextEvent";
import { useUpcomingEvents } from "./useUpcomingEvents";

const openCalendar = () =>
  useToolSidebarStore.getState().dispatch({ type: "show", view: "calendar" });

/** Keeps the desktop app's own announcements supplied, and carries out what is chosen there. */
export function NextEventHost() {
  const inMenuBar = useClientSettings((settings) => settings.showNextEvent) && announcesInMenuBar();
  const events = useUpcomingEvents(inMenuBar);

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- listens to the desktop app while the window is open
  useEffect(
    () =>
      window.desktopBridge?.onNextEventAction?.((action) => {
        if (action.type === "open-calendar") openCalendar();
        else void persistClientSettingsPatch({ showNextEvent: false });
      }),
    [],
  );
  // The list is new every minute, which also tells the desktop app that a window still brings it.
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- keeps the desktop app's copy of the list, in another process, in step
  useEffect(() => {
    if (inMenuBar && events === null) return;
    void window.desktopBridge
      ?.setNextEvents?.(inMenuBar && events ? { events } : null)
      .then((asked) => asked && openCalendar())
      .catch(() => undefined);
  }, [inMenuBar, events]);
  return null;
}
