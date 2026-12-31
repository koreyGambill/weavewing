import { PrimaryConnectionTarget } from "@weave/client-runtime/connection";
import { EnvironmentId, type PreviewSessionSnapshot } from "@weave/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useImperativeHandle } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { installFakeEnvironment } from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";
import type { EnvironmentPresentation } from "../state/environments";
import "../index.css";

const LOCAL = vi.hoisted(() => "local" as EnvironmentId);
const fixture = vi.hoisted(() => ({
  environments: [] as EnvironmentPresentation[],
  permitted: new Set<EnvironmentId>(),
}));

vi.mock(import("../env"), async (original) => ({ ...(await original()), isElectron: true }));
vi.mock(import("../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: (() => ({ environments: fixture.environments })) as never,
  usePrimaryEnvironmentId: () => LOCAL,
}));
vi.mock(import("../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
  useEnvironmentsWithScope: () => fixture.permitted,
}));
// The desktop app's bridge; a browser has none, and a <webview> there is only a box.
vi.mock(import("./preview/previewBridge"), async (original) => ({
  ...(await original()),
  previewBridge: {
    createTab: async () => undefined,
    closeTab: async () => undefined,
    registerWebview: async () => undefined,
    getPreviewConfig: async () => ({
      partition: "persist:drop-down",
      webPreferences: "contextIsolation=yes",
      preloadUrl: null,
    }),
    setAnnotationSendEnabled: async () => undefined,
    cancelPickElement: async () => undefined,
    onFindResult: () => () => undefined,
    annotationVoice: { onEvent: () => () => {}, update: async () => {} },
  } as never,
}));
vi.mock(import("./preview/usePreviewBridge"), async (original) => ({
  ...(await original()),
  usePreviewBridge: () => undefined,
}));
vi.mock(import("./preview/usePreviewSession"), async (original) => ({
  ...(await original()),
  usePreviewSession: () => undefined,
  useDesktopHostedPreviewSessions: () => undefined,
}));

import { ElectronBrowserHost } from "../browser/ElectronBrowserHost";
import { useDropdownCloses } from "../dropdownCloses";
import { dropdownTerminalRef } from "../dropdownTerminal.logic";
import { useDropdownTerminalStore } from "../dropdownTerminalStore";
import { ensureClientSettingsHydrated } from "../hooks/useSettings";
import { startWorkspaceFocus } from "../lib/workspaceFocus";
import { reconcilePreviewServerSessions, resetPreviewStateForTests } from "../previewStateStore";
import {
  selectThreadRightPanelState,
  selectThreadTileLayout,
  useRightPanelStore,
} from "../rightPanelStore";
import { AppAtomRegistryProvider } from "../rpc/atomRegistry";
import { dispatchMenuAction } from "../shortcuts/dispatcher";
import { previewEnvironment } from "../state/preview";
import { CONVERSATION_TAB_ID, getTileGroups } from "../threadTileLayout";
import { useToolSidebarStore } from "../toolSidebarStore";
import { deviceEnvironment } from "../state/device";
import { openCommandPalette } from "../commandPaletteBus";
import { useComposerHandleContext } from "../composerHandleContext";
import { AppRouteModal } from "./AppRouteModal";
import type { ChatComposerHandle } from "./chat/ChatComposer";
import { refocusComposerOnWindowReturn } from "./chat/composerWindowReturn";
import { CommandPalette } from "./CommandPalette";
import "./device/DevicePanel";
import { DropdownTerminalHost } from "./DropdownTerminal";
import "./preview/PreviewPanel";

const ref = dropdownTerminalRef(LOCAL);
const snapshot = {
  threadId: ref.threadId,
  tabId: "tab_1",
  navStatus: { _tag: "Success", url: "https://example.com/", title: "Example" },
  canGoBack: false,
  canGoForward: false,
  updatedAt: "2026-01-01T00:00:01.000Z",
} as PreviewSessionSnapshot;

/** The side panel at the layer it has in a narrow window, where it covers all of it. */
function SideSheet() {
  const open = useToolSidebarStore((state) => state.open);
  return open ? (
    <div data-testid="side-panel" className="fixed inset-0 z-[31] bg-background" />
  ) : null;
}

const app = (settings: boolean) => (
  <AppAtomRegistryProvider>
    <SideSheet />
    <ElectronBrowserHost />
    <DropdownTerminalHost />
    {settings ? (
      <AppRouteModal label="Settings" floating>
        <p>General</p>
      </AppRouteModal>
    ) : null}
  </AppAtomRegistryProvider>
);

/** The rest of the desktop app: subscriptions that stay silent and calls that answer nothing. */
const desktopBridge = new Proxy<Record<string, unknown>>(
  { preview: {}, getWindowZoomFactor: () => 1, getClientSettings: async () => null },
  {
    get: (known, name: string) =>
      known[name] ?? (name.startsWith("on") ? () => () => undefined : () => undefined),
  },
);

async function openDropdown(width: number, open: () => void) {
  await using stack = new AsyncDisposableStack();
  const { innerWidth, innerHeight } = window;
  stack.defer(() => page.viewport(innerWidth, innerHeight));
  await page.viewport(width, 800);
  stack.use(installFakeEnvironment([]));
  const bridge = Object.getOwnPropertyDescriptor(window, "desktopBridge");
  stack.defer(() => {
    if (bridge) Object.defineProperty(window, "desktopBridge", bridge);
    else Reflect.deleteProperty(window, "desktopBridge");
  });
  Object.defineProperty(window, "desktopBridge", { configurable: true, value: desktopBridge });
  fixture.environments = [
    {
      environmentId: LOCAL,
      label: "This PC",
      entry: {
        target: new PrimaryConnectionTarget({
          environmentId: LOCAL,
          label: "This PC",
          httpBaseUrl: "http://localhost",
          wsBaseUrl: "ws://localhost",
        }),
      },
      connection: { phase: "connected" },
      serverConfig: {
        homeDirectory: "/home/local",
        scratchWorkspaceRoot: "/scratch",
        environment: { platform: { machine: "laptop" }, capabilities: {} },
        settings: { scratchStartDirectory: "" },
      },
    } as unknown as EnvironmentPresentation,
  ];
  stack.defer(() => {
    resetPreviewStateForTests();
    useRightPanelStore.setState({ byThreadKey: {} });
    useDropdownCloses.setState({ pages: [] });
    useToolSidebarStore.setState({ open: false });
    useDropdownTerminalStore.getState().close();
  });
  fixture.permitted.add(LOCAL);
  useToolSidebarStore.setState({ open: false });
  open();
  useRightPanelStore
    .getState()
    .applyTileAction(ref, { type: "close-tab", tabId: CONVERSATION_TAB_ID });
  const screen = stack.use(await render(app(false), { router: "/settings/general" }));
  await act(() => ensureClientSettingsHydrated());
  await act(() => useDropdownTerminalStore.getState().toggle());
  await expect
    .element(page.getByRole("region", { name: "Drop-down terminal" }))
    .toBeInTheDocument();
  const owned = stack.move();
  return { screen, [Symbol.asyncDispose]: () => owned.disposeAsync() };
}

const showPage = () => {
  useRightPanelStore.getState().openBrowser(ref, "tab_1");
  reconcilePreviewServerSessions(ref, { sessions: [snapshot], serverEpoch: "run", revision: 1 });
};
const groups = () =>
  getTileGroups(selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, ref));
const toBox = ({ left, right, top, bottom }: DOMRect) => ({ left, right, top, bottom });
const webPage = () => document.querySelector<HTMLElement>("[data-preview-viewport]")!;
const onTop = (x: number, y: number) => document.elementFromPoint(x, y);
const middleOf = (rect: { left: number; right: number; top: number; bottom: number }) =>
  [(rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2] as const;
/** Waits until the page is what a person sees there, and returns where that is. */
const shownPage = async () => {
  await vi.waitFor(() => {
    const rect = webPage().getBoundingClientRect();
    expect(rect.width).toBeGreaterThan(100);
    expect(webPage().contains(onTop(...middleOf(rect)))).toBe(true);
  });
  return webPage().getBoundingClientRect();
};

it("leaves the side panel uncovered in a window it fills, and shows the page again after", async () => {
  await using _app = await openDropdown(900, showPage);
  const rect = await shownPage();
  await act(() => useToolSidebarStore.setState({ open: true }));
  const panel = page.getByTestId("side-panel").element();
  await vi.waitFor(() => expect(onTop(...middleOf(rect))).toBe(panel));
  await act(() => useToolSidebarStore.setState({ open: false }));
  await shownPage();
});

it("puts the page in its tile again after the drop-down has moved", async () => {
  await using _app = await openDropdown(1280, showPage);
  const inTile = async () => {
    await vi.waitFor(() => {
      const tile = document.querySelector("[data-browser-surface-slot]")!.getBoundingClientRect();
      const { x, y, width, height } = webPage().getBoundingClientRect();
      for (const [at, of] of [
        [x, tile.x],
        [y, tile.y],
        [width, tile.width],
        [height, tile.height],
      ] as const)
        expect(Math.abs(at - of)).toBeLessThan(1);
    });
    await shownPage();
  };
  await inTile();
  // It slides in again, and this time the page is there from the start.
  await act(() => useDropdownTerminalStore.getState().toggle());
  await vi.waitFor(() => expect(webPage().getBoundingClientRect().left).toBeLessThan(-1000));
  await act(() => useDropdownTerminalStore.getState().toggle());
  await inTile();
  await act(() => useDropdownTerminalStore.getState().toggleExpanded());
  await vi.waitFor(() =>
    expect(webPage().getBoundingClientRect().height).toBeGreaterThan(window.innerHeight / 2),
  );
  await inTile();
  await act(() => useDropdownTerminalStore.getState().toggleExpanded());
});

it("leaves floating Settings uncovered", async () => {
  await using app_ = await openDropdown(1280, showPage);
  const rect = await shownPage();
  await app_.screen.rerender(app(true));
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect.element(settings).toBeVisible();
  await vi.waitFor(() => {
    const over = settings.element().getBoundingClientRect();
    const shared = {
      left: Math.max(rect.left, over.left),
      right: Math.min(rect.right, over.right),
      top: Math.max(rect.top, over.top),
      bottom: Math.min(rect.bottom, over.bottom),
    };
    expect(shared.right - shared.left).toBeGreaterThan(20);
    expect(shared.bottom - shared.top).toBeGreaterThan(20);
    expect(settings.element().contains(onTop(...middleOf(shared)))).toBe(true);
  });
});

it("lets go of a page that arrives after its tile has closed", async () => {
  let arrive = (_result: unknown) => {};
  const arrival = new Promise<unknown>((resolve) => (arrive = resolve));
  using _open = vi.spyOn(previewEnvironment.open, "run").mockReturnValue(arrival as never);
  await using _app = await openDropdown(1280, () =>
    useRightPanelStore.getState().openFile(ref, "."),
  );
  await page.getByRole("button", { name: "Areas", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Areas" })
    .getByRole("button", { name: "Browser" })
    .click();
  await vi.waitFor(() => expect(previewEnvironment.open.run).toHaveBeenCalled());
  await act(() => useRightPanelStore.getState().closeSurface(ref, "browser:new"));
  await act(async () => arrive(AsyncResult.success(snapshot)));
  await vi.waitFor(() =>
    expect(useDropdownCloses.getState().pages.map(({ tabId }) => tabId)).toEqual(["tab_1"]),
  );
  expect(
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref).surfaces.map(
      ({ kind }) => kind,
    ),
  ).toEqual(["files"]);
  expect(document.querySelectorAll("webview")).toHaveLength(0);
});

it("gives way to a floated tile only while that is over it, without flickering", async () => {
  const store = useRightPanelStore.getState;
  await using _app = await openDropdown(1400, () => {
    showPage();
    for (const root of ["/notes", "/float"]) {
      const [first] = groups();
      store().applyTileAction(ref, {
        type: "new-group",
        targetGroupId: first!.id,
        axis: "horizontal",
        side: "after",
        groupId: root,
        splitId: `split:${root}`,
      });
      store().openFilesAt(ref, root);
    }
  });
  await shownPage();
  const float = groups().find((group) => group.id === "/float")!;
  const place = (x: number) =>
    act(() =>
      store().applyTileAction(ref, {
        type: "float-group",
        groupId: float.id,
        rect: { x, y: 0.1, width: 0.3, height: 0.7 },
      }),
    );
  // The page is in the right half. Over the other tile it is left alone.
  await place(0.05);
  const rect = await shownPage();
  const shown = () => webPage().getBoundingClientRect().left > -1000;

  const changes: boolean[] = [];
  const watch = new MutationObserver(() => {
    if (changes.at(-1) !== shown()) changes.push(shown());
  });
  watch.observe(webPage(), { attributes: true, attributeFilter: ["style"] });
  using _watch = { [Symbol.dispose]: () => watch.disconnect() };
  const frame = document.querySelector<HTMLElement>(`[data-tile-group="${CSS.escape(float.id)}"]`)!;
  const handle = frame.querySelector<HTMLElement>("[data-tile-move-handle]")!;
  const from = handle.getBoundingClientRect();
  const drag = (type: string, x: number, buttons = 1) =>
    act(() =>
      handle.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          isPrimary: true,
          button: type === "pointermove" ? -1 : 0,
          buttons,
          clientX: x,
          clientY: from.y + from.height / 2,
        }),
      ),
    );
  using _capture = vi.spyOn(Element.prototype, "setPointerCapture").mockReturnValue(undefined);
  await drag("pointerdown", from.x + 4);
  for (let step = 1; step <= 12; step++) await drag("pointermove", from.x + 4 + step * 60);
  await drag("pointerup", from.x + 4 + 12 * 60, 0);
  const tile = () =>
    document.querySelector(
      `[data-tile-content][data-tile-hover-id="${CSS.escape(float.id)}"]:not([hidden])`,
    )!;
  await vi.waitFor(() => {
    const over = tile().getBoundingClientRect();
    expect(over.right).toBeGreaterThan(rect.left + 50);
    const shared = { ...toBox(over), left: Math.max(over.left, rect.left) };
    expect(tile().contains(onTop(...middleOf(shared)))).toBe(true);
  });
  expect(shown()).toBe(false);
  expect(changes).toEqual([false]);

  // Away again, and then docked, the page is back.
  await place(0.05);
  await shownPage();
  await place(0.7);
  await vi.waitFor(() => expect(shown()).toBe(false));
  await act(() => store().applyTileAction(ref, { type: "restore-group", groupId: float.id }));
  await shownPage();
});

it("keeps the button for minimized tiles in the bar, clear of the page", async () => {
  await using _app = await openDropdown(1280, () => {
    showPage();
    useRightPanelStore.getState().applyTileAction(ref, {
      type: "new-group",
      targetGroupId: groups()[0]!.id,
      axis: "horizontal",
      side: "after",
      groupId: "notes",
      splitId: "split",
    });
    useRightPanelStore.getState().openFilesAt(ref, "/notes");
  });
  await act(() =>
    useRightPanelStore
      .getState()
      .applyTileAction(ref, { type: "minimize-group", groupId: "notes" }),
  );
  await shownPage();
  const button = page.getByRole("button", { name: "Minimized tiles (1)" });
  await expect.element(button).toBeVisible();
  const box = button.element().getBoundingClientRect();
  expect(button.element().contains(onTop(...middleOf(box)))).toBe(true);
  expect(box.bottom).toBeLessThanOrEqual(webPage().getBoundingClientRect().top);
  await button.click();
  await page.getByRole("menuitem", { name: /^Restore tile: / }).click();
  await vi.waitFor(() => expect(groups().some((group) => group.minimized)).toBe(false));
  // It takes no room while nothing is minimized.
  await expect.element(button).not.toBeInTheDocument();
});

it("shows the sign of the leader key above the page", async () => {
  for (const width of [1280, 420]) {
    await using _app = await openDropdown(width, showPage);
    const rect = await shownPage();
    await act(() => {
      useRightPanelStore.getState().activateSurface(ref, "browser:tab_1");
      document.querySelector<HTMLElement>('[data-tile-content="browser:tab_1"]')!.focus();
    });
    await vi.waitFor(async () => {
      await userEvent.keyboard("{Control>}a{/Control}");
      expect(document.querySelector("[data-leader-key-sign] span")).not.toBeNull();
    });
    const sign = document.querySelector("[data-leader-key-sign] span")!.getBoundingClientRect();
    expect(sign.bottom, `at ${width} px`).toBeLessThanOrEqual(rect.top);
    await userEvent.keyboard("{Escape}");
  }
});

it("closes with the key that a page hands back, and returns the keyboard to where it was", async () => {
  const opener = document.createElement("button");
  document.body.prepend(opener);
  using _opener = { [Symbol.dispose]: () => opener.remove() };
  await using _app = await openDropdown(1280, () => {
    showPage();
    opener.focus();
  });
  await shownPage();
  const guest = webPage().querySelector<HTMLElement>("webview")!;
  // In the desktop app a page takes the focus by itself.
  guest.tabIndex = -1;
  guest.focus();
  expect(document.activeElement).toBe(guest);
  await act(() => dispatchMenuAction("terminal.dropdown"));
  await expect
    .element(page.getByRole("region", { name: "Drop-down terminal" }))
    .not.toBeInTheDocument();
  expect(document.activeElement).toBe(opener);
});

/** Stands in for the chat's composer, which the palette returns to by itself. */
function MessageBoxOf({ message }: { message: HTMLTextAreaElement }) {
  const handle = useComposerHandleContext();
  useImperativeHandle(
    handle,
    () => ({ focusAtEnd: () => message.focus() }) as unknown as ChatComposerHandle,
  );
  return null;
}

/** The chat behind, with everything of the app that puts the caret into its message box. */
function installChatBehind() {
  using stack = new DisposableStack();
  const behind = document.createElement("div");
  Object.assign(behind.dataset, { workspaceArea: "composer", workspaceOrder: "2" });
  behind.tabIndex = -1;
  const message = behind.appendChild(document.createElement("textarea"));
  message.dataset.workspaceFocusDefault = "";
  document.body.prepend(behind);
  stack.defer(() => behind.remove());
  stack.defer(startWorkspaceFocus());
  stack.defer(refocusComposerOnWindowReturn(() => message.focus()));
  message.focus();
  const owned = stack.move();
  return { message, [Symbol.dispose]: () => owned.dispose() };
}

/** Clicks into the page, which takes the keyboard in a frame of its own as in the desktop app. */
async function clickIntoPage() {
  await shownPage();
  const frame = document.createElement("iframe");
  frame.srcdoc = "<input autofocus aria-label='Inside'>";
  frame.style.cssText = "position:absolute;inset:0;width:100%;height:100%;border:0";
  webPage().querySelector("webview")!.append(frame);
  await userEvent.click(frame);
  await vi.waitFor(() => expect(document.activeElement).toBe(frame));
}

async function expectTypingStaysInDropdown(message: HTMLTextAreaElement) {
  await vi.waitFor(() => expect(document.activeElement).not.toBe(document.body));
  await userEvent.keyboard("xyz");
  expect(message.value).toBe("");
  expect(document.activeElement?.closest("[data-dropdown-terminal]")).not.toBeNull();
}

const showPageBesideFiles = () => {
  useRightPanelStore.getState().openFile(ref, ".");
  useRightPanelStore.getState().applyTileAction(ref, {
    type: "new-group",
    targetGroupId: groups()[0]!.id,
    axis: "horizontal",
    side: "after",
    groupId: "page",
    splitId: "split",
  });
  showPage();
};

it.each([
  [
    "its tile closes",
    async () => {
      const tile = page.elementLocator(document.querySelector('[data-tile-group="page"]')!);
      await tile.hover({ position: { x: 200, y: 10 } });
      await tile.getByRole("button", { name: "Close tile" }).click();
      await vi.waitFor(() => expect(document.querySelectorAll("webview")).toHaveLength(0));
    },
  ],
  [
    "setting up devices is canceled",
    async () => {
      await page.getByRole("button", { name: "Areas", exact: true }).click();
      const menu = page.getByRole("dialog", { name: "Areas" });
      await menu.getByRole("button", { name: "Devices" }).click();
      const question = page.getByRole("dialog", { name: "Set up devices" });
      await question.getByRole("button", { name: "Cancel" }).click();
      await expect.element(question).not.toBeInTheDocument();
    },
  ],
  [
    "the command palette closes",
    async () => {
      await act(() => openCommandPalette());
      await expect.element(page.getByTestId("command-palette")).toBeVisible();
      await userEvent.keyboard("{Escape}");
      await expect.element(page.getByTestId("command-palette")).not.toBeInTheDocument();
    },
  ],
] as const)("keeps the keyboard that a web page had when %s", async (_when, close) => {
  using chat = installChatBehind();
  using _devices = vi.spyOn(deviceEnvironment, "state").mockReturnValue(
    Atom.make(
      AsyncResult.success({
        hosts: [],
        hostStatus: "disabled",
        hostStatuses: {},
        devices: [],
        sessions: [],
        onboardingCompleted: false,
        agentAccessEnabled: false,
        hubBasePath: "/api/device-hub",
        revision: 1,
      }),
    ).pipe(Atom.keepAlive) as never,
  );
  await using app_ = await openDropdown(1280, showPageBesideFiles);
  await app_.screen.rerender(
    <>
      {app(false)}
      <AppAtomRegistryProvider>
        <CommandPalette>
          <MessageBoxOf message={chat.message} />
        </CommandPalette>
      </AppAtomRegistryProvider>
    </>,
  );
  await clickIntoPage();
  await close();
  await expectTypingStaysInDropdown(chat.message);
});

it("takes the keyboard back when Settings closes over it", async () => {
  using chat = installChatBehind();
  await using app_ = await openDropdown(1280, showPageBesideFiles);
  await shownPage();
  await app_.screen.rerender(app(true));
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect.element(settings).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await app_.screen.rerender(app(false));
  await expect.element(settings).not.toBeInTheDocument();
  await expectTypingStaysInDropdown(chat.message);
});
