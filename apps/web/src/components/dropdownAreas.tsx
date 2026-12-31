import {
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthPreviewOperateScope,
  type ScopedThreadRef,
} from "@weave/contracts";
import { runAtomCommand } from "@weave/client-runtime/state/runtime";
import {
  ChevronLeftIcon,
  FilesIcon,
  Globe2Icon,
  GripVerticalIcon,
  LayoutGridIcon,
  type LucideIcon,
  SmartphoneIcon,
} from "lucide-react";
import { createElement, useRef, useState, type ReactNode } from "react";

import { closeDropdownPage } from "../dropdownCloses";
import { startDropdownFiles } from "../dropdownFilesStore";
import { returnToDropdownTile } from "../lib/dropdownFocus";
import { randomUUID } from "../lib/utils";
import { isPreviewSupportedInRuntime } from "../previewStateStore";
import {
  selectThreadRightPanelState,
  selectThreadTileLayout,
  type RightPanelSurface,
  useRightPanelStore,
} from "../rightPanelStore";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { previewEnvironment } from "../state/preview";
import { useEnvironmentScope } from "../state/session";
import { CONVERSATION_TAB_ID, getTileGroups, isNewTab } from "../threadTileLayout";
import { useViewDragStore, VIEW_DRAG_TYPE } from "../views/viewDragStore";
import { VIEW_ICONS } from "../views/viewIcons";
import { useUnavailableViews } from "../views/viewRegistry";
import { viewSurface } from "../views/viewTiles.logic";
import type { TileWorkspaceArea } from "./chat/ThreadTileWorkspace";
import { focusActiveTile, focusTileContent } from "./chat/viewTileActions";
import { addBrowserSurface } from "./preview/addBrowserSurface";
import { PullRequestGlyph } from "./pullRequest/pullRequestIcons";
import { ThreadPicker } from "./ThreadPicker";
import type { ViewId, ViewTab } from "./ToolSidebar.logic";
import { Button } from "./ui/button";
import { Kbd } from "./ui/kbd";
import { Popover, PopoverPopup, PopoverTrigger } from "./ui/popover";

/** The areas that are no side panel view. */
type OwnAreaId = "files" | "browser" | "device";

interface DropdownArea {
  readonly label: string;
  readonly key: string;
  readonly view: ViewId | OwnAreaId;
  readonly tab?: ViewTab;
  readonly icon?: LucideIcon;
  /** It shows one thread, so it asks which one. */
  readonly ofThread?: string;
}

const AREA_GROUPS: ReadonlyArray<{
  readonly name: string;
  readonly areas: ReadonlyArray<DropdownArea>;
}> = [
  {
    name: "Open",
    areas: [
      { label: "Files", key: "e", view: "files" },
      { label: "Browser", key: "b", view: "browser" },
      { label: "Devices", key: "v", view: "device" },
      { label: "Notes", key: "n", view: "notes" },
    ],
  },
  {
    name: "Work",
    areas: [
      {
        label: "Pull requests",
        key: "r",
        view: "work-map",
        tab: "work-map:pull-requests",
        icon: PullRequestGlyph.pullRequest,
      },
      { label: "Workmap", key: "w", view: "work-map", tab: "work-map:workmap" },
      { label: "Calendar", key: "c", view: "calendar" },
      { label: "Automations", key: "a", view: "automations" },
      { label: "Scripts", key: "s", view: "scripts" },
    ],
  },
  {
    name: "Talk and collect",
    areas: [
      { label: "Channels", key: "f", view: "inbox" },
      { label: "Collaboration", key: "q", view: "questions" },
      { label: "Library", key: "l", view: "links", tab: "links:everything" },
    ],
  },
  {
    name: "Numbers",
    areas: [
      { label: "Usage", key: "u", view: "usage" },
      { label: "Throughput", key: "p", view: "throughput" },
    ],
  },
  {
    name: "Of one thread",
    areas: [
      {
        label: "Library of a thread",
        key: "k",
        view: "links",
        tab: "links:everything",
        ofThread: "Library of which thread?",
      },
      { label: "Context", key: "x", view: "details", ofThread: "Context of which thread?" },
      { label: "Marks", key: "m", view: "checklist", ofThread: "Marks of which thread?" },
    ],
  },
];

const AREAS = AREA_GROUPS.flatMap(({ areas }) => areas);

const UNAVAILABLE = "Not available on this computer";

type Surfaces = ReadonlyArray<RightPanelSurface>;

const surfacesOf = (owner: ScopedThreadRef): Surfaces =>
  selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, owner).surfaces;

function openFiles(owner: ScopedThreadRef) {
  startDropdownFiles(owner);
  useRightPanelStore.getState().openFile(owner, ".");
}

function openBrowser(owner: ScopedThreadRef) {
  // The tile is there at once, and the tab takes its place when the server has opened it.
  const store = useRightPanelStore.getState();
  store.openBrowser(owner, null);
  let withoutTile: string | null = null;
  void addBrowserSurface({
    threadRef: owner,
    openPreview: async (input) => {
      const result = await runAtomCommand(appAtomRegistry, previewEnvironment.open, input);
      if (result._tag === "Success" && !hasBrowserTile(owner, result.value.tabId))
        withoutTile = result.value.tabId;
      return result;
    },
  }).then(() => {
    // The tile closed while its page was opening, so the page goes too.
    if (withoutTile === null) return;
    store.closeSurface(owner, `browser:${withoutTile}`);
    closeDropdownPage(owner, withoutTile);
  });
}

/** Whether a tile shows the page or still waits for one. */
const hasBrowserTile = (owner: ScopedThreadRef, tabId: string) =>
  surfacesOf(owner).some(
    (surface) =>
      surface.kind === "preview" && (surface.resourceId === null || surface.resourceId === tabId),
  );

interface OwnArea {
  readonly icon: LucideIcon;
  readonly holds: (surface: RightPanelSurface) => boolean;
  /** The tab it has before anything is opened in it. */
  readonly emptyTab: string;
  readonly start: (owner: ScopedThreadRef) => void;
}

const OWN_AREAS: Readonly<Record<OwnAreaId, OwnArea>> = {
  files: {
    icon: FilesIcon,
    // An open file stands for Files, since it replaced the tree it was opened from.
    holds: ({ kind }) => kind === "files" || kind === "file",
    emptyTab: "files",
    start: openFiles,
  },
  browser: {
    icon: Globe2Icon,
    holds: ({ kind }) => kind === "preview",
    emptyTab: "browser:new",
    start: openBrowser,
  },
  device: {
    icon: SmartphoneIcon,
    holds: ({ kind }) => kind === "device",
    emptyTab: "device",
    start: (owner) => useRightPanelStore.getState().open(owner, "device"),
  },
};

const isOwnArea = (view: DropdownArea["view"]): view is OwnAreaId => view in OWN_AREAS;

const ownTabIn = (surfaces: Surfaces, view: OwnAreaId) =>
  surfaces.find(OWN_AREAS[view].holds)?.id ?? OWN_AREAS[view].emptyTab;

function openOwnArea(owner: ScopedThreadRef, view: OwnAreaId) {
  const open = surfacesOf(owner).find(OWN_AREAS[view].holds);
  // A browser still waiting for its tab is asked for again, in case that failed.
  if (open && open.id !== "browser:new")
    useRightPanelStore.getState().activateSurface(owner, open.id);
  else OWN_AREAS[view].start(owner);
}

const iconOf = (area: DropdownArea): LucideIcon =>
  area.icon ?? (isOwnArea(area.view) ? OWN_AREAS[area.view].icon : VIEW_ICONS[area.view]);

/** The tab an area opens as, which is there once at most. */
const tabIn = (
  surfaces: Surfaces,
  owner: ScopedThreadRef,
  area: DropdownArea,
  thread: ScopedThreadRef | null,
) =>
  isOwnArea(area.view)
    ? ownTabIn(surfaces, area.view)
    : viewSurface(area.view, owner, thread, area.tab).id;

const tabOf = (owner: ScopedThreadRef, area: DropdownArea, thread: ScopedThreadRef | null) =>
  tabIn(surfacesOf(owner), owner, area, thread);

const layoutOf = (owner: ScopedThreadRef) =>
  selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, owner);

/** Opens an area in the tile that has focus, in place of a chooser there, or goes to where it is. */
function openArea(owner: ScopedThreadRef, area: DropdownArea, thread: ScopedThreadRef | null) {
  const store = useRightPanelStore.getState();
  if (isOwnArea(area.view)) openOwnArea(owner, area.view);
  else store.openView(owner, area.view, thread, undefined, area.tab);
  store.applyTileAction(owner, { type: "close-tab", tabId: CONVERSATION_TAB_ID });
}

/** Opens an area in a tile of its own beside the one that has focus. */
function openAreaBeside(
  owner: ScopedThreadRef,
  area: DropdownArea,
  thread: ScopedThreadRef | null,
) {
  const layout = layoutOf(owner);
  const groups = getTileGroups(layout);
  const tab = tabOf(owner, area, thread);
  const focused = groups.find((group) => group.id === layout.focusedGroupId);
  if (
    !groups.some((group) => group.tabs.includes(tab)) &&
    focused &&
    !isNewTab(focused.activeTabId)
  )
    useRightPanelStore.getState().applyTileAction(owner, {
      type: "new-group",
      targetGroupId: focused.id,
      axis: "horizontal",
      side: "after",
      groupId: randomUUID(),
      splitId: randomUUID(),
    });
  openArea(owner, area, thread);
  focusTileContent(owner, tab);
}

const focusFirstField = (node: HTMLElement | null) => node?.querySelector("input")?.focus();

/** Asks which thread an area shows. Only threads of the session's computer are offered. */
function ThreadQuestion({
  owner,
  area,
  onPick,
  onBack,
}: {
  readonly owner: ScopedThreadRef;
  readonly area: DropdownArea;
  readonly onPick: (thread: ScopedThreadRef) => void;
  readonly onBack: () => void;
}) {
  return (
    <div
      ref={focusFirstField}
      role="group"
      aria-label={area.ofThread}
      className="mx-auto flex min-h-0 w-full max-w-sm flex-col gap-1"
      onKeyDownCapture={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onBack();
      }}
    >
      <div className="flex shrink-0 items-center gap-1">
        <Button size="icon-xs" variant="ghost" aria-label="Back to the areas" onClick={onBack}>
          <ChevronLeftIcon />
        </Button>
        <p className="text-sm font-medium">{area.ofThread}</p>
      </div>
      <ThreadPicker
        environmentId={owner.environmentId}
        onSelect={(threadId) => onPick({ environmentId: owner.environmentId, threadId })}
      />
    </div>
  );
}

function useUnavailableAreas(owner: ScopedThreadRef) {
  const views = useUnavailableViews(owner);
  const canReadFiles = useEnvironmentScope(owner.environmentId, AuthFilesystemReadScope);
  const canBrowse = useEnvironmentScope(owner.environmentId, AuthPreviewOperateScope);
  // Its panel offers to turn device support on, so only the right to open a device counts here.
  const canUseDevices = useEnvironmentScope(owner.environmentId, AuthOrchestrationOperateScope);
  const own: Record<OwnAreaId, boolean> = {
    files: !canReadFiles,
    browser: !canBrowse || !isPreviewSupportedInRuntime(),
    device: !canUseDevices,
  };
  return ({ view }: DropdownArea) => (isOwnArea(view) ? own[view] : views.includes(view));
}

/** The areas a drop-down tile's chooser offers, and the question about a thread one of them asks. */
export function useDropdownAreas(owner: ScopedThreadRef): {
  readonly areas: ReadonlyArray<TileWorkspaceArea>;
  readonly question: (chooserTabId: string) => ReactNode;
} {
  const isUnavailable = useUnavailableAreas(owner);
  const surfaces = useRightPanelStore(
    (state) => selectThreadRightPanelState(state.byThreadKey, owner).surfaces,
  );
  const [asking, setAsking] = useState<{ tabId: string; area: DropdownArea } | null>(null);
  return {
    areas: AREAS.map((area) => ({
      label: area.ofThread ? `${area.label}…` : area.label,
      key: area.key,
      icon: iconOf(area),
      unavailable: isUnavailable(area) ? UNAVAILABLE : null,
      surfaceId: area.ofThread ? null : tabIn(surfaces, owner, area, null),
      open: (tabId) => {
        if (area.ofThread) setAsking({ tabId, area });
        else openArea(owner, area, null);
      },
    })),
    question: (tabId) =>
      asking?.tabId === tabId ? (
        <ThreadQuestion
          owner={owner}
          area={asking.area}
          onBack={() => {
            setAsking(null);
            focusActiveTile(owner);
          }}
          onPick={(thread) => {
            setAsking(null);
            openArea(owner, asking.area, thread);
            // It was open in another tile, so the chooser has nothing left to do.
            useRightPanelStore.getState().applyTileAction(owner, { type: "close-tab", tabId });
            focusTileContent(owner, tabOf(owner, asking.area, thread));
          }}
        />
      ) : null,
  };
}

/** The same areas as a menu in the panel's header: a click opens one beside, a drag places it. */
export function DropdownAreasButton({
  owner,
  keys,
}: {
  readonly owner: ScopedThreadRef;
  readonly keys: string | null;
}) {
  const isUnavailable = useUnavailableAreas(owner);
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState<DropdownArea | null>(null);
  const [dragging, setDragging] = useState(false);
  const opened = useRef(false);
  const openBeside = (area: DropdownArea, thread: ScopedThreadRef | null) => {
    opened.current = true;
    setOpen(false);
    openAreaBeside(owner, area, thread);
  };
  const choice = (area: DropdownArea) => {
    const { view } = area;
    const off = isUnavailable(area);
    return (
      <Button
        key={area.label}
        variant="ghost"
        size="sm"
        className="w-full min-w-0 justify-start"
        disabled={off}
        title={off ? UNAVAILABLE : undefined}
        draggable={!off && !area.ofThread}
        onDragStart={(event) => {
          event.dataTransfer.setData(VIEW_DRAG_TYPE, area.view);
          event.dataTransfer.effectAllowed = "move";
          useViewDragStore.setState({
            drag: isOwnArea(view)
              ? {
                  surfaceId: tabOf(owner, area, null),
                  open: (target) => openOwnArea(target, view),
                }
              : {
                  viewId: view,
                  thread: null,
                  fromList: true,
                  ...(area.tab ? { tab: area.tab } : {}),
                },
          });
        }}
        // Not in dragstart: Electron ends a drag whose source is no longer under the pointer by then.
        onDrag={() => setDragging(true)}
        onDragEnd={(event) => {
          // A tile that took the drop takes the focus too.
          opened.current = event.dataTransfer.dropEffect !== "none";
          useViewDragStore.setState({ drag: null });
          setDragging(false);
          setOpen(false);
        }}
        onClick={() => (area.ofThread ? setAsking(area) : openBeside(area, null))}
      >
        <AreaIcon area={area} />
        <span className="min-w-0 flex-1 truncate text-start">
          {area.ofThread ? `${area.label}…` : area.label}
        </span>
        {off || area.ofThread ? null : <GripVerticalIcon aria-hidden className="opacity-50" />}
      </Button>
    );
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next, { reason }) => {
        // A click elsewhere has chosen where the keyboard goes.
        opened.current = !next && reason === "outside-press";
        setOpen(next);
        setAsking(null);
      }}
    >
      <PopoverTrigger
        render={
          <Button size="xs" variant="ghost" aria-label="Areas">
            <LayoutGridIcon />
            <span className="max-sm:hidden">Areas</span>
          </Button>
        }
      />
      <PopoverPopup
        align="end"
        width="lg"
        padding="compact"
        aria-label="Areas"
        data-dropdown-session-menu
        // The tiles under it take the drop, while the dragged row has to stay mounted.
        style={dragging ? { opacity: 0, pointerEvents: "none" } : undefined}
        // An area that opened keeps the focus it took; otherwise the tile in use goes on.
        finalFocus={() => {
          if (!opened.current) returnToDropdownTile();
          return false;
        }}
      >
        {asking ? (
          <ThreadQuestion
            owner={owner}
            area={asking}
            onBack={() => setAsking(null)}
            onPick={(thread) => openBeside(asking, thread)}
          />
        ) : (
          <div className="flex flex-col gap-1">
            <p className="px-2 text-xs text-muted-foreground">
              Click to open beside, or drag into a tile
            </p>
            {AREA_GROUPS.map(({ name, areas }) => (
              <div key={name} role="group" aria-label={name} className="border-t pt-1">
                <div className="grid grid-cols-2 gap-x-2">{areas.map(choice)}</div>
              </div>
            ))}
            {keys ? (
              <p className="px-2 pt-1 text-xs text-muted-foreground">
                <Kbd>{keys}</Kbd> chooses one for a new tile
              </p>
            ) : null}
          </div>
        )}
      </PopoverPopup>
    </Popover>
  );
}

function AreaIcon({ area }: { readonly area: DropdownArea }) {
  return createElement(iconOf(area), { "aria-hidden": true });
}
