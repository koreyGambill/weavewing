import {
  CommandId,
  MessageId,
  type GroupProjection,
  type OrchestrationV2Run,
  type ThreadId,
} from "@weave/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { forkParked } from "../../serverActivation.ts";
import { EventSinkV2 } from "../EventSink.ts";
import { OrchestratorV2 } from "../Orchestrator.ts";
import { isTerminalRunStatus, ThreadManagementService } from "../ThreadManagementService.ts";
import { GroupDecision } from "./GroupDecision.ts";
import { GroupService } from "./GroupService.ts";
import { readGroupProjection, recordGroupChange } from "./GroupStore.ts";
import { currentUpdates, endedWatches, readGoalUpdates, renderGoalUpdates } from "./GoalUpdates.ts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/**
 * How long a start waits, by how many starts came before it since a person last wrote to the
 * thread: the first after the change it reports, a later one after the start before it. Threads
 * that keep updating each other, by whatever path, so slow to a turn an hour.
 */
export const BACK_OFF = [
  { ms: 15_000, text: "15 seconds" },
  { ms: 2 * MINUTE, text: "2 minutes" },
  { ms: 10 * MINUTE, text: "10 minutes" },
  { ms: 30 * MINUTE, text: "30 minutes" },
  { ms: 60 * MINUTE, text: "1 hour" },
] as const;
const backOff = (starts: number) => BACK_OFF[Math.min(starts, 4) as 0 | 1 | 2 | 3 | 4];
/** Changes this close together reach a recipient as one message, and one undone in it as none. */
const WINDOW_MS = BACK_OFF[0].ms;
const MAX_WATCHERS_RUNNING = 5;
/** Landing and installing often follow done, so a watch outlives its goal by this much. */
const WATCH_AFTER_CLOSE_MS = 7 * DAY;

const encodeNumbers = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.Number)));

interface Delivery {
  readonly delivery_id: string;
  readonly thread_id: ThreadId;
  readonly text: string;
  readonly summary: string;
}

/**
 * Sends the goal updates that commits recorded. It sleeps until a goal changes, a turn it waits for
 * ends, or something falls due, so with nothing owed it does nothing.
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
  const groups = yield* GroupService;
  const random = yield* SecureRandom.SecureRandom;
  const sweeps = yield* Semaphore.make(1);
  /** The threads whose next event can let an update out. */
  let following: ReadonlySet<ThreadId> = new Set();
  const retries = new Map<ThreadId, { readonly failures: number; readonly at: number }>();
  const nowMs = Effect.map(DateTime.now, DateTime.toEpochMillis);

  /** Commits what `body` marks as delivered together with the end of the watches that finished. */
  const endWatches = <E>(
    body: (
      before: GroupProjection,
      now: string,
    ) => Effect.Effect<{ readonly ended: ReadonlyArray<string>; readonly announce?: boolean }, E>,
  ) =>
    groups.withGroupMutationLock(
      sink.commitGroupChange(
        Effect.gen(function* () {
          const now = DateTime.formatIso(yield* DateTime.now);
          const before = yield* readGroupProjection(sql);
          const { ended, announce = false } = yield* body(before, now);
          const decision = new GroupDecision(before, now);
          decision.endWatches(new Set(ended));
          const sequence = yield* recordGroupChange(sql, {
            type: "watches.ended",
            before,
            after: decision.snapshot(),
            now,
            actor: { kind: "system" },
          });
          return { sequence, committed: announce || sequence !== before.sequence };
        }),
      ),
    );

  /** Drops owed updates that are no longer true and returns the rest. */
  const settleOwed = Effect.fn("GoalUpdateDelivery.settleOwed")(function* (
    threadId: ThreadId | null,
    projection: GroupProjection,
  ) {
    const pending = yield* readGoalUpdates(sql, threadId);
    const updates = currentUpdates(pending, projection);
    const stale = pending.filter((entry) => !updates.includes(entry)).map(({ id }) => id);
    yield* sql`DELETE FROM orchestration_goal_updates
      WHERE update_id IN (SELECT value FROM json_each(${yield* encodeNumbers(stale)}))`;
    return updates;
  });

  /** Commits the message before sending it, so a restart sends that same message, once. */
  const claim = Effect.fn("GoalUpdateDelivery.claim")(function* (
    threadId: ThreadId,
    starts: number,
  ) {
    const deliveryId = `message:goal-update:${yield* random.uuidV4()}`;
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const updates = yield* settleOwed(threadId, yield* readGroupProjection(sql));
        if (updates.length === 0) return undefined;
        const message = renderGoalUpdates(
          updates,
          starts === 0 ? undefined : backOff(starts + 1).text,
        );
        yield* sql`UPDATE orchestration_goal_updates SET delivery_id = ${deliveryId}
          WHERE delivery_id IS NULL AND thread_id = ${threadId}`;
        yield* sql`
          INSERT INTO orchestration_goal_update_deliveries
            (delivery_id, thread_id, created_at, starts, text, summary)
          VALUES (${deliveryId}, ${threadId}, ${DateTime.formatIso(yield* DateTime.now)},
            ${starts + 1}, ${message.text}, ${message.summary})
        `;
        return { delivery_id: deliveryId, thread_id: threadId, ...message } satisfies Delivery;
      }),
    );
  });

  const deliverToUser = endWatches((before, now) =>
    Effect.gen(function* () {
      const updates = yield* settleOwed(null, before);
      yield* sql`UPDATE orchestration_goal_updates SET delivery_id = ${`user:${now}`}
        WHERE delivery_id IS NULL AND thread_id IS NULL`;
      return { ended: endedWatches(updates).map(({ id }) => id), announce: updates.length > 0 };
    }),
  );

  /** A closed thread cannot be told anything, so its watches end where everyone can see it. */
  const retire = (threadId: ThreadId) =>
    endWatches((before) =>
      Effect.gen(function* () {
        yield* sql`DELETE FROM orchestration_goal_updates WHERE thread_id = ${threadId}`;
        yield* sql`DELETE FROM orchestration_goal_update_deliveries WHERE thread_id = ${threadId}`;
        return {
          ended: before.memberships.flatMap(({ thread, watch }) =>
            thread.threadId === threadId && watch !== undefined ? [watch.id] : [],
          ),
        };
      }),
    );

  /** Puts a message that was not accepted back among what is owed, to be written afresh. */
  const release = Effect.fn("GoalUpdateDelivery.release")(function* (delivery: Delivery) {
    const { delivery_id: deliveryId, thread_id: threadId } = delivery;
    yield* sql.withTransaction(
      sql`DELETE FROM orchestration_goal_update_deliveries WHERE delivery_id = ${deliveryId}`.pipe(
        Effect.andThen(sql`UPDATE orchestration_goal_updates SET delivery_id = NULL
          WHERE delivery_id = ${deliveryId}`),
      ),
    );
    const failures = (retries.get(threadId)?.failures ?? 0) + 1;
    const wait = Math.min(MINUTE * 2 ** (failures - 1), 60 * MINUTE);
    retries.set(threadId, { failures, at: (yield* nowMs) + wait });
  });

  /**
   * Sends a message and, once the thread accepted it, ends the watches it finished. The receipt
   * decides whether it was accepted, so a restart never sends it again.
   */
  const send = Effect.fn("GoalUpdateDelivery.send")(function* (delivery: Delivery) {
    const { delivery_id: deliveryId, thread_id: threadId } = delivery;
    const commandId = CommandId.make(`server:${deliveryId}`);
    if (!(yield* threads.commandAccepted(commandId))) {
      const shell = yield* engine.getThreadShell(threadId);
      if (shell === null || shell.archivedAt !== null) return yield* retire(threadId);
      const failure = yield* threads
        .sendToThread({
          projectId: shell.projectId,
          threadId,
          commandId,
          messageId: MessageId.make(deliveryId),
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
        })
        .pipe(Effect.as(undefined), Effect.catch(Effect.succeed));
      if (failure !== undefined && !(yield* threads.commandAccepted(commandId))) {
        yield* Effect.logWarning("Could not send a goal update", { threadId, cause: failure });
        return yield* release(delivery);
      }
    }
    retries.delete(threadId);
    yield* endWatches((_before, now) =>
      Effect.gen(function* () {
        yield* sql`UPDATE orchestration_goal_update_deliveries SET sent_at = ${now}
          WHERE delivery_id = ${deliveryId}`;
        const updates = yield* readGoalUpdates(sql, threadId, deliveryId);
        return { ended: endedWatches(updates).map(({ id }) => id) };
      }),
    );
  });

  /** The starts since a person last wrote to a thread, and when the last of them was. */
  const recentStarts = Effect.fn("GoalUpdateDelivery.recentStarts")(function* (threadId: ThreadId) {
    const [last] = yield* sql<{ readonly created_at: string; readonly starts: number }>`
      SELECT created_at, starts FROM orchestration_goal_update_deliveries
      WHERE thread_id = ${threadId} ORDER BY created_at DESC LIMIT 1
    `;
    if (last === undefined) return { starts: 0, at: 0 };
    // Only a person resets the count, so a message they scheduled does not.
    const written = yield* sql`
      SELECT 1 FROM orchestration_v2_projection_messages
      WHERE thread_id = ${threadId} AND created_at > ${last.created_at}
        AND COALESCE(json_extract(payload_json, '$.origin.kind'),
          json_extract(payload_json, '$.createdBy')) = 'user'
        AND message_id NOT LIKE 'scheduled-task-message:%'
      LIMIT 1
    `;
    return { starts: written.length > 0 ? 0 : last.starts, at: Date.parse(last.created_at) };
  });

  const isBusy = Effect.fn("GoalUpdateDelivery.isBusy")(function* (threadId: ThreadId) {
    const rows = yield* sql<{ readonly status: OrchestrationV2Run["status"] }>`
      SELECT DISTINCT status FROM orchestration_v2_projection_runs WHERE thread_id = ${threadId}
    `;
    return rows.some(({ status }) => !isTerminalRunStatus(status));
  });

  /** When each watch on a closed goal or arc ends, unless its holder is still owed an update. */
  const closedWatches = sql<{ readonly id: string; readonly closed_at: string }>`
    SELECT watch.id, json_extract(closed.payload_json, '$.statusChangedAt') AS closed_at
    FROM (
      SELECT group_id, NULL AS thread_id, json_extract(payload_json, '$.userWatch.id') AS id
      FROM orchestration_group_projection
      UNION ALL
      SELECT group_id, thread_id, json_extract(payload_json, '$.watch.id')
      FROM orchestration_group_membership_projection
    ) AS watch JOIN orchestration_group_projection AS closed USING (group_id)
    WHERE watch.id IS NOT NULL
      AND json_extract(closed.payload_json, '$.status') IN ('done', 'dropped')
      AND NOT EXISTS (SELECT 1 FROM orchestration_goal_updates AS owed
        WHERE owed.delivery_id IS NULL AND owed.thread_id IS watch.thread_id)
  `;

  const sweepOnce = Effect.gen(function* () {
    let next: number | undefined;
    const now = yield* nowMs;
    const isDue = (at: number) => {
      // Timers cannot hold an endless snooze; waking once a day to look again costs nothing.
      if (at > now) next = Math.min(next ?? DAY, at - now, DAY);
      return at <= now;
    };

    // Only a restart leaves a message committed but unsent.
    const unsent = yield* sql<Delivery>`
      SELECT delivery_id, thread_id, text, summary FROM orchestration_goal_update_deliveries
      WHERE sent_at IS NULL ORDER BY created_at
    `;
    for (const delivery of unsent) yield* send(delivery);

    const owed = yield* sql<{
      readonly thread_id: ThreadId | null;
      readonly since: string;
      readonly watching: 0 | 1;
      readonly snoozed_until: string | null;
    }>`
      SELECT owed.thread_id, MIN(owed.occurred_at) AS since,
        MIN(json_extract(owed.payload_json, '$.kind') = 'change') AS watching,
        json_extract(thread.payload_json, '$.snoozedUntil') AS snoozed_until
      FROM orchestration_goal_updates AS owed
      LEFT JOIN orchestration_v2_projection_threads AS thread USING (thread_id)
      WHERE owed.delivery_id IS NULL GROUP BY owed.thread_id ORDER BY since
    `;
    const running = new Set(
      (yield* sql<{ readonly thread_id: ThreadId }>`
        SELECT run.thread_id FROM orchestration_v2_projection_runs AS run
        JOIN orchestration_goal_update_deliveries AS delivery
          ON delivery.delivery_id = json_extract(run.payload_json, '$.userMessageId')
        WHERE run.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
      `).map(({ thread_id }) => thread_id),
    );
    // Set before any thread's runs are read, so a turn that ends in between still sweeps.
    following = new Set([...running, ...owed.flatMap(({ thread_id }) => thread_id ?? [])]);

    const deliverTo = Effect.fnUntraced(function* ({
      thread_id: threadId,
      since,
      watching,
      snoozed_until: snoozedUntil,
    }: (typeof owed)[number]) {
      const windowEnd = Date.parse(since) + WINDOW_MS;
      if (threadId === null) {
        if (isDue(windowEnd)) yield* deliverToUser;
        return;
      }
      const recent = yield* recentStarts(threadId);
      const at = Math.max(
        windowEnd,
        recent.starts === 0 ? 0 : recent.at + backOff(recent.starts).ms,
        snoozedUntil === null ? 0 : Date.parse(snoozedUntil),
        retries.get(threadId)?.at ?? 0,
      );
      if (!isDue(at) || (yield* isBusy(threadId))) return;
      if (watching === 1 && running.size >= MAX_WATCHERS_RUNNING) return;
      const delivery = yield* claim(threadId, recent.starts);
      if (delivery === undefined) return;
      following = new Set([...following, threadId]);
      yield* send(delivery);
      const retry = retries.get(threadId);
      if (retry === undefined) running.add(threadId);
      else isDue(retry.at);
    });
    // One recipient's trouble must not keep the others waiting.
    for (const recipient of owed)
      yield* deliverTo(recipient).pipe(
        Effect.catch((cause) => {
          isDue(now + MINUTE);
          return Effect.logWarning("Could not deliver goal updates", {
            threadId: recipient.thread_id,
            cause,
          });
        }),
      );

    const expired = (yield* closedWatches).filter(({ closed_at: closedAt }) =>
      isDue(Date.parse(closedAt) + WATCH_AFTER_CLOSE_MS),
    );
    if (expired.length > 0)
      yield* endWatches(() => Effect.succeed({ ended: expired.map(({ id }) => id) }));
    return next;
  });
  const sweep = sweepOnce.pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not deliver goal updates", { cause }).pipe(Effect.as(MINUTE)),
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
          following.has(event.threadId) &&
          (event.type === "thread.unsnoozed" ||
            (event.type === "run.updated" && isTerminalRunStatus(event.payload.status)))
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
