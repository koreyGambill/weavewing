import * as Schema from "effect/Schema";

import { IsoDateTime, PositiveInt, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { CommentId } from "./comments.ts";
import { ModelSelection } from "./modelSelection.ts";
import { PullRequestRef } from "./pullRequest.ts";

/** `threadId` is the thread asking: its model writes the guide. The stored guide stays per PR head. */
export const PullRequestGenerateReviewGuideInput = Schema.Struct({
  ...PullRequestRef.fields,
  threadId: Schema.optional(ThreadId),
  confirmedHistoricalHeadSha: Schema.optionalKey(TrimmedNonEmptyString),
});
export type PullRequestGenerateReviewGuideInput = typeof PullRequestGenerateReviewGuideInput.Type;

export const PullRequestReviewGuideAttention = Schema.Struct({
  kind: Schema.Literals(["tradeoff", "contract", "product", "risk", "accessibility"]),
  note: TrimmedNonEmptyString,
});
export type PullRequestReviewGuideAttention = typeof PullRequestReviewGuideAttention.Type;

export const PullRequestReviewGuideExcerpt = Schema.Struct({
  path: TrimmedNonEmptyString,
  side: Schema.Literals(["new", "old"]),
  start: PositiveInt,
  end: PositiveInt,
  caption: Schema.String,
});
export type PullRequestReviewGuideExcerpt = typeof PullRequestReviewGuideExcerpt.Type;

export const PullRequestReviewGuideNote = Schema.Struct({
  path: TrimmedNonEmptyString,
  line: PositiveInt,
  title: TrimmedNonEmptyString,
  body: Schema.String,
});
export type PullRequestReviewGuideNote = typeof PullRequestReviewGuideNote.Type;

export const PullRequestReviewGuideStop = Schema.Struct({
  title: TrimmedNonEmptyString,
  summary: Schema.String,
  attention: Schema.NullOr(PullRequestReviewGuideAttention),
  excerpts: Schema.Array(PullRequestReviewGuideExcerpt),
  files: Schema.Array(
    Schema.Struct({
      path: TrimmedNonEmptyString,
      note: Schema.optionalKey(Schema.String),
    }),
  ),
  notes: Schema.Array(PullRequestReviewGuideNote),
  questions: Schema.Array(TrimmedNonEmptyString),
});
export type PullRequestReviewGuideStop = typeof PullRequestReviewGuideStop.Type;

/** A comment rebuild that revised the guide, and the comments it learned from. */
export const PullRequestReviewGuideRevision = Schema.Struct({
  revisedAt: IsoDateTime,
  /** The thread that owns the comments. */
  threadId: ThreadId,
  comments: Schema.Array(CommentId),
});
export type PullRequestReviewGuideRevision = typeof PullRequestReviewGuideRevision.Type;

export const PullRequestReviewGuide = Schema.Struct({
  headSha: TrimmedNonEmptyString,
  generatedAt: IsoDateTime,
  modelSelection: ModelSelection,
  stops: Schema.Array(PullRequestReviewGuideStop),
  /** Oldest first; absent until comments revise the guide. */
  revisions: Schema.optionalKey(Schema.Array(PullRequestReviewGuideRevision)),
});
export type PullRequestReviewGuide = typeof PullRequestReviewGuide.Type;

export const GenerateDiffReviewGuideInput = Schema.Struct({
  threadId: ThreadId,
  source: Schema.Union([
    Schema.TaggedStruct("Commit", { commitSha: TrimmedNonEmptyString }),
    Schema.TaggedStruct("CommitRange", {
      baseRef: TrimmedNonEmptyString,
      headRef: TrimmedNonEmptyString,
    }),
    Schema.TaggedStruct("Worktree", { baseRef: Schema.optionalKey(TrimmedNonEmptyString) }),
    Schema.TaggedStruct("Uncommitted", {}),
  ]),
});
export type GenerateDiffReviewGuideInput = typeof GenerateDiffReviewGuideInput.Type;

export const DiffReviewGuide = Schema.Struct({
  title: TrimmedNonEmptyString,
  patch: Schema.String,
  stops: Schema.Array(PullRequestReviewGuideStop),
});
export type DiffReviewGuide = typeof DiffReviewGuide.Type;

export const PullRequestReviewGuideRun = Schema.Union([
  Schema.TaggedStruct("Running", {
    headSha: TrimmedNonEmptyString,
    startedAt: IsoDateTime,
  }),
  Schema.TaggedStruct("Failed", {
    headSha: TrimmedNonEmptyString,
    failedAt: IsoDateTime,
    detail: TrimmedNonEmptyString,
  }),
]);
export type PullRequestReviewGuideRun = typeof PullRequestReviewGuideRun.Type;

export const PullRequestReviewGuideResult = Schema.Struct({
  guide: Schema.NullOr(PullRequestReviewGuide),
  run: Schema.NullOr(PullRequestReviewGuideRun),
  currentHeadSha: Schema.NullOr(TrimmedNonEmptyString),
  confirmHistoricalHeadSha: Schema.optionalKey(TrimmedNonEmptyString),
  /** Set once there is a second profile: a guide belongs to its pull request, not to a profile. */
  readByEveryProfile: Schema.optionalKey(Schema.Literal(true)),
});
export type PullRequestReviewGuideResult = typeof PullRequestReviewGuideResult.Type;
