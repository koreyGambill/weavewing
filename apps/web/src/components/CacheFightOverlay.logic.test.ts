import { describe, expect, it } from "vite-plus/test";

import { cacheFightPlacement } from "./CacheFightOverlay.logic";

const column = { left: 100, top: 50, right: 1300, bottom: 850 };
const fightWidth = 352;

describe("cacheFightPlacement", () => {
  it("uses the only margin wide enough for the fight and its gutters", () => {
    expect(
      cacheFightPlacement(column, { left: 200, top: 60, right: 900, bottom: 840 }, fightWidth),
    ).toEqual({ side: "right", left: 900, top: 50, width: 400, height: 800 });
  });

  it("uses the wider margin when both fit", () => {
    expect(
      cacheFightPlacement(column, { left: 600, top: 60, right: 900, bottom: 840 }, 300),
    ).toEqual({ side: "left", left: 100, top: 50, width: 500, height: 800 });
  });

  it("uses the right margin when both are equally wide", () => {
    expect(
      cacheFightPlacement(column, { left: 500, top: 60, right: 900, bottom: 840 }, 300),
    ).toEqual({ side: "right", left: 900, top: 50, width: 400, height: 800 });
  });

  it("falls back to the window's center when the fight would not clear both gutters", () => {
    const content = { left: 400, top: 60, right: 1000, bottom: 840 };
    expect(cacheFightPlacement(column, content, 268)).toMatchObject({ side: "right", width: 300 });
    expect(cacheFightPlacement(column, content, 269)).toBeNull();
  });

  it("keeps the fight off a docked tool card and moves to the other margin when it no longer fits", () => {
    const content = { left: 400, top: 60, right: 800, bottom: 840 };
    const card = (left: number, top = 0, bottom = 900) => ({ left, top, right: 1300, bottom });
    expect(cacheFightPlacement(column, content, 260, [card(1250)])).toEqual({
      side: "right",
      left: 800,
      top: 50,
      width: 450,
      height: 800,
    });
    expect(cacheFightPlacement(column, content, 260, [card(1000)])).toEqual({
      side: "left",
      left: 100,
      top: 50,
      width: 300,
      height: 800,
    });
    expect(cacheFightPlacement(column, content, 300, [card(1000)])).toBeNull();
    expect(cacheFightPlacement(column, content, 260, [card(1000, 850, 950)])).toMatchObject({
      side: "right",
      width: 500,
    });
  });
});
