import * as Schema from "effect/Schema";

export const MinimizedTileStackCorner = Schema.Literals([
  "top-left",
  "top-right",
  "bottom-left",
  "bottom-right",
]);
export type MinimizedTileStackCorner = typeof MinimizedTileStackCorner.Type;

export const DEFAULT_MINIMIZED_TILE_STACK_CORNER: MinimizedTileStackCorner = "bottom-right";

// Below this distance a press is a click that opens the menu, not a drag.
const DRAG_THRESHOLD_PX = 4;

interface Point {
  readonly x: number;
  readonly y: number;
}

interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export function cornerSides(corner: MinimizedTileStackCorner) {
  const [vertical, horizontal] = corner.split("-") as ["top" | "bottom", "left" | "right"];
  return { vertical, horizontal };
}

export function nearestCorner(point: Point, container: Box): MinimizedTileStackCorner {
  const top = point.y < container.top + container.height / 2;
  const left = point.x < container.left + container.width / 2;
  return `${top ? "top" : "bottom"}-${left ? "left" : "right"}`;
}

/** Limits a drag offset so the dragged box stays inside the container. */
export function clampDragOffset(offset: Point, start: Box, container: Box): Point {
  const clamp = (value: number, min: number, max: number) =>
    Math.min(Math.max(value, Math.min(min, max)), Math.max(min, max));
  return {
    x: clamp(
      offset.x,
      container.left - start.left,
      container.left + container.width - (start.left + start.width),
    ),
    y: clamp(
      offset.y,
      container.top - start.top,
      container.top + container.height - (start.top + start.height),
    ),
  };
}

export function hasDragStarted(offset: Point) {
  return Math.hypot(offset.x, offset.y) >= DRAG_THRESHOLD_PX;
}

/** Moves to the neighbouring corner an arrow key points at, or stays put at an edge. */
export function cornerAfterArrowKey(
  corner: MinimizedTileStackCorner,
  key: string,
): MinimizedTileStackCorner {
  const { vertical, horizontal } = cornerSides(corner);
  switch (key) {
    case "ArrowUp":
      return `top-${horizontal}`;
    case "ArrowDown":
      return `bottom-${horizontal}`;
    case "ArrowLeft":
      return `${vertical}-left`;
    case "ArrowRight":
      return `${vertical}-right`;
    default:
      return corner;
  }
}
