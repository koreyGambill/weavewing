import { TileAppearanceContext, type TileAppearance } from "~/hooks/tileAppearance";
import { OutgoingConversationCheck } from "../../threadHandoff";
import { tileGutter, useComfyTileSpacing } from "./tileSpacing";
import { useAtomValue } from "@effect/atom-react";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { Dialog, DialogPopup, DialogHeader, DialogTitle } from "../ui/dialog";
import { useTileResizeGesture } from "./useTileResizeGesture";
import { LeaderKeySign } from "./LeaderKeySign";
import { nextFrameForFocus } from "../../lib/nextFrameForFocus";
import { focusThreadDraft } from "../../lib/sideChatPane";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { useTileLayoutMotion } from "./useTileLayoutMotion";
import { bindTilePinch } from "./tilePinch";
import {
  registerCommands,
  registerMenuAction,
  type CommandHandlers,
} from "../../shortcuts/dispatcher";
import {
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  Columns2,
  ArrowRightFromLine,
  ArrowRightLeft,
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  FileDiff,
  Files,
  Globe2,
  List,
  MessageSquarePlus,
  NotebookPen,
  Smartphone,
  SquareTerminal,
  Rows2,
  Maximize2,
  Minus,
  Minimize2,
  MessagesSquare,
  Palette,
  Pencil,
  PictureInPicture2,
  Plus,
  PanelTop,
  Move,
  PanelRight,
  X,
  type LucideIcon,
} from "lucide-react";
import { flushSync } from "react-dom";
import { isMacPlatform } from "@weave/shared/keybindings";
import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import type {
  KeybindingCommand,
  ProjectId,
  SavedTileLayout,
  ScopedThreadRef,
  ThreadId,
} from "@weave/contracts";
import {
  rightPanelHostRef,
  useRightPanelStore,
  selectThreadTileLayout,
  type RightPanelSurface,
} from "../../rightPanelStore";
import {
  applyTileAction as reduceTileAction,
  CONVERSATION_TAB_ID,
  DEFAULT_FLOATING_TILE,
  firstFloatingTile,
  isNewTab,
  newTabId,
  getTileGroups,
  boundFloatingTile,
  resizeFloatingTile,
  clampTileWidths,
  separateTileDivider,
  tileMinimumWidth,
  TILE_MIN_WIDTH_PX,
  clampTileSplitRatio,
  TILE_GUTTER_PX,
  type FloatingTileEdges,
  type FloatingTileRect,
  type ThreadTileLayout,
  type TileAction,
  type TileArea,
  type TileGroup,
} from "../../threadTileLayout";
import {
  alignedTileDividers,
  directionalTile,
  rejoinTileDividers,
  resizeTileRatio,
  snapTileResizeRatio,
  tileResizeJunctions,
  type TileResizeSplit,
  tileGeometry,
  tilesOverlap,
  tileDropOrder,
  visibleTileGroups,
  type TileRect,
} from "../../threadTileGeometry";
import { shortcutLabelForCommand } from "../../keybindings";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useDropdownTerminalStore } from "../../dropdownTerminalStore";
import { RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY } from "../../rightPanelLayout";
import { useTheme } from "../../hooks/useTheme";
import { usePanelAnimationSettings } from "../../panelAnimations";
import {
  clearTerminalThemeMatch,
  terminalThemeMatchKey,
  useTerminalThemeMatches,
  useTerminalThemeRules,
} from "../../terminalThemeRules";
import { useCustomThemes } from "../../hooks/useCustomThemes";
import {
  BUILT_IN_THEMES,
  contextChipVariables,
  environmentThemeDefinitionsAtom,
  getThemeColorsForMode,
  getThemeColorVariable,
  type ThemeColorRole,
} from "../../themePalette";
import { useThreadRelationshipShells, useThreadTitles } from "../../state/entities";
import { useStartedThreadRef } from "../../state/startedThread";
import { useStableCallback } from "../../hooks/useStableCallback";
import { observeResize } from "../../lib/observeResize";
import { SurfaceIcon, surfaceTitle, type TileSurfaceActions } from "../SurfaceTabContent";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import type { TerminalMoveMenu } from "../terminal/useTerminalMoveMenus";
import { Button } from "../ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuShortcut,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Kbd } from "../ui/kbd";
import { ResizeEdge } from "../ui/resize-edge";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { cn, randomUUID } from "../../lib/utils";
import { ThreadPaneAttention } from "../ThreadAttentionOverlay";
import { ThreadGlyph } from "../ThreadGlyph";
import { isElectron } from "../../env";
import {
  dockedTiles,
  countHiddenTileTabs,
  fitTileTabs,
  ownsTileInput,
  shownDockedRoot,
  splitTooNarrow,
  TILE_AREAS,
  TILE_CONTROL_PRIORITY,
  tileCloseConfirmation,
  tileDropZone,
  type TileAreaLabel,
  type TileEdgeZone,
  type TileControlKey,
  type TileTabFit,
} from "./ThreadTileWorkspace.logic";
import {
  savedTileGroupCount,
  TILE_LAYOUT_AREA_LABELS,
  tileLayoutAreaLabel,
  savedLayoutTree,
  toSavedTileNode,
} from "../../savedTileLayouts";
import { SaveTileLayoutDialog } from "./TileLayoutDialog";
import { WorkspaceMenu } from "./WorkspaceMenu";
import { MinimizedTilesBarButton, MinimizedTileStack } from "./MinimizedTileStack";
import { WorkspaceStripControls } from "../WorkspaceTitlebar";
import { fitOverflowCount } from "../../workspaceControlFit";
import { moveViewToSidePanel, placeDroppedView } from "./viewTileActions";
import {
  EMPTY_TILE_PREFERENCES,
  TILE_PREFERENCES,
  tabNamesKey,
  tabThemesKey,
  tileThemesKey,
} from "./tileTabPreferences";
import { useViewDragStore } from "../../views/viewDragStore";
import { migrateViewTarget, viewTabOf } from "../ToolSidebar.logic";
import { isViewArea, viewSurface } from "../../views/viewTiles.logic";
import { useSavedTileLayouts } from "./useSavedTileLayouts";
import {
  threadTileDropTargetProps,
  type ThreadTileDrag,
  useThreadTileDrop,
} from "./threadContextDrag";
import { placeThreadInWorkspace, workspaceTabOf } from "../../lib/sideChatPane";
import { readThreadShell } from "../../state/entities";
import { tileLabelPlace } from "../channels/incidentLabelHost";
import { useDockedToolClearanceRef } from "../dockedToolClearance";

const TAB_DRAG_TYPE = "application/x-weavewing-tab";
const GROUP_DRAG_TYPE = "application/x-weavewing-group";
type DropZone = "tabs" | "center" | "left" | "right" | "top" | "bottom";
type TileDrop = { groupId: string; zone: DropZone };
type TileDrag = { kind: "tab" | "group"; id: string };
/** A dragged thread not yet open has no tab until it drops, so it is probed as an empty tile. */
const THREAD_DROP_DRAG: TileDrag = { kind: "tab", id: "thread-drop" };
type TileSplitAxis = "horizontal" | "vertical";
/** Dropping a tab or tile on another tile's edge splits that tile. */
const edgeDropAction = (
  drag: TileDrag,
  targetGroupId: string,
  zone: TileEdgeZone,
  ids: { groupId: string; splitId: string },
): TileAction => {
  const axis = zone === "left" || zone === "right" ? "horizontal" : "vertical";
  const side = zone === "left" || zone === "top" ? "before" : "after";
  return drag.kind === "group"
    ? { type: "dock-group", groupId: drag.id, targetGroupId, axis, side, splitId: ids.splitId }
    : { type: "split", tabId: drag.id, targetGroupId, axis, side, ...ids };
};
type PanelActions = TileSurfaceActions;
const tileFrameStyle = (rect: TileRect): CSSProperties => ({
  left: `calc(${rect.x * 100}% + var(--tile-inset))`,
  top: `calc(${rect.y * 100}% + var(--tile-inset))`,
  width: `calc(${rect.width * 100}% - 2 * var(--tile-inset))`,
  height: `calc(${rect.height * 100}% - 2 * var(--tile-inset))`,
});

const pct = (value: number) => `${value * 100}%`;
const WINDOW_OVERFLOW_WIDTH = 24;

function pointerAlongDivider(
  line: TileResizeSplit,
  event: Pick<PointerEvent, "clientX" | "clientY">,
  bounds: DOMRect,
) {
  return line.axis === "horizontal"
    ? (event.clientY - bounds.top) / bounds.height
    : (event.clientX - bounds.left) / bounds.width;
}

function dividerSegmentAt(segments: readonly TileResizeSplit[], position: number) {
  return (
    segments.findLast(
      (line) => position >= (line.axis === "horizontal" ? line.rect.y : line.rect.x),
    ) ?? segments[0]
  );
}

function isTopRightTile(rect: TileRect): boolean {
  return rect.y === 0 && rect.x + rect.width >= 1 - Number.EPSILON;
}
// Room for a view's own minimum of 280 px beside the tile's edges, and for about 25 columns.
const AREA_TILE_WIDTH_PX = 290;
const TERMINAL_TILE_WIDTH_PX = 200;
// Two columns, so a low tile shows the whole list of areas.
const CHOOSER_TILE_WIDTH_PX = 392;
const TILE_AREA_ICONS = {
  "Main chat": MessagesSquare,
  Browser: Globe2,
  Terminal: SquareTerminal,
  Files,
  Notes: NotebookPen,
  Diff: FileDiff,
  "Pull request": PullRequestGlyph.pullRequest,
  "Linked pull requests": List,
  Device: Smartphone,
  "Side chat": MessageSquarePlus,
} satisfies Record<TileAreaLabel, typeof MessagesSquare>;

const DOCKED_RESIZE_CORNERS = [
  { name: "bottom-right", column: 1, row: 1, cursor: "cursor-nwse-resize", dx: 1, dy: 1 },
  { name: "bottom-left", column: 2, row: 1, cursor: "cursor-nesw-resize", dx: 0, dy: 1 },
  { name: "top-right", column: 1, row: 2, cursor: "cursor-nesw-resize", dx: 1, dy: 0 },
  { name: "top-left", column: 2, row: 2, cursor: "cursor-nwse-resize", dx: 0, dy: 0 },
] as const;

const FLOAT_HANDLES: ReadonlyArray<{
  edges: FloatingTileEdges;
  cursor: string;
  style: (rect: FloatingTileRect) => CSSProperties;
}> = [
  {
    edges: { top: true },
    cursor: "cursor-ns-resize",
    style: (r) => ({
      left: pct(r.x),
      top: `calc(${pct(r.y)} - 3px)`,
      width: pct(r.width),
      height: 6,
    }),
  },
  {
    edges: { bottom: true },
    cursor: "cursor-ns-resize",
    style: (r) => ({
      left: pct(r.x),
      top: `calc(${pct(r.y + r.height)} - 3px)`,
      width: pct(r.width),
      height: 6,
    }),
  },
  {
    edges: { left: true },
    cursor: "cursor-ew-resize",
    style: (r) => ({
      left: `calc(${pct(r.x)} - 3px)`,
      top: pct(r.y),
      width: 6,
      height: pct(r.height),
    }),
  },
  {
    edges: { right: true },
    cursor: "cursor-ew-resize",
    style: (r) => ({
      left: `calc(${pct(r.x + r.width)} - 3px)`,
      top: pct(r.y),
      width: 6,
      height: pct(r.height),
    }),
  },
  {
    edges: { top: true, left: true },
    cursor: "cursor-nwse-resize",
    style: (r) => ({
      left: `calc(${pct(r.x)} - 5px)`,
      top: `calc(${pct(r.y)} - 5px)`,
      width: 14,
      height: 14,
    }),
  },
  {
    edges: { top: true, right: true },
    cursor: "cursor-nesw-resize",
    style: (r) => ({
      left: `calc(${pct(r.x + r.width)} - 9px)`,
      top: `calc(${pct(r.y)} - 5px)`,
      width: 14,
      height: 14,
    }),
  },
  {
    edges: { bottom: true, left: true },
    cursor: "cursor-nesw-resize",
    style: (r) => ({
      left: `calc(${pct(r.x)} - 5px)`,
      top: `calc(${pct(r.y + r.height)} - 9px)`,
      width: 14,
      height: 14,
    }),
  },
  {
    edges: { bottom: true, right: true },
    cursor: "cursor-nwse-resize",
    style: (r) => ({
      left: `calc(${pct(r.x + r.width)} - 18px)`,
      top: `calc(${pct(r.y + r.height)} - 18px)`,
      width: 20,
      height: 20,
    }),
  },
];

function cursorMenuAnchor(
  event: ReactMouseEvent,
): { readonly getBoundingClientRect: () => DOMRect } | undefined {
  if (event.clientX <= 0 && event.clientY <= 0) return undefined;
  const rect = new DOMRect(event.clientX, event.clientY, 0, 0);
  return { getBoundingClientRect: () => rect };
}

function TileMenuIconAction({
  label,
  shortcut,
  disabled,
  onClick,
  children,
}: {
  label: string;
  shortcut?: string | null | undefined;
  disabled?: boolean | undefined;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <MenuItem
      variant="icon"
      aria-label={label}
      title={shortcut ? `${label} (${shortcut})` : label}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </MenuItem>
  );
}

function TileContent({
  appearance,
  children,
  style,
  ...props
}: ComponentProps<"div"> & { readonly appearance: TileAppearance | undefined }) {
  const colors = appearance?.colors;
  const scheme = appearance?.scheme;
  const value = colors && scheme ? { colors, scheme } : null;
  const chipVariables = colors
    ? { "--context-chip-message": "initial", ...contextChipVariables(colors) }
    : undefined;
  return (
    <div {...props} style={chipVariables ? { ...style, ...chipVariables } : style}>
      <TileAppearanceContext value={value}>{children}</TileAppearanceContext>
    </div>
  );
}

/** An area a tile can hold besides a terminal, in tiles that belong to no thread. */
export interface TileWorkspaceArea {
  readonly label: string;
  /** The letter that picks it in the chooser. */
  readonly key: string;
  readonly icon: LucideIcon;
  /** Why it cannot open here now. */
  readonly unavailable: string | null;
  /** The tab it opens as; null while that depends on a choice it asks for first. */
  readonly surfaceId: string | null;
  /** Opens it in place of the chooser tab, or asks there what it needs. */
  readonly open: (chooserTabId: string) => void;
}

/** Holds the label of an open alert beside the tile's controls, and clear of a side panel over them. */
function IncidentLabelPlace() {
  const clearanceRef = useDockedToolClearanceRef();
  return (
    <div data-fit-fixed className="shrink-0">
      <div ref={clearanceRef} className="docked-tool-clearance">
        <div ref={tileLabelPlace} className="flex items-center [&_[data-incident-label]]:h-5" />
      </div>
    </div>
  );
}

export function ThreadTileWorkspace(props: {
  threadRef: ScopedThreadRef;
  projectId: ProjectId | null;
  /** Started by the user on this client and still without messages; takes the default layout once. */
  newThread: boolean;
  header: ReactNode;
  sharedTitlebar?: { title: string; glyphSeed: number | undefined; details: ReactNode } | undefined;
  conversation: ReactNode;
  panels: PanelActions;
  runningTerminalIds: readonly string[];
  /** Closes surfaces without their own terminal prompt; the tile already asked. */
  onCloseTileSurfaces: (surfaces: readonly RightPanelSurface[]) => void;
  renderSurface: (
    surface: RightPanelSurface,
    visible: boolean,
    layoutVersion: string,
    focused: boolean,
  ) => ReactNode;
  /**
   * The tiles belong to no thread, as in the drop-down: a new tile or tab opens a terminal at once,
   * these areas open from the chooser, and saved layouts are hidden.
   */
  areas?: ReadonlyArray<TileWorkspaceArea>;
  /** What a chooser tab asks instead of listing the areas, such as which thread an area shows. */
  renderChooserQuestion?: (chooserTabId: string) => ReactNode;
  /** Closes the last tile, once its chooser is all it holds. */
  onCloseLastTile?: () => void;
  renderTerminalTabActions?: (terminalId: string) => ReactNode;
  /** Runs instead of the maximize command when there is only one tile to maximize. */
  onMaximizeOnlyTile?: () => void;
  /** Where the button for minimized tiles goes; without it, a corner above the tiles. */
  minimizedTilesBar?: HTMLElement | null;
  /** Mounted over another workspace: takes tile keys and menu actions only while it holds focus. */
  overlay?: boolean;
}) {
  const compact = useMediaQuery(RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY);
  const isOutgoing = useContext(OutgoingConversationCheck);
  const [comfyTileSpacing, setComfyTileSpacing] = useComfyTileSpacing();
  const threadless = props.areas !== undefined;
  const paddedTiles = comfyTileSpacing && !threadless;
  const panelMotion = usePanelAnimationSettings();
  const gutter = tileGutter(paddedTiles);
  const minimumTileWidth = TILE_MIN_WIDTH_PX + gutter - TILE_GUTTER_PX;
  const sharedTitlebarEnabled = props.sharedTitlebar !== undefined && !compact;
  const savedLayout = useRightPanelStore((state) =>
    selectThreadTileLayout(state.byThreadKey, props.threadRef),
  );
  const workspaceKey = `${props.threadRef.environmentId}:${props.threadRef.threadId}`;
  const focusHistory = useRef<{ key: string; ids: readonly string[] } | null>(null);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- remembers focus changes from any input so navigation can resolve a shared divider
  useLayoutEffect(() => {
    const previous = focusHistory.current?.key === workspaceKey ? focusHistory.current.ids : [];
    const { focusedGroupId } = savedLayout;
    const groups = new Set(getTileGroups(savedLayout).map(({ id }) => id));
    focusHistory.current = {
      key: workspaceKey,
      ids: [focusedGroupId, ...previous.filter((id) => id !== focusedGroupId && groups.has(id))],
    };
  }, [savedLayout, workspaceKey]);
  /** The tile whose bar was pressed, and the one in use until then. */
  const pressedBar = useRef<{ readonly groupId: string; readonly usedBefore: string } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [workspaceWidth, setWorkspaceWidth] = useState(0);
  const [titlebarBounds, setTitlebarBounds] = useState({
    left: 0,
    right: 0,
    width: 0,
    height: 0,
    floatingTop: 0,
    navigationStart: 0,
    sidebarRoom: 0,
    controlWidth: 0,
    terminalSlots: 0,
  });
  const [threadDetailsOpen, setThreadDetailsOpen] = useState(false);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- observes the canvas so split minimums also hold after window resizing; measured before paint so saved ratios never flash at the minimum
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    setWorkspaceWidth(root.clientWidth);
    return observeResize(root, () => setWorkspaceWidth(root.clientWidth));
  }, []);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- measures the fixed chrome that overlaps the tile canvas
  useLayoutEffect(() => {
    const viewport = rootRef.current?.parentElement;
    const shell = viewport?.closest("[data-sidebar-state]");
    const navigation = shell?.querySelector("[data-sidebar-control]");
    const controls = viewport
      ?.closest("[data-tool-sidebar-layout]")
      ?.querySelector("[data-workspace-global-controls]");
    if (!sharedTitlebarEnabled || !viewport || !navigation || !controls) return;
    const update = () => {
      const canvas = viewport.getBoundingClientRect();
      const navigationBounds = navigation.getBoundingClientRect();
      const left = Math.max(0, Math.ceil(navigationBounds.right - canvas.left));
      const navigationStart = Math.max(0, Math.ceil(navigationBounds.left - canvas.left));
      const controlWidth =
        navigation.querySelector<HTMLElement>('[data-sidebar="trigger"]')?.offsetWidth ?? 0;
      const sidebarRoom =
        shell?.getAttribute("data-sidebar-state") === "expanded"
          ? Math.max(0, Math.floor(canvas.left - navigationBounds.left))
          : 0;
      const terminalSlots = navigation.querySelector("[data-dropdown-terminal-toggle]") ? 1 : 0;
      const right = Math.max(0, Math.ceil(canvas.right - controls.getBoundingClientRect().left));
      const width = viewport.clientWidth;
      const height = controls.clientHeight;
      const floatingTop = Math.min(0.8, height / Math.max(1, viewport.clientHeight));
      setTitlebarBounds((current) =>
        current.left === left &&
        current.right === right &&
        current.width === width &&
        current.height === height &&
        current.floatingTop === floatingTop &&
        current.navigationStart === navigationStart &&
        current.sidebarRoom === sidebarRoom &&
        current.controlWidth === controlWidth &&
        current.terminalSlots === terminalSlots
          ? current
          : {
              left,
              right,
              width,
              height,
              floatingTop,
              navigationStart,
              sidebarRoom,
              controlWidth,
              terminalSlots,
            },
      );
    };
    update();
    const pending = { frame: 0 };
    const stop = observeResize([viewport, navigation, controls], () => {
      cancelAnimationFrame(pending.frame);
      pending.frame = requestAnimationFrame(update);
    });
    return () => {
      cancelAnimationFrame(pending.frame);
      stop();
    };
  }, [sharedTitlebarEnabled]);
  const tileLayouts = useSavedTileLayouts(props.threadRef.environmentId, props.projectId);
  const [saveLayout, setSaveLayout] = useState<
    (ReturnType<typeof toSavedTileNode> & { replaceId: string | null }) | null
  >(null);
  const defaultLayout = props.newThread ? tileLayouts.effectiveDefault : null;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- lays out a new draft once the environment's settings name a default layout
  useEffect(() => {
    if (defaultLayout)
      useRightPanelStore
        .getState()
        .applySavedTileLayout(props.threadRef, savedLayoutTree(defaultLayout), true);
  }, [defaultLayout, props.threadRef]);
  const [localDrag, setDragging] = useState<TileDrag | null>(null);
  // A view dragged from the side panel or the drop-down's areas drops like a tab.
  const viewDrag = useViewDragStore((state) => state.drag);
  // A thread dragged from the sidebar or palette over these tiles; null while it is elsewhere.
  const [threadDrag, setThreadDrag] = useState<ThreadTileDrag | null>(null);
  const dragging: TileDrag | null =
    localDrag ??
    (viewDrag
      ? {
          kind: "tab",
          id:
            "open" in viewDrag
              ? viewDrag.surfaceId
              : viewSurface(viewDrag.viewId, props.threadRef, viewDrag.thread, viewDrag.tab).id,
        }
      : threadDrag
        ? THREAD_DROP_DRAG
        : null);
  const [dropTarget, setDropTarget] = useState<TileDrop | null>(null);
  const headerDragBlocked = useRef(false);
  const [resizing, setResizing] = useState(false);
  const [hoveredTileId, setHoveredTileId] = useState<string | null>(null);
  const [hoveredEdges, setHoveredEdges] = useState<{
    ids: string[];
    shift: boolean;
    position: number;
  } | null>(null);
  const [draggedEdges, setDraggedEdges] = useState<{ ids: string[]; shift: boolean }>({
    ids: [],
    shift: false,
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- tracks a modifier pressed while the pointer rests over a divider
  useEffect(() => {
    const update = (event: KeyboardEvent) => {
      if (event.key === "Shift") {
        setHoveredEdges((current) =>
          current && current.shift !== event.shiftKey
            ? { ...current, shift: event.shiftKey }
            : current,
        );
      }
    };
    const clear = () => setHoveredEdges(null);
    window.addEventListener("keydown", update, true);
    window.addEventListener("keyup", update, true);
    window.addEventListener("blur", clear);
    return () => {
      window.removeEventListener("keydown", update, true);
      window.removeEventListener("keyup", update, true);
      window.removeEventListener("blur", clear);
    };
  }, []);
  const [resizeOverride, setResizeOverride] = useState<Extract<
    TileAction,
    { type: "resize" | "resize-focus-pair" | "resize-splits" }
  > | null>(null);
  const [swapGroupId, setSwapGroupId] = useState<string | null>(null);
  const [openMenu, setOpenMenu] = useState<{
    kind: "actions";
    groupId: string;
    full?: boolean;
    tabId?: string;
    anchor?: { readonly getBoundingClientRect: () => DOMRect };
  } | null>(null);
  const skipActionsFinalFocusRef = useRef(false);
  const overflowTabSelected = useRef(false);
  const focusedTabContent = (tabId: string) => {
    const active = document.activeElement;
    const content = rootRef.current?.querySelector(`[data-tile-content="${CSS.escape(tabId)}"]`);
    return active instanceof HTMLElement && content?.contains(active) ? active : null;
  };
  const [renamingTab, setRenamingTab] = useState<{ groupId: string; tabId: string } | null>(null);
  const [closeConfirm, setCloseConfirm] = useState<{
    groupId: string;
    title: string;
    description: string | null;
  } | null>(null);
  const [chooserIndex, setChooserIndex] = useState<{ groupId: string; index: number } | null>(null);
  const gestureResize = useTileResizeGesture({
    rootRef,
    threadRef: props.threadRef,
    panels: props.panels,
    overlay: props.overlay === true,
  });
  const layout = gestureResize
    ? gestureResize.reduce(
        (current, change) =>
          reduceTileAction(
            current,
            change.splitId === "focus-pair-split"
              ? { type: "resize-focus-pair", ratio: change.ratio }
              : { type: "resize", ...change },
          ),
        savedLayout,
      )
    : resizeOverride
      ? reduceTileAction(savedLayout, resizeOverride)
      : savedLayout;
  const { resolvedTheme } = useTheme();
  const customThemes = useCustomThemes();
  const environmentThemes = useAtomValue(environmentThemeDefinitionsAtom);
  const themes = [...BUILT_IN_THEMES, ...customThemes, ...environmentThemes];
  const [tileThemes, setTileThemes] = useLocalStorage(
    tileThemesKey(props.threadRef),
    EMPTY_TILE_PREFERENCES,
    TILE_PREFERENCES,
  );
  const [tabThemes, setTabThemes] = useLocalStorage(
    tabThemesKey(props.threadRef),
    EMPTY_TILE_PREFERENCES,
    TILE_PREFERENCES,
  );
  const [tabNames, setTabNames] = useLocalStorage(
    tabNamesKey(props.threadRef),
    EMPTY_TILE_PREFERENCES,
    TILE_PREFERENCES,
  );
  const [themeRules] = useTerminalThemeRules();
  const terminalThemeMatches = useTerminalThemeMatches();
  const matchedRuleThemeForTab = (tabId: string) => {
    const surface = props.panels.surfaces.find(({ id }) => id === tabId);
    const matchId =
      surface?.kind === "terminal"
        ? terminalThemeMatches[
            terminalThemeMatchKey(
              props.threadRef.environmentId,
              props.threadRef.threadId,
              surface.resourceId,
            )
          ]
        : undefined;
    const rule = themeRules.find(({ id }) => id === matchId);
    return rule?.themeId ? themes.find(({ id }) => id === rule.themeId) : undefined;
  };
  const clearRuleForTab = (tabId: string) => {
    const surface = props.panels.surfaces.find(({ id }) => id === tabId);
    if (surface?.kind === "terminal") {
      clearTerminalThemeMatch(
        terminalThemeMatchKey(
          props.threadRef.environmentId,
          props.threadRef.threadId,
          surface.resourceId,
        ),
      );
    }
  };
  const setTileTheme = (group: TileGroup, themeId: string) => {
    clearRuleForTab(group.activeTabId);
    setTileThemes((previous) => {
      const next = { ...previous };
      if (themeId) next[group.id] = themeId;
      else delete next[group.id];
      return next;
    });
  };
  const setTabTheme = (tabId: string, themeId: string) => {
    clearRuleForTab(tabId);
    setTabThemes((previous) => {
      const next = { ...previous };
      if (themeId) next[tabId] = themeId;
      else delete next[tabId];
      return next;
    });
  };
  const renameTab = (tabId: string, value: string) => {
    const trimmed = value.trim();
    setTabNames((previous) => {
      if ((previous[tabId] ?? "") === trimmed) return previous;
      const next = { ...previous };
      if (trimmed) next[tabId] = trimmed;
      else delete next[tabId];
      return next;
    });
  };
  const renderThemeMenuItems = (emptyLabel: string) => (
    <>
      <MenuRadioItem value="">
        <span className="flex items-center justify-between gap-2">
          {emptyLabel}
          <MenuRadioItemIndicator />
        </span>
      </MenuRadioItem>
      {themes.map((theme) => {
        const colors = getThemeColorsForMode(theme, resolvedTheme) ?? theme.colors;
        return (
          <MenuRadioItem key={theme.id} value={theme.id}>
            <span className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 flex-1 truncate">{theme.label}</span>
              <span aria-hidden className="flex shrink-0">
                {(["canvas", "text", "focus"] as const).map((role) => (
                  <span
                    key={role}
                    className="size-3 border border-current first:rounded-s-sm last:rounded-e-sm"
                    style={{ backgroundColor: colors[role] }}
                  />
                ))}
              </span>
              <MenuRadioItemIndicator />
            </span>
          </MenuRadioItem>
        );
      })}
    </>
  );
  const groups = getTileGroups(layout);
  const tileAppearance = new Map(
    groups.flatMap((group) => {
      const ruleTheme = matchedRuleThemeForTab(group.activeTabId);
      const tabTheme = themes.find(({ id }) => id === tabThemes[group.activeTabId]);
      const tileTheme = themes.find(({ id }) => id === tileThemes[group.id]);
      const theme = ruleTheme ?? tabTheme ?? tileTheme;
      if (!theme) return [];
      const matchingColors = getThemeColorsForMode(theme, resolvedTheme);
      const colors = matchingColors ?? theme.colors;
      const scheme = matchingColors ? resolvedTheme : theme.appearance;
      return [
        [
          group.id,
          {
            id: theme.id,
            contentAppearance: { colors, scheme },
            terminalPalette: [
              colors.terminalBackground,
              colors.terminalForeground,
              colors.terminalCursor,
              colors.terminalSelection,
            ].join("|"),
            style: {
              ...Object.fromEntries(
                Object.entries(colors).map(([role, value]) => [
                  getThemeColorVariable(role as ThemeColorRole),
                  value,
                ]),
              ),
              colorScheme: scheme,
              "--workspace-tile-surface": colors.canvas,
              "--tile-group-accent": colors.focus,
            } as CSSProperties,
          },
        ] as const,
      ];
    }),
  );
  const shownGroups = groups.filter((group) => !group.minimized);
  const minimizedGroups = groups.filter((group) => group.minimized);
  const minimizedStackRef = useRef<HTMLButtonElement>(null);
  const maximized = layout.maximizedGroupId;
  const zoomedIds = new Set([maximized, layout.besideGroupId]);
  const displayRoot = shownDockedRoot(layout);
  const headerInsets = new Map<string, number>();
  const topRow =
    sharedTitlebarEnabled && displayRoot
      ? tileGeometry(displayRoot).groups.filter(({ rect }) => rect.y === 0)
      : [];
  const leadingTile = topRow.find(({ rect }) => rect.x === 0);
  const leadingWidth = leadingTile ? leadingTile.rect.width * titlebarBounds.width : Infinity;
  const navigationBudget =
    titlebarBounds.sidebarRoom >= titlebarBounds.controlWidth
      ? titlebarBounds.sidebarRoom
      : leadingWidth - titlebarBounds.navigationStart - minimumTileWidth;
  const windowNavigation =
    titlebarBounds.controlWidth > 0
      ? fitOverflowCount(
          navigationBudget - titlebarBounds.controlWidth,
          Array.from(
            { length: 5 + titlebarBounds.terminalSlots },
            () => titlebarBounds.controlWidth,
          ),
          WINDOW_OVERFLOW_WIDTH,
        )
      : 0;
  for (const { id, rect } of topRow) {
    const left = rect.x === 0 ? titlebarBounds.left : 0;
    const right = isTopRightTile(rect) ? titlebarBounds.right : 0;
    headerInsets.set(id, left + right);
  }
  const sharedTitlebar =
    sharedTitlebarEnabled &&
    displayRoot !== null &&
    topRow.every(
      ({ id, rect }) =>
        rect.width * titlebarBounds.width >= (headerInsets.get(id) ?? 0) + minimumTileWidth,
    );
  // The drop-down holds many tiles side by side: once one shows an area, each keeps a width it can
  // be read at, and the row scrolls. Tiles of terminals alone divide the width as they always did.
  const readableWidths =
    threadless && groups.some((group) => group.tabs.some((id) => isViewArea(id) || isNewTab(id)))
      ? new Map(
          groups.map((group) => [
            group.id,
            (isViewArea(group.activeTabId)
              ? AREA_TILE_WIDTH_PX
              : isNewTab(group.activeTabId)
                ? CHOOSER_TILE_WIDTH_PX
                : TERMINAL_TILE_WIDTH_PX) - minimumTileWidth,
          ]),
        )
      : undefined;
  const minimumWidth = compact
    ? 0
    : displayRoot
      ? tileMinimumWidth(displayRoot, readableWidths, minimumTileWidth)
      : minimumTileWidth;
  const dockedRoot = displayRoot
    ? workspaceWidth > 0
      ? clampTileWidths(displayRoot, workspaceWidth, readableWidths, minimumTileWidth)
      : displayRoot
    : null;
  const floatingGroups = compact
    ? []
    : shownGroups.filter((group) => group.floating && !zoomedIds.has(group.id));
  const compactGroup = compact ? visibleTileGroups(layout, true)[0]! : shownGroups[0]!;
  const displayGroups = compact
    ? [compactGroup]
    : [...(dockedRoot ? getTileGroups(dockedRoot) : []), ...floatingGroups];
  const dockedGeometry = dockedRoot ? tileGeometry(dockedRoot) : { groups: [], splits: [] };
  const [floatingOverride, setFloatingOverride] = useState<{
    groupId: string;
    rect: FloatingTileRect;
  } | null>(null);
  const floatingTop = sharedTitlebar ? titlebarBounds.floatingTop : 0;
  const keepBelowTitlebar = (rect: FloatingTileRect) =>
    boundFloatingTile({
      ...rect,
      y: Math.max(floatingTop, rect.y),
      height: Math.min(1 - floatingTop, rect.height),
    });
  const topEdgeTiles = new Set(
    sharedTitlebar
      ? dockedGeometry.groups.filter(({ rect }) => rect.y === 0).map(({ id }) => id)
      : [],
  );
  const visibleGroups = compact
    ? [{ id: compactGroup.id, rect: { x: 0, y: 0, width: 1, height: 1 } }]
    : [
        ...dockedGeometry.groups,
        ...floatingGroups.map((group) => ({
          id: group.id,
          rect: keepBelowTitlebar({
            ...(floatingOverride?.groupId === group.id ? floatingOverride.rect : group.floating!),
            width: Math.max(
              (floatingOverride?.groupId === group.id ? floatingOverride.rect : group.floating!)
                .width,
              minimumTileWidth / Math.max(workspaceWidth, minimumWidth),
            ),
          }),
        })),
      ];
  const geometry = { groups: visibleGroups, splits: compact ? [] : dockedGeometry.splits };
  /** A web page is drawn over a whole overlay workspace, so it has to give way to such a tile. */
  const isUnderFloatedTile = (group: TileGroup) => {
    const index = visibleGroups.findIndex(({ id }) => id === group.id);
    const covered = visibleGroups[index];
    if (!covered || (group.floating && layout.focusedGroupId === group.id)) return false;
    return visibleGroups.some(
      ({ id, rect }, other) =>
        id !== group.id &&
        floatingGroups.some((floated) => floated.id === id) &&
        (!group.floating || layout.focusedGroupId === id || other > index) &&
        tilesOverlap(rect, covered.rect),
    );
  };
  const resizeGrid = (line: TileResizeSplit) => {
    if (!dockedRoot || layout.maximizedGroupId) return null;
    const displayed = separateTileDivider(dockedRoot, line.id);
    const saved = displayed && separateTileDivider(layout.root, line.id);
    if (
      !displayed ||
      !saved ||
      !displayed.segments.every((id, index) => id === saved.segments[index])
    )
      return null;
    const { splits } = tileGeometry(displayed.root);
    return {
      segments: displayed.segments,
      splits,
      segmentLines: splits.filter((split) => displayed.segments.includes(split.id)),
    };
  };
  const hoveredLine =
    hoveredEdges?.ids.length === 1
      ? geometry.splits.find((line) => line.id === hoveredEdges.ids[0])
      : undefined;
  const hoveredGrid = hoveredLine && !resizing ? resizeGrid(hoveredLine) : null;
  const hoveredSegment =
    hoveredEdges && hoveredGrid
      ? dividerSegmentAt(hoveredGrid.segmentLines, hoveredEdges.position)
      : undefined;
  const highlightedEdgeIds = resizing
    ? draggedEdges.ids
    : hoveredEdges?.shift
      ? alignedTileDividers(
          geometry.splits,
          geometry.splits.filter((line) => hoveredEdges.ids.includes(line.id)),
        ).map((line) => line.id)
      : hoveredLine
        ? [hoveredLine.id]
        : [];
  const hoverEdges = (event: ReactPointerEvent<HTMLElement>, edges: readonly TileResizeSplit[]) => {
    const bounds = rootRef.current?.getBoundingClientRect();
    setHoveredEdges({
      ids: edges.map((line) => line.id),
      shift: event.shiftKey,
      position: edges.length === 1 && bounds ? pointerAlongDivider(edges[0]!, event, bounds) : 0,
    });
  };
  const dockedCount = shownGroups.filter((group) => !group.floating).length;
  const coveredByTerminal = useDropdownTerminalStore((state) => state.open && !props.overlay);
  const focusedGroupId =
    !coveredByTerminal && (threadless || visibleGroups.length > 1) ? layout.focusedGroupId : null;
  const scrollsSideways = readableWidths !== undefined && minimumWidth > workspaceWidth;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- scrolls the row of tiles, which only the browser can do, to the one that took focus
  useEffect(() => {
    if (!scrollsSideways || !focusedGroupId) return;
    rootRef.current
      ?.querySelector(`[data-tile-group="${CSS.escape(focusedGroupId)}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [scrollsSideways, focusedGroupId]);
  const visibleTabIds = displayGroups.map((group) => group.activeTabId);
  const [mountedTabIds, setMountedTabIds] = useState<string[]>([]);
  const validIds = new Set<string>(props.panels.surfaces.map((surface) => surface.id));
  const mounted = [
    ...new Set([
      ...mountedTabIds.filter((id) => validIds.has(id)),
      ...visibleTabIds.filter((id) => id && id !== CONVERSATION_TAB_ID),
    ]),
  ];
  if (
    mounted.length !== mountedTabIds.length ||
    mounted.some((id, index) => id !== mountedTabIds[index])
  )
    setMountedTabIds(mounted);
  const layoutVersion = JSON.stringify(layout);
  const captureTileLayout = useTileLayoutMotion(
    rootRef,
    minimizedStackRef,
    savedLayout,
    !compact,
    dragging !== null || resizing || gestureResize !== null,
  );
  const currentLayout = () =>
    selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, props.threadRef);
  // Compact shows one tile at a time, so there is no pane width to keep.
  const tooNarrow = (current: ThreadTileLayout, action: TileAction) =>
    !compact && splitTooNarrow(current, action, workspaceWidth, minimumTileWidth);
  const probeIds = { groupId: "split-probe", splitId: "split-probe-split" };
  const newTileTooNarrow = (current: ThreadTileLayout, groupId: string, axis: TileSplitAxis) =>
    tooNarrow(current, {
      type: "new-group",
      targetGroupId: groupId,
      axis,
      side: "after",
      ...probeIds,
    });
  const moveTabTooNarrow = (current: ThreadTileLayout, group: TileGroup, axis: TileSplitAxis) =>
    tooNarrow(current, {
      type: "split",
      tabId: group.activeTabId,
      targetGroupId: group.id,
      axis,
      side: "after",
      ...probeIds,
    });
  /** Applies a tile action; false when a split is refused for want of width. */
  const apply = (
    action: Parameters<ReturnType<typeof useRightPanelStore.getState>["applyTileAction"]>[1],
  ) => {
    if (tooNarrow(currentLayout(), action)) return false;
    if (
      action.type !== "focus" &&
      action.type !== "activate" &&
      action.type !== "resize" &&
      action.type !== "resize-splits" &&
      action.type !== "resize-focus-pair" &&
      action.type !== "new-tab" &&
      action.type !== "pending-area"
    ) {
      captureTileLayout(
        action.type === "minimize-group" || action.type === "restore-minimized"
          ? action
          : undefined,
      );
    }
    useRightPanelStore
      .getState()
      .applyTileAction(
        props.threadRef,
        action.type === "resize" && action.splitId === "focus-pair-split"
          ? { type: "resize-focus-pair", ratio: action.ratio }
          : action,
      );
    return true;
  };
  const pinchLayout = useEffectEvent(
    (groupId: string, direction: "in" | "out", commit: boolean) => {
      const current = currentLayout();
      if (compact || resizing || dragging || gestureResize) return false;
      const visibleCount = getTileGroups(current).filter((group) => !group.minimized).length;
      if (visibleCount < 2) return false;
      if (commit) {
        if (direction === "in" && current.maximizedGroupId !== groupId)
          apply({ type: "maximize", groupId });
        else if (direction === "out" && current.maximizedGroupId)
          apply({ type: "maximize", groupId: null });
      }
      return true;
    },
  );
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- Electron's trackpad pinch arrives as a modified wheel event, which must be canceled at its target
  useEffect(() => {
    const root = rootRef.current;
    if (!root || !isElectron || !isMacPlatform(navigator.platform)) return;
    return bindTilePinch(root, pinchLayout);
  }, []);
  const shortcut = (command: KeybindingCommand) =>
    shortcutLabelForCommand(props.panels.keybindings, command);
  const withShortcut = (label: string, command: KeybindingCommand) => {
    const keys = shortcut(command);
    return keys ? `${label} · ${keys}` : label;
  };
  // Side chats are usually this thread's children, so its relationship shells name their tabs.
  const relationshipShells = useThreadRelationshipShells(useStartedThreadRef(props.threadRef));
  const sideChatRef = (threadId: ThreadId) =>
    scopeThreadRef(props.threadRef.environmentId, threadId);
  const surfaceThreadTitles = useThreadTitles(
    props.panels.surfaces.flatMap((surface) =>
      (surface.kind === "view" || surface.kind === "related-thread") && surface.threadRef
        ? [surface.threadRef]
        : surface.kind === "side-chat"
          ? [sideChatRef(surface.threadId)]
          : [],
    ),
  );
  // A side chat of a related thread, opened from Activity, is no child of this one.
  const sideChatTitles = new Map(
    props.panels.surfaces.flatMap((surface) => {
      if (surface.kind !== "side-chat") return [];
      const title =
        relationshipShells.find((shell) => shell.id === surface.threadId)?.title ||
        surfaceThreadTitles.get(scopedThreadKey(sideChatRef(surface.threadId)));
      return title ? [[surface.threadId, title] as const] : [];
    }),
  );
  const defaultTitle = (id: string) => {
    if (id === CONVERSATION_TAB_ID)
      return (sharedTitlebar && props.sharedTitlebar?.title) || "Main chat";
    if (isNewTab(id))
      return savedLayout.pendingAreas?.[id]
        ? (tileLayoutAreaLabel(savedLayout.pendingAreas[id]!) ?? "New tab")
        : "New tab";
    const surface = props.panels.surfaces.find((entry) => entry.id === id);
    return surface
      ? surfaceTitle(
          surface,
          props.panels.previewSessions,
          props.panels.terminalLabelsById,
          sideChatTitles,
          surfaceThreadTitles,
        )
      : "Choose an area";
  };
  const title = (id: string) => tabNames[id] || defaultTitle(id);
  const activate = (group: TileGroup, tabId: string) => {
    apply({ type: "activate", groupId: group.id, tabId });
    const surface = props.panels.surfaces.find((entry) => entry.id === tabId);
    if (surface) props.panels.onActivate(surface);
  };
  // Letter keys pick an area only while focus is out of the composer and other editors.
  const focusChooser = (groupId: string) =>
    nextFrameForFocus((clicked) => {
      if (clicked) return;
      rootRef.current
        ?.querySelector<HTMLElement>(`[data-tile-chooser="${CSS.escape(groupId)}"]`)
        ?.focus({ preventScroll: true });
    });
  // The new tile or tab is focused, so an opened terminal takes its place.
  const fillNewTab = (groupId: string, sourceTabId?: string) =>
    threadless ? props.panels.onAddTerminal(sourceTabId) : focusChooser(groupId);
  const split = (
    group: TileGroup,
    axis: "horizontal" | "vertical",
    side: "before" | "after" = "after",
  ) => {
    const groupId = randomUUID();
    const added = apply({
      type: "new-group",
      targetGroupId: group.id,
      axis,
      side,
      groupId,
      splitId: randomUUID(),
    });
    if (added) fillNewTab(groupId, group.activeTabId);
  };
  /** Opens the chooser in a new tile, in a tab where that is too narrow, or goes to the open one. */
  const chooseAreaBeside = (group: TileGroup) => {
    let chooser = group.id;
    // Rendered at once, so the next letter picks an area and never reaches the shell.
    flushSync(() => {
      if (isNewTab(group.activeTabId)) return;
      const groupId = randomUUID();
      const added = apply({
        type: "new-group",
        targetGroupId: group.id,
        axis: "horizontal",
        side: "after",
        groupId,
        splitId: randomUUID(),
      });
      if (added) chooser = groupId;
      else apply({ type: "new-tab", groupId: group.id, tabId: newTabId(randomUUID()) });
    });
    rootRef.current
      ?.querySelector<HTMLElement>(`[data-tile-chooser="${CSS.escape(chooser)}"]`)
      ?.focus({ preventScroll: true });
  };
  const moveTabToNewTile = (group: TileGroup, axis: "horizontal" | "vertical") =>
    apply({
      type: "split",
      tabId: group.activeTabId,
      targetGroupId: group.id,
      axis,
      side: "after",
      groupId: randomUUID(),
      splitId: randomUUID(),
    });
  const canFloat = (group: TileGroup) =>
    Boolean(group.floating) ||
    getTileGroups(currentLayout()).filter((entry) => !entry.floating && !entry.minimized).length >
      1;
  const anchoredFloat = (groupId: string) => {
    const root = dockedTiles(currentLayout().root);
    const docked = root && tileGeometry(root).groups.find((entry) => entry.id === groupId)?.rect;
    const workspace = rootRef.current;
    if (!docked || !workspace?.clientHeight) return DEFAULT_FLOATING_TILE;
    const bar = parseFloat(getComputedStyle(workspace).getPropertyValue("--tile-titlebar-height"));
    return firstFloatingTile(docked, (bar || 0) / workspace.clientHeight);
  };
  const toggleFloat = (group: TileGroup) => {
    if (!canFloat(group)) return;
    apply(
      group.floating
        ? { type: "restore-group", groupId: group.id }
        : {
            type: "float-group",
            groupId: group.id,
            rect: group.lastFloating ?? anchoredFloat(group.id),
          },
    );
  };
  /** The only tab left is a chooser with nothing to close into, so its host closes the tiles. */
  const closeLastChooser = (tabId: string) => {
    if (!props.onCloseLastTile || !isNewTab(tabId)) return false;
    if (getTileGroups(currentLayout()).flatMap((group) => group.tabs).length > 1) return false;
    props.onCloseLastTile();
    return true;
  };
  /** The tile to go on in once this one is gone: the one in use before its bar was pressed. */
  const usedBeside = (groupId: string) => {
    const { groupId: pressed, usedBefore } = pressedBar.current ?? {};
    return pressed === groupId &&
      getTileGroups(currentLayout()).some((entry) => entry.id === usedBefore && !entry.minimized)
      ? usedBefore
      : undefined;
  };
  /** Focuses a tile after another went. A menu item or dialog that asked for it lets go only later. */
  const goOnIn = (groupId: string) => {
    if (document.activeElement?.closest('[role="menu"], [role="alertdialog"]'))
      nextFrameForFocus((clicked) => {
        if (!clicked) focus(groupId);
      });
    else focus(groupId);
  };
  const closeTileNow = (groupId: string) => {
    const group = getTileGroups(currentLayout()).find((entry) => entry.id === groupId);
    if (!group || (group.tabs.length === 1 && closeLastChooser(group.activeTabId))) return;
    const surfaces = props.panels.surfaces.filter((surface) => group.tabs.includes(surface.id));
    const next = usedBeside(groupId);
    if (surfaces.length) props.onCloseTileSurfaces(surfaces);
    apply({ type: "close-group", groupId });
    if (next) goOnIn(next);
  };
  const closeTile = (groupId: string) => {
    const group = getTileGroups(currentLayout()).find((entry) => entry.id === groupId);
    if (!group) return;
    const confirmation = tileCloseConfirmation({
      tabIds: group.tabs,
      surfaces: props.panels.surfaces,
      runningTerminalIds: props.runningTerminalIds,
      terminalLabelsById: props.panels.terminalLabelsById,
    });
    if (confirmation) setCloseConfirm({ groupId, ...confirmation });
    else closeTileNow(groupId);
  };
  const closeTab = (tabId: string) => {
    const owner = getTileGroups(currentLayout()).find((group) => group.tabs.includes(tabId));
    // Only a close that removes the focused element moves focus; middle-clicking a background
    // tab leaves the user's caret where it is.
    const escaped = CSS.escape(tabId);
    const active = document.activeElement;
    const holdsFocus =
      active instanceof Element &&
      (active.closest(`[data-tile-content="${escaped}"]`) !== null ||
        active.closest(".workspace-tile-tab")?.querySelector(`[data-tab-id="${escaped}"]`) !=
          null ||
        (owner?.tabs.length === 1 &&
          active.closest(`[data-tile-group="${CSS.escape(owner.id)}"]`) !== null));
    const next = owner && usedBeside(owner.id);
    if (owner && holdsFocus) parkFocus(owner.id);
    if (tabThemes[tabId]) {
      setTabThemes((previous) => {
        if (!(tabId in previous)) return previous;
        const next = { ...previous };
        delete next[tabId];
        return next;
      });
    }
    if (tabNames[tabId]) {
      setTabNames((previous) => {
        if (!(tabId in previous)) return previous;
        const next = { ...previous };
        delete next[tabId];
        return next;
      });
    }
    const surface = props.panels.surfaces.find((entry) => entry.id === tabId);
    const inMenu = active?.closest('[role="menu"]') != null;
    const goOn = () => {
      const after = currentLayout();
      const groups = getTileGroups(after);
      const stays = owner && groups.some((group) => group.id === owner.id);
      const isKept = groups.some((group) => group.tabs.includes(tabId));
      if (isKept && owner && (holdsFocus || inMenu)) goOnIn(next ?? owner.id);
      else if (holdsFocus) goOnIn(stays ? owner.id : (next ?? after.focusedGroupId));
      else if (inMenu) {
        // The menu had the keyboard, and goes with the tile.
        if (!stays && next) goOnIn(next);
      } else if (active instanceof HTMLElement && active !== document.activeElement)
        active.focus({ preventScroll: true });
    };
    // A terminal closes only after its question, even when there is nothing to ask.
    const closing = surface ? props.panels.onCloseSurface(surface) : undefined;
    if (!surface && !closeLastChooser(tabId)) apply({ type: "close-tab", tabId });
    if (closing) void closing.then(goOn);
    else goOn();
  };
  const offerConversationBack = (before: ThreadTileLayout) => {
    const { threadRef } = props;
    const { focusedGroupId, root } = currentLayout();
    const choosing = getTileGroups(root).some(
      (group) => group.id === focusedGroupId && isNewTab(group.activeTabId),
    );
    const newTab = shortcut("workspace.tile.newTab");
    const areaKey = TILE_AREAS.find((area) => area.label === "Main chat")?.key;
    const id = toastManager.add(
      stackedThreadToast({
        type: "info",
        title: "Main chat closed",
        ...(areaKey && choosing
          ? { description: `To open it yourself, press ${areaKey.toUpperCase()}.` }
          : newTab && areaKey
            ? {
                description: `To open it yourself, press ${newTab}, then ${areaKey.toUpperCase()}.`,
              }
            : {}),
        actionProps: {
          children: "Reopen",
          onClick: () => {
            toastManager.close(id);
            useRightPanelStore
              .getState()
              .applyTileAction(threadRef, { type: "reopen-conversation", before });
            focusThreadDraft(threadRef);
          },
        },
        data: { threadRef },
      }),
    );
  };
  const leaderSignTile =
    visibleGroups.find((group) => group.id === layout.focusedGroupId) ?? visibleGroups[0];
  const openNewTab = (groupId: string) => {
    apply({ type: "new-tab", groupId, tabId: newTabId(randomUUID()) });
    fillNewTab(groupId);
  };
  // A chooser unmounts once its area arrives or it closes. Focus left on it would drop to the
  // page, and workspace focus recovery would hand it to the composer, in another tile.
  const parkFocus = (groupId: string) =>
    rootRef.current
      ?.querySelector<HTMLElement>(`[data-tile-group="${CSS.escape(groupId)}"]`)
      ?.focus({ preventScroll: true });
  const focus = (groupId: string) => {
    const group = getTileGroups(currentLayout()).find((entry) => entry.id === groupId);
    if (!group) return;
    if (threadless)
      requestAnimationFrame(() =>
        rootRef.current
          ?.querySelector(`[data-tile-group="${CSS.escape(groupId)}"]`)
          ?.scrollIntoView({ block: "nearest", inline: "nearest" }),
      );
    if (isNewTab(group.activeTabId)) {
      apply({ type: "focus", groupId });
      focusChooser(groupId);
      return;
    }
    activate(group, group.activeTabId);
    const surface = props.panels.surfaces.find((entry) => entry.id === group.activeTabId);
    if (surface?.kind === "terminal") return;
    nextFrameForFocus((clicked) => {
      const content = rootRef.current?.querySelector<HTMLElement>(
        `[data-tile-content="${CSS.escape(group.activeTabId)}"]`,
      );
      if (clicked || !content || content.contains(document.activeElement)) return;
      const target =
        group.activeTabId === CONVERSATION_TAB_ID || surface?.kind === "preview"
          ? (content.querySelector<HTMLElement>(
              '[contenteditable="true"], textarea, [role="textbox"]',
            ) ?? content)
          : content;
      target.focus({ preventScroll: true });
    });
  };
  const minimize = (groupId: string) => {
    const next = usedBeside(groupId);
    apply({ type: "minimize-group", groupId });
    goOnIn(next ?? currentLayout().focusedGroupId);
  };
  const restoreMinimized = (groupId: string | null) => {
    apply({ type: "restore-minimized", groupId });
    if (groupId) focus(groupId);
  };
  const tabMenuItems = (
    group: TileGroup,
    tabIds: readonly string[],
    selectTab?: (tabId: string) => void,
  ) =>
    tabIds.map((tabId) => {
      const surface = props.panels.surfaces.find((entry) => entry.id === tabId);
      const icon = surface ? (
        <SurfaceIcon
          surface={surface}
          previewUrl={null}
          previewCapturedUrl={null}
          theme={resolvedTheme}
          environmentId={props.threadRef.environmentId}
          pullRequestStatusSeed={undefined}
        />
      ) : isNewTab(tabId) ? (
        <PanelTop />
      ) : (
        <MessagesSquare />
      );
      const label = <span className="min-w-0 flex-1 truncate">{title(tabId)}</span>;
      return (
        <MenuRadioItem
          key={tabId}
          value={tabId}
          closeOnClick
          onClick={() => {
            if (selectTab) selectTab(tabId);
            else activate(group, tabId);
          }}
        >
          <span className="flex items-center gap-2">
            <span
              className="shrink-0 text-right tabular-nums text-muted-foreground"
              style={{ width: `${String(group.tabs.length).length + 1}ch` }}
            >
              {group.tabs.indexOf(tabId) + 1}.
            </span>
            {icon}
            {label}
            <MenuRadioItemIndicator />
          </span>
        </MenuRadioItem>
      );
    });
  const panel = props.panels;
  const areaRuns: Record<TileAreaLabel, [boolean, (() => void) | undefined]> = {
    "Main chat": [true, undefined],
    Browser: [panel.browserAvailable, panel.onAddBrowser],
    Terminal: [panel.terminalAvailable, panel.onAddTerminal],
    Files: [panel.filesAvailable, panel.onAddFiles],
    Notes: [Boolean(panel.onAddNotes), panel.onAddNotes],
    Diff: [panel.diffAvailable, panel.onAddDiff],
    "Pull request": [panel.pullRequestAvailable, panel.onAddPullRequest],
    "Linked pull requests": [panel.pullRequestsAvailable, panel.onAddPullRequests],
    Device: [panel.deviceAvailable, panel.onAddDevice],
    "Side chat": [panel.sideChatAvailable === true, panel.onAddSideChat],
  };
  // A view area opens that view of this thread; one whose view no longer exists closes its tab.
  const pendingRun = (tabId: string, area: TileArea): [boolean, () => void] => {
    if (!isViewArea(area)) {
      const [enabled, run] = areaRuns[TILE_LAYOUT_AREA_LABELS[area]];
      return [enabled, () => run?.()];
    }
    const target = migrateViewTarget(area.slice("view:".length));
    return [
      true,
      target
        ? () =>
            useRightPanelStore
              .getState()
              .openView(
                props.threadRef,
                target.view,
                null,
                undefined,
                viewTabOf(target.view, target.section),
              )
        : () => apply({ type: "close-tab", tabId }),
    ];
  };
  const openablePending = Object.entries(savedLayout.pendingAreas ?? {}).filter(
    ([tabId, area]) => pendingRun(tabId, area)[0],
  );
  const requestedPending = useRef(new Set<string>());
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- opens a fresh surface for each saved-layout placeholder once its area becomes available
  useEffect(() => {
    for (const [tabId, area] of openablePending) {
      if (requestedPending.current.has(tabId)) continue;
      requestedPending.current.add(tabId);
      pendingRun(tabId, area)[1]();
    }
  });
  const chatGroup = groups.find((group) => group.tabs.includes(CONVERSATION_TAB_ID));
  const areaChoices: ReadonlyArray<{
    label: string;
    icon: LucideIcon;
    key: string;
    enabled: boolean;
    /** Why the area can't open here; choosing it shows where it already is. */
    openElsewhere: string | null;
    run: (groupId: string) => void;
  }> = (() => {
    const runs = areaRuns;
    const areas = threadless ? TILE_AREAS.filter((area) => area.label === "Terminal") : TILE_AREAS;
    const builtIn = areas.map(({ label, key }) => {
      const [enabled, run] = runs[label];
      return {
        label,
        icon: TILE_AREA_ICONS[label],
        key,
        enabled,
        openElsewhere:
          label === "Main chat" && chatGroup
            ? `Main chat is open in tile ${groups.indexOf(chatGroup) + 1}`
            : null,
        run: (groupId: string) => {
          if (label === "Main chat" && chatGroup) {
            activate(chatGroup, CONVERSATION_TAB_ID);
            focus(chatGroup.id);
            return;
          }
          if (!enabled) {
            const group = getTileGroups(currentLayout()).find((entry) => entry.id === groupId);
            const area = (
              Object.keys(TILE_LAYOUT_AREA_LABELS) as Array<keyof typeof TILE_LAYOUT_AREA_LABELS>
            ).find((area) => TILE_LAYOUT_AREA_LABELS[area] === label);
            if (group && area) apply({ type: "pending-area", tabId: group.activeTabId, area });
            return;
          }
          parkFocus(groupId);
          if (label === "Main chat")
            apply({ type: "move", tabId: CONVERSATION_TAB_ID, targetGroupId: groupId });
          else {
            apply({ type: "focus", groupId });
            run?.();
          }
          focus(groupId);
        },
      };
    });
    const extra = (props.areas ?? []).map((area) => {
      const home = groups.find((group) => area.surfaceId && group.tabs.includes(area.surfaceId));
      return {
        label: area.label,
        icon: area.icon,
        key: area.key,
        enabled: area.unavailable === null,
        openElsewhere:
          area.unavailable ??
          (home ? `${area.label} is open in tile ${groups.indexOf(home) + 1}` : null),
        run: (groupId: string) => {
          if (area.unavailable !== null) return;
          if (home && area.surfaceId) {
            activate(home, area.surfaceId);
            focus(home.id);
            return;
          }
          const group = getTileGroups(currentLayout()).find((entry) => entry.id === groupId);
          if (!group) return;
          parkFocus(groupId);
          apply({ type: "focus", groupId });
          area.open(group.activeTabId);
          if (area.surfaceId) focus(groupId);
        },
      };
    });
    return [...builtIn, ...extra];
  })();
  const firstOpenable = Math.max(
    0,
    areaChoices.findIndex((choice) => !choice.openElsewhere),
  );
  const saveLayoutAs = (replaceId: string | null = null) => {
    setSaveLayout({ ...toSavedTileNode(currentLayout()), replaceId });
  };
  const applySavedLayout = (layout: SavedTileLayout) => {
    captureTileLayout();
    useRightPanelStore.getState().applySavedTileLayout(props.threadRef, savedLayoutTree(layout));
    focus(currentLayout().focusedGroupId);
  };
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- registers workspace commands, window keys and native browser menu actions for this mounted thread
  useEffect(() => {
    const currentGroup = () => {
      const current = currentLayout();
      return getTileGroups(current).find((entry) => entry.id === current.focusedGroupId);
    };
    const visibleGeometry = (restored = false) => {
      const current = currentLayout();
      const root = restored ? dockedTiles(current.root) : shownDockedRoot(current);
      return [
        ...(root ? tileGeometry(root).groups : []),
        ...getTileGroups(current)
          .filter(
            (group) =>
              group.floating &&
              !group.minimized &&
              (restored ||
                (group.id !== current.maximizedGroupId && group.id !== current.besideGroupId)),
          )
          .map((group) => ({ id: group.id, rect: group.floating! })),
      ];
    };
    const moveFocus = (direction: "left" | "right" | "up" | "down") => {
      const group = currentGroup();
      if (!group) return;
      const current = currentLayout();
      const recent = focusHistory.current?.ids;
      const findTarget = (restored = false) =>
        directionalTile(visibleGeometry(restored), group.id, direction, recent);
      // A pair moves within itself first; any other move from a maximized view restores the
      // layout and goes where the tiles sit there.
      const shown = current.besideGroupId ? findTarget() : null;
      if (shown || !current.maximizedGroupId) {
        const next = shown ?? findTarget();
        if (next) focus(next);
        return;
      }
      const next = findTarget(true);
      if (!next) return;
      apply({ type: "maximize", groupId: null });
      focus(next);
    };
    const focusNumberedTile = (index: number) => {
      const current = currentLayout();
      const group = getTileGroups(current)[index];
      if (!group) return;
      if (
        current.maximizedGroupId &&
        group.id !== current.focusedGroupId &&
        group.id !== current.maximizedGroupId &&
        (compact || !visibleGeometry().some((tile) => tile.id === group.id))
      ) {
        apply({ type: "maximize", groupId: null });
      }
      focus(group.id);
    };
    const newTile = (direction: "left" | "right" | "up" | "down") => {
      const group = currentGroup();
      if (!group) return;
      split(
        group,
        direction === "left" || direction === "right" ? "horizontal" : "vertical",
        direction === "left" || direction === "up" ? "before" : "after",
      );
    };
    const nextTab = (offset: number) => {
      const group = currentGroup();
      if (!group) return;
      // The hidden tab's content may hold focus; keep it in this tile, then move it to the new tab.
      parkFocus(group.id);
      activate(
        group,
        group.tabs[
          (group.tabs.indexOf(group.activeTabId) + offset + group.tabs.length) % group.tabs.length
        ]!,
      );
      focus(group.id);
    };
    const actions = {
      "workspace.tile.focusPair": () => {
        const current = currentLayout();
        if (current.besideGroupId) apply({ type: "maximize", groupId: null });
        else if (current.maximizedGroupId)
          setOpenMenu({ kind: "actions", groupId: current.maximizedGroupId, full: true });
        else apply({ type: "maximize", groupId: current.focusedGroupId });
      },
      "workspace.tile.rotate": () => apply({ type: "rotate" }),
      "workspace.tile.swap": () => {
        const current = currentLayout();
        if (current.besideGroupId) apply({ type: "swap-beside" });
        else setSwapGroupId(current.focusedGroupId);
      },
      ...Object.fromEntries(
        Array.from({ length: 9 }, (_, index) => [
          [`workspace.tile.focus.${index + 1}`, () => focusNumberedTile(index)] as const,
          [
            `workspace.tile.tab.${index + 1}`,
            () => {
              const group = currentGroup();
              const tab = group?.tabs[index];
              if (!group || !tab) return;
              parkFocus(group.id);
              activate(group, tab);
              focus(group.id);
            },
          ] as const,
        ]).flat(),
      ),
      "workspace.tile.float": () => {
        const group = currentGroup();
        if (group) toggleFloat(group);
      },
      "workspace.tile.newTab": () => {
        const group = currentGroup();
        if (group) openNewTab(group.id);
      },
      ...(threadless
        ? {
            "workspace.tile.chooseArea": () => {
              const group = currentGroup();
              if (group) chooseAreaBeside(group);
            },
          }
        : {}),
      "workspace.tile.closeTab": () => {
        const group = currentGroup();
        if (!group) return;
        const before = currentLayout();
        closeTab(group.activeTabId);
        // One key after the leader is easily pressed by accident, and no single key undoes it.
        if (group.activeTabId === CONVERSATION_TAB_ID) offerConversationBack(before);
      },
      "workspace.tile.closeAllTabs": () => {
        const group = currentGroup();
        if (group) closeTile(group.id);
      },
      "workspace.tile.actions": () => {
        const group = currentGroup();
        if (group) setOpenMenu({ kind: "actions", groupId: group.id, full: true });
      },
      "workspace.tile.focusLeft": () => moveFocus("left"),
      "workspace.tile.focusRight": () => moveFocus("right"),
      "workspace.tile.focusUp": () => moveFocus("up"),
      "workspace.tile.focusDown": () => moveFocus("down"),
      "workspace.tile.splitLeft": () => newTile("left"),
      "workspace.tile.splitRight": () => newTile("right"),
      "workspace.tile.splitUp": () => newTile("up"),
      "workspace.tile.splitDown": () => newTile("down"),
      "workspace.tile.maximize": () => {
        const current = currentLayout();
        if (props.onMaximizeOnlyTile && getTileGroups(current).length === 1) {
          props.onMaximizeOnlyTile();
          return;
        }
        apply({
          type: "maximize",
          groupId: current.maximizedGroupId ? null : current.focusedGroupId,
        });
      },
      "workspace.tile.previousTab": () => nextTab(-1),
      "workspace.tile.nextTab": () => nextTab(1),
    };
    const commands: CommandHandlers = Object.fromEntries(
      Object.entries(actions).map(([command, run]) => [
        command,
        (event: KeyboardEvent) => {
          event.preventDefault();
          event.stopPropagation();
          run();
        },
      ]),
    );
    const blockedTarget = (target: EventTarget | null) =>
      target instanceof Element &&
      Boolean(
        target.closest(
          '[role="dialog"], [role="alertdialog"], [role="menu"], [data-keybinding-capture]',
        ),
      );
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        isOutgoing() ||
        event.defaultPrevented ||
        event.isComposing ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        blockedTarget(event.target) ||
        (event.target instanceof Element &&
          event.target.closest("[data-terminal-owner], .xterm")) ||
        document.querySelector('[role="menu"], [role="dialog"], [role="alertdialog"]')
      )
        return;
      const current = currentLayout();
      const group = getTileGroups(current).find((entry) => entry.id === current.focusedGroupId);
      const editing =
        event.target instanceof HTMLElement &&
        (event.target.isContentEditable ||
          /^(?:INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName) ||
          event.target.closest('[role="textbox"]') !== null);
      // Enter and arrows belong to whatever control has focus; the chooser takes them only
      // from the page, its tile or its own box. Letters and Esc also work from its choices.
      const target = event.target instanceof Element ? event.target : null;
      const onChooser =
        event.target === document.body ||
        (target?.matches("[data-tile-group], [data-tile-chooser]") &&
          (target.getAttribute("data-tile-group") ?? target.getAttribute("data-tile-chooser")) ===
            group?.id);
      const inChooser =
        onChooser ||
        target?.closest("[data-tile-chooser]")?.getAttribute("data-tile-chooser") === group?.id;
      if (
        group &&
        isNewTab(group.activeTabId) &&
        !editing &&
        inChooser &&
        !props.renderChooserQuestion?.(group.activeTabId)
      ) {
        const choices = areaChoices;
        const index = chooserIndex?.groupId === group.id ? chooserIndex.index : firstOpenable;
        const key = event.key.toLowerCase();
        const byKey = choices.find((choice) => choice.key === key);
        const step =
          event.key === "ArrowRight" || event.key === "ArrowDown"
            ? 1
            : event.key === "ArrowLeft" || event.key === "ArrowUp"
              ? -1
              : 0;
        if (byKey || event.key === "Escape" || (onChooser && (step || event.key === "Enter"))) {
          event.preventDefault();
          // The key that opened the list may still be held down.
          if (event.repeat && !step) return;
          if (step) {
            // Arrows pass over areas already open elsewhere; their letter still finds them.
            let next = index;
            do next = (next + step + choices.length) % choices.length;
            while (choices[next]?.openElsewhere && next !== index);
            setChooserIndex({ groupId: group.id, index: next });
          } else if (event.key === "Escape") {
            if (closeLastChooser(group.activeTabId)) return;
            const cameFrom = focusHistory.current?.ids.find((id) => id !== group.id);
            parkFocus(group.id);
            apply({ type: "close-tab", tabId: group.activeTabId });
            const after = currentLayout();
            const closed = !getTileGroups(after).some((entry) => entry.id === group.id);
            focus((closed ? cameFrom : undefined) ?? after.focusedGroupId);
          } else (byKey ?? choices[index])?.run(group.id);
          return;
        }
      }
      if (
        event.key === "Escape" &&
        current.maximizedGroupId &&
        !props.panels.getShortcutContext().terminalFocus
      ) {
        event.preventDefault();
        apply({ type: "maximize", groupId: null });
        focus(current.focusedGroupId);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    const disposers = [
      () => window.removeEventListener("keydown", onKeyDown),
      registerCommands(commands, {
        capture: true,
        keybindings: () => props.panels.keybindings,
        context: props.panels.getShortcutContext,
        when: (event) =>
          !gestureResize &&
          !event.isComposing &&
          !(
            event.target instanceof Element &&
            event.target.closest('[role="dialog"], [role="alertdialog"], [data-keybinding-capture]')
          ) &&
          ownsTileInput(rootRef.current, event.target, props.overlay === true),
      }),
      ...Object.entries(actions).map(([command, run]) =>
        registerMenuAction(command, () =>
          ownsTileInput(rootRef.current, document.activeElement, props.overlay === true)
            ? run()
            : false,
        ),
      ),
    ];
    for (const surface of props.panels.surfaces) {
      if (surface.kind !== "preview" || !surface.resourceId) continue;
      const nativeId = props.panels.previewRuntimeTabId?.(surface.resourceId) ?? surface.resourceId;
      disposers.push(
        registerMenuAction(`workspace.tile.browserFocused:${nativeId}`, () => {
          const owner = getTileGroups(currentLayout()).find((group) =>
            group.tabs.includes(surface.id),
          );
          if (owner) activate(owner, surface.id);
        }),
      );
    }
    return () => {
      for (const dispose of disposers) dispose();
    };
  });
  const runLayoutAction = useEffectEvent((kind: string, layoutId: string) => {
    const layout = tileLayouts.layouts.find((entry) => entry.id === layoutId);
    if (!layout || isOutgoing()) return;
    if (kind === "apply") applySavedLayout(layout);
    else if (kind === "replace") saveLayoutAs(layout.id);
    else if (kind === "projectDefault") tileLayouts.setProjectDefault(layout.id);
    else tileLayouts.setGlobalDefault(layout.id);
  });
  const saveLayoutFromMenu = useEffectEvent(() => (isOutgoing() ? undefined : saveLayoutAs()));
  const setProjectLayoutDefault = useEffectEvent((id: null | undefined) =>
    isOutgoing() ? undefined : tileLayouts.setProjectDefault(id),
  );
  const clearGlobalLayoutDefault = useEffectEvent(() => tileLayouts.setGlobalDefault(null));
  const layoutIds = tileLayouts.layouts.map((layout) => layout.id).join("\n");
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- registers the palette's saved-layout actions for this mounted thread
  useEffect(() => {
    if (threadless) return;
    const disposers = [
      registerMenuAction("workspace.tile.layout.save", () => saveLayoutFromMenu()),
      registerMenuAction("workspace.tile.layout.inheritProject", () =>
        setProjectLayoutDefault(undefined),
      ),
      registerMenuAction("workspace.tile.layout.clearProject", () => setProjectLayoutDefault(null)),
      registerMenuAction("workspace.tile.layout.clearGlobal", () => clearGlobalLayoutDefault()),
      ...(layoutIds ? layoutIds.split("\n") : []).flatMap((layoutId) =>
        ["apply", "replace", "projectDefault", "globalDefault"].map((kind) =>
          registerMenuAction(`workspace.tile.layout.${kind}:${layoutId}`, () =>
            runLayoutAction(kind, layoutId),
          ),
        ),
      ),
    ];
    return () => {
      for (const dispose of disposers) dispose();
    };
  }, [layoutIds, threadless]);

  const resize = (event: ReactPointerEvent<HTMLElement>, edges: readonly TileResizeSplit[]) => {
    if (event.button !== 0 || !edges.length) return;
    const handle = rootRef.current;
    const bounds = handle?.getBoundingClientRect();
    if (!handle || !bounds?.width || !bounds.height) return;
    event.preventDefault();
    // The junction can merge with a nearby one while snapping, so the canvas holds capture.
    handle.setPointerCapture(event.pointerId);
    handle.style.cursor = getComputedStyle(event.currentTarget).cursor;
    setResizing(true);
    const shared = edges.length === 1 ? edges[0] : undefined;
    const grid = shared ? resizeGrid(shared) : null;
    const splits = grid?.splits ?? geometry.splits;
    const segment =
      shared && grid
        ? dividerSegmentAt(grid.segmentLines, pointerAlongDivider(shared, event, bounds))
        : undefined;
    const startingEdges = segment ? [segment] : edges;
    const selected = new Set(startingEdges.map(({ id }) => id));
    setDraggedEdges({ ids: edges.map(({ id }) => id), shift: false });
    const changes = new Map<string, number>();
    const currentSplits = () =>
      splits.map((line) => ({ ...line, ratio: changes.get(line.id) ?? line.ratio }));
    let linked = false;
    let lines = startingEdges;
    let lastPoint = { x: event.clientX, y: event.clientY };
    let anchor = lastPoint;
    let latest: typeof resizeOverride = null;

    const update = (shift: boolean) => {
      if (linked !== shift) {
        linked = shift;
        anchor = lastPoint;
        lines = linked
          ? rejoinTileDividers(splits, currentSplits(), startingEdges)
          : currentSplits().filter(({ id }) => selected.has(id));
      }
      const ids = lines.map(({ id }) => id);
      setDraggedEdges((current) =>
        current.shift === shift &&
        current.ids.length === ids.length &&
        current.ids.every((id, index) => id === ids[index])
          ? current
          : { ids, shift },
      );
      const delta = {
        x: (lastPoint.x - anchor.x) / bounds.width,
        y: (lastPoint.y - anchor.y) / bounds.height,
      };
      if (linked) {
        for (const line of lines) {
          const axis = line.axis === "horizontal" ? "x" : "y";
          const size = axis === "x" ? line.rect.width : line.rect.height;
          delta[axis] = Math.max(
            (clampTileSplitRatio(0) - line.ratio) * size,
            Math.min((clampTileSplitRatio(1) - line.ratio) * size, delta[axis]),
          );
        }
      }
      const moving = new Set(lines.map(({ id }) => id));
      const neighbors = linked ? [] : currentSplits().filter(({ id }) => !moving.has(id));
      for (const line of lines) {
        const ratio = resizeTileRatio(line, delta);
        changes.set(
          line.id,
          linked
            ? ratio
            : snapTileResizeRatio(
                line,
                ratio,
                neighbors,
                line.axis === "horizontal" ? bounds.width : bounds.height,
              ),
        );
      }
      const updates = [...changes].map(([splitId, ratio]) => ({ splitId, ratio }));
      const first = updates[0]!;
      latest =
        grid && shared
          ? { type: "resize-splits", changes: updates, separate: shared.id }
          : updates.length > 1
            ? { type: "resize-splits", changes: updates }
            : first.splitId === "focus-pair-split"
              ? { type: "resize-focus-pair", ratio: first.ratio }
              : { type: "resize", ...first };
      setResizeOverride(latest);
    };
    if (event.shiftKey) update(true);
    const move = (next: PointerEvent) => {
      if (next.pointerId !== event.pointerId) return;
      lastPoint = { x: next.clientX, y: next.clientY };
      update(next.shiftKey);
    };
    const modifier = (next: KeyboardEvent) => {
      if (next.key === "Shift" && linked !== next.shiftKey) update(next.shiftKey);
    };
    const stop = (next: PointerEvent) => {
      if (next.pointerId !== event.pointerId) return;
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", stop);
      handle.removeEventListener("pointercancel", stop);
      handle.removeEventListener("lostpointercapture", stop);
      window.removeEventListener("keydown", modifier, true);
      window.removeEventListener("keyup", modifier, true);
      handle.style.removeProperty("cursor");
      if (next.type === "pointerup" && latest) {
        if (grid && shared && latest.type === "resize-splits") {
          const ratio = changes.get(grid.segments[0]!) ?? shared.ratio;
          if (
            grid.segments.every((id) => Math.abs((changes.get(id) ?? shared.ratio) - ratio) < 1e-9)
          ) {
            apply({
              type: "resize-splits",
              changes: [
                ...latest.changes.filter((change) => !grid.segments.includes(change.splitId)),
                { splitId: shared.id, ratio },
              ],
            });
          } else apply(latest);
        } else apply(latest);
      }
      setDraggedEdges({ ids: [], shift: false });
      setResizeOverride(null);
      setResizing(false);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", stop);
    handle.addEventListener("pointercancel", stop);
    handle.addEventListener("lostpointercapture", stop);
    window.addEventListener("keydown", modifier, true);
    window.addEventListener("keyup", modifier, true);
  };
  const locateDrop = (
    event: { clientX: number; clientY: number },
    excludedId?: string,
    drag = dragging,
  ): TileDrop | null => {
    const bounds = rootRef.current?.getBoundingClientRect();
    if (!bounds || !bounds.width || !bounds.height) return null;
    const x = (event.clientX - bounds.left) / bounds.width;
    const y = (event.clientY - bounds.top) / bounds.height;
    const hovered = tileDropOrder(
      visibleGroups,
      floatingGroups.some((group) => group.id === layout.focusedGroupId)
        ? layout.focusedGroupId
        : null,
    ).find(
      ({ id, rect }) =>
        id !== excludedId &&
        x >= rect.x &&
        x <= rect.x + rect.width &&
        y >= rect.y &&
        y <= rect.y + rect.height,
    );
    if (!hovered) return null;
    const inset = gutter / 2;
    const localX =
      ((x - hovered.rect.x) * bounds.width - inset) /
      Math.max(1, hovered.rect.width * bounds.width - 2 * inset);
    const localY =
      ((y - hovered.rect.y) * bounds.height - inset) /
      Math.max(1, hovered.rect.height * bounds.height - 2 * inset);
    const titlebarHeight =
      Number.parseFloat(
        getComputedStyle(rootRef.current!).getPropertyValue("--tile-titlebar-height"),
      ) || 26;
    const hoveredTitlebarHeight = topEdgeTiles.has(hovered.id)
      ? titlebarBounds.height
      : titlebarHeight;
    if ((y - hovered.rect.y) * bounds.height <= hoveredTitlebarHeight + inset)
      return { groupId: hovered.id, zone: "tabs" };
    const zone = tileDropZone(localX, localY, (edge) => {
      if (drag === null) return false;
      const current = currentLayout();
      const action = edgeDropAction(drag, hovered.id, edge, probeIds);
      // A dragged view or thread with no tab yet is probed as the empty tile it will fill.
      const probe =
        action.type === "split" &&
        !getTileGroups(current).some((group) => group.tabs.includes(drag.id))
          ? { ...action, type: "new-group" as const }
          : action;
      // Splitting a tile's only tab beside itself changes nothing.
      return reduceTileAction(current, probe) === current || tooNarrow(current, probe);
    });
    return zone ? { groupId: hovered.id, zone } : null;
  };
  const applyDrop = (drag: TileDrag, target: TileDrop, tabElement: HTMLElement | null) => {
    const { groupId: targetGroupId, zone } = target;
    if (zone !== "center" && zone !== "tabs")
      apply(
        edgeDropAction(drag, targetGroupId, zone, {
          groupId: randomUUID(),
          splitId: randomUUID(),
        }),
      );
    else if (drag.kind === "group") {
      if (zone === "tabs") apply({ type: "merge-groups", groupId: drag.id, targetGroupId });
      else apply({ type: "swap-groups", firstGroupId: drag.id, secondGroupId: targetGroupId });
    } else {
      const targetGroup = groups.find((group) => group.id === targetGroupId);
      const index = tabElement?.dataset.tabId
        ? targetGroup?.tabs.indexOf(tabElement.dataset.tabId)
        : undefined;
      apply({
        type: "move",
        tabId: drag.id,
        targetGroupId,
        ...(index !== undefined && index >= 0 ? { index } : {}),
      });
    }
  };
  const droppableThreads = (drag: ThreadTileDrag) => {
    const own = scopedThreadKey(props.threadRef);
    return drag.threads.filter((thread) => scopedThreadKey(thread) !== own);
  };
  /** The lead dropped thread places the rest, so it is probed as its open tab when it has one. */
  const threadDropDrag = (drag: ThreadTileDrag): TileDrag => {
    const lead = droppableThreads(drag)[0];
    const tabId = lead ? workspaceTabOf(rightPanelHostRef(props.threadRef), lead) : null;
    return tabId === null ? THREAD_DROP_DRAG : { kind: "tab", id: tabId };
  };
  useThreadTileDrop(rootRef, {
    onOver: (drag) => {
      const next = drag && !threadless && droppableThreads(drag).length > 0 ? drag : null;
      setThreadDrag(next);
      const target =
        next && localDrag === null && !viewDrag
          ? locateDrop({ clientX: next.x, clientY: next.y }, undefined, threadDropDrag(next))
          : null;
      setDropTarget((current) =>
        current?.groupId === target?.groupId && current?.zone === target?.zone ? current : target,
      );
    },
    onDrop: (drag) => {
      setThreadDrag(null);
      setDropTarget(null);
      if (threadless || localDrag !== null || viewDrag) return;
      const target = locateDrop(
        { clientX: drag.x, clientY: drag.y },
        undefined,
        threadDropDrag(drag),
      );
      if (!target) return;
      const tabElement =
        document.elementFromPoint(drag.x, drag.y)?.closest<HTMLElement>("[data-tab-id]") ?? null;
      let firstTabId: string | null = null;
      for (const thread of droppableThreads(drag)) {
        const { title, ...ref } = thread;
        placeThreadInWorkspace(
          props.threadRef,
          ref,
          readThreadShell(ref),
          title ? { title } : {},
          (tabId) => {
            if (firstTabId === null) {
              firstTabId = tabId;
              applyDrop({ kind: "tab", id: tabId }, target, tabElement);
              return;
            }
            const placed = firstTabId;
            const group = getTileGroups(currentLayout()).find((entry) =>
              entry.tabs.includes(placed),
            );
            if (group) apply({ type: "move", tabId, targetGroupId: group.id });
          },
        );
      }
    },
  });
  // Floating tiles only move and resize; docking is an explicit button or menu choice.
  const floatGesture = (
    event: ReactPointerEvent<HTMLElement>,
    group: TileGroup,
    edges?: FloatingTileEdges,
  ) => {
    if (event.button !== 0 || !group.floating || zoomedIds.has(group.id)) return;
    if (
      !edges &&
      event.target instanceof Element &&
      !event.target.closest("[data-tile-move-handle]") &&
      event.target.closest("button, a, input, [role=tab]")
    )
      return;
    const bounds = rootRef.current?.getBoundingClientRect();
    if (!bounds?.width || !bounds.height) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    apply({ type: "focus", groupId: group.id });
    const initial = geometry.groups.find((entry) => entry.id === group.id)?.rect ?? group.floating;
    let rect = initial;
    setResizing(true);
    const move = (next: PointerEvent) => {
      const delta = {
        x: (next.clientX - event.clientX) / bounds.width,
        y: (next.clientY - event.clientY) / bounds.height,
      };
      rect = keepBelowTitlebar(
        edges
          ? resizeFloatingTile(initial, edges, delta, bounds.width)
          : { ...initial, x: initial.x + delta.x, y: initial.y + delta.y },
      );
      setFloatingOverride({ groupId: group.id, rect });
    };
    const stop = (next: PointerEvent) => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", stop);
      handle.removeEventListener("pointercancel", stop);
      handle.removeEventListener("lostpointercapture", stop);
      const moved = (["x", "y", "width", "height"] as const).some(
        (key) => rect[key] !== initial[key],
      );
      if (next.type === "pointerup" && moved)
        apply({ type: "float-group", groupId: group.id, rect });
      setFloatingOverride(null);
      setResizing(false);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", stop, { once: true });
    handle.addEventListener("pointercancel", stop, { once: true });
    handle.addEventListener("lostpointercapture", stop, { once: true });
  };
  const minimizedTiles = {
    groups: minimizedGroups.map((group) => ({ id: group.id, title: title(group.activeTabId) })),
    onRestore: restoreMinimized,
    buttonRef: minimizedStackRef,
  };
  const dropRect = dropTarget
    ? visibleGroups.find((group) => group.id === dropTarget.groupId)?.rect
    : undefined;
  const dropStyle: CSSProperties | undefined =
    dropRect && dropTarget
      ? {
          ...tileFrameStyle({
            x: dropRect.x + (dropTarget.zone === "right" ? dropRect.width / 2 : 0),
            y: dropRect.y + (dropTarget.zone === "bottom" ? dropRect.height / 2 : 0),
            width:
              dropRect.width *
              (dropTarget.zone === "left" || dropTarget.zone === "right" ? 0.5 : 1),
            height:
              dropRect.height *
              (dropTarget.zone === "top" || dropTarget.zone === "bottom" ? 0.5 : 1),
          }),
          ...(dropTarget.zone === "tabs"
            ? {
                height: topEdgeTiles.has(dropTarget.groupId)
                  ? "calc(var(--workspace-topbar-height) - var(--tile-inset))"
                  : "var(--tile-titlebar-height)",
              }
            : {}),
        }
      : undefined;
  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      data-thread-tiling
      data-tile-titlebar-enabled={sharedTitlebarEnabled || undefined}
      data-window-navigation={windowNavigation || undefined}
      data-shared-tile-titlebar={sharedTitlebar || undefined}
      data-dimmed-behind-terminal={coveredByTerminal || undefined}
    >
      {threadless ? null : (
        <WorkspaceStripControls>
          <WorkspaceMenu
            api={tileLayouts}
            comfyTileSpacing={comfyTileSpacing}
            onComfyTileSpacingChange={setComfyTileSpacing}
            onSaveAs={() => saveLayoutAs()}
            onReplace={saveLayoutAs}
            onApply={applySavedLayout}
          />
        </WorkspaceStripControls>
      )}
      {sharedTitlebar ? null : <div className="relative shrink-0">{props.header}</div>}
      <div
        className={cn(
          "min-h-0 min-w-0 flex-1 overflow-x-auto",
          paddedTiles && "py-0.75",
          paddedTiles && sharedTitlebarEnabled && "[.electron-macos_&]:pt-0",
          paddedTiles && "wco:pt-0",
        )}
      >
        <div
          ref={rootRef}
          data-tile-workspace={scopedThreadKey(props.threadRef)}
          style={
            {
              minWidth: minimumWidth,
              "--tile-inset": `${gutter / 2}px`,
            } as CSSProperties
          }
          className="workspace-tile-canvas relative isolate h-full min-h-0 min-w-0 overflow-hidden"
          {...(threadless ? {} : threadTileDropTargetProps())}
          onPointerOver={(event) => {
            if (
              event.pointerType === "touch" ||
              !(event.target instanceof Element) ||
              !event.currentTarget.contains(event.target)
            )
              return;
            setHoveredTileId(
              event.target.closest<HTMLElement>("[data-tile-hover-id]")?.dataset.tileHoverId ??
                null,
            );
          }}
          onPointerLeave={() => setHoveredTileId(null)}
          onDragOverCapture={(event) => {
            if (!dragging) return;
            event.preventDefault();
            event.stopPropagation();
            event.dataTransfer.dropEffect = "move";
            const next = locateDrop(event);
            setDropTarget((current) =>
              current?.groupId === next?.groupId && current?.zone === next?.zone ? current : next,
            );
          }}
          onDragLeave={(event) => {
            if (
              !(event.relatedTarget instanceof Node) ||
              !event.currentTarget.contains(event.relatedTarget)
            )
              setDropTarget(null);
          }}
          onDropCapture={(event) => {
            if (!dragging) return;
            event.preventDefault();
            event.stopPropagation();
            const target = locateDrop(event);
            const tabElement =
              event.target instanceof Element
                ? event.target.closest<HTMLElement>("[data-tab-id]")
                : null;
            const drop = () => {
              if (target) applyDrop(dragging, target, tabElement);
            };
            if (localDrag === null && viewDrag) {
              if (target) placeDroppedView(props.threadRef, viewDrag, drop);
              else useViewDragStore.setState({ drag: null });
            } else drop();
            setDragging(null);
            setDropTarget(null);
          }}
        >
          {visibleGroups.map(({ id, rect }) => {
            const group = displayGroups.find((entry) => entry.id === id)!;
            const appearance = tileAppearance.get(id);
            const topEdgeTile = topEdgeTiles.has(id);
            const windowDrag = topEdgeTile && window.desktopBridge !== undefined;
            const leftEdge = topEdgeTile && rect.x === 0;
            const groupNumber = groups.findIndex((entry) => entry.id === id) + 1;
            const others = shownGroups.filter((entry) => entry.id !== id);
            const minimizeDisabled = !group.floating && dockedCount < 2;
            const chooserSelection =
              chooserIndex?.groupId === id ? chooserIndex.index : firstOpenable;
            const chooserActive = focusedGroupId === id || visibleGroups.length === 1;
            const activeSurface = props.panels.surfaces.find(
              (entry) => entry.id === group.activeTabId,
            );
            const moveMenu =
              activeSurface?.kind === "terminal"
                ? (props.panels.terminalMoveMenu?.(activeSurface.resourceId) ?? null)
                : null;
            const blank = group.tabs.every(isNewTab);
            // The only tile's only New tab has nothing to close into.
            const lastBlankTab =
              !props.onCloseLastTile && groups.length === 1 && group.tabs.length === 1 && blank;
            const question = props.renderChooserQuestion?.(group.activeTabId) ?? null;
            return (
              <section
                key={id}
                style={
                  {
                    ...tileFrameStyle(rect),
                    zIndex: group.floating ? (layout.focusedGroupId === id ? 52 : 50) : undefined,
                    "--tile-group-accent": `var(--tile-accent-${group.colorIndex ?? 0})`,
                    "--tile-titlebar-leading": leftEdge
                      ? `${titlebarBounds.left + 4}px`
                      : undefined,
                    ...appearance?.style,
                  } as CSSProperties
                }
                className={cn(
                  "workspace-tile-frame @container/tile absolute flex flex-col overflow-hidden bg-background outline-none",
                  group.floating && "shadow-2xl",
                )}
                data-focused={focusedGroupId === id}
                data-tile-controls-hidden={
                  (visibleGroups.length > 1 &&
                    hoveredTileId !== id &&
                    openMenu?.groupId !== id &&
                    renamingTab?.groupId !== id) ||
                  undefined
                }
                data-tile-hover-id={id}
                aria-label={`Tile: ${title(group.activeTabId)}`}
                data-tile-theme={appearance?.id}
                data-tile-group={id}
                data-tile-drag-source={
                  (dragging?.kind === "group" && dragging.id === id) || undefined
                }
                data-top-edge-tile={topEdgeTile || undefined}
                data-overlapping-window-chrome={(leftEdge && titlebarBounds.left > 0) || undefined}
                tabIndex={-1}
                onFocusCapture={() => {
                  if (layout.focusedGroupId !== id) apply({ type: "focus", groupId: id });
                }}
              >
                <FittedTileBar
                  windowDrag={windowDrag}
                  tabIds={group.tabs}
                  activeTabId={group.activeTabId}
                  controls={compact ? COMPACT_TILE_CONTROLS : TILE_CONTROL_PRIORITY}
                >
                  {(fit, tabAreaRef, viewportRef, counts, scrollTabs, revealTab) => {
                    const foldedTabs = fit.scroll
                      ? []
                      : group.tabs.filter((tabId) => !fit.shown.has(tabId));
                    const actionsOpen = openMenu?.kind === "actions" && openMenu.groupId === id;
                    const menuAnchor = actionsOpen ? openMenu.anchor : undefined;
                    const menuTabId =
                      (actionsOpen ? openMenu.tabId : undefined) ?? group.activeTabId;
                    const showActions = compact || fit.overflow || actionsOpen;
                    const fullActions = actionsOpen && openMenu.full;
                    const overflowEdge = (direction: "left" | "right", count: number) => {
                      const scrollLabel = `Scroll tabs ${direction}`;
                      const listLabel = `${count} more ${count === 1 ? "tab" : "tabs"} to the ${direction}, show all tabs`;
                      return (
                        <div
                          className={cn(
                            "flex shrink-0 items-center overflow-hidden",
                            direction === "right" && "flex-row-reverse",
                          )}
                          style={{
                            width: `${tabOverflowEdgeRem(group.tabs.length)}rem`,
                          }}
                        >
                          {count > 0 && (
                            <>
                              <Tooltip>
                                <TooltipTrigger
                                  render={
                                    <Button
                                      size="icon-micro"
                                      variant="ghost"
                                      aria-label={scrollLabel}
                                      tabIndex={-1}
                                      onMouseDown={(event) => event.preventDefault()}
                                      onClick={(event) => {
                                        if (
                                          event.currentTarget.parentElement?.contains(
                                            document.activeElement,
                                          )
                                        ) {
                                          event.currentTarget
                                            .closest(".workspace-tile-titlebar")
                                            ?.querySelector<HTMLElement>(
                                              '[role="tab"][aria-selected="true"]',
                                            )
                                            ?.focus({ preventScroll: true });
                                        }
                                        scrollTabs(direction);
                                      }}
                                    />
                                  }
                                >
                                  {direction === "left" ? <ChevronLeft /> : <ChevronRight />}
                                </TooltipTrigger>
                                <TooltipPopup>{scrollLabel}</TooltipPopup>
                              </Tooltip>
                              <Menu
                                modal={false}
                                onOpenChange={(open) => {
                                  if (open) overflowTabSelected.current = false;
                                }}
                              >
                                <Tooltip>
                                  <TooltipTrigger
                                    render={
                                      <MenuTrigger
                                        render={
                                          <Button
                                            size="micro"
                                            variant="ghost"
                                            aria-label={listLabel}
                                          />
                                        }
                                      />
                                    }
                                  >
                                    +{count}
                                  </TooltipTrigger>
                                  <TooltipPopup>Show all tabs</TooltipPopup>
                                </Tooltip>
                                <MenuPopup finalFocus={() => !overflowTabSelected.current}>
                                  <MenuRadioGroup value={group.activeTabId}>
                                    {tabMenuItems(group, group.tabs, (tabId) => {
                                      overflowTabSelected.current = true;
                                      activate(group, tabId);
                                      const content = focusedTabContent(tabId);
                                      const tab = revealTab(tabId);
                                      queueMicrotask(() => {
                                        if (!focusedTabContent(tabId)) {
                                          (content ?? tab)?.focus({ preventScroll: true });
                                        }
                                      });
                                    })}
                                  </MenuRadioGroup>
                                </MenuPopup>
                              </Menu>
                            </>
                          )}
                        </div>
                      );
                    };
                    return (
                      <div
                        className="workspace-tile-titlebar flex min-w-0 shrink-0 cursor-grab items-center justify-end gap-0.5 px-0.5 active:cursor-grabbing"
                        style={
                          topEdgeTile
                            ? {
                                paddingLeft: leftEdge ? "var(--tile-titlebar-leading)" : undefined,
                                paddingRight: isTopRightTile(rect)
                                  ? titlebarBounds.right + 4
                                  : undefined,
                              }
                            : undefined
                        }
                        role="toolbar"
                        aria-label={`Move tile: ${title(group.activeTabId)}`}
                        onContextMenu={(event) => {
                          event.preventDefault();
                          const anchor = cursorMenuAnchor(event);
                          setOpenMenu({
                            kind: "actions",
                            groupId: id,
                            full: true,
                            ...(anchor ? { anchor } : {}),
                          });
                        }}
                        draggable={!maximized && !group.floating}
                        onClickCapture={(event) => {
                          const button =
                            event.target instanceof Element
                              ? event.target.closest<HTMLElement>("button:not([role=tab])")
                              : null;
                          if (button) flashPress(button);
                        }}
                        onPointerDownCapture={(event) => {
                          const usedBefore = currentLayout().focusedGroupId;
                          // A press in the bar's own menu arrives here too, after the bar's.
                          if (usedBefore !== id) pressedBar.current = { groupId: id, usedBefore };
                          headerDragBlocked.current =
                            event.target instanceof Element &&
                            !event.target.closest("[data-tile-move-handle]") &&
                            Boolean(event.target.closest("button, a, input, [role=tab]"));
                        }}
                        onPointerDown={(event) => {
                          if (
                            event.target instanceof Element &&
                            event.target.closest('[role="menu"]')
                          )
                            return;
                          apply({ type: "focus", groupId: id });
                          floatGesture(event, group);
                        }}
                        onDragStart={(event) => {
                          if (maximized || headerDragBlocked.current) {
                            event.preventDefault();
                            return;
                          }
                          event.dataTransfer.setData(GROUP_DRAG_TYPE, id);
                          event.dataTransfer.effectAllowed = "move";
                          setDragging({ kind: "group", id });
                        }}
                        onDragEnd={() => {
                          setDragging(null);
                          setDropTarget(null);
                        }}
                      >
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <button
                                type="button"
                                data-tile-move-handle=""
                                data-fit-hidden={!fit.showGrip || undefined}
                                aria-label={`Move tile ${groupNumber}: ${title(group.activeTabId)}`}
                                className={cn(
                                  "workspace-tile-grip grid h-full shrink-0 cursor-grab place-items-center rounded-sm px-0.5 text-2xs tabular-nums outline-none enabled:hover:bg-foreground/10 enabled:hover:text-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring enabled:active:cursor-grabbing disabled:cursor-default max-[501px]:hidden",
                                  !fit.showGrip && "invisible absolute",
                                )}
                                disabled={compact || Boolean(maximized) || groups.length < 2}
                                draggable={!maximized && !group.floating && !compact}
                                onClick={(event) => {
                                  if (event.detail === 0) setSwapGroupId(id);
                                }}
                              />
                            }
                          >
                            <Move
                              aria-hidden
                              className="workspace-tile-grip-icon invisible col-start-1 row-start-1 size-3"
                            />
                            <span className="workspace-tile-grip-number col-start-1 row-start-1">
                              {groupNumber}
                            </span>
                          </TooltipTrigger>
                          <TooltipPopup>Drag to move tile</TooltipPopup>
                        </Tooltip>
                        <div
                          ref={tabAreaRef}
                          className={cn(
                            "flex h-full min-w-0 flex-1 items-center overflow-hidden",
                            fit.shown.size === 0 &&
                              fit.hiddenControls.has("new-tab") &&
                              "invisible absolute",
                          )}
                        >
                          {fit.scroll && counts.before > 0 && overflowEdge("left", counts.before)}
                          <div
                            ref={viewportRef}
                            className={cn(
                              "min-w-0",
                              fit.scroll && "flex-1 overflow-x-auto [scrollbar-width:none]",
                            )}
                          >
                            <div
                              className={cn(
                                "flex min-w-0 items-center px-1",
                                fit.scroll && "relative w-max overflow-x-clip",
                              )}
                              role="tablist"
                              aria-label="Tile tabs"
                            >
                              {group.tabs.map((tabId) => {
                                const tabFit = fit.scroll
                                  ? "full"
                                  : !fit.shown.has(tabId)
                                    ? "folded"
                                    : tabId === group.activeTabId
                                      ? fit.mode
                                      : "full";
                                const surface = props.panels.surfaces.find(
                                  (entry) => entry.id === tabId,
                                );
                                const session =
                                  surface?.kind === "preview" && surface.resourceId
                                    ? props.panels.previewSessions[surface.resourceId]
                                    : null;
                                const previewUrl =
                                  session && session.navStatus._tag !== "Idle"
                                    ? session.navStatus.url
                                    : null;
                                const isRenaming =
                                  renamingTab?.groupId === id && renamingTab.tabId === tabId;
                                return (
                                  <div
                                    key={tabId}
                                    className={cn(
                                      "workspace-tile-tab relative flex max-w-44 items-center rounded-sm",
                                      tabFit === "folded"
                                        ? "pointer-events-none invisible absolute w-max"
                                        : tabFit === "truncated"
                                          ? "min-w-0 shrink"
                                          : "shrink-0",
                                    )}
                                    data-active={group.activeTabId === tabId}
                                    data-fit-tab={tabId}
                                    data-fit={tabFit}
                                    onContextMenu={(event) => {
                                      event.preventDefault();
                                      event.stopPropagation();
                                      const anchor = cursorMenuAnchor(event);
                                      setOpenMenu({
                                        kind: "actions",
                                        groupId: id,
                                        full: true,
                                        tabId,
                                        ...(anchor ? { anchor } : {}),
                                      });
                                    }}
                                  >
                                    {isRenaming ? (
                                      <input
                                        aria-label="Tab name"
                                        data-tile-tab-rename
                                        autoFocus
                                        defaultValue={tabNames[tabId] ?? defaultTitle(tabId)}
                                        placeholder={defaultTitle(tabId)}
                                        className="h-5 w-28 min-w-0 rounded-sm border border-ring bg-background px-1.5 text-2xs text-foreground outline-none"
                                        onFocus={(event) => event.currentTarget.select()}
                                        onPointerDown={(event) => event.stopPropagation()}
                                        onClick={(event) => event.stopPropagation()}
                                        onDoubleClick={(event) => event.stopPropagation()}
                                        onBlur={(event) => {
                                          renameTab(tabId, event.currentTarget.value);
                                          setRenamingTab((current) =>
                                            current?.tabId === tabId ? null : current,
                                          );
                                        }}
                                        onKeyDown={(event) => {
                                          event.stopPropagation();
                                          if (event.key === "Enter") {
                                            event.preventDefault();
                                            event.currentTarget.blur();
                                          }
                                          if (event.key === "Escape") {
                                            event.preventDefault();
                                            event.currentTarget.value = tabNames[tabId] ?? "";
                                            event.currentTarget.blur();
                                          }
                                        }}
                                      />
                                    ) : (
                                      <>
                                        <Tooltip>
                                          <TooltipTrigger
                                            render={
                                              <button
                                                type="button"
                                                role="tab"
                                                data-tab-id={tabId}
                                                aria-selected={group.activeTabId === tabId}
                                                aria-label={title(tabId)}
                                                className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 px-1.5 py-0.5 text-2xs outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                                                draggable={!maximized}
                                                onDragStart={(event) => {
                                                  event.stopPropagation();
                                                  if (maximized) {
                                                    event.preventDefault();
                                                    return;
                                                  }
                                                  event.dataTransfer.setData(TAB_DRAG_TYPE, tabId);
                                                  event.dataTransfer.effectAllowed = "move";
                                                  setDragging({ kind: "tab", id: tabId });
                                                }}
                                                onDragEnd={() => {
                                                  setDragging(null);
                                                  setDropTarget(null);
                                                }}
                                                onMouseDown={(event) => {
                                                  if (event.button === 1) event.preventDefault();
                                                }}
                                                onAuxClick={(event) => {
                                                  if (event.button !== 1) return;
                                                  event.preventDefault();
                                                  event.stopPropagation();
                                                  closeTab(tabId);
                                                }}
                                                onClick={() => activate(group, tabId)}
                                                onDoubleClick={(event) => {
                                                  event.preventDefault();
                                                  event.stopPropagation();
                                                  activate(group, tabId);
                                                  setRenamingTab({ groupId: id, tabId });
                                                }}
                                              />
                                            }
                                          >
                                            <span
                                              data-tile-tab-glyph
                                              className="flex shrink-0 items-center"
                                            >
                                              {surface ? (
                                                <SurfaceIcon
                                                  surface={surface}
                                                  previewUrl={previewUrl}
                                                  previewCapturedUrl={null}
                                                  theme={resolvedTheme}
                                                  environmentId={props.threadRef.environmentId}
                                                  pullRequestStatusSeed={undefined}
                                                />
                                              ) : isNewTab(tabId) ? (
                                                <PanelTop className="size-3 shrink-0" />
                                              ) : tabId === CONVERSATION_TAB_ID &&
                                                props.sharedTitlebar ? (
                                                <span aria-hidden="true" className="flex shrink-0">
                                                  <ThreadGlyph
                                                    threadId={props.threadRef.threadId}
                                                    seed={props.sharedTitlebar.glyphSeed}
                                                    className="size-3"
                                                  />
                                                </span>
                                              ) : (
                                                <MessagesSquare className="size-3 shrink-0" />
                                              )}
                                            </span>
                                            <span
                                              data-fit-label
                                              className={cn(
                                                "min-w-0 truncate",
                                                tabFit === "icon" && "hidden",
                                              )}
                                            >
                                              {title(tabId)}
                                            </span>
                                            <span
                                              aria-hidden
                                              data-fit-title
                                              className="pointer-events-none invisible absolute w-max"
                                            >
                                              {title(tabId)}
                                            </span>
                                          </TooltipTrigger>
                                          <TooltipPopup>{title(tabId)}</TooltipPopup>
                                        </Tooltip>
                                        {!lastBlankTab &&
                                          tabFit !== "icon" &&
                                          tabFit !== "folded" && (
                                            <button
                                              type="button"
                                              data-tile-tab-close
                                              aria-label={`Close ${title(tabId)}`}
                                              className="absolute left-1.5 flex size-3 items-center justify-center rounded-sm outline-none hover:bg-muted focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
                                              onClick={() => closeTab(tabId)}
                                            >
                                              <X className="size-3" />
                                            </button>
                                          )}
                                      </>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                          {fit.scroll && overflowEdge("right", counts.after)}
                          <div
                            data-fit-control="new-tab"
                            data-fit-hidden={fit.hiddenControls.has("new-tab")}
                            className={cn(
                              "shrink-0",
                              fit.hiddenControls.has("new-tab") && "invisible absolute",
                            )}
                          >
                            <Tooltip>
                              <TooltipTrigger
                                render={
                                  <Button
                                    size="icon-micro"
                                    variant="ghost"
                                    aria-label="New tab"
                                    onClick={() => openNewTab(id)}
                                  />
                                }
                              >
                                <Plus className="size-3" />
                              </TooltipTrigger>
                              <TooltipPopup>
                                {withShortcut("New tab", "workspace.tile.newTab")}
                              </TooltipPopup>
                            </Tooltip>
                          </div>
                          {windowDrag && (
                            <div
                              aria-hidden="true"
                              data-tile-window-drag
                              className={cn(
                                "drag-region self-stretch cursor-default",
                                fit.scroll ? "w-3 shrink-0" : "min-w-0 flex-1",
                              )}
                              draggable={false}
                            />
                          )}
                        </div>
                        {sharedTitlebar && topEdgeTile && isTopRightTile(rect) ? (
                          <IncidentLabelPlace />
                        ) : null}
                        {compact && groups.length > 1 ? (
                          <div data-fit-fixed className="flex shrink-0 items-center">
                            <span className="max-[501px]:hidden">
                              <TileControl
                                label="Previous tile"
                                onClick={() =>
                                  focus(
                                    groups[(groupNumber + groups.length - 2) % groups.length]!.id,
                                  )
                                }
                              >
                                <ChevronLeft />
                              </TileControl>
                            </span>
                            <Menu>
                              <MenuTrigger
                                render={
                                  <Button size="micro" variant="ghost" aria-label="Switch tile" />
                                }
                              >
                                {groupNumber}/{groups.length}
                              </MenuTrigger>
                              <MenuPopup align="end">
                                {groups.map((entry, index) => (
                                  <MenuItem key={entry.id} onClick={() => focus(entry.id)}>
                                    {index + 1}: {title(entry.activeTabId)}
                                  </MenuItem>
                                ))}
                              </MenuPopup>
                            </Menu>
                            <span className="max-[501px]:hidden">
                              <TileControl
                                label="Next tile"
                                onClick={() => focus(groups[groupNumber % groups.length]!.id)}
                              >
                                <ChevronRight />
                              </TileControl>
                            </span>
                          </div>
                        ) : null}
                        <TileControl
                          menuOnly={compact}
                          fit="split-right"
                          hidden={fit.hiddenControls.has("split-right")}
                          label="New tile to the right"
                          disabled={newTileTooNarrow(layout, id, "horizontal")}
                          shortcut={shortcut("workspace.tile.splitRight")}
                          onClick={() => split(group, "horizontal")}
                        >
                          <Columns2 />
                        </TileControl>
                        <TileControl
                          menuOnly={compact}
                          fit="split-down"
                          hidden={fit.hiddenControls.has("split-down")}
                          label="New tile below"
                          disabled={newTileTooNarrow(layout, id, "vertical")}
                          shortcut={shortcut("workspace.tile.splitDown")}
                          onClick={() => split(group, "vertical")}
                        >
                          <Rows2 />
                        </TileControl>
                        {!compact ? (
                          <>
                            <TileControl
                              fit="float"
                              hidden={fit.hiddenControls.has("float")}
                              label={group.floating ? "Dock tile" : "Float tile"}
                              shortcut={shortcut("workspace.tile.float")}
                              pressed={Boolean(group.floating)}
                              disabled={(!group.floating && dockedCount < 2) || zoomedIds.has(id)}
                              onClick={() => toggleFloat(group)}
                            >
                              <PictureInPicture2 />
                            </TileControl>
                            <TileControl
                              fit="maximize"
                              hidden={fit.hiddenControls.has("maximize")}
                              label={zoomedIds.has(id) ? "Restore tiles" : "Maximize tile"}
                              shortcut={shortcut("workspace.tile.maximize")}
                              pressed={zoomedIds.has(id)}
                              onClick={() =>
                                apply({ type: "maximize", groupId: zoomedIds.has(id) ? null : id })
                              }
                            >
                              {zoomedIds.has(id) ? <Minimize2 /> : <Maximize2 />}
                            </TileControl>
                          </>
                        ) : null}
                        <Menu
                          open={actionsOpen}
                          onOpenChange={(open) =>
                            setOpenMenu(open ? { kind: "actions", groupId: id } : null)
                          }
                        >
                          {!compact && (
                            <TileControl
                              fit="minimize"
                              hidden={fit.hiddenControls.has("minimize")}
                              label="Minimize tile"
                              disabled={minimizeDisabled}
                              onClick={() => minimize(id)}
                            >
                              <Minus />
                            </TileControl>
                          )}
                          <div
                            className={cn(
                              "workspace-tile-overflow flex shrink-0",
                              !showActions && "invisible absolute",
                            )}
                            data-fit-auxiliary
                          >
                            <Tooltip>
                              <TooltipTrigger
                                render={
                                  <MenuTrigger
                                    render={
                                      <Button
                                        size="icon-micro"
                                        variant="ghost"
                                        aria-label="Tile actions"
                                        data-fit-menu
                                      />
                                    }
                                  />
                                }
                              >
                                <Ellipsis className="size-3" />
                              </TooltipTrigger>
                              <TooltipPopup>
                                {withShortcut("Tile actions", "workspace.tile.actions")}
                              </TooltipPopup>
                            </Tooltip>
                          </div>
                          <MenuPopup
                            align={menuAnchor ? "start" : "end"}
                            anchor={menuAnchor}
                            finalFocus={() => {
                              if (skipActionsFinalFocusRef.current) {
                                skipActionsFinalFocusRef.current = false;
                                return false;
                              }
                              return true;
                            }}
                          >
                            <div
                              className="flex items-center justify-between gap-0.5 px-0.5 py-0.5"
                              data-tile-menu-icon-row
                            >
                              <TileMenuIconAction
                                label="New tab"
                                shortcut={shortcut("workspace.tile.newTab")}
                                onClick={() => openNewTab(id)}
                              >
                                <Plus />
                              </TileMenuIconAction>
                              <TileMenuIconAction
                                label="New tile to the right"
                                shortcut={shortcut("workspace.tile.splitRight")}
                                disabled={newTileTooNarrow(layout, id, "horizontal")}
                                onClick={() => split(group, "horizontal")}
                              >
                                <Columns2 />
                              </TileMenuIconAction>
                              <TileMenuIconAction
                                label="New tile below"
                                shortcut={shortcut("workspace.tile.splitDown")}
                                disabled={newTileTooNarrow(layout, id, "vertical")}
                                onClick={() => split(group, "vertical")}
                              >
                                <Rows2 />
                              </TileMenuIconAction>
                              {!compact && (
                                <>
                                  <TileMenuIconAction
                                    label={group.floating ? "Dock tile" : "Float tile"}
                                    shortcut={shortcut("workspace.tile.float")}
                                    disabled={
                                      (!group.floating && dockedCount < 2) || zoomedIds.has(id)
                                    }
                                    onClick={() => toggleFloat(group)}
                                  >
                                    <PictureInPicture2 />
                                  </TileMenuIconAction>
                                  <TileMenuIconAction
                                    label={zoomedIds.has(id) ? "Restore tiles" : "Maximize tile"}
                                    shortcut={shortcut("workspace.tile.maximize")}
                                    onClick={() =>
                                      apply({
                                        type: "maximize",
                                        groupId: zoomedIds.has(id) ? null : id,
                                      })
                                    }
                                  >
                                    {zoomedIds.has(id) ? <Minimize2 /> : <Maximize2 />}
                                  </TileMenuIconAction>
                                  <TileMenuIconAction
                                    label="Minimize tile"
                                    disabled={minimizeDisabled}
                                    onClick={() => minimize(id)}
                                  >
                                    <Minus />
                                  </TileMenuIconAction>
                                </>
                              )}
                              <TileMenuIconAction
                                label="Close all tabs in tile"
                                shortcut={shortcut("workspace.tile.closeAllTabs")}
                                disabled={!props.onCloseLastTile && groups.length === 1 && blank}
                                onClick={() => closeTile(id)}
                              >
                                <X />
                              </TileMenuIconAction>
                            </div>
                            <MenuSeparator />
                            <MenuItem
                              onClick={() => {
                                skipActionsFinalFocusRef.current = true;
                                setOpenMenu(null);
                                activate(group, menuTabId);
                                setRenamingTab({ groupId: id, tabId: menuTabId });
                              }}
                            >
                              <Pencil />
                              Rename tab
                            </MenuItem>
                            <MenuSub>
                              <MenuSubTrigger>
                                <Palette />
                                Tab theme
                              </MenuSubTrigger>
                              <MenuSubPopup>
                                <MenuRadioGroup
                                  value={
                                    matchedRuleThemeForTab(menuTabId)?.id ??
                                    tabThemes[menuTabId] ??
                                    ""
                                  }
                                  onValueChange={(themeId) => setTabTheme(menuTabId, themeId)}
                                >
                                  {renderThemeMenuItems("Use tile theme")}
                                </MenuRadioGroup>
                              </MenuSubPopup>
                            </MenuSub>
                            <MenuSub>
                              <MenuSubTrigger>
                                <Palette />
                                Tile theme
                              </MenuSubTrigger>
                              <MenuSubPopup>
                                <MenuRadioGroup
                                  value={tileThemes[id] ?? ""}
                                  onValueChange={(themeId) => setTileTheme(group, themeId)}
                                >
                                  {renderThemeMenuItems("Use workspace theme")}
                                </MenuRadioGroup>
                              </MenuSubPopup>
                            </MenuSub>
                            <MenuSeparator />
                            {sharedTitlebar ? (
                              <MenuItem onClick={() => setThreadDetailsOpen(true)}>
                                <MessagesSquare />
                                Thread details
                              </MenuItem>
                            ) : null}
                            {(foldedTabs.length > 0 || (fullActions && group.tabs.length > 1)) && (
                              <MenuSub>
                                <MenuSubTrigger>
                                  <MessagesSquare />
                                  Switch tab
                                </MenuSubTrigger>
                                <MenuSubPopup>
                                  <MenuRadioGroup value={group.activeTabId}>
                                    {tabMenuItems(group, fullActions ? group.tabs : foldedTabs)}
                                  </MenuRadioGroup>
                                </MenuSubPopup>
                              </MenuSub>
                            )}
                            {maximized === id && others.length > 0 && (
                              <MenuGroup>
                                <MenuGroupLabel>Show beside…</MenuGroupLabel>
                                {others.map((entry) => (
                                  <MenuItem
                                    key={entry.id}
                                    onClick={() =>
                                      apply({ type: "show-beside", groupId: entry.id })
                                    }
                                  >
                                    <span
                                      className="size-2 shrink-0 rounded-full"
                                      style={{
                                        background: `var(--tile-accent-${entry.colorIndex ?? 0})`,
                                      }}
                                    />
                                    {groups.indexOf(entry) + 1}. {title(entry.activeTabId)}
                                  </MenuItem>
                                ))}
                                <MenuSeparator />
                              </MenuGroup>
                            )}
                            {layout.besideGroupId && zoomedIds.has(id) && (
                              <MenuItem onClick={() => apply({ type: "swap-beside" })}>
                                <ArrowRightLeft />
                                Swap sides
                                <TileMenuShortcut keys={shortcut("workspace.tile.swap")} />
                              </MenuItem>
                            )}
                            <MenuSub>
                              <MenuSubTrigger disabled={others.length === 0}>
                                <ArrowRightLeft />
                                Move tab
                              </MenuSubTrigger>
                              <MenuSubPopup>
                                {others.map((entry) => (
                                  <MenuItem
                                    key={entry.id}
                                    onClick={() =>
                                      apply({
                                        type: "move",
                                        tabId: group.activeTabId,
                                        targetGroupId: entry.id,
                                      })
                                    }
                                  >
                                    <span
                                      className="size-2 shrink-0 rounded-full"
                                      style={{
                                        background: `var(--tile-accent-${entry.colorIndex ?? 0})`,
                                      }}
                                    />
                                    {groups.indexOf(entry) + 1}. {title(entry.activeTabId)}
                                  </MenuItem>
                                ))}
                              </MenuSubPopup>
                            </MenuSub>
                            <MenuSub>
                              <MenuSubTrigger disabled={group.tabs.length < 2}>
                                <Columns2 />
                                Move tab to new tile
                              </MenuSubTrigger>
                              <MenuSubPopup>
                                <MenuItem
                                  disabled={moveTabTooNarrow(layout, group, "horizontal")}
                                  onClick={() => moveTabToNewTile(group, "horizontal")}
                                >
                                  <Columns2 />
                                  Right
                                </MenuItem>
                                <MenuItem
                                  disabled={moveTabTooNarrow(layout, group, "vertical")}
                                  onClick={() => moveTabToNewTile(group, "vertical")}
                                >
                                  <Rows2 />
                                  Below
                                </MenuItem>
                              </MenuSubPopup>
                            </MenuSub>
                            {activeSurface?.kind === "terminal" &&
                              props.renderTerminalTabActions?.(activeSurface.resourceId)}
                            {moveMenu ? <TerminalMoveMenuItem menu={moveMenu} /> : null}
                            {activeSurface?.kind === "view" ? (
                              <MenuItem
                                onClick={() =>
                                  moveViewToSidePanel(props.threadRef, activeSurface, threadless)
                                }
                              >
                                <PanelRight />
                                Move to side panel
                              </MenuItem>
                            ) : null}
                            <MenuSeparator />
                            <MenuItem disabled={lastBlankTab} onClick={() => closeTab(menuTabId)}>
                              <X />
                              Close tab
                              <TileMenuShortcut keys={shortcut("workspace.tile.closeTab")} />
                            </MenuItem>
                          </MenuPopup>
                        </Menu>
                        <TileControl
                          fit="close"
                          hidden={fit.hiddenControls.has("close")}
                          label={blank ? "Close empty tile" : "Close tile"}
                          disabled={!props.onCloseLastTile && groups.length === 1 && blank}
                          onClick={() => closeTile(id)}
                        >
                          <X />
                        </TileControl>
                      </div>
                    );
                  }}
                </FittedTileBar>
                {isNewTab(group.activeTabId) && (
                  <div
                    className="scrollbar-gutter-both flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto px-4 py-3 outline-none @max-[20rem]/tile:px-2"
                    data-tile-chooser={id}
                    aria-keyshortcuts={areaChoices
                      .map((choice) => choice.key.toUpperCase())
                      .join(" ")}
                    tabIndex={-1}
                    onPointerDown={(event) => {
                      apply({ type: "focus", groupId: id });
                      if (!(event.target instanceof Element && event.target.closest("button")))
                        event.currentTarget.focus({ preventScroll: true });
                      floatGesture(event, group);
                    }}
                  >
                    {question}
                    <div
                      className={cn(
                        "mx-auto my-auto flex w-full max-w-sm shrink-0 flex-col gap-2",
                        question !== null && "hidden",
                      )}
                    >
                      <p className="px-2 text-sm font-medium">
                        {savedLayout.pendingAreas?.[group.activeTabId]
                          ? tileLayoutAreaLabel(savedLayout.pendingAreas[group.activeTabId]!)
                          : "Choose an area"}
                      </p>
                      {savedLayout.pendingAreas?.[group.activeTabId] && (
                        <p className="px-2 text-xs text-muted-foreground">
                          {savedLayout.pendingAreas[group.activeTabId] === "diff"
                            ? "No changes to diff yet. This tile will update when changes are available."
                            : `${tileLayoutAreaLabel(savedLayout.pendingAreas[group.activeTabId]!)} will open automatically when this thread is ready.`}
                        </p>
                      )}
                      <div
                        className="grid w-full grid-cols-1 gap-x-3 gap-y-0.5 @min-[22rem]/tile:grid-cols-2"
                        role="group"
                        aria-label="Areas"
                      >
                        {areaChoices.map((choice, index) => {
                          const Icon = choice.icon;
                          const selected = chooserActive && index === chooserSelection;
                          const openNote =
                            choice.openElsewhere && chatGroup?.id === id
                              ? "Main chat is open in this tile"
                              : choice.openElsewhere;
                          const button = (
                            <Button
                              key={choice.label}
                              variant={selected ? "secondary" : "ghost"}
                              size="sm"
                              className="w-full min-w-0 justify-start"
                              aria-keyshortcuts={choice.key.toUpperCase()}
                              aria-disabled={choice.openElsewhere ? true : undefined}
                              aria-description={openNote ?? undefined}
                              onClick={() => choice.run(id)}
                            >
                              <Icon aria-hidden />
                              <span className="min-w-0 flex-1 truncate text-start">
                                {choice.label}
                              </span>
                              <Kbd aria-hidden>{choice.key.toUpperCase()}</Kbd>
                            </Button>
                          );
                          return choice.openElsewhere ? (
                            <Tooltip key={choice.label}>
                              <TooltipTrigger render={button} />
                              <TooltipPopup>{openNote}</TooltipPopup>
                            </Tooltip>
                          ) : (
                            button
                          );
                        })}
                      </div>
                      {!lastBlankTab && (
                        <p
                          className={cn(
                            "px-2 text-xs text-muted-foreground",
                            !chooserActive && "invisible",
                          )}
                        >
                          <Kbd>Esc</Kbd> closes {group.tabs.length > 1 ? "this tab" : "this tile"}
                        </p>
                      )}
                    </div>
                  </div>
                )}
              </section>
            );
          })}
          {floatingGroups.flatMap((group) => {
            const rect = visibleGroups.find(({ id }) => id === group.id)!.rect;
            const z = layout.focusedGroupId === group.id ? 54 : 52;
            return FLOAT_HANDLES.map((handle) => {
              const corner = handle.edges.bottom && handle.edges.right;
              return (
                <div
                  key={`resize-${group.id}-${Object.keys(handle.edges).join("-")}`}
                  role="separator"
                  aria-label={`Resize floating ${title(group.activeTabId)} ${Object.keys(handle.edges).join(" ")}`}
                  className={cn("absolute touch-none", handle.cursor)}
                  style={{ ...handle.style(rect), zIndex: z }}
                  onPointerDown={(event) => floatGesture(event, group, handle.edges)}
                >
                  {corner && (
                    <span
                      aria-hidden
                      className="pointer-events-none absolute right-1 bottom-1 size-2.5 border-r-2 border-b-2 border-foreground/50"
                    />
                  )}
                </div>
              );
            });
          })}
          {[
            CONVERSATION_TAB_ID,
            ...props.panels.surfaces
              .filter((surface) => mounted.includes(surface.id))
              .map((surface) => surface.id),
          ].map((tabId) => {
            const group = displayGroups.find((entry) => entry.tabs.includes(tabId));
            const appearance = group ? tileAppearance.get(group.id) : undefined;
            const placed = visibleGroups.find((entry) => entry.id === group?.id);
            const visible = Boolean(placed && group?.activeTabId === tabId);
            const rect = placed?.rect ?? { x: 0, y: 0, width: 1, height: 1 };
            const surface = props.panels.surfaces.find((entry) => entry.id === tabId);
            const paneThreadRef =
              tabId === CONVERSATION_TAB_ID
                ? props.threadRef
                : surface?.kind === "related-thread"
                  ? surface.threadRef
                  : surface?.kind === "side-chat"
                    ? scopeThreadRef(props.threadRef.environmentId, surface.threadId)
                    : null;
            const contentVisible =
              visible &&
              !(
                surface?.kind === "preview" &&
                (dragging !== null ||
                  resizing ||
                  gestureResize !== null ||
                  (props.overlay && group && isUnderFloatedTile(group)))
              );
            return (
              <TileContent
                key={tabId}
                appearance={appearance?.contentAppearance}
                data-tile-theme={appearance?.id}
                data-tile-terminal-palette={appearance?.terminalPalette ?? ""}
                data-tile-content={tabId}
                data-tile-hover-id={group?.id}
                data-tile-native-preview={(isElectron && surface?.kind === "preview") || undefined}
                data-tile-drag-source={
                  (dragging?.kind === "group" && dragging.id === group?.id) || undefined
                }
                data-top-edge-tile={(group && topEdgeTiles.has(group.id)) || undefined}
                data-focused={focusedGroupId === group?.id}
                tabIndex={-1}
                inert={!visible}
                className="workspace-tile-content absolute z-10 flex min-h-0 min-w-0 flex-col overflow-hidden bg-background outline-none"
                hidden={!visible}
                style={{
                  zIndex: group?.floating
                    ? layout.focusedGroupId === group.id
                      ? 53
                      : 51
                    : undefined,
                  left: `calc(${rect.x * 100}% + var(--tile-inset) + var(--tile-border-width))`,
                  width: `calc(${rect.width * 100}% - 2 * (var(--tile-inset) + var(--tile-border-width)))`,
                  top: `calc(${rect.y * 100}% + var(--tile-inset) + var(--tile-titlebar-height))`,
                  height: `calc(${rect.height * 100}% - 2 * var(--tile-inset) - var(--tile-titlebar-height) - var(--tile-border-width))`,
                  display: visible ? undefined : "none",
                  ...appearance?.style,
                }}
                onContextMenu={(event) => {
                  if (!group || event.defaultPrevented || event.target !== event.currentTarget)
                    return;
                  event.preventDefault();
                  const anchor = cursorMenuAnchor(event);
                  setOpenMenu({
                    kind: "actions",
                    groupId: group.id,
                    full: true,
                    ...(anchor ? { anchor } : {}),
                  });
                }}
                onFocusCapture={() => {
                  pressedBar.current = null;
                  // The live layout stops a loop: activating a terminal focuses it, which lands here
                  // again before the next render. The rendered one keeps this tile from covering a
                  // tile just opened, when a closing sheet hands its focus back.
                  if (
                    group &&
                    layout.focusedGroupId !== group.id &&
                    currentLayout().focusedGroupId !== group.id
                  )
                    activate(group, tabId);
                }}
                onPointerDownCapture={() => {
                  if (group && layout.focusedGroupId !== group.id) activate(group, tabId);
                }}
              >
                {visible && paneThreadRef !== null && (
                  <ThreadPaneAttention threadRef={paneThreadRef} />
                )}
                {tabId === CONVERSATION_TAB_ID
                  ? props.conversation
                  : surface
                    ? props.renderSurface(
                        surface,
                        contentVisible,
                        layoutVersion,
                        layout.focusedGroupId === group?.id,
                      )
                    : null}
              </TileContent>
            );
          })}
          {geometry.splits.map((line) => {
            const aligned =
              alignedTileDividers(geometry.splits, [line]).length > 1 || resizeGrid(line) !== null;
            const highlighted = highlightedEdgeIds.includes(line.id);
            const adjusting = gestureResize?.some((change) => change.splitId === line.id);
            const segment =
              !adjusting && !hoveredEdges?.shift && hoveredLine?.id === line.id
                ? hoveredSegment?.rect
                : undefined;
            return (
              <div
                key={line.id}
                role="separator"
                tabIndex={0}
                aria-label={`Resize ${line.axis === "horizontal" ? "columns" : "rows"}`}
                aria-orientation={line.axis === "horizontal" ? "vertical" : "horizontal"}
                aria-valuenow={Math.round(line.ratio * 100)}
                data-resize-highlighted={highlighted || undefined}
                aria-description={
                  aligned
                    ? "Hold Shift while dragging to resize the whole aligned edge."
                    : undefined
                }
                className={cn(
                  "group/divider absolute z-40 touch-none outline-none",
                  line.axis === "horizontal"
                    ? "w-2 -translate-x-1/2 cursor-col-resize"
                    : "h-2 -translate-y-1/2 cursor-row-resize",
                )}
                style={
                  line.axis === "horizontal"
                    ? {
                        left: `${(line.rect.x + line.rect.width * line.ratio) * 100}%`,
                        top: `${line.rect.y * 100}%`,
                        height: `${line.rect.height * 100}%`,
                      }
                    : {
                        top: `${(line.rect.y + line.rect.height * line.ratio) * 100}%`,
                        left: `${line.rect.x * 100}%`,
                        width: `${line.rect.width * 100}%`,
                      }
                }
                onPointerEnter={(event) => hoverEdges(event, [line])}
                onPointerMove={
                  hoveredGrid && hoveredLine?.id === line.id
                    ? (event) => {
                        const bounds = rootRef.current?.getBoundingClientRect();
                        if (!bounds) return;
                        const position = pointerAlongDivider(line, event, bounds);
                        const shift = event.shiftKey;
                        setHoveredEdges((current) => {
                          if (
                            !current ||
                            current.ids[0] !== line.id ||
                            (current.shift === shift &&
                              dividerSegmentAt(hoveredGrid.segmentLines, current.position)?.id ===
                                dividerSegmentAt(hoveredGrid.segmentLines, position)?.id)
                          )
                            return current;
                          return { ...current, shift, position };
                        });
                      }
                    : undefined
                }
                onPointerLeave={() => setHoveredEdges(null)}
                onPointerDown={(event) => resize(event, [line])}
                onKeyDown={(event) => {
                  const offset =
                    event.key === "ArrowLeft" || event.key === "ArrowUp"
                      ? -0.05
                      : event.key === "ArrowRight" || event.key === "ArrowDown"
                        ? 0.05
                        : 0;
                  if (offset) {
                    event.preventDefault();
                    apply({
                      type: "resize",
                      splitId: line.id,
                      ratio: clampTileSplitRatio(line.ratio + offset),
                    });
                  }
                }}
              >
                <ResizeEdge
                  orientation={line.axis === "horizontal" ? "vertical" : "horizontal"}
                  state={
                    adjusting || (highlighted && (resizing || hoveredEdges?.shift))
                      ? "active"
                      : highlighted
                        ? "hover"
                        : "idle"
                  }
                  lineStyle={
                    segment &&
                    (line.axis === "horizontal"
                      ? {
                          top: `${((segment.y - line.rect.y) / line.rect.height) * 100}%`,
                          height: `${(segment.height / line.rect.height) * 100}%`,
                        }
                      : {
                          left: `${((segment.x - line.rect.x) / line.rect.width) * 100}%`,
                          width: `${(segment.width / line.rect.width) * 100}%`,
                        })
                  }
                />
                {aligned && !resizing && (
                  <span
                    aria-hidden="true"
                    className={cn(
                      "pointer-events-none absolute flex items-center gap-1 whitespace-nowrap rounded-md border bg-popover px-2 py-1 text-xs text-popover-foreground opacity-0 shadow-md transition-opacity group-hover/divider:opacity-100 group-hover/divider:delay-300 group-focus-visible/divider:opacity-100 group-focus-visible/divider:delay-300",
                      line.axis === "horizontal"
                        ? "top-1/2 right-3 -translate-y-1/2"
                        : "bottom-3 left-1/2 -translate-x-1/2",
                    )}
                  >
                    <Kbd>Shift</Kbd> + drag the whole edge
                  </span>
                )}
              </div>
            );
          })}
          {tileResizeJunctions(geometry.splits).map(({ x, y, splits }) => (
            <div
              key={[...splits].map((split) => split.id).join(":")}
              data-tile-resize-junction
              aria-hidden="true"
              className="pointer-events-none absolute z-[41] grid size-8 -translate-1/2 grid-cols-2 grid-rows-2 touch-none"
              style={{ left: `${x * 100}%`, top: `${y * 100}%` }}
            >
              {DOCKED_RESIZE_CORNERS.map(({ name, column, row, cursor, dx, dy }) => {
                const group = dockedGeometry.groups.find(
                  ({ rect }) =>
                    Math.abs(rect.x + rect.width * dx - x) < 1e-9 &&
                    Math.abs(rect.y + rect.height * dy - y) < 1e-9,
                );
                if (!group) return null;
                const centerX = group.rect.x + group.rect.width / 2;
                const centerY = group.rect.y + group.rect.height / 2;
                const lines = [...splits].filter(({ axis, rect }) =>
                  axis === "horizontal"
                    ? centerY > rect.y && centerY < rect.y + rect.height
                    : centerX > rect.x && centerX < rect.x + rect.width,
                );
                return (
                  <span
                    key={name}
                    data-resize-corner={name}
                    className={cn("pointer-events-auto relative", cursor)}
                    style={{ gridColumn: column, gridRow: row }}
                    onPointerEnter={(event) => hoverEdges(event, lines)}
                    onPointerLeave={() => setHoveredEdges(null)}
                    onPointerDown={(event) => resize(event, lines)}
                  />
                );
              })}
            </div>
          ))}
          {leaderSignTile && (
            <LeaderKeySign
              rect={leaderSignTile.rect}
              keybindings={props.panels.keybindings}
              ownsKeys={() =>
                ownsTileInput(rootRef.current, document.activeElement, props.overlay === true)
              }
            />
          )}
          {gestureResize && (
            <div
              className="fixed inset-0 z-50 cursor-move touch-none select-none"
              data-tile-resize-overlay
              aria-label="Resizing focused tile"
              role="status"
            >
              <span className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded border border-ring bg-popover px-3 py-1 text-xs text-popover-foreground">
                Resize · H/J/K/L or arrows · Enter to keep · Esc to cancel
              </span>
            </div>
          )}
          {dragging && dropTarget && dropStyle && (
            <div
              className={cn(
                "pointer-events-none absolute z-[60] p-1",
                panelMotion.active &&
                  "transition-[left,top,width,height,opacity] duration-150 ease-(--ease-drawer) starting:opacity-0",
              )}
              data-tile-drop-preview={dropTarget.zone}
              style={dropStyle}
              aria-hidden="true"
            >
              <div className="size-full rounded-(--tile-corner-radius) border border-ring/70 bg-ring/14" />
            </div>
          )}
          {minimizedGroups.length === 0 ? null : props.minimizedTilesBar === undefined ? (
            <MinimizedTileStack {...minimizedTiles} />
          ) : props.minimizedTilesBar ? (
            createPortal(<MinimizedTilesBarButton {...minimizedTiles} />, props.minimizedTilesBar)
          ) : null}
        </div>
      </div>
      {sharedTitlebar ? (
        <Dialog open={threadDetailsOpen} onOpenChange={setThreadDetailsOpen}>
          <DialogPopup className="sm:max-w-xl">
            <DialogHeader>
              <DialogTitle>Thread details</DialogTitle>
            </DialogHeader>
            {props.sharedTitlebar?.details}
          </DialogPopup>
        </Dialog>
      ) : null}
      <Dialog
        open={swapGroupId !== null}
        onOpenChange={(open) => {
          if (!open) setSwapGroupId(null);
        }}
      >
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>Swap tile with…</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            {shownGroups
              .filter((group) => group.id !== swapGroupId)
              .map((group) => (
                <Button
                  key={group.id}
                  variant="outline"
                  onClick={() => {
                    if (swapGroupId)
                      apply({
                        type: "swap-groups",
                        firstGroupId: swapGroupId,
                        secondGroupId: group.id,
                      });
                    setSwapGroupId(null);
                  }}
                >
                  {groups.indexOf(group) + 1}. {title(group.activeTabId)}
                </Button>
              ))}
            {groups.length < 2 ? <p>No other tiles to swap.</p> : null}
          </div>
        </DialogPopup>
      </Dialog>
      {saveLayout && (
        <SaveTileLayoutDialog
          open
          onOpenChange={(open) => {
            if (!open) setSaveLayout(null);
          }}
          layouts={tileLayouts.layouts}
          replaceId={saveLayout.replaceId}
          dropped={saveLayout.dropped}
          tiles={saveLayout.root ? savedTileGroupCount(saveLayout.root) : 0}
          onSave={(name) => {
            const { root, replaceId } = saveLayout;
            if (root) tileLayouts.save(name, root, replaceId);
          }}
        />
      )}
      <AlertDialog
        open={closeConfirm !== null}
        onOpenChange={(open) => {
          if (open || !closeConfirm) return;
          setCloseConfirm(null);
          goOnIn(usedBeside(closeConfirm.groupId) ?? closeConfirm.groupId);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{closeConfirm?.title}</AlertDialogTitle>
            {closeConfirm?.description ? (
              <AlertDialogDescription>{closeConfirm.description}</AlertDialogDescription>
            ) : null}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                if (closeConfirm) closeTileNow(closeConfirm.groupId);
                setCloseConfirm(null);
              }}
            >
              Close tile
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}

function tabOverflowEdgeRem(tabCount: number) {
  return 3.5 + Math.max(0, String(tabCount).length - 2) * 0.5;
}

const COMPACT_TILE_CONTROLS: readonly TileControlKey[] = ["close", "new-tab"];

type TileBarFit = {
  shown: ReadonlySet<string>;
  mode: TileTabFit["mode"];
  hiddenControls: ReadonlySet<TileControlKey>;
  showGrip: boolean;
  overflow: boolean;
  scroll: boolean;
};

/**
 * Fits a tile header's tabs and controls to its width. Titles are measured off-flow and only when
 * they resize, so dragging a split re-renders the header only when what fits changes.
 */
function FittedTileBar(props: {
  windowDrag: boolean;
  tabIds: readonly string[];
  activeTabId: string;
  controls: readonly TileControlKey[];
  children: (
    fit: TileBarFit,
    tabAreaRef: (element: HTMLDivElement | null) => void,
    viewportRef: (element: HTMLDivElement | null) => void,
    counts: ReturnType<typeof countHiddenTileTabs>,
    scrollTabs: (direction: "left" | "right") => void,
    revealTab: (tabId: string) => HTMLElement | null,
  ) => ReactNode;
}) {
  const [area, setArea] = useState<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const [counts, setCounts] = useState({ before: 0, after: 0 });
  const tabScroll = useRef<{
    step: (direction: "left" | "right") => void;
    reveal: (tabId: string) => HTMLElement | null;
  } | null>(null);
  const [fit, setFit] = useState<TileBarFit>(() => ({
    shown: new Set(props.tabIds),
    mode: "full",
    hiddenControls: new Set(),
    showGrip: true,
    overflow: false,
    scroll: false,
  }));
  const tabKey = props.tabIds.join("\n");
  const controlKey = props.controls.join(" ");
  const { activeTabId, windowDrag } = props;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- fits tabs to the measured header before paint, so no frame shows them overflowing
  useLayoutEffect(() => {
    const list = area?.querySelector<HTMLElement>('[role="tablist"]');
    const bar = area?.parentElement;
    if (!area || !list || !bar) return;
    const tabIds = tabKey ? tabKey.split("\n") : [];
    const controls = (controlKey ? controlKey.split(" ") : []) as TileControlKey[];
    const tabs = [...list.querySelectorAll<HTMLElement>(":scope > [data-fit-tab]")];
    const titles = tabs.map((tab) => tab.querySelector<HTMLElement>("[data-fit-title]"));
    const maxTab = tabs[0]
      ? Number.parseFloat(getComputedStyle(tabs[0]).maxWidth) || Infinity
      : Infinity;
    const grip = bar.querySelector<HTMLElement>("[data-tile-move-handle]");
    const overflow = bar.querySelector<HTMLElement>("[data-fit-auxiliary]");
    const fixed = bar.querySelector<HTMLElement>("[data-fit-fixed]");
    const activeIndex = tabIds.indexOf(activeTabId);
    const activeButton = tabs[activeIndex]?.querySelector("[role=tab]");
    const activeGlyph = activeButton?.querySelector("[data-tile-tab-glyph]");
    const measured: { tabWidths: number[] } = { tabWidths: [] };
    const update = (entries: readonly ResizeObserverEntry[] = []) => {
      const width = (element: Element | null | undefined) =>
        element instanceof HTMLElement ? element.offsetWidth : 0;
      const barStyle = getComputedStyle(bar);
      const gap = Number.parseFloat(barStyle.columnGap) || 0;
      const room =
        bar.clientWidth +
        gap -
        (Number.parseFloat(barStyle.paddingLeft) || 0) -
        (Number.parseFloat(barStyle.paddingRight) || 0) -
        (fixed ? width(fixed) + gap : 0);
      const controlElements = [...bar.querySelectorAll<HTMLElement>("[data-fit-control]")];
      const activeStyle = activeButton ? getComputedStyle(activeButton) : null;
      const activePadding =
        (Number.parseFloat(activeStyle?.paddingLeft ?? "") || 0) +
        (Number.parseFloat(activeStyle?.paddingRight ?? "") || 0);
      const activeIcon = activePadding + width(activeGlyph);
      const tabGap = Number.parseFloat(activeStyle?.columnGap ?? "") || 0;
      const listStyle = getComputedStyle(list);
      const tabChrome =
        (Number.parseFloat(listStyle.paddingLeft) || 0) +
        (Number.parseFloat(listStyle.paddingRight) || 0);
      const rootFontSize = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
      const minTab = 2.5 * rootFontSize;
      if (measured.tabWidths.length === 0 || entries.some(({ target }) => target !== bar)) {
        measured.tabWidths = tabs.map((tab, index) =>
          Math.min(
            maxTab,
            Math.max(
              minTab,
              activePadding +
                width(tab.querySelector("[data-tile-tab-glyph]")) +
                tabGap +
                width(titles[index]),
            ),
          ),
        );
      }
      const input = {
        room,
        controls: controls.map((key) =>
          controlElements
            .filter((element) => element.dataset.fitControl === key)
            .reduce((total, element) => total + width(element) + gap, 0),
        ),
        tabs: measured.tabWidths,
        tabChrome,
        tabAreaGap: gap,
        activeIndex,
        overflow: width(overflow) + gap,
        grip: grip?.offsetWidth ? width(grip) + gap : 0,
        activeIcon,
        activeLabel: Math.min(measured.tabWidths[activeIndex] ?? 0, activeIcon + tabGap + 8),
        scrollViewport:
          2 * tabOverflowEdgeRem(tabIds.length) * rootFontSize +
          2 * minTab +
          (windowDrag ? 0.75 * rootFontSize : 0),
      };
      const next = fitTileTabs(input);
      const scroll = next.scroll === true;
      const shown = next.shown.map((index) => tabIds[index]!);
      const hidden = controls.slice(0, next.hiddenControls);
      const mode = next.mode;
      setFit((current) =>
        current.mode === mode &&
        current.scroll === scroll &&
        current.showGrip === next.showGrip &&
        current.overflow === next.overflow &&
        current.shown.size === shown.length &&
        shown.every((tabId) => current.shown.has(tabId)) &&
        current.hiddenControls.size === hidden.length &&
        hidden.every((key) => current.hiddenControls.has(key))
          ? current
          : {
              shown: new Set(shown),
              mode,
              scroll,
              hiddenControls: new Set(hidden),
              showGrip: next.showGrip,
              overflow: next.overflow,
            },
      );
    };
    update();
    // Only boxes a fit cannot resize, so applying one inside the callback never loops: the bar
    // for its width, what keeps its place there, and each title's off-flow copy for its natural width.
    return observeResize([bar, ...[fixed, ...titles].filter((node) => node !== null)], update);
  }, [area, tabKey, activeTabId, controlKey, windowDrag]);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- a fit can hide the focused tab or control; focus stays in the header so the workspace keeps its keys
  useLayoutEffect(() => {
    const bar = area?.parentElement;
    const focused = document.activeElement;
    if (!area || !bar || !focused || !bar.contains(focused)) return;
    const folded = focused.closest('[data-fit="folded"]');
    if (!folded && !focused.closest('[data-fit-hidden="true"]')) return;
    const target = bar.querySelector<HTMLElement>("[data-fit-menu]");
    target?.focus({ preventScroll: true });
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- track layout and scrolling belong to the DOM
  useLayoutEffect(() => {
    if (!viewport || !fit.scroll || !tabKey) return;
    const track = viewport.firstElementChild;
    if (!track) return;
    const tabs = [...track.querySelectorAll<HTMLElement>(":scope > [data-fit-tab]")];
    const geometry: {
      bounds: { start: number; end: number }[];
      width: number;
      pendingReveal: string | null;
    } = { bounds: [], width: 0, pendingReveal: null };
    const update = () => {
      const next = countHiddenTileTabs(geometry.bounds, viewport.scrollLeft, geometry.width);
      setCounts((current) =>
        current.before === next.before && current.after === next.after ? current : next,
      );
    };
    const measure = (entries: readonly ResizeObserverEntry[] = []) => {
      if (geometry.bounds.length === 0 || entries.some(({ target }) => target !== viewport)) {
        const origin = viewport.getBoundingClientRect().left - viewport.scrollLeft;
        geometry.bounds = tabs.map((tab) => {
          const rect = tab.getBoundingClientRect();
          return { start: rect.left - origin, end: rect.right - origin };
        });
      }
      const nextWidth =
        entries.find(({ target }) => target === viewport)?.contentRect.width ??
        viewport.getBoundingClientRect().width;
      const narrowed = nextWidth < geometry.width;
      geometry.width = nextWidth;
      if (narrowed && geometry.pendingReveal) {
        const tabId = geometry.pendingReveal;
        geometry.pendingReveal = null;
        tabScroll.current?.reveal(tabId);
      }
      update();
    };
    const scrollTo = (left: number) => {
      viewport.scrollTo(left, 0);
      update();
    };
    tabScroll.current = {
      step: (direction) => {
        geometry.pendingReveal = null;
        scrollTo(viewport.scrollLeft + (direction === "left" ? -0.8 : 0.8) * geometry.width);
      },
      reveal: (tabId) => {
        const index = tabs.findIndex((tab) => tab.dataset.fitTab === tabId);
        const tab = tabs[index];
        const position = geometry.bounds[index];
        if (!tab || !position) return null;
        const left = viewport.scrollLeft;
        if (index === 0) {
          scrollTo(0);
        } else if (index === tabs.length - 1) {
          scrollTo(viewport.scrollWidth);
        } else if (position.start < left || position.end - position.start > geometry.width) {
          scrollTo(Math.floor(position.start));
        } else if (position.end > left + geometry.width) {
          scrollTo(Math.ceil(position.end - geometry.width));
        }
        // Revealing a tab from the start can make the leading controls narrow the viewport.
        geometry.pendingReveal =
          geometry.pendingReveal === tabId ||
          (left <= geometry.bounds[0]!.start + 0.5 &&
            viewport.scrollLeft > geometry.bounds[0]!.start + 0.5)
            ? tabId
            : null;
        return tab.querySelector<HTMLElement>('[role="tab"]');
      },
    };
    measure();
    viewport.addEventListener("scroll", update, { passive: true });
    const stop = observeResize([viewport, ...tabs], measure);
    return () => {
      tabScroll.current = null;
      stop();
      viewport.removeEventListener("scroll", update);
    };
  }, [viewport, fit.scroll, tabKey]);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- reveal workspace activations after measuring the scroll viewport
  useLayoutEffect(() => {
    if (viewport && fit.scroll && tabKey) tabScroll.current?.reveal(activeTabId);
  }, [viewport, fit.scroll, tabKey, activeTabId]);
  const step = useStableCallback((direction: "left" | "right") =>
    tabScroll.current?.step(direction),
  );
  const reveal = useStableCallback((tabId: string) => tabScroll.current?.reveal(tabId) ?? null);
  return props.children(fit, setArea, setViewport, counts, step, reveal);
}

function TerminalMoveMenuItem({ menu }: { menu: TerminalMoveMenu }) {
  if (menu.disabledReason !== null || menu.options === null) {
    return (
      <MenuItem disabled={menu.disabledReason !== null} onClick={() => menu.onMove(null)}>
        <ArrowRightFromLine />
        {menu.label}
        {menu.disabledReason ? <MenuItemDetail>{menu.disabledReason}</MenuItemDetail> : null}
      </MenuItem>
    );
  }
  return (
    <MenuSub>
      <MenuSubTrigger>
        <ArrowRightFromLine />
        {menu.label}
      </MenuSubTrigger>
      <MenuSubPopup>
        {menu.options.map((option) => (
          <MenuItem
            key={option.id}
            disabled={option.disabled}
            onClick={() => menu.onMove(option.id)}
          >
            <span className="min-w-0 flex-1 truncate">{option.label}</span>
            {option.detail ? <MenuItemDetail>{option.detail}</MenuItemDetail> : null}
          </MenuItem>
        ))}
      </MenuSubPopup>
    </MenuSub>
  );
}

function MenuItemDetail(props: { children: ReactNode }) {
  return (
    <span className="ms-auto shrink-0 ps-4 text-xs text-muted-foreground">{props.children}</span>
  );
}

function TileMenuShortcut(props: { keys: string | null }) {
  return props.keys ? <MenuShortcut>{props.keys}</MenuShortcut> : null;
}

/** A brief green flash confirming a tile bar press; reduced motion skips it. */
function flashPress(button: HTMLElement) {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  button.classList.remove("tile-press-flash");
  // Reading layout restarts the animation for a repeated press.
  void button.offsetWidth;
  button.classList.add("tile-press-flash");
  button.addEventListener("animationend", () => button.classList.remove("tile-press-flash"), {
    once: true,
  });
}

function TileControl(props: {
  /** Shown only in the tile actions menu. */
  menuOnly?: boolean;
  /** Which priority slot the header fit hides this control by. */
  fit?: TileControlKey;
  hidden?: boolean;
  label: string;
  shortcut?: string | null;
  onClick: () => void;
  children: ReactNode;
  disabled?: boolean;
  pressed?: boolean;
}) {
  return (
    <span
      // Hidden by fit, a control stays measurable but out of the flow, the tab order and view.
      className={cn(
        "shrink-0",
        props.menuOnly ? "hidden" : props.hidden ? "invisible absolute" : "inline-flex",
      )}
      data-fit-control={props.menuOnly ? undefined : props.fit}
      data-fit-hidden={props.hidden}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              size="icon-micro"
              variant="ghost-toggle"
              aria-label={props.label}
              aria-pressed={props.pressed}
              disabled={props.disabled}
              onClick={props.onClick}
            />
          }
        >
          {props.children}
        </TooltipTrigger>
        <TooltipPopup>
          {props.shortcut ? `${props.label} · ${props.shortcut}` : props.label}
        </TooltipPopup>
      </Tooltip>
    </span>
  );
}
