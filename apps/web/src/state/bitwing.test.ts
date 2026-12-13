import { EnvironmentId } from "@weave/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { bitwingAvailable } from "./bitwing";

const state = vi.hoisted(() => ({
  permitted: new Map<string, boolean>(),
  on: new Map<string, boolean>(),
  onReads: [] as string[],
}));

vi.mock("@weave/client-runtime/state/runtime", () => ({
  createEnvironmentGuardedRpcQueryAtomFamily: () =>
    Object.assign(() => Atom.make(null), {
      permissionAtom: (environmentId: string | null) =>
        Atom.make(environmentId !== null && state.permitted.get(environmentId) === true),
    }),
}));
vi.mock("../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("./server", () => ({
  serverEnvironment: {
    wingTools: () => Atom.make({ kind: "loading" }),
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
