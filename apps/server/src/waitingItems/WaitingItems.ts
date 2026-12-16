import { CommandId, type ThreadId } from "@weave/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadWorkspace from "../threadWorkspace/ThreadWorkspace.ts";

/**
 * Mirrors each thread's questions, user tasks, tracked answers and flags onto the thread, so the thread list and the
 * strip above the composer need no reads of the workspace. Every rebuild reads it whole, so a
 * mirror never outlives the items it shows.
 */
export class WaitingItems extends Context.Service<
  WaitingItems,
  {
    /** Rebuilds one thread's mirror from its workspace. */
    readonly rebuild: (threadId: ThreadId) => Effect.Effect<void>;
    /**
     * Rebuilds every thread with a waiting item in its workspace or in its mirror, archived threads
     * included, so a rebuild lost to a crash heals without a visit. Returns threads rebuilt.
     */
    readonly reconcile: Effect.Effect<number>;
    /** Rebuilds each thread whose workspace changes. Runs until interrupted. */
    readonly follow: Effect.Effect<void>;
  }
>()("weave/waitingItems/WaitingItems") {}

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const threadWorkspace = yield* ThreadWorkspace.ThreadWorkspace;
  const random = yield* SecureRandom.SecureRandom;
  // One rebuild at a time, so an older read never overwrites a newer one.
  const lock = yield* Semaphore.make(1);

  const rebuild = Effect.fn("WaitingItems.rebuild")(
    function* (threadId: ThreadId) {
      const mine = yield* threadWorkspace.waitingItems(threadId);
      yield* orchestrator.dispatch({
        type: "thread.waiting.sync",
        commandId: CommandId.make(`waiting-sync:${yield* random.uuidV4()}`),
        threadId,
        // The orchestrator drops a sync that changes nothing.
        items: mine.items,
        ...(mine.answers === undefined ? {} : { answers: mine.answers }),
        ...(mine.answersRevision === undefined ? {} : { answersRevision: mine.answersRevision }),
        ...(mine.flags === undefined ? {} : { flags: mine.flags }),
      });
    },
    lock.withPermit,
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not mirror a thread's waiting items; the next change retries.", {
        cause,
      }),
    ),
  );

  const reconcile = Effect.gen(function* () {
    const [stored, snapshot] = yield* Effect.all(
      [threadWorkspace.waitingThreads, orchestrator.getShellSnapshot()],
      { concurrency: 2 },
    );
    const shells = [...snapshot.threads, ...snapshot.archivedThreads];
    const mirrored = shells.filter((thread) => (thread.waiting?.length ?? 0) > 0);
    const activity = new Map(
      shells.map((thread) => [thread.id, DateTime.toEpochMillis(thread.updatedAt)] as const),
    );
    // The threads people are most likely looking at come first; each rebuild waits on file and
    // database reads, so requests run between them.
    const threadIds = [...new Set<ThreadId>([...stored, ...mirrored.map((t) => t.id)])].sort(
      (a, b) => (activity.get(b) ?? -1) - (activity.get(a) ?? -1),
    );
    for (const threadId of threadIds) yield* rebuild(threadId);
    return threadIds.length;
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not list threads to mirror waiting items for.", { cause }).pipe(
        Effect.as(0),
      ),
    ),
    Effect.withSpan("WaitingItems.reconcile"),
  );

  const follow = threadWorkspace.changes.pipe(
    Stream.runForEach(rebuild),
    Effect.withSpan("WaitingItems.follow"),
  );

  return WaitingItems.of({ rebuild, reconcile, follow });
});

export const layer = Layer.effect(WaitingItems, make);
