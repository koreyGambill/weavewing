import type { Options } from "@anthropic-ai/claude-agent-sdk";

/** Isolate text generation from user and project tools, hooks and settings. */
export function lockDownClaudeQuery<T extends Options>(options: T) {
  const {
    mcpServers: _mcpServers,
    hooks: _hooks,
    extraArgs: _extraArgs,
    settings: _settings,
    allowDangerouslySkipPermissions: _allowDangerouslySkipPermissions,
    allowedTools: _allowedTools,
    ...rest
  } = options;
  return {
    ...rest,
    tools: [],
    permissionMode: "dontAsk" as const,
    settings: { disableAllHooks: true },
    settingSources: [],
    strictMcpConfig: true,
    disallowedTools: [...(options.disallowedTools ?? []), "mcp__*"],
    canUseTool: async () => ({ behavior: "deny" as const, message: "This session uses no tools." }),
  };
}
