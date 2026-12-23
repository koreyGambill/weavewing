import { CommandId, MessageId, type OrchestrationV2Run, type ThreadId } from "@weave/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { forkParked } from "../../serverActivation.ts";
import { EventSinkV2 } from "../EventSink.ts";
import { OrchestratorV2 } from "../Orchestrator.ts";
import { isTerminalRunStatus, ThreadManagementService } from "../ThreadManagementService.ts";
import { currentUpdates, readPendingUpdates, renderGoalUpdates } from "./GoalUpdates.ts";

/** Changes this close together reach a thread as one message, and one undone in it as none. */
export const GOAL_UPDATE_WINDOW_MS = 15_000;
const RETRY_MS = 60_000;
/** A message that still cannot be sent after this long is given up. */
const GIVE_UP_MS = 60 * 60_000;

interface Delivery {
  readonly delivery_id: string;
  readonly thread_id: ThreadId;
  readonly created_at: string;
  readonly text: string;
  readonly summary: string;
}

/**
 * Sends the goal updates that commits recorded. It sleeps until a goal changes, a thread it waits
 * for ends its turn, or a recorded update falls due, so with nothing owed it does nothing.
 */
export class GoalUpdateDelivery extends Context.Service<
  GoalUpdateDelivery,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    /** Sends everything due and returns how long until more falls due, if anything will. */
    readonly sweep: Effect.Effect<number | undefined>;
  }
>()("weave/orchestration-v2/groups/GoalUpdateDelivery") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const sink = yield* EventSinkV2;
  const engine = yield* OrchestratorV2;
  const threads = yield* ThreadManagementService;
  const random = yield* SecureRandom.SecureRandom;
  const sweeps = yield* Semaphore.make(1);
  /** Threads owed an update that are in a turn. The end of a run sweeps only for these. */
  const waitingForTurn = new Set<ThreadId>();

  const isBusy = Effect.fn("GoalUpdateDelivery.isBusy")(function* (threadId: ThreadId) {
    const rows = yield* sql<{ readonly status: OrchestrationV2Run["status"] }>`
      SELECT DISTINCT status FROM orchestration_v2_projection_runs WHERE thread_id = ${threadId}
    `;
    return rows.some(({ status }) => !isTerminalRunStatus(status));
  });

  /** Commits the message before sending it, so a restart sends that same message, once. */
  const claim = Effect.fn("GoalUpdateDelivery.claim")(function* (threadId: ThreadId) {
    const deliveryId = yield* random.uuidV4();
    const createdAt = DateTime.formatIso(yield* DateTime.now);
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const pending = yield* readPendingUpdates(sql, threadId);
        const updates = yield* currentUpdates(sql, pending);
        const through = pending.at(-1)?.id ?? 0;
        if (updates.length === 0) {
          yield* sql`DELETE FROM orchestration_goal_updates
            WHERE thread_id = ${threadId} AND delivery_id IS NULL AND update_id <= ${through}`;
          return undefined;
        }
        const message = renderGoalUpdates(updates);
        yield* sql`UPDATE orchestration_goal_updates SET delivery_id = ${deliveryId}
          WHERE thread_id = ${threadId} AND delivery_id IS NULL AND update_id <= ${through}`;
        yield* sql`
          INSERT INTO orchestration_goal_update_deliveries
            (delivery_id, thread_id, created_at, text, summary)
          VALUES (${deliveryId}, ${threadId}, ${createdAt}, ${message.text}, ${message.summary})
        `;
        return {
          delivery_id: deliveryId,
          thread_id: threadId,
          created_at: createdAt,
          ...message,
        } satisfies Delivery;
      }),
    );
  });

  const settle = Effect.fn("GoalUpdateDelivery.settle")(function* (deliveryId: string) {
    const sentAt = DateTime.formatIso(yield* DateTime.now);
    yield* sql`UPDATE orchestration_goal_update_deliveries SET sent_at = ${sentAt}
      WHERE delivery_id = ${deliveryId}`;
  });

  /** The receipt decides whether a message was sent, so a restart never sends it again. */
  const send = Effect.fn("GoalUpdateDelivery.send")(
    function* (delivery: Delivery) {
      const commandId = CommandId.make(`server:goal-update:${delivery.delivery_id}`);
      const shell = yield* engine.getThreadShell(delivery.thread_id);
      if (
        shell !== null &&
        shell.archivedAt === null &&
        !(yield* threads.commandAccepted(commandId))
      )
        yield* threads.sendToThread({
          projectId: shell.projectId,
          threadId: delivery.thread_id,
          commandId,
          messageId: MessageId.make(`message:goal-update:${delivery.delivery_id}`),
          origin: { kind: "system", event: "goal update" },
          text: delivery.text,
          notification: {
            source: { kind: "monitor" },
            outcome: "updated",
            summary: delivery.summary,
          },
          attachments: [],
          mode: "queue",
          createdBy: "agent",
          creationSource: "server",
        });
      yield* settle(delivery.delivery_id);
      return true;
    },
    (effect, delivery) =>
      effect.pipe(
        Effect.catch((cause) =>
          Effect.gen(function* () {
            const age =
              DateTime.toEpochMillis(yield* DateTime.now) - Date.parse(delivery.created_at);
            const givenUp = age >= GIVE_UP_MS;
            yield* Effect.logWarning("Could not send a goal update", {
              threadId: delivery.thread_id,
              givenUp,
              cause,
            });
            if (givenUp) yield* settle(delivery.delivery_id);
            return givenUp;
          }),
        ),
      ),
  );

  const sweepOnce = Effect.gen(function* () {
    let next: number | undefined;
    const dueIn = (ms: number) => {
      next = Math.min(next ?? ms, ms);
    };
    const unsent = yield* sql<Delivery>`
      SELECT delivery_id, thread_id, created_at, text, summary
      FROM orchestration_goal_update_deliveries WHERE sent_at IS NULL ORDER BY created_at
    `;
    for (const delivery of unsent) if (!(yield* send(delivery))) dueIn(RETRY_MS);

    const owed = yield* sql<{ readonly thread_id: ThreadId; readonly since: string }>`
      SELECT thread_id, MIN(occurred_at) AS since FROM orchestration_goal_updates
      WHERE delivery_id IS NULL GROUP BY thread_id
    `;
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    for (const { thread_id: threadId, since } of owed) {
      const wait = Date.parse(since) + GOAL_UPDATE_WINDOW_MS - now;
      if (wait > 0) {
        dueIn(wait);
        continue;
      }
      // Listed before its runs are read, so a turn that ends in between still sweeps.
      waitingForTurn.add(threadId);
      if (yield* isBusy(threadId)) continue;
      waitingForTurn.delete(threadId);
      const delivery = yield* claim(threadId);
      if (delivery !== undefined && !(yield* send(delivery))) dueIn(RETRY_MS);
    }
    return next;
  });
  const sweep = sweepOnce.pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not deliver goal updates", { cause }).pipe(Effect.as(RETRY_MS)),
    ),
    sweeps.withPermit,
    Effect.withSpan("GoalUpdateDelivery.sweep"),
  );

  const start: GoalUpdateDelivery["Service"]["start"] = Effect.fn("GoalUpdateDelivery.start")(
    function* () {
      const wake = yield* Queue.sliding<void>(1);
      const changes = yield* sink.subscribeGroupChanges;
      yield* forkParked(
        PubSub.take(changes).pipe(Effect.andThen(Queue.offer(wake, undefined)), Effect.forever),
      );
      yield* forkParked(
        Stream.runForEach(engine.streamDomainEvents, (event) =>
          event.type === "run.updated" &&
          isTerminalRunStatus(event.payload.status) &&
          waitingForTurn.has(event.threadId)
            ? Queue.offer(wake, undefined)
            : Effect.void,
        ).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("The goal update event stream failed", { cause }),
          ),
        ),
      );
      yield* forkParked(
        Effect.gen(function* () {
          const next = yield* sweep;
          const woken = Queue.take(wake);
          yield* next === undefined ? woken : Effect.race(woken, Effect.sleep(next));
        }).pipe(Effect.forever),
      );
    },
  );

  return GoalUpdateDelivery.of({ start, sweep });
});

export const layer = Layer.effect(GoalUpdateDelivery, make).pipe(
  Layer.provide(SecureRandom.layerWebCrypto),
);

/** Delivers for as long as the server runs. */
export const layerWorker = Layer.effectDiscard(
  Effect.gen(function* () {
    const delivery = yield* GoalUpdateDelivery;
    yield* delivery.start();
  }),
).pipe(Layer.provide(layer));
