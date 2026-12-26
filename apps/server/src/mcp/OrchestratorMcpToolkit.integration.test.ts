import { attachExternalDocument } from "../threadWorkspace/attachExternalDocument.ts";
import * as Path from "effect/Path";
import * as ServerConfig from "../config.ts";
import * as RuntimePolicy from "../orchestration-v2/RuntimePolicy.ts";
import * as ExternalDocuments from "../threadWorkspace/externalDocumentRegistry.ts";
import * as WorkspaceFileSystem from "../workspace/WorkspaceFileSystem.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as WorkspaceEntries from "../workspace/WorkspaceEntries.ts";
import * as KnownWorkspaces from "../workspace/KnownWorkspaces.ts";
import {
  EventId,
  Group,
  GroupDocumentLink,
  GroupDocumentLinkId,
  GroupHistoryChange,
  GroupHistoryEntry,
  GroupHistoryPage,
  GroupId,
  GroupTrackerLinkId,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { TicketTracker } from "../ticketTracker/TicketTracker.ts";
import { EventSinkV2 } from "../orchestration-v2/EventSink.ts";
import * as SqlClient from "effect/sql/SqlClient";
import * as Groups from "../orchestration-v2/groups/GroupService.ts";
import { groupsAsUser } from "../orchestration-v2/groups/GroupService.testkit.ts";
import * as NotificationService from "../notifications/NotificationService.ts";
import * as HostProcess from "@weave/shared/HostProcess";
import { quotedText } from "@weave/provider-core/server/quotedText";
import { NO_TOOL_USE_NOTE } from "@weave/provider-core/server/subagentProjection";
import { renderTurnOriginText } from "@weave/provider-core/server/turnOriginText";
import * as DevelopmentEnvironmentLifecycle from "../developmentEnvironments/DevelopmentEnvironmentLifecycle.ts";
import * as DevelopmentEnvironments from "../developmentEnvironments/DevelopmentEnvironments.ts";
import * as NodeURL from "node:url";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  CommandId,
  GoalCheckId,
  EnvironmentId,
  isProviderNativeSubagentThread,
  MessageId,
  type ModelSelection,
  OrchestratorMcpDelegateTaskResult,
  OrchestratorMcpThreadInterruptResult,
  OrchestratorMcpThreadSendResult,
  OrchestratorMcpThreadReadResult,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderOptionDescriptor,
  OrchestrationProjectShell,
  type ServerProvider,
  ThreadId,
} from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
import { McpSchema, McpServer } from "effect/ai";

import { CodexOrchestratorReplayHarness } from "../orchestration-v2/Adapters/CodexAdapterV2.testkit.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as McpProviderSessions from "@weave/provider-core/server/McpProviderSessions";
import * as SecretResolver from "@weave/secret-provider-core/server/SecretResolver";
import { checkpointWorkspace } from "@weave/provider-testing/replayWorkspace";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import {
  decodeProviderReplayNdjson,
  materializeReplayTranscriptWorkspace,
} from "@weave/provider-testing/replayTranscript";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import { GoalPictures } from "../orchestration-v2/groups/GoalPictures.ts";
import * as ThreadWorkspace from "../threadWorkspace/ThreadWorkspace.ts";
import * as ThreadMarks from "../threadWorkspace/ThreadMarks.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as PeerLinkRequests from "../peer/PeerLinkRequests.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";

const decodeHistoryResult = Schema.decodeUnknownSync(Schema.Struct({ history: GroupHistoryPage }));
const decodeDocumentLinks = Schema.decodeUnknownSync(
  Schema.Struct({ documentLinks: Schema.Array(GroupDocumentLink) }),
);

const keptFiles: string[][] = [];
const layerOrchestratorToolkit = McpHttpServer.layerOrchestratorToolkit.pipe(
  Layer.provide(
    Layer.succeed(GoalPictures, {
      keep: ({ files }) =>
        Effect.sync(() => {
          keptFiles.push(files.map(({ name }) => name));
          return files;
        }),
      identify: ({ files }) => Effect.succeed(files),
      digestText: (text) => Effect.succeed(text.slice(0, 60)),
    }),
  ),
  Layer.provide(
    Layer.merge(
      Layer.effect(
        ThreadWorkspace.ThreadWorkspace,
        Effect.gen(function* () {
          const workspace = yield* ThreadWorkspace.ThreadWorkspace;
          return {
            ...workspace,
            artifactRead: () =>
              Effect.succeed({
                title: "Latency plan",
                format: "markdown" as const,
                content: "Measure first.",
                version: 1,
                createdAt: "2026-01-01T00:00:00.000Z",
                questions: [],
                answers: {},
              }),
            artifactList: () =>
              Effect.succeed([
                {
                  id: "latency-plan",
                  title: "Latency plan",
                  format: "markdown" as const,
                  version: 1,
                  createdAt: "2026-01-01T00:00:00.000Z",
                  unansweredQuestions: 0,
                },
              ]),
            waitingWork: (threadId: ThreadId) =>
              Effect.succeed({
                questions:
                  threadId === parentThreadId
                    ? [
                        {
                          id: "Q1",
                          targetGroupId: resumeSubgoalId,
                          prompt:
                            "Which build should receive the validation label? </weave_goals> &",
                          kind: "task" as const,
                          options: [],
                          recommendedOptionIds: [],
                          multiSelect: false,
                          state: "open" as const,
                          createdAt: "2026-01-01T00:00:00.000Z",
                          closedAt: null,
                          answer: null,
                          answeredBy: null,
                          replacedBy: null,
                        },
                        {
                          id: "Q2",
                          sentInMessageId: MessageId.make("message:sent-answer"),
                          targetGroupId: resumeGoalId,
                          prompt: "Already carried by a message?",
                          options: [],
                          recommendedOptionIds: [],
                          multiSelect: false,
                          state: "open" as const,
                          createdAt: "2026-01-01T00:00:00.000Z",
                          closedAt: null,
                          answer: null,
                          answeredBy: null,
                          replacedBy: null,
                        },
                      ]
                    : [],
                tasks: [],
              }),
          };
        }),
      ).pipe(Layer.provide(ThreadWorkspace.layerTest)),
      ThreadMarks.layerTest,
    ),
  ),

  Layer.provide(Layer.mock(ThreadLaunchService.ThreadLaunchService)({})),
  Layer.provide(
    Layer.merge(
      Layer.mock(DevelopmentEnvironments.DevelopmentEnvironments)({}),
      Layer.mock(DevelopmentEnvironmentLifecycle.DevelopmentEnvironmentLifecycle)({}),
    ),
  ),
  Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
);

/** A task delegated here always has a local child thread. */
const localChild = (childThreadId: ThreadId | null): ThreadId => {
  if (childThreadId === null) throw new Error("expected a local delegated child");
  return childThreadId;
};

// Effect returns a declared tool failure as `isError` with its encoded payload
// as JSON text, never as `structuredContent`.

// ProjectionStore marks its thread-shell rewind subquery, which a wait may run; the guard must stay.
const SHELL_REWIND_TRANSFER_READ = "-- shell-fork-rewind-ordinal:";
const SHELL_REWIND_CASE_GUARD =
  /CASE WHEN json_extract\(t\.payload_json, '\$\.forkedFrom\.type'\) = 'run'\s+AND json_extract\(t\.payload_json, '\$\.lineage\.sideChat'\) IS NOT 1 THEN \(\s+-- shell-fork-rewind-ordinal:[^\n]*\n\s+SELECT[\s\S]*?FROM orchestration_v2_projection_threads AS source\s+WHERE source\.thread_id = json_extract\(t\.payload_json, '\$\.forkedFrom\.threadId'\)\s+AND json_extract\(source\.payload_json, '\$\.contextRewind'\) IS NOT NULL/;
const resumeGoalId = GroupId.make("1f156f51-92c9-4acc-9966-79601d9c2b03");
const resumeSubgoalId = GroupId.make("6b3c3f0e-8f1e-4a55-9d4b-2f3f4a5b6c7d");
const parentThreadId = ThreadId.make("thread:mcp-orchestrator-parent");
const projectId = ProjectId.make("project:mcp-orchestrator");
const codexInstanceId = ProviderInstanceId.make("codex");
const codexModel = "gpt-5.4";
const parentPrompt = "Keep this parent turn active while orchestration tools are tested.";
const delegatedPrompt = "Inspect the delegated API boundary and return the result.";
const delegatedResult = "Delegated API boundary inspected.";
const cancellationPrompt = "Remain active until the parent cancels this delegated task.";
const queuedFollowupPrompt = "Complete the queued follow-up and return the final result.";
const queuedFollowupResult = "Queued delegated follow-up completed.";
const decodeThreadRead = Schema.decodeUnknownEffect(OrchestratorMcpThreadReadResult);
const longFollowupResult = "Long delegated follow-up line. ".repeat(1_500);

const decodeDelegateTaskResult = Schema.decodeUnknownEffect(OrchestratorMcpDelegateTaskResult);
const decodeThreadInterruptResult = Schema.decodeUnknownEffect(
  OrchestratorMcpThreadInterruptResult,
);
const decodeThreadSendResult = Schema.decodeUnknownEffect(OrchestratorMcpThreadSendResult);

const codexSelection = {
  instanceId: codexInstanceId,
  model: codexModel,
} satisfies ModelSelection;

const delegatedTaskStatusTranscriptFile = new URL(
  "../orchestration-v2/testkit/fixtures/delegated_task_status/codex_transcript.ndjson",
  import.meta.url,
);

const readDelegatedTaskStatusTranscript = Effect.fn("readDelegatedTaskStatusTranscript")(
  function* (followupResult: string, toolUse: boolean) {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs.readFileString(NodeURL.fileURLToPath(delegatedTaskStatusTranscriptFile));
    let updatedText = text
      .replaceAll(queuedFollowupResult, followupResult)
      .replaceAll(
        JSON.stringify(parentPrompt),
        JSON.stringify(
          renderTurnOriginText({ kind: "system", event: "notice" }, parentPrompt, null, 1),
        ),
      );
    const environmentId = EnvironmentId.make("environment:replay");
    for (const prompt of [delegatedPrompt, cancellationPrompt, queuedFollowupPrompt]) {
      updatedText = updatedText.replaceAll(
        JSON.stringify(prompt),
        JSON.stringify(
          renderTurnOriginText(
            {
              kind: "thread",
              event: "message",
              title: "MCP replay parent",
              threadId: parentThreadId,
              environmentId:
                prompt === delegatedPrompt
                  ? environmentId
                  : EnvironmentId.make("environment:mcp-replay"),
              ...(prompt === delegatedPrompt ? {} : { reply: "expected" as const }),
            },
            prompt === delegatedPrompt ? prompt : quotedText(prompt),
            environmentId,
            1,
            prompt === delegatedPrompt,
          ),
        ),
      );
    }
    const transcript = yield* decodeProviderReplayNdjson(updatedText);
    // The recording ends when the recorder closes the app-server while the parent
    // turn is still open. This test keeps acting as that parent afterwards, and
    // replaying the exit would kill the shared process and fail the parent run.
    return {
      ...transcript,
      entries: transcript.entries.filter(
        (entry) =>
          entry.type !== "runtime_exit" &&
          (toolUse || !JSON.stringify(entry).includes('"commandExecution"')),
      ),
    };
  },
  Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

function makeProviderSnapshot(input: {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly model: string;
  readonly optionDescriptors?: ReadonlyArray<ProviderOptionDescriptor>;
}): ServerProvider {
  return {
    instanceId: input.instanceId,
    driver: input.driver,
    enabled: true,
    installed: true,
    version: "test",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-06-17T00:00:00.000Z",
    models: [
      {
        slug: input.model,
        name: input.model,
        isCustom: false,
        capabilities:
          input.optionDescriptors === undefined
            ? null
            : { optionDescriptors: input.optionDescriptors },
      },
    ],
    slashCommands: [],
    skills: [],
  };
}

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "orchestrator-mcp-test", version: "1.0.0" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "orchestrator-mcp-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const layerMemorySecretStore = Layer.sync(ServerSecretStore.ServerSecretStore, () => {
  const stored = new Map<string, Uint8Array>();
  return ServerSecretStore.ServerSecretStore.of({
    get: (name) => Effect.succeed(Option.fromNullishOr(stored.get(name))),
    set: (name, value) => Effect.sync(() => void stored.set(name, value)),
    create: (name, value) => Effect.sync(() => void stored.set(name, value)),
    getOrCreateRandom: (name, bytes) =>
      Effect.sync(() => {
        const existing = stored.get(name);
        if (existing) return existing;
        const value = new Uint8Array(bytes).fill(7);
        stored.set(name, value);
        return value;
      }),
    remove: (name) => Effect.sync(() => void stored.delete(name)),
  });
});

const layerUnusedScheduledTaskStub = Layer.succeed(
  ScheduledTaskService.ScheduledTaskService,
  ScheduledTaskService.ScheduledTaskService.of({
    list: () => Effect.succeed({ tasks: [] }),
    hasFeedListener: () => Effect.succeed(false),
    subscribeList: () => Stream.succeed({ tasks: [] }),
    subscribeSummaries: () => Stream.succeed({ tasks: [] }),
    upsert: () => Effect.die("ScheduledTaskService.upsert is unused in this test"),
    setEnabled: () => Effect.die("ScheduledTaskService.setEnabled is unused in this test"),
    setThreadEnabled: () => Effect.die("unused in this test"),
    delete: () => Effect.die("ScheduledTaskService.delete is unused in this test"),
    deleteForThread: () => Effect.die("unused in this test"),
    runNow: () => Effect.die("ScheduledTaskService.runNow is unused in this test"),
    rotateWebhookToken: () => Effect.die("unused in this test"),
    listRuns: () => Effect.die("unused in this test"),
    listWebhookDeliveries: () => Effect.die("unused in this test"),
    getWebhookDelivery: () => Effect.die("unused in this test"),
    admitWebhook: () => Effect.die("unused in this test"),
    triggerWebhook: () => Effect.die("unused in this test"),
  }),
);

describe("orchestrator MCP toolkit", () => {
  it.live.each([
    { label: "distinct", result: queuedFollowupResult, latestSummary: queuedFollowupResult },
    { label: "identical", result: delegatedResult, latestSummary: null },
    { label: "emoji", result: "😀", latestSummary: "😀" },
    { label: "long", result: longFollowupResult, latestSummary: longFollowupResult },
    {
      label: "tool-free",
      result: queuedFollowupResult,
      latestSummary: queuedFollowupResult,
      toolUse: false,
    },
  ])("reports $label child results", ({ label, result, latestSummary, toolUse = true }) =>
    Effect.gen(function* () {
      const noted = (text: string) => (toolUse ? text : `${text}${NO_TOOL_USE_NOTE}`);
      const cwd = yield* checkpointWorkspace("delegated-task-status");
      const rawTranscript = yield* readDelegatedTaskStatusTranscript(result, toolUse);
      const transcript = yield* CodexOrchestratorReplayHarness.decodeTranscript(
        materializeReplayTranscriptWorkspace(rawTranscript, cwd),
      );
      const layerOrchestrator = ProviderReplayHarness.layerProviderReplay(
        {
          name: "delegated-task-status/codex",
          transcript,
          commands: [],
          runtimePolicyOverride: { cwd },
        },
        CodexOrchestratorReplayHarness,
      );
      // SQL spans carry no bound parameters, so this records which thread each tool read.
      const threadRecordReads: Array<{
        readonly threadId: ThreadId;
        readonly fields: ReadonlyArray<string>;
      }> = [];
      const layerOrchestration = Layer.merge(
        layerOrchestrator,
        Layer.effect(
          ThreadManagementService.ThreadManagementService,
          Effect.gen(function* () {
            const service = yield* ThreadManagementService.ThreadManagementService;
            return ThreadManagementService.ThreadManagementService.of({
              ...service,
              getThreadRecords: (threadId, fields, filter) =>
                Effect.sync(() => threadRecordReads.push({ threadId, fields })).pipe(
                  Effect.andThen(service.getThreadRecords(threadId, fields, filter)),
                ),
            });
          }),
        ).pipe(
          Layer.provide(
            ThreadManagementService.layer.pipe(
              Layer.provide(layerOrchestrator),
              Layer.provide(ServerSettings.layerTest()),
              Layer.provide(
                CommandReceiptStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
              ),
            ),
          ),
        ),
      );
      const layerProviderRegistry = ProviderRegistryMock.layer([
        makeProviderSnapshot({
          instanceId: codexInstanceId,
          driver: ProviderDriverKind.make("codex"),
          model: codexModel,
        }),
      ]);
      const layerTest = layerOrchestratorToolkit.pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provideMerge(
          Groups.layer.pipe(
            Layer.provide(
              NotificationService.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
            ),
            Layer.provide(SqlitePersistence.layerMemory),
            Layer.provide(Layer.mock(TicketTracker)({ isClosed: () => Effect.succeed(null) })),
            Layer.provide(
              Layer.succeed(ServerEnvironmentIdentity, {
                getEnvironmentId: Effect.succeed(EnvironmentId.make("environment:mcp-replay")),
              }),
            ),
          ),
        ),
        Layer.provideMerge(layerOrchestration),
        Layer.provide(
          CodexOrchestratorReplayHarness.makeProviderAdapterRegistryLayer(transcript).pipe(
            Layer.provide(McpProviderSessions.layer),
          ),
        ),
        Layer.provide(layerProviderRegistry),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(layerUnusedScheduledTaskStub),
        Layer.provide(
          RuntimePolicy.layerWithOverride({ cwd }).pipe(Layer.provide(RuntimePolicy.layer)),
        ),
        Layer.provideMerge(
          Layer.mergeAll(
            ExternalDocuments.layer,
            WorkspaceFileSystem.layer.pipe(
              Layer.provide(
                Layer.mock(KnownWorkspaces.KnownWorkspaces)({ assertContains: () => Effect.void }),
              ),
              Layer.provide(WorkspaceEntries.layer),
              Layer.provide(WorkspacePaths.layer),
            ),
          ).pipe(
            Layer.provide(
              ServerConfig.ServerConfig.layerTest(cwd, { prefix: "mcp-external-document-state-" }),
            ),
          ),
        ),
        Layer.provide(Layer.mock(PeerForwarding.PeerForwarding)({})),
        Layer.provide(Layer.mock(PeerLinkRequests.PeerLinkRequests)({})),
        Layer.provide(Layer.mock(PeerLinks.PeerLinks)({})),
        Layer.provide(Layer.mock(ProjectService.ProjectService)({})),
        Layer.provideMerge(
          SecretRequests.layer.pipe(
            Layer.provide(layerMemorySecretStore),
            Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
            Layer.provide(layerOrchestration),
          ),
        ),
        Layer.provideMerge(SqlitePersistence.layerMemory),
        Layer.provide(Layer.mock(RemoteDelegation.RemoteDelegation)({})),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        Layer.provideMerge(Layer.succeed(HostProcess.HomeDirectory, "/home/weave-test")),
      );

      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const server = yield* McpServer.McpServer;
        const parentCreate = yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:mcp-replay-parent:create"),
          threadId: parentThreadId,
          projectId,
          title: "MCP replay parent",
          modelSelection: codexSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          origin: { kind: "system", event: "notice" },
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:mcp-replay-parent:start"),
          threadId: parentThreadId,
          messageId: MessageId.make("message:mcp-replay-parent:start"),
          text: parentPrompt,
          attachments: [],
          modelSelection: codexSelection,
          dispatchMode: { type: "start_immediately" },
        });
        yield* orchestrator
          .streamStoredEventsFrom({
            threadId: parentThreadId,
            afterSequence: parentCreate.sequence,
          })
          .pipe(
            Stream.filter(
              (stored) =>
                stored.event.type === "provider-turn.updated" &&
                stored.event.payload.status === "running",
            ),
            Stream.runHead,
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.die("Parent provider turn did not start."),
                onSome: () => Effect.void,
              }),
            ),
          );

        const invocation: McpInvocationContext.McpInvocationScope = {
          environmentId: EnvironmentId.make("environment:mcp-replay"),
          requestNamespace: "mcp-provider-session-replay-parent",
          thread: {
            threadId: parentThreadId,
            providerSessionId: "mcp-provider-session-replay-parent",
            providerInstanceId: codexInstanceId,
          },
          client: undefined,
          capabilities: new Set(["orchestration"]),
          issuedAt: 1,
        };
        const invoke = (name: string, args: Record<string, unknown>, scope = invocation) =>
          server
            .callTool({ name, arguments: args })
            .pipe(
              Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
              Effect.provideService(McpSchema.McpServerClient, client),
            );

        const goalId = resumeGoalId;
        if (label === "distinct") {
          const groups = yield* groupsAsUser;
          const sink = yield* EventSinkV2;
          const acceptedAt = yield* DateTime.now;
          const timestamp = DateTime.formatIso(acceptedAt);
          const createGroupProject = (id: ProjectId) => {
            const commandId = CommandId.make(`create-group-test-project:${id}`);
            return sink.commitProjectCommand({
              commandId,
              projectId: id,
              commandType: "project.create",
              acceptedAt,
              event: {
                eventId: EventId.make(commandId),
                type: "project.created",
                aggregateKind: "project",
                aggregateId: id,
                occurredAt: timestamp,
                commandId,
                causationEventId: null,
                correlationId: null,
                metadata: {},
                payload: {
                  projectId: id,
                  workspaceRoot: id === projectId ? cwd : `${cwd}/${id}`,
                  title: "Group test",
                  defaultModelSelection: null,
                  scripts: [],
                  createdAt: timestamp,
                  updatedAt: timestamp,
                },
              },
            });
          };
          yield* createGroupProject(projectId);
          const groupId = GroupId.make("a2d8635c-43f1-44f4-9cbd-29d0748eae33");
          yield* groups.dispatch({
            commandId: CommandId.make("create-group-for-mcp"),
            commands: [
              {
                type: "group.create",
                groupId,
                kind: "initiative",
                homeProjectId: projectId,
                name: "Reliability",
              },
            ],
          });
          const listed = yield* invoke("weave_group_list", {});
          expect(listed.structuredContent).toMatchObject({
            groups: [{ id: groupId, name: "Reliability" }],
          });
          const added = yield* invoke("weave_thread_group_update", { groupId, action: "add" });
          expect(added.isError).not.toBe(true);
          const lead = yield* invoke("weave_thread_group_update", { groupId, action: "set_lead" });
          expect(lead.isError).not.toBe(true);
          const read = yield* invoke("weave_thread_read", {
            threadId: parentThreadId,
            progressOnly: true,
          });
          expect(read.structuredContent).toMatchObject({ groups: [{ id: groupId }] });
          expect((yield* groups.list()).groups[0]?.leadThread?.threadId).toBe(parentThreadId);
          const goal = yield* invoke("weave_thread_group_update", {
            action: "create_goal",
            groupId: goalId,
            initiativeId: groupId,
            name: "Trace slow requests",
            notes: "Find slow database queries.",
          });
          expect(goal.isError).not.toBe(true);
          expect((yield* groups.list()).groups.find(({ id }) => id === goalId)?.notes).toBe(
            "Find slow database queries.",
          );
          const linkId = "a2d8635c-43f1-44f4-9cbd-29d0748eae34";
          const source = {
            kind: "project",
            environmentId: invocation.environmentId,
            projectId,
            path: "docs/design.md",
          };
          const attach = { action: "attach_document", groupId, linkId, source, choice: "full" };
          const missingDocument = yield* invoke("weave_thread_group_update", attach);
          expect(missingDocument.isError).toBe(true);
          expect(JSON.stringify(missingDocument.content)).toContain("Check the path.");
          const missingArtifact = yield* invoke("weave_thread_group_update", {
            ...attach,
            source: {
              kind: "artifact",
              thread: { environmentId: invocation.environmentId, threadId: parentThreadId },
              id: "missing",
            },
          });
          expect(JSON.stringify(missingArtifact.content)).toContain("no artifact");
          const projectFiles = yield* FileSystem.FileSystem;
          yield* projectFiles.makeDirectory(`${cwd}/docs`, { recursive: true });
          yield* projectFiles.writeFileString(`${cwd}/docs/design.md`, "Design");
          expect((yield* invoke("weave_thread_group_update", attach)).isError).not.toBe(true);
          const documentRead = yield* invoke("weave_group_list", { groupId });
          expect(documentRead.structuredContent).not.toHaveProperty("notes");
          expect(documentRead.structuredContent).toMatchObject({
            groups: [{ id: groupId }],
            documentLinks: [{ id: linkId, source, choice: "full", revision: 1 }],
          });
          expect((yield* invoke("weave_group_list", {})).structuredContent).not.toHaveProperty(
            "documentLinks",
          );
          const historyWithDocuments = yield* invoke("weave_group_list", {
            history: { initiativeId: groupId },
          });
          expect(JSON.stringify(historyWithDocuments.structuredContent)).not.toContain(
            "docs/design.md",
          );
          expect((yield* invoke("weave_group_list", { groupId: goalId })).isError).toBe(true);
          const change = {
            action: "set_document_loading",
            groupId,
            linkId,
            expectedRevision: 1,
            choice: "reference",
          };
          expect((yield* invoke("weave_thread_group_update", change)).isError).not.toBe(true);
          const detach = { action: "detach_document", groupId, linkId, expectedRevision: 1 };
          expect((yield* invoke("weave_thread_group_update", detach)).isError).toBe(true);
          expect(
            (yield* invoke("weave_thread_group_update", { ...detach, expectedRevision: 2 }))
              .isError,
          ).not.toBe(true);
          expect((yield* invoke("weave_group_list", { groupId })).structuredContent).toMatchObject({
            documentLinks: [],
          });
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          if (path.sep === "/") {
            const outside = yield* fs.realPath(
              yield* fs.makeTempDirectoryScoped({ prefix: "mcp-external-document-" }),
            );
            const target = path.join(outside, "design.md");
            yield* fs.writeFileString(target, "Synthetic external document.");
            const externalAttach = {
              ...attach,
              clientRequestId: "attach-external-document",
              source: { kind: "external", path: target },
            };
            const attached = yield* invoke("weave_thread_group_update", externalAttach);
            expect(attached.isError, JSON.stringify(attached.structuredContent)).not.toBe(true);
            const retry = yield* invoke("weave_thread_group_update", externalAttach);
            expect(retry.isError).not.toBe(true);
            expect(retry.structuredContent).toEqual(attached.structuredContent);
            const inspected = yield* invoke("weave_group_list", { groupId });
            expect(inspected.structuredContent).toMatchObject({
              documentLinks: [
                {
                  id: linkId,
                  source: { kind: "external-reference", label: "design.md" },
                  revision: 4,
                },
              ],
            });
            expect(JSON.stringify(inspected.structuredContent)).not.toContain(target);
            const history = yield* invoke("weave_group_list", {
              history: { initiativeId: groupId },
            });
            expect(JSON.stringify(history.structuredContent)).not.toContain("design.md");
            const projection = yield* groups.list();
            expect(JSON.stringify(projection.groups)).not.toContain(target);
            const reference = projection.groups.find(({ id }) => id === groupId)?.documentLinks?.[0]
              ?.source;
            expect(reference?.kind).toBe("external-reference");
            expect(
              (yield* invoke("weave_thread_group_update", { ...detach, expectedRevision: 4 }))
                .isError,
            ).not.toBe(true);
            const forged = yield* groups
              .dispatch({
                commandId: CommandId.make("reuse-detached-external-reference"),
                commands: [
                  {
                    type: "group.attach-document",
                    groupId,
                    linkId: GroupDocumentLinkId.make(linkId),
                    source: reference!,
                    choice: "full",
                  },
                ],
              })
              .pipe(Effect.flip);
            expect(forged.reason).toBe("document-link-scope");
            const direct = {
              commandId: CommandId.make("direct-external-document"),
              groupId,
              linkId: GroupDocumentLinkId.make(linkId),
              path: target,
            };
            const attachDirect = (input: typeof direct) =>
              attachExternalDocument(input).pipe(
                Effect.provideService(ServerEnvironmentIdentity, {
                  getEnvironmentId: Effect.succeed(EnvironmentId.make("environment:mcp-replay")),
                }),
                Effect.provide(
                  Layer.mock(ProjectService.ProjectService)({
                    getShell: () =>
                      Effect.succeedSome(
                        OrchestrationProjectShell.make({
                          id: projectId,
                          title: "Synthetic",
                          workspaceRoot: cwd,
                          defaultModelSelection: null,
                          scripts: [],
                          createdAt: "2026-01-01T00:00:00.000Z",
                          updatedAt: "2026-01-01T00:00:00.000Z",
                        }),
                      ),
                  }),
                ),
              );
            const rejected = yield* attachDirect({
              ...direct,
              path: path.join(outside, "missing.md"),
            }).pipe(Effect.flip);
            expect(rejected.reason).toBe("external-document-unavailable");
            const result = yield* attachDirect(direct);
            expect(yield* attachDirect(direct)).toEqual(result);
            const duplicate = yield* invoke("weave_thread_group_update", {
              ...externalAttach,
              clientRequestId: "duplicate-external-document",
              linkId: "a2d8635c-43f1-44f4-9cbd-29d0748eae35",
              choice: "full",
            });
            expect(duplicate.isError).toBe(true);
            yield* attachDirect({
              ...direct,
              commandId: CommandId.make("attach-external-in-new-goal"),
              groupId: goalId,
            });
            const directProjection = yield* groups.list();
            const link = directProjection.groups.find(({ id }) => id === groupId)
              ?.documentLinks?.[0];
            expect(link?.source).toMatchObject({ kind: "external-reference", label: "design.md" });
            expect(JSON.stringify(directProjection)).not.toContain(target);
            yield* groups.dispatch({
              commandId: CommandId.make("detach-direct-external-document"),
              commands: [
                {
                  type: "group.detach-document",
                  groupId,
                  linkId: direct.linkId,
                  expectedRevision: link!.revision,
                },
              ],
            });
            const remaining = (yield* groups.list()).groups.find(({ id }) => id === goalId)
              ?.documentLinks?.[0];
            expect(remaining?.source).toMatchObject({ kind: "external-reference" });
            expect(remaining?.source).not.toEqual(link?.source);
            yield* groups.dispatch({
              commandId: CommandId.make("detach-external-in-new-goal"),
              commands: [
                {
                  type: "group.detach-document",
                  groupId: goalId,
                  linkId: direct.linkId,
                  expectedRevision: remaining!.revision,
                },
              ],
            });
          }
          expect(
            (yield* invoke("weave_thread_group_update", { groupId: goalId, action: "add" }))
              .isError,
          ).not.toBe(true);
          if (path.sep === "/") {
            const outside = yield* fs.realPath(
              yield* fs.makeTempDirectoryScoped({ prefix: "mcp-new-goal-document-" }),
            );
            const target = path.join(outside, "design.md");
            yield* fs.writeFileString(target, "Synthetic goal document.");
            const attachment = {
              ...attach,
              groupId: goalId,
              source: { kind: "external", path: target },
            };
            expect(
              (yield* groups.list()).groups.find(({ id }) => id === goalId)?.status,
            ).toBeNull();
            const attached = yield* invoke("weave_thread_group_update", attachment);
            expect(attached.isError, JSON.stringify(attached.structuredContent)).not.toBe(true);
            expect(JSON.stringify(attached.structuredContent)).not.toContain(target);
            const saved = (yield* groups.list()).groups.find(({ id }) => id === goalId)
              ?.documentLinks?.[0];
            expect(saved?.source).toMatchObject({ kind: "external-reference", label: "design.md" });
            expect(
              (yield* invoke("weave_thread_group_update", {
                ...detach,
                groupId: goalId,
                expectedRevision: saved!.revision,
              })).isError,
            ).not.toBe(true);
          }
          yield* groups.dispatch({
            commandId: CommandId.make("pin-group-document-for-mcp"),
            commands: [
              {
                type: "group.attach-document",
                groupId: goalId,
                linkId: GroupDocumentLinkId.make(linkId),
                source: { ...source, kind: "project" },
                choice: "summary",
                userPinned: true,
              },
            ],
          });
          expect(
            (yield* invoke("weave_group_list", { groupId: goalId })).structuredContent,
          ).toMatchObject({
            documentLinks: [{ id: linkId, userChoice: "summary", userPinned: true }],
          });
          const pinned = (yield* groups.list()).groups.find(({ id }) => id === goalId)
            ?.documentLinks?.[0];
          for (const action of [change, detach]) {
            expect(
              (yield* invoke("weave_thread_group_update", {
                ...action,
                groupId: goalId,
                expectedRevision: pinned!.revision,
              })).isError,
            ).toBe(true);
          }
          expect(
            (yield* invoke("weave_thread_group_update", { groupId: goalId, action: "remove" }))
              .isError,
          ).not.toBe(true);
          const sourceCheckSnapshots = [
            {
              sourceEnvironmentId: "source-machine",
              sourceLabel: "Review laptop",
              sourceGoalId: goalId,
              capturedAt: timestamp,
              checks: [
                {
                  id: "912c02dc-2a3a-4606-881f-be5dd34a5561",
                  version: 8,
                  title: "Query review",
                  kind: "review",
                  status: "passed",
                  summary: "Source-only verdict",
                  recordedAt: timestamp,
                  recordedBy: { kind: "user" },
                  withdrawn: false,
                },
              ],
            },
          ];
          // Seed the imported projection on the in-memory server before exercising the MCP reads.
          const sql = yield* SqlClient.SqlClient;
          yield* sql`UPDATE orchestration_group_projection SET payload_json = json_set(payload_json, '$.sourceCheckSnapshots', json(${JSON.stringify(sourceCheckSnapshots)})) WHERE group_id = ${goalId}`;
          // An incompatible snapshot on a different record must not be decoded by this lookup.
          yield* sql`UPDATE orchestration_group_projection SET payload_json = json_set(payload_json,'$.sourceCheckSnapshots',json('[{}]')) WHERE group_id = ${groupId}`;
          const exactGoal = yield* invoke("weave_group_list", { goalId });
          yield* sql`UPDATE orchestration_group_projection SET payload_json = json_remove(payload_json,'$.sourceCheckSnapshots') WHERE group_id = ${groupId}`;
          expect(exactGoal.structuredContent).toMatchObject({
            notes: "Find slow database queries.",
            checks: [],
            sourceCheckSnapshots,
          });
          expect(
            JSON.stringify((yield* invoke("weave_group_list", {})).structuredContent),
          ).not.toContain("Source-only verdict");
          for (const selector of [
            { groupId: goalId },
            { leadThreadId: parentThreadId },
            { history: { initiativeId: groupId } },
          ]) {
            expect((yield* invoke("weave_group_list", { goalId, ...selector })).isError).toBe(true);
          }
          const notes = yield* invoke("weave_thread_group_update", {
            action: "set_notes",
            groupId: goalId,
            notes: "Measure query latency.",
          });
          expect(notes.isError).not.toBe(true);
          expect((yield* groups.list()).groups.find(({ id }) => id === goalId)?.notes).toBe(
            "Measure query latency.",
          );
          const confirmed = yield* invoke("weave_thread_group_update", {
            action: "confirm",
            groupId: goalId,
          });
          expect(confirmed.isError).not.toBe(true);
          expect(
            (yield* groups.list()).groups.find(({ id }) => id === goalId)?.confirmed?.by,
          ).toMatchObject({ kind: "thread", threadId: parentThreadId });
          const decisionId = "18f8faa5-80c6-40fd-84a3-78f35694dc5e";
          const decision = {
            action: "record_decision",
            groupId: goalId,
            decisionId,
            expectedVersion: 0,
            decision: {
              kind: "engineering",
              choice: "Measure database latency first.",
              rationale: "The trace points to database queries.",
              decidedBy: "user",
            },
          };
          const foreignSource = yield* invoke("weave_thread_group_update", {
            ...decision,
            decision: {
              ...decision.decision,
              source: { environmentId: "another-environment", threadId: parentThreadId },
            },
          });
          expect(foreignSource.isError).toBe(true);
          const recorded = yield* invoke("weave_thread_group_update", decision);
          expect(recorded.isError).not.toBe(true);
          const noOrchestration = { ...invocation, capabilities: new Set<never>() };
          for (const selector of [
            { goalId },
            { leadThreadId: parentThreadId },
            { history: { initiativeId: groupId } },
          ]) {
            expect((yield* invoke("weave_group_list", selector, noOrchestration)).isError).toBe(
              true,
            );
          }
          const targeted = yield* invoke("weave_group_list", { goalId });
          expect(targeted.structuredContent).toMatchObject({
            notes: "Measure query latency.",
            decisions: [
              {
                id: decisionId,
                version: 1,
                withdrawn: false,
                decidedBy: "user",
                recordedBy: { kind: "thread", threadId: parentThreadId },
              },
            ],
          });
          const stale = yield* invoke("weave_thread_group_update", decision);
          expect(stale.isError).toBe(true);
          const withdrawn = yield* invoke("weave_thread_group_update", {
            action: "withdraw_decision",
            groupId: goalId,
            decisionId,
            expectedVersion: 1,
          });
          expect(withdrawn.isError).not.toBe(true);
          const decisionHistory = yield* invoke("weave_group_list", {
            history: { initiativeId: groupId },
          });
          expect(decisionHistory.structuredContent).toMatchObject({
            history: {
              entries: expect.arrayContaining([
                expect.objectContaining({
                  changes: expect.arrayContaining([
                    expect.objectContaining({
                      before: expect.objectContaining({
                        decisions: [expect.objectContaining({ id: decisionId, version: 1 })],
                      }),
                      after: expect.objectContaining({
                        decisions: [
                          expect.objectContaining({ id: decisionId, version: 2, withdrawn: true }),
                        ],
                      }),
                    }),
                  ]),
                }),
              ]),
            },
          });
          const watched = yield* invoke("weave_thread_group_update", {
            action: "add",
            groupId: goalId,
            relation: "watches",
            events: ["installed"],
            once: true,
          });
          expect(watched.isError).not.toBe(true);
          const subgoalId = resumeSubgoalId;
          const subgoal = yield* invoke("weave_thread_group_update", {
            action: "create_goal",
            groupId: subgoalId,
            initiativeId: groupId,
            parentGoalId: goalId,
            name: "Index the slow query",
          });
          expect(subgoal.isError).not.toBe(true);
          const misplaced = yield* invoke("weave_thread_group_update", {
            action: "create_goal",
            groupId: GroupId.make("7c4d4f1f-9f2f-4b66-8e5c-3f4f5a6b7c8d"),
            initiativeId: goalId,
            parentGoalId: subgoalId,
            name: "Wrong initiative",
          });
          expect(misplaced.isError).toBe(true);
          const goalAsInitiative = yield* invoke("weave_thread_group_update", {
            action: "create_goal",
            groupId: GroupId.make("8d5e5f2a-af3a-4c77-9f6d-4a5b6c7d8e9f"),
            initiativeId: goalId,
            name: "Goal passed as initiative",
          });
          expect(goalAsInitiative.isError).toBe(true);
          const blocked = yield* invoke("weave_thread_group_update", {
            action: "set_status",
            groupId: subgoalId,
            status: "blocked",
            reason: "Needs the query first",
            waitsForGoalId: goalId,
          });
          expect(blocked.isError).not.toBe(true);
          expect(
            (yield* invoke("weave_group_list", { goalId: subgoalId })).structuredContent,
          ).toMatchObject({ groups: [{ status: "blocked", waitsForGoalId: goalId }] });
          const waitOver = yield* invoke("weave_thread_group_update", {
            action: "wait_over",
            groupId: subgoalId,
          });
          expect(waitOver.isError).not.toBe(true);
          const list = yield* invoke("weave_group_list", { leadThreadId: parentThreadId });
          expect(list.structuredContent).toMatchObject({
            groups: [
              { id: goalId, parentId: groupId },
              { id: subgoalId, parentId: goalId, kind: "goal" },
            ],
            openGoals: [
              {
                goal: { id: goalId, status: null },
                memberships: [
                  { relation: "watches", watch: { events: ["installed"], once: true } },
                ],
              },
              { goal: { id: subgoalId, parentId: goalId }, memberships: [] },
            ],
          });
          expect(list.structuredContent).not.toHaveProperty("openGoals.0.goal.decisions");
          expect(JSON.stringify(list.structuredContent)).not.toContain("Source-only verdict");
          const checkId = "912c02dc-2a3a-4606-881f-be5dd34a5561";
          const report = {
            action: "record_check",
            groupId: goalId,
            checkId,
            expectedVersion: 0,
            check: {
              title: "Query review",
              kind: "review",
              status: "failed",
              findings: ["The query drops rows with missing owners."],
              decisionIds: [decisionId],
            },
          };
          for (const check of [
            { ...report.check, status: "waived" },
            { ...report.check, decisionIds: [checkId] },
          ]) {
            expect((yield* invoke("weave_thread_group_update", { ...report, check })).isError).toBe(
              true,
            );
          }
          expect((yield* invoke("weave_thread_group_update", report)).isError).not.toBe(true);
          expect((yield* invoke("weave_thread_group_update", report)).isError).toBe(true);
          const exact = yield* invoke("weave_group_list", { goalId });
          expect(exact.structuredContent).toMatchObject({
            checks: [{ id: checkId, version: 1, status: "failed" }],
          });
          const testReport = {
            attachmentVersion: 2,
            selection: "selected",
            outcome: "failed",
            executed: ["query preserves unowned rows"],
            criterion: "Retain unowned rows",
            relevance: "relevant",
            rationale: "The query dropped the fixture row.",
          };
          const attachReport = {
            ...report,
            expectedVersion: 1,
            check: { ...report.check, testReport },
          };
          for (const invalid of [
            { ...attachReport, checkId: decisionId, expectedVersion: 0 },
            { ...attachReport, check: { ...attachReport.check, status: "passed" } },
            {
              ...attachReport,
              check: {
                ...attachReport.check,
                testReport: { ...testReport, selection: "no-match" },
              },
            },
          ]) {
            expect((yield* invoke("weave_thread_group_update", invalid)).isError).toBe(true);
          }
          expect((yield* invoke("weave_thread_group_update", attachReport)).isError).not.toBe(true);
          expect((yield* invoke("weave_thread_group_update", attachReport)).isError).toBe(true);
          expect(
            (yield* invoke("weave_thread_group_update", {
              ...attachReport,
              expectedVersion: 2,
              check: {
                ...attachReport.check,
                testReport: { ...testReport, rationale: "Rewritten rationale" },
              },
            })).isError,
          ).toBe(true);
          expect((yield* invoke("weave_group_list", { goalId })).structuredContent).toMatchObject({
            groups: [{ id: goalId, status: null }],
            checks: [{ id: checkId, version: 2, status: "failed", testReport }],
            sourceCheckSnapshots,
          });
          const withdraw = {
            action: "withdraw_check",
            groupId: goalId,
            checkId,
            expectedVersion: 2,
          };
          expect((yield* invoke("weave_thread_group_update", withdraw)).isError).not.toBe(true);
          expect((yield* invoke("weave_group_list", { goalId })).structuredContent).toMatchObject({
            checks: [{ id: checkId, version: 3, withdrawn: true, status: "failed", testReport }],
          });
          expect(
            (yield* invoke("weave_group_list", { leadThreadId: parentThreadId })).structuredContent,
          ).not.toHaveProperty("openGoals.0.goal.checks");
          const checkHistory = yield* invoke("weave_group_list", {
            history: { initiativeId: groupId, limit: 2 },
          });
          expect(JSON.stringify(checkHistory.structuredContent)).not.toContain(
            "Source-only verdict",
          );
          expect(checkHistory.structuredContent).toMatchObject({
            history: {
              entries: [
                { changes: [{ after: { checks: [{ version: 3, withdrawn: true, testReport }] } }] },
                {
                  actor: { kind: "thread", threadId: parentThreadId },
                  recordingTurn: { runId: expect.any(String), userMessageId: expect.any(String) },
                  changes: [
                    {
                      before: { checks: [{ id: checkId, version: 1 }] },
                      after: { checks: [{ id: checkId, version: 2, testReport }] },
                    },
                  ],
                },
              ],
            },
          });
          const olderGroup = Group.mapFields(({ checks: _checks, ...fields }) => fields);
          const olderChange = Schema.Union([
            Schema.Struct({
              entity: Schema.Literal("group"),
              before: Schema.NullOr(olderGroup),
              after: Schema.NullOr(olderGroup),
            }),
            GroupHistoryChange.members[1],
          ]);
          const olderPage = GroupHistoryPage.mapFields((fields) => ({
            ...fields,
            entries: Schema.Array(
              GroupHistoryEntry.mapFields(({ recordingTurn: _turn, ...entry }) => ({
                ...entry,
                changes: Schema.Array(olderChange),
              })),
            ),
          }));
          const oldHistory = yield* Schema.decodeUnknownEffect(olderPage)(
            (checkHistory.structuredContent as { history: unknown }).history,
          );
          expect(oldHistory.entries[0]).toMatchObject({
            changes: [{ entity: "group", after: { id: goalId, notes: "Measure query latency." } }],
          });
          expect(oldHistory.entries[0]).not.toHaveProperty("recordingTurn");
          expect(oldHistory.entries[0]).not.toHaveProperty("changes.0.after.checks");
          yield* groups.dispatch({
            commandId: CommandId.make("user-waives-query-review"),
            commands: [
              {
                type: "group.record-check",
                groupId: goalId,
                checkId: GoalCheckId.make(checkId),
                expectedVersion: 3,
                check: {
                  title: "Query review",
                  kind: "review",
                  status: "waived",
                  reason: "Remove this query before release.",
                },
              },
            ],
          });
          expect(
            (yield* invoke("weave_thread_group_update", { ...withdraw, expectedVersion: 4 }))
              .isError,
          ).toBe(true);
          expect((yield* invoke("weave_group_list", { goalId })).structuredContent).toMatchObject({
            checks: [
              {
                id: checkId,
                version: 4,
                status: "waived",
                recordedBy: { kind: "user" },
                testReport,
              },
            ],
          });
          expect(
            (yield* invoke("weave_group_list", { goalId: subgoalId })).structuredContent,
          ).toMatchObject({ notes: "" });
          const template = [
            ["implementation", "Implementation"],
            ["test", "Testing"],
            ["review", "Code review"],
            ["docs", "Documentation"],
            ["landing", "Landing"],
            ["verification", "Verification"],
          ] as const;
          const templateCommands = template.map(([kind, title], index) => ({
            type: "group.record-check" as const,
            groupId: goalId,
            checkId: GoalCheckId.make(`fca00000-0000-4000-8000-00000000000${index}`),
            expectedVersion: 0,
            check: { kind, title, status: "pending" as const },
          }));
          const testStep = templateCommands[1]!;
          yield* groups.dispatch({
            commandId: CommandId.make("add-code-check-template"),
            commands: templateCommands,
          });
          yield* groups.dispatch({
            commandId: CommandId.make("annotate-template-test-check"),
            commands: [
              {
                ...testStep,
                expectedVersion: 1,
                check: { ...testStep.check, reason: "Include the regression fixture." },
              },
            ],
          });
          const result = {
            ...report,
            checkId: testStep.checkId,
            expectedVersion: 2,
            check: {
              ...testStep.check,
              status: "passed",
              summary: "The regression fixture passed.",
            },
          };
          for (const denied of [
            { ...report, expectedVersion: 4 },
            { ...result, expectedVersion: 1 },
            { ...result, groupId: subgoalId },
            { ...result, check: { ...result.check, title: "Different title" } },
            { ...result, check: { ...result.check, kind: "review" } },
            {
              ...result,
              check: { ...result.check, status: "waived", reason: "Skip the fixture." },
            },
            { ...result, check: { ...result.check, reason: "Replace the user's scope." } },
            { ...withdraw, checkId: testStep.checkId, expectedVersion: 2 },
          ]) {
            expect((yield* invoke("weave_thread_group_update", denied)).isError).toBe(true);
          }
          expect((yield* invoke("weave_thread_group_update", result)).isError).not.toBe(true);
          expect((yield* invoke("weave_thread_group_update", result)).isError).toBe(true);
          expect(
            (yield* invoke("weave_thread_group_update", {
              ...withdraw,
              checkId: testStep.checkId,
              expectedVersion: 3,
            })).isError,
          ).toBe(true);
          expect((yield* invoke("weave_group_list", { goalId })).structuredContent).toMatchObject({
            checks: [
              { id: checkId, status: "waived" },
              ...templateCommands.map((step) =>
                step === testStep
                  ? {
                      ...result.check,
                      id: step.checkId,
                      version: 3,
                      reason: "Include the regression fixture.",
                      recordedBy: { kind: "thread", threadId: parentThreadId },
                    }
                  : { ...step.check, id: step.checkId, version: 1, recordedBy: { kind: "user" } },
              ),
            ],
          });
          expect(
            (yield* invoke("weave_thread_group_update", {
              ...result,
              expectedVersion: 3,
              check: { ...result.check, status: "failed" },
            })).isError,
          ).toBe(true);
          const helperId = ThreadId.make("template-check-helper");
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("create-template-check-helper"),
            threadId: helperId,
            projectId,
            title: "Template check helper",
            createdBy: "user",
            creationSource: "web",
            modelSelection: codexSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
          });
          const helper = { kind: "thread" as const, ...(yield* groups.scopeThread(helperId)) };
          const reviewStep = templateCommands[2]!;
          const helperReport = {
            commandId: CommandId.make("helper-reports-template-review"),
            commands: [
              {
                ...reviewStep,
                expectedVersion: 1,
                check: { ...reviewStep.check, status: "passed" as const },
              },
            ],
          };
          expect((yield* Effect.flip(groups.dispatch(helperReport, helper))).reason).toBe(
            "check-scope",
          );
          yield* groups.dispatch({
            commandId: CommandId.make("helper-watches-template-goal"),
            commands: [
              { type: "membership.add", groupId: goalId, threadId: helperId, relation: "watches" },
            ],
          });
          expect((yield* Effect.flip(groups.dispatch(helperReport, helper))).reason).toBe(
            "check-scope",
          );
          yield* groups.dispatch({
            commandId: CommandId.make("helper-joins-template-goal"),
            commands: [
              {
                type: "membership.set-relation",
                groupId: goalId,
                threadId: helperId,
                relation: "member",
              },
            ],
          });
          yield* groups.dispatch(helperReport, helper);
          const advertised = server.tools.find(
            ({ tool }) => tool.name === "weave_thread_group_update",
          );
          expect(JSON.stringify(advertised?.tool.inputSchema)).toContain('"attemptOutcome"');
          const pendingReview = {
            ...report,
            checkId: "4ed555e1-f476-420f-aa12-a667cedeb5f2",
            check: {
              title: "Follow-up review",
              kind: "review",
              status: "pending",
              revision: "abc",
            },
          };
          yield* groups.dispatch({
            commandId: CommandId.make("user-assigns-follow-up-review"),
            commands: [
              {
                type: "group.record-check",
                groupId: GroupId.make(goalId),
                checkId: GoalCheckId.make(pendingReview.checkId),
                expectedVersion: 0,
                check: {
                  title: "Follow-up review",
                  kind: "review",
                  status: "pending",
                  revision: "abc",
                  reason: "Review the full query.",
                },
              },
            ],
          });
          const attempt = {
            ...pendingReview,
            expectedVersion: 1,
            check: {
              ...pendingReview.check,
              attemptOutcome: "inconclusive",
              reason: "The reference fixture was unavailable.",
            },
          };
          for (const check of [
            { ...pendingReview.check, attemptOutcome: "inconclusive" },
            { ...attempt.check, revision: "stale" },
            { ...attempt.check, status: "failed" },
            { ...attempt.check, summary: "Do not silently discard this." },
          ]) {
            expect(
              (yield* invoke("weave_thread_group_update", { ...attempt, check })).isError,
            ).toBe(true);
          }
          expect((yield* invoke("weave_thread_group_update", attempt)).isError).not.toBe(true);
          expect((yield* invoke("weave_thread_group_update", attempt)).isError).toBe(true);
          const attempted = yield* invoke("weave_group_list", { goalId });
          expect(attempted.structuredContent).toMatchObject({
            checks: expect.arrayContaining([
              expect.objectContaining({
                id: pendingReview.checkId,
                status: "pending",
                version: 2,
                attemptOutcome: "inconclusive",
                attemptReason: attempt.check.reason,
                reason: "Review the full query.",
                recordedBy: { kind: "user" },
              }),
            ]),
          });
          expect(
            (yield* invoke("weave_thread_group_update", {
              ...pendingReview,
              expectedVersion: 2,
              check: { ...pendingReview.check, status: "passed" },
            })).isError,
          ).not.toBe(true);
          const verdict = yield* invoke("weave_group_list", { goalId });
          expect(verdict.structuredContent).toMatchObject({
            checks: expect.arrayContaining([
              expect.objectContaining({
                id: pendingReview.checkId,
                status: "passed",
                version: 3,
                reason: "Review the full query.",
              }),
            ]),
          });
          expect(verdict.structuredContent).not.toMatchObject({
            checks: expect.arrayContaining([
              expect.objectContaining({
                id: pendingReview.checkId,
                attemptOutcome: "inconclusive",
              }),
            ]),
          });
          const independentReview = {
            ...report,
            checkId: "4ed555e1-f476-420f-aa12-a667cedeb5f1",
            check: { ...report.check, title: "Independent assessment" },
          };
          expect((yield* invoke("weave_thread_group_update", independentReview)).isError).not.toBe(
            true,
          );
          const replaceReview = {
            type: "group.record-check" as const,
            groupId: GroupId.make(goalId),
            checkId: GoalCheckId.make(independentReview.checkId),
            expectedVersion: 1,
            check: {
              title: "Independent assessment",
              kind: "review" as const,
              status: "passed" as const,
            },
          };
          expect(
            (yield* Effect.flip(
              groups.dispatch(
                {
                  commandId: CommandId.make("helper-replaces-lead-verdict"),
                  commands: [replaceReview],
                },
                helper,
              ),
            )).reason,
          ).toBe("check-scope");
          const pause = {
            action: "set_status",
            groupId: goalId,
            status: "paused",
            reason: "Release freeze",
          };
          const resume = { action: "set_status", groupId: goalId, status: "active" };
          expect((yield* invoke("weave_thread_group_update", pause)).isError).not.toBe(true);
          expect((yield* invoke("weave_group_list", { goalId })).structuredContent).toMatchObject({
            groups: [{ id: goalId, status: "paused" }],
            notes: "Measure query latency.",
          });
          const broad = (yield* invoke("weave_group_list", {})).structuredContent;
          expect(broad).not.toHaveProperty("notes");
          expect(broad).not.toHaveProperty("groups.0.notes");

          const withoutQuestions = yield* invoke("weave_thread_group_update", resume);
          expect(withoutQuestions.structuredContent).not.toHaveProperty("restoredQuestions");
          expect(withoutQuestions.structuredContent).not.toHaveProperty("waitingGoals");
          const waitingId = "b7d8635c-43f1-44f4-9cbd-29d0748eae41";
          const waitingGoal = yield* invoke("weave_thread_group_update", {
            action: "create_goal",
            groupId: waitingId,
            initiativeId: groupId,
            name: "Publish the report",
          });
          expect(waitingGoal.isError).not.toBe(true);
          const waits = yield* invoke("weave_thread_group_update", {
            action: "set_status",
            groupId: waitingId,
            status: "blocked",
            reason: "Waits for the user's word on slow requests.",
            waitsForGoalId: goalId,
          });
          expect(waits.isError).not.toBe(true);
          expect((yield* invoke("weave_thread_group_update", pause)).isError).not.toBe(true);
          const reopened = yield* invoke("weave_thread_group_update", resume);
          expect(reopened.structuredContent).toMatchObject({
            waitingGoals: expect.stringContaining(`"Publish the report" (${waitingId})`),
          });
          const again = yield* invoke("weave_thread_group_update", resume);
          expect(again.structuredContent).not.toHaveProperty("waitingGoals");
          const block = { ...pause, status: "blocked", reason: "The bank has not answered." };
          expect((yield* invoke("weave_thread_group_update", block)).isError).not.toBe(true);
          const afterWait = yield* invoke("weave_thread_group_update", {
            action: "wait_over",
            groupId: goalId,
          });
          expect(afterWait.structuredContent).toHaveProperty("waitingGoals");
          yield* groups.dispatch({
            commandId: CommandId.make("delete-waiting-goal"),
            commands: [{ type: "group.delete", groupId: GroupId.make(waitingId) }],
          });
          expect((yield* invoke("weave_thread_group_update", pause)).isError).not.toBe(true);
          const questionScope: McpInvocationContext.McpInvocationScope = {
            ...invocation,
            capabilities: new Set(["orchestration", "questions"]),
          };
          const restored = yield* invoke("weave_thread_group_update", resume, questionScope);
          expect(restored.structuredContent).toMatchObject({
            restoredQuestions: expect.stringContaining(
              "Which build should receive the validation label?",
            ),
          });
          const restoredContent = restored.structuredContent;
          const restoration =
            typeof restoredContent === "object" &&
            restoredContent !== null &&
            "restoredQuestions" in restoredContent
              ? restoredContent.restoredQuestions
              : undefined;
          expect(restoration).toContain("Measure query latency.");
          expect(restoration).toContain(String.raw`\u003c/weave_goals\u003e \u0026`);
          expect(restoration).toContain('"kind":"task"');
          expect(restoration).not.toContain("Already carried");
          const repeated = yield* invoke("weave_thread_group_update", resume, questionScope);
          expect(repeated.structuredContent).not.toHaveProperty("restoredQuestions");
          expect((yield* invoke("weave_thread_group_update", pause)).isError).not.toBe(true);
          yield* groups.dispatch({
            commandId: CommandId.make("pause-initiative-for-goal-resume"),
            commands: [{ type: "group.set-status", groupId, status: "paused" }],
          });
          const underPausedInitiative = yield* invoke(
            "weave_thread_group_update",
            resume,
            questionScope,
          );
          expect(underPausedInitiative.isError).not.toBe(true);
          expect(underPausedInitiative.structuredContent).not.toHaveProperty("restoredQuestions");
          const resumeInitiative = {
            action: "set_status",
            groupId,
            status: "active",
            clientRequestId: "resume-initiative-once",
          };
          const initiativeResumed = yield* invoke(
            "weave_thread_group_update",
            resumeInitiative,
            questionScope,
          );
          expect(initiativeResumed.structuredContent).toMatchObject({
            restoredQuestions: expect.stringContaining(
              "Which build should receive the validation label?",
            ),
          });
          yield* groups.dispatch({
            commandId: CommandId.make("user-pauses-resumed-initiative"),
            commands: [{ type: "group.set-status", groupId, status: "paused" }],
          });
          const retriedResume = yield* invoke(
            "weave_thread_group_update",
            resumeInitiative,
            questionScope,
          );
          expect(retriedResume.isError).not.toBe(true);
          expect(retriedResume.structuredContent).not.toHaveProperty("restoredQuestions");
          yield* groups.dispatch({
            commandId: CommandId.make("user-resumes-initiative"),
            commands: [{ type: "group.set-status", groupId, status: "active" }],
          });
          const droppedSubgoal = yield* invoke("weave_thread_group_update", {
            action: "set_status",
            groupId: subgoalId,
            status: "dropped",
          });
          expect(droppedSubgoal.isError).not.toBe(true);
          const parentRun = ThreadManagementService.latestActiveRun(
            yield* (yield* ThreadManagementService.ThreadManagementService).getProjectThreadRecords(
              { projectId, threadId: parentThreadId },
              ["runs"],
            ),
          );
          if (parentRun === undefined) throw new Error("Missing the caller's active run");
          const recordingTurn = { runId: parentRun.id, userMessageId: parentRun.userMessageId };
          const finish = {
            action: "set_status",
            groupId: goalId,
            status: "done",
            clientRequestId: "finish-goal-in-turn",
          };
          const forged = yield* Effect.flip(
            invoke("weave_thread_group_update", {
              ...finish,
              recordingTurn: { runId: "forged-run", userMessageId: "forged-message" },
              runId: "forged-run",
            }),
          );
          expect(forged.message).toContain('Unknown arguments "recordingTurn", "runId"');
          expect(
            (yield* invoke("weave_thread_group_update", {
              action: "set_relation",
              groupId: goalId,
              relation: "member",
            })).isError,
          ).not.toBe(true);
          expect((yield* invoke("weave_thread_group_update", pause)).isError).not.toBe(true);
          const trackerLink = {
            id: GroupTrackerLinkId.make("7f4c1f0a-6f2b-4a52-9a36-0d6f1f3a5b11"),
            tracker: "bitwing",
            target: "ticket" as const,
            key: "BW-1",
          };
          yield* groups.dispatch({
            commandId: CommandId.make("link-goal-ticket"),
            commands: [{ type: "group.add-tracker-link", groupId: goalId, link: trackerLink }],
          });
          const ticket = (key: string, id: string) => ({
            action: "link_ticket",
            groupId: goalId,
            trackerLink: { ...trackerLink, id, key, tracker: "Bitwing" },
          });
          const linkTicket = ticket("BW-2", "7f4c1f0a-6f2b-4a52-9a36-0d6f1f3a5b12");
          const onArc = yield* invoke("weave_thread_group_update", { ...linkTicket, groupId });
          expect(onArc.isError).toBe(true);
          const project = { ...linkTicket.trackerLink, target: "project" };
          const onProject = yield* invoke("weave_thread_group_update", {
            ...linkTicket,
            trackerLink: project,
          });
          expect(JSON.stringify(onProject.content)).toContain("takes only a trackerLink");
          const unlinked = {
            ...ticket("BW-8", "7f4c1f0a-6f2b-4a52-9a36-0d6f1f3a5b28"),
            clientRequestId: "link-then-remove",
          };
          yield* invoke("weave_thread_group_update", unlinked);
          yield* groups.dispatch({
            commandId: CommandId.make("remove-linked-ticket"),
            commands: [
              {
                type: "group.remove-tracker-link",
                groupId: goalId,
                linkId: GroupTrackerLinkId.make(unlinked.trackerLink.id),
              },
            ],
          });
          const relinkedLater = yield* invoke("weave_thread_group_update", unlinked);
          expect(relinkedLater.structuredContent).toMatchObject({
            ticketLink: "BW-8 is not linked to this goal now.",
          });
          const linked = yield* invoke("weave_thread_group_update", linkTicket);
          expect(linked.isError).not.toBe(true);
          expect(linked.structuredContent).not.toHaveProperty("ticketLink");
          const relinked = yield* invoke(
            "weave_thread_group_update",
            ticket("BW-1", "7f4c1f0a-6f2b-4a52-9a36-0d6f1f3a5b13"),
          );
          expect(relinked.isError).not.toBe(true);
          expect(relinked.structuredContent).toMatchObject({
            ticketLink: "BW-1 was already linked to this goal. Nothing more to do.",
          });
          const linkedKeys = (yield* groups.list()).groups.flatMap((group) =>
            group.trackerLinks.map(({ key }) => key),
          );
          expect(linkedKeys).toEqual(["BW-1", "BW-2"]);
          const withoutId = (key: string, clientRequestId?: string) =>
            invoke("weave_thread_group_update", {
              action: "link_ticket",
              groupId: goalId,
              trackerLink: { tracker: "bitwing", target: "ticket", key },
              ...(clientRequestId === undefined ? {} : { clientRequestId }),
            });
          const linkedOnce = yield* withoutId("BW-9", "link-without-id");
          expect(linkedOnce.isError).not.toBe(true);
          expect(linkedOnce.structuredContent).not.toHaveProperty("ticketLink");
          // The repeat is the same request, so it answers from its receipt.
          expect((yield* withoutId("BW-9", "link-without-id")).structuredContent).toEqual(
            linkedOnce.structuredContent,
          );
          expect((yield* withoutId("BW-9")).structuredContent).toMatchObject({
            ticketLink: "BW-9 was already linked to this goal. Nothing more to do.",
          });
          expect((yield* withoutId("BW-10")).structuredContent).not.toHaveProperty("ticketLink");
          const linkedGoal = {
            action: "create_goal",
            groupId: "7f4c1f0a-6f2b-4a52-9a36-0d6f1f3a5b40",
            initiativeId: groupId,
            name: "Goal with a ticket",
            trackerLink: { tracker: "bitwing", target: "ticket", key: "BW-11" },
            clientRequestId: "create-with-ticket",
          };
          const createdGoal = yield* invoke("weave_thread_group_update", linkedGoal);
          expect(createdGoal.isError).not.toBe(true);
          expect(
            (yield* invoke("weave_thread_group_update", linkedGoal)).structuredContent,
          ).toEqual(createdGoal.structuredContent);
          const allLinks = (yield* groups.list()).groups.flatMap((group) => group.trackerLinks);
          expect(allLinks.map(({ key }) => key)).toEqual([
            "BW-1",
            "BW-2",
            "BW-9",
            "BW-10",
            "BW-11",
          ]);
          expect(new Set(allLinks.map(({ id }) => id)).size).toBe(5);
          const { trackerLink: detailed } = ticket("BW-7", "7f4c1f0a-6f2b-4a52-9a36-0d6f1f3a5b27");
          const extra = { title: "Trace slow requests", url: "https://tickets.example/BW-7" };
          yield* groups.dispatch({
            commandId: CommandId.make("link-more-tickets"),
            commands: [3, 4, 5, 6].map((number) => ({
              type: "group.add-tracker-link" as const,
              groupId: goalId,
              link: {
                ...trackerLink,
                id: GroupTrackerLinkId.make(`7f4c1f0a-6f2b-4a52-9a36-0d6f1f3a5b2${number}`),
                key: `BW-${number}`,
              },
            })),
          });
          yield* invoke("weave_thread_group_update", {
            ...linkTicket,
            trackerLink: { ...detailed, ...extra },
          });
          const { structuredContent: withLinks } = yield* invoke("weave_group_list", { goalId });
          expect(withLinks).toMatchObject({ trackerLinksLeftOut: 4 });
          expect(withLinks).toHaveProperty("trackerLinks", [
            { tracker: "Bitwing", key: "BW-7", ...extra },
            ...[6, 5, 4, 3].map((number) => ({ tracker: "bitwing", key: `BW-${number}` })),
          ]);
          expect(
            JSON.stringify((yield* invoke("weave_group_list", {})).structuredContent),
          ).not.toContain("BW-7");
          const done = yield* invoke("weave_thread_group_update", finish);
          expect(done.isError).not.toBe(true);
          const retriedDone = yield* invoke("weave_thread_group_update", finish);
          expect.soft(done.structuredContent).toMatchObject({
            checkReporting: expect.stringContaining(
              `Goal ${goalId} was marked done with 4 unresolved checks`,
            ),
            ticketReminder: expect.stringContaining("BW-1"),
          });
          expect(
            (yield* invoke("weave_thread_group_update", {
              ...independentReview,
              expectedVersion: 1,
              check: replaceReview.check,
            })).isError,
          ).toBe(true);
          expect(retriedDone.structuredContent).toEqual(done.structuredContent);
          expect((yield* groups.list()).sequence).toBe(
            Reflect.get(done.structuredContent!, "sequence"),
          );
          const history = yield* invoke("weave_group_list", {
            history: { initiativeId: groupId, limit: 1 },
          });
          expect(history.structuredContent).toMatchObject({
            history: {
              entries: [{ changes: [{ entity: "group", after: { id: goalId, status: "done" } }] }],
            },
          });
          expect(decodeHistoryResult(history.structuredContent).history.entries[0]).toMatchObject({
            actor: { kind: "thread", threadId: parentThreadId },
            recordingTurn,
          });
          const userEdit = yield* invoke("weave_group_list", {
            history: {
              initiativeId: groupId,
              beforeSequence: decodeHistoryResult(history.structuredContent).history.entries[0]!
                .sequence,
              limit: 4,
            },
          });
          const userEntry = decodeHistoryResult(userEdit.structuredContent).history.entries.find(
            (entry) => entry.actor.kind === "user",
          );
          expect(userEntry).toBeDefined();
          expect(userEntry).not.toHaveProperty("recordingTurn");
          const completionPage = decodeHistoryResult(history.structuredContent).history;
          const completionSequence = completionPage.entries[0]?.sequence;
          if (completionSequence === undefined) throw new Error("Missing completion entry");
          const evidenceFor = { goalId, completionSequence };
          const addEvidence = {
            action: "add_evidence",
            groupId: goalId,
            initiativeId: groupId,
            completionSequence,
            report: { kind: "test", summary: "Query latency stayed below 100 ms." },
          };
          expect((yield* invoke("weave_thread_group_update", addEvidence)).isError).not.toBe(true);
          const first = yield* invoke("weave_group_list", {
            history: { initiativeId: groupId, evidenceFor, limit: 1 },
          });
          const firstPage = decodeHistoryResult(first.structuredContent).history;
          expect(firstPage.entries).toMatchObject([
            {
              actor: { kind: "thread", threadId: parentThreadId },
              recordingTurn,
              evidence: { ...evidenceFor, report: addEvidence.report },
            },
          ]);
          const correctsSequence = firstPage.entries[0]?.sequence;
          if (correctsSequence === undefined) throw new Error("Missing evidence entry");
          const correction = {
            ...addEvidence.report,
            summary: "Only the read query was measured.",
            correctsSequence,
          };
          expect(
            (yield* invoke("weave_thread_group_update", {
              ...addEvidence,
              report: correction,
            })).isError,
          ).not.toBe(true);
          const latest = yield* invoke("weave_group_list", {
            history: { initiativeId: groupId, evidenceFor, limit: 1 },
          });
          expect(latest.structuredContent).toMatchObject({
            history: {
              entries: [{ recordingTurn, evidence: { report: correction } }],
              nextBeforeSequence: expect.any(Number),
            },
          });
          const latestPage = decodeHistoryResult(latest.structuredContent).history;
          if (latestPage.nextBeforeSequence === null) throw new Error("Missing evidence cursor");
          const previous = yield* invoke("weave_group_list", {
            history: {
              initiativeId: groupId,
              evidenceFor,
              beforeSequence: latestPage.nextBeforeSequence,
            },
          });
          const priorPage = decodeHistoryResult(previous.structuredContent).history;
          expect(priorPage).toEqual({
            ...firstPage,
            entries: [
              { ...firstPage.entries[0], correctedBySequence: latestPage.entries[0]?.sequence },
            ],
          });
          expect(
            (yield* invoke("weave_group_list", {
              history: { initiativeId: groupId, limit: 1 },
            })).structuredContent,
          ).toEqual(history.structuredContent);
          // A turn's result: an artifact or an absolute path is kept, a finding is new or known.
          for (const [refused, report] of [
            [false, { files: ["latency-plan", "/tmp/missing.png"] }],
            [true, { files: ["no-such-artifact"] }],
            [false, { findings: [{ text: "Slow at night", state: "not_fixed" }] }],
            [false, { findings: [{ number: 1, state: "fixed" }] }],
            [true, { findings: [{ number: 7, text: "Slow on Mondays", state: "not_fixed" }] }],
            [true, { files: ["/tmp/kept.png"], findings: [{ number: 7, state: "fixed" }] }],
            [true, { findings: [{ state: "fixed" }] }],
            [false, { subject: "Phone screens" }],
            [true, { subject: "x".repeat(61) }],
          ] as const) {
            const answer = yield* invoke("weave_thread_group_update", {
              action: "add_evidence",
              groupId: goalId,
              report: { kind: "review", summary: "Looked at latency", ...report },
            });
            expect([report, answer.isError === true]).toEqual([report, refused]);
          }
          // Nothing is copied for a report that is refused.
          expect(keptFiles).toEqual([[expect.any(String), "missing.png"]]);

          // The beta is off here, so a call that knows the tool's name changes nothing.
          const planned = yield* invoke("weave_goal_plan", {
            goalId,
            phases: [{ name: "Build", kind: "implementation" }],
          });
          expect(planned.isError).toBe(true);
          expect(JSON.stringify(planned.content)).toContain("Planned phases is off");
          expect((yield* groups.goal(goalId))?.plan).toBeUndefined();

          // An agent can offer and withdraw a review, and no tool of any kind can answer one.
          const review = (args: Record<string, unknown>, scope = invocation) =>
            invoke("weave_goal_review", { goalId, ...args }, scope);
          const unasked = yield* review({ action: "offer", files: ["/tmp/after.png"] });
          expect(unasked.isError).toBe(true);
          expect(JSON.stringify(unasked.content)).toContain("question is missing");
          const { structuredContent } = yield* review({
            action: "offer",
            question: "Does it feel fast?",
            files: ["/tmp/after.png", "latency-plan"],
            proven: ["Stays below 100 ms"],
          });
          const reviewId = Reflect.get(structuredContent!, "reviewId");
          const isOpen = groups
            .reviews(goalId)
            .pipe(
              Effect.map(
                ({ reviews }) => reviews.find(({ id }) => id === reviewId)?.state === "open",
              ),
            );
          expect(yield* isOpen).toBe(true);
          const answers = { reviewId, answer: { kind: "good" } };
          for (const attempt of [
            review({ action: "answer", ...answers }),
            review({ action: "answer-review", ...answers }),
            invoke("weave_thread_group_update", {
              action: "answer_review",
              groupId: goalId,
              ...answers,
            }),
            invoke("weave_thread_group_update", {
              action: "group.answer-review",
              type: "group.answer-review",
              groupId: goalId,
              ...answers,
            }),
          ]) {
            const refusal = yield* attempt.pipe(
              Effect.map(({ isError }) => isError === true),
              Effect.orElseSucceed(() => true),
            );
            expect(refusal).toBe(true);
          }
          expect(yield* isOpen).toBe(true);
          expect(
            server.tools.flatMap(({ tool }) =>
              /answer-review|answer_review|no_need/.test(JSON.stringify(tool)) ? [tool.name] : [],
            ),
          ).toEqual([]);
          const { thread: _thread, ...outside } = invocation;
          const fromOutside = yield* review(
            { action: "withdraw", reviewId },
            {
              ...outside,
              thread: undefined,
              client: {
                sessionId: "outside-client",
                label: "Outside agent",
                access: "full-access" as const,
                linked: false,
              },
            },
          ).pipe(
            Effect.map(({ isError }) => isError === true),
            Effect.orElseSucceed(() => true),
          );
          expect(fromOutside).toBe(true);
          expect(yield* isOpen).toBe(true);
          expect((yield* review({ action: "withdraw", reviewId })).isError).not.toBe(true);
          expect(yield* isOpen).toBe(false);
          const closedAssignment = yield* invoke("delegate_task", {
            task: "Help with the completed goal",
            goalId,
            isolation: "worktree",
          });
          expect(closedAssignment.isError).toBe(true);
          expect(closedAssignment.content[0]).toMatchObject({
            type: "text",
            text: expect.stringContaining("The goal must be open in this environment."),
          });
          const initiativeRename = yield* invoke("weave_thread_group_update", {
            groupId,
            action: "rename",
            name: "Service reliability",
          });
          expect(initiativeRename.isError).not.toBe(true);
          const initiativeNotes = yield* invoke("weave_thread_group_update", {
            groupId,
            action: "set_notes",
            notes: "Covers every service.",
          });
          expect(initiativeNotes.isError).not.toBe(true);
          const folderId = GroupId.make("3d6c1a52-7e0b-4f4d-8a35-90b1c2d3e4f5");
          const createFolder = {
            action: "create_group",
            groupId: folderId,
            name: "Platform",
            threadIds: [parentThreadId],
          };
          const nest = { action: "move", groupId, parentId: folderId };
          expect((yield* invoke("weave_thread_group_update", createFolder)).isError).not.toBe(true);
          expect((yield* invoke("weave_thread_group_update", nest)).isError).not.toBe(true);
          expect(
            (yield* groups.list()).memberships
              .filter((membership) => membership.groupId === folderId)
              .map(({ thread }) => thread.threadId),
          ).toEqual([parentThreadId]);
          const underInitiative = yield* invoke("weave_thread_group_update", {
            action: "move",
            groupId: folderId,
            parentId: groupId,
          });
          expect(underInitiative.content[0]).toMatchObject({
            type: "text",
            text: expect.stringContaining("only under a folder"),
          });
          const organized = (yield* groups.list()).groups;
          expect(organized.find(({ id }) => id === folderId)).toMatchObject({
            name: "Platform",
            kind: "group",
            parentId: null,
            homeProject: { projectId },
          });
          expect(organized.find(({ id }) => id === groupId)).toMatchObject({
            name: "Service reliability",
            notes: "Covers every service.",
            parentId: folderId,
          });
          const renest = yield* invoke("weave_thread_group_update", { ...nest, parentId: null });
          expect(renest.isError).not.toBe(true);
          expect(
            (yield* groups.list()).groups.find(({ id }) => id === groupId)?.parentId,
          ).toBeNull();
          const cleared = yield* invoke("weave_thread_group_update", {
            groupId,
            action: "clear_lead",
          });
          expect(cleared.isError).not.toBe(true);
          const anotherLead = ThreadId.make("other-goal-lead");
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("other-goal-lead-create"),
            threadId: anotherLead,
            projectId,
            title: "Another initiative lead",
            modelSelection: codexSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "user",
            creationSource: "web",
          });
          const assignOtherLead = {
            commandId: CommandId.make("assign-another-goal-lead"),
            commands: [
              { type: "membership.add", groupId, threadId: anotherLead },
              { type: "group.set-lead", groupId, threadId: anotherLead },
            ],
          } as const;
          yield* groups.dispatch(assignOtherLead);
          const withoutLead = yield* invoke("weave_thread_group_update", {
            action: "set_status",
            groupId: goalId,
            status: null,
          });
          expect(withoutLead.isError).not.toBe(true);
          expect((yield* groups.list()).groups.find(({ id }) => id === goalId)?.status).toBeNull();
          const remoteAssignment = yield* invoke("delegate_task", {
            task: "Help on another machine",
            goalId,
            target: { environmentId: "another-environment" },
          });
          expect(remoteAssignment.content[0]).toMatchObject({
            type: "text",
            text: expect.stringContaining("same environment"),
          });
          const reclaimed = yield* invoke("weave_thread_group_update", {
            groupId,
            action: "set_lead",
          });
          expect(reclaimed.isError).not.toBe(true);
          const linkedInvocation = {
            ...invocation,
            client: {
              sessionId: "linked-client",
              label: "Another environment",
              access: "approval-required" as const,
              linked: true,
            },
          };
          expect((yield* invoke("weave_group_list", { groupId }, linkedInvocation)).isError).toBe(
            true,
          );
          const anotherTicket = ticket("BW-3", "7f4c1f0a-6f2b-4a52-9a36-0d6f1f3a5b14");
          expect(
            (yield* invoke("weave_thread_group_update", anotherTicket, linkedInvocation)).isError,
          ).toBe(true);
          expect(
            (yield* invoke("weave_thread_group_update", attach, linkedInvocation)).isError,
          ).toBe(true);
          const readOnlyInvocation = {
            ...linkedInvocation,
            client: { ...linkedInvocation.client, access: "read-only" as const, linked: false },
          };
          expect(
            (yield* invoke("weave_thread_group_update", attach, readOnlyInvocation)).isError,
          ).toBe(true);
          const denied = yield* invoke(
            "weave_thread_group_update",
            { groupId: goalId, action: "rename", name: "From a linked environment" },
            linkedInvocation,
          );
          expect(denied.content[0]).toMatchObject({
            type: "text",
            text: expect.stringContaining("cannot change this environment's goals"),
          });
          const fencedAssignment = yield* invoke(
            "delegate_task",
            { task: "Help with this goal locally", goalId },
            linkedInvocation,
          );
          expect(fencedAssignment.isError).toBe(true);
          expect(fencedAssignment.content[0]).toMatchObject({
            type: "text",
            text: expect.stringContaining("cannot assign a goal in this environment"),
          });
          const removed = yield* invoke("weave_thread_group_update", { groupId, action: "remove" });
          expect(removed.isError).not.toBe(true);
          expect((yield* groups.list()).groups[0]?.leadThread).toBeNull();
          const program = {
            ...invocation,
            thread: undefined,
            client: {
              sessionId: "program",
              label: " Release\u202e\nbot ",
              access: "full-access" as const,
            },
          };
          const byProgram = { kind: "system", program: "Release bot" };
          const link = { groupId, threadId: parentThreadId };
          const joined = yield* invoke(
            "weave_thread_group_update",
            { ...link, action: "add" },
            program,
          );
          expect(joined.isError).not.toBe(true);
          const byOutsider = yield* groups.history({ initiativeId: groupId, limit: 1 });
          expect(byOutsider.entries[0]).toMatchObject({
            actor: byProgram,
            changes: [{ entity: "membership", after: { addedBy: byProgram } }],
          });
          const left = yield* invoke(
            "weave_thread_group_update",
            { ...link, action: "remove" },
            { ...program, client: { ...program.client, label: "\u3164 \u2800" } },
          );
          expect(left.isError).not.toBe(true);
          const byNameless = yield* groups.history({ initiativeId: groupId, limit: 1 });
          expect(byNameless.entries[0]?.actor).toEqual({
            kind: "system",
            program: "Unnamed program",
          });
          yield* groups.dispatch({
            ...assignOtherLead,
            commandId: CommandId.make("restore-other-goal-lead"),
          });

          const initiativeId = GroupId.make("6b0f3c1e-5a2d-4c8e-9f17-2d4b8a9c0e31");
          const createInitiative = {
            action: "create_initiative",
            groupId: initiativeId,
            name: "Checkout reliability",
            threadIds: [anotherLead],
            leadThreadId: parentThreadId,
          };
          const linkedWithThreads = yield* invoke(
            "weave_thread_group_update",
            createInitiative,
            linkedInvocation,
          );
          expect(linkedWithThreads.content[0]).toMatchObject({
            type: "text",
            text: expect.stringContaining("capability_denied"),
          });
          const linkedEmpty = yield* invoke(
            "weave_thread_group_update",
            { action: "create_initiative", groupId: initiativeId, name: "Checkout reliability" },
            linkedInvocation,
          );
          expect(linkedEmpty.content[0]).toMatchObject({
            type: "text",
            text: expect.stringContaining("cannot change this environment's goals"),
          });
          const missingMember = yield* invoke("weave_thread_group_update", {
            ...createInitiative,
            threadIds: [ThreadId.make("missing-initiative-member")],
          });
          expect(missingMember.isError).toBe(true);
          expect((yield* groups.list()).groups.some(({ id }) => id === initiativeId)).toBe(false);
          const created = yield* invoke("weave_thread_group_update", createInitiative);
          expect(created.isError).not.toBe(true);
          const afterCreate = yield* groups.list();
          expect(afterCreate.groups.find(({ id }) => id === initiativeId)).toMatchObject({
            name: "Checkout reliability",
            kind: "initiative",
            homeProject: { projectId },
            leadThread: { threadId: parentThreadId },
          });
          expect(
            afterCreate.memberships
              .filter(({ groupId: memberOf }) => memberOf === initiativeId)
              .map(({ thread }) => thread.threadId)
              .toSorted(),
          ).toEqual([anotherLead, parentThreadId].toSorted());
          const reused = yield* invoke("weave_thread_group_update", {
            action: "create_initiative",
            groupId: initiativeId,
            name: "Overwritten",
          });
          expect(reused.isError).toBe(true);
          const afterReuse = yield* groups.list();
          expect(afterReuse.groups.find(({ id }) => id === initiativeId)).toMatchObject({
            name: "Checkout reliability",
            leadThread: { threadId: parentThreadId },
          });

          // Another project's initiative, led by a full-access thread, beside the caller's own.
          const otherProjectId = ProjectId.make("reorganize-other-project");
          const otherLead = ThreadId.make("reorganize-other-lead");
          const otherInitiativeId = GroupId.make("8a1f6c2e-0b3d-4e5f-9a7c-1d2e3f4a5b6c");
          const otherGoalId = GroupId.make("8a1f6c2e-0b3d-4e5f-9a7c-1d2e3f4a5b6d");
          const ownGoalId = GroupId.make("8a1f6c2e-0b3d-4e5f-9a7c-1d2e3f4a5b6e");
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("reorganize-other-lead-create"),
            threadId: otherLead,
            projectId: otherProjectId,
            title: "Other project lead",
            modelSelection: codexSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "user",
            creationSource: "web",
          });
          yield* createGroupProject(otherProjectId);
          yield* groups.dispatch({
            commandId: CommandId.make("seed-other-project-initiative"),
            commands: [
              {
                type: "group.create",
                groupId: otherInitiativeId,
                kind: "initiative",
                homeProjectId: otherProjectId,
                name: "Other project",
              },
              { type: "membership.add", groupId: otherInitiativeId, threadId: otherLead },
              { type: "group.set-lead", groupId: otherInitiativeId, threadId: otherLead },
              {
                type: "group.create",
                groupId: otherGoalId,
                kind: "goal",
                parentId: otherInitiativeId,
                name: "Other goal",
              },
              {
                type: "group.create",
                groupId: ownGoalId,
                kind: "goal",
                parentId: initiativeId,
                name: "Own goal",
              },
              { type: "group.move", groupId: otherInitiativeId, parentId: folderId },
            ],
          });
          const reorganize = {
            rename: { action: "rename", groupId: otherInitiativeId, name: "Renamed" },
            close: { action: "set_status", groupId: otherInitiativeId, status: "done" },
            notes: { action: "set_notes", groupId: otherInitiativeId, notes: "Edited" },
            nest: { action: "move", groupId: otherInitiativeId, parentId: null },
            renameFolder: { action: "rename", groupId: folderId, name: "Renamed folder" },
            takeGoal: { action: "move", groupId: otherGoalId, parentId: initiativeId },
            giveGoal: { action: "move", groupId: ownGoalId, parentId: otherInitiativeId },
          };
          const editGoal = { action: "rename", groupId: otherGoalId, name: "Edited goal" };
          const asCaller = <A, E, R>(path: string, value: unknown, use: Effect.Effect<A, E, R>) =>
            Effect.acquireUseRelease(
              sql<{ readonly payload: string }>`SELECT payload_json AS payload
                FROM orchestration_v2_projection_threads WHERE thread_id = ${parentThreadId}`.pipe(
                Effect.tap(
                  () => sql`UPDATE orchestration_v2_projection_threads
                    SET payload_json = json_set(payload_json, ${path}, json(${JSON.stringify(value)}))
                    WHERE thread_id = ${parentThreadId}`,
                ),
              ),
              () => use,
              ([row]) =>
                sql`UPDATE orchestration_v2_projection_threads
                  SET payload_json = ${row!.payload} WHERE thread_id = ${parentThreadId}`.pipe(
                  Effect.orDie,
                ),
            );
          const refuseAll = (message: string, changes: ReadonlyArray<Record<string, unknown>>) =>
            Effect.gen(function* () {
              const before = yield* groups.list();
              for (const change of changes) {
                const refused = yield* invoke("weave_thread_group_update", change);
                expect(refused.content[0]).toMatchObject({
                  type: "text",
                  text: expect.stringContaining(message),
                });
              }
              expect(yield* groups.list()).toEqual(before);
              const edited = yield* invoke("weave_thread_group_update", editGoal);
              expect(edited.isError).not.toBe(true);
            });
          const clearOtherLead = { action: "clear_lead", groupId: otherInitiativeId };
          const takeOtherLead = { action: "set_lead", groupId: otherInitiativeId };
          const vacantId = GroupId.make("8a1f6c2e-0b3d-4e5f-9a7c-1d2e3f4a5b70");
          yield* groups.dispatch({
            commandId: CommandId.make("seed-vacant-initiative"),
            commands: [
              {
                type: "group.create",
                groupId: vacantId,
                kind: "initiative",
                homeProjectId: projectId,
                name: "Vacant",
              },
              { type: "group.set-lead", groupId: folderId, threadId: parentThreadId },
            ],
          });
          const newFolder = {
            action: "create_group",
            groupId: "8a1f6c2e-0b3d-4e5f-9a7c-1d2e3f4a5b6f",
            name: "New folder",
          };
          yield* asCaller(
            "$.runtimeMode",
            "approval-required",
            Effect.gen(function* () {
              const cleared = yield* invoke("weave_thread_group_update", clearOtherLead);
              const closed = yield* invoke("weave_thread_group_update", reorganize.close);
              const target = (yield* groups.list()).groups.find(
                ({ id }) => id === otherInitiativeId,
              );
              expect({
                cleared: cleared.isError !== true,
                closed: closed.isError !== true,
                status: target?.status,
                lead: target?.leadThread?.threadId,
              }).toEqual({ cleared: false, closed: false, status: "active", lead: otherLead });
              yield* refuseAll("broader modes than this thread", [
                ...Object.values(reorganize),
                clearOtherLead,
                takeOtherLead,
              ]);
              // An initiative nobody leads is open to take, and a lead may always step down.
              for (const change of [
                { action: "add", groupId: vacantId },
                { action: "set_lead", groupId: vacantId },
                { action: "clear_lead", groupId: vacantId },
              ])
                expect((yield* invoke("weave_thread_group_update", change)).isError).not.toBe(true);
              const own = yield* invoke("weave_thread_group_update", {
                action: "rename",
                groupId: initiativeId,
                name: "Checkout",
              });
              expect(own.isError).not.toBe(true);
            }),
          );
          yield* asCaller(
            "$.interactionMode",
            "plan",
            refuseAll("broader modes than this thread", [reorganize.close]),
          );
          yield* asCaller(
            "$.lineage.relationshipToParent",
            "subagent",
            refuseAll("Report the change to your lead", [
              ...Object.values(reorganize),
              { action: "rename", groupId: initiativeId, name: "From a helper" },
              clearOtherLead,
              takeOtherLead,
              { action: "remove", groupId: otherInitiativeId, threadId: otherLead },
              { action: "set_lead", groupId: vacantId },
              { action: "set_lead", groupId: folderId, threadId: otherLead },
            ]).pipe(
              Effect.andThen(
                invoke("weave_thread_group_update", {
                  action: "create_initiative",
                  groupId: "8a1f6c2e-0b3d-4e5f-9a7c-1d2e3f4a5b71",
                  name: "Started by a helper",
                  leadThreadId: otherLead,
                }),
              ),
              Effect.tap((created) => Effect.sync(() => expect(created.isError).not.toBe(true))),
              // A helper leading a plain group may still step down.
              Effect.andThen(
                invoke("weave_thread_group_update", { action: "clear_lead", groupId: folderId }),
              ),
              Effect.tap((cleared) => Effect.sync(() => expect(cleared.isError).not.toBe(true))),
            ),
          );
          yield* asCaller(
            "$.linkOrigin",
            { sessionId: "full-link", label: "Another environment", access: "full-access" },
            refuseAll("cannot reorganize this environment's", [
              ...Object.values(reorganize),
              newFolder,
            ]),
          );
          for (const change of [
            reorganize.takeGoal,
            reorganize.giveGoal,
            reorganize.nest,
            reorganize.rename,
            reorganize.notes,
            reorganize.renameFolder,
            reorganize.close,
            { action: "add", groupId: otherInitiativeId },
            takeOtherLead,
          ])
            expect((yield* invoke("weave_thread_group_update", change)).isError).not.toBe(true);
          const reorganized = new Map(
            (yield* groups.list()).groups.map((group) => [group.id, group]),
          );
          expect(reorganized.get(otherInitiativeId)).toMatchObject({
            name: "Renamed",
            notes: "Edited",
            status: "done",
            parentId: null,
          });
          expect(reorganized.get(otherGoalId)?.parentId).toBe(initiativeId);
          expect(reorganized.get(ownGoalId)?.parentId).toBe(otherInitiativeId);
        }

        const delegationStartSequence = yield* orchestrator.getThreadEventSequence(parentThreadId);
        const delegatedCall = yield* invoke("delegate_task", {
          task: delegatedPrompt,
          ...(label === "distinct" ? { goalId } : {}),
          target: {
            providerInstanceId: codexInstanceId,
            model: codexModel,
          },
          mode: "async",
          clientRequestId: "delegate-codex-replay-1",
        });
        const delegatedStart = yield* decodeDelegateTaskResult(
          delegatedCall.structuredContent,
        ).pipe(Effect.orDie);
        expect(delegatedStart.childRunId).not.toBeNull();
        if (label === "distinct") {
          const groups = yield* groupsAsUser;
          const child = delegatedStart.childThreadId;
          expect(child).not.toBeNull();
          expect((yield* groups.list()).memberships).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                groupId: goalId,
                relation: "member",
                thread: expect.objectContaining({ threadId: child }),
              }),
            ]),
          );
        }
        yield* orchestrator
          .streamStoredEventsFrom({
            threadId: parentThreadId,
            afterSequence: delegationStartSequence,
          })
          .pipe(
            Stream.filter(
              (stored) =>
                stored.event.type === "context-transfer.created" &&
                stored.event.payload.type === "subagent_result" &&
                stored.event.payload.sourceThreadId === delegatedStart.childThreadId &&
                stored.event.payload.sourcePoint.runId === delegatedStart.childRunId,
            ),
            Stream.runHead,
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.die("Delegated result transfer was not created."),
                onSome: () => Effect.void,
              }),
            ),
          );
        const delegatedStatusCall = yield* invoke("task_status", {
          taskId: delegatedStart.taskId,
        });
        const delegated = yield* decodeDelegateTaskResult(
          delegatedStatusCall.structuredContent,
        ).pipe(Effect.orDie);
        expect(delegated).toMatchObject({
          status: "completed",
          summary: noted(delegatedResult),
          providerInstanceId: codexInstanceId,
          hasPendingChildRuns: false,
          latestTerminalRunId: delegated.childRunId,
          latestTerminalStatus: "completed",
          latestTerminalSummary: null,
          latestTerminalResultContextTransferId: null,
        });
        expect(delegated.resultContextTransferId).not.toBeNull();

        const delegatedChild = yield* orchestrator.getThreadProjection(
          localChild(delegated.childThreadId),
        );
        expect(delegatedChild.thread.lineage.relationshipToParent).toBe("subagent");
        expect(isProviderNativeSubagentThread(delegatedChild.thread)).toBe(false);
        const followupStartSequence = yield* orchestrator.getThreadEventSequence(
          localChild(delegated.childThreadId),
        );
        const invalidReply = yield* invoke("weave_thread_send", {
          threadId: localChild(delegated.childThreadId),
          message: cancellationPrompt,
          replyTo: 99,
        });
        expect(invalidReply.isError).toBe(true);
        expect(invalidReply.content).toEqual([
          expect.objectContaining({ text: expect.stringContaining("replyTo 99") }),
        ]);
        const runningFollowupCall = yield* invoke("weave_thread_send", {
          threadId: localChild(delegated.childThreadId),
          message: cancellationPrompt,
          replyTo: 1,
          clientRequestId: "delegated-child-replay-running-1",
        });
        const runningFollowup = yield* decodeThreadSendResult(
          runningFollowupCall.structuredContent,
        ).pipe(Effect.orDie);
        expect(runningFollowup).toHaveProperty(
          "replyToMessageId",
          "message:mcp-replay-parent:start",
        );
        const sentMessages = yield* orchestrator.getThreadRecords(
          localChild(delegated.childThreadId),
          ["messages"],
          { messageIds: [runningFollowup.messageId] },
        );
        expect(sentMessages.messages[0]?.origin).toMatchObject({
          kind: "thread",
          replyToMessageId: "message:mcp-replay-parent:start",
        });
        yield* orchestrator
          .streamStoredEventsFrom({
            threadId: localChild(delegated.childThreadId),
            afterSequence: followupStartSequence,
          })
          .pipe(
            Stream.filter(
              (stored) =>
                stored.event.type === "provider-turn.updated" &&
                stored.event.payload.status === "running",
            ),
            Stream.runHead,
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.die("Follow-up provider turn did not start."),
                onSome: () => Effect.void,
              }),
            ),
          );

        if (label === "distinct") {
          const groups = yield* groupsAsUser;
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const helperId = localChild(delegated.childThreadId);
          const helper = (yield* orchestrator.getThreadProjection(helperId)).thread;
          const arcId = (yield* groups.list()).groups.find(({ id }) => id === goalId)!.parentId!;
          const linkId = GroupDocumentLinkId.make("5b7a1f0e-3c6d-4e2b-8f91-0a2b3c4d5e6f");
          const text = "Every request carries a trace.";
          yield* fs.makeDirectory(path.join(cwd, "docs"), { recursive: true });
          yield* fs.writeFileString(path.join(cwd, "docs/arc.md"), text);
          const relateDelegator = (commandId: string, relation: "member" | "watches") =>
            groups.dispatch({
              commandId: CommandId.make(commandId),
              commands: [
                { type: "membership.add", groupId: arcId, threadId: parentThreadId },
                {
                  type: "membership.set-relation",
                  groupId: arcId,
                  threadId: parentThreadId,
                  relation,
                },
              ],
            });
          yield* relateDelegator("delegator-joins-arc", "member");
          const source = {
            kind: "project" as const,
            environmentId: invocation.environmentId,
            projectId,
            path: "docs/arc.md",
          };
          yield* groups.dispatch({
            commandId: CommandId.make("attach-arc-document"),
            commands: [
              {
                type: "group.attach-document",
                groupId: arcId,
                linkId,
                source,
                choice: "reference",
              },
            ],
          });
          const helperScope = {
            ...invocation,
            requestNamespace: "mcp-arc-document-helper",
            thread: { ...invocation.thread!, threadId: helperId },
          };
          const listArcDocuments = invoke("weave_group_list", { groupId: arcId }, helperScope);
          // The replay's orchestrator has another environment id, so the assignment is added here.
          const assignGoal = (threadId: ThreadId) =>
            groups.dispatch(
              {
                commandId: CommandId.make(`assign-goal-by:${threadId}`),
                commands: [
                  { type: "membership.remove", groupId: goalId, threadId: helperId },
                  { type: "membership.add", groupId: goalId, threadId: helperId },
                ],
              },
              { kind: "thread", environmentId: invocation.environmentId, threadId },
            );
          yield* assignGoal(helperId);
          expect((yield* listArcDocuments).isError).toBe(true);
          yield* assignGoal(parentThreadId);
          const listed = yield* listArcDocuments;
          expect(listed.isError, JSON.stringify(listed.content)).not.toBe(true);
          const link = decodeDocumentLinks(listed.structuredContent).documentLinks.find(
            ({ id }) => id === linkId,
          );
          if (link?.source.kind !== "project") throw new Error("The helper has no document link");
          expect(yield* fs.readFileString(path.join(helper.worktreePath!, link.source.path))).toBe(
            text,
          );
          const target = { groupId: arcId, linkId, expectedRevision: link.revision };
          for (const change of [
            { action: "detach_document", ...target },
            { action: "set_document_loading", ...target, choice: "full" },
            {
              action: "attach_document",
              groupId: arcId,
              linkId: "5b7a1f0e-3c6d-4e2b-8f91-0a2b3c4d5e70",
              source: { ...source, path: "docs/other.md" },
              choice: "full",
            },
          ]) {
            const refused = yield* invoke("weave_thread_group_update", change, helperScope);
            expect(refused.isError).toBe(true);
            expect(refused.content[0]).toMatchObject({
              text: expect.stringContaining("a source within its scope"),
            });
          }
          yield* relateDelegator("delegator-only-watches-arc", "watches");
          expect((yield* listArcDocuments).isError).toBe(true);
          yield* relateDelegator("delegator-rejoins-arc", "member");
        }

        const queuedFollowupCall = yield* invoke("weave_thread_send", {
          threadId: localChild(delegated.childThreadId),
          message: queuedFollowupPrompt,
          mode: "queue",
          clientRequestId: "delegated-child-replay-queued-1",
        });
        const queuedFollowup = yield* decodeThreadSendResult(
          queuedFollowupCall.structuredContent,
        ).pipe(Effect.orDie);
        expect(queuedFollowup).toMatchObject({
          status: "queued",
          delivery: "queued",
        });

        const pendingProjection = yield* orchestrator.getThreadProjection(
          localChild(delegated.childThreadId),
        );
        const followupTasks = (yield* orchestrator.getThreadProjection(
          parentThreadId,
        )).subagents.filter(
          (task) => task.childThreadId === delegated.childThreadId && task.id !== delegated.taskId,
        );
        expect(followupTasks).toHaveLength(2);
        expect(followupTasks.every((task) => task.result === null)).toBe(true);
        expect(followupTasks.map((task) => task.id)).toEqual([
          runningFollowup.taskId,
          queuedFollowup.taskId,
        ]);
        expect(pendingProjection.runs.find((run) => run.id === delegated.childRunId)?.status).toBe(
          "completed",
        );
        expect(pendingProjection.runs.find((run) => run.id === runningFollowup.runId)?.status).toBe(
          "running",
        );
        expect(pendingProjection.runs.find((run) => run.id === queuedFollowup.runId)?.status).toBe(
          "queued",
        );
        expect(
          (yield* orchestrator.getThreadProjection(parentThreadId)).runs.some(
            (run) => run.status === "running",
          ),
        ).toBe(true);

        const pendingStatusCall = yield* invoke("task_status", {
          taskId: delegated.taskId,
        });
        const pendingStatus = yield* decodeDelegateTaskResult(
          pendingStatusCall.structuredContent,
        ).pipe(Effect.orDie);
        expect(pendingStatus).toMatchObject({
          childRunId: delegated.childRunId,
          status: "completed",
          summary: noted(delegatedResult),
          resultContextTransferId: delegated.resultContextTransferId,
          hasPendingChildRuns: true,
          latestTerminalRunId: delegated.childRunId,
          latestTerminalStatus: "completed",
          latestTerminalSummary: null,
          latestTerminalResultContextTransferId: null,
        });

        const finalSequence = yield* orchestrator.getThreadEventSequence(
          localChild(delegated.childThreadId),
        );
        const interruptCall = yield* invoke("weave_thread_interrupt", {
          threadId: localChild(delegated.childThreadId),
          runId: runningFollowup.runId,
          reason: "Allow the queued replay follow-up to run.",
          clientRequestId: "interrupt-delegated-child-replay-1",
        });
        const interrupt = yield* decodeThreadInterruptResult(interruptCall.structuredContent).pipe(
          Effect.orDie,
        );
        expect(interrupt).toMatchObject({
          runId: runningFollowup.runId,
          status: "interrupt_requested",
        });
        yield* orchestrator
          .streamStoredEventsFrom({
            threadId: localChild(delegated.childThreadId),
            afterSequence: finalSequence,
          })
          .pipe(
            Stream.filter(
              (stored) =>
                stored.event.type === "run.updated" &&
                stored.event.payload.id === queuedFollowup.runId &&
                stored.event.payload.status === "completed",
            ),
            Stream.runHead,
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.die("Queued follow-up did not complete."),
                onSome: () => Effect.void,
              }),
            ),
          );

        const finalProjection = yield* orchestrator.getThreadProjection(
          localChild(delegated.childThreadId),
        );
        expect(finalProjection.runs.find((run) => run.id === runningFollowup.runId)?.status).toBe(
          "interrupted",
        );
        expect(finalProjection.runs.find((run) => run.id === queuedFollowup.runId)?.status).toBe(
          "completed",
        );
        expect(
          finalProjection.turnItems.find(
            (item) => item.runId === runningFollowup.runId && item.type === "run_interrupt_result",
          ),
        ).toMatchObject({
          message: "Stopped by an agent: Allow the queued replay follow-up to run.",
        });
        yield* orchestrator
          .streamStoredEventsFrom({
            threadId: parentThreadId,
            afterSequence: finalSequence,
          })
          .pipe(
            Stream.filter(
              (stored) =>
                stored.event.type === "subagent.updated" &&
                stored.event.payload.id === followupTasks[1]!.id &&
                stored.event.payload.status === "completed",
            ),
            Stream.runHead,
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.die("Follow-up task did not settle."),
                onSome: () => Effect.void,
              }),
            ),
          );
        const finishedParent = yield* orchestrator.getThreadProjection(parentThreadId);
        expect(
          finishedParent.subagents.find((task) => task.id === followupTasks[0]!.id)?.status,
        ).toBe("interrupted");
        expect(
          finishedParent.subagents.find((task) => task.id === followupTasks[1]!.id),
        ).toMatchObject({
          status: "completed",
          result: noted(result),
        });
        expect(
          finishedParent.contextTransfers.filter(
            (transfer) =>
              transfer.type === "subagent_result" &&
              transfer.sourceThreadId === delegated.childThreadId,
          ),
        ).toHaveLength(3);
        expect(
          finishedParent.subagents.find((task) => task.id === followupTasks[1]!.id)
            ?.completionDelivery?.state,
        ).toBe("claimed");
        const finalStatusCall = yield* invoke("task_status", {
          taskId: delegated.taskId,
        });
        const finalStatus = yield* decodeDelegateTaskResult(finalStatusCall.structuredContent).pipe(
          Effect.orDie,
        );
        expect(finalStatus).toMatchObject({
          childRunId: delegated.childRunId,
          status: "completed",
          summary: noted(delegatedResult),
          resultContextTransferId: delegated.resultContextTransferId,
          hasPendingChildRuns: false,
          latestTerminalRunId: queuedFollowup.runId,
          latestTerminalStatus: "completed",
          latestTerminalSummary: latestSummary,
        });
        const followupTransfer = finishedParent.contextTransfers.find(
          (transfer) =>
            transfer.type === "subagent_result" &&
            transfer.sourcePoint.runId === queuedFollowup.runId,
        );
        expect(followupTransfer).toBeDefined();
        expect(finalStatus.latestTerminalResultContextTransferId).toBe(followupTransfer?.id);
        expect(finalStatus.latestTerminalResultContextTransferId).not.toBe(
          delegated.resultContextTransferId,
        );
        const transferReads: Array<string> = [];
        // The thread-shell read's marked rewind subquery, the one reviewed exception.
        const shellRewindTransferReads: Array<string> = [];
        const messageReads: Array<string> = [];
        const runReads: Array<string> = [];
        const projectionTableReads: Array<string> = [];
        const acknowledgementReads: Array<string> = [];
        const tracer = Tracer.make({
          span(options) {
            const span = new Tracer.NativeSpan(options);
            const end = span.end.bind(span);
            span.end = (endTime, exit) => {
              end(endTime, exit);
              const query = span.attributes.get("db.query.text");
              if (typeof query !== "string") return;
              let parent = Option.getOrUndefined(span.parent);
              while (parent?._tag === "Span") {
                if (
                  parent.name === "Orchestrator.dispatchDelegatedTaskCompletionDeliveryResolution"
                ) {
                  acknowledgementReads.push(query);
                  break;
                }
                parent = Option.getOrUndefined(parent.parent);
              }
              for (const [, table] of query.matchAll(/FROM orchestration_v2_projection_(\w+)/gi)) {
                projectionTableReads.push(table!);
              }
              if (/SELECT[\s\S]*FROM orchestration_v2_projection_context_transfers/i.test(query)) {
                (query.includes(SHELL_REWIND_TRANSFER_READ)
                  ? shellRewindTransferReads
                  : transferReads
                ).push(query);
              }
              if (/SELECT\s+payload_json\s+FROM orchestration_v2_projection_runs/i.test(query)) {
                runReads.push(query);
              }
              if (
                /SELECT\s+payload_json\s+FROM orchestration_v2_projection_messages/i.test(query)
              ) {
                messageReads.push(query);
              }
            };
            return span;
          },
        });
        const wait = yield* invoke(
          "weave_thread_wait",
          { threadId: delegated.childThreadId, runId: queuedFollowup.runId },
          { ...invocation, thread: undefined },
        ).pipe(Effect.withTracer(tracer));
        expect(wait.isError).not.toBe(true);
        const expectedWait = {
          threadId: delegated.childThreadId,
          runId: queuedFollowup.runId,
          status: "completed",
          timedOut: false,
        };
        expect(wait.structuredContent).toEqual(expectedWait);
        expect(messageReads).toEqual([]);
        expect(transferReads).toHaveLength(0);
        expect(shellRewindTransferReads.length).toBeGreaterThan(0);
        for (const query of shellRewindTransferReads) {
          // The exception holds only while the read stays behind the rewound-fork CASE guard.
          expect(query.match(/FROM orchestration_v2_projection_context_transfers/gi)).toHaveLength(
            1,
          );
          expect(query).toMatch(SHELL_REWIND_CASE_GUARD);
        }
        const settledWait = yield* invoke(
          "weave_thread_wait",
          {
            threadId: delegated.childThreadId,
            runId: queuedFollowup.runId,
            untilDelegatedWorkSettled: true,
          },
          { ...invocation, thread: undefined },
        ).pipe(Effect.withTracer(tracer));
        expect(settledWait.isError).not.toBe(true);
        expect(settledWait.structuredContent).toMatchObject({
          ...expectedWait,
          resultRun: { runId: queuedFollowup.runId, status: "completed" },
        });
        expect(messageReads.length).toBeGreaterThan(0);
        expect(
          messageReads.filter((query) => query.includes("$.notification.source.kind")),
        ).toHaveLength(1);
        // The orchestrator's restart-continuation guard still reads its own records.
        expect(
          messageReads.filter((query) => !query.includes("$.notification.source.kind")),
        ).toHaveLength(1);
        const parentlessRead = yield* invoke(
          "weave_thread_read",
          {
            threadId: delegated.childThreadId,
            limit: 100,
            maxCharsPerItem: result === "😀" ? 1 : 50_000,
          },
          { ...invocation, thread: undefined },
        ).pipe(Effect.withTracer(tracer));
        expect(parentlessRead.isError).not.toBe(true);
        expect(transferReads).toHaveLength(0);
        const afterParentlessRead = yield* orchestrator.getThreadProjection(parentThreadId);
        expect(
          afterParentlessRead.subagents.find((task) => task.id === queuedFollowup.taskId)
            ?.completionDelivery?.state,
        ).toBe("claimed");

        const read = yield* invoke("weave_thread_read", {
          threadId: delegated.childThreadId,
          limit: 100,
          ...(result === "😀" ? { maxCharsPerItem: 1 } : {}),
        }).pipe(Effect.withTracer(tracer));
        expect(read.isError).not.toBe(true);
        expect(transferReads.length).toBeGreaterThan(0);
        const firstPage = yield* decodeThreadRead(read.structuredContent);
        expect(firstPage.note).toBe(toolUse ? undefined : NO_TOOL_USE_NOTE.trim());
        const finalItem = firstPage.items.find((item) => item.text === result.slice(0, 500));
        expect(finalItem).toBeDefined();
        if (result.length > 500) {
          yield* invoke("weave_thread_read", {
            threadId: delegated.childThreadId,
            itemId: finalItem!.itemId,
            textOffset: result.length,
          });
        } else {
          expect(read.structuredContent).toEqual(parentlessRead.structuredContent);
        }
        let text = finalItem!.text ?? "";
        let nextTextOffset = finalItem?.nextTextOffset ?? null;
        while (nextTextOffset !== null) {
          const beforeContinuation = yield* orchestrator.getThreadProjection(parentThreadId);
          expect(
            beforeContinuation.subagents.find((task) => task.id === queuedFollowup.taskId)
              ?.completionDelivery?.state,
          ).toBe("claimed");
          const continuation = yield* invoke("weave_thread_read", {
            threadId: delegated.childThreadId,
            itemId: finalItem!.itemId,
            textOffset: nextTextOffset,
            maxCharsPerItem: 50_000,
          }).pipe(Effect.withTracer(tracer));
          const nextPage = yield* decodeThreadRead(continuation.structuredContent);
          text += nextPage.items[0]?.text ?? "";
          nextTextOffset = nextPage.items[0]?.nextTextOffset ?? null;
        }
        expect(text).toBe(result);
        // The acknowledgement reads the task and its spawning run by id, not the parent's history.
        expect(acknowledgementReads.length > 0).toBe(result.length <= 500);
        expect(
          acknowledgementReads.filter(
            (query) =>
              /FROM orchestration_v2_projection_(nodes|run_attempts)\b/.test(query) ||
              (/FROM orchestration_v2_projection_runs\b/.test(query) &&
                !query.includes("AND run_id IN")) ||
              (/FROM orchestration_v2_projection_subagents\b/.test(query) &&
                !query.includes("AND subagent_id IN")),
          ),
        ).toEqual([]);
        const afterRead = yield* orchestrator.getThreadProjection(parentThreadId);
        expect(
          afterRead.subagents.find((task) => task.id === queuedFollowup.taskId)?.completionDelivery
            ?.state,
          // Read in parts, no page showed the whole answer.
        ).toBe(result.length > 500 ? "claimed" : "acknowledged");

        if (label === "distinct") {
          const stoppedEdit = yield* invoke(
            "weave_thread_group_update",
            { groupId: goalId, action: "set_notes", notes: "Do not persist this." },
            {
              ...invocation,
              thread: { ...invocation.thread!, threadId: localChild(delegated.childThreadId) },
            },
          );
          expect(stoppedEdit.isError).toBe(true);
          expect(stoppedEdit.content[0]).toMatchObject({
            type: "text",
            text: expect.stringContaining(
              "The calling provider no longer owns an active thread run.",
            ),
          });
        }
        const messageReadsBeforeCapabilities = messageReads.length;
        const tableReadsBeforeCapabilities = projectionTableReads.length;
        const capabilities = yield* invoke("orchestrator_capabilities", {}).pipe(
          Effect.withTracer(tracer),
        );
        expect(capabilities.isError).not.toBe(true);
        expect(messageReads).toHaveLength(messageReadsBeforeCapabilities);
        // The caller check reads only the thread row, never its history.
        expect(new Set(projectionTableReads.slice(tableReadsBeforeCapabilities))).toEqual(
          new Set(["threads"]),
        );
        const runReadsBeforeStatus = runReads.length;
        const transferReadsBeforeStatus = transferReads.length;
        const threadRecordReadsBeforeStatus = threadRecordReads.length;
        const statusAgain = yield* invoke("task_status", { taskId: delegated.taskId }).pipe(
          Effect.withTracer(tracer),
        );
        expect(statusAgain.isError).not.toBe(true);
        // A task wait reads result transfers and runs from the child; the parent's stay unread.
        expect(runReads).toHaveLength(runReadsBeforeStatus + 1);
        expect(transferReads).toHaveLength(transferReadsBeforeStatus + 1);
        expect(
          threadRecordReads
            .slice(threadRecordReadsBeforeStatus)
            .filter(({ fields }) => fields.includes("runs") || fields.includes("contextTransfers"))
            .map(({ threadId }) => threadId),
        ).toEqual([delegated.childThreadId]);
      }).pipe(Effect.provide(layerTest));
    }),
  );
});
