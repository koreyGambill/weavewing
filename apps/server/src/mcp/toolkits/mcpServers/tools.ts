import { OrchestratorMcpFailure } from "@weave/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpServerRequests from "../../../orchestration-v2/McpServerRequests.ts";

// Listed only to sessions holding the `mcp-on-request` capability; McpHttpServer applies the gate
// and ends the provider turn after a successful call.
export const McpServerRequestToolkit = Toolkit.make(
  Tool.make("enable_mcp_server", {
    description:
      'Enable an MCP server listed under "MCP servers on request" for this thread. Your turn ends at this call; Weave restarts the session with the server and resumes you. Call it only when the task needs that server. A server not listed there is switched off or unknown, and only the user can add it: tell them instead.',
    parameters: Schema.Struct({
      name: Schema.String.check(Schema.isMinLength(1)).annotate({
        description: "The server's name as listed.",
      }),
    }),
    success: Schema.Struct({
      status: Schema.Literals(["enabling", "already_requested"]),
      next: Schema.String,
    }),
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies: [
      McpServerRequests.McpServerRequests,
      ThreadManagement.ThreadManagementService,
      McpInvocationContext.McpInvocationContext,
    ],
  })
    .annotate(Tool.Title, "Enable an MCP server on request")
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients)
    // Asking must work without Claude's tool search, which an organization's policy can turn off.
    .annotate(Tool.Meta, { "anthropic/alwaysLoad": true }),
);

export const MCP_SERVER_REQUEST_TOOL_NAMES: ReadonlySet<string> = new Set(
  Object.keys(McpServerRequestToolkit.tools),
);
