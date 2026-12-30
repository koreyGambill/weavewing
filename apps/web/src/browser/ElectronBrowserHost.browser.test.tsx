import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  AuthPreviewOperateScope,
  DEFAULT_CLIENT_SETTINGS,
  DROPDOWN_TERMINAL_THREAD_ID,
  EnvironmentId,
  ThreadId,
  type ClientSettings,
  type DesktopPreviewBridge,
  type PreviewSessionSnapshot,
} from "@weave/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../test/render";

const mocks = vi.hoisted(() => ({
  getClientSettings: vi.fn<() => Promise<ClientSettings | null>>(),
  setClientSettings: vi.fn<(settings: ClientSettings) => Promise<void>>(),
  createTab: vi.fn<DesktopPreviewBridge["createTab"]>(),
  closeTab: vi.fn<DesktopPreviewBridge["closeTab"]>(),
  registerWebview: vi.fn<DesktopPreviewBridge["registerWebview"]>(),
  getPreviewConfig: vi.fn<DesktopPreviewBridge["getPreviewConfig"]>(),
}));

vi.mock(import("~/env"), async (original) => ({ ...(await original()), isElectron: true }));

vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
}));

vi.mock(import("~/localApi"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    ensureLocalApi: () => ({ ...actual.ensureLocalApi(), persistence: mocks as never }),
  };
});

// The Electron desktop bridge; a browser has none.
vi.mock(import("~/components/preview/previewBridge"), async (original) => ({
  ...(await original()),
  previewBridge: {
    createTab: mocks.createTab,
    closeTab: mocks.closeTab,
    registerWebview: mocks.registerWebview,
    getPreviewConfig: mocks.getPreviewConfig,
  } as never,
}));

vi.mock(import("~/components/preview/usePreviewBridge"), async (original) => ({
  ...(await original()),
  usePreviewBridge: () => undefined,
}));

import {
  __resetClientSettingsPersistenceForTests,
  ensureClientSettingsHydrated,
} from "~/hooks/useSettings";
import { reconcilePreviewServerSessions, resetPreviewStateForTests } from "~/previewStateStore";
import { appAtomRegistry, AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { previewEnvironment } from "~/state/preview";
import { environmentSession } from "~/state/session";
import { environmentShell } from "~/state/shell";
import {
  closeDropdownPage,
  startDropdownPageCloses,
  useDropdownPageCloses,
} from "./dropdownPageCloses";
import { ElectronBrowserHost } from "./ElectronBrowserHost";

const threadRef = scopeThreadRef(
  EnvironmentId.make("host-webview-order"),
  ThreadId.make("thread-webview-order"),
);

const snapshot = (tabId: string, updatedAt: string): PreviewSessionSnapshot => ({
  threadId: threadRef.threadId,
  tabId,
  navStatus: { _tag: "Success", url: `https://example.com/${tabId}`, title: tabId },
  canGoBack: false,
  canGoForward: false,
  updatedAt,
});

function setup(): Disposable {
  __resetClientSettingsPersistenceForTests();
  mocks.getClientSettings.mockReset().mockResolvedValue(DEFAULT_CLIENT_SETTINGS);
  mocks.setClientSettings.mockReset().mockResolvedValue(undefined);
  mocks.createTab.mockReset().mockResolvedValue(undefined);
  mocks.closeTab.mockReset().mockResolvedValue(undefined);
  mocks.registerWebview.mockReset().mockResolvedValue(undefined);
  mocks.getPreviewConfig.mockReset().mockResolvedValue({
    partition: "persist:weave-preview-default",
    webPreferences: "contextIsolation=yes",
    preloadUrl: null,
  });
  return {
    [Symbol.dispose]() {
      resetPreviewStateForTests();
      __resetClientSettingsPersistenceForTests();
    },
  };
}

async function renderHost() {
  await using stack = new AsyncDisposableStack();
  const screen = stack.use(
    await render(
      <AppAtomRegistryProvider>
        <ElectronBrowserHost />
      </AppAtomRegistryProvider>,
    ),
  );
  // Unmounting releases each tab on a close timer; run it now so it never fires in a later test.
  stack.defer(async () => {
    using _timers = fakeTimers();
    await screen.unmount();
    await vi.advanceTimersByTimeAsync(0);
  });
  await act(() => ensureClientSettingsHydrated());
  const environment = stack.move();
  return { container: screen.container, [Symbol.asyncDispose]: () => environment.disposeAsync() };
}

/** A computer that can go away, whose server lists `page` until it closes it. */
function dropdownPageOn(name: string) {
  using stack = new DisposableStack();
  const ref = scopeThreadRef(EnvironmentId.make(name), ThreadId.make(DROPDOWN_TERMINAL_THREAD_ID));
  const page = snapshot("tab_1", "2026-01-01T00:00:01.000Z");
  const server = { sessions: [page], serverEpoch: "run-1", revision: 1 };
  const refuses = { now: false };
  const closed: unknown[] = [];
  const shell = Atom.make({ status: "live" }).pipe(Atom.keepAlive);
  const session = Atom.make(
    AsyncResult.success({ authenticated: true, scopes: [AuthPreviewOperateScope] }),
  ).pipe(Atom.keepAlive);
  const list = Atom.make(() => AsyncResult.success({ ...server })).pipe(Atom.keepAlive);
  stack.use(vi.spyOn(environmentShell, "stateValueAtom").mockReturnValue(shell as never));
  stack.use(vi.spyOn(environmentSession, "sessionStateAtom").mockReturnValue(session as never));
  stack.use(vi.spyOn(previewEnvironment, "list").mockReturnValue(list as never));
  stack.use(
    vi.spyOn(previewEnvironment.close, "run").mockImplementation((async (
      _registry: unknown,
      request: unknown,
    ) => {
      closed.push(request);
      if (refuses.now) return AsyncResult.fail("busy");
      server.sessions = [];
      return AsyncResult.success(undefined);
    }) as never),
  );
  stack.defer(startDropdownPageCloses());
  stack.defer(() => useDropdownPageCloses.setState({ pages: [] }));
  const owned = stack.move();
  return {
    ref,
    server,
    closed,
    refuses,
    request: {
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId, tabId: "tab_1" },
    },
    connect: (connected: boolean) =>
      act(() => appAtomRegistry.set(shell, { status: connected ? "live" : "cached" })),
    /** What the server lists reaches this window, as after each connection. */
    sync: () =>
      act(() => {
        server.revision += 1;
        reconcilePreviewServerSessions(ref, { ...server });
      }),
    [Symbol.dispose]: () => owned.dispose(),
  };
}

const waitingCloses = () => useDropdownPageCloses.getState().pages.map(({ tabId }) => tabId);

describe("ElectronBrowserHost", () => {
  it("drops a drop-down page with its tab while its computer is away, and closes it on return", async () => {
    using _state = setup();
    using computer = dropdownPageOn("away-computer");
    await using screen = await renderHost();
    const webviews = () => screen.container.querySelectorAll("webview").length;
    await computer.sync();
    await vi.waitFor(() => expect(webviews()).toBe(1));

    await computer.connect(false);
    await act(() => closeDropdownPage(computer.ref, "tab_1"));
    expect(webviews()).toBe(0);
    expect(computer.closed).toEqual([]);
    expect(waitingCloses()).toEqual(["tab_1"]);

    // Restarting the app forgets which pages this window had dropped.
    await act(() => resetPreviewStateForTests());
    await computer.sync();
    expect(webviews()).toBe(0);

    // The server still lists the page, and refuses the first try.
    computer.refuses.now = true;
    await computer.connect(true);
    await computer.sync();
    await vi.waitFor(() => expect(computer.closed).toEqual([computer.request]));
    expect(webviews()).toBe(0);
    expect(waitingCloses()).toEqual(["tab_1"]);

    computer.refuses.now = false;
    await computer.connect(false);
    await computer.connect(true);
    await vi.waitFor(() => expect(waitingCloses()).toEqual([]));
    expect(computer.closed).toEqual([computer.request, computer.request]);
    await computer.sync();
    expect(webviews()).toBe(0);
  });

  it("leaves alone a page that a restarted server gave the same name", async () => {
    using _state = setup();
    using computer = dropdownPageOn("restarted-computer");
    await using screen = await renderHost();
    await computer.sync();
    await computer.connect(false);
    await act(() => closeDropdownPage(computer.ref, "tab_1"));

    computer.server.serverEpoch = "run-2";
    await computer.sync();
    await vi.waitFor(() => expect(screen.container.querySelectorAll("webview").length).toBe(1));
    await computer.connect(true);
    await vi.waitFor(() => expect(waitingCloses()).toEqual([]));
    expect(computer.closed).toEqual([]);
    expect(screen.container.querySelectorAll("webview").length).toBe(1);
  });

  it("never moves a tab's webview when the server reorders tabs by last update", async () => {
    using _state = setup();
    reconcilePreviewServerSessions(threadRef, {
      sessions: [
        snapshot("tab_7", "2026-01-01T00:00:01.000Z"),
        snapshot("tab_8", "2026-01-01T00:00:02.000Z"),
      ],
      serverEpoch: "server-a",
      revision: 1,
    });
    await using screen = await renderHost();

    const host = screen.container.querySelector("[data-electron-browser-host]")!;
    const webviews = () => [...host.querySelectorAll("webview")];
    const before = webviews();
    expect(before.map((node) => node.getAttribute("data-preview-server-tab")).toSorted()).toEqual([
      "tab_7",
      "tab_8",
    ]);

    // Electron destroys a webview's guest when its element leaves the DOM, so a reorder that
    // detaches and re-inserts the element blanks the tab.
    const detached: Node[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) detached.push(...record.removedNodes);
    });
    observer.observe(host, { childList: true, subtree: true });

    await act(async () => {
      reconcilePreviewServerSessions(threadRef, {
        sessions: [
          snapshot("tab_8", "2026-01-01T00:00:02.000Z"),
          snapshot("tab_7", "2026-01-01T00:00:03.000Z"),
        ],
        serverEpoch: "server-a",
        revision: 2,
      });
    });
    observer.takeRecords().forEach((record) => detached.push(...record.removedNodes));
    observer.disconnect();

    expect(detached).toEqual([]);
    const after = webviews();
    expect(after).toHaveLength(2);
    expect(after.every((node, index) => node.isSameNode(before[index]!))).toBe(true);
  });
});
