import { expect, it, vi } from "vite-plus/test";

import {
  goToNextWaiting,
  registerNextWaiting,
  registerThreadListOpener,
} from "./nextWaitingCommand";

it("opens a thread list that is not mounted, then takes the one step asked for", () => {
  const step = vi.fn();
  const open = vi.fn();
  const closeOpener = registerThreadListOpener(open);
  goToNextWaiting();
  expect(open).toHaveBeenCalledTimes(1);
  const unmount = registerNextWaiting(step);
  expect(step).toHaveBeenCalledTimes(1);
  goToNextWaiting();
  expect(step).toHaveBeenCalledTimes(2);
  expect(open).toHaveBeenCalledTimes(1);
  unmount();
  registerNextWaiting(step)();
  expect(step).toHaveBeenCalledTimes(2);
  closeOpener();
});
