import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";

import { sameMap, sameSet, useSteadyCallback, useSteadyValue } from "./steady";

it("keeps one function that runs the latest callback, and one set while its content is the same", async () => {
  const seen: Array<{ read: () => number; ids: ReadonlySet<string> }> = [];
  function Row(props: { count: number; ids: ReadonlySet<string> }) {
    const read = useSteadyCallback(() => props.count);
    const ids = useSteadyValue(props.ids, sameSet);
    seen.push({ read, ids });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const render = (count: number, ...ids: string[]) =>
    act(async () => root.render(<Row count={count} ids={new Set(ids)} />));
  await render(1, "a");
  await render(2, "a");
  const [first] = seen;
  expect(seen.at(-1)!.read).toBe(first!.read);
  expect(first!.read()).toBe(2);
  expect(seen.at(-1)!.ids).toBe(first!.ids);

  await render(3, "a", "b");
  expect([...seen.at(-1)!.ids]).toEqual(["a", "b"]);
  await act(async () => root.unmount());
});

it("compares maps by their keys and by what their values say", () => {
  const same = (left: number[], right: number[]) => left.join() === right.join();
  expect(sameMap(new Map([["a", [1]]]), new Map([["a", [1]]]), same)).toBe(true);
  expect(sameMap(new Map([["a", [1]]]), new Map([["a", [2]]]), same)).toBe(false);
  expect(sameMap(new Map([["a", [1]]]), new Map([["b", [1]]]), same)).toBe(false);
});
