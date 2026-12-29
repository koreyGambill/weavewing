import {
  claudeInstanceSettings,
  claudeOnRequestMcpServerDefaults,
  CommandId,
  MessageId,
  onRequestMcpServerNames,
  type OrchestrationV2Command,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type RunId,
  type ServerSettings,
  ThreadId,
  type ThreadToolOverrides,
} from "@weave/contracts";
import { resolveThreadAgentTools } from "@weave/shared/projectSettings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { ServerSettingsService } from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import { ActsFor } from "../profiles/callerHome.ts";
import * as ThreadMcpServers from "./ThreadMcpServers.ts";

/** The origin of the message that resumes the agent after `enable_mcp_server`. */
const MCP_SERVER_ENABLED_ORIGIN = { kind: "system", event: "mcp server enabled" } as const;

/** How long the asking turn may take to end before the request lapses. */
const ASKING_TURN_WAIT_MS = 10 * 60_000;
/** Transient busy retries before giving up; newer turns or user messages cancel immediately. */
const MAX_APPLY_ATTEMPTS = 4;

export type McpServerEnableOutcome = "enabling" | "already_requested" | "already_on";

export class McpServerRequestRefusedError extends Schema.TaggedError<McpServerRequestRefusedError>()(
  "McpServerRequestRefusedError",
  {
    threadId: ThreadId,
    server: Schema.String,
    reason: Schema.Literals(["off", "not_on_request", "unavailable"]),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "off":
        return `${this.server} is switched off for this thread. Only the user can switch it on; tell them if the task needs it.`;
      case "not_on_request":
        return `${this.server} is not on request for this thread: it is already loaded, switched off, or not a server Weave knows. Use the names listed under "MCP servers on request".`;
      case "unavailable":
        return "This thread could not be read, so nothing was enabled.";
    }
  }
}

export class McpServerRequests extends Context.Service<
  McpServerRequests,
  {
    /**
     * Switches an on-request server on for the thread once its current turn ends, then queues a
     * message that resumes the agent with the server loaded. Servers the user switched off stay off.
     */
    readonly enable: (input: {
      readonly threadId: ThreadId;
      readonly server: string;
    }) => Effect.Effect<McpServerEnableOutcome, McpServerRequestRefusedError>;
  }
>()("weave/orchestration-v2/McpServerRequests") {}

const EMPTY_OVERRIDES: ThreadToolOverrides = {
  enabledBuiltinTools: [],
  claudeAiConnectors: "default",
  omittedMcpServers: [],
};

/**
 * The thread's tools with `servers` taken off its on-request list. A claude.ai connector needs the
 * connectors group, so when the group is off it is switched on with every other connector left out.
 */
export function withMcpServersEnabled(input: {
  readonly overrides: ThreadToolOverrides | undefined;
  readonly onRequest: ReadonlyArray<string>;
  readonly servers: ReadonlyArray<string>;
  readonly connectorsOn: boolean;
  /** The account's connectors; only read while the group is off. */
  readonly connectorNames: ReadonlyArray<string>;
}): ThreadToolOverrides {
  const enabled = new Set(input.servers);
  const base = input.overrides ?? EMPTY_OVERRIDES;
  const onRequestMcpServers = input.onRequest.filter((name) => !enabled.has(name));
  if (input.connectorsOn || !input.servers.some((name) => input.connectorNames.includes(name))) {
    return { ...base, onRequestMcpServers };
  }
  const leftOut = input.connectorNames.filter(
    (name) => !enabled.has(name) && !onRequestMcpServers.includes(name),
  );
  return {
    ...base,
    claudeAiConnectors: "on",
    omittedMcpServers: [...new Set([...base.omittedMcpServers, ...leftOut])],
    onRequestMcpServers,
  };
}

/** Single-server shorthand for `withMcpServersEnabled`. */
export function withMcpServerEnabled(input: {
  readonly overrides: ThreadToolOverrides | undefined;
  readonly onRequest: ReadonlyArray<string>;
  readonly server: string;
  readonly connectorsOn: boolean;
  readonly connectorNames: ReadonlyArray<string>;
}): ThreadToolOverrides {
  return withMcpServersEnabled({ ...input, servers: [input.server] });
}

/** What the resuming message says, to the agent and in the thread. */
export function mcpServerEnabledText(server: string, failure?: string): string {
  return failure === undefined
    ? `${server} is now enabled for this thread, as you asked, and its tools are loaded. Continue the task you were working on.`
    : `${server} could not be enabled: ${failure} It is still left out of this session. Continue without it, or tell the user what you need.`;
}

interface ThreadToolsState {
  readonly overrides: ThreadToolOverrides | undefined;
  readonly onRequest: ReadonlyArray<string>;
  readonly managed: Readonly<Record<string, { readonly enabled: boolean }>>;
  readonly connectorsOn: boolean;
}

interface PendingEnable {
  readonly token: object;
  readonly runId: RunId | null;
  readonly servers: Set<string>;
}

interface RequestWatermark {
  readonly askingRunId: RunId | null;
  readonly settledRunId: RunId | null;
  readonly settledOrdinal: number;
  readonly knownUserMessageIds: ReadonlySet<MessageId>;
}

const isUserMessage = (message: OrchestrationV2ConversationMessage): boolean =>
  message.createdBy === "user" || message.origin?.kind === "user";

const isSuperseded = (
  records: {
    readonly runs: ReadonlyArray<OrchestrationV2Run>;
    readonly messages: ReadonlyArray<OrchestrationV2ConversationMessage>;
  },
  watermark: RequestWatermark,
): boolean =>
  records.messages.some(
    (message) => isUserMessage(message) && !watermark.knownUserMessageIds.has(message.id),
  ) ||
  records.runs.some(
    (run) =>
      run.id !== watermark.askingRunId &&
      run.id !== watermark.settledRunId &&
      (run.ordinal > watermark.settledOrdinal ||
        (run.status === "queued" && run.queueHeld !== true)),
  );

function threadToolsState(
  settings: ServerSettings,
  thread: {
    readonly projectId: Parameters<typeof resolveThreadAgentTools>[1];
    readonly providerInstanceId: Parameters<typeof claudeOnRequestMcpServerDefaults>[1];
    readonly toolOverrides?: ThreadToolOverrides | undefined;
  },
): ThreadToolsState {
  const overrides = thread.toolOverrides;
  const managed = resolveThreadAgentTools(settings, thread.projectId, overrides).mcpServers;
  const onRequest = onRequestMcpServerNames(
    claudeOnRequestMcpServerDefaults(settings, thread.providerInstanceId),
    overrides,
  ).filter((name) => !Object.hasOwn(managed, name) || managed[name]!.enabled);
  const threadConnectors = overrides?.claudeAiConnectors ?? "default";
  const connectorsOn =
    threadConnectors === "default"
      ? claudeInstanceSettings(settings, thread.providerInstanceId).pipe(
          Option.exists((config) => config.claudeAiConnectors === "on"),
        )
      : threadConnectors === "on";
  return { overrides, onRequest, managed, connectorsOn };
}

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const settingsService = yield* ServerSettingsService;
  const inventory = yield* ThreadMcpServers.ThreadMcpServers;
  const layerScope = yield* Effect.scope;
  // One pending batch per thread and asking turn so parallel requests trigger a single restart.
  const pending = new Map<ThreadId, PendingEnable>();

  const readState = Effect.fn("McpServerRequests.readState")(function* (threadId: ThreadId) {
    const records = yield* orchestrator.getThreadRecords(threadId, ["runs", "messages"]);
    if (records.thread.deletedAt !== null || records.thread.archivedAt !== null) return undefined;
    const settings = yield* settingsService.getSettings;
    return { records, state: threadToolsState(settings, records.thread) };
  });

  const connectorNames = (threadId: ThreadId) =>
    inventory.list({ threadId }).pipe(
      Effect.map(({ servers }) =>
        servers.filter((server) => server.connector).map((server) => server.name),
      ),
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
    );

  const resume = Effect.fn("McpServerRequests.resume")(function* (
    threadId: ThreadId,
    server: string,
    failure?: string,
  ) {
    const id = yield* Effect.sync(() => SecureRandom.uuidV4Unsafe());
    const messageId = MessageId.make(`message:mcp-server-enabled:${id}`);
    const command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }> = {
      type: "message.dispatch",
      origin: MCP_SERVER_ENABLED_ORIGIN,
      commandId: CommandId.make(`command:${messageId}`),
      threadId,
      // A run a thread queues for itself continues the delegated task of the run that sent it.
      senderThreadId: threadId,
      messageId,
      text: mcpServerEnabledText(server, failure),
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "server",
    };
    yield* threads.dispatch(command).pipe(Effect.provideService(ActsFor, { threadId: threadId }));
  });

  /** Applies the batch once the asking turn is idle; lapses if a new turn or user message arrived. */
  const applyWhenIdle = Effect.fn("McpServerRequests.applyWhenIdle")(function* (
    threadId: ThreadId,
    entry: PendingEnable,
    watermark: RequestWatermark,
  ) {
    for (let attempt = 1; attempt <= MAX_APPLY_ATTEMPTS; attempt++) {
      if (pending.get(threadId)?.token !== entry.token) return;
      const read = yield* readState(threadId);
      if (read === undefined) return;
      const { records, state } = read;
      if (isSuperseded(records, watermark)) return;
      let currentState = state;
      let servers = [...entry.servers].filter((name) => currentState.onRequest.includes(name));
      if (servers.length === 0) return;
      const needsConnectors =
        !currentState.connectorsOn &&
        servers.some((name) => !Object.hasOwn(currentState.managed, name));
      const connectors = needsConnectors ? yield* connectorNames(threadId) : [];
      if (needsConnectors) {
        // Re-check after the probe so a user message or tool edit during it still cancels cleanly.
        if (pending.get(threadId)?.token !== entry.token) return;
        const fresh = yield* readState(threadId);
        if (fresh === undefined || isSuperseded(fresh.records, watermark)) return;
        currentState = fresh.state;
        servers = [...entry.servers].filter((name) => currentState.onRequest.includes(name));
        if (servers.length === 0) return;
      }
      const label = servers.join(", ");
      const toolOverrides = withMcpServersEnabled({
        overrides: currentState.overrides,
        onRequest: currentState.onRequest,
        servers,
        connectorsOn: currentState.connectorsOn,
        connectorNames: connectors,
      });
      const applied = yield* threads
        .setThreadToolOverrides({ threadId, toolOverrides, agentEnabledMcpServer: label })
        .pipe(
          Effect.as("applied" as const),
          Effect.catchTags({
            OrchestrationV2SetThreadToolOverridesError: (error) => Effect.succeed(error.reason),
          }),
        );
      if (applied === "applied") return yield* resume(threadId, label);
      if (applied === "background-work") {
        return yield* resume(
          threadId,
          label,
          "a restart now would end background agents or commands this thread is running.",
        );
      }
      if (applied !== "busy") {
        return yield* resume(threadId, label, "Weave could not change this thread's tools.");
      }
      const check = yield* readState(threadId);
      if (check === undefined || isSuperseded(check.records, watermark)) return;
      // The latest run, which also covers a finished turn whose checkpoint is still being taken.
      const { run, timedOut } = yield* threads.waitForThread({
        projectId: check.records.thread.projectId,
        threadId,
        timeoutMs: ASKING_TURN_WAIT_MS,
      });
      if (timedOut || run?.status !== "completed") return;
    }
    const label = [...entry.servers].join(", ");
    return yield* resume(threadId, label, "the thread stayed busy.");
  });

  const enable = Effect.fn("McpServerRequests.enable")(function* (input: {
    readonly threadId: ThreadId;
    readonly server: string;
  }) {
    const refuse = (reason: McpServerRequestRefusedError["reason"]) =>
      new McpServerRequestRefusedError({ threadId: input.threadId, server: input.server, reason });
    const read = yield* readState(input.threadId).pipe(
      Effect.mapError(() => refuse("unavailable")),
    );
    if (read === undefined) return yield* refuse("unavailable");
    const { records, state } = read;
    const activeRun = records.runs.findLast(ThreadManagement.isActiveRun);
    const askingRunId = activeRun?.id ?? null;
    const existing = pending.get(input.threadId);
    if (
      existing !== undefined &&
      existing.runId === askingRunId &&
      existing.servers.has(input.server)
    ) {
      return "already_requested" as const;
    }
    if (!state.onRequest.includes(input.server)) {
      const managed = Object.hasOwn(state.managed, input.server)
        ? state.managed[input.server]
        : undefined;
      if (state.overrides?.omittedMcpServers.includes(input.server) || managed?.enabled === false)
        return yield* refuse("off");
      if (managed?.enabled === true) return "already_on" as const;
      const live = yield* inventory.list({ threadId: input.threadId }).pipe(
        Effect.map(({ servers }) =>
          servers.some((server) => server.name === input.server && server.active),
        ),
        Effect.orElseSucceed(() => false),
      );
      if (live) return "already_on" as const;
      return yield* refuse("not_on_request");
    }
    if (existing !== undefined && existing.runId === askingRunId) {
      existing.servers.add(input.server);
      return "enabling" as const;
    }
    const askingRunOrdinal =
      activeRun?.ordinal ?? records.runs.reduce((max, run) => Math.max(max, run.ordinal), 0);
    const knownUserMessageIds = new Set(
      records.messages.filter(isUserMessage).map((message) => message.id),
    );
    const entry: PendingEnable = {
      token: {},
      runId: askingRunId,
      servers: new Set([input.server]),
    };
    pending.set(input.threadId, entry);
    yield* Effect.gen(function* () {
      let settledRunId = askingRunId;
      let settledOrdinal = askingRunOrdinal;
      if (askingRunId !== null) {
        const { run, timedOut } = yield* threads.waitForThread({
          projectId: records.thread.projectId,
          threadId: input.threadId,
          runId: askingRunId,
          timeoutMs: ASKING_TURN_WAIT_MS,
        });
        // A stopped or failed turn was the user's call, so the request lapses with it.
        if (timedOut || run?.status !== "completed") return;
        settledRunId = run.id;
        settledOrdinal = Math.max(settledOrdinal, run.ordinal);
      }
      yield* applyWhenIdle(input.threadId, entry, {
        askingRunId,
        settledRunId,
        settledOrdinal,
        knownUserMessageIds,
      });
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (pending.get(input.threadId)?.token === entry.token) {
            pending.delete(input.threadId);
          }
        }),
      ),
      Effect.ignoreCause({ log: true }),
      Effect.forkIn(layerScope),
    );
    return "enabling" as const;
  });

  return McpServerRequests.of({ enable });
});

export const layer = Layer.effect(McpServerRequests, make);
