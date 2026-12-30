import type { ScopedThreadRef } from "@weave/contracts";
import { create } from "zustand";

import type { ViewId, ViewTab } from "../components/ToolSidebar.logic";

/** The drag data type the side panel's grip sets, beside the tile drag types. */
export const VIEW_DRAG_TYPE = "application/x-weavewing-view";

/** The side panel view being dragged toward the tiles, and the thread it shows. */
interface PanelViewDrag {
  readonly viewId: ViewId;
  readonly thread: ScopedThreadRef | null;
  /** The tab a dragged Work or Library opens on. */
  readonly tab?: ViewTab;
  /** It comes from a list of areas, so there is no side panel to leave. */
  readonly fromList?: true;
}

/** An area of the drop-down that is no side panel view, such as Files. */
interface AreaDrag {
  readonly surfaceId: string;
  readonly open: (owner: ScopedThreadRef) => void;
}

export type ViewDrag = PanelViewDrag | AreaDrag;

/** Drag data is unreadable during dragover, so the workspace reads the dragged view from here. */
export const useViewDragStore = create<{ drag: ViewDrag | null }>(() => ({ drag: null }));
