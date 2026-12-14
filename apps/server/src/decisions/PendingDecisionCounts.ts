import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import {
  makeThreadCountMirror,
  type ThreadCountMirror,
} from "../orchestration-v2/ThreadCountMirror.ts";
import * as Decisions from "./Decisions.ts";

/** Mirrors each thread's count of decisions awaiting the user onto the thread. */
export class PendingDecisionCounts extends Context.Service<
  PendingDecisionCounts,
  ThreadCountMirror
>()("weave/decisions/PendingDecisionCounts") {}

const make = Effect.gen(function* () {
  const decisions = yield* Decisions.Decisions;
  return PendingDecisionCounts.of(
    yield* makeThreadCountMirror({
      name: "PendingDecisionCounts",
      what: "pending decisions",
      command: "thread.pending-decisions.sync",
      count: decisions.awaitingCount,
      threads: decisions.awaitingThreads,
      changes: decisions.changes,
    }),
  );
});

export const layer = Layer.effect(PendingDecisionCounts, make);
