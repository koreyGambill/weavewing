import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { ScopedThreadRef } from "@weave/contracts";

import { dropdownTerminalToFocus } from "../../dropdownTerminal.logic";
import { nextFrameForFocus } from "../../lib/nextFrameForFocus";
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
import { carryLibrarySearch, tileShowsPanelSearch } from "../library/librarySearchStore";
import {
  DEFAULT_CONTEXT_TAB,
  DEFAULT_LIBRARY_TILE,
  LIBRARY_TILES,
  libraryTile,
  type LibraryTile,
  type ViewId,
  type ViewTab,
} from "../ToolSidebar.logic";

type PromotionMotion = { from: DOMRect; duration: number };

/** The same view can be open in a chat and in the drop-down, so both ends name the workspace. */
const tileWorkspace = (owner: ScopedThreadRef) =>
  document.querySelector(`[data-tile-workspace="${CSS.escape(scopedThreadKey(owner))}"]`);

export function focusTileContent(
  owner: ScopedThreadRef,
  surfaceId: string,
  motion?: PromotionMotion,
) {
  nextFrameForFocus((clicked) => {
    const content = tileWorkspace(owner)?.querySelector<HTMLElement>(
      `[data-tile-content="${CSS.escape(surfaceId)}"]:not([hidden])`,
    );
    if (!content) return;
    if (!clicked) content.focus({ preventScroll: true });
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
  if (active && active.kind !== "terminal") return focusTileContent(owner, active.id);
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

/**
 * The tile an open side panel's Library goes to: the one that already shows its search, or a free
 * one that takes the search along. A thread has three, and with all of them in use for other
 * searches the panel keeps its own.
 */
function libraryTileFor(
  owner: ScopedThreadRef,
  viewId: ViewId,
  thread: ScopedThreadRef | null,
  asked: ViewTab | undefined,
) {
  const side = useToolSidebarStore.getState();
  if (viewId !== "links" || !side.open || side.view !== "links") return { tab: asked };
  const idOf = (tile: LibraryTile) => viewSurface(viewId, owner, thread, tile).id;
  const { surfaces } = selectThreadRightPanelState(
    useRightPanelStore.getState().byThreadKey,
    owner,
  );
  const isOpen = (tile: LibraryTile) => surfaces.some(({ id }) => id === idOf(tile));
  const first = libraryTile(asked) ?? DEFAULT_LIBRARY_TILE;
  const tiles = [first, ...LIBRARY_TILES.filter((tile) => tile !== first)];
  const same = tiles.find(
    (tile) => isOpen(tile) && tileShowsPanelSearch(viewTileId(owner, idOf(tile)), tile),
  );
  const free = tiles.find((tile) => !isOpen(tile));
  if (same || !free) return { tab: same ?? first };
  carryLibrarySearch(null, viewTileId(owner, idOf(free)));
  return { tab: free };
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
  shownTab: ViewTab | undefined,
  motion?: PromotionMotion,
) {
  const { tab } = libraryTileFor(owner, viewId, thread, shownTab);
  const surfaceId = viewSurface(viewId, owner, thread, tab).id;
  useRightPanelStore.getState().openView(owner, viewId, thread, "tile-2", tab);
  carryInitiative(owner, surfaceId, viewId, tab);
  carryContextTab(owner, surfaceId, viewId);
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
  if ("open" in drag) {
    drag.open(owner);
    place(drag.surfaceId);
    useViewDragStore.setState({ drag: null });
    focusTileContent(owner, drag.surfaceId);
    return;
  }
  // A list of areas is no side panel, so nothing of the panel's search comes along.
  const { tab } = drag.fromList ? drag : libraryTileFor(owner, drag.viewId, drag.thread, drag.tab);
  const surfaceId = viewSurface(drag.viewId, owner, drag.thread, tab).id;
  useRightPanelStore.getState().openView(owner, drag.viewId, drag.thread, undefined, tab);
  carryInitiative(owner, surfaceId, drag.viewId, tab);
  carryContextTab(owner, surfaceId, drag.viewId);
  place(surfaceId);
  useViewDragStore.setState({ drag: null });
  if (drag.fromList) focusTileContent(owner, surfaceId);
  else finishPromotion(owner, surfaceId);
}

/** Returns a view tab to the side panel, locked to its thread when that is not the tile's own. */
export function moveViewToSidePanel(
  owner: ScopedThreadRef,
  surface: ViewSurface,
  /** The tile is in the drop-down, where a view without a thread of its own shows every thread. */
  threadless: boolean,
) {
  const side = useToolSidebarStore.getState();
  if (viewTileThread(surface, owner) !== null) {
    side.dispatch({ type: "lock", thread: surface.threadRef ?? null });
  }
  const tab =
    surface.viewId === "details"
      ? (surface.contextTab ?? DEFAULT_CONTEXT_TAB)
      : viewTileTab(surface);
  const isLibrary = surface.viewId === "links";
  if (isLibrary)
    carryLibrarySearch(viewTileId(owner, surface.id), null, threadless && !surface.threadRef);
  // A section would start the Library's search anew, over the one just brought along.
  const section = isLibrary
    ? undefined
    : ((tab === "work-map:initiative" ? surface.initiative : undefined) ?? tab);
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
