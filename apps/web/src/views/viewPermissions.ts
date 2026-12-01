import type { EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

interface PermittedView<Id extends string> {
  readonly id: Id;
  readonly permission?: (environmentId: EnvironmentId | null) => Atom.Atom<boolean>;
}

/**
 * The ids of the views a connection may not use on each environment. Every place that offers or
 * restores a view reads this one list, so a view hidden in the strip is never shown elsewhere.
 */
export function makeUnavailableViewsAtom<Id extends string>(
  definitions: ReadonlyArray<PermittedView<Id>>,
) {
  return Atom.family((environmentId: EnvironmentId | null) =>
    Atom.make((get): ReadonlyArray<Id> =>
      definitions
        .filter((definition) => definition.permission && !get(definition.permission(environmentId)))
        .map((definition) => definition.id),
    ),
  );
}
