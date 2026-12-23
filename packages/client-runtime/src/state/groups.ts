import { type EnvironmentId, GroupProjection, WS_METHODS } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { AsyncResult, Atom } from "effect/reactivity";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { runCachePersistence } from "./cachePersistence.ts";
import { persistQuery } from "./queryPersistence.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

const savedGroups = persistQuery(GroupProjection);
const SAVED_GROUPS_KEY = "groups";

/** Passes a computer's groups on and keeps the newest for a start without that computer. */
const keepGroups = <E, R>(groups: Stream.Stream<GroupProjection, E, R>) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const { environmentId } = (yield* EnvironmentSupervisor.EnvironmentSupervisor).target;
      const newest = yield* Queue.sliding<GroupProjection>(1);
      yield* runCachePersistence(newest, (projection) =>
        savedGroups.save(environmentId, SAVED_GROUPS_KEY, projection),
      ).pipe(Effect.forkScoped);
      return groups.pipe(Stream.tap((projection) => Queue.offer(newest, projection)));
    }),
  );

/** A computer's groups as it reports them, and as they were saved with its threads. */
export function createGroupSubscriptionAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  label: string,
) {
  const saved = Atom.family((environmentId: EnvironmentId) =>
    runtime.atom(savedGroups.load(environmentId, SAVED_GROUPS_KEY)),
  );
  return {
    live: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label,
      tag: WS_METHODS.groupsSubscribe,
      idleTtlMs: 0,
      transform: keepGroups,
    }),
    savedAtom: Atom.family((environmentId: EnvironmentId) =>
      Atom.make((get) =>
        Option.getOrNull(AsyncResult.getOrElse(get(saved(environmentId)), Option.none)),
      ),
    ),
  };
}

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
  /** What was saved of a computer that has said nothing since the app opened. */
  readonly savedAtom: (environmentId: EnvironmentId) => Atom.Atom<GroupProjection | null>;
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
      const known = said ?? held.last.get(environmentId) ?? get(input.savedAtom(environmentId));
      if (known !== null && known !== "denied") next.set(environmentId, known);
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
