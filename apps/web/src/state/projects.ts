import { createEnvironmentProjectAtoms } from "@weave/client-runtime/state/projects";
import { createProjectEnvironmentAtoms } from "@weave/client-runtime/state/projects";
import { createEnvironmentRpcQueryAtomFamily } from "@weave/client-runtime/state/runtime";
import { type EnvironmentId, WS_METHODS } from "@weave/contracts";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { environmentShell, environmentSnapshotAtom, expectsPrimaryEnvironment } from "./shell";
import { parseScopedProjectKey } from "@weave/client-runtime/environment";
import { AVAILABLE_CONNECTION_STATE } from "@weave/client-runtime/connection";
import { AsyncResult, Atom } from "effect/reactivity";
import { isRefusedAtom } from "./localSignIns";
import { serverEnvironment } from "./server";

/** The projects of a machine, or none when its server refused the saved ones. */
const shownSnapshotAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) =>
    get(isRefusedAtom(environmentId)) ? null : get(environmentSnapshotAtom(environmentId)),
  ).pipe(Atom.withLabel(`web-shown-project-snapshot:${environmentId}`)),
);
export const environmentProjects = createEnvironmentProjectAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  snapshotAtom: shownSnapshotAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
});
export const projectEnvironment = createProjectEnvironmentAtoms(connectionAtomRuntime, {
  projectAtom: environmentProjects.projectAtom,
});
export const projectContentSearch = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:projects:search-contents",
  tag: WS_METHODS.projectsSearchContents,
  staleTimeMs: 5_000,
  idleTtlMs: 60_000,
});

export const defaultProjectFallbackReadyAtom = Atom.family((projectKey: string | null) =>
  Atom.make((get) => {
    const remembered = projectKey === null ? null : parseScopedProjectKey(projectKey);
    if (!remembered) return true;
    const catalog = get(environmentCatalog.catalogValueAtom);
    if (!catalog.isReady) return false;
    if (
      expectsPrimaryEnvironment() &&
      !Array.from(catalog.entries.values()).some(
        (entry) => entry.target._tag === "PrimaryConnectionTarget",
      )
    )
      return false;
    const entry = catalog.entries.get(remembered.environmentId);
    if (!entry?.enabled || entry.unsupportedReason !== undefined) return true;
    if (get(environmentShell.statusAtom(remembered.environmentId)) === "live") return true;
    const connection = AsyncResult.getOrElse(
      get(environmentCatalog.stateAtom(remembered.environmentId)),
      () => AVAILABLE_CONNECTION_STATE,
    );
    return (
      connection.phase === "offline" ||
      connection.phase === "blocked" ||
      (connection.phase === "backoff" && connection.attempt > 2)
    );
  }).pipe(Atom.withLabel(`web-default-project-fallback-ready:${projectKey}`)),
);
