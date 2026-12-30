import { expect, it, vi } from "vite-plus/test";

import { visitMemory } from "./visitMemory";

const store = () => {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  } as unknown as Storage;
};

it("goes on with a visit after a reload, and begins a new one after a while", () => {
  const storage = store();
  let ahead = 0;
  const real = performance.now.bind(performance);
  using _clock = vi.spyOn(performance, "now").mockImplementation(() => real() + ahead);
  const before = visitMemory(() => storage);
  before.useMarks.setState({ marks: new Map([["backups", new Set([-1])]]) });
  before.leave();
  /** What the page after a reload knows of the marks from before the visit. */
  const reloaded = () => {
    const after = visitMemory(() => storage);
    after.arrive();
    return [...after.useMarks.getState().marks];
  };
  ahead += 3_000;
  expect(reloaded()).toEqual([["backups", new Set([-1])]]);
  ahead += 30_000;
  expect(reloaded()).toEqual([]);
});

it("does without a storage that is forbidden or holds something else", () => {
  const forbidden = visitMemory(() => {
    throw new Error("Forbidden");
  });
  forbidden.leave();
  expect(forbidden.useMarks.getState().marks.size).toBe(0);
  const broken = store();
  broken.setItem("weave:channel-visit", "{");
  expect(visitMemory(() => broken).useMarks.getState().marks.size).toBe(0);
});
