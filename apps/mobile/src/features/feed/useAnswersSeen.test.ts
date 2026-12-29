import { expect, it, vi } from "vite-plus/test";

vi.mock("../../lib/appState", () => ({}));

import { answersReadThrough, fillsView } from "./useAnswersSeen";

it("sees an answer that is all there or fills half of the list", () => {
  expect(fillsView({ y: 100, height: 50 }, 100, 500)).toBe(true);
  expect(fillsView({ y: 90, height: 50 }, 100, 500)).toBe(false);
  expect(fillsView({ y: 480, height: 50 }, 100, 500)).toBe(false);
  expect(fillsView({ y: 0, height: 2_000 }, 100, 500)).toBe(true);
  expect(fillsView({ y: 350, height: 2_000 }, 100, 500)).toBe(false);
  expect(fillsView({ y: 600, height: 50 }, 100, 500)).toBe(false);
});

it("reads answers only up to the first one that was not seen", () => {
  expect(answersReadThrough([3, 5, 7], new Set([3, 5, 7]))).toBe(7);
  expect(answersReadThrough([3, 5, 7], new Set([3, 7]))).toBe(3);
  expect(answersReadThrough([3, 5, 7], new Set([5, 7]))).toBeUndefined();
  expect(answersReadThrough([], new Set([3]))).toBeUndefined();
});
