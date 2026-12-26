import type { OrchestrationV2Run, RunId } from "@weave/contracts";
import { continuedRunId } from "@weave/shared/messageReactions";
import * as Effect from "effect/Effect";

/** The earlier runs of a turn that goes on in `run`, read one by one: a thread can hold thousands. */
export const readContinuedRuns = Effect.fnUntraced(function* <E, R>(
  run: OrchestrationV2Run,
  read: (runIds: ReadonlyArray<RunId>) => Effect.Effect<ReadonlyArray<OrchestrationV2Run>, E, R>,
) {
  const earlier: OrchestrationV2Run[] = [];
  for (let source = continuedRunId(run); source !== undefined;) {
    const previous = (yield* read([source])).find(({ id }) => id === source);
    if (previous === undefined || earlier.includes(previous)) break;
    earlier.push(previous);
    source = continuedRunId(previous);
  }
  return earlier;
});
