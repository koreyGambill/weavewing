import { vi } from "vite-plus/test";

/**
 * A clock that is a second later at each reading. The sidebar ignores presses on rows that moved in
 * the last 500ms. With this clock every move is older, also one that happens during the click.
 */
export function runningClock() {
  let now = 1e12;
  return vi.spyOn(performance, "now").mockImplementation(() => (now += 1_000));
}
