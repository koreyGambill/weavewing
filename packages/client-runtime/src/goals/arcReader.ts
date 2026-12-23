import type { EnvironmentId, Group, GroupProjection, ScopedThreadRef } from "@weave/contracts";

import { scopedThreadKey } from "../environment/index.ts";
import { arrayElementsEqual } from "../state/entities.ts";
import type { EnvironmentThreadShell } from "../state/models.ts";
import { threadFamily, threadIndex } from "./goalBrief.ts";
import {
  goalRequestIndex,
  groupKey,
  type GoalRequestIndex,
  type GoalRequestScope,
} from "./goalRequests.ts";
import { goalLinkedThreads, initiativeGoalTree } from "./goals.ts";
import { knownGroups } from "./threadActivity.ts";

/** One computer's groups. */
export interface ArcSource {
  readonly environmentId: EnvironmentId;
  readonly projection: GroupProjection;
  /** What the reader names the computer by, where it names it. */
  readonly label?: string | undefined;
}

/** All that is worked out about an arc may depend on. */
export interface ArcInput extends ArcSource {
  readonly arc: Group;
  /** The threads that can say something about this arc, in the order of the whole list. */
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly scope: GoalRequestScope;
  /** Every group of every source, by `groupKey`. */
  readonly known: ReadonlySet<string>;
}

interface ArcOutline {
  readonly arc: Group;
  /** The arc and all its goals, by `groupKey`. */
  readonly groups: ReadonlySet<string>;
  readonly links: ReadonlyArray<ScopedThreadRef>;
}

function arcOutlines({ environmentId, projection }: ArcSource): ReadonlyArray<ArcOutline> {
  return projection.groups
    .filter(({ kind }) => kind === "initiative")
    .sort((a, b) => a.order - b.order)
    .map((arc) => ({
      arc,
      groups: new Set(
        [arc, ...initiativeGoalTree(projection.groups, arc).map(({ goal }) => goal)].map(({ id }) =>
          groupKey(environmentId, id),
        ),
      ),
      links: goalLinkedThreads(projection, arc),
    }));
}

/** The arc's linked threads with every helper under them, and the threads that ask about it. */
function arcThreads(
  { groups, links }: ArcOutline,
  threads: ReadonlyArray<EnvironmentThreadShell>,
  places: ReadonlyMap<unknown, number>,
  requests: GoalRequestIndex,
) {
  const index = threadIndex(threads);
  const keys = new Set([
    ...links.flatMap((link) => [...threadFamily(link, index).keys()]),
    ...[...requests.byGroup].flatMap(([group, asked]) =>
      groups.has(group) ? asked.map(({ thread }) => scopedThreadKey(thread)) : [],
    ),
  ]);
  return [...keys]
    .flatMap((key) => (index.shells.get(key) as EnvironmentThreadShell | undefined) ?? [])
    .sort((a, b) => places.get(a)! - places.get(b)!);
}

const sameInput = (a: ArcInput, b: ArcInput) =>
  a.projection === b.projection &&
  a.label === b.label &&
  a.known === b.known &&
  a.scope.live === b.scope.live &&
  a.scope.questionsOn === b.scope.questionsOn &&
  arrayElementsEqual(a.threads, b.threads);

/**
 * Works something out for every arc, by `groupKey`, each computer's arcs in their order. An arc
 * that would be read from the same objects as last time keeps its result, so a thread's update
 * costs only the arcs it says something about. `read` must use nothing but its input.
 */
export function createArcReader<R>(read: (input: ArcInput) => R) {
  let previous: ReadonlyArray<ArcSource> = [];
  let known: ReadonlySet<string> = new Set();
  let outlines: ReadonlyArray<ReadonlyArray<ArcOutline>> = [];
  let kept: ReadonlyMap<string, { readonly input: ArcInput; readonly result: R }> = new Map();
  return (
    sources: ReadonlyArray<ArcSource>,
    threads: ReadonlyArray<EnvironmentThreadShell>,
    scope: GoalRequestScope,
  ): ReadonlyMap<string, R> => {
    const sameGroups =
      sources.length === previous.length &&
      sources.every(
        ({ environmentId, projection }, at) =>
          environmentId === previous[at]!.environmentId && projection === previous[at]!.projection,
      );
    if (!sameGroups) {
      known = knownGroups(
        new Map(sources.map(({ environmentId, projection }) => [environmentId, projection])),
      );
      outlines = sources.map(arcOutlines);
    }
    previous = sources;
    const requests = goalRequestIndex(threads, scope);
    const places = new Map(threads.map((thread, place) => [thread, place]));
    const current = new Map<string, { readonly input: ArcInput; readonly result: R }>();
    for (const [at, source] of sources.entries())
      for (const outline of outlines[at]!) {
        const key = groupKey(source.environmentId, outline.arc.id);
        const input: ArcInput = {
          ...source,
          arc: outline.arc,
          threads: arcThreads(outline, threads, places, requests),
          scope,
          known,
        };
        const before = kept.get(key);
        current.set(
          key,
          before && sameInput(before.input, input) ? before : { input, result: read(input) },
        );
      }
    kept = current;
    return new Map([...current].map(([key, { result }]) => [key, result]));
  };
}
