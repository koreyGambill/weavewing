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
import { actingFor, theServer } from "../profiles/callerHome.ts";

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
    // Each thread's earliest timed wake in epoch ms; changes arriving before the first startup
    // scan finishes are held in `pending` and overlaid atomically when the scan completes.
    type TimedIndex =
      | { readonly ready: false; readonly pending: ReadonlyMap<ThreadId, number | null> }
      | { readonly ready: true; readonly entries: ReadonlyMap<ThreadId, number> };
    const timed = yield* Ref.make<TimedIndex>({ ready: false, pending: new Map() });

    const setTimed = (threadId: ThreadId, atMs: number | null) =>
      Ref.update(timed, (state): TimedIndex => {
        if (!state.ready) {
          const pending = new Map(state.pending);
          pending.set(threadId, atMs);
          return { ready: false, pending };
        }
        const entries = new Map(state.entries);
        if (atMs === null) entries.delete(threadId);
        else entries.set(threadId, atMs);
        return { ready: true, entries };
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
        actingFor({ threadId }),
      );

    yield* forkParked(
      Stream.runForEach(workspaces.changes, (threadId) =>
        workspaces.timedSnoozeWake(threadId).pipe(
          Effect.flatMap((atMs) => setTimed(threadId, atMs)),
          Effect.catch((cause) =>
            Effect.logWarning("Could not read a thread's snoozed questions.", { threadId, cause }),
          ),
          actingFor({ threadId }),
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
                  (item) =>
                    (item.state === "deferred" || item.deferred === true) &&
                    item.snooze?.until === "turns",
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
              actingFor({ threadId: event.threadId }),
            )
          : Effect.void,
      ),
    );

    const sweep = Effect.fn("QuestionSnoozeWaker.sweep")(function* () {
      const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
      if (yield* due.isIdle(nowMs)) return;
      const readVersion = yield* due.version;
      const state = yield* Ref.get(timed);
      let current: ReadonlyMap<ThreadId, number>;
      if (!state.ready) {
        const stored = yield* workspaces.timedSnoozeWakes.pipe(
          actingFor(theServer("reads when each thread's snoozed questions are due")),
        );
        current = yield* Ref.modify(timed, (latest) => {
          if (latest.ready) return [latest.entries, latest] as const;
          const entries = new Map(stored.map(({ threadId, atMs }) => [threadId, atMs] as const));
          for (const [threadId, atMs] of latest.pending) {
            if (atMs === null) entries.delete(threadId);
            else entries.set(threadId, atMs);
          }
          return [entries, { ready: true, entries }] as const;
        });
      } else {
        current = state.entries;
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
