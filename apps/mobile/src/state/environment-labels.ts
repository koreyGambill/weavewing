import { connectionCatalogDisplayUrl } from "@weave/client-runtime/connection";
import { compactEnvironmentLabels } from "@weave/client-runtime/environment-labels";
import type { EnvironmentId } from "@weave/contracts";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { serverEnvironment } from "./server";

/** What every list on the phone calls a server, so two of the same name can be told apart. */
export const environmentLabelsAtom = Atom.make((get) => {
  const next = compactEnvironmentLabels(
    [...get(environmentCatalog.catalogValueAtom).entries].map(([environmentId, entry]) => ({
      environmentId,
      label: entry.target.label,
      displayUrl: connectionCatalogDisplayUrl(entry),
      entry,
      serverConfig: get(serverEnvironment.configValueAtom(environmentId)),
    })),
  );
  const previous = get.self<ReadonlyMap<EnvironmentId, string>>();
  return previous._tag === "Some" &&
    previous.value.size === next.size &&
    [...next].every(([id, label]) => previous.value.get(id) === label)
    ? previous.value
    : next;
}).pipe(Atom.withLabel("mobile:environment-labels"));
