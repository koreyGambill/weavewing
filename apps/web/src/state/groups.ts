import {
  AuthOrchestrationReadScope,
  WS_METHODS,
  type EnvironmentId,
  type GroupProjection,
} from "@weave/contracts";
import { knownGroups } from "@weave/client-runtime/thread-activity";
import { createGroupEnvironmentAtoms } from "@weave/client-runtime/state/groups";
import { createEnvironmentRpcSubscriptionAtomFamily } from "@weave/client-runtime/state/runtime";
import { AsyncResult, Atom } from "effect/reactivity";
import { connectionAtomRuntime } from "../connection/runtime";
import { environmentSummaries } from "./presentation";
import { environmentSession, sessionHasScope } from "./session";

export const groupEnvironment = createGroupEnvironmentAtoms(connectionAtomRuntime);

const groupsLive = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-groups",
  tag: WS_METHODS.groupsSubscribe,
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
