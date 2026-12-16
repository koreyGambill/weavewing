import { CommentId, OrchestratorMcpFailure } from "@weave/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as CommentService from "../../../comments/CommentService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const CommentEntryView = Schema.Struct({
  ordinal: Schema.Int,
  kind: Schema.Literals(["question", "reply", "answer", "note"]),
  author: Schema.Literals(["user", "quick", "check"]),
  status: Schema.Literals(["streaming", "complete", "failed"]),
  text: Schema.String,
});

export const CommentView = Schema.Struct({
  id: CommentId,
  state: Schema.Literals(["open", "resolved"]),
  quote: Schema.String,
  check: Schema.String,
  note: Schema.NullOr(Schema.String),
  entries: Schema.Array(CommentEntryView),
});

export const CommentToolkit = Toolkit.make(
  Tool.make("comment_answer", {
    description:
      "Record your verdict on the quick answer to the comment this side chat checks. Call it exactly once per turn. `confirmed` when the answer is right; `revised` with a corrected `answer` when it is wrong or misses something that matters; `unsure` when you cannot tell. Add `note` only when you learned something beyond your answer that later comments need.",
    parameters: Schema.Struct({
      id: CommentId.annotate({ description: "The comment you are checking, such as C8." }),
      verdict: Schema.Literals(["confirmed", "revised", "unsure"]),
      answer: Schema.optional(
        Schema.String.check(Schema.isMaxLength(4_000)).annotate({
          description:
            "Required with `revised`: the corrected answer, three sentences or fewer unless the comment asked to go deeper.",
        }),
      ),
      note: Schema.optional(
        Schema.String.check(Schema.isMaxLength(4_000)).annotate({
          description:
            "A fact later comments need that the answer does not say, such as a behavior the conversation got wrong. Leave it out when you confirm; a file location alone is not a note.",
        }),
      ),
    }),
    success: Schema.Struct({ id: CommentId, state: Schema.String }),
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    // actsAsCaller checks the calling thread through ThreadManagementService.
    dependencies: [
      CommentService.CommentService,
      ThreadManagement.ThreadManagementService,
      McpInvocationContext.McpInvocationContext,
    ],
  })
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients)
    .annotate(Tool.Meta, { "anthropic/alwaysLoad": true }),
  Tool.make("comment_read", {
    description:
      "Read comments on the conversation this side chat checks, with every question, reply and answer in full. Use it when the ledger clipped an earlier comment you need.",
    parameters: Schema.Struct({
      ids: Schema.optional(
        Schema.Array(CommentId).annotate({ description: 'Comments to read, such as ["C3"].' }),
      ),
      open: Schema.optional(
        Schema.Boolean.annotate({ description: "Read only comments that are not resolved." }),
      ),
    }),
    success: Schema.Struct({ comments: Schema.Array(CommentView) }),
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    // actsAsCaller checks the calling thread through ThreadManagementService.
    dependencies: [
      CommentService.CommentService,
      ThreadManagement.ThreadManagementService,
      McpInvocationContext.McpInvocationContext,
    ],
  })
    .annotate(Tool.Readonly, true)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
);
