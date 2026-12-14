import { EnvironmentId } from "@weave/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { bitwingAvailable } from "./bitwing";

const state = vi.hoisted(() => ({
  signals: [] as Array<(target: { environmentId: EnvironmentId }) => Atom.Atom<unknown>>,
  permitted: new Map<string, boolean>(),
  on: new Map<string, boolean>(),
  onReads: [] as string[],
}));

vi.mock("@weave/client-runtime/state/runtime", () => ({
  createEnvironmentGuardedRpcQueryAtomFamily: (
    _runtime: unknown,
    { refreshTrigger }: { refreshTrigger: (typeof state.signals)[number] },
  ) => {
    state.signals.push(refreshTrigger);
    return Object.assign(() => Atom.make(null), {
      permissionAtom: (environmentId: string | null) =>
        Atom.make(environmentId !== null && state.permitted.get(environmentId) === true),
    });
  },
}));
vi.mock("../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("./server", () => ({
  serverEnvironment: {
    wingTools: () => statusView,
    refreshWingTools: { permissionAtom: () => Atom.make(true) },
    bitwingOn: (environmentId: string) =>
      Atom.make(() => {
        state.onReads.push(environmentId);
        return state.on.get(environmentId) === true;
      }),
  },
}));

const laptop = EnvironmentId.make("laptop");
const desktop = EnvironmentId.make("desktop");

it("offers the panel per machine only where Bitwing is on and readable", () => {
  state.permitted.set(laptop, true).set(desktop, true);
  state.on.set(laptop, true).set(desktop, false);
  const registry = AtomRegistry.make();
  expect(registry.get(bitwingAvailable(laptop))).toBe(true);
  expect(registry.get(bitwingAvailable(desktop))).toBe(false);
  expect(registry.get(bitwingAvailable(null))).toBe(false);
});

it("never reads Bitwing's status where the connection may not read Bitwing", () => {
  const restricted = EnvironmentId.make("restricted");
  state.permitted.set(restricted, false);
  state.on.set(restricted, true);
  state.onReads.length = 0;
  expect(AtomRegistry.make().get(bitwingAvailable(restricted))).toBe(false);
  expect(state.onReads).not.toContain(restricted);
});

const ready = (value: "on" | "off") => ({
  kind: "ready" as const,
  installs: false,
  status: { bitwing: { state: value, version: "1" } },
});
const statusView = Atom.make(ready("on"));

it("keeps the retry control reachable when the status check fails", () => {
  const registry = AtomRegistry.make();
  state.permitted.set(desktop, true);
  state.on.set(desktop, false);
  registry.set(statusView, { kind: "unreachable" } as never);
  expect(registry.get(bitwingAvailable(desktop))).toBe(true);
  registry.set(statusView, ready("off"));
  expect(registry.get(bitwingAvailable(desktop))).toBe(false);
});

it("refreshes mounted queries when Bitwing comes back on, not when it goes off", () => {
  const registry = AtomRegistry.make();
  expect(state.signals).toHaveLength(3);
  for (const signal of state.signals) {
    const changes = vi.fn();
    const unsubscribe = registry.subscribe(signal({ environmentId: laptop }), changes);
    registry.set(statusView, ready("on"));
    expect(changes).not.toHaveBeenCalled();
    // The panel closes as Bitwing goes off or out of reach; a refresh then only sends doomed reads.
    registry.set(statusView, ready("off"));
    registry.set(statusView, { kind: "unreachable" } as never);
    expect(changes).not.toHaveBeenCalled();
    registry.set(statusView, ready("on"));
    expect(changes).toHaveBeenCalledTimes(1);
    unsubscribe();
  }
});

it("refreshes when another copy or ledger answers, but not for install progress", () => {
  const registry = AtomRegistry.make();
  const status = (bitwing: Record<string, unknown>) =>
    ({
      kind: "ready",
      installs: false,
      status: { bitwing: { state: "on", version: "1", ...bitwing } },
    }) as never;
  registry.set(statusView, status({}));
  for (const signal of state.signals) {
    const changes = vi.fn();
    const unsubscribe = registry.subscribe(signal({ environmentId: laptop }), changes);
    registry.set(statusView, status({ install: { state: "installing" } }));
    expect(changes).not.toHaveBeenCalled();
    // The user's copy left PATH and Weavewing's own build, at the same version, answers now.
    registry.set(
      statusView,
      status({ managed: "in-use", ledger: { state: "approved", key: "a" } }),
    );
    expect(changes).toHaveBeenCalledTimes(1);
    registry.set(
      statusView,
      status({ managed: "in-use", ledger: { state: "approved", key: "b" } }),
    );
    expect(changes).toHaveBeenCalledTimes(2);
    registry.set(statusView, status({ managed: "in-use", ledger: { state: "blocked" } }));
    expect(changes).toHaveBeenCalledTimes(2);
    registry.set(
      statusView,
      status({ managed: "in-use", ledger: { state: "approved", key: "b" } }),
    );
    expect(changes).toHaveBeenCalledTimes(3);
    unsubscribe();
    registry.set(statusView, status({}));
  }
});
