import {
  OrchestratorMcpFailure,
  TrackedAnswerMore,
  TrackedAnswerText,
  TrackedAskId,
} from "@weave/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import { ThreadWorkspace } from "../../../threadWorkspace/ThreadWorkspace.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

/** Only a successful save returns this, so a refused call never asks the agent to present its answer. */
export const TRACKED_ANSWER_SAVED_NEXT =
  "Copy the answer you saved into your reply's prose once, character for character, without announcing, labeling or quoting it. Put citations or other detail in separate sentences.";

export const AnswerToolkit = Toolkit.make(
  Tool.make("answer_give", {
    description:
      "Save a confirmed answer to a tracked question (A1, ...). Wait for the result. Copy the answer verbatim once into final reply prose. Weave links the passage or shows the saved answer. The user closes it. A new answer replaces the old.",
    parameters: Schema.Struct({
      id: TrackedAskId.annotate({ description: "The tracked question, such as A3." }),
      answer: TrackedAnswerText.annotate({
        description:
          "One short, self-contained Markdown sentence or paragraph. Up to 4000 characters.",
      }),
      more: Schema.optional(
        TrackedAnswerMore.annotate({
          description:
            "Where the fuller answer lives: an artifact id, an absolute file path, a URL or a thread link.",
        }),
      ),
    }),
    success: Schema.Struct({
      id: TrackedAskId,
      answer: Schema.Int,
      state: Schema.Literal("answered"),
      next: Schema.String,
    }),
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies: [
      ThreadWorkspace,
      ThreadManagement.ThreadManagementService,
      McpInvocationContext.McpInvocationContext,
    ],
  })
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients)
    .annotate(Tool.Meta, { "anthropic/alwaysLoad": true }),
);
