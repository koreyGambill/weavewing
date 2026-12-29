import type { OrchestrationV2DomainEvent } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import * as NotificationService from "./NotificationService.ts";

/**
 * Tells open incidents when the turn of an agent fails or goes on. A turn that ends normally or that
 * the user stops is no news. Each start also checks the turns that ended while nobody followed.
 */
export const followIncidentWorkers = Effect.fn("followIncidentWorkers")(function* <
  E extends { readonly _tag: string },
>(events: Stream.Stream<OrchestrationV2DomainEvent, E>) {
  const notifications = yield* NotificationService.NotificationService;
  const turns = events.pipe(
    Stream.runForEach((event) => {
      if (event.type !== "run.updated") return Effect.void;
      const { id, status } = event.payload;
      return status === "failed" || status === "running"
        ? notifications.incidentWorkerRan(event.threadId, id, status)
        : Effect.void;
    }),
  );
  yield* Effect.all([turns, notifications.checkIncidentWorkers()], {
    concurrency: "unbounded",
    discard: true,
  }).pipe(
    Effect.tapError((error) =>
      Effect.logWarning("Following the agents on incidents again after an error", {
        errorTag: error._tag,
      }),
    ),
    Effect.retry(Schedule.spaced("30 seconds")),
  );
});
