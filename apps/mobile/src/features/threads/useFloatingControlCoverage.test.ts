import { expect, it, vi } from "vite-plus/test";

vi.mock("react-native-reanimated", () => ({
  ReduceMotion: { System: "system" },
  useDerivedValue: (update: () => unknown) => ({ value: update() }),
  withTiming: (to: number) => ({ glidesTo: to }),
}));
vi.mock("./floating-working-control", () => ({ FLOATING_WORKING_CONTROL_COVERAGE: 49 }));

import { useFloatingControlCoverage } from "./useFloatingControlCoverage";

it("makes room for the status pill in one step, and gives it back gliding", () => {
  expect(useFloatingControlCoverage(true).value).toBe(49);
  expect(useFloatingControlCoverage(false).value).toEqual({ glidesTo: 0 });
});
