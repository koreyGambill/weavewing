// An in-process environment for app render scenarios: a fetch stub for its HTTP API and a
// session that answers the shell, thread and config subscriptions from fixtures. Other RPCs
// stay pending so nothing retries on timers. Everything above the wire is the app's own.
import {
  DEFAULT_SERVER_SETTINGS,
  type AssetCreateUrlResult,
  type GroupImportInput,
  type GroupDispatchInput,
  type GroupProjection,
  AuthStandardClientScopes,
  type AuthEnvironmentScope,
  EnvironmentId,
  EventId,
  ExecutionEnvironmentDescriptor,
  isOlderSettledThreadShell,
  MessageId,
  NodeId,
  OrchestrationV2DispatchCommandError,
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_V2_WS_METHODS,
  type ProfileList,
  ProjectId,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ServerConfig,
  ThreadId,
  TurnItemId,
  WS_METHODS,
  WsRpcGroup,
  type VcsStatusStreamEvent,
  type ModelSelection,
  type OrchestrationProjectShell,
  type OrchestrationV2Command,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  OrchestrationV2ShellHttpSnapshot,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ShellStreamItem,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ThreadStreamItem,
  type OrchestrationV2TurnItem,
  type TerminalMetadataStreamEvent,
  type ResolvedKeybindingsConfig,
} from "@weave/contracts";
import type {
  ConnectionAttemptError,
  ConnectionCatalogEntry,
  EnvironmentConnectionLease,
  RouteCheck,
} from "@weave/client-runtime/connection";
import type { WsRpcProtocolClient } from "@weave/client-runtime/rpc";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@weave/shared/keybindings";
import { APP_VERSION } from "~/branding";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { RpcSchema } from "effect/rpc";

export const ENVIRONMENT_ID = EnvironmentId.make("environment-render");
export const PROJECT_ID = ProjectId.make("project-render");
const CODEX = ProviderInstanceId.make("codex");
const MODEL = { instanceId: CODEX, model: "gpt-5.4" };
const AT = DateTime.makeUnsafe("2026-03-17T19:12:28.000Z");

const descriptor = {
  environmentId: ENVIRONMENT_ID,
  label: "Render scenarios",
  platform: { os: "linux", arch: "x64" },
  // A matching version, since a mismatch adds an update banner a typical user never sees.
  serverVersion: APP_VERSION,
  orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
  capabilities: { repositoryIdentity: true, sidebarGroups: true, scripts: true },
};
const auth = {
  policy: "loopback-browser",
  bootstrapMethods: ["one-time-token"],
  sessionMethods: ["browser-session-cookie"],
  sessionCookieName: "weave_session",
};

const readyProvider = (
  instanceId: string,
  driver: string,
  models: ReadonlyArray<{ readonly slug: string; readonly name: string }>,
) => ({
  instanceId,
  driver,
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-03-17T19:12:28.000Z",
  models: models.map((model) => ({ ...model, isCustom: false, capabilities: null })),
});
export const CODEX_PROVIDER = readyProvider(CODEX, "codex", [
  { slug: "gpt-5.4", name: "GPT-5.4" },
  { slug: "gpt-5.5", name: "GPT-5.5" },
]);
export const CLAUDE_PROVIDER = {
  ...readyProvider("claudeAgent", "claudeAgent", [
    { slug: "claude-opus-4-6", name: "Claude Opus 4.6" },
  ]),
  slashCommands: [{ name: "compact" }],
};

const decodeServerConfig = Schema.decodeUnknownSync(ServerConfig);
const makeServerConfig = (providers: ReadonlyArray<unknown>): ServerConfig => ({
  ...decodeServerConfig({
    environment: descriptor,
    auth,
    cwd: "/workspace/render",
    keybindingsConfigPath: "/workspace/.weave/keybindings.json",
    keybindings: [],
    issues: [],
    providers,
    availableEditors: [],
    observability: {
      logsDirectoryPath: "/workspace/.weave/logs",
      localTracingEnabled: false,
      otlpTracesEnabled: false,
      otlpMetricsEnabled: false,
    },
    settings: {},
    threadSnapshotPagination: true,
    threadResumeCompletionMarker: true,
    shellResumeCompletionMarker: true,
  }),
  keybindings: DEFAULT_RESOLVED_KEYBINDINGS,
});
let baseServerConfig = makeServerConfig([CODEX_PROVIDER]);
// A server only leaves threads out of the shell when it serves their families.
export const serverConfig = (): ServerConfig =>
  threads.some((thread) => thread.olderSettled || thread.idleHelper)
    ? { ...baseServerConfig, shellThreadFamilies: true }
    : baseServerConfig;

const project: OrchestrationProjectShell = {
  id: PROJECT_ID,
  title: "render",
  workspaceRoot: "/workspace/render",
  repositoryIdentity: null,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-03-17T19:12:28.000Z",
  updatedAt: "2026-03-17T19:12:28.000Z",
};

const base = (threadId: ThreadId, runId: RunId, id: string, ordinal: number) => ({
  id: TurnItemId.make(id),
  threadId,
  runId,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal,
  status: "completed" as const,
  title: null,
  startedAt: AT,
  completedAt: AT,
  updatedAt: AT,
});

function userItem(threadId: ThreadId, runId: RunId, id: string, ordinal: number, text: string) {
  return {
    ...base(threadId, runId, id, ordinal),
    type: "user_message",
    messageId: MessageId.make(id),
    text,
    attachments: [],
    inputIntent: "turn_start",
    createdBy: "user",
    creationSource: "web",
  } satisfies OrchestrationV2TurnItem;
}

export function assistantItem(
  threadId: ThreadId,
  runId: RunId,
  id: string,
  ordinal: number,
  text: string,
  streaming = false,
) {
  return {
    ...base(threadId, runId, id, ordinal),
    type: "assistant_message",
    messageId: MessageId.make(id),
    text,
    streaming,
    ...(streaming ? { status: "running" as const, completedAt: null } : {}),
  } satisfies OrchestrationV2TurnItem;
}

function run(
  threadId: ThreadId,
  id: RunId,
  ordinal: number,
  userMessageId: string,
  modelSelection: ModelSelection = MODEL,
) {
  return {
    id,
    threadId,
    ordinal,
    providerInstanceId: modelSelection.instanceId,
    modelSelection,
    providerThreadId: null,
    userMessageId: MessageId.make(userMessageId),
    rootNodeId: null,
    activeAttemptId: null,
    status: "completed",
    requestedAt: AT,
    startedAt: AT,
    completedAt: AT,
    checkpointId: null,
    contextHandoffId: null,
  } satisfies OrchestrationV2Run;
}

export interface FakeThread {
  readonly attempts?: OrchestrationV2ThreadProjection["attempts"];
  readonly worktreePath?: string;
  readonly looksOnly?: OrchestrationV2ThreadProjection["thread"]["looksOnly"];
  /** Shell fields the scenario sets, such as pull request links or the starting automation. */
  readonly shell?: Partial<
    Pick<
      OrchestrationV2ThreadShell,
      | "interactionMode"
      | "lastVisitedAt"
      | "settledAt"
      | "unreadReplyLine"
      | "pullRequests"
      | "automationTaskId"
      | "homeProfileId"
      | "shownInProfileIds"
      | "branch"
      | "recordDraftCount"
      | "pendingDecisionCount"
      | "waiting"
      | "latestUserAuthoredMessageAt"
      | "status"
      | "latestRunStoppedByUserAt"
      | "activeRunId"
      | "hasQueuedRun"
      | "heldByRestart"
      | "visibleItemCount"
      | "waitingCounts"
      | "waitingAnswers"
      | "waitingFlags"
      | "createdBy"
      | "creationSource"
      | "modelSelection"
      | "agentTags"
      | "pinnedAt"
      | "pendingRuntimeRequest"
      | "tags"
      | "settledOverride"
      | "latestRunCompletedAt"
      | "lastError"
      | "lastErrorClass"
      | "lastErrorCode"
    >
  >;
  /** Set on a thread deleted earlier, which the server still serves. */
  readonly deletedAt?: OrchestrationV2ThreadProjection["thread"]["deletedAt"];
  /** Leaves it out of the shell and of its family, as the server does, but keeps its title. */
  readonly archived?: true;
  /** Leaves it out of the shell only, as the server does with a finished helper. */
  readonly idleHelper?: true;
  /** Makes this a side chat of that thread. */
  readonly sideChatOf?: ThreadId;
  /** Makes this a delegated subagent child of that thread. */
  readonly subagentOf?: ThreadId;
  readonly contextArchive?: OrchestrationV2ThreadShell["lineage"]["contextArchive"];
  readonly inheritedItems?: ReadonlyArray<OrchestrationV2TurnItem>;
  /** Marks the thread settled before the fixture shell’s cutoff. */
  readonly olderSettled?: true;
  readonly id: ThreadId;
  readonly title: string;
  readonly projectId?: ProjectId;
  /** Defaults to GPT-5.4 on Codex. */
  readonly modelSelection?: ModelSelection;
  readonly interactionMode?: OrchestrationV2ThreadShell["interactionMode"];
  /** The first is the thread's active provider thread. */
  readonly providerThreads?: ReadonlyArray<OrchestrationV2ProviderThread>;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly items: ReadonlyArray<OrchestrationV2TurnItem>;
  /** The messages runs name, which a queued run needs to show its text. */
  readonly messages?: OrchestrationV2ThreadProjection["messages"];
  readonly runtimeRequests?: OrchestrationV2ThreadProjection["runtimeRequests"];
  /** Agents the thread delegated. */
  readonly subagents?: OrchestrationV2ThreadProjection["subagents"];
}

/** A thread of `turns` user prompts, each answered in markdown with a list and inline code. */
export function threadWithHistory(
  name: string,
  turns: number,
  modelSelection: ModelSelection = MODEL,
): FakeThread {
  const id = ThreadId.make(name);
  const runs: OrchestrationV2Run[] = [];
  const items: OrchestrationV2TurnItem[] = [];
  for (let turn = 0; turn < turns; turn++) {
    const runId = RunId.make(`${name}-run-${turn}`);
    runs.push(run(id, runId, turn + 1, `${name}-user-${turn}`, modelSelection));
    items.push(
      userItem(id, runId, `${name}-user-${turn}`, turn * 2, `${name}: question ${turn}`),
      assistantItem(
        id,
        runId,
        `${name}-assistant-${turn}`,
        turn * 2 + 1,
        `Answer ${turn} for ${name}.\n\n- checked \`Sidebar.tsx\`\n- ran the tests\n\n` +
          "The width is now `clamp(next, MIN_WIDTH, MAX_WIDTH)`, so the layout no longer jumps.",
      ),
    );
  }
  return { id, title: `Thread ${name}`, modelSelection, runs, items };
}

/** A one-turn thread whose agent waits on an answer to one question. */
export function threadWithQuestion(name: string, question: string): FakeThread {
  const thread = threadWithHistory(name, 1);
  const requestId = RuntimeRequestId.make(`${name}-request`);
  return {
    ...thread,
    items: [
      ...thread.items,
      {
        ...base(thread.id, RunId.make(`${name}-run-0`), `${name}-question`, 2),
        type: "user_input_request",
        requestId,
        responseMode: "message",
        questions: [
          {
            id: "choice",
            header: "Choice",
            question,
            required: true,
            allowCustomAnswer: false,
            options: [{ label: "Continue", value: "continue", description: "Resume work" }],
          },
        ],
      },
    ],
    runtimeRequests: [
      {
        id: requestId,
        nodeId: NodeId.make(`${name}-node`),
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "user_input",
        status: "pending",
        responseCapability: { type: "message" },
        createdAt: AT,
        resolvedAt: null,
      },
    ],
  };
}

export function shellOf(thread: FakeThread): OrchestrationV2ThreadShell {
  const latest = thread.runs.at(-1);
  const modelSelection = thread.modelSelection ?? MODEL;
  return {
    id: thread.id,
    projectId: thread.projectId ?? PROJECT_ID,
    title: thread.title,
    providerInstanceId: modelSelection.instanceId,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: thread.interactionMode ?? "default",
    branch: "main",
    worktreePath: thread.worktreePath ?? null,
    activeProviderThreadId: thread.providerThreads?.[0]?.id ?? null,
    lineage: {
      rootThreadId: thread.sideChatOf ?? thread.subagentOf ?? thread.id,
      parentThreadId: thread.sideChatOf ?? thread.subagentOf ?? null,
      relationshipToParent: thread.subagentOf ? "subagent" : null,
      ...(thread.sideChatOf ? { sideChat: true } : {}),
      ...(thread.contextArchive ? { contextArchive: thread.contextArchive } : {}),
    },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    latestRunId: latest?.id ?? null,
    activeRunId: null,
    // Idle reads as waiting on the user, which shows a per-second duration in the sidebar.
    status: latest ? "completed" : "idle",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: AT,
    hasActionableProposedPlan: false,
    itemCount: thread.items.length,
    visibleItemCount: thread.items.length,
    createdAt: AT,
    updatedAt: AT,
    archivedAt: thread.archived ? AT : null,
    settledOverride: thread.olderSettled ? "settled" : null,
    settledAt: thread.olderSettled ? AT : null,
    lastVisitedAt: AT,
    deletedAt: null,
    ...thread.shell,
  };
}

export function projectionOf(thread: FakeThread): OrchestrationV2ThreadProjection {
  const shell = shellOf(thread);
  const visibleTurnItems: OrchestrationV2ProjectedTurnItem[] = [
    ...(thread.inheritedItems ?? []),
    ...thread.items,
  ].map((item, position) => ({
    position,
    visibility: item.threadId === thread.id ? "local" : "inherited",
    sourceThreadId: item.threadId,
    sourceItemId: item.id,
    item,
  }));
  return {
    thread: {
      id: shell.id,
      projectId: shell.projectId,
      title: shell.title,
      providerInstanceId: shell.providerInstanceId,
      modelSelection: shell.modelSelection,
      runtimeMode: shell.runtimeMode,
      interactionMode: shell.interactionMode,
      branch: shell.branch,
      worktreePath: shell.worktreePath,
      ...(thread.looksOnly === undefined ? {} : { looksOnly: thread.looksOnly }),
      activeProviderThreadId: shell.activeProviderThreadId,
      lineage: shell.lineage,
      forkedFrom: null,
      createdBy: shell.createdBy,
      creationSource: shell.creationSource,
      createdAt: AT,
      updatedAt: AT,
      archivedAt: thread.archived ? AT : null,
      settledOverride: shell.settledOverride,
      settledAt: shell.settledAt,
      lastVisitedAt: AT,
      deletedAt: thread.deletedAt ?? null,
    },
    runs: [...thread.runs],
    attempts: [...(thread.attempts ?? [])],
    nodes: [],
    subagents: [...(thread.subagents ?? [])],
    providerSessions: [],
    providerThreads: [...(thread.providerThreads ?? [])],
    providerTurns: [],
    runtimeRequests: [...(thread.runtimeRequests ?? [])],
    messages: [...(thread.messages ?? [])],
    plans: [],
    turnItems: [...thread.items],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems,
    updatedAt: AT,
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// Keyed by thread id: a live thread subscription's queue, for pushing events to it.
const threadSubscribers = new Map<string, Queue.Queue<OrchestrationV2ThreadStreamItem>>();
let shellSubscriber: Queue.Queue<OrchestrationV2ShellStreamItem> | null = null;
const serverConfigSubscribers = new Set<Queue.Queue<ReturnType<typeof serverConfigSnapshot>>>();
const serverConfigSnapshot = () => ({
  version: 1 as const,
  type: "snapshot" as const,
  config: serverConfig(),
});
const subscribeServerConfig = () =>
  subscribe([serverConfigSnapshot()], (queue) => {
    serverConfigSubscribers.add(queue);
    return () => serverConfigSubscribers.delete(queue);
  });

/** The thread list as the server sends it, also for a test that starts with a saved one. */
export function shellSnapshot(): Extract<OrchestrationV2ShellStreamItem, { kind: "snapshot" }> {
  return {
    kind: "snapshot",
    snapshot: {
      schemaVersion: 1,
      snapshotSequence: sequence,
      projects,
      threads: threads
        .filter((thread) => !thread.idleHelper)
        .map(shellOf)
        .filter(
          (row) =>
            row.archivedAt === null && !isOlderSettledThreadShell(row, Number.POSITIVE_INFINITY),
        ),
      archivedThreads: [],
      ...(olderSettled === undefined ? {} : { olderSettled }),
    },
  };
}
let olderSettled: OrchestrationV2ShellSnapshot["olderSettled"];
let terminalMetadataSubscriber: Queue.Queue<TerminalMetadataStreamEvent> | null = null;
let threads: ReadonlyArray<FakeThread> = [];
let dispatched: OrchestrationV2Command[] = [];
let acceptCommands = false;
let projects: ReadonlyArray<OrchestrationProjectShell> = [project];
let holdCommand: (command: OrchestrationV2Command) => boolean = () => false;
let pendingDispatches: Array<{
  readonly command: OrchestrationV2Command;
  readonly reply: Deferred.Deferred<{ sequence: number }, OrchestrationV2DispatchCommandError>;
}> = [];
let pendingAssetUrls: Array<Deferred.Deferred<AssetCreateUrlResult>> = [];
let sequence = 1;
let vcsStatusSnapshot: Extract<VcsStatusStreamEvent, { _tag: "snapshot" }> | undefined;
let vcsStatusSubscriber: Queue.Queue<VcsStatusStreamEvent> | null = null;

const subscribe = <A>(first: ReadonlyArray<A>, register?: (queue: Queue.Queue<A>) => () => void) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const queue = yield* Queue.unbounded<A>();
      yield* Queue.offerAll(queue, first);
      if (register) {
        const unregister = register(queue);
        yield* Effect.addFinalizer(() => Effect.sync(unregister));
      }
      return Stream.fromQueue(queue);
    }),
  );

interface FakeGroups {
  snapshot: GroupProjection;
  importGroups: (input: GroupImportInput) => GroupProjection;
  dispatch: (input: GroupDispatchInput) => GroupProjection;
  /** Leaves the request for the groups unanswered until `publishGroups`. */
  held?: boolean;
}

let fakeGroups: FakeGroups | undefined;
const groupSubscribers = new Set<Queue.Queue<GroupProjection>>();

/** Sends every open client these groups, as after another client changed them. */
export function publishGroups(snapshot: GroupProjection) {
  if (fakeGroups) fakeGroups.snapshot = snapshot;
  for (const queue of groupSubscribers) Effect.runSync(Queue.offer(queue, snapshot));
  return { sequence: snapshot.sequence };
}

let fakeProfiles: ProfileList = [];
const profileSubscribers = new Set<Queue.Queue<ProfileList>>();
/** The server's list after a change, told to the app as the real one does. */
export function setFakeProfiles(profiles: ProfileList) {
  fakeProfiles = profiles;
  for (const queue of profileSubscribers) Effect.runSync(Queue.offer(queue, profiles));
}

const handlers: Record<string, (input: never) => unknown> = {
  [WS_METHODS.channelsSubscribe]: () => subscribe([[]]),
  [WS_METHODS.profilesSubscribe]: () =>
    subscribe<ProfileList>([fakeProfiles], (queue) => {
      profileSubscribers.add(queue);
      return () => profileSubscribers.delete(queue);
    }),
  [WS_METHODS.groupsSubscribe]: () =>
    subscribe<GroupProjection>(
      fakeGroups?.held
        ? []
        : [fakeGroups?.snapshot ?? { sequence: 0, groups: [], memberships: [] }],
      (queue) => {
        groupSubscribers.add(queue);
        return () => {
          groupSubscribers.delete(queue);
        };
      },
    ),
  [WS_METHODS.groupsImport]: (input: GroupImportInput) =>
    Effect.sync(() =>
      fakeGroups ? publishGroups(fakeGroups.importGroups(input)) : { sequence: 0 },
    ),
  [WS_METHODS.groupsDispatch]: (input: GroupDispatchInput) =>
    Effect.sync(() => (fakeGroups ? publishGroups(fakeGroups.dispatch(input)) : { sequence: 0 })),
  // Recorded, and accepted only when the scenario asks, since a pending command holds every
  // later command on its thread. Accepted commands' events never arrive.
  [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (command: OrchestrationV2Command) =>
    Effect.suspend(() => {
      dispatched.push(command);
      if (acceptCommands && !holdCommand(command))
        return Effect.succeed({ sequence: sequence + 1 });
      const reply = Deferred.makeUnsafe<
        { sequence: number },
        OrchestrationV2DispatchCommandError
      >();
      pendingDispatches.push({ command, reply });
      return Deferred.await(reply);
    }),
  // Held like any other unanswered call, until `answerAssetUrls`.
  [WS_METHODS.assetsCreateUrl]: () =>
    Effect.suspend(() => {
      const reply = Deferred.makeUnsafe<AssetCreateUrlResult>();
      pendingAssetUrls.push(reply);
      return Deferred.await(reply);
    }),
  [WS_METHODS.subscribeTerminalMetadata]: () =>
    subscribe<TerminalMetadataStreamEvent>([{ type: "snapshot", terminals: [] }], (queue) => {
      terminalMetadataSubscriber = queue;
      return () => {
        if (terminalMetadataSubscriber === queue) terminalMetadataSubscriber = null;
      };
    }),
  [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: () =>
    subscribe<OrchestrationV2ShellStreamItem>(
      [shellSnapshot(), { kind: "synchronized" }],
      (queue) => {
        shellSubscriber = queue;
        return () => {
          if (shellSubscriber === queue) shellSubscriber = null;
        };
      },
    ),
  [ORCHESTRATION_V2_WS_METHODS.subscribeThread]: (input: { readonly threadId: ThreadId }) => {
    const thread = threads.find((candidate) => candidate.id === input.threadId);
    if (!thread) {
      unknownThreadReads.add(input.threadId);
      return Stream.never;
    }
    return subscribe<OrchestrationV2ThreadStreamItem>(
      [
        { kind: "snapshot", snapshotSequence: sequence, projection: projectionOf(thread) },
        { kind: "synchronized" },
      ],
      (queue) => {
        threadSubscribers.set(thread.id, queue);

        // A replaced subscription closes after its successor registers.
        return () => {
          if (threadSubscribers.get(thread.id) === queue) threadSubscribers.delete(thread.id);
        };
      },
    );
  },
  [ORCHESTRATION_V2_WS_METHODS.getThreadTitles]: (input: {
    readonly threadIds: ReadonlyArray<ThreadId>;
  }) =>
    Effect.sync(() =>
      Object.fromEntries(
        threads
          .filter(({ id }) => input.threadIds.includes(id))
          .map(({ id }) => [id, `Thread ${id}`]),
      ),
    ),
  [ORCHESTRATION_V2_WS_METHODS.getThreadFamily]: (input: { readonly threadId: ThreadId }) => {
    const rootOf = (thread: FakeThread): ThreadId => {
      const parent = thread.sideChatOf ?? thread.subagentOf;
      const found = threads.find(({ id }) => id === parent);
      return found ? rootOf(found) : (parent ?? thread.id);
    };
    const requested = threads.find((candidate) => candidate.id === input.threadId);
    return Effect.succeed({
      snapshotSequence: sequence,
      threads: requested
        ? threads
            .filter((thread) => !thread.archived && rootOf(thread) === rootOf(requested))
            .map(shellOf)
        : [],
    });
  },
  [WS_METHODS.subscribeVcsStatus]: () =>
    subscribe<VcsStatusStreamEvent>(vcsStatusSnapshot ? [vcsStatusSnapshot] : [], (queue) => {
      vcsStatusSubscriber = queue;
      return () => {
        if (vcsStatusSubscriber === queue) vcsStatusSubscriber = null;
      };
    }),
  [WS_METHODS.subscribeServerConfig]: subscribeServerConfig,
};

// Unanswered calls stay pending, like a server that has not replied yet.
const client = new Proxy(handlers, {
  get: (target, method: string) =>
    target[method] ??
    (() => {
      const rpc = WsRpcGroup.requests.get(method);
      return rpc && RpcSchema.isStreamSchema(rpc.successSchema) ? Stream.never : Effect.never;
    }),
});

let dropped = Deferred.makeUnsafe<never, ConnectionAttemptError>();
let unreachable: ConnectionAttemptError | null = null;
let heldSession: { readonly answer: Promise<"later" | "failed">; isAsked: boolean } | null = null;

/**
 * Keeps back what this client may do, as right after the page loads. The page's own question, which
 * comes first and without which it shows nothing, is answered. `fail` breaks the answer off, as a
 * connection that is still coming back does; the next question is answered.
 */
export function holdSession(): Disposable & { readonly fail: () => void } {
  let settle = (_: "later" | "failed") => {};
  const answer = new Promise<"later" | "failed">((resolve) => {
    settle = resolve;
  });
  heldSession = { answer, isAsked: false };
  const end = (how: "later" | "failed") => {
    settle(how);
    heldSession = null;
  };
  return { fail: () => end("failed"), [Symbol.dispose]: () => end("later") };
}

/** Ends the connection and refuses new ones, as a computer that goes offline, until disposed. */
export async function goOffline(): Promise<Disposable> {
  // Loaded here, as it brings the driver that tests replace with the one in this file.
  const { ConnectionTransientError } = await import("@weave/client-runtime/connection");
  unreachable = new ConnectionTransientError({
    reason: "network",
    detail: "The computer is offline.",
  });
  const ended = dropped;
  dropped = Deferred.makeUnsafe<never, ConnectionAttemptError>();
  await Effect.runPromise(Deferred.fail(ended, unreachable));
  return { [Symbol.dispose]: () => void (unreachable = null) };
}

const session: EnvironmentConnectionLease["session"] = {
  client: client as unknown as WsRpcProtocolClient,
  initialConfig: Effect.sync(serverConfig),
  subscribeServerConfig,
  ready: Effect.void,
  probe: Effect.void,
  inboundFrames: Effect.succeed(0),
  awaitPendingRequest: Effect.never,
  closed: Effect.suspend(() => Deferred.await(dropped)),
};

/** Stands in for client-runtime's ConnectionDriver: every connection opens the session above. */
export const fakeDriver = {
  connect: (
    entry: ConnectionCatalogEntry,
  ): Effect.Effect<EnvironmentConnectionLease, ConnectionAttemptError, Scope.Scope> =>
    Effect.suspend(() => {
      if (unreachable !== null) return Effect.fail(unreachable);
      return Effect.succeed({
        prepared: {
          environmentId: ENVIRONMENT_ID,
          label: descriptor.label,
          httpBaseUrl: window.location.origin,
          socketUrl: window.location.origin.replace(/^http/, "ws"),
          httpAuthorization: null,
          target: entry.target,
        },
        session,
      });
    }),
  preflight: () => Effect.succeed(true),
  checkHost: () => Effect.succeed<RouteCheck>("unchecked"),
};
export type FakeDriver = typeof fakeDriver;

const realFetch = globalThis.fetch;
const unknownThreadReads = new Set<ThreadId>();
const encodedDescriptor = Schema.encodeSync(ExecutionEnvironmentDescriptor)(
  Schema.decodeUnknownSync(ExecutionEnvironmentDescriptor)(descriptor),
);
const encodeHttpShell = Schema.encodeSync(OrchestrationV2ShellHttpSnapshot);

/** Serves the environment's HTTP API and these threads until disposed. */
export function installFakeEnvironment(
  fixtures: ReadonlyArray<FakeThread>,
  options?: {
    readonly acceptCommands?: boolean;
    readonly httpShell?: boolean;
    readonly groups?: FakeGroups;
    /** The user's profiles. Without them the server is one from before profiles. */
    readonly profiles?: ProfileList;
    /** What the thread list's snapshot says of the settled threads it leaves out. */
    readonly olderSettled?: OrchestrationV2ShellSnapshot["olderSettled"];
    readonly threadStop?: boolean;
    readonly messageBookmarks?: boolean;
    readonly notifications?: boolean;
    /** Advertise bookmark reminders, which snooze a Mark until it is due. */
    readonly messageBookmarkReminders?: boolean;
    readonly sideChats?: boolean;
    readonly summaryHandoff?: boolean;
    /** Advertise summary model choice and handoffs through a chosen reply. */
    readonly summaryHandoffOptions?: boolean;
    /** Advertise handoffs built from saved records without a model. */
    readonly summaryHandoffSavedContext?: boolean;
    readonly fileAttachmentMaxBytes?: number;
    readonly rewindToReply?: boolean;
    /** Advertise listening threads for feeds. */
    readonly feedListeners?: boolean;
    readonly contextCarry?: boolean;
    readonly providerSwitchConsent?: boolean;
    readonly contextCarrySummary?: boolean;
    readonly comments?: boolean;
    /** Advertise the links index, so Links reads `links.search`. */
    readonly linksIndex?: boolean;
    /** Advertise `library.search`, or only what a server from before its filters knows. */
    readonly librarySearch?: boolean | "older";
    /** Advertise the list of answered approvals. */
    readonly approvalHistory?: boolean;
    readonly goalKeepChecking?: boolean;
    channelMute?: boolean;
    /** Advertise messages that the server sends later. */
    readonly scheduledMessages?: boolean;
    readonly xwingEnvironments?: boolean;
    /** Advertise linked machines and thread handoff, so Continue on another machine is offered. */
    readonly threadHandoff?: boolean;
    readonly vcsStatus?: typeof vcsStatusSnapshot;
    readonly keybindings?: ResolvedKeybindingsConfig;
    readonly extraProjects?: ReadonlyArray<Pick<OrchestrationProjectShell, "id" | "title">>;
    /** Commands left unanswered even when accepting, until `rejectPendingCommand`. */
    readonly holdCommand?: (command: OrchestrationV2Command) => boolean;
    readonly providers?: ReadonlyArray<unknown>;
    readonly scratchWorkspaceRoot?: string;
    /** The folder used when the chosen default folder does not exist. */
    readonly legacyScratchWorkspaceRoot?: string;
    /** The home folder of the computer's user. */
    readonly homeDirectory?: string;
    /** Advertise where new projects go, so New project and cloning are offered. */
    readonly newProjectsRoot?: string;
    /** Nobody has written a message on this computer. */
    readonly awaitsFirstMessage?: boolean;
    /** Advertise find in a thread. */
    readonly threadFind?: boolean;
    /** The session's grants; the standard client grants when omitted. */
    readonly scopes?: ReadonlyArray<AuthEnvironmentScope>;
  },
): Disposable {
  threads = fixtures;
  vcsStatusSnapshot = options?.vcsStatus;
  baseServerConfig = {
    ...makeServerConfig(options?.providers ?? [CODEX_PROVIDER]),
    keybindings: options?.keybindings ?? DEFAULT_RESOLVED_KEYBINDINGS,
    ...(options?.scratchWorkspaceRoot === undefined
      ? {}
      : { scratchWorkspaceRoot: options.scratchWorkspaceRoot }),
    ...(options?.legacyScratchWorkspaceRoot === undefined
      ? {}
      : { legacyScratchWorkspaceRoot: options.legacyScratchWorkspaceRoot }),
    ...(options?.homeDirectory === undefined ? {} : { homeDirectory: options.homeDirectory }),
    ...(options?.newProjectsRoot === undefined ? {} : { newProjectsRoot: options.newProjectsRoot }),
    ...(options?.awaitsFirstMessage ? { awaitsFirstMessage: true } : {}),
    ...(options?.threadFind ? { threadFind: true } : {}),
  };
  // The subscription outlives a test, and would keep the last test's profiles.
  setFakeProfiles(options?.profiles ?? []);
  olderSettled = options?.olderSettled;
  if (
    options?.threadStop ||
    options?.sideChats ||
    options?.summaryHandoff ||
    options?.summaryHandoffOptions ||
    options?.summaryHandoffSavedContext ||
    options?.rewindToReply ||
    options?.feedListeners ||
    options?.messageBookmarks ||
    options?.notifications ||
    options?.messageBookmarkReminders ||
    options?.contextCarry ||
    options?.providerSwitchConsent ||
    options?.contextCarrySummary ||
    options?.comments ||
    options?.linksIndex ||
    options?.librarySearch ||
    options?.approvalHistory ||
    options?.profiles ||
    options?.goalKeepChecking ||
    options?.channelMute ||
    options?.scheduledMessages ||
    options?.xwingEnvironments ||
    options?.threadHandoff ||
    options?.fileAttachmentMaxBytes !== undefined
  ) {
    baseServerConfig = {
      ...baseServerConfig,
      environment: {
        ...baseServerConfig.environment,
        capabilities: {
          ...baseServerConfig.environment.capabilities,
          ...(options.notifications ? { notifications: true } : {}),
          ...(options.profiles ? { profiles: true as const } : {}),
          ...(options.feedListeners ? { feedListeners: true } : {}),
          ...(options.messageBookmarks ? { messageBookmarks: true } : {}),
          ...(options.messageBookmarkReminders ? { messageBookmarkReminders: true } : {}),
          ...(options.threadStop ? { threadStop: true } : {}),
          ...(options.approvalHistory ? { approvalHistory: true } : {}),
          ...(options.sideChats ? { sideChats: true } : {}),
          ...(options.summaryHandoff ? { summaryHandoff: true } : {}),
          ...(options.summaryHandoffOptions ? { summaryHandoffOptions: true } : {}),
          ...(options.summaryHandoffSavedContext ? { summaryHandoffSavedContext: true } : {}),
          ...(options.fileAttachmentMaxBytes === undefined
            ? {}
            : { fileAttachments: { maxUploadBytes: options.fileAttachmentMaxBytes } }),
          ...(options.rewindToReply ? { rewindToReply: true } : {}),
          ...(options.providerSwitchConsent ? { providerSwitchConsent: true } : {}),
          ...(options.contextCarry ? { contextCarry: true } : {}),
          ...(options.contextCarrySummary ? { contextCarrySummary: true } : {}),
          ...(options.comments ? { comments: true } : {}),
          ...(options.linksIndex ? { linksIndex: true } : {}),
          ...(options.librarySearch
            ? {
                librarySearch: true,
                workspaceVersion: 2 as const,
                libraryFilters: options.librarySearch !== "older",
                libraryPins: options.librarySearch !== "older",
              }
            : {}),
          ...(options.goalKeepChecking ? { goalKeepChecking: true } : {}),
          ...(options.channelMute ? { channelMute: true } : {}),
          ...(options.scheduledMessages ? { scheduledMessages: true } : {}),
          ...(options.xwingEnvironments ? { xwingEnvironments: true } : {}),
          ...(options.threadHandoff ? { peerLinks: true, threadHandoff: true } : {}),
        },
      },
      ...(options.threadHandoff
        ? { settings: { ...baseServerConfig.settings, linkedEnvironmentsEnabled: true } }
        : {}),
    };
  }
  fakeGroups = options?.groups;
  if (!fakeGroups?.held)
    publishGroups(fakeGroups?.snapshot ?? { sequence: 0, groups: [], memberships: [] });
  dispatched = [];
  acceptCommands = options?.acceptCommands === true;
  projects = [
    project,
    ...(options?.extraProjects ?? []).map((extra) => ({
      ...project,
      ...extra,
      workspaceRoot: `/workspace/${extra.title}`,
    })),
  ];
  holdCommand = options?.holdCommand ?? (() => false);
  // Earlier tests' accepted commands were acknowledged past every snapshot they saw. New fixtures
  // are newer server state, so their snapshot must pass those sequences, or the app keeps applying
  // those commands' optimistic updates, such as a settle, to this test's threads.
  sequence += 1;
  // A shell subscription from an earlier test outlives it in the app's atom registry; send it the
  // new fixtures, or that test's threads keep answering for this one's.
  if (shellSubscriber !== null) Effect.runSync(Queue.offer(shellSubscriber, shellSnapshot()));
  // The config subscription outlives a test too, so it would keep the last test's capabilities.
  for (const queue of serverConfigSubscribers) {
    Effect.runSync(Queue.offer(queue, serverConfigSnapshot()));
  }
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
    if (url.origin !== window.location.origin) return realFetch(input, init);
    if (url.pathname === "/.well-known/weave/environment") return json(encodedDescriptor);
    if (options?.httpShell && url.pathname === "/api/orchestration/shell") {
      return json(encodeHttpShell(shellSnapshot().snapshot));
    }
    if (url.pathname === "/api/auth/session") {
      const held = heldSession;
      if (held?.isAsked && (await held.answer) === "failed") return json({}, 503);
      if (held) held.isAsked = true;
      return json({
        authenticated: true,
        auth,
        scopes: options?.scopes ?? AuthStandardClientScopes,
        ...(options?.scopes ? { permissions: options.scopes } : {}),
        sessionMethod: "browser-session-cookie",
        expiresAt: "2099-01-01T00:00:00.000Z",
      });
    }
    // Snapshot endpoints fall back to the socket, which serves the same fixtures.
    if (/^\/(api|oauth|\.well-known)\//.test(url.pathname)) return json({}, 404);
    return realFetch(input, init);
  };
  return {
    [Symbol.dispose]: () => {
      globalThis.fetch = realFetch;
      threads = [];
      baseServerConfig = makeServerConfig([CODEX_PROVIDER]);
      dispatched = [];
      acceptCommands = false;
      fakeGroups = undefined;
      projects = [project];
      holdCommand = () => false;
      pendingDispatches = [];
      pendingAssetUrls = [];
    },
  };
}

/** Answers the oldest unanswered command with the server's rejection. */
export async function acknowledgePendingCommand(): Promise<void> {
  const pending = pendingDispatches.shift();
  if (!pending) throw new Error("No pending command");
  await Effect.runPromise(Deferred.succeed(pending.reply, { sequence: sequence + 1 }));
}

export async function rejectPendingCommand(
  message: string,
  details: { readonly answersAlreadySent?: ReadonlyArray<string> } = {},
): Promise<void> {
  const pending = pendingDispatches.shift();
  if (!pending) throw new Error("No pending command");
  await Effect.runPromise(
    Deferred.fail(
      pending.reply,
      new OrchestrationV2DispatchCommandError({
        commandId: pending.command.commandId,
        commandType: pending.command.type,
        message,
        ...details,
      }),
    ),
  );
}

export function hasPendingAssetUrl(): boolean {
  return pendingAssetUrls.length > 0;
}

/** Answers every held asset URL request, as a server that still has the file. */
export async function answerAssetUrls(): Promise<void> {
  const replies = pendingAssetUrls;
  pendingAssetUrls = [];
  for (const reply of replies) {
    await Effect.runPromise(
      Deferred.succeed(reply, { relativeUrl: "/api/assets/fake", expiresAt: 4_102_444_800_000 }),
    );
  }
}

/** Commands the app dispatched to the environment, oldest first. */
export function dispatchedCommands(): ReadonlyArray<OrchestrationV2Command> {
  return dispatched;
}

type ThreadEvent = Extract<OrchestrationV2ThreadStreamItem, { readonly kind: "event" }>["event"];

type RpcHandler = (input: never) => unknown;
/** The answers tests gave a method, over the one it had before. The last one counts. */
const answersByMethod = new Map<string, RpcHandler[]>();

/**
 * Answers one RPC method with `handler` until disposed. Answers may end in any order: a test that
 * timed out goes on in the background, and must not take away what the next one answers.
 */
export function answerRpc(method: string, handler: RpcHandler): Disposable {
  const usual = handlers[method];
  const answers = answersByMethod.get(method) ?? (usual ? [usual] : []);
  answersByMethod.set(method, answers);
  // Its own function, as two tests may give the same one.
  const answer: RpcHandler = (input) => handler(input);
  answers.push(answer);
  handlers[method] = answer;
  return {
    [Symbol.dispose]: () => {
      if (!answers.includes(answer)) return;
      answers.splice(answers.indexOf(answer), 1);
      const last = answers.at(-1);
      if (last) handlers[method] = last;
      else delete handlers[method];
    },
  };
}

/** Answers a streaming RPC with the values the test emits, until disposed. */
export function answerStream<A>(
  method: string,
): Disposable & { readonly emit: (value: A) => Promise<void> } {
  const queue = Effect.runSync(Queue.unbounded<A>());
  const answer = answerRpc(method, () => Stream.fromQueue(queue));
  return {
    emit: (value) => Effect.runPromise(Queue.offer(queue, value)).then(() => undefined),
    [Symbol.dispose]: () => answer[Symbol.dispose](),
  };
}

export async function emitTerminalMetadata(event: TerminalMetadataStreamEvent): Promise<void> {
  if (terminalMetadataSubscriber === null) throw new Error("No terminal metadata subscription");
  await Effect.runPromise(Queue.offer(terminalMetadataSubscriber, event));
}

/** Whether the client asked for a thread the environment does not have, such as a draft's. */
export function wasUnknownThreadRead(threadId: ThreadId): boolean {
  return unknownThreadReads.has(threadId);
}

/** Whether the app holds a live subscription to the thread, so events reach it. */
export function isThreadSubscribed(threadId: ThreadId): boolean {
  return threadSubscribers.has(threadId);
}

/** Adds a project, as the server does once it is created. */
export async function emitProject(added: Pick<OrchestrationProjectShell, "id" | "workspaceRoot">) {
  if (shellSubscriber === null) throw new Error("No live shell subscription");
  await Effect.runPromise(
    Queue.offer(shellSubscriber, {
      kind: "project.updated",
      sequence: ++sequence,
      project: { ...project, title: added.id, ...added },
    }),
  );
}

export async function emitThreadShell(thread: FakeThread): Promise<void> {
  if (shellSubscriber === null) throw new Error("No live shell subscription");
  await Effect.runPromise(
    Queue.offer(shellSubscriber, {
      kind: "thread.updated",
      sequence: ++sequence,
      location: "active",
      thread: shellOf(thread),
    }),
  );
}

/** Delivers one domain event, such as a run or turn-item update, to the thread's subscription. */
export async function emitThreadEvent(
  threadId: ThreadId,
  event: Pick<ThreadEvent, "type" | "payload">,
): Promise<void> {
  const queue = threadSubscribers.get(threadId);
  if (!queue) throw new Error(`No live subscription for ${threadId}`);
  sequence += 1;
  await Effect.runPromise(
    Queue.offer(queue, {
      kind: "event",
      sequence,
      event: { ...event, id: EventId.make(`event-${sequence}`), threadId, occurredAt: AT },
    } as OrchestrationV2ThreadStreamItem),
  );
}

export function runningRun(threadId: ThreadId, id: string, ordinal: number, userMessageId: string) {
  return {
    ...run(threadId, RunId.make(id), ordinal, userMessageId),
    status: "running" as const,
    completedAt: null,
  };
}

export { userItem };

export async function emitVcsStatus(event: VcsStatusStreamEvent): Promise<void> {
  if (vcsStatusSubscriber === null) throw new Error("No VCS status subscription");
  await Effect.runPromise(Queue.offer(vcsStatusSubscriber, event));
}

/** Updates the connected fake server's settings and emits its config snapshot. */
export function setFakeServerSettings(
  settings: Partial<ServerConfig["settings"]>,
  /** Those of further profiles, which start with the defaults. */
  ofProfiles?: Readonly<Record<string, Partial<ServerConfig["settings"]>>>,
  /** The default folder that these settings lead to; undefined when it is refused. */
  folder: Pick<ServerConfig, "scratchWorkspaceRoot"> = baseServerConfig,
) {
  const { scratchWorkspaceRoot: _previous, ...config } = baseServerConfig;
  const { scratchWorkspaceRoot } = folder;
  baseServerConfig = {
    ...config,
    ...(scratchWorkspaceRoot === undefined ? {} : { scratchWorkspaceRoot }),
    settings: { ...baseServerConfig.settings, ...settings },
    ...(ofProfiles === undefined
      ? {}
      : {
          profileSettings: Object.fromEntries(
            Object.entries(ofProfiles).map(([id, own]) => [
              id,
              { ...DEFAULT_SERVER_SETTINGS, ...own },
            ]),
          ),
        }),
  };
  for (const queue of serverConfigSubscribers) {
    Effect.runSync(Queue.offer(queue, serverConfigSnapshot()));
  }
}

/** Reports settings files that can't be read. */
export function setFakeSettingsProblems(problems: NonNullable<ServerConfig["settingsProblems"]>) {
  const { settingsProblems: _previous, ...config } = baseServerConfig;
  baseServerConfig = {
    ...config,
    ...(problems.length === 0 ? {} : { settingsProblems: problems }),
  };
  setFakeServerSettings({});
}

/** Reports new agent statuses, as a finished status check does. */
export function setFakeProviders(providers: ReadonlyArray<unknown>) {
  baseServerConfig = {
    ...baseServerConfig,
    providers: makeServerConfig(providers).providers,
  };
  setFakeServerSettings({});
}

export function setFakeAutoLoadRemoteMedia(enabled: boolean) {
  setFakeServerSettings({ autoLoadRemoteMedia: enabled });
}
