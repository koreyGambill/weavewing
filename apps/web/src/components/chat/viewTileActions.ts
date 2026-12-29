import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { ScopedThreadRef } from "@weave/contracts";

import { dropdownTerminalToFocus } from "../../dropdownTerminal.logic";
import { focusTerminal } from "../../lib/terminalFocus";
import {
  selectThreadRightPanelState,
  selectThreadTileLayout,
  useRightPanelStore,
} from "../../rightPanelStore";
import { getTileGroups, isNewTab } from "../../threadTileLayout";
import { focusSideArea, useToolSidebarStore } from "../../toolSidebarStore";
import { useViewDragStore, type ViewDrag } from "../../views/viewDragStore";
import {
  viewSurface,
  viewTileThread,
  viewTileTab,
  type ViewSurface,
} from "../../views/viewTiles.logic";
import { carryLibrarySearch } from "../library/librarySearchStore";
import { DEFAULT_CONTEXT_TAB, type ViewId, type ViewTab } from "../ToolSidebar.logic";

type PromotionMotion = { from: DOMRect; duration: number };

/** The same view can be open in a chat and in the drop-down, so both ends name the workspace. */
const tileWorkspace = (owner: ScopedThreadRef) =>
  document.querySelector(`[data-tile-workspace="${CSS.escape(scopedThreadKey(owner))}"]`);

export function focusTileContent(
  owner: ScopedThreadRef,
  surfaceId: string,
  motion?: PromotionMotion,
) {
  requestAnimationFrame(() => {
    const content = tileWorkspace(owner)?.querySelector<HTMLElement>(
      `[data-tile-content="${CSS.escape(surfaceId)}"]:not([hidden])`,
    );
    if (!content) return;
    content.focus({ preventScroll: true });
    const group = content.dataset.tileHoverId;
    const frame = group
      ? content.parentElement?.querySelector<HTMLElement>(
          `[data-tile-group="${CSS.escape(group)}"]`,
        )
      : null;
    if (!motion || !frame) return;
    const bounds = frame.getBoundingClientRect();
    const { from, duration } = motion;
    if (!bounds.width || !bounds.height || !from.width || !from.height) return;
    const scaleX = from.width / bounds.width;
    const scaleY = from.height / bounds.height;
    const easing = getComputedStyle(frame).getPropertyValue("--ease-drawer").trim() || "ease-out";
    for (const part of [frame, content]) {
      const rect = part.getBoundingClientRect();
      const x = from.left - bounds.left + (rect.left - bounds.left) * (scaleX - 1);
      const y = from.top - bounds.top + (rect.top - bounds.top) * (scaleY - 1);
      part.animate(
        [
          {
            transformOrigin: "0 0",
            transform: `translate(${x}px, ${y}px) scale(${scaleX}, ${scaleY})`,
            opacity: 0.65,
          },
          { transformOrigin: "0 0", transform: "none", opacity: 1 },
        ],
        { duration, easing },
      );
    }
  });
}

/** Focuses what the tile in use shows: its terminal, its area, or its list of areas. */
export function focusActiveTile(owner: ScopedThreadRef) {
  const { byThreadKey } = useRightPanelStore.getState();
  const layout = selectThreadTileLayout(byThreadKey, owner);
  const { surfaces } = selectThreadRightPanelState(byThreadKey, owner);
  const group = getTileGroups(layout).find((entry) => entry.id === layout.focusedGroupId);
  if (group && isNewTab(group.activeTabId)) {
    tileWorkspace(owner)
      ?.querySelector<HTMLElement>(`[data-tile-chooser="${CSS.escape(group.id)}"]`)
      ?.focus({ preventScroll: true });
    return;
  }
  const active = surfaces.find((surface) => surface.id === group?.activeTabId);
  if (active?.kind === "view") return focusTileContent(owner, active.id);
  const terminalId = dropdownTerminalToFocus(layout, surfaces);
  if (terminalId !== null) focusTerminal(owner, terminalId);
}

/**
 * An Initiative tile opened from an open Work side panel shows the initiative the panel showed; a
 * closed panel or another view carries nothing, so the tile shows the initiative list.
 */
function carryInitiative(
  owner: ScopedThreadRef,
  surfaceId: string,
  viewId: ViewId,
  tab: ViewTab | undefined,
) {
  if (viewId !== "work-map" || tab !== "work-map:initiative") return;
  const side = useToolSidebarStore.getState();
  const section = side.open && side.view === "work-map" ? side.arc : null;
  useRightPanelStore.getState().setViewInitiative(owner, surfaceId, section);
}

/** A Context tile opened from the side panel shows the tab the panel's Context shows. */
function carryContextTab(owner: ScopedThreadRef, surfaceId: string, viewId: ViewId) {
  if (viewId !== "details") return;
  const { contextTab } = useToolSidebarStore.getState();
  useRightPanelStore.getState().setViewContextTab(owner, surfaceId, contextTab);
}

/** Names a tile across threads, as what it keeps outside the layout needs. */
export const viewTileId = (owner: ScopedThreadRef, surfaceId: string) =>
  `${scopedThreadKey(owner)} ${surfaceId}`;

/** A Library tile opened from an open side panel goes on with the panel's search. */
function carryLibrary(owner: ScopedThreadRef, surfaceId: string, tab: ViewTab | undefined) {
  const side = useToolSidebarStore.getState();
  if (tab === "links:everything" && side.open && side.view === "links")
    carryLibrarySearch(null, viewTileId(owner, surfaceId));
}

/** After a view moves into a tile, an unpinned side panel closes and focus follows the view. */
function finishPromotion(owner: ScopedThreadRef, surfaceId: string, motion?: PromotionMotion) {
  const side = useToolSidebarStore.getState();
  if (!side.pinned) side.dispatch({ type: "close" });
  focusTileContent(owner, surfaceId, motion);
}

/** Opens the side panel's view as a tab beside the chat of `owner`'s tiles, on the tab it shows. */
export function promoteViewToTile(
  owner: ScopedThreadRef,
  viewId: ViewId,
  thread: ScopedThreadRef | null,
  tab: ViewTab | undefined,
  motion?: PromotionMotion,
) {
  const surfaceId = viewSurface(viewId, owner, thread, tab).id;
  useRightPanelStore.getState().openView(owner, viewId, thread, "tile-2", tab);
  carryInitiative(owner, surfaceId, viewId, tab);
  carryContextTab(owner, surfaceId, viewId);
  carryLibrary(owner, surfaceId, tab);
  finishPromotion(owner, surfaceId, motion);
}

/**
 * Places a view dropped from the side panel: it opens as a tab, then the tile drop's own action
 * moves it where it landed.
 */
export function placeDroppedView(
  owner: ScopedThreadRef,
  drag: ViewDrag,
  place: (surfaceId: string) => void,
) {
  const surfaceId = viewSurface(drag.viewId, owner, drag.thread, drag.tab).id;
  useRightPanelStore.getState().openView(owner, drag.viewId, drag.thread, undefined, drag.tab);
  carryInitiative(owner, surfaceId, drag.viewId, drag.tab);
  carryContextTab(owner, surfaceId, drag.viewId);
  if (!drag.fromList) carryLibrary(owner, surfaceId, drag.tab);
  place(surfaceId);
  useViewDragStore.setState({ drag: null });
  if (drag.fromList) focusTileContent(owner, surfaceId);
  else finishPromotion(owner, surfaceId);
}

/** Returns a view tab to the side panel, locked to its thread when that is not the tile's own. */
export function moveViewToSidePanel(owner: ScopedThreadRef, surface: ViewSurface) {
  const side = useToolSidebarStore.getState();
  if (viewTileThread(surface, owner) !== null) {
    side.dispatch({ type: "lock", thread: surface.threadRef ?? null });
  }
  const tab =
    surface.viewId === "details"
      ? (surface.contextTab ?? DEFAULT_CONTEXT_TAB)
      : viewTileTab(surface);
  if (tab === "links:everything") carryLibrarySearch(viewTileId(owner, surface.id), null);
  const section = (tab === "work-map:initiative" ? surface.initiative : undefined) ?? tab;
  side.dispatch({
    type: "show",
    view: surface.viewId,
    keepScope: true,
    ...(section ? { section } : {}),
  });
  if (tab === "work-map:initiative" && !surface.initiative)
    side.dispatch({ type: "selectArc", arc: null });
  useRightPanelStore.getState().closeSurface(owner, surface.id);
  focusSideArea();
}
