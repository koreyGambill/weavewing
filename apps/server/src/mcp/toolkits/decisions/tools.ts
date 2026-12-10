import {
  DecisionCreateInput,
  DecisionId,
  DecisionState,
  OrchestratorMcpFailure,
} from "@weave/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as Decisions from "../../../decisions/Decisions.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";

const common = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    Decisions.Decisions,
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

// Listed only to sessions holding the `questions` capability; McpHttpServer applies the gate.
export const DecisionToolkit = Toolkit.make(
  Tool.make("decision_record", {
    ...common,
    description:
      "Record a standing rule or condition the user set in answering one of your questions, one meant to keep applying after this turn, in one or two sentences, as a card the user confirms or corrects. Quote their condition word for word in `condition`. It applies to this thread; only the user can widen it. It takes effect once confirmed, so hold the work that depends on it until `decision_list` shows it. Act on a plain one-off answer directly, without this tool. Returns its id (D-1, ...).",
    parameters: Schema.Struct({
      text: DecisionCreateInput.fields.text,
      condition: DecisionCreateInput.fields.condition,
      questionId: DecisionCreateInput.fields.questionId.annotate({
        description: "The question (Q1, ...) whose answer this records.",
      }),
      until: Schema.optionalKey(
        Schema.String.check(
          Schema.isPattern(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/),
        ),
      ).annotate({ description: "When it lapses, if the user gave a date; else until replaced." }),
      replaces: Schema.optionalKey(DecisionId),
    }),
    success: Schema.Struct({ id: DecisionId, state: DecisionState }),
  })
    .annotate(Tool.Destructive, false)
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
