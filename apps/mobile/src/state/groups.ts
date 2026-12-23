import { useAtomValue } from "@effect/atom-react";
import { openGoalsOfThread } from "@weave/client-runtime/goals";
import { enabledEnvironmentIds } from "@weave/client-runtime/state/connections";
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
  type ThreadId,
} from "@weave/contracts";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironmentQuery } from "./query";
import { useEnvironmentScope } from "./session";
import { environmentShell } from "./shell";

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

const NO_GOALS: readonly Group[] = [];

/** The open goals a thread works on, which say whether it is blocked or paused. */
export function useOpenGoals(thread: { environmentId: EnvironmentId; id: ThreadId }) {
  const projection = useGroupProjection(thread.environmentId);
  return projection
    ? openGoalsOfThread(projection, { environmentId: thread.environmentId, threadId: thread.id })
    : NO_GOALS;
}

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

/** Enabled environments whose thread shells reflect the server now; goal state trusts only these. */
const liveShellEnvironmentIdsAtom = Atom.make((get) => {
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
