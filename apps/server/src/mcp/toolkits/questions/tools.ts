import {
  GroupId,
  OrchestratorMcpFailure,
  ThreadDesignAskInput,
  ThreadQuestionAskInput,
  ThreadQuestionKind,
  ThreadQuestionListInput,
  ThreadQuestionState,
  ThreadQuestionStateUpdate,
  ThreadQuestionTargetUpdate,
} from "@weave/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as DesignChoices from "../../../threadWorkspace/DesignChoices.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import { ThreadWorkspace } from "../../../threadWorkspace/ThreadWorkspace.ts";

const ListedQuestion = Schema.Struct({
  id: Schema.String,
  state: ThreadQuestionState,
  /** A deferred question's snooze in words: until when, and what to do meanwhile. */
  snoozed: Schema.optional(Schema.String),
  discussing: Schema.optional(Schema.Literal(true)),
  kind: Schema.optional(ThreadQuestionKind),
  targetGroupId: Schema.optional(GroupId),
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
  Tool.make("design_ask", {
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies: [
      DesignChoices.DesignChoices,
      ThreadManagement.ThreadManagementService,
      McpInvocationContext.McpInvocationContext,
    ],
    description:
      "Ask visual questions: each `choices` entry becomes an ordinary numbered question whose options show as picture tiles, one small mock per option with its title and a one-line `what` under it. Use it whenever the options differ visibly: layouts, styles, flows, or approaches drawn as sketches. Use it, not a hand-built page or prose; use question_ask when the options would look alike. `cost` and `why` are folded under the card, so keep each to a sentence. Ask one question per decision, however many options it has, so the user leaves one note. For one pick among many small items, such as icons, colors or symbols, set `grid`: small SVG tiles in pages, up to 200, with a shared `template` so each mock is only what differs. Otherwise give two to six options. Answers arrive like question_ask answers. Read guide topic `design-choices` first for how to draw the mocks. Returns the question and mock ids.",
    parameters: Schema.Struct({
      css: ThreadDesignAskInput.fields.css,
      choices: ThreadDesignAskInput.fields.choices,
    }),
    // The mock ids let thread deletion find the pages, as it finds html_render's.
    success: Schema.Struct({
      questionIds: Schema.Array(Schema.String),
      mocks: Schema.Array(Schema.String),
    }),
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients)
    // Without it up front, an agent builds its own page for a design decision.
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
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("question_update", {
    ...common,
    description:
      "Change one of your questions: `answered` with the answer as you understood it, `withdrawn` when it no longer matters, or `open` to reopen. Or, without `state`, set or clear (null) a waiting question's `targetGroupId`.",
    parameters: Schema.Struct({
      id: ThreadQuestionStateUpdate.fields.id,
      state: Schema.optional(Schema.Literals(["open", "answered", "withdrawn"])),
      answer: ThreadQuestionStateUpdate.fields.answer,
      correctionText: Schema.optional(
        Schema.String.annotate({
          description:
            "With answered, quote the current user message verbatim to correct an already submitted answer. Put your interpretation in answer.notes.",
        }),
      ),
      targetGroupId: Schema.optional(ThreadQuestionTargetUpdate.fields.targetGroupId),
    }),
    success: Schema.Struct({
      id: Schema.String,
      state: Schema.String,
      targetGroupId: Schema.optional(Schema.NullOr(Schema.String)),
      replaced: Schema.optional(Schema.String),
      note: Schema.optional(Schema.String),
    }),
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients)
    // A deferred tool goes unused when its decision can wait, so Claude gets these up front.
    .annotate(Tool.Meta, { "anthropic/alwaysLoad": true }),
);

export const QUESTION_TOOL_NAMES: ReadonlySet<string> = new Set(Object.keys(QuestionToolkit.tools));
