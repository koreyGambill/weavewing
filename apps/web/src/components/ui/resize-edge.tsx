import type { CSSProperties } from "react";

import { usePanelAnimationSettings } from "~/panelAnimations";

/** Keeps the grip clear of the line's faded ends. */
const GRIP_END_INSET_PX = 28;

/** Moves the grip with the pointer by writing to the DOM, so following it never renders React. */
function followPointer(grip: HTMLElement | null) {
  const handle = grip?.parentElement;
  if (!grip || !handle) return;
  const place = (event: PointerEvent) => {
    const bounds = handle.getBoundingClientRect();
    const vertical = grip.dataset.orientation === "vertical";
    const length = vertical ? bounds.height : bounds.width;
    const position = vertical ? event.clientY - bounds.top : event.clientX - bounds.left;
    const inset = Math.min(GRIP_END_INSET_PX, length / 2);
    const offset = Math.max(inset, Math.min(length - inset, position)) - length / 2;
    grip.style.setProperty("--resize-grip-offset", `${offset}px`);
  };
  const release = () => {
    window.removeEventListener("pointermove", place, true);
    window.removeEventListener("pointerup", release, true);
    window.removeEventListener("pointercancel", release, true);
  };
  const press = (event: PointerEvent) => {
    place(event);
    // The tile canvas captures the pointer during a drag, so the handle stops hearing it.
    window.addEventListener("pointermove", place, true);
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", release, true);
  };
  const center = () => {
    if (handle.matches(":focus-visible")) grip.style.removeProperty("--resize-grip-offset");
  };
  handle.addEventListener("pointerenter", place);
  handle.addEventListener("pointermove", place);
  handle.addEventListener("pointerdown", press);
  handle.addEventListener("focus", center);
  handle.addEventListener("keydown", center);
  return () => {
    release();
    handle.removeEventListener("pointerenter", place);
    handle.removeEventListener("pointermove", place);
    handle.removeEventListener("pointerdown", press);
    handle.removeEventListener("focus", center);
    handle.removeEventListener("keydown", center);
  };
}

/**
 * The highlight of a draggable edge; render it directly inside the handle, whose hover, press and
 * focus it follows. Pass `state` when something else decides which edges light up, and `lineStyle`
 * to light part of one. A handle not centered on its edge sets `--resize-edge-center`.
 */
export function ResizeEdge({
  orientation,
  state = "auto",
  lineStyle,
}: {
  readonly orientation: "vertical" | "horizontal";
  readonly state?: "auto" | "idle" | "hover" | "active";
  readonly lineStyle?: CSSProperties | undefined;
}) {
  const { active } = usePanelAnimationSettings();
  const shared = {
    "aria-hidden": true,
    "data-orientation": orientation,
    "data-state": state,
    "data-animated": active || undefined,
  } as const;
  return (
    <>
      <span {...shared} className="resize-edge resize-edge-line" style={lineStyle} />
      <span {...shared} ref={followPointer} className="resize-edge resize-edge-grip" />
    </>
  );
}
