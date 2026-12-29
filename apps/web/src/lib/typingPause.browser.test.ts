import { expect, it, vi } from "vite-plus/test";

import { fakeTimers } from "../../test/render";
import { afterTypingPause, trackTyping } from "./typingPause";

const input = (type: string) => window.dispatchEvent(new Event(type));

it("runs at once when nobody types, no word is open and nothing is busy", () => {
  using _timers = fakeTimers();
  trackTyping();
  const run = vi.fn();
  input("keydown");
  vi.advanceTimersByTime(5_000);
  afterTypingPause(run, () => false);
  expect(run).toHaveBeenCalledOnce();
});

it("waits for a second without a key", () => {
  using _timers = fakeTimers();
  trackTyping();
  const run = vi.fn();
  input("keydown");
  afterTypingPause(run, () => false);
  vi.advanceTimersByTime(900);
  input("keydown");
  vi.advanceTimersByTime(900);
  expect(run).not.toHaveBeenCalled();
  vi.advanceTimersByTime(300);
  expect(run).toHaveBeenCalledOnce();
});

it("waits for an open word, however long ago its last key was", () => {
  using _timers = fakeTimers();
  trackTyping();
  const run = vi.fn();
  input("compositionstart");
  vi.advanceTimersByTime(5_000);
  afterTypingPause(run, () => false);
  vi.advanceTimersByTime(5_000);
  expect(run).not.toHaveBeenCalled();
  input("compositionend");
  vi.advanceTimersByTime(1_200);
  expect(run).toHaveBeenCalledOnce();
});

it("waits for work in progress when nobody types", () => {
  using _timers = fakeTimers();
  trackTyping();
  const run = vi.fn();
  input("keydown");
  vi.advanceTimersByTime(5_000);
  let busy = true;
  afterTypingPause(run, () => busy);
  vi.advanceTimersByTime(5_000);
  expect(run).not.toHaveBeenCalled();
  busy = false;
  vi.advanceTimersByTime(200);
  expect(run).toHaveBeenCalledOnce();
});
