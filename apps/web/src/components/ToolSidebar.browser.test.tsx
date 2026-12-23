import { useSideToolPreferences } from "./SideToolFrame";
import { createMemoryHistory } from "@tanstack/react-router";
import { BROWSER_SURFACE_Z_INDEX } from "../browser/browserSurfaceStore";
import {
  ChannelError,
  AuthDiagnosticsReadScope,
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  AuthStandardClientScopes,
  EnvironmentId,
  MAX_CHANNEL_BODY_BYTES,
  MessageId,
  ThreadId,
  ThreadWorkspaceError,
  WS_METHODS,
  type AuthEnvironmentScope,
  type Channel,
  type ChannelPost,
  type ChannelPostsInput,
  type ChannelPostsPage,
  type ChannelList,
  type ChannelPostInput,
  type ChannelDispatchInput,
  type ThreadRecordEntry,
  type ThreadRecordReviseInput,
  type ThreadWorkspace,
  type ThroughputSummary,
  type WaitingItemSummary,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import { openCommandPalette } from "~/commandPaletteBus";
// The route loads ChatView lazily; importing it here keeps its first transform out of the timeout.
import "~/components/ChatView";
import "~/index.css";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { useDropdownTerminalStore } from "~/dropdownTerminalStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { RemoteMediaGate } from "./chat/RemoteMediaGate";
import { environmentSession } from "~/state/session";
import { serverEnvironment } from "~/state/server";
import { threadListRead } from "~/state/threadWorkspace";
import { openInbox } from "./inbox/openInbox";
import { openChannels } from "./channels/channelNavigation";
import { openWaitingView } from "./waiting/threadList/WaitingOnYouRow";
import { useThreadContextSidebarStore } from "~/threadContextSidebarStore";
import { usePanelThreadScopes } from "~/panelThreadScope";
import { useToolSidebarStore } from "~/toolSidebarStore";
import { useWaitingToolStore } from "./questions/waitingToolState";
import {
  DETAILS_PARTS,
  defaultToolGroups,
  toolOrderOf,
  type SideAreaAction,
  type ToolGroup,
} from "./ToolSidebar.logic";
import { SIDE_AREA_SETTLE_MS } from "./ToolSidebar";
import { startMainAppLocationTracking } from "./sidebar/mainAppLocation";
import {
  ENVIRONMENT_ID,
  acknowledgePendingCommand,
  answerRpc,
  answerStream,
  dispatchedCommands,
  emitThreadShell,
  installFakeEnvironment,
  setFakeAutoLoadRemoteMedia,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../test/fakeEnvironment";
import { act, fakeTimers, render } from "../../test/render";
import { useComposerDraftStore } from "../composerDraftStore";
import { showContextOverrides } from "../../test/contextOverrides";
import { isMacPlatform } from "@weave/shared/keybindings";
import { pullRequestWorkPanelRef } from "./pullRequest/pullRequestWorkScope.logic";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { executeAtomQuery } from "@weave/client-runtime/state/runtime";
import {
  PULL_REQUESTS_PANEL_REF,
  selectActiveRightPanelSurface,
  selectSelectedRightPanelSurface,
  useRightPanelStore,
} from "~/rightPanelStore";
import { readSelectedThreadRef } from "~/threadContextSidebar";
import { ThreadReviewsButton } from "./reviews/ThreadReviewsButton";
import { WaitingItemsList } from "./waiting/WaitingItemsList";
import { groupWaitingItems } from "./waiting/waitingStrip.logic";

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// A direct page load with no history replaces itself with the default place, here the "direct" thread.
vi.mock(import("~/hooks/useScratchProject"), async (original) => {
  const actual = await original();
  const { useNavigate } = await import("@tanstack/react-router");
  const { ENVIRONMENT_ID: environmentId, PROJECT_ID } = await import("../../test/fakeEnvironment");
  return {
    ...actual,
    useScratchProject: () => {
      const navigate = useNavigate();
      return {
        ...actual.useScratchProject(),
        defaultPlace: () => ({
          kind: "project" as const,
          projectRef: { environmentId, projectId: PROJECT_ID },
          unavailable: null,
        }),
        startDefaultPlace: async (options?: { readonly replace?: boolean }) => {
          await navigate({
            to: "/$environmentId/$threadId",
            params: { environmentId, threadId: "direct" },
            replace: options?.replace ?? false,
          });
          return true;
        },
      };
    },
  };
});

// Counts the renders a parent causes; Links' own state and data updates do not reach the wrapper.
const linksRenders = vi.hoisted(() => ({ count: 0 }));
vi.mock(import("./ThreadToolViews"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    ThreadLinks: (props: Parameters<typeof actual.ThreadLinks>[0]) => {
      linksRenders.count += 1;
      return <actual.ThreadLinks {...props} />;
    },
  };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

let sessionScopesCustomized = false;

async function mountApp(
  threads: ReadonlyArray<FakeThread>,
  width: number,
  path?: string,
  restore?: () => Promise<void>,
  scopes?: ReadonlyArray<AuthEnvironmentScope>,
) {
  await using stack = new AsyncDisposableStack();
  const initialSize = { width: window.innerWidth, height: window.innerHeight };
  stack.defer(() => page.viewport(initialSize.width, initialSize.height));
  await page.viewport(width, 800);
  const resetTools = () => {
    useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
    useToolSidebarStore.persist.clearStorage();
    useWaitingToolStore.setState(useWaitingToolStore.getInitialState());
    usePanelThreadScopes.setState(usePanelThreadScopes.getInitialState());
  };
  resetTools();
  stack.defer(resetTools);
  useThreadContextSidebarStore.setState(useThreadContextSidebarStore.getInitialState());
  await restore?.();
  useRightPanelStore.setState({ byThreadKey: {} });
  stack.use(
    installFakeEnvironment(threads, { messageBookmarks: true, ...(scopes ? { scopes } : {}) }),
  );
  // Earlier tests share the session cache in appAtomRegistry; refresh it when scopes change.
  if (scopes !== undefined || sessionScopesCustomized) {
    sessionScopesCustomized = scopes !== undefined;
    const sessionAtom = environmentSession.sessionStateAtom(ENVIRONMENT_ID);
    if (
      appAtomRegistry.getNodes().has(sessionAtom) &&
      appAtomRegistry.get(sessionAtom)._tag !== "Initial"
    ) {
      await executeAtomQuery(appAtomRegistry, sessionAtom, { refresh: true });
    }
  }
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [path ?? `/${ENVIRONMENT_ID}/${threads[0]!.id}`] }),
  );
  await router.load();
  // AppRoot brings its own router.
  const screen = stack.use(await render(<AppRoot router={router} />, { router: false }));
  stack.defer(() => useDropdownTerminalStore.getState().close());
  if (path === undefined) {
    await expect.element(screen.getByRole("tab", { name: "Main chat" })).toBeVisible();
  }
  return { stack: stack.move(), screen, router };
}

// The thread views shortcut, mod+alt+i, with the modifier the app reads on this platform.
const THREAD_VIEWS_SHORTCUT = isMacPlatform(navigator.platform)
  ? "{Meta>}{Alt>}i{/Alt}{/Meta}"
  : "{Control>}{Alt>}i{/Alt}{/Control}";

function widthOf(selector: string) {
  const element = document.querySelector(selector);
  expect(element).not.toBeNull();
  return element!.getBoundingClientRect().width;
}

/** A main thread and a side chat of it, each with one Mark, with a draft in the focused side chat. */
async function mountSideChatWithMarks(name: string) {
  const main = threadWithHistory(`${name}-main`, 1);
  const side = {
    ...threadWithHistory(`${name}-side`, 1),
    sideChatOf: main.id,
    olderSettled: true as const,
  };
  const mark = (thread: FakeThread, excerpt: string) => ({
    threadId: thread.id,
    threadTitle: thread.title,
    messageId: MessageId.make(`mark-${thread.id}`),
    role: "assistant" as const,
    flaggedAt: "2026-01-01T00:00:00.000Z",
    doneAt: null,
    todo: true,
    excerpt,
  });
  const marks = [mark(main, "Main thread mark"), mark(side, "Side chat mark")];
  await using fixtures = new AsyncDisposableStack();
  fixtures.use(
    answerRpc(WS_METHODS.messageFollowUpsList, (input: { readonly threadId?: ThreadId }) =>
      Effect.succeed(
        marks.filter((entry) => input.threadId === undefined || entry.threadId === input.threadId),
      ),
    ),
  );
  // Each thread's agent checklist, empty, so Marks has a thread view to list its Marks in.
  fixtures.use(
    answerRpc(WS_METHODS.threadListRead, (input: { readonly threadId?: ThreadId }) =>
      Effect.succeed(
        [main, side]
          .filter((thread) => input.threadId === undefined || thread.id === input.threadId)
          .map((thread) => ({
            threadId: thread.id,
            threadTitle: thread.title,
            revision: 1,
            items: [],
            summaryNotes: "",
            childPreamble: "",
          })),
      ),
    ),
  );
  const { stack, screen } = await mountApp([main, side], 1280);
  fixtures.use(stack);
  const mainRef = scopeThreadRef(ENVIRONMENT_ID, main.id);
  const sideRef = scopeThreadRef(ENVIRONMENT_ID, side.id);
  await act(() => useRightPanelStore.getState().openSideChat(mainRef, side.id));
  const sideComposer = screen.getByRole("textbox", { name: `Message ${side.title}`, exact: true });
  await userEvent.click(sideComposer);
  await userEvent.keyboard("Side draft");
  await vi.waitFor(() =>
    expect(useComposerDraftStore.getState().getComposerDraft(sideRef)?.prompt).toBe("Side draft"),
  );
  expect(readSelectedThreadRef(mainRef)).toEqual(sideRef);
  const draftKept = async () => {
    await expect.element(sideComposer).toHaveTextContent("Side draft");
    expect(useComposerDraftStore.getState().getComposerDraft(sideRef)?.prompt).toBe("Side draft");
  };
  return { stack: fixtures.move(), screen, main, side, mainRef, sideRef, draftKept };
}

async function openMarksFromThreadActions(
  title: ReturnType<typeof page.getByRole>,
  open: "keyboard" | "pointer",
  choose: "keyboard" | "pointer",
) {
  if (open === "keyboard") {
    title.element().focus();
    await userEvent.keyboard("{Enter}");
  } else {
    await userEvent.click(title);
  }
  const marksItem = page.getByRole("menuitem", { name: "Marks" });
  await expect.element(marksItem).toBeVisible();
  if (choose === "pointer") {
    await userEvent.click(marksItem);
    return;
  }
  // A keyboard-opened menu starts on its first action.
  const actions = [
    ...marksItem.element().closest('[role="menu"]')!.querySelectorAll("button:not(:disabled)"),
  ];
  expect(document.activeElement).toBe(actions[0]);
  await userEvent.keyboard("{ArrowDown}".repeat(actions.indexOf(marksItem.element())));
  await expect.element(marksItem).toHaveFocus();
  await userEvent.keyboard("{Enter}");
}

it.each([
  { open: "keyboard", choose: "pointer" },
  { open: "keyboard", choose: "keyboard" },
  { open: "pointer", choose: "pointer" },
] as const)(
  "shows the menu's thread in Marks, locked, while a side chat of it is focused (menu opened by $open, Marks chosen by $choose)",
  async ({ open, choose }) => {
    const { stack, screen, main, mainRef, sideRef, draftKept } = await mountSideChatWithMarks(
      `menu-${open}-${choose}`,
    );
    await using _app = stack;
    await openMarksFromThreadActions(
      screen.getByRole("button", { name: `Thread actions for ${main.title}` }),
      open,
      choose,
    );
    const panel = screen.getByRole("complementary", { name: "Side panel" });
    await expect.element(panel.getByText(main.title, { exact: true })).toBeVisible();
    await expect.element(panel.getByText("Main thread mark")).toBeVisible();
    expect(panel.getByText("Side chat mark").query()).toBeNull();
    // The thread's checklist is empty, but with a Mark listed Marks is not empty.
    expect(panel.getByText(/No todos yet/).query()).toBeNull();
    await expect.element(panel.getByRole("textbox", { name: "New todo" })).toBeVisible();
    expect(useToolSidebarStore.getState()).toMatchObject({
      open: true,
      view: "checklist",
      locked: mainRef,
    });
    expect(readSelectedThreadRef(mainRef)).toEqual(sideRef);
    await draftKept();
  },
);

it("opens Marks from the toolbar on the focused side chat, and keeps the menu's lock until Unlock", async () => {
  const { stack, screen, main, mainRef, draftKept } = await mountSideChatWithMarks("menu-exit");
  await using _app = stack;
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  const toolbarMarks = screen
    .getByRole("toolbar", { name: "Side panel views" })
    .getByRole("button", { name: "Marks", exact: true });
  const shows = async (thread: "main" | "side") => {
    const [shown, hidden] =
      thread === "main"
        ? ["Main thread mark", "Side chat mark"]
        : ["Side chat mark", "Main thread mark"];
    await expect.element(panel.getByText(shown)).toBeVisible();
    expect(panel.getByText(hidden).query()).toBeNull();
    expect(useToolSidebarStore.getState()).toMatchObject({
      open: true,
      view: "checklist",
      locked: thread === "main" ? mainRef : null,
    });
  };
  await userEvent.click(toolbarMarks);
  await shows("side");
  await userEvent.click(toolbarMarks);
  await expect.element(panel).not.toBeInTheDocument();
  await openMarksFromThreadActions(
    screen.getByRole("button", { name: `Thread actions for ${main.title}` }),
    "keyboard",
    "pointer",
  );
  await shows("main");
  await userEvent.keyboard("{Escape}");
  await expect.element(panel).not.toBeInTheDocument();
  await userEvent.click(toolbarMarks);
  await shows("main");
  await userEvent.click(panel.getByRole("button", { name: "Unlock from thread" }));
  await shows("side");
  await draftKept();
});

it("keeps the chat's details in Context locked to it while a side chat tile has focus", async () => {
  const main = threadWithHistory("locked-details-main", 1);
  const side = {
    ...threadWithHistory("locked-details-side", 1),
    sideChatOf: main.id,
    olderSettled: true as const,
  };
  const { stack, screen } = await mountApp([main, side], 1280);
  await using _app = stack;
  const mainRef = scopeThreadRef(ENVIRONMENT_ID, main.id);
  await act(() => useRightPanelStore.getState().openSideChat(mainRef, side.id));
  await expect
    .element(screen.getByRole("textbox", { name: `Message ${side.title}`, exact: true }))
    .toBeVisible();
  expect(readSelectedThreadRef(mainRef)).toEqual(scopeThreadRef(ENVIRONMENT_ID, side.id));
  await act(() => {
    useToolSidebarStore.getState().dispatch({ type: "show", view: "details" });
    useToolSidebarStore.getState().dispatch({ type: "lock", thread: mainRef });
  });
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await vi.waitFor(() =>
    expect(panel.element().querySelector('[data-context-thread-details="context"]')).not.toBeNull(),
  );
  await expect.element(panel.getByText("Open conversation details")).not.toBeVisible();
});

it("offers the chooser in Work's Environments when every workspace item is turned off", async () => {
  const thread = threadWithHistory("chooser-environments", 1);
  const { stack, screen } = await mountApp([thread], 1280);
  await using _app = stack;
  await act(() =>
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
      threadDetailsItems: {
        environment: false,
        openIn: false,
        scripts: false,
        branch: false,
        gitActions: false,
        changes: false,
        servers: false,
      },
    }),
  );
  await act(() => {
    useToolSidebarStore.getState().dispatch({ type: "show", view: "work-map" });
    useToolSidebarStore.getState().dispatch({ type: "selectWorkTab", tab: "work-map:map" });
  });
  const thisThread = screen
    .getByRole("complementary", { name: "Side panel" })
    .getByRole("region", { name: "This thread", exact: true });
  await expect
    .element(thisThread.getByRole("button", { name: "Choose what to show" }))
    .toBeVisible();
});

it("covers the chat without changing the chat's or the thread list's width", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("cover", 2)], 1280);
  await using _app = stack;
  const widths = () => ({
    main: widthOf("main"),
    chat: widthOf("[data-thread-tiling]"),
    threads: widthOf("[data-app-sidebar]"),
  });
  const before = widths();
  const terminalToggle = document.querySelector(
    "[data-sidebar-control] [data-dropdown-terminal-toggle]",
  );
  expect(terminalToggle).not.toBeNull();
  await userEvent.click(
    screen
      .getByRole("toolbar", { name: "Side panel views" })
      .getByRole("button", { name: "Context", exact: true }),
  );
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expect.element(panel).toBeVisible();
  expect(panel.element().getBoundingClientRect().width).toBeCloseTo(300, 2);
  expect(widths()).toEqual(before);
  expect(document.querySelector("[data-sidebar-control] [data-dropdown-terminal-toggle]")).toBe(
    terminalToggle,
  );
  await act(() => useToolSidebarStore.getState().dispatch({ type: "resize", width: 640 }));
  await vi.waitFor(() => expect(panel.element().getBoundingClientRect().width).toBe(640));
  expect(widths()).toEqual(before);
  await userEvent.click(panel.getByRole("button", { name: "Maximize side panel" }));
  await expect
    .element(panel.getByRole("button", { name: "Restore side panel size" }))
    .toBeVisible();
  expect(widthOf("[data-app-sidebar]")).toBe(before.threads);
  await expect.element(screen.getByRole("navigation", { name: "Threads" })).toBeVisible();
  await userEvent.click(panel.getByRole("button", { name: "Close side panel" }));
  await expect.element(panel).not.toBeInTheDocument();
  expect(widths()).toEqual(before);
});

it("fills the workspace height and allows sending from the exposed composer while pinned", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("send-with-panel", 1)], 1280);
  await using _app = stack;
  const toolbar = screen.getByRole("toolbar", { name: "Side panel views" });
  const inbox = toolbar.getByRole("button", { name: "Feed", exact: true });
  await userEvent.click(inbox);
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  const composer = document.querySelector("[data-chat-composer-stack]")!;
  const workspace = document.querySelector("[data-tool-sidebar-layout]")!;
  await expect.element(inbox).toHaveAttribute("aria-pressed", "true");
  await vi.waitFor(() => {
    const bounds = panel.element().getBoundingClientRect();
    const canvas = workspace.getBoundingClientRect();
    // The panel covers the chat column, and the composer pads itself clear of it.
    expect(bounds.left).toBeLessThan(workspace.getBoundingClientRect().right);
    expect(composer.getBoundingClientRect().right).toBeLessThanOrEqual(bounds.left);
    expect(bounds.top).toBeCloseTo(canvas.top);
    expect(bounds.bottom).toBeCloseTo(canvas.bottom);
  });
  await userEvent.click(panel.getByRole("button", { name: "Pin side panel" }));
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("thread.visit"),
  );
  await acknowledgePendingCommand();
  await userEvent.click(page.getByTestId("composer-editor"));
  await expect.element(panel).toBeVisible();
  await userEvent.keyboard("Check the report{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("message.dispatch"),
  );
  await expect.element(panel).toBeVisible();
});

it("keeps a floating tool above a growing composer", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("floating-draft", 1)], 1280);
  await using _app = stack;
  await screen.getByRole("button", { name: "Feed", exact: true }).click();
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await panel.getByRole("button", { name: "Float tool", exact: true }).click();
  const composer = document.querySelector<HTMLElement>("[data-chat-composer-stack]")!;
  const originalHeight = panel.element().getBoundingClientRect().height;
  composer.style.minHeight = "360px";
  await vi.waitFor(() => {
    const bounds = panel.element().getBoundingClientRect();
    const draft = composer.getBoundingClientRect();
    expect(bounds.left).toBeLessThan(draft.right);
    expect(bounds.bottom).toBeLessThan(draft.top);
    expect(bounds.height).toBeLessThan(originalHeight);
  });
  composer.style.removeProperty("min-height");
  await vi.waitFor(() =>
    expect(panel.element().getBoundingClientRect().height).toBe(originalHeight),
  );
});

it("gives the thread list the whole left sidebar and opens thread views on the right", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("no-rail", 1)], 1280);
  await using _app = stack;
  expect(document.querySelector('nav[aria-label="Sidebar views"]')).toBeNull();
  const sidebar = document.querySelector('[data-app-sidebar] [data-sidebar="sidebar"]');
  const list = document.querySelector('[data-app-sidebar] [data-slot="scroll-area-viewport"]');
  expect(sidebar).not.toBeNull();
  expect(list).not.toBeNull();
  // The rail took 44 px beside the list; only the sidebar's border may remain.
  expect(list!.getBoundingClientRect().width).toBeGreaterThanOrEqual(
    sidebar!.getBoundingClientRect().width - 2,
  );
  await act(() => useToolSidebarStore.setState({ view: "calendar", threadView: "links" }));
  await userEvent.keyboard(THREAD_VIEWS_SHORTCUT);
  await expect.element(screen.getByRole("complementary", { name: "Side panel" })).toBeVisible();
  expect(useToolSidebarStore.getState()).toMatchObject({ open: true, view: "links" });
  await userEvent.keyboard(THREAD_VIEWS_SHORTCUT);
  await expect
    .element(screen.getByRole("complementary", { name: "Side panel" }))
    .not.toBeInTheDocument();
});

it("moves focus into the side panel, tabs through it and out while pinned, and returns focus on Escape", async () => {
  const thread = threadWithHistory("focus", 1);
  const { stack, screen } = await mountApp([thread], 1280);
  await using _app = stack;
  const icon = screen
    .getByRole("toolbar", { name: "Side panel views" })
    .getByRole("button", { name: "Library", exact: true });
  icon.element().focus();
  await userEvent.keyboard("{Enter}");
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expect.element(panel.getByRole("heading", { name: "Library", level: 2 })).toHaveFocus();
  await expect.element(icon).toHaveAttribute("aria-pressed", "true");

  const reached: string[] = [];
  const inPanel = () => document.activeElement?.closest("#side-area") !== null;
  for (let step = 0; step < 30 && inPanel(); step += 1) {
    await userEvent.tab();
    if (inPanel()) reached.push(document.activeElement?.getAttribute("aria-label") ?? "");
    if (document.activeElement?.getAttribute("aria-label") === "Pin side panel") {
      await userEvent.keyboard("{Enter}");
    }
  }
  expect(reached).toEqual(
    expect.arrayContaining(["Pin side panel", "Lock to thread", "Maximize side panel"]),
  );
  expect(inPanel()).toBe(false);
  expect(useToolSidebarStore.getState()).toMatchObject({ open: true, pinned: true });
  await userEvent.keyboard("{Escape}");
  expect(useToolSidebarStore.getState().open).toBe(true);

  await userEvent.tab({ shift: true });
  for (let step = 0; step < 30 && !inPanel(); step += 1) await userEvent.tab({ shift: true });
  expect(inPanel()).toBe(true);
  // A keyboard-focused control's tooltip is the topmost layer, so it takes the first Escape.
  for (let press = 0; press < 2 && useToolSidebarStore.getState().open; press += 1) {
    await userEvent.keyboard("{Escape}");
  }
  await expect.element(panel).not.toBeInTheDocument();
  await expect.element(icon).toHaveFocus();
});

it("lets a filter clear on Escape first, then closes the panel on the next Escape", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("escape", 1)], 1280);
  await using _app = stack;
  await act(() => {
    const panel = useToolSidebarStore.getState();
    panel.dispatch({ type: "show", view: "links" });
    panel.dispatch({ type: "resize", width: 560 });
  });
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  const filter = panel.getByRole("searchbox", { name: "Filter links" });
  await userEvent.click(filter);
  await userEvent.keyboard("docs");
  await expect.element(filter).toHaveValue("docs");
  await userEvent.keyboard("{Escape}");
  await expect.element(filter).toHaveValue("");
  expect(useToolSidebarStore.getState().open).toBe(true);
  await userEvent.keyboard("{Escape}");
  await expect.element(panel).not.toBeInTheDocument();
});

it("hides the drop-down terminal under a full-width sheet and closes the sheet when the terminal opens", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("sheet", 1)], 390);
  await using _app = stack;
  await act(() => useDropdownTerminalStore.getState().toggle());
  const terminal = page.getByRole("region", { name: "Drop-down terminal" });
  await expect.element(terminal).toBeVisible();
  const terminalElement = terminal.element() as HTMLElement;
  await userEvent.click(screen.getByRole("button", { name: "Toggle side panel", exact: true }));
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  const close = panel.getByRole("button", { name: "Close side panel" });
  await expect.element(close).toBeVisible();
  await vi.waitFor(() => expect(getComputedStyle(terminalElement).visibility).toBe("hidden"));
  expect(terminalElement.inert).toBe(true);
  const box = close.element().getBoundingClientRect();
  expect(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)).toBe(
    close.element().closest("button") ?? close.element(),
  );
  await userEvent.click(close);
  await expect.element(panel).not.toBeInTheDocument();
  await expect.element(terminal).toBeVisible();

  await act(() => useDropdownTerminalStore.getState().close());
  await act(() => useToolSidebarStore.getState().dispatch({ type: "show", view: "links" }));
  await expect.element(panel).toBeVisible();
  await act(() => useDropdownTerminalStore.getState().toggle());
  await expect.element(terminal).toBeVisible();
  expect(useToolSidebarStore.getState().open).toBe(false);
});

it("restores a maximized side panel when the drop-down terminal opens beside it", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("beside", 1)], 1280);
  await using _app = stack;
  await act(() => {
    useToolSidebarStore.getState().dispatch({ type: "show", view: "links" });
    useToolSidebarStore.getState().dispatch({ type: "maximize" });
  });
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expect
    .element(panel.getByRole("button", { name: "Restore side panel size" }))
    .toBeVisible();
  await act(() => useDropdownTerminalStore.getState().toggle());
  const terminal = page.getByRole("region", { name: "Drop-down terminal" });
  await expect.element(terminal).toBeVisible();
  await expect.element(panel.getByRole("button", { name: "Maximize side panel" })).toBeVisible();
  await vi.waitFor(() =>
    expect(terminal.element().getBoundingClientRect().right).toBe(
      panel.element().getBoundingClientRect().left,
    ),
  );
  expect(panel.element().getBoundingClientRect().width).toBe(300);
  const toggle = screen.getByRole("button", { name: "Drop-down terminal", exact: true });
  await expect.element(toggle).toBeInTheDocument();
  await userEvent.click(terminal.getByRole("button", { name: "Close drop-down terminal" }));
  await expect.element(terminal).not.toBeInTheDocument();
  await userEvent.click(panel.getByRole("button", { name: "Close side panel" }));
  await expect.element(toggle).toBeVisible();
});

it("stops the drop-down terminal at the side panel in either opening order and clears the header controls", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("edges", 1)], 1280);
  await using _app = stack;
  const root = document.documentElement;
  const terminal = page.getByRole("region", { name: "Drop-down terminal" });
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  const terminalRight = () => terminal.element().getBoundingClientRect().right;
  const panelLeft = () => panel.element().getBoundingClientRect().left;

  await act(() => useDropdownTerminalStore.getState().toggle());
  await expect.element(terminal).toBeVisible();
  expect(terminalRight()).toBe(root.clientWidth);
  await act(() => useToolSidebarStore.getState().dispatch({ type: "show", view: "links" }));
  await expect.element(panel).toBeVisible();
  await vi.waitFor(() => expect(terminalRight()).toBe(panelLeft()));
  // Set on the document or the panel, these would restyle every element under them.
  expect(root.style.getPropertyValue("--side-area-cover-right")).toBe("");
  expect((panel.element() as HTMLElement).style.getPropertyValue("--side-area-header-right")).toBe(
    "",
  );
  const globalControls = document.querySelector("[data-workspace-global-controls]")!;
  const headerControls = panel.getByRole("group", { name: "Side panel controls" }).element();
  expect(headerControls.getBoundingClientRect().right).toBeLessThanOrEqual(
    globalControls.getBoundingClientRect().left,
  );

  const beforeLabels = panelLeft();
  await act(() => useToolSidebarStore.getState().dispatch({ type: "toggleStripLabels" }));
  await vi.waitFor(() => expect(panelLeft()).toBeLessThan(beforeLabels));
  await vi.waitFor(() => expect(terminalRight()).toBe(panelLeft()));
  await act(() => useToolSidebarStore.getState().dispatch({ type: "toggleStripLabels" }));
  await vi.waitFor(() => expect(terminalRight()).toBe(beforeLabels));
  await act(() => useToolSidebarStore.getState().dispatch({ type: "resize", width: 640 }));
  await vi.waitFor(() => expect(panel.element().getBoundingClientRect().width).toBe(640));
  await vi.waitFor(() => expect(terminalRight()).toBe(panelLeft()));
  expect(headerControls.getBoundingClientRect().right).toBeLessThanOrEqual(
    globalControls.getBoundingClientRect().left,
  );

  await act(() => useDropdownTerminalStore.getState().close());
  await expect.element(terminal).not.toBeInTheDocument();
  await act(() => useDropdownTerminalStore.getState().toggle());
  await expect.element(terminal).toBeVisible();
  await vi.waitFor(() => expect(terminalRight()).toBe(panelLeft()));

  await act(() => useToolSidebarStore.getState().dispatch({ type: "close" }));
  await expect.element(panel).not.toBeInTheDocument();
  await vi.waitFor(() => expect(terminalRight()).toBe(root.clientWidth));
});

it("renders Links once when the panel opens and not again when it resizes", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("links-renders", 2)], 1280);
  await using _app = stack;
  linksRenders.count = 0;
  await userEvent.click(
    screen
      .getByRole("toolbar", { name: "Side panel views" })
      .getByRole("button", { name: "Library", exact: true }),
  );
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expect.element(panel.getByRole("region", { name: "Library" })).toBeVisible();
  expect(linksRenders.count).toBe(1);
  await act(() => useToolSidebarStore.getState().dispatch({ type: "resize", width: 420 }));
  await vi.waitFor(() => expect(panel.element().getBoundingClientRect().width).toBe(420));
  expect(linksRenders.count).toBe(1);
});

it("closes an unpinned side panel on a click outside it", async () => {
  const thread = threadWithHistory("outside", 1);
  const { stack, screen } = await mountApp([thread], 1280);
  await using _app = stack;
  await userEvent.click(
    screen
      .getByRole("toolbar", { name: "Side panel views" })
      .getByRole("button", { name: "Context", exact: true }),
  );
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expect.element(panel).toBeVisible();
  await userEvent.click(screen.getByRole("textbox", { name: `Message ${thread.title}` }));
  await expect.element(panel).not.toBeInTheDocument();
});

it("loads Marks only for the last of ten quick switches, showing the view at once", async () => {
  const threads = Array.from({ length: 10 }, (_, index) => threadWithHistory(`walk-${index}`, 1));
  const { stack, screen, router } = await mountApp(threads, 1280);
  await using _app = stack;
  const started: string[] = [];
  const interrupted: string[] = [];
  const inFlight = new Map<ThreadId, number>();
  let maxThreadsInFlight = 0;
  const hold = (method: string) => (input: { readonly threadId: ThreadId; savedOnly?: boolean }) =>
    Effect.suspend(() => {
      started.push(`${method}${input.savedOnly ? " saved" : ""} ${input.threadId}`);
      inFlight.set(input.threadId, (inFlight.get(input.threadId) ?? 0) + 1);
      maxThreadsInFlight = Math.max(maxThreadsInFlight, inFlight.size);
      return Effect.never;
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          interrupted.push(`${method} ${input.threadId}`);
          const left = (inFlight.get(input.threadId) ?? 1) - 1;
          if (left === 0) inFlight.delete(input.threadId);
          else inFlight.set(input.threadId, left);
        }),
      ),
    );
  using _list = answerRpc(WS_METHODS.threadListRead, hold("listRead"));
  using _artifacts = answerRpc(WS_METHODS.threadArtifactList, hold("artifactList"));
  await act(() => {
    useToolSidebarStore.getState().dispatch({ type: "show", view: "checklist" });
    useToolSidebarStore.getState().dispatch({ type: "pin" });
  });
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expect.element(panel).toBeVisible();
  await vi.waitFor(() =>
    expect(started.toSorted()).toEqual([
      `artifactList ${threads[0]!.id}`,
      `listRead saved ${threads[0]!.id}`,
      `listRead ${threads[0]!.id}`,
    ]),
  );
  started.length = 0;
  using _timers = fakeTimers();
  for (const thread of threads.slice(1)) {
    await act(() => router.navigate({ to: `/${ENVIRONMENT_ID}/${thread.id}` }));
  }
  expect(started).toEqual([]);
  await vi.waitFor(() => expect(inFlight.size).toBe(0));
  await expect.element(panel.getByRole("region", { name: "Marks" })).toBeVisible();
  expect(panel.element().querySelector('[data-slot="skeleton"]')).toBeNull();
  interrupted.length = 0;
  const last = threads.at(-1)!.id;
  const lastList = threadListRead({
    environmentId: ENVIRONMENT_ID,
    input: { threadId: last, all: true },
  });
  // The rest ends on a timer outside any act scope, as it does in the app. The final query must be
  // subscribed in that same task: an unsubscribed node is collected by the registry's next task,
  // which interrupts the request it just started.
  vi.advanceTimersByTime(SIDE_AREA_SETTLE_MS);
  expect(appAtomRegistry.getNodes().get(lastList)?.listeners.size ?? 0).toBeGreaterThan(0);
  await vi.waitFor(() =>
    expect(started.toSorted()).toEqual([
      `artifactList ${last}`,
      `listRead saved ${last}`,
      `listRead ${last}`,
    ]),
  );
  await act(async () => {});
  // The final thread's pair is sent once and kept, not sent, interrupted and sent again.
  expect(started.toSorted()).toEqual([
    `artifactList ${last}`,
    `listRead saved ${last}`,
    `listRead ${last}`,
  ]);
  expect(interrupted).toEqual([]);
  expect(maxThreadsInFlight).toBe(1);
  expect(useToolSidebarStore.getState().open).toBe(true);
});

it("loads Work's Activity only for the last of several quick thread switches", async () => {
  const threads = Array.from({ length: 4 }, (_, index) => threadWithHistory(`runs-${index}`, 1));
  const { stack, screen, router } = await mountApp(threads, 1280);
  await using _app = stack;
  const started: string[] = [];
  using _timeline = answerRpc(
    WS_METHODS.threadTimelineGet,
    (input: { readonly threadId: ThreadId }) =>
      Effect.suspend(() => {
        started.push(input.threadId);
        return Effect.never;
      }),
  );
  await act(() => {
    const { dispatch } = useToolSidebarStore.getState();
    dispatch({ type: "show", view: "work-map", section: "work-map:activity" });
    dispatch({ type: "pin" });
  });
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expect.element(panel.getByRole("region", { name: "Activity" })).toBeVisible();
  await vi.waitFor(() => expect(started).toEqual([threads[0]!.id]));
  started.length = 0;
  using _timers = fakeTimers();
  for (const thread of threads.slice(1)) {
    await act(() => router.navigate({ to: `/${ENVIRONMENT_ID}/${thread.id}` }));
  }
  expect(started).toEqual([]);
  vi.advanceTimersByTime(SIDE_AREA_SETTLE_MS);
  await vi.waitFor(() => expect(started).toEqual([threads.at(-1)!.id]));
});

it("moves each part of the thread's details card into the view that holds it", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("details-parts", 1)], 1280);
  await using _app = stack;
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  const partShown = (part: string) =>
    panel.element().querySelector(`[data-context-thread-details="${part}"]`) !== null;
  const show = (action: SideAreaAction) =>
    act(() => useToolSidebarStore.getState().dispatch(action));

  await show({ type: "show", view: "work-map", section: "work-map:map" });
  await expect.element(panel.getByRole("region", { name: "This thread" })).toBeVisible();
  await vi.waitFor(() => expect(partShown("environment")).toBe(true));
  expect(partShown("context")).toBe(false);

  await show({ type: "show", view: "work-map", section: "work-map:activity" });
  await vi.waitFor(() => expect(partShown("lineage")).toBe(true));
  expect(partShown("environment")).toBe(false);

  await show({ type: "show", view: "automations" });
  await expect.element(panel.getByRole("heading", { name: "Automations", level: 2 })).toBeVisible();
  expect(DETAILS_PARTS.filter(partShown)).toEqual([]);

  await show({ type: "show", view: "details" });
  await expect.element(panel.getByRole("heading", { name: "Context", level: 2 })).toBeVisible();
  await vi.waitFor(() => expect(partShown("context")).toBe(true));
  expect(DETAILS_PARTS.filter(partShown)).toEqual(["context"]);
});

it("keeps a global view in the side panel, with tile and maximize controls but no page", async () => {
  const thread = threadWithHistory("no-page", 1);
  const { stack, screen, router } = await mountApp([thread], 1280);
  await using _app = stack;
  const threadPath = `/${ENVIRONMENT_ID}/${thread.id}`;
  await act(() => useToolSidebarStore.getState().dispatch({ type: "show", view: "calendar" }));
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expect.element(panel.getByRole("heading", { name: "Calendar", level: 2 })).toBeVisible();
  expect(panel.getByRole("button", { name: /as a page/ }).query()).toBeNull();
  await userEvent.click(panel.getByRole("button", { name: "Maximize side panel" }));
  await expect.element(panel).toHaveAttribute("data-side-area", "maximized");
  expect(panel.getByRole("button", { name: /as a page/ }).query()).toBeNull();
  await userEvent.click(panel.getByRole("button", { name: "Restore side panel size" }));
  await userEvent.click(panel.getByRole("button", { name: "Open as tile" }));
  await expect.element(screen.getByRole("tab", { name: "Calendar", exact: true })).toBeVisible();
  expect(router.state.location.pathname).toBe(threadPath);
  await expect.element(screen.getByRole("tab", { name: "Main chat" })).toBeVisible();
});

it.each([1280, 390])(
  "opens a legacy view link's tool in the side panel at %i px",
  async (width) => {
    const { stack, screen, router } = await mountApp(
      [threadWithHistory("legacy-view", 1)],
      width,
      "/view/calendar",
    );
    await using _app = stack;
    // The start page hands over to the default place, and the tool stays open beside it.
    await vi.waitFor(() => expect(router.state.location.pathname).not.toMatch(/^\/(view\/.*)?$/));
    expect(screen.getByRole("heading", { name: "Calendar", level: 1 }).query()).toBeNull();
    const panel = screen.getByRole("complementary", { name: "Side panel" });
    await expect
      .element(
        width === 1280
          ? panel.getByRole("heading", { name: "Calendar", level: 2 })
          : panel.getByRole("button", { name: /^View: Calendar/ }),
      )
      .toBeVisible();
  },
);

it("opens legacy Work, Pull requests and initiative links in the side panel", async () => {
  const thread = threadWithHistory("legacy-work", 1);
  const { stack, screen, router } = await mountApp(
    [thread],
    1280,
    "/view/work-map?tab=work-map%3Aactivity",
  );
  await using _app = stack;
  // The start page hands over to the default place, and the tool stays open beside it.
  await vi.waitFor(() => expect(router.state.location.pathname).not.toMatch(/^\/(view\/.*)?$/));
  expect(useToolSidebarStore.getState()).toMatchObject({
    open: true,
    view: "work-map",
    workTab: "work-map:activity",
  });

  const threadPath = `/${ENVIRONMENT_ID}/${thread.id}`;
  await act(() => router.navigate({ href: threadPath }));
  await expect.element(screen.getByRole("tab", { name: "Main chat" })).toBeVisible();

  await act(() =>
    router.navigate({
      href: `/pull-requests?repository=acme%2Fweb&number=7&selectedProjectId=project-1&selectedEnvironmentId=${ENVIRONMENT_ID}`,
    }),
  );
  // From a thread, the link opens beside it and stays there.
  await vi.waitFor(() => expect(router.state.location.pathname).toBe(threadPath));
  expect(useToolSidebarStore.getState()).toMatchObject({
    open: true,
    view: "work-map",
    workTab: "work-map:pull-requests",
  });
  expect(
    selectSelectedRightPanelSurface(
      useRightPanelStore.getState().byThreadKey,
      pullRequestWorkPanelRef(PULL_REQUESTS_PANEL_REF, scopeThreadRef(ENVIRONMENT_ID, thread.id)),
    ),
  ).toMatchObject({ kind: "pull-request", repository: "acme/web", number: 7 });

  await act(() => useToolSidebarStore.getState().dispatch({ type: "close" }));
  // A valid id that no computer holds, as a deleted arc's.
  const deleted = "00000000-0000-4000-8000-0000000000d1";
  await act(() =>
    router.navigate({
      href: `/initiatives/${deleted}?initiativeEnvironment=${ENVIRONMENT_ID}&returnEnvironment=${ENVIRONMENT_ID}&returnThread=${thread.id}`,
    }),
  );
  await vi.waitFor(() => expect(router.state.location.pathname).toBe(threadPath));
  expect(useToolSidebarStore.getState()).toMatchObject({
    open: true,
    view: "work-map",
    workTab: "work-map:initiative",
    arc: `initiative:${ENVIRONMENT_ID}:${deleted}:false:`,
  });
  // Whoever followed the link hears that the arc is gone; later the page is only back where it was.
  const missing = page.getByText("Arc not found.", { exact: true });
  await expect.element(missing).toBeVisible();
  for (const tab of ["work-map:workmap", "work-map:initiative"] as const)
    await act(() => useToolSidebarStore.getState().dispatch({ type: "selectWorkTab", tab }));
  await expect.element(page.getByText("No arcs yet.", { exact: true })).toBeVisible();
  await expect.element(missing).not.toBeInTheDocument();
  // Forgotten for good, so losing the connection cannot bring it back.
  expect(useToolSidebarStore.getState().arc).toBeNull();
});

it("closes a global view's panel on the first Escape after a thread view was maximized", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("escape", 1)], 1280);
  await using _app = stack;
  await act(() => {
    const { dispatch } = useToolSidebarStore.getState();
    dispatch({ type: "show", view: "checklist" });
    dispatch({ type: "maximize" });
    dispatch({ type: "show", view: "calendar" });
  });
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expect.element(panel).toHaveAttribute("data-side-area", "maximized");
  panel.getByRole("heading", { name: "Calendar", level: 2 }).element().focus();
  await userEvent.keyboard("{Escape}");
  await expect.element(panel).not.toBeInTheDocument();
});

it.each(["Work", "Usage"])("opens %s in the same side panel from the tools rail", async (name) => {
  const { stack, screen } = await mountApp([threadWithHistory("picker", 1)], 1280);
  await using _app = stack;
  const toolbar = screen.getByRole("toolbar", { name: "Side panel views" });
  await userEvent.click(toolbar.getByRole("button", { name, exact: true }));
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expect.element(panel.getByRole("heading", { name, exact: true })).toBeVisible();
});

it("opens Shortcut reference with the keyboard from the named slash button", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("shortcuts-footer", 1)], 1280);
  await using _app = stack;
  const threads = screen.getByRole("navigation", { name: "Threads" });
  await expect
    .element(threads.getByRole("button", { name: "Settings", exact: true }))
    .toBeVisible();
  const shortcutReference = threads.getByRole("button", {
    name: "Shortcut reference",
    exact: true,
  });
  await expect.element(shortcutReference).toBeVisible();
  expect(shortcutReference.element().querySelector(".lucide-slash")).toBeInTheDocument();
  await userEvent.hover(shortcutReference);
  await expect.element(page.getByText("Shortcut reference", { exact: true })).toBeVisible();
  shortcutReference.element().focus();
  await userEvent.keyboard("{Enter}");
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expect.element(panel.getByRole("heading", { name: "Shortcut reference" })).toBeVisible();
  await expect.element(panel.getByRole("link", { name: "Weavewing user guides" })).toBeVisible();
});

it("keeps the thread on screen when a legacy view link opens its view beside it", async () => {
  const thread = threadWithHistory("legacy-in-app", 1);
  const { stack, screen, router } = await mountApp([thread], 1280);
  await using _app = stack;
  const threadPath = `/${ENVIRONMENT_ID}/${thread.id}`;
  await act(() => router.navigate({ to: "/view/$viewId", params: { viewId: "checklist" } }));
  await vi.waitFor(() => expect(router.state.location.pathname).toBe(threadPath));
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expect.element(panel.getByRole("heading", { name: "Marks", level: 2 })).toBeVisible();
  await act(() => router.navigate({ to: "/view/$viewId", params: { viewId: "no-such-view" } }));
  await vi.waitFor(() => expect(router.state.location.pathname).toBe(threadPath));
  await expect.element(panel.getByRole("heading", { name: "Marks", level: 2 })).toBeVisible();
  await expect.element(screen.getByRole("tab", { name: "Main chat" })).toBeVisible();
});

it("shows the thread a view was opened for when its destination focuses another thread", async () => {
  const [alpha, beta] = [threadWithHistory("target-alpha", 1), threadWithHistory("target-beta", 1)];
  const { stack, router } = await mountApp([alpha, beta], 1280);
  await using _app = stack;
  const betaRef = scopeThreadRef(ENVIRONMENT_ID, beta.id);
  // Beta's tiles focus a side chat of Alpha, so arriving there selects Alpha.
  await act(() => useRightPanelStore.getState().openSideChat(betaRef, alpha.id));
  await act(async () => {
    useThreadContextSidebarStore.getState().show("links", {
      thread: betaRef,
      section: "links:artifacts",
      artifactId: "review",
      arriving: true,
    });
    await router.navigate({ to: `/${ENVIRONMENT_ID}/${beta.id}` });
  });
  const panel = page.getByRole("complementary", { name: "Side panel" });
  await expect.element(panel.getByText(beta.title, { exact: true })).toBeVisible();
  expect(useToolSidebarStore.getState()).toMatchObject({
    open: true,
    view: "links",
    libraryTab: "links:artifacts",
    locked: betaRef,
    arrival: null,
  });
});

it("keeps a view opened for another thread open when the navigation to it arrives", async () => {
  const [here, there] = [threadWithHistory("review-here", 1), threadWithHistory("review-there", 1)];
  const { stack, router } = await mountApp([here, there], 1280);
  await using _app = stack;
  const thereRef = scopeThreadRef(ENVIRONMENT_ID, there.id);
  // What a review reminder does from another thread: open the view, then navigate there.
  await act(async () => {
    useThreadContextSidebarStore.getState().show("links", {
      thread: thereRef,
      section: "links:artifacts",
      artifactId: "review",
      arriving: true,
    });
    await router.navigate({ to: `/${ENVIRONMENT_ID}/${there.id}` });
  });
  await expect.element(page.getByRole("complementary", { name: "Side panel" })).toBeVisible();
  expect(useToolSidebarStore.getState()).toMatchObject({
    open: true,
    view: "links",
    libraryTab: "links:artifacts",
    arrival: null,
  });
  await act(() => router.navigate({ to: `/${ENVIRONMENT_ID}/${here.id}` }));
  await expect
    .element(page.getByRole("complementary", { name: "Side panel" }))
    .not.toBeInTheDocument();
});

const waitingThread = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("waiting-host"));
const waitingTask: ReadonlyArray<WaitingItemSummary> = [
  { kind: "task", ref: "T1", key: "task-1", title: "Rotate the webhook secret", state: "open" },
];
const emptyWorkspace: ThreadWorkspace = {
  threadId: waitingThread.threadId,
  revision: 1,
  items: [],
  artifacts: [],
  questions: [],
  summaryNotes: "",
  childPreamble: "",
  updatedAt: null,
};

it.each([
  ["a waiting task", { name: "T1: Rotate the webhook secret" }, "questions"],
  ["the composer's Artifacts button", { name: "Artifacts", exact: true }, "links"],
] as const)(
  "keeps an unpinned panel open when %s outside it opens a view",
  async (_caller, button, view) => {
    const { stack, screen } = await mountApp([threadWithHistory("outside-open", 1)], 1280);
    await using _app = stack;
    // A second root outside the panel, as the waiting strip and the composer are.
    await using outside = await render(
      <div style={{ position: "fixed", left: 280, top: 120, width: 600, zIndex: 50 }}>
        <WaitingItemsList
          threadRef={waitingThread}
          groups={groupWaitingItems(waitingTask)}
          workspace={emptyWorkspace}
          unlisted={0}
          hasQuestions={false}
        />
        <ThreadReviewsButton threadRef={waitingThread} />
      </div>,
    );
    await act(() => useToolSidebarStore.getState().dispatch({ type: "show", view: "links" }));
    const panel = screen.getByRole("complementary", { name: "Side panel" });
    await expect.element(panel).toBeVisible();
    await userEvent.click(outside.getByRole("button", button));
    await expect.element(panel.getByRole("region", { name: viewTitle(view) })).toBeVisible();
    expect(useToolSidebarStore.getState()).toMatchObject({ open: true, view });
  },
);

function viewTitle(view: "questions" | "links") {
  return view === "questions" ? "Collaboration" : "Library";
}

it("closes the thread drawer and focuses the panel when the shortcut opens it on a phone", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("phone-drawer", 1)], 390);
  await using _app = stack;
  await userEvent.click(screen.getByRole("button", { name: /^Toggle main sidebar/ }));
  const drawer = page.getByRole("navigation", { name: "Threads" });
  await expect.element(drawer).toBeVisible();
  await userEvent.keyboard(THREAD_VIEWS_SHORTCUT);
  const panel = page.getByRole("complementary", { name: "Side panel" });
  await expect.element(panel).toBeVisible();
  await expect.element(drawer).not.toBeInTheDocument();
  await expect
    .element(panel.getByRole("button", { name: /^View: .*Choose a view$/ }))
    .toHaveFocus();
});

it.each([false, true])(
  "closes the phone drawer and focuses Feed with an existing panel: %s",
  async (existingPanel) => {
    const { stack, screen } = await mountApp([threadWithHistory("phone-inbox", 1)], 390);
    await using _app = stack;
    if (existingPanel) {
      await act(() => {
        const panel = useToolSidebarStore.getState();
        panel.dispatch({ type: "show", view: "work-map", section: "work-map:activity" });
        panel.dispatch({ type: "pin" });
      });
    }
    await userEvent.click(screen.getByRole("button", { name: /^Toggle main sidebar/ }));
    const drawer = page.getByRole("navigation", { name: "Threads" });
    await expect.element(drawer).toBeVisible();
    // As the thread list's Waiting on you row or a notification does.
    await act(() => openInbox());
    expect(document.querySelector('[data-mobile="true"][data-open]')).toBeNull();
    await expect.element(page.getByRole("complementary", { name: "Side panel" })).toBeVisible();
    await expect.element(drawer).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: /^View: Feed/ })).toHaveFocus();
  },
);

it("counts Marks and flags Links on the strip from held data only", async () => {
  const [held, other] = [threadWithHistory("count-held", 1), threadWithHistory("count-other", 1)];
  const requested: string[] = [];
  const item = (id: string, linkStates?: ThreadWorkspace["items"][number]["linkStates"]) => ({
    id,
    text: id,
    state: "open" as const,
    owner: "agent" as const,
    createdAt: "2026-11-13T00:00:00.000Z",
    doneAt: null,
    details: "",
    parentId: null,
    links: [],
    ...(linkStates ? { linkStates } : {}),
  });
  using _workspace = answerRpc(WS_METHODS.threadWorkspaceGet, (input: { threadId: ThreadId }) =>
    Effect.sync(() => {
      requested.push(input.threadId);
      return {
        ...emptyWorkspace,
        threadId: input.threadId,
        items: [
          item("first", [
            { type: "ticket", target: "TK-1", state: "needs_review", label: "Review" },
          ]),
          { ...item("second"), owner: "you" as const },
        ],
      } satisfies ThreadWorkspace;
    }),
  );
  const { stack, screen } = await mountApp([held, other], 1280);
  await using _app = stack;
  // The collapsed-sidebar attention dot keeps the selected thread's workspace loaded.
  await vi.waitFor(() => expect(requested).toContain(held.id));
  const toolbar = screen.getByRole("toolbar", { name: "Side panel views" });
  const checklist = toolbar.getByRole("button", { name: "Marks", exact: true });
  const links = toolbar.getByRole("button", { name: "Library", exact: true });
  await expect.element(checklist.getByText("1")).toBeVisible();
  await expect.element(links.getByText("Needs review")).toBeInTheDocument();
  await act(() =>
    useToolSidebarStore
      .getState()
      .dispatch({ type: "setHidden", view: "links", hidden: true, strip: true }),
  );
  await expect.element(links).not.toBeInTheDocument();
  const settings = toolbar.getByRole("button", { name: "Side panel settings" });
  await expect.element(settings.getByText("Needs review")).toBeInTheDocument();
  requested.length = 0;
  await act(() =>
    useToolSidebarStore
      .getState()
      .dispatch({ type: "lock", thread: scopeThreadRef(ENVIRONMENT_ID, other.id) }),
  );
  await expect.element(checklist.getByText("1")).not.toBeInTheDocument();
  expect(requested).not.toContain(other.id);
  await act(() =>
    useToolSidebarStore
      .getState()
      .dispatch({ type: "setHidden", view: "links", hidden: false, strip: true }),
  );
  await expect.element(links).toBeVisible();
  expect(requested).not.toContain(other.id);
});

it("searches and sorts a thread's artifacts in Library, naming a way out of an empty filter", async () => {
  const thread = threadWithHistory("library-artifacts", 1);
  const artifact = (id: string, title: string, createdAt: string, questions = 0) => ({
    id,
    title,
    format: "markdown" as const,
    versions: [
      {
        version: 1,
        title,
        format: "markdown" as const,
        content: `${title} body\n\n`.repeat(id === "review" ? 100 : 1),
        createdAt,
        answers: {},
        questions: Array.from({ length: questions }, (_, index) => ({
          id: `q${index}`,
          prompt: "Which?",
          options: [],
          recommendedOptionIds: [],
          multiSelect: false,
        })),
      },
    ],
  });
  using _workspace = answerRpc(WS_METHODS.threadWorkspaceGet, (input: { threadId: ThreadId }) =>
    Effect.succeed({
      ...emptyWorkspace,
      threadId: input.threadId,
      artifacts: [
        artifact("plan", "Rollout plan", "2026-12-01T00:00:00.000Z"),
        artifact("review", "API review", "2026-12-03T00:00:00.000Z"),
        artifact("asks", "Open questions", "2026-11-20T00:00:00.000Z", 1),
      ],
    } satisfies ThreadWorkspace),
  );
  const { stack, screen } = await mountApp([thread], 1280);
  await using _app = stack;
  await act(() =>
    useToolSidebarStore
      .getState()
      .dispatch({ type: "show", view: "links", section: "links:artifacts" }),
  );
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expect
    .element(panel.getByRole("tab", { name: /^Artifacts/ }))
    .toHaveAttribute("aria-selected", "true");
  const list = panel.getByRole("list", { name: "Thread artifacts" });
  const titles = () =>
    [...list.element().querySelectorAll("li > button > span:first-child")].map(
      (node) => node.textContent,
    );
  await vi.waitFor(() =>
    expect(titles()).toEqual(["Open questions", "API review", "Rollout plan"]),
  );
  await expect.element(panel.getByText("3 artifacts")).toBeVisible();

  // The magnifier opens the search field, or focuses it where the strip has room for it.
  await userEvent.click(panel.getByRole("button", { name: "Search artifacts" }));
  const search = panel.getByRole("searchbox", { name: "Search artifacts" });
  await userEvent.fill(search, "roll");
  await vi.waitFor(() => expect(titles()).toEqual(["Rollout plan"]));
  // The search reads each artifact's latest body too.
  await userEvent.fill(search, "review body");
  await vi.waitFor(() => expect(titles()).toEqual(["API review"]));
  await userEvent.fill(search, "nothing here");
  await expect.element(panel.getByText("No artifacts match “nothing here”.")).toBeVisible();
  await userEvent.click(panel.getByRole("button", { name: "Show all artifacts" }));
  await vi.waitFor(() => expect(titles()).toHaveLength(3));

  await userEvent.click(panel.getByRole("button", { name: "Artifact filters" }));
  await userEvent.click(page.getByRole("menuitemradio", { name: "By title" }));
  stack.defer(() => useSideToolPreferences.getState().setArtifactSort("attention"));
  await vi.waitFor(() =>
    expect(titles()).toEqual(["API review", "Open questions", "Rollout plan"]),
  );
  await userEvent.keyboard("{Escape}");
  await expect
    .element(page.getByRole("menuitemradio", { name: "By title" }))
    .not.toBeInTheDocument();
  await userEvent.click(list.getByText("API review", { exact: true }));
  const back = panel.getByRole("button", { name: "All artifacts" });
  await expect.element(back).toBeVisible();
  const picker = panel.getByRole("combobox", { name: "Artifact", exact: true });
  await expect.element(picker).toBeVisible();
  const documentArea = picker.element().closest("header")!.parentElement!;
  expect(documentArea.scrollHeight).toBeGreaterThan(documentArea.clientHeight);
  const top = picker.element().getBoundingClientRect().top;
  documentArea.scrollTop = documentArea.scrollHeight;
  expect(documentArea.scrollTop).toBeGreaterThan(0);
  expect(picker.element().getBoundingClientRect().top).toBeCloseTo(top, 0);
  await expect.element(back).toBeInViewport();
});

it.each(["panel", "rail", "shortcut"] as const)(
  "reveals Context's Usage tab from a legacy %s snapshot",
  async (source) => {
    const { stack, screen } = await mountApp(
      [threadWithHistory("legacy-inspect", 1)],
      390,
      undefined,
      async () => {
        await page.viewport(390, 450);
        localStorage.setItem(
          "weavewing_tool_sidebar",
          JSON.stringify({
            version: 0,
            state: {
              open: source === "panel",
              view: source === "panel" ? "inspect" : "details",
              width: 360,
              pinned: false,
              locked: null,
            },
          }),
        );
        await useToolSidebarStore.persist.rehydrate();
        if (source === "panel") return;
        localStorage.setItem(
          "weave:thread-context-sidebar",
          JSON.stringify({
            version: 2,
            state: { view: source === "rail" ? "inspect" : "threads", lastTool: "inspect" },
          }),
        );
        await useThreadContextSidebarStore.persist.rehydrate();
      },
    );
    await using _app = stack;
    if (source === "shortcut") await userEvent.keyboard(THREAD_VIEWS_SHORTCUT);
    const panel = screen.getByRole("complementary", { name: "Side panel" });
    await expect
      .element(panel.getByRole("tab", { name: "Usage" }))
      .toHaveAttribute("aria-selected", "true");
    await vi.waitFor(() => expect(useToolSidebarStore.getState().revealSection).toBeNull());
  },
);

it("lists bookmark to-dos in Marks All and leaves plain bookmarks out", async () => {
  const thread = threadWithHistory("checklist-bookmarks", 1);
  const bookmark = {
    threadId: thread.id,
    threadTitle: thread.title,
    role: "assistant" as const,
    flaggedAt: "2026-01-01T00:00:00.000Z",
    doneAt: null,
  };
  using _bookmarks = answerRpc(WS_METHODS.messageFollowUpsList, () =>
    Effect.succeed([
      { ...bookmark, messageId: MessageId.make("plain"), todo: false, excerpt: "Saved only" },
      { ...bookmark, messageId: MessageId.make("todo"), todo: true, excerpt: "Follow up" },
    ]),
  );
  const { stack, screen } = await mountApp([thread], 1280);
  await using _app = stack;
  await act(() => useThreadContextSidebarStore.getState().show("checklist"));
  const checklist = screen.getByRole("region", { name: "Marks", exact: true });
  const scope = checklist.getByRole("tablist", { name: "Marks scope" });
  await userEvent.click(scope.getByRole("tab", { name: "All", exact: true }));
  await expect
    .element(scope.getByRole("tab", { name: "All", exact: true }))
    .toHaveAttribute("aria-selected", "true");
  const filter = checklist.getByRole("tablist", { name: /Filter bookmark/ });
  await expect.element(filter).toBeVisible();
  // Both are as wide as their labels, not stretched across the view.
  const viewWidth = checklist.element().getBoundingClientRect().width;
  expect(scope.element().getBoundingClientRect().width).toBeLessThan(viewWidth / 2);
  const filterTabs = filter.getByRole("tab").elements();
  expect(
    filterTabs.at(-1)!.getBoundingClientRect().right - filterTabs[0]!.getBoundingClientRect().left,
  ).toBeLessThan(viewWidth / 2);
  await userEvent.click(filter.getByRole("tab", { name: "Done", exact: true }));
  await expect.element(checklist.getByText("No done bookmark to-dos.")).toBeVisible();
  await expect.element(filter.getByRole("tab", { name: "Done", exact: true })).toHaveFocus();
  await userEvent.keyboard("{ArrowRight}{Enter}");
  await expect.element(filter.getByRole("tab", { name: "All", exact: true })).toHaveFocus();
  await expect
    .element(checklist.getByRole("checkbox", { name: "Mark done: Follow up" }))
    .toBeVisible();
  expect(checklist.getByText("Saved only").query()).toBeNull();
  await expect
    .element(
      screen
        .getByRole("toolbar", { name: "Side panel views" })
        .getByRole("button", { name: "Marks", exact: true })
        .getByText("1"),
    )
    .toBeVisible();
});

const linkedChecklist = (
  thread: { readonly id: ThreadId; readonly title: string },
  linkStates?: ThreadWorkspace["items"][number]["linkStates"],
) => ({
  threadId: thread.id,
  threadTitle: thread.title,
  revision: 2,
  summaryNotes: "",
  childPreamble: "",
  items: [
    {
      id: "ticket",
      text: "Implement sample",
      state: "open" as const,
      owner: "you" as const,
      createdAt: "2026-01-01T00:00:00.000Z",
      doneAt: null,
      details: "",
      parentId: null,
      links: [{ type: "ticket" as const, target: "BW-1" }],
      ...(linkStates ? { linkStates } : {}),
    },
  ],
});

it("shows saved todos and personal marks while linked tickets are still being checked", async () => {
  const thread = threadWithHistory("checklist-links-pending", 1);
  const release = Deferred.makeUnsafe<void>();
  using _bookmarks = answerRpc(WS_METHODS.messageFollowUpsList, () =>
    Effect.succeed([
      {
        threadId: thread.id,
        threadTitle: thread.title,
        messageId: MessageId.make("todo"),
        role: "assistant" as const,
        flaggedAt: "2026-01-01T00:00:00.000Z",
        doneAt: null,
        todo: true,
        excerpt: "Follow up",
      },
    ]),
  );
  using _list = answerRpc(WS_METHODS.threadListRead, (input: { readonly savedOnly?: boolean }) =>
    input.savedOnly
      ? Effect.succeed([linkedChecklist(thread)])
      : Deferred.await(release).pipe(
          Effect.as([
            linkedChecklist(thread, [
              { type: "ticket", target: "BW-1", state: "closed", label: "Done" },
            ]),
          ]),
        ),
  );
  const { stack, screen } = await mountApp([thread], 1280);
  await using _app = stack;
  await act(() => useThreadContextSidebarStore.getState().show("checklist"));
  const checklist = screen.getByRole("region", { name: "Marks", exact: true });
  await expect.element(checklist.getByText("Follow up")).toBeVisible();
  const complete = checklist.getByRole("checkbox", { name: "Complete Implement sample" });
  await expect.element(complete).toBeDisabled();
  await expect.element(checklist.getByText("BW-1 · Checking…")).toBeVisible();
  Deferred.doneUnsafe(release, Effect.void);
  await expect.element(checklist.getByText("BW-1 · Done")).toBeVisible();
  await expect.element(complete).toBeEnabled();
  expect(checklist.getByText("BW-1 · Checking…").query()).toBeNull();
});

it("says linked tickets could not be checked when only the saved todos load", async () => {
  const thread = threadWithHistory("checklist-links-failed", 1);
  using _list = answerRpc(WS_METHODS.threadListRead, (input: { readonly savedOnly?: boolean }) =>
    input.savedOnly
      ? Effect.succeed([linkedChecklist(thread)])
      : Effect.fail(new ThreadWorkspaceError({ code: "storage", message: "Tracker offline." })),
  );
  const { stack, screen } = await mountApp([thread], 1280);
  await using _app = stack;
  await act(() => useThreadContextSidebarStore.getState().show("checklist"));
  const checklist = screen.getByRole("region", { name: "Marks", exact: true });
  await expect
    .element(checklist.getByText("Could not check linked work: Tracker offline."))
    .toBeVisible();
  await expect.element(checklist.getByText("BW-1 · Checking…")).toBeVisible();
  await expect
    .element(checklist.getByRole("checkbox", { name: "Complete Implement sample" }))
    .toBeDisabled();
});

const plainChecklist = (
  thread: { readonly id: ThreadId; readonly title: string },
  revision: number,
  text: string,
  state: "open" | "done" = "open",
) => ({
  ...linkedChecklist(thread),
  revision,
  items: [{ ...linkedChecklist(thread).items[0]!, id: text, text, state, links: [] }],
});

it("shows no saved todos once the live read finds no thread", async () => {
  const thread = threadWithHistory("checklist-live-missing", 1);
  using _list = answerRpc(WS_METHODS.threadListRead, (input: { readonly savedOnly?: boolean }) =>
    Effect.succeed(input.savedOnly ? [plainChecklist(thread, 2, "Stale task")] : []),
  );
  const { stack, screen } = await mountApp([thread], 1280);
  await using _app = stack;
  await act(() => useThreadContextSidebarStore.getState().show("checklist"));
  const checklist = screen.getByRole("region", { name: "Marks", exact: true });
  await expect
    .element(checklist.getByText("This thread is no longer on its server."))
    .toBeVisible();
  expect(checklist.getByText("Stale task").query()).toBeNull();
});

it("keeps loading when the saved read fails while the live read is pending", async () => {
  const thread = threadWithHistory("checklist-saved-failed", 1);
  const release = Deferred.makeUnsafe<void>();
  using _list = answerRpc(WS_METHODS.threadListRead, (input: { readonly savedOnly?: boolean }) =>
    input.savedOnly
      ? Effect.fail(new ThreadWorkspaceError({ code: "storage", message: "Disk busy." }))
      : Deferred.await(release).pipe(Effect.as([plainChecklist(thread, 2, "Live task")])),
  );
  const { stack, screen } = await mountApp([thread], 1280);
  await using _app = stack;
  await act(() => useThreadContextSidebarStore.getState().show("checklist"));
  const checklist = screen.getByRole("region", { name: "Marks", exact: true });
  await expect.element(checklist.getByText("Loading todos…")).toBeVisible();
  expect(checklist.getByText("Disk busy.", { exact: false }).query()).toBeNull();
  Deferred.doneUnsafe(release, Effect.void);
  await expect.element(checklist.getByText("Live task")).toBeVisible();
});

it("says the todos could not be refreshed when only saved todos without links load", async () => {
  const thread = threadWithHistory("checklist-live-failed-plain", 1);
  using _list = answerRpc(WS_METHODS.threadListRead, (input: { readonly savedOnly?: boolean }) =>
    input.savedOnly
      ? Effect.succeed([plainChecklist(thread, 2, "Saved task")])
      : Effect.fail(new ThreadWorkspaceError({ code: "storage", message: "Tracker offline." })),
  );
  const { stack, screen } = await mountApp([thread], 1280);
  await using _app = stack;
  await act(() => useThreadContextSidebarStore.getState().show("checklist"));
  const checklist = screen.getByRole("region", { name: "Marks", exact: true });
  await expect.element(checklist.getByText("Saved task")).toBeVisible();
  await expect
    .element(checklist.getByText("Could not refresh todos: Tracker offline."))
    .toBeVisible();
});

it("rereads the saved todos after a refused write while the live read is pending", async () => {
  const thread = threadWithHistory("checklist-conflict", 1);
  let savedRevision = 2;
  using _list = answerRpc(WS_METHODS.threadListRead, (input: { readonly savedOnly?: boolean }) =>
    input.savedOnly
      ? Effect.succeed([
          savedRevision === 2
            ? plainChecklist(thread, 2, "Old task")
            : plainChecklist(thread, 3, "New task"),
        ])
      : Effect.never,
  );
  using _update = answerRpc(WS_METHODS.threadListUpdate, () => {
    savedRevision = 3;
    return Effect.fail(
      new ThreadWorkspaceError({ code: "conflict", message: "The list changed." }),
    );
  });
  const { stack, screen } = await mountApp([thread], 1280);
  await using _app = stack;
  await act(() => useThreadContextSidebarStore.getState().show("checklist"));
  const checklist = screen.getByRole("region", { name: "Marks", exact: true });
  await userEvent.click(checklist.getByRole("checkbox", { name: "Complete Old task" }));
  await expect.element(checklist.getByText("New task")).toBeVisible();
});

it("keeps one thread's written todos out of the next thread in a pinned Marks panel", async () => {
  const alpha = threadWithHistory("checklist-alpha", 1);
  const beta = threadWithHistory("checklist-beta", 1);
  using _list = answerRpc(WS_METHODS.threadListRead, (input: { readonly threadId: ThreadId }) =>
    Effect.succeed([
      input.threadId === alpha.id
        ? plainChecklist(alpha, 5, "Alpha task")
        : plainChecklist(beta, 1, "Beta task"),
    ]),
  );
  using _update = answerRpc(WS_METHODS.threadListUpdate, () =>
    Effect.succeed({
      ...plainChecklist(alpha, 6, "Alpha task", "done"),
      artifacts: [],
      questions: [],
      updatedAt: null,
    }),
  );
  const { stack, screen, router } = await mountApp([alpha, beta], 1280);
  await using _app = stack;
  await act(() => {
    useToolSidebarStore.getState().dispatch({ type: "show", view: "checklist" });
    useToolSidebarStore.getState().dispatch({ type: "pin" });
  });
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await userEvent.click(panel.getByRole("checkbox", { name: "Complete Alpha task" }));
  await expect
    .element(panel.getByRole("checkbox", { name: "Complete Alpha task" }))
    .not.toBeInTheDocument();
  await act(() => router.navigate({ to: `/${ENVIRONMENT_ID}/${beta.id}` }));
  await expect.element(panel.getByText("Beta task")).toBeVisible();
  expect(panel.getByText("Alpha task").query()).toBeNull();
});

it("files Collaboration under Everywhere in the view picker, not This thread", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("picker-groups", 1)], 390);
  await using _app = stack;
  await act(() => useToolSidebarStore.getState().dispatch({ type: "show", view: "questions" }));
  await userEvent.click(screen.getByRole("button", { name: /^View: Collaboration/ }));
  const thread = page.getByRole("group", { name: "This thread" });
  await expect.element(thread.getByRole("menuitemradio", { name: /^Marks/ })).toBeVisible();
  expect(thread.getByRole("menuitemradio", { name: /^Collaboration/ }).query()).toBeNull();
  await expect
    .element(
      page
        .getByRole("group", { name: "Everywhere" })
        .getByRole("menuitemradio", { name: /^Collaboration/ }),
    )
    .toBeVisible();
});

it("counts thread views in the narrow picker for the locked thread under Collaboration", async () => {
  const [here, locked] = [
    threadWithHistory("picker-count-here", 1),
    threadWithHistory("picker-count-locked", 1),
  ];
  using _workspace = answerRpc(WS_METHODS.threadWorkspaceGet, (input: { threadId: ThreadId }) =>
    Effect.succeed({
      ...emptyWorkspace,
      threadId: input.threadId,
      items:
        input.threadId === here.id
          ? ["first", "second"].map((id) => ({
              id,
              text: id,
              state: "open" as const,
              owner: "you" as const,
              createdAt: "2026-11-13T00:00:00.000Z",
              doneAt: null,
              details: "",
              parentId: null,
              links: [],
            }))
          : [],
    } satisfies ThreadWorkspace),
  );
  const { stack, screen } = await mountApp([here, locked], 390);
  await using _app = stack;
  const panel = useToolSidebarStore.getState();
  await act(() => panel.dispatch({ type: "show", view: "checklist" }));
  await act(() => panel.dispatch({ type: "show", view: "questions" }));
  const checklist = page.getByRole("menuitemradio", { name: /^Marks/ });
  await userEvent.click(screen.getByRole("button", { name: /^View: Collaboration/ }));
  await expect.element(checklist.getByText("2")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await act(() =>
    panel.dispatch({ type: "lock", thread: scopeThreadRef(ENVIRONMENT_ID, locked.id) }),
  );
  await userEvent.click(screen.getByRole("button", { name: /^View: Collaboration/ }));
  await expect.element(checklist).toBeVisible();
  await expect.element(checklist.getByText("2")).not.toBeInTheDocument();
});

it("aims Collaboration at the thread on screen, with no lock control, under a lock", async () => {
  const here = threadWithHistory("waiting-here", 1);
  const other = threadWithHistory("waiting-locked", 1);
  const { stack, screen } = await mountApp([here, other], 1280);
  await using _app = stack;
  await act(() => {
    // Wide enough that Waiting shows Refresh questions in its header, not under More.
    useToolSidebarStore.setState({ width: 640 });
    const panel = useToolSidebarStore.getState();
    panel.dispatch({ type: "lock", thread: scopeThreadRef(ENVIRONMENT_ID, other.id) });
    panel.dispatch({ type: "show", view: "questions" });
  });
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expect
    .element(panel.getByRole("heading", { name: "Collaboration", exact: true }))
    .toBeVisible();
  expect(panel.getByRole("button", { name: /^(Lock to|Unlock from) thread/ }).query()).toBeNull();
  await panel.getByRole("button", { name: "Refresh questions" }).click();
  const drafts = useComposerDraftStore.getState();
  expect(drafts.getComposerDraft(scopeThreadRef(ENVIRONMENT_ID, here.id))?.prompt).toBeTruthy();
  expect(drafts.getComposerDraft(scopeThreadRef(ENVIRONMENT_ID, other.id))?.prompt).toBeFalsy();
});

it("hides any view, opens a hidden view explicitly, and restores it by keyboard", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("picker-visibility", 1)], 390);
  await using _app = stack;
  await act(() => openInbox());
  const picker = screen.getByRole("button", { name: /^View: / });
  await expect.element(picker).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  const hideMenu = page.getByRole("menuitem", { name: "Hide a view" });
  await expect.element(hideMenu).toBeVisible();
  hideMenu.element().focus();
  await userEvent.keyboard("{ArrowRight}");
  const hideLinks = page.getByRole("menuitem", { name: "Hide Library" });
  await expect.element(hideLinks).toBeVisible();
  hideLinks.element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByRole("button", { name: /^View: Feed/ })).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  expect(page.getByRole("menuitemradio", { name: /^Library/ }).query()).toBeNull();
  hideMenu.element().focus();
  await userEvent.keyboard("{ArrowRight}");
  const hide = page.getByRole("menuitem", { name: "Hide Feed" });
  await expect.element(hide).toBeVisible();
  hide.element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByRole("button", { name: /^View: Marks/ })).toHaveFocus();
  await act(() => openInbox());
  await expect.element(screen.getByRole("button", { name: /^View: Feed/ })).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  expect(page.getByRole("menuitemradio", { name: /^Feed/ }).query()).toBeNull();
  const show = page.getByRole("menuitem", { name: "Show Feed" });
  await expect.element(show).toBeVisible();
  show.element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(picker).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("menuitemradio", { name: /^Feed/ })).toBeVisible();
});

it("opens Settings from Threads and moves it to a workspace tile", async () => {
  const { stack, screen, router } = await mountApp([threadWithHistory("settings-tile", 1)], 1280);
  await using _app = stack;
  stack.defer(startMainAppLocationTracking(router));
  const settings = screen.getByRole("button", { name: "Settings", exact: true });
  await settings.click();
  const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
  await expect.element(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await settings.click();

  await dialog.getByRole("button", { name: "Open Settings as a tile" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(screen.getByRole("tab", { name: "Settings", exact: true })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Appearance", exact: true })).toBeVisible();
});

it("opens a tool from overflow and brings its button back when the window grows", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("tool-overflow", 1)], 1280);
  await using _app = stack;
  const toolbar = screen.getByRole("toolbar", { name: "Side panel views" });
  const usage = toolbar.getByRole("button", { name: "Usage", exact: true });
  await expect.element(toolbar.getByRole("button", { name: "Quick help" })).not.toBeInTheDocument();
  await expect.element(usage).toBeVisible();

  await page.viewport(1280, 350);
  await expect.element(usage).not.toBeInTheDocument();
  await expect.element(toolbar.getByRole("button", { name: "Side panel settings" })).toBeVisible();
  await toolbar.getByRole("button", { name: "More tools" }).click();
  const overflowUsage = page.getByRole("menuitem", { name: "Usage", exact: true });
  await expect.element(overflowUsage).toHaveAttribute("draggable", "true");
  await overflowUsage.click();
  await expect.element(screen.getByRole("complementary", { name: "Side panel" })).toBeVisible();
  await expect
    .element(toolbar.getByRole("button", { name: "More tools" }))
    .toHaveAttribute("aria-pressed", "true");

  await page.viewport(1280, 800);
  await expect.element(usage).toHaveAttribute("aria-pressed", "true");
  await expect.element(toolbar.getByRole("button", { name: "More tools" })).not.toBeInTheDocument();
});

it("toggles tools and reorders them from the tool settings panel", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("tool-settings", 1)], 1280);
  await using _app = stack;
  const toolbar = screen.getByRole("toolbar", { name: "Side panel views" });
  await toolbar.getByRole("button", { name: "Side panel settings" }).click();
  const tools = screen.getByRole("complementary", { name: "Side panel" });
  await expect.element(tools.getByRole("heading", { name: "Tool settings" })).toBeVisible();
  await expect
    .element(toolbar.getByRole("button", { name: "Side panel settings" }))
    .toHaveAttribute("aria-pressed", "true");
  const work = tools.getByRole("switch", { name: "Work", exact: true });
  await work.click();
  await expect.element(work).not.toBeChecked();
  await expect
    .element(toolbar.getByRole("button", { name: "Work", exact: true }))
    .not.toBeInTheDocument();
  await work.click();
  await expect.element(work).toBeChecked();

  const handle = tools.getByRole("button", { name: "Reorder Library" });
  handle.element().focus();
  await userEvent.keyboard("{Space}");
  await expect.element(handle).toHaveAttribute("aria-pressed", "true");
  await userEvent.keyboard("{ArrowDown}");
  await userEvent.keyboard("{Space}");
  await vi.waitFor(() => {
    const order = toolOrderOf(useToolSidebarStore.getState().toolGroups);
    expect(order.indexOf("links")).toBe(order.indexOf("details") + 1);
  });
});

const railGroups = (): ReadonlyArray<ToolGroup> => {
  const order = toolOrderOf(defaultToolGroups());
  const work = ["calendar", "work-map"] as const;
  return [
    { id: "g1", label: "", mark: "", tools: ["inbox"] },
    { id: "g2", label: "This thread", mark: "THR", tools: ["checklist", "details"] },
    { id: "g3", label: "Hidden", mark: "", tools: ["usage"] },
    { id: "g4", label: "Plans", mark: "", tools: [...work] },
    {
      id: "g5",
      label: "",
      mark: "",
      tools: [
        "links",
        ...order.filter(
          (id) => !["inbox", "checklist", "details", "usage", "links", ...work].includes(id),
        ),
      ],
    },
  ];
};

it("draws group breaks in the rail: marks on the line, labels as headings with names", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("rail-groups", 1)], 1280);
  await using _app = stack;
  await act(() => {
    useToolSidebarStore.setState({ toolGroups: railGroups(), hidden: ["usage"] });
  });
  const rail = screen.getByRole("toolbar", { name: "Side panel views" });
  const breaks = () =>
    [...rail.element().querySelectorAll('[role="separator"]')].map((element) => ({
      label: element.getAttribute("aria-label"),
      text: element.textContent,
      kind: element.getAttribute("data-rail-break"),
    }));
  await expect.element(rail.getByRole("separator", { name: "This thread" })).toBeVisible();
  // Every tool in Hidden is hidden, so that group draws nothing.
  expect(breaks()).toEqual([
    { label: "This thread", text: "THR", kind: "mark" },
    { label: "Plans", text: "", kind: "line" },
    { label: null, text: "", kind: "line" },
  ]);
  const mark = rail.element().querySelector('[data-rail-break="mark"]')!;
  const line = mark.querySelector("span")!.getBoundingClientRect();
  const initials = mark.querySelector("span:last-child")!.getBoundingClientRect();
  // The line runs under the initials, which cover it on the rail's background.
  expect(line.left).toBeLessThan(initials.left);
  expect(line.right).toBeGreaterThan(initials.right);
  expect(getComputedStyle(mark.querySelector("span:last-child")!).backgroundColor).toBe(
    getComputedStyle(rail.element()).backgroundColor,
  );

  await rail.getByRole("button", { name: "Show view names" }).click();
  await expect
    .element(rail.getByRole("separator", { name: "This thread" }))
    .toHaveTextContent("This thread");
  expect(breaks().map((entry) => [entry.text, entry.kind])).toEqual([
    ["This thread", null],
    ["Plans", null],
    ["", "line"],
  ]);
});

it("keeps groups in order in the More menu, with each label and break", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("rail-group-overflow", 1)], 1280);
  await using _app = stack;
  await act(() => {
    useToolSidebarStore.setState({ toolGroups: railGroups(), hidden: [] });
  });
  const rail = screen.getByRole("toolbar", { name: "Side panel views" });
  const available = rail.element().firstElementChild as HTMLElement;
  // Room for Feed, This thread, Usage and Calendar with their breaks, and the More button.
  await act(() => {
    available.style.flex = "none";
    available.style.height = "240px";
  });
  await expect.element(rail.getByRole("button", { name: "Calendar", exact: true })).toBeVisible();
  await expect
    .element(rail.getByRole("button", { name: "Work", exact: true }))
    .not.toBeInTheDocument();
  await rail.getByRole("button", { name: "More tools" }).click();
  const menu = page.getByRole("menu");
  await expect.element(menu).toBeVisible();
  const rows = [
    ...menu.element().querySelectorAll('[role="menuitem"], [role="separator"], [role="group"]'),
  ].flatMap((element) => {
    const role = element.getAttribute("role");
    if (role === "separator") return ["|"];
    if (role === "menuitem") return [element.textContent];
    const label = document.getElementById(element.getAttribute("aria-labelledby") ?? "");
    return label ? [`# ${label.textContent}`] : [];
  });
  // The cut falls inside Plans, so the menu repeats its label over Work.
  expect(rows.slice(0, 4)).toEqual(["# Plans", "Work", "|", "Library"]);
  expect(rows.filter((row) => row === "|")).toHaveLength(1);
});

it("arranges groups in Tool settings by keyboard and menus, with Undo for a delete", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("tool-groups", 1)], 1280);
  await using _app = stack;
  // The narrowest side panel.
  await act(() => useToolSidebarStore.setState({ width: 280 }));
  const rail = screen.getByRole("toolbar", { name: "Side panel views" });
  await rail.getByRole("button", { name: "Side panel settings" }).click();
  const panel = screen.getByRole("complementary", { name: "Side panel" });

  await panel.getByRole("button", { name: "Add group" }).click();
  const label = panel.getByRole("textbox", { name: "Label for Divider after Usage" });
  await expect.element(label).toHaveFocus();
  await userEvent.keyboard("Review{Enter}");
  await expect.element(panel.getByRole("button", { name: "Rename Review" })).toBeVisible();
  await panel.getByRole("button", { name: "Add a mark for Review" }).click();
  await userEvent.keyboard("rev x{Enter}");
  await expect.element(panel.getByRole("button", { name: "Mark REV, edit" })).toBeVisible();
  expect(useToolSidebarStore.getState().toolGroups.at(-1)).toMatchObject({
    label: "Review",
    mark: "REV",
    tools: [],
  });
  await expect.element(panel.getByText("Drag tools here")).toBeVisible();
  const row = panel.getByRole("button", { name: "Actions for Review" }).element();
  expect(row.getBoundingClientRect().right).toBeLessThanOrEqual(
    panel.element().getBoundingClientRect().right,
  );

  // A tool's menu moves it into the new group without dragging.
  await panel.getByRole("button", { name: "More for Calendar" }).click();
  await page.getByRole("menuitem", { name: "Review" }).click();
  await expect.element(rail.getByRole("separator", { name: "Review" })).toHaveTextContent("REV");
  expect(useToolSidebarStore.getState().toolGroups.at(-1)!.tools).toEqual(["calendar"]);

  // The group menu moves the whole group up, from the keyboard.
  const actions = panel.getByRole("button", { name: "Actions for Review" });
  actions.element().focus();
  await userEvent.keyboard("{Enter}");
  const moveUp = page.getByRole("menuitem", { name: "Move group up" });
  await expect.element(moveUp).toBeVisible();
  moveUp.element().focus();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => {
    const groups = useToolSidebarStore.getState().toolGroups;
    expect(groups.map((group) => group.label)).toEqual([
      "Attention",
      "Workspace",
      "Review",
      "Utilities",
    ]);
  });

  // Deleting hands the tools to the group above, and Undo brings the group back.
  await panel.getByRole("button", { name: "Actions for Review" }).click();
  await page.getByRole("menuitem", { name: "Delete group" }).click();
  await expect.element(rail.getByRole("separator", { name: "Review" })).not.toBeInTheDocument();
  expect(useToolSidebarStore.getState().toolGroups[1]!.tools.at(-1)).toBe("calendar");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.element(rail.getByRole("separator", { name: "Review" })).toBeVisible();
  expect(useToolSidebarStore.getState().toolGroups[2]).toMatchObject({
    label: "Review",
    tools: ["calendar"],
  });
});

it("applies a tools theme independently of the workspace", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("tool-theme", 1)], 1280);
  await using _app = stack;
  const saved = localStorage.getItem("weave:tools-theme");
  stack.defer(() => {
    if (saved === null) localStorage.removeItem("weave:tools-theme");
    else localStorage.setItem("weave:tools-theme", saved);
  });
  const appTheme = document.documentElement.dataset.themeId;
  const toolbar = screen.getByRole("toolbar", { name: "Side panel views" });
  await toolbar.getByRole("button", { name: "Side panel settings" }).click();
  const themePicker = page.getByRole("combobox", { name: "Tools theme" });
  await themePicker.click();
  await page.getByRole("option", { name: "Dracula", exact: true }).click();
  await expect.element(toolbar).toHaveAttribute("data-tools-theme", "dracula");
  await page.getByLabelText("Tools accent").fill("#ff8800");
  await expect.element(page.getByLabelText("Tools accent")).toHaveValue("#ff8800");
  await page.getByRole("button", { name: "Reset accent", exact: true }).click();
  await expect.element(page.getByLabelText("Tools accent")).toHaveValue("#bd93f9");
  await userEvent.keyboard("{Escape}");
  await expect.element(toolbar).not.toHaveAttribute("data-tools-theme");
  await toolbar.getByRole("button", { name: "Usage", exact: true }).click();
  await expect.element(toolbar).toHaveAttribute("data-tools-theme", "dracula");
  await expect
    .element(screen.getByRole("complementary", { name: "Side panel" }))
    .toHaveAttribute("data-tools-theme", "dracula");
  await screen.getByRole("button", { name: "Float tool", exact: true }).click();
  await expect.element(toolbar).not.toHaveAttribute("data-tools-theme");
  await expect
    .element(screen.getByRole("complementary", { name: "Side panel" }))
    .toHaveAttribute("data-tools-theme", "dracula");
  await screen.getByRole("button", { name: "Return tool to side panel", exact: true }).click();
  await expect.element(toolbar).toHaveAttribute("data-tools-theme", "dracula");
  expect(document.documentElement.dataset.themeId).toBe(appTheme);
});

it("drags Usage from the tool rail into a tile", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("usage-tile", 1)], 1280);
  await using _app = stack;
  const toolbar = screen.getByRole("toolbar", { name: "Side panel views" });
  const usage = toolbar.getByRole("button", { name: "Usage", exact: true });
  await expect.element(usage).toHaveAttribute("draggable", "true");
  const canvas = screen.container.querySelector(".workspace-tile-canvas")!;
  const bounds = canvas.getBoundingClientRect();
  const dataTransfer = new DataTransfer();
  await act(() =>
    usage.element().dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer })),
  );
  await act(() =>
    canvas.dispatchEvent(
      new DragEvent("drop", {
        bubbles: true,
        cancelable: true,
        dataTransfer,
        clientX: bounds.left + bounds.width * 0.5,
        clientY: bounds.top + bounds.height * 0.5,
      }),
    ),
  );
  await expect.element(screen.getByRole("tab", { name: "Usage", exact: true })).toBeVisible();
});

it("explains why the last visible thread view cannot be hidden", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("last-view", 1)], 1280);
  await using _app = stack;
  await act(() => {
    const panel = useToolSidebarStore.getState();
    for (const view of ["checklist", "questions", "links"] as const) {
      panel.dispatch({ type: "setHidden", view, hidden: true });
    }
    openInbox();
  });
  screen.getByRole("button", { name: "Side panel settings" }).element().focus();
  await userEvent.keyboard("{Enter}");
  const last = page.getByRole("switch", { name: "Context", exact: true });
  await expect.element(last).toBeDisabled();
  await expect
    .element(last)
    .toHaveAccessibleDescription("Keep at least one thread view in the strip.");
});

it("reopens Context on the tab picked after a reveal with the thread views shortcut", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("context-tab-restore", 1)], 1280);
  await using _app = stack;
  await act(() =>
    useThreadContextSidebarStore.getState().show("details", { section: "details:brief" }),
  );
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expect
    .element(panel.getByRole("tab", { name: "Brief" }))
    .toHaveAttribute("aria-selected", "true");
  await userEvent.click(panel.getByRole("tab", { name: "Usage" }));
  await userEvent.keyboard(THREAD_VIEWS_SHORTCUT);
  await expect.element(panel).not.toBeInTheDocument();
  await userEvent.keyboard(THREAD_VIEWS_SHORTCUT);
  await expect
    .element(panel.getByRole("tab", { name: "Usage" }))
    .toHaveAttribute("aria-selected", "true");
});

it.each([
  [390, false],
  [1280, false],
  [390, true],
] as const)(
  "keeps restored Related filtered to threads through late links at %i with user scroll: %s",
  async (width, userScroll) => {
    const marks = Array.from({ length: 30 }, (_, i) => ({
      url: `https://example.com/page-${i}`,
      service: "web",
      timestamp: "2026-01-01T00:00:00.000Z",
      description: `Synthetic link ${i}`,
    }));
    let releaseMarks!: (next: typeof marks) => void;
    const delayedMarks = new Promise<typeof marks>((resolve) => {
      releaseMarks = resolve;
    });
    using _marks = answerRpc(WS_METHODS.threadMarksGet, () => Effect.promise(() => delayedMarks));
    const { stack, screen } = await mountApp(
      [threadWithHistory("late-links", 1)],
      width,
      undefined,
      async () => {
        localStorage.setItem(
          "weavewing_tool_sidebar",
          JSON.stringify({
            version: 0,
            state: { open: true, view: "related", width: 360, pinned: false, locked: null },
          }),
        );
        await useToolSidebarStore.persist.rehydrate();
      },
    );
    await using _app = stack;
    const panel = screen.getByRole("complementary", { name: "Side panel" });
    const related = panel.getByText(
      "Threads this one delegates to, forks or messages appear here.",
    );
    const filter = panel.getByRole("button", { name: "Link filters" });
    await expect.element(related).toBeInViewport({ ratio: 1 });
    await filter.click();
    await expect
      .element(page.getByRole("menuitemradio", { name: "Thread", exact: true }))
      .toHaveAttribute("aria-checked", "true");
    await userEvent.keyboard("{Escape}");

    const scroller = panel.getByRole("region", { name: "Library", exact: true }).element();
    if (userScroll) {
      await act(() => {
        scroller.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -100 }));
        scroller.scrollTop = 0;
      });
    }
    await act(() => releaseMarks(marks));
    filter.element().focus();
    await userEvent.keyboard("{Enter}");
    await expect
      .element(page.getByRole("menuitemradio", { name: "web", exact: true }))
      .toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(panel.getByRole("button", { name: "Link types: All 0" })).toBeVisible();
    await expect.element(related).toBeInViewport({ ratio: 1 });
    await expect.element(panel.getByText("Synthetic link 29")).not.toBeInTheDocument();
  },
);

it("toggles the strip separately from the floating panel", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("strip", 1)], 1280);
  await using _app = stack;
  const toolbar = screen.getByRole("toolbar", { name: "Side panel views" });
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  const toggle = screen.getByRole("button", { name: "Toggle side panel", exact: true });
  const links = toolbar.getByRole("button", { name: "Library", exact: true });
  await expect.element(toolbar).toBeVisible();
  await expect.element(panel).not.toBeInTheDocument();
  const narrowWidth = widthOf("[data-thread-tiling]");
  await userEvent.click(links);
  await expect.element(panel.getByRole("heading", { name: "Library", level: 2 })).toBeVisible();
  await userEvent.click(links);
  await expect.element(panel).not.toBeInTheDocument();
  await userEvent.click(links);
  await userEvent.click(toggle);
  await expect.element(toolbar).not.toBeInTheDocument();
  await expect.element(panel).not.toBeInTheDocument();
  expect(widthOf("[data-thread-tiling]")).toBe(narrowWidth + 34);
  await userEvent.click(toggle);
  await expect.element(toolbar).toBeVisible();
  await expect.element(panel).not.toBeInTheDocument();
});

it("resizes a floating tool panel from its edges and corners", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("float-resize", 1)], 1280);
  await using _app = stack;
  const toolbar = screen.getByRole("toolbar", { name: "Side panel views" });
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await userEvent.click(toolbar.getByRole("button", { name: "Feed", exact: true }));
  await expect.element(panel.getByRole("heading", { name: "Feed", level: 2 })).toBeVisible();
  await userEvent.click(panel.getByRole("button", { name: "Float tool", exact: true }));
  await expect.element(panel).toHaveAttribute("data-side-area-floating", "true");

  const handles = panel.element().querySelectorAll<HTMLButtonElement>("[data-floating-resize]");
  expect(handles.length).toBe(8);

  const before = panel.element().getBoundingClientRect();
  const leftHandle = panel.getByRole("button", { name: "Resize left edge of Feed" }).element();
  leftHandle.dispatchEvent(
    new PointerEvent("pointerdown", {
      bubbles: true,
      button: 0,
      pointerId: 1,
      clientX: before.left,
      clientY: before.top + 80,
    }),
  );
  leftHandle.dispatchEvent(
    new PointerEvent("pointermove", {
      bubbles: true,
      pointerId: 1,
      clientX: before.left - 120,
      clientY: before.top + 80,
    }),
  );
  leftHandle.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1 }));

  await vi.waitFor(() =>
    expect(Math.round(panel.element().getBoundingClientRect().width)).toBe(
      Math.round(before.width + 120),
    ),
  );

  const afterLeft = panel.element().getBoundingClientRect();
  const cornerHandle = panel
    .getByRole("button", { name: "Resize bottom-right corner of Feed" })
    .element();
  cornerHandle.dispatchEvent(
    new PointerEvent("pointerdown", {
      bubbles: true,
      button: 0,
      pointerId: 2,
      clientX: afterLeft.right,
      clientY: afterLeft.bottom,
    }),
  );
  cornerHandle.dispatchEvent(
    new PointerEvent("pointermove", {
      bubbles: true,
      pointerId: 2,
      clientX: afterLeft.right + 20,
      clientY: afterLeft.bottom - 80,
    }),
  );
  cornerHandle.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 2 }));

  await vi.waitFor(() =>
    expect(Math.round(panel.element().getBoundingClientRect().height)).toBe(
      Math.round(afterLeft.height - 80),
    ),
  );

  // Double-clicking a resize handle restores the default floating dimensions.
  await userEvent.dblClick(panel.getByRole("button", { name: "Resize left edge of Feed" }));
  await vi.waitFor(() =>
    expect(Math.round(panel.element().getBoundingClientRect().width)).toBe(
      Math.round(before.width),
    ),
  );
});

it("puts Feed first and opens it at full width and as a tile", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("waiting", 1)], 1280);
  await using _app = stack;
  const toolbar = screen.getByRole("toolbar", { name: "Side panel views" });
  const inbox = toolbar.getByRole("button", { name: "Feed", exact: true });
  expect(toolbar.getByRole("button").elements()[0]).toBe(inbox.element());
  expect(toolbar.getByRole("button", { name: "Alerts", exact: true }).query()).toBeNull();
  expect(document.querySelector("[data-waiting-on-you-row]")).toBeNull();
  await userEvent.click(inbox);
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expect.element(panel.getByRole("heading", { name: "Feed", level: 2 })).toBeVisible();
  await vi.waitFor(() => expect(panel.element().getBoundingClientRect().top).toBe(0));
  await userEvent.click(panel.getByRole("button", { name: "Maximize side panel" }));
  await vi.waitFor(() => {
    const expanded = panel.element().getBoundingClientRect();
    expect(expanded.left).toBe(0);
    expect(expanded.top).toBe(0);
  });
  await userEvent.click(panel.getByRole("button", { name: "Open as tile" }));
  await expect.element(screen.getByRole("tab", { name: "Feed", exact: true })).toBeVisible();
  await expect.element(panel).not.toBeInTheDocument();
});

it("names the strip's views beside their icons and keeps the open panel beside the strip", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("named-strip", 1)], 1280);
  await using _app = stack;
  const toolbar = screen.getByRole("toolbar", { name: "Side panel views" });
  const show = toolbar.getByRole("button", { name: "Show view names" });
  const hide = toolbar.getByRole("button", { name: "Hide view names" });
  const settings = toolbar.getByRole("button", { name: "Side panel settings" });
  const toggleBounds = show.element().getBoundingClientRect();
  const settingsBounds = settings.element().getBoundingClientRect();
  const narrow = toolbar.element().getBoundingClientRect().width;
  await expect.element(toolbar.getByText("Calendar", { exact: true })).not.toBeInTheDocument();
  await userEvent.click(show);
  await expect.element(toolbar.getByText("Calendar", { exact: true })).toBeVisible();
  expect(hide.element().getBoundingClientRect().toJSON()).toEqual(toggleBounds.toJSON());
  expect(settings.element().getBoundingClientRect().toJSON()).toEqual(settingsBounds.toJSON());
  const strip = toolbar.element().getBoundingClientRect();
  expect(strip.width).toBeGreaterThan(narrow * 3);
  await userEvent.click(toolbar.getByRole("button", { name: "Calendar", exact: true }));
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await vi.waitFor(() =>
    expect(panel.element().getBoundingClientRect().right).toBeCloseTo(strip.left),
  );
  // A chat overlay layered high, as the minimap and tile overlays are, stays under the panel.
  const overlay = document.createElement("div");
  overlay.style.cssText = "position: fixed; inset: 0; z-index: 60;";
  document.querySelector("[data-workspace-content]")!.append(overlay);
  const bounds = panel.element().getBoundingClientRect();
  const hit = document.elementFromPoint(
    bounds.left + bounds.width / 2,
    bounds.top + bounds.height / 2,
  );
  expect(panel.element().contains(hit)).toBe(true);
  overlay.remove();
  // A tile's browser page mounts after the app at its own layer; the panel still covers it.
  const page = document.createElement("div");
  page.style.cssText = `position: fixed; inset: 0; z-index: ${BROWSER_SURFACE_Z_INDEX};`;
  document.body.append(page);
  const onPage = document.elementFromPoint(
    bounds.left + bounds.width / 2,
    bounds.top + bounds.height / 2,
  );
  page.remove();
  expect(panel.element().contains(onPage)).toBe(true);
  await userEvent.click(hide);
  await expect.element(toolbar.getByText("Calendar", { exact: true })).not.toBeInTheDocument();
  expect(show.element().getBoundingClientRect().toJSON()).toEqual(toggleBounds.toJSON());
});

it("opens a restored Throughput panel as Context on a connection without diagnostics", async () => {
  let summaryRequested = false;
  using _summary = answerRpc(WS_METHODS.throughputSummary, () =>
    Effect.suspend(() => {
      summaryRequested = true;
      return Effect.never;
    }),
  );
  const { stack, screen } = await mountApp(
    [threadWithHistory("no-diagnostics", 1)],
    1280,
    undefined,
    async () => {
      useToolSidebarStore.setState({ open: true, pinned: true, view: "throughput" });
    },
    AuthStandardClientScopes.filter((scope) => scope !== AuthDiagnosticsReadScope),
  );
  await using _app = stack;
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expect.element(panel.getByRole("heading", { name: "Context", level: 2 })).toBeVisible();
  await expect.element(panel.getByRole("region", { name: "Context" })).toBeVisible();
  expect(panel.getByRole("region", { name: "Throughput" }).query()).toBeNull();
  expect(document.querySelector('[data-strip-view="throughput"]')).toBeNull();
  expect(summaryRequested).toBe(false);
});

it("offers Throughput by the thread on screen, not a lock on another environment", async () => {
  using _summary = answerRpc(WS_METHODS.throughputSummary, () => Effect.never);
  const { stack, screen } = await mountApp(
    [threadWithHistory("throughput-here", 1)],
    1280,
    undefined,
    async () => {
      useToolSidebarStore.setState({
        open: true,
        pinned: true,
        view: "throughput",
        // This connection holds no grants on the locked thread's environment.
        locked: scopeThreadRef(EnvironmentId.make("environment-elsewhere"), ThreadId.make("away")),
      });
    },
  );
  await using _app = stack;
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expect.element(panel.getByRole("heading", { name: "Throughput", level: 2 })).toBeVisible();
  expect(document.querySelector('[data-strip-view="throughput"]')).not.toBeNull();
});

it("stops polling a Throughput tile while a maximized side panel covers the workspace", async () => {
  const gap = {
    status: "not-measured" as const,
    measuredAt: 1_000,
    source: "fixture",
    reason: "missing",
    detail: "Not measured in fixture.",
  };
  const fixtureSummary: ThroughputSummary = {
    generatedAt: 1_000,
    machine: gap,
    scheduler: gap,
    cpuShare: gap,
    gates: gap,
    landings: gap,
    controllerCpu: gap,
    dispatch: gap,
    controllerLatency15m: gap,
    controllerLatency24h: gap,
  };
  let requests = 0;
  using _summary = answerRpc(WS_METHODS.throughputSummary, () =>
    Effect.sync(() => {
      requests += 1;
      return fixtureSummary;
    }),
  );
  const { stack, screen } = await mountApp([threadWithHistory("covered-throughput", 1)], 1280);
  await using _app = stack;
  using _timers = fakeTimers();
  const toolbar = screen.getByRole("toolbar", { name: "Side panel views" });
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await userEvent.click(toolbar.getByRole("button", { name: "Throughput", exact: true }));
  await expect.element(panel.getByRole("heading", { name: "Throughput", level: 2 })).toBeVisible();
  await userEvent.click(panel.getByRole("button", { name: "Open as tile" }));
  await expect.element(screen.getByRole("tab", { name: "Throughput", exact: true })).toBeVisible();
  await act(() => {
    vi.advanceTimersByTime(SIDE_AREA_SETTLE_MS);
  });
  await vi.waitFor(() => expect(requests).toBeGreaterThan(0));
  await userEvent.click(toolbar.getByRole("button", { name: "Feed", exact: true }));
  await expect.element(panel.getByRole("heading", { name: "Feed", level: 2 })).toBeVisible();
  await userEvent.click(panel.getByRole("button", { name: "Maximize side panel" }));
  await expect
    .element(panel.getByRole("button", { name: "Restore side panel size" }))
    .toBeVisible();
  const coveredCount = requests;
  await act(() => {
    vi.advanceTimersByTime(130_000);
  });
  expect(requests).toBe(coveredCount);
  await userEvent.click(panel.getByRole("button", { name: "Restore side panel size" }));
  await vi.waitFor(() => expect(requests).toBeGreaterThan(coveredCount));
});

it("keeps a thread record draft off Collaboration, confirms it in Overrides and previews its delivery", async () => {
  const thread = threadWithHistory("record-thread", 1);
  const proposing: FakeThread = { ...thread, shell: { recordDraftCount: 1 } };
  const draft: ThreadRecordEntry = {
    threadId: thread.id,
    id: "a2b6f87b-f23d-4a59-a08e-ea84c688230d",
    position: 1,
    revision: 1,
    kind: "instruction",
    author: "agent",
    state: "proposed",
    writtenAt: "2026-01-01T00:00:00.000Z",
    label: "Release reports",
    text: 'Keep the wording. "Do not paraphrase."',
    appliesTo: "This release",
  };
  let entry = draft;
  const header = "Weavewing thread record\n\n";
  const delivered =
    "Standing instruction: Release reports\nApplies to: This release\n" + draft.text;
  const stack = new AsyncDisposableStack();
  await using _resources = stack;
  stack.use(
    answerRpc(WS_METHODS.threadRecordRead, () =>
      Effect.sync(() => ({ entries: [entry], next: null, entryEstimates: { [entry.id]: 31 } })),
    ),
  );
  stack.use(
    answerRpc(WS_METHODS.threadRecordPreview, () =>
      Effect.sync(() => {
        const budget = { maxTokens: 2_000, estimatedTokens: 39 };
        return entry.state === "proposed"
          ? { text: "", header: "", headerTokens: 0, estimatedTokens: 0, budget, entries: [] }
          : {
              text: header + delivered,
              header,
              headerTokens: 8,
              estimatedTokens: 39,
              budget,
              entries: [{ entry, text: delivered, estimatedTokens: 31 }],
            };
      }),
    ),
  );
  stack.use(
    answerRpc(WS_METHODS.threadRecordRevise, (input: ThreadRecordReviseInput) =>
      Effect.sync(() => {
        expect(input).toEqual({
          threadId: thread.id,
          id: draft.id,
          expectedRevision: draft.revision,
          entry: {
            kind: draft.kind,
            label: draft.label,
            text: draft.text,
            appliesTo: draft.appliesTo,
          },
        });
        entry = { ...entry, revision: 2, author: "user", state: "active" };
        return entry;
      }),
    ),
  );
  stack.use(
    answerRpc(WS_METHODS.decisionsOverview, () =>
      Effect.succeed({
        inForce: [],
        awaiting: [],
        scopes: [{ scope: { kind: "thread" }, threadCount: 1 }],
        sources: [],
        newThread: { text: "", bytes: 0, maxBytes: 2_000, estimatedTokens: 0, shown: [] },
      }),
    ),
  );
  const app = await mountApp([proposing], 1280);
  stack.use(app.stack);
  const collaboration = app.screen
    .getByRole("toolbar", { name: "Side panel views" })
    .getByRole("button", { name: "Collaboration", exact: true });
  await expect.element(collaboration).toBeVisible();
  await expect.element(collaboration).toHaveTextContent("");
  await app.screen.getByRole("button", { name: "Context", exact: true }).click();
  const panel = app.screen.getByRole("complementary", { name: "Side panel" });
  await showContextOverrides(panel);
  await expect.element(panel.getByText("1 proposed thread record entry")).toBeVisible();
  await panel.getByRole("button", { name: "Review", exact: true }).click();
  const delivery = panel.getByRole("button", { name: /^What the agent receives/ });
  await delivery.click();
  await expect.element(panel.getByText("The agent receives no thread record.")).toBeVisible();
  await expect.element(panel.getByText("Awaiting you")).toBeVisible();
  await panel.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect.element(panel.getByText("Awaiting you")).not.toBeInTheDocument();
  await emitThreadShell(thread);
  const table = panel.getByRole("table", { name: "Delivered thread record" });
  await expect.element(table.getByRole("cell", { name: "31", exact: true })).toBeVisible();
  await expect.element(table.getByRole("cell", { name: "39", exact: true })).toBeVisible();
  expect(
    Array.from(table.element().querySelectorAll("pre"), (node) => node.textContent).join(""),
  ).toBe(header + delivered);
});

it("names each kind the Collaboration badge counts, on hover and to screen readers, with names shown or not", async () => {
  const thread = threadWithHistory("badge-breakdown", 1);
  const waiting = (kind: "question" | "task", ref: string) =>
    ({ kind, ref, key: ref.toLowerCase(), title: `${ref} title`, state: "open" }) as const;
  const asking: FakeThread = {
    ...thread,
    shell: {
      waitingCounts: { question: 1, task: 2 },
      waiting: [waiting("question", "Q1"), waiting("task", "T1"), waiting("task", "T2")],
      // Proposed decisions and instructions wait in Context, so the badge leaves them out.
      pendingDecisionCount: 2,
      recordDraftCount: 1,
    },
  };
  const app = await mountApp([asking], 1280);
  await using _app = app.stack;
  const toolbar = app.screen.getByRole("toolbar", { name: "Side panel views" });
  const rail = toolbar.getByRole("button", { name: "Collaboration", exact: true });
  const breakdown = "1 question, 2 tasks";
  const tooltip = () => document.querySelector('[data-slot="tooltip-popup"]')?.textContent ?? "";
  await expect.element(rail.getByText("3", { exact: true })).toBeVisible();
  await expect.element(rail).toHaveAccessibleDescription(breakdown);
  await userEvent.hover(rail);
  await vi.waitFor(() => expect(tooltip()).toContain(breakdown));

  await userEvent.unhover(rail);
  await vi.waitFor(() => expect(tooltip()).toBe(""));
  await toolbar.getByRole("button", { name: "Show view names" }).click();
  await expect.element(toolbar.getByRole("button", { name: "Hide view names" })).toBeVisible();
  await expect.element(rail).toHaveAccessibleDescription(breakdown);
  await userEvent.hover(rail);
  await vi.waitFor(() => expect(tooltip()).toContain(breakdown));
});

it("opens Context's Overrides from the command palette by its name or the thread record", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("palette-record", 1)], 1280);
  await using _app = stack;
  await act(() => openCommandPalette());
  const search = page.getByPlaceholder("Search commands...");
  const command = page.getByRole("option", { name: /Open this thread's overrides/ });
  await userEvent.fill(search, ">overrides");
  await expect.element(command).toBeVisible();
  await userEvent.fill(search, ">thread record");
  await expect.element(command).toBeVisible();
  await command.click();
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expect
    .element(panel.getByRole("tab", { name: "Overrides" }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(panel.getByRole("group", { name: "Overrides controls" })).toBeVisible();
});

const channelTimestamp = "2026-01-01T08:00:00.000Z";
const alertChannel: Channel = {
  id: "00000000-0000-4000-8000-000000000001" as Channel["id"],
  name: "Alerts",
  slug: "alerts",
  kind: "alerts",
  settings: {
    mustAcknowledge: true,
    unreadDot: "bell-and-list",
    notify: "never",
    historyDays: 90,
    raiseBell: true,
  },
  unreadCount: 1,
  unreadHasIssues: false,
  unacknowledgedCount: 1,
  unacknowledgedAlerts: { urgent: 1, important: 0 },
  latestPostAt: channelTimestamp,
};
const alertPost: ChannelPost = {
  id: 42,
  channelId: alertChannel.id,
  title: "Backup failed",
  body: "A post with **Markdown**.",
  outcome: "none",
  author: { id: "Backup", kind: "system" },
  createdAt: channelTimestamp,
  flagged: false,
  acknowledgedAt: null,
  acknowledgedBy: null,
  alert: {
    importance: "urgent",
    threadId: null,
    snoozedUntil: null,
    dismissedAt: null,
    repeatCount: 1,
  },
};

async function mountActionableFeedAlert() {
  await using scope = new AsyncDisposableStack();
  const commands: ChannelDispatchInput[] = [];
  let post: ChannelPost | null = {
    ...alertPost,
    link: "https://example.com/report",
    alert: { ...alertPost.alert!, threadId: "channel-source" },
    body: "A post with **Markdown**.",
  };
  const list = scope.use(answerStream<ChannelList>(WS_METHODS.channelsSubscribe));
  let revision = 0;
  scope.use(
    answerRpc(WS_METHODS.channelsPosts, () =>
      Effect.sync(() => ({ posts: post ? [post] : [], nextCursor: null })),
    ),
  );
  scope.use(
    answerRpc(WS_METHODS.channelsDispatch, (input: ChannelDispatchInput) =>
      Effect.sync(() => {
        commands.push(input);
        if (input.type !== "channel.post-action" || !post) return;
        switch (input.action.type) {
          case "acknowledge":
            post = { ...post, acknowledgedAt: channelTimestamp, acknowledgedBy: post.author };
            break;
          case "unacknowledge":
            post = { ...post, acknowledgedAt: null, acknowledgedBy: null };
            break;
          case "flag":
          case "unflag":
            post = { ...post, flagged: input.action.type === "flag" };
            break;
          case "snooze":
          case "unsnooze":
            if (post.alert) {
              post = {
                ...post,
                alert: {
                  ...post.alert,
                  snoozedUntil: input.action.type === "snooze" ? input.action.until : null,
                },
              };
            }
            break;
          case "dismiss":
          case "restore":
            if (post.alert) {
              post = {
                ...post,
                alert: {
                  ...post.alert,
                  dismissedAt: input.action.type === "dismiss" ? channelTimestamp : null,
                },
              };
            }
            break;
          case "delete":
            post = null;
            break;
        }
      }).pipe(
        Effect.andThen(() =>
          input.type === "channel.post-action"
            ? Effect.promise(() => list.emit([{ ...alertChannel, postsRevision: ++revision }]))
            : Effect.void,
        ),
      ),
    ),
  );
  const { stack, screen, router } = await mountApp(
    [threadWithHistory("channel", 1), threadWithHistory("channel-source", 1)],
    1280,
  );
  scope.use(stack);
  await list.emit([{ ...alertChannel, postsRevision: revision }]);
  await act(() => openChannels(`${ENVIRONMENT_ID}:${alertChannel.id}`));
  const feed = screen.getByRole("region", { name: "Feed" });
  const action = async (name: string | RegExp) => {
    await feed.getByRole("button", { name: "Actions for Backup failed" }).click();
    await page.getByRole("menuitem", { name, exact: true }).click();
  };
  return { commands, screen, router, feed, action, resources: scope.move() };
}

it("marks the opened feed read while its alert still needs acknowledgment", async () => {
  const { commands, screen, feed, action, resources } = await mountActionableFeedAlert();
  await using _app = resources;
  const bell = screen.getByRole("button", { name: "Feed", exact: true });
  await expect
    .element(bell.getByText("1 post needs acknowledgment", { exact: true }))
    .toBeInTheDocument();
  const picker = feed.getByRole("button", { name: /^Switch channel:/ });
  await expect
    .element(picker)
    .toHaveAccessibleName(/^Switch channel: Alerts.*1 unacknowledged alert$/);
  await picker.click();
  await expect
    .element(page.getByRole("menuitem", { name: /Alerts.*1 unacknowledged alert$/ }))
    .toBeVisible();
  await userEvent.keyboard("{Escape}");
  await act(() => useToolSidebarStore.getState().dispatch({ type: "resize", width: 560 }));
  await expect
    .element(
      feed
        .getByRole("navigation", { name: "Channel list" })
        .getByRole("button", { name: /Alerts.*1 unacknowledged alert$/ }),
    )
    .toBeVisible();
  await expect.element(feed.getByText("New", { exact: true })).toBeVisible();
  await expect.element(feed.getByText("Markdown", { exact: true })).toBeVisible();
  expect(feed.getByRole("button", { name: "Show full" }).query()).toBeNull();
  await vi.waitFor(() =>
    expect(commands).toContainEqual({
      type: "channel.mark-read",
      channelId: alertChannel.id,
      postId: alertPost.id,
    }),
  );
  await expect.element(screen.getByText("Needs acknowledgment")).toBeVisible();
  await feed.getByRole("button", { name: "Acknowledge", exact: true }).click();
  await expect.element(screen.getByText("Needs acknowledgment")).not.toBeInTheDocument();
  await action("Mark unread");
  await expect.element(screen.getByText("Needs acknowledgment")).toBeVisible();
  await action("Flag");
  await expect.element(screen.getByText("Flagged · Needs acknowledgment")).toBeVisible();
  await action("Unflag");
  await expect.element(screen.getByText("Flagged · Needs acknowledgment")).not.toBeInTheDocument();
});

it("copies a Feed report and opens its link and source thread", async () => {
  const { router, action, resources } = await mountActionableFeedAlert();
  await using _app = resources;
  using clipboard = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  using open = vi.spyOn(window, "open").mockReturnValue(null);
  await action("Copy");
  await vi.waitFor(() => expect(clipboard.mock.calls[0]?.[0]).toMatch(/^Backup failed/));
  await action("Open link");
  const confirmation = page.getByRole("dialog", { name: "example.com" });
  await expect.element(confirmation).toBeVisible();
  expect(open).not.toHaveBeenCalled();
  await confirmation.getByRole("button", { name: "Open" }).click();
  expect(open).toHaveBeenCalledWith("https://example.com/report", "_blank", "noopener,noreferrer");
  await action("Open thread");
  const host = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("channel"));
  expect(
    selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, host),
  ).toMatchObject({
    kind: "related-thread",
    threadRef: scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("channel-source")),
  });
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/channel`);
});

it("snoozes, dismisses, restores, and deletes a Feed alert", async () => {
  const { screen, feed, action, resources } = await mountActionableFeedAlert();
  await using _app = resources;
  const filter = async (name: string) => {
    await feed.getByRole("button", { name: "Filter posts" }).click();
    await page.getByRole("menuitemradio", { name, exact: true }).click();
  };
  await feed.getByRole("button", { name: "Snooze", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Snooze .*hour/ }).click();
  await expect
    .element(screen.getByRole("button", { name: "Actions for Backup failed" }))
    .not.toBeInTheDocument();
  await filter("Snoozed");
  await action("Unsnooze");
  await filter("All posts");
  await action("Dismiss");
  await expect
    .element(screen.getByRole("button", { name: "Actions for Backup failed" }))
    .not.toBeInTheDocument();
  await filter("Dismissed");
  await action("Restore");
  await filter("All posts");
  await action("Delete");
  const confirmation = page.getByRole("dialog", { name: "Delete post?" });
  await expect.element(confirmation).toBeVisible();
  await confirmation.getByRole("button", { name: "Delete" }).click();
  await expect.element(screen.getByText("No alerts in this view.")).toBeVisible();
});

it("opens no channel streams without orchestration read scope", async () => {
  const subscribe = vi.fn(() => Stream.make([alertChannel]));
  using _list = answerRpc(WS_METHODS.channelsSubscribe, subscribe);
  const { stack, screen } = await mountApp(
    [threadWithHistory("limited", 1)],
    1280,
    `/${ENVIRONMENT_ID}/limited`,
    undefined,
    AuthStandardClientScopes.filter((scope) => scope !== AuthOrchestrationReadScope),
  );
  await using _app = stack;
  const session = environmentSession.sessionStateAtom(ENVIRONMENT_ID);
  await vi.waitFor(() => expect(appAtomRegistry.get(session)._tag).toBe("Success"));
  await screen.getByRole("button", { name: "Feed", exact: true }).click();
  await expect.element(screen.getByText("No channels available.")).toBeVisible();
  expect(subscribe).not.toHaveBeenCalled();
});

it("shows feed attention marks and saves channel settings to the owning environment", async () => {
  const feed: Channel = {
    id: "00000000-0000-4000-8000-000000000002" as Channel["id"],
    slug: "backups",
    name: "Backups",
    kind: "feed",
    settings: { ...alertChannel.settings, raiseBell: false },
    unreadCount: 1,
    unreadHasIssues: true,
    unacknowledgedCount: 3,
    latestPostAt: null,
  };
  const quiet: Channel = {
    ...feed,
    id: "00000000-0000-4000-8000-000000000003" as Channel["id"],
    name: "Quiet",
    slug: "quiet",
    settings: { ...feed.settings, mustAcknowledge: false, unreadDot: "muted" },
  };
  const save = vi.fn((_input: ChannelDispatchInput) => Effect.void);
  using _list = answerRpc(WS_METHODS.channelsSubscribe, () => Stream.make([feed, quiet]));
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({ posts: [], nextCursor: null }),
  );
  using _dispatch = answerRpc(WS_METHODS.channelsDispatch, save);
  const { stack, screen } = await mountApp([threadWithHistory("feeds", 1)], 1280);
  await using _app = stack;
  const bell = screen.getByRole("button", { name: "Feed", exact: true });
  await expect.element(bell.getByText("Unread channel posts", { exact: true })).toBeInTheDocument();
  await bell.click();
  await act(() => useToolSidebarStore.getState().dispatch({ type: "resize", width: 560 }));
  const channelList = screen.getByRole("navigation", { name: "Channel list" });
  await expect.element(channelList.getByText("3 unacknowledged posts")).toBeInTheDocument();
  await expect
    .element(channelList.getByText("Unread posts", { exact: true }))
    .not.toBeInTheDocument();
  await screen
    .getByRole("region", { name: "Feed" })
    .getByRole("button", { name: "Channel settings", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Channel settings" });
  await dialog.getByRole("checkbox", { name: "Must acknowledge" }).click();
  await dialog.getByRole("checkbox", { name: "Raise the bell" }).click();
  await dialog.getByLabelText("Unread dot").click();
  await page.getByRole("option", { name: "List only" }).click();
  await dialog.getByLabelText("Notify", { exact: true }).click();
  await page.getByRole("option", { name: "Failures and warnings" }).click();
  await dialog.getByLabelText("Keep history (days)").fill("30");
  await dialog.getByRole("button", { name: "Save settings" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(save).toHaveBeenCalledWith({
    type: "channel.set-settings",
    channelId: feed.id,
    settings: {
      mustAcknowledge: false,
      historyDays: 30,
      notify: "failures-and-warnings",
      raiseBell: true,
      unreadDot: "list-only",
    },
  });
});

it("renders channel post file references without workspace chips or media loads", async () => {
  const metadata = vi.fn(() => Effect.never);
  const assets = vi.fn((_input: { resource: { _tag: string } }) => Effect.never);
  using _metadata = answerRpc(WS_METHODS.filesystemGetMetadata, metadata);
  using _assets = answerRpc(WS_METHODS.assetsCreateUrl, assets);
  using _list = answerRpc(WS_METHODS.channelsSubscribe, () => Stream.make([alertChannel]));
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({
      posts: [
        {
          ...alertPost,
          body: "[Absolute file](/workspace/render/report.txt) [Relative file](./report.txt) `/workspace/render/report.txt`\n\n![Local image](/workspace/render/chart.png)",
        },
      ],
      nextCursor: null,
    }),
  );
  const { stack, screen } = await mountApp([threadWithHistory("post-files", 1)], 1280);
  await using _app = stack;
  await screen.getByRole("button", { name: "Feed", exact: true }).click();
  const feed = screen.getByRole("region", { name: "Feed" });
  await expect.element(feed.getByText("Relative file", { exact: true })).toBeVisible();
  await expect.element(feed.getByText("Absolute file", { exact: true })).toBeVisible();
  await expect.element(feed.getByText("Image unavailable · Local image")).toBeVisible();
  expect(feed.element().querySelectorAll("a, img")).toHaveLength(0);
  expect(feed.element().querySelector("code")?.textContent).toBe("/workspace/render/report.txt");
  expect(metadata).not.toHaveBeenCalled();
  expect(assets.mock.calls.filter(([input]) => input.resource._tag === "media-file")).toHaveLength(
    0,
  );
});

it("renders channel post labels literally and opens only safe web links", async () => {
  const title = "**Post** <b>title</b>";
  const linkLabel = "**Report** <b>link</b>";
  const channelName = "**Feed** <b>name</b>";
  const channelId = "00000000-0000-4000-8000-000000000004" as Channel["id"];
  using _list = answerRpc(WS_METHODS.channelsSubscribe, () =>
    Stream.make([{ ...alertChannel, id: channelId, name: channelName }]),
  );
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({
      posts: [
        {
          ...alertPost,
          channelId,
          id: 43,
          title: "Unsafe target",
          link: "file:///workspace/render/report.txt",
          linkLabel: "Local target",
        },
        { ...alertPost, channelId, title, link: "https://example.com/report", linkLabel },
      ],
      nextCursor: null,
    }),
  );
  const { stack, screen } = await mountApp([threadWithHistory("post-labels", 1)], 1280);
  await using _app = stack;
  await screen.getByRole("button", { name: "Feed", exact: true }).click();
  const feed = screen.getByRole("region", { name: "Feed" });
  await expect
    .element(feed.getByRole("button", { name: "Actions for Unsafe target" }))
    .toBeVisible();
  const node = feed.element();
  expect(node.textContent).toContain(channelName);
  expect(node.textContent).toContain(title);
  expect(node.querySelectorAll("article a")).toHaveLength(0);
  expect(node.textContent).toContain("Local target");
  expect(feed.getByRole("button", { name: "Local target" }).query()).toBeNull();
  using opened = vi.spyOn(window, "open").mockReturnValue(null);
  await feed.getByRole("button", { name: linkLabel, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "example.com" });
  await expect.element(dialog).toBeVisible();
  expect(dialog.element().textContent).toContain("https://example.com/report");
  expect(opened).not.toHaveBeenCalled();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await feed.getByRole("button", { name: "Actions for Unsafe target" }).click();
  await expect.element(page.getByRole("menuitem", { name: "Copy", exact: true })).toBeVisible();
  expect(page.getByRole("menuitem", { name: "Open link" }).query()).toBeNull();
});

it("requires channel post image consent even after the same URL was approved in chat", async () => {
  const uri = "https://example.com/channel-chart.png";
  await using chat = await render(
    <RemoteMediaGate uri={uri} alt="Chat chart" kind="image">
      <span>Chat media loaded</span>
    </RemoteMediaGate>,
  );
  await chat.getByRole("button", { name: "Load image from example.com" }).click();
  await expect.element(chat.getByText("Chat media loaded")).toBeVisible();
  await chat.unmount();

  const channelId = "00000000-0000-4000-8000-000000000005" as Channel["id"];
  using _list = answerRpc(WS_METHODS.channelsSubscribe, () =>
    Stream.make([{ ...alertChannel, id: channelId }]),
  );
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({
      posts: [{ ...alertPost, channelId, body: `![Report chart](${uri})` }],
      nextCursor: null,
    }),
  );
  const { stack, screen } = await mountApp([threadWithHistory("post-media", 1)], 1280);
  await using _app = stack;
  await act(() => setFakeAutoLoadRemoteMedia(true));
  await vi.waitFor(() =>
    expect(
      appAtomRegistry.get(serverEnvironment.configValueAtom(ENVIRONMENT_ID))?.settings
        .autoLoadRemoteMedia,
    ).toBe(true),
  );
  await act(() => openInbox());
  const feed = screen.getByRole("region", { name: "Feed" });
  const load = feed.getByRole("button", { name: "Load image from example.com" });
  await expect.element(load).toBeVisible();
  expect(feed.element().querySelector("img")).toBeNull();
});

it("creates an empty channel and shows typed creation failures and list-only defaults", async () => {
  const created: Channel = {
    ...alertChannel,
    id: "00000000-0000-4000-8000-000000000010" as Channel["id"],
    name: "New feed",
    slug: "new-feed",
    kind: "feed",
    unreadCount: 0,
    unacknowledgedCount: 0,
    settings: {
      ...alertChannel.settings,
      unreadDot: "list-only",
      mustAcknowledge: false,
      raiseBell: false,
    },
  };
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({ posts: [], nextCursor: null }),
  );
  using _dispatch = answerRpc(WS_METHODS.channelsDispatch, (input: ChannelDispatchInput) => {
    if (input.type !== "channel.create") return Effect.void;
    const reason =
      input.name === "Alerts"
        ? "channel-name-reserved"
        : input.name === "Existing"
          ? "channel-name-taken"
          : input.name === "Over capacity"
            ? "channel-limit"
            : null;
    return reason
      ? Effect.fail(new ChannelError({ reason }))
      : Effect.promise(() => list.emit([alertChannel, created]));
  });
  const { stack, screen } = await mountApp([threadWithHistory("create-channel", 1)], 1280);
  await using _app = stack;
  await list.emit([alertChannel]);
  await act(() => openChannels(`${ENVIRONMENT_ID}:${alertChannel.id}`));
  const panel = screen.getByRole("region", { name: "Feed" });
  await panel.getByRole("button", { name: "Create channel" }).click();
  const dialog = page.getByRole("dialog", { name: "New channel" });
  const name = dialog.getByRole("textbox", { name: "Name" });
  const create = dialog.getByRole("button", { name: "Create channel" });
  for (const [value, error] of [
    ["Existing", "A channel already uses that name."],
    ["Alerts", "That name is reserved for the built-in Alerts channel."],
    ["Over capacity", "This environment has reached its channel limit."],
  ]) {
    await name.fill(value!);
    await create.click();
    await expect.element(dialog.getByRole("alert")).toHaveTextContent(error!);
  }
  await name.fill(created.name);
  await expect.element(dialog.getByRole("alert")).not.toBeInTheDocument();
  await create.click();
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(panel.getByText("No posts in this channel yet.")).toBeVisible();
  const settings = async () => {
    await panel.getByRole("button", { name: "Channel settings" }).click();
    await page.getByRole("menuitem", { name: "Settings" }).click();
    return page.getByRole("dialog", { name: "Channel settings" });
  };
  const picker = panel.getByRole("button", { name: /^Switch channel:/ });
  await expect.element(picker.getByText(created.name, { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "New post", exact: true }).click();
  const firstPost = page.getByRole("dialog", { name: "New post" });
  await expect.element(firstPost).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(firstPost).not.toBeInTheDocument();
  const feed = await settings();
  await expect.element(feed.getByLabelText("Unread dot")).toHaveTextContent("List only");
  await expect.element(feed.getByRole("spinbutton", { name: "Posts per hour" })).toHaveValue(100);
  await userEvent.keyboard("{Escape}");
  await picker.click();
  await page.getByRole("menuitem", { name: /^Alerts/ }).click();
  const alerts = await settings();
  await expect.element(alerts.getByRole("textbox", { name: "Name" })).toBeDisabled();
  expect(alerts.getByRole("button", { name: "Delete channel" }).query()).toBeNull();
});

it("shows the channel's hourly limit without discarding a channel draft", async () => {
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({ posts: [], nextCursor: null }),
  );
  const post = vi.fn((_input: ChannelPostInput) =>
    Effect.fail(new ChannelError({ reason: "rate-limited", channel: "Alerts", postsPerHour: 20 })),
  );
  using _post = answerRpc(WS_METHODS.channelsPost, post);
  const { stack, screen } = await mountApp([threadWithHistory("publish-channel", 1)], 1280);
  await using _app = stack;
  await list.emit([alertChannel]);
  await act(() => openChannels(`${ENVIRONMENT_ID}:${alertChannel.id}`));
  await screen.getByRole("button", { name: "Channel settings" }).click();
  await page.getByRole("menuitem", { name: "New post" }).click();
  const dialog = page.getByRole("dialog", { name: "New post" });
  const title = dialog.getByRole("textbox", { name: "Title" });
  await title.fill("Backups need attention");
  await dialog.getByRole("button", { name: "Publish post" }).click();
  await expect
    .element(dialog.getByRole("alert"))
    .toHaveTextContent("Alerts takes at most 20 posts an hour. Try again later.");
  await expect.element(title).toHaveValue("Backups need attention");
  expect(post).toHaveBeenCalledWith(
    expect.objectContaining({ name: "Alerts", importance: "important" }),
  );
});

it("places the server read marker in older scrollback and refreshes that page on revision", async () => {
  const feed: Channel = {
    ...alertChannel,
    id: "00000000-0000-4000-8000-000000000011" as Channel["id"],
    name: "History",
    kind: "feed",
    readThroughPostId: 10,
    postsRevision: 1,
  };
  const fixture = (id: number, title: string): ChannelPost => ({
    ...alertPost,
    id,
    title,
    channelId: feed.id,
  });
  let older = fixture(11, "First unread report");
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  using _posts = answerRpc(WS_METHODS.channelsPosts, ({ before }: ChannelPostsInput) =>
    Effect.sync(() =>
      before
        ? { posts: [older, fixture(10, "Read report")], nextCursor: null }
        : { posts: [fixture(30, "Newest report")], nextCursor: 30 },
    ),
  );
  using _dispatch = answerRpc(WS_METHODS.channelsDispatch, () => Effect.void);
  const { stack, screen } = await mountApp([threadWithHistory("history", 1)], 1280);
  await using _app = stack;
  await list.emit([feed]);
  await screen.getByRole("button", { name: "Feed", exact: true }).click();
  await screen.getByRole("button", { name: "Load older posts" }).click();
  const line = screen.getByText("New", { exact: true });
  await expect.element(line).toBeVisible();
  expect(line.element().nextElementSibling?.textContent).toContain(older.title);
  older = fixture(11, "Revised unread report");
  await list.emit([{ ...feed, postsRevision: 2, readThroughPostId: 30 }]);
  await expect
    .element(screen.getByRole("button", { name: `Actions for ${older.title}` }))
    .toBeVisible();
  expect(line.element().nextElementSibling?.textContent).toContain(older.title);
});

it("opens the exact Alerts post by desktop notification ID", async () => {
  const id = "notification:exact";
  const read = vi.fn((input: ChannelPostsInput) =>
    Effect.succeed({
      posts: input.notificationId === id ? [{ ...alertPost, title: "The exact notification" }] : [],
      nextCursor: null,
    }),
  );
  using _list = answerRpc(WS_METHODS.channelsSubscribe, () => Stream.make([alertChannel]));
  using _posts = answerRpc(WS_METHODS.channelsPosts, read);
  const { stack, screen } = await mountApp([threadWithHistory("notification-target", 1)], 1280);
  await using _app = stack;
  await act(() => openInbox({ environmentId: ENVIRONMENT_ID, id }));
  await expect
    .element(screen.getByRole("button", { name: "Actions for The exact notification" }))
    .toBeVisible();
  expect(read).toHaveBeenCalledWith({ channelId: alertChannel.id, notificationId: id, limit: 1 });
});

it("opens the Collaboration tool from the waiting command, keeping its stored view id", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("waiting-title", 1)], 1280);
  await using _app = stack;
  await act(() => openWaitingView());
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expect
    .element(panel.getByRole("heading", { name: "Collaboration", exact: true }))
    .toBeVisible();
  expect(useToolSidebarStore.getState().view).toBe("questions");
  await screen.getByRole("button", { name: "Feed", exact: true }).click();
  await expect.element(panel.getByRole("heading", { name: "Feed", exact: true })).toBeVisible();
});

it("rejects multiline and oversized guidance and shows saved guidance in the channel", async () => {
  const guidance = "Post here when the nightly build fails.";
  const channel: Channel = {
    ...alertChannel,
    id: "00000000-0000-4000-8000-000000000012" as Channel["id"],
    name: "Nightly builds",
    slug: "nightly-builds",
    kind: "feed",
    unreadCount: 0,
    unacknowledgedCount: 0,
  };
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({ posts: [], nextCursor: null }),
  );
  const save = vi.fn((input: ChannelDispatchInput) =>
    input.type === "channel.set-settings"
      ? Effect.promise(() => list.emit([{ ...channel, settings: input.settings }]))
      : Effect.void,
  );
  using _dispatch = answerRpc(WS_METHODS.channelsDispatch, save);
  const { stack, screen } = await mountApp([threadWithHistory("channel-guidance", 1)], 1280);
  await using _app = stack;
  await list.emit([channel]);
  await act(() => openChannels(`${ENVIRONMENT_ID}:${channel.id}`));
  await screen.getByRole("button", { name: "Channel settings" }).click();
  await page.getByRole("menuitem", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Channel settings" });
  const input = dialog.getByRole("textbox", { name: "Guidance for agents" });
  await expect.element(input).toBeVisible();
  const paste = (value: string) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", value);
    return input.element().dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData,
        bubbles: true,
        cancelable: true,
      }),
    );
  };
  expect(paste("First line\nSecond line")).toBe(false);
  await expect.element(dialog.getByRole("alert")).toHaveTextContent("Keep guidance on one line.");
  expect(paste("Hidden\u200Bcharacter")).toBe(false);
  await expect
    .element(dialog.getByRole("alert"))
    .toHaveTextContent("Remove control characters from the guidance.");
  expect(paste("x".repeat(281))).toBe(false);
  await expect.element(dialog.getByRole("alert")).toHaveTextContent("Use at most 280 characters.");
  await input.fill(guidance);
  await expect.element(dialog.getByText(`${guidance.length}/280`)).toBeVisible();
  await dialog.getByRole("button", { name: "Save settings" }).click();
  await expect.element(screen.getByText(guidance, { exact: true })).toBeVisible();
  expect(save).toHaveBeenCalledWith({
    type: "channel.set-settings",
    channelId: channel.id,
    settings: { ...channel.settings, guidance },
  });
});

it("validates the Alerts posting limit and keeps acknowledgment required", async () => {
  using _list = answerRpc(WS_METHODS.channelsSubscribe, () => Stream.make([alertChannel]));
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({ posts: [], nextCursor: null }),
  );
  const save = vi.fn((_input: ChannelDispatchInput) => Effect.void);
  using _dispatch = answerRpc(WS_METHODS.channelsDispatch, save);
  const { stack, screen } = await mountApp([threadWithHistory("alerts-limit", 1)], 1280);
  await using _app = stack;
  await act(() => openInbox());
  const panel = screen.getByRole("region", { name: "Feed" });
  await panel.getByRole("button", { name: "Channel settings" }).click();
  await page.getByRole("menuitem", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Channel settings" });
  const limit = dialog.getByRole("spinbutton", { name: "Posts per hour" });
  await expect.element(limit).toHaveValue(20);
  const submit = dialog.getByRole("button", { name: "Save settings" });
  for (const value of ["0", "1.5", "601"]) {
    await limit.fill(value);
    await expect.element(limit).toBeInvalid();
    await submit.click();
    expect(save).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "channel.set-settings" }),
    );
  }
  await limit.fill("42");
  const acknowledgment = dialog.getByRole("checkbox", { name: "Must acknowledge" });
  await expect.element(acknowledgment).toBeChecked();
  await expect.element(acknowledgment).toBeDisabled();
  await submit.click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(save).toHaveBeenCalledWith({
    type: "channel.set-settings",
    channelId: alertChannel.id,
    settings: { ...alertChannel.settings, postsPerHour: 42, mustAcknowledge: true },
  });
});

it("anchors prepended history and keeps one continuous list as the live page changes", async () => {
  const feed: Channel = {
    ...alertChannel,
    id: "00000000-0000-4000-8000-000000000013" as Channel["id"],
    name: "Long history",
    kind: "feed",
    postsRevision: 1,
    readThroughPostId: 10,
  };
  let rows = Array.from({ length: 60 }, (_, index) => ({
    ...alertPost,
    channelId: feed.id,
    id: 60 - index,
    title: `History post ${60 - index}`,
  }));
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  using _dispatch = answerRpc(WS_METHODS.channelsDispatch, () => Effect.void);
  const firstOlderPage = Deferred.makeUnsafe<void>();
  using _posts = answerRpc(WS_METHODS.channelsPosts, ({ before, limit = 50 }: ChannelPostsInput) =>
    (before === 11 ? Deferred.await(firstOlderPage) : Effect.void).pipe(
      Effect.map(() => {
        const eligible = rows.filter((post) => before === undefined || post.id < before);
        const posts = eligible.slice(0, limit);
        return { posts, nextCursor: eligible.length > limit ? posts.at(-1)!.id : null };
      }),
    ),
  );
  const { stack, screen } = await mountApp([threadWithHistory("scroll-history", 1)], 1280);
  await using _app = stack;
  await list.emit([feed]);
  await act(() => openInbox());
  await expect
    .element(screen.getByRole("button", { name: "Actions for History post 11", exact: true }))
    .toBeInTheDocument();
  const viewport = screen.getByLabelText("Channel scrollback").element();
  const position = () =>
    viewport.querySelector('[data-channel-post="11"]')!.getBoundingClientRect().top;
  await act(() => {
    viewport.scrollTop = 35;
  });
  const top = position();
  await act(() =>
    (
      screen.getByRole("button", { name: "Load older posts" }).element() as HTMLButtonElement
    ).click(),
  );
  // A scroll event while the page loads must not record a shifted anchor.
  await expect.element(screen.getByText("Loading older posts…")).toBeInTheDocument();
  await act(() => {
    viewport.dispatchEvent(new Event("scroll"));
  });
  Deferred.doneUnsafe(firstOlderPage, Effect.void);
  await expect
    .element(screen.getByRole("button", { name: "Actions for History post 1", exact: true }))
    .toBeInTheDocument();
  expect(Math.abs(position() - top)).toBeLessThanOrEqual(1);
  await screen.getByRole("button", { name: "Search posts" }).click();
  const search = screen.getByRole("searchbox", { name: "Search posts" });
  const anchor = position() - viewport.getBoundingClientRect().top;
  await search.fill("History post 60");
  await expect
    .element(screen.getByRole("button", { name: "Actions for History post 11", exact: true }))
    .not.toBeInTheDocument();
  await act(() => {
    viewport.scrollTop = 0;
    viewport.dispatchEvent(new Event("scroll"));
  });
  await search.clear();
  await expect
    .element(screen.getByRole("button", { name: "Actions for History post 11", exact: true }))
    .toBeInTheDocument();
  expect(Math.abs(position() - viewport.getBoundingClientRect().top - anchor)).toBeLessThanOrEqual(
    1,
  );
  const afterSearch = position();
  rows = [{ ...rows[0]!, id: 61, title: "History post 61" }, ...rows];
  await list.emit([{ ...feed, postsRevision: 2 }]);
  await expect
    .element(screen.getByRole("button", { name: "Actions for History post 61", exact: true }))
    .toBeInTheDocument();
  expect(viewport.querySelectorAll("[data-channel-post]")).toHaveLength(61);
  expect(Math.abs(position() - afterSearch)).toBeLessThanOrEqual(1);
  expect(screen.getByText("New", { exact: true }).elements()).toHaveLength(1);

  rows = [
    ...Array.from({ length: 60 }, (_, index) => ({
      ...rows[0]!,
      id: 121 - index,
      title: `History post ${121 - index}`,
    })),
    ...rows,
  ];
  await list.emit([{ ...feed, postsRevision: 3 }]);
  const back = screen.getByRole("button", { name: "New posts, back to latest" });
  await expect.element(back).toBeVisible();
  expect(viewport.contains(back.element())).toBe(false);
  expect(viewport.querySelectorAll("[data-channel-post]")).toHaveLength(61);
  expect(Math.abs(position() - afterSearch)).toBeLessThanOrEqual(1);
  await back.click();
  await expect
    .element(screen.getByRole("button", { name: "Actions for History post 121", exact: true }))
    .toBeInTheDocument();
  const ids = () =>
    [...viewport.querySelectorAll<HTMLElement>("[data-channel-post]")].map((row) =>
      Number(row.dataset.channelPost),
    );
  expect(ids()).toEqual(Array.from({ length: 50 }, (_, index) => 72 + index));
  for (const oldest of [22, 1]) {
    await act(() =>
      (
        screen.getByRole("button", { name: "Load older posts" }).element() as HTMLButtonElement
      ).click(),
    );
    await vi.waitFor(() => expect(ids()[0]).toBe(oldest));
  }
  expect(ids()).toEqual(Array.from({ length: 121 }, (_, index) => index + 1));
});

it("marks live posts read at the bottom and leaves arrivals unread while browsing history", async () => {
  const feed: Channel = {
    ...alertChannel,
    id: "00000000-0000-4000-8000-000000000014" as Channel["id"],
    name: "Live feed",
    kind: "feed",
    postsRevision: 1,
  };
  const post = (id: number) => ({ ...alertPost, channelId: feed.id, id, title: `Live post ${id}` });
  let rows = Array.from({ length: 20 }, (_, index) => post(20 - index));
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.sync(() => ({ posts: rows, nextCursor: null })),
  );
  const reads = vi.fn((_input: ChannelDispatchInput) => Effect.void);
  using _dispatch = answerRpc(WS_METHODS.channelsDispatch, reads);
  const { stack, screen } = await mountApp([threadWithHistory("live-read", 1)], 1280);
  await using _app = stack;
  await list.emit([feed]);
  await act(() => openInbox());
  const marked = (postId: number) => ({ type: "channel.mark-read", channelId: feed.id, postId });
  await vi.waitFor(() => expect(reads).toHaveBeenCalledWith(marked(20)));
  rows = [post(21), ...rows];
  await list.emit([{ ...feed, postsRevision: 2 }]);
  await vi.waitFor(() => expect(reads).toHaveBeenCalledWith(marked(21)));
  const viewport = screen.getByLabelText("Channel scrollback").element();
  await act(() => {
    viewport.scrollTop = 50;
    viewport.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
  rows = [post(22), ...rows];
  await list.emit([{ ...feed, postsRevision: 3 }]);
  await expect
    .element(screen.getByRole("button", { name: "Actions for Live post 22", exact: true }))
    .toBeInTheDocument();
  expect(reads).not.toHaveBeenCalledWith(marked(22));
  await screen.getByRole("button", { name: "Channel settings" }).click();
  await page.getByRole("menuitem", { name: "Mark all read" }).click();
  await vi.waitFor(() => expect(reads).toHaveBeenCalledWith(marked(22)));
  rows = [post(23), ...rows];
  await list.emit([{ ...feed, postsRevision: 4 }]);
  await expect
    .element(screen.getByRole("button", { name: "Actions for Live post 23", exact: true }))
    .toBeInTheDocument();
  await act(() => {
    viewport.scrollTop = viewport.scrollHeight;
    viewport.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
  await vi.waitFor(() => expect(reads).toHaveBeenCalledWith(marked(23)));
  await act(() => openChannels(`${ENVIRONMENT_ID}:${feed.id}`, null, null, 24));
  rows = [post(24), ...rows];
  await list.emit([{ ...feed, postsRevision: 5 }]);
  await vi.waitFor(() => expect(reads).toHaveBeenCalledWith(marked(24)));
});

it("queries retained history for flagged and unacknowledged posts and shows an empty result", async () => {
  using _list = answerRpc(WS_METHODS.channelsSubscribe, () => Stream.make([alertChannel]));
  using _dispatch = answerRpc(WS_METHODS.channelsDispatch, () => Effect.void);
  let resolveFiltered!: (page: ChannelPostsPage) => void;
  const filtered = new Promise<ChannelPostsPage>((resolve) => {
    resolveFiltered = resolve;
  });
  const read = vi.fn((input: ChannelPostsInput) =>
    input.unacknowledged
      ? Effect.promise(() => filtered)
      : Effect.succeed({
          posts: input.flagged
            ? [{ ...alertPost, id: 5, title: "Earlier flagged report", flagged: true }]
            : [{ ...alertPost, title: "Recent report" }],
          nextCursor: input.flagged ? 5 : null,
        }),
  );
  using _posts = answerRpc(WS_METHODS.channelsPosts, read);
  const { stack, screen } = await mountApp([threadWithHistory("server-filter", 1)], 1280);
  await using _app = stack;
  await act(() => openInbox());
  const filter = async (name: string) => {
    await screen.getByRole("button", { name: "Filter posts" }).click();
    await page.getByRole("menuitemradio", { name, exact: true }).click();
  };
  await filter("Flagged");
  await expect
    .element(screen.getByRole("button", { name: "Actions for Earlier flagged report" }))
    .toBeVisible();
  expect(read).toHaveBeenCalledWith(expect.objectContaining({ flagged: true }));
  const older = screen.getByRole("button", { name: "Load older posts" });
  await expect.element(older).toBeInTheDocument();
  await screen.getByRole("button", { name: "Search posts" }).click();
  const search = screen.getByRole("searchbox", { name: "Search posts" });
  await search.fill("flagged");
  await expect.element(older).not.toBeInTheDocument();
  await search.clear();
  await expect.element(older).toBeInTheDocument();
  await filter("Unacknowledged");
  await expect.element(screen.getByText("Loading posts…")).toBeVisible();
  expect(older.query()).toBeNull();
  resolveFiltered({ posts: [], nextCursor: null });
  await expect.element(screen.getByText("No posts match this view.")).toBeVisible();
  expect(read).toHaveBeenCalledWith(expect.objectContaining({ unacknowledged: true }));
});

it("keeps raw HTML literal and allows only safe web links in channel Markdown bodies", async () => {
  const channelId = "00000000-0000-4000-8000-000000000015" as Channel["id"];
  const raw =
    '<script>report</script><img src="https://example.com/raw.png"><a href="https://example.com/">Raw link</a>';
  const body = [
    raw,
    "",
    "[Web](https://example.com/report) [HTTP](http://example.com/report)",
    "[Script](javascript:alert%281%29) [File](file:///workspace/report.txt)",
    "[Mail](mailto:report@example.com) [Editor](vscode://file/workspace/report.txt)",
  ].join("\n");
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({ posts: [{ ...alertPost, channelId, body }], nextCursor: null }),
  );
  const { stack, screen } = await mountApp([threadWithHistory("post-body-policy", 1)], 1280);
  await using _app = stack;
  await list.emit([{ ...alertChannel, id: channelId }]);
  await act(() => openInbox());
  const article = screen.getByRole("region", { name: "Feed" }).getByRole("article");
  await expect.element(article).toBeVisible();
  const node = article.element();
  expect(node.textContent).toContain(raw);
  expect(node.querySelectorAll("script,img")).toHaveLength(0);
  const links = [...node.querySelectorAll("a")];
  expect(links.map((link) => link.textContent)).toEqual(["Web", "HTTP"]);
  for (const link of links) {
    expect(link.hasAttribute("href")).toBe(false);
    expect(link.hasAttribute("target")).toBe(false);
  }
  for (const label of ["Script", "File", "Mail", "Editor"])
    expect(node.textContent).toContain(label);
  using opened = vi.spyOn(window, "open").mockReturnValue(null);
  for (const [label, url] of [
    ["Web", "https://example.com/report"],
    ["HTTP", "http://example.com/report"],
  ] as const) {
    await article.getByRole("link", { name: label, exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "example.com" });
    await expect.element(dialog).toBeVisible();
    expect(dialog.element().textContent).toContain(url);
    expect(opened).not.toHaveBeenCalled();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
  }
});

it("lets a read-only connection browse channels without dispatching mutations", async () => {
  const readOnly = { ...alertChannel, id: "00000000-0000-4000-8000-000000000017" as Channel["id"] };
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({ posts: [{ ...alertPost, channelId: readOnly.id }], nextCursor: null }),
  );
  const dispatch = vi.fn(() => Effect.void);
  using _dispatch = answerRpc(WS_METHODS.channelsDispatch, dispatch);
  const { stack, screen } = await mountApp(
    [threadWithHistory("read-only-channel", 1)],
    1280,
    undefined,
    undefined,
    AuthStandardClientScopes.filter((scope) => scope !== AuthOrchestrationOperateScope),
  );
  await using _app = stack;
  await list.emit([readOnly]);
  await act(() => openInbox());
  const feed = screen.getByRole("region", { name: "Feed" });
  await feed.getByRole("button", { name: "Actions for Backup failed" }).click();
  await expect.element(page.getByRole("menuitem", { name: "Copy", exact: true })).toBeVisible();
  expect(page.getByRole("menuitem", { name: "Acknowledge", exact: true }).query()).toBeNull();
  await userEvent.keyboard("{Escape}");
  expect(feed.getByRole("button", { name: "Channel settings" }).query()).toBeNull();
  expect(feed.getByRole("button", { name: "Create channel" }).query()).toBeNull();
  await feed.getByRole("button", { name: "Display" }).click();
  await expect.element(page.getByRole("menuitemcheckbox", { name: "Show UTC" })).toBeVisible();
  expect(dispatch).not.toHaveBeenCalled();
});

it("reports rename errors and returns to Alerts after deleting the selected feed", async () => {
  let feed: Channel = {
    ...alertChannel,
    id: "00000000-0000-4000-8000-000000000016" as Channel["id"],
    name: "Old feed",
    slug: "old-feed",
    kind: "feed",
    unreadCount: 0,
    unacknowledgedCount: 0,
  };
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({ posts: [], nextCursor: null }),
  );
  using _dispatch = answerRpc(WS_METHODS.channelsDispatch, (input: ChannelDispatchInput) => {
    if (input.type === "channel.delete") return Effect.promise(() => list.emit([alertChannel]));
    if (input.type !== "channel.rename") return Effect.void;
    if (input.name === "Existing")
      return Effect.fail(new ChannelError({ reason: "channel-name-taken" }));
    feed = { ...feed, name: input.name };
    return Effect.promise(() => list.emit([alertChannel, feed]));
  });
  const { stack, screen } = await mountApp([threadWithHistory("rename-feed", 1)], 1280);
  await using _app = stack;
  await list.emit([alertChannel, feed]);
  await act(() => openChannels(`${ENVIRONMENT_ID}:${feed.id}`));
  const settings = async () => {
    await screen.getByRole("button", { name: "Channel settings" }).click();
    await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
    return page.getByRole("dialog", { name: "Channel settings" });
  };
  const dialog = await settings();
  const name = dialog.getByRole("textbox", { name: "Name" });
  await name.fill("Existing");
  await dialog.getByRole("button", { name: "Save settings" }).click();
  await expect.element(page.getByText("A channel already uses that name.")).toBeVisible();
  await name.fill("Renamed feed");
  await dialog.getByRole("button", { name: "Save settings" }).click();
  await expect
    .element(screen.getByRole("button", { name: /^Switch channel:/ }).getByText("Renamed feed"))
    .toBeVisible();
  await (await settings()).getByRole("button", { name: "Delete channel" }).click();
  await page
    .getByRole("dialog", { name: "Delete channel?" })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect.element(screen.getByText("No alerts in this view.")).toBeVisible();
});

it("keeps the expanded channel rail usable in a short window", async () => {
  const feeds: Channel[] = Array.from({ length: 20 }, (_, index) => ({
    ...alertChannel,
    id: `00000000-0000-4000-8000-${String(index + 100).padStart(12, "0")}` as Channel["id"],
    kind: "feed",
    name: `Rail feed ${index + 1}`,
    slug: `rail-feed-${index + 1}`,
    unreadCount: 0,
    unacknowledgedCount: 0,
    unacknowledgedAlerts: { important: 0, urgent: 0 },
  }));
  using _list = answerRpc(WS_METHODS.channelsSubscribe, () =>
    Stream.make([alertChannel, ...feeds]),
  );
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({ posts: [], nextCursor: null }),
  );
  const { stack, screen } = await mountApp([threadWithHistory("short-channel-rail", 1)], 1280);
  await using _app = stack;
  await page.viewport(1280, 460);
  const toolbar = screen.getByRole("toolbar", { name: "Side panel views" });
  await toolbar.getByRole("button", { name: "Show view names" }).click();
  const feed = toolbar.getByRole("button", { name: "Feed", exact: true });
  const show = toolbar.getByRole("button", { name: "Show channels" });
  await expect.element(show).toHaveAttribute("aria-expanded", "false");
  const button = show.element().getBoundingClientRect();
  const row = feed.element().getBoundingClientRect();
  expect(button.top).toBeCloseTo(row.top);
  expect(button.left).toBeGreaterThanOrEqual(row.right);
  expect(toolbar.element().getBoundingClientRect().right - button.right).toBeLessThan(10);
  await show.click();
  const hide = toolbar.getByRole("button", { name: "Hide channels" });
  await expect.element(hide).toHaveAttribute("aria-expanded", "true");
  await expect.element(toolbar.getByText("Rail feed 1", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("complementary", { name: "Side panel" }))
    .not.toBeInTheDocument();
  await hide.click();
  await expect.element(toolbar.getByText("Rail feed 1", { exact: true })).not.toBeInTheDocument();
  await show.click();
  const breakout = toolbar.element().querySelector("[data-channel-breakout]");
  const controls = toolbar.getByRole("button", { name: "Hide view names" });
  expect(breakout?.getBoundingClientRect().bottom).toBeLessThanOrEqual(
    controls.element().getBoundingClientRect().top,
  );
  await toolbar.getByRole("button", { name: "Rail feed 20", exact: true }).click();
  await expect
    .element(screen.getByRole("button", { name: /^Switch channel:/ }).getByText("Rail feed 20"))
    .toBeVisible();
});

it("marks important Alerts red and returns to a quiet Feed badge when they clear", async () => {
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  const { stack, screen } = await mountApp([threadWithHistory("feed-colors", 1)], 1280);
  await using _app = stack;
  const feed: Channel = {
    ...alertChannel,
    id: "00000000-0000-4000-8000-000000000002" as Channel["id"],
    kind: "feed",
    name: "Updates",
    slug: "updates",
    unacknowledgedAlerts: { urgent: 0, important: 0 },
  };
  const bell = screen.getByRole("button", { name: "Feed", exact: true });
  const mark = () => bell.element().querySelector("[data-view-mark]");
  await list.emit([{ ...alertChannel, unacknowledgedAlerts: { urgent: 0, important: 1 } }, feed]);
  await vi.waitFor(() => expect(mark()?.className).toContain("bg-destructive"));
  await list.emit([feed]);
  await vi.waitFor(() => expect(mark()?.className).toContain("bg-muted-foreground"));
});

it("counts a suppressed unacknowledged post in its channel row without raising the bell", async () => {
  const feed: Channel = {
    id: "00000000-0000-4000-8000-000000000018" as Channel["id"],
    name: "Build reports",
    slug: "build-reports",
    kind: "feed",
    settings: { ...alertChannel.settings, raiseBell: true },
    unreadCount: 0,
    unreadHasIssues: false,
    unacknowledgedCount: 1,
    unacknowledgedAttentionCount: 0,
    latestPostAt: channelTimestamp,
  };
  const post: ChannelPost = {
    id: 1,
    channelId: feed.id,
    title: "Nightly build failed",
    body: "",
    outcome: "fail",
    author: { kind: "system", id: "build" },
    createdAt: channelTimestamp,
    flagged: false,
    acknowledgedAt: null,
    acknowledgedBy: null,
    notificationSuppressed: true,
  };
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({ posts: [post], nextCursor: null }),
  );
  using _dispatch = answerRpc(WS_METHODS.channelsDispatch, () => Effect.void);
  const { stack, screen } = await mountApp([threadWithHistory("suppressed-report", 1)], 1280);
  await using _app = stack;
  await list.emit([feed]);
  await act(() => {
    openInbox();
    useToolSidebarStore.getState().dispatch({ type: "resize", width: 560 });
  });
  const channelList = screen.getByRole("navigation", { name: "Channel list" });
  await expect
    .element(channelList.getByText("1 unacknowledged post", { exact: true }))
    .toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Actions for Nightly build failed" }))
    .toBeVisible();
  const bell = screen.getByRole("button", { name: "Feed", exact: true });
  expect(bell.element().querySelector("[data-view-mark]")).toBeNull();
});

it("retries an older channel page, keeps 250 posts contiguous, and marks read after pruning", async () => {
  const feed: Channel = {
    ...alertChannel,
    id: "00000000-0000-4000-8000-000000000019" as Channel["id"],
    name: "Release history",
    kind: "feed",
    postsRevision: 1,
  };
  const post = (id: number) => ({
    ...alertPost,
    body: "",
    channelId: feed.id,
    id,
    title: `Release post ${id}`,
  });
  let rows = Array.from({ length: 250 }, (_, index) => post(250 - index));
  let shouldFail = true;
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  const read = vi.fn(({ before, limit = 50 }: ChannelPostsInput) => {
    if (before !== undefined && shouldFail) {
      return Effect.fail(new ChannelError({ reason: "storage" }));
    }
    return Effect.sync(() => {
      const eligible = rows.filter((item) => before === undefined || item.id < before);
      const posts = eligible.slice(0, limit);
      return { posts, nextCursor: eligible.length > limit ? posts.at(-1)!.id : null };
    });
  });
  using _posts = answerRpc(WS_METHODS.channelsPosts, read);
  const reads = vi.fn((_input: ChannelDispatchInput) => Effect.void);
  using _dispatch = answerRpc(WS_METHODS.channelsDispatch, reads);
  const { stack, screen } = await mountApp([threadWithHistory("release-history", 1)], 1280);
  await using _app = stack;
  await list.emit([feed]);
  await act(() => openInbox());
  const marked = (postId: number) => ({ type: "channel.mark-read", channelId: feed.id, postId });
  await vi.waitFor(() => expect(reads).toHaveBeenCalledWith(marked(250)));
  const press = async (name: string) => {
    const button = screen.getByRole("button", { name, exact: true });
    await vi.waitFor(() => expect(button.query(), name).not.toBeNull());
    await act(() => (button.element() as HTMLButtonElement).click());
  };
  const viewport = screen.getByLabelText("Channel scrollback").element();
  const ids = () =>
    [...viewport.querySelectorAll<HTMLElement>("[data-channel-post]")].map((row) =>
      Number(row.dataset.channelPost),
    );
  await press("Load older posts");
  await expect
    .element(screen.getByRole("button", { name: "Retry loading older posts" }))
    .toBeInTheDocument();
  shouldFail = false;
  await press("Retry loading older posts");
  await vi.waitFor(() => expect(ids()[0]).toBe(151));
  for (const oldest of [101, 51, 1]) {
    await press("Load older posts");
    await vi.waitFor(() => expect(ids()[0]).toBe(oldest));
  }
  await act(() => {
    viewport.scrollTop = viewport.scrollHeight;
    viewport.dispatchEvent(new Event("scroll"));
  });
  expect(ids()).toEqual(Array.from({ length: 250 }, (_, index) => index + 1));
  read.mockClear();
  rows = [post(251), ...rows];
  await list.emit([{ ...feed, postsRevision: 2 }]);
  await vi.waitFor(() => expect(reads).toHaveBeenCalledWith(marked(251)));
  expect(read).not.toHaveBeenCalledWith(expect.objectContaining({ before: 51 }));
  await act(() => {
    viewport.scrollTop = 0;
    viewport.dispatchEvent(new Event("scroll"));
  });
  await vi.waitFor(() =>
    expect(read).toHaveBeenCalledWith(expect.objectContaining({ before: 51 })),
  );
  await act(() => {
    viewport.scrollTop = viewport.scrollHeight;
    viewport.dispatchEvent(new Event("scroll"));
  });
  rows = [post(252), ...rows.slice(0, 29)];
  await list.emit([{ ...feed, postsRevision: 3 }]);
  await vi.waitFor(() => expect(ids()).toHaveLength(30));
  await vi.waitFor(() => expect(reads).toHaveBeenCalledWith(marked(252)));
  rows = [...Array.from({ length: 60 }, (_, index) => post(312 - index)), ...rows];
  await list.emit([{ ...feed, postsRevision: 4 }]);
  await vi.waitFor(() => expect(reads).toHaveBeenCalledWith(marked(312)));
  expect(ids()).toEqual(Array.from({ length: 50 }, (_, index) => 263 + index));
  expect(screen.getByRole("button", { name: "New posts, back to latest" }).query()).toBeNull();
});

it("keeps the Feed overflow count inline and opens Feed from the Collaboration tool", async () => {
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({ posts: [], nextCursor: null }),
  );
  const { stack, screen } = await mountApp([threadWithHistory("overflow-waiting", 1)], 1280);
  await using _app = stack;
  await list.emit([alertChannel]);
  await act(() => openWaitingView());
  const rail = screen.getByRole("toolbar", { name: "Side panel views" });
  const breakout = rail.element().querySelector("[data-channel-breakout]");
  const available = breakout?.parentElement?.parentElement;
  expect(available).toBeDefined();
  await act(() => {
    available!.style.flex = "none";
    available!.style.height = "36px";
  });
  await expect
    .element(rail.getByRole("button", { name: "Feed", exact: true }))
    .not.toBeInTheDocument();
  await rail.getByRole("button", { name: "More tools" }).click();
  const item = page.getByRole("menuitem", { name: /^Feed/ });
  await expect.element(item.getByText("1", { exact: true })).toBeVisible();
  expect(item.element().querySelector("[data-view-mark]")).toBeNull();
  await item.click();
  await expect.element(screen.getByRole("heading", { name: "Feed", exact: true })).toBeVisible();
});

it("finds Open Feed when the palette searches for channels", async () => {
  const { stack } = await mountApp([threadWithHistory("feed-command", 1)], 1280);
  await using _app = stack;
  await act(() => openCommandPalette());
  await userEvent.fill(page.getByPlaceholder("Search commands..."), ">channels");
  await expect.element(page.getByRole("option", { name: /Open Feed/ })).toBeVisible();
});

it("skips the New line for a just-published post from this Feed", async () => {
  const channel: Channel = {
    ...alertChannel,
    id: "00000000-0000-4000-8000-000000000021" as Channel["id"],
    name: "Release reports",
    slug: "release-reports",
    kind: "feed",
    unreadCount: 0,
    unacknowledgedCount: 0,
    readThroughPostId: null,
    postsRevision: 1,
  };
  let posts: ChannelPost[] = [];
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.sync(() => ({ posts, nextCursor: null })),
  );
  using _dispatch = answerRpc(WS_METHODS.channelsDispatch, () => Effect.void);
  using _publish = answerRpc(WS_METHODS.channelsPost, (input: ChannelPostInput) =>
    Effect.promise(async () => {
      const post: ChannelPost = {
        id: 1,
        channelId: channel.id,
        title: input.title,
        body: input.body ?? "",
        outcome: "none",
        author: { kind: "user", id: "local-user" },
        createdAt: channelTimestamp,
        flagged: false,
        acknowledgedAt: null,
        acknowledgedBy: null,
      };
      posts = [post];
      await list.emit([{ ...channel, postsRevision: 2 }]);
      return post;
    }),
  );
  const { stack, screen } = await mountApp([threadWithHistory("own-feed-post", 1)], 1280);
  await using _app = stack;
  await list.emit([channel]);
  await act(() => openChannels(`${ENVIRONMENT_ID}:${channel.id}`));
  await screen.getByRole("button", { name: "New post", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New post" });
  await dialog.getByRole("textbox", { name: "Title" }).fill("My published report");
  await dialog.getByRole("button", { name: "Publish post" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Actions for My published report" }))
    .toBeVisible();
  await expect.element(dialog).not.toBeInTheDocument();
  const line = screen.getByText("New", { exact: true });
  expect(line.query()).toBeNull();

  posts = [
    { ...posts[0]!, id: 2, title: "Agent report", author: { kind: "agent", id: "build" } },
    ...posts,
  ];
  await list.emit([{ ...channel, postsRevision: 3 }]);
  await expect.element(line).toBeVisible();
  expect(line.element().parentElement?.getAttribute("data-channel-post")).toBe("2");
});

it("formats Feed date dividers like post times across a UTC midnight", async () => {
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({
      posts: [
        { ...alertPost, id: 2, createdAt: "2026-12-09T00:01:00Z" },
        { ...alertPost, id: 1, createdAt: "2026-12-08T23:59:00Z" },
      ],
      nextCursor: null,
    }),
  );
  using _dispatch = answerRpc(WS_METHODS.channelsDispatch, () => Effect.void);
  const previousUtc = useSideToolPreferences.getState().utc;
  using _utc = { [Symbol.dispose]: () => useSideToolPreferences.getState().setUtc(previousUtc) };
  useSideToolPreferences.getState().setUtc(true);
  const { stack, screen } = await mountApp([threadWithHistory("feed-dividers", 1)], 1280);
  await using _app = stack;
  await list.emit([alertChannel]);
  await act(() => openInbox());
  for (const date of ["8 Dec", "9 Dec"]) {
    await expect.element(screen.getByText(date, { exact: true })).toBeVisible();
  }
  const posts = screen.getByRole("region", { name: "Feed" }).element();
  expect([...posts.querySelectorAll("article time")].map((time) => time.textContent)).toEqual([
    "8 Dec 23:59",
    "9 Dec 00:01",
  ]);
});

it("shows Feed excerpt links and media as text until expanded", async () => {
  const channelId = "00000000-0000-4000-8000-000000000022" as Channel["id"];
  const introduction = [
    "A report with **formatted text**.",
    "",
    "The first paragraph explains the result.",
    "",
    "The second paragraph puts the controls below the preview.",
    "",
    "[Open report](https://example.com/report)",
    "![Report chart](https://example.invalid/chart.png)",
    "",
  ].join("\n");
  const body = introduction + "x".repeat(MAX_CHANNEL_BODY_BYTES - introduction.length);
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({ posts: [{ ...alertPost, channelId, body }], nextCursor: null }),
  );
  using _dispatch = answerRpc(WS_METHODS.channelsDispatch, () => Effect.void);
  const { stack, screen } = await mountApp([threadWithHistory("inert-feed-preview", 1)], 1280);
  await using _app = stack;
  await list.emit([{ ...alertChannel, id: channelId }]);
  await act(() => openChannels(`${ENVIRONMENT_ID}:${channelId}`));
  const article = screen.getByRole("region", { name: "Feed" }).getByRole("article");
  const show = article.getByRole("button", { name: "Show full" });
  await expect.element(show).toBeVisible();
  const formattedPreview = article.getByText("formatted text", { exact: true });
  await expect.element(formattedPreview).toBeVisible();
  expect(formattedPreview.element().tagName).toBe("STRONG");
  const preview = formattedPreview.element().closest<HTMLElement>("[inert]");
  expect(preview).not.toBeNull();
  expect(preview?.contains(show.element())).toBe(false);
  expect(preview?.textContent).toContain("Open report");
  expect(preview?.textContent).toContain("Report chart");
  expect(preview?.querySelector("a,button,input,[tabindex]")).toBeNull();
  await expect.element(article.getByText("…", { exact: true })).toBeVisible();
  expect(article.element().textContent).not.toContain("x".repeat(600));

  await show.click();
  expect(article.element().textContent).toContain("x".repeat(600));
  const expandedLink = article.getByRole("link", { name: "Open report" });
  const expandedLoad = article.getByRole("button", { name: "Load image from example.invalid" });
  await expect.element(expandedLink).toBeInTheDocument();
  for (const target of [expandedLink, expandedLoad]) {
    (target.element() as HTMLElement).focus();
    expect(document.activeElement).toBe(target.element());
  }
  expect(expandedLink.element().hasAttribute("href")).toBe(false);
  expect(expandedLink.element().hasAttribute("target")).toBe(false);
  using opened = vi.spyOn(window, "open").mockReturnValue(null);
  await expandedLink.click();
  const dialog = page.getByRole("dialog", { name: "example.com" });
  await expect.element(dialog).toBeVisible();
  expect(dialog.element().textContent).toContain("https://example.com/report");
  expect(opened).not.toHaveBeenCalled();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await expandedLoad.click();
  await expect.element(expandedLoad).not.toBeInTheDocument();

  for (const width of [300, 560]) {
    await act(() => useToolSidebarStore.getState().dispatch({ type: "resize", width }));
    await vi.waitFor(() => {
      const panel = screen.getByRole("complementary", { name: "Side panel" }).element();
      expect(panel.getBoundingClientRect().width).toBeCloseTo(width, 0);
      const feed = screen.getByRole("region", { name: "Feed" }).element();
      expect(feed.scrollWidth).toBeLessThanOrEqual(feed.clientWidth);
    });
  }
  await article.getByRole("button", { name: "Collapse", exact: true }).click();
  await expect.element(show).toBeVisible();
  expect(article.element().textContent).not.toContain("x".repeat(600));
});

it("shows Feed table rows and code lines in excerpts without their controls", async () => {
  const channelId = "00000000-0000-4000-8000-000000000023" as Channel["id"];
  const table = [
    "The nightly report stayed within budget.",
    "",
    "| Service | Cost | Change | Owner |",
    "| --- | ---: | ---: | --- |",
    "| EC2 | $1,526.10 | +2% | platform |",
    "| S3 | $293.88 | -1% | storage |",
    "| CloudFront | $84.07 | +3% | edge |",
    "| Lambda | $12.40 | -3% | platform |",
    "| Other | $2.00 | +1% | shared |",
    "",
    "The next report arrives tomorrow.",
  ].join("\n");
  const build = [
    "The nightly build finished with the following steps:",
    "",
    "```text",
    "Compile sources",
    "Package artifacts",
    "Verify checksums",
    "Upload artifacts",
    "Test deployment",
    "Promote deployment",
    "```",
    "",
    "End of log.",
  ].join("\n");
  using list = answerStream<ChannelList>(WS_METHODS.channelsSubscribe);
  using _posts = answerRpc(WS_METHODS.channelsPosts, () =>
    Effect.succeed({
      posts: [
        { ...alertPost, id: 2, channelId, title: "Nightly build", body: build },
        { ...alertPost, id: 1, channelId, title: "Daily spend", body: table },
      ],
      nextCursor: null,
    }),
  );
  using _dispatch = answerRpc(WS_METHODS.channelsDispatch, () => Effect.void);
  const { stack, screen } = await mountApp(
    [threadWithHistory("structured-feed-excerpts", 1)],
    1280,
  );
  await using _app = stack;
  await list.emit([{ ...alertChannel, id: channelId }]);
  await act(() => openChannels(`${ENVIRONMENT_ID}:${channelId}`));
  const articles = screen.getByRole("region", { name: "Feed" }).getByRole("article");
  const report = articles.filter({ hasText: "Daily spend" });
  const log = articles.filter({ hasText: "Nightly build" });
  await expect.element(report.getByRole("button", { name: "Show full" })).toBeVisible();
  const reportExcerpt = report.element().querySelector<HTMLElement>("[inert]")!;
  const bodyRows = [...reportExcerpt.querySelectorAll("tbody tr")];
  expect(bodyRows.map((row) => row.querySelector("td")?.textContent)).toEqual([
    "EC2",
    "S3",
    "CloudFront",
  ]);
  // A cell wrapped inside its one token has a line box per fragment.
  const lineBoxes = [...reportExcerpt.querySelectorAll("th, td")].map((cell) => {
    const range = document.createRange();
    range.selectNodeContents(cell);
    return [cell.textContent, range.getClientRects().length];
  });
  expect(lineBoxes).toEqual(lineBoxes.map(([text]) => [text, 1]));
  expect(bodyRows[2]!.getBoundingClientRect().bottom).toBeLessThanOrEqual(
    reportExcerpt.getBoundingClientRect().bottom,
  );
  expect(reportExcerpt.querySelector("button")).toBeNull();
  const logExcerpt = log.element().querySelector<HTMLElement>("[inert]")!;
  const code = logExcerpt.querySelector("pre")!;
  expect(code.textContent).toContain("Compile sources\nPackage artifacts\nVerify checksums");
  expect(code.getBoundingClientRect().bottom).toBeLessThanOrEqual(
    logExcerpt.getBoundingClientRect().bottom,
  );
  expect(logExcerpt.querySelector("button")).toBeNull();

  await log.getByRole("button", { name: "Show full" }).click();
  await expect.element(log.getByRole("button", { name: "Copy code" })).toBeInTheDocument();
  await expect.element(log.getByText(/Promote deployment/)).toBeInTheDocument();
});
