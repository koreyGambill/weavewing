import { vi } from "vite-plus/test";

import type { SquareChangeState } from "../src/components/settings/environments/useSquareChange";

/**
 * A change state for rendering a surface on its own. `request` receives the place last, as the
 * page's own state records it.
 */
export function fakeSquareChange(
  request: (...args: ReadonlyArray<unknown>) => unknown = vi.fn(),
  over: Partial<SquareChangeState> = {},
): SquareChangeState {
  return {
    place: "map",
    placeOf: new Map(),
    pending: null,
    busyKey: null,
    errors: new Map(),
    request: (square, target, place = "map") => void request(square, target, place),
    confirm: vi.fn(),
    cancel: vi.fn(),
    applyNow: vi.fn(),
    uncertain: new Set(),
    linkAgain: vi.fn(),
    ...over,
  };
}
