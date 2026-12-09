import { CommandId, type ThreadId } from "@weave/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadRecord from "./ThreadRecord.ts";

/**
 * Mirrors each thread's count of record proposals onto the thread, so clients learn it from the
 * thread list instead of reading every thread's record.
 */
export class ThreadRecordDrafts extends Context.Service<
  ThreadRecordDrafts,
  {
    /** Rebuilds one thread's count from its record. */
    readonly rebuild: (threadId: ThreadId) => Effect.Effect<void>;
    /** Rebuilds every thread with a proposal or a mirrored count. Returns threads rebuilt. */
    readonly reconcile: Effect.Effect<number>;
    /** Rebuilds each thread whose record changes. Runs until interrupted. */
    readonly follow: Effect.Effect<void>;
  }
>()("weave/threadRecord/ThreadRecordDrafts") {}

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const record = yield* ThreadRecord.ThreadRecord;
  const random = yield* SecureRandom.SecureRandom;
  // One rebuild at a time, so an older read never overwrites a newer one.
  const lock = yield* Semaphore.make(1);

  const rebuild = Effect.fn("ThreadRecordDrafts.rebuild")(
    function* (threadId: ThreadId) {
      const { pendingCount = 0 } = yield* record.read({ threadId, view: "pending-count" });
      yield* orchestrator.dispatch({
        type: "thread.record-drafts.sync",
        commandId: CommandId.make(`record-drafts-sync:${yield* random.uuidV4()}`),
        threadId,
        // The orchestrator drops a sync that changes nothing.
        count: pendingCount,
      });
    },
    lock.withPermit,
    Effect.catchTags({
      ThreadRecordError: (error) => (error.code === "not_found" ? Effect.void : Effect.fail(error)),
    }),
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not mirror a thread's record proposals; the next change retries.", {
        cause,
      }),
    ),
  );

  const reconcile = record.draftThreads.pipe(
    Effect.flatMap((threadIds) =>
      Effect.forEach(threadIds, rebuild, { discard: true }).pipe(Effect.as(threadIds.length)),
    ),
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not list threads to mirror record proposals for.", { cause }).pipe(
        Effect.as(0),
      ),
    ),
    Effect.withSpan("ThreadRecordDrafts.reconcile"),
  );

  const follow = record.changes.pipe(
    Stream.runForEach(rebuild),
    Effect.withSpan("ThreadRecordDrafts.follow"),
  );

  return ThreadRecordDrafts.of({ rebuild, reconcile, follow });
});

export const layer = Layer.effect(ThreadRecordDrafts, make);
