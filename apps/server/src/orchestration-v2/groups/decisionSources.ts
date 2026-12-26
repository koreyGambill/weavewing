import {
  ChatAttachment,
  OrchestrationMessageContext,
  THREAD_QUESTIONS_ARTIFACT_ID,
  type GoalDecision,
  type GoalDecisionBasis,
  type GoalDecisionMessage,
  type MessageId,
  type ScopedThreadRef,
  type ThreadId,
  type ThreadQuestion,
} from "@weave/contracts";
import { stripAttachmentOnlyBootstrapPrompt } from "@weave/shared/composerContextReferences";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { citedMessages, type CitedMessage } from "../currentUserMessage.ts";

const decodeContext = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.toCodecJson(OrchestrationMessageContext)),
);
const decodeAttachments = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(ChatAttachment)),
);

type UserMessage = Extract<CitedMessage, { author: "user" }>;

/** What the user chose and wrote on the cards that a message carries. */
function cardAnswers(context: OrchestrationMessageContext | undefined) {
  return (context?.records ?? []).flatMap((record) =>
    record.kind === "artifact-answer" && "artifactId" in record ? [record] : [],
  );
}

/** A message as the user sent it, or null when it does not answer the named card. */
function sentMessage(message: UserMessage, card: ThreadQuestion | undefined) {
  const context = Option.getOrUndefined(decodeContext(message.context));
  const answers = cardAnswers(context)
    .filter(
      ({ artifactId, questionId }) =>
        card === undefined ||
        (artifactId === THREAD_QUESTIONS_ARTIFACT_ID && questionId === card.id),
    )
    .map(({ question, choice, note }) => ({ question, choice, note }));
  if (card) return answers.length > 0 ? { text: "", attachments: [], answers } : null;
  return {
    text: stripAttachmentOnlyBootstrapPrompt(message.text),
    ...(context === undefined ? {} : { context }),
    attachments: Option.getOrElse(decodeAttachments(message.attachments), () => []),
    answers,
  };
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
      message: GoalDecisionMessage | null = null,
    ): GoalDecisionBasis => ({ decisionId: id, version, state, message });
    if (source === undefined || (!source.messageId && !source.questionRef)) return basis("unnamed");
    if (threadId === null) return basis("unavailable");
    const thread = { environmentId: source.environmentId, threadId };
    /** The message, unless it is of another thread or the agent had it only after the decision. */
    const read = (messageId: MessageId | undefined) => {
      const message = messageId && messages.get(messageId);
      if (!message || message.threadId !== threadId) return undefined;
      return message.author === "user" && Date.parse(message.receivedAt) > Date.parse(recordedAt)
        ? undefined
        : message;
    };
    const sent = read(card?.sentInMessageId);
    if (card && sent?.author === "user" && ["answered", "replaced"].includes(card.state)) {
      const answer = sentMessage(sent, card);
      if (answer) return basis("yours", { thread, messageId: card.sentInMessageId!, ...answer });
    }
    // An agent wrote this answer down, but the server noted which of the user's messages it was.
    const messageId =
      source.messageId ?? (card?.answeredBy === "agent" ? card.settledFromMessageId : undefined);
    if (messageId === undefined)
      return basis(card && card.answeredBy !== "user" ? "not_yours" : "unavailable");
    const message = read(messageId);
    if (message?.author === "other") return basis("not_yours");
    if (message?.author !== "user") return basis("unavailable");
    return basis("yours", { thread, messageId, ...sentMessage(message, undefined)! });
  });
});
