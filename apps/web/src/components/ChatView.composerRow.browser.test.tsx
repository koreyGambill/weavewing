import { createMemoryHistory } from "@tanstack/react-router";
import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import {
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RuntimeRequestId,
  type OrchestrationV2Subagent,
  AuthOrchestrationOperateScope,
  AuthStandardClientScopes,
  type VcsStatusResult,
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2PrepareSummaryHandoffError,
  RunId,
  ScheduledTaskId,
  ThreadId,
  WS_METHODS,
  WorktreeMcpFailure,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import { executeAtomQuery } from "@weave/client-runtime/state/runtime";
import { compileResolvedKeybindingsConfig } from "@weave/shared/keybindings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as DateTime from "effect/DateTime";
import type { AuthEnvironmentScope, ReviewDiffPreviewInput } from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
// The diff panel loads lazily too, and its first transform has timed out the first test to open it.
import "~/components/DiffPanel";
import { useComposerDraftStore } from "~/composerDraftStore";
import { selectThreadDiffPanelSelection, useDiffPanelStore } from "~/diffPanelStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { useRightPanelStore } from "~/rightPanelStore";
import { useToolSidebarStore } from "../toolSidebarStore";
import { useThreadSelectionStore } from "~/threadSelectionStore";
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { openRevertConfirm } from "~/components/chat/ChatOverlayHosts";
import { composerRowPickerBranchAtom } from "~/components/chat/composerRowPickerBranch";
import { serverEnvironment } from "~/state/server";
import { environmentSession } from "~/state/session";
import {
  ENVIRONMENT_ID,
  answerRpc,
  answerStream,
  assistantItem,
  dispatchedCommands,
  emitThreadEvent,
  installFakeEnvironment,
  runningRun,
  threadWithHistory,
  userItem,
  type FakeDriver,
  type FakeThread,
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
  let isHolding = true;
  const spy = vi.spyOn(scheduler, "postTask").mockImplementation((callback) => {
    const run = callback as () => unknown;
    if (!isHolding) return Promise.resolve(run()) as never;
    held.push(run);
    return new Promise(() => {});
  });
  /** Lets through what is held and what comes later, as a step follows its cover by a frame. */
  const release = () => {
    isHolding = false;
    // The step of a thread that another one replaced does nothing.
    for (const run of held) run();
  };
  return { held, release, [Symbol.dispose]: () => spy.mockRestore() };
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

it("clears selected threads with the first Escape, and stops the agent with the next", async () => {
  await import("~/index.css");
  await using stack = new AsyncDisposableStack();
  const initial = { width: window.innerWidth, height: window.innerHeight };
  stack.defer(() => page.viewport(initial.width, initial.height));
  stack.defer(() => useThreadSelectionStore.getState().clearSelection());
  await page.viewport(1400, 860);
  const thread = runningThreadWithApproval();
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    threadStop: true,
    keybindings: compileResolvedKeybindingsConfig([{ key: "escape", command: "thread.stop" }]),
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
  const stops = () => dispatchedCommands().filter(({ type }) => type === "thread.stop").length;
  const selection = useThreadSelectionStore.getState();
  await act(() =>
    selection.toggleThread(scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, thread.id))),
  );
  const before = stops();
  await userEvent.click(page.getByTestId("composer-editor"));

  await userEvent.keyboard("{Escape}");
  expect(selection.hasSelection()).toBe(false);
  expect(stops()).toBe(before);

  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(stops()).toBe(before + 1));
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
  await act(() => cover.release());
  await expect.element(page.getByText("Answer 0 for elsewhere.")).toBeVisible();
  await userEvent.keyboard("still here");
  expect(field.value).toBe("still here");
});
