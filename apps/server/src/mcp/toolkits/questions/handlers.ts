import {
  OrchestratorMcpFailure,
  type ThreadQuestion,
  type ThreadWorkspaceError,
} from "@weave/contracts";
import { snoozeWords } from "@weave/provider-core/server/orchestrationInstructions";
import * as Effect from "effect/Effect";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { assertNotLinked } from "../../linkOrigin.ts";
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

const invalidRequest = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

/** A fenced link's work may not attribute its questions to this environment's goals. */
const allowTarget = (targetGroupId: string | null | undefined) =>
  targetGroupId == null
    ? Effect.void
    : loadCaller().pipe(
        Effect.flatMap((caller) =>
          assertNotLinked(caller, "tag questions with this environment's arcs or goals"),
        ),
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
  ...(question.targetGroupId === undefined ? {} : { targetGroupId: question.targetGroupId }),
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
      for (const question of questions) yield* allowTarget(question.targetGroupId);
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
      for (const choice of input.choices) yield* allowTarget(choice.targetGroupId);
      const { limits } = yield* loadCaller();
      const designChoices = yield* DesignChoices.DesignChoices;
      const { questionIds, mockAttachmentIds } = yield* designChoices
        .ask({ ...input, threadId, localImages: limits.runtimeMode === "full-access" })
        .pipe(
          Effect.mapError((error) =>
            error._tag === "ThreadWorkspaceError" ? failure(error) : htmlRenderFailure(error),
          ),
        );
      return { questionIds, mocks: mockAttachmentIds };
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
      const { id, state, answer, targetGroupId, correctionText } = input;
      const threadId = yield* callerThreadId;
      const workspace = yield* ThreadWorkspace;
      if (correctionText !== undefined && state !== "answered")
        return yield* invalidRequest("Use state answered and answer.notes to record a correction.");
      if (state === undefined) {
        if (targetGroupId === undefined)
          return yield* invalidRequest("Pass a state, or a targetGroupId to retag the question.");
        if (answer !== undefined)
          return yield* invalidRequest("An answer goes with state answered, not with a retag.");
        yield* allowTarget(targetGroupId);
        const result = yield* workspace
          .questionUpdate({ threadId, id, targetGroupId }, "agent")
          .pipe(Effect.mapError(failure));
        const question = result.questions.find((entry) => entry.id === id);
        return { id, state: question?.state ?? "open", targetGroupId };
      }
      if (targetGroupId !== undefined)
        return yield* invalidRequest(
          "Change a question's state or its targetGroupId, not both in one call.",
        );
      const result = yield* workspace
        .questionUpdate(
          {
            threadId,
            id,
            state,
            ...(answer === undefined ? {} : { answer }),
            ...(correctionText === undefined ? {} : { correctionText }),
          },
          "agent",
        )
        .pipe(Effect.mapError(failure));
      if (result.correction === undefined) return { id, state };
      const { sourceHasAttachments, ...correction } = result.correction;
      return {
        ...correction,
        state,
        ...(sourceHasAttachments
          ? {
              note: "The source message also includes attachments or chat context. Read the source message for that material.",
            }
          : {}),
      };
    }),
  ),
});
