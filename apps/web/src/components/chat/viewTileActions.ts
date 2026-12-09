import type { ScopedThreadRef } from "@weave/contracts";

import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { focusSideArea, useToolSidebarStore } from "../../toolSidebarStore";
import { useViewDragStore, type ViewDrag } from "../../views/viewDragStore";
import { openedViewSurface, viewTileThread, type ViewSurface } from "../../views/viewTiles.logic";
import type { ViewId, WorkTab } from "../ToolSidebar.logic";

type PromotionMotion = { from: DOMRect; duration: number };

function focusTileContent(surfaceId: string, motion?: PromotionMotion) {
  requestAnimationFrame(() => {
    const content = document.querySelector<HTMLElement>(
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

/** After a view moves into a tile, an unpinned side panel closes and focus follows the view. */
function finishPromotion(surfaceId: string, motion?: PromotionMotion) {
  const side = useToolSidebarStore.getState();
  if (!side.pinned) side.dispatch({ type: "close" });
  focusTileContent(surfaceId, motion);
}

/** Opens the side panel's view as a tab beside the chat of `owner`'s tiles; Work keeps its tab. */
export function promoteViewToTile(
  owner: ScopedThreadRef,
  viewId: ViewId,
  thread: ScopedThreadRef | null,
  motion?: PromotionMotion,
) {
  const tab = viewId === "work-map" ? useToolSidebarStore.getState().workTab : undefined;
  const surfaceId = ownedViewId(owner, viewId, thread, tab);
  useRightPanelStore.getState().openView(owner, viewId, thread, "tile-2", tab);
  finishPromotion(surfaceId, motion);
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
  const surfaceId = ownedViewId(owner, drag.viewId, drag.thread, drag.workTab);
  useRightPanelStore.getState().openView(owner, drag.viewId, drag.thread, undefined, drag.workTab);
  place(surfaceId);
  useViewDragStore.setState({ drag: null });
  finishPromotion(surfaceId);
}

function ownedViewId(
  owner: ScopedThreadRef,
  viewId: ViewId,
  thread: ScopedThreadRef | null,
  tab?: WorkTab,
) {
  const { surfaces } = selectThreadRightPanelState(
    useRightPanelStore.getState().byThreadKey,
    owner,
  );
  return openedViewSurface(surfaces, viewId, owner, thread, tab).id;
}

/** Returns a view tab to the side panel, locked to its thread when that is not the tile's own. */
export function moveViewToSidePanel(owner: ScopedThreadRef, surface: ViewSurface) {
  const side = useToolSidebarStore.getState();
  if (viewTileThread(surface, owner) !== null) {
    side.dispatch({ type: "lock", thread: surface.threadRef ?? null });
  }
  side.dispatch({
    type: "show",
    view: surface.viewId,
    ...(surface.workTab ? { section: surface.workTab } : {}),
  });
  useRightPanelStore.getState().closeSurface(owner, surface.id);
  focusSideArea();
}
