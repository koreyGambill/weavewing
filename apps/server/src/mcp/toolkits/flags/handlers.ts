import { OrchestratorMcpFailure } from "@weave/contracts";
import * as Effect from "effect/Effect";

import { ThreadWorkspace } from "../../../threadWorkspace/ThreadWorkspace.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { FlagToolkit } from "./tools.ts";

const invalidRequest = (message: string) =>
  Effect.fail(new OrchestratorMcpFailure({ code: "invalid_request", message }));

export const layer = McpToolAccess.toLayer(FlagToolkit, {
  flag_for_user: McpToolAccess.actsAsCaller(
    ({ reason, passage, quote, messageId, targetGroupId }) =>
      Effect.gen(function* () {
        if (passage !== undefined && (quote !== undefined || messageId !== undefined))
          return yield* invalidRequest(
            "Give either `passage` or your earlier message (`quote` or `messageId`), not both.",
          );
        if (passage === undefined && quote === undefined && messageId === undefined)
          return yield* invalidRequest("Give `passage`, `quote` or `messageId`.");
        if (passage !== undefined && passage.trim().length === 0)
          return yield* invalidRequest("Give a nonempty passage.");
        const caller = yield* McpInvocationContext.McpInvocationContext;
        const scope = yield* McpInvocationContext.requireThreadScope(caller, "Flags");
        const result = yield* (yield* ThreadWorkspace)
          .flag({
            threadId: scope.thread.threadId,
            reason,
            targetGroupId,
            source:
              passage === undefined
                ? { kind: "message", messageId, quote }
                : { kind: "passage", text: passage },
          })
          .pipe(
            Effect.mapError(
              (error) =>
                new OrchestratorMcpFailure({
                  code: error.code === "storage" ? "orchestration_error" : "invalid_request",
                  message: error.message,
                }),
            ),
          );
        const { id } = result.flag;
        if (!result.created)
          return { flagId: id, message: `Already flagged as ${id}. Nothing new was shown.` };
        return passage === undefined
          ? { flagId: id, message: `Flagged as ${id}.` }
          : {
              flagId: id,
              sentMessage: passage,
              message: `Shown and flagged as ${id}. Don't repeat it.`,
            };
      }),
  ),
});
