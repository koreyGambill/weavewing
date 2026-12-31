import type { EnvironmentId, Group, GroupProjection, ScopedThreadRef } from "@weave/contracts";
import { Atom } from "effect/reactivity";

import { scopedThreadKey } from "../environment/index.ts";
import { createArcReader } from "../goals/arcReader.ts";
import { groupKey } from "../goals/goalRequests.ts";
import { arcGoals, initiativesByThread, isLastKnown, openGoalsByThread } from "../goals/goals.ts";
import {
  arcAttention,
  NO_ATTENTION,
  threadActivities,
  type ArcAttention,
  type ThreadActivity,
} from "../goals/threadActivity.ts";
import { arrayElementsEqual } from "./entities.ts";
import type { EnvironmentThreadShell } from "./models.ts";

/** What a row reads of a goal its thread works on. */
export type ThreadGoal = Pick<Group, "id" | "status" | "statusReason">;
/** What a row reads of an arc its thread is in. */
export type ThreadArc = Pick<Group, "id" | "name" | "status"> & {
  /** How many of its goals are done. */
  readonly goals: { readonly done: number; readonly total: number };
};

/** An arc as a filter names it. */
export interface NamedArc {
  readonly name: string;
  /** Whether a thread is in it, so that filtering by it leaves something. */
  readonly hasThreads: boolean;
}

const NO_GOALS: readonly ThreadGoal[] = [];
const NO_ARCS: readonly ThreadArc[] = [];

/** Keeps the previous map, or its entries, wherever the next one says the same. */
function steadyMap<V>(
  previous: ReadonlyMap<string, V>,
  next: ReadonlyMap<string, V>,
  same: (left: V, right: V) => boolean,
): ReadonlyMap<string, V> {
  let changed = previous.size !== next.size;
  const steady = new Map<string, V>();
  for (const [key, value] of next) {
    const before = previous.get(key);
    if (before !== undefined && same(before, value)) steady.set(key, before);
    else {
      steady.set(key, value);
      changed = true;
    }
  }
  return changed ? steady : previous;
}

const sameList =
  <T>(same: (left: T, right: T) => boolean) =>
  (left: readonly T[], right: readonly T[]) =>
    left.length === right.length && left.every((item, index) => same(item, right[index]!));

const sameGoal = (left: ThreadGoal, right: ThreadGoal) =>
  left.id === right.id &&
  left.status === right.status &&
  left.statusReason === right.statusReason &&
  isLastKnown(left) === isLastKnown(right);
const sameArc = (left: ThreadArc, right: ThreadArc) =>
  left.id === right.id &&
  left.status === right.status &&
  left.name === right.name &&
  left.goals.done === right.goals.done &&
  left.goals.total === right.goals.total &&
  isLastKnown(left) === isLastKnown(right);

/** Each thread's arcs with how far they are, counted once per arc. */
function arcsByThread(projection: GroupProjection): ReadonlyMap<string, readonly ThreadArc[]> {
  const counted = new Map<string, ThreadArc>();
  const count = (arc: Group) => {
    const known = counted.get(arc.id);
    if (known) return known;
    const { done, total } = arcGoals(projection.groups, arc);
    const next = { ...arc, goals: { done, total } };
    counted.set(arc.id, next);
    return next;
  };
  return new Map(
    [...initiativesByThread(projection)].map(([thread, arcs]) => [thread, arcs.map(count)]),
  );
}

/**
 * What rows and headings read about threads and arcs. Each result stays the same object until what
 * it says changes, so editing one goal's note, or a turn streaming, wakes no row.
 */
export function createThreadStandingAtoms(input: {
  /** Every thread, held through streaming ticks. */
  readonly threadShellsAtom: Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>;
  readonly liveEnvironmentIdsAtom: Atom.Atom<ReadonlySet<EnvironmentId>>;
  readonly projectionsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, GroupProjection>>;
  readonly waitingCardsEnvironmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>;
}) {
  const steady = <V>(
    label: string,
    read: (get: Atom.AtomContext) => ReadonlyMap<string, V>,
    same: (left: V, right: V) => boolean,
  ) => {
    let previous: ReadonlyMap<string, V> = new Map();
    return Atom.make((get) => (previous = steadyMap(previous, read(get), same))).pipe(
      Atom.withLabel(label),
    );
  };
  const byThread = <V>(
    select: (projection: GroupProjection) => ReadonlyMap<string, readonly V[]>,
  ) => {
    return (get: Atom.AtomContext) => {
      const merged = new Map<string, readonly V[]>();
      for (const projection of get(input.projectionsAtom).values())
        for (const [key, values] of select(projection))
          merged.set(key, [...(merged.get(key) ?? []), ...values]);
      return merged;
    };
  };

  const activitiesAtom = steady<ThreadActivity>(
    "thread-activities",
    (get) => threadActivities(get(input.threadShellsAtom), get(input.liveEnvironmentIdsAtom)),
    Object.is,
  );
  const goalsAtom = steady<readonly ThreadGoal[]>(
    "thread-open-goals",
    byThread(openGoalsByThread),
    sameList(sameGoal),
  );
  const arcsAtom = steady<readonly ThreadArc[]>(
    "thread-arcs",
    byThread(arcsByThread),
    sameList(sameArc),
  );
  // For filters: they wake for a name or a membership, and not when an arc's goals move on.
  const namedArcsAtom = steady<NamedArc>(
    "named-arcs",
    (get) => {
      const named = new Map<string, NamedArc>();
      for (const [environmentId, projection] of get(input.projectionsAtom)) {
        const taken = new Set([...initiativesByThread(projection).values()].flat());
        for (const group of projection.groups)
          if (group.kind === "initiative" && group.status !== "done" && group.status !== "dropped")
            named.set(groupKey(environmentId, group.id), {
              name: group.name,
              hasThreads: taken.has(group),
            });
      }
      return named;
    },
    (left, right) => left.name === right.name && left.hasThreads === right.hasThreads,
  );
  const arcKeysByThreadAtom = steady<readonly string[]>(
    "thread-arc-keys",
    (get) => {
      const keys = new Map<string, readonly string[]>();
      for (const [environmentId, projection] of get(input.projectionsAtom))
        for (const [thread, arcs] of initiativesByThread(projection))
          keys.set(thread, [
            ...(keys.get(thread) ?? []),
            ...arcs
              .filter(({ status }) => status !== "dropped")
              .map(({ id }) => groupKey(environmentId, id)),
          ]);
      return keys;
    },
    sameList(Object.is),
  );
  const answeringAtom = steady<true>(
    "environments-with-arcs",
    (get) => new Map([...get(input.projectionsAtom).keys()].map((id) => [id, true])),
    Object.is,
  );
  const readAttention = createArcReader(
    ({ projection, environmentId, arc, threads, scope, known }) =>
      arcAttention(projection, environmentId, arc, threads, scope, known),
  );
  const attentionAtom = steady<ArcAttention>(
    "arc-attention",
    (get) => {
      const asks = readAttention(
        Array.from(get(input.projectionsAtom), ([environmentId, projection]) => ({
          environmentId,
          projection,
        })),
        get(input.threadShellsAtom),
        {
          live: get(input.liveEnvironmentIdsAtom),
          questionsOn: get(input.waitingCardsEnvironmentIdsAtom),
        },
      );
      return new Map([...asks].filter(([, attention]) => attention !== NO_ATTENTION));
    },
    (left, right) =>
      arrayElementsEqual(left.needsYou, right.needsYou) &&
      arrayElementsEqual(left.blocked, right.blocked) &&
      left.stop?.at === right.stop?.at,
  );

  const point = <V, D>(source: Atom.Atom<ReadonlyMap<string, V>>, absent: D) =>
    Atom.family((key: string) => Atom.make((get): V | D => get(source).get(key) ?? absent));
  // One result for a set of keys, so a heading wakes only for what its own threads or arcs say.
  const among = <V>(source: Atom.Atom<ReadonlyMap<string, V>>) => {
    const family = Atom.family((joined: string) => {
      const keys = JSON.parse(joined) as readonly string[];
      let previous: ReadonlyMap<string, V> = new Map();
      return Atom.make((get) => {
        const all = get(source);
        const next = new Map<string, V>();
        for (const key of keys) {
          const value = all.get(key);
          if (value !== undefined) next.set(key, value);
        }
        return (previous = steadyMap(previous, next, Object.is));
      });
    });
    return (keys: Iterable<string>) => family(JSON.stringify([...new Set(keys)].sort()));
  };
  const activity = point(activitiesAtom, undefined);
  const goals = point(goalsAtom, NO_GOALS);
  const arcs = point(arcsAtom, NO_ARCS);
  const attention = point(attentionAtom, NO_ATTENTION);
  return {
    /** Every thread's, for a view that shows them all. */
    activitiesAtom,
    /** Every open arc by its key. */
    namedArcsAtom,
    /** The keys of each thread's open arcs. */
    arcKeysByThreadAtom,
    /** The computers whose arcs are known. */
    answeringAtom,
    /** Those of the threads, or arcs, with these keys. */
    activitiesAmong: among(activitiesAtom),
    goalsAmong: among(goalsAtom),
    attentionAmong: among(attentionAtom),
    activityAtom: (thread: ScopedThreadRef) => activity(scopedThreadKey(thread)),
    openGoalsAtom: (thread: ScopedThreadRef) => goals(scopedThreadKey(thread)),
    arcsAtom: (thread: ScopedThreadRef) => arcs(scopedThreadKey(thread)),
    arcAttentionAtom: (environmentId: EnvironmentId, arcId: string) =>
      attention(arcKey(environmentId, arcId)),
  };
}

/** The key of an arc in the attention map. */
export const arcKey = groupKey;
