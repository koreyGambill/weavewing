import { useAtomValue } from "@effect/atom-react";
import { useRouter, useRouterState, type ParsedLocation } from "@tanstack/react-router";
import type { ScopedThreadRef } from "@weave/contracts";
import * as Option from "effect/Option";
import {
  ChevronDownIcon,
  EyeIcon,
  EyeOffIcon,
  EllipsisIcon,
  ArrowUpIcon,
  ArrowDownIcon,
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
  ExternalLink,
  X,
} from "lucide-react";
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { isElectron } from "../env";
import { useFloatingWindow } from "../hooks/useFloatingWindow";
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
import { DeferEnvironmentQueries } from "../state/query";
import { useEnvironmentThread } from "../state/threads";
import { primaryServerKeybindingsAtom } from "../state/server";
import { readSelectedThreadRef } from "../threadContextSidebar";
import { useThreadContextSidebarStore } from "../threadContextSidebarStore";
import { resolveThreadRouteRef } from "../threadRoutes";
import {
  completeSideAreaHandoff,
  isSideAreaHandoffArriving,
  provideSideAreaContext,
  sideAreaOpenRequests,
  takeSideAreaFocusRequest,
  toggleSideArea,
  useToolSidebarStore,
} from "../toolSidebarStore";
import { HostedView, useOpenViewPage } from "../views/ViewPageHost";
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
import { promoteViewToTile } from "./chat/viewTileActions";
import { useRouteDraft, useSideAreaDetailsSetter, useSideAreaThreadRef } from "./threadToolsHost";
import {
  INITIAL_SIDE_AREA,
  SIDE_AREA_WIDE_MEDIA_QUERY,
  canHideView,
  describeLockedThread,
  fitToolRail,
  resolveSideAreaWidth,
  resolveViewLayout,
  type LockedThreadState,
  type ViewId,
  SIDE_AREA_MAX_WIDTH,
  SIDE_AREA_MIN_WIDTH,
} from "./ToolSidebar.logic";
import { Button } from "./ui/button";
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
import { useMobileSidebarSheetMounted, useSidebar } from "./ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";
import {
  WorkspaceContentVisible,
  WorkspaceTitlebarControlsHost,
  WorkspaceTitlebarHost,
} from "./WorkspaceTitlebar";

/** A thread view starts its requests once the selection has rested this long. */
export const SIDE_AREA_SETTLE_MS = 250;
const SIDE_AREA_COVER_VARIABLE = "--side-area-cover-right";
/** The strip's width with icons only, and with each view's name beside its icon. */
const STRIP_WIDTH_PX = 44;
const EXPANDED_STRIP_WIDTH_PX = 176;
// Popups and dialogs portal outside the side area, and the drop-down terminal sits beside it;
// using any of them is not a click outside it.
const LAYER_SELECTOR =
  '[role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"], [data-context-menu], [data-side-area-toggle], [data-side-area-strip], [data-dropdown-terminal], [data-dropdown-terminal-toggle]';

function sideAreaRoute({ pathname, state }: ParsedLocation) {
  return { pathname, key: state.__TSR_key, index: state.__TSR_index };
}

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
export function ToolSidebarLayout({ children }: { children: ReactNode }) {
  const open = useToolSidebarStore((state) => state.open);
  const width = useToolSidebarStore((state) => state.width);
  const maximized = useToolSidebarStore((state) => state.maximized);
  const stripVisible = useToolSidebarStore((state) => state.stripVisible);
  const stripExpanded = useToolSidebarStore((state) => state.stripExpanded);
  const dragging = useViewDragStore((state) => state.drag !== null);
  const pinned = useToolSidebarStore((state) => state.pinned);
  const [availableWidth, setAvailableWidth] = useState(1280);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const mobileSidebarSheetMounted = useMobileSidebarSheetMounted();
  const isWide = useMediaQuery(SIDE_AREA_WIDE_MEDIA_QUERY);
  const [titlebarHost, setTitlebarHost] = useState<HTMLElement | null>(null);
  const [titlebarControlsHost, setTitlebarControlsHost] = useState<HTMLElement | null>(null);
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
  const shownStripWidth = stripExpanded ? EXPANDED_STRIP_WIDTH_PX : STRIP_WIDTH_PX;
  const stripWidth = isWide && stripVisible ? shownStripWidth : 0;
  const panelStripWidth = closing ? (retainedPanel?.besideStrip ? shownStripWidth : 0) : stripWidth;
  const panelWidth = isWide
    ? resolveSideAreaWidth(width, availableWidth - panelStripWidth)
    : availableWidth < 640
      ? availableWidth
      : Math.min(width, availableWidth);
  const routeThreadKey = useRouterState({
    select: (state) => threadKey(resolveThreadRouteRef(state.matches.at(-1)?.params ?? {})),
  });
  const router = useRouter();
  // The resolved location changes once the matches the thread key comes from have rendered.
  const routePathname = useRouterState({ select: (state) => state.resolvedLocation?.pathname });
  const routeIndex = useRouterState({
    select: (state) => state.resolvedLocation?.state.__TSR_index,
  });
  const routeKey = useRouterState({ select: (state) => state.resolvedLocation?.state.__TSR_key });
  const seenThreadKey = useRef(routeThreadKey);
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  // The route's thread, and the thread the side area follows there: a focused side chat's, say.
  const readContext = useStableCallback(() => {
    const route = resolveThreadRouteRef(router.state.matches.at(-1)?.params ?? {});
    return { route, selected: readSelectedThreadRef(route) };
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- Switching threads by route, from a link or a shortcut, closes an unpinned side area unless the view was opened for that arrival.
  useEffect(() => {
    if (seenThreadKey.current === routeThreadKey) return;
    seenThreadKey.current = routeThreadKey;
    if (isSideAreaHandoffArriving(sideAreaRoute(router.state.location))) return;
    useToolSidebarStore.getState().dispatch({ type: "routeChanged", context: readContext() });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Only a thread switch dismisses; the router is read for the location it switched to.
  }, [routeThreadKey, readContext]);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- A page's handoff ends on the entry it went to; focus stays in the side area, which the destination's composer leaves alone.
  useEffect(() => {
    const route = { pathname: routePathname, key: routeKey, index: routeIndex };
    if (!completeSideAreaHandoff(route, toggleRef.current)) return;
    const panel = document.querySelector("[data-side-area]");
    if (panel && !panel.contains(document.activeElement)) {
      panel.querySelector<HTMLElement>("header button")?.focus({ preventScroll: true });
    }
  }, [routePathname, routeKey, routeIndex]);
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
    let requests = sideAreaOpenRequests();
    const stopDrawer = useToolSidebarStore.subscribe((state) => {
      const requested = requests !== sideAreaOpenRequests();
      requests = sideAreaOpenRequests();
      if (state.open && requested) closeDrawer(node);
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
        style={stripWidth > 0 ? { paddingRight: stripWidth } : undefined}
        inert={coversContent || undefined}
        data-workspace-content
      >
        <WorkspaceContentVisible value={!coversContent}>
          <WorkspaceTitlebarHost value={titlebarHost}>
            <WorkspaceTitlebarControlsHost value={titlebarControlsHost}>
              {children}
            </WorkspaceTitlebarControlsHost>
          </WorkspaceTitlebarHost>
        </WorkspaceContentVisible>
      </div>
      <div
        data-workspace-global-controls=""
        className={cn(
          "pointer-events-auto fixed top-[var(--workspace-controls-top)] right-[var(--workspace-tools-controls-right)] z-[32] flex h-[var(--workspace-topbar-height)] items-center [-webkit-app-region:no-drag]",
          isWide && "right-[calc(var(--workspace-tools-controls-right)-0.25rem)]",
          mobileSidebarSheetMounted && "hidden",
        )}
      >
        <div ref={setTitlebarControlsHost} className="flex" />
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
      </div>
      {isWide && stripVisible ? <SideAreaStrip /> : null}
      {open || closing ? (
        <SideArea
          open={open}
          floating={floating}
          onExit={() => setRetainedPanel(null)}
          maximized={closing ? retainedPanel?.maximized === true : isWide && maximized}
          wide={isWide}
          pinned={pinned}
          width={panelWidth}
          fullWidth={availableWidth - panelStripWidth}
          maximizedWidth={document.documentElement.clientWidth - panelStripWidth}
          besideStrip={panelStripWidth > 0}
        />
      ) : null}
    </div>
  );
}

function SideArea({
  open,
  floating,
  onExit,
  maximized,
  wide,
  pinned,
  width,
  fullWidth,
  maximizedWidth,
  besideStrip,
}: {
  open: boolean;
  floating: boolean;
  onExit: () => void;
  maximized: boolean;
  wide: boolean;
  pinned: boolean;
  width: number;
  fullWidth: number;
  maximizedWidth: number;
  besideStrip: boolean;
}) {
  const storedView = useToolSidebarStore((state) => state.view);
  const locked = useToolSidebarStore((state) => state.locked);
  const dispatch = useToolSidebarStore((state) => state.dispatch);
  const threadRef = useSideAreaThreadRef();
  // A stored view this connection may not use opens as the default view, as an unknown id does.
  const view = useUnavailableViews(threadRef).includes(storedView)
    ? INITIAL_SIDE_AREA.view
    : storedView;
  const definition = viewDefinition(view);
  // Tiles belong to the thread on screen, so a view moves into that thread's tiles.
  const tileOwner = useRouterState({
    select: (state) => resolveThreadRouteRef(state.matches.at(-1)?.params ?? {}),
  });
  const viewThread = definition.scope === "thread" ? threadRef : null;
  const canPromote =
    canPromoteToTile(definition) &&
    tileOwner !== null &&
    (definition.scope === "global" || threadRef !== null);
  const viewDragging = useViewDragStore((state) => state.drag !== null);
  const lockedState = useLockedThreadState(locked);
  const unlock = () => dispatch({ type: "lock", thread: null });
  const openViewPage = useOpenViewPage();
  const heading = useSideAreaOpenFocus<HTMLHeadingElement>();
  const [actions, setActions] = useState<HTMLDivElement | null>(null);
  const [panel, setPanel] = useState<HTMLElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const bindPanel = useStableCallback((node: HTMLElement | null) => {
    panelRef.current = node;
    setPanel(node);
  });
  const motion = usePanelExpansionMotion(panelRef, maximized, "top right");
  const { floatingStyle, moveHandle } = useFloatingWindow(panelRef, useNativeTitlebarHeight());
  const insideClicks = useRef(new WeakSet<Event>());

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- An unpinned side area closes on a click outside it, which only a document listener sees.
  useEffect(() => {
    if (pinned || floating || !panel || !open) return;
    let pending: number | undefined;
    let startedOutside = false;
    const isOutside = (event: Event) =>
      !event
        .composedPath()
        .some(
          (node) => node === panel || (node instanceof Element && node.matches(LAYER_SELECTOR)),
        );
    const onPointerDown = (event: PointerEvent) => {
      startedOutside = event.isPrimary && event.button === 0 && isOutside(event);
    };
    const onClick = (event: MouseEvent) => {
      const outside = startedOutside;
      startedOutside = false;
      if (!outside || event.detail === 0 || !isOutside(event)) return;
      window.clearTimeout(pending);
      const requests = sideAreaOpenRequests();
      // Clicks in popups opened from inside the side area reach its React tree first, and a click
      // whose own handler opened a view asked for the side area, so neither dismisses it.
      pending = window.setTimeout(() => {
        if (!insideClicks.current.has(event) && sideAreaOpenRequests() === requests) {
          useToolSidebarStore.getState().dispatch({ type: "dismiss" });
        }
      }, 0);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("click", onClick, true);
    return () => {
      window.clearTimeout(pending);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("click", onClick, true);
    };
  }, [pinned, floating, panel, open]);

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- The drop-down terminal portals to the body and stops at the side area's left edge, so the edge is published there.
  useEffect(() => {
    if (!panel || !wide || !open || floating) return;
    const root = document.documentElement;
    const publish = () =>
      root.style.setProperty(
        SIDE_AREA_COVER_VARIABLE,
        `${Math.max(0, root.clientWidth - (panel.offsetParent?.getBoundingClientRect().left ?? 0) - panel.offsetLeft)}px`,
      );
    publish();
    const stopObserving = observeResize(panel, publish);
    window.addEventListener("resize", publish);
    return () => {
      stopObserving();
      window.removeEventListener("resize", publish);
      root.style.removeProperty(SIDE_AREA_COVER_VARIABLE);
    };
  }, [panel, wide, open, floating]);

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the header shares its row with fixed controls outside the side panel
  useLayoutEffect(() => {
    if (!panel || !wide || floating) return;
    const navigation = panel
      .closest("[data-sidebar-state]")
      ?.querySelector("[data-sidebar-control]");
    const controls = panel.parentElement?.querySelector("[data-workspace-global-controls]");
    const update = () => {
      const start = (panel.offsetParent?.getBoundingClientRect().left ?? 0) + panel.offsetLeft;
      const end = start + panel.offsetWidth;
      const left = (navigation?.getBoundingClientRect().right ?? start) - start;
      const right = end - (controls?.getBoundingClientRect().left ?? end);
      panel.style.setProperty("--side-area-header-left", `${Math.max(0, left)}px`);
      panel.style.setProperty("--side-area-header-right", `${Math.max(0, right)}px`);
    };
    update();
    return observeResize([panel, ...[navigation, controls].filter((node) => node != null)], update);
  }, [panel, wide, floating]);

  const resize = useResizeDrag<HTMLButtonElement>((event) => {
    const pane = event.currentTarget.parentElement;
    if (!pane || maximized || !wide) return null;
    motion.animation.current?.cancel();
    const max = resolveSideAreaWidth(SIDE_AREA_MAX_WIDTH, fullWidth);
    return {
      width: pane.getBoundingClientRect().width,
      edge: "left",
      bounds: { min: SIDE_AREA_MIN_WIDTH, max },
      resize(nextWidth) {
        pane.style.width = `${nextWidth}px`;
        return nextWidth;
      },
      finish(nextWidth) {
        dispatch({ type: "resize", width: nextWidth });
      },
      cleanup() {
        pane.style.width = `${width}px`;
      },
    };
  });

  const draft = useRouteDraft(threadRef);
  const setDetails = useSideAreaDetailsSetter();
  const target: ViewTarget =
    definition.scope === "thread" ? { threadRef, draft } : { threadRef, draft: null };
  const layout = resolveViewLayout(definition.compactBelowPx, {
    wide,
    width: maximized ? maximizedWidth : width,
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
        !floating && (wide ? "top-0" : "top-[var(--workspace-topbar-height)]"),
        wide && !maximized && "popover-elevation",
        !floating && besideStrip && "right-[var(--side-area-strip-width)]",
        // The tiles under the panel take a view dragged from its grip.
        viewDragging && "pointer-events-none opacity-30",
      )}
      style={{ width: maximized ? maximizedWidth : width, ...(floating ? floatingStyle : {}) }}
    >
      {!maximized && !floating && wide ? (
        <button
          type="button"
          aria-label="Resize side panel"
          className="absolute inset-y-0 -left-1 z-20 w-2 cursor-col-resize touch-none hover:bg-border focus-visible:bg-border"
          {...resize}
          onKeyDown={(event) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            dispatch({ type: "resize", width: width + (event.key === "ArrowLeft" ? 20 : -20) });
          }}
          onDoubleClick={() => dispatch({ type: "resize", width: 300 })}
        />
      ) : null}
      <header
        className={cn(
          "flex shrink-0 items-center gap-1",
          wide && !floating
            ? "workspace-tools-titlebar h-[var(--workspace-topbar-height)]"
            : "h-10 pe-2 ps-1.5",
          wide && maximized && isElectron && "drag-region",
        )}
      >
        {wide ? (
          <h2
            ref={heading}
            tabIndex={-1}
            data-side-area-picker
            className="min-w-0 truncate pl-1 text-sm font-medium"
          >
            {definition.title}
          </h2>
        ) : (
          <ViewPicker definition={definition} target={target} />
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
          {definition.scope === "thread" ? (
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
          {definition.page ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`Open ${definition.title} as a page`}
                    onClick={() => {
                      dispatch({ type: "close" });
                      void openViewPage(definition);
                    }}
                  />
                }
              >
                <ExternalLink />
              </TooltipTrigger>
              <TooltipPopup>Open {definition.title} as a page</TooltipPopup>
            </Tooltip>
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
      {lockedState && definition.scope === "thread" ? (
        <LockedThreadBar state={lockedState} onUnlock={unlock} />
      ) : null}
      {lockedState?.kind === "deleted" && definition.scope === "thread" ? (
        <Empty size="compact">
          <EmptyDescription>This thread was deleted.</EmptyDescription>
          <Button size="sm" variant="outline" onClick={unlock}>
            Unlock and follow the selected thread
          </Button>
        </Empty>
      ) : (
        <SideAreaBody
          definition={definition}
          target={target}
          layout={layout}
          width={maximized ? maximizedWidth : width}
          slots={{ actions, setDetails }}
        />
      )}
      {!wide && (
        <div className="flex shrink-0 justify-end gap-1 border-t px-2 py-1">
          <ToolHelpActions views={HELP_VIEWS} active={definition.id} />
        </div>
      )}
    </aside>
  );
}

function HeaderToggle(props: {
  label: string;
  hint: string;
  pressed: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-sm"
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
      <TooltipPopup>{props.hint}</TooltipPopup>
    </Tooltip>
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
}: {
  state: LockedThreadState;
  onUnlock: () => void;
}) {
  const label =
    state.kind === "deleted"
      ? "The locked thread was deleted"
      : state.kind === "loading"
        ? "Locked to a thread that is loading"
        : `Locked to ${state.title}${state.archived ? " (archived)" : ""}`;
  return (
    <div className="flex h-8 shrink-0 items-center gap-1.5 border-b bg-muted/40 ps-3 pe-2 text-xs text-muted-foreground">
      <LockIcon aria-hidden className="size-3.5 shrink-0" />
      <Tooltip>
        <TooltipTrigger render={<span className="min-w-0 flex-1 truncate" />}>
          {state.kind === "named" ? (
            <>
              Locked to <span className="text-foreground">{state.title}</span>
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
  target,
  layout,
  width,
  slots,
}: {
  definition: ViewDefinition;
  target: ViewTarget;
  layout: "compact" | "full";
  width: number;
  slots: ViewSlots;
}) {
  // A view that spans threads keeps its content and requests when the thread changes.
  const key = definition.scope === "thread" ? threadKey(target.threadRef) : null;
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
  return (
    <DeferEnvironmentQueries value={settledKey !== key}>
      <Fragment key={key === null ? definition.id : `${key}:${definition.id}`}>
        <HostedView
          definition={definition}
          target={target}
          layout={layout}
          host="panel"
          width={width}
          slots={slots}
          onOpenFullSize={() => useToolSidebarStore.getState().dispatch({ type: "close" })}
        />
      </Fragment>
    </DeferEnvironmentQueries>
  );
}

function SideAreaStrip() {
  const expanded = useToolSidebarStore((state) => state.stripExpanded);
  const hidden = useToolSidebarStore((state) => state.hidden);
  const active = useToolSidebarStore((state) => (state.open ? state.view : null));
  const dispatch = useToolSidebarStore((state) => state.dispatch);
  const thread = useSideAreaThreadRef();
  const tileOwner = useRouterState({
    select: (state) => resolveThreadRouteRef(state.matches.at(-1)?.params ?? {}),
  });
  const unavailable = useUnavailableViews(thread);
  const order = useToolSidebarStore((state) => state.toolOrder);
  const visible = order
    .filter(
      (id) => id !== "shortcut-reference" && !hidden.includes(id) && !unavailable.includes(id),
    )
    .map(viewDefinition);
  const available = useRef<HTMLDivElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<number | null>(null);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- The OS controls the available rail height.
  useLayoutEffect(() => {
    const list = available.current;
    const button = controls.current?.querySelector("button");
    if (!list || !button) return;
    const measure = () => {
      const gap = Number.parseFloat(getComputedStyle(list).rowGap) || 0;
      setFit(fitToolRail(visible.length, list.clientHeight, button.offsetHeight, gap));
    };
    measure();
    return observeResize([list, button], measure);
  }, [visible.length]);
  const displayed = visible.slice(0, fit ?? visible.length);
  const overflow = visible.slice(displayed.length);
  return (
    <div
      id="side-area-strip"
      data-side-area-strip
      role="toolbar"
      aria-label="Side panel views"
      aria-orientation="vertical"
      data-strip-expanded={expanded || undefined}
      className={cn(
        "workspace-tools-rail absolute inset-y-0 right-0 z-[31] flex w-[var(--side-area-strip-width)] flex-col pb-1 [-webkit-app-region:no-drag]",
        expanded ? "items-stretch px-1.5" : "items-center",
      )}
    >
      <div
        ref={available}
        className={cn(
          "flex min-h-0 w-full flex-1 flex-col gap-1",
          expanded ? "items-stretch" : "items-center",
        )}
      >
        {displayed.map((entry) => {
          const viewThread = entry.scope === "thread" ? thread : null;
          const draggable =
            tileOwner !== null &&
            canPromoteToTile(entry) &&
            (entry.scope === "global" || viewThread !== null);
          return (
            <Tooltip key={entry.id} disabled={expanded}>
              <TooltipTrigger
                render={
                  <Button
                    data-strip-view={entry.id}
                    aria-label={entry.title}
                    aria-pressed={active === entry.id}
                    size={expanded ? "sm" : "icon-sm"}
                    variant="ghost-toggle"
                    draggable={draggable}
                    onClick={() => dispatch({ type: "pressStripView", view: entry.id })}
                    onDragStart={(event) => {
                      if (!draggable) return;
                      event.dataTransfer.setData(VIEW_DRAG_TYPE, entry.id);
                      event.dataTransfer.effectAllowed = "move";
                      useViewDragStore.setState({
                        drag: { viewId: entry.id, thread: viewThread },
                      });
                    }}
                    onDragEnd={() => useViewDragStore.setState({ drag: null })}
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
              <TooltipPopup side="left">{entry.title}</TooltipPopup>
            </Tooltip>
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
                  aria-pressed={overflow.some((entry) => entry.id === active)}
                />
              }
            >
              <EllipsisIcon />
              {expanded ? <span className="min-w-0 flex-1 text-left">More</span> : null}
            </MenuTrigger>
            <MenuPopup side="left" align="end">
              {overflow.map((entry) => (
                <MenuItem
                  key={entry.id}
                  onClick={() => dispatch({ type: "pressStripView", view: entry.id })}
                >
                  <entry.icon />
                  {entry.title}
                  <StripViewMark entry={entry} target={{ threadRef: thread, draft: null }} />
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
        ) : null}
      </div>
      <div
        ref={controls}
        className={cn(
          "flex shrink-0 gap-1 pt-1",
          expanded ? "flex-row items-center justify-between" : "flex-col items-center",
        )}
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
        <ViewPicker
          strip
          active={active}
          definition={viewDefinition(active ?? "details")}
          target={{ threadRef: thread, draft: null }}
        />
      </div>
    </div>
  );
}

const HELP_VIEWS = [viewDefinition("quick-help"), viewDefinition("shortcut-reference")];

function ToolHelpActions({
  views,
  active,
}: {
  views: ReadonlyArray<ViewDefinition>;
  active: ViewId | null;
}) {
  const dispatch = useToolSidebarStore((state) => state.dispatch);
  return views.map((entry) => (
    <Tooltip key={entry.id}>
      <TooltipTrigger
        render={
          <Button
            data-strip-view={entry.id}
            aria-label={entry.title}
            aria-pressed={active === entry.id}
            size="icon-sm"
            variant="ghost-toggle"
            onClick={() => dispatch({ type: "pressStripView", view: entry.id })}
          />
        }
      >
        <entry.icon />
      </TooltipTrigger>
      <TooltipPopup side="left">{entry.title}</TooltipPopup>
    </Tooltip>
  ));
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
    <DeferEnvironmentQueries value>
      <entry.PickerCount target={target} mark={dot ? "dot" : "badge"} />
    </DeferEnvironmentQueries>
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

function ViewPicker({
  definition,
  target,
  strip,
  active,
}: {
  definition: (typeof PANEL_VIEW_DEFINITIONS)[number];
  target: ViewTarget;
  strip?: true;
  active?: ViewId | null;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useSideAreaOpenFocus<HTMLButtonElement>();
  const hidden = useToolSidebarStore((state) => state.hidden);
  const dispatch = useToolSidebarStore((state) => state.dispatch);
  const unavailable = useUnavailableViews(target.threadRef);
  const order = useToolSidebarStore((state) => state.toolOrder);
  const offered = (
    strip
      ? order.filter((id) => id !== "shortcut-reference").map(viewDefinition)
      : PANEL_VIEW_DEFINITIONS
  ).filter((entry) => !unavailable.includes(entry.id));
  const visibleViews = offered.filter((entry) => !hidden.includes(entry.id));
  const hiddenViews = offered.filter((entry) => hidden.includes(entry.id));
  const Icon = definition.icon;
  const menuViews = strip ? offered : visibleViews;
  const groups = [
    { label: "This thread", views: menuViews.filter((entry) => entry.scope === "thread") },
    { label: "Everywhere", views: menuViews.filter((entry) => entry.scope === "global") },
  ];
  return (
    <Menu open={open} onOpenChange={setOpen}>
      <MenuTrigger
        ref={strip ? undefined : trigger}
        data-side-area-picker={strip ? undefined : true}
        data-strip-settings={strip}
        render={
          <Button
            variant="ghost"
            size={strip ? "icon-sm" : "sm"}
            data-view-picker={strip ? undefined : true}
            aria-label={strip ? "Side panel settings" : `View: ${definition.title}. Choose a view`}
          />
        }
      >
        {strip ? (
          <span className="relative flex">
            <EyeIcon />
            {hiddenViews.map((entry) => (
              <StripViewMark key={entry.id} entry={entry} target={target} dot />
            ))}
          </span>
        ) : (
          <>
            <Icon />
            <span className="min-w-0 truncate">{definition.title}</span>
            <ChevronDownIcon className="opacity-60" />
          </>
        )}
      </MenuTrigger>
      <MenuPopup side={strip ? "left" : "bottom"} align={strip ? "end" : "start"} className="w-60">
        <MenuRadioGroup
          value={strip ? (active ?? "") : definition.id}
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
                          {!strip && open && entry.PickerCount ? (
                            <DeferEnvironmentQueries value>
                              <entry.PickerCount target={target} />
                            </DeferEnvironmentQueries>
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
            {visibleViews.map((entry) => {
              const disabled = !canHideView(entry.id, hidden);
              return (
                <MenuItem
                  key={entry.id}
                  disabled={disabled}
                  aria-description={
                    disabled
                      ? `Keep at least one thread view in the ${strip ? "strip" : "picker"}.`
                      : undefined
                  }
                  onClick={() =>
                    dispatch({
                      type: "setHidden",
                      view: entry.id,
                      hidden: true,
                      ...(strip ? { strip } : {}),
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
        {strip && visibleViews.length > 1 ? (
          <MenuSub>
            <MenuSubTrigger>Reorder tools</MenuSubTrigger>
            <MenuSubPopup>
              {visibleViews.map((entry, index) => (
                <MenuSub key={entry.id}>
                  <MenuSubTrigger>
                    <entry.icon />
                    {entry.title}
                  </MenuSubTrigger>
                  <MenuSubPopup>
                    {[
                      { anchor: visibleViews[index - 1], label: "Move up", icon: ArrowUpIcon },
                      { anchor: visibleViews[index + 1], label: "Move down", icon: ArrowDownIcon },
                    ].map(({ anchor, label, icon: MoveIcon }) => (
                      <MenuItem
                        key={label}
                        disabled={!anchor}
                        closeOnClick={false}
                        onClick={() =>
                          anchor &&
                          dispatch({ type: "moveTool", view: entry.id, anchor: anchor.id })
                        }
                      >
                        <MoveIcon />
                        {label}
                      </MenuItem>
                    ))}
                  </MenuSubPopup>
                </MenuSub>
              ))}
            </MenuSubPopup>
          </MenuSub>
        ) : null}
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
