import { channelGuidanceDigest, renderChannelGuidance } from "./ChannelGuidance.ts";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  OrchestratorMcpFailure,
  ProviderInstanceId,
  ThreadId,
} from "@weave/contracts";
import { WEAVE_ORCHESTRATION_SECTIONS } from "@weave/provider-core/server/orchestrationInstructions";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { McpSchema, McpServer, Tool, Toolkit } from "effect/ai";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as McpToolExposure from "../mcp/McpToolExposure.ts";
import {
  CLAUDE_PROVIDER,
  makeClaudeQueryOptions,
  onRequestMcpServerInstructions,
} from "../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import { buildCodexAdditionalContext } from "./CodexDeveloperInstructions.ts";
import { toolHandlerServices } from "../mcp/toolHandlerServices.testkit.ts";
import budget from "./agentContextBudget.json" with { type: "json" };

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

// Weave never lists these to an agent the user talks to: tools only a linked environment's server
// or a hidden look at a goal sees, the tool of the Planned phases beta, which starts off, and the pre-rename `t3_` aliases, which answer calls but
// tools/list hides.
const seenByAgents = ({ annotations, tool }: McpServer.McpServer["Service"]["tools"][number]) =>
  Context.getOrUndefined(annotations, McpSchema.EnabledWhen) !==
    McpInvocationContext.onlyForLinkedServers &&
  Context.getOrUndefined(annotations, McpSchema.EnabledWhen) !==
    McpInvocationContext.onlyForOutsideClients &&
  tool.name !== McpInvocationContext.GOAL_LOOK_TOOL &&
  tool.name !== McpInvocationContext.GOAL_PLAN_TOOL &&
  !McpHttpServer.isLegacyToolAlias(tool.name);

const layerAdvertisedTools = McpHttpServer.layerTools.pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provide(toolHandlerServices),
);

// Claude Code loads these tools up front instead of behind ToolSearch, outside this budget.
it.effect(
  "only request_secret, send_to_user, context_rewind, guide and waiting-card tools load up front in Claude Code",
  () =>
    Effect.gen(function* () {
      const mcp = yield* McpServer.McpServer;
      const alwaysLoad = mcp.tools
        .filter(({ tool }) => tool._meta?.["anthropic/alwaysLoad"] !== undefined)
        .map(({ tool }) => [tool.name, tool._meta]);
      expect(alwaysLoad).toEqual([
        ["request_secret", { "anthropic/alwaysLoad": true }],
        ["answer_give", { "anthropic/alwaysLoad": true }],
        ["flag_for_user", { "anthropic/alwaysLoad": true }],
        ["comment_answer", { "anthropic/alwaysLoad": true }],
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

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "looks-only", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "looks-only", version: "1" },
  },
  getClient: Effect.die("unused"),
});

/**
 * One tool of each kind that changes something, by what it changes. The gate refuses these by not
 * naming them, so the test below also calls every tool the server registers.
 */
const WRITING_TOOLS = [
  "weave_thread_send",
  "weave_thread_update",
  "weave_thread_configure",
  "weave_thread_launch",
  "create_threads",
  "delegate_task",
  "weave_thread_group_update",
  "schedule_task",
  "set_wake",
  "weave_channel_post",
  "weave_notify",
  "artifact_write",
  "thread_brief_write",
  "thread_record_add",
  "question_ask",
  "request_secret",
  "terminal_send",
  "preview_open",
  "device_open",
  "link_pull_request",
  "weave_worktree_handoff",
  "weave_project_create",
  "weave_environment_link",
  "weave_environment_preferences_update",
  "weave_theme_set",
  "enable_mcp_server",
  "send_to_user",
];

it.effect("lets a looks-only thread call the named reading tools and nothing else", () =>
  Effect.gen(function* () {
    const mcp = yield* McpServer.McpServer;
    // Stands in for a tool added later that only adds an answer.
    const LaterToolkit = Toolkit.make(
      Tool.make("report_later", {
        description: "Adds an answer.",
        success: Schema.Struct({}),
        failure: OrchestratorMcpFailure,
        failureMode: "return",
      })
        .annotate(Tool.Destructive, false)
        .annotate(Tool.OpenWorld, false),
    );
    yield* Layer.build(
      McpHttpServer.toolkitRegistration(
        LaterToolkit,
        McpToolAccess.toLayer(LaterToolkit, {
          report_later: McpToolAccess.reads(() => Effect.succeed({})),
        }),
      ).pipe(Layer.provide(Layer.succeed(McpServer.McpServer, mcp))),
    );
    const callerWith = (
      looksOnly: boolean,
      goalPlans: boolean,
    ): McpInvocationContext.McpInvocationScope => ({
      goalPlans,
      environmentId: EnvironmentId.make("environment:looks-only"),
      requestNamespace: "looks-only",
      thread: {
        threadId: ThreadId.make("thread:looks-only"),
        providerSessionId: "looks-only",
        providerInstanceId: ProviderInstanceId.make("codex"),
        looksOnly,
      },
      client: undefined,
      capabilities: new Set([
        "orchestration",
        "worktree",
        "pull-requests",
        "terminal",
        "preview",
        "device",
        "questions",
        "context-rewind",
        "context-rewind-turn",
        "mcp-on-request",
      ]),
      issuedAt: 1,
    });
    /** Whether a call gets past the gate; the mocked handlers behind it fail in their own ways. */
    const reaches = (name: string, looksOnly: boolean, goalPlans = true) =>
      mcp.callTool({ name, arguments: {} }).pipe(
        Effect.provideService(
          McpInvocationContext.McpInvocationContext,
          callerWith(looksOnly, goalPlans),
        ),
        Effect.provideService(McpSchema.McpServerClient, mcpClient),
        Effect.exit,
        Effect.map(
          (exit) =>
            !(
              Exit.isFailure(exit) && Cause.pretty(exit.cause).includes(`Tool '${name}' not found`)
            ),
        ),
      );
    const names = mcp.tools.map(({ tool }) => tool.name);
    expect(names).toEqual(expect.arrayContaining([...WRITING_TOOLS, "report_later"]));
    const allowed = names.filter((name) =>
      McpInvocationContext.LOOKS_ONLY_TOOLS.has(name.replace(/^t3_/u, "weave_")),
    );
    const reached = yield* Effect.filter(names, (name) => reaches(name, true));
    expect(reached.toSorted()).toEqual(allowed.toSorted());
    // `tool_search` registers apart from the rest.
    expect(
      [...McpInvocationContext.LOOKS_ONLY_TOOLS].filter((name) => !names.includes(name)),
    ).toEqual(["tool_search"]);
    for (const name of ["weave_thread_send", "artifact_write", "report_later"]) {
      expect(yield* reaches(name, false), name).toBe(true);
    }
    // With the Planned phases beta off, only its tool goes, under both of its names.
    const lost = yield* Effect.filter(names, (name) =>
      Effect.map(
        Effect.all([reaches(name, false), reaches(name, false, false)]),
        ([on, off]) => on && !off,
      ),
    );
    expect(lost.toSorted()).toEqual(["t3_goal_plan", "weave_goal_plan"]);
  }).pipe(Effect.scoped, Effect.provide(layerAdvertisedTools)),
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
