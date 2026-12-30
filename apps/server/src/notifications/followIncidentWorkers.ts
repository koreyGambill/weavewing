import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import type * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as NotificationService from "./NotificationService.ts";

/**
 * Tells open incidents when the turn of an agent fails or goes on. A turn that ends normally or that
 * the user stops is no news. Each start takes its place in the events before it checks the stored
 * turns, so a turn that ends between the two still comes.
 */
export const followIncidentWorkers = Effect.fn("followIncidentWorkers")(function* (
  orchestrator: Pick<
    Orchestrator.OrchestratorV2["Service"],
    "latestDomainEventSequence" | "streamDomainEventsFrom"
  >,
) {
  const notifications = yield* NotificationService.NotificationService;
  yield* Effect.gen(function* () {
    const afterSequence = yield* orchestrator.latestDomainEventSequence;
    yield* notifications.checkIncidentWorkers();
    yield* orchestrator.streamDomainEventsFrom({ afterSequence, eventType: "run.updated" }).pipe(
      Stream.runForEach(({ event }) => {
        if (event.type !== "run.updated") return Effect.void;
        const { id, status } = event.payload;
        return status === "failed" || status === "running"
          ? notifications.incidentWorkerRan(event.threadId, id, status)
          : Effect.void;
      }),
    );
  }).pipe(
    Effect.tapError((error) =>
      Effect.logWarning("Following the agents on incidents again after an error", {
        errorTag: error._tag,
      }),
    ),
    Effect.retry(Schedule.spaced("30 seconds")),
  );
});
