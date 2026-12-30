import { useEffect } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";

const LOOK_MS = 1000;
const LOOKS_TO_SEE = 2;
/** These move the focus, close a layer or switch windows, so they do not show that someone read on. */
const PASSING_KEYS = new Set([
  "Tab",
  "F6",
  "Escape",
  "Shift",
  "Control",
  "Alt",
  "AltGraph",
  "Meta",
]);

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
    let looks = 0;
    const timer = window.setInterval(() => {
      looks = document.hasFocus() && !isCovered() ? looks + 1 : 0;
    }, LOOK_MS);
    const used = (event: Event) => {
      if (!event.isTrusted) return;
      if (event.target instanceof Element && event.target.closest("[data-incident-size]")) return;
      if (event instanceof KeyboardEvent && PASSING_KEYS.has(event.key)) return;
      if (looks >= LOOKS_TO_SEE && !isCovered()) seen();
    };
    // Not the press: the label could then come up under the pointer and take the click.
    window.addEventListener("click", used, true);
    window.addEventListener("keydown", used, true);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("click", used, true);
      window.removeEventListener("keydown", used, true);
    };
  }, [news, seen]);
}
