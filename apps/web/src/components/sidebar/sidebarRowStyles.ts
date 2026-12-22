import { cn } from "~/lib/utils";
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

export function activeThreadBorder(color: "green" | "yellow" | undefined) {
  if (color === undefined) return;
  return cn(
    "ring-1 ring-inset",
    color === "green"
      ? "ring-(color:--weavewing-green) focus-visible:ring-(color:--weavewing-green)"
      : "ring-(color:--weavewing-yellow) focus-visible:ring-(color:--weavewing-yellow)",
  );
}
