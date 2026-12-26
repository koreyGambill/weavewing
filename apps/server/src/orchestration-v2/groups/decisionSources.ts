import {
  OrchestrationMessageContext,
  THREAD_QUESTION_COMMENTS_ARTIFACT_ID,
  THREAD_QUESTIONS_ARTIFACT_ID,
  type GoalDecision,
  type GoalDecisionBasis,
  type GoalDecisionWords,
  type MessageId,
  type ScopedThreadRef,
  type ThreadId,
  type ThreadQuestion,
} from "@weave/contracts";
import { collectAssistantCitations } from "@weave/shared/assistantCitations";
import { upgradeLegacyContextMessage } from "@weave/shared/composerContextLegacy";
import {
  replaceComposerContextReferences,
  stripAttachmentOnlyBootstrapPrompt,
} from "@weave/shared/composerContextReferences";
import { replaceThreadLinks } from "@weave/shared/threadLinks";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { citedMessages, type CitedMessage } from "../currentUserMessage.ts";

const WORDS_CHARS = 600;
const LEFT_OUT = "[…]";

const decodeContext = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.toCodecJson(OrchestrationMessageContext)),
);

/** The start of a text, cut at a word. */
export function startOfText(text: string, limit: number) {
  const plain = text.trim();
  if (plain.length <= limit) return { text: plain, partial: false };
  const start = plain.slice(0, limit);
  const word = start.lastIndexOf(" ");
  return { text: `${(word > 0 ? start.slice(0, word) : start).trimEnd()}…`, partial: true };
}

const QUOTE_LINE = /^\s*(?:(?:[-*+]|\d+[.)])\s+)*>/;

/**
 * What a message says without the passages it quotes, which someone else may have written. As in
 * Markdown, a quote goes on until a blank line, also where its lines carry no mark.
 */
function withoutQuotes(text: string) {
  let own = "";
  let cursor = 0;
  for (const { citation, start, end } of collectAssistantCitations(text)) {
    own += `${text.slice(cursor, start)}${LEFT_OUT} ${citation.comment ?? ""}`;
    cursor = end;
  }
  own += text.slice(cursor);
  let quoted = false;
  const lines = own.split(/\r?\n/).map((line) => {
    quoted = QUOTE_LINE.test(line) || (quoted && line.trim() !== "");
    return quoted ? LEFT_OUT : line;
  });
  return lines
    .filter((line, index) => line !== LEFT_OUT || lines[index - 1] !== LEFT_OUT)
    .join("\n");
}

type UserMessage = Extract<CitedMessage, { author: "user" }>;

/** What the user chose and wrote on the cards that a message carries. */
function cardAnswers({ context }: UserMessage) {
  const records = Option.match(decodeContext(context), {
    onNone: () => [],
    onSome: (context) => context.records,
  });
  return records.flatMap((record) => {
    if (record.kind !== "artifact-answer" || !("artifactId" in record)) return [];
    const { artifactId, choice, note, question, questionId } = record;
    const comment = artifactId === THREAD_QUESTION_COMMENTS_ARTIFACT_ID;
    const text = (comment ? [note] : [choice, note])
      .filter((part) => part.trim() !== "")
      .join("\n");
    return text === "" ? [] : [{ artifactId, question, questionId, text }];
  });
}

/** The user's own words in a message they sent, or null when it holds none. */
function ownWords(message: UserMessage) {
  const answers = cardAnswers(message);
  // What the app names a reference by is not the user's wording either.
  const typed = withoutQuotes(
    replaceThreadLinks(
      replaceComposerContextReferences(
        stripAttachmentOnlyBootstrapPrompt(upgradeLegacyContextMessage(message.text).text),
        ({ kind }) => (kind === "artifact-answer" ? "" : LEFT_OUT),
      ),
      () => LEFT_OUT,
    ),
  ).trim();
  const said = typed.replaceAll(LEFT_OUT, "").trim() === "" ? "" : typed;
  const text = [...answers.map(({ text }) => text), said].filter((part) => part !== "").join("\n");
  if (text === "") return null;
  const question = answers.length === 1 && said === "" ? answers[0]!.question : null;
  return { question, text };
}

/**
 * What each decision that an agent recorded as the user's rests on. Who wrote the source is read
 * from what the server stored about it, so an agent's record cannot vouch for itself.
 */
export const readDecisionSources = Effect.fn("decisionSources.read")(function* (input: {
  readonly decisions: readonly GoalDecision[];
  /** Null for a thread of another environment, or a deleted one. */
  readonly readable: (source: ScopedThreadRef) => ThreadId | null;
  readonly questions: (threadId: ThreadId) => readonly ThreadQuestion[];
}) {
  const named = input.decisions.flatMap(
    ({ id, version, decidedBy, recordedBy, recordedAt, source }) => {
      if (decidedBy !== "user" || recordedBy.kind === "user") return [];
      const threadId = source ? input.readable(source) : null;
      // The card as the decision names it. One that later took its place may say something else.
      const card =
        threadId === null || source?.questionRef === undefined
          ? undefined
          : input.questions(threadId).find(({ id }) => id === source.questionRef);
      return [{ id, version, recordedAt, source, threadId, card }];
    },
  );
  const messages = yield* citedMessages(
    new Set(
      named.flatMap(({ source, card }) =>
        [source?.messageId, card?.sentInMessageId, card?.settledFromMessageId].filter(
          (id) => id !== undefined,
        ),
      ),
    ),
  );
  return named.map(({ id, version, recordedAt, source, threadId, card }): GoalDecisionBasis => {
    const basis = (
      state: GoalDecisionBasis["state"],
      words: GoalDecisionWords | null = null,
    ): GoalDecisionBasis => ({ decisionId: id, version, state, words });
    if (source === undefined || (!source.messageId && !source.questionRef)) return basis("unnamed");
    if (threadId === null) return basis("unavailable");
    const thread = { environmentId: source.environmentId, threadId };
    /** The message, unless it is of another thread or came only after the decision. */
    const read = (messageId: MessageId | undefined) => {
      const message = messageId && messages.get(messageId);
      return message &&
        message.threadId === threadId &&
        Date.parse(message.at) <= Date.parse(recordedAt)
        ? message
        : undefined;
    };
    const yours = (
      { question, text }: { question: string | null; text: string },
      messageId: MessageId,
    ) => basis("yours", { question, ...startOfText(text, WORDS_CHARS), thread, messageId });

    const sent = read(card?.sentInMessageId);
    const answer =
      sent?.author === "user"
        ? cardAnswers(sent).find(
            ({ artifactId, questionId }) =>
              artifactId === THREAD_QUESTIONS_ARTIFACT_ID && questionId === card!.id,
          )
        : undefined;
    if (answer && (card!.state === "answered" || card!.state === "replaced"))
      return yours(answer, card!.sentInMessageId!);
    // An agent wrote this answer down, but the server noted which of the user's messages it was.
    const messageId =
      source.messageId ?? (card?.answeredBy === "agent" ? card.settledFromMessageId : undefined);
    if (messageId === undefined)
      return basis(card && card.answeredBy !== "user" ? "not_yours" : "unavailable");
    const message = read(messageId);
    if (message?.author === "other") return basis("not_yours");
    if (message?.author !== "user") return basis("unavailable");
    const words = ownWords(message);
    return words === null ? basis("only_quote") : yours(words, messageId);
  });
});
