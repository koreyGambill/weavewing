import * as Schema from "effect/Schema";
import { EnvironmentId, MessageId, NonNegativeInt, ThreadId } from "./baseSchemas.ts";

export const ASSISTANT_CITATION_MAX_TEXT_LENGTH = 8_000;
export const ASSISTANT_CITATION_MAX_COMMENT_LENGTH = 8_000;
export const ASSISTANT_CITATION_CONTEXT_LENGTH = 32;
// Provider message IDs nest and re-encode their thread and turn IDs, so they outgrow a few hundred characters.
export const ASSISTANT_CITATION_MAX_ID_LENGTH = 4_096;

/**
 * A quote of a tracked answer names it in `messageId` as `tracked-answer:<id>:<n>`, since an
 * answer has no message. A field of its own would make clients that predate it reject the whole
 * quote; in this slot they still parse it and show the quoted text.
 */
const TRACKED_ANSWER_SOURCE = /^tracked-answer:(A[1-9]\d*):([1-9]\d*)$/;
const TRACKED_ANSWER_ID_MAX_LENGTH = 32;

export function trackedAnswerCitationSource(id: string, n: number): MessageId {
  return MessageId.make(`tracked-answer:${id}:${n}`);
}

/** The tracked answer a quote is from, or null for a quote of a message. */
export function citedTrackedAnswer(
  messageId: string,
): { readonly id: string; readonly n: number } | null {
  const match = TRACKED_ANSWER_SOURCE.exec(messageId);
  if (!match) return null;
  const id = match[1]!;
  const n = Number(match[2]);
  return id.length <= TRACKED_ANSWER_ID_MAX_LENGTH && Number.isSafeInteger(n) ? { id, n } : null;
}

/** A quote of a question's card names the question in the same slot, for the same reason. */
const THREAD_QUESTION_SOURCE = /^thread-question:(Q[1-9]\d{0,14})$/;

export const threadQuestionCitationSource = (questionId: string): MessageId =>
  MessageId.make(`thread-question:${questionId}`);

/** The question whose card a quote is from, or null for a quote of anything else. */
export const citedThreadQuestion = (messageId: string): string | null =>
  THREAD_QUESTION_SOURCE.exec(messageId)?.[1] ?? null;

/**
 * A quote of an HTML page names the page in the same slot: one shown with `html_render` by its
 * attachment, or an artifact by its ID. The title travels along, as the page may be gone later.
 * `htmlPageCitationSource` in `@weave/shared/assistantCitations` makes it.
 */
const HTML_PAGE_SOURCE = /^html-(page|artifact):([^:]+):([^:]+)$/;

export interface CitedHtmlPage {
  readonly kind: "page" | "artifact";
  readonly id: string;
  readonly title: string;
}

/** The HTML page a quote is from, or null for a quote of anything else. */
export function citedHtmlPage(messageId: string): CitedHtmlPage | null {
  const match = HTML_PAGE_SOURCE.exec(messageId);
  if (!match) return null;
  try {
    return {
      kind: match[1] === "artifact" ? "artifact" : "page",
      id: decodeURIComponent(match[2]!),
      title: decodeURIComponent(match[3]!),
    };
  } catch {
    return null;
  }
}

/** Positions are UTF-16 offsets, not Markdown offsets. */
export const AssistantCitation = Schema.Struct({
  version: Schema.Literal(1),
  environmentId: EnvironmentId.check(Schema.isMaxLength(ASSISTANT_CITATION_MAX_ID_LENGTH)),
  threadId: ThreadId.check(Schema.isMaxLength(ASSISTANT_CITATION_MAX_ID_LENGTH)),
  messageId: MessageId.check(Schema.isMaxLength(ASSISTANT_CITATION_MAX_ID_LENGTH)),
  text: Schema.String.check(
    Schema.isNonEmpty(),
    Schema.isMaxLength(ASSISTANT_CITATION_MAX_TEXT_LENGTH),
  ),
  comment: Schema.optional(
    Schema.String.check(Schema.isMaxLength(ASSISTANT_CITATION_MAX_COMMENT_LENGTH)),
  ),
  start: NonNegativeInt.check(Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER)),
  end: NonNegativeInt.check(Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER)),
  prefix: Schema.String.check(Schema.isMaxLength(ASSISTANT_CITATION_CONTEXT_LENGTH)),
  suffix: Schema.String.check(Schema.isMaxLength(ASSISTANT_CITATION_CONTEXT_LENGTH)),
}).check(
  Schema.makeFilter((citation) => citation.end > citation.start && citation.text.trim().length > 0),
);
export type AssistantCitation = typeof AssistantCitation.Type;

/** A quote in the parent thread's rendered assistant text, using normalized UTF-16 offsets. */
export const SideChatAnchor = Schema.Struct({
  messageId: AssistantCitation.fields.messageId,
  text: AssistantCitation.fields.text,
  start: AssistantCitation.fields.start,
  end: AssistantCitation.fields.end,
  prefix: AssistantCitation.fields.prefix,
  suffix: AssistantCitation.fields.suffix,
}).check(Schema.makeFilter((anchor) => anchor.end > anchor.start && anchor.text.trim().length > 0));
export type SideChatAnchor = typeof SideChatAnchor.Type;
