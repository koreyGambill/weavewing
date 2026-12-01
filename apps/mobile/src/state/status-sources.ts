import { AuthOrchestrationReadScope, WS_METHODS, type EnvironmentId } from "@t3tools/contracts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import {
  removableStatusSource,
  statusSourceHostReady,
  type StatusSourceHostState,
} from "../features/status-sources/statusSources.logic";
import { appAtomRegistry } from "./atom-registry";
import { environmentPresentations } from "./presentation";
import { readEnvironmentScope } from "./session";

/** An environment's status sources, pushed again whenever one changes; dropped once unread. */
const statusSources = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "mobile-status-sources:subscribe",
  tag: WS_METHODS.statusSourcesSubscribe,
  idleTtlMs: 0,
});

/** The status sources of several environments, keyed by their ids joined with newlines. */
export const statusSourcesForEnvironments = Atom.family((key: string) =>
  Atom.make((get) =>
    key === ""
      ? []
      : (key.split("\n") as EnvironmentId[]).map((environmentId) =>
          get(statusSources({ environmentId, input: {} })),
        ),
  ).pipe(Atom.withLabel(`mobile-status-sources:${key}`)),
);

/**
 * Saves a source's settings. A command source also needs terminal operate, so read
 * `permissionAtom(environmentId, { kind })` with the source's kind.
 */
export const upsertStatusSource = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mobile-status-sources:upsert",
  tag: WS_METHODS.statusSourcesUpsert,
});

export const deleteStatusSource = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mobile-status-sources:delete",
  tag: WS_METHODS.statusSourcesDelete,
});

/**
 * The environments, of ids joined with newlines, where this session may add an HTTP health or
 * Wing status source.
 */
export const statusSourceAddPermissions = Atom.family((key: string) =>
  Atom.make(
    (get) =>
      new Set(
        key === ""
          ? []
          : (key.split("\n") as EnvironmentId[]).filter((environmentId) =>
              get(upsertStatusSource.permissionAtom(environmentId, { kind: "http-health" })),
            ),
      ),
  ).pipe(Atom.withLabel(`mobile-status-sources:add-permissions:${key}`)),
);

function readStatusSourceHost(environmentId: EnvironmentId): StatusSourceHostState {
  const presentation = appAtomRegistry
    .get(environmentPresentations.presentationsAtom)
    .get(environmentId);
  return {
    connected: presentation?.connection.phase === "connected",
    supported: presentation?.serverConfig?.environment.capabilities.statusSources === true,
    permitted: readEnvironmentScope(environmentId, AuthOrchestrationReadScope),
  };
}

/** Whether the environment can take a status source change as of now, not as of the last render. */
export function readStatusSourceHostReady(environmentId: EnvironmentId): boolean {
  return statusSourceHostReady(readStatusSourceHost(environmentId));
}

/**
 * The environment's own source with `sourceId` as this client holds it now, or null once the
 * host is unavailable or the row is gone or only mirrored.
 */
export function readRemovableStatusSource(environmentId: EnvironmentId, sourceId: string) {
  return removableStatusSource(
    readStatusSourceHost(environmentId),
    appAtomRegistry.get(statusSources({ environmentId, input: {} })),
    sourceId,
  );
}
