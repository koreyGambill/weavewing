import {
  AuthOrchestrationReadScope,
  WS_METHODS,
  type EnvironmentId,
  type GroupProjection,
} from "@weave/contracts";
import { keepLastKnownGroups } from "@weave/client-runtime/goals";
import { enabledEnvironmentIds } from "@weave/client-runtime/state/connections";
import { sessionDeniesScope } from "@weave/client-runtime/state/session";
import { knownGroups } from "@weave/client-runtime/thread-activity";
import { createGroupEnvironmentAtoms, fullGroupLists } from "@weave/client-runtime/state/groups";
import { createEnvironmentRpcSubscriptionAtomFamily } from "@weave/client-runtime/state/runtime";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { environmentSummaries } from "./presentation";
import { environmentSession, sessionHasScope } from "./session";

export const groupEnvironment = createGroupEnvironmentAtoms(connectionAtomRuntime);

const groupsLive = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-groups",
  tag: WS_METHODS.groupsSubscribe,
  transform: fullGroupLists,
  idleTtlMs: 0,
});

export const groupReadStateAtom = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make((get) => {
    if (environmentId === null) return { kind: "idle" as const };
    const session = get(environmentSession.sessionStateAtom(environmentId));
    if (session._tag === "Initial") return { kind: "loading" as const };
    if (!sessionHasScope(session, AuthOrchestrationReadScope)) return { kind: "denied" as const };
    return { kind: "readable" as const, result: get(groupsLive({ environmentId, input: {} })) };
  }),
);

export const groupProjectionQueryAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const state = get(groupReadStateAtom(environmentId));
    return state.kind === "readable" ? state.result : AsyncResult.initial(state.kind === "loading");
  }),
);

/** Every group of the connected computers, to tell which one a question is about. */
export const knownGroupsAtom = Atom.make((get) => knownGroups(get(groupProjectionsAtom)));

export const groupProjectionsAtom = Atom.make((get) => {
  const result = new Map<EnvironmentId, GroupProjection>();
  for (const environmentId of get(environmentSummaries.connectedEnvironmentIdsAtom)) {
    const state = get(groupReadStateAtom(environmentId));
    if (state.kind !== "readable") continue;
    const snapshot = AsyncResult.getOrElse(state.result, () => null);
    if (snapshot !== null) result.set(environmentId, snapshot);
  }
  return result;
});

/**
 * Those of the sidebar, which keeps the last known groups of a computer that stops answering, so its
 * rows stay where they are over a short interruption. Only in memory, and until access is refused.
 */
export const sidebarGroupProjectionsAtom = Atom.make((get) => {
  const before = get.self<ReadonlyMap<EnvironmentId, GroupProjection>>();
  const connected = get(environmentSummaries.connectedEnvironmentIdsAtom);
  const now = [...enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))].map((id) => {
    const session = get(environmentSession.sessionStateAtom(id));
    if (sessionDeniesScope(session, AuthOrchestrationReadScope)) return [id, "refused"] as const;
    const state = connected.includes(id) ? get(groupReadStateAtom(id)) : null;
    const answer = state?.kind === "readable" ? state.result : null;
    return [id, answer?._tag === "Success" ? answer.value : null] as const;
  });
  return keepLastKnownGroups(
    Option.getOrElse(before, () => new Map()),
    now,
  );
});

export const connectedGroupReadStatesAtom = Atom.make((get) =>
  get(environmentSummaries.connectedEnvironmentIdsAtom).map((environmentId) => ({
    environmentId,
    state: get(groupReadStateAtom(environmentId)),
  })),
);

export const writableGroupEnvironmentsAtom = Atom.make(
  (get) =>
    new Set(
      get(environmentSummaries.connectedEnvironmentIdsAtom).filter((id) =>
        get(groupEnvironment.dispatch.permissionAtom(id)),
      ),
    ),
);

export const importableGroupEnvironmentsAtom = Atom.make(
  (get) =>
    new Set(
      get(environmentSummaries.connectedEnvironmentIdsAtom).filter((id) =>
        get(groupEnvironment.importGroups.permissionAtom(id)),
      ),
    ),
);
