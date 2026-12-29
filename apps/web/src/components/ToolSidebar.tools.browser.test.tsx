import { BROWSER_SURFACE_Z_INDEX } from "../browser/browserSurfaceStore";
import {
  AuthDiagnosticsReadScope,
  AuthStandardClientScopes,
  EnvironmentId,
  ThreadId,
  WS_METHODS,
  type ThreadRecordEntry,
  type ThreadRecordReviseInput,
  type ThreadWorkspace,
  type ThroughputSummary,
} from "@weave/contracts";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { openCommandPalette } from "~/commandPaletteBus";
import { openInbox } from "./inbox/openInbox";
import { useThreadContextSidebarStore } from "~/threadContextSidebarStore";
import { useToolSidebarStore } from "~/toolSidebarStore";
import { defaultToolGroups, toolOrderOf, type ToolGroup } from "./ToolSidebar.logic";
import { SIDE_AREA_SETTLE_MS } from "./ToolSidebar";
import { startMainAppLocationTracking } from "./sidebar/mainAppLocation";
import {
  ENVIRONMENT_ID,
  answerRpc,
  emitThreadShell,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../test/fakeEnvironment";
import { act, fakeTimers } from "../../test/render";
import { useComposerDraftStore } from "../composerDraftStore";
import { showContextOverrides } from "../../test/contextOverrides";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { mountApp, THREAD_VIEWS_SHORTCUT, emptyWorkspace, widthOf } from "./ToolSidebar.testkit";

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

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

it("opens Collaboration on all threads only when just other threads have something waiting", async () => {
  const quiet = threadWithHistory("opens-quiet", 1);
  const asking: FakeThread = {
    ...threadWithHistory("opens-asking", 1),
    shell: {
      waitingCounts: { question: 1, task: 0 },
      waiting: [
        { kind: "question", ref: "Q4", key: "q4", title: "Keep the retry cap?", state: "open" },
      ],
    },
  };
  const { stack, screen } = await mountApp([quiet, asking], 1280);
  await using _app = stack;
  const rail = screen
    .getByRole("toolbar", { name: "Side panel views" })
    .getByRole("button", { name: "Collaboration", exact: true });
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  const elsewhere = panel.getByRole("button", { name: /^Q4 Keep the retry cap/ });
  await expect.element(rail.getByText("1", { exact: true })).toBeVisible();
  await rail.click();
  await expect.element(elsewhere).toBeVisible();

  // Something waits here now, and the list opens on this thread again.
  await rail.click();
  await emitThreadShell({
    ...quiet,
    shell: {
      waitingCounts: { question: 0, task: 1 },
      waiting: [{ kind: "task", ref: "T1", key: "t1", title: "Rotate the key", state: "open" }],
    },
  });
  await expect.element(rail.getByText("2", { exact: true })).toBeVisible();
  await rail.click();
  await expect.element(panel.getByRole("tab", { name: /^Tasks/ })).toBeVisible();
  await expect.element(elsewhere).not.toBeInTheDocument();
});

it.each(["2j", "j", "k", "n"])(
  "hands Collaboration's keys to its list as the panel opens, not to the message box (%s)",
  async (keys) => {
    const thread = threadWithHistory("opens-with-keys", 1);
    const asking: FakeThread = {
      ...thread,
      shell: {
        waitingCounts: { question: 1, task: 0 },
        waiting: [
          { kind: "question", ref: "Q4", key: "q4", title: "Keep the retry cap?", state: "open" },
        ],
      },
    };
    const { stack, screen } = await mountApp([asking], 1280);
    await using _app = stack;
    const box = screen.getByTestId("composer-editor");
    await expect.element(box).toBeVisible();
    const empty = box.element().textContent;
    await screen
      .getByRole("toolbar", { name: "Side panel views" })
      .getByRole("button", { name: "Collaboration", exact: true })
      .click();
    const row = screen
      .getByRole("complementary", { name: "Side panel" })
      .getByRole("button", { name: /^Q4 Keep the retry cap/ });
    await expect.element(row).toBeVisible();
    await userEvent.keyboard(keys);
    await expect.element(row).toHaveAttribute("aria-expanded", "true");
    expect(box.element().textContent).toBe(empty);
  },
);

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
