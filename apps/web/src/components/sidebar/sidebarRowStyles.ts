import { cn } from "~/lib/utils";
import type { SidebarNeedTone } from "./sidebarArcs.logic";

/** How long the pointer rests before the list says more, so nothing opens on the way down it. */
export const ROW_HOVER_DELAY_MS = 500;
/** Sooner for what waits for the user, which they point at on purpose. */
export const ROW_NEED_DELAY_MS = 300;

export const draftSurfaceClassName = "bg-warning/4 hover:bg-warning/8";
export const draftPenClassName = "size-3 shrink-0 text-warning-foreground";

export const SIDEBAR_SORTABLE_DRAG_DISABLED = { draggable: true } as const;

export const SIDEBAR_NEED_CLASS_NAME: Record<SidebarNeedTone, string> = {
  approve: "text-warning-foreground",
  ask: "text-warning-foreground",
  limit: "text-warning-foreground",
  fail: "text-error-foreground",
};

/** How many folders a row is in, as far as the list shows it. */
export type SidebarFolderDepth = 0 | 1 | 2;

const EDGE =
  "before:pointer-events-none before:absolute before:bottom-0 before:-z-10 before:border-sidebar-folder-edge";
// Reaches past the empty items that can sit between two rows.
// A folder in a folder draws both edges, its own beside the outer one.
const EDGES = {
  1: "before:-start-1 before:border-s-4",
  2: "ms-2 before:-start-3 before:w-3 before:border-x-4",
} as const;

/**
 * One slice of the thick edge along an open folder. Each list item draws its own, up to the item
 * above it, so rows stay direct children of the list that moves them.
 */
export const sidebarFolderEdge = (depth: SidebarFolderDepth, above = "before:-top-1.5") =>
  depth === 0 ? undefined : cn(EDGE, EDGES[depth], above);

/** The thinner line beside everything an open arc lists, inside its folder's edge. */
export const SIDEBAR_ARC_LINE =
  "after:pointer-events-none after:absolute after:-top-0.5 after:bottom-0 after:start-1 after:z-10 after:w-0.75 after:bg-sidebar-arc-line";

/** The open thread's outline, dotted, on the other selected ones. The list sets its color. */
export const SELECTED_THREAD_OUTLINE =
  "outline-1 -outline-offset-1 outline-dotted outline-(--open-thread-outline)";

/** On the list, so the rows need not draw again each time the color changes. */
export const OPEN_THREAD_OUTLINE_COLOR = {
  green: "[--open-thread-outline:var(--weavewing-green)]",
  yellow: "[--open-thread-outline:var(--weavewing-yellow)]",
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

/**
 * The symbol beside the middle of a thread's title and the line below it, about two thirds as tall
 * as the two together. Its size stands here only: where it lies and where the text starts follow
 * from it.
 */
export const TALL_GLYPH_ROW = "[--thread-glyph-size:1.5rem]";
export const TALL_GLYPH_INDENT = "ps-[calc(var(--thread-glyph-size)+2px)]";
/**
 * Outside the lines, so it makes no row taller. Its lines are as thin as those of a small one, and
 * the sparks of a working thread stay off the title.
 */
export const TALL_GLYPH_FRAME =
  "absolute top-[calc(1.5625rem-var(--thread-glyph-size)/2)] size-(--thread-glyph-size) [&_[role=img]]:[stroke-width:1.25px] [&_[role=img]_path]:[vector-effect:non-scaling-stroke] [&_.thread-glyph-orbit]:scale-80";
