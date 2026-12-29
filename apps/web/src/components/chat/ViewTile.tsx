import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { ScopedThreadRef } from "@weave/contracts";
import { Maximize2 } from "lucide-react";
import { useEffect, useState } from "react";

import { observeResize } from "../../lib/observeResize";
import { requestWorkspaceFocus } from "../../lib/workspaceFocus";
import {
  selectThreadRightPanelState,
  selectThreadTileLayout,
  useRightPanelStore,
} from "../../rightPanelStore";
import { DeferEnvironmentQueries } from "../../state/query";
import { getTileGroups } from "../../threadTileLayout";
import { useUnavailableViews, viewDefinition } from "../../views/viewRegistry";
import { useWorkLockSubject } from "../../views/workTabAccess";
import {
  viewSurface,
  viewTileTab,
  viewTileThread,
  type ViewSurface,
} from "../../views/viewTiles.logic";
import { viewTileId } from "./viewTileActions";
import { LockedThreadBar, useLockedThreadState } from "../ToolSidebar";
import {
  libraryTab,
  resolveViewLayout,
  SIDE_AREA_WIDE_MEDIA_QUERY,
  workTab,
  type ViewTab,
  workTabFollowsThread,
} from "../ToolSidebar.logic";
import { SIDE_AREA_SETTLE_MS } from "../ToolSidebar";
import { Button } from "../ui/button";
import { moveTabPreferences } from "./tileTabPreferences";

// The workspace whose selection last rested; a view tile in it loads at once.
let settledWorkspaceKey: string | null = null;

/**
 * A side panel view in a tile. It mounts only while its tab shows, so hiding the tab cancels its
 * requests, and after a thread switch it renders held data until the selection rests.
 */
export function ViewTile(props: {
  surface: ViewSurface;
  owner: ScopedThreadRef;
  visible: boolean;
  /** `owner` only names the tiles and is no thread, as in the drop-down. */
  threadless?: boolean;
}) {
  return props.visible ? (
    <ViewTileBody
      surface={props.surface}
      owner={props.owner}
      threadless={props.threadless === true}
    />
  ) : null;
}

function ViewTileBody({
  surface,
  owner,
  threadless,
}: {
  surface: ViewSurface;
  owner: ScopedThreadRef;
  threadless: boolean;
}) {
  const definition = viewDefinition(surface.viewId);
  const thread = threadless ? (surface.threadRef ?? null) : viewTileThread(surface, owner);
  const beside = threadless ? thread : (thread ?? owner);
  // The tile stays in the saved layout, so it returns when the connection gains the grant.
  const unavailable = useUnavailableViews(beside).includes(surface.viewId);
  const lockedState = useLockedThreadState(surface.threadRef ?? null);
  const ownerKey = scopedThreadKey(owner);
  const [deferred, setDeferred] = useState(() => settledWorkspaceKey !== ownerKey);
  const [width, setWidth] = useState(0);
  const [actions, setActions] = useState<HTMLDivElement | null>(null);
  const [measure] = useState(() => (node: HTMLDivElement | null) => {
    if (!node) return;
    setWidth(node.clientWidth);
    return observeResize(node, () => setWidth(node.clientWidth));
  });

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- A timer decides when a run of thread switches has stopped.
  useEffect(() => {
    if (!deferred) return;
    const timer = window.setTimeout(() => {
      settledWorkspaceKey = ownerKey;
      setDeferred(false);
    }, SIDE_AREA_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [deferred, ownerKey]);

  const deleted = lockedState?.kind === "deleted";
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- A view of a deleted thread has nothing to show, so its tab closes once the deletion is known.
  useEffect(() => {
    if (deleted) useRightPanelStore.getState().closeSurface(owner, surface.id);
  }, [deleted, owner, surface.id]);

  const tab = viewTileTab(surface);
  const lockSubject = useWorkLockSubject(thread);
  const selectTab = (next: ViewTab) => {
    const store = useRightPanelStore.getState();
    // The tab's tile has its own id, so its content mounts anew; focus follows the tab.
    const id = viewSurface(surface.viewId, owner, surface.threadRef ?? null, next).id;
    // With no tile of its own open, this tile takes the tab's id, keeping its name and theme.
    const renamed = !selectThreadRightPanelState(store.byThreadKey, owner).surfaces.some(
      (entry) => entry.id === id,
    );
    store.selectViewTab(owner, surface.id, next);
    if (renamed) moveTabPreferences(owner, surface.id, id);
    requestWorkspaceFocus({
      area: "document",
      selector: `[data-tile-content="${id}"] [data-view-tab="${next}"][aria-selected="true"]`,
    });
  };
  const shownWorkTab = workTab(tab);
  const shownLibraryTab = libraryTab(tab);
  const narrow = width > 0 && width < definition.minWidthPx;
  const layout = narrow
    ? "compact"
    : resolveViewLayout(definition.compactBelowPx, {
        wide: window.matchMedia(SIDE_AREA_WIDE_MEDIA_QUERY).matches,
        width,
      });
  const openFullSize = () => {
    const group = getTileGroups(
      selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, owner),
    ).find((entry) => entry.tabs.includes(surface.id));
    if (group) {
      useRightPanelStore.getState().applyTileAction(owner, { type: "maximize", groupId: group.id });
    }
  };

  return (
    <div
      ref={measure}
      data-view-tile={surface.viewId}
      className="flex min-h-0 min-w-0 flex-1 flex-col [container:view-tile/size]"
    >
      {lockedState ? (
        <LockedThreadBar
          state={lockedState}
          onUnlock={() => useRightPanelStore.getState().closeSurface(owner, surface.id)}
          {...(shownWorkTab && !workTabFollowsThread(shownWorkTab) ? { subject: lockSubject } : {})}
        />
      ) : null}
      {narrow ? (
        <div className="flex shrink-0 items-center gap-1 border-b px-1.5 py-1">
          <Button size="xs" variant="outline" onClick={openFullSize}>
            <Maximize2 />
            Open full size
          </Button>
          <div ref={setActions} className="ms-auto flex items-center gap-1" />
        </div>
      ) : (
        <div
          ref={setActions}
          className="flex shrink-0 items-center justify-end gap-1 border-b px-1.5 py-1 empty:hidden"
        />
      )}
      {unavailable ? (
        <p className="p-3 text-muted-foreground text-sm">
          {definition.title} is not available on this connection.
        </p>
      ) : (
        <DeferEnvironmentQueries value={deferred}>
          {definition.render({
            // The Library has a list of every thread, whose pins need a computer.
            target: {
              threadRef: surface.viewId === "links" ? (thread ?? owner) : beside,
              draft: null,
            },
            threadless: threadless && thread === null,
            layout,
            host: "tile",
            tileId: viewTileId(owner, surface.id),
            width,
            slots: { actions },
            ...(shownWorkTab ? { workTab: shownWorkTab } : {}),
            ...(shownLibraryTab ? { libraryTab: shownLibraryTab } : {}),
            onWorkTabChange: selectTab,
            initiative: surface.initiative ?? null,
            onInitiativeChange: (section) =>
              useRightPanelStore.getState().setViewInitiative(owner, surface.id, section),
            onLibraryTabChange: selectTab,
            ...(surface.contextTab ? { contextTab: surface.contextTab } : {}),
            onContextTabChange: (next) =>
              useRightPanelStore.getState().setViewContextTab(owner, surface.id, next),
          })}
        </DeferEnvironmentQueries>
      )}
    </div>
  );
}
