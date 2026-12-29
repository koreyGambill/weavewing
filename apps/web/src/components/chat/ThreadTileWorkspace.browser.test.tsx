import { useLayoutEffect, useRef, useState } from "react";
import { WorkspaceStripControlsHost } from "../WorkspaceTitlebar";
import { TitlebarControls } from "../sidebar/SidebarChrome";
import { DropdownTerminalButton, DropdownTerminalOverflowItem } from "../DropdownTerminal";
import { useDropdownTerminalStore } from "../../dropdownTerminalStore";
import { getClientSettings, updateClientSettings } from "../../hooks/useSettings";
import { dispatchMenuAction } from "../../shortcuts/dispatcher";
import {
  compileResolvedKeybindingsConfig,
  defaultKeybindingsForMode,
  DEFAULT_RESOLVED_KEYBINDINGS,
} from "@weave/shared/keybindings";
import "../../index.css";
import {
  DEFAULT_TILE_LAYOUTS,
  EnvironmentId,
  ThreadId,
  type SavedTileLayout,
} from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { act, render, setViewport, stubGlobal } from "../../../test/render";
import {
  selectThreadRightPanelState,
  selectThreadTileLayout,
  useRightPanelStore,
} from "../../rightPanelStore";
import {
  CONVERSATION_TAB_ID,
  getTileGroups,
  isNewTab,
  newTabId,
  TILE_GUTTER_PX,
  TILE_MIN_WIDTH_PX,
} from "../../threadTileLayout";
import { tileLayoutPaletteItems } from "./tilePaletteItems";
import { startPaletteThreadDrag } from "../CommandPalette.drag";
import {
  dropThreadContext,
  endThreadContextDrag,
  moveThreadContextDrag,
} from "./threadContextDrag";
import { ThreadTileWorkspace } from "./ThreadTileWorkspace";
import { toastManager } from "../ui/toast";
import { bindTilePinch } from "./tilePinch";
import {
  clearTerminalThemeMatch,
  setTerminalThemeMatch,
  terminalThemeMatchKey,
  useTerminalThemeMatches,
} from "../../terminalThemeRules";

const tabTitles = vi.hoisted(() => new Map<string, string>());
vi.mock("../SurfaceTabContent", () => ({
  SurfaceIcon: () => null,
  surfaceTitle: (surface: { id: string; kind: string }) =>
    tabTitles.get(surface.id) ?? surface.kind,
}));
vi.mock("../../hooks/useTheme", () => ({ useTheme: () => ({ resolvedTheme: "dark" }) }));
const savedLayouts = vi.hoisted(() => ({
  effectiveDefault: null as SavedTileLayout | null,
  layouts: [] as readonly SavedTileLayout[],
  save: vi.fn(),
}));
vi.mock("./useSavedTileLayouts", () => ({
  useSavedTileLayouts: () => ({
    layouts: savedLayouts.layouts,
    globalDefaultId: null,
    projectId: null,
    projectDefaultId: undefined,
    effectiveDefault: savedLayouts.effectiveDefault,
    save: savedLayouts.save,
    setGlobalDefault: () => {},
    setProjectDefault: () => {},
  }),
}));

// Stands in for tile content that takes focus itself once its tab is shown.
function SurfaceEditor(props: {
  label: string;
  terminal: boolean;
  visible: boolean;
  claimFocus: "layout" | "frame" | null;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const wasVisible = useRef(false);
  useLayoutEffect(() => {
    const shown = props.visible && !wasVisible.current;
    wasVisible.current = props.visible;
    if (!shown || !props.claimFocus) return;
    if (props.claimFocus === "layout") {
      ref.current!.focus();
      return;
    }
    // oxlint-disable-next-line weave/no-frame-waits-in-browser-tests -- the content claims focus a frame late; the test waits with expect.element
    const frame = requestAnimationFrame(() => ref.current!.focus());
    return () => cancelAnimationFrame(frame);
  }, [props.visible, props.claimFocus]);
  return (
    <textarea
      ref={ref}
      data-terminal-owner={props.terminal ? "right-panel" : undefined}
      aria-label={props.label}
      defaultValue=""
    />
  );
}

async function setup(
  resizeScenario = false,
  newThread = false,
  leader = false,
  layouts: readonly SavedTileLayout[] = [],
  sharedTitlebar = false,
  surfaceFocus: "activate" | "layout" | "frame" | null = null,
) {
  savedLayouts.layouts = layouts;
  savedLayouts.save.mockClear();
  const keybindings = leader
    ? DEFAULT_RESOLVED_KEYBINDINGS
    : compileResolvedKeybindingsConfig(defaultKeybindingsForMode(false));
  savedLayouts.effectiveDefault = newThread ? DEFAULT_TILE_LAYOUTS[0]! : null;
  tabTitles.clear();
  await using resources = new AsyncDisposableStack();
  const duration = getClientSettings().panelAnimationDurationMs;
  await updateClientSettings({ panelAnimationDurationMs: 0 });
  resources.defer(() => updateClientSettings({ panelAnimationDurationMs: duration }));
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await setViewport(1100, 800);
  resources.defer(() => setViewport(viewport.width, viewport.height));

  const threadRef = {
    environmentId: EnvironmentId.make("tiles"),
    threadId: ThreadId.make("mount-preservation"),
  };
  useRightPanelStore.setState({ byThreadKey: {} });
  const store = useRightPanelStore.getState();
  if (!newThread) {
    store.open(threadRef, "files");
    store.open(threadRef, "diff");
  }
  if (resizeScenario) {
    store.closeSurface(threadRef, "files");
    store.applyTileAction(threadRef, {
      type: "move",
      tabId: "diff",
      targetGroupId: "conversation-group",
    });
    store.openTerminal(threadRef, "new-terminal");
    store.applyTileAction(threadRef, {
      type: "split",
      tabId: "terminal:new-terminal",
      targetGroupId: "conversation-group",
      axis: "horizontal",
      side: "after",
      groupId: "terminal-group",
      splitId: "terminal-split",
    });
  }
  const noop = () => {};
  function Harness() {
    const [stripHost, setStripHost] = useState<HTMLDivElement | null>(null);
    const panel = useRightPanelStore((state) =>
      selectThreadRightPanelState(state.byThreadKey, threadRef),
    );
    const workspace = (
      <ThreadTileWorkspace
        threadRef={threadRef}
        projectId={null}
        newThread={newThread}
        header={<header style={{ height: 32 }}>Thread header</header>}
        sharedTitlebar={
          sharedTitlebar ? { title: "Main chat", glyphSeed: undefined, details: null } : undefined
        }
        runningTerminalIds={[]}
        onCloseTileSurfaces={(surfaces) => {
          for (const surface of surfaces) store.closeSurface(threadRef, surface.id);
        }}
        conversation={<textarea aria-label="Conversation draft" defaultValue="" />}
        panels={{
          surfaces: panel.surfaces,
          activeSurfaceId: panel.activeSurfaceId,
          environmentId: threadRef.environmentId,
          keybindings,
          getShortcutContext: () => ({
            terminalFocus: false,
            terminalOpen: false,
            previewFocus: false,
            previewOpen: false,
            isWeb: true,
            isDesktop: false,
          }),
          pendingSurfaceIds: new Set(),
          previewSessions: {},
          desktopByTabId: {},
          terminalLabelsById: new Map(),
          onActivate: (surface) => {
            store.activateSurface(threadRef, surface.id);
            if (surfaceFocus === "activate") {
              const editor = document.querySelector<HTMLElement>(
                `[data-tile-content="${CSS.escape(surface.id)}"] textarea`,
              )!;
              editor.focus();
              expect(document.activeElement).toBe(editor);
            }
          },
          onCloseSurface: (surface) => store.closeSurface(threadRef, surface.id),
          onCloseOtherSurfaces: noop,
          onCloseSurfacesToRight: noop,
          onCloseAllSurfaces: noop,
          onCopyFilePath: noop,
          onAddBrowser: noop,
          onAddBrowserInProfile: noop,
          onAddTerminal: () => store.openTerminal(threadRef, "new-terminal"),
          onAddDiff: noop,
          onAddFiles: noop,
          onAddNotes: () => store.add(threadRef, "notes"),
          onAddPullRequest: noop,
          onAddPullRequests: noop,
          onAddDevice: noop,
          browserAvailable: false,
          terminalAvailable: true,
          diffAvailable: false,
          filesAvailable: false,
          pullRequestAvailable: false,
          pullRequestsAvailable: false,
          deviceAvailable: false,
        }}
        renderSurface={(surface, visible) => (
          <SurfaceEditor
            label={surface.kind === "notes" ? "Editor notes" : `Editor ${surface.id}`}
            terminal={surface.kind === "terminal"}
            visible={visible}
            claimFocus={surfaceFocus === "layout" || surfaceFocus === "frame" ? surfaceFocus : null}
          />
        )}
      />
    );
    return (
      <WorkspaceStripControlsHost value={stripHost}>
        <div
          aria-label="Title bar controls"
          className={sharedTitlebar ? "absolute top-0 right-0" : undefined}
          data-workspace-global-controls={sharedTitlebar || undefined}
        />
        <div
          ref={setStripHost}
          aria-label="Side panel strip"
          className={sharedTitlebar ? "absolute right-0 bottom-0" : undefined}
        />
        {workspace}
      </WorkspaceStripControlsHost>
    );
  }
  const screen = resources.use(
    await render(
      <div
        data-sidebar-state={sharedTitlebar ? "collapsed" : undefined}
        data-tool-sidebar-layout={sharedTitlebar || undefined}
        style={{ display: "flex", width: "min(900px, 100vw)", height: 600, position: "relative" }}
      >
        {sharedTitlebar && (
          <div data-sidebar-control className="absolute top-0 left-0 z-50">
            <TitlebarControls
              compact
              onBackdrop={false}
              collapser={
                <button
                  type="button"
                  data-sidebar="trigger"
                  aria-label="Toggle main sidebar"
                  className="size-7"
                />
              }
              terminalControl={<DropdownTerminalButton />}
              terminalOverflowControl={<DropdownTerminalOverflowItem />}
            />
          </div>
        )}
        <Harness />
      </div>,
    ),
  );
  const selectTab = async (name: string) => {
    const tab = Array.from(document.querySelectorAll<HTMLElement>('[role="tab"]')).find(
      (element) => element.getAttribute("aria-label") === name,
    );
    if (tab && !tab.checkVisibility({ visibilityProperty: true })) {
      const active = tab
        .closest("[data-tile-group]")!
        .querySelector('[role="tab"][aria-selected="true"]')!
        .getAttribute("aria-label");
      await userEvent.click(screen.getByRole("tab", { name: active!, exact: true }));
      await userEvent.click(
        screen
          .getByRole("region", { name: `Tile: ${active}`, exact: true })
          .getByRole("toolbar", { name: /^Move tile:/ }),
        { button: "right" },
      );
      await userEvent.hover(page.getByRole("menuitem", { name: "Switch tab", exact: true }));
      await userEvent.click(page.getByRole("menuitemradio", { name: new RegExp(name + "$") }));
    } else {
      await userEvent.click(screen.getByRole("tab", { name, exact: true }));
    }
  };
  const newTile = async (where: "right" | "below") => {
    const firstTile = screen.getByRole("region", { name: /^Tile:/ }).first();
    await userEvent.click(firstTile.getByRole("tab", { selected: true }));
    await userEvent.click(firstTile.getByRole("toolbar", { name: /^Move tile:/ }), {
      button: "right",
    });
    await userEvent.click(
      page.getByRole("menuitem", {
        name: where === "right" ? /New tile to the right/ : /New tile below/,
      }),
    );
  };
  const layout = () => selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, threadRef);
  const owned = resources.move();
  return {
    screen,
    workspace: <Harness />,
    store,
    threadRef,
    layout,
    selectTab,
    newTile,
    [Symbol.asyncDispose]: () => owned.disposeAsync(),
  };
}

it("keeps conversation and editor contents mounted through grouping, splitting and maximizing", async () => {
  await using fixture = await setup();
  const { screen, store, threadRef, layout, selectTab } = fixture;
  await using settings = new AsyncDisposableStack();
  const duration = getClientSettings().panelAnimationDurationMs;
  settings.defer(() => updateClientSettings({ panelAnimationDurationMs: duration }));
  await updateClientSettings({ panelAnimationDurationMs: 175 });
  using animate = vi.spyOn(Element.prototype, "animate");
  await userEvent.fill(
    screen.getByRole("textbox", { name: "Conversation draft" }),
    "unfinished conversation",
  );
  await selectTab("files");
  await userEvent.fill(
    screen.getByRole("textbox", { name: "Editor files" }),
    "unsaved editor contents",
  );
  const conversation = getTileGroups(layout()).find((group) =>
    group.tabs.includes("conversation"),
  )!;
  store.applyTileAction(threadRef, {
    type: "move",
    tabId: "files",
    targetGroupId: conversation.id,
  });
  await expect
    .element(screen.getByRole("textbox", { name: "Editor files" }))
    .toHaveValue("unsaved editor contents");
  store.applyTileAction(threadRef, {
    type: "split",
    tabId: "files",
    targetGroupId: conversation.id,
    axis: "vertical",
    side: "after",
    groupId: "editor-tile",
    splitId: "editor-split",
  });
  await expect
    .element(screen.getByRole("textbox", { name: "Editor files" }))
    .toHaveValue("unsaved editor contents");
  await expect
    .element(screen.getByRole("textbox", { name: "Conversation draft" }))
    .toHaveValue("unfinished conversation");
  store.applyTileAction(threadRef, { type: "maximize", groupId: "editor-tile" });
  await expect
    .element(screen.getByRole("textbox", { name: "Editor files" }))
    .toHaveValue("unsaved editor contents");
  await userEvent.hover(screen.getByRole("toolbar", { name: /^Move tile:/ }).first());
  await userEvent.click(screen.getByRole("button", { name: "Restore tiles" }));
  expect(layout().maximizedGroupId).toBeNull();
  expect(
    animate.mock.results.some(
      (result) => result.type === "return" && result.value.id === "tile-layout-motion",
    ),
  ).toBe(true);
  await expect
    .element(screen.getByRole("textbox", { name: "Conversation draft" }))
    .toHaveValue("unfinished conversation");
});

it("opens an area in a new tile and in a new tab, and closes an empty tile", async () => {
  await using fixture = await setup();
  const { screen, threadRef, layout, newTile } = fixture;
  await newTile("right");
  await expect.element(screen.getByText("Choose an area", { exact: true })).toBeVisible();
  const chooser = getTileGroups(layout()).find((group) => group.tabs.every(isNewTab))!;
  expect(
    selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      threadRef,
    ).surfaces.filter((surface) => surface.kind === "terminal"),
  ).toHaveLength(0);
  await userEvent.click(screen.getByRole("button", { name: "Terminal", exact: true }));
  expect(getTileGroups(layout()).find((group) => group.id === chooser.id)?.tabs).toContain(
    "terminal:new-terminal",
  );
  const firstTile = screen.getByRole("region", { name: /^Tile:/ }).first();
  await userEvent.click(firstTile.getByRole("tab", { selected: true }));
  await userEvent.click(firstTile.getByRole("button", { name: "New tab", exact: true }));
  await expect.element(screen.getByRole("tab", { name: "New tab", exact: true })).toBeVisible();
  await userEvent.keyboard("t");
  await expect
    .element(screen.getByRole("tab", { name: "New tab", exact: true }))
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("textbox", { name: "Editor terminal:new-terminal" }))
    .toBeVisible();
  await newTile("right");
  await expect.element(screen.getByText("Choose an area", { exact: true })).toBeVisible();
  const empty = getTileGroups(layout()).find((group) => group.tabs.every(isNewTab))!;
  expect(empty).toBeDefined();
  expect(
    selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      threadRef,
    ).surfaces.filter((surface) => surface.kind === "terminal"),
  ).toHaveLength(1);
  await userEvent.click(screen.getByRole("button", { name: "Close empty tile", exact: true }));
  expect(getTileGroups(layout()).some((group) => group.id === empty.id)).toBe(false);
});

it("drags a tab into another tile with its contents, and cycles that tile's tabs by keys", async () => {
  await using fixture = await setup();
  const { screen, store, threadRef, layout, selectTab } = fixture;
  await selectTab("files");
  await userEvent.fill(
    screen.getByRole("textbox", { name: "Editor files" }),
    "unsaved editor contents",
  );
  store.applyTileAction(threadRef, {
    type: "split",
    tabId: "files",
    targetGroupId: "conversation-group",
    axis: "vertical",
    side: "after",
    groupId: "editor-tile",
    splitId: "editor-split",
  });
  // The region supplies coordinates; its floating content and drop overlay receive the drag.
  await userEvent.dragAndDrop(
    screen.getByRole("tab", { name: "files", exact: true }),
    screen.getByRole("region", { name: "Tile: diff", exact: true }),
    { force: true },
  );
  await expect
    .element(screen.getByRole("textbox", { name: "Editor files" }))
    .toHaveValue("unsaved editor contents");
  expect(getTileGroups(layout()).find((group) => group.tabs.includes("files"))?.tabs).toContain(
    "diff",
  );
  const tabGroupId = layout().focusedGroupId;
  await userEvent.keyboard("{Control>}{Tab}{/Control}");
  expect(getTileGroups(layout()).find((group) => group.id === tabGroupId)?.activeTabId).toBe(
    "diff",
  );
  // Focus follows into the shown tab, rather than dropping to the page with the hidden one.
  await vi.waitFor(() =>
    expect(document.activeElement?.getAttribute("data-tile-content")).toBe("diff"),
  );
  await userEvent.keyboard("{Control>}{Shift>}{Tab}{/Shift}{/Control}");
  expect(getTileGroups(layout()).find((group) => group.id === tabGroupId)?.activeTabId).toBe(
    "files",
  );
  await vi.waitFor(() =>
    expect(document.activeElement?.getAttribute("data-tile-content")).toBe("files"),
  );
});

it("drags a whole tile beside another and into its tabs, and closes a tab with the middle button", async () => {
  await using fixture = await setup();
  const { screen, threadRef, layout, selectTab } = fixture;
  await using settings = new AsyncDisposableStack();
  const duration = getClientSettings().panelAnimationDurationMs;
  settings.defer(() => updateClientSettings({ panelAnimationDurationMs: duration }));
  await updateClientSettings({ panelAnimationDurationMs: 175 });
  await selectTab("files");
  await userEvent.fill(
    screen.getByRole("textbox", { name: "Editor files" }),
    "unsaved editor contents",
  );
  await selectTab("Main chat");
  const movedGroup = getTileGroups(layout()).find((group) => group.tabs.includes("files"))!;
  const targetGroup = getTileGroups(layout()).find((group) => group.tabs.includes("conversation"))!;
  await userEvent.dragAndDrop(
    screen.getByRole("button", { name: /Move tile \d+: files/ }),
    screen.getByRole("region", { name: "Tile: Main chat", exact: true }),
    { force: true },
  );
  expect(getTileGroups(layout()).findIndex((group) => group.id === movedGroup.id)).toBeLessThan(
    getTileGroups(layout()).findIndex((group) => group.id === targetGroup.id),
  );
  expect(getTileGroups(layout()).find((group) => group.id === movedGroup.id)?.colorIndex).toBe(
    movedGroup.colorIndex,
  );
  await expect
    .element(screen.getByRole("textbox", { name: "Editor files" }))
    .toHaveValue("unsaved editor contents");
  await vi.waitFor(() =>
    expect(
      document.getAnimations().some((animation) => animation.id === "tile-layout-motion"),
    ).toBe(false),
  );
  await userEvent.dragAndDrop(
    screen.getByRole("button", { name: /Move tile \d+: files/ }),
    screen.getByRole("toolbar", { name: "Move tile: Main chat", exact: true }),
    { force: true },
  );
  expect(getTileGroups(layout()).find((group) => group.tabs.includes("files"))?.tabs).toContain(
    "conversation",
  );
  expect(getTileGroups(layout()).some((group) => group.id === movedGroup.id)).toBe(false);
  // Middle-clicking a tab that doesn't hold focus leaves the caret where the user was typing.
  const elsewhere = document.body.appendChild(document.createElement("input"));
  elsewhere.focus();
  await userEvent.click(screen.getByRole("tab", { name: "files", exact: true }), {
    button: "middle",
  });
  await expect
    .element(screen.getByRole("tab", { name: "files", exact: true }))
    .not.toBeInTheDocument();
  expect(document.activeElement).toBe(elsewhere);
  elsewhere.remove();
  expect(
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef).surfaces.some(
      (surface) => surface.id === "files",
    ),
  ).toBe(false);
});

/** The second scenario of `setup` with notes chosen in a new tile, which then has focus. */
async function setupWithNotes() {
  await using resources = new AsyncDisposableStack();
  const fixture = resources.use(await setup(true));
  const { screen, layout, newTile } = fixture;
  await newTile("right");
  const notesChooser = getTileGroups(layout()).find((group) => group.tabs.every(isNewTab))!;
  await userEvent.click(screen.getByRole("button", { name: "Notes", exact: true }));
  await expect
    .element(screen.getByRole("textbox", { name: "Editor notes", exact: true }))
    .toBeVisible();
  const notesId = getTileGroups(layout()).find((group) => group.id === notesChooser.id)!.tabs[0]!;
  expect(notesId).toMatch(/^notes:/);
  const owned = resources.move();
  return {
    ...fixture,
    notesGroupId: notesChooser.id,
    notesId,
    [Symbol.asyncDispose]: () => owned.disposeAsync(),
  };
}

it("resizes the focused tile by pointer and by keys, and moves focus between tiles", async () => {
  await using fixture = await setupWithNotes();
  const { screen, layout } = fixture;
  const notesRect = screen
    .getByRole("textbox", { name: "Editor notes" })
    .element()
    .getBoundingClientRect();
  window.dispatchEvent(
    new PointerEvent("pointermove", {
      clientX: notesRect.x + notesRect.width / 2,
      clientY: notesRect.y + notesRect.height / 2,
    }),
  );
  const beforeResize = JSON.stringify(layout().root);
  await userEvent.keyboard("{Control>}{Alt>}{r>}");
  await expect.element(screen.getByRole("status", { name: "Resizing focused tile" })).toBeVisible();
  window.dispatchEvent(
    new PointerEvent("pointermove", {
      clientX: notesRect.x + notesRect.width / 2 + 60,
      clientY: notesRect.y + notesRect.height / 2 + 30,
    }),
  );
  expect(JSON.stringify(layout().root)).toBe(beforeResize);
  await userEvent.keyboard("{/r}{/Alt}{/Control}");
  expect(JSON.stringify(layout().root)).not.toBe(beforeResize);
  const committed = JSON.stringify(layout().root);
  await userEvent.keyboard("{Control>}{Alt>}{r>}");
  await expect.element(screen.getByRole("status", { name: "Resizing focused tile" })).toBeVisible();
  await userEvent.keyboard("{ArrowRight}{Escape}{/r}{/Alt}{/Control}");
  expect(JSON.stringify(layout().root)).toBe(committed);
  const focusedBefore = layout().focusedGroupId;
  await userEvent.keyboard("{Control>}{Alt>}h{/Alt}{/Control}");
  expect(layout().focusedGroupId).not.toBe(focusedBefore);
});

it("maximizes a tile, shows another beside it and restores the layout", async () => {
  await using fixture = await setupWithNotes();
  const { screen, store, threadRef, layout, notesGroupId } = fixture;
  store.applyTileAction(threadRef, { type: "focus", groupId: notesGroupId });
  const fullTree = JSON.stringify(layout().root);
  const notesElement = screen.getByRole("textbox", { name: "Editor notes" }).element();
  await userEvent.keyboard("{Control>}{Alt>}f{/Alt}{/Control}");
  expect(layout().maximizedGroupId).toBe(notesGroupId);
  expect(document.querySelectorAll("section.workspace-tile-frame")).toHaveLength(1);
  await userEvent.keyboard("{Control>}{Alt>}f{/Alt}{/Control}");
  await userEvent.click(page.getByRole("menuitem", { name: /terminal$/ }));
  expect(layout().besideGroupId).toBe("terminal-group");
  expect(document.querySelectorAll("section.workspace-tile-frame")).toHaveLength(2);
  // Nothing in the pair lies left of notes, so the move restores the layout to reach the chat.
  store.applyTileAction(threadRef, { type: "focus", groupId: notesGroupId });
  await userEvent.keyboard("{Control>}{Alt>}h{/Alt}{/Control}");
  expect([layout().maximizedGroupId, layout().focusedGroupId]).toEqual([
    null,
    "conversation-group",
  ]);
  store.applyTileAction(threadRef, { type: "focus", groupId: notesGroupId });
  await userEvent.keyboard("{Control>}{Alt>}f{/Alt}{/Control}");
  await userEvent.keyboard("{Control>}{Alt>}f{/Alt}{/Control}");
  await userEvent.click(page.getByRole("menuitem", { name: /terminal$/ }));
  expect(layout().besideGroupId).toBe("terminal-group");
  await userEvent.keyboard("{Control>}{Alt>}s{/Alt}{/Control}");
  expect([layout().maximizedGroupId, layout().besideGroupId]).toEqual([
    "terminal-group",
    notesGroupId,
  ]);
  expect(screen.getByRole("textbox", { name: "Editor notes" }).element()).toBe(notesElement);
  await userEvent.keyboard("{Control>}{Alt>}f{/Alt}{/Control}");
  expect([layout().maximizedGroupId, layout().besideGroupId]).toEqual([null, undefined]);
  await userEvent.click(screen.getByRole("textbox", { name: "Editor notes" }));
  await userEvent.keyboard("{Control>}{Alt>}f{/Alt}{/Control}");
  expect(layout().maximizedGroupId).toBe(notesGroupId);
  await userEvent.hover(screen.getByRole("toolbar", { name: /^Move tile:/ }).first());
  const restoreButton = screen
    .getByRole("button", { name: "Restore tiles", exact: true })
    .element();
  restoreButton.focus();
  await userEvent.keyboard("{Escape}");
  expect(layout().maximizedGroupId).toBeNull();
  await vi.waitFor(() => expect(document.activeElement).not.toBe(restoreButton));
  expect(JSON.stringify(layout().root)).toBe(fullTree);
  expect(document.querySelectorAll("section.workspace-tile-frame")).toHaveLength(3);
});

it("resizes from the menu command and opens independent views of one area", async () => {
  await using fixture = await setupWithNotes();
  const { screen, store, threadRef, layout, newTile, notesGroupId, notesId } = fixture;
  const beforeNativeResize = JSON.stringify(layout().root);
  dispatchMenuAction("workspace.tile.resize");
  await expect.element(screen.getByRole("status", { name: "Resizing focused tile" })).toBeVisible();
  await userEvent.keyboard("{Control>}{Alt>}{ArrowLeft}");
  await expect.element(screen.getByRole("status", { name: "Resizing focused tile" })).toBeVisible();
  window.dispatchEvent(
    new KeyboardEvent("keyup", { key: "r", code: "KeyR", ctrlKey: true, altKey: true }),
  );
  await userEvent.keyboard("{/Alt}{/Control}");
  expect(JSON.stringify(layout().root)).not.toBe(beforeNativeResize);
  await newTile("below");
  const secondNotesGroup = getTileGroups(layout()).find((group) => group.tabs.every(isNewTab))!;
  await userEvent.click(screen.getByRole("button", { name: "Notes", exact: true }));
  expect(
    selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      threadRef,
    ).surfaces.filter((surface) => surface.kind === "notes"),
  ).toHaveLength(2);
  const secondNotesId = getTileGroups(layout()).find((group) => group.id === secondNotesGroup.id)!
    .tabs[0]!;
  expect(secondNotesId).not.toBe(notesId);
  expect(getTileGroups(layout()).find((group) => group.id === notesGroupId)?.tabs).toContain(
    notesId,
  );
  store.applyTileAction(threadRef, { type: "focus", groupId: secondNotesGroup.id });
  await userEvent.keyboard("{Control>}{Alt>}.{/Alt}{/Control}");
  await userEvent.click(page.getByRole("menuitem", { name: /^Close tab/ }));
  expect(
    selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      threadRef,
    ).surfaces.filter((surface) => surface.kind === "notes"),
  ).toHaveLength(1);
});

it("moves and resizes floating tiles without docking", async () => {
  await using fixture = await setup(true);
  const { screen, layout } = fixture;
  await userEvent.hover(screen.getByRole("toolbar", { name: "Move tile: terminal", exact: true }));
  await userEvent.click(
    screen
      .getByRole("region", { name: "Tile: terminal", exact: true })
      .getByRole("button", { name: "Float tile", exact: true }),
  );
  const floated = getTileGroups(layout()).find((group) => group.id === "terminal-group")!;
  expect(floated.floating).toBeDefined();
  const titlebar = screen.getByRole("toolbar", { name: "Move tile: terminal", exact: true });
  const target = screen.getByRole("region", { name: "Tile: Main chat", exact: true });
  const targetRect = target.element().getBoundingClientRect();
  const barRect = titlebar.element().getBoundingClientRect();
  // Over another tile's edge, where the old snapping would have docked it.
  await userEvent.dragAndDrop(titlebar, target, {
    sourcePosition: { x: 4, y: barRect.height / 2 },
    targetPosition: { x: 4, y: targetRect.height / 2 },
    force: true,
  });
  const moved = getTileGroups(layout()).find((group) => group.id === "terminal-group")!;
  expect(moved.floating).toBeDefined();
  expect(moved.floating!.x).not.toBe(floated.floating!.x);
  const corner = screen.getByRole("separator", {
    name: "Resize floating terminal bottom right",
    exact: true,
  });
  await userEvent.dragAndDrop(corner, target, { targetPosition: { x: 10, y: 10 }, force: true });
  const resized = getTileGroups(layout()).find((group) => group.id === "terminal-group")!;
  expect(resized.floating!.width).not.toBe(moved.floating!.width);
  await userEvent.hover(titlebar);
  await userEvent.click(
    screen
      .getByRole("region", { name: "Tile: terminal", exact: true })
      .getByRole("toolbar", { name: /^Move tile:/ }),
    { button: "right" },
  );
  await userEvent.click(page.getByRole("menuitem", { name: /Dock tile/ }));
  await vi.waitFor(() =>
    expect(
      getTileGroups(layout()).find((group) => group.id === "terminal-group")?.lastFloating,
    ).toEqual(resized.floating),
  );
});

it("drives the empty chooser by keys", async () => {
  await using fixture = await setup(true);
  const { screen, store, threadRef, layout } = fixture;
  store.applyTileAction(threadRef, {
    type: "new-group",
    targetGroupId: "terminal-group",
    axis: "vertical",
    side: "after",
    groupId: "chooser",
    splitId: "chooser-split",
  });
  const mainChat = screen.getByRole("button", { name: "Main chat", exact: true });
  await expect.element(mainChat).toBeVisible();
  // Main chat opens in one tile at a time; choosing it here shows where it is.
  await expect.element(mainChat).toHaveAttribute("aria-disabled", "true");
  await userEvent.click(screen.getByRole("tab", { name: "terminal", exact: true }));
  await userEvent.keyboard("n");
  expect(getTileGroups(layout()).find((group) => group.id === "chooser")?.tabs).toEqual([
    newTabId("chooser"),
  ]);
  await userEvent.click(screen.getByRole("tab", { name: "New tab", exact: true }));
  await userEvent.click(
    screen
      .getByRole("region", { name: "Tile: New tab", exact: true })
      .getByRole("button", { name: "New tab", exact: true }),
  );
  await userEvent.keyboard("{Control>}{Alt>}o{/Alt}{/Control}");
  const blanks = getTileGroups(layout()).find((group) => group.id === "chooser")!.tabs;
  expect(blanks).toHaveLength(3);
  expect(new Set(blanks).size).toBe(3);
  for (const tabId of blanks.slice(1))
    store.applyTileAction(threadRef, { type: "close-tab", tabId });
  await userEvent.click(screen.getByText("Choose an area", { exact: true }));
  await userEvent.keyboard("c");
  expect(layout().focusedGroupId).toBe(
    getTileGroups(layout()).find((group) => group.tabs.includes("conversation"))?.id,
  );
  expect(getTileGroups(layout()).find((group) => group.id === "chooser")?.tabs).toEqual([
    newTabId("chooser"),
  ]);
  await userEvent.click(screen.getByText("Choose an area", { exact: true }));
  await userEvent.keyboard("{ArrowRight}{ArrowLeft}n");
  const chosen = getTileGroups(layout()).find((group) => group.id === "chooser")!.tabs[0]!;
  expect(chosen).toMatch(/^notes:/);
  // The chooser unmounts; focus moves into the chosen area rather than dropping to the page.
  await vi.waitFor(() =>
    expect(document.activeElement?.getAttribute("data-tile-content")).toBe(chosen),
  );
});

it("closes the empty chooser with Escape, and presses the choice that Tab reached", async () => {
  await using fixture = await setup(true, false, false, [], false, "activate");
  const { screen, store, threadRef, layout } = fixture;
  store.applyTileAction(threadRef, {
    type: "new-group",
    targetGroupId: "terminal-group",
    axis: "vertical",
    side: "after",
    groupId: "escaped",
    splitId: "escaped-split",
  });
  await expect.element(screen.getByText("Choose an area", { exact: true })).toBeVisible();
  await userEvent.click(screen.getByText("Choose an area", { exact: true }));
  await userEvent.keyboard("{Escape}");
  expect(getTileGroups(layout()).some((group) => group.id === "escaped")).toBe(false);
  // Back where the reader was before, not in the first tile.
  await expect
    .element(screen.getByRole("textbox", { name: "Editor terminal:new-terminal" }))
    .toHaveFocus();
  store.applyTileAction(threadRef, {
    type: "new-group",
    targetGroupId: "terminal-group",
    axis: "vertical",
    side: "after",
    groupId: "tabbed",
    splitId: "tabbed-split",
  });
  await userEvent.click(screen.getByText("Choose an area", { exact: true }));
  // Main chat is highlighted, but Enter on a Tabbed-to choice presses that choice.
  await userEvent.keyboard("{Tab}{Tab}{Tab}{Tab}{Tab}");
  await expect.element(screen.getByRole("button", { name: "Notes", exact: true })).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  expect(getTileGroups(layout()).find((group) => group.id === "tabbed")?.tabs[0]).toMatch(
    /^notes:/,
  );
  expect(getTileGroups(layout()).find((group) => group.tabs.includes("conversation"))?.id).toBe(
    "conversation-group",
  );
});

it("closes a tile with all its tabs without asking", async () => {
  await using fixture = await setup(true);
  const { screen, store, threadRef, layout } = fixture;
  store.applyTileAction(threadRef, {
    type: "move",
    tabId: "terminal:new-terminal",
    targetGroupId: "conversation-group",
  });
  await userEvent.hover(screen.getByRole("toolbar", { name: "Move tile: terminal", exact: true }));
  await userEvent.click(
    screen
      .getByRole("region", { name: "Tile: terminal", exact: true })
      .getByRole("button", { name: "Close tile", exact: true }),
  );
  await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
  expect(getTileGroups(layout()).some((group) => group.tabs.includes("conversation"))).toBe(false);
  expect(
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef).surfaces.map(
      (surface) => surface.id,
    ),
  ).not.toContain("terminal:new-terminal");
});

it("lays out a new draft from the default layout, filling placeholders with fresh surfaces", async () => {
  await using fixture = await setup(false, true);
  const tabs = () => getTileGroups(fixture.layout()).map((group) => group.tabs);
  await vi.waitFor(() =>
    expect(tabs()).toEqual([
      ["conversation"],
      [expect.stringMatching(/^notes/)],
      ["terminal:new-terminal"],
    ]),
  );
  expect(fixture.layout().pendingAreas).toBeUndefined();
  // A thread that already has panels keeps its arrangement.
  fixture.store.applyTileAction(fixture.threadRef, {
    type: "move",
    tabId: "terminal:new-terminal",
    targetGroupId: getTileGroups(fixture.layout())[0]!.id,
  });
  const arranged = tabs();
  fixture.store.applySavedTileLayout(fixture.threadRef, DEFAULT_TILE_LAYOUTS[0]!.root, true);
  expect(tabs()).toEqual(arranged);
});

it("themes an individual tile from its context menu and restores inheritance", async () => {
  await using fixture = await setup(true);
  const { screen, threadRef } = fixture;
  using storage = new DisposableStack();
  const key = `weave:tile-themes:${threadRef.environmentId}:${threadRef.threadId}`;
  const tabThemeKey = `weave:tab-themes:${threadRef.environmentId}:${threadRef.threadId}`;
  const tabNameKey = `weave:tab-names:${threadRef.environmentId}:${threadRef.threadId}`;
  const rulesKey = "weave:terminal-theme-rules";
  const matchKey = terminalThemeMatchKey(
    threadRef.environmentId,
    threadRef.threadId,
    "new-terminal",
  );
  storage.defer(() => {
    localStorage.removeItem(key);
    localStorage.removeItem(tabThemeKey);
    localStorage.removeItem(tabNameKey);
    localStorage.removeItem(rulesKey);
    clearTerminalThemeMatch(matchKey);
  });
  const tile = screen.getByRole("region", { name: "Tile: terminal", exact: true });
  const titlebar = tile.getByRole("toolbar", { name: /^Move tile:/ });
  const content = document.querySelector('[data-tile-content="terminal:new-terminal"]')!;
  await titlebar.click({ button: "right" });
  const iconRow = document.querySelector("[data-tile-menu-icon-row]")!;
  expect(
    Array.from(iconRow.querySelectorAll('[role="menuitem"]'), (el) =>
      el.getAttribute("aria-label"),
    ),
  ).toEqual([
    "New tab",
    "New tile to the right",
    "New tile below",
    "Float tile",
    "Maximize tile",
    "Minimize tile",
    "Close all tabs in tile",
  ]);
  const textItems = Array.from(
    document.querySelectorAll('[data-slot="menu-popup"] [role="menuitem"]'),
  )
    .filter((el) => !iconRow.contains(el))
    .map((el) => el.textContent?.trim());
  expect(textItems.slice(0, 3)).toEqual(["Rename tab", "Tab theme", "Tile theme"]);
  await userEvent.hover(page.getByRole("menuitem", { name: "Tile theme", exact: true }));
  await page.getByRole("menuitemradio", { name: "Dracula", exact: true }).click();
  await expect.element(tile).toHaveAttribute("data-tile-theme", "dracula");
  expect(content).toHaveAttribute("data-tile-theme", "dracula");
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ "terminal-group": "dracula" });
  expect(document.querySelectorAll("[data-tile-group][data-tile-theme]")).toHaveLength(1);

  // Per-tab theme overrides the tile theme and falls back to the tile theme when cleared.
  await userEvent.hover(page.getByRole("menuitem", { name: "Tab theme", exact: true }));
  await expect
    .element(page.getByRole("menuitemradio", { name: "Use tile theme", exact: true }))
    .toBeVisible();
  await page.getByRole("menuitemradio", { name: "Tokyo Night", exact: true }).click();
  await expect.element(tile).toHaveAttribute("data-tile-theme", "tokyo-night");
  expect(JSON.parse(localStorage.getItem(tabThemeKey)!)).toEqual({
    "terminal:new-terminal": "tokyo-night",
  });
  await page.getByRole("menuitemradio", { name: "Use tile theme", exact: true }).click();
  await expect.element(tile).toHaveAttribute("data-tile-theme", "dracula");

  // A matched terminal theme rule swaps the theme directly (no tint filter) and clears on manual change.
  localStorage.setItem(
    rulesKey,
    JSON.stringify([
      { id: "prod", pattern: "^ssh prod$", themeId: "tokyo-night", accent: "#e24b4b" },
    ]),
  );
  window.dispatchEvent(
    new CustomEvent("weave:local_storage_change", { detail: { key: rulesKey } }),
  );
  setTerminalThemeMatch(matchKey, "prod");
  await expect.element(tile).toHaveAttribute("data-tile-theme", "tokyo-night");
  expect(content).not.toHaveAttribute(
    "data-tile-terminal-palette",
    expect.stringContaining("#e24b4b"),
  );

  await page.getByRole("menuitemradio", { name: "Use tile theme", exact: true }).click();
  await expect.element(tile).toHaveAttribute("data-tile-theme", "dracula");
  expect(useTerminalThemeMatches.getState()[matchKey]).toBeUndefined();

  await userEvent.hover(page.getByRole("menuitem", { name: "Tile theme", exact: true }));
  await expect
    .element(page.getByRole("menuitemradio", { name: "Use workspace theme", exact: true }))
    .toBeVisible();
  await page.getByRole("menuitemradio", { name: "Use workspace theme", exact: true }).click();
  await expect.element(tile).not.toHaveAttribute("data-tile-theme");
  expect(content).not.toHaveAttribute("data-tile-theme");
  await userEvent.keyboard("{Escape}{Escape}");

  // Renaming a tab works via right-click context menu (anchored near the cursor) and via double-clicking the tab name.
  const tab = tile.getByRole("tab", { name: "terminal", exact: true });
  const tabRect = tab.element().getBoundingClientRect();
  await tab.click({ button: "right" });
  const popupRect = document.querySelector('[data-slot="menu-popup"]')!.getBoundingClientRect();
  expect(Math.abs(popupRect.left - (tabRect.left + tabRect.width / 2))).toBeLessThan(80);
  await page.getByRole("menuitem", { name: "Rename tab", exact: true }).click();
  const renameInput = page.getByRole("textbox", { name: "Tab name", exact: true });
  await expect.element(renameInput).toBeVisible();
  await userEvent.keyboard("Production{Enter}");
  await expect.element(screen.getByRole("tab", { name: "Production", exact: true })).toBeVisible();
  expect(JSON.parse(localStorage.getItem(tabNameKey)!)).toEqual({
    "terminal:new-terminal": "Production",
  });

  await screen.getByRole("tab", { name: "Production", exact: true }).dblClick();
  const renameAgain = page.getByRole("textbox", { name: "Tab name", exact: true });
  await expect.element(renameAgain).toBeVisible();
  await userEvent.keyboard("Staging{Enter}");
  await expect.element(screen.getByRole("tab", { name: "Staging", exact: true })).toBeVisible();
});

it("drags a divider junction to resize rows and columns together", async () => {
  await using fixture = await setup(true);
  const { screen, newTile } = fixture;
  await newTile("below");
  const junction = await vi.waitFor(() => {
    const element = document.querySelector<HTMLElement>("[data-tile-resize-junction]");
    expect(element).not.toBeNull();
    return element!;
  });
  const canvas = junction.parentElement!;
  using capture = vi.spyOn(canvas, "setPointerCapture").mockImplementation(() => {});
  const corners = [...junction.querySelectorAll("[data-resize-corner]")];
  expect(corners.map((corner) => corner.getAttribute("data-resize-corner"))).toEqual([
    "bottom-right",
    "top-right",
  ]);
  expect(corners.map((corner) => getComputedStyle(corner).cursor)).toEqual([
    "nwse-resize",
    "nesw-resize",
  ]);
  const bounds = junction.getBoundingClientRect();
  const start = {
    clientX: bounds.left + bounds.width / 2 - 13,
    clientY: bounds.top + bounds.height / 2 + 2,
  };
  expect(document.elementFromPoint(start.clientX, start.clientY)).toBe(corners[1]);
  const canvasBounds = canvas.getBoundingClientRect();
  const end = {
    clientX: start.clientX + canvasBounds.width * 0.08,
    clientY: start.clientY + canvasBounds.height * 0.08,
  };
  const pointer = (type: string, point: typeof start, target: Element = canvas) =>
    target.dispatchEvent(new PointerEvent(type, { ...point, bubbles: true, pointerId: 1 }));
  const separators = () =>
    [
      screen.getByRole("separator", { name: "Resize columns" }).element(),
      screen.getByRole("separator", { name: "Resize rows" }).element(),
    ].map((separator) => Number(separator.getAttribute("aria-valuenow")));

  const before = separators();
  pointer("pointerdown", start, corners[1]);
  expect(canvas.style.cursor).toBe("nesw-resize");
  pointer("pointermove", end);
  await vi.waitFor(() => expect(separators()).toEqual(before.map((ratio) => ratio + 8)));
  pointer("pointerup", end);
  await vi.waitFor(() => expect(separators()).toEqual(before.map((ratio) => ratio + 8)));
  const root = fixture.layout().root;
  expect(root.kind).toBe("split");
  if (root.kind !== "split") throw new Error("Expected a column split");
  expect(root.ratio).toBeCloseTo((before[0]! + 8) / 100);
  const rows = [root.first, root.second].find((node) => node.kind === "split");
  expect(rows?.ratio).toBeCloseTo((before[1]! + 8) / 100);
  expect(capture).toHaveBeenCalledWith(1);
});

it.each([
  { direction: "rows", shared: false },
  { direction: "columns", shared: false },
  { direction: "rows", shared: true },
  { direction: "columns", shared: true },
  { direction: "columns", shared: true, nested: true },
])(
  "resizes one $direction edge and joins the aligned edges with Shift (shared: $shared, nested: $nested)",
  async ({ direction, shared, nested }) => {
    await using fixture = await setup(true);
    const { screen, store, threadRef, newTile } = fixture;
    const columns = direction === "columns";
    const stacked = columns !== shared;
    if (stacked) {
      store.applyTileAction(threadRef, {
        type: "dock-group",
        groupId: "terminal-group",
        targetGroupId: "conversation-group",
        axis: "vertical",
        side: "after",
        splitId: "workspace-rows",
      });
    }
    await newTile(stacked ? "right" : "below");
    store.applyTileAction(threadRef, {
      type: "new-group",
      targetGroupId: "terminal-group",
      axis: stacked ? "horizontal" : "vertical",
      side: "after",
      groupId: "opposite-corner",
      splitId: "opposite-split",
    });
    if (nested) {
      store.applyTileAction(threadRef, {
        type: "dock-group",
        groupId: "opposite-corner",
        targetGroupId: "terminal-group",
        axis: "vertical",
        side: "after",
        splitId: "bottom-row",
      });
      store.applyTileAction(threadRef, {
        type: "new-group",
        targetGroupId: "terminal-group",
        axis: "vertical",
        side: "before",
        groupId: "extra-row",
        splitId: "top-rows",
      });
      store.applyTileAction(threadRef, {
        type: "dock-group",
        groupId: "opposite-corner",
        targetGroupId: "extra-row",
        axis: "vertical",
        side: "after",
        splitId: "nested-row",
      });
      store.applyTileAction(threadRef, { type: "resize", splitId: "top-rows", ratio: 0.75 });
      store.applyTileAction(threadRef, { type: "resize", splitId: "nested-row", ratio: 2 / 3 });
    }
    const edges = screen.getByRole("separator", { name: `Resize ${direction}`, exact: true });
    await vi.waitFor(() => expect(edges.elements()).toHaveLength(shared ? 1 : 2));
    const firstEdge = edges.first();
    const edge = firstEdge.element();
    const canvas = edge.parentElement!;
    using _capture = vi.spyOn(canvas, "setPointerCapture").mockImplementation(() => {});
    const { x, y, width, height } = edge.getBoundingClientRect();
    const canvasBounds = canvas.getBoundingClientRect();
    const length = columns ? canvasBounds.width : canvasBounds.height;
    const pointer = (type: string, target: Element, fraction: number, shiftKey = false) =>
      target.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          pointerId: 1,
          clientX: x + width / 2 + (columns ? fraction * length : -width / 4),
          clientY: y + height / 2 + (columns ? -height / 4 : fraction * length),
          shiftKey,
        }),
      );
    const values = () => edges.elements().map((item) => Number(item.getAttribute("aria-valuenow")));
    const highlighted = () =>
      edges.elements().map((item) => item.hasAttribute("data-resize-highlighted"));

    if (shared) {
      expect(edge.getAttribute("aria-description")).toMatch(/Hold Shift/);
    }

    if (!nested) {
      const visibleStrokes = () =>
        edges.elements().flatMap((item) => {
          const stroke = item.firstElementChild!;
          if (getComputedStyle(stroke).opacity === "0") return [];
          const bounds = stroke.getBoundingClientRect();
          const start = columns ? bounds.top - canvasBounds.top : bounds.left - canvasBounds.left;
          const extent = columns ? canvasBounds.height : canvasBounds.width;
          const size = columns ? bounds.height : bounds.width;
          return [
            [Math.round((start / extent) * 100), Math.round(((start + size) / extent) * 100)],
          ];
        });
      const hoverAt = (fraction: number) =>
        firstEdge.hover({
          position: {
            x: width * (columns ? 0.5 : fraction),
            y: height * (columns ? fraction : 0.5),
          },
        });
      await hoverAt(0.25);
      await vi.waitFor(() => expect(visibleStrokes()).toEqual([[0, 50]]));
      await userEvent.keyboard("{Shift>}");
      await vi.waitFor(() =>
        expect(visibleStrokes()).toEqual(
          shared
            ? [[0, 100]]
            : [
                [0, 50],
                [50, 100],
              ],
        ),
      );
      await userEvent.keyboard("{/Shift}");
      await vi.waitFor(() => expect(visibleStrokes()).toEqual([[0, 50]]));
      if (shared) {
        pointer("pointermove", edge, 0, true);
        await vi.waitFor(() => expect(visibleStrokes()).toEqual([[0, 100]]));
        pointer("pointermove", edge, 0);
        await vi.waitFor(() => expect(visibleStrokes()).toEqual([[0, 50]]));
        await hoverAt(0.75);
        await vi.waitFor(() => expect(visibleStrokes()).toEqual([[50, 100]]));
      }
      await firstEdge.unhover();
    }

    pointer("pointerdown", edge, 0);
    await vi.waitFor(() => expect(getComputedStyle(edge.firstElementChild!).opacity).toBe("0.4"));
    pointer("pointermove", canvas, 0.05);
    await vi.waitFor(() => expect(values()).toEqual([55, 50]));
    await userEvent.keyboard("{Shift>}");
    await vi.waitFor(() => expect(highlighted()).toEqual([true, true]));
    expect(values()).toEqual([55, 55]);
    pointer("pointermove", canvas, 0.1, true);
    await vi.waitFor(() => expect(values()).toEqual([60, 60]));
    await userEvent.keyboard("{/Shift}");
    await vi.waitFor(() => expect(highlighted()).toEqual([true, false]));
    pointer("pointermove", canvas, 0.13);
    pointer("pointerup", canvas, 0.13);
    await vi.waitFor(() => expect(values()).toEqual([63, 60]));
  },
);

it("turns a modified wheel sequence into one pinch for the tile under the pointer", async () => {
  await using fixture = await setup(true);
  const tile = fixture.screen
    .getByRole("region", { name: "Tile: terminal", exact: true })
    .element();
  const root = tile.parentElement!;
  const pinch = vi.fn(() => true);
  using _binding = { [Symbol.dispose]: bindTilePinch(root, pinch) };
  const wheel = (deltaY: number, time: number, ctrlKey: boolean) => {
    const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY, ctrlKey });
    Object.defineProperty(event, "timeStamp", { value: time });
    tile.dispatchEvent(event);
    return event.defaultPrevented;
  };

  expect(wheel(-40, 0, false)).toBe(false);
  expect(wheel(-12, 10, true)).toBe(true);
  expect(wheel(-18, 20, true)).toBe(true);
  expect(wheel(-40, 30, true)).toBe(true);
  expect(wheel(40, 400, true)).toBe(true);
  expect(pinch.mock.calls).toEqual([
    ["terminal-group", "in", false],
    ["terminal-group", "in", true],
    ["terminal-group", "out", true],
  ]);
});

it("shows tile actions on the hovered tile", async () => {
  await using fixture = await setup(true);
  const { screen } = fixture;
  const chat = screen.getByRole("region", { name: "Tile: Main chat", exact: true });
  const terminal = screen.getByRole("region", { name: "Tile: terminal", exact: true });
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  const actions = (tile: typeof chat) =>
    tile.getByRole("button", { name: "Minimize tile", exact: true });
  await userEvent.hover(screen.getByRole("textbox", { name: "Conversation draft" }));
  await expect.element(actions(chat)).toBeVisible();
  await expect.element(actions(terminal)).not.toBeInTheDocument();
  await userEvent.hover(screen.getByRole("textbox", { name: "Editor terminal:new-terminal" }));
  await expect.element(actions(terminal)).toBeVisible();
  await expect.element(actions(chat)).not.toBeInTheDocument();
  await userEvent.hover(screen.getByRole("textbox", { name: "Conversation draft" }));
  await expect.element(actions(terminal)).not.toBeInTheDocument();
  await expect.element(actions(chat)).toBeVisible();
  await expect.element(chat.getByRole("tab", { selected: true })).toBeVisible();
});

it("minimizes multiple tiles into one stack and restores their contents", async () => {
  await using fixture = await setup(true);
  const { screen, newTile } = fixture;
  await using settings = new AsyncDisposableStack();
  const duration = getClientSettings().panelAnimationDurationMs;
  settings.defer(() => updateClientSettings({ panelAnimationDurationMs: duration }));
  await updateClientSettings({ panelAnimationDurationMs: 175 });
  using animate = vi.spyOn(Element.prototype, "animate");
  const terminal = screen.getByRole("textbox", { name: "Editor terminal:new-terminal" });
  const tile = (name: string) => screen.getByRole("region", { name: `Tile: ${name}`, exact: true });
  const minimize = async (name: string) => {
    await userEvent.click(tile(name).getByRole("tab", { selected: true }));
    await userEvent.click(tile(name).getByRole("button", { name: "Minimize tile", exact: true }));
    await expect.element(tile(name)).not.toBeInTheDocument();
  };

  await userEvent.fill(terminal, "unfinished terminal input");
  await newTile("below");
  await userEvent.click(tile("terminal").getByRole("tab", { selected: true }));
  await expect
    .element(tile("terminal").getByRole("button", { name: "Minimize tile", exact: true }))
    .toBeVisible();
  await userEvent.click(tile("terminal").getByRole("button", { name: "Float tile", exact: true }));
  await minimize("terminal");
  expect(animate.mock.results.some((result) => result.value?.id === "tile-minimize-motion")).toBe(
    true,
  );
  await minimize("New tab");
  const stack = (count: number) =>
    screen.getByRole("button", { name: `Minimized tiles (${count})` });
  await userEvent.click(stack(2));
  await userEvent.click(page.getByRole("menuitem", { name: "Restore tile: terminal" }));
  await expect.element(terminal).toHaveValue("unfinished terminal input");
  expect(animate.mock.results.some((result) => result.value?.id === "tile-restore-motion")).toBe(
    true,
  );
  await expect.element(stack(1)).toBeVisible();

  await minimize("terminal");
  await userEvent.click(stack(2));
  await userEvent.click(page.getByRole("menuitem", { name: "Restore all tiles" }));
  await expect.element(tile("New tab")).toBeVisible();
  await expect.element(terminal).toHaveValue("unfinished terminal input");
  await expect.element(stack(2)).not.toBeInTheDocument();
});

it("keeps the focused tile and its editors when the window becomes narrow", async () => {
  await using fixture = await setup(true);
  const { screen, store, threadRef, layout } = fixture;
  await userEvent.fill(screen.getByRole("textbox", { name: "Conversation draft" }), "chat draft");
  await userEvent.fill(
    screen.getByRole("textbox", { name: "Editor terminal:new-terminal" }),
    "terminal draft",
  );
  store.applyTileAction(threadRef, { type: "focus", groupId: "terminal-group" });
  const tree = JSON.stringify(layout().root);
  await page.viewport(390, 800);
  await vi.waitFor(() =>
    expect(document.querySelectorAll("section.workspace-tile-frame")).toHaveLength(1),
  );
  await expect
    .element(screen.getByRole("textbox", { name: "Editor terminal:new-terminal" }))
    .toHaveValue("terminal draft");
  expect(
    document.querySelector("[data-thread-tiling]")!.getBoundingClientRect().width,
  ).toBeLessThanOrEqual(390);
  await userEvent.hover(screen.getByRole("toolbar", { name: /^Move tile:/ }).first());
  await userEvent.click(screen.getByRole("button", { name: "Tile actions", exact: true }));
  const actions = page.getByRole("menu");
  await expect.element(actions).toBeVisible();
  await expect
    .element(page.getByRole("menuitem", { name: /Maximize tile/ }))
    .not.toBeInTheDocument();
  await expect.element(page.getByRole("menuitem", { name: /Float tile/ })).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await expect.element(actions).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Switch tile", exact: true }));
  await userEvent.click(page.getByRole("menuitem", { name: "1: Main chat", exact: true }));
  await expect
    .element(screen.getByRole("textbox", { name: "Conversation draft" }))
    .toHaveValue("chat draft");
  await userEvent.keyboard("{Control>}{Alt>}l{/Alt}{/Control}");
  await expect
    .element(screen.getByRole("textbox", { name: "Editor terminal:new-terminal" }))
    .toHaveValue("terminal draft");
  await page.viewport(700, 800);
  await userEvent.click(screen.getByRole("button", { name: "Previous tile", exact: true }));
  await expect
    .element(screen.getByRole("textbox", { name: "Conversation draft" }))
    .toHaveValue("chat draft");
  await userEvent.click(screen.getByRole("button", { name: "Next tile", exact: true }));
  await expect
    .element(screen.getByRole("textbox", { name: "Editor terminal:new-terminal" }))
    .toHaveValue("terminal draft");
  await page.viewport(1100, 800);
  await vi.waitFor(() =>
    expect(document.querySelectorAll("section.workspace-tile-frame")).toHaveLength(2),
  );
  expect(JSON.stringify(layout().root)).toBe(tree);
  await expect
    .element(screen.getByRole("textbox", { name: "Conversation draft" }))
    .toHaveValue("chat draft");
});

type Fixture = Awaited<ReturnType<typeof setup>>;
/** Main chat, diff and notes, then an active New tab, in the left of two side-by-side tiles. */
function fourTabTile({ store, threadRef, layout }: Fixture) {
  store.add(threadRef, "notes");
  const notes = getTileGroups(layout())
    .flatMap((group) => group.tabs)
    .find((tabId) => tabId.startsWith("notes"))!;
  store.applyTileAction(threadRef, {
    type: "move",
    tabId: notes,
    targetGroupId: "conversation-group",
  });
  store.applyTileAction(threadRef, {
    type: "new-tab",
    groupId: "conversation-group",
    tabId: newTabId("last"),
  });
  const tile = () => document.querySelector<HTMLElement>('[data-tile-group="conversation-group"]')!;
  return {
    notes,
    tile,
    shownTabs: () =>
      [...tile().querySelectorAll<HTMLElement>('[role="tab"]')]
        .filter((tab) => tab.checkVisibility({ visibilityProperty: true }))
        .map((tab) => tab.getAttribute("aria-label")),
    shown: (label: string) =>
      tile()
        .querySelector<HTMLElement>(`[aria-label="${label}"]`)
        ?.checkVisibility({ visibilityProperty: true }) ?? false,
    tabFit: (tabId: string) =>
      tile().querySelector<HTMLElement>(`[data-fit-tab="${tabId}"]`)?.dataset.fit,
    resize: (ratio: number) =>
      store.applyTileAction(threadRef, { type: "resize", splitId: "terminal-split", ratio }),
  };
}

it("folds the command palette and history first, then the remaining window actions", async () => {
  using spacing = new DisposableStack();
  const previous = localStorage.getItem("weave:comfy-tile-spacing");
  localStorage.setItem("weave:comfy-tile-spacing", "false");
  spacing.defer(() => {
    if (previous === null) localStorage.removeItem("weave:comfy-tile-spacing");
    else localStorage.setItem("weave:comfy-tile-spacing", previous);
  });
  await using fixture = await setup(true, false, false, [], true);
  const { screen, store, threadRef } = fixture;
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  const menu = button("Window controls");
  const stage = () =>
    document.querySelector("[data-window-navigation]")?.getAttribute("data-window-navigation");
  const resize = (ratio: number) =>
    store.applyTileAction(threadRef, { type: "resize", splitId: "terminal-split", ratio });

  const shell = screen.container.querySelector<HTMLElement>("[data-sidebar-state]")!;
  shell.dataset.sidebarState = "expanded";
  resize(0.5);
  await expect.element(button("Recent Threads")).toBeVisible();
  resize(0.217);
  // Pairing, the palette and history fold together, so the first fold is two steps in.
  await vi.waitFor(() => expect(stage()).toBe("2"));
  await expect.element(menu).toBeVisible();
  await menu.click({ timeout: 1500 });
  await expect.element(page.getByRole("menuitem", { name: "Command palette" })).toBeVisible();
  await expect.element(button("Command palette")).not.toBeInTheDocument();
  await expect.element(button("Recent Threads")).not.toBeInTheDocument();
  await expect.element(page.getByRole("menuitem", { name: "Recent Threads" })).toBeVisible();
  await expect.element(page.getByRole("menuitem", { name: "Go back" })).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");

  resize(0.1);
  await vi.waitFor(() => expect(stage()).toBe("6"));
  await expect.element(button("Toggle main sidebar")).toBeVisible();
  await expect.element(menu).toBeVisible();
  await menu.click({ timeout: 1500 });
  for (const name of [
    "Go back",
    "Go forward",
    "Recent Threads",
    "Command palette",
    "Pair a device or add a computer",
    /Drop-down terminal/,
  ]) {
    await expect.element(page.getByRole("menuitem", { name })).toBeVisible();
  }
  await page.getByRole("menuitem", { name: "Recent Threads" }).click();
  const history = page.getByRole("dialog", { name: "Recent Threads" });
  await expect.element(history.getByRole("heading", { name: "Recent Threads" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(history).not.toBeInTheDocument();
  await menu.click({ timeout: 1500 });
  try {
    await page.getByRole("menuitem", { name: /Drop-down terminal/ }).click({ timeout: 1500 });
    await vi.waitFor(() => expect(useDropdownTerminalStore.getState().open).toBe(true));
  } finally {
    useDropdownTerminalStore.getState().close();
  }

  resize(0.5);
  await expect.element(button("Recent Threads")).toBeVisible();
  await expect.element(menu).not.toBeInTheDocument();

  shell.style.paddingLeft = "145px";
  await vi.waitFor(() => expect(stage()).toBe("3"));
  await expect.element(button("Recent Threads")).not.toBeInTheDocument();
  shell.style.paddingLeft = "75px";
  await vi.waitFor(() => expect(stage()).toBe("6"));
  await expect.element(button("Toggle main sidebar")).toBeVisible();
});

it("keeps the active tab through overflow and leaves only the menu at the narrowest width", async () => {
  await using fixture = await setup(true);
  const { screen, layout } = fixture;
  const { tile, shownTabs, shown, resize } = fourTabTile(fixture);

  resize(0.9);
  await userEvent.hover(screen.getByRole("toolbar", { name: "Move tile: New tab", exact: true }));
  await vi.waitFor(() => expect(shownTabs()).toEqual(["Main chat", "diff", "notes", "New tab"]));
  const tab = screen.getByRole("tab", { name: "Main chat", exact: true });
  const tabFrame = tab.element().parentElement!;
  const beforeHover = tabFrame.getBoundingClientRect().width;
  await userEvent.hover(tab);
  await expect
    .element(screen.getByRole("button", { name: "Close Main chat", exact: true }))
    .toBeVisible();
  expect(tabFrame.getBoundingClientRect().width).toBe(beforeHover);
  expect(shown("New tile to the right")).toBe(true);
  expect(shown("Tile actions")).toBe(false);

  resize(0.085);
  await vi.waitFor(() => expect(shownTabs()).toEqual(["New tab"]));
  const menu = tile().querySelector<HTMLElement>("[data-fit-menu]")!;
  resize(0.001);
  await vi.waitFor(() => expect(shownTabs()).toEqual([]));
  expect(menu.checkVisibility({ visibilityProperty: true })).toBe(true);
  const tileRect = tile().getBoundingClientRect();
  expect(tileRect.width).toBeGreaterThanOrEqual(TILE_MIN_WIDTH_PX - TILE_GUTTER_PX - 0.5);
  expect(menu.getBoundingClientRect().right).toBeLessThanOrEqual(tileRect.right);

  await userEvent.click(menu);
  await page.getByRole("menuitem", { name: "Switch tab" }).click();
  await page.getByRole("menuitemradio", { name: /diff$/ }).click();
  expect(
    getTileGroups(layout()).find((group) => group.id === "conversation-group")?.activeTabId,
  ).toBe("diff");

  // Folded tabs keep their numbers from the tile's full tab order.
  resize(0.085);
  await vi.waitFor(() => expect(shownTabs()).toContain("diff"));
  const order = ["Main chat", "diff", "notes", "New tab"];
  const folded = order.filter((name) => !shownTabs().includes(name));
  expect(folded).toContain("notes");
  const foldedMenu = page.elementLocator(tile().querySelector("[data-fit-menu]")!);
  await expect.element(foldedMenu).toBeVisible();
  await foldedMenu.click();
  await page.getByRole("menuitem", { name: "Switch tab" }).click();
  await vi.waitFor(() =>
    expect(
      [...document.querySelectorAll('[role="menuitemradio"]')].map((item) => item.textContent),
    ).toEqual(folded.map((name) => `${order.indexOf(name) + 1}.${name}`)),
  );
});

function overflowTile(fixture: Fixture, ratio = 1 / 3) {
  const { threadRef, store } = fixture;
  const { tile, resize } = fourTabTile(fixture);
  const groupId = "conversation-group";
  for (let index = 0; index < 8; index++) {
    store.applyTileAction(threadRef, {
      type: "new-tab",
      groupId,
      tabId: newTabId(`extra-${index}`),
    });
  }
  const first = getTileGroups(fixture.layout()).find((group) => group.id === groupId)!.tabs[0]!;
  store.applyTileAction(threadRef, { type: "activate", groupId, tabId: first });
  resize(ratio);

  return tile;
}

it("keeps a compact window drag target beside the scrolling Electron tab strip", async () => {
  using _bridge = stubGlobal("desktopBridge", {});
  await using fixture = await setup(true, false, false, [], true);
  const tile = overflowTile(fixture, 0.48);
  await expect.element(page.getByRole("button", { name: "Scroll tabs right" })).toBeVisible();
  expect(tile().hasAttribute("data-top-edge-tile")).toBe(true);
  const drag = tile().querySelector("[data-tile-window-drag]")!;
  const viewport = tile().querySelector('[role="tablist"]')!.parentElement!;
  expect(drag.getBoundingClientRect().width).toBeGreaterThan(0);
  expect(viewport.clientWidth).toBeGreaterThan(2 * drag.getBoundingClientRect().width);
});

it("leaves room for the urgent alert banner below tabs that share the Electron title bar", async () => {
  using _bridge = stubGlobal("desktopBridge", {});
  await using _fixture = await setup(true, false, false, [], true);
  const draft = page.getByRole("textbox", { name: "Conversation draft" });
  await expect.element(draft).toBeVisible();
  const box = () => draft.element().closest("[data-tile-content]")!.getBoundingClientRect();
  const before = box();
  const { style } = document.documentElement;
  using _row = { [Symbol.dispose]: () => void style.removeProperty("--urgent-alert-row") };
  style.setProperty("--urgent-alert-row", "66px");
  expect(box().top).toBeCloseTo(before.top + 66, 0);
  expect(box().bottom).toBeCloseTo(before.bottom, 0);
});

it("scrolls overflowing tabs and jumps to a hidden tab from the numbered list", async () => {
  await using fixture = await setup(true);
  const tile = overflowTile(fixture);

  const right = page.getByRole("button", { name: "Scroll tabs right" });
  const left = page.getByRole("button", { name: "Scroll tabs left" });
  const rightCount = page.getByRole("button", { name: /more tabs? to the right, show all tabs/ });
  await expect.element(rightCount).toBeVisible();
  const track = tile().querySelector('[role="tablist"]')!;
  const viewportRight = track.parentElement!.getBoundingClientRect().right;
  const hidden = [...track.children].filter(
    (tab) => tab.getBoundingClientRect().right > viewportRight + 0.5,
  ).length;
  expect(hidden).toBeGreaterThan(0);
  const measuredCount = page.getByRole("button", {
    name: `${hidden} more ${hidden === 1 ? "tab" : "tabs"} to the right, show all tabs`,
    exact: true,
  });
  await expect.element(measuredCount).toBeVisible();
  expect(measuredCount.element().textContent?.trim()).toBe(`+${hidden}`);
  const viewport = track.parentElement!;
  const grip = tile().querySelector("[data-tile-move-handle]")!;
  expect(viewport.getBoundingClientRect().left - grip.getBoundingClientRect().right).toBeLessThan(
    8,
  );
  expect(rightCount.element().getBoundingClientRect().right).toBeLessThanOrEqual(
    right.element().getBoundingClientRect().left,
  );
  const newTab = tile().querySelector('[aria-label="New tab"]:is(button:not([role="tab"]))')!;
  expect(rightCount.element().getBoundingClientRect().right).toBeLessThanOrEqual(
    newTab.getBoundingClientRect().left,
  );
  await expect.element(left).not.toBeInTheDocument();
  await expect.element(right).toHaveAttribute("tabindex", "-1");
  const arrowBounds = right.element().getBoundingClientRect().toJSON();
  const firstStep = 0.8 * viewport.getBoundingClientRect().width;
  await right.click();
  await expect.element(left).toBeVisible();
  expect(Math.abs(viewport.scrollLeft - firstStep)).toBeLessThan(1);
  expect(right.element().getBoundingClientRect().toJSON()).toEqual(arrowBounds);
  const afterFirstClick = viewport.scrollLeft;
  await right.click();
  expect(viewport.scrollLeft).toBeGreaterThan(afterFirstClick);

  await page.getByRole("button", { name: /more tabs? to the left, show all tabs/ }).click();
  const current = page.getByRole("menuitemradio", { name: /^1\. Main chat/ });
  await expect.element(current).toHaveAttribute("aria-checked", "true");
  await page.getByRole("menuitemradio", { name: /^12\. New tab/ }).click();
  expect(tile().querySelector('[aria-selected="true"]')?.getAttribute("data-tab-id")).toBe(
    newTabId("extra-7"),
  );
  await expect.element(right).not.toBeInTheDocument();
  const active = tile().querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')!;
  expect(document.activeElement).toBe(active);
  viewport.scrollBy(-viewport.clientWidth / 2, 0);
  await expect.element(right).toBeVisible();
  await right.click();
  await expect.element(right).not.toBeInTheDocument();
  expect(document.activeElement).toBe(active);
});

it.each([
  ["while activating its shown tab", "activate"],
  ["in a layout effect after its tab is shown", "layout"],
  ["on the frame after its tab is shown", "frame"],
] as const)(
  "keeps focus that tile content claims %s from overflow",
  async (_when, surfaceFocus) => {
    await using fixture = await setup(true, false, false, [], false, surfaceFocus);
    overflowTile(fixture);
    const editor = page.getByRole("textbox", { name: "Editor diff", exact: true });
    if (surfaceFocus === "activate") {
      fixture.store.applyTileAction(fixture.threadRef, {
        type: "activate",
        groupId: "conversation-group",
        tabId: "diff",
      });
      await expect.element(editor).toBeVisible();
    } else {
      await expect
        .element(page.getByRole("tab", { name: "diff", exact: true }))
        .toHaveAttribute("aria-selected", "false");
    }
    const count = page.getByRole("button", { name: /more tabs? to the right, show all tabs/ });
    await count.click();
    const diff = page.getByRole("menuitemradio", { name: /diff$/ });
    await diff.click();
    await expect.element(diff).not.toBeInTheDocument();
    await expect.element(editor).toHaveFocus();
  },
);

it.each(["middle", "last"] as const)(
  "keeps a very long %s tab title from widening the scrolling strip",
  async (position) => {
    await using fixture = await setup(true);
    const { store, threadRef, layout } = fixture;
    // Wide enough that a tab at its width cap fits the viewport.
    const tile = overflowTile(fixture, 0.6);
    const groupId = "conversation-group";
    const tabs = () => getTileGroups(layout()).find((group) => group.id === groupId)!.tabs;
    const notes = tabs().find((tabId) => tabId.startsWith("notes"))!;
    if (position === "last") {
      store.applyTileAction(threadRef, { type: "move", tabId: notes, targetGroupId: groupId });
      store.applyTileAction(threadRef, { type: "activate", groupId, tabId: tabs()[0]! });
    }
    const longTitle = "a very long tab title ".repeat(30).trim();
    tabTitles.set(notes, longTitle);
    store.applyTileAction(threadRef, { type: "focus", groupId });
    expect(tabs().indexOf(notes)).toBe(position === "last" ? tabs().length - 1 : 2);
    await expect.element(page.getByRole("button", { name: "Scroll tabs right" })).toBeVisible();
    const track = tile().querySelector<HTMLElement>('[role="tablist"]')!;
    const viewport = track.parentElement!;
    await vi.waitFor(() =>
      expect(track.querySelector(`[data-fit-tab="${notes}"] [data-fit-title]`)?.textContent).toBe(
        longTitle,
      ),
    );
    expect(Math.abs(viewport.scrollWidth - track.getBoundingClientRect().width)).toBeLessThan(1);
    expect(
      tile().querySelector<HTMLElement>(`[data-fit-tab="${notes}"]`)!.offsetWidth,
    ).toBeLessThan(viewport.clientWidth);

    for (const tabId of [notes, tabs().at(-1)!]) {
      await page
        .getByRole("button", { name: /more tabs? to the (left|right), show all tabs/ })
        .first()
        .click();
      await page
        .getByRole("menuitemradio", { name: new RegExp(`^${tabs().indexOf(tabId) + 1}\\. `) })
        .click();
      const tab = tile().querySelector<HTMLElement>(`[data-fit-tab="${tabId}"]`)!;
      await vi.waitFor(() => {
        const bounds = viewport.getBoundingClientRect();
        const rect = tab.getBoundingClientRect();
        expect(rect.left).toBeGreaterThanOrEqual(bounds.left - 0.5);
        expect(rect.right).toBeLessThanOrEqual(bounds.right + 0.5);
      });
    }
  },
);

it("reveals a tab opened while the strip is already scrolling", async () => {
  await using fixture = await setup(true);
  const tile = overflowTile(fixture);
  const right = page.getByRole("button", { name: "Scroll tabs right" });
  await expect.element(right).toBeVisible();
  await userEvent.hover(right);
  const add = tile().querySelector('[data-fit-control="new-tab"] button')!;
  await userEvent.click(add);
  await expect.element(right).not.toBeInTheDocument();
  const active = tile().querySelector('[role="tab"][aria-selected="true"]')!;
  const track = tile().querySelector('[role="tablist"]')!;
  expect(active.getBoundingClientRect().right).toBeLessThanOrEqual(
    track.parentElement!.getBoundingClientRect().right + 0.5,
  );
});

it("moves focus to the overflow menu when the focused tab folds", async () => {
  await using fixture = await setup(true);
  const { tile, shownTabs, resize } = fourTabTile(fixture);
  resize(0.9);
  await vi.waitFor(() => expect(shownTabs()).toHaveLength(4));
  tile().querySelector<HTMLElement>('[role="tab"][aria-label="diff"]')!.focus();
  resize(0.085);
  await vi.waitFor(() => expect(shownTabs()).toEqual(["New tab"]));
  expect(document.activeElement).toBe(tile().querySelector("[data-fit-menu]"));
});

it("re-measures a tab whose title changes while truncated, without a resize observer loop", async () => {
  const errors: string[] = [];
  const onError = (event: ErrorEvent) => errors.push(event.message);
  window.addEventListener("error", onError);
  using _errors = { [Symbol.dispose]: () => window.removeEventListener("error", onError) };
  await using fixture = await setup(true);
  const { store, threadRef } = fixture;
  const { notes, shownTabs, tabFit, resize } = fourTabTile(fixture);
  const retitle = (title: string) => {
    tabTitles.set(notes, title);
    store.applyTileAction(threadRef, { type: "focus", groupId: "conversation-group" });
  };
  store.applyTileAction(threadRef, {
    type: "activate",
    groupId: "conversation-group",
    tabId: notes,
  });
  resize(0.14);
  await vi.waitFor(() => expect(shownTabs()).toEqual(["notes"]));
  expect(tabFit(notes)).toBe("full");
  retitle("notes with a title long enough to truncate");
  await vi.waitFor(() => expect(tabFit(notes)).toBe("truncated"));
  retitle("n");
  await vi.waitFor(() => expect(tabFit(notes)).toBe("full"));
  expect(errors.filter((message) => message.includes("ResizeObserver"))).toEqual([]);
});

it("refuses a side-by-side split of a tile narrower than two minimum widths", async () => {
  await using fixture = await setup(true);
  const { screen, store, threadRef, layout } = fixture;
  // The right tile has room for one control but no room to halve.
  store.applyTileAction(threadRef, { type: "resize", splitId: "terminal-split", ratio: 0.98 });
  const control = (groupId: string, label: string) =>
    document.querySelector<HTMLButtonElement>(
      `[data-tile-group="${groupId}"] button[aria-label="${label}"]`,
    )!;
  await vi.waitFor(() =>
    expect(control("terminal-group", "New tile to the right").disabled).toBe(true),
  );
  expect(control("conversation-group", "New tile to the right").disabled).toBe(false);
  expect(control("terminal-group", "New tile below").disabled).toBe(false);
  const terminalTile = screen.getByRole("region", { name: "Tile: terminal", exact: true });
  await terminalTile.getByRole("button", { name: "Tile actions" }).click();
  await expect
    .element(page.getByRole("menuitem", { name: /New tile to the right/ }))
    .toHaveAttribute("aria-disabled", "true");
  await expect
    .element(page.getByRole("menuitem", { name: /New tile below/ }))
    .not.toHaveAttribute("aria-disabled");
  await userEvent.keyboard("{Escape}");
  store.applyTileAction(threadRef, { type: "focus", groupId: "terminal-group" });
  dispatchMenuAction("workspace.tile.splitRight");
  expect(getTileGroups(layout())).toHaveLength(2);
  dispatchMenuAction("workspace.tile.splitDown");
  expect(getTileGroups(layout())).toHaveLength(3);
});

it("leaves Escape in a maximized terminal even when the shortcut context is stale", async () => {
  await using fixture = await setup(true);
  const { store, threadRef, layout, screen } = fixture;
  store.applyTileAction(threadRef, { type: "maximize", groupId: "terminal-group" });
  const terminal = screen.getByRole("textbox", { name: "Editor terminal:new-terminal" });
  await userEvent.click(terminal);
  await userEvent.keyboard("{Escape}");
  expect(layout().maximizedGroupId).toBe("terminal-group");
});

it("keeps layout actions in the palette and out of the title bar", async () => {
  const target = DEFAULT_TILE_LAYOUTS[0]!;
  await using _fixture = await setup(false, false, false, [target]);
  const controls = document.querySelector('[aria-label="Title bar controls"]')!;
  expect(controls.querySelector('button[aria-label="Layouts"]')).toBeNull();
  const items = tileLayoutPaletteItems("", [target], true);
  expect(items.map(({ title }) => title)).toEqual(
    expect.arrayContaining([
      "Save Tile Layout As…",
      `Replace Tile Layout: ${target.name}`,
      `Apply Tile Layout: ${target.name}`,
      `Use Tile Layout for New Threads in This Project: ${target.name}`,
      `Use Tile Layout for All New Threads: ${target.name}`,
      "Use Global Default Tile Layout for This Project",
      "Clear Default Tile Layout for This Project",
      "Clear Default Tile Layout for All Projects",
      "Open Links and Previews in Focused Tile",
      "Open Web Links in the System Browser",
      "Open Links and Previews in Tile 1",
      "Open Links and Previews in Tile 2",
    ]),
  );
  const run = (title: string) => items.find((item) => item.title === title)!.run();
  await run("Save Tile Layout As…");
  await expect
    .element(page.getByRole("dialog", { name: "Save layout", exact: true }))
    .toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Cancel", exact: true }));
  const replaceLayout = () => run(`Replace Tile Layout: ${target.name}`);
  await replaceLayout();
  const confirmation = page.getByRole("dialog", { name: "Replace layout", exact: true });
  await expect
    .element(confirmation.getByText(`Replace “${target.name}”`, { exact: false }))
    .toBeVisible();
  await userEvent.click(confirmation.getByRole("button", { name: "Cancel", exact: true }));
  expect(savedLayouts.save).not.toHaveBeenCalled();
  await replaceLayout();
  await userEvent.click(confirmation.getByRole("button", { name: "Replace", exact: true }));
  expect(savedLayouts.save).toHaveBeenCalledExactlyOnceWith(
    target.name,
    expect.objectContaining({ kind: expect.any(String) }),
    target.id,
  );
});

it("offers layouts and link placement from the side panel strip's workspace menu", async () => {
  const target = DEFAULT_TILE_LAYOUTS[0]!;
  await using fixture = await setup(false, false, false, [target]);
  const { screen } = fixture;
  const strip = document.querySelector('[aria-label="Side panel strip"]')!;
  expect(strip.querySelector('button[aria-label="Workspace settings"]')).not.toBeNull();
  const openMenu = () =>
    userEvent.click(screen.getByRole("button", { name: "Workspace settings", exact: true }));

  const canvas = screen.container.querySelector<HTMLElement>(".workspace-tile-canvas")!;
  const comfy = canvas.getBoundingClientRect();
  expect(canvas.style.getPropertyValue("--tile-inset")).toBe("5px");
  await openMenu();
  const spacing = page.getByRole("menuitemcheckbox", { name: "Comfy tile spacing" });
  await expect.element(spacing).toHaveAttribute("aria-checked", "true");
  await userEvent.click(spacing);
  await vi.waitFor(() => {
    const snug = canvas.getBoundingClientRect();
    expect(snug.top).toBeCloseTo(comfy.top - 3, 0);
    expect(snug.bottom).toBeCloseTo(comfy.bottom + 3, 0);
    expect(canvas.style.getPropertyValue("--tile-inset")).toBe("3px");
  });
  await userEvent.click(spacing);
  await vi.waitFor(() => expect(canvas.getBoundingClientRect().top).toBeCloseTo(comfy.top, 0));
  await userEvent.keyboard("{Escape}");

  await openMenu();
  await userEvent.click(page.getByRole("menuitem", { name: "Save layout as…", exact: true }));
  await expect
    .element(page.getByRole("dialog", { name: "Save layout", exact: true }))
    .toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Cancel", exact: true }));

  await openMenu();
  await expect
    .element(page.getByRole("menuitemradio", { name: "Tile 2", exact: true }))
    .toHaveAttribute("aria-checked", "true");
  await userEvent.click(page.getByRole("menuitemradio", { name: "Tile 1", exact: true }));
  await expect.poll(() => getClientSettings().linkTileDestination).toBe("tile-1");
  await updateClientSettings({ linkTileDestination: "tile-2" });
});

it("shows on the focused tile that the leader waits, until a key follows or it is cancelled", async () => {
  await using fixture = await setup(true, false, true);
  const { screen } = fixture;
  const sign = screen.getByRole("status").filter({ hasText: "Press the next key" });
  const waitsOn = async (tab: string) => {
    await expect.element(sign).toHaveTextContent("Ctrl+A Press the next key · Esc to cancel");
    const box = sign.element().getBoundingClientRect();
    const tile = document.querySelector(`[data-tile-content="${tab}"]`)!.getBoundingClientRect();
    expect(Math.abs(box.left + box.right - tile.left - tile.right)).toBeLessThan(2);
    expect(box.top).toBeGreaterThanOrEqual(tile.top);
  };
  await userEvent.click(screen.getByRole("textbox", { name: "Conversation draft" }));
  await expect.element(sign).not.toBeInTheDocument();
  await userEvent.keyboard("{Control>}a{/Control}");
  await waitsOn("conversation");
  await userEvent.keyboard("{Escape}");
  await expect.element(sign).not.toBeInTheDocument();
  await userEvent.keyboard("{Control>}a{/Control}");
  await waitsOn("conversation");
  await userEvent.keyboard("l");
  await expect.element(sign).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("textbox", { name: "Editor terminal:new-terminal" }));
  await userEvent.keyboard("{Control>}a{/Control}");
  await waitsOn("terminal:new-terminal");
  await userEvent.keyboard("{Escape}");
});

it("says that the leader closed the main chat and puts it back where it was", async () => {
  await using fixture = await setup(true, false, true);
  const { screen, layout, threadRef, store, selectTab } = fixture;
  store.applyTileAction(threadRef, { type: "resize", splitId: "terminal-split", ratio: 0.6 });
  using add = vi.spyOn(toastManager, "add");
  const before = layout();
  const reopen = () => {
    const notice = add.mock.lastCall![0];
    expect(notice).toMatchObject({
      title: "Main chat closed",
      description: "To open it yourself, press Ctrl+A then T, then C.",
      actionProps: { children: "Reopen" },
    });
    return act(() => notice.actionProps!.onClick!({} as never));
  };
  await userEvent.click(screen.getByRole("textbox", { name: "Conversation draft" }));
  await userEvent.keyboard("{Control>}a{/Control}x");
  expect(getTileGroups(layout()).flatMap((group) => group.tabs)).not.toContain("conversation");
  await reopen();
  expect(layout().root).toEqual(before.root);

  // Closing any other tab says nothing.
  add.mockClear();
  await userEvent.click(screen.getByRole("textbox", { name: "Editor terminal:new-terminal" }));
  await userEvent.keyboard("{Control>}a{/Control}x");
  expect(getTileGroups(layout()).flatMap((group) => group.tabs)).not.toContain(
    "terminal:new-terminal",
  );
  expect(add).not.toHaveBeenCalled();

  // With the chat as the only tab, its tile already asks what to open.
  await selectTab("diff");
  await userEvent.click(screen.getByRole("textbox", { name: "Editor diff" }));
  await userEvent.keyboard("{Control>}a{/Control}x");
  await userEvent.click(screen.getByRole("textbox", { name: "Conversation draft" }));
  await userEvent.keyboard("{Control>}a{/Control}x");
  expect(add.mock.lastCall![0]).toMatchObject({
    description: "To open it yourself, press C.",
  });
});

it("runs leader commands from terminal focus and keeps keyboard resize active until Enter", async () => {
  await using fixture = await setup(true, false, true);
  const { screen, layout, selectTab, store, threadRef } = fixture;
  const terminal = screen.getByRole("textbox", { name: "Editor terminal:new-terminal" });
  await userEvent.click(terminal);
  await userEvent.keyboard("{Control>}a{/Control}");
  await userEvent.keyboard("h");
  expect(layout().focusedGroupId).toBe("conversation-group");
  await userEvent.keyboard("{Control>}a{/Control}m");
  expect(layout().maximizedGroupId).toBe("conversation-group");
  await userEvent.keyboard("{Control>}a{/Control}9");
  expect(layout().maximizedGroupId).toBe("conversation-group");
  expect(layout().focusedGroupId).toBe("conversation-group");
  await userEvent.keyboard("{Control>}a{/Control}2");
  expect(layout().maximizedGroupId).toBeNull();
  expect(layout().focusedGroupId).toBe("terminal-group");
  await selectTab("diff");
  await userEvent.click(terminal);
  await userEvent.keyboard("{Control>}a{/Control}1");
  expect(layout().focusedGroupId).toBe("conversation-group");
  expect(getTileGroups(layout())[0]!.activeTabId).toBe("diff");
  await vi.waitFor(() =>
    expect(document.activeElement?.closest('[data-tile-content="diff"]')).not.toBeNull(),
  );
  dispatchMenuAction("workspace.tile.tab.1");
  expect(getTileGroups(layout())[0]!.activeTabId).toBe("conversation");
  await userEvent.click(terminal);
  const before = JSON.stringify(layout().root);
  await userEvent.keyboard("{Control>}a{/Control}r");
  await expect.element(screen.getByRole("status", { name: "Resizing focused tile" })).toBeVisible();
  await userEvent.keyboard("h");
  expect(JSON.stringify(layout().root)).toBe(before);
  await userEvent.keyboard("{Enter}");
  expect(JSON.stringify(layout().root)).not.toBe(before);
  await expect
    .element(screen.getByRole("status", { name: "Resizing focused tile" }))
    .not.toBeInTheDocument();
  const beforeForwardedResize = JSON.stringify(layout().root);
  dispatchMenuAction("workspace.tile.resizeLeft");
  expect(JSON.stringify(layout().root)).not.toBe(beforeForwardedResize);
  const target = terminal.element();
  target.focus();
  const first = new KeyboardEvent("keydown", {
    key: "a",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  const second = new KeyboardEvent("keydown", {
    key: "a",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Control", ctrlKey: true, bubbles: true }),
  );
  target.dispatchEvent(first);
  target.dispatchEvent(second);
  target.dispatchEvent(new KeyboardEvent("keyup", { key: "Control", bubbles: true }));
  expect(first.defaultPrevented).toBe(true);
  expect(second.defaultPrevented).toBe(false);

  dispatchMenuAction("workspace.tile.float");
  expect(getTileGroups(layout())[1]?.floating).toBeDefined();
  store.applyTileAction(threadRef, { type: "maximize", groupId: "conversation-group" });
  screen.getByRole("textbox", { name: "Conversation draft" }).element().focus();
  await userEvent.keyboard("{Control>}a{/Control}2");
  expect(layout().focusedGroupId).toBe("terminal-group");
  expect(layout().maximizedGroupId).toBe("conversation-group");
});

it("sends tile keys and menu actions only to the workspace that owns focus, else the one underneath", async () => {
  const keybindings = compileResolvedKeybindingsConfig([
    ...defaultKeybindingsForMode(true),
    { key: "ctrl+alt+shift+arrowdown", command: "workspace.tile.splitDown" },
    { key: "ctrl+alt+enter", command: "workspace.tile.maximize" },
  ]);
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1100, 900);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const threadRef = {
    environmentId: EnvironmentId.make("tiles"),
    threadId: ThreadId.make("under"),
  };
  const overlayRef = {
    environmentId: EnvironmentId.make("tiles"),
    threadId: ThreadId.make("over"),
  };
  useRightPanelStore.setState({ byThreadKey: {} });
  const store = useRightPanelStore.getState();
  store.open(threadRef, "files");
  store.openTerminal(overlayRef, "term-1");
  store.applyTileAction(overlayRef, { type: "close-tab", tabId: "conversation" });
  let terminals = 1;
  const noop = () => {};
  function Workspace(props: { threadRef: typeof threadRef; overlay?: boolean }) {
    const panel = useRightPanelStore((state) =>
      selectThreadRightPanelState(state.byThreadKey, props.threadRef),
    );
    return (
      <ThreadTileWorkspace
        threadRef={props.threadRef}
        projectId={null}
        newThread={false}
        header={null}
        runningTerminalIds={[]}
        onCloseTileSurfaces={noop}
        conversation={<textarea aria-label="Thread composer" defaultValue="" />}
        {...(props.overlay ? { areas: [], overlay: true } : {})}
        panels={{
          surfaces: panel.surfaces,
          activeSurfaceId: panel.activeSurfaceId,
          environmentId: props.threadRef.environmentId,
          keybindings,
          getShortcutContext: () => ({
            terminalFocus: false,
            terminalOpen: false,
            previewFocus: false,
            previewOpen: false,
            isWeb: true,
            isDesktop: false,
          }),
          pendingSurfaceIds: new Set(),
          previewSessions: {},
          desktopByTabId: {},
          terminalLabelsById: new Map(),
          onActivate: (surface) => store.activateSurface(props.threadRef, surface.id),
          onCloseSurface: noop,
          onCloseOtherSurfaces: noop,
          onCloseSurfacesToRight: noop,
          onCloseAllSurfaces: noop,
          onCopyFilePath: noop,
          onAddBrowser: noop,
          onAddBrowserInProfile: noop,
          onAddTerminal: () => store.openTerminal(props.threadRef, `term-${++terminals}`),
          onAddDiff: noop,
          onAddFiles: noop,
          onAddPullRequest: noop,
          onAddPullRequests: noop,
          onAddDevice: noop,
          browserAvailable: false,
          terminalAvailable: true,
          diffAvailable: false,
          filesAvailable: false,
          pullRequestAvailable: false,
          pullRequestsAvailable: false,
          deviceAvailable: false,
        }}
        renderSurface={(surface) => (
          <textarea aria-label={`Editor ${surface.id}`} defaultValue="" />
        )}
      />
    );
  }
  // Splits stack, since a tile narrower than two minimum widths refuses a side-by-side split.
  const tree = (withOverlay: boolean) => (
    <div style={{ display: "flex", flexDirection: "column", width: 900, height: 800 }}>
      <input aria-label="Outside both" />
      <div role="group" aria-label="Thread" style={{ display: "flex", height: 380 }}>
        <Workspace threadRef={threadRef} />
      </div>
      {withOverlay ? (
        <div role="group" aria-label="Overlay" style={{ display: "flex", height: 380 }}>
          <Workspace threadRef={overlayRef} overlay />
        </div>
      ) : null}
    </div>
  );
  await using screen = await render(tree(true));
  const groups = () => {
    const { byThreadKey } = useRightPanelStore.getState();
    return [
      getTileGroups(selectThreadTileLayout(byThreadKey, threadRef)).length,
      getTileGroups(selectThreadTileLayout(byThreadKey, overlayRef)).length,
    ];
  };
  const splitByKey = () =>
    userEvent.keyboard("{Control>}{Alt>}{Shift>}{ArrowDown}{/Shift}{/Alt}{/Control}");
  const focus = (name: string) => {
    const element = screen.getByRole("textbox", { name, exact: true }).element();
    (element as HTMLElement).focus();
    expect(document.activeElement).toBe(element);
  };
  // A thread split focuses its new chooser; wait for it so it cannot steal the next focus.
  const threadChooserFocused = () =>
    vi.waitFor(() => expect(document.activeElement?.closest("[data-tile-chooser]")).not.toBeNull());
  expect(groups()).toEqual([2, 1]);

  focus("Editor terminal:term-1");
  await splitByKey();
  expect(groups()).toEqual([2, 2]);
  focus("Editor terminal:term-1");
  dispatchMenuAction("workspace.tile.splitDown");
  expect(groups()).toEqual([2, 3]);
  focus("Editor terminal:term-1");
  const readLayout = (ref: typeof threadRef) =>
    selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, ref);
  const threadBefore = readLayout(threadRef);
  const overlayTiles = getTileGroups(readLayout(overlayRef));
  store.applyTileAction(overlayRef, { type: "focus", groupId: overlayTiles[0]!.id });
  await userEvent.keyboard("{Control>}a{/Control}j");
  expect(readLayout(overlayRef).focusedGroupId).toBe(overlayTiles[1]!.id);
  await userEvent.keyboard("{Control>}a{/Control}3");
  expect(readLayout(overlayRef).focusedGroupId).toBe(overlayTiles[2]!.id);
  expect(readLayout(threadRef)).toEqual(threadBefore);

  // The overlay re-rendered last, so its registrations are the newest.
  focus("Thread composer");
  dispatchMenuAction("workspace.tile.splitDown");
  expect(groups()).toEqual([3, 3]);
  await threadChooserFocused();
  focus("Thread composer");
  await splitByKey();
  expect(groups()).toEqual([4, 3]);
  await threadChooserFocused();

  focus("Outside both");
  dispatchMenuAction("workspace.tile.splitDown");
  expect(groups()).toEqual([5, 3]);
  await threadChooserFocused();
  focus("Outside both");
  await splitByKey();
  expect(groups()).toEqual([6, 3]);

  // A tile menu renders in a portal, yet its workspace still owns the input.
  const openTileMenu = async (workspace: "Thread" | "Overlay") => {
    await userEvent.hover(
      screen
        .getByRole("group", { name: workspace, exact: true })
        .getByRole("toolbar", { name: /^Move tile:/ })
        .first(),
    );
    await userEvent.click(
      screen
        .getByRole("group", { name: workspace, exact: true })
        .getByRole("toolbar", { name: /^Move tile:/ })
        .first(),
      { button: "right" },
    );
    await expect.element(page.getByRole("menu")).toBeVisible();
    await userEvent.keyboard("{ArrowDown}");
    await vi.waitFor(() => expect(document.activeElement?.closest('[role="menu"]')).not.toBeNull());
  };
  const closeTileMenu = async () => {
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
  };
  await openTileMenu("Overlay");
  dispatchMenuAction("workspace.tile.splitDown");
  expect(groups()).toEqual([6, 4]);
  await closeTileMenu();
  await openTileMenu("Overlay");
  await splitByKey();
  expect(groups()).toEqual([6, 5]);
  await closeTileMenu();

  // Maximize keeps focus in the thread's menu, unlike a split, which moves it to a new chooser.
  const maximized = () => {
    const { byThreadKey } = useRightPanelStore.getState();
    return [
      selectThreadTileLayout(byThreadKey, threadRef).maximizedGroupId !== null,
      selectThreadTileLayout(byThreadKey, overlayRef).maximizedGroupId !== null,
    ];
  };
  await openTileMenu("Thread");
  dispatchMenuAction("workspace.tile.maximize");
  expect(maximized()).toEqual([true, false]);
  await userEvent.keyboard("{Control>}{Alt>}{Enter}{/Alt}{/Control}");
  expect(maximized()).toEqual([false, false]);
  await closeTileMenu();

  focus("Editor terminal:term-1");
  await screen.rerender(tree(false));
  dispatchMenuAction("workspace.tile.splitDown");
  expect(groups()).toEqual([7, 5]);
});

/** Drags `thread` with the command palette's document-owned pointer sensor through `points`. */
function dragThread(
  thread: { environmentId: EnvironmentId; threadId: ThreadId },
  title: string,
  points: ReadonlyArray<{ x: number; y: number }>,
) {
  const pointer = (type: string, { x, y }: { x: number; y: number }) =>
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 7,
      isPrimary: true,
      pointerType: "mouse",
      button: 0,
      buttons: type === "pointerup" ? 0 : 1,
      clientX: x,
      clientY: y,
    });
  const source = document.createElement("button");
  source.addEventListener("pointerdown", (event) => startPaletteThreadDrag(event, thread, title));
  document.body.append(source);
  const start = { x: 2, y: 2 };
  source.dispatchEvent(pointer("pointerdown", start));
  document.dispatchEvent(pointer("pointermove", { x: start.x + 20, y: start.y }));
  for (const point of points) document.dispatchEvent(pointer("pointermove", point));
  return {
    release: (point: { x: number; y: number }) => {
      document.dispatchEvent(pointer("pointerup", point));
      source.remove();
    },
    cancel: () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { code: "Escape", bubbles: true }));
      source.remove();
    },
  };
}

it("opens a dragged thread at a tile edge or in a tab strip, previewing the target once", async () => {
  await using fixture = await setup();
  const { screen, threadRef, layout } = fixture;
  const other = { environmentId: EnvironmentId.make("remote"), threadId: ThreadId.make("other") };
  const tabId = `related-thread:${other.environmentId}:${other.threadId}`;
  const tile = screen
    .getByRole("region", { name: /^Tile:/ })
    .first()
    .element();
  const bounds = tile.getBoundingClientRect();
  const rightEdge = { x: bounds.right - 12, y: bounds.top + bounds.height / 2 };
  const preview = () => document.querySelector<HTMLElement>("[data-tile-drop-preview]");
  const before = layout();

  const cancelled = await act(() => dragThread(other, "Other chat", [rightEdge]));
  await vi.waitFor(() => expect(preview()?.dataset.tileDropPreview).toBe("right"));
  await act(() => cancelled.cancel());
  await vi.waitFor(() => expect(preview()).toBeNull());
  expect(layout()).toEqual(before);

  const own = await act(() => dragThread(threadRef, "This chat", [rightEdge]));
  expect(preview()).toBeNull();
  await act(() => own.release(rightEdge));
  expect(layout()).toEqual(before);

  const split = await act(() => dragThread(other, "Other chat", [rightEdge]));
  await vi.waitFor(() => expect(preview()?.dataset.tileDropPreview).toBe("right"));
  await act(() => split.release(rightEdge));
  const tileCount = getTileGroups(before).length;
  await vi.waitFor(() => expect(getTileGroups(layout())).toHaveLength(tileCount + 1));
  const [first, second] = getTileGroups(layout());
  expect(first?.id).toBe(getTileGroups(before)[0]?.id);
  expect(second?.tabs).toEqual([tabId]);
  expect(preview()).toBeNull();
  const surfaces = () =>
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef).surfaces;
  expect(surfaces().find((surface) => surface.id === tabId)).toMatchObject({
    kind: "related-thread",
    relation: "thread",
    title: "Other chat",
    threadRef: other,
  });

  const firstBounds = screen
    .getByRole("region", { name: /^Tile:/ })
    .first()
    .element()
    .getBoundingClientRect();
  const tabStrip = { x: firstBounds.left + firstBounds.width / 2, y: firstBounds.top + 8 };
  const tabbed = await act(() => dragThread(other, "Other chat", [tabStrip]));
  await vi.waitFor(() => expect(preview()?.dataset.tileDropPreview).toBe("tabs"));
  await act(() => tabbed.release(tabStrip));
  await vi.waitFor(() => expect(getTileGroups(layout())).toHaveLength(tileCount));
  expect(getTileGroups(layout())[0]?.tabs.filter((id) => id === tabId)).toHaveLength(1);
  expect(getTileGroups(layout())[0]?.activeTabId).toBe(tabId);
  expect(surfaces().filter((surface) => surface.id === tabId)).toHaveLength(1);
});

const tileBounds = (groupId: string) =>
  document.querySelector(`[data-tile-group="${CSS.escape(groupId)}"]`)!.getBoundingClientRect();
const tilePoint = (groupId: string, where: "left" | "right" | "center") => {
  const bounds = tileBounds(groupId);
  const x =
    where === "left"
      ? bounds.left + 5
      : where === "right"
        ? bounds.right - 5
        : bounds.left + bounds.width / 2;
  return { x, y: bounds.top + bounds.height / 2 };
};
const dropPreview = () =>
  document.querySelector<HTMLElement>("[data-tile-drop-preview]")?.dataset.tileDropPreview ?? null;
const tabsByTile = (layout: Parameters<typeof getTileGroups>[0]) =>
  getTileGroups(layout).map((group) => group.tabs.map((id) => (isNewTab(id) ? "new" : id)));

/** The main chat closed, leaving the side panels beside a focused New tab tile. */
async function blankBesidePanels() {
  const fixture = await setup();
  const { store, threadRef } = fixture;
  await act(() => {
    store.applyTileAction(threadRef, { type: "close-tab", tabId: CONVERSATION_TAB_ID });
    store.applyTileAction(threadRef, {
      type: "new-group",
      targetGroupId: "panels-group",
      axis: "horizontal",
      side: "after",
      groupId: "blank-group",
      splitId: "blank-split",
    });
  });
  expect(tabsByTile(fixture.layout())).toEqual([["files", "diff"], ["new"]]);
  expect(fixture.layout().focusedGroupId).toBe("blank-group");
  return fixture;
}

const otherThread = {
  environmentId: EnvironmentId.make("remote"),
  threadId: ThreadId.make("other"),
};
const otherTab = `related-thread:${otherThread.environmentId}:${otherThread.threadId}`;

it("splits a dropped thread beside another tile without taking a focused New tab tile", async () => {
  await using fixture = await blankBesidePanels();
  const drag = await act(() =>
    dragThread(otherThread, "Other chat", [tilePoint("panels-group", "right")]),
  );
  await vi.waitFor(() => expect(dropPreview()).toBe("right"));
  await act(() => drag.release(tilePoint("panels-group", "right")));
  await vi.waitFor(() =>
    expect(tabsByTile(fixture.layout())).toEqual([["files", "diff"], [otherTab], ["new"]]),
  );
});

it("splits a dropped thread at a New tab tile's edge and keeps the New tab", async () => {
  await using fixture = await blankBesidePanels();
  const drag = await act(() =>
    dragThread(otherThread, "Other chat", [tilePoint("blank-group", "right")]),
  );
  await vi.waitFor(() => expect(dropPreview()).toBe("right"));
  await act(() => drag.release(tilePoint("blank-group", "right")));
  await vi.waitFor(() =>
    expect(tabsByTile(fixture.layout())).toEqual([["files", "diff"], ["new"], [otherTab]]),
  );
});

it("fills a New tab tile with a thread dropped on its center", async () => {
  await using fixture = await blankBesidePanels();
  const drag = await act(() =>
    dragThread(otherThread, "Other chat", [tilePoint("blank-group", "center")]),
  );
  await vi.waitFor(() => expect(dropPreview()).toBe("center"));
  await act(() => drag.release(tilePoint("blank-group", "center")));
  await vi.waitFor(() =>
    expect(tabsByTile(fixture.layout())).toEqual([["files", "diff"], [otherTab]]),
  );
});

/** The main chat beside `other`'s main chat, alone in the second tile. */
async function chatBesideOther(conversationWidth?: number) {
  const fixture = await setup();
  const { store, threadRef } = fixture;
  await act(() => {
    store.closeSurface(threadRef, "files");
    store.closeSurface(threadRef, "diff");
    store.openRelatedThread(threadRef, otherThread, "thread", "Other chat", "tile-2");
  });
  expect(tabsByTile(fixture.layout())).toEqual([[CONVERSATION_TAB_ID], [otherTab]]);
  if (conversationWidth !== undefined) {
    const root = fixture.layout().root;
    const width =
      tileBounds(getTileGroups(root)[0]!.id).width + tileBounds(getTileGroups(root)[1]!.id).width;
    await act(() =>
      store.applyTileAction(threadRef, {
        type: "resize",
        splitId: root.id,
        ratio: conversationWidth / width,
      }),
    );
  }
  return fixture;
}

it("moves an open thread's only tab to a narrow tile's edge, since its own tile closes", async () => {
  // Too narrow to split in a third tile, but wide enough once the second tile closes.
  await using fixture = await chatBesideOther(2 * TILE_MIN_WIDTH_PX - 6);
  const conversation = getTileGroups(fixture.layout())[0]!.id;
  const drag = await act(() =>
    dragThread(otherThread, "Other chat", [tilePoint(conversation, "left")]),
  );
  await vi.waitFor(() => expect(dropPreview()).toBe("left"));
  await act(() => drag.release(tilePoint(conversation, "left")));
  await vi.waitFor(() =>
    expect(tabsByTile(fixture.layout())).toEqual([[otherTab], [CONVERSATION_TAB_ID]]),
  );
});

it("refuses a dragged thread's own tile edge when that tile shows only it", async () => {
  await using fixture = await chatBesideOther();
  const tile = getTileGroups(fixture.layout())[1]!.id;
  const before = fixture.layout();
  const threads = [{ ...otherThread, title: "Other chat" }];
  const label = { title: "Other chat", count: 1 };
  await act(() => moveThreadContextDrag(tilePoint(tile, "center"), label, threads));
  await vi.waitFor(() => expect(dropPreview()).toBe("center"));
  await act(() => moveThreadContextDrag(tilePoint(tile, "right"), label, threads));
  await vi.waitFor(() => expect(dropPreview()).toBeNull());
  await act(() => {
    dropThreadContext(tilePoint(tile, "right"), threads);
    endThreadContextDrag();
  });
  expect(fixture.layout()).toEqual(before);
});

it("previews several dragged threads where they open together", async () => {
  await using fixture = await chatBesideOther();
  const third = { environmentId: EnvironmentId.make("remote"), threadId: ThreadId.make("third") };
  const thirdTab = `related-thread:${third.environmentId}:${third.threadId}`;
  const threads = [
    { ...otherThread, title: "Other chat" },
    { ...third, title: "Third chat" },
  ];
  const [conversation, tile] = getTileGroups(fixture.layout()).map((group) => group.id);
  const label = { title: "2 threads", count: 2 };

  // The lead thread is already alone in its tile, so that tile's edge cannot split it.
  await act(() => moveThreadContextDrag(tilePoint(tile!, "center"), label, threads));
  await vi.waitFor(() => expect(dropPreview()).toBe("center"));
  await act(() => moveThreadContextDrag(tilePoint(tile!, "right"), label, threads));
  await vi.waitFor(() => expect(dropPreview()).toBeNull());
  await act(() => moveThreadContextDrag(tilePoint(conversation!, "right"), label, threads));
  await vi.waitFor(() => expect(dropPreview()).toBe("right"));
  await act(() => {
    dropThreadContext(tilePoint(conversation!, "right"), threads);
    endThreadContextDrag();
  });
  await vi.waitFor(() =>
    expect(tabsByTile(fixture.layout())).toEqual([[CONVERSATION_TAB_ID], [otherTab, thirdTab]]),
  );
});
