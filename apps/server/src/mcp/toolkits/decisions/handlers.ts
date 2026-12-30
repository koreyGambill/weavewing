import {
  type DecisionError,
  OrchestratorMcpFailure,
  type ThreadWorkspaceError,
} from "@weave/contracts";
import * as Effect from "effect/Effect";

import * as Decisions from "../../../decisions/Decisions.ts";
import { ThreadWorkspace } from "../../../threadWorkspace/ThreadWorkspace.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { answerOnlyRequest, DecisionToolkit, listedDecision } from "./tools.ts";

const invalidRequest = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const failure = (error: DecisionError | Decisions.DecisionAnswerRefusal | ThreadWorkspaceError) =>
  error._tag === "DecisionAnswerRefusal"
    ? invalidRequest(error.message)
    : new OrchestratorMcpFailure({
        code: error.code === "storage" ? "orchestration_error" : "invalid_request",
        message: error.message,
      });

const callerThreadId = McpInvocationContext.McpInvocationContext.pipe(
  Effect.flatMap((scope) => McpInvocationContext.requireThreadScope(scope, "Decisions")),
  Effect.map((scope) => scope.thread.threadId),
);

export const layer = McpToolAccess.toLayer(DecisionToolkit, {
  decision_record: McpToolAccess.actsAsCaller(({ until, ...input }) =>
    Effect.gen(function* () {
      const threadId = yield* callerThreadId;
      const decisions = yield* Decisions.Decisions;
      const { text, ...rest } = input;
      if (text !== undefined) {
        const decision = yield* decisions
          .create({
            ...rest,
            text,
            threadId,
            expiry: until === undefined ? { kind: "replaced" } : { kind: "date", at: until },
          })
          .pipe(Effect.mapError(failure));
        return { id: decision.id, state: decision.state };
      }
      const request = answerOnlyRequest({ ...rest, until });
      if ("refusal" in request) return yield* invalidRequest(request.refusal);
      const { questionId } = request;
      const question = yield* (yield* ThreadWorkspace)
        .questionGet({ threadId, id: questionId })
        .pipe(Effect.mapError(failure));
      const decision = yield* decisions
        .recordAnswer({ threadId, questionId, question })
        .pipe(Effect.mapError(failure));
      return { id: decision.id, state: decision.state };
    }),
  ),
  decision_list: McpToolAccess.readsAsCallerOfOthers(() =>
    Effect.gen(function* () {
      const threadId = yield* callerThreadId;
      const decisions = yield* Decisions.Decisions;
      const inForce = yield* decisions.inForce(threadId).pipe(Effect.mapError(failure));
      return { decisions: inForce.map(listedDecision) };
    }),
  ),
});
