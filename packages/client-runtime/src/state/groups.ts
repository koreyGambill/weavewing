import { WS_METHODS, type EnvironmentId, type GroupProjection } from "@weave/contracts";
import { Atom } from "effect/reactivity";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand } from "./runtime.ts";

/**
 * Each enabled computer's groups as this client last read them, so one that goes offline keeps its
 * arcs and folders. Whoever shows them must say when their computer is not live.
 */
export function createLastKnownGroupsAtom(input: {
  /** The computers the user has on, reachable or not. */
  readonly enabledEnvironmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>;
  /** What a computer says now: null when it says nothing yet, `denied` when it refuses. */
  readonly read: (
    get: Atom.AtomContext,
    environmentId: EnvironmentId,
  ) => GroupProjection | "denied" | null;
}) {
  // Outlives the list that shows the groups, but holds no subscription open for it.
  const heldAtom = Atom.make(() => ({
    last: new Map() as ReadonlyMap<EnvironmentId, GroupProjection>,
  })).pipe(Atom.keepAlive);
  return Atom.make((get): ReadonlyMap<EnvironmentId, GroupProjection> => {
    const held = get(heldAtom);
    const next = new Map<EnvironmentId, GroupProjection>();
    for (const environmentId of get(input.enabledEnvironmentIdsAtom)) {
      const said = input.read(get, environmentId);
      const known = said ?? held.last.get(environmentId);
      if (known !== undefined && known !== "denied") next.set(environmentId, known);
    }
    const same =
      next.size === held.last.size && [...next].every(([id, known]) => held.last.get(id) === known);
    if (!same) held.last = next;
    return held.last;
  }).pipe(Atom.withLabel("last-known-groups"));
}

/** Bind group mutations to a destination environment. */
export function createGroupEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    createDesignDocument: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:groups:create-design-document",
      tag: WS_METHODS.groupsCreateDesignDocument,
    }),
    attachExternalDocument: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:groups:attach-external-document",
      tag: WS_METHODS.groupsAttachExternalDocument,
    }),
    dispatch: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:groups:dispatch",
      tag: WS_METHODS.groupsDispatch,
    }),
    importGroups: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:groups:import",
      tag: WS_METHODS.groupsImport,
    }),
  };
}
