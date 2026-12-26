import { GoalLookAnswer, GoalLookVerdict, OrchestratorMcpFailure } from "@weave/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import { GroupService } from "../../../orchestration-v2/groups/GroupService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

export const GoalLookToolkit = Toolkit.make(
  Tool.make(McpInvocationContext.GOAL_LOOK_TOOL, {
    description:
      "Record what your look found. Call it once, when you have finished looking; the first answer counts. Then end your turn.",
    parameters: Schema.Struct({
      verdict: GoalLookVerdict.annotate({
        description:
          "fine: evidence you read shows the promise holds. wrong: evidence shows it is broken. unsure: the evidence is missing, too old or can be read either way. unsure is a good answer and never raises an alarm.",
      }),
      sentence: GoalLookAnswer.fields.sentence.annotate({
        description: "One plain sentence for the user on what you found. Up to 280 characters.",
      }),
      evidence: GoalLookAnswer.fields.evidence.annotate({
        description:
          "Up to 5 short pointers to what you read, such as a file and line, a commit or a log entry with its time. Up to 200 characters each. Never paste secrets.",
      }),
    }),
    success: Schema.Struct({ recorded: Schema.Boolean, message: Schema.String }),
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies: [
      GroupService,
      ThreadManagement.ThreadManagementService,
      McpInvocationContext.McpInvocationContext,
    ],
  })
    // Codex refuses a tool that may destroy or reach out while nobody can approve it.
    .annotate(Tool.Destructive, false)
    .annotate(Tool.OpenWorld, false)
    .annotate(Tool.Idempotent, true)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
);
