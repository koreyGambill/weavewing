import * as Cause from "effect/Cause";
import { Atom } from "effect/reactivity";
import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import { EnvironmentId, NodeId, ProviderDriverKind, ThreadId } from "@weave/contracts";
import { truncateAtWord } from "@weave/shared/String";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  childThreadInputs: [] as EnvironmentThreadShell[],
  switchRef: (async () => undefined) as (input: unknown, command?: unknown) => Promise<unknown>,
}));

vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: (() => true) as never,
  readEnvironmentScope: (() => true) as never,
}));

vi.mock(import("../../state/use-atom-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAtomCommand: ((command: unknown) => (input: unknown) =>
    state.switchRef(input, command)) as never,
}));

vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: ((command: unknown) => (input: unknown) =>
    state.switchRef(input, command)) as never,
}));

vi.mock(import("../../hooks/useThreadActions"), async (importOriginal) => ({
  ...(await importOriginal()),
  useThreadActions: (() => ({})) as never,
  useAcknowledgeThreadWoke: (() => () => undefined) as never,
}));

vi.mock(import("../../state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  useChildThreadInputs: (() => state.childThreadInputs) as never,
}));

import { render } from "../../../test/render";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../../rightPanelStore";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { providerSwitchConsentAtom } from "./providerSwitchConsent";
import { useThreadLifecycle } from "./useThreadLifecycle";

const environmentId = EnvironmentId.make("environment:test");

function setup() {
  state.childThreadInputs = [];
  state.switchRef = async () => undefined;
}

function threadInput(threadId: string, branch: string) {
  const ref = scopeThreadRef(environmentId, ThreadId.make(threadId));
  const thread = { id: ref.threadId, environmentId, branch, worktreePath: null };
  return {
    routeThreadKey: scopedThreadKey(ref),
    activeThread: thread as never,
    activeThreadId: ref.threadId,
    activeThreadRef: ref,
    threadDetailRef: ref,
    activeThreadKey: scopedThreadKey(ref),
    localCheckoutBranchMismatch: { threadBranch: branch, currentBranch: "main" },
  };
}

type ThreadInput = ReturnType<typeof threadInput>;

it.each([
  { remote: false, approval: false, link: "Open question" },
  { remote: true, approval: false, link: "Open question" },
  { remote: true, approval: false, link: "Child" },
  { remote: true, approval: true, link: "Open approval" },
])("opens the child in its environment ($remote, $link)", async ({ remote, approval, link }) => {
  setup();
  const parent = threadInput("parent", "main");
  useRightPanelStore.setState({ byThreadKey: {} });
  const childEnvironmentId = remote ? EnvironmentId.make("remote") : environmentId;
  state.childThreadInputs = [
    {
      id: ThreadId.make("child"),
      environmentId: childEnvironmentId,
      title: "Child",
      hasPendingApprovals: approval,
      lineage: { sideChat: false },
    } as EnvironmentThreadShell,
  ];
  await using screen = await render(
    <RestoreBranchHarness
      thread={parent}
      currentRouteThreadKeyRef={{ current: parent.routeThreadKey }}
      refreshGitStatus={() => undefined}
      focusComposer={() => undefined}
    />,
    { router: "/environment:test/parent" },
  );
  await screen.getByRole("button", { name: link, exact: true }).click();
  expect(
    selectActiveRightPanelSurface(
      useRightPanelStore.getState().byThreadKey,
      parent.activeThreadRef,
    ),
  ).toMatchObject({
    kind: "related-thread",
    threadRef: scopeThreadRef(childEnvironmentId, ThreadId.make("child")),
  });
  expect(screen.router?.state.location.pathname).toBe("/environment:test/parent");
});

it.each([
  { remote: false, nested: false, explicit: true },
  { remote: false, nested: false, explicit: true, older: true },
  { remote: true, nested: false, explicit: true },
  { remote: false, nested: false, explicit: false },
  { remote: true, nested: true, explicit: true },
])(
  "recovers the full approval title (remote: $remote, nested: $nested, explicit: $explicit)",
  async ({ remote, nested, explicit, older }) => {
    setup();
    const parent = threadInput("parent", "main");
    const childEnvironmentId = remote ? EnvironmentId.make("remote") : environmentId;
    const childId = ThreadId.make("child");
    const taskParent = nested ? threadInput("intermediate", "main") : parent;
    const fullTitle =
      "Check whether concurrent archive readers get every entry, including the last file in each manifest";
    state.childThreadInputs = [
      {
        id: childId,
        environmentId: childEnvironmentId,
        title: older ? `${fullTitle.slice(0, 69)}...` : truncateAtWord(fullTitle, 72),
        hasPendingApprovals: true,
        lineage: remote
          ? { parentThreadId: null }
          : { parentThreadId: taskParent.activeThreadId, relationshipToParent: "subagent" },
        delegatedFrom: remote ? { ...taskParent.activeThreadRef, title: "Parent" } : null,
      } as EnvironmentThreadShell,
    ];
    const baseProjection = makeThreadProjectionFixture();
    const projection = {
      ...baseProjection,
      subagents: [
        {
          id: NodeId.make("task"),
          threadId: taskParent.activeThreadId,
          runId: null,
          parentNodeId: NodeId.make("parent"),
          origin: "app_owned",
          createdBy: "agent",
          driver: ProviderDriverKind.make("codex"),
          providerInstanceId: baseProjection.thread.providerInstanceId,
          providerThreadId: null,
          title: explicit ? fullTitle : null,
          childThreadId: remote ? null : childId,
          ...(remote
            ? {
                remoteChild: {
                  threadId: childId,
                  environmentId: childEnvironmentId,
                  label: "Remote",
                },
              }
            : {}),
          nativeTaskRef: null,
          prompt: explicit ? "Check how the archive handles concurrent readers." : fullTitle,
          model: null,
          status: "waiting",
          result: null,
          startedAt: baseProjection.updatedAt,
          completedAt: null,
          updatedAt: baseProjection.updatedAt,
        },
      ],
    } satisfies NonNullable<Parameters<typeof useThreadLifecycle>[0]["projection"]>;
    const parentKey = taskParent.activeThreadKey;
    const parentDetail = Atom.make({ environmentId, projection });
    const emptyDetail = Atom.make(null);
    using _parentDetail = vi
      .spyOn(environmentThreadDetails, "quietThreadAtom")
      .mockImplementation((ref) =>
        scopedThreadKey(ref) === parentKey ? parentDetail : emptyDetail,
      );
    await using screen = await render(
      <RestoreBranchHarness
        thread={parent}
        currentRouteThreadKeyRef={{ current: parent.routeThreadKey }}
        refreshGitStatus={() => undefined}
        focusComposer={() => undefined}
        projection={nested ? baseProjection : projection}
      />,
      { router: "/environment:test/parent" },
    );
    await screen.getByRole("button", { name: fullTitle, exact: true }).hover();
    await vi.waitFor(() =>
      expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toBe(fullTitle),
    );
  },
);

function RestoreBranchHarness(props: {
  readonly thread: ThreadInput;
  readonly currentRouteThreadKeyRef: { readonly current: string | null };
  readonly refreshGitStatus: () => void;
  readonly focusComposer: () => void;
  readonly projection?: Parameters<typeof useThreadLifecycle>[0]["projection"];
  readonly switching?: boolean;
  readonly busy?: boolean;
  readonly onPersist?: () => void;
  readonly onDispatchUi?: (action: string) => void;
}) {
  const lifecycle = useThreadLifecycle({
    ...props.thread,
    environmentId,
    contextCarry: undefined,
    workspaceThreadRef: props.thread.activeThreadRef,
    currentRouteThreadKeyRef: props.currentRouteThreadKeyRef,
    canOperateThread: true,
    clientSettingsHydrated: true,
    activeThreadShell: null,
    limitRecoveryHoldsSnooze: false,
    activeLatestRun: null as never,
    activeProjectCwd: "/repo",
    serverConfig: null,
    runtimeMode: "full-access" as never,
    isWorking: false,
    runIsLive: false,
    pendingBackgroundTasks: [{ taskId: "background-command", kind: "command" }] as never,
    turnItems: [],
    projection: props.projection ?? null,
    activePendingApproval: null as never,
    activePendingUserInput: null as never,
    gitStatusQuery: { refresh: props.refreshGitStatus },
    nowMinute: "",
    composerRef: {
      current: {
        focusAtEnd: props.focusComposer,
        getSendContext: () => ({
          providerAvailable: true,
          selectedModelSelection: { instanceId: "codex", model: "gpt-5.5" },
        }),
      },
    } as never,
    providerSwitch: {
      serverPreviews: props.switching !== undefined,
      switchPending: props.switching === true,
      threadBusy: props.busy ?? false,
      modelSelection: undefined,
      runtimeMode: "full-access",
      pendingRuntimeMode: null,
      contextCarry: undefined,
      refreshArmed: false,
    },
    composerDraftTarget: { kind: "thread", ref: props.thread.activeThreadRef } as never,
    sendInFlightRef: { current: false },
    setOptimisticUserMessages: () => undefined,
    setThreadError: () => undefined,
    clearUsageLimitsFor: () => undefined,
    beginLocalDispatch: () => props.onDispatchUi?.("begin"),
    resetLocalDispatch: () => props.onDispatchUi?.("reset"),
    scrollToEnd: () => props.onDispatchUi?.("scroll"),
    persistThreadSettingsForNextTurn: async () => {
      props.onPersist?.();
      return { _tag: "Success", value: undefined } as never;
    },
  });
  return (
    <>
      {lifecycle.childInputNow?.description}
      {lifecycle.childInputNow?.actions}
      {lifecycle.workNow?.actions}
      <button
        type="button"
        onClick={() => void lifecycle.sendStandaloneCommand("/compact", "Failed to compact.")}
      >
        Compact
      </button>
      <button
        type="button"
        disabled={lifecycle.isRestoringThreadBranch}
        onClick={lifecycle.handleSwitchCheckoutToThreadStable}
      >
        {lifecycle.isRestoringThreadBranch ? "Restoring..." : "Restore branch"}
      </button>
    </>
  );
}

it.each(["a", "b", "navigation"] as const)(
  "isolates restore completion and queued focus for %s",
  async (scenario) => {
    const first = scenario === "b" ? "b" : "a";
    setup();
    const completions: Array<(result: unknown) => void> = [];
    const switchRef = vi.fn(
      (_input: unknown, _command?: unknown) =>
        new Promise<unknown>((resolve) => completions.push(resolve)),
    );
    state.switchRef = switchRef;
    const threadA = threadInput("thread:a", "feature-a");
    const threadB = threadInput("thread:b", "feature-b");
    const currentRouteThreadKeyRef = { current: threadA.routeThreadKey };
    const refreshGitStatus = vi.fn();
    const focusComposer = vi.fn();
    const harness = (thread: ThreadInput) => (
      <RestoreBranchHarness
        thread={thread}
        currentRouteThreadKeyRef={currentRouteThreadKeyRef}
        refreshGitStatus={refreshGitStatus}
        focusComposer={focusComposer}
      />
    );
    await using screen = await render(harness(threadA));
    const focusFrames: FrameRequestCallback[] = [];
    using _frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      focusFrames.push(callback);
      return 0;
    });

    await page.getByRole("button", { name: "Restore branch" }).click();
    await expect.element(page.getByRole("button", { name: "Restoring..." })).toBeDisabled();

    // ChatView stays mounted across server threads, so the hook sees thread B in place.
    currentRouteThreadKeyRef.current = threadB.routeThreadKey;
    await screen.rerender(harness(threadB));
    await expect.element(page.getByRole("button", { name: "Restore branch" })).toBeEnabled();
    await page.getByRole("button", { name: "Restore branch" }).click();
    expect(switchRef.mock.lastCall?.[0]).toEqual(
      expect.objectContaining({ input: { cwd: "/repo", refName: "feature-b" } }),
    );

    // Back on thread A, its own restore is still pending, so it can't start a second one.
    currentRouteThreadKeyRef.current = threadA.routeThreadKey;
    await screen.rerender(harness(threadA));
    await expect.element(page.getByRole("button", { name: "Restoring..." })).toBeDisabled();
    currentRouteThreadKeyRef.current = threadB.routeThreadKey;
    await screen.rerender(harness(threadB));

    const completed = first === "a" ? threadA : threadB;
    const pending = first === "a" ? threadB : threadA;
    currentRouteThreadKeyRef.current = pending.routeThreadKey;
    await screen.rerender(harness(pending));
    completions[first === "a" ? 0 : 1]!({
      _tag: "Success",
      value: { refName: completed.localCheckoutBranchMismatch.threadBranch },
    });
    await vi.waitFor(() => expect(refreshGitStatus).toHaveBeenCalledOnce());
    expect(focusComposer).not.toHaveBeenCalled();
    await expect.element(page.getByRole("button", { name: "Restoring..." })).toBeDisabled();
    expect(switchRef).toHaveBeenCalledTimes(2);

    completions[first === "a" ? 1 : 0]!({
      _tag: "Success",
      value: { refName: pending.localCheckoutBranchMismatch.threadBranch },
    });
    await expect.element(page.getByRole("button", { name: "Restore branch" })).toBeEnabled();
    expect(refreshGitStatus).toHaveBeenCalledTimes(2);
    expect(focusComposer).not.toHaveBeenCalled();
    expect(focusFrames).toHaveLength(1);
    if (scenario === "navigation") {
      currentRouteThreadKeyRef.current = completed.routeThreadKey;
      await screen.rerender(harness(completed));
    }
    focusFrames[0]!(0);
    expect(focusComposer).toHaveBeenCalledTimes(scenario === "navigation" ? 0 : 1);
  },
);

it.each(["Success", "Failure"] as const)(
  "keeps background stop requests per thread after %s",
  async (outcome) => {
    setup();
    const completions: Array<(result: unknown) => void> = [];
    state.switchRef = vi.fn(() => new Promise((resolve) => completions.push(resolve)));
    const threadA = threadInput("thread:a", "feature-a");
    const threadB = threadInput("thread:b", "feature-b");
    const currentRouteThreadKeyRef = { current: threadA.routeThreadKey };
    const harness = (thread: ThreadInput) => (
      <RestoreBranchHarness
        thread={thread}
        currentRouteThreadKeyRef={currentRouteThreadKeyRef}
        refreshGitStatus={() => undefined}
        focusComposer={() => undefined}
      />
    );
    await using screen = await render(harness(threadA));
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await expect.element(page.getByRole("button", { name: "Stopping..." })).toBeDisabled();
    await screen.rerender(harness(threadB));
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await screen.rerender(harness(threadA));
    await expect.element(page.getByRole("button", { name: "Stopping..." })).toBeDisabled();
    completions[0]!(
      outcome === "Success"
        ? { _tag: "Success", value: undefined }
        : { _tag: "Failure", cause: Cause.fail(new Error("stop failed")) },
    );
    if (outcome === "Success") {
      await expect.element(page.getByRole("button", { name: "Stopping..." })).toBeDisabled();
    } else {
      await expect.element(page.getByRole("button", { name: "Stop", exact: true })).toBeEnabled();
    }
    await screen.rerender(harness(threadB));
    await expect.element(page.getByRole("button", { name: "Stopping..." })).toBeDisabled();
    expect(state.switchRef).toHaveBeenCalledTimes(2);
    completions[1]!({ _tag: "Success", value: undefined });
  },
);

it.each([
  { switching: true, outcome: "hold", expected: [] },
  { switching: true, outcome: "no_switch", expected: ["prepare", "preview", "start"] },
  { switching: true, outcome: "navigate", expected: ["prepare", "preview", "start"] },
  { switching: true, outcome: "awaiting", expected: ["prepare", "preview"] },
  { switching: false, outcome: "ordinary", expected: ["start"] },
])(
  "saves standalone command settings once unless the command is held ($outcome)",
  async ({ switching, outcome, expected }) => {
    setup();
    const onPersist = vi.fn();
    const thread = threadInput("thread:command", "main");
    const route = { current: thread.routeThreadKey };
    const onDispatchUi = vi.fn();
    appAtomRegistry.set(providerSwitchConsentAtom(thread.routeThreadKey), null);
    const calls: string[] = [];
    state.switchRef = async (input, command) => {
      const value = input as { readonly input: Record<string, unknown> };
      if (command === threadEnvironment.prepareTurnCommand) {
        calls.push("prepare");
        return { _tag: "Success", value: { type: "message.dispatch", ...value.input } };
      }
      if (command === threadEnvironment.previewProviderSwitch) {
        calls.push("preview");
        if (outcome === "navigate")
          route.current = threadInput("thread:other", "main").routeThreadKey;
        if (outcome === "no_switch" || outcome === "navigate")
          return { _tag: "Success", value: { type: "no_switch" } };
        return {
          _tag: "Success",
          value: {
            type: "awaiting_consent",
            preview: {
              planId: "plan-command",
              route: "inline",
              carry: { mode: "whole", coveredItems: 2 },
              historyBudgetTokens: 1_000,
              inlineLimitApplied: false,
              coverage: {
                carriedMessages: 2,
                carriedToolItems: 0,
                omittedMessages: 0,
                omittedToolItems: 0,
                unavailableItems: 0,
              },
            },
          },
        };
      }
      if (command === threadEnvironment.startTurn) {
        calls.push("start");
        if (outcome === "navigate")
          return { _tag: "Failure", cause: Cause.fail(new Error("Command failed")) };
        return { _tag: "Success", value: { sequence: 1 } };
      }
      return { _tag: "Success", value: undefined };
    };
    await using _screen = await render(
      <RestoreBranchHarness
        thread={thread}
        currentRouteThreadKeyRef={route}
        refreshGitStatus={() => undefined}
        focusComposer={() => undefined}
        switching={switching}
        onDispatchUi={onDispatchUi}
        busy={outcome === "hold"}
        onPersist={onPersist}
      />,
    );
    await page.getByRole("button", { name: "Compact" }).click();
    await vi.waitFor(() => expect(calls).toEqual(expected));
    if (outcome === "navigate") expect(onDispatchUi).not.toHaveBeenCalled();
    expect(onPersist).toHaveBeenCalledTimes(outcome === "hold" ? 0 : 1);
    if (outcome === "hold") {
      expect(appAtomRegistry.get(providerSwitchConsentAtom(thread.routeThreadKey))).toMatchObject({
        phase: "blocked",
      });
    }
    if (outcome === "awaiting") {
      expect(appAtomRegistry.get(providerSwitchConsentAtom(thread.routeThreadKey))).toMatchObject({
        phase: "awaiting",
        kind: "command",
      });
    }
  },
);
