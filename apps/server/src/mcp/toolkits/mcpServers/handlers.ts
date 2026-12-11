import { OrchestratorMcpFailure } from "@weave/contracts";
import * as Effect from "effect/Effect";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpServerRequests from "../../../orchestration-v2/McpServerRequests.ts";
import { McpServerRequestToolkit } from "./tools.ts";

const NEXT = {
  enabling:
    "End your turn now. When it ends, Weave restarts this session with the server and resumes you in a new turn.",
  already_requested:
    "This server is already being enabled. End your turn now; Weave resumes you once it is loaded.",
} as const;

export const layer = McpToolAccess.toLayer(McpServerRequestToolkit, {
  enable_mcp_server: McpToolAccess.actsAsCaller(({ name }) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const caller = yield* McpInvocationContext.requireThreadScope(scope, "enable_mcp_server");
      const requests = yield* McpServerRequests.McpServerRequests;
      const status = yield* requests
        .enable({ threadId: caller.thread.threadId, server: name.trim() })
        .pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorMcpFailure({ code: "invalid_request", message: cause.message }),
          ),
        );
      // A failure result, so the turn goes on: ending it would stop the work for nothing.
      if (status === "already_on") {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `${name.trim()} is already loaded in this session. Use its tools.`,
        });
      }
      return { status, next: NEXT[status] };
    }),
  ),
});
