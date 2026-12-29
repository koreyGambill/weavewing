import { useSideToolPreferences } from "./SideToolFrame";
import {
  MessageId,
  ThreadId,
  ThreadWorkspaceError,
  WS_METHODS,
  type ThreadWorkspace,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { useThreadContextSidebarStore } from "~/threadContextSidebarStore";
import { useToolSidebarStore } from "~/toolSidebarStore";
import {
  ENVIRONMENT_ID,
  answerRpc,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../test/fakeEnvironment";
import { act } from "../../test/render";
import { useComposerDraftStore } from "../composerDraftStore";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { useRightPanelStore } from "~/rightPanelStore";
import { readSelectedThreadRef } from "~/threadContextSidebar";
import { mountApp, THREAD_VIEWS_SHORTCUT, emptyWorkspace } from "./ToolSidebar.testkit";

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

it("lists a thread's tickets in Library while the tracker is still being asked about them", async () => {
  const history = threadWithHistory("library-links-pending", 1);
  const thread = {
    ...history,
    items: history.items.map((item) =>
      item.type === "assistant_message" ? { ...item, text: "BW-77 is related." } : item,
    ),
  };
  const release = Deferred.makeUnsafe<void>();
  using _workspace = answerRpc(WS_METHODS.threadWorkspaceGet, (input: { threadId: ThreadId }) =>
    Effect.succeed({
      ...emptyWorkspace,
      threadId: input.threadId,
      items: linkedChecklist(thread, [
        {
          type: "ticket",
          target: "BW-1",
          state: "unknown",
          label: "Remembered title",
          title: "Remembered title",
        },
      ]).items,
    } satisfies ThreadWorkspace),
  );
  using _list = answerRpc(WS_METHODS.threadListRead, () =>
    Deferred.await(release).pipe(
      Effect.as([
        linkedChecklist(thread, [
          {
            type: "ticket",
            target: "BW-1",
            state: "closed",
            label: "Shipped",
            title: "Sample ticket",
          },
        ]),
      ]),
    ),
  );
  const { stack, screen } = await mountApp([thread], 1280);
  await using _app = stack;
  await act(() =>
    useThreadContextSidebarStore.getState().show("links", { section: "links:links" }),
  );
  const library = screen.getByRole("region", { name: "Library", exact: true });
  await expect.element(library.getByText("BW-1", { exact: true })).toBeVisible();
  await expect.element(library.getByText("BW-77", { exact: true })).toBeVisible();
  // Only the checklist's own ticket is looked up; a mentioned one never gets a state.
  const row = (key: string) => library.getByRole("row", { name: new RegExp(`^${key}\\b`) });
  await expect.element(row("BW-1").getByText("Checking…")).toBeVisible();
  await expect.element(row("BW-1").getByText("Remembered title")).toBeVisible();
  await expect.element(row("BW-77").getByText("Unavailable")).toBeVisible();
  Deferred.doneUnsafe(release, Effect.void);
  await expect.element(library.getByText("Shipped")).toBeVisible();
  await expect.element(library.getByText("Sample ticket")).toBeVisible();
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
