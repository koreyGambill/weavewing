import type { NotificationInbox } from "@weave/client-runtime/state/notifications";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { useChannelSelection } from "./channels/channelNavigation";
import type { AnyRouter } from "@tanstack/react-router";
import {
  EnvironmentId,
  NotificationId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  type Notification as InboxNotification,
  type Channel,
  type ChannelPost,
  type ChannelPostsPage,
  type OrchestrationV2CacheOutcome,
  type WaitingItemSummary,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { fakeTimers, stubGlobal } from "../../test/render";
import { RELEASED_COMPLETION_GRACE_MS } from "./ThreadNotificationCoordinator.logic";

const state = vi.hoisted(() => ({
  mode: "notifications",
  inApp: false,
  glyphAlerts: false,
  glyph: vi.fn(),
  cacheFightEnabled: false,
  fight: vi.fn(),
  toast: vi.fn(),
  closeToast: vi.fn(),
  /** The pending requests the open chat knows of; undefined while it has not loaded. */
  pendingRequests: undefined as ReadonlyArray<string> | undefined,
  shells: null as unknown as { set: (id: string, value: unknown) => void },
  navigate: vi.fn(),
  sound: vi.fn(),
  badge: vi.fn(),
  settingsListeners: new Set<() => void>(),
}));
vi.mock(import("./ui/toast"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    toastManager: {
      ...actual.toastManager,
      add: state.toast as never,
      close: state.closeToast as never,
    },
  };
});
vi.mock(import("../state/shell"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentShell: {
      ...actual.environmentShell,
      stateValueAtom: ((id: string) => shellAtom(id)) as never,
    },
  };
});
vi.mock(import("../state/presentation"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentSummaries: {
      ...actual.environmentSummaries,
      // Read lazily: the factory runs before this module's own bindings exist.
      get environmentIdsAtom() {
        return environmentIdsAtom as never;
      },
    },
  };
});
vi.mock(import("../state/threads"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentThreadShells: {
      ...actual.environmentThreadShells,
      pendingSubagentRequestsAtom: (() => noRequestsAtom) as never,
      get delegatedUnderParentAtom() {
        return noDelegatedAtom as never;
      },
    },
    environmentThreadDetails: {
      ...actual.environmentThreadDetails,
      quietThreadAtom: (() =>
        Atom.make(() =>
          state.pendingRequests === undefined
            ? null
            : {
                projection: {
                  runtimeRequests: state.pendingRequests.map((id) => ({ id, status: "pending" })),
                },
              },
        ).pipe(Atom.setIdleTTL(0))) as never,
    },
  };
});
vi.mock(import("../hooks/useSettings"), async (original) => ({
  ...(await original()),
  subscribeClientSettings: ((listener: () => void) => {
    state.settingsListeners.add(listener);
    return () => state.settingsListeners.delete(listener);
  }) as never,
  getClientSettings: (() => ({
    notificationMode: state.mode,
    inAppNotificationsEnabled: state.inApp,
    threadGlyphAlertsEnabled: state.glyphAlerts,
    cacheFightEnabled: state.cacheFightEnabled,
  })) as never,
}));
vi.mock(import("../threadNotifications"), async (original) => ({
  ...(await original()),
  playNotificationSound: state.sound,
  unlockNotificationAudio: vi.fn(),
  setNotificationBadge: state.badge,
}));

vi.mock(import("../threadAttention"), async (importOriginal) => ({
  visibleThreadTab: (await importOriginal()).visibleThreadTab,
  showThreadAttention: state.glyph,
}));
vi.mock(import("../cacheFight"), async (original) => ({
  ...(await original()),
  showCacheFight: state.fight,
}));

const channelNotifications = await vi.hoisted(async () => {
  const { Atom, AsyncResult } = await import("effect/reactivity");
  return {
    channels: Atom.make<readonly { key: string; environmentId: EnvironmentId; channel: Channel }[]>(
      [],
    ),
    page: Atom.make<AsyncResult.AsyncResult<ChannelPostsPage>>(AsyncResult.initial()),
    requested: vi.fn(),
    legacyConfig: Atom.make<{ environment: { capabilities: { notifications: boolean } } } | null>(
      null,
    ),
    noLegacyConfig: Atom.make(null),
    legacyInbox: Atom.make<AsyncResult.AsyncResult<NotificationInbox>>(AsyncResult.initial()),
  };
});
vi.mock(import("../state/channels"), async (original) => ({
  ...(await original()),
  channelsAtom: channelNotifications.channels as never,
  channelPosts: ((target: unknown) => {
    channelNotifications.requested(target);
    return channelNotifications.page;
  }) as never,
}));

vi.mock(import("../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: ((id: string) =>
        id === "one"
          ? channelNotifications.legacyConfig
          : channelNotifications.noLegacyConfig) as never,
      notificationsLive: (() => channelNotifications.legacyInbox) as never,
    },
  };
});

import { threadHandoffStore } from "../threadHandoff";
import { selectThreadTileLayout, useRightPanelStore } from "../rightPanelStore";
import { CONVERSATION_TAB_ID, getTileGroups, relatedThreadTabId } from "../threadTileLayout";
import { startThreadNotifications } from "./ThreadNotificationCoordinator";

let registry: AtomRegistry.AtomRegistry;
const shellAtom = Atom.family((_id: string) => Atom.make<unknown>(null));
const environmentIdsAtom = Atom.make<ReadonlyArray<string>>([]);
const noRequestsAtom = Atom.make(new Map());
const noDelegatedAtom = Atom.make<ReadonlySet<string>>(new Set<string>());
state.shells = { set: (id, value) => registry.set(shellAtom(id), value) };

class TestNotification extends EventTarget {
  static permission = "granted";
  static sent: TestNotification[] = [];
  close = vi.fn();
  get tag() {
    return this.options.tag ?? "";
  }
  constructor(
    readonly title: string,
    readonly options: NotificationOptions,
  ) {
    super();
    TestNotification.sent.push(this);
  }
}

const thread = {
  id: "thread",
  title: "Test thread",
  archivedAt: null as string | null,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  latestRunReactionOnly: false,
  pendingRequestId: "request-1",
  session: null as { status: string } | null,
  latestTurn: { turnId: "turn", state: "running", completedAt: null as string | null },
};
let focused = false;
let visibility = "visible";

const SHELL_NOW = DateTime.makeUnsafe("2026-09-13T07:00:00.000Z");

function toV2ThreadShell(
  input: typeof thread & {
    cacheOutcome?: OrchestrationV2CacheOutcome;
    waiting?: ReadonlyArray<WaitingItemSummary>;
  },
) {
  const latestTurn = input.latestTurn;
  return {
    id: input.id,
    projectId: "project",
    title: input.title,
    providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: {
      rootThreadId: input.id,
      parentThreadId: null,
      relationshipToParent: null,
    },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    latestRunId: latestTurn.turnId,
    cacheOutcome: input.cacheOutcome,
    waiting: input.waiting,
    waitingCounts: input.waiting && {
      question: input.waiting.filter(({ kind }) => kind === "question").length,
      task: input.waiting.filter(({ kind }) => kind === "task").length,
      qa: 0,
    },
    activeRunId: null,
    status:
      latestTurn.state === "completed"
        ? "completed"
        : latestTurn.state === "error" || input.session?.status === "error"
          ? "failed"
          : "running",
    pendingRuntimeRequest: input.hasPendingUserInput
      ? { id: input.pendingRequestId, kind: "user_input", createdAt: SHELL_NOW }
      : input.hasPendingApprovals
        ? { id: input.pendingRequestId, kind: "command", createdAt: SHELL_NOW }
        : null,
    latestRunReactionOnly: input.latestRunReactionOnly,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: SHELL_NOW,
    updatedAt: SHELL_NOW,
    latestRunRequestedAt: SHELL_NOW,
    latestRunStartedAt: SHELL_NOW,
    latestRunCompletedAt: latestTurn.completedAt
      ? DateTime.makeUnsafe(latestTurn.completedAt)
      : undefined,
    archivedAt: input.archivedAt ? DateTime.makeUnsafe(input.archivedAt) : null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
}

function shell(
  overrides: Partial<Parameters<typeof toV2ThreadShell>[0]> = {},
  ...others: Array<Partial<Parameters<typeof toV2ThreadShell>[0]>>
) {
  return {
    status: "live",
    snapshot: Option.some({
      threads: [overrides, ...others].map((override) =>
        toV2ThreadShell({ ...thread, ...override }),
      ),
    }),
  };
}
// The mocked modules read `state` and the focus flags, so every test resets them before
// starting the service.
function setup() {
  vi.clearAllMocks();
  const stack = new AsyncDisposableStack();
  registry = AtomRegistry.make();
  const testRegistry = registry;
  stack.defer(() => testRegistry.dispose());
  state.mode = "notifications";
  state.inApp = false;
  state.glyphAlerts = false;
  state.cacheFightEnabled = false;
  state.pendingRequests = [];
  state.settingsListeners.clear();
  registry.set(environmentIdsAtom, ["one", "two"]);
  state.shells.set("one", shell());
  state.shells.set("two", shell());
  focused = false;
  visibility = "visible";
  TestNotification.permission = "granted";
  TestNotification.sent = [];
  stack.use(stubGlobal("Notification", TestNotification));
  stack.use(vi.spyOn(window, "focus").mockImplementation(() => undefined));
  stack.use(vi.spyOn(document, "hasFocus").mockImplementation(() => focused));
  stack.use(
    vi
      .spyOn(document, "visibilityState", "get")
      .mockImplementation(() => visibility as DocumentVisibilityState),
  );
  const routeListeners = new Set<() => void>();
  const route = { params: {} as Record<string, string> };
  const router = {
    state: { matches: [route], location: { pathname: "/", state: { __TSR_index: 0 } } },
    navigate: state.navigate,
    subscribe: (_event: string, listener: () => void) => {
      routeListeners.add(listener);
      return () => routeListeners.delete(listener);
    },
  } as unknown as AnyRouter;
  return {
    router,
    start: () => {
      stack.defer(startThreadNotifications(testRegistry, router));
    },
    setEnvironmentIds: (ids: ReadonlyArray<string>) => testRegistry.set(environmentIdsAtom, ids),
    openThread: (environmentId: string, threadId: string) => {
      route.params = { environmentId, threadId };
      for (const listener of routeListeners) listener();
    },
    changeSettings: () => {
      for (const listener of state.settingsListeners) listener();
    },
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

it.each([
  { asked: "2026-09-13T07:01:00.000Z", kind: "question", title: "Question for you" },
  { asked: "2026-09-13T07:01:00.000Z", kind: "task", title: "Task for you" },
  { asked: "2026-09-13T06:00:00.000Z", kind: "question", title: "Thread completed" },
] as const)("announces a turn that left a $kind asked at $asked as $title", async (step) => {
  const waiting = [
    {
      kind: step.kind,
      ref: "Q1",
      key: "one",
      title: "Import them again?",
      state: "open" as const,
      since: step.asked,
    },
  ];
  const latestTurn = {
    turnId: "turn",
    state: "completed",
    completedAt: "2026-09-13T07:02:00.000Z",
  };
  const body =
    step.title === "Thread completed" ? "Test thread" : "Test thread: Import them again?";
  for (const inApp of [false, true]) {
    await using app = setup();
    state.inApp = inApp;
    focused = inApp;
    app.start();
    state.shells.set("one", shell({ waiting, latestTurn }));
    if (inApp) {
      expect(state.toast).toHaveBeenCalledOnce();
      expect(state.toast).toHaveBeenCalledWith(
        expect.objectContaining({ title: step.title, description: body }),
      );
    } else {
      expect(TestNotification.sent.map(({ title, options }) => [title, options.body])).toEqual([
        [step.title, body],
      ]);
    }
  }
});

it.each(["hasPendingApprovals", "hasPendingUserInput"] as const)(
  "badges %s and clears when notifications are disabled",
  async (flag) => {
    await using app = setup();
    app.start();
    state.shells.set("one", shell({ [flag]: true }));
    expect(state.badge).toHaveBeenLastCalledWith(1);
    const notification = TestNotification.sent[0]!;
    notification.dispatchEvent(new Event("click"));
    expect(state.navigate).toHaveBeenCalledWith({
      to: "/$environmentId/$threadId",
      params: { environmentId: EnvironmentId.make("one"), threadId: "thread" },
    });
    state.mode = "sound";
    app.changeSettings();
    expect(state.badge).toHaveBeenLastCalledWith(0);
    expect(notification.close).toHaveBeenCalled();
  },
);

it.each(["hasPendingApprovals", "hasPendingUserInput"] as const)(
  "notifies once per %s request, not again as queued runs start behind it",
  async (flag) => {
    await using app = setup();
    app.start();
    const waiting = (turnId: string, pendingRequestId: string) =>
      shell({
        [flag]: true,
        pendingRequestId,
        latestTurn: { turnId, state: "running", completedAt: null },
      });
    state.shells.set("one", waiting("turn-1", "request-1"));
    state.shells.set("one", waiting("turn-2", "request-1"));
    state.shells.set("one", waiting("turn-2", "request-2"));
    const title = flag === "hasPendingApprovals" ? "Approval needed" : "Input needed";
    expect(TestNotification.sent.map(({ title }) => title)).toEqual([title, title]);
  },
);

it("presents completion notifications and sound as soon as the shell completes", async () => {
  await using app = setup();
  state.mode = "notifications-and-sound";
  app.start();
  state.shells.set(
    "one",
    shell({
      latestTurn: { turnId: "turn", state: "completed", completedAt: "2026-09-13T07:00:01.000Z" },
    }),
  );
  expect(TestNotification.sent.map((sent) => sent.title)).toEqual(["Thread completed"]);
  expect(state.sound).toHaveBeenCalledWith("completion", expect.any(Function));
});

it("silences reaction-only completions across notifications, sound, glyphs, and badges", async () => {
  await using app = setup();
  state.mode = "notifications-and-sound";
  state.glyphAlerts = true;
  app.start();
  state.shells.set(
    "one",
    shell({
      latestRunReactionOnly: true,
      latestTurn: { turnId: "turn", state: "completed", completedAt: "2026-09-13T07:00:01.000Z" },
    }),
  );
  expect(TestNotification.sent).toEqual([]);
  expect(state.sound).not.toHaveBeenCalled();
  expect(state.glyph).not.toHaveBeenCalled();
  expect(state.badge).not.toHaveBeenCalledWith(1);
  state.shells.set("one", shell({ latestRunReactionOnly: true, hasPendingApprovals: true }));
  expect(TestNotification.sent.map((sent) => sent.title)).toEqual(["Approval needed"]);
});
it.each([false, true])(
  "presents one completion when a monitor ends with a final wake (disconnected: %s)",
  async (disconnect) => {
    await using app = setup();
    using _timers = fakeTimers();
    state.mode = "notifications-and-sound";
    app.start();
    const watching = (
      turnId: string,
      turnState: string,
      completedAt: string | null,
      latestRunBackgroundWake: boolean,
      pendingBackgroundTasks: ReadonlyArray<{ taskId: string; kind: "monitor" }>,
    ) => ({
      status: "live",
      snapshot: Option.some({
        threads: [
          {
            ...toV2ThreadShell({
              ...thread,
              latestTurn: { turnId, state: turnState, completedAt },
            }),
            latestRunBackgroundWake,
            pendingBackgroundTasks,
          },
        ],
      }),
    });
    const monitor = [{ taskId: "watch", kind: "monitor" as const }];
    const titles = () => TestNotification.sent.map(({ title }) => title);
    state.shells.set(
      "one",
      watching("turn", "completed", "2026-09-13T07:00:01.000Z", false, monitor),
    );
    expect(titles()).toEqual(["Thread completed"]);

    state.shells.set("one", watching("wake", "running", null, true, monitor));
    state.shells.set(
      "one",
      watching("wake", "completed", "2026-09-13T07:00:09.000Z", true, monitor),
    );
    expect(titles()).toEqual(["Thread completed"]);

    // The adapter drains the roster before the final wake starts.
    state.shells.set("one", watching("wake", "completed", "2026-09-13T07:00:09.000Z", true, []));
    expect(titles()).toEqual(["Thread completed"]);
    if (disconnect) {
      state.shells.set("one", {
        ...watching("wake", "completed", "2026-09-13T07:00:09.000Z", true, []),
        status: "cached",
      });
      vi.advanceTimersByTime(RELEASED_COMPLETION_GRACE_MS);
      expect(titles()).toEqual(["Thread completed"]);
    }

    state.shells.set("one", watching("final", "running", null, false, []));
    vi.advanceTimersByTime(RELEASED_COMPLETION_GRACE_MS);
    state.shells.set("one", watching("final", "completed", "2026-09-13T07:00:11.000Z", false, []));
    expect(titles()).toEqual(["Thread completed", "Thread completed"]);
    expect(state.sound).toHaveBeenCalledTimes(2);
  },
);

it.each(["hasPendingApprovals", "hasPendingUserInput"] as const)(
  "notifies for offline completion and %s once across reconnects",
  async (flag) => {
    await using app = setup();
    const asking = { id: "asking", hasPendingApprovals: true };
    const offline = { id: "offline", [flag]: true };
    const done = {
      id: "done",
      latestTurn: {
        turnId: "done-turn",
        state: "completed",
        completedAt: "2026-09-13T07:00:00.000Z",
      },
    };
    state.shells.set("one", shell({ id: "working" }, { id: "asking" }, { id: "offline" }, done));
    app.start();
    state.shells.set("one", shell({ id: "working" }, asking, { id: "offline" }, done));
    state.shells.set("one", {
      ...shell({ id: "working" }, asking, { id: "offline" }, done),
      status: "cached",
    });

    const completed = {
      id: "working",
      latestTurn: { turnId: "turn", state: "completed", completedAt: "2026-09-13T07:05:00.000Z" },
    };
    state.shells.set("one", {
      ...shell(completed, asking, offline, done),
      status: "synchronizing",
    });
    state.shells.set("one", shell(completed, asking, offline, done));

    expect(TestNotification.sent.map(({ title }) => title)).toEqual([
      "Approval needed",
      "Thread completed",
      flag === "hasPendingApprovals" ? "Approval needed" : "Input needed",
    ]);
    state.shells.set("one", { ...shell(completed, asking, offline, done), status: "cached" });
    state.shells.set("one", shell(completed, asking, offline, done));
    expect(TestNotification.sent.map(({ title }) => title)).toEqual([
      "Approval needed",
      "Thread completed",
      flag === "hasPendingApprovals" ? "Approval needed" : "Input needed",
    ]);
  },
);

it.each([false, true])(
  "does not replay a notified completion after reconnect (continued: %s)",
  async (continued) => {
    await using app = setup();
    app.start();
    const completed = shell({
      latestTurn: { turnId: "turn", state: "completed", completedAt: "2026-09-13T07:05:00.000Z" },
    });
    state.shells.set("one", completed);
    state.shells.set("one", { ...completed, status: "cached" });
    expect(TestNotification.sent.map(({ title }) => title)).toEqual(["Thread completed"]);
    state.shells.set("one", continued ? shell() : completed);
    expect(TestNotification.sent.map(({ title }) => title)).toEqual(["Thread completed"]);
  },
);

it.each([false, true])(
  "uses a pane cue for the viewed thread and an overlay for a background thread: %s",
  async (viewing) => {
    await using app = setup();
    state.mode = "off";
    state.glyphAlerts = true;
    focused = true;
    if (viewing) app.router.state.matches[0]!.params = { environmentId: "one", threadId: "thread" };
    app.start();
    expect(state.glyph).not.toHaveBeenCalled();
    const done = shell({
      latestTurn: { turnId: "turn", state: "completed", completedAt: "2026-09-13T07:00:01.000Z" },
    });
    state.shells.set("one", done);
    expect(state.glyph).toHaveBeenCalledExactlyOnceWith({
      environmentId: "one",
      threadId: "thread",
      seed: undefined,
      title: "Test thread",
      presentation: viewing ? "pane" : "overlay",
    });
    state.shells.set("one", done);
    expect(state.glyph).toHaveBeenCalledTimes(1);
    state.glyphAlerts = false;
    app.changeSettings();
    state.shells.set("two", shell({ hasPendingUserInput: true }));
    expect(state.glyph).toHaveBeenCalledTimes(1);
  },
);

const tileHost = scopeThreadRef(EnvironmentId.make("one"), ThreadId.make("notification-host"));
const tiledThread = scopeThreadRef(tileHost.environmentId, ThreadId.make(thread.id));
const completedTurn = { turnId: "turn", state: "completed", completedAt: "2026-09-13T07:00:01Z" };

function placeNotificationThread(
  placement: "shown" | "inactive tab" | "behind maximized tile" | "minimized" = "shown",
) {
  const store = useRightPanelStore.getState();
  store.openRelatedThread(tileHost, tiledThread, "thread", thread.title, "tile-2");
  if (placement === "inactive tab") store.open(tileHost, "notes", "tile-2");
  if (placement === "behind maximized tile" || placement === "minimized") {
    const groups = getTileGroups(
      selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, tileHost),
    );
    const host = groups.find((group) => group.tabs.includes(CONVERSATION_TAB_ID))!;
    const target = groups.find((group) => group.id !== host.id)!;
    store.applyTileAction(
      tileHost,
      placement === "minimized"
        ? { type: "minimize-group", groupId: target.id }
        : { type: "maximize", groupId: host.id },
    );
  }
  return { [Symbol.dispose]: () => store.removeThread(tileHost) };
}

it.each(["shown", "inactive tab", "behind maximized tile", "minimized"] as const)(
  "uses the same completion cue and notice visibility when the thread tile is %s",
  async (placement) => {
    await using app = setup();
    using _tile = placeNotificationThread(placement);
    state.inApp = true;
    state.glyphAlerts = true;
    focused = true;
    app.openThread(tileHost.environmentId, tileHost.threadId);
    app.start();
    state.shells.set("one", shell({ latestTurn: completedTurn }));
    if (placement === "shown") {
      expect(state.toast).not.toHaveBeenCalled();
    } else {
      expect(state.toast).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ title: "Thread completed" }),
      );
    }
    expect(state.glyph).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ presentation: placement === "shown" ? "pane" : "overlay" }),
    );
    expect(TestNotification.sent).toEqual([]);
  },
);

it.each(["hidden", "unfocused"] as const)(
  "keeps desktop completion notifications and sound when the window is %s",
  async (windowState) => {
    await using app = setup();
    using _tile = placeNotificationThread();
    state.inApp = true;
    state.mode = "notifications-and-sound";
    focused = windowState === "hidden";
    visibility = windowState === "hidden" ? "hidden" : "visible";
    app.openThread(tileHost.environmentId, tileHost.threadId);
    app.start();
    state.shells.set("one", shell({ latestTurn: completedTurn }));
    expect(state.toast).not.toHaveBeenCalled();
    expect(TestNotification.sent.map(({ title }) => title)).toEqual(["Thread completed"]);
    expect(state.sound).toHaveBeenCalledExactlyOnceWith("completion", expect.any(Function));
  },
);

const askedQuestion = {
  latestTurn: completedTurn,
  waiting: [
    {
      kind: "question" as const,
      ref: "Q1",
      key: "Q1",
      title: "Which copy should I use?",
      state: "open" as const,
      since: "2026-09-13T07:00:00Z",
    },
  ],
};
const needs = [
  {
    title: "Question for you",
    change: askedQuestion,
    card: '<div data-attention-card="question:Q1" style="height: 80px">Question</div>',
  },
  {
    title: "Approval needed",
    change: { hasPendingApprovals: true },
    card: '<div data-attention-card="approval:request-1" style="height: 80px">Approval</div>',
  },
  {
    title: "Input needed",
    change: { hasPendingUserInput: true },
    card: '<div data-attention-card="input:request-1" style="height: 40px">Question</div>',
  },
  {
    title: "Thread failed",
    change: {
      latestTurn: { turnId: "turn", state: "error", completedAt: "2026-09-13T07:00:01Z" },
    },
    card: '<div data-attention-card="failure:turn" style="height: 40px">Error</div>',
  },
];

/** The asking thread's tile on screen, with its card where the test puts it. */
function showTile(card: string, scrolledTo = 0) {
  const tile = document.createElement("div");
  tile.dataset.tileContent = relatedThreadTabId(tiledThread);
  tile.style.cssText = "position: fixed; inset: 0; width: 300px; height: 200px; overflow: auto";
  tile.innerHTML = `<div style="height: 1000px">${card}</div>`;
  document.body.append(tile);
  tile.scrollTop = scrolledTo;
  return { tile, [Symbol.dispose]: () => tile.remove() };
}

it.each(needs)("shows no $title notice while its card is seen in a tile", async (need) => {
  await using app = setup();
  using _placed = placeNotificationThread();
  using shown = showTile("");
  state.inApp = true;
  state.mode = "notifications-and-sound";
  focused = true;
  app.openThread(tileHost.environmentId, tileHost.threadId);
  app.start();
  using _timers = fakeTimers();
  state.shells.set("one", shell(need.change));
  // The chat draws the card a moment after the thread asks.
  shown.tile.innerHTML = need.card;
  await vi.advanceTimersByTimeAsync(5_000);
  expect(state.toast).not.toHaveBeenCalled();
  // Something else then needs the user, and only that is announced.
  shown.tile.innerHTML = "";
  state.shells.set(
    "one",
    shell({
      ...need.change,
      hasPendingUserInput: false,
      hasPendingApprovals: true,
      pendingRequestId: "2",
    }),
  );
  await vi.advanceTimersByTimeAsync(5_000);
  expect(state.toast).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ title: "Approval needed" }),
  );
  expect(state.sound).toHaveBeenCalledWith("input", expect.any(Function));
});

it.each(
  needs.flatMap((need) =>
    (["scrolled out of view", "covered", "not drawn"] as const).map((where) => ({
      ...need,
      where,
    })),
  ),
)("still shows the $title notice when its card is $where", async ({ where, ...need }) => {
  await using app = setup();
  using _placed = placeNotificationThread();
  using shown = showTile(where === "not drawn" ? "" : need.card, where === "covered" ? 0 : 600);
  const cover = document.createElement("div");
  cover.style.cssText = "position: fixed; inset: 0";
  using _cover = { [Symbol.dispose]: () => cover.remove() };
  if (where === "covered") document.body.append(cover);
  expect(shown.tile.isConnected).toBe(true);
  state.inApp = true;
  focused = true;
  app.openThread(tileHost.environmentId, tileHost.threadId);
  app.start();
  using _timers = fakeTimers();
  state.shells.set("one", shell(need.change));
  await vi.advanceTimersByTimeAsync(5_000);
  expect(state.toast).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ title: need.title }),
  );
});

it("sends the desktop notification at once when the window is not in front", async () => {
  await using app = setup();
  using _placed = placeNotificationThread();
  using _shown = showTile(needs[1]!.card);
  state.inApp = true;
  app.openThread(tileHost.environmentId, tileHost.threadId);
  app.start();
  state.shells.set("one", shell({ hasPendingApprovals: true }));
  expect(TestNotification.sent.map(({ title }) => title)).toEqual(["Approval needed"]);
  expect(state.toast).not.toHaveBeenCalled();
});

/** Notices are on, and the user looks at the window. */
function setupLooking() {
  const app = setup();
  state.inApp = true;
  focused = true;
  return app;
}

it("shows no late notice for a request that was replaced or answered meanwhile", async () => {
  await using app = setupLooking();
  using _placed = placeNotificationThread();
  using _shown = showTile("");
  app.openThread(tileHost.environmentId, tileHost.threadId);
  app.start();
  using _timers = fakeTimers();
  state.pendingRequests = ["request-1"];
  state.shells.set("one", shell({ hasPendingApprovals: true }));
  await vi.advanceTimersByTimeAsync(500);
  expect(state.toast).not.toHaveBeenCalled();
  state.pendingRequests = ["request-2"];
  state.shells.set("one", shell({ hasPendingApprovals: true, pendingRequestId: "request-2" }));
  await vi.advanceTimersByTimeAsync(5_000);
  expect(state.toast).toHaveBeenCalledOnce();
  state.shells.set("one", shell());
  state.pendingRequests = ["request-3"];
  state.shells.set("one", shell({ hasPendingApprovals: true, pendingRequestId: "request-3" }));
  await vi.advanceTimersByTimeAsync(500);
  state.shells.set("one", shell());
  await vi.advanceTimersByTimeAsync(5_000);
  expect(state.toast).toHaveBeenCalledOnce();
});

it("tells about two approvals although the second one is seen, each once", async () => {
  await using app = setupLooking();
  using _placed = placeNotificationThread();
  using shown = showTile("");
  app.openThread(tileHost.environmentId, tileHost.threadId);
  app.start();
  using _timers = fakeTimers();
  state.pendingRequests = ["request-1"];
  state.shells.set("one", shell({ hasPendingApprovals: true }));
  await vi.advanceTimersByTimeAsync(500);
  shown.tile.innerHTML = needs[1]!.card.replace("request-1", "request-2");
  state.pendingRequests = ["request-1", "request-2"];
  state.shells.set("one", shell({ hasPendingApprovals: true, pendingRequestId: "request-2" }));
  await vi.advanceTimersByTimeAsync(100);
  expect(state.toast).toHaveBeenCalledTimes(2);
  // The first one is on top again once the second is answered.
  state.pendingRequests = ["request-1"];
  state.shells.set("one", shell({ hasPendingApprovals: true }));
  await vi.advanceTimersByTimeAsync(5_000);
  expect(state.toast).toHaveBeenCalledTimes(2);
});

it.each([
  { chat: "knows of a second approval", pending: ["request-0", "request-1"] },
  { chat: "has not loaded", pending: undefined },
])("tells at once about an approval in view when the chat $chat", async ({ pending }) => {
  await using app = setupLooking();
  using _placed = placeNotificationThread();
  using _shown = showTile(needs[1]!.card);
  app.openThread(tileHost.environmentId, tileHost.threadId);
  app.start();
  state.pendingRequests = pending;
  state.shells.set("one", shell({ hasPendingApprovals: true }));
  expect(state.toast).toHaveBeenCalledOnce();
});

it("does not take the card of an older request for this one", async () => {
  await using app = setupLooking();
  using _placed = placeNotificationThread();
  using _shown = showTile(
    '<div data-attention-card="input:request-0" style="height: 40px">Older question</div>',
  );
  app.openThread(tileHost.environmentId, tileHost.threadId);
  app.start();
  using _timers = fakeTimers();
  state.shells.set("one", shell({ hasPendingUserInput: true }));
  await vi.advanceTimersByTimeAsync(5_000);
  expect(state.toast).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ title: "Input needed" }),
  );
});

const second = { ...askedQuestion.waiting[0]!, ref: "Q2", key: "Q2", title: "And the size?" };
const both = { ...askedQuestion, waiting: [askedQuestion.waiting[0]!, second] };
const questionCards =
  '<div data-attention-card="question:Q1" style="height: 80px">Question</div>' +
  '<div data-attention-card="question:Q2" style="height: 80px">Size</div>';

it("tells at once about a turn that asked two questions, even with both in view", async () => {
  await using app = setupLooking();
  using _placed = placeNotificationThread();
  using _shown = showTile(questionCards);
  app.openThread(tileHost.environmentId, tileHost.threadId);
  app.start();
  state.shells.set("one", shell(both));
  expect(state.toast).toHaveBeenCalledOnce();
});

it("announces one question once when another turn asks a second one meanwhile", async () => {
  await using app = setupLooking();
  using _placed = placeNotificationThread();
  using _shown = showTile("");
  app.openThread(tileHost.environmentId, tileHost.threadId);
  app.start();
  using _timers = fakeTimers();
  state.shells.set("one", shell(askedQuestion));
  await vi.advanceTimersByTimeAsync(500);
  expect(state.toast).not.toHaveBeenCalled();
  state.shells.set("one", shell(both));
  await vi.advanceTimersByTimeAsync(100);
  expect(state.toast).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ description: "Test thread: Which copy should I use?" }),
  );
  await vi.advanceTimersByTimeAsync(5_000);
  expect(state.toast).toHaveBeenCalledOnce();
});

it.each([
  { cut: "at the bottom", card: "margin-top: 124px; height: 80px" },
  { cut: "at the side", card: "width: 304px; height: 80px" },
])("does not count a card cut off $cut by a few pixels", async ({ card }) => {
  await using app = setupLooking();
  using _placed = placeNotificationThread();
  using shown = showTile(`<div data-attention-card="approval:request-1" style="${card}">A</div>`);
  shown.tile.style.scrollbarWidth = "none";
  app.openThread(tileHost.environmentId, tileHost.threadId);
  app.start();
  using _timers = fakeTimers();
  state.shells.set("one", shell({ hasPendingApprovals: true }));
  await vi.advanceTimersByTimeAsync(5_000);
  expect(state.toast).toHaveBeenCalledOnce();
});

it.each(["blur", "hide"] as const)(
  "sends the desktop notification at once when the user leaves meanwhile (%s)",
  async (leaves) => {
    await using app = setupLooking();
    using _placed = placeNotificationThread();
    using shown = showTile("");
    app.openThread(tileHost.environmentId, tileHost.threadId);
    app.start();
    state.shells.set("one", shell({ hasPendingApprovals: true }));
    expect(TestNotification.sent).toEqual([]);
    // The card is drawn only in a window nobody looks at any more.
    shown.tile.innerHTML = needs[1]!.card;
    focused = false;
    if (leaves === "hide") visibility = "hidden";
    if (leaves === "blur") window.dispatchEvent(new Event("blur"));
    else document.dispatchEvent(new Event("visibilitychange"));
    await Promise.resolve();
    expect(TestNotification.sent.map(({ title }) => title)).toEqual(["Approval needed"]);
    expect(state.toast).not.toHaveBeenCalled();
  },
);

it.each(["the service stops", "its environment is removed"] as const)(
  "drops a waiting card, its timer and its listeners when %s",
  async (how) => {
    await using app = setupLooking();
    using _placed = placeNotificationThread();
    using _shown = showTile("");
    app.openThread(tileHost.environmentId, tileHost.threadId);
    app.start();
    using _timers = fakeTimers();
    using onWindow = vi.spyOn(window, "removeEventListener");
    using onDocument = vi.spyOn(document, "removeEventListener");
    state.shells.set("one", shell({ hasPendingApprovals: true }));
    if (how === "the service stops") await app[Symbol.asyncDispose]();
    else app.setEnvironmentIds(["two"]);
    await vi.advanceTimersByTimeAsync(50);
    expect(onWindow).toHaveBeenCalledWith("blur", expect.any(Function));
    expect(onDocument).toHaveBeenCalledWith("visibilitychange", expect.any(Function));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(state.toast).not.toHaveBeenCalled();
    expect(TestNotification.sent).toEqual([]);
  },
);

it.each(needs)("keeps the main chat without a $title notice", async (need) => {
  await using app = setup();
  state.inApp = true;
  focused = true;
  app.openThread(tiledThread.environmentId, tiledThread.threadId);
  app.start();
  state.shells.set("one", shell(need.change));
  expect(state.toast).not.toHaveBeenCalled();
});

it("opening a thread or removing its environment closes only its in-app toasts, and disabling notifications closes the rest", async () => {
  await using app = setup();
  state.inApp = true;
  focused = true;
  state.toast
    .mockReturnValueOnce("one-completed")
    .mockReturnValueOnce("one-approval")
    .mockReturnValueOnce("one-other")
    .mockReturnValueOnce("two-completed");
  state.shells.set("one", shell({}, { id: "other" }));
  app.start();
  const completed = {
    latestTurn: { turnId: "turn", state: "completed", completedAt: "2026-09-13T07:01:00Z" },
  };
  state.shells.set("one", shell(completed, { id: "other" }));
  state.shells.set("one", shell({ ...completed, hasPendingApprovals: true }, { id: "other" }));
  state.shells.set(
    "one",
    shell({ ...completed, hasPendingApprovals: true }, { ...completed, id: "other" }),
  );
  state.shells.set("two", shell(completed));
  expect(state.toast).toHaveBeenCalledTimes(4);

  app.openThread("one", "thread");
  expect(state.closeToast.mock.calls).toEqual([["one-completed"], ["one-approval"]]);

  app.setEnvironmentIds(["one"]);
  expect(state.closeToast.mock.calls.slice(2)).toEqual([["two-completed"]]);

  state.mode = "off";
  state.inApp = false;
  app.changeSettings();
  expect(state.closeToast.mock.calls.slice(3)).toEqual([["one-other"]]);
});

it("keeps a thread's toast until its conversation is really shown", async () => {
  await using app = setup();
  using _handoff = {
    [Symbol.dispose]: () =>
      threadHandoffStore.setState({ presentedKey: undefined, opening: false }),
  };
  state.inApp = true;
  focused = true;
  state.toast.mockReturnValueOnce("one-completed");
  app.start();
  state.shells.set(
    "one",
    shell({
      latestTurn: { turnId: "turn", state: "completed", completedAt: "2026-09-13T07:01:00Z" },
    }),
  );

  threadHandoffStore.setState({ presentedKey: "one:previous", opening: true });
  app.openThread("one", "thread");
  app.openThread("one", "next");
  threadHandoffStore.setState({ presentedKey: "one:next", opening: false });
  expect(state.closeToast).not.toHaveBeenCalled();

  threadHandoffStore.setState({ opening: true });
  app.openThread("one", "thread");
  threadHandoffStore.setState({ presentedKey: "one:thread", opening: false });
  expect(state.closeToast.mock.calls).toEqual([["one-completed"]]);
});

const withBanner = (
  channel: Channel,
  incident: Partial<NonNullable<Channel["incidents"]>[number]>,
): Channel => ({
  ...channel,
  settings: { ...channel.settings, banner: { size: "large", color: "red", priority: "high" } },
  incidents: [
    {
      id: "incident",
      postId: 1,
      title: "Failed",
      summary: "",
      saidBy: { kind: "program", name: null },
      need: null,
      needBy: null,
      workerThreadId: null,
      openedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      loudAt: "2026-01-01T00:00:00.000Z",
      seenAt: null,
      endedAt: null,
      endedBy: null,
      ...incident,
    } as NonNullable<Channel["incidents"]>[number],
  ],
});

it("delivers eligible channel notifications and routes the click to the exact post", async () => {
  await using app = setup();
  channelNotifications.requested.mockClear();
  const environmentId = EnvironmentId.make("one");
  const channel: Channel = {
    id: "00000000-0000-4000-8000-000000000001" as Channel["id"],
    name: "Builds",
    slug: "builds",
    kind: "feed",
    settings: {
      unreadDot: "list-only",
      notify: "failures-and-warnings",
      historyDays: 90,
      raiseBell: false,
      mustAcknowledge: false,
    },
    unreadCount: 0,
    unacknowledgedCount: 0,
    unreadHasIssues: false,
    latestPostAt: null,
  };
  const key = `${environmentId}:${channel.id}`;
  const post: ChannelPost = {
    id: 1,
    channelId: channel.id,
    title: "Build report",
    body: "",
    author: { kind: "system", id: "builder" },
    createdAt: "2026-01-01T00:00:00.000Z",
    outcome: "fail",
    flagged: false,
    acknowledgedAt: null,
    acknowledgedBy: null,
  };
  const publish = (posts: ChannelPost[]) =>
    registry.set(channelNotifications.page, AsyncResult.success({ posts, nextCursor: null }));
  registry.set(channelNotifications.channels, [{ environmentId, key, channel }]);
  publish([post]);
  app.start();
  expect(channelNotifications.requested).toHaveBeenCalledWith({
    environmentId,
    input: { channelId: channel.id, limit: 10 },
  });
  expect(TestNotification.sent).toHaveLength(0);
  const failed = { ...post, id: 4, title: "Failed build" };
  publish([
    failed,
    { ...post, id: 3, notificationSuppressed: true },
    { ...post, id: 2, outcome: "ok" },
  ]);
  expect(TestNotification.sent).toHaveLength(1);
  expect(TestNotification.sent[0]?.title).toContain(failed.title);
  TestNotification.sent[0]?.dispatchEvent(new Event("click"));
  expect(useChannelSelection.getState()).toMatchObject({ key, postId: failed.id });
  publish([failed]);
  expect(TestNotification.sent).toHaveLength(1);

  // What came while the channel was muted is unread afterwards, but no news.
  const muted = { ...channel, settings: { ...channel.settings, unreadDot: "muted" as const } };
  registry.set(channelNotifications.channels, [{ environmentId, key, channel: muted }]);
  registry.set(
    channelNotifications.page,
    AsyncResult.waiting(AsyncResult.success({ posts: [failed], nextCursor: null })),
  );
  registry.set(channelNotifications.channels, [{ environmentId, key, channel }]);
  publish([{ ...failed, id: 5 }, failed]);
  expect(TestNotification.sent).toHaveLength(1);
  publish([{ ...failed, id: 6 }, { ...failed, id: 5 }, failed]);
  expect(TestNotification.sent).toHaveLength(2);

  // A failure whose banner shows in this window needs no toast beside it.
  focused = true;
  state.inApp = true;
  registry.set(channelNotifications.channels, [
    { environmentId, key, channel: withBanner(channel, { postId: 7 }) },
  ]);
  publish([{ ...failed, id: 7 }]);
  expect(state.toast).not.toHaveBeenCalled();
  expect(TestNotification.sent).toHaveLength(3);
  publish([{ ...failed, id: 8 }]);
  expect(state.toast).toHaveBeenCalledTimes(1);
});

it("presents one toast and one desktop notification for an outside alert", async () => {
  await using app = setup();
  focused = true;
  state.inApp = true;
  const environmentId = EnvironmentId.make("one");
  const channel: Channel = {
    id: "00000000-0000-4000-8000-000000000001" as Channel["id"],
    kind: "alerts",
    slug: "alerts",
    name: "Alerts",
    latestPostAt: null,
    unreadCount: 0,
    unreadHasIssues: false,
    unacknowledgedCount: 0,
    settings: {
      unreadDot: "bell-and-list",
      notify: "every-post",
      historyDays: 90,
      raiseBell: true,
      mustAcknowledge: true,
    },
  };
  const notification: InboxNotification = {
    id: NotificationId.make("notification:original-id"),
    title: "Urgent outside alert",
    severity: "critical",
    body: "Backup failed",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    source: {
      kind: "automation",
      scheduledTaskId: ScheduledTaskId.make("channel:alerts"),
      runId: "notification:original-id",
    },
    readAt: null,
    snoozedUntil: null,
    dismissedAt: null,
    repeatCount: 0,
    threadId: null,
    projectId: null,
  };
  registry.set(channelNotifications.legacyConfig, {
    environment: { capabilities: { notifications: true } },
  });
  registry.set(channelNotifications.channels, [
    { environmentId, key: `${environmentId}:${channel.id}`, channel },
  ]);
  registry.set(channelNotifications.page, AsyncResult.success({ posts: [], nextCursor: null }));
  registry.set(
    channelNotifications.legacyInbox,
    AsyncResult.success({ unreadCount: 0, maxUnreadSeverity: null, items: [], receivedAt: 0 }),
  );
  app.start();
  registry.set(
    channelNotifications.page,
    AsyncResult.success({
      posts: [
        {
          id: 1,
          channelId: channel.id,
          title: notification.title,
          body: "Backup failed",
          author: { kind: "system", id: "outside-client" },
          outcome: "none",
          flagged: false,
          createdAt: notification.createdAt,
          acknowledgedAt: null,
          acknowledgedBy: null,
          alert: {
            importance: "urgent",
            threadId: null,
            dismissedAt: null,
            snoozedUntil: null,
            repeatCount: 0,
          },
        },
      ],
      nextCursor: null,
    }),
  );
  registry.set(
    channelNotifications.legacyInbox,
    AsyncResult.success({
      unreadCount: 1,
      maxUnreadSeverity: "critical",
      items: [notification],
      receivedAt: 1,
    }),
  );
  expect(state.toast).toHaveBeenCalledTimes(1);
  expect(TestNotification.sent).toHaveLength(1);
  TestNotification.sent[0]?.dispatchEvent(new Event("click"));
  expect(useChannelSelection.getState()).toMatchObject({
    alertEnvironment: environmentId,
    notificationId: notification.id,
    postId: null,
  });

  // As the server sends the same alert on: only a new need moves its time.
  const send = (more: Partial<InboxNotification>, popUps: number, quietThrough = "") => {
    registry.set(
      channelNotifications.legacyInbox,
      AsyncResult.success({
        unreadCount: 1,
        maxUnreadSeverity: "critical",
        items: [{ ...notification, ...more }],
        receivedAt: 2,
        quietThrough,
      }),
    );
    expect(state.toast).toHaveBeenCalledTimes(popUps);
    expect(TestNotification.sent).toHaveLength(popUps);
  };
  send({ repeatCount: 1, body: "Backup failed again" }, 1);
  const updatedAt = "2026-01-01T00:05:00.000Z";
  send({ updatedAt, need: "Store the new password" }, 2);
  expect(TestNotification.sent[1]?.options.body).toBe("Your turn: Store the new password");
  send({ updatedAt }, 2);
  send({ updatedAt, readAt: "2026-01-01T00:06:00.000Z" }, 2);
  // Raised again while Alerts was muted.
  send({ updatedAt: "2026-01-01T00:07:00.000Z" }, 2, "2026-01-01T00:08:00.000Z");

  // Its banner shows in this window, so only the desktop hears of it.
  const loudAt = "2026-01-01T00:09:00.000Z";
  registry.set(channelNotifications.channels, [
    {
      environmentId,
      key: `${environmentId}:${channel.id}`,
      channel: withBanner(channel, { loudAt }),
    },
  ]);
  registry.set(
    channelNotifications.legacyInbox,
    AsyncResult.success({
      unreadCount: 1,
      maxUnreadSeverity: "critical",
      items: [{ ...notification, updatedAt: loudAt }],
      receivedAt: 3,
    }),
  );
  expect(TestNotification.sent).toHaveLength(3);
  expect(state.toast).toHaveBeenCalledTimes(2);
});

it("shows one fight for live cache usage and stays quiet across load and reconnect", async () => {
  await using app = setup();
  state.mode = "off";
  state.cacheFightEnabled = true;
  const outcome = (id: string, cachedShare = 0.1): OrchestrationV2CacheOutcome => ({
    runId: RunId.make(id),
    provider: "claudeAgent",
    firstTurn: false,
    cachedShare,
    idleMs: null,
  });
  state.shells.set("one", { ...shell({ cacheOutcome: outcome("old") }), generation: 1 });
  app.start();
  expect(state.fight).not.toHaveBeenCalled();

  app.openThread("two", "different-thread");
  state.shells.set("one", { ...shell({ cacheOutcome: outcome("live") }), generation: 1 });
  expect(state.fight).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ userWon: false }));
  state.shells.set("one", { ...shell({ cacheOutcome: outcome("live") }), generation: 1 });
  expect(state.fight).toHaveBeenCalledTimes(1);

  const reconnected = { ...shell({ cacheOutcome: outcome("while-away") }), generation: 2 };
  state.shells.set("one", { ...reconnected, status: "synchronizing" });
  state.shells.set("one", reconnected);
  expect(state.fight).toHaveBeenCalledTimes(1);
  state.shells.set("one", { ...shell({ cacheOutcome: outcome("new-snapshot") }), generation: 3 });
  expect(state.fight).toHaveBeenCalledTimes(1);
  state.shells.set("one", {
    ...shell({ cacheOutcome: outcome("after-reconnect") }),
    generation: 3,
  });
  expect(state.fight).toHaveBeenCalledTimes(2);
});
