import { observeSideAreaComposerClearance } from "./sideAreaComposerClearance";
import { useDropdownTerminalStore } from "../dropdownTerminalStore";
import { NextEvent } from "./calendar/NextEvent";
import { barLabelPlace, besideLabelPlace, overPanelLabelPlace } from "./channels/incidentLabelHost";
import { publishSideAreaCover } from "./sideAreaCover";
import { useArcHistory } from "./initiative/arcHistory";
import { useLibraryFileHistory } from "./library/libraryFileHistory";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useAtomValue } from "@effect/atom-react";
import { useRouter, useRouterState } from "@tanstack/react-router";
import type { ScopedThreadRef } from "@weave/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  PencilIcon,
  PlusIcon,
  TagIcon,
  Trash2Icon,
  EyeIcon,
  EyeOffIcon,
  EllipsisIcon,
  GripVerticalIcon,
  GripHorizontalIcon,
  PanelsTopLeftIcon,
  LockIcon,
  LockOpenIcon,
  Maximize2,
  Minimize2,
  PanelRight,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
  PinIcon,
  SquarePlus,
  SquareSplitHorizontalIcon,
  SquareStackIcon,
  X,
} from "lucide-react";
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { isElectron } from "../env";
import { useCustomThemes } from "../hooks/useCustomThemes";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useTheme } from "../hooks/useTheme";
import { useFloatingWindow } from "../hooks/useFloatingWindow";
import { FloatingWindowResizeHandles } from "./FloatingWindowResizeHandles";
import { useNativeTitlebarHeight } from "../lib/windowControlsOverlay";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { useResizeDrag } from "../hooks/useResizeDrag";
import { useStableCallback } from "../hooks/useStableCallback";
import { shortcutLabelForCommand } from "../keybindings";
import { observeResize } from "../lib/observeResize";
import { cn } from "../lib/utils";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { usePanelAnimationSettings, usePanelExpansionMotion } from "../panelAnimations";
import { registerCommands, registerMenuAction } from "../shortcuts/dispatcher";
import { useThreadShell } from "../state/entities";
import { ToolCounts } from "./ThreadToolsAttention";
import { DeferEnvironmentQueries } from "../state/query";
import { useEnvironmentThread } from "../state/threads";
import { primaryServerKeybindingsAtom } from "../state/server";
import { readSelectedThreadRef } from "../threadContextSidebar";
import { useThreadContextSidebarStore } from "../threadContextSidebarStore";
import {
  BUILT_IN_THEMES,
  environmentThemeDefinitionsAtom,
  getStandardPaintedThemeColors,
  getThemeColorVariable,
  getThemeColorsForMode,
  getThemeDefinition,
  resolveThemeHalf,
  themeColorToHex,
  updateThemeColorFamily,
  type ThemeColorRole,
} from "../themePalette";
import { resolveThreadRouteRef } from "../threadRoutes";
import {
  provideSideAreaContext,
  sideAreaOpenRequests,
  takeSideAreaFocusRequest,
  toggleSideArea,
  useToolSidebarStore,
} from "../toolSidebarStore";
import { resolveHostedViewLayout } from "../views/viewHost.logic";
import {
  PANEL_VIEW_DEFINITIONS,
  useUnavailableViews,
  canPromoteToTile,
  viewDefinition,
  type ViewDefinition,
  type ViewSlots,
  type ViewTarget,
} from "../views/viewRegistry";
import { useViewDragStore, VIEW_DRAG_TYPE } from "../views/viewDragStore";
import { usePanelWorkTab, useWorkLockSubject } from "../views/workTabAccess";
import { promoteViewToTile } from "./chat/viewTileActions";
import { useRouteDraft, useSelectedThreadRef, useSideAreaThreadRef } from "./threadToolsHost";
import {
  INITIAL_SIDE_AREA,
  SIDE_AREA_WIDE_MEDIA_QUERY,
  canHideView,
  describeLockedThread,
  addToolGroup,
  defaultToolGroups,
  deleteToolGroup,
  fitToolRail,
  moveToolEntry,
  moveToolToGroup,
  stepTool,
  stepToolGroup,
  TOOL_GROUP_MARK_LENGTH,
  toolArrangement,
  type ToolGroup,
  updateToolGroup,
  overflowSections,
  railBreakHeight,
  railItems,
  type RailItem,
  resolveSideAreaWidth,
  resolveViewLayout,
  viewFollowsThread,
  workTabFollowsThread,
  type LockedThreadState,
  type ViewId,
  type ViewTab,
  type WorkTab,
  SIDE_AREA_MIN_WIDTH,
} from "./ToolSidebar.logic";
import { HeaderToggle } from "./HeaderToggle";
import { Button } from "./ui/button";
import { ChannelRailEntries, ChannelRailToggle } from "./channels/ChannelsView";
import { Input } from "./ui/input";
import { ResizeEdge } from "./ui/resize-edge";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";
import { Empty, EmptyDescription } from "./ui/empty";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "./ui/menu";
import { Switch } from "./ui/switch";
import { useMobileSidebarSheetMounted, useSidebar } from "./ui/sidebar";
import { libraryTileOfPanel } from "./library/librarySearchStore";
import { isSendingWaitingAnswer } from "./questions/waitingToolState";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";
import {
  createDockedToolClearanceTargets,
  DockedToolClearanceContext,
  type DockedToolClearanceTargets,
} from "./dockedToolClearance";
import { WorkspaceContentVisible, WorkspaceTitlebarHost } from "./WorkspaceTitlebar";

/** A thread view starts its requests once the selection has rested this long. */
export const SIDE_AREA_SETTLE_MS = 250;
const DOCKED_TOOL_CLEARANCE = "--docked-tool-clearance";
/** With less than this left of it, a message box stays as wide as it is, under the panel. */
const COMPOSER_MIN_WIDTH = 240;
/** The strip's width with icons only, and with each view's name beside its icon. */
const STRIP_WIDTH_PX = 34;
const EXPANDED_STRIP_WIDTH_PX = 176;
/** As a sheet over a narrow window, the panel stays a column rather than filling it. */
const SHEET_MAX_WIDTH_PX = 640;
// Popups and dialogs portal outside the side area, and the drop-down terminal sits beside it;
// using any of them is not a click outside it.
const LAYER_SELECTOR =
  '[role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"], [data-context-menu], [data-side-area-toggle], [data-side-area-strip], [data-dropdown-terminal], [data-dropdown-terminal-toggle], [data-incident-size], [data-incident-label]';

function threadKey(ref: ScopedThreadRef | null) {
  return ref ? `${ref.environmentId}:${ref.threadId}` : null;
}

function isEditableTarget(target: EventTarget | null) {
  return (
    target instanceof Element &&
    target.closest(
      'input, textarea, [contenteditable]:not([contenteditable="false"]), [role="textbox"], .monaco-editor, .cm-editor, .xterm',
    ) !== null
  );
}

function isEditorTarget(target: EventTarget | null) {
  return target instanceof Element && target.closest(".monaco-editor, .cm-editor, .xterm") !== null;
}

function openLayerVisible() {
  return Array.from(
    document.querySelectorAll(
      '[role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"]',
    ),
  ).some((popup) => popup.checkVisibility({ checkVisibilityCSS: true }));
}

/**
 * The side area: one view at a time on the right, covering the content instead of resizing it.
 * Its thread views follow the selected thread unless locked; Pin keeps it open.
 */
const TOOL_THEME_PREFERENCE = Schema.Struct({ id: Schema.String, accent: Schema.String });
const DEFAULT_TOOL_THEME = { id: "", accent: "" };

function useToolAppearance() {
  const [preference, setPreference] = useLocalStorage(
    "weave:tools-theme",
    DEFAULT_TOOL_THEME,
    TOOL_THEME_PREFERENCE,
  );
  const customThemes = useCustomThemes();
  const publishedThemes = useAtomValue(environmentThemeDefinitionsAtom);
  const themes = [
    ...BUILT_IN_THEMES,
    ...customThemes,
    ...publishedThemes.filter(({ id }) => !customThemes.some((theme) => theme.id === id)),
  ];
  const { theme, themeHalves, resolvedTheme } = useTheme();
  const selected = themes.find(({ id }) => id === preference.id);
  const fallback = getThemeDefinition(resolveThemeHalf(theme, themeHalves, resolvedTheme));
  const base = selected ?? fallback;
  const appearance =
    base && !getThemeColorsForMode(base, resolvedTheme) ? base.appearance : resolvedTheme;
  const source = base
    ? (getThemeColorsForMode(base, appearance) ?? base.colors)
    : getStandardPaintedThemeColors(appearance);
  const colors = preference.accent
    ? updateThemeColorFamily(appearance, source, "accent", preference.accent)
    : source;
  const style =
    selected || preference.accent
      ? ({
          colorScheme: appearance,
          ...Object.fromEntries(
            Object.entries(colors).map(([role, value]) => [
              getThemeColorVariable(role as ThemeColorRole),
              value,
            ]),
          ),
        } as CSSProperties)
      : undefined;
  return {
    scope: { "data-tools-theme": style ? (selected?.id ?? "custom") : undefined, style },
    themes,
    preference,
    selectedId: selected?.id ?? "",
    accent: themeColorToHex(colors.accent)?.slice(0, 7) ?? "#727272",
    setPreference,
  };
}

type ToolAppearance = ReturnType<typeof useToolAppearance>;

export function ToolSidebarLayout({
  children,
  offersTools = true,
}: {
  children: ReactNode;
  /** False during setup, when the tools have nothing to show and their icons explain nothing. */
  offersTools?: boolean;
}) {
  const appearance = useToolAppearance();
  const open = useToolSidebarStore((state) => state.open) && offersTools;
  const width = useToolSidebarStore((state) => state.width);
  const maximized = useToolSidebarStore((state) => state.maximized);
  const stripVisible = useToolSidebarStore((state) => state.stripVisible) && offersTools;
  const stripExpanded = useToolSidebarStore((state) => state.stripExpanded);
  const dragging = useViewDragStore((state) => state.drag !== null);
  const pinned = useToolSidebarStore((state) => state.pinned);
  const [availableWidth, setAvailableWidth] = useState(1280);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const mobileSidebarSheetMounted = useMobileSidebarSheetMounted();
  const isWide = useMediaQuery(SIDE_AREA_WIDE_MEDIA_QUERY);
  const [titlebarHost, setTitlebarHost] = useState<HTMLElement | null>(null);
  const [clearanceTargets] = useState(createDockedToolClearanceTargets);
  const floating = useToolSidebarStore((state) => state.floating) && isWide;
  const shortcut = shortcutLabelForCommand(keybindings, "toolSidebar.toggle");
  const { active: animatePanel, durationMs } = usePanelAnimationSettings();
  const [retainedPanel, setRetainedPanel] = useState<{
    maximized: boolean;
    besideStrip: boolean;
  } | null>(null);
  if (
    open &&
    isWide &&
    animatePanel &&
    (retainedPanel?.maximized !== maximized || retainedPanel?.besideStrip !== stripVisible)
  ) {
    setRetainedPanel({ maximized, besideStrip: stripVisible });
  }
  const closing = !open && isWide && animatePanel && retainedPanel !== null;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- fall back when an exit transition never starts or the browser cancels it
  useEffect(() => {
    if (open || retainedPanel === null) return;
    const dispose = window.setTimeout(() => setRetainedPanel(null), closing ? durationMs + 50 : 0);
    return () => window.clearTimeout(dispose);
  }, [open, retainedPanel, closing, durationMs]);
  const coversContent = maximized && isWide && open && !dragging;
  const beside = isWide && open && !floating && !maximized;
  // Where the title bar is a strip of its own, the panel starts below it and covers nothing there.
  const [belowTitlebar, setBelowTitlebar] = useState(false);
  // The drop-down reaches up to the panel, so then the label joins the controls above it.
  const dropdownOpen = useDropdownTerminalStore((state) => state.open);
  const labelBeside = !dropdownOpen && beside && !belowTitlebar;
  const takesRoom =
    useToolSidebarStore((state) => state.takesRoom) && isWide && open && !floating && !maximized;
  const shownStripWidth = stripExpanded ? EXPANDED_STRIP_WIDTH_PX : STRIP_WIDTH_PX;
  const stripWidth = isWide && stripVisible ? shownStripWidth : 0;
  const panelStripWidth = closing ? (retainedPanel?.besideStrip ? shownStripWidth : 0) : stripWidth;
  const panelWidth = isWide
    ? resolveSideAreaWidth(width, availableWidth - panelStripWidth)
    : availableWidth < 640
      ? availableWidth
      : Math.min(width, availableWidth, SHEET_MAX_WIDTH_PX);
  const routeThreadKey = useRouterState({
    select: (state) => threadKey(resolveThreadRouteRef(state.matches.at(-1)?.params ?? {})),
  });
  const routePath = useRouterState({ select: (state) => state.matches.at(-1)?.pathname });
  const router = useRouter();
  useArcHistory();
  useLibraryFileHistory();
  const seenRoute = useRef({ threadKey: routeThreadKey, path: routePath });
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  // The route's thread, and the thread the side area follows there: a focused side chat's, say.
  const readContext = useStableCallback(() => {
    const route = resolveThreadRouteRef(router.state.matches.at(-1)?.params ?? {});
    return { route, selected: readSelectedThreadRef(route) };
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- Switching threads by route, from a link or a shortcut, closes an unpinned side area unless the view was opened for that arrival.
  useEffect(() => {
    const seen = seenRoute.current;
    seenRoute.current = { threadKey: routeThreadKey, path: routePath };
    if (seen.threadKey === routeThreadKey) return;
    useToolSidebarStore
      .getState()
      .dispatch({ type: "routeChanged", context: readContext(), fromStartPage: seen.path === "/" });
  }, [routeThreadKey, routePath, readContext]);
  const sidebar = useSidebar();
  // On a phone the side area is a sheet the thread drawer would cover, so the drawer gives way.
  const closeDrawer = useStableCallback((layout: HTMLElement) => {
    if (sidebar.isMobile && sidebar.mobileSheetMounted) {
      sidebar.setOpenMobile(false, () =>
        layout.querySelector<HTMLElement>("[data-side-area-picker]"),
      );
    }
  });
  const [commandsRef] = useState(() => (node: HTMLDivElement | null) => {
    if (!node) return;
    const stopObserving = observeResize(node, () => setAvailableWidth(node.clientWidth));
    setAvailableWidth(node.clientWidth);
    const stopContext = provideSideAreaContext(readContext);
    const drawer = { requests: sideAreaOpenRequests() };
    const stopDrawer = useToolSidebarStore.subscribe((state) => {
      const requests = sideAreaOpenRequests();
      if (requests === drawer.requests) return;
      drawer.requests = requests;
      if (state.open) closeDrawer(node);
    });
    const toggle = toggleSideArea;
    const stopMenu = registerMenuAction("toolSidebar.toggle", toggle);
    const stopCommands = registerCommands(
      {
        "toolSidebar.toggle": (event) => {
          event.preventDefault();
          event.stopPropagation();
          toggle();
        },
        "threadContext.toggle": (event) => {
          event.preventDefault();
          event.stopPropagation();
          useToolSidebarStore.getState().dispatch({
            type: "toggleThreadViews",
            collapsedSections: useThreadContextSidebarStore.getState().collapsedSections,
          });
        },
      },
      { capture: true },
    );
    const stopEscape = registerCommands(
      {},
      {
        onKeyDown: (event) => {
          const state = useToolSidebarStore.getState();
          if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || !state.open)
            return false;
          const inside =
            event.target instanceof Element && event.target.closest("[data-side-area]") !== null;
          // Outside it, Escape belongs to whatever has focus; a pinned side area ignores it there.
          if (!inside && (state.pinned || isEditableTarget(event.target))) return false;
          // Inside it, a field that uses Escape (clearing a filter) consumes it before it gets here.
          if (inside && isEditorTarget(event.target)) return false;
          if (openLayerVisible()) return false;
          state.dispatch({ type: "close" });
          if (window.matchMedia(SIDE_AREA_WIDE_MEDIA_QUERY).matches) {
            (
              node.querySelector<HTMLElement>(`[data-strip-view="${state.view}"]`) ??
              node.querySelector<HTMLElement>("[data-strip-settings]") ??
              toggleRef.current
            )?.focus({ preventScroll: true });
          }
          event.preventDefault();
          event.stopPropagation();
        },
      },
    );
    return () => {
      stopContext();
      stopDrawer();
      stopObserving();
      stopCommands();
      stopEscape();
      stopMenu();
    };
  });

  return (
    <div
      ref={commandsRef}
      className="relative flex min-h-0 min-w-0 flex-1"
      data-tool-sidebar-layout
      style={{ "--side-area-strip-width": `${shownStripWidth}px` } as CSSProperties}
    >
      <div
        ref={setTitlebarHost}
        data-workspace-titlebar
        className={cn(
          "absolute inset-x-0 top-0 z-10 h-[var(--workspace-topbar-height)] bg-background",
          isElectron && "drag-region",
        )}
      />
      <div
        className={cn(
          // Isolated so the chat's own overlays never paint over the side panel or its strip.
          "isolate flex min-h-0 min-w-0 flex-1",
          coversContent && "invisible",
        )}
        style={
          stripWidth > 0 || takesRoom
            ? { paddingRight: stripWidth + (takesRoom ? panelWidth : 0) }
            : undefined
        }
        inert={coversContent || undefined}
        data-workspace-content
      >
        <WorkspaceContentVisible value={!coversContent}>
          <WorkspaceTitlebarHost value={titlebarHost}>
            <DockedToolClearanceContext value={clearanceTargets}>
              {children}
            </DockedToolClearanceContext>
          </WorkspaceTitlebarHost>
        </WorkspaceContentVisible>
      </div>
      {labelBeside ? (
        <div
          ref={besideLabelPlace}
          data-incident-label-beside
          className="pointer-events-none absolute top-(--workspace-controls-top) z-[32] flex h-(--workspace-topbar-height) items-center"
          style={{ right: `var(--side-area-cover-right, ${stripWidth + panelWidth}px)` }}
        >
          {/* The label of an open incident joins it here, and wins. */}
          <div className="contents not-only:hidden">
            <NextEvent />
          </div>
        </div>
      ) : null}
      <div
        data-workspace-global-controls=""
        className={cn(
          "pointer-events-auto fixed top-[var(--workspace-controls-top)] right-[var(--workspace-tools-controls-right)] z-[32] flex h-[var(--workspace-topbar-height)] items-center [-webkit-app-region:no-drag]",
          isWide && "right-[var(--workspace-tools-controls-wide-right)]",
          mobileSidebarSheetMounted && "hidden",
        )}
      >
        {labelBeside ? null : (
          <>
            <div
              ref={coversContent ? overPanelLabelPlace : barLabelPlace}
              className="contents peer/incident"
            />
            {coversContent || dropdownOpen ? null : (
              // The label of an open incident wins.
              <div className="contents peer-not-empty/incident:hidden">
                <NextEvent />
              </div>
            )}
          </>
        )}
        {offersTools ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  ref={toggleRef}
                  data-side-area-toggle
                  aria-label="Toggle side panel"
                  aria-pressed={isWide ? stripVisible : open}
                  aria-controls={isWide ? "side-area-strip" : "side-area"}
                  size="icon-sm"
                  variant="ghost"
                  onClick={toggleSideArea}
                />
              }
            >
              <PanelRight className="size-4" />
            </TooltipTrigger>
            <TooltipPopup side="bottom">
              Toggle side panel{shortcut ? ` (${shortcut})` : ""}
            </TooltipPopup>
          </Tooltip>
        ) : null}
      </div>
      {isWide && stripVisible ? (
        <SideAreaStrip appearance={(open || closing) && !floating ? appearance : null} />
      ) : null}
      {open || closing ? (
        <SideArea
          open={open}
          appearance={appearance}
          floating={floating}
          onExit={() => setRetainedPanel(null)}
          onBelowTitlebar={setBelowTitlebar}
          maximized={closing ? retainedPanel?.maximized === true : isWide && maximized}
          wide={isWide}
          pinned={pinned}
          width={panelWidth}
          fullWidth={availableWidth - panelStripWidth}
          maximizedWidth={document.documentElement.clientWidth - panelStripWidth}
          besideStrip={panelStripWidth > 0}
          clearanceTargets={clearanceTargets}
        />
      ) : null}
    </div>
  );
}

function SideArea({
  open,
  appearance,
  floating,
  onExit,
  onBelowTitlebar,
  maximized,
  wide,
  pinned,
  width,
  fullWidth,
  maximizedWidth,
  besideStrip,
  clearanceTargets,
}: {
  open: boolean;
  appearance: ToolAppearance;
  floating: boolean;
  onExit: () => void;
  onBelowTitlebar: (below: boolean) => void;
  maximized: boolean;
  wide: boolean;
  pinned: boolean;
  width: number;
  fullWidth: number;
  maximizedWidth: number;
  besideStrip: boolean;
  clearanceTargets: DockedToolClearanceTargets;
}) {
  const storedView = useToolSidebarStore((state) => state.view);
  const locked = useToolSidebarStore((state) => state.locked);
  const dispatch = useToolSidebarStore((state) => state.dispatch);
  const takesRoom = useToolSidebarStore((state) => state.takesRoom);
  const threadRef = useSideAreaThreadRef();
  const workTab = usePanelWorkTab(threadRef);
  const selectedThread = useSelectedThreadRef();
  // A stored view this connection may not use opens as the default view, as an unknown id does.
  const view = useUnavailableViews(selectedThread).includes(storedView)
    ? INITIAL_SIDE_AREA.view
    : storedView;
  const definition = viewDefinition(view);
  // Tiles belong to the thread on screen, so a view moves into that thread's tiles.
  const tileOwner = useRouterState({
    select: (state) => resolveThreadRouteRef(state.matches.at(-1)?.params ?? {}),
  });
  const followsThread = viewFollowsThread(view, workTab, locked);
  // Work keeps its lock for the tabs that follow a thread while Workmap or Pull requests shows.
  const lockedTab = view === "work-map" && !workTabFollowsThread(workTab);
  const lockSubject = useWorkLockSubject(threadRef);
  const viewThread = followsThread ? threadRef : null;
  const canPromote =
    canPromoteToTile(definition) &&
    tileOwner !== null &&
    (definition.scope === "global" || threadRef !== null);
  const viewDragging = useViewDragStore((state) => state.drag !== null);
  const lockedState = useLockedThreadState(locked);
  const unlock = () => dispatch({ type: "lock", thread: null });
  const heading = useSideAreaOpenFocus<HTMLHeadingElement>();
  const [actions, setActions] = useState<HTMLDivElement | null>(null);
  const [panel, setPanel] = useState<HTMLElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const headerRef = useRef<HTMLElement>(null);
  const bindPanel = useStableCallback((node: HTMLElement | null) => {
    panelRef.current = node;
    setPanel(node);
  });
  const motion = usePanelExpansionMotion(panelRef, maximized, "top right");
  const { floatingStyle, floatingSize, moveHandle, resizeHandle } = useFloatingWindow(
    panelRef,
    useNativeTitlebarHeight(),
    { minWidth: SIDE_AREA_MIN_WIDTH },
  );
  const floatingTranslate = floatingStyle.translate;
  const floatingWidth = floatingSize?.width ?? width;
  const insideClicks = useRef(new WeakSet<Event>());

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- An unpinned side area closes on a click outside it, which only a document listener sees.
  useEffect(() => {
    if (pinned || floating || !panel || !open) return;
    const pointer: { startedOutside: boolean; pending?: number } = { startedOutside: false };
    const isOutside = (event: Event) =>
      !event
        .composedPath()
        .some(
          (node) => node === panel || (node instanceof Element && node.matches(LAYER_SELECTOR)),
        );
    const onPointerDown = (event: PointerEvent) => {
      pointer.startedOutside = event.isPrimary && event.button === 0 && isOutside(event);
    };
    const onClick = (event: MouseEvent) => {
      const outside = pointer.startedOutside;
      pointer.startedOutside = false;
      if (!outside || event.detail === 0 || !isOutside(event)) return;
      // Sending an answer picked here must not close the list it came from. Read now, because
      // Send empties the composer before the timeout below.
      if (
        useToolSidebarStore.getState().view === "questions" &&
        isSendingWaitingAnswer(event.target)
      )
        return;
      window.clearTimeout(pointer.pending);
      const requests = sideAreaOpenRequests();
      // Clicks in popups opened from inside the side area reach its React tree first, and a click
      // whose own handler opened a view asked for the side area, so neither dismisses it.
      pointer.pending = window.setTimeout(() => {
        if (!insideClicks.current.has(event) && sideAreaOpenRequests() === requests) {
          useToolSidebarStore.getState().dispatch({ type: "dismiss" });
        }
      }, 0);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("click", onClick, true);
    return () => {
      window.clearTimeout(pointer.pending);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("click", onClick, true);
    };
  }, [pinned, floating, panel, open]);

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- The drop-down terminal portals to the body and stops at the side area's left edge, so the edge is published to it.
  useEffect(() => {
    // Showing labels moves the panel without resizing it. Wait for the available width.
    if (!panel || !wide || !open || floating || fullWidth <= 0) return;
    const root = document.documentElement;
    const publish = () =>
      publishSideAreaCover(
        Math.max(
          0,
          root.clientWidth -
            (panel.offsetParent?.getBoundingClientRect().left ?? 0) -
            panel.offsetLeft,
        ),
      );
    publish();
    const stopObserving = observeResize(panel, publish);
    window.addEventListener("resize", publish);
    return () => {
      stopObserving();
      window.removeEventListener("resize", publish);
      publishSideAreaCover(null);
    };
  }, [panel, wide, open, floating, fullWidth]);

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- keep marked controls clear of the docked panel without reflowing the underlying workspace
  useLayoutEffect(() => {
    if (!panel || !wide || !open) return;
    if (floating && floatingTranslate && floatingWidth > 0)
      return observeSideAreaComposerClearance(panel, true);
    if (maximized || fullWidth <= 0) return;
    const workspace = panel.closest("[data-tool-sidebar-layout]");
    if (!workspace) return;

    let targets: readonly HTMLElement[] = [];
    let stopResize: (() => void) | undefined;
    const clear = () => {
      stopResize?.();
      for (const target of targets) target.style.removeProperty(DOCKED_TOOL_CLEARANCE);
    };
    const controls = workspace.querySelector(":scope > [data-workspace-global-controls]");
    const measure = () => {
      const parent = panel.offsetParent?.getBoundingClientRect();
      const edge = (parent?.left ?? 0) + panel.offsetLeft;
      // Half a pixel, because a zoomed window gives fractions.
      const top = (parent?.top ?? 0) + panel.offsetTop + 0.5;
      onBelowTitlebar(controls !== null && controls.getBoundingClientRect().bottom <= top);
      const measurements = targets.map((target) => {
        const { left, right } = target.getBoundingClientRect();
        const isTooNarrow =
          target.dataset.chatComposerOverlay === "true" && edge - left < COMPOSER_MIN_WIDTH;
        return { target, clearance: `${isTooNarrow ? 0 : Math.max(0, right - edge)}px` };
      });
      for (const { target, clearance } of measurements) {
        if (target.style.getPropertyValue(DOCKED_TOOL_CLEARANCE) !== clearance) {
          target.style.setProperty(DOCKED_TOOL_CLEARANCE, clearance);
        }
      }
    };
    const watch = () => {
      clear();
      targets = clearanceTargets.current();
      measure();
      stopResize = observeResize([workspace, panel, ...targets], measure);
    };
    watch();
    const stopTargets = clearanceTargets.subscribe(watch);
    return () => {
      stopTargets();
      clear();
    };
  }, [
    panel,
    wide,
    open,
    floating,
    floatingTranslate,
    floatingWidth,
    maximized,
    fullWidth,
    clearanceTargets,
    onBelowTitlebar,
  ]);

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the header shares its row with fixed controls outside the side panel
  useLayoutEffect(() => {
    const header = headerRef.current;
    if (!panel || !header || !wide || floating || fullWidth <= 0) return;
    const navigation = panel
      .closest("[data-sidebar-state]")
      ?.querySelector("[data-sidebar-control]");
    const controls = panel.parentElement?.querySelector("[data-workspace-global-controls]");
    // Set on the header, which alone reads them: on the panel they would restyle the whole view.
    const setInsets = (left: number, right: number) => {
      for (const [name, value] of [
        ["--side-area-header-left", `${Math.max(0, left)}px`],
        ["--side-area-header-right", `${Math.max(0, right)}px`],
      ] as const) {
        if (header.style.getPropertyValue(name) !== value) header.style.setProperty(name, value);
      }
    };
    const update = () => {
      const panelRect = panel.getBoundingClientRect();
      const navigationRect = navigation?.getBoundingClientRect();
      const controlsRect = controls?.getBoundingClientRect();
      const topbarBottom = Math.max(navigationRect?.bottom ?? 0, controlsRect?.bottom ?? 0);
      if (panelRect.top >= topbarBottom) return setInsets(0, 0);
      const start = (panel.offsetParent?.getBoundingClientRect().left ?? 0) + panel.offsetLeft;
      const end = start + panel.offsetWidth;
      setInsets((navigationRect?.right ?? start) - start, end - (controlsRect?.left ?? end));
    };
    update();
    return observeResize([panel, ...[navigation, controls].filter((node) => node != null)], update);
  }, [panel, wide, floating, fullWidth]);

  const {
    cancel: _cancelResize,
    refresh: _refreshResize,
    ...resizeHandlers
  } = useResizeDrag<HTMLButtonElement>((event) => {
    const pane = event.currentTarget.parentElement;
    if (!pane || maximized || !wide) return null;
    motion.animation.current?.cancel();
    const max = resolveSideAreaWidth(Infinity, fullWidth);
    return {
      width: pane.getBoundingClientRect().width,
      edge: "left",
      bounds: { min: SIDE_AREA_MIN_WIDTH, max },
      resize(nextWidth) {
        pane.style.width = `${nextWidth}px`;
        return nextWidth;
      },
      finish(nextWidth, moved) {
        // A mere click keeps a wider stored width that this window has no room for.
        if (moved) dispatch({ type: "resize", width: nextWidth });
      },
      cleanup() {
        pane.style.width = `${width}px`;
      },
    };
  });

  const draft = useRouteDraft(threadRef);
  // A lock holds only views that offer its controls; the rest see the thread on screen.
  const target: ViewTarget =
    definition.scope === "thread"
      ? { threadRef, draft }
      : { threadRef: followsThread ? threadRef : selectedThread, draft: null };
  const layout = resolveViewLayout(definition.compactBelowPx, {
    wide,
    width: maximized ? maximizedWidth : floating ? (floatingSize?.width ?? width) : width,
  });

  return (
    <aside
      id="side-area"
      ref={bindPanel}
      aria-label="Side panel"
      data-side-area={open ? (maximized ? "maximized" : pinned ? "pinned" : "open") : undefined}
      data-side-area-closing={!open || undefined}
      data-side-area-beside-strip={(!floating && besideStrip) || undefined}
      data-side-area-floating={floating || undefined}
      inert={!open || undefined}
      aria-hidden={!open || undefined}
      onTransitionEnd={(event) => {
        if (!open && event.target === event.currentTarget && event.propertyName === "translate")
          onExit();
      }}
      data-view-dragging={viewDragging || undefined}
      {...workspaceAreaProps("tools", 5)}
      onClickCapture={(event) => insideClicks.current.add(event.nativeEvent)}
      className={cn(
        "workspace-tools-panel absolute flex min-h-0 min-w-0 flex-col",
        floating
          ? "top-[calc(var(--workspace-topbar-height)+0.5rem)] right-[calc(var(--side-area-strip-width)+0.75rem)] z-40 h-[min(70dvh,40rem)] max-w-[calc(100%-4rem)] border border-border"
          : // Above a tile's browser page, which paints at z-30 from the app root.
            "right-0 bottom-0 z-[31]",
        !floating && wide && motion.active && "workspace-tools-slide",
        !floating &&
          (wide ? "top-0 wco:top-(--workspace-topbar-height)" : "top-(--workspace-topbar-height)"),
        wide && !maximized && "popover-elevation",
        !floating && besideStrip && "right-[var(--side-area-strip-width)]",
        // The tiles under the panel take a view dragged from its grip.
        viewDragging && "pointer-events-none opacity-30",
      )}
      {...appearance.scope}
      style={{
        ...appearance.scope.style,
        width: maximized ? maximizedWidth : width,
        ...(floating
          ? {
              ...floatingStyle,
              maxHeight: "var(--floating-composer-height)",
              transform: "translateY(var(--floating-composer-shift, 0px))",
            }
          : {}),
      }}
    >
      {!maximized && !floating && wide ? (
        <button
          type="button"
          aria-label="Resize side panel"
          className="absolute inset-y-0 -left-1 z-20 w-2 cursor-col-resize touch-none outline-none"
          {...resizeHandlers}
          onKeyDown={(event) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            const next = width + (event.key === "ArrowLeft" ? 20 : -20);
            dispatch({ type: "resize", width: resolveSideAreaWidth(next, fullWidth) });
          }}
          onDoubleClick={() => dispatch({ type: "resize", width: 300 })}
        >
          <ResizeEdge orientation="vertical" />
        </button>
      ) : null}
      {floating ? (
        <FloatingWindowResizeHandles label={definition.title} resizeHandle={resizeHandle} />
      ) : null}
      <header
        ref={headerRef}
        className={cn(
          "flex shrink-0 items-center gap-1",
          wide && !floating
            ? "workspace-tools-titlebar h-[var(--workspace-topbar-height)]"
            : "h-10 pe-2 ps-1.5",
          wide && maximized && isElectron && "drag-region wco:[-webkit-app-region:no-drag]",
        )}
      >
        {wide ? (
          <h2
            ref={heading}
            tabIndex={-1}
            data-side-area-picker
            className="min-w-0 truncate rounded-sm px-1 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            {definition.title}
          </h2>
        ) : (
          <ViewPicker definition={definition} />
        )}
        {floating && (
          <button
            type="button"
            aria-label={`Move ${definition.title} window`}
            className="flex h-full min-w-6 flex-1 cursor-grab touch-none items-center justify-center text-muted-foreground active:cursor-grabbing"
            {...moveHandle}
          >
            <GripHorizontalIcon className="size-4" />
          </button>
        )}
        <div ref={setActions} className="ms-auto flex min-w-0 items-center" />
        <div
          role="group"
          aria-label="Side panel controls"
          className="flex shrink-0 items-center [-webkit-app-region:no-drag]"
        >
          {!besideStrip && view !== "tool-settings" && (
            <ToolSettingsButton target={target} tileOwner={tileOwner} />
          )}
          <HeaderToggle
            label={pinned ? "Unpin side panel" : "Pin side panel"}
            hint={
              pinned
                ? "Pinned: stays open when you switch threads or click elsewhere"
                : "Pin: keep open when you switch threads or click elsewhere"
            }
            pressed={pinned}
            onClick={() => dispatch({ type: "pin" })}
          >
            <PinIcon />
          </HeaderToggle>
          {followsThread ? (
            <HeaderToggle
              label={locked ? "Unlock from thread" : "Lock to thread"}
              hint={
                locked
                  ? "Locked: follow the selected thread again"
                  : "Lock to thread: keep showing this thread when you select another"
              }
              pressed={locked !== null}
              disabled={!locked && !threadRef}
              onClick={() => dispatch({ type: "lock", thread: locked ? null : threadRef })}
            >
              {locked ? <LockIcon /> : <LockOpenIcon />}
            </HeaderToggle>
          ) : null}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Open as tile"
                  disabled={!canPromote}
                  onClick={() => {
                    if (tileOwner)
                      promoteViewToTile(
                        tileOwner,
                        view,
                        viewThread,
                        tileTabOf(view, workTab),
                        motion.active && panel
                          ? { from: panel.getBoundingClientRect(), duration: motion.durationMs }
                          : undefined,
                      );
                  }}
                />
              }
            >
              <SquarePlus />
            </TooltipTrigger>
            <TooltipPopup>Open as tile</TooltipPopup>
          </Tooltip>
          {wide && !floating && !maximized ? (
            <HeaderToggle
              label={takesRoom ? "Overlay panel" : "Dock panel"}
              hint={takesRoom ? "Overlay panel" : "Dock panel"}
              onClick={() => dispatch({ type: "takeRoom" })}
            >
              {takesRoom ? <SquareStackIcon /> : <SquareSplitHorizontalIcon />}
            </HeaderToggle>
          ) : null}
          {wide && (
            <HeaderToggle
              label={floating ? "Return tool to side panel" : "Float tool"}
              hint={floating ? "Return tool to side panel" : "Float tool"}
              pressed={floating}
              onClick={() => dispatch({ type: "float" })}
            >
              <PanelsTopLeftIcon />
            </HeaderToggle>
          )}
          {wide && !floating ? (
            <HeaderToggle
              label={maximized ? "Restore side panel size" : "Maximize side panel"}
              hint={maximized ? "Restore side panel size" : "Maximize side panel"}
              pressed={maximized}
              onClick={() => dispatch({ type: "maximize" })}
            >
              {maximized ? <Minimize2 /> : <Maximize2 />}
            </HeaderToggle>
          ) : null}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Close side panel"
                  onClick={() => dispatch({ type: "close" })}
                />
              }
            >
              <X />
            </TooltipTrigger>
            <TooltipPopup>Close side panel</TooltipPopup>
          </Tooltip>
        </div>
      </header>
      {lockedState && followsThread ? (
        <LockedThreadBar
          state={lockedState}
          onUnlock={unlock}
          {...(lockedTab ? { subject: lockSubject } : {})}
        />
      ) : null}
      {lockedState?.kind === "deleted" && followsThread && !lockedTab ? (
        <Empty size="compact">
          <EmptyDescription>This thread was deleted.</EmptyDescription>
          <Button size="sm" variant="outline" onClick={unlock}>
            Unlock and follow the selected thread
          </Button>
        </Empty>
      ) : (
        <SideAreaBody
          definition={definition}
          followsThread={followsThread}
          target={target}
          workTab={workTab}
          layout={layout}
          width={maximized ? maximizedWidth : width}
          slots={{ actions }}
        />
      )}
      {!wide && (
        <div className="flex shrink-0 justify-end gap-1 border-t px-2 py-1">
          <ShortcutReferenceAction active={definition.id === "shortcut-reference"} />
        </div>
      )}
    </aside>
  );
}

export function useLockedThreadState(threadRef: ScopedThreadRef | null): LockedThreadState | null {
  const shell = useThreadShell(threadRef);
  // Archived and deleted threads leave the shell list, so only then read the thread itself.
  const readDetail = threadRef !== null && shell === null;
  const detail = useEnvironmentThread(
    readDetail ? threadRef.environmentId : null,
    readDetail ? threadRef.threadId : null,
  );
  if (threadRef === null) return null;
  const thread = Option.getOrNull(detail.data)?.thread ?? null;
  return describeLockedThread({
    shellTitle: shell?.title ?? null,
    detail: readDetail
      ? {
          status: detail.status,
          title: thread?.title ?? null,
          archived: thread?.archivedAt != null,
        }
      : null,
  });
}

export function LockedThreadBar({
  state,
  onUnlock,
  subject,
}: {
  state: LockedThreadState;
  onUnlock: () => void;
  /** The tabs of the shown view the lock applies to, when it is not the whole view. */
  subject?: string;
}) {
  const locked = subject ? `${subject} are locked to` : "Locked to";
  const label =
    state.kind === "deleted"
      ? "The locked thread was deleted"
      : state.kind === "loading"
        ? `${locked} a thread that is loading`
        : `${locked} ${state.title}${state.archived ? " (archived)" : ""}`;
  return (
    <div className="flex h-8 shrink-0 items-center gap-1.5 border-b bg-muted/40 ps-3 pe-2 text-xs text-muted-foreground">
      <LockIcon aria-hidden className="size-3.5 shrink-0" />
      <Tooltip>
        <TooltipTrigger render={<span className="min-w-0 flex-1 truncate" />}>
          {state.kind === "named" ? (
            <>
              {locked} <span className="text-foreground">{state.title}</span>
              {state.archived ? " (archived)" : null}
            </>
          ) : (
            label
          )}
        </TooltipTrigger>
        <TooltipPopup>{label}</TooltipPopup>
      </Tooltip>
      {state.kind === "deleted" ? (
        <Button size="xs" variant="ghost" onClick={onUnlock}>
          Unlock
        </Button>
      ) : null}
    </div>
  );
}

/**
 * The view for its target. A thread switch unmounts the old thread's view, cancelling its
 * requests, and mounts the new one at once from what the client already holds; its own requests
 * wait until the selection rests, so walking down the thread list starts one load.
 */
function SideAreaBody({
  definition,
  followsThread,
  target,
  workTab,
  layout,
  width,
  slots,
}: {
  definition: ViewDefinition;
  followsThread: boolean;
  target: ViewTarget;
  workTab: WorkTab;
  layout: "compact" | "full";
  width: number;
  slots: ViewSlots;
}) {
  const key = threadKey(target.threadRef);
  const [settledKey, setSettledKey] = useState(key);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- A timer decides when a run of thread switches has stopped.
  useEffect(() => {
    if (settledKey === key) return;
    // Rendered synchronously so the view's queries subscribe in this task; a deferred render
    // leaves their fresh nodes unsubscribed long enough for the registry to collect them, which
    // interrupts the requests they just started and sends them again.
    const timer = window.setTimeout(() => flushSync(() => setSettledKey(key)), SIDE_AREA_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [key, settledKey]);
  // A view that spans threads keeps its content and requests when the thread changes; only one
  // that shows the thread waits for the selection to settle.
  return (
    <DeferEnvironmentQueries value={followsThread && settledKey !== key}>
      <Fragment key={definition.scope === "thread" ? `${key}:${definition.id}` : definition.id}>
        {definition.render({
          target,
          layout: resolveHostedViewLayout(definition, { layout, width }),
          host: "panel",
          workTab,
          width,
          slots,
        })}
      </Fragment>
    </DeferEnvironmentQueries>
  );
}

/** Which tile the side panel's view opens as, for the views that have several. */
const tileTabOf = (view: ViewId, workTab: WorkTab): ViewTab | undefined =>
  view === "work-map" ? workTab : view === "links" ? libraryTileOfPanel() : undefined;

/** `workTab` is the Work tab the side panel shows for `thread`, which a Work tile opens on. */
function toolTileDragProps(
  entry: ViewDefinition,
  owner: ScopedThreadRef | null,
  thread: ScopedThreadRef | null,
  workTab?: WorkTab,
) {
  if (!owner || !canPromoteToTile(entry) || (entry.scope === "thread" && !thread)) return {};
  return {
    draggable: true,
    onDragStart: (event: DragEvent<HTMLElement>) => {
      event.dataTransfer.setData(VIEW_DRAG_TYPE, entry.id);
      event.dataTransfer.effectAllowed = "move";
      const state = { ...useToolSidebarStore.getState(), ...(workTab ? { workTab } : {}) };
      const target = viewFollowsThread(entry.id, state.workTab, state.locked) ? thread : null;
      const tab = tileTabOf(entry.id, state.workTab);
      useViewDragStore.setState({
        drag: { viewId: entry.id, thread: target, ...(tab ? { tab } : {}) },
      });
    },
    onDragEnd: () => useViewDragStore.setState({ drag: null }),
  };
}

function SideAreaStrip({ appearance }: { appearance: ToolAppearance | null }) {
  const expanded = useToolSidebarStore((state) => state.stripExpanded);
  const hidden = useToolSidebarStore((state) => state.hidden);
  const active = useToolSidebarStore((state) => (state.open ? state.view : null));
  const dispatch = useToolSidebarStore((state) => state.dispatch);
  const thread = useSideAreaThreadRef();
  const workTab = usePanelWorkTab(thread);
  const tileOwner = useRouterState({
    select: (state) => resolveThreadRouteRef(state.matches.at(-1)?.params ?? {}),
  });
  const unavailable = useUnavailableViews(useSelectedThreadRef());
  const groups = useToolSidebarStore((state) => state.toolGroups);
  const items = railItems(
    groups,
    (id) => !hidden.includes(id) && !unavailable.includes(id),
    expanded,
  );
  const available = useRef<HTMLDivElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  // The Feed's channel entries are only drawn while Feed is, so a hidden Feed keeps its last height.
  const breakoutHeight = useRef(0);
  const [fit, setFit] = useState<number | null>(null);
  const displayed = items.slice(0, fit ?? items.length);
  const overflow = overflowSections(
    groups,
    items.slice(displayed.length).flatMap((item) => (item.kind === "tool" ? [item.id] : [])),
  );
  const hasBreakout = displayed.some((item) => item.kind === "tool" && item.id === "inbox");
  const rowShape = items
    .map((item) =>
      item.kind === "break" ? railBreakHeight(item, expanded) : item.id === "inbox" ? "feed" : "",
    )
    .join(",");
  const pressTool = (view: ViewId) => dispatch({ type: "pressStripView", view });

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- The OS controls the available rail height.
  useLayoutEffect(() => {
    const list = available.current;
    const button = controls.current?.querySelector("button");
    if (!list || !button) return;
    const breakout = hasBreakout
      ? list.querySelector<HTMLElement>("[data-channel-breakout]")
      : null;
    const measure = () => {
      const gap = Number.parseFloat(getComputedStyle(list).rowGap) || 0;
      if (breakout) breakoutHeight.current = breakout.offsetHeight;
      const feedExtra = breakoutHeight.current > 0 ? breakoutHeight.current + gap : 0;
      const rows = rowShape
        .split(",")
        .map((shape) =>
          shape === "" || shape === "feed"
            ? { height: button.offsetHeight + (shape === "feed" ? feedExtra : 0), isBreak: false }
            : { height: Number(shape), isBreak: true },
        );
      setFit(fitToolRail(rows, list.clientHeight, gap, button.offsetHeight));
    };
    measure();
    return observeResize(breakout ? [list, button, breakout] : [list, button], measure);
  }, [available, breakoutHeight, controls, hasBreakout, rowShape]);
  return (
    <div
      {...appearance?.scope}
      id="side-area-strip"
      data-side-area-strip
      role="toolbar"
      aria-label="Side panel views"
      aria-orientation="vertical"
      data-strip-expanded={expanded || undefined}
      className="workspace-tools-rail absolute inset-y-0 right-0 z-[31] flex w-[var(--side-area-strip-width)] flex-col pb-1 [-webkit-app-region:no-drag]"
    >
      <div
        ref={available}
        className={cn(
          "flex min-h-0 w-full flex-1 flex-col gap-1 bg-inherit",
          expanded ? "items-stretch px-1.5" : "items-center",
        )}
      >
        {displayed.map((item) => {
          if (item.kind === "break") {
            return <RailBreak key={`break:${item.group.id}`} item={item} expanded={expanded} />;
          }
          const entry = viewDefinition(item.id);
          const hint = entry.CountHint ? (
            <ToolCounts threadRef={thread}>
              <entry.CountHint />
            </ToolCounts>
          ) : null;
          const hintId = hint ? `side-area-strip-hint-${entry.id}` : undefined;
          return (
            <div key={entry.id} className="contents">
              <div
                className={
                  entry.id === "inbox" && expanded
                    ? "grid shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center"
                    : "contents"
                }
              >
                {/* An expanded rail shows names, but a count's breakdown still needs a hover. */}
                <Tooltip disabled={expanded && !entry.CountHint}>
                  <TooltipTrigger
                    render={
                      <Button
                        data-strip-view={entry.id}
                        aria-label={entry.title}
                        aria-describedby={hintId}
                        aria-pressed={active === entry.id}
                        size={expanded ? "sm" : "icon-sm"}
                        variant="ghost-toggle"
                        {...toolTileDragProps(entry, tileOwner, thread, workTab)}
                        onClick={() => pressTool(entry.id)}
                      />
                    }
                  >
                    <span className="relative flex">
                      <entry.icon />
                      <StripViewMark entry={entry} target={{ threadRef: thread, draft: null }} />
                    </span>
                    {expanded ? (
                      <span className="min-w-0 flex-1 truncate text-left">{entry.title}</span>
                    ) : null}
                  </TooltipTrigger>
                  <TooltipPopup side="left">
                    {entry.title}
                    {hint}
                  </TooltipPopup>
                </Tooltip>
                {hint ? (
                  <span id={hintId} className="sr-only">
                    {hint}
                  </span>
                ) : null}
                {entry.id === "inbox" && expanded ? <ChannelRailToggle /> : null}
              </div>
              {entry.id === "inbox" ? (
                <div
                  data-channel-breakout
                  className="flex max-h-[min(30vh,12rem)] min-h-0 shrink-0 flex-col gap-1 overflow-auto [&:empty]:hidden"
                >
                  {expanded ? <ChannelRailEntries /> : null}
                </div>
              ) : null}
            </div>
          );
        })}
        {overflow.length > 0 ? (
          <Menu>
            <MenuTrigger
              render={
                <Button
                  size={expanded ? "sm" : "icon-sm"}
                  variant="ghost-toggle"
                  aria-label="More tools"
                  aria-pressed={overflow.some((section) =>
                    section.tools.some((id) => id === active),
                  )}
                />
              }
            >
              <EllipsisIcon />
              {expanded ? <span className="min-w-0 flex-1 text-left">More</span> : null}
            </MenuTrigger>
            <MenuPopup side="left" align="end">
              {overflow.map((section, index) => (
                <Fragment key={section.group.id}>
                  {index > 0 ? <MenuSeparator /> : null}
                  <MenuGroup>
                    {section.group.label ? (
                      <MenuGroupLabel>{section.group.label}</MenuGroupLabel>
                    ) : null}
                    {section.tools.map(viewDefinition).map((entry) => (
                      <MenuItem
                        key={entry.id}
                        {...toolTileDragProps(entry, tileOwner, thread, workTab)}
                        onClick={() => pressTool(entry.id)}
                      >
                        <entry.icon />
                        {entry.title}
                        {entry.PickerCount ? (
                          <ToolCounts threadRef={thread}>
                            <entry.PickerCount target={{ threadRef: thread, draft: null }} />
                          </ToolCounts>
                        ) : null}
                      </MenuItem>
                    ))}
                  </MenuGroup>
                </Fragment>
              ))}
            </MenuPopup>
          </Menu>
        ) : null}
      </div>
      <div
        ref={controls}
        className="flex shrink-0 flex-col items-center gap-1 self-end pt-1"
        style={{ width: STRIP_WIDTH_PX }}
      >
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={expanded ? "Hide view names" : "Show view names"}
                aria-pressed={expanded}
                aria-controls="side-area-strip"
                onClick={() => dispatch({ type: "toggleStripLabels" })}
              />
            }
          >
            {expanded ? <PanelRightCloseIcon /> : <PanelRightOpenIcon />}
          </TooltipTrigger>
          <TooltipPopup side="left">
            {expanded ? "Hide view names" : "Show view names"}
          </TooltipPopup>
        </Tooltip>
        <ToolSettingsButton target={{ threadRef: thread, draft: null }} tileOwner={tileOwner} />
      </div>
    </div>
  );
}

/**
 * A group's break in the rail: its label as a heading with names shown; otherwise a divider line,
 * with the group's mark drawn over the line on the rail's own background.
 */
function RailBreak({
  item,
  expanded,
}: {
  item: Extract<RailItem, { kind: "break" }>;
  expanded: boolean;
}) {
  const { label } = item.group;
  const heading = expanded && item.text !== null;
  return (
    <Tooltip disabled={!label}>
      <TooltipTrigger
        render={
          <div
            role="separator"
            aria-label={label || undefined}
            data-rail-break={heading ? undefined : item.text === null ? "line" : "mark"}
            className={cn(
              "relative flex w-full shrink-0 bg-inherit",
              heading
                ? "h-5 items-end truncate px-1.5 pb-0.5 text-3xs leading-none font-semibold tracking-wider text-muted-foreground uppercase"
                : item.text === null
                  ? "h-[9px] items-center justify-center"
                  : "h-[13px] items-center justify-center",
            )}
          />
        }
      >
        {heading ? label : null}
        {item.line ? (
          <span aria-hidden className="absolute inset-x-0.5 top-1/2 h-px bg-border" />
        ) : null}
        {!heading && item.text !== null ? (
          <span
            aria-hidden
            className="relative bg-inherit px-px text-4xs leading-none font-bold text-muted-foreground"
          >
            {item.text}
          </span>
        ) : null}
      </TooltipTrigger>
      <TooltipPopup side="left">{label}</TooltipPopup>
    </Tooltip>
  );
}

function ToolSettingsButton({
  target,
  tileOwner,
}: {
  target: ViewTarget;
  tileOwner: ScopedThreadRef | null;
}) {
  const hidden = useToolSidebarStore((state) => state.hidden);
  const active = useToolSidebarStore((state) => state.open && state.view === "tool-settings");
  const dispatch = useToolSidebarStore((state) => state.dispatch);
  const countTarget: ViewTarget = { threadRef: useSideAreaThreadRef(), draft: null };
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            data-strip-settings
            variant="ghost-toggle"
            size="icon-sm"
            aria-label="Side panel settings"
            aria-pressed={active}
            onClick={() => dispatch({ type: "pressStripView", view: "tool-settings" })}
            {...toolTileDragProps(viewDefinition("tool-settings"), tileOwner, target.threadRef)}
          />
        }
      >
        <span className="relative flex">
          <EyeIcon />
          {hidden.map((id) => (
            <StripViewMark key={id} entry={viewDefinition(id)} target={countTarget} dot />
          ))}
        </span>
      </TooltipTrigger>
      <TooltipPopup side="left">Tool settings</TooltipPopup>
    </Tooltip>
  );
}

export function ToolSettingsView() {
  const appearance = useToolAppearance();
  const hidden = useToolSidebarStore((state) => state.hidden);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  return (
    <div aria-label="Side panel tools" className="min-h-0 flex-1 overflow-y-auto p-2">
      <div className="space-y-2 border-b border-border px-2 pb-2">
        <div className="flex items-center justify-between gap-2">
          <span className="shrink-0 text-sm">Tools theme</span>
          <Select
            value={appearance.selectedId}
            onValueChange={(id) => {
              if (id !== null) appearance.setPreference({ ...appearance.preference, id });
            }}
            items={[
              { value: "", label: "App theme" },
              ...appearance.themes.map(({ id, label }) => ({ value: id, label })),
            ]}
          >
            <SelectTrigger aria-label="Tools theme" size="xs">
              <SelectValue />
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="">App theme</SelectItem>
              {appearance.themes.map(({ id, label }) => (
                <SelectItem value={id} key={id}>
                  {label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="tools-accent-color" className="text-sm">
            Tools accent
          </label>
          <div className="flex items-center gap-1">
            {appearance.preference.accent && (
              <Button
                size="xs"
                variant="ghost"
                onClick={() => appearance.setPreference({ ...appearance.preference, accent: "" })}
              >
                Reset accent
              </Button>
            )}
            <div className="w-10">
              <Input
                id="tools-accent-color"
                nativeInput
                type="color"
                size="compact"
                value={appearance.accent}
                onChange={(event) =>
                  appearance.setPreference({
                    ...appearance.preference,
                    accent: event.currentTarget.value,
                  })
                }
              />
            </div>
          </div>
        </div>
      </div>
      <ToolArrangement sensors={sensors} hidden={hidden} />
    </div>
  );
}

type GroupField = "label" | "mark";

/** How menus and screen readers name a group: its label, else where its divider sits. */
function toolGroupName(groups: ReadonlyArray<ToolGroup>, index: number): string {
  const group = groups[index];
  if (group?.label) return group.label;
  if (index === 0) return "Top, no label";
  const above = groups
    .slice(0, index)
    .flatMap((entry) => entry.tools)
    .at(-1);
  return above ? `Divider after ${viewDefinition(above).title}` : `Group ${index + 1}`;
}

function offerUndo(title: string, description: string, before: ReadonlyArray<ToolGroup>) {
  const { dispatch } = useToolSidebarStore.getState();
  toastManager.add(
    stackedThreadToast({
      type: "info",
      title,
      description,
      actionProps: {
        children: "Undo",
        onClick: () => dispatch({ type: "arrangeTools", groups: before }),
      },
    }),
  );
}

function ToolArrangement({
  sensors,
  hidden,
}: {
  sensors: ReturnType<typeof useSensors>;
  hidden: ReadonlyArray<ViewId>;
}) {
  const dispatch = useToolSidebarStore((state) => state.dispatch);
  const groups = useToolSidebarStore((state) => state.toolGroups);
  const [editing, setEditing] = useState<{ group: string; field: GroupField } | null>(null);
  const arrange = (next: ReadonlyArray<ToolGroup>) =>
    dispatch({ type: "arrangeTools", groups: next });
  const entries = toolArrangement(groups);
  // One unlabelled group has nothing to arrange, so the list reads as plain tools.
  const grouped = groups.length > 1 || groups.some((group) => group.label || group.mark);
  const addGroup = (view?: ViewId) => {
    const added = addToolGroup(groups, view);
    arrange(added.groups);
    setEditing({ group: added.id, field: "label" });
  };

  return (
    <div className="pt-2">
      <div className="flex items-center justify-between gap-2 px-1 pb-2">
        <Button size="xs" variant="outline" onClick={() => addGroup()}>
          <PlusIcon />
          Add group
        </Button>
        <Button
          size="xs"
          variant="ghost-muted"
          onClick={() => {
            arrange(defaultToolGroups());
            offerUndo("Reset tool order", "Tools are back in their original groups.", groups);
          }}
        >
          Reset
        </Button>
      </div>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        modifiers={[restrictToVerticalAxis]}
        onDragEnd={({ active, over }) => {
          if (over) arrange(moveToolEntry(groups, String(active.id), String(over.id)));
        }}
      >
        <SortableContext
          items={entries.map((entry) => entry.id)}
          strategy={verticalListSortingStrategy}
        >
          <ul aria-label="Tool order">
            {entries.map((entry) => {
              const index = groups.indexOf(entry.group);
              if (entry.kind === "group") {
                return (
                  <Fragment key={entry.id}>
                    {grouped ? (
                      <SortableGroupHeading
                        id={entry.id}
                        group={entry.group}
                        name={toolGroupName(groups, index)}
                        first={index === 0}
                        last={index === groups.length - 1}
                        canDelete={groups.length > 1}
                        editing={editing?.group === entry.group.id ? editing.field : null}
                        onEdit={(field) =>
                          setEditing(field ? { group: entry.group.id, field } : null)
                        }
                        onChange={(patch) =>
                          arrange(updateToolGroup(groups, entry.group.id, patch))
                        }
                        onStep={(step) => arrange(stepToolGroup(groups, entry.group.id, step))}
                        onDelete={() => {
                          const result = deleteToolGroup(groups, entry.group.id);
                          if (!result) return;
                          arrange(result.groups);
                          const into = toolGroupName(
                            result.groups,
                            result.groups.indexOf(result.into),
                          );
                          const moved = entry.group.tools.map((id) => viewDefinition(id).title);
                          offerUndo(
                            `Deleted group ${toolGroupName(groups, index)}`,
                            moved.length > 0
                              ? `${moved.join(", ")} moved to ${into}.`
                              : "It had no tools.",
                            groups,
                          );
                        }}
                      />
                    ) : null}
                    {entry.group.tools.length === 0 ? (
                      <li className="ms-7 mb-1 flex h-8 items-center rounded-md border border-dashed border-border px-2 text-xs text-muted-foreground">
                        Drag tools here
                      </li>
                    ) : null}
                  </Fragment>
                );
              }
              const position = entry.group.tools.indexOf(entry.id);
              const visible = !hidden.includes(entry.id);
              return (
                <SortableToolVisibility
                  key={entry.id}
                  entry={viewDefinition(entry.id)}
                  visible={visible}
                  locked={visible && !canHideView(entry.id, hidden)}
                  onVisibleChange={(visible) =>
                    dispatch({ type: "setHidden", view: entry.id, hidden: !visible, strip: true })
                  }
                  canStepUp={index > 0 || position > 0}
                  canStepDown={index < groups.length - 1 || position < entry.group.tools.length - 1}
                  onStep={(step) => arrange(stepTool(groups, entry.id, step))}
                  groups={groups.map((group, at) => ({
                    id: group.id,
                    name: toolGroupName(groups, at),
                    current: group === entry.group,
                  }))}
                  onMoveToGroup={(id) => arrange(moveToolToGroup(groups, entry.id, id))}
                  onNewGroup={() => addGroup(entry.id)}
                />
              );
            })}
          </ul>
        </SortableContext>
      </DndContext>
      {grouped ? null : (
        <p className="px-2 pt-2 text-xs text-muted-foreground">
          Add group draws a divider after the last tool. Drag tools below it, or use a tool’s menu
          to move it.
        </p>
      )}
    </div>
  );
}

function SortableGroupHeading({
  id,
  group,
  name,
  first,
  last,
  canDelete,
  editing,
  onEdit,
  onChange,
  onStep,
  onDelete,
}: {
  id: string;
  group: ToolGroup;
  name: string;
  first: boolean;
  last: boolean;
  canDelete: boolean;
  editing: GroupField | null;
  onEdit: (field: GroupField | null) => void;
  onChange: (patch: { label?: string; mark?: string }) => void;
  onStep: (step: -1 | 1) => void;
  onDelete: () => void;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      data-tool-group={group.id}
      className={cn(
        "flex min-h-8 items-center gap-1.5 rounded-md pe-1",
        !first && "mt-2 border-t border-border pt-1.5",
        isDragging && "relative z-10 bg-popover shadow-md",
      )}
    >
      <Button
        ref={setActivatorNodeRef}
        size="icon-xs"
        variant="ghost-muted"
        {...attributes}
        {...listeners}
        aria-label={`Move group ${name}`}
        className="shrink-0 cursor-grab touch-none active:cursor-grabbing"
      >
        <GripVerticalIcon />
      </Button>
      {editing === "label" ? (
        <GroupFieldInput
          label={`Label for ${name}`}
          initial={group.label}
          placeholder={first ? "No label" : "Divider, no label"}
          onCommit={(label) => onChange({ label: label.trim() })}
          onClose={() => onEdit(null)}
          className="min-w-0 flex-1"
        />
      ) : (
        <Button
          size="xs"
          variant="ghost"
          aria-label={`Rename ${name}`}
          onClick={() => onEdit("label")}
          className="min-w-0 flex-1 justify-start"
        >
          {group.label ? (
            <span className="truncate text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
              {group.label}
            </span>
          ) : (
            <span className="truncate font-normal text-muted-foreground">
              {first ? "No label" : "Divider, no label"}
            </span>
          )}
        </Button>
      )}
      {editing === "mark" ? (
        <GroupFieldInput
          label={`Mark for ${name}`}
          initial={group.mark}
          placeholder="Mark"
          maxLength={TOOL_GROUP_MARK_LENGTH}
          onCommit={(mark) => onChange({ mark })}
          onClose={() => onEdit(null)}
          className="w-14 shrink-0"
        />
      ) : (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="xs"
                variant="outline"
                aria-label={group.mark ? `Mark ${group.mark}, edit` : `Add a mark for ${name}`}
                onClick={() => onEdit("mark")}
              />
            }
          >
            {group.mark ? (
              <span className="font-mono">{group.mark}</span>
            ) : (
              <span className="font-normal text-muted-foreground">Mark</span>
            )}
          </TooltipTrigger>
          <TooltipPopup side="bottom">
            Up to {TOOL_GROUP_MARK_LENGTH} characters shown on the divider in the icons-only rail
          </TooltipPopup>
        </Tooltip>
      )}
      <Menu>
        <MenuTrigger
          render={
            <Button size="icon-xs" variant="ghost-muted" aria-label={`Actions for ${name}`} />
          }
        >
          <EllipsisIcon />
        </MenuTrigger>
        <MenuPopup side="bottom" align="end">
          <MenuItem onClick={() => onEdit("label")}>
            <PencilIcon />
            Rename
          </MenuItem>
          <MenuItem onClick={() => onEdit("mark")}>
            <TagIcon />
            Edit mark
          </MenuItem>
          {group.label ? (
            <MenuItem onClick={() => onChange({ label: "" })}>
              <X />
              Remove label
            </MenuItem>
          ) : null}
          <MenuSeparator />
          <MenuItem disabled={first} onClick={() => onStep(-1)}>
            <ArrowUpIcon />
            Move group up
          </MenuItem>
          <MenuItem disabled={last} onClick={() => onStep(1)}>
            <ArrowDownIcon />
            Move group down
          </MenuItem>
          <MenuSeparator />
          <MenuItem variant="destructive" disabled={!canDelete} onClick={onDelete}>
            <Trash2Icon />
            Delete group
          </MenuItem>
        </MenuPopup>
      </Menu>
    </li>
  );
}

function GroupFieldInput({
  label,
  initial,
  placeholder,
  maxLength,
  onCommit,
  onClose,
  className,
}: {
  label: string;
  initial: string;
  placeholder: string;
  maxLength?: number;
  onCommit: (value: string) => void;
  onClose: () => void;
  className: string;
}) {
  const [value, setValue] = useState(initial);
  const cancelled = useRef(false);
  return (
    <div className={className}>
      <Input
        size="compact"
        aria-label={label}
        placeholder={placeholder}
        autoFocus
        value={value}
        maxLength={maxLength}
        onChange={(event) => setValue(event.currentTarget.value)}
        onKeyDown={(event) => {
          // Keys typed here belong to the field, not the sortable list around it.
          event.stopPropagation();
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape") {
            cancelled.current = true;
            event.currentTarget.blur();
          }
        }}
        onBlur={() => {
          if (!cancelled.current) onCommit(value);
          onClose();
        }}
      />
    </div>
  );
}

function SortableToolVisibility({
  entry,
  visible,
  locked,
  onVisibleChange,
  canStepUp,
  canStepDown,
  onStep,
  groups,
  onMoveToGroup,
  onNewGroup,
}: {
  entry: ViewDefinition;
  visible: boolean;
  locked: boolean;
  onVisibleChange: (visible: boolean) => void;
  canStepUp: boolean;
  canStepDown: boolean;
  onStep: (step: -1 | 1) => void;
  groups: ReadonlyArray<{ id: string; name: string; current: boolean }>;
  onMoveToGroup: (id: string) => void;
  onNewGroup: () => void;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: entry.id });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        "flex min-h-8 items-center gap-2 rounded-md pe-1 text-sm",
        isDragging && "relative z-10 bg-popover shadow-md",
      )}
    >
      <Button
        ref={setActivatorNodeRef}
        size="icon-xs"
        variant="ghost-muted"
        {...attributes}
        {...listeners}
        aria-label={`Reorder ${entry.title}`}
        className="shrink-0 cursor-grab touch-none active:cursor-grabbing"
      >
        <GripVerticalIcon />
      </Button>
      <entry.icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className={cn("min-w-0 flex-1 truncate", !visible && "text-muted-foreground")}>
        {entry.title}
      </span>
      <Menu>
        <MenuTrigger
          render={
            <Button size="icon-xs" variant="ghost-muted" aria-label={`More for ${entry.title}`} />
          }
        >
          <EllipsisIcon />
        </MenuTrigger>
        <MenuPopup side="bottom" align="end">
          <MenuItem disabled={!canStepUp} onClick={() => onStep(-1)}>
            <ArrowUpIcon />
            Move up
          </MenuItem>
          <MenuItem disabled={!canStepDown} onClick={() => onStep(1)}>
            <ArrowDownIcon />
            Move down
          </MenuItem>
          <MenuSeparator />
          <MenuGroup>
            <MenuGroupLabel>Move to group</MenuGroupLabel>
            {groups.map((group) => (
              <MenuItem
                key={group.id}
                disabled={group.current}
                onClick={() => onMoveToGroup(group.id)}
              >
                <span className="truncate">{group.name}</span>
              </MenuItem>
            ))}
          </MenuGroup>
          <MenuSeparator />
          <MenuItem onClick={onNewGroup}>
            <PlusIcon />
            New group with this tool
          </MenuItem>
        </MenuPopup>
      </Menu>
      <Switch
        aria-label={entry.title}
        aria-description={locked ? "Keep at least one thread view in the strip." : undefined}
        checked={visible}
        disabled={locked}
        onCheckedChange={onVisibleChange}
      />
    </li>
  );
}

const shortcutReference = viewDefinition("shortcut-reference");

function ShortcutReferenceAction({ active }: { active: boolean }) {
  const dispatch = useToolSidebarStore((state) => state.dispatch);
  const tileOwner = useRouterState({
    select: (state) => resolveThreadRouteRef(state.matches.at(-1)?.params ?? {}),
  });
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            data-strip-view={shortcutReference.id}
            aria-label={shortcutReference.title}
            aria-pressed={active}
            size="icon-sm"
            variant="ghost-toggle"
            {...toolTileDragProps(shortcutReference, tileOwner, null)}
            onClick={() => dispatch({ type: "pressStripView", view: shortcutReference.id })}
          />
        }
      >
        <shortcutReference.icon />
      </TooltipTrigger>
      <TooltipPopup side="left">{shortcutReference.title}</TooltipPopup>
    </Tooltip>
  );
}

function StripViewMark({
  entry,
  target,
  dot,
}: {
  entry: ViewDefinition;
  target: ViewTarget;
  dot?: true;
}) {
  return entry.PickerCount ? (
    <ToolCounts threadRef={target.threadRef}>
      <entry.PickerCount target={target} mark={dot ? "dot" : "badge"} />
    </ToolCounts>
  ) : null;
}

function useSideAreaOpenFocus<Element extends HTMLElement>() {
  const drawerMounted = useMobileSidebarSheetMounted();
  const requests = useToolSidebarStore(sideAreaOpenRequests);
  const trigger = useRef<Element>(null);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- The drawer releases modal focus before the panel takes it.
  useLayoutEffect(() => {
    if (trigger.current && !drawerMounted && takeSideAreaFocusRequest(requests))
      trigger.current.focus({ preventScroll: true });
  }, [drawerMounted, requests]);
  return trigger;
}

function ViewPicker({ definition }: { definition: (typeof PANEL_VIEW_DEFINITIONS)[number] }) {
  const [open, setOpen] = useState(false);
  const trigger = useSideAreaOpenFocus<HTMLButtonElement>();
  const hidden = useToolSidebarStore((state) => state.hidden);
  const dispatch = useToolSidebarStore((state) => state.dispatch);
  const unavailable = useUnavailableViews(useSelectedThreadRef());
  // Counts are for the thread a view would show, as on the rail, which a lock may hold.
  const countTarget: ViewTarget = { threadRef: useSideAreaThreadRef(), draft: null };
  const offered = PANEL_VIEW_DEFINITIONS.filter((entry) => !unavailable.includes(entry.id));
  const visibleViews = offered.filter((entry) => !hidden.includes(entry.id));
  const hiddenViews = offered.filter((entry) => hidden.includes(entry.id));
  const Icon = definition.icon;
  const groups = [
    { label: "This thread", views: visibleViews.filter((entry) => entry.scope === "thread") },
    { label: "Everywhere", views: visibleViews.filter((entry) => entry.scope === "global") },
  ];
  return (
    <Menu open={open} onOpenChange={setOpen}>
      <MenuTrigger
        ref={trigger}
        data-side-area-picker
        render={
          <Button
            variant="ghost"
            size="sm"
            data-view-picker
            aria-label={`View: ${definition.title}. Choose a view`}
          />
        }
      >
        <Icon />
        <span className="min-w-0 truncate">{definition.title}</span>
        <ChevronDownIcon className="opacity-60" />
      </MenuTrigger>
      <MenuPopup side="bottom" align="start" className="w-60">
        <MenuRadioGroup
          value={definition.id}
          onValueChange={(value) => {
            const next = PANEL_VIEW_DEFINITIONS.find((entry) => entry.id === value);
            if (next) dispatch({ type: "show", view: next.id });
          }}
        >
          {groups
            .filter((group) => group.views.length > 0)
            .map((group, index) => (
              <Fragment key={group.label}>
                {index > 0 ? <MenuSeparator /> : null}
                <MenuGroup>
                  <MenuGroupLabel>{group.label}</MenuGroupLabel>
                  {group.views.map((entry) => (
                    <Tooltip key={entry.id}>
                      <TooltipTrigger
                        render={
                          <MenuRadioItem
                            value={entry.id}
                            closeOnClick
                            aria-description={entry.about}
                          />
                        }
                      >
                        <span className="flex items-center gap-2">
                          <entry.icon className="text-muted-foreground" />
                          {entry.title}
                          {open && entry.PickerCount ? (
                            <ToolCounts threadRef={countTarget.threadRef}>
                              <entry.PickerCount target={countTarget} />
                            </ToolCounts>
                          ) : null}
                        </span>
                      </TooltipTrigger>
                      <TooltipPopup side="right">{entry.about}</TooltipPopup>
                    </Tooltip>
                  ))}
                </MenuGroup>
              </Fragment>
            ))}
        </MenuRadioGroup>
        <MenuSeparator />
        <MenuSub>
          <MenuSubTrigger>
            <EyeOffIcon aria-hidden />
            Hide a view
          </MenuSubTrigger>
          <MenuSubPopup>
            {visibleViews
              .filter(({ id }) => id !== "tool-settings")
              .map((entry) => {
                const disabled = !canHideView(entry.id, hidden);
                return (
                  <MenuItem
                    key={entry.id}
                    disabled={disabled}
                    aria-description={
                      disabled ? "Keep at least one thread view in the picker." : undefined
                    }
                    onClick={() =>
                      dispatch({
                        type: "setHidden",
                        view: entry.id,
                        hidden: true,
                      })
                    }
                  >
                    <entry.icon aria-hidden />
                    Hide {entry.title}
                  </MenuItem>
                );
              })}
          </MenuSubPopup>
        </MenuSub>
        {hiddenViews.length > 0 ? (
          <>
            <MenuSeparator />
            <MenuGroup>
              <MenuGroupLabel>Hidden views</MenuGroupLabel>
              {hiddenViews.map((entry) => (
                <MenuItem
                  key={entry.id}
                  onClick={() => dispatch({ type: "setHidden", view: entry.id, hidden: false })}
                >
                  <entry.icon aria-hidden />
                  Show {entry.title}
                </MenuItem>
              ))}
            </MenuGroup>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}
