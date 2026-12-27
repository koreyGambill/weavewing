import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { useNativeSearchRestore } from "./useNativeSearchRestore";

const written: string[] = [];

function Toolbar(props: { shown: string; query: string }) {
  useNativeSearchRestore({
    shown: props.shown,
    inUse: true,
    restore: () => written.push(props.query),
  });
  return null;
}

afterEach(() => vi.unstubAllGlobals());

it("does not write into the search bar while the user types, and restores the latest text", async () => {
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => (run(), 0));
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  const root = createRoot(document.createElement("div"));
  const render = (shown: string, query: string) =>
    act(async () => root.render(<Toolbar shown={shown} query={query} />));
  await render("threads,active", "");
  written.length = 0;

  await render("threads,active", "r");
  await render("threads,active", "re");
  expect(written).toEqual([]);

  await render("threads,expanded", "re");
  expect(written).toEqual(["re"]);
  await act(async () => root.unmount());
});
