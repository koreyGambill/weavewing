import { useAtomValue } from "@effect/atom-react";
import { minuteTickMs } from "@weave/client-runtime/clock";
import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";

import { useNowMinute } from "../../hooks/useNowMinute";
import { observeResize } from "../../lib/observeResize";
import { channelsAtom, incidentWorkersAtom } from "../../state/channels";
import { openChannels } from "./channelNavigation";
import { IncidentAnnouncer, IncidentBanner, IncidentChip } from "./IncidentBanner";
import {
  incidentsLeftOut,
  isOldNews,
  isPutAway,
  standingIncidents,
  type StandingIncident,
} from "./incidentView";

/** What this device remembers of incidents: banners put away, and since when it says one is over. */
export const useHiddenIncidents = create<{
  /** By incident, how loud it was when its banner was put away. */
  readonly marks: Readonly<Record<string, string>>;
  /** By incident that is over, when someone was here to see its banner. */
  readonly seenOver: Readonly<Record<string, number>>;
}>()(persist(() => ({ marks: {}, seenOver: {} }), { name: "weave:hidden-incidents" }));

/** How long the banner keeps its place under a pointer that no longer moves. */
const HELD_MS = 5000;
const REMEMBERED_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Remembers one banner as put away. Others stay remembered while they stand, and for a month after,
 * because a machine that is not connected right now does not say what is open there.
 */
function putAway(
  incident: StandingIncident,
  standing: ReadonlyArray<StandingIncident>,
  now: number,
) {
  const stands = new Set(standing.map(({ view }) => view.id));
  useHiddenIncidents.setState(({ marks, seenOver }) => ({
    seenOver: Object.fromEntries(
      Object.entries(seenOver).filter(([, at]) => now - at < REMEMBERED_MS),
    ),
    marks: {
      ...Object.fromEntries(
        Object.entries(marks).filter(
          ([id, mark]) => stands.has(id) || now - Date.parse(mark) < REMEMBERED_MS,
        ),
      ),
      [incident.view.id]: incident.loudMark,
    },
  }));
}

/** Tells the page how much room to leave below its top bar, so the banner covers no controls. */
function reserveRow(banner: HTMLDivElement | null) {
  if (!banner) return;
  const { style } = document.documentElement;
  const reserve = () => style.setProperty("--urgent-alert-row", `${banner.offsetHeight}px`);
  reserve();
  const stop = observeResize(banner, reserve);
  return () => {
    stop();
    style.removeProperty("--urgent-alert-row");
  };
}

/**
 * Keeps the most pressing open incident in view across the app. Putting its banner away leaves a
 * chip, because the problem stays open; the banner comes back once the user is newly needed.
 */
export function IncidentHost() {
  const channels = useAtomValue(channelsAtom);
  const workers = useAtomValue(incidentWorkersAtom);
  const now = minuteTickMs(useNowMinute());
  const hidden = useHiddenIncidents((state) => state.marks);
  const seenOver = useHiddenIncidents((state) => state.seenOver);
  const [broughtBack, setBroughtBack] = useState<string | null>(null);
  // The banner stays while the pointer moves on it, so a click never lands on another incident.
  // One that only rests there must not keep a new failure out of view.
  const [held, setHeld] = useState<string | null>(null);
  const release = useRef<number | undefined>(undefined);
  const hold = (id: string | null) => {
    window.clearTimeout(release.current);
    setHeld(id);
    if (id !== null) release.current = window.setTimeout(() => setHeld(null), HELD_MS);
  };
  const standing = standingIncidents(channels, workers, now);
  const inView = standing.filter(
    (incident) =>
      !isOldNews(incident, seenOver, now) &&
      (incident.view.id === broughtBack || !isPutAway(incident, hidden)),
  );
  // The one a keyboard user is in stays too, for as long as the focus shows on one of its controls.
  const [focused, setFocused] = useState<string | null>(null);
  const stays = held ?? focused;
  const shown = inView.find(({ view }) => view.id === stays) ?? inView[0] ?? null;
  // Its controls went away with it, and the focus with them.
  if (focused !== null && focused !== shown?.view.id) setFocused(null);
  const over = shown?.endedAt != null ? shown.view.id : null;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- listens for the first sign that a person is at this device while a banner says that an incident is over; a window left open overnight must not use up that news
  useEffect(() => {
    if (over === null) return;
    const seen = () =>
      useHiddenIncidents.setState(({ seenOver }) =>
        seenOver[over] === undefined ? { seenOver: { ...seenOver, [over]: Date.now() } } : {},
      );
    const signs = ["pointermove", "pointerdown", "keydown"] as const;
    for (const sign of signs) window.addEventListener(sign, seen, { once: true });
    return () => {
      for (const sign of signs) window.removeEventListener(sign, seen);
    };
  }, [over]);
  const open = standing.filter(({ view }) => view.state === "ongoing");
  const leftOut = incidentsLeftOut(channels);
  const others = open.filter((incident) => incident !== shown).length + leftOut;
  const away = shown === null ? open[0] : undefined;
  return (
    <>
      <IncidentAnnouncer incident={shown?.view ?? null} others={others} />
      {away ? (
        <div className="pointer-events-none fixed top-(--workspace-controls-top) right-[calc(var(--workspace-tools-controls-right)+2.25rem)] z-50 flex h-(--workspace-topbar-height) items-center">
          <IncidentChip
            incident={away.view}
            count={open.length + leftOut}
            onShow={() => setBroughtBack(away.view.id)}
          />
        </div>
      ) : null}
      {shown ? (
        <div
          ref={reserveRow}
          onPointerMove={() => hold(shown.view.id)}
          onPointerLeave={() => hold(null)}
          onFocus={({ target }) =>
            setFocused(target.matches(":focus-visible") ? shown.view.id : null)
          }
          onBlur={() => setFocused(null)}
          className="pointer-events-none fixed inset-x-0 top-(--workspace-topbar-height) z-50 flex justify-center px-2 py-2 sm:px-4"
        >
          <IncidentBanner
            // New controls for each incident, so a key pressed for one never acts on the next.
            key={shown.view.id}
            incident={shown.view}
            others={others}
            onOpen={() => openChannels(shown.channelKey, null, null, shown.postId)}
            onShowAll={() => openChannels(shown.channelKey)}
            onHide={() => {
              setBroughtBack(null);
              hold(null);
              putAway(shown, standing, now);
            }}
          />
        </div>
      ) : null}
    </>
  );
}
