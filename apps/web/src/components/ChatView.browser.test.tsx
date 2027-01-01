import { createMemoryHistory } from "@tanstack/react-router";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@weave/client-runtime/environment";
import {
  ComposerContextId,
  DEFAULT_MODEL,
  EnvironmentId,
  type ArtifactAnswerContextRecord,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  type OrchestrationV2Subagent,
  type ScopedThreadRef,
  type ThreadQuestion,
  type ThreadWorkspace,
  CommandId,
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2ThreadLaunchError,
  OrchestrationV2GetShellSnapshotError,
  RunId,
  ThreadId,
  WS_METHODS,
  ThreadWorkspaceError,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import { threadQuestionAnswerRecord } from "@weave/client-runtime/state/thread-questions";
import { waitingItemDiscussRecord } from "@weave/client-runtime/state/waiting-item-references";
import { unavailableComposerContextReferences } from "@weave/shared/composerContextReferences";
import { formatInlineContextReference } from "~/lib/composerContextReferences";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { openChangeThreadFolder } from "~/components/chat/changeThreadFolderDialogState";
import { AppRoot } from "~/AppRoot";
import appCss from "~/index.css?inline";
// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
// The diff panel loads lazily too, and its first transform has timed out the first test to open it.
import "~/components/DiffPanel";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { selectThreadDiffPanelSelection, useDiffPanelStore } from "~/diffPanelStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { environmentContextRecord, pageAnswerContextRecord } from "~/lib/composerContextRecords";
import { startWorkspaceFocus } from "~/lib/workspaceFocus";
import { usePromptStashStore } from "~/promptStashStore";
import { buildFileReviewComment } from "~/reviewCommentContext";
import { selectThreadTileLayout, useRightPanelStore } from "~/rightPanelStore";
import { CONVERSATION_TAB_ID, getTileGroups } from "~/threadTileLayout";
import { ALL_THREADS_SCOPE, setPanelThreadScope } from "../panelThreadScope";
import { useToolSidebarStore } from "../toolSidebarStore";
import { getRouter } from "~/router";
import { readEnvironmentProviders } from "~/state/environments";
import {
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerAssetUrls,
  answerRpc,
  assistantItem,
  dispatchedCommands,
  emitThreadEvent,
  hasPendingAssetUrl,
  installFakeEnvironment,
  acknowledgePendingCommand,
  emitThreadShell,
  rejectPendingCommand,
  threadWithHistory,
  threadWithQuestion,
  setFakeProviders,
  setFakeServerSettings,
  type FakeDriver,
  type FakeThread,
  wasUnknownThreadRead,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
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

const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  ),
  (char) => char.charCodeAt(0),
);

/** Accepts every attachment upload without sending its bytes, until disposed. */
function acceptAttachmentUploads(): Disposable {
  const mint = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
    Effect.succeed({ attachmentId: "upload-1", relativeUrl: "/upload", expiresAt: 0 }),
  );
  // Sending verifies each ready upload still exists on the server.
  const verify = answerRpc(WS_METHODS.assetsCreateUrl, () =>
    Effect.succeed({ relativeUrl: "/upload-1", expiresAt: 0 }),
  );
  const status = vi.spyOn(XMLHttpRequest.prototype, "status", "get").mockReturnValue(200);
  const send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(function (
    this: XMLHttpRequest,
  ) {
    queueMicrotask(() => this.dispatchEvent(new ProgressEvent("load")));
  });
  return {
    [Symbol.dispose]: () => {
      send.mockRestore();
      status.mockRestore();
      mint[Symbol.dispose]();
      verify[Symbol.dispose]();
    },
  };
}

/** Holds every call to `method` until `release`, then ends it with `end`, until disposed. */
function holdRpc<Input>(method: string, end: Effect.Effect<never, Error>) {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let onCall = (_input: Input) => {};
  const called = new Promise<Input>((resolve) => {
    onCall = resolve;
  });
  const calls: Input[] = [];
  const answer = answerRpc(method, (input: Input) => {
    calls.push(input);
    onCall(input);
    return Effect.promise(() => held).pipe(Effect.andThen(end));
  });
  return {
    calls,
    called,
    release,
    [Symbol.dispose]: () => answer[Symbol.dispose](),
  };
}

it("shows the archived suffix inline and the full history when opened on its own", async () => {
  // A restored panel can cover the archive button at the default viewport width.
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  const source = threadWithHistory("rewind-main", 2);
  const archive = {
    ...threadWithHistory("rewind-archive", 1),
    sideChatOf: source.id,
    contextArchive: { fromRunOrdinal: 1, throughRunOrdinal: 2, splitAfterRunOrdinal: 1 },
    inheritedItems: source.items,
  };
  using _environment = installFakeEnvironment([
    { ...source, items: source.items.slice(0, 2) },
    archive,
  ]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${source.id}`] }),
  );
  await router.load();
  await using _app = await render(
    <>
      <style>{appCss}</style>
      <AppRoot router={router} />
    </>,
    { router: false },
  );

  const prefix = "Answer 0 for rewind-main.";
  const suffix = "Answer 1 for rewind-main.";
  await expect.element(page.getByText(prefix, { exact: false })).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Earlier conversation", exact: true }));
  const paneSelector = `[data-side-chat-pane="${archive.id}"]`;
  await vi.waitFor(() => expect(document.querySelector(paneSelector)).not.toBeNull());
  const pane = page.elementLocator(document.querySelector(paneSelector)!);
  await expect.element(pane.getByText(suffix, { exact: false })).toBeVisible();
  await expect
    .element(pane.getByText("Answer 0 for rewind-archive.", { exact: false }))
    .toBeVisible();
  await expect.element(pane.getByText(prefix, { exact: false })).not.toBeInTheDocument();
  const canvas = document.querySelector<HTMLElement>(
    `${paneSelector} [data-inline-side-chat-canvas]`,
  )!;
  await vi.waitFor(() => expect(canvas.clientHeight).toBeGreaterThan(0));
  // Expanded quick looks can rise above the inline chat into the parent conversation.
  const column = canvas.closest<HTMLElement>("[data-chat-column]")!;
  expect(getComputedStyle(column).overflowY).toBe("visible");
  expect(getComputedStyle(column.parentElement!).overflowY).toBe("visible");
  await userEvent.click(pane.getByRole("button", { name: "Open full chat" }));
  await vi.waitFor(() => expect(document.querySelector(paneSelector)).toBeNull());
  await expect.element(page.getByText(prefix, { exact: false })).toBeVisible();
  await expect.element(page.getByText(suffix, { exact: false })).toBeVisible();
});

it("renders a related thread with saved panels as a single workspace tab", async () => {
  const host = threadWithHistory("related-host", 1);
  const fork = threadWithHistory("related-fork", 1);
  const sideChat = { ...threadWithHistory("related-side-chat", 1), sideChatOf: fork.id };
  using _environment = installFakeEnvironment([host, fork, sideChat]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const hostRef = scopeThreadRef(ENVIRONMENT_ID, host.id);
  const forkRef = scopeThreadRef(ENVIRONMENT_ID, fork.id);
  using panels = new DisposableStack();
  panels.defer(() => {
    const store = useRightPanelStore.getState();
    store.removeThread(hostRef);
    store.removeThread(forkRef);
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${host.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await act(() => {
    const store = useRightPanelStore.getState();
    store.openSideChat(forkRef, sideChat.id);
    store.openRelatedThread(hostRef, forkRef, "fork", fork.title);
  });
  const pane = await vi.waitFor(() => {
    const related = document.querySelector("[data-related-thread-pane]");
    expect(related?.querySelector("[data-thread-tiling], [data-chat-composer-stack]")).toBeTruthy();
    return related!;
  });
  expect(pane.querySelector("[data-thread-tiling]")).toBeNull();
  expect(document.querySelectorAll("[data-thread-tiling]")).toHaveLength(1);
});

it.each([
  ["subagent", "tile-2", 2, 1],
  ["subagent", "focused", 1, 0],
  ["thread", "tile-2", 2, 1],
] as const)(
  "a thread link in a message opens a %s where the %s link setting says, keeping the chat",
  async (relation, linkTileDestination, groupCount, targetGroup) => {
    const lead = threadWithHistory("link-lead", 1);
    const child = {
      ...threadWithHistory("link-child", 1),
      ...(relation === "subagent" ? { subagentOf: lead.id } : {}),
    };
    const runId = RunId.make("link-lead-run-0");
    const linked = {
      ...lead,
      items: [
        ...lead.items,
        assistantItem(
          lead.id,
          runId,
          "link-lead-delegated",
          2,
          `Delegated [the child](weave-thread://v2/${ENVIRONMENT_ID}/${child.id}).`,
        ),
      ],
    };
    using _environment = installFakeEnvironment([linked, child]);
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      linkTileDestination,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const leadRef = scopeThreadRef(ENVIRONMENT_ID, lead.id);
    using _panels = { [Symbol.dispose]: () => useRightPanelStore.getState().removeThread(leadRef) };
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${lead.id}`] }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false });

    // A plain click puts only the chat's own helpers beside it.
    const link = page.getByRole("link", { name: `Thread, ${child.title}` });
    await link.click(relation === "subagent" ? {} : { modifiers: ["Alt"] });

    const tabId = `related-thread:${scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, child.id))}`;
    await vi.waitFor(() => {
      const panels = useRightPanelStore.getState().byThreadKey;
      const groups = getTileGroups(selectThreadTileLayout(panels, leadRef));
      expect(groups).toHaveLength(groupCount);
      expect(groups[targetGroup]?.tabs).toContain(tabId);
    });
    expect(
      useRightPanelStore
        .getState()
        .byThreadKey[scopedThreadKey(leadRef)]?.surfaces.find((surface) => surface.id === tabId),
    ).toMatchObject({ relation });
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${lead.id}`);
    await expect
      .element(page.getByText("Answer 0 for link-child.", { exact: false }))
      .toBeVisible();
  },
);

it.each(["tile", "side area"] as const)(
  "a delegate in the Links tool shown in a %s opens once in a tile, keeping the chat",
  async (toolHost) => {
    useToolSidebarStore.setState({ open: false, pinned: false, locked: null, maximized: false });
    const lead = threadWithHistory("links-lead", 1);
    const child = { ...threadWithHistory("links-child", 1), subagentOf: lead.id };
    using _environment = installFakeEnvironment([lead, child]);
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      linkTileDestination: "tile-2",
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const leadRef = scopeThreadRef(ENVIRONMENT_ID, lead.id);
    using cleanup = new DisposableStack();
    cleanup.defer(() => useRightPanelStore.getState().removeThread(leadRef));
    cleanup.defer(() =>
      useToolSidebarStore.setState({ open: false, pinned: false, locked: null, maximized: false }),
    );
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${lead.id}`] }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false });
    await expect
      .element(page.getByText("Answer 0 for links-lead.", { exact: false }))
      .toBeVisible();

    await act(() =>
      toolHost === "tile"
        ? useRightPanelStore.getState().openView(leadRef, "links", null, "tile-2")
        : useToolSidebarStore.getState().dispatch({ type: "show", view: "links" }),
    );
    const tool = toolHost === "tile" ? '[data-view-tile="links"]' : "[data-side-area]";
    const link = page
      .elementLocator(
        await vi.waitFor(() => {
          const element = document.querySelector(tool);
          const links = [...(element?.querySelectorAll("a") ?? [])];
          expect(links.map(({ textContent }) => textContent)).toContain(child.title);
          return element!;
        }),
      )
      .getByRole("link", { name: child.title, exact: true });
    await link.click();
    // The delegate opens in the Links tool's tile group, or closes the side area's narrow sheet to
    // show it, so show the tool again to click it twice.
    await act(() =>
      toolHost === "tile"
        ? useRightPanelStore.getState().openView(leadRef, "links", null, "tile-2")
        : useToolSidebarStore.getState().dispatch({ type: "show", view: "links" }),
    );
    await link.click();

    const tabId = `related-thread:${scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, child.id))}`;
    await vi.waitFor(() => {
      const panels = useRightPanelStore.getState().byThreadKey;
      const tabs = getTileGroups(selectThreadTileLayout(panels, leadRef)).flatMap(
        (group) => group.tabs,
      );
      expect(tabs.filter((tab) => tab === tabId)).toHaveLength(1);
      expect(tabs).toContain(CONVERSATION_TAB_ID);
      expect(
        panels[scopedThreadKey(leadRef)]?.surfaces.find((surface) => surface.id === tabId),
      ).toMatchObject({ relation: "subagent", title: child.title });
    });
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${lead.id}`);
    await expect
      .element(page.getByText("Answer 0 for links-child.", { exact: false }))
      .toBeVisible();
  },
);

/** Renders `lead` with the Links tool open in the side area, returning a locator for its links. */
async function renderLinksInSideArea(lead: FakeThread, cleanup: DisposableStack) {
  const leadRef = scopeThreadRef(ENVIRONMENT_ID, lead.id);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    linkTileDestination: "tile-2",
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  useToolSidebarStore.setState({ open: false, pinned: false, locked: null, maximized: false });
  cleanup.defer(() => useRightPanelStore.getState().removeThread(leadRef));
  cleanup.defer(() =>
    useToolSidebarStore.setState({ open: false, pinned: false, locked: null, maximized: false }),
  );
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${lead.id}`] }),
  );
  await router.load();
  const app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByText(`Answer 0 for ${lead.id}.`, { exact: false })).toBeVisible();
  const showLinks = () =>
    act(() => useToolSidebarStore.getState().dispatch({ type: "show", view: "links" }));
  await showLinks();
  return { app, router, leadRef, showLinks };
}

function delegatedTask(lead: FakeThread, childThreadId: ThreadId, title: string) {
  const now = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
  return {
    id: NodeId.make(`${childThreadId}-task`),
    threadId: lead.id,
    runId: null,
    parentNodeId: NodeId.make(`${childThreadId}-parent`),
    origin: "app_owned",
    createdBy: "agent",
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerThreadId: null,
    childThreadId,
    nativeTaskRef: null,
    prompt: title,
    title,
    model: null,
    status: "idle",
    result: null,
    startedAt: now,
    completedAt: null,
    updatedAt: now,
  } satisfies OrchestrationV2Subagent;
}

it.each([
  ["a maximized wide", 1280, true, true],
  ["an ordinary wide", 1280, false, true],
  ["a pinned narrow", 700, false, false],
] as const)(
  "a delegate opened from %s side area shows its tile on every click",
  async (_label, width, maximized, staysOpen) => {
    await using viewport = new AsyncDisposableStack();
    const initialSize = { width: window.innerWidth, height: window.innerHeight };
    viewport.defer(() => page.viewport(initialSize.width, initialSize.height));
    await page.viewport(width, 800);
    const lead = threadWithHistory("room-lead", 1);
    const child = { ...threadWithHistory("room-child", 1), subagentOf: lead.id };
    using _environment = installFakeEnvironment([lead, child]);
    using cleanup = new DisposableStack();
    const { app, router, leadRef, showLinks } = await renderLinksInSideArea(lead, cleanup);
    await using _app = app;
    using _focus = { [Symbol.dispose]: startWorkspaceFocus() };
    const pinned = width < 981;
    const tabId = `related-thread:${scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, child.id))}`;

    // Stands in for the control that opened the sheet, which closing it hands focus back to.
    const opener = document.body.appendChild(document.createElement("button"));
    cleanup.defer(() => opener.remove());
    for (let click = 0; click < 2; click++) {
      if (!staysOpen) {
        await act(() => useToolSidebarStore.getState().dispatch({ type: "close" }));
        opener.focus();
        await showLinks();
      }
      await act(() =>
        useToolSidebarStore.setState({
          pinned,
          maximized,
        }),
      );
      await page
        .elementLocator(document.querySelector("[data-side-area]")!)
        .getByRole("link", { name: child.title, exact: true })
        .click();
      await vi.waitFor(() => {
        const sideArea = useToolSidebarStore.getState();
        expect(sideArea).toMatchObject({ open: staysOpen, maximized: false, pinned });
        const tabs = getTileGroups(
          selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, leadRef),
        ).flatMap((group) => group.tabs);
        expect(tabs.filter((tab) => tab === tabId)).toHaveLength(1);
        // A closed sheet leaves focus on the tile it uncovered, not on what opened the sheet.
        if (!staysOpen)
          expect(
            document.activeElement?.closest(`[data-tile-content="${CSS.escape(tabId)}"]`),
          ).toBeTruthy();
      });
    }
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${lead.id}`);
  },
);

/** Answers stored-title lookups from `titles`, which, like the database, lacks deleted threads. */
function answerThreadTitles(titles: Readonly<Record<string, string>>) {
  return answerRpc(
    ORCHESTRATION_V2_WS_METHODS.getThreadTitles,
    (input: { readonly threadIds: ReadonlyArray<string> }) =>
      Effect.succeed(
        Object.fromEntries(input.threadIds.flatMap((id) => (titles[id] ? [[id, titles[id]]] : []))),
      ),
  );
}

/** A thread whose presence makes the fake server serve thread families and omit idle children. */
const settledThread = () =>
  ({ ...threadWithHistory("families-settled", 1), olderSettled: true }) as const;

const relatedThreadSurfaces = (leadRef: ScopedThreadRef) =>
  useRightPanelStore
    .getState()
    .byThreadKey[scopedThreadKey(leadRef)]?.surfaces.filter(
      (surface) => surface.kind === "related-thread",
    ) ?? [];

it.each([
  ["omits idle children from its shell", true],
  ["lists every live thread", false],
] as const)(
  "a deleted delegate in the side area's Links tool says it is gone on a server that %s",
  async (_label, families) => {
    const lead = threadWithHistory("gone-lead", 1);
    using _environment = installFakeEnvironment(families ? [lead, settledThread()] : [lead]);
    using _titles = answerThreadTitles({});
    using cleanup = new DisposableStack();
    const { app, leadRef } = await renderLinksInSideArea(lead, cleanup);
    await using _app = app;
    await act(() =>
      emitThreadEvent(lead.id, {
        type: "subagent.updated",
        payload: delegatedTask(lead, ThreadId.make("gone-child"), "Deleted delegate"),
      }),
    );

    await page
      .elementLocator(document.querySelector("[data-side-area]")!)
      .getByRole("link", { name: "Deleted delegate", exact: true })
      .click();

    await expect.element(page.getByText("This thread is no longer available")).toBeVisible();
    expect(relatedThreadSurfaces(leadRef)).toEqual([]);
  },
);

it("an idle delegate the shell leaves out opens from the side area as its subagent task", async () => {
  const lead = threadWithHistory("omitted-lead", 1);
  using _environment = installFakeEnvironment([lead, settledThread()]);
  const childRef = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("omitted-child"));
  using _titles = answerThreadTitles({ [childRef.threadId]: "Child's own title" });
  using cleanup = new DisposableStack();
  const { app, leadRef } = await renderLinksInSideArea(lead, cleanup);
  await using _app = app;
  await act(() =>
    emitThreadEvent(lead.id, {
      type: "subagent.updated",
      payload: delegatedTask(lead, childRef.threadId, "Review the parser"),
    }),
  );

  await page
    .elementLocator(document.querySelector("[data-side-area]")!)
    .getByRole("link", { name: "Review the parser", exact: true })
    .click();

  const tabId = `related-thread:${scopedThreadKey(childRef)}`;
  await vi.waitFor(() =>
    expect(
      useRightPanelStore
        .getState()
        .byThreadKey[scopedThreadKey(leadRef)]?.surfaces.find((surface) => surface.id === tabId),
    ).toMatchObject({ relation: "subagent", title: "Review the parser" }),
  );
  await expect
    .element(page.getByText("This thread is no longer available"))
    .not.toBeInTheDocument();
});

it.each([
  ["stores it", true],
  ["cannot be asked", false],
] as const)(
  "a delegate missing from the live shell opens in a tile when its environment %s",
  async (_label, answers) => {
    const lead = threadWithHistory("archived-lead", 1);
    using _environment = installFakeEnvironment([lead]);
    const childRef = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("archived-child"));
    using _titles = answers
      ? answerThreadTitles({ [childRef.threadId]: "Archived parser work" })
      : answerRpc(ORCHESTRATION_V2_WS_METHODS.getThreadTitles, () =>
          Effect.fail(new OrchestrationV2GetShellSnapshotError({ message: "Connection lost" })),
        );
    using cleanup = new DisposableStack();
    const { app, leadRef } = await renderLinksInSideArea(lead, cleanup);
    await using _app = app;
    // A task without a title leaves the thread's stored title to name its tab.
    await act(() =>
      emitThreadEvent(lead.id, {
        type: "subagent.updated",
        payload: { ...delegatedTask(lead, childRef.threadId, "unused"), title: null },
      }),
    );

    await page
      .elementLocator(document.querySelector("[data-side-area]")!)
      .getByRole("link", { name: "Delegated task", exact: true })
      .click();

    // This server lists every live thread, so the opener first waits a second for a late shell.
    await vi.waitFor(
      () =>
        expect(relatedThreadSurfaces(leadRef)).toEqual([
          expect.objectContaining({
            threadRef: childRef,
            relation: "subagent",
            title: answers ? "Archived parser work" : "Delegated task",
          }),
        ]),
      { timeout: 3_000 },
    );
    expect(document.body.textContent).not.toContain("This thread is no longer available");
  },
);

it("a stored-title lookup answering after the user leaves the thread opens nothing", async () => {
  const lead = threadWithHistory("late-lead", 1);
  const other = threadWithHistory("late-other", 1);
  using _environment = installFakeEnvironment([lead, other, settledThread()]);
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  using _titles = answerRpc(ORCHESTRATION_V2_WS_METHODS.getThreadTitles, () =>
    Effect.promise(() => answered).pipe(Effect.as({ "late-child": "Late child" })),
  );
  using cleanup = new DisposableStack();
  const { app, router, leadRef } = await renderLinksInSideArea(lead, cleanup);
  await using _app = app;
  await act(() =>
    emitThreadEvent(lead.id, {
      type: "subagent.updated",
      payload: delegatedTask(lead, ThreadId.make("late-child"), "Late delegate"),
    }),
  );

  await page
    .elementLocator(document.querySelector("[data-side-area]")!)
    .getByRole("link", { name: "Late delegate", exact: true })
    .click();
  await act(() =>
    router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ENVIRONMENT_ID, threadId: other.id },
    }),
  );
  await expect.element(page.getByText("Answer 0 for late-other.", { exact: false })).toBeVisible();
  await act(async () => {
    answer();
    await answered;
  });

  expect(relatedThreadSurfaces(leadRef)).toEqual([]);
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${other.id}`);
});

it("leaves the old thread's folder dialog behind for a draft, and asks nothing about the draft", async () => {
  const thread = threadWithHistory("thread-before-draft", 1);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-after-thread");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-not-created"),
    });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByText("Answer 0 for thread-before-draft.")).toBeVisible();
  await act(() => openChangeThreadFolder(scopeThreadRef(ENVIRONMENT_ID, thread.id)));
  const dialog = page.getByRole("dialog", { name: "Change folder" });
  await expect.element(dialog).toBeVisible();

  await act(() => router.navigate({ to: `/draft/${draftId}` }));
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  expect(wasUnknownThreadRead(ThreadId.make("thread-not-created"))).toBe(false);
});

it("a machine chip stashed in one thread restores with its machine in another", async () => {
  const other = threadWithHistory("thread-stash-restore", 1);
  const asking = threadWithQuestion("thread-stash-question", "Which file should change?");
  using _environment = installFakeEnvironment([other, asking]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-stash-machine");
  const machine = environmentContextRecord(EnvironmentId.make("environment-build"), "Build box");
  const drafts = useComposerDraftStore.getState();
  drafts.setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
    threadId: ThreadId.make("thread-stash-machine"),
  });
  drafts.setPrompt(draftId, "Deploy on ");
  drafts.addEnvironmentContexts(draftId, [machine]);
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const editor = page.getByTestId("composer-editor");
  const pressStashShortcut = async () => {
    await userEvent.click(editor);
    await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");
  };
  await vi.waitFor(() => expect(editor.element().textContent).toContain("Deploy on"));
  // A draft can't stash until the shell snapshot lists its project.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  await pressStashShortcut();
  await vi.waitFor(() => expect(usePromptStashStore.getState().entries).toHaveLength(1));

  // An answer carries no machines, so an open question refuses the restore and keeps the entry.
  await router.navigate({ to: `/${ENVIRONMENT_ID}/${asking.id}` });
  await expect.element(page.getByText("Which file should change?")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: /^Stashed prompts/ }));
  await userEvent.click(page.getByRole("button", { name: /^Restore stashed prompt/ }));
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("Stashed machines can't go in an answer"),
  );
  expect(usePromptStashStore.getState().entries).toHaveLength(1);

  await router.navigate({ to: `/${ENVIRONMENT_ID}/${other.id}` });
  await expect.element(page.getByText("Answer 0 for thread-stash-restore.")).toBeVisible();
  await pressStashShortcut();

  await vi.waitFor(() => expect(editor.element().textContent).toContain("Deploy on"));
  expect(
    useComposerDraftStore.getState().getComposerDraft(scopeThreadRef(ENVIRONMENT_ID, other.id))
      ?.environmentContexts,
  ).toEqual([machine]);
  expect(
    useComposerDraftStore.getState().getComposerDraft(draftId)?.environmentContexts ?? [],
  ).toEqual([]);
});

it("a question that opens while a stashed file is checked keeps a machine stash", async () => {
  const thread = threadWithHistory("thread-stash-late-question", 1);
  const asking = threadWithQuestion("thread-stash-late-question", "Which file should change?");
  const [request] = asking.runtimeRequests ?? [];
  const question = asking.items.at(-1);
  if (!request || !question) throw new Error("threadWithQuestion has no question");
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  usePromptStashStore.getState().stashEntry({
    id: "stash-late-question",
    createdAt: "2026-01-01T00:00:00.000Z",
    prompt: "Deploy on ",
    attachments: [],
    files: [
      {
        id: "file-notes",
        name: "notes.txt",
        mimeType: "text/plain",
        sizeBytes: 5,
        attachmentId: "attachment-notes",
        environmentId: ENVIRONMENT_ID,
      },
    ],
    droppedImageNames: [],
    records: [environmentContextRecord(EnvironmentId.make("environment-build"), "Build box")],
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText("Answer 0 for thread-stash-late-question.")).toBeVisible();
  const stashButton = page
    .getByRole("group", { name: "This thread's items" })
    .getByRole("button", { name: "Stashed prompts: 1" });
  await userEvent.click(stashButton);
  await expect.element(stashButton).toHaveAttribute("aria-expanded", "true");
  await userEvent.click(stashButton);
  await expect.element(stashButton).toHaveAttribute("aria-expanded", "false");
  await userEvent.click(stashButton);
  await userEvent.click(page.getByRole("button", { name: /^Restore stashed prompt/ }));

  // The question opens while the restore still waits on the server's file check.
  await vi.waitFor(() => expect(hasPendingAssetUrl()).toBe(true));
  await emitThreadEvent(thread.id, { type: "turn-item.updated", payload: question });
  await emitThreadEvent(thread.id, { type: "runtime-request.updated", payload: request });
  await expect.element(page.getByText("Which file should change?")).toBeVisible();
  await answerAssetUrls();

  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("Stashed machines can't go in an answer"),
  );
  expect(usePromptStashStore.getState().entries).toHaveLength(1);
  usePromptStashStore.getState().takeEntry("stash-late-question");
});

it("a new draft does not load its reserved thread before the server lists it", async () => {
  using _environment = installFakeEnvironment([]);
  using fetchSpy = vi.spyOn(globalThis, "fetch");
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-27443");
  const threadId = ThreadId.make("thread-27443");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, { threadId });

  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  // The shell snapshot has arrived once the sidebar lists the project, so the connection is up.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  const threadRequests = fetchSpy.mock.calls
    .map(([input]) => String(input instanceof Request ? input.url : input))
    .filter((url) => url.includes(`/api/orchestration/threads/${threadId}/`));
  // A 404 here marks the thread deleted, and the view never loads it once the send creates it.
  expect(threadRequests).toEqual([]);
});

it("a draft shows the first agent that is ready, and keeps it once the user has begun", async () => {
  const signedOut = {
    ...CODEX_PROVIDER,
    status: "warning",
    auth: { status: "unauthenticated" },
  };
  const unchecked = {
    ...CLAUDE_PROVIDER,
    installed: false,
    status: "warning",
    auth: { status: "unknown" },
  };
  using _environment = installFakeEnvironment([], { providers: [signedOut, unchecked] });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-first-ready-agent");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-first-ready-agent"),
    });
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const editor = page.getByTestId("composer-editor");
  const picker = (model: string) => page.getByRole("button", { name: new RegExp(model) });
  await expect.element(picker("GPT-5.4")).toBeVisible();

  await act(() => setFakeProviders([signedOut, CLAUDE_PROVIDER]));
  await expect.element(picker("Claude Opus 4.6")).toBeVisible();

  await userEvent.click(editor);
  await userEvent.keyboard("Start here");
  await expect.element(editor).toHaveTextContent("Start here");
  await act(() => setFakeProviders([CODEX_PROVIDER, CLAUDE_PROVIDER]));
  await vi.waitFor(() =>
    expect(readEnvironmentProviders(ENVIRONMENT_ID)?.map(({ status }) => status)).toEqual([
      "ready",
      "ready",
    ]),
  );
  await expect.element(picker("Claude Opus 4.6")).toBeVisible();
});

it("without a signed-in agent, a new thread names the sign-in and leads to it", async () => {
  const signedOut = { status: "error", auth: { status: "unauthenticated" } };
  const cursorOff = {
    ...CLAUDE_PROVIDER,
    instanceId: "cursor",
    driver: "cursor",
    enabled: false,
    status: "disabled",
    setup: { canAuthenticate: true, canInstall: false },
  };
  using _environment = installFakeEnvironment([], {
    providers: [
      cursorOff,
      { ...CODEX_PROVIDER, ...signedOut },
      { ...CLAUDE_PROVIDER, ...signedOut },
    ],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-nobody-signed-in");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-nobody-signed-in"),
    });
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const reason = "Sign in to Codex or Claude to send a message";
  await expect.element(page.getByText(reason)).toBeVisible();
  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("Start here");
  await expect.element(page.getByRole("button", { name: reason })).toBeDisabled();
  // Text covers the placeholder, so the reason moves below the box, and Enter stresses it.
  const below = "Sign in to Codex or Claude to send this message.";
  await expect.element(page.getByRole("status").filter({ hasText: below })).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("alert").filter({ hasText: below })).toBeVisible();

  await userEvent.click(page.getByRole("button", { name: "Sign in", exact: true }));
  await vi.waitFor(() =>
    expect(router.state.location).toMatchObject({
      pathname: "/welcome",
      hash: `agents:${ENVIRONMENT_ID}`,
    }),
  );

  // Setup ends at the message that was waiting, not in another empty thread.
  await userEvent.click(page.getByRole("button", { name: "Start without an agent" }));
  await vi.waitFor(() => expect(router.state.location.pathname).toBe(`/draft/${draftId}`));
  await expect.element(page.getByTestId("composer-editor")).toHaveTextContent("Start here");
});

it("a new thread whose chosen agent is off keeps the reason in view", async () => {
  const draftId = DraftId.make("draft-chosen-agent-off");
  using _environment = installFakeEnvironment([], {
    providers: [{ ...CODEX_PROVIDER, enabled: false, status: "disabled" }],
  });
  setFakeServerSettings({
    providerInstances: {
      [ProviderInstanceId.make("codex")]: {
        driver: ProviderDriverKind.make("codex"),
        enabled: false,
        config: {},
      },
    },
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const drafts = useComposerDraftStore.getState();
  drafts.setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
    threadId: ThreadId.make("thread-chosen-agent-off"),
  });
  drafts.setModelSelection(
    draftId,
    { instanceId: ProviderInstanceId.make("codex"), model: DEFAULT_MODEL },
    { explicit: true },
  );
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect
    .element(page.getByText("Enable a provider in Settings to send a message"))
    .toBeVisible();
  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("Start here{Enter}");
  await expect
    .element(page.getByRole("alert").filter({ hasText: "Enable a provider in Settings to send" }))
    .toBeVisible();
});

it("the first thread the server opens names the sign-in instead of an agent nobody chose", async () => {
  const signedOut = { status: "error", auth: { status: "unauthenticated" } };
  const threadId = ThreadId.make("thread-opened-by-server");
  using _environment = installFakeEnvironment(
    [
      {
        id: threadId,
        title: "New thread",
        runs: [],
        items: [],
        shell: {
          createdBy: "system",
          creationSource: "server",
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: DEFAULT_MODEL },
        },
      },
    ],
    { providers: [{ ...CODEX_PROVIDER, ...signedOut }] },
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${threadId}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText("Sign in to Codex to send a message")).toBeVisible();

  await act(() => setFakeProviders([CODEX_PROVIDER]));
  await expect.element(page.getByRole("button", { name: /GPT-5/ })).toBeVisible();
});

it("an interrupted image-only first send of a new thread says it may not have been sent", async () => {
  using _environment = installFakeEnvironment([]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-image-only-interrupted");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-image-only-interrupted"),
    });
  using _focus = { [Symbol.dispose]: startWorkspaceFocus() };
  // A dropped connection interrupts a new thread's launch, which is not resent.
  using launch = holdRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, Effect.interrupt);
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  using _uploads = acceptAttachmentUploads();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  // The send needs the project, which arrives with the shell snapshot.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  await userEvent.click(editor);
  const clipboardData = new DataTransfer();
  clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
  editor
    .element()
    .dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
  // The tile shows while the image still compresses, and Enter then only says to send again.
  await expect.element(page.getByRole("button", { name: "Submit message" })).toBeEnabled();
  await userEvent.keyboard("{Enter}");
  await launch.called;
  expect(launch.calls).toHaveLength(1);
  await userEvent.keyboard("next draft");
  await expect.element(editor).toHaveTextContent("next draft");
  launch.release();

  await expect.element(page.getByText("Message may not have been sent")).toBeVisible();
  await expect.element(editor).toHaveTextContent("next draft");
  // With no text there is nothing to copy, but the image can come back.
  expect(page.getByText("Copy message", { exact: true }).query()).toBeNull();
  expect(page.getByRole("img", { name: "shot.png" }).query()).toBeNull();
  await userEvent.click(page.getByRole("button", { name: "Bring it back" }));
  await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
  await expect.element(editor).toHaveTextContent("next draft");
  await expect.element(editor).toHaveFocus();
  expect(router.state.location.pathname).toBe(`/draft/${draftId}`);
  await expect.element(page.getByText("Message may not have been sent")).not.toBeInTheDocument();
});

it("shows one notice, which brings the message back, for a new thread that failed out of sight", async () => {
  using _environment = installFakeEnvironment([threadWithHistory("thread-in-sight", 1)]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-failed-out-of-sight");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-failed-out-of-sight"),
    });
  using _focus = { [Symbol.dispose]: startWorkspaceFocus() };
  using launch = holdRpc(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    Effect.fail(
      new OrchestrationV2ThreadLaunchError({
        commandId: CommandId.make("refused-launch"),
        projectId: PROJECT_ID,
        message: "The disk is full.",
      }),
    ),
  );
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const editor = page.getByTestId("composer-editor");
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  await userEvent.click(editor);
  await userEvent.keyboard("Start here{Enter}");
  await launch.called;
  await userEvent.keyboard("next draft");
  await expect.element(editor).toHaveTextContent("next draft");
  await act(() => router.navigate({ href: `/${ENVIRONMENT_ID}/thread-in-sight` }));
  // The new thread is out of sight only once the other one is drawn.
  await expect.element(page.getByText("Answer 0 for thread-in-sight.")).toBeVisible();
  await act(() => launch.release());

  await expect.element(page.getByText("Message not sent", { exact: true })).toBeVisible();
  await expect
    .element(page.getByText(/^New thread: The disk is full\. Your new draft was kept\./))
    .toBeVisible();
  expect(page.getByText("Could not start thread").query()).toBeNull();
  await userEvent.click(page.getByRole("button", { name: "Bring it back" }));
  await vi.waitFor(() => expect(router.state.location.pathname).toBe(`/draft/${draftId}`));
  await vi.waitFor(() =>
    expect(useComposerDraftStore.getState().getComposerDraft(draftId)?.prompt).toBe(
      "Start here\n\nnext draft",
    ),
  );
});

it("names a pasted file once, where the cursor stands", async () => {
  const thread = threadWithHistory("paste-file", 1);
  using _environment = installFakeEnvironment([thread], { fileAttachmentMaxBytes: 1_000_000 });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  using _uploads = acceptAttachmentUploads();
  const draft = () =>
    useComposerDraftStore
      .getState()
      .getComposerDraft(scopeThreadRef(ENVIRONMENT_ID, ThreadId.make(thread.id)));
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("Read today{ArrowLeft>5/}");
  const clipboardData = new DataTransfer();
  clipboardData.items.add(new File(["Some notes"], "notes.txt", { type: "text/plain" }));
  editor
    .element()
    .dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(draft()?.files.map((file) => file.name)).toEqual(["notes.txt"]));
  await userEvent.keyboard("and");
  await vi.waitFor(() =>
    expect(draft()?.prompt).toMatch(/^Read \[notes\.txt\]\([^)]+\) and ?today$/),
  );
});

it("opens the thread actions menu for an older settled thread the shell leaves out", async () => {
  const thread = { ...threadWithHistory("older-settled", 1), olderSettled: true as const };
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });

  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText("older-settled: question 0")).toBeVisible();

  await page.getByRole("button", { name: `Thread actions for ${thread.title}` }).click();
  // Without a bound the poll runs to the test deadline and reports a bare timeout.
  await expect
    .element(page.getByRole("menuitem", { name: "Rename", exact: true }), { timeout: 5_000 })
    .toBeVisible();
});

it("retains each thread's diff selection when returning from another thread or Settings", async () => {
  await using viewport = new AsyncDisposableStack();
  const initialSize = { width: window.innerWidth, height: window.innerHeight };
  viewport.defer(() => page.viewport(initialSize.width, initialSize.height));
  // Both the conversation and its diff must be visible during navigation.
  await page.viewport(1100, 800);
  const a = threadWithHistory("diff-selection-a", 1);
  const b = threadWithHistory("diff-selection-b", 1);
  using _environment = installFakeEnvironment([a, b]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const aRef = scopeThreadRef(ENVIRONMENT_ID, a.id);
  const bRef = scopeThreadRef(ENVIRONMENT_ID, b.id);
  useRightPanelStore.getState().open(aRef, "diff");
  useRightPanelStore.getState().open(bRef, "diff");
  useDiffPanelStore.getState().selectBranchBaseRef(bRef, "origin/release");
  const router = getRouter(createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${a.id}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${a.id}.`)).toBeVisible();
  await act(() => useDiffPanelStore.getState().selectGitScope(aRef, "unstaged"));

  await act(() =>
    router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ENVIRONMENT_ID, threadId: b.id },
    }),
  );
  await expect.element(page.getByText(`Answer 0 for ${b.id}.`)).toBeVisible();
  expect(selectThreadDiffPanelSelection(useDiffPanelStore.getState().byThreadKey, bRef)).toEqual({
    kind: "branch",
    baseRef: "origin/release",
  });
  await act(() =>
    router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ENVIRONMENT_ID, threadId: a.id },
    }),
  );
  await expect.element(page.getByText(`Answer 0 for ${a.id}.`)).toBeVisible();
  expect(selectThreadDiffPanelSelection(useDiffPanelStore.getState().byThreadKey, aRef)).toEqual({
    kind: "unstaged",
  });

  await act(() => useDiffPanelStore.getState().selectTurn(aRef, a.runs[0]!.id));
  await act(() => router.navigate({ to: "/settings/general" }));
  await expect
    .element(page.getByRole("heading", { name: "Time format", exact: true }))
    .toBeVisible();
  await act(() =>
    router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ENVIRONMENT_ID, threadId: a.id },
    }),
  );
  await expect.element(page.getByText(`Answer 0 for ${a.id}.`)).toBeVisible();
  expect(
    selectThreadDiffPanelSelection(useDiffPanelStore.getState().byThreadKey, aRef),
  ).toMatchObject({
    kind: "turn",
    turnId: a.runs[0]!.id,
  });
});

it("overlays the side panel on a narrow tile and dismisses it after closing the mobile sidebar", async () => {
  await using viewport = new AsyncDisposableStack();
  const initialSize = { width: window.innerWidth, height: window.innerHeight };
  viewport.defer(() => page.viewport(initialSize.width, initialSize.height));
  await page.viewport(390, 800);
  useToolSidebarStore.setState({ open: false, pinned: false, locked: null, maximized: false });
  const thread = threadWithHistory("narrow-tools", 1);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await userEvent.click(screen.getByRole("button", { name: "Toggle main sidebar", exact: true }));
  await userEvent.keyboard("{Escape}");
  await userEvent.click(screen.getByRole("button", { name: "Toggle side panel", exact: true }));
  await expect.element(screen.getByRole("complementary", { name: "Side panel" })).toBeVisible();
  await expect
    .element(screen.getByRole("textbox", { name: `Message ${thread.title}` }))
    .toBeVisible();
  await vi.waitFor(() => {
    const workspace = screen.container.querySelector("[data-thread-tiling]");
    expect(workspace).not.toBeNull();
    expect(workspace!.getBoundingClientRect().width).toBe(390);
  });
  const composer = screen.getByRole("textbox", { name: `Message ${thread.title}` }).element();
  const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  const reachedComposer = vi.fn();
  composer.addEventListener("keydown", reachedComposer, { once: true });
  composer.dispatchEvent(escape);
  expect(reachedComposer).toHaveBeenCalledOnce();
  expect(useToolSidebarStore.getState().open).toBe(true);
  const handled = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  handled.preventDefault();
  document.body.dispatchEvent(handled);
  expect(useToolSidebarStore.getState().open).toBe(true);
  await act(() => useToolSidebarStore.getState().dispatch({ type: "close" }));
  await userEvent.click(screen.getByRole("toolbar", { name: /^Move tile:/ }).first(), {
    button: "right",
  });
  await expect.element(page.getByRole("menu")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
  expect(useToolSidebarStore.getState().open).toBe(false);
  await page.viewport(700, 800);
  await act(() => useToolSidebarStore.getState().dispatch({ type: "show", view: "calendar" }));
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expect.element(panel).toBeVisible();
  await userEvent.click(panel.getByRole("button", { name: "Close side panel", exact: true }));
  await expect.element(panel).not.toBeInTheDocument();
  expect(useToolSidebarStore.getState()).toMatchObject({ open: false, view: "calendar" });
});

it("a stashed prompt ending in a file chip restores with the chip", async () => {
  using _environment = installFakeEnvironment([]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-28338");
  const drafts = useComposerDraftStore.getState();
  drafts.setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
    threadId: ThreadId.make("thread-28338"),
  });
  drafts.setPrompt(draftId, "Check [package.json](package.json) ");
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const chip = page.getByRole("button", { name: "Preview package.json" });
  await expect.element(chip).toBeVisible();
  // The stash shortcut is a no-op until the shell snapshot lists the project.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");
  await expect.element(chip).not.toBeInTheDocument();
  await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");

  await vi.waitFor(() => expect(editor.element().textContent).toContain("Check"));
  expect(editor.element().textContent).not.toContain("[package.json](package.json)");
  await expect.element(chip).toBeVisible();
});

it("sends a page answer as edited in its chip, and drops a deleted one", async () => {
  const thread = threadWithHistory("page-answer-edit", 1);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const answer = (answerId: string, text: string) =>
    pageAnswerContextRecord({
      answerId,
      pageAttachmentId: `${thread.id}-1b9f2c3d-0000-4000-8000-000000000001`,
      title: "Palette",
      text,
    });
  const drafts = useComposerDraftStore.getState();
  drafts.setPrompt(threadRef, "Go with ");
  drafts.setPageAnswers(threadRef, [answer("kept", "Palette: Harbor"), answer("gone", "Meadow")]);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  // Deleting a chip removes its link from the prompt, so its answer is not sent.
  const meadow = page.getByText("“Meadow” · Palette");
  await expect.element(meadow).toBeVisible();
  const prompt = drafts.getComposerDraft(threadRef)!.prompt;
  await act(() =>
    drafts.setPrompt(threadRef, prompt.replace(/\[[^\]]*\]\([^)]*page-answer_gone\)/, "")),
  );
  await expect.element(meadow).not.toBeInTheDocument();

  await page.getByRole("button", { name: /^Page answer from Palette: Palette: Harbor/ }).click();
  const field = page.getByRole("textbox", { name: "Edit the answer from Palette" });
  await expect.element(field).toHaveValue("Palette: Harbor");
  await field.fill("Palette: Harbor, warmer greys");
  // Enter in the answer is a new line, not the composer's Send.
  await userEvent.keyboard("{Enter}");
  await expect.element(field).toHaveValue("Palette: Harbor, warmer greys\n");
  expect(dispatchedCommands().some((command) => command.type === "message.dispatch")).toBe(false);
  await userEvent.keyboard("{Escape}");
  await expect.element(field).not.toBeInTheDocument();
  await expect.element(page.getByText("“Palette: Harbor, warmer greys”")).toBeVisible();

  await page.getByRole("button", { name: "Submit message" }).click();
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("message.dispatch"),
  );
  const sent = dispatchedCommands().find((command) => command.type === "message.dispatch");
  expect(
    sent && "context" in sent
      ? sent.context?.records.filter((record) => record.kind === "page-answer")
      : [],
  ).toEqual([expect.objectContaining({ text: "Palette: Harbor, warmer greys\n" })]);
});

it("removes a review comment cleared in its chip once the chip closes", async () => {
  const thread = threadWithHistory("review-comment-clear", 1);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const drafts = useComposerDraftStore.getState();
  drafts.setReviewComments(threadRef, [
    buildFileReviewComment({
      id: "rc-clear",
      filePath: "src/app.ts",
      startLine: 2,
      endLine: 3,
      text: "Rename this",
      contents: "one\ntwo\nthree\n",
    }),
  ]);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const chip = page.getByRole("button", { name: "Review comment, app.ts L2 to L3. Show details" });

  await chip.click();
  const field = page.getByRole("textbox", { name: "Comment on app.ts L2 to L3" });
  await field.fill("  ");
  // Still typing: the comment stays until the chip closes.
  await expect.element(field).toBeVisible();
  expect(drafts.getComposerDraft(threadRef)?.reviewComments).toEqual([
    expect.objectContaining({ id: "rc-clear", text: "  " }),
  ]);
  await userEvent.keyboard("{Escape}");

  await expect.element(chip).not.toBeInTheDocument();
  expect(drafts.getComposerDraft(threadRef)?.reviewComments ?? []).toEqual([]);
});

it("sends a review comment as edited in its chip", async () => {
  const thread = threadWithHistory("review-comment-edit", 1);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const drafts = useComposerDraftStore.getState();
  drafts.setPrompt(threadRef, "Look at ");
  drafts.setReviewComments(threadRef, [
    buildFileReviewComment({
      id: "rc-edit",
      filePath: "src/app.ts",
      startLine: 2,
      endLine: 3,
      text: "Rename this",
      contents: "one\ntwo\nthree\n",
    }),
  ]);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  await page.getByRole("button", { name: "Review comment, app.ts L2 to L3. Show details" }).click();
  const field = page.getByRole("textbox", { name: "Comment on app.ts L2 to L3" });
  await expect.element(field).toHaveValue("Rename this");
  await field.fill("Rename this to total");
  expect(drafts.getComposerDraft(threadRef)?.reviewComments).toEqual([
    expect.objectContaining({ id: "rc-edit", text: "Rename this to total" }),
  ]);
  await userEvent.keyboard("{Escape}");
  await expect.element(field).not.toBeInTheDocument();

  await page.getByRole("button", { name: "Submit message" }).click();
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("message.dispatch"),
  );
  const sent = dispatchedCommands().find((command) => command.type === "message.dispatch");
  expect(
    sent && "context" in sent
      ? sent.context?.records.filter((record) => record.kind === "review-comment")
      : [],
  ).toEqual([expect.objectContaining({ filePath: "src/app.ts", text: "Rename this to total" })]);
});

it("sends a message in Plan mode when background work keeps the thread from leaving it", async () => {
  const created = threadWithHistory("plan-refused", 1);
  const thread = { ...created, shell: { interactionMode: "plan" as const } };
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => command.type === "thread.interaction-mode.set",
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("How far are you?{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain(
      "thread.interaction-mode.set",
    ),
  );
  await rejectPendingCommand("Plan mode cannot change now.");
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("message.dispatch"),
  );
});

it("a rejected send leaves the timeline when a new draft was typed meanwhile", async () => {
  const thread = threadWithHistory("rejected-send", 1);
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => command.type === "message.dispatch",
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("Failed prompt{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("message.dispatch"),
  );
  await expect.element(page.getByText("Failed prompt")).toBeVisible();
  await userEvent.keyboard("Next draft");

  await rejectPendingCommand("Attachment 'sample.png' cannot be sent.");

  await expect.element(page.getByText("Attachment 'sample.png' cannot be sent.")).toBeVisible();
  await expect.element(page.getByText("Failed prompt")).not.toBeInTheDocument();
  expect(editor.element().textContent).toContain("Next draft");
});

it.each(["before receipt", "after reopening"] as const)(
  "stops a submitted turn before its run arrives (%s)",
  async (when) => {
    const thread = threadWithHistory(`stop-submission-${when.replaceAll(" ", "-")}`, 1);
    const other = threadWithHistory("other-thread", 1);
    using _environment = installFakeEnvironment([thread, other], {
      acceptCommands: true,
      threadStop: true,
      holdCommand: (command) => command.type === "message.dispatch",
    });
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, {
      // AppRoot brings its own router.
      router: false,
    });
    await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
    await page.getByTestId("composer-editor").click();
    await userEvent.keyboard("Wrong model{Enter}");
    await vi.waitFor(() =>
      expect(dispatchedCommands().some((command) => command.type === "message.dispatch")).toBe(
        true,
      ),
    );
    const stop = page.getByRole("button", { name: "Stop generation" });
    if (when === "before receipt") {
      await stop.click();
      expect(dispatchedCommands().some((command) => command.type === "thread.stop")).toBe(false);
    }
    await acknowledgePendingCommand();
    if (when === "after reopening") {
      await act(() => router.navigate({ to: `/${ENVIRONMENT_ID}/${other.id}` }));
      await expect.element(page.getByText(`Answer 0 for ${other.id}.`)).toBeVisible();
      await act(() => router.navigate({ to: `/${ENVIRONMENT_ID}/${thread.id}` }));
      await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
      await stop.click();
    }
    await vi.waitFor(() =>
      expect(dispatchedCommands()).toContainEqual(
        expect.objectContaining({ type: "thread.stop", threadId: thread.id }),
      ),
    );
  },
);

// A thread waiting on Q1, a multi-select question whose draft picks Lint, with its answer chip, or
// its Discuss reference, in the composer. Each draft save rewrites the fake server's workspace as the real one does, once
// `scene.saving` lets it through.
async function answerChipScene(
  name: string,
  state: ThreadQuestion["state"] = "open",
  staged: "answer" | "discuss" = "answer",
  elsewhere: ReadonlyArray<FakeThread> = [],
) {
  const thread = {
    ...threadWithHistory(name, 1),
    // A waiting question with no tool item gets its card at the top of the timeline.
    shell: {
      waitingCounts: { question: 1, task: 0 },
      waiting: [
        {
          kind: "question" as const,
          ref: "Q1",
          key: "Q1",
          title: "Merge checks",
          state: "open" as const,
        },
      ],
    },
  };
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const asked: ThreadQuestion = {
    id: "Q1",
    prompt: "Which checks should block a merge?",
    options: ["Lint", "Type check", "Unit tests"].map((label, index) => ({
      id: `check-${index + 1}`,
      label,
      description: "",
    })),
    recommendedOptionIds: [],
    multiSelect: true,
    state: "open",
    createdAt: "2026-03-17T19:12:28.000Z",
    closedAt: null,
    // A discussion holds a note alone, since a pick would make it an answer.
    answer: {
      chosenOptionIds: staged === "answer" ? ["check-1"] : [],
      notes: "",
      submittedAt: null,
      draftRevision: 1,
    },
    answeredBy: null,
    replacedBy: null,
  };
  const scene = {
    thread,
    threadRef,
    workspace: {
      threadId: thread.id,
      revision: 1,
      items: [],
      artifacts: [],
      questions: [{ ...asked, state }],
      summaryNotes: "",
      childPreamble: "",
      updatedAt: null,
    } as ThreadWorkspace,
    saving: Promise.resolve(),
    // While set, every draft save is refused as the server refuses one it cannot store.
    refuse: false,
    // While set, a sent message waits for `rejectPendingCommand` or its acknowledgement.
    holdMessage: false,
  };
  const environment = installFakeEnvironment([thread, ...elsewhere], {
    acceptCommands: true,
    holdCommand: (command) => scene.holdMessage && command.type === "message.dispatch",
    fileAttachmentMaxBytes: 1_000_000,
  });
  setFakeServerSettings({ waitingCardsEnabled: true });
  const read = answerRpc(WS_METHODS.threadWorkspaceGet, (input: { threadId: ThreadId }) =>
    Effect.succeed(
      input.threadId === thread.id
        ? scene.workspace
        : { ...scene.workspace, threadId: input.threadId, questions: [] },
    ),
  );
  const save = answerRpc(
    WS_METHODS.threadQuestionDraft,
    (input: { readonly answers: Record<string, { chosenOptionIds: string[]; notes: string }> }) =>
      Effect.promise(() => scene.saving).pipe(
        Effect.flatMap(() =>
          scene.refuse
            ? Effect.fail(new ThreadWorkspaceError({ code: "storage", message: "Disk full." }))
            : Effect.void,
        ),
        Effect.map(() => {
          const revision = scene.workspace.revision + 1;
          scene.workspace = {
            ...scene.workspace,
            revision,
            questions: scene.workspace.questions.map((question) => {
              const draft = input.answers[question.id];
              return draft === undefined
                ? question
                : { ...question, answer: { ...draft, submittedAt: null, draftRevision: revision } };
            }),
          };
          return scene.workspace;
        }),
      ),
  );
  // Wide enough that the composer stays expanded rather than collapsing to its mobile preview.
  await page.viewport(1280, 900);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const drafts = useComposerDraftStore.getState();
  drafts.setPrompt(threadRef, "Here is my answer ");
  if (staged === "answer")
    drafts.setArtifactAnswers(threadRef, [threadQuestionAnswerRecord(thread.id, asked)!]);
  else
    drafts.setWaitingItems(threadRef, [
      waitingItemDiscussRecord({
        itemKind: "question",
        key: "Q1",
        ref: "Q1",
        title: "Merge checks",
      }),
    ]);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  return {
    scene,
    router,
    chip: page.getByRole("button", { name: /^Q1 · Which checks should block a… · / }),
    discussChip: page.getByRole("button", { name: /^Q1 · discuss · / }),
    [Symbol.dispose]() {
      save[Symbol.dispose]();
      read[Symbol.dispose]();
      environment[Symbol.dispose]();
    },
  };
}

it("an answer chip and its card edit one draft, and Send carries it as it is then", async () => {
  using answering = await answerChipScene("thread-answer-chip");
  const { scene, router } = answering;
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const card = page.getByRole("region", { name: /^Q1: Which checks/ });
  const { chip } = answering;
  await expect.element(chip).toHaveAccessibleName(/Lint\. Show/);

  // A pick on the card shows in the chip.
  await userEvent.click(card.getByText("Unit tests"));
  await expect.element(chip).toHaveAccessibleName(/Lint, Unit tests\. Show/);

  // A note written in the chip's popover is still saving when Send is pressed.
  let releaseSaves = () => {};
  scene.saving = new Promise((resolve) => {
    releaseSaves = resolve;
  });
  await userEvent.click(chip);
  await userEvent.type(
    page
      .getByRole("dialog", { name: "Which checks should block a merge?" })
      .getByRole("textbox", { name: "Note for Q1" }),
    "Keep e2e advisory",
  );
  await expect.element(chip).toHaveAccessibleName(/Lint, Unit tests, with a note\. Show/);
  // The card says the composer changed it only once that change saved.
  expect(card.getByText("Updated from the composer").query()).toBeNull();
  await userEvent.keyboard("{Escape}");
  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Enter}");
  releaseSaves();
  await expect.element(card.getByText("Updated from the composer")).toBeVisible();

  // The message carries the draft as saved at Send, and the card shows the composer's note.
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "message.dispatch",
        context: expect.objectContaining({
          records: expect.arrayContaining([
            expect.objectContaining({
              kind: "artifact-answer",
              questionId: "Q1",
              choice: "Lint, Unit tests",
              note: "Keep e2e advisory",
              answerRevision: scene.workspace.revision,
            }),
          ]),
        }),
      }),
    ),
  );
  await expect
    .element(card.getByRole("textbox", { name: "Note for Q1" }))
    .toHaveValue("Keep e2e advisory");
});

it("sends every kind of composer chip with its content, none of it unavailable", async () => {
  using answering = await answerChipScene("thread-every-chip");
  const { scene } = answering;
  const { threadRef, thread } = scene;
  scene.workspace = {
    ...scene.workspace,
    items: [
      {
        id: "T1",
        text: "Rotate keys",
        state: "open",
        owner: "you",
        createdAt: "2026-03-17T19:12:28.000Z",
        doneAt: null,
        details: "",
        parentId: null,
        links: [],
      },
    ],
  } as ThreadWorkspace;
  await using _app = await render(<AppRoot router={answering.router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(answering.chip).toBeVisible();
  const drafts = useComposerDraftStore.getState();
  // Staged while the composer is open, as a page button, a card or a diff adds them.
  await act(() => {
    drafts.setPageAnswers(threadRef, [
      pageAnswerContextRecord({
        answerId: "picked",
        pageAttachmentId: `${thread.id}-1b9f2c3d-0000-4000-8000-000000000001-html`,
        title: "Proposal: a calmer palette",
        text: "Palette: build it like this",
      }),
    ]);
    drafts.addArtifactAnswers(threadRef, [
      {
        version: 1,
        kind: "artifact-answer",
        contextId: ComposerContextId.make("answer_design-palette"),
        label: "Palette",
        artifactId: "design-options",
        questionId: "palette",
        answerRevision: 1,
        title: "Palette",
        artifactVersion: 1,
        question: "Which palette?",
        choice: "Harbor",
        note: "warmer greys",
      },
    ]);
    drafts.setWaitingItems(threadRef, [
      waitingItemDiscussRecord({ itemKind: "task", key: "T1", ref: "T1", title: "Rotate keys" }),
    ]);
    drafts.addReviewComment(
      threadRef,
      buildFileReviewComment({
        id: "rc-every",
        filePath: "src/app.ts",
        startLine: 2,
        endLine: 2,
        text: "Rename this",
        contents: "one\ntwo\n",
      }),
    );
  });
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor, { position: { x: 4, y: 4 } });
  await userEvent.keyboard("{End} the ");

  using _uploads = acceptAttachmentUploads();
  const clipboardData = new DataTransfer();
  clipboardData.items.add(new File([PNG], "image.png", { type: "image/png" }));
  editor
    .element()
    .dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  // Its tile above the text shows only while it is prepared; its mark in the text stays.
  await expect
    .element(editor.getByRole("button", { name: /^Image attachment, image\.png/ }))
    .toBeVisible();
  await userEvent.keyboard(" is clearer");

  await page.getByRole("button", { name: "Submit message" }).click();
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("message.dispatch"),
  );
  const sent = dispatchedCommands().find((command) => command.type === "message.dispatch");
  const message = sent?.type === "message.dispatch" ? sent : undefined;
  const records = message?.context?.records ?? [];
  expect(records).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "page-answer",
        text: "Palette: build it like this",
      }),
      expect.objectContaining({ kind: "artifact-answer", questionId: "Q1", choice: "Lint" }),
      expect.objectContaining({ kind: "artifact-answer", choice: "Harbor", note: "warmer greys" }),
      expect.objectContaining({ kind: "waiting-item", key: "T1" }),
      expect.objectContaining({ kind: "review-comment", text: "Rename this" }),
      expect.objectContaining({ kind: "image", name: "image.png" }),
    ]),
  );
  expect(unavailableComposerContextReferences({ text: message?.text ?? "", records })).toEqual([]);
});

it("keeps a message whose chip lost its content, and says which chip", async () => {
  const thread = threadWithHistory("orphan-reference", 1);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const prompt = "Go with [Proposal](weave-context://v1/page-answer/page-answer_lost) please";
  useComposerDraftStore.getState().setPrompt(threadRef, prompt);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  await page.getByRole("button", { name: "Submit message" }).click();
  await expect
    .element(
      page.getByText(/^“Proposal” is in your message, but its content could not be attached/),
    )
    .toBeVisible();
  expect(dispatchedCommands().some((command) => command.type === "message.dispatch")).toBe(false);
  expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt).toBe(prompt);
});

it("a refused draft save shows on the card and its answer chip, stops Send, and Retry saves it", async () => {
  using answering = await answerChipScene("thread-answer-chip-refused");
  const { scene, chip } = answering;
  await using _app = await render(<AppRoot router={answering.router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const card = page.getByRole("region", { name: /^Q1: Which checks/ });
  scene.refuse = true;
  await userEvent.click(card.getByText("Unit tests"));
  await expect.element(card.getByText(/^Q1's edit is not saved/)).toBeVisible();
  await expect.element(chip).toHaveAccessibleName(/Lint, Unit tests, not saved\. Show/);

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Enter}");
  await expect
    .element(page.getByText("Q1 is not saved, so your message did not send"))
    .toBeVisible();
  expect(dispatchedCommands().filter((command) => command.type === "message.dispatch")).toEqual([]);

  scene.refuse = false;
  await userEvent.click(chip);
  const popover = page.getByRole("dialog", { name: "Which checks should block a merge?" });
  await userEvent.click(popover.getByRole("button", { name: "Retry" }));
  await expect.element(chip).toHaveAccessibleName(/Lint, Unit tests\. Show/);
  await expect.element(card.getByText(/^Q1's edit is not saved/)).not.toBeInTheDocument();
  expect(scene.workspace.questions[0]!.answer?.chosenOptionIds).toEqual(["check-1", "check-3"]);
});

it("a Discuss chip and its card edit one note, and Send carries it as it is then", async () => {
  using discussing = await answerChipScene("thread-discuss-chip", "open", "discuss");
  const { discussChip: chip } = discussing;
  await using _app = await render(<AppRoot router={discussing.router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const card = page.getByRole("region", { name: /^Q1: Which checks/ });
  const popover = page.getByRole("dialog", { name: "Which checks should block a merge?" });
  const cardNote = card.getByRole("textbox", { name: "Note for Q1" });

  // A note written in the chip's popover shows on the card.
  await userEvent.click(chip);
  await userEvent.type(popover.getByRole("textbox", { name: "Note for Q1" }), "Why lint?");
  await expect.element(cardNote).toHaveValue("Why lint?");
  await expect.element(chip).toHaveAccessibleName(/with a note\. Show/);
  await userEvent.keyboard("{Escape}");

  // An edit on the card shows in the chip's popover.
  await userEvent.fill(cardNote, "Is lint too slow to block?");
  await userEvent.click(chip);
  await expect
    .element(popover.getByRole("textbox", { name: "Note for Q1" }))
    .toHaveValue("Is lint too slow to block?");
  await userEvent.keyboard("{Escape}");

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "message.dispatch",
        context: expect.objectContaining({
          records: expect.arrayContaining([
            expect.objectContaining({
              kind: "waiting-item",
              itemKind: "question",
              key: "Q1",
              note: "Is lint too slow to block?",
            }),
          ]),
        }),
      }),
    ),
  );
});

it("Remove from message on a Discuss chip takes the reference out of the composer", async () => {
  using discussing = await answerChipScene("thread-discuss-chip-remove", "open", "discuss");
  const { discussChip: chip, scene } = discussing;
  await using _app = await render(<AppRoot router={discussing.router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const card = page.getByRole("region", { name: /^Q1: Which checks/ });
  await expect.element(card.getByRole("button", { name: "Remove from message" })).toBeVisible();

  await userEvent.click(chip);
  await userEvent.click(
    page
      .getByRole("dialog", { name: "Which checks should block a merge?" })
      .getByRole("button", { name: "Remove from message" }),
  );

  await expect.element(chip).not.toBeInTheDocument();
  await expect.element(card.getByRole("button", { name: "Add to message" })).toBeVisible();
  expect(
    useComposerDraftStore.getState().getComposerDraft(scene.threadRef)?.waitingItems ?? [],
  ).toEqual([]);
});

/** The answers and Discuss references the one message sent so far carries. */
async function sentQuestionRecords() {
  await vi.waitFor(() =>
    expect(dispatchedCommands().some((command) => command.type === "message.dispatch")).toBe(true),
  );
  const sent = dispatchedCommands().find((command) => command.type === "message.dispatch");
  const records = sent?.type === "message.dispatch" ? (sent.context?.records ?? []) : [];
  return records.filter(
    (record) => record.kind === "waiting-item" || record.kind === "artifact-answer",
  );
}

it("clearing the pick on a card whose answer is in the composer turns its chip into a discussion", async () => {
  using answering = await answerChipScene("thread-answer-to-discuss");
  const { chip, discussChip, scene } = answering;
  await using _app = await render(<AppRoot router={answering.router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const card = page.getByRole("region", { name: /^Q1: Which checks/ });
  await userEvent.fill(card.getByRole("textbox", { name: "Note for Q1" }), "Is lint enough?");
  await expect.element(chip).toHaveAccessibleName(/with a note\. Show/);

  await userEvent.click(card.getByText("Lint"));

  await expect.element(discussChip).toHaveAccessibleName(/with a note\. Show/);
  await expect.element(chip).not.toBeInTheDocument();
  await expect.element(card.getByRole("button", { name: "Remove from message" })).toBeVisible();
  const draft = useComposerDraftStore.getState().getComposerDraft(scene.threadRef);
  expect(draft?.artifactAnswers ?? []).toEqual([]);
  expect((draft?.waitingItems ?? []).map((record) => record.key)).toEqual(["Q1"]);

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Enter}");
  expect(await sentQuestionRecords()).toEqual([
    expect.objectContaining({ kind: "waiting-item", key: "Q1", note: "Is lint enough?" }),
  ]);
});

it("picking an option on a card the composer discusses turns its chip into the answer", async () => {
  using discussing = await answerChipScene("thread-discuss-to-answer", "open", "discuss");
  const { chip, discussChip, scene } = discussing;
  await using _app = await render(<AppRoot router={discussing.router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const card = page.getByRole("region", { name: /^Q1: Which checks/ });
  await expect.element(discussChip).toBeVisible();

  await userEvent.click(card.getByText("Unit tests"));

  await expect.element(chip).toHaveAccessibleName(/Unit tests\. Show/);
  await expect.element(discussChip).not.toBeInTheDocument();
  await expect.element(card.getByRole("button", { name: "Remove from message" })).toBeVisible();
  const draft = useComposerDraftStore.getState().getComposerDraft(scene.threadRef);
  expect(draft?.waitingItems ?? []).toEqual([]);
  expect((draft?.artifactAnswers ?? []).map((record) => record.questionId)).toEqual(["Q1"]);

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Enter}");
  expect(await sentQuestionRecords()).toEqual([
    expect.objectContaining({ kind: "artifact-answer", questionId: "Q1" }),
  ]);
});

it("says in any thread that an answer was refused, and leads back to it", async () => {
  using answering = await answerChipScene("thread-answer-refused", "open", "answer", [
    threadWithHistory("thread-somewhere-else", 1),
  ]);
  const { scene, router, chip } = answering;
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(chip).toBeVisible();
  scene.holdMessage = true;
  await userEvent.click(page.getByRole("button", { name: "Submit message" }));
  await vi.waitFor(() =>
    expect(dispatchedCommands().some((command) => command.type === "message.dispatch")).toBe(true),
  );
  await act(() => router.navigate({ href: `/${ENVIRONMENT_ID}/thread-somewhere-else` }));
  await expect.element(chip).not.toBeInTheDocument();
  await act(() => rejectPendingCommand("The disk is full."));

  await act(() => setPanelThreadScope("questions", ALL_THREADS_SCOPE));
  const notice = page.getByRole("dialog").filter({ hasText: "Your answer to Q1 was not sent" });
  await expect
    .element(notice.getByText(/^Thread thread-answer-refused: .*disk is full/))
    .toBeVisible();
  await userEvent.click(notice.getByRole("button", { name: "Show answer" }));
  await vi.waitFor(() =>
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${scene.thread.id}`),
  );
  await expect.element(chip).toBeVisible();
  const panel = page.getByRole("complementary", { name: "Side panel" });
  await expect
    .element(panel.getByRole("button", { name: /^Q1 Merge checks/ }))
    .toHaveAttribute("aria-expanded", "true");
  await expect
    .element(panel.getByRole("button", { name: "Show threads: All threads" }))
    .toBeVisible();
  await expect.element(notice).not.toBeInTheDocument();
});

it("says once that an answer sent alone was refused, while a new draft stands in its place", async () => {
  using answering = await answerChipScene("thread-answer-refused-late");
  const { scene, router, chip } = answering;
  const composer = useComposerDraftStore.getState();
  const prompt = composer.getComposerDraft(scene.threadRef)!.prompt;
  composer.setPrompt(scene.threadRef, prompt.replace("Here is my answer ", ""));
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(chip).toBeVisible();
  scene.holdMessage = true;
  await userEvent.click(page.getByRole("button", { name: "Submit message" }));
  // The sent message shows the chip in the chat, so this asks the message box itself.
  const staged = () =>
    useComposerDraftStore.getState().getComposerDraft(scene.threadRef)?.artifactAnswers ?? [];
  await vi.waitFor(() => expect(staged()).toEqual([]));
  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("My next thought");
  await vi.waitFor(() =>
    expect(dispatchedCommands().some((command) => command.type === "message.dispatch")).toBe(true),
  );
  await act(() => rejectPendingCommand("The disk is full."));
  await expect.element(page.getByText("Your answer to Q1 was not sent")).toBeVisible();
  expect(page.getByText("Message not sent").query()).toBeNull();
  await expect.element(page.getByTestId("composer-editor")).toHaveTextContent("My next thought");
});

it.each([
  ["with its answer", false, true],
  ["without an answer that has gone out meanwhile", true, true],
  ["in the thread that is still open", false, false],
])("brings a failed message back in front of the new draft %s", async (_name, answered, away) => {
  const name = `thread-bring-back-${answered}-${away}`;
  using answering = await answerChipScene(name, "open", "answer", [
    threadWithHistory("thread-while-it-failed", 1),
  ]);
  using _uploads = acceptAttachmentUploads();
  const { scene, router } = answering;
  using _focus = { [Symbol.dispose]: startWorkspaceFocus() };
  const draft = () => useComposerDraftStore.getState().getComposerDraft(scene.threadRef);
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  const clipboardData = new DataTransfer();
  clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
  clipboardData.items.add(new File(["Some notes"], "notes.txt", { type: "text/plain" }));
  editor
    .element()
    .dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect([draft()?.images.length, draft()?.files.length]).toEqual([1, 1]));
  scene.holdMessage = true;
  await expect.element(page.getByRole("button", { name: "Submit message" })).toBeEnabled();
  await userEvent.click(page.getByRole("button", { name: "Submit message" }));
  await vi.waitFor(() =>
    expect(dispatchedCommands().some((command) => command.type === "message.dispatch")).toBe(true),
  );
  await userEvent.click(editor);
  await userEvent.keyboard("My next thought");
  await vi.waitFor(() => expect(draft()?.prompt).toBe("My next thought"));
  if (away) await act(() => router.navigate({ href: `/${ENVIRONMENT_ID}/thread-while-it-failed` }));
  if (answered)
    await emitThreadShell({
      ...scene.thread,
      shell: { waitingCounts: { question: 0, task: 0 }, waiting: [] },
    });
  await act(() => rejectPendingCommand("The disk is full."));

  const back = page.getByRole("button", { name: "Bring it back" });
  await expect.element(back).toBeVisible();
  await expect.element(page.getByText(new RegExp(`^Thread ${name}: your new draft`))).toBeVisible();
  // Both presses on the button itself: without the app's styles the notice moves with the page.
  const button = back.element() as HTMLElement;
  await act(() => {
    button.click();
    button.click();
  });
  await vi.waitFor(() =>
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${scene.thread.id}`),
  );
  await expect.element(back).not.toBeInTheDocument();
  await expect.element(editor).toHaveFocus();
  expect(draft()?.prompt).toMatch(/^Here is my answer[^]*\n\nMy next thought$/);
  expect(draft()?.prompt.match(/Here is my answer/g)).toHaveLength(1);
  expect(draft()?.prompt.includes("artifact-answer")).toBe(!answered);
  expect(draft()?.artifactAnswers.map((record) => record.questionId)).toEqual(
    answered ? [] : ["Q1"],
  );
  expect(draft()?.images.map((entry) => entry.name)).toEqual(["shot.png"]);
  expect(draft()?.files.map((entry) => entry.name)).toEqual(["notes.txt"]);
  await userEvent.keyboard(" goes on");
  await vi.waitFor(() => expect(draft()?.prompt).toMatch(/\n\nMy next thought goes on$/));
});

it("drops an answer that another window has sent, and keeps the text written beside it", async () => {
  using answering = await answerChipScene("thread-answer-other-window", "open", "answer", [
    threadWithHistory("thread-read-meanwhile", 1),
  ]);
  const { scene, router, chip } = answering;
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(chip).toBeVisible();
  scene.holdMessage = true;
  await userEvent.click(page.getByRole("button", { name: "Submit message" }));
  await vi.waitFor(() =>
    expect(dispatchedCommands().some((command) => command.type === "message.dispatch")).toBe(true),
  );
  await act(() => router.navigate({ href: `/${ENVIRONMENT_ID}/thread-read-meanwhile` }));
  await expect.element(chip).not.toBeInTheDocument();
  await act(() => rejectPendingCommand("Q1 has its answer.", { answersAlreadySent: ["Q1"] }));

  const notice = page
    .getByRole("dialog")
    .filter({ hasText: "Your answer to Q1 is already in another message" });
  await expect
    .element(notice.getByText(/^Look in Thread thread-answer-other-window: .* still waits there/))
    .toBeVisible();
  await expect.element(notice.getByText(/The rest of this one was not sent/)).toBeVisible();
  expect(page.getByText("Your answer to Q1 was not sent").query()).toBeNull();
  await userEvent.click(notice.getByRole("button", { name: "Open thread" }));
  await vi.waitFor(() =>
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${scene.thread.id}`),
  );
  await expect.element(notice).not.toBeInTheDocument();
  await expect.element(page.getByTestId("composer-editor")).toHaveTextContent("Here is my answer");
  await expect.element(chip).not.toBeInTheDocument();

  // What is left goes out as a message of its own, without the answer.
  scene.holdMessage = false;
  await userEvent.click(page.getByRole("button", { name: "Submit message" }));
  const sent = () =>
    dispatchedCommands().flatMap((command) =>
      command.type === "message.dispatch" ? [command] : [],
    );
  await vi.waitFor(() => expect(sent()).toHaveLength(2));
  expect(sent()[1]!.text.trim()).toBe("Here is my answer");
  expect(sent()[1]!.context?.records ?? []).toEqual([]);
});

it("says that an answer stayed when its thread was left before it could go out", async () => {
  using answering = await answerChipScene("thread-answer-left", "open", "answer", [
    threadWithHistory("thread-gone-to", 1),
  ]);
  const { scene, router, chip } = answering;
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(chip).toBeVisible();
  let save = () => {};
  scene.saving = new Promise((resolve) => {
    save = resolve;
  });
  await userEvent.click(
    page.getByRole("region", { name: /^Q1: Which checks/ }).getByText("Unit tests"),
  );
  await userEvent.click(page.getByRole("button", { name: "Submit message" }));
  await act(() => router.navigate({ href: `/${ENVIRONMENT_ID}/thread-gone-to` }));
  await expect.element(chip).not.toBeInTheDocument();
  await act(() => save());
  await expect.element(page.getByText("Your answer to Q1 was not sent")).toBeVisible();
  expect(dispatchedCommands().filter((command) => command.type === "message.dispatch")).toEqual([]);
});

it("keeps the waiting list open while Send takes the answer", async () => {
  using answering = await answerChipScene("thread-answer-list-open");
  await using _app = await render(<AppRoot router={answering.router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(answering.chip).toBeVisible();
  await act(() => useToolSidebarStore.getState().dispatch({ type: "show", view: "questions" }));
  const panel = page.getByRole("complementary", { name: "Side panel" });
  await userEvent.click(panel.getByRole("button", { name: /^Q1 Merge checks/ }));

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await expect.element(panel).toBeVisible();
  const sent = () => dispatchedCommands().filter((command) => command.type === "message.dispatch");
  await userEvent.click(page.getByRole("button", { name: "Submit message" }));
  await vi.waitFor(() => expect(sent()).toHaveLength(1));
  await expect.element(panel).toBeVisible();

  // The panel heard of this very send and has left the question.
  await expect
    .element(panel.getByRole("button", { name: /^Q1 Merge checks/ }))
    .toHaveAttribute("aria-expanded", "false");

  // With no answer waiting there any more, a click in the message box closes it as before.
  await userEvent.click(editor);
  await expect.element(panel).not.toBeInTheDocument();
});

it("an answer chip whose question no longer waits stops Send and says why", async () => {
  using answering = await answerChipScene("thread-answer-chip-closed", "answered");
  await using _app = await render(<AppRoot router={answering.router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(answering.chip).toHaveAccessibleName(/no longer waiting\. Show/);

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Enter}");

  await expect.element(page.getByText("Your message did not send")).toBeVisible();
  expect(dispatchedCommands().filter((command) => command.type === "message.dispatch")).toEqual([]);
  await expect.element(answering.chip).toBeVisible();
});

it("unticking an answer chip's only pick keeps the chip and its popover open", async () => {
  using answering = await answerChipScene("thread-answer-chip-untick");
  await using _app = await render(<AppRoot router={answering.router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await userEvent.click(answering.chip);
  const popover = page.getByRole("dialog", { name: "Which checks should block a merge?" });
  await userEvent.click(popover.getByText("Lint"));

  await vi.waitFor(() => expect(answering.scene.workspace.revision).toBe(2));
  await expect.element(popover.getByText(/^Nothing is chosen or written/)).toBeVisible();
  await expect.element(answering.chip).toHaveAccessibleName(/no answer yet\. Show/);
});

it("stashing a message takes its answer chip along, and restoring brings it back", async () => {
  for (const entry of usePromptStashStore.getState().entries)
    usePromptStashStore.getState().takeEntry(entry.id);
  using answering = await answerChipScene("thread-answer-chip-stash");
  const { threadRef } = answering.scene;
  await using _app = await render(<AppRoot router={answering.router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(answering.chip).toHaveAccessibleName(/Lint\. Show/);

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");
  await vi.waitFor(() => expect(usePromptStashStore.getState().entries).toHaveLength(1));
  expect(usePromptStashStore.getState().entries[0]!.records).toContainEqual(
    expect.objectContaining({ kind: "artifact-answer", questionId: "Q1" }),
  );
  await expect.element(answering.chip).not.toBeInTheDocument();
  expect(
    useComposerDraftStore.getState().getComposerDraft(threadRef)?.artifactAnswers ?? [],
  ).toEqual([]);

  await userEvent.click(page.getByRole("button", { name: /^Stashed prompts/ }));
  await userEvent.click(page.getByRole("button", { name: /^Restore stashed prompt/ }));
  await expect.element(answering.chip).toHaveAccessibleName(/Lint\. Show/);
  expect(usePromptStashStore.getState().entries).toEqual([]);
});

it("restoring a stashed answer in another thread opens its own and brings it back there", async () => {
  for (const entry of usePromptStashStore.getState().entries)
    usePromptStashStore.getState().takeEntry(entry.id);
  const elsewhere = threadWithHistory("thread-answer-stash-elsewhere", 1);
  using answering = await answerChipScene("thread-answer-stash-home", "open", "answer", [
    elsewhere,
  ]);
  const { threadRef } = answering.scene;
  await using _app = await render(<AppRoot router={answering.router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(answering.chip).toHaveAccessibleName(/Lint\. Show/);
  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");
  await vi.waitFor(() => expect(usePromptStashStore.getState().entries).toHaveLength(1));

  await answering.router.navigate({ to: `/${ENVIRONMENT_ID}/${elsewhere.id}` });
  await expect.element(page.getByText("Answer 0 for thread-answer-stash-elsewhere.")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: /^Stashed prompts/ }));
  await userEvent.click(page.getByRole("button", { name: /^Restore stashed prompt/ }));

  await expect
    .poll(() => answering.router.state.location.pathname)
    .toBe(`/${ENVIRONMENT_ID}/${threadRef.threadId}`);
  await expect.element(answering.chip).toHaveAccessibleName(/Lint\. Show/);
  expect(usePromptStashStore.getState().entries).toEqual([]);
  expect(
    useComposerDraftStore.getState().getComposerDraft(threadRef)?.artifactAnswers,
  ).toHaveLength(1);
});

it.each([
  { fate: "deleted", title: "The thread of these answers was deleted" },
  { fate: "archived", title: "The thread of these answers is archived" },
])("offers the text of a stash whose thread is $fate, and keeps the stash", async (expected) => {
  const thread = threadWithHistory("thread-stash-reader", 1);
  const lost = { ...threadWithHistory("thread-stash-lost", 1), archived: true as const };
  using _environment = installFakeEnvironment(
    expected.fate === "archived" ? [thread, lost] : [thread],
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  using _stash = { [Symbol.dispose]: () => usePromptStashStore.setState({ entries: [] }) };
  using copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  const answer: ArtifactAnswerContextRecord = {
    version: 1,
    kind: "artifact-answer",
    contextId: ComposerContextId.make("answer_gone_Q1"),
    label: "Q1: Merge checks",
    artifactId: "thread-questions",
    questionId: "Q1",
    answerRevision: 1,
    title: "Q1: Merge checks",
    artifactVersion: 1,
    question: "Which checks should block a merge?",
    choice: "Lint, Unit tests",
    note: "Not the slow ones.",
  };
  const chip = formatInlineContextReference({ ...answer, kind: "artifact-answer" });
  const entry = { createdAt: "2026-01-01T00:00:00.000Z", attachments: [], droppedImageNames: [] };
  const inThread = (id: string) => scopeThreadRef(ENVIRONMENT_ID, ThreadId.make(id));
  usePromptStashStore.setState({
    entries: [
      {
        ...entry,
        id: "gone",
        prompt: `Go with ${chip} please`,
        records: [answer],
        thread: inThread(lost.id),
      },
      { ...entry, id: "here", prompt: "Still at home", thread: inThread(thread.id) },
      { ...entry, id: "plain", prompt: "No answers" },
    ],
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await userEvent.click(page.getByRole("button", { name: /^Stashed prompts/ }));
  const copyText = page.getByRole("button", { name: "Copy text" });
  await expect.element(copyText).toBeVisible();
  expect(copyText.elements()).toHaveLength(1);
  expect(copyText.element().closest("[data-stash-entry]")).toHaveAttribute(
    "data-stash-entry",
    "gone",
  );

  await userEvent.click(copyText);
  const text = [
    "Go with Q1: Merge checks please",
    "",
    "Question: Which checks should block a merge?",
    "Answer: Lint, Unit tests",
    "Note: Not the slow ones.",
  ].join("\n");
  expect(copy).toHaveBeenCalledExactlyOnceWith(text);

  // Restoring says why it cannot, instead of leaving the thread that is open.
  await userEvent.click(page.getByRole("button", { name: /^Restore stashed prompt: Go with/ }));
  const notice = page.getByRole("dialog", { name: expected.title });
  await expect.element(notice).toBeVisible();
  // By keyboard: without the app's styles the notice sits at the end of a long page, which scrolls
  // away between a mouse press and its release.
  await act(async () =>
    (notice.getByRole("button", { name: "Copy text" }).element() as HTMLElement).focus(),
  );
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(copy.mock.calls).toEqual([[text], [text]]));
  await expect.element(notice).not.toBeInTheDocument();
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${thread.id}`);
  expect(usePromptStashStore.getState().entries).toHaveLength(3);
});

it("puts Attach files just before the microphone, or send without one", async () => {
  const thread = threadWithHistory("row-attach-order", 1);
  using _environment = installFakeEnvironment([thread], { fileAttachmentMaxBytes: 1024 });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const attach = page.getByRole("button", { name: "Attach files" });
  await expect.element(attach).toBeVisible();
  const actions = attach.element().closest('[data-chat-composer-actions="right"]');
  expect(actions).not.toBeNull();
  const buttons = [...actions!.querySelectorAll("button")].filter(
    (button) => !button.closest('[data-chat-composer-footer-controls="true"]'),
  );
  const names = buttons.map((button) => button.getAttribute("aria-label"));
  const next = names[names.indexOf("Attach files") + 1];
  // The microphone follows when voice input is available; without it, send does.
  expect(["Start voice input", "Submit message"]).toContain(next);
});
