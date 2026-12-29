import "../../index.css";
import { EnvironmentId, type ScopedThreadRef, ThreadId } from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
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
        runningTerminalIds={[]}
        onCloseTileSurfaces={noop}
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
          onCloseSurface: (surface) => store.closeSurface(threadRef, surface.id),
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
