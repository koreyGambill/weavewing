import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { pollSettledChecklist } from "./checklist-polling";

it("allows slow checklist reads to settle before scheduling another poll", () => {
  vi.useFakeTimers();
  const result = Atom.make<AsyncResult.AsyncResult<string, never>>(AsyncResult.initial(true));
  const refresh = vi.fn();
  const query = Atom.readable((get) => get(result), refresh);
  const atom = pollSettledChecklist(query);
  const registry = AtomRegistry.make();
  const unmount = registry.mount(atom);
  try {
    vi.advanceTimersByTime(12_000);
    expect(refresh).not.toHaveBeenCalled();

    registry.set(result, AsyncResult.success("first read"));
    registry.get(atom);
    vi.advanceTimersByTime(4_999);
    expect(refresh).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(refresh).toHaveBeenCalledOnce();

    registry.set(result, AsyncResult.success("second read"));
    registry.get(atom);
    unmount();
    registry.dispose();
    vi.advanceTimersByTime(5_000);
    expect(refresh).toHaveBeenCalledOnce();
  } finally {
    registry.dispose();
    vi.useRealTimers();
  }
});
