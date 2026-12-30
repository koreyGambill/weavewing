import type { OrchestrationV2ThreadProjection } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { ProviderSessionManagerV2 } from "./ProviderSessionManager.ts";

/**
 * Whether a live provider session still runs background work for a thread, such as subagents or
 * background commands. Probes even with an empty roster: Claude's native subagents never reach
 * pendingBackgroundTasks. Sessions shared across threads probe per thread.
 */
export const providerSessionHasBackgroundWork = Effect.fn("providerSessionHasBackgroundWork")(
  function* (
    providerSessions: ProviderSessionManagerV2["Service"],
    session: OrchestrationV2ThreadProjection["providerSessions"][number],
    providerThreads: OrchestrationV2ThreadProjection["providerThreads"],
    /** Asks only about work that would keep a wider access level after a stricter one is set. */
    onlyIfKeepsAccessLevel = false,
  ) {
    const live = yield* providerSessions
      .get(session.id)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isNone(live)) return false;
    const runtime = live.value;
    if (onlyIfKeepsAccessLevel && runtime.workKeepsAccessLevel !== true) return false;
    const probes =
      !session.capabilities.sessions.supportsMultipleProviderThreadsPerSession &&
      runtime.hasPendingBackgroundWork !== undefined
        ? [runtime.hasPendingBackgroundWork]
        : providerThreads.flatMap((providerThread) =>
            providerThread.providerSessionId === session.id &&
            runtime.hasPendingBackgroundWorkForThread !== undefined
              ? [
                  runtime.hasPendingBackgroundWorkForThread(
                    providerThread,
                    onlyIfKeepsAccessLevel
                      ? { includeSubagents: true, exceptRunningTurn: true }
                      : undefined,
                  ),
                ]
              : [],
          );
    for (const probe of probes) {
      // A failed probe cannot confirm that the work ended.
      if (yield* probe.pipe(Effect.catchCause(() => Effect.succeed(true)))) return true;
    }
    return false;
  },
);

/** Whether part of that work goes on after Stop, so that only waiting or a restart ends it. */
export const providerSessionHasWorkBeyondStop = Effect.fn("providerSessionHasWorkBeyondStop")(
  function* (
    providerSessions: ProviderSessionManagerV2["Service"],
    session: OrchestrationV2ThreadProjection["providerSessions"][number],
    providerThreads: OrchestrationV2ThreadProjection["providerThreads"],
  ) {
    const live = yield* providerSessions
      .get(session.id)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isNone(live)) return false;
    for (const providerThread of providerThreads) {
      if (providerThread.providerSessionId !== session.id) continue;
      if (yield* live.value.hasWorkBeyondStop?.(providerThread) ?? Effect.succeed(false))
        return true;
    }
    return false;
  },
);
