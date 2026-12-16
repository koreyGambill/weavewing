import {
  type Decision,
  DecisionCreateInput,
  DecisionDate,
  DecisionId,
  DecisionState,
  OrchestratorMcpFailure,
  withoutInvisibleCharacters,
} from "@weave/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as Decisions from "../../../decisions/Decisions.ts";
import { decisionReach } from "../../../decisions/renderDecisions.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import { ThreadWorkspace } from "../../../threadWorkspace/ThreadWorkspace.ts";

const common = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    Decisions.Decisions,
    ThreadWorkspace,
    ThreadManagement.ThreadManagementService,
    McpInvocationContext.McpInvocationContext,
  ],
};

const ListedDecision = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  condition: Schema.optionalKey(Schema.String),
  appliesTo: Schema.String,
  until: Schema.String,
});
export type ListedDecision = typeof ListedDecision.Type;

/** A confirmed decision as `decision_list` shows it. */
export const listedDecision = (decision: Decision): ListedDecision => ({
  id: decision.id,
  text: withoutInvisibleCharacters(decision.text),
  ...(decision.condition === undefined
    ? {}
    : { condition: withoutInvisibleCharacters(decision.condition) }),
  // A thread-scoped decision listed here is always this thread's own.
  appliesTo: decisionReach(decision.scope),
  until: decision.expiry.kind === "date" ? decision.expiry.at : "replaced",
});

/**
 * The question a `decision_record` call without `text` records as the user answered it, or why it
 * cannot: that needs the question and nothing the agent wrote.
 */
export const answerOnlyRequest = (input: {
  readonly questionId?: string | undefined;
  readonly condition?: string | undefined;
  readonly until?: string | undefined;
  readonly replaces?: string | undefined;
}): { readonly questionId: string } | { readonly refusal: string } => {
  if (input.questionId === undefined)
    return {
      refusal:
        "Pass `questionId` to record the user's answer as they gave it, or `text` to propose a rule for the user to confirm.",
    };
  if (input.condition !== undefined || input.until !== undefined || input.replaces !== undefined)
    return {
      refusal:
        "An answer recorded as the user gave it takes only `questionId`. To add a condition, an end date or `replaces`, pass `text` as well so the user confirms the rule.",
    };
  return { questionId: input.questionId };
};

// Listed only to sessions holding the `questions` capability; McpHttpServer applies the gate.
export const DecisionToolkit = Toolkit.make(
  Tool.make("decision_record", {
    ...common,
    description:
      "Record a standing rule the user set in answering one of your questions, one meant to keep applying after this turn. Act on a plain one-off answer, or a choice about how the feature at hand behaves, even an \"always\", directly, without this tool. When the user answered on the question's card and the option they chose, with any note they sent, is itself the rule, pass only `questionId`: Weave records their question, choice and note as they gave them, in force at once (`confirmed`). When they answered in chat, or the rule needs your wording, an end date or `replaces`, pass `questionId` with `text`, one or two sentences of what they meant after any later correction, and the user's condition word for word in `condition`; that is a card the user confirms or corrects, so hold the work that depends on it until `decision_list` shows it. It applies to this thread; only the user can widen it. Apply a temporary exception with override_apply instead. Returns its id (D-1, ...) and state.",
    parameters: Schema.Struct({
      text: Schema.optionalKey(DecisionCreateInput.fields.text).annotate({
        description:
          "Your wording of the rule, for the user to confirm. Omit it to record the answer as the user gave it.",
      }),
      condition: DecisionCreateInput.fields.condition,
      questionId: DecisionCreateInput.fields.questionId.annotate({
        description: "The question (Q1, ...) whose answer this records.",
      }),
      until: Schema.optionalKey(DecisionDate).annotate({
        description: "When it lapses, if the user gave a date; else until replaced.",
      }),
      replaces: Schema.optionalKey(DecisionId),
    }),
    success: Schema.Struct({ id: DecisionId, state: DecisionState }),
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Meta, { "anthropic/alwaysLoad": true })
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("decision_list", {
    ...common,
    description:
      "List the decisions the user confirmed that apply to this thread, including ones made in other threads for its project or everywhere. Follow them.",
    success: Schema.Struct({ decisions: Schema.Array(ListedDecision) }),
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
);

export const DECISION_TOOL_NAMES: ReadonlySet<string> = new Set(Object.keys(DecisionToolkit.tools));
