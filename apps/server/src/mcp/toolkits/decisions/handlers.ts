import {
  type Decision,
  type DecisionError,
  OrchestratorMcpFailure,
  decisionScopeLabel,
} from "@weave/contracts";
import * as Effect from "effect/Effect";

import * as Decisions from "../../../decisions/Decisions.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { DecisionToolkit, type ListedDecision } from "./tools.ts";

const failure = (error: DecisionError) =>
  new OrchestratorMcpFailure({
    code: error.code === "storage" ? "orchestration_error" : "invalid_request",
    message: error.message,
  });

const callerThreadId = McpInvocationContext.McpInvocationContext.pipe(
  Effect.flatMap((scope) => McpInvocationContext.requireThreadScope(scope, "Decisions")),
  Effect.map((scope) => scope.thread.threadId),
);

const listed = (decision: Decision): ListedDecision => ({
  id: decision.id,
  text: decision.text,
  ...(decision.condition === undefined ? {} : { condition: decision.condition }),
  // A thread-scoped decision listed here is always this thread's own.
  appliesTo: decision.scope.kind === "thread" ? "this thread" : decisionScopeLabel(decision.scope),
  until: decision.expiry.kind === "date" ? decision.expiry.at : "replaced",
});

export const layer = McpToolAccess.toLayer(DecisionToolkit, {
  decision_record: McpToolAccess.actsAsCaller(({ until, scope, ...input }) =>
    Effect.gen(function* () {
      const threadId = yield* callerThreadId;
      const decisions = yield* Decisions.Decisions;
      const decision = yield* decisions
        .create({
          ...input,
          threadId,
          scope: scope ?? "thread",
          expiry: until === undefined ? { kind: "replaced" } : { kind: "date", at: until },
        })
        .pipe(Effect.mapError(failure));
      return { id: decision.id, state: decision.state };
    }),
  ),
  decision_list: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const threadId = yield* callerThreadId;
      const decisions = yield* Decisions.Decisions;
      const inForce = yield* decisions.inForce(threadId).pipe(Effect.mapError(failure));
      return { decisions: inForce.map(listed) };
    }),
  ),
});
