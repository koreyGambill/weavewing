import { AuthOrchestrationOperateScope, EnvironmentId, ThreadId } from "@weave/contracts";
import { AsyncResult } from "effect/reactivity";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { ThreadActionMenuId, ThreadMenuItem } from "../components/threadActionMenu.logic";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

const state = vi.hoisted(() => ({
  granted: new Set<string>(),
  canSettleDelegates: new Set<string>(),
  lineage: { parentThreadId: null, relationshipToParent: null } as Record<string, unknown>,
  settledDelegates: [] as unknown[],
  effects: [] as string[],
  completed: deferred<void>(),
  show: vi.fn<
    (
      items: ReadonlyArray<ThreadMenuItem<ThreadActionMenuId>>,
      position: { x: number; y: number },
    ) => Promise<ThreadActionMenuId | null>
  >(),
}));

function recordEffect(action: string) {
  state.effects.push(action);
  state.completed.resolve();
}

vi.mock("../components/chat/changeThreadFolderDialogState", () => ({
  openChangeThreadFolder: () => recordEffect("change-folder"),
}));
vi.mock("../components/CustomSnoozeDialog", () => ({ requestCustomSnooze: vi.fn() }));
vi.mock("../components/questions/openThreadQuestions", () => ({ openThreadQuestions: vi.fn() }));
vi.mock("react", () => ({
  useCallback: (callback: unknown) => callback,
  useMemo: (factory: () => unknown) => factory(),
}));
vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({ navigate: async () => recordEffect("project-settings") }),
}));
vi.mock("../state/peerLinks", () => ({
  openThreadHandoff: () => recordEffect("handoff-thread"),
  readCanHandoffThread: () => false,
}));
vi.mock("../state/session", () => ({
  readEnvironmentScope: (environmentId: string, scope: string) =>
    scope === AuthOrchestrationOperateScope && state.granted.has(environmentId),
}));
vi.mock("../state/delegateSettlement", () => ({
  readCanSettleDelegates: (environmentId: string) => state.canSettleDelegates.has(environmentId),
  useSettleFinishedDelegates: () => async (targets: unknown, scope: unknown) => {
    state.settledDelegates.push({ targets, scope });
    recordEffect("settle-delegates");
  },
}));
vi.mock("../state/entities", () => ({
  readEnvironmentServerConfigLoaded: () => true,
  readEnvironmentSupportsAutoSettleOptOut: () => true,
  readThreadShell: () => ({
    id: "thread",
    environmentId: "secondary",
    projectId: "project",
    title: "Thread",
    branch: "main",
    worktreePath: null,
    runtime: null,
    latestRun: null,
    lineage: state.lineage,
  }),
  useProjects: () => [{ id: "project", environmentId: "secondary" }],
}));
vi.mock("./useDeletionQuestion", () => ({
  wasAskedTooEarly: () => false,
  useConfirmedDeletion:
    () =>
    async ({ asksAlways }: { asksAlways: boolean }) => {
      recordEffect(asksAlways ? "confirm" : "not asked");
      return false;
    },
}));
vi.mock("../state/threadErasure", () => ({ erasesThreads: () => true }));
vi.mock("../state/environments", () => ({ usePrimaryEnvironmentId: () => "primary" }));
vi.mock("../state/threads", () => ({ threadEnvironment: { updateMetadata: "metadata" } }));
vi.mock("../state/use-atom-command", () => ({
  useAtomCommand: () => async () => {
    recordEffect("metadata");
    return AsyncResult.success(undefined);
  },
}));
vi.mock("../components/ThreadMenu", () => ({
  showThreadMenu: async (...args: Parameters<typeof state.show>) => {
    const id = await state.show(...args);
    return id === null ? null : { id, event: { ctrlKey: false, metaKey: false } };
  },
}));
vi.mock("../localApi", () => ({
  readLocalApi: () => ({
    dialogs: {
      confirm: async () => {
        recordEffect("confirm");
        return false;
      },
    },
  }),
}));
vi.mock("@weave/client-runtime/state/project-grouping", () => ({
  deriveLogicalProjectKeyFromSettings: () => "project",
  derivePhysicalProjectKey: () => "project",
  selectProjectGroupingSettings: () => ({}),
}));
vi.mock("../sidebarProjectGrouping", () => ({
  buildPhysicalToLogicalProjectKeyMap: () => new Map(),
}));
vi.mock("../uiStateStore", () => ({
  useUiStateStore: (select: (store: unknown) => unknown) =>
    select({
      markThreadUnread: () => recordEffect("mark-unread"),
    }),
}));
vi.mock("../components/ui/toast", () => ({
  stackedThreadToast: (toast: unknown) => toast,
  toastManager: { add: () => state.completed.resolve() },
}));
vi.mock("../components/Sidebar.snooze", () => ({
  resolveSnoozePresets: () => [
    { id: "hour", label: "In 1 hour", whenLabel: "3 PM", snoozedUntil: "2099-01-01T00:00:00Z" },
  ],
  snoozeWakeDescription: () => "later",
}));
vi.mock("./useCopyToClipboard", () => ({
  useCopyToClipboard: () => ({ copyToClipboard: () => recordEffect("copy") }),
}));
vi.mock("./useHandleNewThread", () => ({
  useNewThreadHandler: () => async () => recordEffect("draft"),
}));
vi.mock("./useSettings", () => ({
  useClientSettings: (select: (settings: unknown) => unknown) =>
    select({
      confirmThreadDelete: false,
      confirmThreadArchive: true,
      timestampFormat: "12-hour",
    }),
}));
vi.mock("./useThreadActions", () => ({
  useThreadActions: () =>
    Object.fromEntries(
      [
        "markThreadUnread",
        "settleThread",
        "unsettleThread",
        "snoozeThread",
        "unsnoozeThread",
        "pinThread",
        "confirmAndUnpinThread",
        "archiveThread",
        "deleteThread",
      ].map((action) => [
        action,
        async () => {
          recordEffect(action === "markThreadUnread" ? "mark-unread" : action);
          return AsyncResult.success(undefined);
        },
      ]),
    ),
}));

import { useThreadActionMenu } from "./useThreadActionMenu";

const target = {
  environmentId: EnvironmentId.make("secondary"),
  threadId: ThreadId.make("thread"),
};
const position = { x: 10, y: 20 };
const createMenu = (options: { readonly onFind?: (threadRef: typeof target) => void } = {}) =>
  useThreadActionMenu({
    threadRef: target,
    projectCwd: "/project",
    onStartRename: () => recordEffect("rename"),
    onEditLabels: () => recordEffect("edit-labels"),
    onFind: options.onFind,
  });

beforeEach(() => {
  state.granted = new Set(["primary"]);
  state.canSettleDelegates = new Set();
  state.lineage = { parentThreadId: null, relationshipToParent: null };
  state.settledDelegates = [];
  state.effects = [];
  state.completed = deferred<void>();
  state.show.mockReset().mockResolvedValue(null);
});

describe("thread menu permissions", () => {
  it.each(["rename", "regenerate-title", "delete", "pin", "settle", "archive"] as const)(
    "%s rechecks after the menu closes",
    async (action) => {
      state.granted.add("secondary");
      const choice = deferred<ThreadActionMenuId | null>();
      state.show.mockReturnValue(choice.promise);
      createMenu().openMenu(position);
      state.granted.delete("secondary");
      choice.resolve(action);
      await state.completed.promise;
      expect(state.effects).toEqual([]);
    },
  );

  it("offers find only to a header that can open it, without task permission", async () => {
    createMenu().openMenu(position);
    expect(state.show.mock.calls[0]![0].some((item) => item.id === "find")).toBe(false);
    state.show.mockResolvedValue("find");
    const onFind = vi.fn(() => recordEffect("find"));
    createMenu({ onFind }).openMenu(position);
    await state.completed.promise;
    const items = state.show.mock.calls[1]![0];
    const find = items.find((item) => item.id === "find");
    expect(find).toMatchObject({ label: "Find in thread" });
    expect(find?.disabled).not.toBe(true);
    expect(state.effects).toEqual(["find"]);
    expect(onFind).toHaveBeenCalledExactlyOnceWith(target);
  });
});

it("opens the labels from the header, for which the entry did nothing before", async () => {
  state.granted.add("secondary");
  state.show.mockResolvedValue("edit-labels");
  createMenu().openMenu(position);
  await state.completed.promise;
  expect(state.effects).toEqual(["edit-labels"]);
});

it("asks before it deletes even where that question is turned off", async () => {
  state.granted.add("secondary");
  state.show.mockResolvedValue("delete");
  createMenu().openMenu(position);
  await state.completed.promise;
  expect(state.effects).toEqual(["confirm"]);
});

describe("settle finished delegates", () => {
  const offered = () => state.show.mock.calls[0]![0].some((item) => item.id === "settle-delegates");
  const closeMenu = () =>
    state.show.mockImplementation(async () => {
      state.completed.resolve();
      return null;
    });

  // Shells leave out finished, idle subagents, so the thread shows none below it.
  it("settles below a lead thread whose finished delegates are absent from the shells", async () => {
    state.granted.add("secondary");
    state.canSettleDelegates.add("secondary");
    state.show.mockResolvedValue("settle-delegates");
    createMenu().openMenu(position);
    await state.completed.promise;
    expect(offered()).toBe(true);
    expect(state.settledDelegates).toEqual([{ targets: [target], scope: "thread" }]);
  });

  it("is not offered without dispatch permission", async () => {
    state.granted.add("secondary");
    closeMenu();
    createMenu().openMenu(position);
    await state.completed.promise;
    expect(offered()).toBe(false);
  });

  it("is not offered on a subagent thread", async () => {
    state.granted.add("secondary");
    state.canSettleDelegates.add("secondary");
    state.lineage = { parentThreadId: "lead", relationshipToParent: "subagent" };
    closeMenu();
    createMenu().openMenu(position);
    await state.completed.promise;
    expect(offered()).toBe(false);
  });
});
