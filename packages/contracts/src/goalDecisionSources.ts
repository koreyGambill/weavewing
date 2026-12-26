import * as Schema from "effect/Schema";

import { MessageId, PositiveInt } from "./baseSchemas.ts";
import { ChatAttachment } from "./chatAttachment.ts";
import { OrchestrationMessageContext } from "./composerContext.ts";
import { ScopedThreadRef } from "./environment.ts";
import { GoalDecisionId, GoalDecisionSourceState, GroupId } from "./groups.ts";

/**
 * The user's message behind a decision, as they sent it: nothing is left out or cut, so a quote in
 * it must show as a quote.
 */
export const GoalDecisionMessage = Schema.Struct({
  thread: ScopedThreadRef,
  messageId: MessageId,
  text: Schema.String,
  context: Schema.optionalKey(OrchestrationMessageContext),
  attachments: Schema.Array(ChatAttachment),
  /** The cards it answers. For a decision that names a card, only that one, without the text. */
  answers: Schema.Array(
    Schema.Struct({ question: Schema.String, choice: Schema.String, note: Schema.String }),
  ),
});
export type GoalDecisionMessage = typeof GoalDecisionMessage.Type;

export const GoalDecisionBasis = Schema.Struct({
  decisionId: GoalDecisionId,
  version: PositiveInt,
  state: GoalDecisionSourceState,
  /** Only for `yours`. */
  message: Schema.NullOr(GoalDecisionMessage),
});
export type GoalDecisionBasis = typeof GoalDecisionBasis.Type;
export const GoalDecisionSourcesInput = Schema.Struct({ goalId: GroupId });
export type GoalDecisionSourcesInput = typeof GoalDecisionSourcesInput.Type;
/** One for each of a goal's decisions that an agent recorded as the user's. */
export const GoalDecisionSources = Schema.Struct({ decisions: Schema.Array(GoalDecisionBasis) });
export type GoalDecisionSources = typeof GoalDecisionSources.Type;
