import { expect, it } from "vite-plus/test";

import { giveThreadLabelColors, threadLabelAccent } from "./threadLabelColors.ts";

const names = (count: number) => Array.from({ length: count }, (_, index) => `label ${index}`);

it("gives each label a color no other has while there are enough, and keeps it", () => {
  const first = giveThreadLabelColors(["needs review", "payments"])!;
  const more = giveThreadLabelColors([...names(13), "payments"], first)!;
  expect(more).toMatchObject(first);
  expect(new Set(Object.values(more)).size).toBe(15);
  expect(giveThreadLabelColors(["payments"], more)).toBeNull();
});

it("repeats the least used color once they run out", () => {
  const given = { one: "Azure", two: "Azure" };
  const colors = Object.values(giveThreadLabelColors(names(15), given)!);
  const usesOf = (color: string) => colors.filter((name) => name === color).length;
  expect(colors).toHaveLength(17);
  expect(usesOf("Azure")).toBe(2);
  expect(Math.max(...colors.map(usesOf))).toBe(2);
});

it("reads a label with an unknown color, or named like an object's own field, as not given", () => {
  const fallback = threadLabelAccent("constructor", {});
  expect(fallback.name).toBeTypeOf("string");
  expect(threadLabelAccent("constructor", { constructor: "Gone" })).toBe(fallback);
});
