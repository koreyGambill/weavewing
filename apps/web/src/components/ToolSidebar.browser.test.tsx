import { ThreadId, WS_METHODS, type WaitingItemSummary } from "@weave/contracts";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { useDropdownTerminalStore } from "~/dropdownTerminalStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { threadListRead } from "~/state/threadWorkspace";
import { openInbox } from "./inbox/openInbox";
import { useThreadContextSidebarStore } from "~/threadContextSidebarStore";
import { useToolSidebarStore } from "~/toolSidebarStore";
import { DETAILS_PARTS, type SideAreaAction } from "./ToolSidebar.logic";
import { SIDE_AREA_SETTLE_MS } from "./ToolSidebar";
import {
  ENVIRONMENT_ID,
  acknowledgePendingCommand,
  answerRpc,
  dispatchedCommands,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { act, fakeTimers, render } from "../../test/render";
import { pullRequestWorkPanelRef } from "./pullRequest/pullRequestWorkScope.logic";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  PULL_REQUESTS_PANEL_REF,
  selectSelectedRightPanelSurface,
  useRightPanelStore,
} from "~/rightPanelStore";
import { ThreadReviewsButton } from "./reviews/ThreadReviewsButton";
import { WaitingItemsList } from "./waiting/WaitingItemsList";
import { groupWaitingItems } from "./waiting/waitingStrip.logic";
import {
  mountApp,
  THREAD_VIEWS_SHORTCUT,
  waitingThread,
  emptyWorkspace,
  widthOf,
} from "./ToolSidebar.testkit";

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
        startDefaultPlace: async (options?: { readonly unasked?: boolean }) => {
          await navigate({
            to: "/$environmentId/$threadId",
            params: { environmentId, threadId: "direct" },
            replace: options?.unasked ?? false,
          });
          return true;
        },
      };
    },
  };
});

// Counts the renders a parent causes; the list's own state and data updates do not reach the wrapper.
const libraryRenders = vi.hoisted(() => ({ count: 0 }));
vi.mock(import("./library/LibraryList"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    LibraryList: (props: Parameters<typeof actual.LibraryList>[0]) => {
      libraryRenders.count += 1;
      return <actual.LibraryList {...props} />;
    },
  };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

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

it("drags as far as the content keeps its room, and remembers the width for a wide window", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("wide-panel", 1)], 1900);
  await using _app = stack;
  await userEvent.click(
    screen
      .getByRole("toolbar", { name: "Side panel views" })
      .getByRole("button", { name: "Channels", exact: true }),
  );
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expect.element(panel).toBeVisible();
  const shown = () => Math.round(panel.element().getBoundingClientRect().width);
  const edge = screen.getByRole("button", { name: "Resize side panel" });
  const drag = (by: number) => {
    const { left, top } = edge.element().getBoundingClientRect();
    for (const [type, x] of [
      ["pointerdown", left],
      ["pointermove", left - by],
      ["pointerup", left - by],
    ] as const)
      edge.element().dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          button: 0,
          buttons: 1,
          clientX: x,
          clientY: top + 200,
          isPrimary: true,
          pointerId: 1,
        }),
      );
  };
  await act(() => drag(800));
  await vi.waitFor(() => expect(shown()).toBe(1100));

  await act(() => drag(2000));
  const layout = document.querySelector("[data-tool-sidebar-layout]")!;
  await vi.waitFor(() => expect(shown()).toBeGreaterThan(1100));
  const widest = shown();
  expect(panel.element().getBoundingClientRect().left).toBeCloseTo(
    layout.getBoundingClientRect().left + 320,
    0,
  );
  // At the limit, a key stores no more than what shows, so the way back answers at once.
  edge.element().focus();
  await userEvent.keyboard("{ArrowLeft}");
  expect(useToolSidebarStore.getState().width).toBe(widest);
  await userEvent.keyboard("{ArrowRight}");
  await vi.waitFor(() => expect(shown()).toBe(widest - 20));

  await page.viewport(1100, 800);
  await vi.waitFor(() => expect(shown()).toBeLessThan(800));
  // A click on the edge is no drag, so it keeps the width meant for the wide window.
  await act(() => drag(0));
  await page.viewport(1900, 800);
  await act(async () => useToolSidebarStore.persist.rehydrate());
  await vi.waitFor(() => expect(shown()).toBe(widest - 20));
});

it("fills the workspace height and allows sending from the exposed composer while pinned", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("send-with-panel", 1)], 1280);
  await using _app = stack;
  const toolbar = screen.getByRole("toolbar", { name: "Side panel views" });
  const inbox = toolbar.getByRole("button", { name: "Channels", exact: true });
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
  await screen.getByRole("button", { name: "Channels", exact: true }).click();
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
  const filter = panel.getByRole("searchbox", { name: "Search the Library" });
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

it("renders the Library once when the panel opens and not again when it resizes", async () => {
  const { stack, screen } = await mountApp([threadWithHistory("links-renders", 2)], 1280);
  await using _app = stack;
  libraryRenders.count = 0;
  await userEvent.click(
    screen
      .getByRole("toolbar", { name: "Side panel views" })
      .getByRole("button", { name: "Library", exact: true }),
  );
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expect.element(panel.getByRole("region", { name: "Library" })).toBeVisible();
  expect(libraryRenders.count).toBe(1);
  await act(() => useToolSidebarStore.getState().dispatch({ type: "resize", width: 420 }));
  await vi.waitFor(() => expect(panel.element().getBoundingClientRect().width).toBe(420));
  expect(libraryRenders.count).toBe(1);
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
    arrival: null,
  });
  await act(() => router.navigate({ to: `/${ENVIRONMENT_ID}/${here.id}` }));
  await expect
    .element(page.getByRole("complementary", { name: "Side panel" }))
    .not.toBeInTheDocument();
});

const waitingTask: ReadonlyArray<WaitingItemSummary> = [
  { kind: "task", ref: "T1", key: "task-1", title: "Rotate the webhook secret", state: "open" },
];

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
  "closes the phone drawer and focuses Channels with an existing panel: %s",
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
    await expect.element(page.getByRole("button", { name: /^View: Channels/ })).toHaveFocus();
  },
);
