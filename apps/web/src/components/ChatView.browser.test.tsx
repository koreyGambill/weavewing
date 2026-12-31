import { createMemoryHistory } from "@tanstack/react-router";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@weave/client-runtime/environment";
import {
  ComposerContextId,
  EnvironmentId,
  type ArtifactAnswerContextRecord,
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RuntimeRequestId,
  type OrchestrationV2Subagent,
  type ScopedThreadRef,
  type ThreadQuestion,
  AuthOrchestrationOperateScope,
  AuthStandardClientScopes,
  type ThreadWorkspace,
  type VcsStatusResult,
  CommandId,
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2ThreadLaunchError,
  OrchestrationV2GetShellSnapshotError,
  OrchestrationV2PrepareSummaryHandoffError,
  CommentId,
  RunId,
  TurnItemId,
  RunAttemptId,
  ProviderThreadId,
  ScheduledTaskId,
  ThreadId,
  WS_METHODS,
  WorktreeMcpFailure,
  ThreadWorkspaceError,
  threadQuestionCitationSource,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import { executeAtomQuery } from "@weave/client-runtime/state/runtime";
import { threadQuestionAnswerRecord } from "@weave/client-runtime/state/thread-questions";
import { waitingItemDiscussRecord } from "@weave/client-runtime/state/waiting-item-references";
import { unavailableComposerContextReferences } from "@weave/shared/composerContextReferences";
import { formatInlineContextReference } from "~/lib/composerContextReferences";
import { compileResolvedKeybindingsConfig } from "@weave/shared/keybindings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as DateTime from "effect/DateTime";
import type { AuthEnvironmentScope, ReviewDiffPreviewInput } from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import { openChangeThreadFolder } from "~/components/chat/changeThreadFolderDialogState";
import { htmlPageCitationSource } from "@weave/shared/assistantCitations";
import { messageRevealNavigation } from "~/lib/assistantCitationNavigation";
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
import { useThreadContextSidebarStore } from "~/threadContextSidebarStore";
import { useWaitingToolStore } from "./questions/waitingToolState";
import { CONVERSATION_TAB_ID, getTileGroups } from "~/threadTileLayout";
import { ALL_THREADS_SCOPE, setPanelThreadScope } from "../panelThreadScope";
import { useToolSidebarStore } from "../toolSidebarStore";
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { openRevertConfirm } from "~/components/chat/ChatOverlayHosts";
import { composerRowPickerBranchAtom } from "~/components/chat/composerRowPickerBranch";
import { readEnvironmentProviders } from "~/state/environments";
import { serverEnvironment } from "~/state/server";
import { environmentSession } from "~/state/session";
import { environmentThreadDetails } from "~/state/threads";
import {
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerAssetUrls,
  answerRpc,
  answerStream,
  assistantItem,
  dispatchedCommands,
  emitThreadEvent,
  goOffline,
  hasPendingAssetUrl,
  installFakeEnvironment,
  acknowledgePendingCommand,
  emitThreadShell,
  rejectPendingCommand,
  runningRun,
  threadWithHistory,
  threadWithQuestion,
  setFakeProviders,
  setFakeServerSettings,
  userItem,
  type FakeDriver,
  type FakeThread,
  wasUnknownThreadRead,
} from "../../test/fakeEnvironment";
import { act, fakeTimers, render } from "../../test/render";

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

it("Enter on an empty prompt resumes an interrupted thread", async () => {
  const history = threadWithHistory("interrupted", 1);
  const interruptedRun = { ...history.runs[0]!, status: "interrupted" as const };
  const thread = { ...history, runs: [interruptedRun] };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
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
  await expect.element(page.getByRole("button", { name: "Resume thread" })).toBeVisible();

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Enter}");

  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ manualContinuationOfRunId: interruptedRun.id }),
    ),
  );
});

it("opening a thread or returning to the window on a touch tablet does not focus the composer", async () => {
  const realMatchMedia = window.matchMedia.bind(window);
  using _touch = vi
    .spyOn(window, "matchMedia")
    .mockImplementation((query) => realMatchMedia(query === "(pointer: coarse)" ? "all" : query));
  const first = threadWithHistory("thread-29469-a", 1);
  const second = threadWithHistory("thread-29469-b", 1);
  using _environment = installFakeEnvironment([first, second]);
  // iPad Pro 11 in landscape: the desktop layout, above max-sm.
  await page.viewport(1194, 834);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${first.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const composer = page.getByTestId("composer-editor");
  await expect.element(page.getByText(`Answer 0 for ${first.id}.`)).toBeVisible();

  // Fake frames hold the next thread entry's focus frame until the test advances it.
  using _timers = fakeTimers();
  await act(() =>
    router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ENVIRONMENT_ID, threadId: second.id },
    }),
  );
  await expect.element(page.getByText(`Answer 0 for ${second.id}.`)).toBeVisible();
  vi.advanceTimersToNextFrame();
  // Focusing the editor raises the on-screen keyboard, which shrinks the page on iPadOS.
  expect(document.activeElement).not.toBe(composer.element());

  // ChatView waits two frames after window focus before refocusing the composer.
  window.dispatchEvent(new FocusEvent("focus"));
  vi.advanceTimersToNextFrame();
  vi.advanceTimersToNextFrame();
  expect(document.activeElement).not.toBe(composer.element());
});

// Stopping short depends on which rows are measured on the way, so one thread can hide it.
it.each([0, 1, 2, 3])(
  "End reaches the last message past rows that were never measured (thread %i)",
  async (n) => {
    await using viewport = new AsyncDisposableStack();
    const initialSize = { width: window.innerWidth, height: window.innerHeight };
    viewport.defer(() => page.viewport(initialSize.width, initialSize.height));
    await page.viewport(1280, 800);
    const paragraphs = [2, 30, 5, 60, 12, 3, 45];
    const history = threadWithHistory(`end-key-${n}`, 40);
    const thread = {
      ...history,
      items: history.items.map((item, index) =>
        item.type === "assistant_message"
          ? { ...item, text: "A paragraph.\n\n".repeat(paragraphs[index % paragraphs.length]!) }
          : item,
      ),
    };
    using _environment = installFakeEnvironment([thread], { httpShell: true });
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
    );
    await router.load();
    await using _app = await render(
      <div style={{ height: 800 }}>
        <style>{appCss}</style>
        <AppRoot router={router} />
      </div>,
      { router: false },
    );
    const scroller = () => document.querySelector<HTMLElement>(".messages-timeline-scroll")!;
    const fromEnd = () => scroller().scrollHeight - scroller().clientHeight - scroller().scrollTop;

    const first = page.getByText(`${thread.id}: question 0`, { exact: true });
    const last = page.getByText(`${thread.id}: question 39`, { exact: true });
    await expect.element(last).toBeVisible();
    // The list keeps its rows transparent and undoes scrolls until it has opened at the end.
    await vi.waitFor(() => {
      const row = last.element().closest("[data-timeline-row-id]");
      expect(row?.checkVisibility({ opacityProperty: true })).toBe(true);
      expect(scroller().scrollTop).toBeGreaterThan(1_000);
      expect(fromEnd()).toBeLessThan(2);
    });

    // Home would measure rows on its way up; a jump leaves them at their estimated height.
    scroller().dispatchEvent(new WheelEvent("wheel", { deltaY: -400, bubbles: true }));
    scroller().scrollTop = 0;
    await expect.element(first).toBeInViewport();
    scroller().focus();
    await userEvent.keyboard("{End}");
    await vi.waitFor(() => {
      expect(last.query()).not.toBeNull();
      expect(fromEnd()).toBeLessThan(2);
    });
  },
);

// oxlint-disable-next-line weave/no-test-timeout-or-unreasoned-skip -- drawing seven chats before the check is work, not a hidden wait, and takes two seconds each on a busy machine
it("a mounted thread view lets go of the thread structures it has replaced", async () => {
  // Items are shared with the fixture, so a reopen's snapshot also carries the earlier updates.
  const history = threadWithHistory("updated", 3);
  const items = [...history.items];
  const updated = { ...history, items };
  const other = threadWithHistory("other", 3);
  using _environment = installFakeEnvironment([updated, other], {
    rewindToReply: true,
    httpShell: true,
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${other.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const open = async (threadId: ThreadId, text: string) => {
    await act(() =>
      router.navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: ENVIRONMENT_ID, threadId },
      }),
    );
    await expect.element(page.getByText(text).first()).toBeVisible();
  };
  const structureAtom = environmentThreadDetails.quietThreadAtom(
    scopeThreadRef(ENVIRONMENT_ID, updated.id),
  );

  // Collect six replacements across three visits to also exercise switching away.
  const shown: Array<WeakRef<object>> = [];
  await expect.element(page.getByText("Answer 2 for other.").first()).toBeVisible();
  for (let round = 0; round < 6; round++) {
    if (round % 2 === 0) {
      await open(updated.id, round === 0 ? "Answer 2 for updated." : `Update ${round - 1}.`);
    }
    const update = assistantItem(
      updated.id,
      RunId.make("updated-run-2"),
      `updated-update-${round}`,
      6 + round,
      `Update ${round}.`,
    );
    items.push(update);
    await act(() => emitThreadEvent(updated.id, { type: "turn-item.updated", payload: update }));
    await expect.element(page.getByText(`Update ${round}.`)).toBeVisible();
    shown.push(new WeakRef(appAtomRegistry.get(structureAtom)!.projection));
    if (round % 2 === 1) await open(other.id, "Answer 2 for other.");
  }
  // The thread keeps its latest structure, and the timeline may remember the one before it.
  // Undelivered browser work, such as resize notifications, can hold a replaced structure
  // through one collection. A forced collection takes about half a second on a loaded
  // machine, so waitFor's default second can end before one check finishes.
  await vi.waitFor(
    async () => {
      await cdp().send("HeapProfiler.collectGarbage");
      const kept = shown
        .slice(0, -2)
        .flatMap((structure, round) => (structure.deref() ? [round] : []));
      expect(kept).toEqual([]);
    },
    { timeout: 5_000 },
  );
}, 60_000);

const REWIND_REASONS = {
  busy: "Finish the current turn and queued work before rewinding.",
  last: "There is no later conversation to move.",
  earlier: "Rewind to here needs the provider's saved conversation.",
  offline: "Reconnect to this environment to rewind.",
};

/** A chat of two turns, and a check of what each reply's rewind button gives as its reason. */
async function openRewindReasons(name: string) {
  const thread = threadWithHistory(name, 2);
  const cleanup = new AsyncDisposableStack();
  cleanup.use(installFakeEnvironment([thread], { rewindToReply: true, httpShell: true }));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  cleanup.use(await render(<AppRoot router={router} />, { router: false }));
  const live = runningRun(thread.id, "live-run", 3, "live-user");
  return {
    startTurn: () =>
      act(async () => {
        await emitThreadEvent(thread.id, { type: "run.created", payload: live });
        await emitThreadEvent(thread.id, {
          type: "turn-item.updated",
          payload: userItem(thread.id, live.id, "live-user", 4, "Continue"),
        });
      }),
    endTurn: () =>
      act(async () => {
        await emitThreadEvent(thread.id, {
          type: "turn-item.updated",
          payload: assistantItem(thread.id, live.id, "live-assistant", 5, "All done."),
        });
        await emitThreadEvent(thread.id, {
          type: "run.updated",
          payload: { ...live, status: "completed", completedAt: live.startedAt },
        });
      }),
    expectReasons: async (...reasons: ReadonlyArray<string>) => {
      const buttons = page.getByRole("button", { name: "Rewind to here", exact: true });
      await expect.element(buttons.nth(reasons.length - 1)).toBeInTheDocument();
      for (const [reply, reason] of reasons.entries()) {
        // A banner that comes or goes can move the button from under the pointer, so try again then.
        await vi.waitFor(
          async () => {
            await userEvent.unhover(buttons.nth(reply));
            await userEvent.hover(buttons.nth(reply));
            const shown = page.getByText(reason, { exact: true });
            await expect.element(shown, { timeout: 1_500 }).toBeVisible();
          },
          { timeout: 10_000 },
        );
        await userEvent.unhover(buttons.nth(reply));
        await expect.element(page.getByText(reason, { exact: true })).not.toBeInTheDocument();
      }
    },
    [Symbol.asyncDispose]: () => cleanup.disposeAsync(),
  };
}

it("each reply says why it cannot be rewound to, also while a turn runs", async () => {
  await using chat = await openRewindReasons("rewind-reasons-running");
  await chat.expectReasons(REWIND_REASONS.earlier, REWIND_REASONS.last);
  await chat.startTurn();
  await chat.expectReasons(REWIND_REASONS.busy, REWIND_REASONS.busy);
});

it("the reply that was the last one gives another reason once a later turn has ended", async () => {
  await using chat = await openRewindReasons("rewind-reasons-ended");
  await chat.startTurn();
  await chat.endTurn();
  await chat.expectReasons(REWIND_REASONS.earlier, REWIND_REASONS.earlier, REWIND_REASONS.last);
});

it("each reply says that rewinding needs the connection once it drops", async () => {
  await using chat = await openRewindReasons("rewind-reasons-offline");
  await chat.expectReasons(REWIND_REASONS.earlier);
  using _offline = await act(() => goOffline());
  await chat.expectReasons(REWIND_REASONS.offline, REWIND_REASONS.offline);
});

/** A thread whose last question is long enough to fold, with a short answer below it. */
function threadEndingInLongMessage(name: string) {
  const history = threadWithHistory(name, 6);
  const text = Array.from({ length: 60 }, (_, line) => `Line ${line} of a long message`).join(
    "\n\n",
  );
  return {
    ...history,
    items: history.items.map((item) =>
      item.type === "user_message" && item.id === `${name}-user-5` ? { ...item, text } : item,
    ),
  };
}

const timelineScroller = () => document.querySelector(".messages-timeline-scroll")!;
const timelineFromEnd = () => {
  const { scrollHeight, clientHeight, scrollTop } = timelineScroller();
  return scrollHeight - clientHeight - scrollTop;
};

/** Waits until the list has opened at its end; until then its rows are transparent. */
async function expectOpenedAtEnd(threadId: ThreadId) {
  const answer = page.getByText(`Answer 5 for ${threadId}.`);
  await expect.element(answer).toBeVisible();
  await vi.waitFor(() => {
    expect(answer.element().checkVisibility({ opacityProperty: true })).toBe(true);
    expect(timelineFromEnd()).toBeLessThan(2);
  });
}

/** Opens the first thread in the whole app, with its styles, at the end. */
async function openTimelineAtEnd(threads: ReadonlyArray<{ readonly id: ThreadId }>) {
  const viewport = new AsyncDisposableStack();
  const initialSize = { width: window.innerWidth, height: window.innerHeight };
  viewport.defer(() => page.viewport(initialSize.width, initialSize.height));
  await page.viewport(1280, 800);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${threads[0]!.id}`] }),
  );
  await router.load();
  viewport.use(
    await render(
      <div style={{ height: 800 }}>
        <style>{appCss}</style>
        <AppRoot router={router} />
      </div>,
      { router: false },
    ),
  );
  await expectOpenedAtEnd(threads[0]!.id);
  return Object.assign(viewport, { router });
}

/** Starts a run in the thread; each call to the result grows its answer to that many lines. */
async function startAnswer(threadId: ThreadId, userMessageId = `${threadId}-new-user`) {
  const active = runningRun(threadId, `${threadId}-new`, 7, userMessageId);
  await act(() => emitThreadEvent(threadId, { type: "run.created", payload: active }));
  return async (...lengths: ReadonlyArray<number>) => {
    for (const lines of lengths) {
      const text = Array.from({ length: lines }, (_, line) => `New line ${line}`).join("\n\n");
      const answer = assistantItem(threadId, active.id, `${threadId}-answer`, 100, text, true);
      await act(() => emitThreadEvent(threadId, { type: "turn-item.updated", payload: answer }));
    }
    await expect
      .element(page.getByText(`New line ${lengths.at(-1)! - 1}`, { exact: true }))
      .toBeInViewport();
  };
}

it("unfolding a long message at the end moves nothing, and folding it follows new answers", async () => {
  const thread = threadEndingInLongMessage("unfold");
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openTimelineAtEnd([thread]);
  const message = () => [...document.querySelectorAll("[data-user-message-body]")].at(-1)!;
  const before = message().getBoundingClientRect().top;

  await page.getByRole("button", { name: "Show full message" }).click();
  await vi.waitFor(() => expect(timelineFromEnd()).toBeGreaterThan(1_000));
  expect(message().getBoundingClientRect().top).toBeCloseTo(before, 0);

  await page.getByRole("button", { name: "Show less" }).click();
  await vi.waitFor(() => expect(timelineFromEnd()).toBeLessThan(2));
  const grow = await startAnswer(thread.id);
  await grow(20, 40, 60);
});

it("follows a quote or Mark of another thread's question to its card, not to a message", async () => {
  const first = threadWithHistory("question-link-from", 6);
  const second = threadWithHistory("question-link-to", 6);
  using _environment = installFakeEnvironment([first, second]);
  await using app = await openTimelineAtEnd([first]);
  useWaitingToolStore.setState(useWaitingToolStore.getInitialState());
  const source = threadQuestionCitationSource("Q7");
  await act(() => app.router.navigate(messageRevealNavigation(ENVIRONMENT_ID, second.id, source)));
  await expect.element(page.getByText(`Answer 5 for ${second.id}.`)).toBeVisible();
  // The chat does not hold this card, so it opens in Collaboration once the chat is laid out,
  // which takes a while on a busy computer.
  await vi.waitFor(
    () =>
      expect(useWaitingToolStore.getState().openChoice).toMatchObject({
        questionId: "Q7",
        thread: { threadId: second.id },
      }),
    { timeout: 10_000 },
  );
});

it("follows a quote of an artifact's page to the artifact", async () => {
  const thread = threadWithHistory("page-link", 6);
  using _environment = installFakeEnvironment([thread]);
  await using app = await openTimelineAtEnd([thread]);
  const show = vi.spyOn(useThreadContextSidebarStore.getState(), "show");
  using _show = { [Symbol.dispose]: () => show.mockRestore() };
  const source = htmlPageCitationSource({ kind: "artifact", id: "plan", title: "Plan" });
  await act(() => app.router.navigate(messageRevealNavigation(ENVIRONMENT_ID, thread.id, source)));
  await vi.waitFor(() =>
    expect(show).toHaveBeenCalledWith(
      "links",
      expect.objectContaining({
        section: "links:artifacts",
        artifactId: "plan",
        thread: expect.objectContaining({ threadId: thread.id }),
      }),
    ),
  );
});

it.each([
  ["Scroll to end", 0],
  ["a sent message", 4],
  ["a sent message", null],
] as const)("%s follows the next answer (after a jump to answer %s)", async (how, jump) => {
  const thread = threadWithHistory(`after-jump-${how.replaceAll(" ", "-")}-${jump}`, 6);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using app = await openTimelineAtEnd([thread]);
  if (jump !== null) {
    const target = MessageId.make(`${thread.id}-assistant-${jump}`);
    await act(() =>
      app.router.navigate(messageRevealNavigation(ENVIRONMENT_ID, thread.id, target)),
    );
    await vi.waitFor(() =>
      expect(document.querySelector("[data-citation-highlighted]")?.textContent).toContain(
        `Answer ${jump}`,
      ),
    );
    expect(timelineFromEnd()).toBeGreaterThan(50);
  }

  let sent = `${thread.id}-new-user`;
  if (how === "Scroll to end") {
    await page.getByRole("button", { name: /^Scroll to end/ }).click();
    await vi.waitFor(() => expect(timelineFromEnd()).toBeLessThan(2));
  } else {
    await userEvent.click(page.getByTestId("composer-editor"));
    await userEvent.keyboard("Next question{Enter}");
    await vi.waitFor(() => {
      const command = dispatchedCommands().find(({ type }) => type === "message.dispatch");
      expect(command).toBeDefined();
      sent = (command as { readonly messageId: string }).messageId;
    });
  }
  const grow = await startAnswer(thread.id, sent);
  await act(() =>
    emitThreadEvent(thread.id, {
      type: "turn-item.updated",
      payload: userItem(thread.id, RunId.make(`${thread.id}-new`), sent, 99, "Next question"),
    }),
  );
  await expect.element(page.getByText("Next question", { exact: true })).toBeInViewport();
  await grow(5, 20, 40, 60);
});

it("follows an answer that outgrows the view right after the message was sent", async () => {
  const thread = threadWithHistory("quick-answer", 6);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openTimelineAtEnd([thread]);
  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("Next question{Enter}");
  const sent = await vi.waitFor(() => {
    const command = dispatchedCommands().find(({ type }) => type === "message.dispatch");
    if (command?.type !== "message.dispatch") throw new Error("No message was sent");
    return command.messageId;
  });
  const grow = await startAnswer(thread.id, sent);
  await grow(60);
  await grow(80);
});

/** Where each frame shows a row, from the first that has it; null for a frame that has lost it. */
function recordRow(matches: (row: Element) => boolean) {
  const tops: Array<number | null> = [];
  let recording = true;
  const record = () => {
    if (!recording) return;
    const shown = [...document.querySelectorAll("[data-timeline-row-id]")].findLast(matches);
    if (shown) tops.push(Math.round(shown.getBoundingClientRect().top));
    else if (tops.length > 0) tops.push(null);
    // oxlint-disable-next-line weave/no-frame-waits-in-browser-tests -- records where each frame shows the row; the tests wait on the record
    requestAnimationFrame(record);
  };
  // oxlint-disable-next-line weave/no-frame-waits-in-browser-tests -- records where each frame shows the row; the tests wait on the record
  requestAnimationFrame(record);
  return {
    tops,
    more: async () => {
      const enough = tops.length + 8;
      await vi.waitFor(() => expect(tops.length).toBeGreaterThan(enough));
    },
    [Symbol.dispose]: () => void (recording = false),
  };
}

it("keeps a sent message in every frame until its answer starts", async () => {
  const thread = threadWithHistory("stays", 6);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openTimelineAtEnd([thread]);
  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("Next question");
  using frames = recordRow((row) => row.textContent?.includes("Next question") === true);
  await userEvent.keyboard("{Enter}");
  const sent = await vi.waitFor(() => {
    const command = dispatchedCommands().find(({ type }) => type === "message.dispatch");
    if (command?.type !== "message.dispatch") throw new Error("No message was sent");
    return command.messageId;
  });
  await expect.element(page.getByText("Next question", { exact: true })).toBeInViewport();
  await frames.more();
  // The server writes the run, the message and its row one after another, each its own event.
  const run = runningRun(thread.id, `${thread.id}-new`, 7, sent);
  await act(() =>
    emitThreadEvent(thread.id, { type: "run.created", payload: { ...run, status: "starting" } }),
  );
  await frames.more();
  const row = userItem(thread.id, run.id, sent, 99, "Next question");
  await act(() =>
    emitThreadEvent(thread.id, {
      type: "message.updated",
      payload: {
        id: sent,
        threadId: thread.id,
        runId: run.id,
        nodeId: null,
        role: "user",
        text: "Next question",
        attachments: [],
        streaming: false,
        createdBy: "user",
        creationSource: "web",
        createdAt: run.requestedAt,
        updatedAt: run.requestedAt,
      },
    }),
  );
  await frames.more();
  await act(() => emitThreadEvent(thread.id, { type: "turn-item.updated", payload: row }));
  await frames.more();
  expect(frames.tops).not.toContain(null);
  // Following the end only ever moves it up.
  expect(frames.tops).toEqual(frames.tops.toSorted((a, b) => b! - a!));
  await expect
    .poll(() => page.getByText("Next question", { exact: true }).elements().length)
    .toBe(1);
});

it("keeps every letter typed into an edit while its waiting message goes out", async () => {
  using _stash = { [Symbol.dispose]: () => usePromptStashStore.setState({ entries: [] }) };
  const thread = threadWithHistory("typed-through", 6);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openTimelineAtEnd([thread]);
  await startAnswer(thread.id);
  const messageId = MessageId.make(`${thread.id}-waiting`);
  const waiting = runningRun(thread.id, `${thread.id}-waiting`, 8, messageId);
  const queued = { ...waiting, status: "queued" as const, queuePosition: 1 };
  await act(() => emitThreadEvent(thread.id, { type: "run.created", payload: queued }));
  await act(() =>
    emitThreadEvent(thread.id, {
      type: "message.updated",
      payload: {
        id: messageId,
        threadId: thread.id,
        runId: waiting.id,
        nodeId: null,
        role: "user",
        text: "Check the refunds",
        attachments: [],
        streaming: false,
        createdBy: "user",
        creationSource: "web",
        createdAt: waiting.requestedAt,
        updatedAt: waiting.requestedAt,
      },
    }),
  );
  const editor = page.getByTestId("composer-editor");
  const shown = () =>
    editor
      .element()
      .textContent?.replace(/[\s\u200b\ufeff]+/g, " ")
      .trim();
  await userEvent.click(editor);
  await userEvent.keyboard("Other draft");
  await page.getByRole("button", { name: "Edit queued message" }).click();
  await expect.poll(shown).toBe("Check the refunds");
  await expect.element(editor).toHaveFocus();

  await userEvent.keyboard(" for orders");
  await act(() => emitThreadEvent(thread.id, { type: "run.updated", payload: waiting }));
  await userEvent.keyboard(" over 100{Enter} today");

  const edited = "Check the refunds for orders over 100 today";
  await expect.poll(shown).toBe(edited);
  await expect
    .poll(() => usePromptStashStore.getState().entries.map(({ prompt }) => prompt), {
      timeout: 5_000,
    })
    .toEqual([edited]);
  await expect.poll(shown).toBe("Other draft");
  // Nothing here proves that the agent has the message, so the notice does not say so.
  await expect
    .element(page.getByText("Your message left the queue before you saved your edit").first())
    .toBeVisible();
  expect(dispatchedCommands().filter(({ type }) => !type.startsWith("thread.visit"))).toEqual([]);
});

it("keeps the working line while late news of the previous turn arrives", async () => {
  const thread = threadWithHistory("late-news", 6);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openTimelineAtEnd([thread]);
  await userEvent.click(page.getByTestId("composer-editor"));
  using frames = recordRow(
    (row) => row.getAttribute("data-timeline-row-id") === "working-indicator-row",
  );
  await userEvent.keyboard("Next question{Enter}");
  const sent = await vi.waitFor(() => {
    const command = dispatchedCommands().find(({ type }) => type === "message.dispatch");
    if (command?.type !== "message.dispatch") throw new Error("No message was sent");
    return command.messageId;
  });
  await frames.more();
  // Such as a removed queued message or the rest of a thread that was still loading.
  const previous = thread.runs.at(-1)!;
  await act(() =>
    emitThreadEvent(thread.id, {
      type: "run.updated",
      payload: { ...previous, completedAt: DateTime.add(previous.completedAt!, { seconds: 5 }) },
    }),
  );
  await frames.more();
  await startAnswer(thread.id, sent);
  await frames.more();
  expect(frames.tops).not.toContain(null);
});

it("opening a comment at the end still follows the next answer", async () => {
  const thread = threadWithHistory("marker", 6);
  using _environment = installFakeEnvironment([thread], { comments: true });
  await using _app = await openTimelineAtEnd([thread]);
  const text = "Answer 5 for marker.";
  const at = "2026-03-17T19:12:28.000Z";
  await act(() =>
    emitThreadEvent(thread.id, {
      type: "comment.updated",
      payload: {
        id: CommentId.make("C1"),
        threadId: thread.id,
        anchor: {
          kind: "message",
          messageId: MessageId.make("marker-assistant-5"),
          text,
          start: 0,
          end: text.length,
          prefix: "",
          suffix: "",
        },
        state: "open",
        check: { state: "off", forkThreadId: null, updatedAt: at },
        note: null,
        revisedAt: null,
        createdAt: at,
        updatedAt: at,
      },
    }),
  );
  const marker = page.getByRole("button", { name: "Comment #1" });
  await marker.click();
  await expect.element(marker).toHaveAttribute("aria-expanded", "true");
  const grow = await startAnswer(thread.id);
  await grow(20, 40, 60);
});

it("pressing a fold twice in a row at the end still follows the next answer", async () => {
  const thread = threadEndingInLongMessage("double-click");
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openTimelineAtEnd([thread]);
  page.getByRole("button", { name: "Show full message" }).element().focus();
  await userEvent.keyboard("{Enter}{Enter}");
  await expect
    .element(page.getByRole("button", { name: "Show full message" }))
    .toHaveAttribute("aria-expanded", "false");
  const grow = await startAnswer(thread.id);
  await grow(20, 40, 60);
});

it("an unfolded message that shrinks again leaves the reader following the next answer", async () => {
  const thread = threadEndingInLongMessage("shrinking-fold");
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openTimelineAtEnd([thread]);
  await page.getByRole("button", { name: "Show full message" }).click();
  await vi.waitFor(() => expect(timelineFromEnd()).toBeGreaterThan(1_000));
  // A busy browser keeps the page tall for some frames after the list has laid out less.
  const leftover = document.createElement("div");
  leftover.style.height = `${timelineScroller().scrollHeight}px`;
  timelineScroller().append(leftover);
  const long = thread.items.find((item) => item.id === "shrinking-fold-user-5")!;
  await act(() =>
    emitThreadEvent(thread.id, {
      type: "turn-item.updated",
      payload: { ...long, type: "user_message", text: "Shorter now" } as typeof long,
    }),
  );
  await expect.element(page.getByText("Shorter now", { exact: true })).toBeVisible();
  let laidOut = 0;
  await vi.waitFor(() => {
    laidOut += 1;
    expect(laidOut).toBeGreaterThan(5);
  });
  leftover.remove();
  await expectSettledAtEnd();
  const grow = await startAnswer(thread.id);
  await grow(20, 40, 60);
});

it("unfolding a message while an answer streams keeps the answer in view", async () => {
  const thread = threadEndingInLongMessage("streaming-fold");
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openTimelineAtEnd([thread]);
  const grow = await startAnswer(thread.id);
  await grow(2);
  page.getByRole("button", { name: "Show full message" }).element().focus({ preventScroll: true });
  await userEvent.keyboard("{Enter}");
  await grow(20, 40, 60);
});

it("unfolding a message and leaving at once opens the next thread at its end", async () => {
  const left = threadEndingInLongMessage("left-fold");
  const next = threadEndingInLongMessage("next-fold");
  using _environment = installFakeEnvironment([left, next]);
  await using app = await openTimelineAtEnd([left]);
  await page.getByRole("button", { name: "Show full message" }).click();
  await act(() => app.router.navigate({ href: `/${ENVIRONMENT_ID}/${next.id}` }));
  await expectOpenedAtEnd(next.id);
  const grow = await startAnswer(next.id);
  await grow(20, 40, 60);
});

/** Ends in a turn with a superseded attempt and two groups of commands, all folded. */
function threadEndingInFolds(name: string) {
  const history = threadWithHistory(name, 6);
  const run = history.runs.at(-1)!;
  const [question, answer] = history.items.slice(-2);
  if (answer?.type !== "assistant_message") throw new Error("The history ends in an answer");
  const attempt = (ordinal: number, status: "superseded" | "completed") => ({
    id: RunAttemptId.make(`${name}-attempt-${ordinal}`),
    runId: run.id,
    attemptOrdinal: ordinal,
    rootNodeId: NodeId.make(`${name}-node-${ordinal}`),
    providerInstanceId: run.providerInstanceId,
    providerThreadId: ProviderThreadId.make(`${name}-provider`),
    providerTurnId: null,
    reason: ordinal === 1 ? ("initial" as const) : ("steering_restart" as const),
    status,
    startedAt: null,
    completedAt: null,
  });
  const attempts = [attempt(1, "superseded"), attempt(2, "completed")];
  const say = (id: string, ordinal: number, text: string, of: number) => ({
    ...answer,
    id: TurnItemId.make(`${name}-${id}`),
    messageId: MessageId.make(`${name}-${id}`),
    nodeId: attempts[of]!.rootNodeId,
    ordinal,
    text,
  });
  const { messageId: _message, text: _text, streaming: _streaming, ...base } = answer;
  const commands = (group: string, from: number) =>
    Array.from({ length: 6 }, (_, index) => ({
      ...base,
      id: TurnItemId.make(`${name}-${group}-${index}`),
      nodeId: attempts[1]!.rootNodeId,
      ordinal: from + index,
      type: "command_execution" as const,
      input: `run ${group} ${index}`,
      output: Array.from({ length: 8 }, (_, line) => `Output ${line}`).join("\n"),
    }));
  return {
    ...history,
    attempts,
    items: [
      ...history.items.slice(0, -2),
      question!,
      say("first-try", 20, "A first try.\n\n".repeat(10), 0),
      say("start", 21, "Starting again.", 1),
      ...commands("early", 22),
      say("middle", 30, "Half way.", 1),
      ...commands("late", 31),
      say("answer", 40, answer.text, 1),
    ],
  };
}

/** Waits until the list stays at its end; after a fold it settles in a few steps. */
async function expectSettledAtEnd() {
  let settled = 0;
  await vi.waitFor(
    () => {
      settled = timelineFromEnd() < 2 ? settled + 1 : 0;
      expect(settled).toBeGreaterThan(5);
    },
    // On a busy computer six looks alone can take longer than the usual second.
    { timeout: 10_000 },
  );
}

const lastFold = (name: RegExp) => {
  const folds = [...timelineScroller().querySelectorAll<HTMLElement>("[aria-expanded]")];
  const fold = folds.findLast((each) => name.test(each.ariaLabel ?? each.textContent ?? ""));
  if (!fold) throw new Error(`No fold matches ${name}`);
  return fold;
};

/** Lets the list settle, then scrolls to its end as a reader would. */
async function scrollTimelineToEnd() {
  timelineScroller().dispatchEvent(new WheelEvent("wheel", { deltaY: 400, bubbles: true }));
  await vi.waitFor(() => {
    timelineScroller().scrollTop = timelineScroller().scrollHeight;
    expect(timelineFromEnd()).toBeLessThan(2);
  });
}

it.each([
  { fold: "a turn", name: /^Worked for/, inside: [] },
  { fold: "an attempt", name: /Cut off by a steer/, inside: [/^Worked for/] },
  { fold: "a group of commands", name: /^Ran 6 commands/, inside: [/^Worked for/] },
  { fold: "a command", name: /run late 5/, inside: [/^Worked for/, /^Ran 6 commands/] },
])(
  "opening and closing $fold at the end moves nothing and follows the next answer",
  async ({ fold, name, inside }) => {
    const thread = threadEndingInFolds(`folds-${fold.replaceAll(" ", "-")}`);
    using _environment = installFakeEnvironment([thread]);
    await using _app = await openTimelineAtEnd([thread]);
    for (const outer of inside) {
      await page.elementLocator(lastFold(outer)).click();
      await expect.poll(() => lastFold(outer).ariaExpanded).toBe("true");
      await scrollTimelineToEnd();
      // Content that opens is too tall for a frame, so the end reached in it is not the last one.
      await expectSettledAtEnd();
    }
    const press = async (input: "mouse" | "keyboard", expanded: "true" | "false") => {
      const top = lastFold(name).getBoundingClientRect().top;
      lastFold(name).focus({ preventScroll: true });
      if (input === "keyboard") await userEvent.keyboard("{Enter}");
      // Near its top edge, because an open command shows its output below.
      else await page.elementLocator(lastFold(name)).click({ position: { x: 40, y: 8 } });
      await expect.poll(() => lastFold(name).ariaExpanded).toBe(expanded);
      return top;
    };

    for (const input of ["mouse", "keyboard"] as const) {
      const top = await press(input, "true");
      await vi.waitFor(() => expect(timelineFromEnd()).toBeGreaterThan(2));
      expect(lastFold(name).getBoundingClientRect().top).toBeCloseTo(top, 0);
      await press(input, "false");
      await vi.waitFor(() => expect(timelineFromEnd()).toBeLessThan(2));
    }
    lastFold(name).focus({ preventScroll: true });
    await userEvent.keyboard("{Enter}{Enter}");
    await expectSettledAtEnd();
    const grow = await startAnswer(thread.id);
    await grow(20, 40, 60);
  },
);

/** A running answer with messages waiting behind it, and a film of every frame drawn since. */
async function answerWithWaitingMessages(name: string, waiting: number) {
  const thread = threadWithHistory(name, 6);
  const stack = new AsyncDisposableStack();
  stack.use(installFakeEnvironment([thread]));
  stack.use(await openTimelineAtEnd([thread]));
  const active = runningRun(thread.id, `${name}-new`, 7, `${name}-new-user`);
  const say = (text: string) =>
    act(() =>
      emitThreadEvent(thread.id, {
        type: "turn-item.updated",
        payload: assistantItem(thread.id, active.id, `${name}-answer`, 100, text, true),
      }),
    );
  await act(() => emitThreadEvent(thread.id, { type: "run.created", payload: active }));
  await say("Start.");
  for (let index = 0; index < waiting; index += 1) {
    const run = runningRun(thread.id, `${name}-wait-${index}`, 8 + index, `${name}-wait-${index}`);
    const payload = { ...run, status: "queued" as const, queuePosition: index + 1 };
    await act(() => emitThreadEvent(thread.id, { type: "run.created", payload }));
  }
  const message = await vi.waitFor(() => {
    const found = timelineScroller().querySelectorAll("[data-thread-queue] li");
    expect(found.length).toBe(waiting);
    return found[found.length - 1]!;
  });
  await expectSettledAtEnd();
  const frames: Array<{ bottom: number; fromEnd: number }> = [];
  let filming = true;
  stack.defer(() => void (filming = false));
  const film = () => {
    if (!filming) return;
    const drawn = new IntersectionObserver(([entry]) => {
      drawn.disconnect();
      if (!filming) return;
      frames.push({
        bottom: Math.round(entry!.boundingClientRect.bottom),
        fromEnd: Math.round(timelineFromEnd()),
      });
    });
    drawn.observe(message);
    // oxlint-disable-next-line weave/no-frame-waits-in-browser-tests -- records what each frame drew; the tests wait on the record
    requestAnimationFrame(film);
  };
  film();
  await vi.waitFor(() => expect(frames.length).toBeGreaterThan(2));
  return {
    frames,
    rest: frames.at(-1)!.bottom,
    message,
    say,
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}
const CODE_BLOCK = `Start.\n\n\`\`\`ts\n${"const value = compute();\n".repeat(14)}\`\`\``;

it("keeps a waiting message in place while a block of the answer glides in behind it", async () => {
  await using answer = await answerWithWaitingMessages("waiting-in-place", 1);
  const scroller = timelineScroller();
  const scrollTo = scroller.scrollTo.bind(scroller) as (to: ScrollToOptions) => void;
  const moves: Array<{ behavior: ScrollBehavior | undefined; distance: number }> = [];
  using _scrollTo = vi.spyOn(scroller, "scrollTo").mockImplementation(((to: ScrollToOptions) => {
    moves.push({
      behavior: to.behavior,
      distance: Math.abs((to.top ?? scroller.scrollTop) - scroller.scrollTop),
    });
    scrollTo(to);
  }) as typeof scroller.scrollTo);
  await answer.say(CODE_BLOCK);
  // Drawn below the view first, so the answer has a way to go.
  await vi.waitFor(() => expect(answer.frames.some(({ fromEnd }) => fromEnd > 200)).toBe(true));
  await expectSettledAtEnd();
  expect(new Set(answer.frames.map(({ bottom }) => bottom))).toEqual(new Set([answer.rest]));
  // Asked of the browser, because a busy computer can draw the whole glide in a few frames.
  // The list jumps up to 50 pixels when a glide ends beside its target.
  const long = moves.filter(({ distance }) => distance > 50);
  expect(new Set(long.map(({ behavior }) => behavior))).toEqual(new Set(["smooth"]));
});

it("takes a waiting message along when the reader scrolls up from the end", async () => {
  await using answer = await answerWithWaitingMessages("waiting-scrolled", 1);
  timelineScroller().dispatchEvent(new WheelEvent("wheel", { deltaY: -200, bubbles: true }));
  timelineScroller().scrollTop -= 200;
  await vi.waitFor(() =>
    expect(Math.round(answer.message.getBoundingClientRect().bottom)).toBe(answer.rest + 200),
  );
});

it("lets the end of the chat move along where a theme makes the surface translucent", async () => {
  await using answer = await answerWithWaitingMessages("waiting-translucent", 1);
  const surface = timelineScroller().closest<HTMLElement>(".bg-background")!;
  surface.style.backgroundColor = "rgb(20 40 60 / 50%)";
  // The surface is read when the end or the view changes its size.
  await page.viewport(1280, 780);
  await answer.say(CODE_BLOCK);
  await vi.waitFor(() =>
    expect(Math.max(...answer.frames.map(({ bottom }) => bottom))).toBeGreaterThan(
      answer.rest + 200,
    ),
  );
});

it("lets a tall end of the chat move along, so that it does not cover the answer", async () => {
  await using answer = await answerWithWaitingMessages("waiting-tall", 3);
  await answer.say(CODE_BLOCK);
  await vi.waitFor(() =>
    expect(Math.max(...answer.frames.map(({ bottom }) => bottom))).toBeGreaterThan(
      answer.rest + 200,
    ),
  );
  await expectSettledAtEnd();
  expect(Math.round(answer.message.getBoundingClientRect().bottom)).toBe(answer.rest);
});

it("selecting a side-chat tab focuses that side chat's composer", async () => {
  const parent = threadWithHistory("focus-parent", 1);
  // Side chats stay in the shell while the server trims older settled top-level rows.
  const sideChat = (name: string) => ({
    ...threadWithHistory(name, 1),
    sideChatOf: parent.id,
    olderSettled: true as const,
  });
  const side = sideChat("focus-side");
  const otherSide = sideChat("focus-other-side");
  await page.viewport(1400, 900);
  using _environment = installFakeEnvironment([parent, side, otherSide]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const parentRef = scopeThreadRef(ENVIRONMENT_ID, parent.id);
  useRightPanelStore.getState().openSideChat(parentRef, otherSide.id);
  useRightPanelStore.getState().openSideChat(parentRef, side.id);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${parent.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  using _focus = { [Symbol.dispose]: startWorkspaceFocus() };
  const mainEditor = screen.getByRole("textbox", { name: `Message ${parent.title}`, exact: true });
  const sideEditor = screen.getByRole("textbox", { name: `Message ${side.title}`, exact: true });
  await expect.element(sideEditor).toBeVisible();
  await userEvent.click(mainEditor);
  await userEvent.keyboard("main draft");

  await userEvent.click(screen.getByRole("tab", { name: otherSide.title, exact: true }));
  const otherEditor = screen.getByRole("textbox", {
    name: `Message ${otherSide.title}`,
    exact: true,
  });
  await expect.element(otherEditor).toHaveFocus();
  await userEvent.keyboard("other draft");
  await expect.element(otherEditor).toHaveTextContent("other draft");

  await userEvent.click(screen.getByRole("tab", { name: side.title, exact: true }));
  await expect.element(sideEditor).toHaveFocus();
  await expect.element(mainEditor).toHaveTextContent("main draft");
});

// On macOS the default shortcut toggles the sidebar strip instead of the thread panel.
const contextShortcut = compileResolvedKeybindingsConfig([
  { key: "mod+shift+b", command: "threadPanel.toggle" },
]);

it("shows no card left open in a saved thread's chat, and opens its Context on the first shortcut", async () => {
  await import("~/index.css");
  await using viewport = new AsyncDisposableStack();
  const initial = { width: window.innerWidth, height: window.innerHeight };
  viewport.defer(() => page.viewport(initial.width, initial.height));
  await page.viewport(1560, 860);
  const thread = threadWithHistory("legacy-inline-details", 3);
  using _environment = installFakeEnvironment([thread], { keybindings: contextShortcut });
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  useRightPanelStore.getState().setThreadPanelOpen(threadRef, "inline", true);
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
  await using _panel = {
    [Symbol.asyncDispose]: () =>
      act(() => useToolSidebarStore.getState().dispatch({ type: "close" })),
  };
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const tile = document.querySelector<HTMLElement>("[data-chat-canvas]")!;
  expect(tile.querySelector("[data-thread-details-panel]")).toBeNull();
  // The context meter opens its quick look even with no usage yet, and that opens the panel.
  await userEvent.click(page.getByRole("button", { name: /^Context:/ }));
  const inspector = page.getByRole("region", { name: "Context inspector" });
  await userEvent.click(inspector.getByRole("button", { name: "Open in panel" }));
  const sidePanel = page.getByRole("complementary", { name: "Side panel" });
  await expect.element(sidePanel.getByRole("region", { name: "Context" })).toBeVisible();
  await expect.element(inspector).toBeVisible();
  expect(tile.querySelector("[data-thread-details-panel]")).toBeNull();
  await userEvent.keyboard("{ControlOrMeta>}{Shift>}b{/Shift}{/ControlOrMeta}");
  await vi.waitFor(() => expect(useToolSidebarStore.getState().open).toBe(false));
  await userEvent.keyboard("{ControlOrMeta>}{Shift>}b{/Shift}{/ControlOrMeta}");
  await vi.waitFor(() =>
    expect(useToolSidebarStore.getState()).toMatchObject({ open: true, view: "details" }),
  );
  expect(tile.querySelector("[data-thread-details-panel]")).toBeNull();
});

it("shows agent counts in the row under the composer and agents in Thread Details", async () => {
  await import("~/index.css");
  await using viewport = new AsyncDisposableStack();
  const initial = { width: window.innerWidth, height: window.innerHeight };
  viewport.defer(() => page.viewport(initial.width, initial.height));
  await page.viewport(1560, 860);

  const thread = threadWithHistory("workspace-actions", 1);
  const child = {
    ...threadWithHistory("workspace-side-chat", 1),
    sideChatOf: thread.id,
  };
  using _environment = installFakeEnvironment([thread, child], { keybindings: contextShortcut });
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
  const card = page.getByRole("region", { name: "Thread details" });
  await expect.element(card).not.toBeInTheDocument();

  const now = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
  for (const status of ["running", "failed", "completed"] as const) {
    const agent = {
      id: NodeId.make(`fixture-${status}`),
      threadId: thread.id,
      runId: null,
      parentNodeId: NodeId.make("fixture-parent"),
      origin: "provider_native",
      createdBy: "agent",
      driver: ProviderDriverKind.make("codex"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      providerThreadId: null,
      childThreadId: null,
      nativeTaskRef: null,
      prompt: "Check the composer.",
      title: `Fixture ${status} agent`,
      model: null,
      status,
      result: null,
      startedAt: now,
      completedAt: status === "running" ? null : now,
      updatedAt: now,
    } satisfies OrchestrationV2Subagent;
    await act(() => emitThreadEvent(thread.id, { type: "subagent.updated", payload: agent }));
  }
  const lineageControl = page.getByRole("button", {
    name: "Agents: 1 working, 1 failed, 1 done",
  });
  // The dot carries the status, so the row shows only the number.
  await vi.waitFor(() => expect(lineageControl.element().textContent).toBe("1"));
  await lineageControl.click();
  const lineage = page.getByRole("region", { name: "Agents in this thread" });
  const agent = lineage.getByRole("button", { name: /Fixture running agent/ });
  await agent.click();
  await expect.element(lineage.getByText("Check the composer.")).toBeVisible();
  await userEvent.keyboard("{Escape}");

  await expect.element(lineage, { timeout: 2500 }).not.toBeInTheDocument();
  await page.viewport(690, 860);
  await lineageControl.click();
  await expect
    .element(lineage.getByRole("button", { name: /Fixture running agent/ }))
    .toBeVisible();
  await userEvent.keyboard("{Escape}");

  await using _panel = {
    [Symbol.asyncDispose]: () =>
      act(() => useToolSidebarStore.getState().dispatch({ type: "close" })),
  };
  await lineageControl.click();
  await lineage.getByRole("button", { name: "Open in panel" }).click();
  const sidePanel = page.getByRole("complementary", { name: "Side panel" });
  const panelAgent = sidePanel.getByRole("button", { name: /Fixture running agent/ });
  await expect.element(panelAgent).toBeVisible();
  await expect
    .element(lineage.getByRole("button", { name: /Fixture running agent/ }))
    .toBeVisible();
  // The next click elsewhere, here in the panel, closes the unpinned quick look.
  await panelAgent.click();
  await expect.element(lineage).not.toBeInTheDocument();
  await expect.element(card).not.toBeInTheDocument();
});

it("opens the agents list and the thread menu's entries by keyboard, returning focus", async () => {
  await import("~/index.css");
  await using viewport = new AsyncDisposableStack();
  const initial = { width: window.innerWidth, height: window.innerHeight };
  viewport.defer(() => page.viewport(initial.width, initial.height));
  await page.viewport(1400, 860);

  const thread = {
    ...threadWithHistory("row-keyboard", 1),
    olderSettled: true as const,
    worktreePath: "/workspace/row-keyboard",
  };
  using _environment = installFakeEnvironment([thread], {
    vcsStatus: {
      _tag: "snapshot",
      local: {
        isRepo: true,
        hasPrimaryRemote: true,
        isDefaultRef: true,
        refName: "feature/row-under-the-composer-keyboard",
        hasWorkingTreeChanges: false,
        workingTree: { files: [], insertions: 0, deletions: 0 },
      },
      remote: null,
    },
  });
  using _bookmarks = answerRpc(WS_METHODS.messageFollowUpsList, () =>
    Effect.succeed([
      {
        threadId: thread.id,
        threadTitle: thread.title,
        messageId: MessageId.make("row-keyboard-bookmark"),
        role: "assistant" as const,
        todo: false,
        excerpt: "Bookmarked reply",
        flaggedAt: "2026-01-01T00:00:00.000Z",
        doneAt: null,
      },
    ]),
  );
  using _refs = answerRpc(WS_METHODS.vcsListRefs, () =>
    Effect.succeed({
      refs: [
        {
          name: "feature/row-under-the-composer-keyboard",
          current: true,
          isDefault: false,
          worktreePath: null,
        },
      ],
      isRepo: true,
      hasPrimaryRemote: true,
      nextCursor: null,
      totalCount: 1,
    }),
  );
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
  const now = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
  await act(() =>
    emitThreadEvent(thread.id, {
      type: "subagent.updated",
      payload: {
        id: NodeId.make("row-keyboard-agent"),
        threadId: thread.id,
        runId: null,
        parentNodeId: NodeId.make("row-keyboard-parent"),
        origin: "provider_native",
        createdBy: "agent",
        driver: ProviderDriverKind.make("codex"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerThreadId: null,
        childThreadId: null,
        nativeTaskRef: null,
        prompt: "Review the row.",
        title: "Row reviewer",
        model: null,
        status: "running",
        result: null,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
      } satisfies OrchestrationV2Subagent,
    }),
  );

  const agents = page.getByRole("button", { name: "Agents: 1 working" });
  // Let the newly opened thread finish focusing its editor before moving to the row.
  await expect
    .element(page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true }))
    .toHaveFocus();
  (await agents.element()).focus();
  await expect.element(agents).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  const agentsList = page.getByRole("region", { name: "Agents in this thread" });
  await expect.element(agentsList.getByRole("button", { name: /Row reviewer/ })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(agentsList).not.toBeInTheDocument();
  await expect.element(agents).toHaveFocus();

  // Collaboration takes a permanent slot. The menu is needed only if something overflowed.
  const menuButton = page.getByRole("button", { name: "Thread menu", includeHidden: true });
  await vi.waitFor(() => {
    const overflowed = document.querySelector("[data-composer-row-item][data-in-menu]");
    if (overflowed) expect(menuButton.element()).toBeVisible();
    else expect(menuButton.element()).not.toBeVisible();
  });
  const menu = page.getByRole("menu");

  // Narrow enough that the branch leaves the row for the menu.
  await page.viewport(390, 860);
  await vi.waitFor(() =>
    expect(
      document.querySelector('[data-composer-row-item="branch"][data-in-menu]'),
    ).not.toBeNull(),
  );
  (await menuButton.element()).focus();
  await userEvent.keyboard("{Enter}");
  // The menu lists items that left the row before its own entries, and opens on the first.
  // The thread's metadata still says main; the row names the checkout's ref, as the picker does.
  const branchRow = menu.getByRole("menuitem", {
    name: /^feature\/row-under-the-composer-keyboard\s*Branch$/,
  });
  await expect.element(branchRow, { timeout: 3000 }).toHaveFocus();
  expect(menu.getByRole("menuitem", { name: /bookmark|computer/i }).query()).toBeNull();
  await userEvent.keyboard("{Enter}");
  const branchPicker = page.getByRole("listbox");
  await expect.element(branchPicker).toBeVisible();
  const menuRect = (await menuButton.element()).getBoundingClientRect();
  const pickerRect = (await branchPicker.element()).getBoundingClientRect();
  expect(pickerRect.bottom).toBeLessThanOrEqual(menuRect.top);
  await userEvent.keyboard("{Escape}");
  await expect.element(branchPicker).not.toBeInTheDocument();
  await expect.element(menuButton).toHaveFocus();
});

async function renderRowAtWidth(
  name: string,
  worktreePath: string | null,
  width: number,
  shell?: FakeThread["shell"],
  checkout: {
    readonly refName: string;
    readonly pr: VcsStatusResult["pr"];
  } = { refName: "feature/row-under-the-composer-sweep", pr: null },
  environment: {
    readonly threadHandoff?: boolean;
    readonly scopes?: ReadonlyArray<AuthEnvironmentScope>;
  } = {},
) {
  await import("~/index.css");
  const stack = new AsyncDisposableStack();
  const initial = { width: window.innerWidth, height: window.innerHeight };
  stack.defer(() => page.viewport(initial.width, initial.height));
  await page.viewport(width, 860);
  const thread = {
    ...threadWithHistory(name, 1),
    olderSettled: true as const,
    ...(worktreePath === null ? {} : { worktreePath }),
    ...(shell ? { shell } : {}),
  };
  stack.use(
    installFakeEnvironment([thread], {
      ...environment,
      vcsStatus: {
        _tag: "snapshot",
        local: {
          isRepo: true,
          hasPrimaryRemote: true,
          isDefaultRef: true,
          refName: checkout.refName,
          hasWorkingTreeChanges: false,
          workingTree: { files: [], insertions: 0, deletions: 0 },
        },
        remote:
          checkout.pr === null
            ? null
            : { hasUpstream: true, aheadCount: 0, behindCount: 0, pr: checkout.pr },
      },
    }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  stack.use(
    await render(<AppRoot router={router} />, {
      // AppRoot brings its own router.
      router: false,
    }),
  );
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  return stack.move();
}

const branchInMenu = () =>
  document.querySelector('[data-composer-row-item="branch"][data-in-menu]') !== null;

it("returns the branch from the thread menu when the row widens again", async () => {
  // A folder named like the project gives a short label with no room to shorten, so only
  // the width the row charges for the thread menu decides whether the branch fits.
  await using _row = await renderRowAtWidth("row-sweep", "/w/render", 1280);
  await vi.waitFor(() => expect(branchInMenu()).toBe(false));
  // Two widths from the review's sweep: narrow until the branch leaves, then widen back.
  await page.viewport(320, 860);
  await vi.waitFor(() => expect(branchInMenu()).toBe(true));
  await page.viewport(1280, 860);
  await vi.waitFor(() => expect(branchInMenu()).toBe(false), { timeout: 3000 });
});

const inMenu = (id: string) =>
  document.querySelector(`[data-composer-row-item="${id}"][data-in-menu]`) !== null;
const inRow = (id: string) =>
  document.querySelector(`[data-composer-row-item="${id}"]:not([data-in-menu])`) !== null;

it("returns the chips and the branch from the thread menu when the row widens again", async () => {
  using _tasks = answerRpc(WS_METHODS.scheduledTasksSubscribeSummaries, () =>
    Stream.concat(
      Stream.make({
        tasks: [{ id: "nightly-task", title: "Nightly sweep", threadId: null, enabled: true }],
      }),
      Stream.never,
    ),
  );
  // An earlier test's environment may still hold the stream, so subscribe again for this answer.
  appAtomRegistry.refresh(
    serverEnvironment.scheduledTaskSummariesLive({ environmentId: ENVIRONMENT_ID, input: {} }),
  );
  await using _row = await renderRowAtWidth("row-chips", "/w/render", 1280, {
    automationTaskId: ScheduledTaskId.make("nightly-task"),
    pullRequests: [
      {
        host: "github.com",
        repository: "acme/render",
        number: 42,
        url: "https://github.com/acme/render/pull/42",
        source: "manual",
        linkedAt: "2026-01-01T00:00:00.000Z",
        snapshot: {
          state: "open",
          title: "Show the retry count",
          headBranch: "feature/retry-count",
          baseBranch: "main",
          isDraft: false,
          updatedAt: null,
          syncedAt: "2026-01-01T00:00:00.000Z",
        },
        stack: null,
      },
    ],
  });
  const pullRequest = page.getByRole("link", { name: /#42/ });
  await expect.element(pullRequest).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: /^Automation: Nightly sweep/ }))
    .toBeVisible();
  await vi.waitFor(() => expect(["branch", "pull-request", "automation"].every(inRow)).toBe(true));

  await page.viewport(260, 860);
  await vi.waitFor(() => expect(["branch", "pull-request", "automation"].every(inMenu)).toBe(true));
  // Each chip's thread menu row shows the chip's own value.
  await page.getByRole("button", { name: "Thread menu" }).click();
  const menu = page.getByRole("menu");
  await expect
    .element(menu.getByRole("menuitem", { name: /#42/ }))
    .toHaveTextContent("#42Pull request");
  await expect
    .element(menu.getByRole("menuitem", { name: /^Automation: Nightly sweep/ }))
    .toHaveTextContent("Automations1");
  await userEvent.keyboard("{Escape}");

  await page.viewport(1280, 860);
  await vi.waitFor(() => expect(["branch", "pull-request", "automation"].every(inRow)).toBe(true), {
    timeout: 3000,
  });
});

it("drops the automation chip when the automation that started the thread is deleted", async () => {
  const nightly = { id: "nightly-task", title: "Nightly sweep", threadId: null, enabled: true };
  using summaries = answerStream(WS_METHODS.scheduledTasksSubscribeSummaries);
  appAtomRegistry.refresh(
    serverEnvironment.scheduledTaskSummariesLive({ environmentId: ENVIRONMENT_ID, input: {} }),
  );
  await using _row = await renderRowAtWidth("row-deleted-origin", "/w/render", 1280, {
    automationTaskId: ScheduledTaskId.make("nightly-task"),
  });
  await summaries.emit({ tasks: [nightly] });
  const chip = page.getByRole("button", { name: /^Automation: Nightly sweep/ });
  await expect.element(chip).toBeVisible();
  // The server's list after the task is deleted no longer holds it.
  await act(() => summaries.emit({ tasks: [] }));
  await expect.element(chip).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("button", { name: "Automations: none on this thread" }))
    .toBeVisible();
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

it("offers Automations with a count of the active ones, hidden at zero", async () => {
  using summaries = answerStream<{ tasks: ReadonlyArray<unknown> }>(
    WS_METHODS.scheduledTasksSubscribeSummaries,
  );
  appAtomRegistry.refresh(
    serverEnvironment.scheduledTaskSummariesLive({ environmentId: ENVIRONMENT_ID, input: {} }),
  );
  await using _row = await renderRowAtWidth("row-active-automations", "/w/render", 1280);
  await summaries.emit({ tasks: [] });
  const automations = page.getByRole("button", { name: /^Automations?:/ });
  await vi.waitFor(() => expect(automations.element().textContent).toBe(""));
  await act(() =>
    summaries.emit({
      tasks: [
        { id: "hourly", title: "Hourly check", threadId: "row-active-automations", enabled: true },
        { id: "daily", title: "Daily digest", threadId: "row-active-automations", enabled: true },
        { id: "paused", title: "Paused sweep", threadId: "row-active-automations", enabled: false },
      ],
    }),
  );
  await vi.waitFor(() => expect(automations.element().textContent).toBe("2"));
  await automations.click();
  // Its quick look lists every automation here and opens the full tool.
  const quickLook = page.getByRole("region", { name: /Automations/ });
  await expect.element(quickLook.getByText(/Paused sweep/)).toBeVisible();
  await expect.element(quickLook.getByRole("button", { name: "Open in panel" })).toBeVisible();
});

it("gathers Hand off, Fork and Side chat under one composer menu that never sends", async () => {
  await import("~/index.css");
  await using viewport = new AsyncDisposableStack();
  const initial = { width: window.innerWidth, height: window.innerHeight };
  viewport.defer(() => page.viewport(initial.width, initial.height));
  await page.viewport(1400, 860);
  const thread = threadWithHistory("row-side-chat", 1);
  using _environment = installFakeEnvironment([thread], { sideChats: true, summaryHandoff: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  useComposerDraftStore.getState().setPrompt(threadRef, "Keep this draft");
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const menu = page.getByRole("button", { name: "Hand off, fork, side chat, or location" });
  await expect.element(menu).toBeVisible();
  for (const name of ["Hand off", "Fork conversation", "Open a side chat"]) {
    await expect.element(page.getByRole("button", { name, exact: true })).not.toBeInTheDocument();
  }

  await menu.click();
  for (const name of ["Hand off", "Fork conversation", "Open a side chat"]) {
    await expect.element(page.getByRole("menuitem", { name, exact: true })).toBeVisible();
  }
  expect(dispatchedCommands().some((command) => command.type === "message.dispatch")).toBe(false);
  expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt).toBe(
    "Keep this draft",
  );

  await page.getByRole("menuitem", { name: "Hand off", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Hand off summary" });
  await expect.element(dialog).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(menu).toHaveFocus();
  expect(dispatchedCommands().some((command) => command.type === "message.dispatch")).toBe(false);
  expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt).toBe(
    "Keep this draft",
  );
  // Side chat was the thread menu's only entry here, so the menu now has nothing to offer.
  expect(document.querySelector("[data-composer-row-menu]")?.hasAttribute("inert")).toBe(true);
});

type SummaryHandoffAnswer = Effect.Effect<
  { readonly kind: "summary"; readonly text: string; readonly truncated: boolean },
  OrchestrationV2PrepareSummaryHandoffError
>;

/** Opens a thread with a draft and its Hand off dialog; `answers` are what the summary requests get. */
async function openSummaryHandoff(id: string, answers: ReadonlyArray<SummaryHandoffAnswer> = []) {
  await import("~/index.css");
  const stack = new AsyncDisposableStack();
  const initial = { width: window.innerWidth, height: window.innerHeight };
  stack.defer(() => page.viewport(initial.width, initial.height));
  await page.viewport(1400, 860);
  const thread = threadWithHistory(id, 1);
  stack.use(
    installFakeEnvironment([thread], {
      // Thread commands run one at a time, so an unanswered visit would hold the summary request.
      acceptCommands: true,
      summaryHandoff: true,
      summaryHandoffOptions: true,
    }),
  );
  const calls: unknown[] = [];
  stack.use(
    answerRpc(ORCHESTRATION_V2_WS_METHODS.prepareSummaryHandoff, (input: unknown) => {
      calls.push(input);
      return answers[calls.length - 1] ?? Effect.never;
    }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  useComposerDraftStore.getState().setPrompt(threadRef, "Keep this draft");
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  // AppRoot brings its own router.
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const menu = page.getByRole("button", { name: "Hand off, fork, side chat, or location" });
  const dialog = page.getByRole("dialog", { name: "Hand off summary" });
  const open = async () => {
    await menu.click();
    await page.getByRole("menuitem", { name: "Hand off", exact: true }).click();
    await expect.element(dialog).toBeVisible();
  };
  await open();
  return Object.assign(stack, {
    calls,
    dialog,
    generate: dialog.getByRole("button", { name: "Generate summary" }),
    menu,
    open,
    pickModel: async (name: RegExp) => {
      await dialog.getByRole("button", { name: "Summary model" }).click();
      await page.getByRole("option", { name }).click();
    },
    thread,
    expectNothingSent: () => {
      expect(dispatchedCommands().some(({ type }) => type === "message.dispatch")).toBe(false);
      expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt).toBe(
        "Keep this draft",
      );
    },
  });
}

it("opens Hand off idle, and Cancel forgets the chosen summary model", async () => {
  await using handoff = await openSummaryHandoff("row-handoff-idle");
  const { calls, dialog, generate, menu, open, pickModel } = handoff;
  await pickModel(/GPT-5\.5/);
  await expect
    .element(dialog.getByText("A different model summarizes saved messages."))
    .toBeVisible();
  await expect
    .element(
      dialog.getByText(
        /to the selected model and uses its tokens\. The source model is not called\./,
      ),
    )
    .toBeVisible();
  await expect.element(generate).toBeEnabled();
  // This server does not advertise saved-context handoffs, so the no-model choice is not offered.
  await expect
    .element(dialog.getByRole("button", { name: "Build without a model" }))
    .not.toBeInTheDocument();

  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(menu).toHaveFocus();
  await open();
  await expect
    .element(dialog.getByText("A different model summarizes saved messages."))
    .not.toBeInTheDocument();
  expect(calls).toHaveLength(0);
  handoff.expectNothingSent();
});

it("requests a summary only when Generate summary is clicked, and Cancel forgets it", async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await using handoff = await openSummaryHandoff("row-handoff-generate", [
    Effect.promise(() => held).pipe(
      Effect.as({ kind: "summary" as const, text: "Summary of the work.", truncated: false }),
    ),
  ]);
  const { calls, dialog, generate, open, thread } = handoff;
  const text = dialog.getByRole("textbox", { name: "Handoff text" });
  expect(calls).toHaveLength(0);
  await generate.click();
  await expect.element(generate).toBeDisabled();
  await vi.waitFor(() => expect(calls).toEqual([{ threadId: thread.id }]));
  release();
  await expect.element(text).toHaveValue("Summary of the work.");
  expect(calls).toHaveLength(1);

  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await open();
  await expect.element(generate).toBeVisible();
  await expect.element(text).not.toBeInTheDocument();
  handoff.expectNothingSent();
});

it("retries a failed summary with the model chosen since, and only when asked", async () => {
  await using handoff = await openSummaryHandoff("row-handoff-retry", [
    Effect.fail(new OrchestrationV2PrepareSummaryHandoffError({ cause: "Unavailable" })),
  ]);
  const { calls, dialog, generate, pickModel, thread } = handoff;
  await pickModel(/GPT-5\.5/);
  await generate.click();
  const retry = dialog.getByRole("button", { name: "Retry" });
  await expect.element(retry).toBeEnabled();
  expect(calls[0]).toMatchObject({ strategy: "portable" });
  await pickModel(/GPT-5\.4/);
  expect(calls).toHaveLength(1);
  await retry.click();
  await vi.waitFor(() => expect(calls[1]).toEqual({ threadId: thread.id }));
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  expect(calls).toHaveLength(2);
  handoff.expectNothingSent();
});

it("builds a handoff without a model only when asked, and never falls back to one", async () => {
  await import("~/index.css");
  await using viewport = new AsyncDisposableStack();
  const initial = { width: window.innerWidth, height: window.innerHeight };
  viewport.defer(() => page.viewport(initial.width, initial.height));
  await page.viewport(1400, 860);
  const thread = threadWithHistory("row-handoff-saved", 1);
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    summaryHandoff: true,
    summaryHandoffOptions: true,
    summaryHandoffSavedContext: true,
  });
  const calls: unknown[] = [];
  using _prepare = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.prepareSummaryHandoff,
    (input: unknown) => {
      calls.push(input);
      return calls.length === 1
        ? Effect.fail(new OrchestrationV2PrepareSummaryHandoffError({ cause: "Unavailable" }))
        : Effect.succeed({
            kind: "saved_context",
            text: "## Limits\n- Older messages have not been imported.",
            truncated: true,
          });
    },
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await page.getByRole("button", { name: "Hand off, fork, side chat, or location" }).click();
  await page.getByRole("menuitem", { name: "Hand off", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Hand off summary" });
  await expect
    .element(dialog.getByText(/It sends nothing to a provider and uses no tokens\./))
    .toBeVisible();
  // A smaller writer is chosen for Generate summary; the no-model choice must not carry it.
  await dialog.getByRole("button", { name: "Summary model" }).click();
  await page.getByRole("option", { name: /GPT-5\.5/ }).click();
  expect(calls).toHaveLength(0);

  await dialog.getByRole("button", { name: "Build without a model" }).click();
  const retry = dialog.getByRole("button", { name: "Retry without a model" });
  await expect.element(retry).toBeEnabled();
  await expect
    .element(dialog.getByRole("button", { name: "Generate summary" }))
    .not.toBeInTheDocument();
  await retry.click();
  await expect
    .element(dialog.getByRole("textbox", { name: "Handoff text" }))
    .toHaveValue("## Limits\n- Older messages have not been imported.");
  await expect
    .element(dialog.getByText(/Built from saved records without a model\./))
    .toBeVisible();
  await expect.element(dialog.getByText(/Only the most recent text fit/)).not.toBeInTheDocument();
  await expect.element(dialog.getByText("You changed the summary model.")).not.toBeInTheDocument();
  expect(calls).toEqual([
    { threadId: thread.id, strategy: "saved_context" },
    { threadId: thread.id, strategy: "saved_context" },
  ]);
  expect(dispatchedCommands().some((command) => command.type === "message.dispatch")).toBe(false);
});

it("hides the branch's pull request while the branch picker shows another ref", async () => {
  const pr = {
    number: 7,
    title: "Show the retry count",
    url: "https://github.com/acme/render/pull/7",
    baseRef: "main",
    headRef: "feature/row-pr",
    state: "open" as const,
  };
  await using _row = await renderRowAtWidth(
    "row-branch-pr",
    // Its own checkout, so no earlier test's cached status for "/w/render" answers first.
    "/w/render-branch-pr",
    1280,
    { branch: "feature/row-pr" },
    { refName: "feature/row-pr", pr },
  );
  const chip = page.getByRole("link", { name: /#7/ });
  await expect.element(chip).toBeVisible();
  const pickerBranch = composerRowPickerBranchAtom(
    scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("row-branch-pr"))),
  );
  // The row's picker reports the ref it shows.
  expect(appAtomRegistry.get(pickerBranch)).toBe("feature/row-pr");
  // A checkout to another ref is in flight: the picker shows it before the thread records it.
  await act(() => appAtomRegistry.set(pickerBranch, "feature/next"));
  await expect.element(chip).not.toBeInTheDocument();
  await act(() => appAtomRegistry.set(pickerBranch, "feature/row-pr"));
  await expect.element(chip).toBeVisible();
});

it("hands a thread off to a new worktree from the location menu", async () => {
  const handoffs: unknown[] = [];
  using _handoff = answerRpc(WS_METHODS.threadsHandoffToWorktree, (input: unknown) => {
    handoffs.push(input);
    return Effect.succeed({
      worktreePath: "/worktrees/render/feature/handoff",
      branch: "feature/handoff",
      baseRef: "main",
      startedFromOrigin: false,
      setupScript: { status: "no-script" },
      continuation: { status: "skipped" },
      note: "Handoff recorded.",
    });
  });
  await using _row = await renderRowAtWidth("row-handoff", null, 1280);
  const location = page.getByRole("button", { name: /^Location:/ });
  await expect.element(location).toBeVisible();
  await openLocationMenuByKeyboard(location);
  await page.getByRole("menuitem", { name: /Hand off to a worktree/ }).click();
  const dialog = page.getByRole("dialog", { name: "Hand off to a worktree" });
  await expect.element(dialog).toBeVisible();
  await dialog.getByRole("textbox", { name: "New branch" }).fill("feature/handoff");
  await dialog.getByRole("button", { name: "Hand off" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(handoffs).toEqual([
    expect.objectContaining({
      threadId: "row-handoff",
      branch: "feature/handoff",
      runSetupScript: true,
    }),
  ]);
});

it("names the project and worktree in one location picker that shows the full path", async () => {
  await using _row = await renderRowAtWidth("row-location-worktree", "/w/render-retry", 1280);
  const location = page.getByRole("button", { name: /^Location:/ });
  await expect.element(location).toBeVisible();
  // The project and the worktree's own folder, not the whole path.
  await expect.element(location).toHaveTextContent("renderrender-retry");
  // The read-only worktree chip folds into the location rather than repeating it.
  expect(
    document.querySelectorAll(
      '[data-composer-row-item="location"] [data-composer-context-control]',
    ),
  ).toHaveLength(1);
  await openLocationMenuByKeyboard(location);
  await expect.element(page.getByText("/w/render-retry", { exact: true })).toBeVisible();
  await expect.element(page.getByRole("menuitem", { name: /Change folder/ })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(location).toHaveFocus();
});

it("continues on another machine from the location picker and the send menu", async () => {
  await using _row = await renderRowAtWidth(
    "row-continue-elsewhere",
    null,
    1280,
    undefined,
    undefined,
    { threadHandoff: true },
  );
  const location = page.getByRole("button", { name: /^Location:/ });
  await openLocationMenuByKeyboard(location);
  await page.getByRole("menuitem", { name: "Continue on another machine…" }).click();
  const dialog = page.getByRole("dialog", { name: "Continue on another machine" });
  await expect.element(dialog).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();

  await page.getByRole("button", { name: "Hand off, fork, side chat, or location" }).click();
  // The summary Hand off stays beside the location's ways out.
  await expect.element(page.getByRole("menuitem", { name: "Location", exact: true })).toBeVisible();
  await page.getByRole("menuitem", { name: "Continue on another machine…" }).click();
  await expect.element(dialog).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
});

it("explains why a running thread cannot continue on another machine", async () => {
  await using _row = await renderRowAtWidth(
    "row-continue-running",
    null,
    1280,
    { status: "running", activeRunId: RunId.make("run-continue-running") },
    undefined,
    { threadHandoff: true },
  );
  await page.getByRole("button", { name: "Hand off, fork, side chat, or location" }).click();
  const item = page.getByRole("menuitem", { name: /Continue on another machine/ });
  await expect.element(item).toHaveAttribute("aria-disabled", "true");
  await expect.element(item.getByText("Stop the turn or let it finish first.")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await openLocationMenuByKeyboard(page.getByRole("button", { name: /^Location:/ }));
  await expect
    .element(page.getByRole("menuitem", { name: /Continue on another machine/ }))
    .toHaveAttribute("aria-disabled", "true");
  await userEvent.keyboard("{Escape}");
});

it("offers the location picker's actions in the send menu's Location submenu", async () => {
  await using _row = await renderRowAtWidth("row-location-from-send", "/w/send-location", 1280);
  const send = page.getByRole("button", { name: "Hand off, fork, side chat, or location" });
  await send.click();
  await page.getByRole("menuitem", { name: "Location", exact: true }).click();
  // The submenu shows the same full path and actions as the picker, not a jump to it.
  await expect.element(page.getByText("/w/send-location", { exact: true })).toBeVisible();
  const changeFolder = page.getByRole("menuitem", { name: /Change folder/ });
  await expect.element(changeFolder).toBeVisible();
  expect(document.querySelectorAll("[data-composer-location-path]")).toHaveLength(1);
  await changeFolder.click();
  const dialog = page.getByRole("dialog", { name: /Change folder/ });
  await expect.element(dialog).toBeVisible();
  // It can open from the sidebar for a thread that is not on screen, so it says which one it moves.
  await expect.element(dialog).toHaveAccessibleDescription(/^The next turn of “.+” starts/);
  await expect.element(dialog).not.toHaveAccessibleDescription(/“this thread”/);
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  // The picker itself stayed closed and keeps the keyboard when opened next.
  const location = page.getByRole("button", { name: /^Location:/ });
  expect(document.querySelector('[role="menu"]')).toBeNull();
  await openLocationMenuByKeyboard(location);
  await userEvent.keyboard("{Escape}");
  await expect.element(location).toHaveFocus();
});

it("names a worktree folder called like its project once", async () => {
  await using _row = await renderRowAtWidth("row-location-same-name", "/w/render", 1280);
  const location = page.getByRole("button", { name: /^Location:/ });
  await vi.waitFor(async () => expect((await location.element()).textContent).toBe("render"));
  // The worktree icon still says the thread works in a worktree.
  expect((await location.element()).querySelector("[data-composer-location-place] svg")).not.toBe(
    null,
  );
  await openLocationMenuByKeyboard(location);
  await expect.element(page.getByText("/w/render", { exact: true })).toBeVisible();
  await userEvent.keyboard("{Escape}");
});

it("disables Change folder for a client that cannot change it", async () => {
  const scopes: AuthEnvironmentScope[] = AuthStandardClientScopes.filter(
    (scope) => scope !== AuthOrchestrationOperateScope,
  );
  await using _row = await renderRowAtWidth(
    "row-location-read-only",
    null,
    1280,
    undefined,
    undefined,
    { scopes },
  );
  // The session outlives each test, so it is read again for this one's grants and the next's.
  const session = environmentSession.sessionStateAtom(ENVIRONMENT_ID);
  await using restore = new AsyncDisposableStack();
  restore.defer(async () => {
    scopes.splice(0, scopes.length, ...AuthStandardClientScopes);
    await executeAtomQuery(appAtomRegistry, session, { refresh: true });
  });
  await act(() => appAtomRegistry.refresh(session));
  await openLocationMenuByKeyboard(page.getByRole("button", { name: /^Location:/ }));
  const changeFolder = page.getByRole("menuitem", { name: /Change folder/ });
  await expect.element(changeFolder).toHaveAttribute("aria-disabled", "true");
  await expect
    .element(changeFolder.getByText("You don’t have permission to change the folder."))
    .toBeVisible();
  await userEvent.keyboard("{Escape}");
});

it("leaves a thread's location picker closed after switching threads while it was open", async () => {
  await import("~/index.css");
  const first = { ...threadWithHistory("location-switch-first", 1), olderSettled: true as const };
  const second = { ...threadWithHistory("location-switch-second", 1), olderSettled: true as const };
  using _environment = installFakeEnvironment([first, second]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${first.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByText(`Answer 0 for ${first.id}.`)).toBeVisible();
  await openLocationMenuByKeyboard(page.getByRole("button", { name: /^Location:/ }));

  await router.navigate({ to: `/${ENVIRONMENT_ID}/${second.id}` });
  await expect.element(page.getByText(`Answer 0 for ${second.id}.`)).toBeVisible();
  await vi.waitFor(() =>
    expect(document.querySelector("[data-composer-location-path]")).toBeNull(),
  );

  await router.navigate({ to: `/${ENVIRONMENT_ID}/${first.id}` });
  await expect.element(page.getByText(`Answer 0 for ${first.id}.`)).toBeVisible();
  await expect.element(page.getByRole("button", { name: /^Location:/ })).toBeVisible();
  expect(document.querySelector("[data-composer-location-path]")).toBeNull();
});

// The thread moves focus to its composer as it opens, which can land after the location takes
// focus; Enter in an empty composer does nothing, so retry until the menu opens.
async function openLocationMenuByKeyboard(location: ReturnType<typeof page.getByRole>) {
  await vi.waitFor(
    async () => {
      if (document.querySelector('[role="menu"]') === null) {
        (await location.element()).focus();
        await userEvent.keyboard("{Enter}");
      }
      expect(document.querySelector('[role="menu"]')).not.toBeNull();
    },
    { timeout: 10_000, interval: 500 },
  );
}

async function openHandoffDialog(name: string) {
  const row = await renderRowAtWidth(name, null, 1280);
  const location = page.getByRole("button", { name: /^Location:/ });
  await expect.element(location).toBeVisible();
  await openLocationMenuByKeyboard(location);
  await page.getByRole("menuitem", { name: /Hand off to a worktree/ }).click();
  const dialog = page.getByRole("dialog", { name: "Hand off to a worktree" });
  await expect.element(dialog).toBeVisible();
  return { row, location, dialog, field: dialog.getByRole("textbox", { name: "New branch" }) };
}

it("shows the server's refusal beside the branch name and keeps the dialog open", async () => {
  const refusal = "Branch 'main' already exists. Choose a different branch name.";
  const handoffs: unknown[] = [];
  using _handoff = answerRpc(WS_METHODS.threadsHandoffToWorktree, (input: unknown) => {
    handoffs.push(input);
    return Effect.fail(new WorktreeMcpFailure({ code: "invalid_request", message: refusal }));
  });
  const { row, dialog, field } = await openHandoffDialog("row-handoff-refused");
  await using _row = row;
  await field.fill("main");
  await dialog.getByRole("button", { name: "Hand off" }).click();
  await expect.element(dialog.getByRole("alert")).toHaveTextContent(refusal);
  expect(handoffs).toHaveLength(1);
  await expect.element(dialog).toBeVisible();
  await expect.element(field).toHaveValue("main");
  await expect.element(field).toHaveFocus();
  await expect.element(field).toHaveAttribute("aria-invalid", "true");
  // The dialog's state is app-wide, so close it before the next test renders.
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
});

it("refuses a branch name Git would reject without asking the server", async () => {
  const handoffs: unknown[] = [];
  using _handoff = answerRpc(WS_METHODS.threadsHandoffToWorktree, (input: unknown) => {
    handoffs.push(input);
    return Effect.never;
  });
  const { row, dialog, field } = await openHandoffDialog("row-handoff-invalid");
  await using _row = row;
  await field.fill("-retry count");
  await dialog.getByRole("button", { name: "Hand off" }).click();
  await expect
    .element(dialog.getByRole("alert"))
    .toHaveTextContent("A branch name cannot contain spaces.");
  await expect.element(field).toHaveFocus();
  await field.fill("-retry");
  await expect.element(dialog.getByRole("alert")).not.toBeInTheDocument();
  await dialog.getByRole("button", { name: "Hand off" }).click();
  await expect
    .element(dialog.getByRole("alert"))
    .toHaveTextContent("A branch name cannot start with a dash.");
  expect(handoffs).toEqual([]);
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
});

it("returns focus to the location when the handoff dialog closes", async () => {
  await using _row = await renderRowAtWidth("row-handoff-focus", null, 1280);
  const location = page.getByRole("button", { name: /^Location:/ });
  const dialog = page.getByRole("dialog", { name: "Hand off to a worktree" });
  // Entirely by keyboard: the handoff is the menu's last item.
  const openByKeyboard = async () => {
    await openLocationMenuByKeyboard(location);
    await expect.element(page.getByRole("menuitem", { name: /Change folder/ })).toHaveFocus();
    await userEvent.keyboard("{End}");
    await expect
      .element(page.getByRole("menuitem", { name: /Hand off to a worktree/ }))
      .toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(dialog.getByRole("textbox", { name: "New branch" })).toHaveFocus();
  };
  await openByKeyboard();
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(location).toHaveFocus();

  await openByKeyboard();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(location).toHaveFocus();
});

it("opens the location menu from the keyboard and returns focus on Escape", async () => {
  await using _row = await renderRowAtWidth("row-location", "/w/render", 1280);
  const location = page.getByRole("button", { name: /^Location:/ });
  await expect.element(location).toBeVisible();
  await openLocationMenuByKeyboard(location);
  const menu = page.getByRole("menu");
  const changeFolder = menu.getByRole("menuitem", { name: /Change folder/ });
  await expect.element(changeFolder).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(menu).not.toBeInTheDocument();
  await expect.element(location).toHaveFocus();

  await userEvent.keyboard("{Enter}");
  await expect.element(changeFolder).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  const dialog = page.getByRole("dialog", { name: "Change folder" });
  await expect.element(dialog).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
});

it("keeps a narrow location label's ellipsis inside the box it is given", async () => {
  // A 16-character last segment keeps the whole name as the truncation tail.
  await using _row = await renderRowAtWidth("row-narrow", "/workspace/webhook-retry-xy", 390);
  // An agents item takes room too, so at 280 px the label is narrower than the folder name.
  const now = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
  await act(() =>
    emitThreadEvent(ThreadId.make("row-narrow"), {
      type: "subagent.updated",
      payload: {
        id: NodeId.make("row-narrow-agent"),
        threadId: ThreadId.make("row-narrow"),
        runId: null,
        parentNodeId: NodeId.make("row-narrow-parent"),
        origin: "provider_native",
        createdBy: "agent",
        driver: ProviderDriverKind.make("codex"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerThreadId: null,
        childThreadId: null,
        nativeTaskRef: null,
        prompt: "Check the label.",
        title: "Label checker",
        model: null,
        status: "running",
        result: null,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
      } satisfies OrchestrationV2Subagent,
    }),
  );
  await expect.element(page.getByRole("button", { name: "Agents: 1 working" })).toBeVisible();
  // How far any text in the location's labels runs past its label's box.
  const overflow = () => {
    const labels = document.querySelectorAll<HTMLElement>(
      '[data-composer-row-item="location"] [data-composer-label]',
    );
    if (labels.length === 0) return Number.POSITIVE_INFINITY;
    return Math.max(
      0,
      ...Array.from(labels, (label) => {
        const right = label.getBoundingClientRect().right;
        return Math.max(
          0,
          ...Array.from(label.querySelectorAll<HTMLElement>("span"), (span) => {
            const box = span.getBoundingClientRect();
            return box.width === 0 ? 0 : box.right - right;
          }),
        );
      }),
    );
  };
  for (const width of [390, 360, 320, 280]) {
    await page.viewport(width, 860);
    await vi.waitFor(() => expect(overflow(), `${width} px`).toBeLessThanOrEqual(0.5), {
      timeout: 3000,
    });
  }
});

it("uses the remembered base and whitespace-filtered Diff counts beside the branch", async () => {
  await import("~/index.css");
  await using viewport = new AsyncDisposableStack();
  const initial = { width: window.innerWidth, height: window.innerHeight };
  viewport.defer(() => page.viewport(initial.width, initial.height));
  await page.viewport(1400, 860);

  const thread = {
    ...threadWithHistory("branch-counts", 1),
    olderSettled: true as const,
    worktreePath: "/workspace/branch-counts",
  };
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread], {
    vcsStatus: {
      _tag: "snapshot",
      local: {
        isRepo: true,
        hasPrimaryRemote: true,
        isDefaultRef: true,
        refName: "main",
        hasWorkingTreeChanges: true,
        workingTree: {
          files: [{ path: "src/app.ts", insertions: 12, deletions: 3 }],
          insertions: 12,
          deletions: 3,
        },
      },
      remote: null,
    },
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    diffIgnoreWhitespace: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  useDiffPanelStore.getState().selectBranchBaseRef(threadRef, "origin/stable");
  useDiffPanelStore.getState().selectGitScope(threadRef, "unstaged");
  const branchPreview = vi.fn((input: ReviewDiffPreviewInput) =>
    Effect.succeed({
      cwd: input.cwd,
      generatedAt: DateTime.makeUnsafe("2026-03-17T19:12:28.000Z"),
      sources: [
        {
          id: "branch",
          kind: "branch-range",
          title: "Changes",
          baseRef: input.baseRef ?? null,
          headRef: "main",
          diff: "",
          diffHash: "filtered-diff",
          truncated: false,
          patchesDeferred: true,
          files: [{ path: "src/app.ts", previousPath: null, additions: 2, deletions: 1 }],
        },
      ],
    }),
  );
  using _branchPreview = answerRpc(WS_METHODS.reviewGetDiffPreview, branchPreview);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const counts = page.getByRole("button", { name: "Changes: 2 additions, 1 deletions" });
  await expect.element(counts, { timeout: 3000 }).toBeVisible();
  expect(branchPreview).toHaveBeenLastCalledWith(
    expect.objectContaining({
      sourceKind: "branch-range",
      baseRef: "origin/stable",
      ignoreWhitespace: true,
      metadataOnly: true,
    }),
  );
  const metadataRequests = () =>
    branchPreview.mock.calls.filter(([input]) => input.metadataOnly === true);
  expect(metadataRequests()).toHaveLength(1);
  await counts.click();
  await expect
    .element(page.getByRole("tab", { name: "Diff", exact: true }), { timeout: 2500 })
    .toBeVisible();
  await expect
    .element(page.getByText("origin/stable", { exact: true }).first(), { timeout: 2500 })
    .toBeVisible();
  await expect
    .element(page.getByRole("group", { name: "2 additions, 1 deletions", exact: true }).first(), {
      timeout: 2500,
    })
    .toBeVisible();
  expect(metadataRequests()).toHaveLength(1);
  expect(
    selectThreadDiffPanelSelection(useDiffPanelStore.getState().byThreadKey, threadRef),
  ).toEqual({ kind: "branch", baseRef: "origin/stable" });
});

/** A running thread that waits on one approval. */
function runningThreadWithApproval(): FakeThread {
  const history = threadWithHistory("outgoing", 1);
  const waiting = runningRun(history.id, "outgoing-live", 2, "outgoing-live-user");
  const requestId = RuntimeRequestId.make("outgoing-approval");
  return {
    ...history,
    runs: [...history.runs, waiting],
    shell: { status: "running", activeRunId: waiting.id },
    items: [
      ...history.items,
      userItem(history.id, waiting.id, "outgoing-live-user", 2, "Run the build."),
      {
        ...assistantItem(history.id, waiting.id, "outgoing-approval-item", 3, ""),
        status: "waiting",
        type: "approval_request",
        requestId,
        requestKind: "command",
        prompt: "vp run build",
      } as never,
    ],
    runtimeRequests: [
      {
        id: requestId,
        nodeId: NodeId.make("outgoing-node"),
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "command",
        status: "pending",
        responseCapability: {
          type: "live",
          providerSessionId: ProviderSessionId.make("outgoing-session"),
        },
        createdAt: history.runs[0]!.requestedAt,
        resolvedAt: null,
      },
    ],
  };
}

/** Holds the step that mounts the next conversation, so the cover stays up. */
function holdCover() {
  const held: Array<() => unknown> = [];
  const spy = vi.spyOn(scheduler, "postTask").mockImplementation((callback) => {
    held.push(callback as () => unknown);
    return new Promise(() => {});
  });
  return { held, [Symbol.dispose]: () => spy.mockRestore() };
}

function openThread(router: ReturnType<typeof getRouter>, threadId: ThreadId) {
  return act(() =>
    router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ENVIRONMENT_ID, threadId },
    }),
  );
}

it("lets no input reach either thread while one is opening over the other", async () => {
  await import("~/index.css");
  await using viewport = new AsyncDisposableStack();
  const initial = { width: window.innerWidth, height: window.innerHeight };
  viewport.defer(() => page.viewport(initial.width, initial.height));
  await page.viewport(1400, 860);
  const outgoing = runningThreadWithApproval();
  const incoming = threadWithHistory("incoming", 1);
  using _environment = installFakeEnvironment([outgoing, incoming], {
    acceptCommands: true,
    threadStop: true,
    keybindings: compileResolvedKeybindingsConfig([
      { key: "ctrl+shift+x", command: "thread.stop" },
    ]),
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${outgoing.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const approve = page.getByRole("button", { name: "Approve", exact: true });
  await expect.element(approve).toBeVisible();
  const approveButton = approve.element() as HTMLElement;
  const outgoingEditor = page.getByTestId("composer-editor").element() as HTMLElement;
  await userEvent.click(outgoingEditor);
  const sent = () =>
    dispatchedCommands().filter((command) => !command.type.startsWith("thread.visit"));
  const before = sent().length;
  const drafts = () => JSON.stringify(useComposerDraftStore.getState().draftsByThreadKey);
  const draftsBefore = drafts();
  const paste = (target: EventTarget) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "pasted");
    target.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
    );
  };

  using cover = holdCover();
  const open = (threadId: ThreadId) => openThread(router, threadId);
  await open(incoming.id);
  await expect.element(page.getByText("Opening Thread incoming")).toBeInTheDocument();
  await vi.waitFor(() => expect(cover.held).toHaveLength(1));

  expect(outgoingEditor.checkVisibility()).toBe(false);
  expect(outgoingEditor.contains(document.activeElement)).toBe(false);
  await userEvent.keyboard("{Control>}{Shift>}x{/Shift}{/Control}");
  await userEvent.keyboard("typed{Enter}");
  paste(document.body);
  paste(outgoingEditor);
  approveButton.click();
  expect(sent().slice(before)).toEqual([]);
  expect(drafts()).toBe(draftsBefore);

  // Back on the thread that never left, the same keys and button work again.
  await open(outgoing.id);
  await expect.element(page.getByText("Opening Thread incoming")).not.toBeInTheDocument();
  await userEvent.keyboard("typed");
  await expect.element(page.getByTestId("composer-editor")).toHaveTextContent("typed");
  await userEvent.click(approve);
  await vi.waitFor(() => expect(sent().slice(before).length).toBeGreaterThan(0));
});

it("keeps the sidebar working under the cover, and a shared chord away from the outgoing thread", async () => {
  const outgoing = runningThreadWithApproval();
  const incoming = threadWithHistory("incoming", 1);
  const elsewhere = threadWithHistory("elsewhere", 1);
  using _environment = installFakeEnvironment([outgoing, incoming, elsewhere], {
    acceptCommands: true,
    threadStop: true,
    // One chord that switches threads when idle and stops the turn while it runs.
    keybindings: compileResolvedKeybindingsConfig([
      { key: "ctrl+shift+x", command: "thread.next", when: "!turnRunning" },
      { key: "ctrl+shift+x", command: "thread.stop", when: "turnRunning" },
    ]),
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await using viewport = new AsyncDisposableStack();
  const initial = { width: window.innerWidth, height: window.innerHeight };
  viewport.defer(() => page.viewport(initial.width, initial.height));
  await page.viewport(1400, 860);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${outgoing.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
  await act(() =>
    openRevertConfirm(scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, outgoing.id)), {
      turnCount: 1,
      messageId: MessageId.make("outgoing-user-0"),
    }),
  );
  await expect.element(page.getByText("Edit from here?")).toBeVisible();

  using cover = holdCover();
  await openThread(router, incoming.id);
  await expect.element(page.getByText("Opening Thread incoming")).toBeInTheDocument();
  await expect.element(page.getByText("Edit from here?")).not.toBeInTheDocument();

  await userEvent.keyboard("{Control>}{Shift>}x{/Shift}{/Control}");
  expect(dispatchedCommands().map((command) => command.type)).not.toContain("thread.stop");

  await openThread(router, incoming.id);
  const row = [...document.querySelectorAll<HTMLElement>("[data-sidebar-row]")].find((element) =>
    element.textContent?.includes("Thread elsewhere"),
  )!;
  row.focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("Opening Thread elsewhere")).toBeInTheDocument();

  // A field outside the conversation, such as the drop-down terminal's, still takes a paste.
  const field = document.createElement("textarea");
  document.body.append(field);
  viewport.defer(() => field.remove());
  const paste = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
  field.focus();
  field.dispatchEvent(paste);
  expect(paste.defaultPrevented).toBe(false);

  // The conversation that arrives leaves the caret where the user went meanwhile.
  await act(() => cover.held.at(-1)!());
  await expect.element(page.getByText("Answer 0 for elsewhere.")).toBeVisible();
  await userEvent.keyboard("still here");
  expect(field.value).toBe("still here");
});
