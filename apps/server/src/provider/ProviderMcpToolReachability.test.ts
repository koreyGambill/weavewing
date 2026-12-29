// @effect-diagnostics nodeBuiltinImport:off
import * as NodeStream from "node:stream";

import { NodeHttpServer } from "@effect/platform-node";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ThreadId,
} from "@weave/contracts";
import { AcpRegistryAdapterV2Driver } from "@weave/provider-acp-registry/server";
import * as AcpRegistrySupport from "@weave/provider-acp-registry/server/AcpRegistrySupport";
import { makeAcpRegistryAdapterV2 } from "@weave/provider-acp-registry/testing";
import {
  AcpProviderCapabilitiesV2,
  makeAcpAdapterV2,
  type AcpAdapterV2RuntimeInput,
} from "@weave/provider-acp/server/adapter";
import type * as AcpSessionRuntime from "@weave/provider-acp/server/AcpSessionRuntime";
import { makeAcpMcpOverAcpBridge } from "@weave/provider-acp/server/mcpOverAcpBridge";
import * as IdAllocator from "@weave/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@weave/provider-core/server/McpProviderSessions";
import { MCP_TOOL_EXPOSURE_HEADER } from "@weave/provider-core/server/mcpSession";
import * as ProviderAdapter from "@weave/provider-core/server/ProviderAdapter";
import { makeCursorAgentOptions } from "@weave/provider-cursor/testing";
import { FxDriver } from "@weave/provider-fx/server";
import { makeFxAdapterV2 } from "@weave/provider-fx/testing";
import { GrokDriver } from "@weave/provider-grok/server";
import { makeGrokAdapterV2 } from "@weave/provider-grok/testing";
import { KiroDriver } from "@weave/provider-kiro/server";
import { makeKiroAdapterV2 } from "@weave/provider-kiro/testing";
import * as TestProviderHost from "@weave/provider-testing/TestProviderHost";
import { resolveSelfInvocation } from "@weave/shared/nodeRuntime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpBody, HttpClient, HttpRouter, HttpServer } from "effect/http";

import { AssetSigner } from "../assets/AssetSigner.ts";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { ServerConfig } from "../config.ts";
import * as DevelopmentEnvironmentLifecycle from "../developmentEnvironments/DevelopmentEnvironmentLifecycle.ts";
import * as DevelopmentEnvironments from "../developmentEnvironments/DevelopmentEnvironments.ts";
import { DeviceService } from "../device/DeviceService.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { EnvironmentThemeService } from "../environmentTheme.ts";
import { GitWorkflowService } from "../git/GitWorkflowService.ts";
import { runAcpMcpStdioBridge } from "../mcp/AcpMcpStdioBridge.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as McpToolAccessTestkit from "../mcp/McpToolAccess.testkit.ts";
import * as McpToolCatalog from "../mcp/McpToolCatalog.ts";
import * as McpToolExposure from "../mcp/McpToolExposure.ts";
import { PreviewAutomationBroker } from "../mcp/PreviewAutomationBroker.ts";
import { MonitoringDialogue } from "../monitoring/MonitoringDialogue.ts";
import { NotificationService } from "../notifications/NotificationService.ts";
import { makeAntigravityAdapterV2 } from "../orchestration-v2/Adapters/AntigravityAdapterV2.ts";
import {
  CLAUDE_PROVIDER,
  makeClaudeQueryOptions,
} from "../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { ProviderAdapterRegistryV2 } from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { ThreadLaunchService } from "../orchestration-v2/ThreadLaunchService.ts";
import { GroupService } from "../orchestration-v2/groups/GroupService.ts";
import { McpServerRequests } from "../orchestration-v2/McpServerRequests.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ThreadSearch } from "../orchestration-v2/ThreadSearch.ts";
import { PeerForwarding } from "../peer/PeerForwarding.ts";
import { PeerLinkRequests } from "../peer/PeerLinkRequests.ts";
import { PeerLinks } from "../peer/PeerLinks.ts";
import { RemoteDelegation } from "../peer/RemoteDelegation.ts";
import { XwingEnvironmentPull } from "../peer/XwingEnvironmentPull.ts";
import { PreviewManager } from "../preview/Manager.ts";
import { PreviewBrowser } from "../preview/PreviewBrowser.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectCloneTracker } from "../project/ProjectCloneTracker.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ProjectSetupScriptRunner } from "../project/ProjectSetupScriptRunner.ts";
import { PullRequestReviewGuideService } from "../pullRequest/PullRequestReviewGuideService.ts";
import { PullRequestService } from "../pullRequest/PullRequestService.ts";
import { HostResources } from "../resourceTelemetry/HostResources.ts";
import { ScheduledTaskService } from "../scheduledTasks/ScheduledTaskService.ts";
import { SecretRequests } from "../secrets/SecretRequests.ts";
import * as ServerSettings from "../serverSettings.ts";
import { SourceControlRepositoryService } from "../sourceControl/SourceControlRepositoryService.ts";
import { CalendarService } from "../calendar/CalendarService.ts";
import * as Terminal from "../terminal/Manager.ts";
import * as ApprovalHistory from "../orchestration-v2/ApprovalHistory.ts";
import * as ContextRecords from "../threadInsights/ContextRecords.ts";
import { ThreadMarks } from "../threadWorkspace/ThreadMarks.ts";
import { ThreadWorkspace } from "../threadWorkspace/ThreadWorkspace.ts";
import { ThreadRecord } from "../threadRecord/ThreadRecord.ts";
import * as Decisions from "../decisions/Decisions.ts";
import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
import { VcsProcess } from "../vcs/VcsProcess.ts";
import { VcsStatusBroadcaster } from "../vcs/VcsStatusBroadcaster.ts";
import { BUILT_IN_DRIVERS } from "./builtInDrivers.ts";
import { DocumentText } from "./DocumentText.ts";
import { ProviderRegistry } from "./ProviderRegistry.ts";
import * as CommentService from "../comments/CommentService.ts";

const environmentId = EnvironmentId.make("environment-tool-reachability");
const decodeAcpRegistrySettings = Schema.decodeUnknownEffect(
  AcpRegistryAdapterV2Driver.configSchema,
);
const ALL_TEST_CAPABILITIES: ReadonlyArray<McpInvocationContext.McpCapability> = [
  "preview",
  "orchestration",
  "worktree",
  "device",
  "terminal",
  "pull-requests",
  "questions",
  "context-rewind",
  "context-rewind-turn",
];

const ANTIGRAVITY_SAFE_DIRECT_BYTES = 16_000;

const ACP_DRIVERS = new Set(["antigravity", "acpRegistry", "kiro", "grok", "fx"]);
const NON_ACP_DRIVERS = new Set(["codex", "claudeAgent", "cursor", "pi", "opencode", "muse"]);

const toolHandlerServices = Layer.mergeAll(
  Layer.mock(McpServerRequests)({}),
  Layer.mock(GroupService)({}),
  Layer.mock(ThreadRecord)({}),
  Layer.mock(Decisions.Decisions)({}),
  Layer.mock(MonitoringDialogue)({}),
  Layer.mock(XwingEnvironmentPull)({}),
  Layer.mock(NotificationService)({}),
  Layer.mock(AssetSigner)({}),
  Layer.mock(DeviceService)({}),
  Layer.mock(DocumentText)({}),
  Layer.mock(EnvironmentThemeService)({
    read: () => Effect.succeed({ current: "", themes: [] }),
  }),
  Layer.mock(GitVcsDriver)({}),
  Layer.mock(VcsProcess)({}),
  Layer.mock(GitWorkflowService)({}),
  Layer.mock(ManagedProjectFolders)({ namedProjectsRoot: "" }),
  Layer.mock(DevelopmentEnvironments.DevelopmentEnvironments)({}),
  Layer.mock(DevelopmentEnvironmentLifecycle.DevelopmentEnvironmentLifecycle)({}),
  Layer.mock(OrchestratorV2)({}),
  Layer.mock(PeerForwarding)({}),
  Layer.mock(PeerLinkRequests)({}),
  Layer.mock(PeerLinks)({}),
  Layer.mock(PreviewAutomationBroker)({}),
  Layer.mock(PreviewBrowser)({}),
  Layer.mock(PreviewManager)({}),
  Layer.mock(ProjectCloneTracker)({}),
  Layer.mock(ProjectService)({}),
  Layer.mock(ProjectSetupScriptRunner)({}),
  Layer.mock(ProviderAdapterRegistryV2)({}),
  Layer.mock(ProviderRegistry)({}),
  Layer.mock(PullRequestReviewGuideService)({}),
  Layer.mock(PullRequestService)({}),
  Layer.mock(RemoteDelegation)({}),
  Layer.mock(ThreadWorkspace)({}),
  Layer.mock(ThreadMarks)({}),
  Layer.mock(ScheduledTaskService)({}),
  Layer.mock(CalendarService)({}),
  Layer.mock(HostResources)({}),
  Layer.mock(SecretRequests)({}),
  ServerConfig.layerTest(process.cwd(), { prefix: "weave-provider-mcp-reachability-" }),
  Layer.mock(ServerEnvironment)({}),
  Layer.mock(ServerSecretStore)({}),
  ServerSettings.layerTest(),
  Layer.mock(SourceControlRepositoryService)({}),
  Layer.mock(ThreadLaunchService)({}),
  Layer.mock(CommentService.CommentService)({}),
  Layer.mock(Terminal.TerminalManager)({}),
  Layer.mock(ThreadManagementService)({
    getThreadShell: (threadId) => Effect.succeed(McpToolAccessTestkit.liveThreadShell(threadId)),
  }),
  Layer.mock(ThreadSearch)({}),
  Layer.mock(ContextRecords.ContextRecords)({}),
  Layer.mock(ApprovalHistory.ApprovalHistory)({}),
  Layer.mock(VcsStatusBroadcaster)({}),
).pipe(
  Layer.provideMerge(
    TestProviderHost.layer().pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          IdAllocator.layer,
          McpProviderSessions.layer,
        ),
      ),
    ),
  ),
);

type CapturedMcpRuntimeInput = Partial<
  Pick<AcpAdapterV2RuntimeInput, "mcpServers" | "httpMcpServers" | "acpMcpServers">
>;

function makeCapturingRuntime(captured: Array<CapturedMcpRuntimeInput>) {
  return (input: CapturedMcpRuntimeInput) =>
    Effect.sync(() => {
      captured.push(input);
      return {
        handleRequestPermission: () => Effect.void,
        handleElicitation: () => Effect.void,
        handleMcpConnect: () => Effect.void,
        handleMcpMessage: () => Effect.void,
        handleMcpDisconnect: () => Effect.void,
        handleMcpNotification: () => Effect.void,
        handleReadTextFile: () => Effect.void,
        handleWriteTextFile: () => Effect.void,
        handleCreateTerminal: () => Effect.void,
        handleTerminalOutput: () => Effect.void,
        handleTerminalWaitForExit: () => Effect.void,
        handleTerminalKill: () => Effect.void,
        handleTerminalRelease: () => Effect.void,
        handleSessionUpdate: () => Effect.void,
        handleElicitationComplete: () => Effect.void,
        handleUnknownExtRequest: () => Effect.void,
        handleUnknownExtNotification: () => Effect.void,
        handleExtRequest: () => Effect.void,
        handleExtNotification: () => Effect.void,
        initialize: () =>
          Effect.succeed({
            protocolVersion: 1,
            agentCapabilities: { mcpCapabilities: { http: true } },
          }),
        authenticate: () => Effect.void,
        start: () =>
          Effect.succeed({
            sessionId: "captured-session",
            initializeResult: {
              protocolVersion: 1,
              agentCapabilities: { mcpCapabilities: { http: true } },
            },
            sessionSetupResult: {
              sessionId: "captured-session",
              configOptions: [
                {
                  id: "model",
                  name: "Model",
                  type: "select" as const,
                  currentValue: "default",
                  options: [{ value: "default", name: "Default" }],
                },
                {
                  id: "mode",
                  name: "Mode",
                  type: "select" as const,
                  currentValue: "ask",
                  options: [{ value: "ask", name: "Ask" }],
                },
              ],
              modes: { currentModeId: "ask", availableModes: [{ id: "ask", name: "Ask" }] },
              models: null,
            },
            modelConfigId: "model",
          }),
        getEvents: () => Stream.empty,
        drainEvents: Effect.void,
        getModeState: Effect.succeed({
          currentModeId: "ask",
          availableModes: [{ id: "ask", name: "Ask" }],
        }),
        getConfigOptions: Effect.succeed([
          {
            id: "model",
            name: "Model",
            type: "select" as const,
            currentValue: "default",
            options: [{ value: "default", name: "Default" }],
          },
          {
            id: "mode",
            name: "Mode",
            type: "select" as const,
            currentValue: "ask",
            options: [{ value: "ask", name: "Ask" }],
          },
        ]),
        configOptionChanges: Stream.empty,
        setMode: () => Effect.succeed({}),
        setModel: () => Effect.void,
        setSessionModel: () => Effect.succeed({}),
        setConfigOption: () => Effect.succeed({ configOptions: [] }),
        prompt: () => Effect.succeed({ stopReason: "end_turn" as const }),
        cancel: Effect.void,
        loadSession: () => Effect.die("unused"),
        resumeSession: () => Effect.die("unused"),
        forkSession: () => Effect.die("unused"),
        closeSession: () => Effect.succeed({}),
        deleteSession: () => Effect.succeed({}),
        listSessions: () => Effect.succeed({ sessions: [] }),
        listProviders: Effect.succeed({ providers: [] }),
        setProvider: () => Effect.succeed({}),
        disableProvider: () => Effect.succeed({}),
        logout: Effect.succeed({}),
        request: () => Effect.succeed({}),
        extRequest: () => Effect.succeed(null),
        extNotification: () => Effect.void,
      } as unknown as AcpSessionRuntime.AcpSessionRuntime["Service"];
    });
}

it("every registered provider driver is covered for Weave MCP tool reachability", () => {
  const builtInKinds = BUILT_IN_DRIVERS.map((driver) => String(driver.driverKind)).toSorted();
  const coveredKinds = [...ACP_DRIVERS, ...NON_ACP_DRIVERS].toSorted();
  expect(builtInKinds).toEqual(coveredKinds);
});

it.effect(
  "only verified ACP flavors defer Weave tools and every provider can reach every Weave tool",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const scopes = new Map<string, McpInvocationContext.McpThreadInvocationScope>();
        const registerScope = (token: string, provider: string) => {
          scopes.set(token, {
            environmentId,
            requestNamespace: token,
            thread: {
              threadId: ThreadId.make(`thread-${token}`),
              providerSessionId: token,
              providerInstanceId: ProviderInstanceId.make(provider),
            },
            client: undefined,
            capabilities: new Set(ALL_TEST_CAPABILITIES),
            issuedAt: 1,
          });
        };

        const mcpRegistryLayer = Layer.mock(McpSessionRegistry.McpSessionRegistry)({
          resolve: (token) => Effect.succeed(scopes.get(token)),
        });

        const serverLayer = McpHttpServer.layerMcpTransport(
          Layer.mergeAll(McpHttpServer.layerTools, McpHttpServer.layerToolSearch),
        ).pipe(
          Layer.provide(mcpRegistryLayer),
          Layer.provide(McpToolCatalog.layer),
          Layer.provide(toolHandlerServices),
        );

        const appContext = yield* HttpRouter.serve(serverLayer, {
          disableListenLog: true,
          disableLogger: true,
        }).pipe(Layer.provideMerge(NodeHttpServer.layerTest), Layer.build);
        const httpClient = yield* HttpClient.HttpClient.pipe(Effect.provide(appContext));

        const rpcSession = (token: string, extraHeaders: Record<string, string>) =>
          Effect.gen(function* () {
            const headers = {
              accept: "application/json, text/event-stream",
              authorization: `Bearer ${token}`,
              ...extraHeaders,
            };
            const init = yield* httpClient.post("/mcp", {
              headers,
              body: HttpBody.text(
                JSON.stringify({
                  jsonrpc: "2.0",
                  id: 1,
                  method: "initialize",
                  params: {
                    protocolVersion: "2025-06-18",
                    capabilities: {},
                    clientInfo: { name: "reachability-probe", version: "1.0.0" },
                  },
                }),
                "application/json",
              ),
            });
            const sessionId = init.headers["mcp-session-id"]!;
            let nextId = 2;
            const call = (method: string, params: object) =>
              Effect.gen(function* () {
                const id = nextId++;
                const response = yield* httpClient.post("/mcp", {
                  headers: {
                    ...headers,
                    "mcp-session-id": sessionId,
                    "mcp-protocol-version": "2025-06-18",
                  },
                  body: HttpBody.text(
                    JSON.stringify({ jsonrpc: "2.0", id, method, params }),
                    "application/json",
                  ),
                });
                const text = yield* response.text;
                const messages = text
                  .split("\n")
                  .filter((line) => line.startsWith("data: ") || line.startsWith("{"))
                  .map(
                    (line) => JSON.parse(line.replace(/^data: /u, "")) as Record<string, unknown>,
                  );
                return {
                  messages,
                  reply: messages.find((message) => message.id === id) as {
                    result?: {
                      tools?: ReadonlyArray<{
                        name: string;
                        description?: string;
                        inputSchema?: unknown;
                      }>;
                      structuredContent?: unknown;
                    };
                  },
                };
              });
            return { call };
          });

        // Query the full set of tools an eager HTTP client (Claude Code, Codex, Cursor, OpenCode,
        // Muse) lists from the real McpHttpServer for this session's capabilities and settings.
        registerScope("eager-http", "claudeAgent");
        const eager = yield* rpcSession("eager-http", {});
        const eagerToolList = (yield* eager.call("tools/list", {})).reply.result?.tools ?? [];
        const eagerNames = eagerToolList.map((tool) => tool.name);
        expect(eagerNames.length).toBeGreaterThanOrEqual(80);
        // Include the five largest tools Antigravity dropped when exposed eagerly.
        for (const largeTool of [
          "schedule_task",
          "weave_thread_launch",
          "delegate_task",
          "weave_thread_transfer",
          "weave_thread_send",
        ]) {
          expect(eagerNames).toContain(largeTool);
        }

        const selfInvocation = yield* resolveSelfInvocation();
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const captureFlavor = <E, R>(
          name: string,
          makeAdapter: (
            captured: Array<CapturedMcpRuntimeInput>,
          ) => Effect.Effect<ProviderAdapter.ProviderAdapterV2["Service"], E, R>,
        ) =>
          Effect.gen(function* () {
            const captured: Array<CapturedMcpRuntimeInput> = [];
            const threadId = ThreadId.make(`thread-acp-${name}`);
            yield* mcpSessions.set({
              environmentId,
              threadId,
              providerSessionId: `session-${name}`,
              providerInstanceId: ProviderInstanceId.make(name),
              endpoint: "http://127.0.0.1:43123/mcp",
              authorizationHeader: `Bearer token-${name}`,
              browserToolsAvailable: true,
              tools: {
                fingerprint: "test-tools",
                servers: [
                  {
                    name: "user-http",
                    transport: { type: "http", url: "http://127.0.0.1:9999/mcp", headers: [] },
                  },
                ],
                disabledSkills: [],
              },
            });
            const adapter = yield* makeAdapter(captured);
            const modelSelection = {
              instanceId: ProviderInstanceId.make(name),
              model: "default",
            };
            const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
              cwd: process.cwd(),
              runtimeMode: "approval-required",
              interactionMode: "default",
            });
            yield* Effect.scoped(
              Effect.gen(function* () {
                const session = yield* adapter.openSession({
                  threadId,
                  providerSessionId: ProviderSessionId.make(`provider-session-${name}`),
                  modelSelection,
                  runtimePolicy,
                });
                yield* session.ensureThread({ threadId, modelSelection, runtimePolicy });
              }),
            );
            return captured[0]!;
          });

        const acpRegistryCatalogMock = Layer.mock(AcpRegistrySupport.AcpRegistryCatalog)({
          resolve: () => Effect.die("makeRuntime bypassed"),
        });

        const antigravityInput = yield* captureFlavor("antigravity", (captured) =>
          makeAntigravityAdapterV2({
            instanceId: ProviderInstanceId.make("antigravity"),
            selfInvocation,
            makeRuntime: makeCapturingRuntime(captured),
            withProcess: (_stop, task) => task,
            defaultModel: Effect.undefined,
          }),
        );
        const copilotSettings = yield* decodeAcpRegistrySettings({
          source: "registry",
          agentId: "github-copilot-cli",
        });
        const copilotInput = yield* captureFlavor("copilot", (captured) =>
          makeAcpRegistryAdapterV2({
            instanceId: ProviderInstanceId.make("copilot"),
            selfInvocation,
            settings: copilotSettings,
            environment: {},
            makeRuntime: makeCapturingRuntime(captured),
          }).pipe(Effect.provide(acpRegistryCatalogMock)),
        );
        const commandCodeSettings = yield* decodeAcpRegistrySettings({
          source: "local",
          commandPath: "/usr/local/bin/cmdc",
          commandArgs: ["acp"],
        });
        const commandCodeInput = yield* captureFlavor("command-code", (captured) =>
          makeAcpRegistryAdapterV2({
            instanceId: ProviderInstanceId.make("command-code"),
            selfInvocation,
            settings: commandCodeSettings,
            environment: {},
            makeRuntime: makeCapturingRuntime(captured),
          }).pipe(Effect.provide(acpRegistryCatalogMock)),
        );
        const geminiSettings = yield* decodeAcpRegistrySettings({
          source: "registry",
          agentId: "gemini",
        });
        const geminiInput = yield* captureFlavor("gemini", (captured) =>
          makeAcpRegistryAdapterV2({
            instanceId: ProviderInstanceId.make("gemini"),
            selfInvocation,
            settings: geminiSettings,
            environment: {},
            makeRuntime: makeCapturingRuntime(captured),
          }).pipe(Effect.provide(acpRegistryCatalogMock)),
        );
        const kiroInput = yield* captureFlavor("kiro", (captured) =>
          makeKiroAdapterV2({
            instanceId: ProviderInstanceId.make("kiro"),
            selfInvocation,
            settings: { ...KiroDriver.defaultConfig(), binaryPath: "kiro-cli" },
            environment: {},
            makeRuntime: makeCapturingRuntime(captured),
          }),
        );
        const grokInput = yield* captureFlavor("grok", (captured) =>
          makeGrokAdapterV2({
            instanceId: ProviderInstanceId.make("grok"),
            selfInvocation,
            settings: { ...GrokDriver.defaultConfig(), binaryPath: "grok" },
            environment: {},
            hostPlatform: "darwin",
            makeRuntime: makeCapturingRuntime(captured),
          }),
        );
        const fxInput = yield* captureFlavor("fx", (captured) =>
          makeFxAdapterV2({
            instanceId: ProviderInstanceId.make("fx"),
            selfInvocation,
            settings: { ...FxDriver.defaultConfig(), binaryPath: "fx" },
            environment: {},
            makeRuntime: makeCapturingRuntime(captured),
          }),
        );

        const localSettings = yield* decodeAcpRegistrySettings({
          source: "local",
          commandPath: "/usr/local/bin/custom-acp-agent",
          commandArgs: ["acp"],
        });
        const localInput = yield* captureFlavor("local-agent", (captured) =>
          makeAcpRegistryAdapterV2({
            instanceId: ProviderInstanceId.make("local-agent"),
            selfInvocation,
            settings: localSettings,
            environment: {},
            makeRuntime: makeCapturingRuntime(captured),
          }).pipe(Effect.provide(acpRegistryCatalogMock)),
        );

        // Only flavors verified to relist on notifications/tools/list_changed defer Weave tools.
        // Unverified ACP flavors (including arbitrary local registry agents) stay eager so they
        // never lose optional tools when caching tools/list, and user MCP servers stay out of
        // weave's HTTP headers.
        for (const [label, input, expectsHttp, expectsDeferred] of [
          ["antigravity", antigravityInput, true, true],
          ["copilot", copilotInput, true, true],
          ["command-code", commandCodeInput, true, false],
          ["gemini", geminiInput, false, false],
          ["kiro", kiroInput, false, false],
          ["grok", grokInput, false, false],
          ["fx", fxInput, false, false],
          ["local-agent", localInput, false, false],
        ] as const) {
          const stdioWeave = input.mcpServers?.find((server) => server.name === "weave");
          const stdioArgs = stdioWeave && "args" in stdioWeave ? stdioWeave.args : [];
          if (expectsDeferred) {
            expect(stdioArgs, `${label} stdio args`).toContain("--defer-tools");
          } else {
            expect(stdioArgs, `${label} stdio args`).not.toContain("--defer-tools");
          }
          if (expectsHttp) {
            const httpWeave = input.httpMcpServers?.find((server) => server.name === "weave");
            expect(
              httpWeave && "headers" in httpWeave ? httpWeave.headers : [],
              `${label} http headers`,
            ).toEqual([
              { name: "Authorization", value: `Bearer token-${label}` },
              ...(expectsDeferred ? [{ name: MCP_TOOL_EXPOSURE_HEADER, value: "deferred" }] : []),
            ]);
          }
        }

        // Deferred HTTP session (Antigravity / Copilot / Command Code): small initial payload,
        // and every Weave tool becomes listed via tool_search + notifications/tools/list_changed.
        registerScope("deferred-http", "antigravity");
        const deferred = yield* rpcSession("deferred-http", {
          [MCP_TOOL_EXPOSURE_HEADER]: "deferred",
        });
        const initialList = yield* deferred.call("tools/list", {});
        const initialTools = initialList.reply.result?.tools ?? [];
        const initialNames = initialTools.map((tool) => tool.name).toSorted();
        expect(initialNames).toEqual([
          "delegate_task",
          "orchestrator_capabilities",
          "task_status",
          McpToolExposure.TOOL_SEARCH,
        ]);
        expect(Buffer.byteLength(JSON.stringify(initialTools), "utf8")).toBeLessThan(
          ANTIGRAVITY_SAFE_DIRECT_BYTES,
        );

        for (const target of [
          "schedule_task",
          "weave_thread_launch",
          "weave_thread_transfer",
          "weave_thread_send",
        ]) {
          const searchResult = yield* deferred.call("tools/call", {
            name: McpToolExposure.TOOL_SEARCH,
            arguments: { query: target },
          });
          expect(
            searchResult.messages.some(
              (message) => message.method === "notifications/tools/list_changed",
            ),
            `list_changed after searching ${target}`,
          ).toBe(true);
        }
        const afterSearch = yield* deferred.call("tools/list", {});
        const afterNames = (afterSearch.reply.result?.tools ?? []).map((tool) => tool.name);
        for (const target of [
          "delegate_task",
          "schedule_task",
          "weave_thread_launch",
          "weave_thread_transfer",
          "weave_thread_send",
        ]) {
          expect(afterNames).toContain(target);
        }

        // Verify every Weave tool an eager client sees is reachable either directly or via tool_search,
        // and that searching the entire catalog in one session stays within Antigravity's budget.
        const listedSchemaBytes = (
          tools: ReadonlyArray<{ name: string; description?: string; inputSchema?: unknown }>,
        ) =>
          Buffer.byteLength(
            JSON.stringify(
              tools.map(({ name, description, inputSchema }) => ({
                name,
                description,
                inputSchema,
              })),
            ),
            "utf8",
          );
        registerScope("deferred-all", "antigravity");
        const deferredAll = yield* rpcSession("deferred-all", {
          [MCP_TOOL_EXPOSURE_HEADER]: "deferred",
        });
        const initialAllTools =
          (yield* deferredAll.call("tools/list", {})).reply.result?.tools ?? [];
        const listedAll = new Set(initialAllTools.map((tool) => tool.name));
        let firstOptionalTool: string | undefined;
        for (const toolName of eagerNames) {
          if (listedAll.has(toolName)) continue;
          firstOptionalTool ??= toolName;
          const searched = yield* deferredAll.call("tools/call", {
            name: McpToolExposure.TOOL_SEARCH,
            arguments: { query: toolName },
          });
          const returned = (
            searched.reply.result?.structuredContent as {
              tools?: ReadonlyArray<{ name: string }>;
            }
          )?.tools;
          expect(
            returned?.some((entry) => entry.name === toolName),
            `tool_search did not find ${toolName}`,
          ).toBe(true);
          const listedAfter = (yield* deferredAll.call("tools/list", {})).reply.result?.tools ?? [];
          expect(
            listedAfter.some((tool) => tool.name === toolName),
            `${toolName} missing from tools/list immediately after tool_search`,
          ).toBe(true);
          expect(
            listedSchemaBytes(listedAfter),
            `accumulated tools/list payload exceeded budget after searching ${toolName}`,
          ).toBeLessThan(48_000);
        }
        const finalListedTools =
          (yield* deferredAll.call("tools/list", {})).reply.result?.tools ?? [];
        const finalListed = new Set(finalListedTools.map((tool) => tool.name));
        expect(finalListedTools.length).toBeLessThan(eagerNames.length);
        for (const directName of [
          "delegate_task",
          "orchestrator_capabilities",
          "task_status",
          McpToolExposure.TOOL_SEARCH,
        ]) {
          expect(finalListed.has(directName), `${directName} evicted from tools/list`).toBe(true);
        }
        // Searching an evicted tool reloads it while staying bounded.
        if (firstOptionalTool !== undefined && !finalListed.has(firstOptionalTool)) {
          yield* deferredAll.call("tools/call", {
            name: McpToolExposure.TOOL_SEARCH,
            arguments: { query: firstOptionalTool },
          });
          const reloadedTools =
            (yield* deferredAll.call("tools/list", {})).reply.result?.tools ?? [];
          expect(reloadedTools.some((tool) => tool.name === firstOptionalTool)).toBe(true);
          expect(listedSchemaBytes(reloadedTools)).toBeLessThan(48_000);
        }

        // Verify the stdio bridge and MCP-over-ACP bridge also expose deferred tools & list_changed
        // against the real McpHttpServer over HTTP.
        const { address } = yield* HttpServer.HttpServer.pipe(Effect.provide(appContext));
        if (!("port" in address)) {
          return yield* Effect.die("Expected a TCP address for the test MCP HTTP server.");
        }
        const liveMcpUrl = `http://127.0.0.1:${address.port}/mcp`;

        registerScope("deferred-stdio", "kiro");
        const stdioInput = new NodeStream.PassThrough();
        const stdioOutput: Array<string> = [];
        const stdioFiber = yield* runAcpMcpStdioBridge({
          endpoint: liveMcpUrl,
          authorization: "Bearer deferred-stdio",
          deferMcpTools: true,
          input: stdioInput,
          output: { write: (chunk) => stdioOutput.push(chunk) },
        }).pipe(Effect.forkChild);
        stdioInput.write(
          `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "stdio-probe", version: "1.0.0" } } })}\n`,
        );
        stdioInput.write(
          `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })}\n`,
        );
        stdioInput.write(
          `${JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "tool_search", arguments: { query: "schedule_task" } } })}\n`,
        );
        stdioInput.end();
        yield* Fiber.join(stdioFiber);
        const stdioMessages = stdioOutput.map(
          (line) =>
            JSON.parse(line) as {
              id?: number;
              method?: string;
              result?: { tools?: Array<{ name: string }> };
            },
        );
        expect(
          stdioMessages
            .find((message) => message.id === 2)
            ?.result?.tools?.map((tool) => tool.name)
            .toSorted(),
        ).toEqual(["delegate_task", "orchestrator_capabilities", "task_status", "tool_search"]);
        expect(
          stdioMessages.some((message) => message.method === "notifications/tools/list_changed"),
        ).toBe(true);

        registerScope("deferred-acp-tunnel", "copilot");
        const tunnelNotifications: Array<unknown> = [];
        const tunnel = yield* makeAcpMcpOverAcpBridge({
          endpoint: liveMcpUrl,
          authorization: "Bearer deferred-acp-tunnel",
          deferMcpTools: true,
          allocateConnectionId: Effect.succeed("conn-1"),
        });
        const { connectionId } = yield* tunnel.connect({ serverId: "weave" });
        yield* tunnel.message({
          connectionId,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "acp-tunnel-probe", version: "1.0.0" },
          },
        });
        const tunnelInitial = (yield* tunnel.message({
          connectionId,
          method: "tools/list",
          params: {},
        })) as { tools: ReadonlyArray<{ name: string }> };
        expect(tunnelInitial.tools.map((tool) => tool.name).toSorted()).toEqual([
          "delegate_task",
          "orchestrator_capabilities",
          "task_status",
          "tool_search",
        ]);
        yield* tunnel.message(
          {
            connectionId,
            method: "tools/call",
            params: { name: "tool_search", arguments: { query: "schedule_task" } },
          },
          (notification) =>
            Effect.sync(() => {
              tunnelNotifications.push(notification);
            }),
        );
        expect(tunnelNotifications).toContainEqual({
          connectionId,
          method: "notifications/tools/list_changed",
          params: {},
        });
        const tunnelAfter = (yield* tunnel.message({
          connectionId,
          method: "tools/list",
          params: {},
        })) as { tools: ReadonlyArray<{ name: string }> };
        expect(tunnelAfter.tools.map((tool) => tool.name)).toContain("schedule_task");
        yield* tunnel.dispose;

        // Drive the wired ACP adapter MCP handlers end-to-end: search -> adapter-forwarded
        // list_changed notification -> relist -> invoke the newly listed deferred tool.
        registerScope("wired-acp-deferred", "antigravity");
        const wiredThreadId = ThreadId.make("thread-wired-acp-deferred");
        yield* mcpSessions.set({
          environmentId,
          threadId: wiredThreadId,
          providerSessionId: "wired-acp-deferred",
          providerInstanceId: ProviderInstanceId.make("wired-acp-deferred"),
          endpoint: liveMcpUrl,
          authorizationHeader: "Bearer wired-acp-deferred",
          browserToolsAvailable: true,
        });
        type WiredConnect = Parameters<
          AcpSessionRuntime.AcpSessionRuntime["Service"]["handleMcpConnect"]
        >[0];
        type WiredMessage = Parameters<
          AcpSessionRuntime.AcpSessionRuntime["Service"]["handleMcpMessage"]
        >[0];
        type WiredNotification = Parameters<
          AcpSessionRuntime.AcpSessionRuntime["Service"]["handleMcpNotification"]
        >[0];
        type WiredDisconnect = Parameters<
          AcpSessionRuntime.AcpSessionRuntime["Service"]["handleMcpDisconnect"]
        >[0];
        let onConnect: WiredConnect | undefined;
        let onMessage: WiredMessage | undefined;
        let onNotification: WiredNotification | undefined;
        let onDisconnect: WiredDisconnect | undefined;
        const wiredNotifications: Array<unknown> = [];
        const wiredAdapter = yield* makeAcpAdapterV2({
          instanceId: ProviderInstanceId.make("wired-acp-deferred"),
          selfInvocation,
          flavor: {
            driver: ProviderDriverKind.make("antigravity"),
            capabilities: AcpProviderCapabilitiesV2,
            mcpOverHttp: true,
            mcpToolExposure: "deferred",
            makeRuntime: (input) =>
              makeCapturingRuntime([])(input).pipe(
                Effect.map((base) => ({
                  ...base,
                  handleMcpConnect: (handler: WiredConnect) =>
                    Effect.sync(() => {
                      onConnect = handler;
                    }),
                  handleMcpMessage: (handler: WiredMessage) =>
                    Effect.sync(() => {
                      onMessage = handler;
                    }),
                  handleMcpNotification: (handler: WiredNotification) =>
                    Effect.sync(() => {
                      onNotification = handler;
                    }),
                  handleMcpDisconnect: (handler: WiredDisconnect) =>
                    Effect.sync(() => {
                      onDisconnect = handler;
                    }),
                  notifyMcp: (notification: unknown) =>
                    Effect.sync(() => {
                      wiredNotifications.push(notification);
                    }),
                })),
              ),
          },
        });
        const wiredModel = {
          instanceId: ProviderInstanceId.make("wired-acp-deferred"),
          model: "default",
        };
        const wiredPolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          cwd: process.cwd(),
          runtimeMode: "approval-required",
          interactionMode: "default",
        });
        const reqCtx = { requestId: "wired-test", method: "mcp/message" };
        yield* Effect.scoped(
          Effect.gen(function* () {
            const session = yield* wiredAdapter.openSession({
              threadId: wiredThreadId,
              providerSessionId: ProviderSessionId.make("provider-session-wired-acp-deferred"),
              modelSelection: wiredModel,
              runtimePolicy: wiredPolicy,
            });
            yield* session.ensureThread({
              threadId: wiredThreadId,
              modelSelection: wiredModel,
              runtimePolicy: wiredPolicy,
            });
            expect(onConnect).toBeDefined();
            expect(onMessage).toBeDefined();
            expect(onNotification).toBeDefined();
            expect(onDisconnect).toBeDefined();

            const wiredConn = yield* onConnect!({ serverId: "weave" }, reqCtx);
            yield* onMessage!(
              {
                connectionId: wiredConn.connectionId,
                method: "initialize",
                params: {
                  protocolVersion: "2025-06-18",
                  capabilities: {},
                  clientInfo: { name: "wired-acp-agent", version: "1.0.0" },
                },
              },
              reqCtx,
            );
            yield* onNotification!({
              connectionId: wiredConn.connectionId,
              method: "notifications/initialized",
            });
            const before = (yield* onMessage!(
              { connectionId: wiredConn.connectionId, method: "tools/list", params: {} },
              reqCtx,
            )) as { tools: ReadonlyArray<{ name: string }> };
            expect(before.tools.map((tool) => tool.name).toSorted()).toEqual([
              "delegate_task",
              "orchestrator_capabilities",
              "task_status",
              "tool_search",
            ]);

            yield* onMessage!(
              {
                connectionId: wiredConn.connectionId,
                method: "tools/call",
                params: { name: "tool_search", arguments: { query: "weave_theme_read" } },
              },
              reqCtx,
            );
            expect(wiredNotifications).toContainEqual({
              connectionId: wiredConn.connectionId,
              method: "notifications/tools/list_changed",
              params: {},
            });

            const relisted = (yield* onMessage!(
              { connectionId: wiredConn.connectionId, method: "tools/list", params: {} },
              reqCtx,
            )) as { tools: ReadonlyArray<{ name: string }> };
            expect(relisted.tools.map((tool) => tool.name)).toContain("weave_theme_read");

            const called = (yield* onMessage!(
              {
                connectionId: wiredConn.connectionId,
                method: "tools/call",
                params: { name: "weave_theme_read", arguments: {} },
              },
              reqCtx,
            )) as { isError?: boolean; content?: ReadonlyArray<{ type?: string; text?: string }> };
            expect(called.isError).toBe(false);
            expect(JSON.parse(called.content?.[0]?.text ?? "null")).toMatchObject({
              published: [],
            });

            yield* onDisconnect!({ connectionId: wiredConn.connectionId }, reqCtx);
          }),
        );

        // Non-ACP eager HTTP providers (Claude Code, Codex, Cursor, OpenCode, Muse) receive every
        // Weave tool directly from McpHttpServer (with Claude/Codex using their native tool search).
        const claudeOptions = makeClaudeQueryOptions({
          modelSelection: {
            instanceId: ProviderInstanceId.make(CLAUDE_PROVIDER),
            model: "claude-opus-5-5",
          },
          nativeThreadId: "reachability-claude",
          resume: false,
          cwd: null,
          mcpServers: {
            weave: {
              type: "http",
              url: "http://127.0.0.1/mcp",
              headers: { Authorization: "Bearer eager-http" },
            },
          },
        });
        expect(claudeOptions.mcpServers?.["weave"]).toBeDefined();
        const cursorOptions = makeCursorAgentOptions({
          modelSelection: {
            instanceId: ProviderInstanceId.make("cursor"),
            model: "default",
          },
          runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
            cwd: process.cwd(),
            runtimeMode: "approval-required",
            interactionMode: "default",
          }),
          threadId: ThreadId.make("thread-cursor"),
          mcpSession: {
            environmentId,
            threadId: ThreadId.make("thread-cursor"),
            providerSessionId: "session-cursor",
            providerInstanceId: ProviderInstanceId.make("cursor"),
            endpoint: "http://127.0.0.1/mcp",
            authorizationHeader: "Bearer eager-http",
            browserToolsAvailable: true,
          },
          platform: "darwin",
        });
        expect(cursorOptions.mcpServers?.["weave"]).toBeDefined();
      }),
    ).pipe(Effect.provide(toolHandlerServices)),
);

const posted: Array<{ readonly name: string; readonly options: unknown }> = [];
const notifications = Layer.mock(NotificationService)({
  postChannel: (input, author, options) => {
    posted.push({ name: input.name, options });
    return Effect.succeed({
      id: 1,
      channelId: "00000000-0000-4000-8000-000000000002" as never,
      title: input.title,
      body: "",
      outcome: "none",
      author,
      createdAt: "2026-12-14T00:00:00.000Z",
      flagged: false,
      acknowledgedAt: null,
      acknowledgedBy: null,
      postedThrough: { kind: "feed-grant", name: author.id },
    });
  },
});
// Request fibers carry the test's services, which override the server's own.
const forwarded: Array<string> = [];
const feedPostServices = Layer.mergeAll(
  toolHandlerServices,
  notifications,
  // Links on and forwarding present, so only the caller check can stop a call bound elsewhere.
  ServerSettings.layerTest({ linkedEnvironmentsEnabled: true }),
  Layer.mock(PeerForwarding)({
    call: (_scope, tool) => {
      forwarded.push(tool.name);
      return Effect.die("forwarded");
    },
  }),
);

it.effect(
  "a Post-to-feeds client lists and reaches only weave_channel_post, limited to its feeds",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const threadScopes = new Map<string, McpInvocationContext.McpThreadInvocationScope>([
          [
            "thread",
            {
              environmentId,
              requestNamespace: "thread",
              thread: {
                threadId: ThreadId.make("thread-everything"),
                providerSessionId: "thread",
                providerInstanceId: ProviderInstanceId.make("codex"),
              },
              client: undefined,
              capabilities: new Set(ALL_TEST_CAPABILITIES),
              issuedAt: 1,
            },
          ],
        ]);
        const clientScopes = new Map<string, McpInvocationContext.McpInvocationScope>([
          [
            "feeds",
            {
              environmentId,
              requestNamespace: "client:feeds",
              thread: undefined,
              client: {
                sessionId: "feeds-session",
                label: "Sam's agents",
                access: "post-to-feeds",
                feedChannels: ["shared-work"],
              },
              capabilities: new Set(),
              issuedAt: 1,
            },
          ],
        ]);
        const serverLayer = McpHttpServer.layerMcpTransport(
          Layer.mergeAll(McpHttpServer.layerTools, McpHttpServer.layerToolSearch),
        ).pipe(
          Layer.provide(
            Layer.mock(McpSessionRegistry.McpSessionRegistry)({
              resolve: (token) => Effect.succeed(threadScopes.get(token)),
            }),
          ),
          Layer.provide(
            Layer.succeed(McpHttpServer.McpClientAuthenticator, {
              authenticate: (request) =>
                Effect.succeed(
                  clientScopes.get(request.headers.authorization?.replace(/^Bearer /u, "") ?? ""),
                ),
            }),
          ),
          Layer.provide(McpToolCatalog.layer),
          Layer.provide(feedPostServices),
        );
        const appContext = yield* HttpRouter.serve(serverLayer, {
          disableListenLog: true,
          disableLogger: true,
        }).pipe(Layer.provideMerge(NodeHttpServer.layerTest), Layer.build);
        const httpClient = yield* HttpClient.HttpClient.pipe(Effect.provide(appContext));
        const session = (token: string) =>
          Effect.gen(function* () {
            const headers = {
              accept: "application/json, text/event-stream",
              authorization: `Bearer ${token}`,
            };
            const init = yield* httpClient.post("/mcp", {
              headers,
              body: HttpBody.text(
                JSON.stringify({
                  jsonrpc: "2.0",
                  id: 1,
                  method: "initialize",
                  params: {
                    protocolVersion: "2025-06-18",
                    capabilities: {},
                    clientInfo: { name: "feeds-probe", version: "1.0.0" },
                  },
                }),
                "application/json",
              ),
            });
            let nextId = 2;
            return (method: string, params: object) =>
              Effect.gen(function* () {
                const id = nextId++;
                const response = yield* httpClient.post("/mcp", {
                  headers: {
                    ...headers,
                    "mcp-session-id": init.headers["mcp-session-id"]!,
                    "mcp-protocol-version": "2025-06-18",
                  },
                  body: HttpBody.text(
                    JSON.stringify({ jsonrpc: "2.0", id, method, params }),
                    "application/json",
                  ),
                });
                const text = yield* response.text;
                return text
                  .split("\n")
                  .filter((line) => line.startsWith("data: ") || line.startsWith("{"))
                  .map(
                    (line) =>
                      JSON.parse(line.replace(/^data: /u, "")) as {
                        id?: number;
                        error?: { message: string };
                        result?: {
                          tools?: ReadonlyArray<{ name: string }>;
                          resources?: ReadonlyArray<unknown>;
                          prompts?: ReadonlyArray<unknown>;
                          isError?: boolean;
                          content?: ReadonlyArray<{ text: string }>;
                        };
                      },
                  )
                  .find((message) => message.id === id)!;
              });
          });

        const everything = yield* session("thread");
        const allTools = ((yield* everything("tools/list", {})).result?.tools ?? []).map(
          (tool) => tool.name,
        );
        expect(allTools.length).toBeGreaterThanOrEqual(80);

        const feeds = yield* session("feeds");
        expect((yield* feeds("tools/list", {})).result?.tools?.map((tool) => tool.name)).toEqual([
          "weave_channel_post",
        ]);
        for (const method of ["resources/list", "prompts/list"]) {
          const listed = (yield* feeds(method, {})).result;
          expect([...(listed?.resources ?? []), ...(listed?.prompts ?? [])]).toEqual([]);
        }
        // Every other tool, and the pre-rename name of one, is refused before its handler runs.
        for (const name of [
          ...allTools.filter((tool) => tool !== "weave_channel_post"),
          "tool_search",
          "t3_thread_list",
        ]) {
          const reply = yield* feeds("tools/call", { name, arguments: {} });
          expect({ name, result: reply.result }).toEqual({ name, result: undefined });
          expect(reply.error?.message).toMatch(/not found/i);
        }
        expect(posted).toEqual([]);

        const post = (args: Record<string, unknown>) =>
          feeds("tools/call", { name: "weave_channel_post", arguments: args });
        const allowed = yield* post({ name: "Shared work", title: "Merged the API change" });
        expect(allowed.result?.content?.[0]?.text).not.toMatch(/error/i);
        expect(allowed.result?.isError).not.toBe(true);
        expect(posted).toEqual([
          {
            name: "Shared work",
            options: expect.objectContaining({
              feedGrant: { key: "feeds-session", channels: ["shared-work"] },
            }),
          },
        ]);
        // It cannot use this machine to reach a linked one.
        const elsewhere = yield* post({
          name: "Shared work",
          title: "Elsewhere",
          environmentId: "environment-elsewhere",
        });
        expect(elsewhere.result?.isError).toBe(true);
        expect(elsewhere.result?.content?.[0]?.text).toContain(
          "approved only to post to feeds here",
        );
        expect(JSON.stringify(elsewhere.result)).toContain("capability_denied");
        expect(forwarded).toEqual([]);
        expect(posted).toHaveLength(1);
      }),
    ).pipe(Effect.provide(feedPostServices)),
);
