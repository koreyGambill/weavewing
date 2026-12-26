import type { OrchestrationV2Run, RunId } from "@weave/contracts";
import { continuedRunId, lacksSteeredMessage } from "@weave/shared/messageReactions";
import * as Effect from "effect/Effect";

import type {
  ProjectionRecordField,
  ProjectionRecordFilter,
  ProjectionRecords,
} from "./ProjectionStore.ts";

/**
 * The runs a turn went through before `run`, read one by one: a thread can hold thousands. Ends
 * before a run whose list lacks a message its agent read, so the turn gets no uncertain numbers.
 */
export const readContinuedRuns = Effect.fnUntraced(function* <E, R>(
  run: OrchestrationV2Run,
  read: <K extends ProjectionRecordField>(
    fields: ReadonlyArray<K>,
    filter: ProjectionRecordFilter,
  ) => Effect.Effect<ProjectionRecords<K>, E, R>,
) {
  const earlier: OrchestrationV2Run[] = [];
  for (let source: RunId | undefined = continuedRunId(run); source !== undefined;) {
    const { runs, turnItems } = yield* read(["runs", "turnItems"], {
      runIds: [source],
      turnItemRunIds: [source],
      turnItemTypes: ["user_message"],
    });
    const previous = runs.find(({ id }) => id === source);
    if (
      previous === undefined ||
      earlier.some(({ id }) => id === previous.id) ||
      lacksSteeredMessage(previous, turnItems)
    )
      break;
    earlier.push(previous);
    source = continuedRunId(previous);
  }
  return earlier;
});
