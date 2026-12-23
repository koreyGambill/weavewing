import type { RightPanelSurface } from "../../rightPanelStore";
import { displayTileRoot, tileGeometry } from "../../threadTileGeometry";
import {
  applyTileAction,
  clampTileWidths,
  filterTileTree,
  getTileGroups,
  isNewTab,
  TILE_MIN_WIDTH_PX,
  tileMinimumWidth,
  type ThreadTileLayout,
  type TileAction,
  type TileNode,
} from "../../threadTileLayout";

export const TILE_AREAS = [
  { label: "Main chat", key: "c" },
  { label: "Browser", key: "b" },
  { label: "Terminal", key: "t" },
  { label: "Files", key: "f" },
  { label: "Notes", key: "n" },
  { label: "Diff", key: "d" },
  { label: "Pull request", key: "p" },
  { label: "Linked pull requests", key: "l" },
  { label: "Device", key: "v" },
  { label: "Side chat", key: "s" },
] as const;
export type TileAreaLabel = (typeof TILE_AREAS)[number]["label"];

/** What closing a whole tile asks first, or null when it can close at once. */
export function tileCloseConfirmation(input: {
  tabIds: readonly string[];
  surfaces: readonly RightPanelSurface[];
  runningTerminalIds: readonly string[];
  terminalLabelsById: ReadonlyMap<string, string>;
}): { title: string; description: string | null } | null {
  const running = input.surfaces
    .filter((surface) => input.tabIds.includes(surface.id))
    .flatMap((surface) => (surface.kind === "terminal" ? [surface.resourceId] : []))
    .filter((terminalId) => input.runningTerminalIds.includes(terminalId))
    .map((terminalId) => input.terminalLabelsById.get(terminalId) ?? "A terminal process");
  const count = input.tabIds.filter((tabId) => !isNewTab(tabId)).length;
  const title = count > 1 ? `Close all ${count} tabs in this tile?` : "Close this tile?";
  if (running.length === 0) return null;
  const names =
    running.length === 1
      ? running[0]!
      : `${running.slice(0, -1).join(", ")} and ${running.at(-1)!}`;
  return {
    title,
    description: `${names} ${running.length === 1 ? "is" : "are"} still running and will be stopped.`,
  };
}

// A portaled menu or listbox belongs to the workspace of the trigger whose aria-controls names
// it or its popup; submenus chain through their parent menu's trigger, a few levels at most.
function tileOwnerOf(focused: EventTarget | null): Element | null {
  let element = focused instanceof Element ? focused : null;
  for (let hops = 0; element && hops < 8; hops += 1) {
    const workspace = element.closest("[data-thread-tiling], [data-dropdown-terminal]");
    if (workspace) return workspace;
    let popup = element.closest('[role="menu"], [role="listbox"]');
    element = null;
    for (; popup && !element; popup = popup.parentElement) {
      if (popup.id) element = document.querySelector(`[aria-controls="${CSS.escape(popup.id)}"]`);
    }
  }
  return null;
}

/**
 * Whether a tile key or menu action belongs to this workspace: the one holding focus, or whose
 * menu holds it, takes it; with focus elsewhere it goes to the one underneath, never an overlay.
 */
export function ownsTileInput(
  workspace: Element | null,
  focused: EventTarget | null,
  overlay: boolean,
): boolean {
  if (workspace?.closest("[data-outgoing-conversation]")) return false;
  const owner = tileOwnerOf(focused);
  return owner ? workspace !== null && owner.contains(workspace) : !overlay;
}

/** Controls give way one at a time before the tab list starts folding. */
export const TILE_CONTROL_PRIORITY = [
  "minimize",
  "split-right",
  "split-down",
  "float",
  "maximize",
  "close",
  "new-tab",
] as const;
export type TileControlKey = (typeof TILE_CONTROL_PRIORITY)[number];

export type TileTabFit = {
  shown: readonly number[];
  mode: "full" | "truncated" | "icon";
  hiddenControls: number;
  showGrip: boolean;
  overflow: boolean;
  scroll?: true;
};

const FIT_EPSILON = 0.5;
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

export function countHiddenTileTabs(
  tabs: readonly { start: number; end: number }[],
  left: number,
  width: number,
) {
  let before = 0;
  let after = 0;
  for (const tab of tabs) {
    if (tab.start < left - FIT_EPSILON) before++;
    if (tab.end > left + width + FIT_EPSILON) after++;
  }
  return { before, after };
}

export function fitTileTabs(input: {
  room: number;
  controls: readonly number[];
  tabs: readonly number[];
  tabChrome: number;
  tabAreaGap: number;
  activeIndex: number;
  overflow: number;
  grip: number;
  activeIcon: number;
  activeLabel: number;
  scrollViewport?: number;
}): TileTabFit {
  const {
    room,
    controls,
    tabs,
    tabChrome,
    tabAreaGap,
    activeIndex,
    overflow,
    grip,
    activeIcon,
    activeLabel,
    scrollViewport,
  } = input;
  const shown = tabs.map((_, index) => index);
  const fits = (width: number) => width <= room + FIT_EPSILON;
  let used = sum(controls) + sum(tabs) + tabChrome + grip;
  if (fits(used)) {
    return { shown, mode: "full", hiddenControls: 0, showGrip: true, overflow: false };
  }

  const tabChromeWithoutNewTab = tabChrome + tabAreaGap;
  used += overflow;
  for (let index = 0; index < controls.length; index += 1) {
    if (
      index === controls.length - 1 &&
      scrollViewport !== undefined &&
      !fits(used - controls[index]! + tabAreaGap) &&
      fits(scrollViewport + tabChrome + tabAreaGap + grip + overflow + controls[index]!)
    ) {
      return {
        shown,
        mode: "full",
        hiddenControls: index,
        showGrip: true,
        overflow: true,
        scroll: true,
      };
    }
    used -= controls[index]!;
    if (index === controls.length - 1) used += tabAreaGap;
    if (fits(used)) {
      return { shown, mode: "full", hiddenControls: index + 1, showGrip: true, overflow: true };
    }
  }

  const hiddenControls = controls.length;
  for (let index = tabs.length - 1; index >= 0; index -= 1) {
    if (index === activeIndex) continue;
    shown.splice(index, 1);
    used -= tabs[index]!;
    if (fits(used)) {
      return { shown, mode: "full", hiddenControls, showGrip: true, overflow: true };
    }
  }

  if (activeIndex >= 0 && fits(overflow + grip + tabChromeWithoutNewTab + activeLabel)) {
    return { shown, mode: "truncated", hiddenControls, showGrip: true, overflow: true };
  }
  if (activeIndex >= 0 && fits(overflow + grip + tabChromeWithoutNewTab + activeIcon)) {
    return { shown, mode: "icon", hiddenControls, showGrip: true, overflow: true };
  }
  return {
    shown: activeIndex >= 0 && fits(overflow + tabChromeWithoutNewTab + activeIcon) ? shown : [],
    mode: "icon",
    hiddenControls,
    showGrip: false,
    overflow: true,
  };
}

export function dockedTiles(node: TileNode): TileNode | null {
  return filterTileTree(node, (group) => !group.floating && !group.minimized);
}

/** The docked tiles on screen: the maximized tile and its pair, or every docked tile. */
export function shownDockedRoot(layout: ThreadTileLayout): TileNode | null {
  return layout.maximizedGroupId ? displayTileRoot(layout) : dockedTiles(layout.root);
}

const findSplit = (node: TileNode, id: string): TileNode | null =>
  node.kind === "group"
    ? null
    : node.id === id
      ? node
      : (findSplit(node.first, id) ?? findSplit(node.second, id));
const collapseSplit = (node: TileNode, id: string): TileNode =>
  node.kind === "group"
    ? node
    : node.id === id
      ? node.first
      : { ...node, first: collapseSplit(node.first, id), second: collapseSplit(node.second, id) };

/**
 * Whether a side-by-side split is refused: the pane it divides, after the action and without
 * borrowing from neighbours, or a floating tile's own rect, is under two minimum widths.
 * Tiles have no minimum height, so stacking splits are never refused.
 */
export function splitTooNarrow(
  layout: ThreadTileLayout,
  action: TileAction,
  canvasWidth: number,
  minimumTileWidth = TILE_MIN_WIDTH_PX,
): boolean {
  if (action.type !== "split" && action.type !== "new-group" && action.type !== "dock-group")
    return false;
  if (action.axis !== "horizontal" || canvasWidth <= 0) return false;
  const floating = getTileGroups(layout).find(
    (group) => group.id === action.targetGroupId,
  )?.floating;
  if (floating) return floating.width * canvasWidth < 2 * minimumTileWidth - FIT_EPSILON;
  const next = applyTileAction(layout, action);
  const root = next === layout ? null : shownDockedRoot(next);
  const split = root && findSplit(root, action.splitId);
  if (!root || split?.kind !== "split") return false;
  const pane = collapseSplit(root, action.splitId);
  const width = Math.max(canvasWidth, tileMinimumWidth(pane, undefined, minimumTileWidth));
  const rect = tileGeometry(clampTileWidths(pane, width, undefined, minimumTileWidth)).groups.find(
    (group) => group.id === split.first.id,
  )?.rect;
  return rect ? rect.width * width < 2 * minimumTileWidth - FIT_EPSILON : false;
}

export type TileEdgeZone = "left" | "right" | "top" | "bottom";
// How far into a tile, as a share of its size, an edge drop reaches.
const EDGE_REACH = 0.22;

/**
 * Where a drop lands in a tile's body: the nearest edge within reach, else the center. An edge
 * that refuses its split gives no target, so a drop aimed beside a tile never merges into it.
 */
export function tileDropZone(
  localX: number,
  localY: number,
  refused: (zone: TileEdgeZone) => boolean,
): TileEdgeZone | "center" | null {
  const edges = [
    { zone: "left" as const, distance: localX },
    { zone: "right" as const, distance: 1 - localX },
    { zone: "top" as const, distance: localY },
    { zone: "bottom" as const, distance: 1 - localY },
  ];
  const nearest = edges.reduce((a, b) => (a.distance < b.distance ? a : b));
  if (nearest.distance >= EDGE_REACH) return "center";
  return refused(nearest.zone) ? null : nearest.zone;
}
