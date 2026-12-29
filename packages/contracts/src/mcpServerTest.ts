import * as Schema from "effect/Schema";

import { ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const McpServerTestInput = Schema.Struct({
  name: TrimmedNonEmptyString,
  /** Tests the server as this project's agents get it; left out, the environment's own. */
  projectId: Schema.optionalKey(ProjectId),
});
export type McpServerTestInput = typeof McpServerTestInput.Type;

export const McpServerTestTool = Schema.Struct({
  name: Schema.String,
  /** The server's own description, shortened to a few lines. */
  description: Schema.optionalKey(Schema.String),
});
export type McpServerTestTool = typeof McpServerTestTool.Type;

export const McpServerTestResult = Schema.Struct({
  /** How many tools the server listed, which can be more than `tools` holds. */
  toolCount: Schema.Int,
  /** The listed tools by name, up to a few hundred. */
  tools: Schema.Array(McpServerTestTool),
  /** The name and version the server gave for itself, when it gave them. */
  serverName: Schema.optionalKey(Schema.String),
  serverVersion: Schema.optionalKey(Schema.String),
  /** The MCP protocol version the server agreed to. */
  protocolVersion: Schema.optionalKey(Schema.String),
  /** From starting the connection to the last tool listed. */
  durationMs: Schema.Int,
  /** True when the request went out with a sign-in this environment holds. */
  signedIn: Schema.Boolean,
});
export type McpServerTestResult = typeof McpServerTestResult.Type;

export const McpServerTestErrorReason = Schema.Literals([
  "serverNotFound",
  "missingValue",
  "couldNotStart",
  "exited",
  "unreachable",
  "unauthorized",
  "http",
  "timeout",
  "unexpectedAnswer",
]);
export type McpServerTestErrorReason = typeof McpServerTestErrorReason.Type;

export class McpServerTestError extends Schema.TaggedError<McpServerTestError>()(
  "McpServerTestError",
  {
    reason: McpServerTestErrorReason,
    /** The HTTP status for `http`, or the exit code for `exited`. */
    code: Schema.optional(Schema.Int),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "serverNotFound":
        return "That server is no longer in Settings.";
      case "missingValue":
        return "The server needs an environment variable or secret that is not set here.";
      case "couldNotStart":
        return "The command could not be started. Check that it is installed on this environment.";
      case "exited":
        return `The command stopped before answering (exit code ${this.code ?? "unknown"}).`;
      case "unreachable":
        return "Could not reach the server.";
      case "unauthorized":
        return "The server refused the credentials. Sign in, or check its token.";
      case "http":
        return `The server answered with an error (HTTP ${this.code ?? "?"}).`;
      case "timeout":
        return "The server did not answer within 45 seconds.";
      case "unexpectedAnswer":
        return "The server answered, but not as an MCP server.";
    }
  }
}
