import { describe, expect, it } from "vite-plus/test";

import { clientTimings, timingsBody } from "./clientTimings.logic";

const touch = (startTime: number, duration: number, name = "touchend") => ({
  entryType: "event",
  name,
  startTime,
  duration,
});
const task = (startTime: number, duration: number) => ({
  entryType: "longtask",
  name: "self",
  startTime,
  duration,
});
const opened = (start: number, duration: number, loaded: "full" | "resumed") => ({
  name: "mobile.thread.open" as const,
  start,
  duration,
  loaded,
});

it("records slow taps and long frames, and nothing below their limits", () => {
  const timings = clientTimings();
  for (const entry of [
    touch(10, 120),
    touch(20, 99),
    touch(30, 500, "touchstart"),
    task(40, 199),
    task(50, 250),
    task(60, 60_000),
  ]) {
    timings.addEntry(entry);
  }
  expect(timings.take()).toEqual([
    { name: "mobile.frame.long", start: 50, duration: 250 },
    { name: "mobile.input.slow", start: 10, duration: 120 },
  ]);
  expect(timings.take()).toEqual([]);
});

describe("opening a thread", () => {
  it("lasts from the tap until its messages are laid out, whenever the server answers", () => {
    const timings = clientTimings();
    timings.noteTap(1_000);
    timings.openThread("a", 1_050);
    timings.updateThread("a", { shown: 1_200 });
    expect(timings.take()).toEqual([]);
    timings.updateThread("a", { shown: 1_900 });
    timings.updateThread("a", { loaded: "resumed" });
    timings.noteTap(5_000);
    timings.openThread("b", 5_020);
    timings.updateThread("b", { loaded: "full" });
    timings.updateThread("b", { shown: 5_700 });
    expect(timings.take()).toEqual([opened(5_000, 700, "full"), opened(1_000, 200, "resumed")]);
  });

  it("starts without a recent tap when the thread opens, as from a notification", () => {
    const timings = clientTimings();
    timings.noteTap(1_000);
    timings.openThread("a", 3_001);
    timings.updateThread("a", { shown: 3_101 });
    timings.updateThread("a", { loaded: "full" });
    expect(timings.take()).toEqual([opened(3_001, 100, "full")]);
  });

  it("counts only the thread that is open, and none that was left or put in the background", () => {
    const timings = clientTimings();
    timings.openThread("a", 0);
    timings.openThread("b", 10);
    timings.updateThread("a", { shown: 20 });
    timings.updateThread("a", { loaded: "full" });
    timings.updateThread("b", { shown: 30 });
    timings.dropThread();
    timings.updateThread("b", { loaded: "full" });
    expect(timings.take()).toEqual([]);
  });

  it("is always kept, but only the ten longest of the other kinds are", () => {
    const timings = clientTimings();
    for (let index = 0; index < 15; index += 1) {
      timings.openThread("a", index);
      timings.updateThread("a", { shown: index + 1, loaded: "resumed" });
      timings.addEntry(touch(index, 100 + index));
    }
    const taken = timings.take();
    const lengths = taken.filter(({ name }) => name === "mobile.input.slow");
    expect(taken).toHaveLength(25);
    expect(lengths.map(({ duration }) => duration)).toEqual([
      114, 113, 112, 111, 110, 109, 108, 107, 106, 105,
    ]);
  });
});

it("sends a kind, a time, a length and how the thread was loaded, and nothing else", () => {
  const body = timingsBody([opened(100, 250, "full")], 1_000_000, (bytes) => "ab".repeat(bytes));
  expect(body).toEqual({
    resourceSpans: [
      {
        resource: { attributes: [{ key: "service.name", value: { stringValue: "weave-mobile" } }] },
        scopeSpans: [
          {
            scope: {},
            spans: [
              {
                traceId: "ab".repeat(16),
                spanId: "ab".repeat(8),
                name: "mobile.thread.open",
                kind: 1,
                startTimeUnixNano: "1000100000000",
                endTimeUnixNano: "1000350000000",
                attributes: [{ key: "weave.loaded", value: { stringValue: "full" } }],
              },
            ],
          },
        ],
      },
    ],
  });
});
