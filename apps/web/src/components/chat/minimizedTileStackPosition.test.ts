import { describe, expect, it } from "vite-plus/test";
import {
  clampDragOffset,
  cornerAfterArrowKey,
  hasDragStarted,
  nearestCorner,
} from "./minimizedTileStackPosition";

const container = { left: 100, top: 50, width: 800, height: 600 };

describe("nearestCorner", () => {
  it.each([
    [{ x: 110, y: 60 }, "top-left"],
    [{ x: 890, y: 60 }, "top-right"],
    [{ x: 110, y: 640 }, "bottom-left"],
    [{ x: 890, y: 640 }, "bottom-right"],
    [{ x: 499, y: 349 }, "top-left"],
    [{ x: 500, y: 350 }, "bottom-right"],
  ] as const)("snaps %o to %s", (point, corner) => {
    expect(nearestCorner(point, container)).toBe(corner);
  });
});

describe("clampDragOffset", () => {
  const start = { left: 840, top: 600, width: 48, height: 32 };

  it("keeps an offset that stays inside the container", () => {
    expect(clampDragOffset({ x: -300, y: -200 }, start, container)).toEqual({ x: -300, y: -200 });
  });

  it("stops the box at every edge of the container", () => {
    expect(clampDragOffset({ x: -5000, y: -5000 }, start, container)).toEqual({
      x: -740,
      y: -550,
    });
    expect(clampDragOffset({ x: 5000, y: 5000 }, start, container)).toEqual({ x: 12, y: 18 });
  });

  it("pins a box larger than the container instead of jumping between edges", () => {
    const wide = { left: 100, top: 50, width: 900, height: 32 };
    expect(clampDragOffset({ x: 30, y: 0 }, wide, container).x).toBe(0);
    expect(clampDragOffset({ x: -300, y: 0 }, wide, container).x).toBe(-100);
  });
});

it("treats small pointer jitter as a click", () => {
  expect(hasDragStarted({ x: 2, y: 2 })).toBe(false);
  expect(hasDragStarted({ x: 0, y: 4 })).toBe(true);
});

describe("cornerAfterArrowKey", () => {
  it.each([
    ["bottom-right", "ArrowUp", "top-right"],
    ["bottom-right", "ArrowLeft", "bottom-left"],
    ["top-left", "ArrowDown", "bottom-left"],
    ["top-left", "ArrowRight", "top-right"],
    ["top-left", "ArrowUp", "top-left"],
    ["bottom-right", "Enter", "bottom-right"],
  ] as const)("moves %s with %s to %s", (corner, key, next) => {
    expect(cornerAfterArrowKey(corner, key)).toBe(next);
  });
});
