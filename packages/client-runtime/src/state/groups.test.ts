import { EnvironmentId, type GroupProjection } from "@weave/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, onTestFinished } from "vite-plus/test";

import { createLastKnownGroupsAtom } from "./groups.ts";

const HOME = EnvironmentId.make("home");
const AWAY = EnvironmentId.make("away");
const projection = () => ({ groups: [], memberships: [] }) as unknown as GroupProjection;

function harness() {
  const enabled = Atom.make<readonly EnvironmentId[]>([HOME, AWAY]);
  const said = Atom.make<ReadonlyMap<EnvironmentId, GroupProjection | "denied">>(new Map());
  const saved = Atom.make<ReadonlyMap<EnvironmentId, GroupProjection>>(new Map());
  const groups = createLastKnownGroupsAtom({
    enabledEnvironmentIdsAtom: enabled,
    read: (get, environmentId) => get(said).get(environmentId) ?? null,
    savedAtom: Atom.family((environmentId: EnvironmentId) =>
      Atom.make((get) => get(saved).get(environmentId) ?? null),
    ),
  });
  const registry = AtomRegistry.make();
  onTestFinished(() => registry.dispose());
  return { enabled, said, saved, groups, registry };
}

it("keeps what a computer last said while it says nothing, as the same objects", () => {
  const { said, groups, registry } = harness();
  onTestFinished(registry.subscribe(groups, () => {}));
  const [home, away] = [projection(), projection()];
  registry.set(
    said,
    new Map([
      [HOME, home],
      [AWAY, away],
    ]),
  );
  const before = registry.get(groups);
  registry.set(said, new Map([[HOME, home]]));
  // The same map, so no reader works out an arc again because a connection dropped.
  expect(registry.get(groups)).toBe(before);
  expect(registry.get(groups).get(AWAY)).toBe(away);

  const back = projection();
  registry.set(
    said,
    new Map([
      [HOME, home],
      [AWAY, back],
    ]),
  );
  expect(registry.get(groups).get(AWAY)).toBe(back);
  expect(registry.get(groups).get(HOME)).toBe(home);
});

it("keeps them while nothing shows the groups", async () => {
  const { said, groups, registry } = harness();
  const away = projection();
  const stop = registry.subscribe(groups, () => {});
  registry.set(said, new Map([[AWAY, away]]));
  registry.get(groups);
  stop();
  await Promise.resolve();
  registry.set(said, new Map());
  expect(registry.get(groups).get(AWAY)).toBe(away);
});

it("forgets a computer that refuses, is switched off or is removed", () => {
  const { enabled, said, groups, registry } = harness();
  onTestFinished(registry.subscribe(groups, () => {}));
  registry.set(
    said,
    new Map([
      [HOME, projection()],
      [AWAY, projection()],
    ]),
  );
  registry.get(groups);
  registry.set(said, new Map([[AWAY, "denied" as const]]));
  expect([...registry.get(groups).keys()]).toEqual([HOME]);
  registry.set(said, new Map());
  expect([...registry.get(groups).keys()]).toEqual([HOME]);
  registry.set(enabled, [AWAY]);
  registry.get(groups);
  registry.set(enabled, [HOME, AWAY]);
  expect([...registry.get(groups).keys()]).toEqual([]);
});

it("starts from what was saved, until the computer itself says more", () => {
  const { said, saved, groups, registry } = harness();
  onTestFinished(registry.subscribe(groups, () => {}));
  const [old, now] = [projection(), projection()];
  registry.set(saved, new Map([[AWAY, old]]));
  expect([...registry.get(groups)]).toEqual([[AWAY, old]]);
  registry.set(said, new Map([[AWAY, now]]));
  expect(registry.get(groups).get(AWAY)).toBe(now);
  registry.set(said, new Map());
  expect(registry.get(groups).get(AWAY)).toBe(now);
});
