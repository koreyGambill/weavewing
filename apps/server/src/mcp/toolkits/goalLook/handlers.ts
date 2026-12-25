import { OrchestratorMcpFailure } from "@weave/contracts";
import * as Effect from "effect/Effect";

import { goalLookMessageId } from "../../../orchestration-v2/groups/goalLookThread.ts";
import { GroupService } from "../../../orchestration-v2/groups/GroupService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { GoalLookToolkit } from "./tools.ts";

const MESSAGES = {
  recorded: "Recorded. End your turn now.",
  repeat: "This look already has its answer, and the first one counts. End your turn now.",
  late: "This look is over, so nothing was recorded. End your turn now.",
} as const;

const refuse = (message: string) =>
  Effect.fail(new OrchestratorMcpFailure({ code: "invalid_request", message }));

/** Control and formatting characters could disguise the text where the user reads it. */
const plainLine = (text: string) => text.replaceAll(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, " ").trim();

/**
 * The one write a looks-only thread has. The goal and the look come from the thread's own
 * credential, never from the agent.
 */
export const layer = McpToolAccess.toLayer(GoalLookToolkit, {
  report_goal_look: McpToolAccess.actsAsCaller(({ verdict, sentence, evidence }) =>
    Effect.gen(function* () {
      const caller = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(caller, "This tool");
      const look = thread.goalLook;
      if (thread.looksOnly !== true || look === undefined)
        return yield* refuse("Only a look at a goal can answer.");
      const records = yield* (yield* ThreadManagement.ThreadManagementService)
        .getThreadRecords(thread.threadId, ["runs"])
        .pipe(
          Effect.mapError(
            () =>
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: "Could not read this look. Try again.",
              }),
          ),
        );
      // A later message in the same thread starts another turn, and that one is not the look.
      const run = ThreadManagement.latestActiveRun(records);
      if (run?.userMessageId !== goalLookMessageId(look.lookId))
        return yield* refuse("Only the turn that was started for this look can answer.");
      const said = { sentence: plainLine(sentence), evidence: evidence.map(plainLine) };
      if (said.sentence === "" || said.evidence.includes(""))
        return yield* refuse("Write the sentence and each piece of evidence in plain text.");
      const { kind } = yield* (yield* GroupService)
        .answerLook(look.goalId, { lookId: look.lookId, verdict, ...said })
        .pipe(
          Effect.catch((error) =>
            // The goal was deleted or is no longer here.
            error.reason === "group-not-found"
              ? Effect.succeed({ kind: "late" as const })
              : Effect.fail(
                  new OrchestratorMcpFailure({
                    code: "orchestration_error",
                    message: "Could not record the answer. Try again.",
                  }),
                ),
          ),
        );
      return { recorded: kind === "recorded", message: MESSAGES[kind] };
    }),
  ),
});
