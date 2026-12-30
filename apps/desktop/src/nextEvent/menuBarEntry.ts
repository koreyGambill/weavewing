import type { UpcomingEvent } from "@weave/contracts";
import { isMeetingUrl } from "@weave/shared/meetingUrl";
import { announcedEvents, eventTimeAndCalendar, joinLabel } from "@weave/shared/nextEvent";

import { APP_BASE_NAME } from "../app/DesktopBranding.ts";

/** macOS hides an entry that doesn't fit and tells nobody, so the whole text stays near 30. */
const TITLE_LENGTH = 22;

export type MenuBarRow =
  | { readonly type: "separator" }
  | { readonly type: "text"; readonly label: string }
  | { readonly type: "join"; readonly label: string; readonly event: UpcomingEvent }
  | { readonly type: "open-calendar" | "turn-off"; readonly label: string };

/** What the menu bar of a Mac says now, and the menu under it; null for no entry at all. */
export function menuBarEntry(
  events: ReadonlyArray<UpcomingEvent>,
  now: number,
): { readonly title: string; readonly rows: ReadonlyArray<MenuBarRow> } | null {
  const announced = announcedEvents(events, now, TITLE_LENGTH);
  if (!announced) return null;
  return {
    title: `${announced.title} ${announced.when}`,
    rows: [
      ...announced.events.flatMap((event): MenuBarRow[] => [
        { type: "text", label: event.title },
        {
          type: "text",
          label: [eventTimeAndCalendar(event), ...(event.place ? [event.place] : [])].join(" · "),
        },
        ...(event.staleSince
          ? [{ type: "text", label: "Its calendar can’t be reached right now" } as const]
          : []),
        ...(event.meetingUrl && isMeetingUrl(event.meetingUrl)
          ? [{ type: "join", label: joinLabel(event, event.meetingUrl), event } as const]
          : []),
        { type: "separator" },
      ]),
      { type: "open-calendar", label: `Open Calendar in ${APP_BASE_NAME}` },
      { type: "separator" },
      { type: "turn-off", label: "Turn Off “Show the next event”" },
    ],
  };
}
