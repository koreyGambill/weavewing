import {
  COMMENT_DIGEST_MAX_LENGTH,
  COMMENT_POSTS_PER_RUN_LIMIT,
  COMMENT_TEXT_MAX_LENGTH,
  CommentId,
  OrchestratorMcpFailure,
} from "@weave/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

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

const StopEdit = Schema.Struct({
  stop: Schema.Int.annotate({
    description: "The stop's number as the guide in your prompt shows it.",
  }),
  summary: Schema.optional(
    Schema.String.check(Schema.isMaxLength(4_000)).annotate({
      description:
        "A replacement summary, only where the comments showed the old one wrong or incomplete.",
    }),
  ),
  notes: Schema.optional(
    Schema.Array(
      Schema.Struct({
        path: Schema.String.check(Schema.isMinLength(1)),
        line: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
        title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
        body: Schema.String.check(Schema.isMaxLength(2_000)),
      }),
    )
      .check(Schema.isMaxLength(5))
      .annotate({ description: "Notes to add on lines of the stop's files, at most 5." }),
  ),
  questions: Schema.optional(
    Schema.Array(Schema.String.check(Schema.isMaxLength(500)))
      .check(Schema.isMaxLength(5))
      .annotate({ description: "Review questions to add to the stop, at most 5." }),
  ),
});

/** The tool of the hidden fork that rebuilds a thread's comment base. */
export const CommentRebuildToolkit = Toolkit.make(
  Tool.make("comment_rebuild_complete", {
    description:
      "Record the rebuild you were asked to run: the new digest, the exact comment ids it absorbed, and any review guide edits. It is refused unless `absorbed` lists exactly the comments in your prompt; the error names any missing or extra ids, so fix the list and call again.",
    parameters: Schema.Struct({
      absorbed: Schema.Array(CommentId).annotate({
        description:
          'Every comment id in your prompt\'s "Comments to absorb", such as ["C3", "C4"].',
      }),
      digest: Schema.String.check(
        Schema.isMinLength(1),
        Schema.isMaxLength(COMMENT_DIGEST_MAX_LENGTH),
      ).annotate({
        description:
          "The new digest: what the current digest says that still holds plus what these comments established, citing comment ids.",
      }),
      guideEdits: Schema.optional(
        Schema.Array(
          Schema.Struct({
            pullRequest: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
              description: "The guide's pull request number.",
            }),
            edits: Schema.Array(StopEdit),
          }),
        ).annotate({ description: "Edits to the review guides in your prompt, if any need them." }),
      ),
    }),
    success: Schema.Struct({
      baseId: Schema.String,
      absorbed: Schema.Int,
      guides: Schema.Array(
        Schema.Struct({
          pullRequest: Schema.Int,
          revised: Schema.Boolean,
          reason: Schema.optional(Schema.String),
        }),
      ),
    }),
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    // actsAsCaller checks the calling thread through ThreadManagementService.
    dependencies,
  })
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients)
    .annotate(Tool.Meta, { "anthropic/alwaysLoad": true }),
);

/** Posting a comment on lines of code, for an agent working in a main thread. */
export const CommentPostToolkit = Toolkit.make(
  Tool.make("comment_post", {
    description: `Leave a comment on a range of lines in a file, shown beside those lines in the thread's diff panel, or in a linked pull request's review when you name it. Use it for a finding a reviewer should see on the exact lines, such as a bug, a risk or a missing test; not for progress notes or anything you will fix yourself this turn. Pass the lines exactly as the file reads them; for a pull request they must match its head. The person can reply and get answers. At most ${COMMENT_POSTS_PER_RUN_LIMIT} per turn.`,
    parameters: Schema.Struct({
      path: Schema.String.check(Schema.isMinLength(1)).annotate({
        description: "The file, relative to the repository root.",
      }),
      start: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
        description: "The first line, as the file reads now.",
      }),
      end: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
        description: "The last line.",
      }),
      lines: Schema.String.check(Schema.isMaxLength(8_000)).annotate({
        description: "The exact text of lines start to end, one per line, copied from the file.",
      }),
      text: Schema.String.check(
        Schema.isMinLength(1),
        Schema.isMaxLength(COMMENT_TEXT_MAX_LENGTH),
      ).annotate({
        description: "The comment: what is wrong or worth a look, and why, in a few sentences.",
      }),
      pullRequest: Schema.optional(
        Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
          description: "A pull request linked to this thread, to show the comment in its review.",
        }),
      ),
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
