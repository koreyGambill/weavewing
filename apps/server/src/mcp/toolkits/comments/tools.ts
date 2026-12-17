import {
  COMMENT_POSTS_PER_RUN_LIMIT,
  COMMENT_TEXT_MAX_LENGTH,
  CommentId,
  OrchestratorMcpFailure,
} from "@weave/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import { CommentPostTarget } from "../../../comments/commentPostLines.ts";
import * as CommentService from "../../../comments/CommentService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const CommentEntryView = Schema.Struct({
  ordinal: Schema.Int,
  kind: Schema.Literals(["question", "reply", "answer", "note"]),
  author: Schema.Literals(["user", "quick", "check", "agent"]),
  status: Schema.Literals(["streaming", "complete", "failed"]),
  text: Schema.String,
});

export const CommentView = Schema.Struct({
  id: CommentId,
  state: Schema.Literals(["open", "resolved"]),
  quote: Schema.String,
  check: Schema.String,
  note: Schema.NullOr(Schema.String),
  /** The rebuild that absorbed the comment's earlier entries, if any. */
  absorbedBy: Schema.NullOr(Schema.String),
  entries: Schema.Array(CommentEntryView),
});

const dependencies = [
  CommentService.CommentService,
  ThreadManagement.ThreadManagementService,
  McpInvocationContext.McpInvocationContext,
];

/** Tools of the hidden fork that checks a comment. */
export const CommentCheckToolkit = Toolkit.make(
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
);

/** Reading comments in full, for checks and rebuilds whose ledger clipped one. */
export const CommentReadToolkit = Toolkit.make(
  Tool.make("comment_read", {
    description:
      "Read comments on the conversation this side chat checks or rebuilds, with every question, reply and answer in full. Use it when the ledger clipped an earlier comment you need.",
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

/** Posting a comment on lines of code, for an agent working in a main thread. */
export const CommentPostToolkit = Toolkit.make(
  Tool.make("comment_post", {
    description: `Leave a code review finding on exact lines in the thread's diff or a linked pull request. Choose the pull request head, a local branch, HEAD, or the latest checkpoint for uncommitted work from a previous turn. The server reads the selected Git snapshot. For a checkpoint, pass the exact lines. Ignored files and changes made after the latest checkpoint are unavailable there. If the lines are unavailable, explain in a regular reply. Use this for review findings, not for progress notes or work you will fix in this turn. At most ${COMMENT_POSTS_PER_RUN_LIMIT} per turn.`,
    parameters: Schema.Struct({
      target: CommentPostTarget.annotate({
        description:
          "The Git snapshot to read. Use checkpoint for uncommitted changes from the latest completed turn.",
      }),
      path: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1_000)).annotate({
        description: "The file, relative to the repository root.",
      }),
      start: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
        description: "The first line in the selected snapshot.",
      }),
      end: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
        description: "The last line in the selected snapshot.",
      }),
      lines: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(8_000))).annotate({
        description: "Exact text of the selected lines, one per line. Required for checkpoint.",
      }),
      text: Schema.String.check(
        Schema.isMinLength(1),
        Schema.isMaxLength(COMMENT_TEXT_MAX_LENGTH),
      ).annotate({
        description: "What the reviewer should look at and why.",
      }),
    }),
    success: Schema.Struct({ id: CommentId }),
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    // actsAsCaller checks the calling thread through ThreadManagementService.
    dependencies,
  })
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
);
