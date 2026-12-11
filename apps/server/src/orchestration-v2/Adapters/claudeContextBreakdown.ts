import type {
  McpServerStatus,
  SDKControlGetContextUsageResponse,
} from "@anthropic-ai/claude-agent-sdk";
import type { ProviderContextMcpServer, ProviderTurnContextBreakdown } from "@weave/contracts";
import { claudeMcpToolPrefix } from "@weave/shared/mcpApp";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

type Categories = { -readonly [Key in keyof ProviderTurnContextBreakdown["categories"]]: number };
type CategoryId = NonNullable<SDKControlGetContextUsageResponse["categories"][number]["id"]>;

const CATEGORY_BY_ID: Partial<Record<CategoryId, keyof Categories>> = {
  system_prompt: "systemPrompt",
  system_tools: "tools",
  mcp_tools: "mcp",
  mcp_instructions: "mcp",
  memory_files: "instructions",
  skills: "skills",
  custom_agents: "agents",
  messages: "conversation",
};

// Claude Code reports tool search state, but its SDK types do not declare the field yet.
const decodeToolSearch = Schema.decodeUnknownOption(
  Schema.Struct({
    toolSearch: Schema.Struct({
      enabled: Schema.Boolean,
      reason: Schema.optional(Schema.String),
    }),
  }),
);

const CLAUDE_AI_SOURCE = "claudeai";
const MAX_TOOL_SEARCH_REASON_CHARS = 240;
const count = (tokens: number) => (Number.isFinite(tokens) ? Math.max(0, Math.round(tokens)) : 0);
const trimReason = (reason: string | undefined): string | undefined => {
  const trimmed = reason?.trim();
  if (!trimmed) return undefined;
  return trimmed.length <= MAX_TOOL_SEARCH_REASON_CHARS
    ? trimmed
    : `${trimmed.slice(0, MAX_TOOL_SEARCH_REASON_CHARS - 1).trimEnd()}…`;
};

/**
 * Turns Claude Code's `getContextUsage` answer into the provider-neutral breakdown a provider turn
 * stores. `servers` is the session's `mcpServerStatus`, which marks claude.ai connectors and maps
 * the normalized server names in tool names back to the names users see.
 */
export function claudeContextBreakdown(input: {
  readonly usage: SDKControlGetContextUsageResponse;
  readonly servers: ReadonlyArray<Pick<McpServerStatus, "name" | "source" | "scope">>;
  readonly measuredAt: string;
}): ProviderTurnContextBreakdown {
  const { usage } = input;
  const categories: Categories = {
    systemPrompt: 0,
    tools: 0,
    mcp: 0,
    instructions: 0,
    skills: 0,
    agents: 0,
    conversation: 0,
    other: 0,
  };
  let deferredTokens = 0;
  for (const category of usage.categories ?? []) {
    if (category.kind === "deferred") deferredTokens += count(category.tokens);
    if (category.kind !== "used") continue;
    const key = (category.id === undefined ? undefined : CATEGORY_BY_ID[category.id]) ?? "other";
    categories[key] += count(category.tokens);
  }

  const prefixes = input.servers
    .map((server) => ({ server, prefix: claudeMcpToolPrefix(server.name) }))
    .toSorted((left, right) => right.prefix.length - left.prefix.length);
  const byName = new Map<
    string,
    { -readonly [Key in keyof ProviderContextMcpServer]: ProviderContextMcpServer[Key] }
  >();
  const entry = (name: string) => {
    let found = byName.get(name);
    if (found === undefined) {
      const server = input.servers.find((candidate) => candidate.name === name);
      found = {
        name,
        connector: (server?.source ?? server?.scope) === CLAUDE_AI_SOURCE,
        tokens: 0,
        deferredTokens: 0,
        tools: 0,
        loadedTools: 0,
      };
      byName.set(name, found);
    }
    return found;
  };
  for (const tool of usage.mcpTools ?? []) {
    const name =
      prefixes.find(({ prefix }) => tool.name.startsWith(prefix))?.server.name ?? tool.serverName;
    if (name.trim() === "") continue;
    const server = entry(name);
    server.tools += 1;
    // A CLI that predates `isLoaded` counted every listed tool in the window.
    if (tool.isLoaded !== false) {
      server.loadedTools += 1;
      server.tokens += count(tool.tokens);
    } else {
      server.deferredTokens += count(tool.tokens);
    }
  }
  for (const instructions of usage.mcpInstructions ?? []) {
    if (instructions.serverName.trim() === "") continue;
    entry(instructions.serverName).tokens += count(instructions.tokens);
  }

  const toolSearch = Option.getOrUndefined(decodeToolSearch(usage))?.toolSearch;
  const toolSearchReason = trimReason(toolSearch?.reason);
  const threshold = usage.autoCompactThreshold;
  return {
    measuredAt: input.measuredAt,
    totalTokens: count(usage.totalTokens),
    ...(usage.rawMaxTokens > 0 ? { windowTokens: count(usage.rawMaxTokens) } : {}),
    ...(typeof usage.isAutoCompactEnabled === "boolean"
      ? { autoCompactEnabled: usage.isAutoCompactEnabled }
      : {}),
    ...(usage.isAutoCompactEnabled && threshold !== undefined && threshold > 0
      ? { autoCompactThreshold: count(threshold) }
      : {}),
    categories,
    deferredTokens,
    mcpServers: [...byName.values()].toSorted(
      (left, right) =>
        right.tokens - left.tokens ||
        right.deferredTokens - left.deferredTokens ||
        left.name.localeCompare(right.name),
    ),
    ...(toolSearch === undefined
      ? {}
      : {
          toolSearch: {
            enabled: toolSearch.enabled,
            ...(toolSearchReason === undefined ? {} : { reason: toolSearchReason }),
          },
        }),
  };
}
