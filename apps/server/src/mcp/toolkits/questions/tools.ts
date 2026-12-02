import {
  OrchestratorMcpFailure,
  ThreadQuestionAskInput,
  ThreadQuestionKind,
  ThreadQuestionListInput,
  ThreadQuestionState,
  ThreadQuestionUpdateInput,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import { ThreadWorkspace } from "../../../threadWorkspace/ThreadWorkspace.ts";

const ListedQuestion = Schema.Struct({
  id: Schema.String,
  state: ThreadQuestionState,
  discussing: Schema.optional(Schema.Literal(true)),
  kind: Schema.optional(ThreadQuestionKind),
  prompt: Schema.String,
  details: Schema.optional(Schema.String),
  options: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      label: Schema.String,
      description: Schema.optional(Schema.String),
    }),
  ),
  recommendedOptionIds: Schema.Array(Schema.String),
  multiSelect: Schema.Boolean,
  answer: Schema.optional(
    Schema.Struct({
      chosenOptionIds: Schema.Array(Schema.String),
      notes: Schema.String,
      by: Schema.Literals(["user", "agent"]),
    }),
  ),
  replacedBy: Schema.optional(Schema.String),
});
export type ListedQuestion = typeof ListedQuestion.Type;

const common = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    ThreadWorkspace,
    ThreadManagement.ThreadManagementService,
    McpInvocationContext.McpInvocationContext,
  ],
};

// Listed only to sessions holding the `questions` capability; McpHttpServer applies the gate.
export const QuestionToolkit = Toolkit.make(
  Tool.make("question_ask", {
    ...common,
    description:
      'Ask the user any question or decision that is theirs to make, including ones you work around with a default for now. The call returns at once; end your turn when you cannot continue without the answer. Returns ids (Q1, ...). `kind: "task"` asks for work only the user can do. `replaces` supersedes one of your open questions.',
    parameters: Schema.Struct({ questions: ThreadQuestionAskInput.fields.questions }),
    success: Schema.Struct({ ids: Schema.Array(Schema.String) }),
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients)
    // A deferred tool goes unused when its decision can wait, so Claude gets these up front.
    .annotate(Tool.Meta, { "anthropic/alwaysLoad": true }),
  Tool.make("question_list", {
    ...common,
    description:
      "Read your questions that wait on the user in full: prompt, details, options, recommendation and state. Call it when you see a question's id but not its text, as after a handoff, compaction or provider switch. Returns the newest 20; `more` counts the rest.",
    parameters: Schema.Struct({ all: ThreadQuestionListInput.fields.all }),
    success: Schema.Struct({ questions: Schema.Array(ListedQuestion), more: Schema.Number }),
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients)
    // A deferred tool goes unused when its decision can wait, so Claude gets these up front.
    .annotate(Tool.Meta, { "anthropic/alwaysLoad": true }),
  Tool.make("question_update", {
    ...common,
    description:
      "Change one of your questions: `answered` with the answer as you understood it, `withdrawn` when it no longer matters, `deferred`, or `open` to reopen.",
    parameters: Schema.Struct({
      id: ThreadQuestionUpdateInput.fields.id,
      state: ThreadQuestionUpdateInput.fields.state,
      answer: ThreadQuestionUpdateInput.fields.answer,
    }),
    success: Schema.Struct({ id: Schema.String, state: Schema.String }),
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients)
    // A deferred tool goes unused when its decision can wait, so Claude gets these up front.
    .annotate(Tool.Meta, { "anthropic/alwaysLoad": true }),
);

export const QUESTION_TOOL_NAMES: ReadonlySet<string> = new Set(Object.keys(QuestionToolkit.tools));
