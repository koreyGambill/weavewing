import { useEffect } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";

const LOOKED_AT_MS = 2000;
/** These move the focus, close a layer or switch windows, so they do not show that someone read on. */
const PASSING_KEYS = new Set(["Tab", "Escape", "Shift", "Control", "Alt", "AltGraph", "Meta"]);

/** Settings and dialogs open over the banner, so nobody can read it until they close. */
function isCovered() {
  const banner = document.querySelector("[data-incident-size]");
  if (!banner) return true;
  const { left, top, width, height } = banner.getBoundingClientRect();
  return !banner.contains(document.elementFromPoint(left + width / 2, top + height / 2));
}

/**
 * Calls `onSeen` once the user clicks or types outside the banner after it has been on screen for a
 * while in a focused window. Time alone never counts, because nobody might be looking. The time
 * starts again with each `news`, which is null while no banner shows.
 */
export function useSeenElsewhere(news: string | null, onSeen: () => void) {
  const seen = useStableCallback(onSeen);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- listens to the whole window for the first use of the app outside the banner
  useEffect(() => {
    if (news === null) return;
    let lookedAt = false;
    let timer: number | undefined;
    const pause = () => {
      window.clearTimeout(timer);
      lookedAt = false;
    };
    const start = () => {
      pause();
      timer = window.setTimeout(() => (lookedAt = true), LOOKED_AT_MS);
    };
    const used = (event: Event) => {
      if (!event.isTrusted) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("[data-incident-size]")) return;
      if (event instanceof KeyboardEvent && PASSING_KEYS.has(event.key)) return;
      if (isCovered()) start();
      else if (lookedAt) seen();
    };
    if (document.hasFocus()) start();
    window.addEventListener("focus", start);
    window.addEventListener("blur", pause);
    // Not the press: the label could then come up under the pointer and take the click.
    window.addEventListener("click", used, true);
    window.addEventListener("keydown", used, true);
    return () => {
      pause();
      window.removeEventListener("focus", start);
      window.removeEventListener("blur", pause);
      window.removeEventListener("click", used, true);
      window.removeEventListener("keydown", used, true);
    };
  }, [news, seen]);
}
