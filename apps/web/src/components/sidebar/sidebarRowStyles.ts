import { cn } from "~/lib/utils";
import type { SidebarLook } from "../../hooks/useSidebarList";
import type { SidebarNeedTone } from "./sidebarArcs.logic";

export const draftSurfaceClassName = "bg-warning/4 hover:bg-warning/8";
export const draftPenClassName = "size-3 shrink-0 text-warning-foreground";

export const SIDEBAR_SORTABLE_DRAG_DISABLED = { draggable: true } as const;

export const SIDEBAR_NEED_CLASS_NAME: Record<SidebarNeedTone, string> = {
  approve: "text-warning-foreground",
  ask: "text-warning-foreground",
  limit: "text-warning-foreground",
  fail: "text-error-foreground",
};

/** Shrinks as the list narrows, so titles keep the room. */
export const SIDEBAR_ARC_INDENT =
  "ps-6 @max-[15rem]/thread-list:ps-3.5 @max-[11rem]/thread-list:ps-0";

const AREA_PART =
  "before:pointer-events-none before:absolute before:-inset-x-1 before:bottom-0 before:-z-10";
const AREA_LOOK: Record<SidebarLook, string> = {
  flat: "before:border-x before:border-sidebar-foreground/15",
  soft: "before:bg-sidebar-foreground/4",
};

/**
 * One slice of the frame or background behind an open group. Each list item draws its own, up to
 * the item above it, so rows stay direct children of the list that moves them.
 */
export const sidebarAreaPart = (look: SidebarLook, above = "before:-top-px") =>
  cn(AREA_PART, AREA_LOOK[look], above);

export function activeThreadBorder(color: "green" | "yellow" | undefined) {
  if (color === undefined) return;
  return cn(
    "ring-1 ring-inset",
    color === "green"
      ? "ring-(color:--weavewing-green) focus-visible:ring-(color:--weavewing-green)"
      : "ring-(color:--weavewing-yellow) focus-visible:ring-(color:--weavewing-yellow)",
  );
}
