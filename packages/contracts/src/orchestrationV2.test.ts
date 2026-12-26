import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import {
  NodeId,
  DiffCommentTarget,
  onRequestMcpServerNames,
  parseMcpServerNameList,
  RunAttemptId,
  ThreadToolOverrides,
  TrimmedNonEmptyString,
} from "./index.ts";
import {
  latestProviderTurnForAttempt,
  OrchestrationV2CheckpointFileSummary,
  OrchestrationV2Command,
  OrchestrationV2SetThreadToolOverridesInput,
  OrchestrationV2ProviderCapabilities,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderThreadJson,
  OrchestrationV2ProviderSwitchPreview,
  OrchestrationV2RpcSchemas,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadShellJson,
  OrchestrationV2SubagentJson,
  OrchestrationV2ThreadHistoryPage,
  OrchestrationV2TurnItem,
  OrchestrationV2TurnItemJson,
  OrchestrationV2ProviderTurn,
  ThreadHandoffLinkedMessage,
  ThreadHandoffMessage,
} from "./orchestrationV2.ts";

const now = DateTime.makeUnsafe("2026-04-20T00:00:00.000Z");

const decodeOrchestrationV2TurnItemJson = Schema.decodeUnknownSync(OrchestrationV2TurnItemJson);
const encodeOrchestrationV2TurnItemJson = Schema.encodeSync(OrchestrationV2TurnItemJson);
const decodeOrchestrationV2Subagent = Schema.decodeUnknownSync(OrchestrationV2Subagent);
const decodeCheckpointFileSummary = Schema.decodeSync(OrchestrationV2CheckpointFileSummary);
const encodeOrchestrationV2SubagentJson = Schema.encodeSync(OrchestrationV2SubagentJson);
const decodeOrchestrationV2ProviderThreadJson = Schema.decodeUnknownSync(
  OrchestrationV2ProviderThreadJson,
);
const encodeOrchestrationV2ProviderThreadJson = Schema.encodeSync(
  OrchestrationV2ProviderThreadJson,
);
const decodeOrchestrationV2ProviderThread = Schema.decodeUnknownSync(OrchestrationV2ProviderThread);
const decodeOrchestrationV2ProviderCapabilities = Schema.decodeUnknownSync(
  OrchestrationV2ProviderCapabilities,
);

const encodeToolOverrides = Schema.encodeSync(ThreadToolOverrides);
const decodeToolOverrides = Schema.decodeUnknownSync(ThreadToolOverrides);
const decodeSetToolOverridesInput = Schema.decodeUnknownSync(
  OrchestrationV2SetThreadToolOverridesInput,
);
// The schema the first builds with thread tool overrides shipped, which ignores extra keys.
const decodeFirstBuildToolOverrides = Schema.decodeUnknownSync(
  Schema.Struct({
    enabledBuiltinTools: Schema.Array(
      Schema.Literals([
        "Artifact",
        "ArtifactData",
        "ArtifactComments",
        "Task",
        "Workflow",
        "ScheduleWakeup",
        "ReportFindings",
      ]),
    ),
    claudeAiConnectors: Schema.Literals(["default", "on", "off"]),
  }),
);

describe("orchestration V2 contracts", () => {
  it("decodes thread event types from a newer server as skippable items", () => {
    const decodeWireItems = Schema.decodeUnknownSync(
      Schema.toCodecJson(Schema.Array(OrchestrationV2RpcSchemas.subscribeThread.output)),
    );
    const detached = (id: string, sequence: number) => ({
      kind: "event",
      sequence,
      event: {
        id,
        type: "provider-session.detached",
        threadId: "thread-1",
        occurredAt: DateTime.formatIso(now),
        payload: { providerSessionId: "provider-session-1", detachedAt: DateTime.formatIso(now) },
      },
    });

    const items = decodeWireItems([
      detached("event-1", 1),
      {
        kind: "event",
        sequence: 2,
        event: {
          id: "event-2",
          type: "run.from-a-future-server",
          threadId: "thread-1",
          occurredAt: DateTime.formatIso(now),
          payload: { runId: "run-1" },
        },
      },
      detached("event-3", 3),
    ]);

    expect(items.map((item) => item.kind)).toEqual(["event", "unknown-event", "event"]);
    expect(items[1]).toEqual({
      kind: "unknown-event",
      sequence: 2,
      eventType: "run.from-a-future-server",
    });
    expect(() =>
      decodeWireItems([
        { ...detached("event-4", 4), event: { ...detached("event-4", 4).event, payload: {} } },
      ]),
    ).toThrow();
  });

  it("skips turn item types from a newer server in snapshots and turn-item events", () => {
    const decodeWireItems = Schema.decodeUnknownSync(
      Schema.toCodecJson(Schema.Array(OrchestrationV2RpcSchemas.subscribeThread.output)),
    );
    const decodeHistoryPage = Schema.decodeUnknownSync(
      Schema.toCodecJson(OrchestrationV2ThreadHistoryPage),
    );
    const item = (id: string, type: string, extra: Record<string, unknown>) => ({
      id,
      type,
      threadId: "thread-1",
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "completed",
      title: null,
      startedAt: null,
      completedAt: null,
      updatedAt: DateTime.formatIso(now),
      ...extra,
    });
    const known = item("item-known", "system_notice", { message: "Hello" });
    const future = item("item-future", "hologram", { beam: "ref-1" });
    const projected = (position: number, turnItem: { readonly id: string }) => ({
      position,
      visibility: "local",
      sourceThreadId: "thread-1",
      sourceItemId: turnItem.id,
      item: turnItem,
    });
    const projection = {
      thread: {
        createdBy: "user",
        creationSource: "web",
        id: "thread-1",
        projectId: "project-1",
        title: "Thread",
        providerInstanceId: "codex",
        modelSelection: { instanceId: "codex", model: "gpt-5-codex" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        activeProviderThreadId: null,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "thread-1" },
        forkedFrom: null,
        createdAt: DateTime.formatIso(now),
        updatedAt: DateTime.formatIso(now),
        archivedAt: null,
        deletedAt: null,
      },
      runs: [],
      attempts: [],
      nodes: [],
      subagents: [],
      providerSessions: [],
      providerThreads: [],
      providerTurns: [],
      runtimeRequests: [],
      messages: [],
      plans: [],
      turnItems: [future, known],
      checkpointScopes: [],
      checkpoints: [],
      contextHandoffs: [],
      contextTransfers: [],
      visibleTurnItems: [projected(0, future), projected(1, known)],
      updatedAt: DateTime.formatIso(now),
    };
    const turnItemEvent = (sequence: number, payload: unknown) => ({
      kind: "event",
      sequence,
      event: {
        id: `event-${sequence}`,
        type: "turn-item.updated",
        threadId: "thread-1",
        occurredAt: DateTime.formatIso(now),
        payload,
      },
    });

    const [snapshot, futureEvent, knownEvent] = decodeWireItems([
      { kind: "snapshot", snapshotSequence: 1, projection },
      turnItemEvent(2, future),
      turnItemEvent(3, known),
    ]);

    expect(snapshot).toMatchObject({ kind: "snapshot" });
    if (snapshot?.kind !== "snapshot") throw new Error("expected a snapshot");
    expect(snapshot.projection.turnItems.map((turnItem) => turnItem.id)).toEqual(["item-known"]);
    expect(snapshot.projection.visibleTurnItems.map((row) => row.item.id)).toEqual(["item-known"]);
    // The same snapshot with an ID table: refs resolve before unknown items are skipped.
    const tabled = (turnItem: { readonly id: string }, ref: number) => ({ ...turnItem, id: ref });
    const [tabledSnapshot] = decodeWireItems([
      {
        kind: "snapshot",
        snapshotSequence: 1,
        projection: {
          ...projection,
          turnItems: [tabled(future, 0), tabled(known, 1)],
          visibleTurnItems: [
            { ...projected(0, future), sourceItemId: 0, item: tabled(future, 0) },
            { ...projected(1, known), sourceItemId: 1, item: tabled(known, 1) },
          ],
        },
        ids: ["item-future", "item-known"],
      },
    ]);
    expect(tabledSnapshot).toEqual(snapshot);
    expect(futureEvent).toEqual({
      kind: "unknown-event",
      sequence: 2,
      eventType: "turn-item.updated",
    });
    expect(knownEvent).toMatchObject({
      kind: "event",
      event: { type: "turn-item.updated", payload: { id: "item-known", type: "system_notice" } },
    });
    expect(
      decodeHistoryPage({
        snapshotSequence: 1,
        items: [projected(0, future), projected(1, known)],
        nextCursor: null,
        hasMoreHistory: false,
      }).items.map((row) => row.item.id),
    ).toEqual(["item-known"]);

    const broken = item("item-broken", "system_notice", {});
    expect(() => decodeWireItems([turnItemEvent(4, broken)])).toThrow();
    expect(() =>
      decodeWireItems([
        {
          kind: "snapshot",
          snapshotSequence: 1,
          projection: { ...projection, turnItems: [broken] },
        },
      ]),
    ).toThrow();
  });

  it("decodes persisted capability snapshots that predate runtimePolicy", () => {
    const legacyCapabilities = {
      sessions: {
        supportsMultipleProviderThreadsPerSession: false,
        supportsModelSwitchInSession: false,
        supportsProviderSwitchingViaHandoff: true,
        supportsRuntimeModeSwitchInSession: false,
        pendingRequestsSurviveRestart: false,
      },
      threads: {
        canCreateEmptyThread: true,
        canReadThreadSnapshot: false,
        canRollbackThread: true,
        canForkThread: false,
        canForkFromTurn: false,
        canForkFromSubagentThread: false,
        exposesNativeThreadId: true,
      },
      turns: {
        exposesNativeTurnId: false,
        emitsTurnStarted: true,
        emitsTurnCompleted: true,
        supportsInterrupt: true,
        supportsActiveSteering: false,
        supportsSteeringByInterruptRestart: true,
        supportsQueuedMessages: true,
        terminalStatusQuality: "strong",
      },
      streaming: {
        streamsAssistantText: true,
        streamsReasoning: true,
        streamsToolOutput: true,
        streamsPlanText: false,
        emitsMessageCompleted: true,
      },
      tools: {
        exposesToolItemIds: true,
        emitsToolStarted: true,
        emitsToolCompleted: true,
        emitsToolOutput: true,
        supportsMcpTools: false,
        supportsDynamicToolCallbacks: false,
      },
      approvals: {
        supportsCommandApproval: true,
        supportsFileReadApproval: true,
        supportsFileChangeApproval: true,
        supportsApplyPatchApproval: false,
        approvalsHaveNativeRequestIds: false,
        approvalCallbacksAreLiveOnly: true,
        approvalsCanOriginateFromSubagents: false,
      },
      planning: {
        emitsPlanUpdated: true,
        emitsTodoList: true,
        emitsProposedPlan: false,
        supportsStructuredQuestions: true,
        planDeltasHaveItemIds: false,
      },
      subagents: {
        supportsSubagents: false,
        exposesSubagentThreadIds: false,
        emitsSubagentLifecycle: false,
        canWaitForSubagents: false,
        canCloseSubagents: false,
        canForkSubagentThread: false,
      },
      context: {
        acceptsSystemContext: false,
        acceptsDeveloperContext: false,
        acceptsSyntheticUserContext: true,
        canGenerateSummaries: true,
        canConsumeHandoffSummaries: true,
        supportsDeltaHandoff: true,
        supportsFullThreadHandoff: true,
        maxRecommendedHandoffChars: null,
      },
      checkpointing: {
        appCanCheckpointFilesystem: true,
        supportsNestedCheckpointScopes: true,
        providerCanRollbackConversation: true,
        providerRollbackReturnsSnapshot: true,
        providerCanReadConversationSnapshot: false,
      },
      identity: {
        nativeThreadIds: "strong",
        nativeTurnIds: "weak",
        nativeItemIds: "weak",
        nativeRequestIds: "weak",
      },
    };

    const decoded = decodeOrchestrationV2ProviderCapabilities(legacyCapabilities);
    expect(decoded.runtimePolicy).toEqual({ enforcement: "client-boundary" });

    const explicit = decodeOrchestrationV2ProviderCapabilities({
      ...legacyCapabilities,
      runtimePolicy: { enforcement: "native" },
    });
    expect(explicit.runtimePolicy).toEqual({ enforcement: "native" });
  });

  it.each(["  indented prompt\n", "\n \t\n"])(
    "preserves workflow prompt and result %j in stored and wire JSON",
    (preview) => {
      const subagent = {
        ...decodeOrchestrationV2Subagent({
          id: "workflow-coordinator",
          threadId: "thread-1",
          runId: "run-1",
          parentNodeId: "node-root-1",
          origin: "provider_native",
          createdBy: "agent",
          driver: "claudeAgent",
          providerInstanceId: "claudeAgent",
          providerThreadId: null,
          childThreadId: null,
          nativeTaskRef: null,
          prompt: "Run workflow",
          title: null,
          model: null,
          status: "running",
          result: null,
          startedAt: now,
          completedAt: null,
          updatedAt: now,
        }),
        workflow: {
          phases: [],
          agents: [
            {
              index: 1,
              label: "Member",
              state: "completed" as const,
              model: "claude-opus-5[1m]",
              effort: "xhigh",
              speed: "standard",
              prompt: preview,
              result: preview,
            },
          ],
        },
      };
      const { workflow, ...coordinator } = subagent;
      const incoming = { ...encodeOrchestrationV2SubagentJson(coordinator), workflow };
      for (const codec of [
        OrchestrationV2SubagentJson,
        Schema.toCodecJson(OrchestrationV2Subagent),
      ]) {
        const encode = Schema.encodeSync(codec);
        const decode = Schema.decodeUnknownSync(codec);
        const json: unknown = JSON.parse(JSON.stringify(encode(subagent)));
        expect(json).toMatchObject({
          workflow: { agents: [{ prompt: preview, result: preview }] },
        });
        expect(decode(json).workflow?.agents[0]).toMatchObject({
          prompt: preview,
          result: preview,
          model: "claude-opus-5[1m]",
          effort: "xhigh",
          speed: "standard",
        });
        expect(decode(incoming).workflow?.agents[0]).toMatchObject({
          prompt: preview,
          result: preview,
          model: "claude-opus-5[1m]",
          effort: "xhigh",
          speed: "standard",
        });
      }
    },
  );

  it.each([" leading.ts", "src/trailing.ts "])(
    "decodes the checkpoint file path %j exactly",
    (path) => {
      expect(
        decodeCheckpointFileSummary({ path, kind: "added", additions: 1, deletions: 0 }).path,
      ).toBe(path);
    },
  );

  it("decodes historical provider-thread JSON without pendingBackgroundTasks as empty roster", () => {
    const providerThread = decodeOrchestrationV2ProviderThreadJson({
      id: "provider-thread-1",
      driver: "claude",
      providerInstanceId: "claudeAgent",
      providerSessionId: "provider-session-1",
      appThreadId: "thread-1",
      ownerNodeId: null,
      nativeThreadRef: {
        driver: "claude",
        nativeId: "native-session-1",
        strength: "strong",
      },
      nativeConversationHeadRef: null,
      status: "idle",
      firstRunOrdinal: 1,
      lastRunOrdinal: 1,
      handoffIds: [],
      forkedFrom: null,
      createdAt: "2026-04-20T00:00:00.000Z",
      updatedAt: "2026-04-20T00:00:00.000Z",
    });

    expect(providerThread.pendingBackgroundTasks).toEqual([]);
    expect(providerThread.contextUsage).toBeNull();
    expect(providerThread.nativeMetadata).toBeNull();

    const runtimeThread = decodeOrchestrationV2ProviderThread({
      id: "provider-thread-2",
      driver: "claude",
      providerInstanceId: "claudeAgent",
      providerSessionId: null,
      appThreadId: "thread-2",
      ownerNodeId: null,
      nativeThreadRef: null,
      nativeConversationHeadRef: null,
      status: "idle",
      firstRunOrdinal: null,
      lastRunOrdinal: null,
      handoffIds: [],
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
    });
    expect(runtimeThread.pendingBackgroundTasks).toEqual([]);
    expect(runtimeThread.contextUsage).toBeNull();
    expect(runtimeThread.nativeMetadata).toBeNull();
  });
});

describe("thread open stats", () => {
  it("reads a thread whose open stats this build cannot read, without them", () => {
    const shell = {
      id: "thread-test",
      projectId: "project-test",
      title: "Thread",
      providerInstanceId: "codex",
      modelSelection: { instanceId: "codex", model: "gpt-5.4" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { rootThreadId: "thread-test", parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
      createdBy: "user",
      creationSource: "mobile",
      latestRunId: null,
      activeRunId: null,
      status: "idle",
      pendingRuntimeRequest: null,
      latestVisibleMessage: null,
      latestUserMessageAt: null,
      hasActionableProposedPlan: false,
      itemCount: 0,
      visibleItemCount: 0,
      createdAt: "2026-10-01T00:00:00.000Z",
      updatedAt: "2026-10-01T00:00:00.000Z",
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      deletedAt: null,
    };
    const decode = Schema.decodeUnknownSync(OrchestrationV2ThreadShellJson);
    const opens = { openedAt: 1, score: 1, picks: [{ query: "upl", at: 1 }] };
    expect(decode({ ...shell, opens }).opens).toEqual(opens);
    expect(decode({ ...shell, opens: { openedAt: "2026-10-01", score: 1 } }).opens).toBeNull();
  });
});

describe("thread tool overrides", () => {
  const decodeCommand = Schema.decodeUnknownSync(OrchestrationV2Command);

  it("reads a thread shell written before tool overrides, and fills an absent MCP list", () => {
    const decode = Schema.decodeUnknownSync(OrchestrationV2ThreadShellJson);
    const shell = {
      id: "thread-test",
      projectId: "project-test",
      title: "Thread",
      providerInstanceId: "claudeAgent",
      modelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { rootThreadId: "thread-test", parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
      createdBy: "user",
      creationSource: "web",
      latestRunId: null,
      activeRunId: null,
      status: "idle",
      pendingRuntimeRequest: null,
      latestVisibleMessage: null,
      latestUserMessageAt: null,
      hasActionableProposedPlan: false,
      itemCount: 0,
      visibleItemCount: 0,
      createdAt: "2026-10-01T00:00:00.000Z",
      updatedAt: "2026-10-01T00:00:00.000Z",
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      deletedAt: null,
    };
    expect(decode(shell).toolOverrides).toBeUndefined();
    expect(
      decode({
        ...shell,
        toolOverrides: { enabledBuiltinTools: ["ScheduleWakeup"], claudeAiConnectors: true },
      }).toolOverrides,
    ).toEqual({
      enabledBuiltinTools: ["ScheduleWakeup"],
      claudeAiConnectors: "on",
      omittedMcpServers: [],
    });
  });

  it("reads an earlier build's connectors boolean with its old meaning", () => {
    const decode = Schema.decodeUnknownSync(ThreadToolOverrides);
    const connectors = (stored: Record<string, unknown>) =>
      decode({ enabledBuiltinTools: [], ...stored }).claudeAiConnectors;
    // True forced the connectors on; false and an absent key meant nothing was forced.
    expect(connectors({ claudeAiConnectors: true })).toBe("on");
    expect(connectors({ claudeAiConnectors: false })).toBe("default");
    expect(connectors({})).toBe("default");
    // A row from before servers could be on request follows the instance's on-request default.
    expect(decode({ enabledBuiltinTools: [] }).onRequestMcpServers).toBeUndefined();
    for (const value of ["default", "on", "off"]) {
      expect(connectors({ claudeAiConnectors: value })).toBe(value);
    }
    expect(() => connectors({ claudeAiConnectors: "inherit" })).toThrow();
  });

  it("lists on-request servers from the thread or the default, never ones switched off", () => {
    const overrides = (stored: Partial<ThreadToolOverrides>): ThreadToolOverrides => ({
      enabledBuiltinTools: [],
      claudeAiConnectors: "default",
      omittedMcpServers: [],
      ...stored,
    });
    expect(onRequestMcpServerNames(["linear", "datadog", "weave"], undefined)).toEqual([
      "datadog",
      "linear",
    ]);
    // A thread's own list, even an empty one, replaces the default.
    expect(onRequestMcpServerNames(["datadog"], overrides({ onRequestMcpServers: [] }))).toEqual(
      [],
    );
    expect(
      onRequestMcpServerNames(
        ["datadog"],
        overrides({ onRequestMcpServers: ["sentry", "linear"], omittedMcpServers: ["sentry"] }),
      ),
    ).toEqual(["linear"]);
    expect(parseMcpServerNameList(" datadog, linear\nlinear ,")).toEqual(["datadog", "linear"]);
    // Spaces inside a claude.ai connector name stay intact instead of splitting into bogus names.
    expect(parseMcpServerNameList(" claude.ai Linear, datadog\nclaude.ai Linear ,")).toEqual([
      "claude.ai Linear",
      "datadog",
    ]);
  });

  it("refuses a write that names ToolSearch, Skill or an unknown tool", () => {
    for (const tool of ["ToolSearch", "Skill", "Bash", "SendMesage"]) {
      const toolOverrides = { enabledBuiltinTools: [tool, "Task"], claudeAiConnectors: "on" };
      expect(() =>
        decodeCommand({
          type: "thread.tool-overrides.set",
          commandId: "command-test",
          threadId: "thread-test",
          toolOverrides,
        }),
      ).toThrow();
      // The RPC input fails before the request reaches the thread, so its saved overrides stay.
      expect(() =>
        decodeSetToolOverridesInput({ threadId: "thread-test", toolOverrides }),
      ).toThrow();
    }
    expect(
      decodeSetToolOverridesInput({
        threadId: "thread-test",
        toolOverrides: {
          enabledBuiltinTools: ["Task"],
          enabledLaterBuiltinTools: ["SendMessage"],
          claudeAiConnectors: "on",
        },
      }).toolOverrides.enabledBuiltinTools,
    ).toEqual(["Task", "SendMessage"]);
  });

  it("stores later tools where builds that predate them still read the thread", () => {
    const overrides = {
      enabledBuiltinTools: ["Task", "SendMessage", "AskUserQuestion"],
      claudeAiConnectors: "on",
      omittedMcpServers: [],
      onRequestMcpServers: ["datadog"],
      mcpServers: { docs: false },
      skills: { review: true },
    } as const;
    const encoded = encodeToolOverrides(overrides);
    expect(encoded).toEqual({
      enabledBuiltinTools: ["Task"],
      enabledLaterBuiltinTools: ["SendMessage", "AskUserQuestion"],
      claudeAiConnectors: "on",
      omittedMcpServers: [],
      onRequestMcpServers: ["datadog"],
      mcpServers: { docs: false },
      skills: { review: true },
    });
    expect(decodeFirstBuildToolOverrides(encoded)).toEqual({
      enabledBuiltinTools: ["Task"],
      claudeAiConnectors: "on",
    });
    expect(decodeToolOverrides(encoded)).toEqual(overrides);
    expect(
      decodeSetToolOverridesInput({ threadId: "thread-test", toolOverrides: encoded })
        .toolOverrides,
    ).toEqual(overrides);
  });

  it("drops tool names a newer build stored that this build does not know", () => {
    expect(
      decodeToolOverrides({
        enabledBuiltinTools: ["Workflow", "FutureTool"],
        enabledLaterBuiltinTools: ["ListAgents", "AnotherFutureTool"],
        claudeAiConnectors: "default",
      }).enabledBuiltinTools,
    ).toEqual(["Workflow", "ListAgents"]);
  });
});

describe("background work kinds from older or newer servers", () => {
  const storedNotification = (source: unknown) => ({
    id: "notification",
    threadId: "parent",
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed",
    title: null,
    startedAt: null,
    completedAt: null,
    updatedAt: "2026-09-09T00:00:00.000Z",
    type: "notification",
    outcome: "completed",
    summary: "Background activity updated",
    source,
  });

  it("decodes notification sources stored before specific kinds existed", () => {
    const sourceOf = (source: unknown) => {
      const item = decodeOrchestrationV2TurnItemJson(storedNotification(source));
      return item.type === "notification" ? item.source : undefined;
    };
    expect(
      sourceOf({ kind: "background_task", nativeRef: { driver: "claude", nativeId: "task-1" } }),
    ).toEqual({ kind: "background_task" });
    expect(sourceOf({ kind: "background_command" })).toEqual({ kind: "command" });
    expect(sourceOf({ kind: "monitor" })).toEqual({ kind: "monitor" });
  });

  it("sends and stores sources that clients from before specific kinds still decode", () => {
    const PreSpecificKindsNotification = Schema.Struct({
      type: Schema.Literal("notification"),
      source: Schema.Union([
        Schema.Struct({ kind: Schema.Literal("delegated_task"), taskIds: Schema.Array(NodeId) }),
        Schema.Struct({
          kind: Schema.Literals(["background_task", "background_command", "monitor"]),
          nativeRef: Schema.optional(Schema.Unknown),
        }),
      ]),
      outcome: Schema.Literals(["completed", "failed", "cancelled", "updated", "unknown"]),
      summary: Schema.String,
      detail: Schema.optional(Schema.String),
    });
    const decodePreSpecificKinds = Schema.decodeUnknownSync(PreSpecificKindsNotification);
    const sendOverWire = Schema.encodeSync(Schema.toCodecJson(OrchestrationV2TurnItem));
    const cases = [
      [{ kind: "subagent", childThreadId: "child" }, { kind: "background_task" }],
      [{ kind: "subagent" }, { kind: "background_task" }],
      [{ kind: "command" }, { kind: "background_command" }],
      [{ kind: "monitor" }, { kind: "monitor" }],
      [{ kind: "background_task" }, { kind: "background_task" }],
      [
        { kind: "delegated_task", taskIds: ["task-1"], childThreadId: "child" },
        { kind: "delegated_task", taskIds: ["task-1"] },
      ],
    ] as const;
    for (const [source, preSpecificKindsSource] of cases) {
      const item = decodeOrchestrationV2TurnItemJson(storedNotification(source));
      for (const encoded of [encodeOrchestrationV2TurnItemJson(item), sendOverWire(item)]) {
        expect(decodePreSpecificKinds(encoded).source).toEqual(preSpecificKindsSource);
        expect(decodeOrchestrationV2TurnItemJson(encoded)).toEqual(item);
      }
      expect(item).toMatchObject({ source });
    }
  });

  it("decodes a notification source kind from a newer server as generic background work", () => {
    const item = decodeOrchestrationV2TurnItemJson(
      storedNotification({ kind: "workflow", workflowId: "wf-1" }),
    );
    expect(item).toMatchObject({ type: "notification", source: { kind: "background_task" } });
  });

  it("decodes rosters stored before kinds existed, and kinds from a newer server, as generic tasks", () => {
    const providerThread = decodeOrchestrationV2ProviderThreadJson({
      id: "provider-thread-1",
      driver: "claude",
      providerInstanceId: "claudeAgent",
      providerSessionId: null,
      appThreadId: "thread-1",
      ownerNodeId: null,
      nativeThreadRef: null,
      nativeConversationHeadRef: null,
      status: "idle",
      firstRunOrdinal: 1,
      lastRunOrdinal: 1,
      handoffIds: [],
      forkedFrom: null,
      createdAt: "2026-04-20T00:00:00.000Z",
      updatedAt: "2026-04-20T00:00:00.000Z",
      pendingBackgroundTasks: [
        { taskId: "bg-1", description: "Background sleep", taskType: "local_bash" },
        { taskId: "bg-2" },
        { taskId: "bg-3", description: "Nightly", kind: "workflow", schedule: "0 3 * * *" },
        { taskId: "bg-4", description: "npm test", kind: "command" },
        { taskId: "bg-5", kind: "subagent", childThreadId: "thread-child" },
        { taskId: "bg-6", kind: "subagent", providerInstanceId: "claudeAgent" },
        { taskId: "bg-7", kind: "command", awaited: false },
      ],
    });
    expect(providerThread.pendingBackgroundTasks).toEqual([
      { taskId: "bg-1", description: "Background sleep", kind: "background_task" },
      { taskId: "bg-2", kind: "background_task" },
      { taskId: "bg-3", description: "Nightly", kind: "background_task" },
      { taskId: "bg-4", description: "npm test", kind: "command" },
      { taskId: "bg-5", kind: "subagent", childThreadId: "thread-child" },
      { taskId: "bg-6", kind: "subagent", providerInstanceId: "claudeAgent" },
      { taskId: "bg-7", kind: "command", awaited: false },
    ]);
    const encoded = encodeOrchestrationV2ProviderThreadJson(providerThread).pendingBackgroundTasks;
    expect(encoded).toEqual(providerThread.pendingBackgroundTasks);
    const decodePreKindsRoster = Schema.decodeUnknownSync(
      Schema.Array(
        Schema.Struct({
          taskId: TrimmedNonEmptyString,
          description: Schema.optional(TrimmedNonEmptyString),
          taskType: Schema.optional(TrimmedNonEmptyString),
        }),
      ),
    );
    expect(decodePreKindsRoster(encoded).map((task) => task.taskId)).toEqual([
      "bg-1",
      "bg-2",
      "bg-3",
      "bg-4",
      "bg-5",
      "bg-6",
      "bg-7",
    ]);
    expect(() =>
      decodeOrchestrationV2ProviderThreadJson({
        ...encodeOrchestrationV2ProviderThreadJson(providerThread),
        pendingBackgroundTasks: [{ taskId: "", kind: "command" }],
      }),
    ).toThrow();
  });
});

describe("latestProviderTurnForAttempt", () => {
  it("returns the attempt's highest-ordinal turn, as a Codex goal run spans several", () => {
    const turns = [
      { id: "first", runAttemptId: RunAttemptId.make("goal-attempt"), ordinal: 3 },
      { id: "other", runAttemptId: RunAttemptId.make("other-attempt"), ordinal: 9 },
      { id: "last", runAttemptId: RunAttemptId.make("goal-attempt"), ordinal: 5 },
      { id: "subagent", runAttemptId: null, ordinal: 7 },
    ];
    expect(latestProviderTurnForAttempt(turns, RunAttemptId.make("goal-attempt"))?.id).toBe("last");
    expect(latestProviderTurnForAttempt(turns, null)).toBeUndefined();
  });
});

describe("older client payloads", () => {
  const decodeDispatchCommand = Schema.decodeUnknownSync(
    OrchestrationV2RpcSchemas.dispatchCommand.input,
  );
  const decodeLaunchThread = Schema.decodeUnknownSync(OrchestrationV2RpcSchemas.launchThread.input);

  it("decodes message.dispatch without origin as a user turn and keeps explicit origins", () => {
    const olderPayload = {
      type: "message.dispatch",
      commandId: "command-1",
      threadId: "thread-1",
      messageId: "message-1",
      text: "hello",
      attachments: [],
      createdBy: "user",
      creationSource: "mobile",
      dispatchMode: { type: "start_immediately" },
    };

    expect(decodeDispatchCommand(olderPayload)).toMatchObject({ origin: { kind: "user" } });
    // The linked-sender field rides alongside the defaulted origin.
    const linkedSender = { environmentId: "env-linked", threadId: "thread-lead", title: "Lead" };
    expect(decodeDispatchCommand({ ...olderPayload, linkedSender })).toMatchObject({
      origin: { kind: "user" },
      linkedSender,
    });
    expect(
      decodeDispatchCommand({ ...olderPayload, origin: { kind: "wake", detail: "check" } }),
    ).toMatchObject({ origin: { kind: "wake", detail: "check" } });
    expect(
      decodeDispatchCommand({
        ...olderPayload,
        origin: { kind: "wake", detail: "check", awaitedThreadId: "thread:awaited" },
      }),
    ).toMatchObject({
      origin: { kind: "wake", detail: "check", awaitedThreadId: "thread:awaited" },
    });
  });

  it("accepts archive requests and reserves transfer receipts for the server", () => {
    const archive = { type: "thread.archive", commandId: "archive-1", threadId: "thread-1" };
    expect(decodeDispatchCommand(archive)).toEqual(archive);
    expect(() =>
      decodeDispatchCommand({
        ...archive,
        handoff: {
          snapshotSequence: 1,
          target: {
            environmentId: "env-peer",
            threadId: "thread-peer",
            title: "Continued thread",
            environmentLabel: "Peer",
          },
        },
      }),
    ).toThrow(/Thread transfer receipts are set by the server/);
  });

  it("decodes launchThread's initialMessage without origin as a user turn", () => {
    const decoded = decodeLaunchThread({
      commandId: "command-1",
      projectId: "project-1",
      title: "Title",
      modelSelection: { instanceId: "codex", model: "gpt-5" },
      runtimeMode: "full-access",
      interactionMode: "default",
      workspaceStrategy: { type: "root" },
      initialMessage: { text: "hello", attachments: [] },
    });

    expect(decoded.initialMessage?.origin).toEqual({ kind: "user" });
  });
});

describe("context carry", () => {
  const decodeDispatchCommand = Schema.decodeUnknownSync(
    OrchestrationV2RpcSchemas.dispatchCommand.input,
  );
  const dispatch = {
    type: "message.dispatch",
    commandId: "command-1",
    threadId: "thread-1",
    messageId: "message-1",
    text: "hello",
    attachments: [],
    createdBy: "user",
    creationSource: "web",
    dispatchMode: { type: "start_immediately" },
  };

  it("decodes each carry on a send, leaves an absent one unset, and rejects a recent carry without a size", () => {
    const carryOf = (payload: object) => {
      const command = decodeDispatchCommand(payload);
      return command.type === "message.dispatch" ? command.contextCarry : "other";
    };
    expect(carryOf(dispatch)).toBeUndefined();
    for (const contextCarry of [
      { mode: "whole" },
      { mode: "messages" },
      { mode: "summary" },
      { mode: "recent", tokens: 64_000 },
    ]) {
      expect(carryOf({ ...dispatch, contextCarry })).toEqual(contextCarry);
    }
    for (const contextCarry of [
      { mode: "recent" },
      { mode: "recent", tokens: 0 },
      { mode: "everything" },
    ]) {
      expect(() => carryOf({ ...dispatch, contextCarry })).toThrow();
    }
  });

  it("reads handoff items with and without a carry block", () => {
    const handoffItem = {
      id: "handoff-item",
      threadId: "thread-1",
      runId: "run-1",
      nodeId: null,
      providerThreadId: "provider-thread-2",
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 99,
      status: "completed",
      title: "Provider handoff",
      startedAt: DateTime.formatIso(now),
      completedAt: DateTime.formatIso(now),
      updatedAt: DateTime.formatIso(now),
      type: "handoff",
      contextHandoffId: "handoff-1",
      fromProviderThreadIds: ["provider-thread-1"],
      toProviderThreadId: "provider-thread-2",
      fromProviderInstanceIds: ["codex"],
      toProviderInstanceId: "claudeAgent",
      strategy: "full_thread_summary",
    };
    const older = decodeOrchestrationV2TurnItemJson(handoffItem);
    expect(older.type === "handoff" ? older.carry : "other").toBeUndefined();

    const carry = {
      mode: "recent",
      recentTokens: 32_000,
      coveredItems: 214,
      omittedItems: 156,
      omittedToolItems: 120,
      estimatedTokens: 31_400,
    };
    const item = decodeOrchestrationV2TurnItemJson({ ...handoffItem, carry });
    expect(item).toMatchObject({ type: "handoff", carry });
    expect(encodeOrchestrationV2TurnItemJson(item)).toMatchObject({ carry });
    expect(() =>
      decodeOrchestrationV2TurnItemJson({
        ...handoffItem,
        carry: { mode: "whole", coveredItems: 214, fellBack: false },
      }),
    ).toThrow();
  });
});

const decodeProviderTurn = Schema.decodeUnknownSync(OrchestrationV2ProviderTurn);
const encodeProviderTurn = Schema.encodeSync(OrchestrationV2ProviderTurn);
const { contextBreakdown: _added, ...olderProviderTurnFields } = OrchestrationV2ProviderTurn.fields;
const decodeOlderClientProviderTurn = Schema.decodeUnknownSync(
  Schema.Struct(olderProviderTurnFields),
);

describe("OrchestrationV2ProviderTurn context breakdown", () => {
  const storedTurn = {
    id: "provider-turn-1",
    providerThreadId: "provider-thread-1",
    nodeId: "node-1",
    runAttemptId: null,
    nativeTurnRef: null,
    ordinal: 1,
    status: "completed",
    startedAt: null,
    completedAt: null,
  };
  const breakdown = {
    measuredAt: "2026-12-11T00:00:00.000Z",
    totalTokens: 35_272,
    windowTokens: 950_000,
    autoCompactEnabled: true,
    autoCompactThreshold: 917_000,
    categories: {
      systemPrompt: 141,
      tools: 3_409,
      mcp: 7_314,
      instructions: 4_963,
      skills: 7_438,
      agents: 69,
      conversation: 11_938,
      other: 0,
    },
    deferredTokens: 35_857,
    mcpServers: [
      {
        name: "claude.ai Metrics",
        connector: true,
        tokens: 0,
        deferredTokens: 17_875,
        tools: 1,
        loadedTools: 0,
      },
    ],
    toolSearch: { enabled: false, reason: "standard_mode" },
  };

  it("decodes a turn stored before turns carried a breakdown", () => {
    const turn = decodeProviderTurn(storedTurn);
    expect(turn.contextBreakdown).toBeUndefined();
  });

  it("round-trips a measured breakdown", () => {
    const turn = decodeProviderTurn({ ...storedTurn, contextBreakdown: breakdown });
    expect(encodeProviderTurn(turn).contextBreakdown).toEqual(breakdown);
  });

  it("lets a client built before the field decode a turn that carries it", () => {
    const turn = decodeOlderClientProviderTurn({
      ...storedTurn,
      contextBreakdown: breakdown,
    });
    expect(turn.ordinal).toBe(1);
    expect("contextBreakdown" in turn).toBe(false);
  });
});

describe("provider switch preview sources", () => {
  const decodePreview = Schema.decodeUnknownSync(OrchestrationV2ProviderSwitchPreview);
  const preview = {
    planId: "plan-a",
    route: "inline",
    carry: { mode: "whole", coveredItems: 3, omittedItems: 1 },
    historyBudgetTokens: 1000,
    inlineLimitApplied: false,
    coverage: {
      carriedMessages: 2,
      carriedToolItems: 0,
      omittedMessages: 1,
      omittedToolItems: 0,
      unavailableItems: 0,
    },
  };
  const source = (index: number) => ({
    threadId: "thread-1",
    itemId: `item-${index}`,
    kind: "user_message",
    disposition: index % 2 === 0 ? "carried" : "omitted",
  });

  it("reads a preview from a server that sends no sources", () => {
    expect("sources" in decodePreview(preview)).toBe(false);
  });

  it("reads up to the sampled maximum and refuses more or tool output", () => {
    const twelve = Array.from({ length: 12 }, (_, index) => source(index));
    expect(decodePreview({ ...preview, sources: twelve }).sources).toHaveLength(12);
    expect(() => decodePreview({ ...preview, sources: [...twelve, source(12)] })).toThrow();
    expect(() =>
      decodePreview({ ...preview, sources: [{ ...source(0), kind: "command_execution" }] }),
    ).toThrow();
  });
});

it("accepts Git object IDs as workspace revision metadata", () => {
  const isTarget = Schema.is(DiffCommentTarget);
  const target = (commitSha: string) => ({
    type: "workspace",
    scope: "workspace",
    revision: { commitSha },
  });
  expect(isTarget(target("a".repeat(40)))).toBe(true);
  expect(isTarget(target("B".repeat(64)))).toBe(true);
  expect(isTarget(target("abc123"))).toBe(false);
  expect(isTarget(target("z".repeat(40)))).toBe(false);
  expect(isTarget(target("a".repeat(40) + "\n"))).toBe(false);
});

const decodeLinkedMessage = Schema.decodeUnknownSync(ThreadHandoffLinkedMessage);
/** What a server without the sender field decodes. */
const decodeOlderMessage = Schema.decodeUnknownSync(ThreadHandoffMessage);

describe("ThreadHandoffLinkedMessage", () => {
  const message = { role: "user", text: "Ship it", createdAt: "2026-01-01T00:00:00.000Z" };
  const origin = { kind: "system", event: "review answer" };

  it("adds a sender that older servers ignore and newer kinds of which it survives", () => {
    expect(decodeLinkedMessage({ ...message, origin })).toEqual({ ...message, origin });
    expect(decodeLinkedMessage(message)).toEqual(message);
    expect(
      decodeLinkedMessage({ ...message, origin: { kind: "a later kind" } }).origin,
    ).toBeUndefined();
    expect(decodeOlderMessage({ ...message, origin })).toEqual(message);
  });
});
