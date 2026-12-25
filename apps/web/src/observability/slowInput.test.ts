import { expect, it } from "vite-plus/test";

import { slowTimings } from "./slowInput";

const event = (interactionId: number, name: string, startTime: number, duration: number) => ({
  entryType: "event",
  interactionId,
  name,
  startTime,
  duration,
});
const frame = (startTime: number, duration: number) => ({
  entryType: "long-animation-frame",
  name: "long-animation-frame",
  startTime,
  duration,
});

it("keeps a quick click and the long frame after it apart", () => {
  const timings = slowTimings();
  timings.noteInput(0);
  timings.add(event(1, "click", 0, 24));
  timings.add(frame(60, 300));
  expect(timings.take()).toEqual([
    {
      name: "web.frame.long",
      start: 60,
      duration: 300,
      attributes: { "weave.since_input_ms": 60 },
    },
  ]);
});

it("records each interaction once, with its longest event", () => {
  const timings = slowTimings();
  timings.add(event(1, "pointerdown", 0, 104));
  timings.add(event(1, "click", 80, 160));
  timings.add(event(1, "pointerup", 80, 120));
  timings.add(event(2, "keydown", 90, 200));
  timings.add(event(0, "pointermove", 95, 400));
  expect(timings.take()).toEqual([
    { name: "web.input.slow", start: 80, duration: 160, attributes: { "weave.input": "pointer" } },
    { name: "web.input.slow", start: 90, duration: 200, attributes: { "weave.input": "key" } },
  ]);
  expect(timings.take()).toEqual([]);
});

it("names the last input before a frame only when it is recent", () => {
  const timings = slowTimings();
  timings.noteInput(0);
  timings.add(frame(2_001, 200));
  timings.noteInput(3_000);
  timings.noteInput(3_100);
  timings.add(frame(3_050, 250));
  timings.add(frame(4_000, 199));
  expect(timings.take().map(({ attributes }) => attributes)).toEqual([
    {},
    { "weave.since_input_ms": 50 },
  ]);
});

it("keeps the ten longest of each kind", () => {
  const timings = slowTimings();
  for (let index = 0; index < 15; index += 1) {
    // 7 and 15 share no factor, so every length from 0 to 14 comes once, out of order.
    const length = (index * 7) % 15;
    timings.add(event(index + 1, "keydown", index, 100 + length));
    timings.add(frame(index, 200 + length));
  }
  const lengths = timings.take().map(({ duration }) => duration);
  const longest = [5, 6, 7, 8, 9, 10, 11, 12, 13, 14];
  expect(lengths.toSorted((left, right) => left - right)).toEqual([
    ...longest.map((length) => 100 + length),
    ...longest.map((length) => 200 + length),
  ]);
});
