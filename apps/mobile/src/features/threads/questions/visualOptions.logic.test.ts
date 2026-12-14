import type { XmlAST } from "react-native-svg";
import { expect, it } from "vite-plus/test";

import {
  gridPage,
  gridPickedSummary,
  tileMockCut,
  tileMockHeight,
  withoutLoadingElements,
} from "./visualOptions.logic";

it("fits a tile to its mock's reported height between the frame limits", () => {
  expect(tileMockHeight(undefined)).toBe(200);
  expect(tileMockHeight({ height: 140.2, width: 300 })).toBe(141);
  expect(tileMockHeight({ height: 12, width: 300 })).toBe(80);
  expect(tileMockHeight({ height: 5_000, width: 300 })).toBe(320);
});

it("says a tile cuts its mock off only when the mock is taller or wider than the tile", () => {
  expect(tileMockCut(undefined, 320)).toBe(false);
  expect(tileMockCut({ height: 320, width: 321 }, 320)).toBe(false);
  expect(tileMockCut({ height: 321, width: 300 }, 320)).toBe(true);
  expect(tileMockCut({ height: 200, width: 400 }, 320)).toBe(true);
  expect(tileMockCut({ height: 200, width: 400 }, 0)).toBe(false);
});

it("pages a grid three rows deep at the width, keeping the anchored option in view", () => {
  // 360 px fits three 88 px tiles with 8 px gaps, so nine to a page.
  expect(gridPage({ optionCount: 20, width: 360, anchor: 0 })).toEqual({
    columns: 3,
    start: 0,
    end: 9,
    paged: true,
    label: "1 of 3",
    previous: null,
    next: 9,
  });
  expect(gridPage({ optionCount: 20, width: 360, anchor: 19 })).toMatchObject({
    start: 18,
    end: 20,
    label: "3 of 3",
    previous: 9,
    next: null,
  });
  // A narrower screen, or larger text, keeps option 10 on the page it lands on.
  expect(gridPage({ optionCount: 20, width: 180, anchor: 10 })).toMatchObject({
    columns: 1,
    start: 9,
    end: 12,
  });
  expect(gridPage({ optionCount: 6, width: 360, anchor: 0 }).paged).toBe(false);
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
