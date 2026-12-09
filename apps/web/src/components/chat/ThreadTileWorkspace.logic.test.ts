import { describe, expect, it } from "vite-plus/test";
import type { RightPanelSurface } from "../../rightPanelStore";
import {
  applyTileAction,
  newTabId,
  syncTileLayout,
  TILE_MIN_WIDTH_PX,
} from "../../threadTileLayout";
import {
  countHiddenTileTabs,
  fitTileTabs,
  splitTooNarrow,
  tileCloseConfirmation,
  tileDropZone,
} from "./ThreadTileWorkspace.logic";

const terminal = (id: string, terminalId: string): RightPanelSurface => ({
  id: `terminal:${id}`,
  kind: "terminal",
  resourceId: terminalId,
});
const surfaces = [
  terminal("a", "t1"),
  terminal("b", "t3"),
  { id: "diff", kind: "diff" },
] satisfies RightPanelSurface[];
const labels = new Map([
  ["t1", "npm run dev"],
  ["t3", "vite"],
]);

describe("tileCloseConfirmation", () => {
  it.each([
    ["an empty tile", [], [], null],
    ["one idle tab", ["diff"], ["t1"], null],
    ["one idle terminal", ["terminal:a"], [], null],
    ["chat beside an empty new tab", ["conversation", newTabId("x")], [], null],
    ["several tabs", ["diff", "conversation"], [], null],
    [
      "a running terminal",
      ["terminal:a"],
      ["t1"],
      {
        title: "Close this tile?",
        description: "npm run dev is still running and will be stopped.",
      },
    ],
    [
      "running terminals among several tabs",
      ["terminal:a", "terminal:b", "diff"],
      ["t1", "t2"],
      {
        title: "Close all 3 tabs in this tile?",
        description: "npm run dev is still running and will be stopped.",
      },
    ],
  ])("asks the right question for %s", (_name, tabIds, runningTerminalIds, expected) => {
    expect(
      tileCloseConfirmation({ tabIds, surfaces, runningTerminalIds, terminalLabelsById: labels }),
    ).toEqual(expected);
  });
});

describe("countHiddenTileTabs", () => {
  const tabs = [
    { start: 0, end: 40 },
    { start: 40, end: 90 },
    { start: 90, end: 150 },
  ];

  it.each([
    [0, 150, 0, 0],
    [0, 40, 0, 2],
    [20, 100, 1, 1],
    [90, 60, 2, 0],
    [40.25, 49.5, 1, 1],
  ])("at scroll position %s with a viewport of %s", (left, width, before, after) => {
    expect(countHiddenTileTabs(tabs, left, width)).toEqual({ before, after });
  });

  it("counts an oversized tab on each edge that clips it", () => {
    const wide = [{ start: 0, end: 180 }];
    expect(countHiddenTileTabs(wide, 0, 100)).toEqual({ before: 0, after: 1 });
    expect(countHiddenTileTabs(wide, 40, 100)).toEqual({ before: 1, after: 1 });
    expect(countHiddenTileTabs(wide, 80, 100)).toEqual({ before: 1, after: 0 });
  });
});

describe("fitTileTabs", () => {
  const widths = {
    tabs: [73, 87, 59, 92],
    tabChrome: 8,
    tabAreaGap: 2,
    controls: [20, 22, 22, 22, 22, 22, 20],
    activeIndex: 2,
    overflow: 16,
    grip: 14,
    activeIcon: 24,
    activeLabel: 36,
  };
  const total = (values: readonly number[]) => values.reduce((sum, width) => sum + width, 0);

  it("keeps every possible action at every pixel width before it starts folding tabs", () => {
    for (let room = 0; room <= 700; room += 1) {
      const fit = fitTileTabs({ ...widths, room });
      const allWidth = total(widths.tabs) + total(widths.controls) + widths.grip + widths.tabChrome;
      const expectedControls = Array.from(
        { length: widths.controls.length + 1 },
        (_, hidden) => hidden,
      ).find(
        (hidden) =>
          total(widths.tabs) +
            widths.grip +
            widths.tabChrome +
            total(widths.controls.slice(hidden)) +
            (hidden === 0 ? 0 : widths.overflow) +
            (hidden === widths.controls.length ? widths.tabAreaGap : 0) <=
          room,
      );
      if (expectedControls !== undefined) {
        expect(fit.hiddenControls, `width ${room}`).toBe(expectedControls);
        expect(fit.shown, `width ${room}`).toEqual([0, 1, 2, 3]);
      } else {
        expect(fit.hiddenControls, `width ${room}`).toBe(widths.controls.length);
      }
      expect(fit.overflow, `width ${room}`).toBe(room < allWidth);
      if (fit.shown.length === 0) {
        expect(fit.showGrip).toBe(false);
        expect(room).toBeLessThan(
          widths.overflow + widths.activeIcon + widths.tabChrome + widths.tabAreaGap,
        );
        continue;
      }
      expect(fit.shown).toContain(widths.activeIndex);
      const tabWidth =
        fit.mode === "icon"
          ? widths.activeIcon
          : fit.mode === "truncated"
            ? widths.activeLabel
            : total(fit.shown.map((index) => widths.tabs[index]!));
      expect(
        tabWidth +
          widths.tabChrome +
          (fit.hiddenControls === widths.controls.length ? widths.tabAreaGap : 0) +
          (fit.showGrip ? widths.grip : 0) +
          (fit.overflow ? widths.overflow : 0) +
          total(widths.controls.slice(fit.hiddenControls)),
        `width ${room}`,
      ).toBeLessThanOrEqual(room);
    }
  });

  it("keeps the new-tab control while entering and leaving scroll mode", () => {
    const dimensions = { ...widths, scrollViewport: 192 };
    const full = total(widths.tabs) + widths.tabChrome + widths.grip + widths.overflow + 20;
    const minimum =
      dimensions.scrollViewport +
      widths.tabChrome +
      widths.tabAreaGap +
      widths.grip +
      widths.overflow +
      20;
    const withoutNewTab = full - 20 + widths.tabAreaGap;
    const sizes = [
      full + 1,
      full,
      full - 1,
      withoutNewTab,
      withoutNewTab - 1,
      minimum,
      minimum - 1,
    ];
    const expected = [
      [6, false],
      [6, false],
      [7, false],
      [7, false],
      [6, true],
      [6, true],
      [7, false],
    ];
    const fit = (room: number) => {
      const result = fitTileTabs({ ...dimensions, room });
      return [result.hiddenControls, result.scroll === true];
    };
    expect(sizes.map(fit)).toEqual(expected);
    expect(sizes.toReversed().map(fit)).toEqual(expected.toReversed());
  });

  it("folds a short strip directly when hiding new tab lets every tab fit", () => {
    const dimensions = { ...widths, tabs: [90, 110], activeIndex: 0, scrollViewport: 192 };
    const layouts = [258, 257, 252, 251, 240, 239].map((room) =>
      fitTileTabs({ ...dimensions, room }),
    );
    expect(layouts.map((layout) => layout.scroll === true)).toEqual(Array(6).fill(false));
    expect(layouts.map((layout) => layout.shown.length)).toEqual([2, 2, 2, 2, 2, 1]);
  });

  it("uses the final space for the menu after folding the grip and active icon", () => {
    expect(fitTileTabs({ ...widths, room: 64 })).toMatchObject({
      shown: [2],
      mode: "icon",
      showGrip: true,
    });
    expect(fitTileTabs({ ...widths, room: 50 })).toMatchObject({
      shown: [2],
      mode: "icon",
      showGrip: false,
    });
    expect(fitTileTabs({ ...widths, room: 49 })).toMatchObject({
      shown: [],
      showGrip: false,
      overflow: true,
    });
  });
});

describe("splitTooNarrow", () => {
  // conversation-group | panels-group, half and half.
  const pair = applyTileAction(syncTileLayout(undefined, [], ["a", "b"], "a", true), {
    type: "resize",
    splitId: "initial-split",
    ratio: 0.5,
  });
  const splitRight = (targetGroupId: string) =>
    ({
      type: "new-group",
      targetGroupId,
      axis: "horizontal",
      side: "after",
      groupId: "added",
      splitId: "added-split",
    }) as const;

  it("needs two minimum tiles of width in the pane being split", () => {
    expect(splitTooNarrow(pair, splitRight("panels-group"), 4 * TILE_MIN_WIDTH_PX)).toBe(false);
    expect(splitTooNarrow(pair, splitRight("panels-group"), 4 * TILE_MIN_WIDTH_PX - 4)).toBe(true);
    expect(splitTooNarrow(pair, { ...splitRight("panels-group"), axis: "vertical" }, 300)).toBe(
      false,
    );
  });

  it("never borrows width from a neighbouring tile", () => {
    const lopsided = applyTileAction(pair, {
      type: "resize",
      splitId: "initial-split",
      ratio: 0.03,
    });
    expect(splitTooNarrow(lopsided, splitRight("conversation-group"), 1000)).toBe(true);
    expect(splitTooNarrow(lopsided, splitRight("panels-group"), 1000)).toBe(false);
  });

  it("counts the width a move gives back when it empties its source tile", () => {
    const edgeDrop = {
      type: "split",
      tabId: "conversation",
      targetGroupId: "panels-group",
      axis: "horizontal",
      side: "after",
      groupId: "dropped",
      splitId: "dropped-split",
    } as const;
    expect(splitTooNarrow(pair, edgeDrop, 100)).toBe(false);
    const crowded = applyTileAction(pair, {
      type: "move",
      tabId: "b",
      targetGroupId: "conversation-group",
    });
    // The source keeps a tab, so the target pane stays at half the canvas.
    expect(splitTooNarrow(crowded, edgeDrop, 100)).toBe(true);
  });

  it("measures a floating tile by its own width", () => {
    const float = (width: number) =>
      applyTileAction(pair, {
        type: "float-group",
        groupId: "panels-group",
        rect: { x: 0.1, y: 0.1, width, height: 0.5 },
      });
    expect(splitTooNarrow(float(0.256), splitRight("panels-group"), 200)).toBe(true);
    expect(splitTooNarrow(float(0.5), splitRight("panels-group"), 200)).toBe(false);
  });

  it("measures a maximized tile where it docks once the split restores the layout", () => {
    const maximized = applyTileAction(pair, { type: "maximize", groupId: "panels-group" });
    expect(splitTooNarrow(maximized, splitRight("panels-group"), 110)).toBe(true);
    expect(splitTooNarrow(maximized, splitRight("panels-group"), 120)).toBe(false);
    expect(
      splitTooNarrow(maximized, { ...splitRight("panels-group"), axis: "vertical" }, 600),
    ).toBe(false);
  });
});

describe("tileDropZone", () => {
  const none = () => false;
  const sidesRefused = (zone: string) => zone === "left" || zone === "right";
  it.each([
    ["the nearest edge within reach", 0.9, 0.5, none, "right"],
    ["the center beyond every edge's reach", 0.5, 0.5, none, "center"],
    ["no target at a refused edge, never the center", 0.9, 0.5, sidesRefused, null],
    ["another edge only where it is nearest", 0.5, 0.1, sidesRefused, "top"],
    ["the center still beyond reach", 0.5, 0.5, sidesRefused, "center"],
  ] as const)("gives %s", (_name, x, y, refused, expected) => {
    expect(tileDropZone(x, y, refused)).toBe(expected);
  });
});
