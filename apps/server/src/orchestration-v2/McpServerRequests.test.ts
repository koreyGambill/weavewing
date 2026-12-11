import { assert, it } from "@effect/vitest";

import { withMcpServerEnabled, withMcpServersEnabled } from "./McpServerRequests.ts";

const overrides = {
  enabledBuiltinTools: [],
  claudeAiConnectors: "default",
  omittedMcpServers: ["sentry"],
} as const;

it("switches the connectors on for one asked-for connector and leaves the others out", () => {
  assert.deepEqual(
    withMcpServerEnabled({
      overrides,
      onRequest: ["claude.ai Linear", "claude.ai Notion"],
      server: "claude.ai Linear",
      connectorsOn: false,
      connectorNames: ["claude.ai Linear", "claude.ai Notion", "claude.ai Gmail"],
    }),
    {
      enabledBuiltinTools: [],
      claudeAiConnectors: "on",
      // Notion stays on request rather than switched off, so the agent can still ask for it.
      omittedMcpServers: ["sentry", "claude.ai Gmail"],
      onRequestMcpServers: ["claude.ai Notion"],
    },
  );
  // A server, or a connector while the connectors are on, only leaves the on-request list.
  assert.deepEqual(
    withMcpServerEnabled({
      overrides,
      onRequest: ["datadog"],
      server: "datadog",
      connectorsOn: false,
      connectorNames: ["claude.ai Linear"],
    }),
    { ...overrides, onRequestMcpServers: [] },
  );
  // Multiple servers requested in one turn are removed from on-request together.
  assert.deepEqual(
    withMcpServersEnabled({
      overrides,
      onRequest: ["claude.ai Linear", "datadog", "linear"],
      servers: ["claude.ai Linear", "datadog"],
      connectorsOn: false,
      connectorNames: ["claude.ai Linear", "claude.ai Gmail"],
    }),
    {
      enabledBuiltinTools: [],
      claudeAiConnectors: "on",
      omittedMcpServers: ["sentry", "claude.ai Gmail"],
      onRequestMcpServers: ["linear"],
    },
  );
});
