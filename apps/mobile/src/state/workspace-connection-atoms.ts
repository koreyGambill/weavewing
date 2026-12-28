import type { EnvironmentPresentation, NetworkStatus } from "@weave/client-runtime/connection";
import type { EnvironmentCatalogState } from "@weave/client-runtime/state/connections";
import type { EnvironmentId } from "@weave/contracts";
import { createEnvironmentSummaryAtoms } from "@weave/client-runtime/state/presentation";
import { Atom } from "effect/reactivity";

import { projectWorkspaceConnectionState } from "./workspaceModel";

export function createWorkspaceConnectionAtoms(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly networkStatusValueAtom: Atom.Atom<NetworkStatus>;
  readonly presentationAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<EnvironmentPresentation | null>;
  readonly labelsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, string>>;
}) {
  const summaries = createEnvironmentSummaryAtoms(input);
  const environmentsAtom = Atom.make((get) => {
    const labels = get(input.labelsAtom);
    return get(summaries.environmentsAtom).map((environment) => {
      const environmentLabel = labels.get(environment.environmentId);
      return environmentLabel === undefined || environmentLabel === environment.environmentLabel
        ? environment
        : { ...environment, environmentLabel };
    });
  });
  const isReadyAtom = input.catalogValueAtom.pipe(Atom.map((catalog) => catalog.isReady));
  const stateAtom = Atom.make((get) =>
    projectWorkspaceConnectionState({
      isReady: get(isReadyAtom),
      networkStatus: get(input.networkStatusValueAtom),
      environments: get(environmentsAtom),
    }),
  ).pipe(Atom.withLabel("mobile:workspace-connection-state"));
  return { environmentsAtom, stateAtom, isReadyAtom };
}
