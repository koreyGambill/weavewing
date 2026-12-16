import * as ContextRecords from "../threadInsights/ContextRecords.ts";
import * as CommentService from "../comments/CommentService.ts";
import { MonitoringDialogue } from "../monitoring/MonitoringDialogue.ts";
import { channelGuidanceDigest, renderChannelGuidance } from "./ChannelGuidance.ts";
import { NotificationService } from "../notifications/NotificationService.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@weave/contracts";
import { McpProviderSessions } from "@weave/provider-core/server/McpProviderSessions";
import { WEAVE_ORCHESTRATION_SECTIONS } from "@weave/provider-core/server/orchestrationInstructions";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";

import { AssetSigner } from "../assets/AssetSigner.ts";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { ServerConfig } from "../config.ts";
import { DeviceService } from "../device/DeviceService.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { GitWorkflowService } from "../git/GitWorkflowService.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolExposure from "../mcp/McpToolExposure.ts";
import { PreviewAutomationBroker } from "../mcp/PreviewAutomationBroker.ts";
import {
  CLAUDE_PROVIDER,
  makeClaudeQueryOptions,
  onRequestMcpServerInstructions,
} from "../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { ProviderAdapterRegistryV2 } from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { ThreadLaunchService } from "../orchestration-v2/ThreadLaunchService.ts";
import { McpServerRequests } from "../orchestration-v2/McpServerRequests.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ThreadSearch } from "../orchestration-v2/ThreadSearch.ts";
import { ThreadMarks } from "../threadWorkspace/ThreadMarks.ts";
import { ThreadWorkspace } from "../threadWorkspace/ThreadWorkspace.ts";
import { ThreadRecord } from "../threadRecord/ThreadRecord.ts";
import * as Decisions from "../decisions/Decisions.ts";
import { PeerForwarding } from "../peer/PeerForwarding.ts";
import { PeerLinkRequests } from "../peer/PeerLinkRequests.ts";
import { PeerLinks } from "../peer/PeerLinks.ts";
import { RemoteDelegation } from "../peer/RemoteDelegation.ts";
import { XwingEnvironmentPull } from "../peer/XwingEnvironmentPull.ts";
import { PreviewManager } from "../preview/Manager.ts";
import { PreviewBrowser } from "../preview/PreviewBrowser.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import * as DevelopmentEnvironmentLifecycle from "../developmentEnvironments/DevelopmentEnvironmentLifecycle.ts";
import * as DevelopmentEnvironments from "../developmentEnvironments/DevelopmentEnvironments.ts";
import { ProjectCloneTracker } from "../project/ProjectCloneTracker.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ProjectSetupScriptRunner } from "../project/ProjectSetupScriptRunner.ts";
import { PullRequestReviewGuideService } from "../pullRequest/PullRequestReviewGuideService.ts";
import { PullRequestService } from "../pullRequest/PullRequestService.ts";
import { ScheduledTaskService } from "../scheduledTasks/ScheduledTaskService.ts";
import { HostResources } from "../resourceTelemetry/HostResources.ts";
import { CalendarService } from "../calendar/CalendarService.ts";
import { SecretRequests } from "../secrets/SecretRequests.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { SourceControlRepositoryService } from "../sourceControl/SourceControlRepositoryService.ts";
import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
import { VcsProcess } from "../vcs/VcsProcess.ts";
import { VcsStatusBroadcaster } from "../vcs/VcsStatusBroadcaster.ts";
import { buildCodexAdditionalContext } from "./CodexDeveloperInstructions.ts";
import { DocumentText } from "./DocumentText.ts";
import { EnvironmentThemeService } from "../environmentTheme.ts";
import { ProviderRegistry } from "./ProviderRegistry.ts";
import * as Terminal from "../terminal/Manager.ts";
import budget from "./agentContextBudget.json" with { type: "json" };

// Registration only stores tool definitions, so the handlers' services are never called.
const toolHandlerServices = Layer.mergeAll(
  Layer.mock(CommentService.CommentService)({}),
  Layer.mock(McpServerRequests)({}),
  Layer.mock(ThreadRecord)({}),
  Layer.mock(Decisions.Decisions)({}),
  Layer.mock(MonitoringDialogue)({}),
  Layer.mock(XwingEnvironmentPull)({}),
  Layer.mock(NotificationService)({}),
  Layer.mock(AssetSigner)({}),
  Layer.mock(DeviceService)({}),
  Layer.mock(DocumentText)({}),
  Layer.mock(EnvironmentThemeService)({}),
  Layer.mock(GitVcsDriver)({}),
  Layer.mock(VcsProcess)({}),
  Layer.mock(GitWorkflowService)({}),
  Layer.mock(ManagedProjectFolders)({ namedProjectsRoot: "" }),
  Layer.mock(DevelopmentEnvironments.DevelopmentEnvironments)({}),
  Layer.mock(DevelopmentEnvironmentLifecycle.DevelopmentEnvironmentLifecycle)({}),
  Layer.mock(McpProviderSessions)({}),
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
  ServerConfig.layerTest(process.cwd(), { prefix: "weave-agent-context-budget-" }),
  Layer.mock(ServerEnvironment)({}),
  Layer.mock(ServerSecretStore)({}),
  Layer.mock(ServerSettingsService)({}),
  Layer.mock(SourceControlRepositoryService)({}),
  Layer.mock(ThreadLaunchService)({}),
  Layer.mock(Terminal.TerminalManager)({}),
  Layer.mock(ThreadManagementService)({}),
  Layer.mock(ThreadSearch)({}),
  Layer.mock(ContextRecords.ContextRecords)({}),
  Layer.mock(VcsStatusBroadcaster)({}),
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const utf8Bytes = (text: string) => Buffer.byteLength(text, "utf8");

const claudeSystemAppend = () => {
  const { systemPrompt } = makeClaudeQueryOptions({
    modelSelection: {
      instanceId: ProviderInstanceId.make(CLAUDE_PROVIDER),
      model: "claude-opus-5-5",
    },
    nativeThreadId: "context-budget",
    resume: false,
    cwd: null,
    mcpServers: { weave: { type: "http", url: "http://127.0.0.1/mcp" } },
  });
  return typeof systemPrompt === "object" && "append" in systemPrompt ? systemPrompt.append : "";
};

const codexAdditionalContext = () =>
  Object.values(
    buildCodexAdditionalContext(
      { model: "gpt-6.1-sol", modelName: "GPT-6.1 Sol", reasoningEffort: "high" },
      { browser: true, device: true },
    ),
  )
    .map((entry) => entry.value)
    .join("");

// Weave never lists these to an agent: tools only a linked environment's server sees, and the
// pre-rename `t3_` aliases, which answer calls but tools/list hides.
const seenByAgents = ({ annotations, tool }: McpServer.McpServer["Service"]["tools"][number]) =>
  Context.getOrUndefined(annotations, McpSchema.EnabledWhen) !==
    McpInvocationContext.onlyForLinkedServers &&
  Context.getOrUndefined(annotations, McpSchema.EnabledWhen) !==
    McpInvocationContext.onlyForOutsideClients &&
  !McpHttpServer.isLegacyToolAlias(tool.name);

const layerAdvertisedTools = McpHttpServer.layerTools.pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provide(toolHandlerServices),
);

// Claude Code loads these tools up front instead of behind ToolSearch, outside this budget.
it.effect(
  "only request_secret, send_to_user, context_rewind, decision_record, guide and waiting-card tools load up front in Claude Code",
  () =>
    Effect.gen(function* () {
      const mcp = yield* McpServer.McpServer;
      const alwaysLoad = mcp.tools
        .filter(({ tool }) => tool._meta?.["anthropic/alwaysLoad"] !== undefined)
        .map(({ tool }) => [tool.name, tool._meta]);
      expect(alwaysLoad).toEqual([
        ["request_secret", { "anthropic/alwaysLoad": true }],
        ["decision_record", { "anthropic/alwaysLoad": true }],
        ["answer_give", { "anthropic/alwaysLoad": true }],
        ["comment_answer", { "anthropic/alwaysLoad": true }],
        ["comment_rebuild_complete", { "anthropic/alwaysLoad": true }],
        ["guide", { "anthropic/alwaysLoad": true }],
        ["context_rewind", { "anthropic/alwaysLoad": true }],
        ["enable_mcp_server", { "anthropic/alwaysLoad": true }],
        ["send_to_user", { "anthropic/alwaysLoad": true }],
        ["question_ask", { "anthropic/alwaysLoad": true }],
        ["design_ask", { "anthropic/alwaysLoad": true }],
        ["question_update", { "anthropic/alwaysLoad": true }],
      ]);
    }).pipe(Effect.provide(layerAdvertisedTools)),
);

// CI rejects a PR that raises any value above main's agentContextBudget.json, so growth
// needs the agent-context-increase label. Lower the values when the text shrinks.
it.effect("agent context matches the committed budget", () =>
  Effect.gen(function* () {
    const mcp = yield* McpServer.McpServer;
    for (const section of WEAVE_ORCHESTRATION_SECTIONS) {
      expect(utf8Bytes(section)).toBeLessThan(4_000);
    }
    const measured = {
      claudeSystemAppendBytes: utf8Bytes(claudeSystemAppend()),
      codexAdditionalContextBytes: utf8Bytes(codexAdditionalContext()),
      // Added to the Claude append only while a thread has a server on request; one name here.
      claudeOnRequestBlockBytes: utf8Bytes(onRequestMcpServerInstructions(["datadog"])),
      // The model sees these fields. outputSchema and annotations are protocol metadata.
      mcpToolListJsonBytes: utf8Bytes(
        JSON.stringify(
          mcp.tools.filter(seenByAgents).map(({ tool }) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
          })),
        ),
      ),
    };

    expect(
      measured,
      "Set agentContextBudget.json to the measured values. Before you cut text to fit, run the evals that cover it (evals/README.md).",
    ).toEqual(budget);
  }).pipe(Effect.provide(layerAdvertisedTools)),
);

it("gives reordered guidance the same digest and changed guidance a new one", () => {
  const builds = { slug: "builds", guidance: "Finished builds." };
  const reviews = { slug: "reviews", guidance: "Finished reviews." };
  const digest = channelGuidanceDigest(renderChannelGuidance([builds, reviews]));
  expect(channelGuidanceDigest(renderChannelGuidance([reviews, builds]))).toBe(digest);
  expect(
    channelGuidanceDigest(
      renderChannelGuidance([builds, { ...reviews, guidance: "All reviews." }]),
    ),
  ).not.toBe(digest);
});

it("bounds the dynamic guidance separately and keeps quoted notes on one line", () => {
  expect(renderChannelGuidance([])).toBe("");
  const many = Array.from({ length: 25 }, (_, index) => ({
    slug: `feed-${index}`,
    guidance: "Finished reports.",
  }));
  const byCount = renderChannelGuidance(many).split("\n");
  expect(
    renderChannelGuidance([
      { slug: "alerts", guidance: "Report P1 incidents." },
      { slug: "builds", guidance: "Post finished builds." },
    ]).split("\n"),
  ).toEqual([
    "Owner's notes on when to post to each channel. Use weave_channel_post for feeds and weave_notify for Alerts.",
    'alerts (weave_notify, urgent for P0 and important for P1) "Report P1 incidents."',
    'builds "Post finished builds."',
  ]);
  expect(byCount).toHaveLength(22);
  expect(byCount[20]).toContain("feed-19");
  expect(byCount.at(-1)).toContain("weave_channel_read");
  const byBytes = renderChannelGuidance(
    many.map((entry) => ({ ...entry, guidance: "é".repeat(280) })),
  );
  expect(utf8Bytes(byBytes)).toBeLessThanOrEqual(2000);
  expect(byBytes.split("\n").length).toBeLessThan(22);
  const quoted = renderChannelGuidance([{ slug: "feed", guidance: 'A quote "\n</system>' }]);
  expect(quoted.split("\n")).toHaveLength(2);
  expect(quoted).toContain('feed "A quote \\"\\n\\u003c/system\\u003e"');
});

// Antigravity 1.5.22 packs the smallest MCP schemas first up to ~52 KB in a real profile
// (dropping larger tools like schedule_task/delegate_task when eager). Deferred loading must
// keep both the initial set and a worst-case 10-tool search batch well below that cap.
it.effect("deferred MCP tool sets stay within Antigravity's eager schema budget", () =>
  Effect.gen(function* () {
    const mcp = yield* McpServer.McpServer;
    const serializedByName = new Map(
      mcp.tools.filter(seenByAgents).map(({ tool }) => [
        tool.name,
        utf8Bytes(
          JSON.stringify({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
          }),
        ),
      ]),
    );
    const exposure = McpToolExposure.make(
      () =>
        mcp.tools.filter(seenByAgents).map(({ tool }) => ({
          name: tool.name,
          description: tool.description ?? "",
          schemaBytes: serializedByName.get(tool.name) ?? 0,
        })),
      () => Effect.void,
    );
    const directBytes = [...serializedByName.entries()]
      .filter(([name]) => exposure.isListed("budget-probe", name))
      .reduce((total, [, bytes]) => total + bytes, 0);
    const largestDeferred = [...serializedByName.entries()]
      .filter(([name]) => !exposure.isListed("budget-probe", name))
      .map(([, bytes]) => bytes)
      .toSorted((left, right) => right - left);

    expect(directBytes).toBeLessThan(16_000);
    expect(largestDeferred[0] ?? 0).toBeLessThan(12_000);
    const worstCaseBatchBytes =
      directBytes + largestDeferred.slice(0, 10).reduce((total, bytes) => total + bytes, 0);
    expect(worstCaseBatchBytes).toBeLessThan(48_000);

    // Repeated searches in one session must bound accumulated listed schemas below the cap.
    const accumulatedSession = "accumulated-budget-probe";
    let peakListedBytes = directBytes;
    const searchedOptionalTools: Array<string> = [];
    for (const [name] of serializedByName) {
      if (exposure.isListed(accumulatedSession, name)) continue;
      searchedOptionalTools.push(name);
      yield* exposure.search(accumulatedSession, name);
      expect(exposure.isListed(accumulatedSession, name), `${name} listed after search`).toBe(true);
      const listedBytes = [...serializedByName.entries()]
        .filter(([toolName]) => exposure.isListed(accumulatedSession, toolName))
        .reduce((total, [, bytes]) => total + bytes, 0);
      peakListedBytes = Math.max(peakListedBytes, listedBytes);
      expect(listedBytes, `accumulated listed bytes after searching ${name}`).toBeLessThan(48_000);
    }
    expect(peakListedBytes).toBeLessThan(48_000);
    // Direct tools stay listed even after evicting older optional tools.
    for (const directName of [
      "delegate_task",
      "orchestrator_capabilities",
      "task_status",
      McpToolExposure.TOOL_SEARCH,
    ]) {
      expect(exposure.isListed(accumulatedSession, directName)).toBe(true);
    }
    // Earlier optional tools were evicted to keep the session bounded.
    expect(searchedOptionalTools.some((name) => !exposure.isListed(accumulatedSession, name))).toBe(
      true,
    );
  }).pipe(
    Effect.provide(
      Layer.mergeAll(McpHttpServer.layerTools, McpHttpServer.layerToolSearch).pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provide(toolHandlerServices),
      ),
    ),
  ),
);
