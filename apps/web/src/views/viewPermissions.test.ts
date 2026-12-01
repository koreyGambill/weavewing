import type { EnvironmentId } from "@t3tools/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { expect, it } from "vite-plus/test";

import { makeUnavailableViewsAtom } from "./viewPermissions";

it("leaves out a view the connection lacks the grant for, and keeps one it holds", () => {
  const granted = Atom.make(true);
  const denied = Atom.make(false);
  const unavailable = makeUnavailableViewsAtom([
    { id: "details" },
    { id: "status", permission: () => granted },
    { id: "throughput", permission: () => denied },
  ]);
  const registry = AtomRegistry.make();
  const environmentId = "environment-1" as EnvironmentId;
  expect(registry.get(unavailable(environmentId))).toEqual(["throughput"]);
  registry.set(denied, true);
  expect(registry.get(unavailable(environmentId))).toEqual([]);
});
