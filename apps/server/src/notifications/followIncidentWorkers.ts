import type { OrchestrationV2DomainEvent } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import * as NotificationService from "./NotificationService.ts";

/**
 * Tells open incidents when the turn of an agent fails or goes on. A failed turn is stored several
 * times, so each one counts once. A turn that ends normally or that the user stops is no news.
 */
export const followIncidentWorkers = Effect.fn("followIncidentWorkers")(function* <E>(
  events: Stream.Stream<OrchestrationV2DomainEvent, E>,
) {
  const notifications = yield* NotificationService.NotificationService;
  const last = new Map<string, string>();
  yield* events.pipe(
    Stream.runForEach((event) => {
      if (event.type !== "run.updated") return Effect.void;
      const { id, status } = event.payload;
      if (status !== "failed" && status !== "running") return Effect.void;
      if (last.get(event.threadId) === `${id}:${status}`) return Effect.void;
      last.set(event.threadId, `${id}:${status}`);
      return notifications.incidentWorkerRan(event.threadId, status);
    }),
    Effect.catchCause((cause) =>
      Effect.logWarning("Stopped following the agents on incidents", { cause }),
    ),
  );
});
