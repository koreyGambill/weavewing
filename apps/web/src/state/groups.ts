import {
  AuthOrchestrationReadScope,
  WS_METHODS,
  type EnvironmentId,
  type GroupProjection,
} from "@weave/contracts";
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
});

export const groupProjectionsAtom = Atom.make((get) => {
  const result = new Map<EnvironmentId, GroupProjection>();
  for (const environmentId of get(environmentSummaries.connectedEnvironmentIdsAtom)) {
    if (
      !sessionHasScope(
        get(environmentSession.sessionStateAtom(environmentId)),
        AuthOrchestrationReadScope,
      )
    )
      continue;
    const snapshot = AsyncResult.getOrElse(
      get(groupsLive({ environmentId, input: {} })),
      () => null,
    );
    if (snapshot !== null) result.set(environmentId, snapshot);
  }
  return result;
});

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
