import { describe, expect, it } from "vite-plus/test";

import { cacheFightPlacement } from "./CacheFightOverlay.logic";

const column = { left: 100, top: 50, right: 1300, bottom: 850 };
const viewport = { left: 0, top: 0, right: 1400, bottom: 900 };
const place = (
  content: { left: number; right: number },
  width: number,
  options: { obstacles?: { left: number; top: number; right: number; bottom: number }[] } = {},
) =>
  cacheFightPlacement({
    column,
    content: { ...content, top: 60, bottom: 840 },
    fight: { width, height: 400 },
    viewport,
    ...options,
  });

describe("cacheFightPlacement", () => {
  it("centers the fight in the only margin wide enough for it and its gutters", () => {
    expect(place({ left: 200, right: 900 }, 352)).toEqual({ side: "right", x: 1100, y: 450 });
  });

  it("uses the wider margin when both fit", () => {
    expect(place({ left: 600, right: 900 }, 300)).toEqual({ side: "left", x: 350, y: 450 });
  });

  it("uses the right margin when both are equally wide", () => {
    expect(place({ left: 500, right: 900 }, 300)).toEqual({ side: "right", x: 1100, y: 450 });
  });

  it("falls back to the window's center when the fight would not clear both gutters", () => {
    const content = { left: 400, right: 1000 };
    expect(place(content, 268)).toMatchObject({ side: "right", x: 1150 });
    expect(place(content, 269)).toBeNull();
  });

  it("keeps the fight off a docked tool card and moves to the other margin when it no longer fits", () => {
    const content = { left: 400, right: 800 };
    const card = (left: number, top = 0, bottom = 900) => ({ left, top, right: 1300, bottom });
    expect(place(content, 260, { obstacles: [card(1250)] })).toEqual({
      side: "right",
      x: 1025,
      y: 450,
    });
    expect(place(content, 260, { obstacles: [card(1000)] })).toEqual({
      side: "left",
      x: 250,
      y: 450,
    });
    expect(place(content, 300, { obstacles: [card(1000)] })).toBeNull();
    expect(place(content, 260, { obstacles: [card(1000, 850, 950)] })).toMatchObject({
      side: "right",
      x: 1050,
    });
  });

  it("falls back to the window's center when the fight would leave the viewport", () => {
    const bottomTile = { left: 100, top: 710, right: 1300, bottom: 890 };
    const tile = (height: number) =>
      cacheFightPlacement({
        column: bottomTile,
        content: { left: 500, top: 720, right: 900, bottom: 880 },
        fight: { width: 352, height },
        viewport,
      });
    expect(tile(200)).toEqual({ side: "right", x: 1100, y: 800 });
    expect(tile(201)).toBeNull();
    expect(
      cacheFightPlacement({
        column: { ...column, right: 1500 },
        content: { left: 500, top: 60, right: 1000, bottom: 840 },
        fight: { width: 352, height: 400 },
        viewport,
      }),
    ).toBeNull();
  });
});
