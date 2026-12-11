import type { SDKControlGetContextUsageResponse } from "@anthropic-ai/claude-agent-sdk";

/**
 * A `getContextUsage({ detail: "summary" })` answer in the shape Claude Code 2.1.339 returned for
 * one short turn, trimmed to the fields Weave reads. `toolSearch` is real but undeclared by the SDK.
 */
export function claudeContextUsageFixture(
  overrides: Partial<SDKControlGetContextUsageResponse> & {
    readonly toolSearch?: { readonly enabled: boolean; readonly reason?: string };
  } = {},
): SDKControlGetContextUsageResponse {
  return {
    categories: [
      { id: "system_prompt", name: "System prompt", tokens: 141, color: "", kind: "used" },
      { id: "system_tools", name: "System tools", tokens: 3409, color: "", kind: "used" },
      { id: "mcp_tools", name: "MCP tools", tokens: 6183, color: "", kind: "used" },
      {
        id: "mcp_instructions",
        name: "MCP server instructions",
        tokens: 1131,
        color: "",
        kind: "used",
      },
      {
        id: "mcp_tools_deferred",
        name: "MCP tools (deferred)",
        tokens: 18789,
        color: "",
        isDeferred: true,
        kind: "deferred",
      },
      {
        id: "system_tools_deferred",
        name: "System tools (deferred)",
        tokens: 17068,
        color: "",
        isDeferred: true,
        kind: "deferred",
      },
      { id: "custom_agents", name: "Custom agents", tokens: 69, color: "", kind: "used" },
      { id: "memory_files", name: "Memory files", tokens: 4963, color: "", kind: "used" },
      { id: "skills", name: "Skills", tokens: 7438, color: "", kind: "used" },
      { id: "messages", name: "Messages", tokens: 11938, color: "", kind: "used" },
      {
        id: "autocompact_buffer",
        name: "Autocompact buffer",
        tokens: 33000,
        color: "",
        kind: "buffer",
      },
      { id: "free_space", name: "Free space", tokens: 881728, color: "", kind: "free" },
    ],
    totalTokens: 35272,
    maxTokens: 950000,
    rawMaxTokens: 950000,
    percentage: 4,
    gridRows: [],
    model: "claude-haiku-5-5",
    memoryFiles: [],
    mcpTools: [
      { name: "mcp__artifacts__copy_asset", serverName: "artifacts", tokens: 914, isLoaded: false },
      { name: "mcp__artifacts__publish", serverName: "artifacts", tokens: 6183, isLoaded: true },
      {
        name: "mcp__claude_ai_Metrics__query",
        serverName: "claude_ai_Metrics",
        tokens: 17875,
        isLoaded: false,
      },
    ],
    mcpInstructions: [{ serverName: "artifacts", tokens: 1131 }],
    agents: [],
    autoCompactThreshold: 917000,
    isAutoCompactEnabled: true,
    apiUsage: null,
    ...overrides,
  } as SDKControlGetContextUsageResponse;
}
