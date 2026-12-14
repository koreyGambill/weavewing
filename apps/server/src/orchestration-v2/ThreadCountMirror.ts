import { CommandId, type ThreadId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as Orchestrator from "./Orchestrator.ts";

export interface ThreadCountMirror {
  /** Rebuilds one thread's count from its store. */
  readonly rebuild: (threadId: ThreadId) => Effect.Effect<void>;
  /** Rebuilds every thread the store or a mirrored count names. Returns threads rebuilt. */
  readonly reconcile: Effect.Effect<number>;
  /** Rebuilds each thread whose store changes. Runs until interrupted. */
  readonly follow: Effect.Effect<void>;
}

/**
 * Mirrors a per-thread count from a store onto the thread, so clients learn it from the thread
 * list instead of reading every thread's store.
 */
export const makeThreadCountMirror = Effect.fn("makeThreadCountMirror")(function* <E>(options: {
  readonly name: string;
  readonly what: string;
  readonly command: "thread.record-drafts.sync" | "thread.pending-decisions.sync";
  /** Null when the thread is gone, so there is nothing to mirror. */
  readonly count: (threadId: ThreadId) => Effect.Effect<number | null, E>;
  readonly threads: Effect.Effect<ReadonlyArray<ThreadId>, unknown>;
  readonly changes: Stream.Stream<ThreadId>;
}) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const random = yield* SecureRandom.SecureRandom;
  // One rebuild at a time, so an older read never overwrites a newer one.
  const lock = yield* Semaphore.make(1);

  const rebuild = Effect.fn(`${options.name}.rebuild`)(
    function* (threadId: ThreadId) {
      const count = yield* options.count(threadId);
      if (count === null) return;
      yield* orchestrator.dispatch({
        type: options.command,
        commandId: CommandId.make(`${options.command}:${yield* random.uuidV4()}`),
        threadId,
        // The orchestrator drops a sync that changes nothing.
        count,
      });
    },
    lock.withPermit,
    Effect.catchCause((cause) =>
      Effect.logWarning(`Could not mirror a thread's ${options.what}; the next change retries.`, {
        cause,
      }),
    ),
  );

  const reconcile = options.threads.pipe(
    Effect.flatMap((threadIds) =>
      Effect.forEach(threadIds, rebuild, { discard: true }).pipe(Effect.as(threadIds.length)),
    ),
    Effect.catchCause((cause) =>
      Effect.logWarning(`Could not list threads to mirror ${options.what} for.`, { cause }).pipe(
        Effect.as(0),
      ),
    ),
    Effect.withSpan(`${options.name}.reconcile`),
  );

  const follow = options.changes.pipe(
    Stream.runForEach(rebuild),
    Effect.withSpan(`${options.name}.follow`),
  );

  return { rebuild, reconcile, follow } satisfies ThreadCountMirror;
});
