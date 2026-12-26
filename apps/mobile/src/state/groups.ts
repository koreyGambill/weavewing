import { useAtomValue } from "@effect/atom-react";
import { decisionSourcesVersion } from "@weave/client-runtime/goals";
import { enabledEnvironmentIds } from "@weave/client-runtime/state/connections";
import { createGroupEnvironmentAtoms } from "@weave/client-runtime/state/groups";
import {
  createEnvironmentGuardedRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@weave/client-runtime/state/runtime";
import {
  AuthOrchestrationReadScope,
  WS_METHODS,
  type EnvironmentId,
  type Group,
  type GroupId,
  type GroupProjection,
} from "@weave/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironmentQuery } from "./query";
import { connectedEnvironmentIdsAtom } from "./presentation";
import { environmentSession, sessionHasScope, useEnvironmentScope } from "./session";
import { environmentShell } from "./shell";
import { environmentThreadShells } from "./threads";

/** Changes to goals, each on the goal's own computer. */
export const groupEnvironment = createGroupEnvironmentAtoms(connectionAtomRuntime);

// One subscription per environment, shared by every thread screen that reads it.
const groupProjectionLive = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "mobile:groups:projection",
  tag: WS_METHODS.groupsSubscribe,
  idleTtlMs: 0,
});

/** An environment's initiatives, goals and memberships, or null until it is readable. */
export function useGroupProjection(environmentId: EnvironmentId) {
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  return useEnvironmentQuery(canRead ? groupProjectionLive({ environmentId, input: {} }) : null)
    .data;
}

/** Every readable environment's groups, for what a list says about its threads. */
export const groupProjectionsAtom = Atom.make((get) => {
  const projections = new Map<EnvironmentId, GroupProjection>();
  for (const environmentId of get(connectedEnvironmentIdsAtom)) {
    const session = get(environmentSession.sessionStateAtom(environmentId));
    if (!sessionHasScope(session, AuthOrchestrationReadScope)) continue;
    const projection = Option.getOrNull(
      AsyncResult.value(get(groupProjectionLive({ environmentId, input: {} }))),
    );
    if (projection !== null) projections.set(environmentId, projection);
  }
  return projections;
}).pipe(Atom.withLabel("mobile:group-projections"));

const groupHistory = createEnvironmentGuardedRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:groups:history",
  tag: WS_METHODS.groupsHistory,
  staleTimeMs: 0,
  idleTtlMs: 0,
  // An open timeline reads again when an arc or goal changes.
  refreshTrigger: ({ environmentId }) => groupProjectionLive({ environmentId, input: {} }),
});

/** The newest page of an arc's recorded changes, or null until it is readable. */
export function useGroupHistory(environmentId: EnvironmentId, initiativeId: GroupId) {
  const canRead = useAtomValue(groupHistory.permissionAtom(environmentId));
  return useEnvironmentQuery(
    canRead ? groupHistory({ environmentId, input: { initiativeId, limit: 100 } }) : null,
  ).data;
}

const goalDecisionsVersionAtom = Atom.family((key: string) => {
  const [environmentId, goalId] = JSON.parse(key) as [EnvironmentId, string];
  return Atom.make((get) => {
    const projection = Option.getOrNull(
      AsyncResult.value(get(groupProjectionLive({ environmentId, input: {} }))),
    );
    const goal = projection?.groups.find(({ id }) => id === goalId);
    return goal
      ? decisionSourcesVersion(goal, (ref) => get(environmentThreadShells.threadShellAtom(ref)))
      : "";
  });
});

const goalDecisionSources = createEnvironmentGuardedRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:groups:goal-decision-sources",
  tag: WS_METHODS.groupsGoalDecisionSources,
  staleTimeMs: 0,
  idleTtlMs: 0,
  refreshTrigger: ({ environmentId, input }) =>
    goalDecisionsVersionAtom(JSON.stringify([environmentId, input.goalId])),
});

/** What stands behind a goal's decisions that agents recorded as the user's, once it is read. */
export function useGoalDecisionSources(environmentId: EnvironmentId, goal: Group) {
  const canRead = useAtomValue(goalDecisionSources.permissionAtom(environmentId));
  const reported = goal.decisions?.some(
    ({ decidedBy, recordedBy }) => decidedBy === "user" && recordedBy.kind !== "user",
  );
  return useEnvironmentQuery(
    canRead && reported ? goalDecisionSources({ environmentId, input: { goalId: goal.id } }) : null,
  ).data?.decisions;
}

/** Enabled environments whose thread shells reflect the server now; goal state trusts only these. */
export const liveShellEnvironmentIdsAtom = Atom.make((get) => {
  const next = new Set<EnvironmentId>();
  for (const environmentId of enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))) {
    if (get(environmentShell.statusAtom(environmentId)) === "live") next.add(environmentId);
  }
  const previous = get.self<ReadonlySet<EnvironmentId>>();
  return previous._tag === "Some" &&
    previous.value.size === next.size &&
    [...next].every((environmentId) => previous.value.has(environmentId))
    ? previous.value
    : next;
}).pipe(Atom.withLabel("mobile:live-shell-environment-ids"));

export function useLiveShellEnvironments() {
  return useAtomValue(liveShellEnvironmentIdsAtom);
}
