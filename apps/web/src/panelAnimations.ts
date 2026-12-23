import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { type PanelAnimationDurationMs } from "@weave/contracts/settings";

import { useMediaQuery } from "./hooks/useMediaQuery";
import { useClientSettings } from "./hooks/useSettings";
import { observeResize } from "./lib/observeResize";

const PanelAnimationSuppressionContext = createContext(false);

export const PanelAnimationSuppressionProvider = PanelAnimationSuppressionContext.Provider;

/**
 * The suppression to hand a view that is about to be replaced: it keeps its last value while
 * `held`, so a navigation does not re-render the outgoing view just to discard it.
 */
export function useHeldPanelAnimationSuppression(held: boolean): boolean {
  const suppressed = useContext(PanelAnimationSuppressionContext);
  const [last, setLast] = useState(suppressed);
  if (!held && last !== suppressed) setLast(suppressed);
  return held ? last : suppressed;
}

/** Holds off panel motion until the rendered route has painted. */
export function usePanelNavigationSuppression(navigationKey: string, animated: boolean): boolean {
  const [paintedNavigationKey, setPaintedNavigationKey] = useState<string | null>(null);
  const suppressed = animated && paintedNavigationKey !== navigationKey;

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- Wait two browser frames so the new route paints before panel animations are re-enabled; cancel the frames on change or unmount.
  useEffect(() => {
    if (!suppressed) return;
    let releaseFrame = 0;
    const paintFrame = window.requestAnimationFrame(() => {
      releaseFrame = window.requestAnimationFrame(() => setPaintedNavigationKey(navigationKey));
    });
    return () => {
      window.cancelAnimationFrame(paintFrame);
      window.cancelAnimationFrame(releaseFrame);
    };
  }, [navigationKey, suppressed]);

  return suppressed;
}

export function usePanelAnimationSettings(): {
  active: boolean;
  durationMs: PanelAnimationDurationMs;
} {
  const durationMs = useClientSettings((settings) => settings.panelAnimationDurationMs);
  const prefersReducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const suppressed = useContext(PanelAnimationSuppressionContext);
  return { active: durationMs > 0 && !prefersReducedMotion && !suppressed, durationMs };
}

export function usePanelExpansionMotion(
  ref: RefObject<HTMLElement | null>,
  expanded: boolean,
  origin: "top right" | "top left",
) {
  const { active, durationMs } = usePanelAnimationSettings();
  const previous = useRef<{ expanded: boolean; width: number; height: number } | null>(null);
  const animation = useRef<Animation | null>(null);

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- sample layout size before a maximize or restore changes it
  useLayoutEffect(() => {
    const panel = ref.current;
    if (!panel) return;
    const last = previous.current;
    const measure = () => ({
      expanded,
      width: panel.offsetWidth,
      height: panel.offsetHeight,
    });
    const next = measure();
    previous.current = next;
    if (
      active &&
      last &&
      last.expanded !== expanded &&
      last.width &&
      last.height &&
      next.width &&
      next.height
    ) {
      animation.current = panel.animate(
        [
          {
            transformOrigin: origin,
            scale: `${last.width / next.width} ${last.height / next.height}`,
          },
          { transformOrigin: origin, scale: "1 1" },
        ],
        {
          duration: durationMs,
          easing: getComputedStyle(panel).getPropertyValue("--ease-drawer").trim() || "ease-out",
        },
      );
    }
    const stop = observeResize(panel, () => {
      previous.current = measure();
    });
    return () => {
      stop();
      animation.current?.cancel();
      animation.current = null;
    };
  }, [active, durationMs, expanded, origin, ref]);

  return { animation, active, durationMs };
}
