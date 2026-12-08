import * as Effect from "effect/Effect";
import { Argument, Command, Flag } from "effect/cli";

import { runAcpMcpCliFastPath } from "../mcp/AcpMcpStdioBridge.ts";

/** The credential stays in the environment, never on the command line. */
export const acpMcpBridgeCommand = Command.make("acp-mcp-bridge", {
  deferTools: Flag.Boolean("defer-tools").pipe(Flag.withDefault(false)),
}).pipe(
  Command.withDescription("Bridge Weavewing's MCP endpoint to stdio for ACP agents."),
  Command.unlisted,
  Command.withHandler(({ deferTools }) =>
    Effect.promise(() =>
      runAcpMcpCliFastPath("acp-mcp-bridge", deferTools ? ["--defer-tools"] : []),
    ),
  ),
);

export const acpMcpCallCommand = Command.make("acp-mcp-call", {
  tool: Argument.String("tool"),
  argumentsJson: Argument.String("arguments-json"),
}).pipe(
  Command.withDescription("Call one Weavewing MCP tool from an ACP agent terminal."),
  Command.unlisted,
  Command.withHandler(({ tool, argumentsJson }) =>
    Effect.promise(() => runAcpMcpCliFastPath("acp-mcp-call", [tool, argumentsJson])),
  ),
);
