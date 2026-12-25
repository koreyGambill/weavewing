/** What the sandboxed server starts with. Everything it does not name keeps Weavewing's default. */
export const serverSettings = {
  providerInstances: {
    claudeAgent: {
      driver: "claudeAgent",
      usageAccess: "denied",
      config: { binaryPath: "/opt/bin/claude" },
    },
    codex: {
      driver: "codex",
      usageAccess: "denied",
      config: { binaryPath: "/opt/codex/bin/codex" },
    },
    outsideChecks: {
      driver: "acpRegistry",
      displayName: "Outside Checks",
      config: {
        source: "local",
        commandPath: "/opt/node/bin/node",
        commandArgs: ["/opt/bots.mjs"],
      },
    },
  },
  textGenerationModelSelection: { instanceId: "claudeAgent", model: "claude-haiku-5-5" },
};
