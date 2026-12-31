import { createElement } from "react";
import { expect, it, vi } from "vite-plus/test";

import { sameProps } from "./sameProps";

const Heading = (_: { arcs: ReadonlyArray<string> }) => null;
const propsOf = (key: string, arcs: ReadonlyArray<string>) =>
  createElement(Heading, { key, arcs }).props;

it("compares what is in the props of keyed elements without reading their key", () => {
  using error = vi.spyOn(console, "error").mockReturnValue(undefined);
  expect(sameProps(propsOf("a", ["one"]), propsOf("a", ["one"]))).toBe(true);
  expect(sameProps(propsOf("a", ["one"]), propsOf("a", ["two"]))).toBe(false);
  expect(error).not.toHaveBeenCalled();
});
