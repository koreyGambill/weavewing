import "../../index.css";
import { EnvironmentId, ThreadId } from "@weave/contracts";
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

it("keeps focus in a new tile whose Browser opens after its chooser closes", async () => {
  await using resources = new AsyncDisposableStack();
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1100, 800);
  resources.defer(() => page.viewport(viewport.width, viewport.height));
  const threadRef = {
    environmentId: EnvironmentId.make("tiles"),
    threadId: ThreadId.make("browser-focus"),
  };
  const previous = useRightPanelStore.getState().byThreadKey;
  resources.defer(() => {
    useRightPanelStore.setState({ byThreadKey: previous });
  });
  useRightPanelStore.setState({ byThreadKey: {} });
  const store = useRightPanelStore.getState();
  store.open(threadRef, "diff");
  const layout = () => selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, threadRef);
  // The browser session opens over RPC, so its surface arrives after the key press.
  let open = () => {};
  const opened = new Promise<void>((resolve) => (open = resolve));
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
          onAddBrowser: () => void opened.then(() => store.openBrowser(threadRef, "browser-tab")),
          onAddBrowserInProfile: noop,
          onAddTerminal: noop,
          onAddDiff: noop,
          onAddFiles: noop,
          onAddPullRequest: noop,
          onAddPullRequests: noop,
          onAddDevice: noop,
          browserAvailable: true,
          terminalAvailable: false,
          diffAvailable: false,
          filesAvailable: false,
          pullRequestAvailable: false,
          pullRequestsAvailable: false,
          deviceAvailable: false,
        }}
        renderSurface={(surface) => <p>{surface.kind}</p>}
      />
    );
  }
  const screen = resources.use(
    await render(
      <div style={{ display: "flex", width: 1000, height: 600 }}>
        <Harness />
      </div>,
    ),
  );
  const focus = createWorkspaceFocusController(document);
  resources.defer(focus.dispose);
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
    expect(screen.container.querySelector('[data-tile-chooser="chooser"]')).not.toBeNull(),
  );
  screen.container.querySelector<HTMLElement>('[data-tile-chooser="chooser"]')!.focus();

  await userEvent.keyboard("b");
  open();

  const browser = () =>
    screen.container.querySelector<HTMLElement>(
      '[data-tile-hover-id="chooser"][data-tile-content]',
    );
  await vi.waitFor(() => expect(browser()?.hidden).toBe(false));
  await vi.waitFor(() => expect(browser()?.contains(document.activeElement)).toBe(true));
  expect(layout().focusedGroupId).toBe("chooser");
});
