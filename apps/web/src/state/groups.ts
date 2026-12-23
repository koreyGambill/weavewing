import { AuthOrchestrationReadScope, WS_METHODS, type EnvironmentId } from "@weave/contracts";
import { knownGroups } from "@weave/client-runtime/thread-activity";
import { enabledEnvironmentIds } from "@weave/client-runtime/state/connections";
import {
  createGroupEnvironmentAtoms,
  createLastKnownGroupsAtom,
} from "@weave/client-runtime/state/groups";
import { createEnvironmentRpcSubscriptionAtomFamily } from "@weave/client-runtime/state/runtime";
import { sessionDeniesScope } from "@weave/client-runtime/state/session";
import { AsyncResult, Atom } from "effect/reactivity";
import { environmentCatalog } from "../connection/catalog";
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

/** Every group of the known computers, to tell which one a question is about. */
export const knownGroupsAtom = Atom.make((get) => knownGroups(get(groupProjectionsAtom)));

/** The arcs, folders and goals of each computer; those of one that is offline are its last known. */
export const groupProjectionsAtom = createLastKnownGroupsAtom({
  enabledEnvironmentIdsAtom: Atom.make((get) => [
    ...enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom)),
  ]),
  read: (get, environmentId) => {
    const session = get(environmentSession.sessionStateAtom(environmentId));
    if (sessionDeniesScope(session, AuthOrchestrationReadScope)) return "denied";
    if (!get(environmentSummaries.connectedEnvironmentIdsAtom).includes(environmentId)) return null;
    const state = get(groupReadStateAtom(environmentId));
    return state.kind === "readable" ? AsyncResult.getOrElse(state.result, () => null) : null;
  },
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
