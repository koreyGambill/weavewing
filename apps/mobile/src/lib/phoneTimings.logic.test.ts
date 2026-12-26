import type { PhoneTiming } from "@weave/contracts";
import { expect, it } from "vite-plus/test";

import { phoneTimings } from "./phoneTimings.logic";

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

function setup() {
  let time = 0;
  const timings = phoneTimings(() => time);
  const sent: Array<readonly [string, PhoneTiming]> = [];
  return {
    ...timings,
    at: (next: number) => {
      time = next;
      return timings;
    },
    watchFor: (server: string, key: string) =>
      timings.watch(key, (timing) => sent.push([server, timing])),
    sent: () => sent.splice(0),
  };
}

it("times an opening from the navigation until its messages are laid out", () => {
  const phone = setup();
  phone.at(1_000).navigated();
  phone.at(1_050);
  phone.watchFor("one", "a");
  phone.at(1_200).update("a", { shown: 1_200 });
  expect(phone.sent()).toEqual([]);
  // Laid out again and answered later: the first time counts.
  phone.at(1_900).update("a", { shown: 1_900 });
  phone.at(2_000).update("a", { loaded: "resumed" });
  const opened = { name: "mobile.thread.open", startedAgoMs: 1_000, durationMs: 200 };
  expect(phone.sent()).toEqual([["one", { ...opened, loaded: "resumed" }]]);
});

it("does not time a thread that no navigation just opened", () => {
  const phone = setup();
  phone.at(1_000).navigated();
  // The same thread again, as after a lost connection.
  phone.watchFor("one", "a")();
  phone.watchFor("one", "a");
  phone.update("a", { shown: 1_100, loaded: "resumed" });
  phone.at(2_000).navigated();
  phone.at(7_001);
  phone.watchFor("one", "b");
  phone.update("b", { shown: 7_002, loaded: "resumed" });
  expect(phone.sent()).toEqual([]);
});

it("gives a late event to the thread that was open when it happened, or to none", () => {
  const phone = setup();
  phone.at(100);
  const leave = phone.watchFor("one", "a");
  phone.at(200);
  phone.watchFor("two", "b");
  // The first is left only after the second appeared.
  leave();
  phone.at(900).addEntry(touch(150, 300));
  phone.addEntry(touch(250, 300));
  expect(phone.sent()).toEqual([
    ["two", { name: "mobile.input.slow", startedAgoMs: 650, durationMs: 300 }],
  ]);
});

it("sends slow taps and long frames of the open thread, and nothing below their limits", () => {
  const phone = setup();
  const leave = phone.watchFor("one", "a");
  phone.at(1_000);
  for (const entry of [touch(10, 99), touch(20, 500, "touchstart"), task(30, 199)]) {
    phone.addEntry(entry);
  }
  phone.addEntry(touch(100, 120));
  phone.addEntry(task(200, 250));
  leave();
  phone.addEntry(task(300, 250));
  expect(phone.sent().map(([, { name, durationMs }]) => [name, durationMs])).toEqual([
    ["mobile.input.slow", 120],
    ["mobile.frame.long", 250],
  ]);
});

it("sends at most ten of a kind in any minute, also across threads", () => {
  const phone = setup();
  const slowTaps = (from: number, count: number) => {
    for (let index = 0; index < count; index += 1) {
      phone.at(from + index * 1_000);
      phone.watchFor("one", `${from}-${index}`);
      phone.at(from + index * 1_000 + 200).addEntry(touch(from + index * 1_000, 150));
    }
    return phone.sent().length;
  };
  expect(slowTaps(0, 15)).toBe(10);
  // The first was sent at 200 and the second at 1,200, so their places are free a minute later.
  expect(slowTaps(60_100, 1)).toBe(1);
  expect(slowTaps(60_400, 1)).toBe(0);
  expect(slowTaps(61_100, 1)).toBe(1);
});
