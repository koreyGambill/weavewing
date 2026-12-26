import * as Schema from "effect/Schema";

import { AssistantCitation } from "./assistantCitations.ts";
import {
  EnvironmentId,
  ForwardCompatibleArray,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "./baseSchemas.ts";
import { GoalLookFinding, GroupId } from "./groups.ts";
import { TrackedAskContext, TrackedAskId } from "./trackedAnswers.ts";

/** Image and file records reference `ChatAttachment` ids, never bytes. */

export const COMPOSER_CONTEXT_KINDS = [
  "image",
  "file",
  "terminal",
  "element",
  "preview-annotation",
  "review-comment",
  "artifact-answer",
  "mention",
  "skill",
  "thread",
  "environment",
  "response",
  "waiting-item",
  "page-answer",
  "goal",
] as const;
export type KnownComposerContextKind = (typeof COMPOSER_CONTEXT_KINDS)[number];

const CONTEXT_ID_MAX_CHARS = 128;
const CONTEXT_ID_PATTERN = /^[a-z0-9_-]+$/i;
const CONTEXT_KIND_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;
const KNOWN_KIND_PATTERN = new RegExp(`^(?!(?:${COMPOSER_CONTEXT_KINDS.join("|")})$)`);

export const COMPOSER_CONTEXT_LABEL_MAX_CHARS = 200;
export const COMPOSER_CONTEXT_TERMINAL_TEXT_MAX_CHARS = 64_000;
const COMPOSER_CONTEXT_ELEMENT_HTML_MAX_CHARS = 8_000;
const COMPOSER_CONTEXT_ELEMENT_STYLES_MAX_CHARS = 8_000;
export const COMPOSER_CONTEXT_REVIEW_TEXT_MAX_CHARS = 16_000;
export const COMPOSER_CONTEXT_REVIEW_DIFF_MAX_CHARS = 32_000;
export const COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS = 8_000;
export const COMPOSER_CONTEXT_WAITING_ITEM_NOTE_MAX_CHARS = 16_000;
export const COMPOSER_CONTEXT_PAGE_ANSWER_TEXT_MAX_CHARS = 4_000;

export const ComposerContextId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(CONTEXT_ID_MAX_CHARS),
  Schema.isPattern(CONTEXT_ID_PATTERN),
).pipe(Schema.brand("ComposerContextId"));
export type ComposerContextId = typeof ComposerContextId.Type;

export const ComposerContextReferenceId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(CONTEXT_ID_MAX_CHARS),
  Schema.isPattern(CONTEXT_ID_PATTERN),
).pipe(Schema.brand("ComposerContextReferenceId"));
export type ComposerContextReferenceId = typeof ComposerContextReferenceId.Type;

export const ComposerContextKind = TrimmedNonEmptyString.check(
  Schema.isPattern(CONTEXT_KIND_PATTERN),
);
export type ComposerContextKind = typeof ComposerContextKind.Type;

// Duplicates the private ChatAttachmentId rules to avoid an orchestration.ts import cycle.
const ContextAttachmentId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(CONTEXT_ID_MAX_CHARS),
  Schema.isPattern(CONTEXT_ID_PATTERN),
);
const ContextLabel = Schema.String.check(Schema.isMaxLength(COMPOSER_CONTEXT_LABEL_MAX_CHARS));
const BoundedString = (max: number) => Schema.String.check(Schema.isMaxLength(max));
const ShortString = BoundedString(2_048);
const NullableShortString = Schema.NullOr(ShortString);

export const PullRequestContextMetadata = Schema.Struct({
  number: PositiveInt,
  title: ShortString,
  url: ShortString,
  headBranch: ShortString,
  baseBranch: ShortString,
  state: Schema.Literals(["open", "closed", "merged"]),
  isDraft: Schema.Boolean,
});
export type PullRequestContextMetadata = typeof PullRequestContextMetadata.Type;

const recordBase = {
  version: Schema.Literal(1),
  contextId: ComposerContextId,
  label: ContextLabel,
} as const;

const attachmentBinding = {
  attachmentId: ContextAttachmentId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  mimeType: TrimmedNonEmptyString.check(Schema.isMaxLength(100)),
  sizeBytes: NonNegativeInt,
} as const;

export const ImageContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("image"),
  ...attachmentBinding,
});
export type ImageContextRecord = typeof ImageContextRecord.Type;

export const FileContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("file"),
  ...attachmentBinding,
});
export type FileContextRecord = typeof FileContextRecord.Type;

export const TerminalContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("terminal"),
  terminalId: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  terminalLabel: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  lineStart: NonNegativeInt,
  lineEnd: NonNegativeInt,
  text: BoundedString(COMPOSER_CONTEXT_TERMINAL_TEXT_MAX_CHARS),
}).check(Schema.makeFilter((record) => record.lineEnd >= record.lineStart));
export type TerminalContextRecord = typeof TerminalContextRecord.Type;

export const ElementContextSource = Schema.Struct({
  functionName: NullableShortString,
  fileName: NullableShortString,
  lineNumber: Schema.NullOr(NonNegativeInt),
  columnNumber: Schema.NullOr(NonNegativeInt),
});
export type ElementContextSource = typeof ElementContextSource.Type;

export const ElementContextDetails = Schema.Struct({
  pageUrl: ShortString,
  pageTitle: NullableShortString,
  tagName: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  selector: NullableShortString,
  htmlPreview: BoundedString(COMPOSER_CONTEXT_ELEMENT_HTML_MAX_CHARS),
  componentName: NullableShortString,
  source: Schema.NullOr(ElementContextSource),
  styles: BoundedString(COMPOSER_CONTEXT_ELEMENT_STYLES_MAX_CHARS),
});
export type ElementContextDetails = typeof ElementContextDetails.Type;

export const ElementContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("element"),
  ...ElementContextDetails.fields,
});
export type ElementContextRecord = typeof ElementContextRecord.Type;

// `optionalKey` rejects explicit undefined within one record, so only that record is dropped.
export const PreviewAnnotationContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("preview-annotation"),
  annotationId: ShortString,
  pageUrl: ShortString,
  pageTitle: NullableShortString,
  comment: BoundedString(COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS),
  targetSummary: ShortString,
  styleChanges: Schema.Array(ShortString).check(Schema.isMaxLength(200)),
  elements: Schema.optionalKey(Schema.Array(ElementContextDetails).check(Schema.isMaxLength(50))),
  elementIds: Schema.optionalKey(Schema.Array(ShortString).check(Schema.isMaxLength(50))),
  regionCount: Schema.optionalKey(NonNegativeInt),
  strokeCount: Schema.optionalKey(NonNegativeInt),
  styleChangeDetails: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        targetId: ShortString,
        selector: NullableShortString,
        property: ShortString,
        previousValue: BoundedString(COMPOSER_CONTEXT_ELEMENT_STYLES_MAX_CHARS),
        value: BoundedString(COMPOSER_CONTEXT_ELEMENT_STYLES_MAX_CHARS),
      }),
    ).check(Schema.isMaxLength(200)),
  ),
  screenshotContextId: Schema.optionalKey(ComposerContextId),
});
export type PreviewAnnotationContextRecord = typeof PreviewAnnotationContextRecord.Type;

export const ReviewCommentContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("review-comment"),
  sectionId: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  sectionTitle: ShortString,
  filePath: TrimmedNonEmptyString.check(Schema.isMaxLength(2_048)),
  startIndex: NonNegativeInt,
  endIndex: NonNegativeInt,
  rangeLabel: ShortString,
  text: BoundedString(COMPOSER_CONTEXT_REVIEW_TEXT_MAX_CHARS),
  diff: BoundedString(COMPOSER_CONTEXT_REVIEW_DIFF_MAX_CHARS),
  fenceLanguage: Schema.optionalKey(BoundedString(64)),
  pullRequest: Schema.optionalKey(PullRequestContextMetadata),
}).check(Schema.makeFilter((record) => record.endIndex >= record.startIndex));
export type ReviewCommentContextRecord = typeof ReviewCommentContextRecord.Type;

export const ArtifactAnswerContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("artifact-answer"),
  artifactId: TrimmedNonEmptyString,
  questionId: TrimmedNonEmptyString,
  answerRevision: NonNegativeInt,
  title: ShortString,
  artifactVersion: PositiveInt,
  question: Schema.String,
  choice: Schema.String,
  note: Schema.String,
});
export type ArtifactAnswerContextRecord = typeof ArtifactAnswerContextRecord.Type;

export const MentionContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("mention"),
  path: TrimmedNonEmptyString.check(Schema.isMaxLength(2_048)),
});
export type MentionContextRecord = typeof MentionContextRecord.Type;

export const SkillContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("skill"),
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
});
export type SkillContextRecord = typeof SkillContextRecord.Type;

export const ThreadContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("thread"),
  environmentId: EnvironmentId,
  threadId: ThreadId,
  title: ContextLabel,
});
export type ThreadContextRecord = typeof ThreadContextRecord.Type;

/**
 * One of the user's machines (a Weavewing environment), mentioned so the agent
 * links it or works there. Only identity travels: the agent links it by id,
 * and the user's client supplies its addresses.
 */
export const EnvironmentContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("environment"),
  environmentId: EnvironmentId,
});
export type EnvironmentContextRecord = typeof EnvironmentContextRecord.Type;

/**
 * An earlier assistant response the user is replying to. Only its identity and opening travel:
 * the agent rereads the rest by item id, so a reply costs the same however long the response is.
 */
export const ResponseContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("response"),
  /** Where the response is and how it starts, as the reader saw it. */
  citation: AssistantCitation,
  itemId: TurnItemId,
  /** The subagents whose results that response reported on. */
  subagents: Schema.optional(
    Schema.Array(
      Schema.Struct({
        threadId: ThreadId,
        title: ContextLabel,
        /** Set when the subagent's thread lives on a linked environment. */
        environmentId: Schema.optional(EnvironmentId),
      }),
    ).check(Schema.isMaxLength(20)),
  ),
});
export type ResponseContextRecord = typeof ResponseContextRecord.Type;

/**
 * Something waiting on the user that their message is about, added by a card's Discuss. `key` is
 * the question id for a question and the list item id for a user task.
 */
export const WaitingItemContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("waiting-item"),
  itemKind: Schema.Literals(["question", "task"]),
  key: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  /** The thread's display reference, such as Q3. */
  ref: TrimmedNonEmptyString.check(Schema.isMaxLength(32)),
  title: ShortString,
  /** A question's draft note as its card held it when the message was sent. */
  note: Schema.optional(BoundedString(COMPOSER_CONTEXT_WAITING_ITEM_NOTE_MAX_CHARS)),
});
export type WaitingItemContextRecord = typeof WaitingItemContextRecord.Type;

/**
 * Text a page shown with `html_render` handed to the composer, which the user then sent.
 * `pageAttachmentId` names the page's attachment, so the server can check that it belongs to
 * the message's thread. It is not `attachmentId`, which clients read as an image or file binding.
 */
export const PageAnswerContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("page-answer"),
  pageAttachmentId: ContextAttachmentId,
  title: ShortString,
  text: BoundedString(COMPOSER_CONTEXT_PAGE_ANSWER_TEXT_MAX_CHARS),
});
export type PageAnswerContextRecord = typeof PageAnswerContextRecord.Type;

/**
 * A goal the user cited. `environmentId` and `groupId` identify it; `title` and `initiative` are
 * the names the user saw when citing, so an agent still finds a renamed goal by its id.
 */
export const GoalContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("goal"),
  environmentId: EnvironmentId,
  groupId: GroupId,
  title: ShortString,
  initiative: Schema.optional(Schema.Struct({ groupId: GroupId, name: ShortString })),
  /**
   * What a watching agent found wrong. A server keeps it only while it is the finding it stores for
   * this goal, so nothing else can speak in that agent's name.
   */
  finding: Schema.optional(GoalLookFinding),
});
export type GoalContextRecord = typeof GoalContextRecord.Type;

const isJson = Schema.is(Schema.Json);

/** Excludes known discriminators so malformed known records fail their own schema. */
export const UnknownContextRecord = Schema.Struct({
  ...recordBase,
  kind: ComposerContextKind.check(Schema.isPattern(KNOWN_KIND_PATTERN)),
  payload: Schema.Unknown.check(
    Schema.makeFilter((payload) => {
      let encoded: string | undefined;
      try {
        encoded = JSON.stringify(payload);
      } catch {
        return false;
      }
      return encoded !== undefined && encoded.length <= 64_000 && isJson(payload);
    }),
  ),
});
export type UnknownContextRecord = typeof UnknownContextRecord.Type;

export const KnownComposerContextRecord = Schema.Union([
  ImageContextRecord,
  FileContextRecord,
  TerminalContextRecord,
  ElementContextRecord,
  PreviewAnnotationContextRecord,
  ReviewCommentContextRecord,
  ArtifactAnswerContextRecord,
  MentionContextRecord,
  SkillContextRecord,
  ThreadContextRecord,
  EnvironmentContextRecord,
  ResponseContextRecord,
  WaitingItemContextRecord,
  PageAnswerContextRecord,
  GoalContextRecord,
]);
export type KnownComposerContextRecord = typeof KnownComposerContextRecord.Type;

export const ComposerContextRecord = Schema.Union([
  ...KnownComposerContextRecord.members,
  UnknownContextRecord,
]);
export type ComposerContextRecord = typeof ComposerContextRecord.Type;

export const COMPOSER_CONTEXT_MAX_RECORDS = 200;
const COMPOSER_CONTEXT_MAX_SERIALIZED_CHARS = 16_000_000;

/** Structured context riding on a user message. Undecodable records are dropped, not fatal. */
export const OrchestrationMessageContext = Schema.Struct({
  version: Schema.Literal(1),
  /** The bounded conversation snapshot captured when a refresh was submitted. */
  sideChatRefresh: Schema.optional(Schema.String.check(Schema.isMaxLength(16_000))),
  /** Root refresh capture time, before which excerpts were considered for the snapshot. */
  sideChatRefreshBefore: Schema.optional(IsoDateTime),
  sideChatRefreshAfterArchive: Schema.optional(ThreadId),
  trackedAsk: Schema.optional(TrackedAskContext),
  clearTrackedAsk: Schema.optionalKey(Schema.Literal(true)),
  discussAnswers: Schema.optional(Schema.Array(TrackedAskId).check(Schema.isMaxLength(20))),
  records: Schema.Array(Schema.Unknown)
    .check(
      Schema.isMaxLength(COMPOSER_CONTEXT_MAX_RECORDS),
      Schema.makeFilter((records) => {
        try {
          return JSON.stringify(records).length <= COMPOSER_CONTEXT_MAX_SERIALIZED_CHARS;
        } catch {
          return false;
        }
      }),
    )
    .pipe(Schema.decodeTo(ForwardCompatibleArray(ComposerContextRecord)))
    .check(
      Schema.makeFilter(
        (records) => new Set(records.map((record) => record.contextId)).size === records.length,
      ),
    ),
});
export type OrchestrationMessageContext = typeof OrchestrationMessageContext.Type;
