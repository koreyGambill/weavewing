import {
  OrchestrationMessageContext,
  THREAD_QUESTION_COMMENTS_ARTIFACT_ID,
  type GoalDecision,
  type GoalDecisionBasis,
  type GoalDecisionWords,
  type MessageId,
  type ScopedThreadRef,
  type ThreadId,
  type ThreadQuestion,
} from "@weave/contracts";
import { collectAssistantCitations } from "@weave/shared/assistantCitations";
import {
  replaceComposerContextReferences,
  stripAttachmentOnlyBootstrapPrompt,
} from "@weave/shared/composerContextReferences";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { citedMessage, type CitedMessage } from "../currentUserMessage.ts";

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

/** What a message says without the passages it quotes, which someone else may have written. */
function withoutQuotes(text: string) {
  let own = "";
  let cursor = 0;
  for (const { citation, start, end } of collectAssistantCitations(text)) {
    own += `${text.slice(cursor, start)}${LEFT_OUT} ${citation.comment ?? ""}`;
    cursor = end;
  }
  own += text.slice(cursor);
  const lines = own.split(/\r?\n/).map((line) => (/^ {0,3}>/.test(line) ? LEFT_OUT : line));
  return lines.filter((line, index) => line !== LEFT_OUT || lines[index - 1] !== LEFT_OUT);
}

/** The user's own words in a message they sent, or null when it holds only what others wrote. */
function ownWords(message: Extract<CitedMessage, { author: "user" }>) {
  const records = Option.match(decodeContext(message.context), {
    onNone: () => [],
    onSome: (context) => context.records,
  });
  const answers = records.flatMap((record) => {
    if (record.kind !== "artifact-answer" || !("artifactId" in record)) return [];
    const { artifactId, choice, note, question, questionId } = record;
    const parts = artifactId === THREAD_QUESTION_COMMENTS_ARTIFACT_ID ? [note] : [choice, note];
    const text = parts.filter((part) => part.trim() !== "").join("\n");
    return text === "" ? [] : [{ question, questionId, text }];
  });
  const typed = withoutQuotes(
    replaceComposerContextReferences(
      stripAttachmentOnlyBootstrapPrompt(message.text),
      ({ kind, label }) => (kind === "artifact-answer" ? "" : label),
    ),
  )
    .join("\n")
    .trim();
  const said = typed.replaceAll(LEFT_OUT, "").trim() === "" ? "" : typed;
  const [only] = answers;
  if (only && answers.length === 1 && said === "")
    return { question: only.question, text: only.text };
  const text = [...answers.map(({ questionId, text }) => `${questionId}: ${text}`), said]
    .filter((part) => part !== "")
    .join("\n");
  return text === "" ? null : { question: null, text };
}

/** The card that holds a question's answer now, where a corrected one took its place. */
function standingQuestion(questions: readonly ThreadQuestion[], ref: string | undefined) {
  const seen = new Set<string>();
  let question = questions.find(({ id }) => id === ref);
  while (question?.state === "replaced" && !seen.has(question.id)) {
    const { id, replacedBy } = question;
    seen.add(id);
    question = questions.find((next) => next.id === replacedBy) ?? question;
  }
  return question;
}

const answerText = ({ options, answer }: ThreadQuestion) =>
  [
    ...options.filter(({ id }) => answer?.chosenOptionIds.includes(id)).map(({ label }) => label),
    answer?.notes.trim() ?? "",
  ]
    .filter((part) => part !== "")
    .join("\n");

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
  const reported = input.decisions.filter(
    ({ decidedBy, recordedBy }) => decidedBy === "user" && recordedBy.kind !== "user",
  );
  return yield* Effect.forEach(
    reported,
    Effect.fnUntraced(function* ({ id, version, source }) {
      const basis = (
        state: GoalDecisionBasis["state"],
        words: GoalDecisionWords | null = null,
      ): GoalDecisionBasis => ({ decisionId: id, version, state, words });
      if (source === undefined || (!source.messageId && !source.questionRef))
        return basis("unnamed");
      const threadId = input.readable(source);
      if (threadId === null) return basis("unavailable");
      const thread = { environmentId: source.environmentId, threadId };
      const yours = (
        { question, text }: { question: string | null; text: string },
        messageId: MessageId | null,
      ) => basis("yours", { question, ...startOfText(text, WORDS_CHARS), thread, messageId });

      const question = standingQuestion(input.questions(threadId), source.questionRef);
      if (question?.state === "answered" && question.answeredBy === "user") {
        const text = answerText(question);
        if (text !== "")
          return yours({ question: question.prompt, text }, question.sentInMessageId ?? null);
      }
      // An agent wrote this answer down, but the server noted which of the user's messages it was.
      const messageId =
        source.messageId ??
        (question?.state === "answered" ? question.settledFromMessageId : undefined);
      if (messageId === undefined) return basis(question ? "not_yours" : "unavailable");
      const message = yield* citedMessage(threadId, messageId);
      if (message.author === "unknown") return basis("unavailable");
      const words = message.author === "user" ? ownWords(message) : null;
      return words === null ? basis("not_yours") : yours(words, messageId);
    }),
  );
});
