import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { GroupId, ScopedThreadRef } from "@weave/contracts";
import type { ClientSettings } from "@weave/contracts/settings";

import { getClientSettings } from "../../hooks/useSettings";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readDelegatedUnderParent, readThreadShells } from "../../state/entities";
import { groupProjectionsAtom } from "../../state/groups";
import { filterSidebarV2VisibleThreads } from "../Sidebar.logic";
import {
  layoutSidebarArcs,
  type SidebarArcThread,
  type SidebarProjection,
} from "./sidebarArcs.logic";
import { DEFAULT_SIDEBAR_LIST } from "./sidebarFields";

/** The open arc whose heading lists the thread's row, whatever the list is filtered to. */
export function mainArcOf(
  threadKey: string,
  projection: SidebarProjection,
  threads: readonly SidebarArcThread[],
  settings: Pick<ClientSettings, "initiativesEnabled" | "sidebarArcHomes" | "sidebarList">,
): GroupId | undefined {
  if (!settings.initiativesEnabled) return undefined;
  const { homes } = layoutSidebarArcs({
    projections: [projection],
    threads,
    listedElsewhere: [],
    order: "fixed",
    byArc: true,
    folders: (settings.sidebarList ?? DEFAULT_SIDEBAR_LIST).folders ? "all" : "hidden",
    newThreads: "bottom",
    manualOrder: [],
    entryOrder: [],
    placesThreads: false,
    runStartsMove: false,
    chosenArcs: settings.sidebarArcHomes ?? {},
    heldOrder: null,
  });
  const home = homes.get(threadKey);
  return projection.groups.find(({ id }) => id === home)?.id;
}

export function readMainArc(ref: ScopedThreadRef): GroupId | undefined {
  const projection = appAtomRegistry.get(groupProjectionsAtom).get(ref.environmentId);
  if (projection === undefined) return undefined;
  const threads = filterSidebarV2VisibleThreads(
    readThreadShells().filter(({ environmentId }) => environmentId === ref.environmentId),
    null,
    readDelegatedUnderParent(),
  );
  return mainArcOf(scopedThreadKey(ref), projection, threads, getClientSettings());
}
