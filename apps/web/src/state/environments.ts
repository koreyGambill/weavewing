import { useAtomValue } from "@effect/atom-react";
import {
  connectionCatalogDisplayUrl,
  type EnvironmentPresentation as BaseEnvironmentPresentation,
} from "@weave/client-runtime/connection";
import type { EnvironmentId } from "@weave/contracts";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  environmentPresentations,
  environmentSummaries,
  useEnvironmentPresentation,
} from "./presentation";
import { primaryEnvironmentIdAtom } from "./primaryEnvironment";
import { usePreparedConnection } from "./session";

export interface EnvironmentPresentation extends BaseEnvironmentPresentation {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly displayUrl: string | null;
}

function projectEnvironmentPresentation(
  environmentId: EnvironmentId,
  presentation: BaseEnvironmentPresentation,
): EnvironmentPresentation {
  return {
    ...presentation,
    environmentId,
    label: presentation.entry.target.label,
    displayUrl: connectionCatalogDisplayUrl(presentation.entry),
  };
}

export function useEnvironments() {
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const networkStatus = useAtomValue(environmentCatalog.networkStatusValueAtom);
  const presentationById = useAtomValue(environmentPresentations.presentationsAtom);

  const environments = [...presentationById.entries()].map(([environmentId, presentation]) =>
    projectEnvironmentPresentation(environmentId, presentation),
  );

  return {
    isReady: catalog.isReady,
    networkStatus,
    environments,
    presentationById,
  };
}

/** Every saved server, whether or not its presentation has loaded, and whether the catalog has. */
export function useCatalogEnvironmentIds() {
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  return { ids: [...catalog.entries.keys()], ready: catalog.isReady };
}

const lastSeenAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): { readonly label: string; readonly missing: boolean } | null => {
    const { entries, isReady } = get(environmentCatalog.catalogValueAtom);
    const entry = entries.get(environmentId);
    if (entry !== undefined) return { label: entry.target.label, missing: false };
    const seen = Option.flatten(
      get
        .self<{ readonly label: string; readonly missing: boolean } | null>()
        .pipe(Option.map(Option.fromNullishOr)),
    );
    return Option.isNone(seen) ? null : { label: seen.value.label, missing: isReady };
  }).pipe(Atom.keepAlive, Atom.withLabel(`web-environment-last-seen:${environmentId}`)),
);

/**
 * The name of an environment that has left the list since a thread of it was opened, as WSL does
 * when it cannot start. Null for one that is listed, or that this page has not seen yet.
 */
export function useMissingEnvironmentLabel(environmentId: EnvironmentId): string | null {
  return useAtomValue(lastSeenAtom(environmentId), (seen) =>
    seen?.missing === true ? seen.label : null,
  );
}

/** Provider statuses change on every push, so they live apart from the presentations. */
export function useEnvironmentProviders() {
  return useAtomValue(environmentPresentations.providersByEnvironmentAtom);
}

export function readEnvironmentProviders(environmentId: EnvironmentId) {
  return appAtomRegistry
    .get(environmentPresentations.providersByEnvironmentAtom)
    .get(environmentId);
}

export function usePrimaryEnvironmentId(): EnvironmentId | null {
  return useAtomValue(primaryEnvironmentIdAtom);
}

export function readPrimaryEnvironmentId(): EnvironmentId | null {
  return appAtomRegistry.get(primaryEnvironmentIdAtom);
}

/** The environment's state now, for handlers that should not re-render on every change. */
export function readEnvironment(environmentId: EnvironmentId): EnvironmentPresentation | null {
  const presentation = appAtomRegistry
    .get(environmentPresentations.presentationsAtom)
    .get(environmentId);
  return presentation ? projectEnvironmentPresentation(environmentId, presentation) : null;
}

/** Every environment, for derived atoms that narrow it to what a component shows. */
export const environmentsAtom = Atom.map(environmentPresentations.presentationsAtom, (byId) =>
  [...byId.entries()].map(([environmentId, presentation]) =>
    projectEnvironmentPresentation(environmentId, presentation),
  ),
);

/** Every environment now, for handlers that should not re-render on every change. */
export function readEnvironments(): EnvironmentPresentation[] {
  return [...appAtomRegistry.get(environmentPresentations.presentationsAtom).entries()].map(
    ([environmentId, presentation]) => projectEnvironmentPresentation(environmentId, presentation),
  );
}

export function useEnvironment(
  environmentId: EnvironmentId | null,
): EnvironmentPresentation | null {
  const { presentation } = useEnvironmentPresentation(environmentId);
  return environmentId === null || presentation === null
    ? null
    : projectEnvironmentPresentation(environmentId, presentation);
}

export function environmentConnected(environment: EnvironmentPresentation | null): boolean {
  return environment?.entry.enabled === true && environment.connection.phase === "connected";
}

export function usePrimaryEnvironment(): EnvironmentPresentation | null {
  return useEnvironment(usePrimaryEnvironmentId());
}

export function useEnvironmentHttpBaseUrl(environmentId: EnvironmentId | null): string | null {
  const prepared = usePreparedConnection(environmentId);
  return Option.isSome(prepared) ? prepared.value.httpBaseUrl : null;
}

export function useEnvironmentIdentities() {
  return useAtomValue(environmentSummaries.identitiesAtom);
}

export function usePullRequestsSupported() {
  return useAtomValue(environmentSummaries.pullRequestsSupportedAtom);
}

export function useEnvironmentMachines() {
  return useAtomValue(environmentSummaries.machineByIdAtom);
}

export function useConnectedEnvironmentIds() {
  return useAtomValue(environmentSummaries.connectedEnvironmentIdsAtom);
}
