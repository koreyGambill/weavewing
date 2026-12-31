import "../../index.css";
import { EnvironmentId, type ScopedThreadRef, ThreadId } from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { installMiddleClickPasteGuard } from "../../lib/middleClickPaste";
import { createWorkspaceFocusController, workspaceAreaProps } from "../../lib/workspaceFocus";
import {
  selectThreadRightPanelState,
  selectThreadTileLayout,
  useRightPanelStore,
} from "../../rightPanelStore";
import { getTileGroups } from "../../threadTileLayout";
import { ThreadTileWorkspace } from "./ThreadTileWorkspace";

vi.mock("../SurfaceTabContent", () => ({
  SurfaceIcon: () => null,
  surfaceTitle: (surface: { kind: string }) => surface.kind,
}));
vi.mock("../../hooks/useTheme", () => ({ useTheme: () => ({ resolvedTheme: "dark" }) }));
vi.mock("./useSavedTileLayouts", () => ({
  useSavedTileLayouts: () => ({
    layouts: [],
    globalDefaultId: null,
    projectId: null,
    projectDefaultId: undefined,
    effectiveDefault: null,
    save: () => {},
    setGlobalDefault: () => {},
    setProjectDefault: () => {},
  }),
}));

type WorkspaceProps = Parameters<typeof ThreadTileWorkspace>[0];

/** Renders a workspace over an empty panel store, which the returned stack restores. */
async function renderWorkspace(
  threadRef: ScopedThreadRef,
  open: () => void,
  props: {
    readonly panels: Partial<WorkspaceProps["panels"]>;
    readonly renderSurface: WorkspaceProps["renderSurface"];
    readonly runningTerminalIds?: WorkspaceProps["runningTerminalIds"];
    /** The question before a terminal closes, which is asked even with nothing to say. */
    readonly confirmTerminal?: () => Promise<boolean>;
  },
) {
  await using stack = new AsyncDisposableStack();
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1100, 800);
  stack.defer(() => page.viewport(viewport.width, viewport.height));
  const previous = useRightPanelStore.getState().byThreadKey;
  stack.defer(() => {
    useRightPanelStore.setState({ byThreadKey: previous });
  });
  useRightPanelStore.setState({ byThreadKey: {} });
  const store = useRightPanelStore.getState();
  open();
  const noop = () => {};
  function Harness() {
    const panel = useRightPanelStore((state) =>
      selectThreadRightPanelState(state.byThreadKey, threadRef),
    );
    return (
      <ThreadTileWorkspace
        threadRef={threadRef}
        projectId={null}
        newThread={false}
        header={null}
        runningTerminalIds={props.runningTerminalIds ?? []}
        onCloseTileSurfaces={(surfaces) => {
          for (const surface of surfaces) store.closeSurface(threadRef, surface.id);
        }}
        conversation={
          <div {...workspaceAreaProps("composer", 2)}>
            <textarea aria-label="Chat composer" />
          </div>
        }
        panels={{
          surfaces: panel.surfaces,
          activeSurfaceId: panel.activeSurfaceId,
          environmentId: threadRef.environmentId,
          keybindings: [],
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
          onActivate: (surface) => store.activateSurface(threadRef, surface.id),
          onCloseSurface: (surface) => {
            const close = () => {
              const before = selectThreadRightPanelState(
                useRightPanelStore.getState().byThreadKey,
                threadRef,
              ).activeSurfaceId;
              store.closeSurface(threadRef, surface.id);
              const next = selectThreadRightPanelState(
                useRightPanelStore.getState().byThreadKey,
                threadRef,
              );
              const terminal = next.surfaces.find(({ id }) => id === next.activeSurfaceId);
              if (terminal?.kind === "terminal" && terminal.id !== before)
                props.panels.onActivate?.(terminal);
            };
            if (surface.kind !== "terminal") return close();
            return (props.confirmTerminal ?? (async () => true))().then((confirmed) => {
              if (confirmed) close();
            });
          },
          onCloseOtherSurfaces: noop,
          onCloseSurfacesToRight: noop,
          onCloseAllSurfaces: noop,
          onCopyFilePath: noop,
          onAddBrowser: noop,
          onAddBrowserInProfile: noop,
          onAddTerminal: noop,
          onAddDiff: noop,
          onAddFiles: noop,
          onAddPullRequest: noop,
          onAddPullRequests: noop,
          onAddDevice: noop,
          browserAvailable: false,
          terminalAvailable: false,
          diffAvailable: false,
          filesAvailable: false,
          pullRequestAvailable: false,
          pullRequestsAvailable: false,
          deviceAvailable: false,
          ...props.panels,
        }}
        renderSurface={props.renderSurface}
      />
    );
  }
  const screen = stack.use(
    await render(
      <div style={{ display: "flex", width: 1000, height: 600 }}>
        <Harness />
      </div>,
    ),
  );
  // The app guards its whole window, and a middle click here closes tabs.
  stack.defer(installMiddleClickPasteGuard(window));
  const focus = createWorkspaceFocusController(document);
  stack.defer(focus.dispose);
  const resources = stack.move();
  return {
    container: screen.container,
    layout: () => selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, threadRef),
    [Symbol.asyncDispose]: () => resources.disposeAsync(),
  };
}

it("keeps focus in a new tile whose Browser opens after its chooser closes", async () => {
  const threadRef = {
    environmentId: EnvironmentId.make("tiles"),
    threadId: ThreadId.make("browser-focus"),
  };
  const store = useRightPanelStore.getState();
  // The browser session opens over RPC, so its surface arrives after the key press.
  let open = () => {};
  const opened = new Promise<void>((resolve) => (open = resolve));
  await using workspace = await renderWorkspace(threadRef, () => store.open(threadRef, "diff"), {
    panels: {
      browserAvailable: true,
      onAddBrowser: () => void opened.then(() => store.openBrowser(threadRef, "browser-tab")),
    },
    renderSurface: (surface) => <p>{surface.kind}</p>,
  });
  const { container, layout } = workspace;
  const diffGroup = getTileGroups(layout()).find(({ tabs }) => tabs.includes("diff"))!;
  store.applyTileAction(threadRef, {
    type: "new-group",
    targetGroupId: diffGroup.id,
    axis: "vertical",
    side: "after",
    groupId: "chooser",
    splitId: "chooser-split",
  });
  await vi.waitFor(() =>
    expect(container.querySelector('[data-tile-chooser="chooser"]')).not.toBeNull(),
  );
  container.querySelector<HTMLElement>('[data-tile-chooser="chooser"]')!.focus();

  await userEvent.keyboard("b");
  open();

  const browser = () =>
    container.querySelector<HTMLElement>('[data-tile-hover-id="chooser"][data-tile-content]');
  await vi.waitFor(() => expect(browser()?.hidden).toBe(false));
  await vi.waitFor(() => expect(browser()?.contains(document.activeElement)).toBe(true));
  expect(layout().focusedGroupId).toBe("chooser");
});

it("activates a clicked terminal once when activating it moves focus into it", async () => {
  const threadRef = {
    environmentId: EnvironmentId.make("tiles"),
    threadId: ThreadId.make("terminal-focus"),
  };
  const store = useRightPanelStore.getState();
  const activated: string[] = [];
  await using workspace = await renderWorkspace(
    threadRef,
    () => store.openTerminal(threadRef, "term-1"),
    {
      panels: {
        onActivate: (surface) => {
          activated.push(surface.id);
          store.activateSurface(threadRef, surface.id);
          document.querySelector<HTMLElement>(`[aria-label="Input ${surface.id}"]`)?.focus();
        },
      },
      renderSurface: (surface) => (
        <textarea aria-label={`Input ${surface.id}`} className="size-full" />
      ),
    },
  );
  const { container, layout } = workspace;
  const terminal = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef)
    .surfaces[0]!.id;
  container.querySelector<HTMLElement>('[aria-label="Chat composer"]')!.focus();
  await vi.waitFor(() =>
    expect(
      getTileGroups(layout()).find(({ id }) => id === layout().focusedGroupId)?.tabs,
    ).not.toContain(terminal),
  );
  activated.length = 0;

  await userEvent.click(page.getByRole("textbox", { name: `Input ${terminal}` }));

  expect(document.activeElement?.getAttribute("aria-label")).toBe(`Input ${terminal}`);
  expect(activated).toEqual([terminal]);
});

const labelOf = (surface: { readonly kind: string; readonly resourceId?: string | null }) =>
  surface.resourceId === "term-2" ? "build" : surface.kind;

/**
 * A chat whose Files tile stands beside the terminal, with the keyboard in `inUse`. The Files tile
 * can also hold a terminal that is running something.
 */
async function chatWithTiles(
  inUse: "chat" | "terminal" | "files",
  withBuild = false,
  confirmTerminal?: () => Promise<boolean>,
) {
  const threadRef = {
    environmentId: EnvironmentId.make("tiles"),
    threadId: ThreadId.make("neighbor-focus"),
  };
  const store = useRightPanelStore.getState();
  const workspace = await renderWorkspace(
    threadRef,
    () => {
      store.openTerminal(threadRef, "term-1");
      store.open(threadRef, "files");
      store.applyTileAction(threadRef, {
        type: "split",
        tabId: "files",
        targetGroupId: getTileGroups(
          selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, threadRef),
        ).find(({ tabs }) => tabs.includes("files"))!.id,
        axis: "vertical",
        side: "after",
        groupId: "files-tile",
        splitId: "files-split",
      });
      if (!withBuild) return;
      store.openTerminal(threadRef, "term-2");
      const build = selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        threadRef,
      ).surfaces.find((surface) => labelOf(surface) === "build")!.id;
      store.applyTileAction(threadRef, { type: "move", tabId: build, targetGroupId: "files-tile" });
      store.activateSurface(threadRef, "files");
    },
    {
      panels: {
        onActivate: (surface) => {
          store.activateSurface(threadRef, surface.id);
          if (surface.kind === "terminal")
            document
              .querySelector<HTMLElement>(`textarea[aria-label="${labelOf(surface)}"]`)
              ?.focus();
        },
      },
      renderSurface: (surface) => <textarea aria-label={labelOf(surface)} className="size-full" />,
      runningTerminalIds: withBuild ? ["term-2"] : [],
      ...(confirmTerminal ? { confirmTerminal } : {}),
    },
  );
  const field = (name: string) => page.getByRole("textbox", { name });
  await field(inUse === "chat" ? "Chat composer" : inUse).click();
  return {
    workspace,
    filesBar: page.getByRole("toolbar", { name: "Move tile: files" }),
    typed: async () => {
      await vi.waitFor(() => expect(document.activeElement).toBeInstanceOf(HTMLTextAreaElement));
      await userEvent.keyboard("ls");
      return Object.fromEntries(
        [...document.querySelectorAll("textarea")]
          .filter((box) => box.value !== "")
          .map((box) => [box.getAttribute("aria-label"), box.value]),
      );
    },
  };
}
type Tiles = Awaited<ReturnType<typeof chatWithTiles>>;

const press = (name: string) => async (tiles: Tiles) => {
  await tiles.filesBar.hover();
  await tiles.filesBar.getByRole("button", { name, exact: true }).click();
};
const fromMenu = (name: RegExp) => async (tiles: Tiles) => {
  await tiles.filesBar.click({ button: "right" });
  await page.getByRole("menuitem", { name }).click();
};

it.each<[string, (tiles: Tiles) => Promise<unknown>]>([
  ["its X", press("Close tile")],
  ["Minimize", press("Minimize tile")],
  [
    "a middle click on its only tab",
    (tiles) => tiles.filesBar.getByRole("tab").click({ button: "middle" }),
  ],
  ["Close tab in its menu", fromMenu(/^Close tab/)],
  ["Close all tabs in its menu", fromMenu(/^Close all tabs in tile/)],
  ["Minimize in its menu", fromMenu(/^Minimize tile/)],
])("types on in the terminal after %s beside it", async (_way, close) => {
  const tiles = await chatWithTiles("terminal");
  await using _workspace = tiles.workspace;
  await close(tiles);
  expect(await tiles.typed()).toEqual({ terminal: "ls" });
});

it.each(["Close tile", "Minimize tile"])(
  "types on in the terminal, the only tile left, after %s on the chat",
  async (control) => {
    const tiles = await chatWithTiles("terminal");
    await using _workspace = tiles.workspace;
    await press("Close tile")(tiles);
    await page.getByRole("textbox", { name: "terminal" }).click();
    const chatBar = page.getByRole("toolbar", { name: /^Move tile: (?!terminal)/ });
    await chatBar.hover();
    await chatBar.getByRole("button", { name: control, exact: true }).click();
    expect(await tiles.typed()).toEqual({ terminal: "ls" });
  },
);

it("types on in the terminal after the question about a running program beside it", async () => {
  const tiles = await chatWithTiles("terminal", true);
  await using _workspace = tiles.workspace;
  await press("Close tile")(tiles);
  const question = page.getByRole("alertdialog");
  await question.getByRole("button", { name: "Close tile" }).click();
  await expect.element(question).not.toBeInTheDocument();
  expect(await tiles.typed()).toEqual({ terminal: "ls" });
});

it.each([
  ["closes at once", true],
  ["is kept after all", false],
])(
  "types on in the terminal when another one beside it, closed in its menu, %s",
  async (_what, confirmed) => {
    const tiles = await chatWithTiles("terminal", true, async () => confirmed);
    await using _workspace = tiles.workspace;
    // The build is alone in its tile.
    await tiles.filesBar.getByRole("tab", { name: "files" }).click({ button: "middle" });
    await page.getByRole("textbox", { name: "terminal" }).click();
    await page
      .getByRole("toolbar", { name: "Move tile: terminal" })
      .last()
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: /^Close tab/ }).click();
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
    await expect
      .poll(() => page.getByRole("textbox", { name: "build" }).elements().length)
      .toBe(confirmed ? 0 : 1);
    expect(await tiles.typed()).toEqual({ terminal: "ls" });
  },
);

it("types on in the message box after a middle click closes a tile", async () => {
  const tiles = await chatWithTiles("chat");
  await using _workspace = tiles.workspace;
  await tiles.filesBar.getByRole("tab").click({ button: "middle" });
  await expect.element(tiles.filesBar).not.toBeInTheDocument();
  expect(await tiles.typed()).toEqual({ "Chat composer": "ls" });
});

it.each([
  ["the X", press("Close tile")],
  ["its menu", fromMenu(/^Close all tabs in tile/)],
])("types on in the terminal after %s and Cancel in the question", async (_way, close) => {
  const tiles = await chatWithTiles("terminal", true);
  await using _workspace = tiles.workspace;
  await close(tiles);
  const question = page.getByRole("alertdialog");
  await question.getByRole("button", { name: "Cancel" }).click();
  await expect.element(question).not.toBeInTheDocument();
  expect(await tiles.typed()).toEqual({ terminal: "ls" });
});

it("goes on in the tile in use now, not in one from before the closed tile was used", async () => {
  const tiles = await chatWithTiles("terminal");
  await using _workspace = tiles.workspace;
  await tiles.filesBar.click({ button: "right" });
  await userEvent.keyboard("{Escape}");
  await page.getByRole("textbox", { name: "files" }).click();
  await press("Close tile")(tiles);
  expect(await tiles.typed()).toEqual({ "Chat composer": "ls" });
});

it("types on in the message box after a tile closes beside it", async () => {
  const tiles = await chatWithTiles("chat");
  await using _workspace = tiles.workspace;
  await press("Close tile")(tiles);
  expect(await tiles.typed()).toEqual({ "Chat composer": "ls" });
});

it("goes to the message box when the closed tile was itself in use", async () => {
  const tiles = await chatWithTiles("files");
  await using _workspace = tiles.workspace;
  await press("Close tile")(tiles);
  expect(await tiles.typed()).toEqual({ "Chat composer": "ls" });
});

it.each(["terminal", "chat"] as const)(
  "pastes nothing into the %s when a middle click closes a tab",
  async (inUse) => {
    const tiles = await chatWithTiles(inUse);
    await using _workspace = tiles.workspace;
    const source = document.body.appendChild(document.createElement("textarea"));
    using _source = { [Symbol.dispose]: () => source.remove() };
    source.value = "selected before";
    await userEvent.click(source);
    await userEvent.keyboard("{Control>}a{/Control}");
    const field = page.getByRole("textbox", { name: inUse === "chat" ? "Chat composer" : inUse });
    await field.click();
    await tiles.filesBar.getByRole("tab").click({ button: "middle" });
    await expect.element(tiles.filesBar).not.toBeInTheDocument();
    await userEvent.keyboard("ls");
    await expect.element(field).toHaveValue("ls");
  },
);
