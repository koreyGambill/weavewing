import { type CSSProperties, useLayoutEffect, useState } from "react";

import { usePanelAnimationSettings } from "~/panelAnimations";

/** Keeps the grip clear of the line's faded ends. */
const GRIP_END_INSET_PX = 28;

let lastPointer: { readonly clientX: number; readonly clientY: number } | null = null;

/** Writes to the DOM, so following the pointer never renders React. */
function placeGrip(light: HTMLElement) {
  if (!lastPointer) return;
  const bounds = light.getBoundingClientRect();
  const vertical = light.dataset.orientation === "vertical";
  const length = vertical ? bounds.height : bounds.width;
  const position = vertical ? lastPointer.clientY - bounds.top : lastPointer.clientX - bounds.left;
  const inset = Math.min(GRIP_END_INSET_PX, length / 2);
  const offset = Math.max(inset, Math.min(length - inset, position)) - length / 2;
  light.style.setProperty("--resize-grip-offset", `${offset}px`);
}

const isLit = (state: string | undefined) => state === "hover" || state === "active";

function followPointer(light: HTMLElement | null) {
  const handle = light?.parentElement;
  if (!light || !handle) return;
  // On the window, because the tile canvas captures the pointer and one drag can light several edges.
  const follow = (event: PointerEvent) => {
    lastPointer = event;
    if (
      isLit(light.dataset.state) ||
      (event.target instanceof Node && handle.contains(event.target))
    )
      placeGrip(light);
  };
  const center = () => {
    if (handle.matches(":focus-visible")) light.style.removeProperty("--resize-grip-offset");
  };
  window.addEventListener("pointermove", follow, true);
  window.addEventListener("pointerdown", follow, true);
  handle.addEventListener("focus", center);
  handle.addEventListener("keydown", center);
  return () => {
    window.removeEventListener("pointermove", follow, true);
    window.removeEventListener("pointerdown", follow, true);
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
  const [light, setLight] = useState<HTMLElement | null>(null);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- follows the pointer, which lives outside React, while the edge is mounted
  useLayoutEffect(() => followPointer(light), [light]);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- an edge that Shift lights without a pointer move has not seen where the pointer is
  useLayoutEffect(() => {
    if (light && isLit(state)) placeGrip(light);
  }, [light, state]);
  const shared = {
    "aria-hidden": true,
    "data-orientation": orientation,
    "data-state": state,
    "data-animated": active || undefined,
  } as const;
  return (
    <>
      <span {...shared} className="resize-edge resize-edge-line" style={lineStyle} />
      <span {...shared} ref={setLight} className="resize-edge resize-edge-light">
        <span className="resize-edge-grip" />
      </span>
    </>
  );
}
