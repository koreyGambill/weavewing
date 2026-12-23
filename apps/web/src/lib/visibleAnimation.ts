interface ObservedAnimation {
  setRunning: (running: boolean) => void;
  intersecting: boolean;
  /** Holds still while another app is in front. */
  restsWhenAway: boolean;
}

const EMBEDDED_FOCUS_CHECK_MS = 1_000;
const animations = new Map<Element, ObservedAnimation>();
let observer: IntersectionObserver | null = null;
let reducedMotion: MediaQueryList | null = null;
let watchesFocus = false;
let inFront = true;
let focusCheck: ReturnType<typeof setTimeout> | undefined;

function updateAnimation(animation: ObservedAnimation) {
  const running =
    animation.intersecting &&
    document.visibilityState === "visible" &&
    !reducedMotion?.matches &&
    (inFront || !animation.restsWhenAway);
  animation.setRunning(running);
}

function updateAnimations() {
  for (const animation of animations.values()) updateAnimation(animation);
}

const anyRestsWhenAway = () =>
  [...animations.values()].some((animation) => animation.restsWhenAway);

function updateInFront() {
  clearTimeout(focusCheck);
  const next = document.hasFocus();
  if (next !== inFront) {
    inFront = next;
    updateAnimations();
  }
  // While an embedded page holds the focus, the window hears neither leaving the app nor returning.
  if (
    anyRestsWhenAway() &&
    document.visibilityState === "visible" &&
    document.activeElement?.matches("iframe, webview")
  ) {
    focusCheck = setTimeout(updateInFront, EMBEDDED_FOCUS_CHECK_MS);
  }
}

/** Moving into an embedded page also blurs the window, so ask once the focus has settled. */
function checkFocusSoon() {
  clearTimeout(focusCheck);
  focusCheck = setTimeout(updateInFront, 0);
}

function updateVisibility() {
  updateAnimations();
  if (watchesFocus) checkFocusSoon();
}

/** Runs a CSS animation that reads the custom properties set here only while it can be seen. */
export function observeVisibleAnimation(element: HTMLElement | SVGElement | null) {
  if (element === null) return;
  return whileVisible(element, (running) => {
    element.style.setProperty("--visible-animation-state", running ? "running" : "paused");
    element.style.setProperty("--visible-animation-will-change", running ? "transform" : "auto");
  });
}

/** Reports whether an animation on `element` should run: on screen, and motion allowed. */
export function whileVisible(
  element: Element,
  setRunning: (running: boolean) => void,
  { restsWhenAway = false } = {},
) {
  setRunning(false);
  if (typeof IntersectionObserver === "undefined") return;

  if (restsWhenAway) {
    if (!watchesFocus) {
      watchesFocus = true;
      window.addEventListener("blur", checkFocusSoon);
      window.addEventListener("focus", checkFocusSoon);
    }
    checkFocusSoon();
  }

  if (observer === null) {
    reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    reducedMotion.addEventListener("change", updateAnimations);
    document.addEventListener("visibilitychange", updateVisibility);
    observer = new IntersectionObserver((entries, source) => {
      if (source !== observer) return;
      for (const entry of entries) {
        const animation = animations.get(entry.target);
        if (!animation) continue;
        animation.intersecting = entry.isIntersecting;
        updateAnimation(animation);
      }
    });
  }

  const animation = { setRunning, intersecting: false, restsWhenAway };
  animations.set(element, animation);
  observer.observe(element);

  return () => {
    if (animations.get(element) !== animation) return;
    animations.delete(element);
    observer?.unobserve(element);
    setRunning(false);
    if (watchesFocus && !anyRestsWhenAway()) {
      watchesFocus = false;
      clearTimeout(focusCheck);
      window.removeEventListener("blur", checkFocusSoon);
      window.removeEventListener("focus", checkFocusSoon);
    }
    if (animations.size === 0) {
      observer?.disconnect();
      observer = null;
      reducedMotion?.removeEventListener("change", updateAnimations);
      reducedMotion = null;
      document.removeEventListener("visibilitychange", updateVisibility);
    }
  };
}
