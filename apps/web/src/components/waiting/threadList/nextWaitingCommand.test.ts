import { expect, it, vi } from "vite-plus/test";

import { goToNextWaiting, registerNextWaiting } from "./nextWaitingCommand";

it("steps through the mounted thread list, and says when there is none", () => {
  const old = vi.fn();
  const current = vi.fn();
  const unmountOld = registerNextWaiting(old);
  const unmountCurrent = registerNextWaiting(current);
  unmountOld();
  expect(goToNextWaiting()).toBe(true);
  expect(old).not.toHaveBeenCalled();
  expect(current).toHaveBeenCalledTimes(1);
  unmountCurrent();
  expect(goToNextWaiting()).toBe(false);
});
