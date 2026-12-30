import { useAtomValue } from "@effect/atom-react";
import { minuteTickMs } from "@weave/client-runtime/clock";
import { useEffect, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { create } from "zustand";
import { persist } from "zustand/middleware";

import { dispatchCommandPalette } from "../../commandPaletteStore";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { observeResize } from "../../lib/observeResize";
import { channelsAtom, incidentWorkersAtom } from "../../state/channels";
import { useToolSidebarStore } from "../../toolSidebarStore";
import { bindSideAreaCover } from "../sideAreaCover";
import { getAppModalReturnThreadTarget, useCloseAppModal } from "../sidebar/mainAppLocation";
import {
  focusInWindow,
  goBackFromAlert,
  keepFocusInWindow,
  leaveAlert,
  shownAlert,
  windowStays,
} from "./alertFocus";
import { openChannels } from "./channelNavigation";
import { IncidentAnnouncer, IncidentBanner, IncidentLabel } from "./IncidentBanner";
import { useIncidentLabelHost } from "./incidentLabelHost";
import {
  incidentsLeftOut,
  isOldNews,
  isPutAway,
  standingIncidents,
  type StandingIncident,
} from "./incidentView";
import { useSeenElsewhere } from "./useSeenElsewhere";

/** What this device remembers of incidents: banners put away, and since when it says one is over. */
export const useHiddenIncidents = create<{
  /** By incident, how loud it was when its banner was put away. */
  readonly marks: Readonly<Record<string, string>>;
  /** By incident that is over, when someone was here to see its banner. */
  readonly seenOver: Readonly<Record<string, number>>;
}>()(persist(() => ({ marks: {}, seenOver: {} }), { name: "weave:hidden-incidents" }));

const COVERING_APP_MODAL = '[data-slot="dialog-backdrop"][data-open] ~ * [data-app-modal]';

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

/** Tells pop-ups how tall the banner is, so they come up below it, and learns of the side panel. */
function reserveRow(banner: HTMLDivElement | null) {
  if (!banner) return;
  const { style } = document.documentElement;
  const reserve = () => style.setProperty("--urgent-alert-row", `${banner.offsetHeight}px`);
  reserve();
  const stop = observeResize(banner, reserve);
  const unbindCover = bindSideAreaCover(banner);
  return () => {
    stop();
    unbindCover();
    style.removeProperty("--urgent-alert-row");
  };
}

/**
 * Keeps the most pressing open incident in view across the app. Its banner floats over the page
 * until the user has seen it, then shrinks to a label, because the problem stays open. The banner
 * comes back once the user is newly needed.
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
  const shrink = () => {
    if (shown === null) return;
    setBroughtBack(null);
    hold(null);
    putAway(shown, standing, now);
  };
  const shrinkByKeyboard = () => {
    const back = goBackFromAlert();
    flushSync(shrink);
    if (!back) shownAlert()?.focus();
  };
  useSeenElsewhere(shown && `${shown.view.id} ${shown.view.state} ${shown.loudMark}`, shrink);
  const labelHost = useIncidentLabelHost();
  const closeAppModal = useCloseAppModal();
  const openFeed = (postId: number | null) => {
    if (shown === null) return;
    shrink();
    openChannels(shown.channelKey, null, null, postId);
    // The feed opens in the page, behind them.
    if (windowStays()) return;
    dispatchCommandPalette({ _tag: "SetOpen", open: false });
    if (!document.querySelector(COVERING_APP_MODAL)) return;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    // Arriving at another thread closes the panel unless it was opened for that thread.
    const back = getAppModalReturnThreadTarget();
    if (back?.kind === "server")
      useToolSidebarStore
        .getState()
        .dispatch({ type: "show", view: "inbox", thread: back.threadRef, arriving: true });
    void closeAppModal();
  };
  const label = away ? (
    <IncidentLabel
      incident={away.view}
      count={open.length + leftOut}
      urgent={open.every(({ view }) => view.color === "red")}
      onShow={() => {
        flushSync(() => setBroughtBack(away.view.id));
        if (!focusInWindow()) shownAlert()?.focus();
      }}
    />
  ) : null;
  return (
    <>
      <IncidentAnnouncer incident={shown?.view ?? null} others={others} />
      {labelHost ? createPortal(label, labelHost) : null}
      <div
        // Not hidden from a screen reader while a window is open, like the banner below.
        aria-live="off"
        className={cn(
          "pointer-events-none fixed inset-x-0 top-(--workspace-controls-top) z-[125] flex h-(--workspace-topbar-height) items-center justify-center sm:left-auto sm:right-(--workspace-tools-controls-right)",
          labelHost && "incident-label-above-window",
        )}
      >
        {label}
      </div>
      {shown ? (
        <div
          ref={reserveRow}
          aria-live="off"
          onMouseDown={keepFocusInWindow}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return leaveAlert(event);
            event.preventDefault();
            event.stopPropagation();
            shrinkByKeyboard();
          }}
          onPointerMove={() => hold(shown.view.id)}
          onPointerLeave={() => hold(null)}
          onFocus={({ target }) =>
            setFocused(target.matches(":focus-visible") ? shown.view.id : null)
          }
          onBlur={() => setFocused(null)}
          // Beside a docked side panel, unless that leaves less than 30rem.
          className="pointer-events-none fixed left-0 right-[min(var(--side-area-cover-right,0px),max(0px,(100vw-var(--side-area-cover-right,0px)-30rem)*1000))] top-(--workspace-topbar-height) z-[125] flex justify-center px-2 py-2 transition-[opacity,translate] duration-200 motion-reduce:transition-none sm:px-4 starting:-translate-y-2 starting:opacity-0"
        >
          <IncidentBanner
            // New controls for each incident, so a key pressed for one never acts on the next.
            key={shown.view.id}
            incident={shown.view}
            others={others}
            onOpen={() => openFeed(shown.postId)}
            onShowAll={() => openFeed(null)}
            onHide={(byKeyboard) => (byKeyboard ? shrinkByKeyboard() : shrink())}
          />
        </div>
      ) : null}
    </>
  );
}
