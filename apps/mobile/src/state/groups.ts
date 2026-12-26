import { useAtomValue } from "@effect/atom-react";
import { enabledEnvironmentIds } from "@weave/client-runtime/state/connections";
import { createArcHistoryAtoms } from "@weave/client-runtime/state/arc-history";
import { createGroupListAtoms } from "@weave/client-runtime/state/groups";
import {
  AuthOrchestrationReadScope,
  type EnvironmentId,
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

// One subscription per environment, shared by every thread screen that reads it.
const groupProjectionLive = createGroupListAtoms(connectionAtomRuntime);

/** An environment's initiatives, goals and memberships, or null until it is readable. */
export function useGroupProjection(environmentId: EnvironmentId) {
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  return useEnvironmentQuery(canRead ? groupProjectionLive(environmentId) : null).data;
}

/** Every readable environment's groups, for what a list says about its threads. */
export const groupProjectionsAtom = Atom.make((get) => {
  const projections = new Map<EnvironmentId, GroupProjection>();
  for (const environmentId of get(connectedEnvironmentIdsAtom)) {
    const session = get(environmentSession.sessionStateAtom(environmentId));
    if (!sessionHasScope(session, AuthOrchestrationReadScope)) continue;
    const projection = Option.getOrNull(AsyncResult.value(get(groupProjectionLive(environmentId))));
    if (projection !== null) projections.set(environmentId, projection);
  }
  return projections;
}).pipe(Atom.withLabel("mobile:group-projections"));

// An open timeline reads again when its arc or one of the arc's goals changes.
const groupHistory = createArcHistoryAtoms(connectionAtomRuntime, groupProjectionLive);

/** The newest page of an arc's recorded changes, or null until it is readable. */
export function useGroupHistory(environmentId: EnvironmentId, initiativeId: GroupId) {
  const canRead = useAtomValue(groupHistory.permissionAtom(environmentId));
  return useEnvironmentQuery(
    canRead ? groupHistory({ environmentId, input: { initiativeId, limit: 100 } }) : null,
  ).data;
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
