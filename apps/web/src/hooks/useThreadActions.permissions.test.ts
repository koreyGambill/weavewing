import {
  OrchestrationV2DispatchCommandError,
  CommandId,
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type ScopedThreadRef,
} from "@weave/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { scopedThreadKey } from "@weave/client-runtime/environment";
import { useDiffPanelStore } from "../diffPanelStore";
import { browserMiniPlayerSource, usePreviewMiniPlayerStore } from "../previewMiniPlayerStore";
import { useRightPanelStore } from "../rightPanelStore";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

const state = vi.hoisted(() => ({
  serverConfig: {
    shellThreadFamilies: false,
    environment: { capabilities: { threadErasure: true } },
  },
  asksBeforeDeleting: true,
  familyLookupFails: false,
  scopes: new Map<string, Set<string>>(),
  threads: [] as {
    environmentId: EnvironmentId;
    id: ThreadId;
    projectId: ProjectId;
    title: string;
    worktreePath: string | null;
    lineage: {
      parentThreadId: ThreadId | null;
      relationshipToParent: "fork" | null;
      rootThreadId: ThreadId;
      sideChat?: boolean;
    };
    session: { status: "ready" | "stopped" } | null;
    latestTurn: null;
  }[],
  familyThreads: [] as {
    id: ThreadId;
    lineage: { parentThreadId: ThreadId | null; sideChat?: boolean };
  }[],
  requests: [] as {
    action: string;
    environmentId: string;
    input: { threadId?: string; erase?: { confirmed: string } };
  }[],
  localEffects: [] as string[],
  confirm: vi.fn<(message: string) => Promise<boolean>>(),
  toasts: [] as string[],
  /** What the server calls the threads that go, one for each time it is asked. */
  confirmed: [] as string[],
  /** The server's side chats changed since it was asked. */
  askedTooEarly: 0,
  whileAsked: undefined as (() => void) | undefined,
  afterRequest: undefined as ((action: string) => void) | undefined,
  sessionLookupFails: false,
  managedWorktree: true,
}));

vi.mock("react", () => ({
  useCallback: (callback: unknown) => callback,
  useMemo: (factory: () => unknown) => factory(),
  useRef: (current: unknown) => ({ current }),
}));
vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({
    state: { location: { href: "/" }, matches: [] },
    history: { subscribe: () => () => {} },
    navigate: async () => {},
  }),
}));
vi.mock("../state/session", () => ({
  environmentSession: { sessionStateAtom: "session" },
  readEnvironmentScope: (environmentId: string, scope: string) =>
    state.scopes.get(environmentId)?.has(scope) === true,
}));
vi.mock("../state/use-atom-command", () => ({
  useAtomCommand:
    (action: string) =>
    async (request: { environmentId: string; input: { threadId?: string } }) => {
      state.requests.push({ action, ...request });
      const scope =
        action === "removeWorktree" ? AuthSourceControlWriteScope : AuthOrchestrationOperateScope;
      if (!state.scopes.get(request.environmentId)?.has(scope)) {
        return AsyncResult.failure(Cause.fail(new Error("Server denied the request")));
      }
      if (action === "delete" && state.askedTooEarly > 0) {
        state.askedTooEarly -= 1;
        return AsyncResult.failure(
          Cause.fail(
            new OrchestrationV2DispatchCommandError({
              commandId: CommandId.make("delete"),
              commandType: "thread.delete",
              message: "The thread's side chats have changed.",
              reason: "threads-changed",
            }),
          ),
        );
      }
      state.afterRequest?.(action);
      return AsyncResult.success(undefined);
    },
}));
vi.mock("../state/use-atom-query-runner", () => ({
  useAtomQueryRunner: (family: unknown) => async (target: string | object) =>
    family === "threadFamily"
      ? state.familyLookupFails
        ? AsyncResult.failure(Cause.fail(new Error("Family lookup failed")))
        : AsyncResult.success({ threads: state.familyThreads })
      : typeof target !== "string" &&
          "input" in target &&
          typeof target.input === "object" &&
          target.input !== null &&
          "threadIds" in target.input
        ? state.confirmed.length === 0
          ? AsyncResult.failure(Cause.fail(new Error("No answer")))
          : AsyncResult.success({
              threadCount: 1,
              hasForks: false,
              hasSideChats: false,
              hasSubagents: false,
              confirmed: { thread: (state.whileAsked?.(), state.confirmed.shift()) },
            })
        : typeof target !== "string"
          ? AsyncResult.success({ threadIds: ["thread"], isManagedWorktree: state.managedWorktree })
          : state.sessionLookupFails
            ? AsyncResult.failure(Cause.fail(new Error("Session lookup failed")))
            : AsyncResult.success({
                authenticated: true,
                scopes: [...(state.scopes.get(target) ?? [])],
                auth: { serverUpdateScope: "environment:maintain" },
              }),
}));
vi.mock("../state/orchestration", () => ({
  orchestrationEnvironment: {
    threadFamily: "threadFamily",
    worktreeThreadIds: "worktreeThreadIds",
  },
}));
vi.mock("../state/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../state/server")>();
  const { Atom } = await import("effect/reactivity");
  return {
    ...actual,
    environmentServerConfigsAtom: Atom.make(new Map([["secondary", state.serverConfig]])),
  };
});
vi.mock("../state/threads", () => ({
  threadEnvironment: Object.fromEntries(
    [
      "archive",
      "unarchive",
      "delete",
      "settle",
      "unsettle",
      "pin",
      "unpin",
      "reorderPin",
      "snooze",
      "unsnooze",
      "stopSession",
      "markUnread",
    ].map((action) => [action, action]),
  ),
}));
vi.mock("../state/vcs", () => ({
  vcsEnvironment: { removeWorktree: "removeWorktree", refreshStatus: "refreshStatus" },
}));
vi.mock("../state/entities", () => ({
  readEnvironmentServerConfigLoaded: () => true,
  readThreadShell: (ref: ScopedThreadRef) =>
    state.threads.find(
      (thread) => thread.environmentId === ref.environmentId && thread.id === ref.threadId,
    ) ?? null,
  readThreadShells: () => state.threads,
  readEnvironmentThreadRefs: (environmentId: EnvironmentId) =>
    state.threads
      .filter((thread) => thread.environmentId === environmentId)
      .map((thread) => ({ environmentId, threadId: thread.id })),
  readProject: () => ({ workspaceRoot: "/project" }),
  readDelegatedUnderParent: () => new Set(),
}));
vi.mock("../components/Sidebar.logic", () => ({
  getFallbackThreadIdAfterDelete: () => null,
  pinOrderKeyBetween: () => "a",
}));
vi.mock("../composerDraftStore", () => ({
  useComposerDraftStore: (select: (store: unknown) => unknown) =>
    select({
      clearDraftThread: (ref: ScopedThreadRef) =>
        state.localEffects.push(`clear-draft:${ref.threadId}`),
      clearProjectDraftThreadById: () => state.localEffects.push("clear-project-draft"),
    }),
}));
vi.mock("../terminalUiStateStore", () => ({
  useTerminalUiStateStore: (select: (store: unknown) => unknown) =>
    select({
      clearTerminalUiState: () => state.localEffects.push("clear-terminal-ui"),
    }),
}));
vi.mock("../uiStateStore", () => ({
  useUiStateStore: (select: (store: unknown) => unknown) =>
    select({
      markThreadVisited: () => state.localEffects.push("mark-visited"),
    }),
}));
vi.mock("../lib/archivedThreadsState", () => ({
  refreshArchivedThreadsForEnvironment: () => state.localEffects.push("refresh-archive"),
}));
vi.mock("../lib/composerDraftUploads", () => ({
  releaseComposerDraftUploads: (ref: ScopedThreadRef) =>
    state.localEffects.push(`release-uploads:${ref.threadId}`),
}));
vi.mock("../localApi", () => ({
  readLocalApi: () => ({ dialogs: { confirm: state.confirm } }),
}));
vi.mock("../threadRoutes", () => ({
  resolveThreadRouteRef: () => null,
  buildThreadRouteParams: (ref: ScopedThreadRef) => ref,
}));
vi.mock("../components/ui/toast", () => ({
  stackedThreadToast: (toast: unknown) => toast,
  toastManager: {
    add: (toast: { title?: string }) => {
      if (toast.title) state.toasts.push(toast.title);
    },
  },
}));
vi.mock("./useHandleNewThread", () => ({ useNewThreadHandler: () => async () => {} }));
vi.mock("./useSettings", () => ({
  useClientSettings: (select: (settings: unknown) => unknown) =>
    select({
      sidebarThreadSortOrder: "createdAt",
      confirmThreadDelete: state.asksBeforeDeleting,
      confirmThreadUnpin: true,
    }),
}));

import { useThreadActions } from "./useThreadActions";

function seedThreadPanelState(ref: ScopedThreadRef) {
  useRightPanelStore.getState().show(ref);
  useDiffPanelStore.getState().selectGitScope(ref, "branch");
  usePreviewMiniPlayerStore.getState().open(ref, browserMiniPlayerSource("tab"));
}

function threadPanelStatePresence(ref: ScopedThreadRef) {
  const key = scopedThreadKey(ref);
  return {
    rightPanel: key in useRightPanelStore.getState().byThreadKey,
    diffPanel: key in useDiffPanelStore.getState().byThreadKey,
    miniPlayer: key in usePreviewMiniPlayerStore.getState().byThreadKey,
  };
}
const panelStateKept = { rightPanel: true, diffPanel: true, miniPlayer: true };
const panelStateCleared = { rightPanel: false, diffPanel: false, miniPlayer: false };

const primary = EnvironmentId.make("primary");
const secondary = EnvironmentId.make("secondary");
const target = { environmentId: secondary, threadId: ThreadId.make("thread") };
type ThreadActions = ReturnType<typeof useThreadActions>;
const operations = [
  {
    name: "archive",
    run: (actions: ThreadActions, ref: ScopedThreadRef) => actions.archiveThread(ref),
  },
  {
    name: "unarchive",
    run: (actions: ThreadActions, ref: ScopedThreadRef) => actions.unarchiveThread(ref),
  },
  {
    name: "settle",
    run: (actions: ThreadActions, ref: ScopedThreadRef) => actions.settleThread(ref),
  },
  {
    name: "unsettle",
    run: (actions: ThreadActions, ref: ScopedThreadRef) => actions.unsettleThread(ref),
  },
  {
    name: "snooze",
    run: (actions: ThreadActions, ref: ScopedThreadRef) =>
      actions.snoozeThread(ref, "2099-01-01T00:00:00Z"),
  },
  {
    name: "unsnooze",
    run: (actions: ThreadActions, ref: ScopedThreadRef) => actions.unsnoozeThread(ref),
  },
  { name: "pin", run: (actions: ThreadActions, ref: ScopedThreadRef) => actions.pinThread(ref) },
  {
    name: "unpin",
    run: (actions: ThreadActions, ref: ScopedThreadRef) => actions.unpinThread(ref),
  },
  {
    name: "reorderPin",
    run: (actions: ThreadActions, ref: ScopedThreadRef) => actions.reorderPinnedThread(ref, "b"),
  },
] as const;

beforeEach(() => {
  state.asksBeforeDeleting = true;
  state.serverConfig.environment.capabilities.threadErasure = true;
  state.serverConfig.shellThreadFamilies = false;
  state.familyLookupFails = false;
  state.familyThreads = [];
  state.confirmed = ["these"];
  state.askedTooEarly = 0;
  state.whileAsked = undefined;
  state.scopes = new Map([
    [primary, new Set([AuthOrchestrationOperateScope])],
    [secondary, new Set<string>()],
  ]);
  state.threads = [
    {
      environmentId: secondary,
      id: target.threadId,
      projectId: ProjectId.make("project"),
      title: "Thread",
      worktreePath: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: target.threadId },
      session: null,
      latestTurn: null,
    },
  ];
  state.requests = [];
  state.localEffects = [];
  state.confirm.mockReset().mockResolvedValue(true);
  state.toasts = [];
  state.afterRequest = undefined;
  state.sessionLookupFails = false;
  state.managedWorktree = true;
  useRightPanelStore.setState(useRightPanelStore.getInitialState(), true);
  useDiffPanelStore.setState(useDiffPanelStore.getInitialState(), true);
  usePreviewMiniPlayerStore.setState(usePreviewMiniPlayerStore.getInitialState(), true);
});

describe("thread action permissions", () => {
  it.each(operations)("$name requires the target environment's grant", async ({ run }) => {
    const result = await run(useThreadActions(), target);
    expect(result._tag).toBe("Failure");
    expect(state.requests).toEqual([]);
    expect(state.localEffects).toEqual([]);
  });

  it.each(operations)("$name rechecks a retained callback after revocation", async ({ run }) => {
    state.scopes.get(secondary)!.add(AuthOrchestrationOperateScope);
    const actions = useThreadActions();
    state.scopes.get(secondary)!.clear();
    await run(actions, target);
    expect(state.requests).toEqual([]);
  });

  it.each(operations)(
    "$name works after the target gains only task permission",
    async ({ name, run }) => {
      const actions = useThreadActions();
      state.scopes.get(primary)!.clear();
      state.scopes.get(secondary)!.add(AuthOrchestrationOperateScope);
      expect((await run(actions, target))._tag).toBe("Success");
      expect(state.requests).toEqual([
        expect.objectContaining({ action: name, environmentId: secondary }),
      ]);
    },
  );

  it.each(["confirmAndDeleteThread", "confirmAndUnpinThread"] as const)(
    "%s blocks a forbidden confirmation",
    async (action) => {
      await useThreadActions()[action](target);
      expect(state.confirm).not.toHaveBeenCalled();
      expect(state.requests).toEqual([]);
    },
  );

  it.each(["confirmAndDeleteThread", "confirmAndUnpinThread"] as const)(
    "%s rechecks after the confirmation",
    async (action) => {
      state.scopes.get(secondary)!.add(AuthOrchestrationOperateScope);
      const confirmation = deferred<boolean>();
      state.confirm.mockReturnValue(confirmation.promise);
      const result = useThreadActions()[action](target);
      // The computer is asked first what the deletion would erase.
      await vi.waitFor(() => expect(state.confirm).toHaveBeenCalledOnce());
      state.scopes.get(secondary)!.clear();
      confirmation.resolve(true);
      await result;
      expect(state.requests).toEqual([]);
      expect(state.localEffects).toEqual([]);
    },
  );

  it("names an archived thread in its delete confirmation and preserves it on cancel", async () => {
    state.threads = [];
    state.scopes.get(secondary)!.add(AuthOrchestrationOperateScope);
    state.confirm.mockResolvedValue(false);
    await useThreadActions().confirmAndDeleteThread(target, "Archived release notes");
    expect(state.confirm).toHaveBeenCalledWith(
      expect.stringContaining('Delete "Archived release notes" for good?'),
      expect.objectContaining({ variant: "destructive", confirmLabel: "Delete for good" }),
    );
    expect(state.requests).toEqual([]);
  });

  it.each([
    { asks: true, erases: true, question: "The thread and its messages are erased." },
    { asks: true, erases: false, question: "Its messages stay in the database" },
    // Switched off, the question still comes where deleting can't be taken back.
    { asks: false, erases: true, question: "The thread and its messages are erased." },
    { asks: false, erases: false, question: null },
  ])(
    "asks for erasing only what it said (setting $asks, computer erases $erases)",
    async ({ asks, erases, question }) => {
      state.scopes.get(secondary)!.add(AuthOrchestrationOperateScope);
      state.asksBeforeDeleting = asks;
      state.serverConfig.environment.capabilities.threadErasure = erases;
      state.confirm.mockResolvedValue(true);
      await useThreadActions().confirmAndDeleteThread(target);
      expect(state.confirm.mock.calls.map(([text]) => text)).toEqual(
        question === null ? [] : [expect.stringContaining(question)],
      );
      expect(
        state.requests.filter(({ action }) => action === "delete").map(({ input }) => input.erase),
      ).toEqual([erases ? { confirmed: "these" } : undefined]);
    },
  );

  it("asks again when side chats changed, and erases only what was confirmed last", async () => {
    state.scopes.get(secondary)!.add(AuthOrchestrationOperateScope);
    state.confirmed = ["one", "two"];
    state.askedTooEarly = 1;
    expect((await useThreadActions().confirmAndDeleteThread(target))._tag).toBe("Success");
    const questions = state.confirm.mock.calls.map(([text]) => text);
    expect(questions).toHaveLength(2);
    expect(questions[0]).not.toContain("have changed");
    expect(questions[1]).toContain("The side chats have changed since you were asked.");
    const deletions = state.requests.filter(({ action }) => action === "delete");
    expect(deletions.map(({ input }) => input.erase?.confirmed)).toEqual(["one", "two"]);

    state.requests.length = 0;
    state.confirmed = ["one", "two"];
    state.askedTooEarly = 1;
    state.confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await useThreadActions().confirmAndDeleteThread(target);
    expect(state.requests.filter(({ action }) => action === "delete")).toHaveLength(1);
  });

  it("says and does the same, even if the computer changes while it is asked", async () => {
    state.scopes.get(secondary)!.add(AuthOrchestrationOperateScope);
    state.whileAsked = () => {
      state.serverConfig.environment.capabilities.threadErasure = false;
    };
    await useThreadActions().confirmAndDeleteThread(target);
    state.serverConfig.environment.capabilities.threadErasure = true;
    expect(state.confirm.mock.calls[0]?.[0]).toContain("The thread and its messages are erased.");
    expect(state.requests.at(-1)?.input.erase).toEqual({ confirmed: "these" });
  });

  it("deletes nothing while the computer can't say what would be erased", async () => {
    state.scopes.get(secondary)!.add(AuthOrchestrationOperateScope);
    state.confirmed = [];
    await useThreadActions().confirmAndDeleteThread(target);
    expect(state.confirm).not.toHaveBeenCalled();
    expect(state.requests).toEqual([]);
    expect(state.toasts).toEqual(["Could not read what would be erased"]);
  });

  it("deletes an archived thread only with its own environment's grant", async () => {
    state.serverConfig.shellThreadFamilies = true;
    state.familyThreads = [
      {
        id: ThreadId.make("side-chat"),
        lineage: { parentThreadId: target.threadId, sideChat: true },
      },
      { id: ThreadId.make("fork"), lineage: { parentThreadId: target.threadId } },
      {
        id: ThreadId.make("other-side-chat"),
        lineage: { parentThreadId: ThreadId.make("other-parent"), sideChat: true },
      },
    ];
    state.threads = [];
    seedThreadPanelState(target);
    const actions = useThreadActions();
    await actions.deleteThread(target, { erase: { confirmed: "these" } });
    expect(state.requests).toEqual([]);
    expect(threadPanelStatePresence(target)).toEqual(panelStateKept);
    state.scopes.get(secondary)!.add(AuthOrchestrationOperateScope);
    expect((await actions.deleteThread(target, { erase: { confirmed: "these" } }))._tag).toBe(
      "Success",
    );
    expect(state.requests).toEqual([
      expect.objectContaining({ action: "delete", environmentId: secondary }),
    ]);
    expect(threadPanelStatePresence(target)).toEqual(panelStateCleared);
    expect(state.localEffects).toEqual([
      "release-uploads:thread",
      "clear-draft:thread",
      "release-uploads:side-chat",
      "clear-draft:side-chat",
      "refresh-archive",
      "clear-terminal-ui",
    ]);
    expect(state.localEffects).not.toContain("clear-draft:fork");
    expect(state.localEffects).not.toContain("clear-draft:other-side-chat");

    // The family read only finds drafts to clear; it never blocks the delete.
    state.familyLookupFails = true;
    state.requests = [];
    state.localEffects = [];
    expect((await actions.deleteThread(target, { erase: { confirmed: "these" } }))._tag).toBe(
      "Success",
    );
    expect(state.requests).toEqual([
      expect.objectContaining({ action: "delete", environmentId: secondary }),
    ]);
    expect(state.localEffects).toContain("clear-draft:thread");
  });

  it("stops before delete and local cleanup when permission is revoked during session stop", async () => {
    state.scopes.get(secondary)!.add(AuthOrchestrationOperateScope);
    state.threads[0]!.session = { status: "ready" };
    state.afterRequest = () => state.scopes.get(secondary)!.clear();
    seedThreadPanelState(target);
    expect(
      (await useThreadActions().deleteThread(target, { erase: { confirmed: "these" } }))._tag,
    ).toBe("Failure");
    expect(state.requests.map((request) => request.action)).toEqual(["stopSession"]);
    expect(state.localEffects).toEqual([]);
    expect(threadPanelStatePresence(target)).toEqual(panelStateKept);
  });

  it.each([
    { reason: "without source-control permission", sessionLookupFails: false },
    { reason: "when the permission lookup fails", sessionLookupFails: true },
  ])("deletes a worktree thread and keeps its worktree $reason", async ({ sessionLookupFails }) => {
    state.scopes.get(secondary)!.add(AuthOrchestrationOperateScope);
    state.threads[0]!.worktreePath = "/worktrees/thread";
    state.sessionLookupFails = sessionLookupFails;
    seedThreadPanelState(target);
    expect(
      (await useThreadActions().deleteThread(target, { erase: { confirmed: "these" } }))._tag,
    ).toBe("Success");
    expect(state.confirm).not.toHaveBeenCalled();
    expect(state.requests.map((request) => request.action)).toEqual(["stopSession", "delete"]);
    expect(state.localEffects).toContain("clear-terminal-ui");
    expect(threadPanelStatePresence(target)).toEqual(panelStateCleared);
  });

  it("keeps a hand-made worktree when the server says it is unmanaged", async () => {
    state.scopes
      .get(secondary)!
      .add(AuthOrchestrationOperateScope)
      .add(AuthSourceControlWriteScope);
    state.threads[0]!.worktreePath = "/hand-made/worktree";
    state.managedWorktree = false;
    expect(
      (await useThreadActions().deleteThread(target, { erase: { confirmed: "these" } }))._tag,
    ).toBe("Success");
    expect(state.confirm).not.toHaveBeenCalled();
    expect(state.requests.map((request) => request.action)).toEqual(["stopSession", "delete"]);
  });

  it("offers to delete the worktree that only its side chats share", async () => {
    state.scopes
      .get(secondary)!
      .add(AuthOrchestrationOperateScope)
      .add(AuthSourceControlWriteScope);
    state.threads[0]!.worktreePath = "/worktrees/thread";
    state.threads.push({
      ...state.threads[0]!,
      id: ThreadId.make("side-chat"),
      lineage: {
        parentThreadId: target.threadId,
        relationshipToParent: "fork",
        rootThreadId: target.threadId,
        sideChat: true,
      },
    });
    expect(
      (await useThreadActions().deleteThread(target, { erase: { confirmed: "these" } }))._tag,
    ).toBe("Success");
    expect(state.confirm).toHaveBeenCalledOnce();
    expect(state.requests.map((request) => request.action)).toEqual([
      "stopSession",
      "delete",
      "removeWorktree",
      "refreshStatus",
    ]);
    expect(state.requests.find((request) => request.action === "removeWorktree")).toMatchObject({
      input: { requireUnoccupied: true },
    });
  });

  it("clears the drafts of the side chats deleted with it", async () => {
    state.scopes.get(secondary)!.add(AuthOrchestrationOperateScope);
    const parent = state.threads[0]!;
    state.threads.push(
      {
        ...parent,
        id: ThreadId.make("side-chat"),
        lineage: { ...parent.lineage, parentThreadId: parent.id, sideChat: true },
      },
      {
        ...parent,
        id: ThreadId.make("fork"),
        lineage: { ...parent.lineage, parentThreadId: parent.id },
      },
    );
    expect(
      (await useThreadActions().deleteThread(target, { erase: { confirmed: "these" } }))._tag,
    ).toBe("Success");
    expect(state.localEffects).toEqual(
      expect.arrayContaining(["release-uploads:side-chat", "clear-draft:side-chat"]),
    );
    expect(state.localEffects).not.toContain("clear-draft:fork");
  });

  it("does not request worktree removal after its grant is revoked during delete", async () => {
    state.scopes
      .get(secondary)!
      .add(AuthOrchestrationOperateScope)
      .add(AuthSourceControlWriteScope);
    state.threads[0]!.worktreePath = "/worktrees/thread";
    state.afterRequest = () => state.scopes.get(secondary)!.delete(AuthSourceControlWriteScope);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = await useThreadActions().deleteThread(target, {
        erase: { confirmed: "these" },
      });
      expect(result._tag).toBe("Success");
      expect(state.requests.map((request) => request.action)).toEqual(["stopSession", "delete"]);
      expect(state.toasts).toContain("Failed to delete worktree");
      expect(state.localEffects).toContain("clear-terminal-ui");
    } finally {
      consoleError.mockRestore();
    }
  });
});

it("says when a thread could not be marked unread", async () => {
  const environmentId = EnvironmentId.make("secondary");
  const ref = { environmentId, threadId: ThreadId.make("thread") };
  state.toasts = [];
  state.scopes.set(environmentId, new Set());
  await useThreadActions().markThreadUnread(ref);
  expect(state.toasts).toEqual(["Failed to mark thread unread"]);

  state.toasts = [];
  state.scopes.set(environmentId, new Set([AuthOrchestrationOperateScope]));
  await useThreadActions().markThreadUnread(ref);
  expect(state.toasts).toEqual([]);
});
