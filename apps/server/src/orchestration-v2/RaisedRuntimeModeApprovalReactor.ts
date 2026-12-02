import { CommandId, type OrchestrationV2DomainEvent } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { requestsApprovedByRaisedRuntimeMode } from "./RaisedRuntimeModeApprovals.ts";

/**
 * Answers approvals a run asks for after its thread's runtime mode was raised above the one the
 * run started with. Raising the mode answers the approvals already pending; this covers the rest
 * of the run, through the same approval path a person uses.
 */
export class RaisedRuntimeModeApprovalReactor extends Context.Service<
  RaisedRuntimeModeApprovalReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/RaisedRuntimeModeApprovalReactor") {}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;

  const handle: RaisedRuntimeModeApprovalReactor["Service"]["handle"] = Effect.fnUntraced(
    function* (event) {
      if (
        event.type !== "runtime-request.updated" ||
        event.threadId === undefined ||
        event.payload.status !== "pending"
      ) {
        return;
      }
      const projection = yield* projections.getThreadRecords(
        event.threadId,
        ["runs", "nodes", "runtimeRequests"],
        { runtimeRequestStatuses: ["pending"] },
      );
      const approved = requestsApprovedByRaisedRuntimeMode({
        thread: projection.thread,
        runs: projection.runs,
        nodes: projection.nodes,
        runtimeRequests: projection.runtimeRequests.filter(
          (request) => request.id === event.payload.id,
        ),
      });
      for (const request of approved) {
        yield* engine.dispatch({
          type: "runtime-request.respond",
          commandId: CommandId.make(`server:raised-runtime-mode-approval:${request.id}`),
          threadId: event.threadId,
          requestId: request.id,
          decision: "accept",
        });
      }
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("approving a request under a raised runtime mode failed", {
            threadId: event.threadId,
            cause,
          }),
        ),
      ),
  );

  const start: RaisedRuntimeModeApprovalReactor["Service"]["start"] = Effect.fn(
    "RaisedRuntimeModeApprovalReactor.start",
  )(function* () {
    yield* forkParked(
      Stream.runForEach(engine.streamDomainEvents, handle).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("raised runtime mode approval event stream failed", { cause }),
        ),
      ),
    );
  });

  return { start, handle } satisfies RaisedRuntimeModeApprovalReactor["Service"];
});

export const layer = Layer.effect(RaisedRuntimeModeApprovalReactor, make);
