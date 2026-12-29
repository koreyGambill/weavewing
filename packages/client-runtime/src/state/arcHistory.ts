import {
  type EnvironmentId,
  type GroupHistoryInput,
  type GroupHistoryPage,
  type GroupId,
  type GroupProjection,
  WS_METHODS,
} from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { initiativeGoalTree } from "../goals/goals.ts";
import { createEnvironmentGuardedRpcQueryAtomFamily } from "./runtime.ts";

/** Each entry holds whole goals before and after, about 4 kB, and most changes add one entry. */
const NEWEST_ENTRIES = 10;

/**
 * An arc's newest entries, read again without loading what is held already: a few new ones are put
 * before those. Loads all of them when the new ones do not reach the held ones without a gap.
 */
export const readArcHistory = Effect.fn("readArcHistory")(function* <E, R>(
  input: GroupHistoryInput,
  held: Option.Option<GroupHistoryPage>,
  read: (input: GroupHistoryInput) => Effect.Effect<GroupHistoryPage, E, R>,
) {
  const { limit } = input;
  const before = Option.getOrUndefined(held);
  const [latest] = before?.entries ?? [];
  if (before === undefined || latest === undefined || limit === undefined) {
    return yield* read(input);
  }
  if (limit <= NEWEST_ENTRIES) return yield* read(input);
  const newest = yield* read({ ...input, limit: NEWEST_ENTRIES });
  const added = newest.entries.filter(({ sequence }) => sequence > latest.sequence);
  const known = newest.entries.slice(added.length);
  // Not when the history went back or changed, as after a restored database, or when goals now come
  // with or without their plans.
  const continues =
    newest.goalPlans === before.goalPlans &&
    known.length > 0 &&
    known.every(
      ({ sequence, occurredAt }, index) =>
        sequence === before.entries[index]?.sequence &&
        occurredAt === before.entries[index].occurredAt,
    );
  if (!continues) return yield* read(input);
  const entries = [...added, ...before.entries];
  const more = entries.length > limit || before.nextBeforeSequence !== null;
  const kept = entries.slice(0, limit);
  return {
    ...newest,
    entries: kept,
    nextBeforeSequence: more ? (kept.at(-1)?.sequence ?? null) : null,
  };
});

/** Says something new when an arc, one of its goals or a thread linked to them has changed. */
export function arcVersion(
  projection: GroupProjection | null,
  arcId: GroupId,
  /** Whether a report counts, which changes nothing else of its goal. */
  reports = false,
): string {
  const arc = projection?.groups.find(({ id }) => id === arcId);
  if (!projection || !arc) return "";
  const groups = [arc, ...initiativeGoalTree(projection.groups, arc).map(({ goal }) => goal)];
  if (reports) return groups.map(({ id, reportedSequence }) => `${id} ${reportedSequence}`).join();
  const ids = new Set(groups.map(({ id }) => id));
  const links = projection.memberships.filter(({ groupId }) => ids.has(groupId));
  return [
    projection.goalPlans ? "plans" : "",
    ...[...groups, ...links].map(({ id, updatedAt }) => `${id} ${updatedAt}`),
  ].join();
}

/** An arc's newest changes, read again whenever the arc changes, for a timeline left open. */
export function createArcHistoryAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  projectionAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<GroupProjection, unknown>>,
) {
  const version = Atom.family((key: string) => {
    const [environmentId, arcId, reports] = JSON.parse(key) as [EnvironmentId, GroupId, boolean];
    return Atom.make((get) =>
      arcVersion(
        AsyncResult.getOrElse(get(projectionAtom(environmentId)), () => null),
        arcId,
        reports,
      ),
    );
  });
  return createEnvironmentGuardedRpcQueryAtomFamily(runtime, {
    label: "groups:timeline",
    tag: WS_METHODS.groupsHistory,
    staleTimeMs: 0,
    idleTtlMs: 0,
    refreshTrigger: ({ environmentId, input }) =>
      version(
        JSON.stringify([environmentId, input.initiativeId, input.reportsSince !== undefined]),
      ),
    execute: readArcHistory,
  });
}
