const EDGE_ZONE_PX = 72;
const SLOWEST_PX_PER_SECOND = 90;
const FASTEST_PX_PER_SECOND = 1100;
// A frame that took longer, such as after a stall, must not throw the list.
const LONGEST_FRAME_MS = 50;

/**
 * How fast the list scrolls for a drag at `y`: up is negative, and it grows towards the edge. Only
 * a drag that moved towards an edge scrolls, so picking up a row that is already there does not.
 */
export function sidebarEdgeScrollSpeed(
  view: { readonly top: number; readonly bottom: number },
  startY: number,
  y: number,
): number {
  const zone = Math.min(EDGE_ZONE_PX, (view.bottom - view.top) / 4);
  const speed = (depth: number) => {
    if (depth <= 0) return 0;
    const near = Math.min(1, depth / zone);
    return SLOWEST_PX_PER_SECOND + (FASTEST_PX_PER_SECOND - SLOWEST_PX_PER_SECOND) * near * near;
  };
  if (y < startY) return 0 - speed(view.top + zone - y);
  return y > startY ? speed(y - (view.bottom - zone)) : 0;
}

/** Scrolls the list while a thread, arc or folder is held near its top or bottom edge. */
export function createSidebarEdgeScroll() {
  let drag: {
    readonly viewport: Element;
    readonly startY: number;
    readonly onScroll: (y: number) => void;
  } | null = null;
  let y: number | null = null;
  let frame = 0;
  let previous: number | null = null;

  const step = (now: number) => {
    frame = 0;
    if (drag === null || y === null) return;
    const speed = sidebarEdgeScrollSpeed(drag.viewport.getBoundingClientRect(), drag.startY, y);
    const { scrollTop: before, clientHeight, scrollHeight } = drag.viewport;
    // At the end it waits for the pointer to move, or for the list to grow.
    const ended = speed < 0 ? before <= 0 : before + clientHeight >= scrollHeight - 1;
    if (speed === 0 || ended) return;
    const elapsed = previous === null ? 0 : Math.min(now - previous, LONGEST_FRAME_MS);
    drag.viewport.scrollTop = before + (speed * elapsed) / 1000;
    previous = now;
    if (drag.viewport.scrollTop !== before) drag.onScroll(y);
    frame = requestAnimationFrame(step);
  };

  return {
    start(viewport: Element, startY: number, onScroll: (y: number) => void) {
      drag = { viewport, startY, onScroll };
      y = null;
    },
    /** Null while the drag is beside the list, where it scrolls nothing. */
    move(next: number | null) {
      y = next;
      if (drag === null || y === null || frame !== 0) return;
      previous = null;
      frame = requestAnimationFrame(step);
    },
    stop() {
      cancelAnimationFrame(frame);
      frame = 0;
      drag = null;
    },
  };
}
