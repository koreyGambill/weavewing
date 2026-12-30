import { minuteTickMs } from "@weave/client-runtime/clock";
import type { UpcomingEvent } from "@weave/contracts";
import {
  announcedEvents,
  eventTimeAndCalendar,
  joinLabel,
  meetingKey,
  unjoinedFirst,
} from "@weave/shared/nextEvent";
import { CalendarIcon, MapPinIcon, VideoIcon } from "lucide-react";
import { useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { useNowMinute } from "../../hooks/useNowMinute";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { useToolSidebarStore } from "../../toolSidebarStore";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { markJoined, useJoinedMeetings } from "./joinedMeetings";
import { useUpcomingEvents } from "./useUpcomingEvents";

/** Between the row's own content and the label, so the two never read as one. */
const GAP_PX = 24;

/** The desktop app on a Mac announces the next event in the menu bar instead of the title row. */
export const announcesInMenuBar = () =>
  window.desktopBridge?.setNextEvents !== undefined &&
  window.desktopBridge.getClientPlatform() === "darwin";

/**
 * How much of the title row is free left of `place`. The row's content sits in another layer, so
 * nothing in the layout itself keeps the two apart.
 */
function observeRoom(place: HTMLElement, onRoom: (room: number) => void) {
  const row = place
    .closest("[data-tool-sidebar-layout]")
    ?.querySelector<HTMLElement>("[data-workspace-titlebar]");
  if (!row) return;
  let stopResize = () => {};
  const follow = () => {
    stopResize();
    // A conversation's header wraps its content once more.
    const headers = [...row.querySelectorAll("header")].map((header) =>
      header.childElementCount === 1 ? header.firstElementChild! : header,
    );
    const content = headers.flatMap((header) => [...header.children]);
    const measure = () => {
      const ends = content
        .map((element) => element.getBoundingClientRect())
        .filter(({ width }) => width > 0)
        .map(({ right }) => right);
      onRoom(place.getBoundingClientRect().right - Math.max(0, ...ends) - GAP_PX);
    };
    // Content that only moves keeps its size, but the header around it does not.
    stopResize = observeResize([row, ...headers, ...content], measure);
    measure();
  };
  const changes = new MutationObserver(follow);
  changes.observe(row, { childList: true, subtree: true });
  follow();
  return () => {
    changes.disconnect();
    stopResize();
  };
}

/** Takes the focus over from a text or a card that goes away for lack of room. */
const sidePanelButton = () => document.querySelector<HTMLElement>("[data-side-area-toggle]");

const passFocusOn = (label: HTMLElement | null) => {
  if (!label) return;
  return () => {
    if (label === document.activeElement) sidePanelButton()?.focus({ preventScroll: true });
  };
};

/** The next event as one quiet text at the end of the title row, which it never crowds. */
export function NextEvent() {
  const enabled = useClientSettings((settings) => settings.showNextEvent);
  return enabled && !announcesInMenuBar() ? <AnnouncedNextEvent /> : null;
}

function AnnouncedNextEvent() {
  const events = useUpcomingEvents();
  const now = minuteTickMs(useNowMinute());
  const joined = useJoinedMeetings();
  const announced = events && announcedEvents(unjoinedFirst(events, joined, now), now);
  return announced ? (
    <NextEventLabel key={announced.events[0]!.id} {...announced} now={now} />
  ) : null;
}

function NextEventLabel({
  events,
  title,
  time,
  when,
  soon,
  now,
}: NonNullable<ReturnType<typeof announcedEvents>> & { readonly now: number }) {
  const [room, setRoom] = useState(0);
  const [needed, setNeeded] = useState({ full: Infinity, time: Infinity });
  const [open, setOpen] = useState(false);
  const [observePlace] = useState(
    () => (place: HTMLElement | null) => (place ? observeRoom(place, setRoom) : undefined),
  );
  const [observeNeeded] = useState(() => (node: HTMLElement | null) => {
    if (!node) return;
    const [full, short] = node.children;
    return observeResize([full!, short!], () =>
      setNeeded({
        full: full!.getBoundingClientRect().width,
        time: short!.getBoundingClientRect().width,
      }),
    );
  });
  const fits = room >= needed.time;
  if (open && !fits) setOpen(false);
  const shape = "flex h-6 items-center gap-1 rounded-md px-1.5 text-xs whitespace-nowrap";
  const full = (
    <>
      <span>{title}</span>
      <span className="tabular-nums">{when}</span>
    </>
  );
  const short = (
    <>
      <CalendarIcon aria-hidden className="size-3.5" />
      <span className="tabular-nums">{time}</span>
    </>
  );
  return (
    <div ref={observePlace} data-next-event className="flex items-center">
      <div ref={observeNeeded} aria-hidden className="invisible fixed top-0 left-0 flex">
        <span className={shape}>{full}</span>
        <span className={shape}>{short}</span>
      </div>
      {fits ? (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger
            render={
              <button
                ref={passFocusOn}
                type="button"
                aria-label={`${title} ${when}`}
                className={cn(
                  shape,
                  "pointer-events-auto me-1 cursor-pointer hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [-webkit-app-region:no-drag]",
                  soon ? "text-foreground" : "text-muted-foreground",
                )}
              />
            }
          >
            {room >= needed.full ? full : short}
          </PopoverTrigger>
          <PopoverPopup
            align="end"
            aria-label="Next event"
            finalFocus={() =>
              document.querySelector("[data-next-event] button") !== null || sidePanelButton()
            }
          >
            <ul className="flex w-72 max-w-full flex-col gap-4">
              {events.map((event) => (
                <EventDetails key={event.id} event={event} now={now} />
              ))}
            </ul>
            <div className="mt-3 border-t pt-2">
              <Button
                size="xs"
                variant="ghost"
                onClick={() => {
                  setOpen(false);
                  useToolSidebarStore.getState().dispatch({ type: "show", view: "calendar" });
                }}
              >
                <CalendarIcon />
                Open calendar
              </Button>
            </div>
          </PopoverPopup>
        </Popover>
      ) : null}
    </div>
  );
}

function EventDetails({ event, now }: { readonly event: UpcomingEvent; readonly now: number }) {
  return (
    <li className="flex gap-2.5 text-sm">
      <span
        aria-hidden
        className="w-1 shrink-0 rounded-full"
        style={{ backgroundColor: event.color }}
      />
      <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
        <p className="font-medium wrap-anywhere">{event.title}</p>
        <p className="text-xs text-muted-foreground tabular-nums">{eventTimeAndCalendar(event)}</p>
        {event.place ? (
          <p className="flex gap-1 text-xs text-muted-foreground">
            <MapPinIcon aria-hidden className="mt-0.5 size-3 shrink-0" />
            <span className="line-clamp-3 wrap-anywhere">{event.place}</span>
          </p>
        ) : null}
        {event.staleSince ? (
          <p className="text-xs text-warning-foreground">
            Last updated {formatRelativeTimeLabel(event.staleSince, now)}
          </p>
        ) : null}
        {event.meetingUrl ? (
          <div className="mt-1.5 max-w-full">
            <Button
              size="xs"
              render={<a href={event.meetingUrl} target="_blank" rel="noreferrer" />}
              onClick={() => markJoined(meetingKey(event))}
            >
              <VideoIcon />
              <span className="truncate">{joinLabel(event, event.meetingUrl)}</span>
            </Button>
          </div>
        ) : null}
      </div>
    </li>
  );
}
