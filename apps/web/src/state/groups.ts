import {
  AuthOrchestrationReadScope,
  type EnvironmentId,
  type GroupProjection,
} from "@weave/contracts";
import { keepLastKnownGroups } from "@weave/client-runtime/goals";
import { enabledEnvironmentIds } from "@weave/client-runtime/state/connections";
import { sessionDeniesScope } from "@weave/client-runtime/state/session";
import { AVAILABLE_CONNECTION_STATE } from "@weave/client-runtime/connection";
import { knownGroups } from "@weave/client-runtime/thread-activity";
import {
  createGroupEnvironmentAtoms,
  createGroupListAtoms,
} from "@weave/client-runtime/state/groups";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { environmentSummaries } from "./presentation";
import { isRefusedAtom } from "./localSignIns";
import { environmentSession, sessionHasScope } from "./session";
import { environmentShell } from "./shell";

export const groupEnvironment = createGroupEnvironmentAtoms(connectionAtomRuntime);

const groupsLive = createGroupListAtoms(connectionAtomRuntime);

export const groupReadStateAtom = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make((get) => {
    if (environmentId === null) return { kind: "idle" as const };
    const session = get(environmentSession.sessionStateAtom(environmentId));
    if (session._tag === "Initial") return { kind: "loading" as const };
    if (!sessionHasScope(session, AuthOrchestrationReadScope)) return { kind: "denied" as const };
    return { kind: "readable" as const, result: get(groupsLive(environmentId)) };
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

/** What an earlier run saved of a computer's folders and arcs, until that computer refuses once. */
const savedGroupsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): GroupProjection | "refused" | null => {
    const before = Option.getOrNull(get.self<GroupProjection | "refused" | null>());
    if (before === "refused") return "refused";
    const session = get(environmentSession.sessionStateAtom(environmentId));
    if (sessionDeniesScope(session, AuthOrchestrationReadScope)) return "refused";
    const saved = get(environmentShell.stateValueAtom(environmentId)).savedGroups ?? null;
    // A computer registered again reads the same copy anew.
    return before !== null && before.sequence === saved?.sequence ? before : saved;
  }),
);

/** Whether the first try to reach the computer is still going on. */
const isStartingAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const state = AsyncResult.getOrElse(
      get(environmentCatalog.stateAtom(environmentId)),
      () => AVAILABLE_CONNECTION_STATE,
    );
    return state.lastFailure === null && state.phase !== "offline" && state.phase !== "blocked";
  }),
);

/**
 * Those of the sidebar, which keeps the last known groups of a computer that stops answering, so its
 * rows stay where they are over a short interruption, and starts with those of the earlier run, so
 * no row moves when the first answer says the same. Those look as ever unless the computer cannot be
 * reached. Until access is refused.
 */
export const sidebarGroupProjectionsAtom = Atom.make((get) => {
  const before = new Map(
    Option.getOrElse(get.self<ReadonlyMap<EnvironmentId, GroupProjection>>(), () => new Map()),
  );
  const connected = get(environmentSummaries.connectedEnvironmentIdsAtom);
  const now = [...enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))].map((id) => {
    const session = get(environmentSession.sessionStateAtom(id));
    const saved = get(savedGroupsAtom(id));
    if (sessionDeniesScope(session, AuthOrchestrationReadScope) || get(isRefusedAtom(id)))
      return [id, "refused"] as const;
    if (saved !== null && saved !== "refused" && !before.has(id)) before.set(id, saved);
    const state = connected.includes(id) ? get(groupReadStateAtom(id)) : null;
    const answer = state?.kind === "readable" ? state.result : null;
    if (answer?._tag === "Success") return [id, answer.value] as const;
    const starting = before.get(id) === saved && answer?._tag !== "Failure";
    return [id, starting && get(isStartingAtom(id)) ? "starting" : null] as const;
  });
  return keepLastKnownGroups(before, now);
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
