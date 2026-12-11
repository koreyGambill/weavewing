import { McpServerName } from "./agentTools.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

/**
 * Claude Code built-in tools a user may leave out; ToolSearch and Skill cost more to remove than
 * they save. `estimatedTokens` is a measured estimate. A tool with `leftOutOnlyWith` duplicates a
 * Weave tool and is left out only while Weave offers it: its question tools, or any Weave MCP tools.
 */
export const CLAUDE_REMOVABLE_BUILTIN_TOOLS = [
  {
    value: "Artifact",
    estimatedTokens: 12_900,
    label: "Artifact",
    description: "Publish claude.ai artifact pages",
  },
  {
    value: "ArtifactData",
    estimatedTokens: 500,
    label: "ArtifactData",
    description: "Read and write a published artifact's shared database",
  },
  {
    value: "ArtifactComments",
    estimatedTokens: 70,
    label: "ArtifactComments",
    description: "Read and answer comments on published artifacts",
  },
  {
    value: "Task",
    estimatedTokens: 3_300,
    label: "Task (Agent)",
    description: "Run Claude's own subagents",
  },
  {
    value: "Workflow",
    estimatedTokens: 2_100,
    label: "Workflow",
    description: "Run scripted multi-agent workflows",
  },
  {
    value: "ScheduleWakeup",
    estimatedTokens: 1_700,
    label: "ScheduleWakeup",
    description: "Let Claude wake itself later",
  },
  {
    value: "ReportFindings",
    estimatedTokens: 900,
    label: "ReportFindings",
    description: "Report review findings as a typed list",
  },
  {
    value: "AskUserQuestion",
    estimatedTokens: 1_500,
    label: "AskUserQuestion",
    description: "Ask with Claude's own prompt; left out only while Waiting-on-you cards are on",
    leftOutOnlyWith: "question-tools",
  },
  {
    value: "PushNotification",
    estimatedTokens: 500,
    label: "PushNotification",
    description: "Send Claude's own push notifications instead of Weave notifications",
    leftOutOnlyWith: "weave-tools",
  },
  {
    value: "CronCreate",
    estimatedTokens: 1_200,
    label: "CronCreate",
    description: "Schedule Claude's own recurring prompts instead of Weave scheduled tasks",
    leftOutOnlyWith: "weave-tools",
  },
  {
    value: "CronDelete",
    estimatedTokens: 110,
    label: "CronDelete",
    description: "Delete Claude's own scheduled prompts",
    leftOutOnlyWith: "weave-tools",
  },
  {
    value: "CronList",
    estimatedTokens: 70,
    label: "CronList",
    description: "List Claude's own scheduled prompts",
    leftOutOnlyWith: "weave-tools",
  },
  {
    value: "RemoteTrigger",
    estimatedTokens: 500,
    label: "RemoteTrigger",
    description: "Manage claude.ai remote triggers instead of Weave scheduled tasks",
    leftOutOnlyWith: "weave-tools",
  },
  {
    value: "EnterWorktree",
    estimatedTokens: 1_000,
    label: "EnterWorktree",
    description: "Move Claude into a git worktree it creates instead of Weave worktrees",
    leftOutOnlyWith: "weave-tools",
  },
  {
    value: "ExitWorktree",
    estimatedTokens: 730,
    label: "ExitWorktree",
    description: "Leave a worktree EnterWorktree made",
    leftOutOnlyWith: "weave-tools",
  },
  {
    value: "SendMessage",
    estimatedTokens: 1_550,
    label: "SendMessage",
    description: "Message Claude's own agents and sessions instead of Weave threads",
    leftOutOnlyWith: "weave-tools",
  },
  {
    value: "ListAgents",
    estimatedTokens: 490,
    label: "ListAgents",
    description: "List the agents and sessions SendMessage can reach",
    leftOutOnlyWith: "weave-tools",
  },
] as const satisfies ReadonlyArray<{
  readonly value: string;
  readonly label: string;
  readonly description: string;
  readonly estimatedTokens: number;
  readonly leftOutOnlyWith?: "question-tools" | "weave-tools";
}>;

export const ClaudeRemovableBuiltinTool = Schema.Literals(
  CLAUDE_REMOVABLE_BUILTIN_TOOLS.map((tool) => tool.value),
);
export type ClaudeRemovableBuiltinTool = typeof ClaudeRemovableBuiltinTool.Type;

/** Estimated context the claude.ai connectors add as a whole; individual connectors are unmeasured. */
export const CLAUDE_AI_CONNECTORS_ESTIMATED_TOKENS = 3_200;

const isClaudeRemovableBuiltinTool = Schema.is(ClaudeRemovableBuiltinTool);

// The tools the first builds with thread tool overrides accept in `enabledBuiltinTools`.
const FIRST_ENABLED_BUILTIN_TOOLS: ReadonlyArray<string> = [
  "Artifact",
  "ArtifactData",
  "ArtifactComments",
  "Task",
  "Workflow",
  "ScheduleWakeup",
  "ReportFindings",
];

/** A thread's claude.ai connectors: the provider's default, or on or off for this thread. */
export const ThreadClaudeAiConnectors = Schema.Literals(["default", "on", "off"]);
export type ThreadClaudeAiConnectors = typeof ThreadClaudeAiConnectors.Type;

// Earlier builds stored a boolean: true forced the connectors on, and false meant nothing was
// forced, so it reads as the default. New writes are always one of the strings.
const ThreadClaudeAiConnectorsField = Schema.Union([Schema.Boolean, ThreadClaudeAiConnectors]).pipe(
  Schema.decodeTo(
    ThreadClaudeAiConnectors,
    SchemaTransformation.transform<ThreadClaudeAiConnectors, boolean | ThreadClaudeAiConnectors>({
      decode: (value) => (value === true ? "on" : value === false ? "default" : value),
      encode: (value) => value,
    }),
  ),
  Schema.withDecodingDefault(Effect.succeed("default" as const)),
);

/**
 * Managed MCP servers and skills follow Settings when the thread has no override.
 */
const managedToolOverrideFields = {
  mcpServers: Schema.optionalKey(Schema.Record(McpServerName, Schema.Boolean)),
  skills: Schema.optionalKey(Schema.Record(Schema.String, Schema.Boolean)),
  /**
   * MCP servers and claude.ai connectors the session leaves out until the agent asks for one by
   * name. Absent, the thread follows its provider's default list; present, even empty, it replaces it.
   */
  onRequestMcpServers: Schema.optionalKey(Schema.Array(Schema.String)),
};

const StoredThreadToolOverrides = Schema.Struct({
  ...managedToolOverrideFields,
  enabledBuiltinTools: Schema.Array(Schema.String),
  enabledLaterBuiltinTools: Schema.optionalKey(Schema.Array(Schema.String)),
  claudeAiConnectors: ThreadClaudeAiConnectorsField,
  omittedMcpServers: Schema.Array(Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
});
const StrictStoredThreadToolOverrides = Schema.Struct({
  ...StoredThreadToolOverrides.fields,
  enabledBuiltinTools: Schema.Array(ClaudeRemovableBuiltinTool),
  enabledLaterBuiltinTools: Schema.optionalKey(Schema.Array(ClaudeRemovableBuiltinTool)),
});
const DecodedThreadToolOverrides = Schema.Struct({
  ...managedToolOverrideFields,
  enabledBuiltinTools: Schema.Array(ClaudeRemovableBuiltinTool),
  claudeAiConnectors: ThreadClaudeAiConnectors,
  omittedMcpServers: Schema.Array(Schema.String),
});

// Builds that predate `enabledLaterBuiltinTools` refuse any other name in `enabledBuiltinTools`,
// so later tools go in the field those builds ignore.
function storedToolOverrides<T extends string>({
  enabledBuiltinTools,
  ...rest
}: Omit<typeof DecodedThreadToolOverrides.Encoded, "enabledBuiltinTools"> & {
  readonly enabledBuiltinTools: ReadonlyArray<T>;
}) {
  const later = enabledBuiltinTools.filter((tool) => !FIRST_ENABLED_BUILTIN_TOOLS.includes(tool));
  return {
    ...rest,
    enabledBuiltinTools: enabledBuiltinTools.filter((tool) =>
      FIRST_ENABLED_BUILTIN_TOOLS.includes(tool),
    ),
    ...(later.length === 0 ? {} : { enabledLaterBuiltinTools: later }),
  };
}

/** Saved overrides; names this build does not know, such as a newer build's, are dropped. */
export const ThreadToolOverrides = StoredThreadToolOverrides.pipe(
  Schema.decodeTo(
    DecodedThreadToolOverrides,
    SchemaTransformation.transform<
      typeof DecodedThreadToolOverrides.Encoded,
      typeof StoredThreadToolOverrides.Type
    >({
      decode: ({ enabledBuiltinTools, enabledLaterBuiltinTools, ...rest }) => ({
        ...rest,
        enabledBuiltinTools: [
          ...new Set([...enabledBuiltinTools, ...(enabledLaterBuiltinTools ?? [])]),
        ].filter(isClaudeRemovableBuiltinTool),
      }),
      encode: storedToolOverrides,
    }),
  ),
);

/** Overrides a client asks to store; an unknown name fails the request instead of being dropped. */
export const ThreadToolOverridesInput = StrictStoredThreadToolOverrides.pipe(
  Schema.decodeTo(
    DecodedThreadToolOverrides,
    SchemaTransformation.transform<
      typeof DecodedThreadToolOverrides.Encoded,
      typeof StrictStoredThreadToolOverrides.Type
    >({
      decode: ({ enabledBuiltinTools, enabledLaterBuiltinTools, ...rest }) => ({
        ...rest,
        enabledBuiltinTools: [
          ...new Set([...enabledBuiltinTools, ...(enabledLaterBuiltinTools ?? [])]),
        ],
      }),
      encode: storedToolOverrides,
    }),
  ),
);
export type ThreadToolOverrides = typeof ThreadToolOverrides.Type;

/** The MCP server that carries a thread's Weave tools; a thread can never leave it out. */
export const WEAVE_MCP_SERVER_NAME = "weave";

/** An MCP server a Claude thread's session can load, as Claude Code reports it. */
export const ThreadMcpServer = Schema.Struct({
  name: Schema.String,
  /** A claude.ai connector, switched on and off as a group by the thread's connectors setting. */
  connector: Schema.Boolean,
  /** Claude Code's connection status, such as connected, pending or needs-auth. */
  status: Schema.String,
  /** Loaded by the thread's live session; false when only a probe found it. */
  active: Schema.Boolean,
});
export type ThreadMcpServer = typeof ThreadMcpServer.Type;

function listInProse(items: ReadonlyArray<string>): string {
  return items.length <= 1
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** What a saved tool change says in the timeline and the toast, e.g. "Tools changed: ScheduleWakeup on. …" */
export function threadToolOverridesNotice(overrides: ThreadToolOverrides): string {
  const switchedOn = [
    ...CLAUDE_REMOVABLE_BUILTIN_TOOLS.filter((tool) =>
      overrides.enabledBuiltinTools.includes(tool.value),
    ).map((tool) => tool.label),
    ...(overrides.claudeAiConnectors === "on" ? ["claude.ai connectors"] : []),
  ];
  const omitted = overrides.omittedMcpServers.length;
  const changes = [
    ...(switchedOn.length === 0 ? [] : [`${listInProse(switchedOn)} on`]),
    ...(overrides.claudeAiConnectors === "off" ? ["claude.ai connectors off"] : []),
    ...(omitted === 0 ? [] : [`${omitted} MCP ${omitted === 1 ? "server" : "servers"} off`]),
  ];
  const onRequest = overrides.onRequestMcpServers?.length ?? 0;
  if (onRequest > 0)
    changes.push(`${onRequest} MCP ${onRequest === 1 ? "server" : "servers"} on request`);
  if (
    Object.keys(overrides.mcpServers ?? {}).length + Object.keys(overrides.skills ?? {}).length >
    0
  ) {
    changes.push("thread MCP servers and skills updated");
  }
  const summary = changes.length === 0 ? "the provider's defaults" : changes.join(", ");
  return `Tools changed: ${summary}. This applies from the next message.`;
}

/** The timeline notice for a server the agent switched on with `enable_mcp_server`. */
export function agentEnabledMcpServerNotice(server: string): string {
  return `Enabled ${server} for this thread at the agent's request.`;
}

/** Splits a typed list of server names, separated by commas or new lines. */
export function parseMcpServerNameList(text: string): ReadonlyArray<string> {
  return [
    ...new Set(
      text
        .split(/[,\r\n]+/)
        .map((name) => name.trim())
        .filter((name) => name.length > 0),
    ),
  ];
}

/**
 * The servers a thread has on request: its own list, else the provider's default, less anything
 * the thread switched off and Weave's own server, sorted.
 */
export function onRequestMcpServerNames(
  defaults: ReadonlyArray<string>,
  overrides: ThreadToolOverrides | undefined,
): ReadonlyArray<string> {
  const off = new Set(overrides?.omittedMcpServers ?? []);
  // filter copies the list, so sorting in place is safe; Hermes lacks toSorted.
  return [...new Set(overrides?.onRequestMcpServers ?? defaults)]
    .filter((name) => !off.has(name) && name !== WEAVE_MCP_SERVER_NAME)
    .sort();
}
