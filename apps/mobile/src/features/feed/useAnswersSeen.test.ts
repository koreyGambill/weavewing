import { expect, it, vi } from "vite-plus/test";

vi.mock("../../lib/appState", () => ({}));

import { fillsView } from "./useAnswersSeen";

it("sees an answer that is all there or fills half of the list", () => {
  expect(fillsView({ y: 100, height: 50 }, 100, 500)).toBe(true);
  expect(fillsView({ y: 90, height: 50 }, 100, 500)).toBe(false);
  expect(fillsView({ y: 480, height: 50 }, 100, 500)).toBe(false);
  expect(fillsView({ y: 0, height: 2_000 }, 100, 500)).toBe(true);
  expect(fillsView({ y: 350, height: 2_000 }, 100, 500)).toBe(false);
  expect(fillsView({ y: 600, height: 50 }, 100, 500)).toBe(false);
});
