import type { Options } from "@anthropic-ai/claude-agent-sdk";

/** Isolate text generation from user and project tools, hooks and settings. */
export function lockDownClaudeQuery<T extends Options>(options: T, managedMcpConfig = false) {
  const {
    mcpServers: _mcpServers,
    hooks: _hooks,
    extraArgs: _extraArgs,
    settings: _settings,
    strictMcpConfig: _strictMcpConfig,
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
    ...(managedMcpConfig ? {} : { strictMcpConfig: true }),
    disallowedTools: [...(options.disallowedTools ?? []), "mcp__*"],
    canUseTool: async () => ({ behavior: "deny" as const, message: "This session uses no tools." }),
  };
}
