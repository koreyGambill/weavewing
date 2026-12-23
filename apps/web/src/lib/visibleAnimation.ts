interface ObservedAnimation {
  setRunning: (running: boolean) => void;
  intersecting: boolean;
}

const animations = new Map<Element, ObservedAnimation>();
let observer: IntersectionObserver | null = null;
let reducedMotion: MediaQueryList | null = null;

function updateAnimation(animation: ObservedAnimation) {
  const running =
    animation.intersecting && document.visibilityState === "visible" && !reducedMotion?.matches;
  animation.setRunning(running);
}

function updateAnimations() {
  for (const animation of animations.values()) updateAnimation(animation);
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
export function whileVisible(element: Element, setRunning: (running: boolean) => void) {
  setRunning(false);
  if (typeof IntersectionObserver === "undefined") return;

  if (observer === null) {
    reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    reducedMotion.addEventListener("change", updateAnimations);
    document.addEventListener("visibilitychange", updateAnimations);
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

  const animation = { setRunning, intersecting: false };
  animations.set(element, animation);
  observer.observe(element);

  return () => {
    if (animations.get(element) !== animation) return;
    animations.delete(element);
    observer?.unobserve(element);
    setRunning(false);
    if (animations.size === 0) {
      observer?.disconnect();
      observer = null;
      reducedMotion?.removeEventListener("change", updateAnimations);
      reducedMotion = null;
      document.removeEventListener("visibilitychange", updateAnimations);
    }
  };
}
