import { useLayoutEffect, useRef } from "react";

import { acquireBrowserSurface, BROWSER_SURFACE_Z_INDEX } from "./browserSurfaceStore";
import { observeResize } from "../lib/observeResize";

export function BrowserSurfaceSlot(props: {
  readonly tabId: string;
  readonly visible: boolean;
  readonly cornerRadius?: number;
  readonly zIndex?: number;
  readonly layoutVersion?: string | number;
  readonly className?: string;
  readonly fitSourceContent?: boolean;
}) {
  const {
    tabId,
    visible,
    cornerRadius = 0,
    zIndex = BROWSER_SURFACE_Z_INDEX,
    layoutVersion,
    className,
    fitSourceContent = false,
  } = props;
  const presentationRef = useRef({ visible, cornerRadius, zIndex });
  const updateRef = useRef<(() => void) | null>(null);

  // The lease lives as long as this element for one tab, so the ref callback owns it.
  const attachSurface = (element: HTMLDivElement) => {
    const surface = { lease: acquireBrowserSurface(tabId, fitSourceContent) };
    const dropdown = element.closest("[data-dropdown-terminal]");
    const awaited = new WeakSet<Animation>();
    /** The page is drawn over the window and can't slide or grow along, so it waits for the end. */
    const isMoving = () => {
      const animations = dropdown?.getAnimations() ?? [];
      const running = animations.filter(({ playState }) => playState === "running");
      for (const animation of running) {
        if (awaited.has(animation)) continue;
        awaited.add(animation);
        const settle = () => {
          if (updateRef.current === update) update();
        };
        animation.finished.then(settle, settle);
      }
      return running.length > 0;
    };
    const update = () => {
      const rect = element.getBoundingClientRect();
      const moving = isMoving();
      const presentation = presentationRef.current;
      const presented = surface.lease.present(
        {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.max(1, Math.round(rect.width)),
          height: Math.max(1, Math.round(rect.height)),
        },
        presentation.visible && !moving && rect.width > 0 && rect.height > 0,
        presentation.cornerRadius,
        presentation.zIndex,
      );
      if (presentation.visible && !presented) {
        surface.lease.release();
        surface.lease = acquireBrowserSurface(tabId, fitSourceContent);
        surface.lease.present(
          {
            x: Math.round(rect.x),
            y: Math.round(rect.y),
            width: Math.max(1, Math.round(rect.width)),
            height: Math.max(1, Math.round(rect.height)),
          },
          !moving && rect.width > 0 && rect.height > 0,
          presentation.cornerRadius,
          presentation.zIndex,
        );
      }
    };
    updateRef.current = update;
    update();
    const observed: Element[] = [element];
    // Sidebar width changes move the slot without changing its size or column offset.
    observed.push(...document.querySelectorAll('[data-slot="sidebar-gap"]'));
    const stopObserving = observeResize(observed, update);
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      stopObserving();
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
      if (updateRef.current === update) updateRef.current = null;
      surface.lease.release();
    };
  };

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- pushes visibility, radius and stacking to the desktop browser surface after layout
  useLayoutEffect(() => {
    presentationRef.current = { visible, cornerRadius, zIndex };
    updateRef.current?.();
  }, [
    cornerRadius,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A layoutVersion bump means the slot moved without resizing, so it re-presents at the new position.
    layoutVersion,
    visible,
    zIndex,
  ]);

  return <div ref={attachSurface} className={className} data-browser-surface-slot={tabId} />;
}
