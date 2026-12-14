import type { XmlAST } from "react-native-svg";
import { expect, it } from "vite-plus/test";

import {
  gridPage,
  gridPickedSummary,
  tileMockLayout,
  withDrawingViewBox,
  withoutLoadingElements,
} from "./visualOptions.logic";

it("shows a mock that fits at true size, its frame no shorter or taller than the limits", () => {
  expect(tileMockLayout(undefined, 340)).toMatchObject({ scale: 1, frameHeight: 200, note: null });
  expect(tileMockLayout({ height: 140.2, width: 340 }, 340)).toMatchObject({
    scale: 1,
    frameHeight: 141,
    note: null,
  });
  expect(tileMockLayout({ height: 12, width: 300 }, 340).frameHeight).toBe(80);
  expect(tileMockLayout({ height: 900, width: 340 }, 340)).toMatchObject({
    frameHeight: 320,
    note: "Partly shown",
  });
});

it("shrinks a wide mock to the tile, but never below half size", () => {
  // Laid out at its own 425 px and shown at 80%, so 200 px of page fills 160 px of tile.
  expect(tileMockLayout({ height: 200, width: 425 }, 340)).toEqual({
    layoutWidth: 425,
    scale: 0.8,
    layoutHeight: 200,
    frameHeight: 160,
    note: "Shown at 80%",
  });
  expect(tileMockLayout({ height: 200, width: 1000 }, 340)).toMatchObject({
    layoutWidth: 1000,
    scale: 0.5,
    frameHeight: 100,
    note: "Partly shown",
  });
});

const indexes = (page: ReturnType<typeof gridPage>) =>
  page.rows.map((row) => row.cells.map((cell) => cell.index));

it("pages a grid three rows deep at the width, keeping the anchored option in view", () => {
  // 360 px fits three 88 px tiles with 8 px gaps, so nine to a page.
  expect(indexes(gridPage({ optionCount: 20, width: 360, anchor: 0 }))).toEqual([
    [0, 1, 2],
    [3, 4, 5],
    [6, 7, 8],
  ]);
  expect(gridPage({ optionCount: 20, width: 360, anchor: 0 })).toMatchObject({
    start: 0,
    end: 9,
    paged: true,
    label: "1 of 3",
    previous: null,
    next: 9,
  });
  // The last page keeps three rows, so Previous and Next stay where they were.
  expect(indexes(gridPage({ optionCount: 20, width: 360, anchor: 19 }))).toEqual([
    [18, 19, null],
    [null, null, null],
    [null, null, null],
  ]);
  expect(gridPage({ optionCount: 20, width: 360, anchor: 19 })).toMatchObject({
    start: 18,
    end: 20,
    label: "3 of 3",
    previous: 9,
    next: null,
  });
  // A narrower screen, or larger text, keeps option 10 on the page it lands on.
  expect(indexes(gridPage({ optionCount: 20, width: 180, anchor: 10 }))).toEqual([[9], [10], [11]]);
  expect(gridPage({ optionCount: 20, width: 180, anchor: 10 })).toMatchObject({
    start: 9,
    end: 12,
  });
  expect(gridPage({ optionCount: 5, width: 360, anchor: 0 }).paged).toBe(false);
  expect(indexes(gridPage({ optionCount: 5, width: 360, anchor: 0 }))).toEqual([
    [0, 1, 2],
    [3, 4, null],
  ]);
});

it("names every grid pick in full", () => {
  expect(gridPickedSummary([])).toBe("0 picked");
  expect(gridPickedSummary(["A very long icon name"])).toBe("Picked: A very long icon name");
  expect(gridPickedSummary(["Star", "Moon"])).toBe("2 picked: Star, Moon");
});

const element = (tag: string, children: XmlAST["children"] = []): XmlAST =>
  ({ tag, props: {}, children, parent: null, Tag: () => null }) as unknown as XmlAST;

it("drops elements that load or run something from a drawing, at any depth", () => {
  const drawing = element("svg", [
    element("image"),
    element("g", [element("path"), element("foreignObject"), "label"]),
    element("filter", [element("feImage"), element("feBlend")]),
    element("script"),
  ]);
  const tags = (node: XmlAST): unknown =>
    node.children.map((child) => (typeof child === "string" ? child : [child.tag, tags(child)]));
  expect(tags(withoutLoadingElements(drawing))).toEqual([
    ["g", [["path", []], "label"]],
    ["filter", [["feBlend", []]]],
  ]);
});

it("gives a drawing sized in pixels a viewBox of its size, and leaves others alone", () => {
  const root = (props: Record<string, string | number>) =>
    ({ tag: "svg", props, children: [], parent: null, Tag: () => null }) as unknown as XmlAST;
  expect(withDrawingViewBox(root({ width: "48", height: "32px" })).props.viewBox).toBe("0 0 48 32");
  expect(withDrawingViewBox(root({ width: 48, height: 32 })).props.viewBox).toBe("0 0 48 32");
  expect(withDrawingViewBox(root({ width: 48, height: "32px" })).props.viewBox).toBe("0 0 48 32");
  expect(withDrawingViewBox(root({ width: 0, height: 32 })).props.viewBox).toBeUndefined();
  expect(withDrawingViewBox(root({ width: Infinity, height: 32 })).props.viewBox).toBeUndefined();
  expect(
    withDrawingViewBox(root({ width: "48", height: "32", viewBox: "0 0 24 24" })).props.viewBox,
  ).toBe("0 0 24 24");
  expect(withDrawingViewBox(root({ width: "100%", height: "32" })).props.viewBox).toBeUndefined();
  expect(withDrawingViewBox(root({})).props.viewBox).toBeUndefined();
});
