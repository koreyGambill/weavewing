import type { ThreadId } from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { forkParked } from "../serverActivation.ts";
import { ThreadWorkspace } from "./ThreadWorkspace.ts";

/**
 * Brings snoozed questions back on their own. A timed snooze wakes on the scheduler's tick; the
 * first tick reads every stored workspace, so a wake that fell due while the server was down fires
 * at startup. A turns snooze is checked when one of its thread's turns completes.
 */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const workspaces = yield* ThreadWorkspace;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const scheduler = yield* Scheduler.Scheduler;
    const due = DueHint.make();
    // Each thread's earliest timed wake in epoch ms; null until the first tick reads the store.
    const timed = yield* Ref.make<ReadonlyMap<ThreadId, number> | null>(null);

    const setTimed = (threadId: ThreadId, atMs: number | null) =>
      Ref.update(timed, (current) => {
        if (current === null) return current;
        const next = new Map(current);
        if (atMs === null) next.delete(threadId);
        else next.set(threadId, atMs);
        return next;
      }).pipe(Effect.andThen(due.invalidate));

    const wake = (threadId: ThreadId) =>
      workspaces.wakeSnoozedQuestions(threadId).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Could not wake a thread's snoozed questions.", {
            threadId,
            cause,
          }).pipe(
            Effect.andThen(cause.code === "not_found" ? setTimed(threadId, null) : Effect.void),
          ),
        ),
        Effect.asVoid,
      );

    yield* forkParked(
      Stream.runForEach(workspaces.changes, (threadId) =>
        workspaces.timedSnoozeWake(threadId).pipe(
          Effect.flatMap((atMs) => setTimed(threadId, atMs)),
          Effect.catch((cause) =>
            Effect.logWarning("Could not read a thread's snoozed questions.", { threadId, cause }),
          ),
        ),
      ),
    );
    // The thread's waiting mirror names its snoozes, so only a thread holding one is read.
    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
        event.type === "run.updated" && event.payload.status === "completed"
          ? orchestrator.getThreadRecords(event.threadId, []).pipe(
              Effect.flatMap(({ thread }) =>
                (thread.waiting ?? []).some(
                  (item) => item.state === "deferred" && item.snooze?.until === "turns",
                )
                  ? wake(event.threadId)
                  : Effect.void,
              ),
              Effect.catchCause((cause) =>
                Effect.logWarning("Could not check a thread's snoozed questions.", {
                  threadId: event.threadId,
                  cause,
                }),
              ),
            )
          : Effect.void,
      ),
    );

    const sweep = Effect.fn("QuestionSnoozeWaker.sweep")(function* () {
      const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
      if (yield* due.isIdle(nowMs)) return;
      const readVersion = yield* due.version;
      let current = yield* Ref.get(timed);
      if (current === null) {
        const stored = yield* workspaces.timedSnoozeWakes;
        current = new Map(stored.map(({ threadId, atMs }) => [threadId, atMs] as const));
        yield* Ref.set(timed, current);
      }
      let woke = false;
      let nextAtMs = Infinity;
      for (const [threadId, atMs] of current) {
        if (atMs > nowMs) nextAtMs = Math.min(nextAtMs, atMs);
        else {
          woke = true;
          yield* wake(threadId);
        }
      }
      // A sweep that woke something reads the index again on the next tick.
      if (!woke) yield* due.record(readVersion, nextAtMs, nowMs);
    });

    yield* scheduler.register("question-snooze-wakes", sweep());
  }),
);
