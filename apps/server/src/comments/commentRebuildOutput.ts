import {
  COMMENT_DIGEST_MAX_LENGTH,
  CommentId,
  NonNegativeInt,
  PositiveInt,
  PullRequestReviewGuideNote,
  TrimmedNonEmptyString,
} from "@weave/contracts";
import * as Schema from "effect/Schema";

import { GUIDE_EDIT_ADDITIONS_MAX } from "../pullRequest/pullRequestReviewGuideRevise.ts";

const StopEdit = Schema.Struct({
  stop: NonNegativeInt,
  summary: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2_000))),
  notes: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        ...PullRequestReviewGuideNote.fields,
        title: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
        body: Schema.String.check(Schema.isMaxLength(2_000)),
      }),
    ).check(Schema.isMaxLength(GUIDE_EDIT_ADDITIONS_MAX)),
  ),
  questions: Schema.optionalKey(
    Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(500))).check(
      Schema.isMaxLength(GUIDE_EDIT_ADDITIONS_MAX),
    ),
  ),
});

export const CommentRebuildOutput = Schema.Struct({
  absorbed: Schema.Array(CommentId),
  digest: TrimmedNonEmptyString.check(Schema.isMaxLength(COMMENT_DIGEST_MAX_LENGTH)),
  guideEdits: Schema.Array(
    Schema.Struct({
      pullRequest: PositiveInt,
      edits: Schema.Array(StopEdit),
    }),
  ),
});
