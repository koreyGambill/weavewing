import {
  OrchestratorMcpFailure,
  type ThreadQuestion,
  type ThreadWorkspaceError,
} from "@weave/contracts";
import { snoozeWords } from "@weave/provider-core/server/orchestrationInstructions";
import * as Effect from "effect/Effect";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller } from "../../threadAccess.ts";
import * as DesignChoices from "../../../threadWorkspace/DesignChoices.ts";
import { htmlRenderFailure } from "../html/handlers.ts";
import { ThreadWorkspace } from "../../../threadWorkspace/ThreadWorkspace.ts";
import { type ListedQuestion, QuestionToolkit } from "./tools.ts";

const failure = (error: ThreadWorkspaceError) =>
  new OrchestratorMcpFailure({
    code: error.code === "storage" ? "orchestration_error" : "invalid_request",
    message: error.message,
  });

const callerThreadId = McpInvocationContext.McpInvocationContext.pipe(
  Effect.flatMap((scope) => McpInvocationContext.requireThreadScope(scope, "Thread questions")),
  Effect.map((scope) => scope.thread.threadId),
);

// An answer counts once recorded; an open question's answer is the user's unsent draft.
const listed = (question: ThreadQuestion): ListedQuestion => ({
  id: question.id,
  state: question.state,
  ...(question.state === "deferred" ? { snoozed: snoozeWords(question.snooze) } : {}),
  ...((question.state === "open" || question.state === "deferred") &&
  question.discussedInMessageId !== undefined
    ? { discussing: true as const }
    : {}),
  ...(question.kind === undefined ? {} : { kind: question.kind }),
  prompt: question.prompt,
  ...(question.details === undefined ? {} : { details: question.details }),
  options: question.options.map(({ id, label, description }) =>
    description === "" ? { id, label } : { id, label, description },
  ),
  recommendedOptionIds: question.recommendedOptionIds,
  multiSelect: question.multiSelect,
  ...(question.state === "answered" && question.answer !== null && question.answeredBy !== null
    ? {
        answer: {
          chosenOptionIds: question.answer.chosenOptionIds,
          notes: question.answer.notes,
          by: question.answeredBy,
        },
      }
    : {}),
  ...(question.replacedBy === null ? {} : { replacedBy: question.replacedBy }),
});

export const layer = McpToolAccess.toLayer(QuestionToolkit, {
  question_ask: McpToolAccess.actsAsCaller(({ questions }) =>
    Effect.gen(function* () {
      const threadId = yield* callerThreadId;
      const workspace = yield* ThreadWorkspace;
      const result = yield* workspace
        .questionAsk({ threadId, questions })
        .pipe(Effect.mapError(failure));
      return { ids: result.questions.slice(-questions.length).map((question) => question.id) };
    }),
  ),
  design_ask: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const threadId = yield* callerThreadId;
      const { limits } = yield* loadCaller();
      const designChoices = yield* DesignChoices.DesignChoices;
      const { groupId, questionIds, mockAttachmentIds } = yield* designChoices
        .ask({ ...input, threadId, localImages: limits.runtimeMode === "full-access" })
        .pipe(
          Effect.mapError((error) =>
            error._tag === "ThreadWorkspaceError" ? failure(error) : htmlRenderFailure(error),
          ),
        );
      return { group: groupId, questionIds, mocks: mockAttachmentIds };
    }),
  ),
  question_list: McpToolAccess.readsAsCaller(({ all }) =>
    Effect.gen(function* () {
      const threadId = yield* callerThreadId;
      const workspace = yield* ThreadWorkspace;
      const result = yield* workspace
        .questionList({ threadId, ...(all === undefined ? {} : { all }) })
        .pipe(Effect.mapError(failure));
      return { questions: result.questions.map(listed), more: result.more };
    }),
  ),
  question_update: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const threadId = yield* callerThreadId;
      const workspace = yield* ThreadWorkspace;
      yield* workspace
        .questionUpdate({ ...input, threadId }, "agent")
        .pipe(Effect.mapError(failure));
      return { id: input.id, state: input.state };
    }),
  ),
});
