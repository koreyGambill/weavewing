import { expect, it, vi } from "vite-plus/test";

import { fakeTimers } from "../../test/render";
import { afterTypingPause, trackTyping } from "./typingPause";

const input = (type: string) => window.dispatchEvent(new Event(type));

it("waits for a second without a key, an open word and work in progress", () => {
  using _timers = fakeTimers();
  trackTyping();
  const run = vi.fn();
  let busy = true;

  input("keydown");
  afterTypingPause(run, () => busy);
  vi.advanceTimersByTime(900);
  input("compositionstart");
  vi.advanceTimersByTime(5_000);
  expect(run).not.toHaveBeenCalled();

  input("compositionend");
  vi.advanceTimersByTime(5_000);
  expect(run).not.toHaveBeenCalled();

  busy = false;
  vi.advanceTimersByTime(1_000);
  expect(run).toHaveBeenCalledOnce();

  afterTypingPause(run, () => false);
  expect(run).toHaveBeenCalledTimes(2);
});
