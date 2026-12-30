import {
  CommandId,
  MessageId,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadShell,
  type ThreadId,
} from "@weave/contracts";
import { REVIEW_ANSWER_EVENT } from "@weave/provider-core/server/turnOriginText";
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

import { NotificationService } from "../../notifications/NotificationService.ts";
import { forkParked } from "../../serverActivation.ts";
import { EventSinkV2 } from "../EventSink.ts";
import { OrchestratorV2 } from "../Orchestrator.ts";
import { isTerminalRunStatus, ThreadManagementService } from "../ThreadManagementService.ts";
import { groupsElsewhere, threadHome } from "../../profiles/homes.ts";
import { whileUnmoved } from "../../profiles/moves.ts";
import { GroupDecision } from "./GroupDecision.ts";
import { GroupService } from "./GroupService.ts";
import { readGroupProjection, recordGroupChange } from "./GroupStore.ts";
import {
  chooseUpdates,
  currentUpdates,
  endedWatches,
  passOnAnswers,
  readGoalUpdates,
  renderGoalUpdates,
  withoutNamesElsewhere,
} from "./GoalUpdates.ts";
import { actingFor, theServer } from "../../profiles/callerHome.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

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
  { ms: HOUR, text: "1 hour" },
] as const;
const backOff = (starts: number) => BACK_OFF[Math.min(starts, 4) as 0 | 1 | 2 | 3 | 4];
const MAX_RUNNING = 5;
/** Across every thread, because threads that updates create start without a back-off. */
const START_LIMITS = [
  { starts: 30, ms: HOUR, text: "30 turns an hour" },
  { starts: 200, ms: DAY, text: "200 turns in 24 hours" },
];
/** Landing and installing often follow done, so a watch outlives its goal by this much. */
const WATCH_AFTER_CLOSE_MS = 7 * DAY;

const encodeNumbers = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.Number)));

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
  const notifications = yield* NotificationService;
  const random = yield* SecureRandom.SecureRandom;
  const sweeps = yield* Semaphore.make(1);
  /** The threads whose next event can let an update out. */
  let following: ReadonlySet<ThreadId> = new Set();
  let toldOfLimitAt = Number.NEGATIVE_INFINITY;
  const retries = new Map<ThreadId, { readonly failures: number; readonly at: number }>();
  const nowMs = Effect.map(DateTime.now, DateTime.toEpochMillis);

  /** Ends watches in the same commit that `mark`s why. */
  const endWatches = <E>(mark: Effect.Effect<ReadonlyArray<string>, E>) =>
    groups.withGroupMutationLock(
      sink.commitGroupChange(
        Effect.gen(function* () {
          const now = DateTime.formatIso(yield* DateTime.now);
          const before = yield* readGroupProjection(sql);
          const decision = new GroupDecision(before, now);
          decision.endWatches(new Set(yield* mark));
          const sequence = yield* recordGroupChange(sql, {
            type: "watches.ended",
            before,
            after: decision.snapshot(),
            now,
            actor: { kind: "system" },
          });
          return { sequence, committed: sequence !== before.sequence };
        }),
      ),
    );

  /** Commits which updates a message takes before sending it, so a restart can tell. */
  const claim = Effect.fn("GoalUpdateDelivery.claim")(function* (
    threadId: ThreadId,
    starts: number,
  ) {
    const deliveryId = `message:goal-update:${yield* random.uuidV4()}`;
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const home = yield* threadHome(sql, threadId);
        const elsewhere = yield* groupsElsewhere(sql, home);
        const owed = yield* readGoalUpdates(sql, threadId);
        const pending = owed.filter(({ update }) => !elsewhere.has(update.goal.id));
        const projection = yield* readGroupProjection(sql);
        const updates = yield* withoutNamesElsewhere(
          sql,
          home,
          projection,
          currentUpdates(pending, projection),
        );
        const chosen = chooseUpdates(updates);
        const kept = new Set(updates.map(({ id }) => id));
        const later = new Set([
          ...chosen.later.map(({ id }) => id),
          ...owed.flatMap(({ id, update }) => (elsewhere.has(update.goal.id) ? [id] : [])),
        ]);
        const stale = yield* encodeNumbers(pending.flatMap(({ id }) => (kept.has(id) ? [] : [id])));
        yield* sql`DELETE FROM orchestration_goal_updates
          WHERE update_id IN (SELECT value FROM json_each(${stale}))`;
        if (updates.length === 0) return undefined;
        yield* sql`UPDATE orchestration_goal_updates SET delivery_id = ${deliveryId}
          WHERE delivery_id IS NULL AND thread_id = ${threadId}
            AND update_id NOT IN (SELECT value FROM json_each(${yield* encodeNumbers([...later])}))`;
        yield* sql`
          INSERT INTO orchestration_goal_update_deliveries
            (delivery_id, thread_id, created_at, starts)
          VALUES (${deliveryId}, ${threadId}, ${DateTime.formatIso(yield* DateTime.now)},
            ${starts + 1})
        `;
        const slowed = starts === 0 ? undefined : backOff(starts + 1).text;
        return {
          deliveryId,
          ...renderGoalUpdates(chosen, slowed),
        };
      }),
    );
  });

  const commandOf = (deliveryId: string) => CommandId.make(`server:${deliveryId}`);

  /**
   * Settles a delivery by its receipt. An accepted message ends the watches it finished; one that
   * was not gives its updates back, to be checked and written afresh.
   */
  const conclude = Effect.fn("GoalUpdateDelivery.conclude")(function* (
    threadId: ThreadId,
    deliveryId: string,
  ) {
    const accepted = yield* threads.commandAccepted(commandOf(deliveryId));
    if (accepted)
      yield* endWatches(
        Effect.gen(function* () {
          yield* sql`UPDATE orchestration_goal_update_deliveries
            SET sent_at = ${DateTime.formatIso(yield* DateTime.now)}
            WHERE delivery_id = ${deliveryId}`;
          return endedWatches(yield* readGoalUpdates(sql, threadId, deliveryId)).map(
            ({ id }) => id,
          );
        }),
      );
    else
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`DELETE FROM orchestration_goal_update_deliveries
            WHERE delivery_id = ${deliveryId}`;
          yield* sql`UPDATE orchestration_goal_updates SET delivery_id = NULL
            WHERE delivery_id = ${deliveryId}`;
        }),
      );
    return accepted;
  });

  /**
   * A closed or moved thread cannot be told anything, so its watches end where everyone can see it, and what
   * the user answered it goes to whoever works on the goal, or waits until somebody does.
   */
  const retire = Effect.fn("GoalUpdateDelivery.retire")(function* (
    threadId: ThreadId,
    /** Of a thread that moved, only what is in another profile ends, and the rest goes on. */
    how: "closed" | "moved",
  ) {
    let passedOn = false;
    yield* endWatches(
      Effect.gen(function* () {
        // Read here, so a move that commits just before this decides it.
        const elsewhere =
          how === "closed"
            ? undefined
            : yield* groupsElsewhere(sql, yield* threadHome(sql, threadId));
        const projection = yield* readGroupProjection(sql);
        const answers = yield* passOnAnswers(sql, threadId, projection, elsewhere);
        passedOn = answers.passedOn;
        const staying =
          elsewhere === undefined
            ? []
            : (yield* readGoalUpdates(sql, threadId)).flatMap(({ id, update }) =>
                elsewhere.has(update.goal.id) ? [] : [id],
              );
        const waiting = yield* encodeNumbers([...answers.waiting, ...staying]);
        yield* sql`DELETE FROM orchestration_goal_updates
          WHERE thread_id = ${threadId} AND delivery_id IS NULL
            AND update_id NOT IN (SELECT value FROM json_each(${waiting}))`;
        return projection.memberships.flatMap(({ thread, watch, groupId }) =>
          thread.threadId === threadId &&
          watch !== undefined &&
          (elsewhere === undefined || elsewhere.has(groupId))
            ? [watch.id]
            : [],
        );
      }),
    );
    return passedOn;
  });

  const send = Effect.fn("GoalUpdateDelivery.send")(function* (
    begunAt: number,
    shell: OrchestrationV2ThreadShell,
    delivery: { readonly deliveryId: string } & ReturnType<typeof renderGoalUpdates>,
  ) {
    const failure = yield* threads
      .sendToThread({
        projectId: shell.projectId,
        threadId: shell.id,
        commandId: commandOf(delivery.deliveryId),
        messageId: MessageId.make(delivery.deliveryId),
        origin: {
          kind: "system",
          event: delivery.answers ? REVIEW_ANSWER_EVENT : "goal update",
        },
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
        wordsOf: { by: "goal news", begunAt },
      })
      .pipe(
        Effect.as(undefined),
        Effect.catch((cause) => Effect.succeed({ cause })),
      );
    // A send can fail after its message committed, so only the receipt tells whether it arrived.
    const accepted = yield* conclude(shell.id, delivery.deliveryId);
    if (!accepted)
      yield* Effect.logWarning("Could not send a goal update", {
        threadId: shell.id,
        ...failure,
      });
    return accepted;
  });

  /**
   * The starts since a person last wrote to a thread, and when the last of them was. Runs give the
   * order: a person's message in the run an update started, or in a later one, came after it.
   */
  const recentStarts = Effect.fn("GoalUpdateDelivery.recentStarts")(function* (threadId: ThreadId) {
    const [last] = yield* sql<{
      readonly created_at: string;
      readonly starts: number;
      readonly answered: 0 | 1;
    }>`
      SELECT last.created_at, last.starts, EXISTS (
        SELECT 1 FROM orchestration_v2_projection_messages AS sent
        JOIN orchestration_v2_projection_runs AS started ON started.run_id = sent.run_id
        JOIN orchestration_v2_projection_runs AS later
          ON later.thread_id = started.thread_id AND later.ordinal >= started.ordinal
        JOIN orchestration_v2_projection_messages AS written ON written.run_id = later.run_id
        WHERE sent.message_id = last.delivery_id
          AND COALESCE(json_extract(written.payload_json, '$.origin.kind'),
            json_extract(written.payload_json, '$.createdBy')) = 'user'
          AND written.message_id NOT LIKE 'scheduled-task-message:%'
      ) AS answered
      FROM orchestration_goal_update_deliveries AS last
      WHERE last.thread_id = ${threadId} ORDER BY last.position DESC LIMIT 1
    `;
    return last === undefined || last.answered === 1
      ? { starts: 0, at: 0 }
      : { starts: last.starts, at: Date.parse(last.created_at) };
  });

  const isBusy = Effect.fn("GoalUpdateDelivery.isBusy")(function* (threadId: ThreadId) {
    const rows = yield* sql<{ readonly status: OrchestrationV2Run["status"] }>`
      SELECT DISTINCT status FROM orchestration_v2_projection_runs WHERE thread_id = ${threadId}
    `;
    return rows.some(({ status }) => !isTerminalRunStatus(status));
  });

  /** When the limits next let a start through; in the past while none is reached. */
  const limitedUntil = Effect.gen(function* () {
    let until = 0;
    let limit = "";
    for (const { starts, ms, text } of START_LIMITS) {
      const [oldest] = yield* sql<{ readonly created_at: string }>`
        SELECT created_at FROM orchestration_goal_update_deliveries
        ORDER BY position DESC LIMIT 1 OFFSET ${starts - 1}
      `;
      const end = oldest === undefined ? 0 : Date.parse(oldest.created_at) + ms;
      if (end > until) [until, limit] = [end, text];
    }
    const now = yield* nowMs;
    if (until > now && now - toldOfLimitAt >= HOUR) {
      toldOfLimitAt = now;
      yield* notifications
        .raise({
          severity: "warning",
          title: "Goal updates are being held back",
          body: `Updates about goals reached their limit of ${limit}. Further ones wait and start going out again at ${DateTime.formatIso(DateTime.makeUnsafe(until)).slice(0, 16).replace("T", " ")} UTC. Check whether threads that watch goals keep setting each other off.`,
          source: { kind: "report", authorKind: "system", authorId: "goal updates" },
          threadId: null,
          projectId: null,
        })
        .pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not say that goal updates are held back", { cause }),
          ),
        );
    }
    return until;
  });

  const closedWatches = sql<{
    readonly thread_id: ThreadId;
    readonly id: string;
    readonly closed_at: string;
  }>`
    SELECT member.thread_id, json_extract(member.payload_json, '$.watch.id') AS id,
      json_extract(closed.payload_json, '$.statusChangedAt') AS closed_at
    FROM orchestration_group_membership_projection AS member
    JOIN orchestration_group_projection AS closed USING (group_id)
    WHERE json_extract(member.payload_json, '$.watch.id') IS NOT NULL
      AND json_extract(closed.payload_json, '$.status') IN ('done', 'dropped')
  `;

  const sweepOnce = Effect.gen(function* () {
    let next: number | undefined;
    const now = yield* nowMs;
    const isDue = (at: number) => {
      // Timers cannot hold an endless snooze; waking once a day to look again costs nothing.
      if (at > now) next = Math.min(next ?? DAY, at - now, DAY);
      return at <= now;
    };

    // Only a restart leaves these.
    const unsettled = yield* sql<{ readonly delivery_id: string; readonly thread_id: ThreadId }>`
      SELECT delivery_id, thread_id FROM orchestration_goal_update_deliveries
      WHERE sent_at IS NULL ORDER BY position
    `;
    for (const { delivery_id, thread_id } of unsettled) yield* conclude(thread_id, delivery_id);

    const owed = yield* sql<{ readonly thread_id: ThreadId; readonly since: string }>`
      SELECT thread_id, MIN(occurred_at) AS since FROM orchestration_goal_updates
      WHERE delivery_id IS NULL GROUP BY thread_id ORDER BY MIN(update_id)
    `;
    // A thread that waits for the user could hold its place for days, so it has none.
    const running = new Set(
      (yield* sql<{ readonly thread_id: ThreadId }>`
        SELECT run.thread_id FROM orchestration_v2_projection_runs AS run
        JOIN orchestration_goal_update_deliveries AS delivery
          ON delivery.delivery_id = json_extract(run.payload_json, '$.userMessageId')
        WHERE run.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_runtime_requests AS request
            WHERE request.thread_id = run.thread_id AND request.status = 'pending'
              AND json_extract(request.payload_json, '$.responseCapability.type') <> 'message'
          )
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_turn_items AS item
            WHERE item.run_id = run.run_id
              AND item.type = 'secret_request' AND item.status = 'waiting'
          )
      `).map(({ thread_id }) => thread_id),
    );
    // Set before any thread's runs are read, so a turn that ends in between still sweeps.
    following = new Set([...running, ...owed.map(({ thread_id }) => thread_id)]);

    const deliverTo = Effect.fnUntraced(function* (threadId: ThreadId, since: number) {
      const shell = yield* engine.getThreadShell(threadId);
      if (shell === null || shell.archivedAt !== null) {
        // Whoever takes over an answer is found by the next sweep.
        if (yield* retire(threadId, "closed")) isDue(now + 1);
        return;
      }
      // What it watched belongs to the profile it was in, and no news of that crosses to another.
      const elsewhere = yield* groupsElsewhere(sql, shell.homeProfileId);
      const crossing = (yield* readGoalUpdates(sql, threadId)).some(({ update }) =>
        elsewhere.has(update.goal.id),
      );
      if (crossing && (yield* retire(threadId, "moved"))) isDue(now + 1);
      const recent = yield* recentStarts(threadId);
      const at = Math.max(
        since + BACK_OFF[0].ms,
        recent.starts === 0 ? 0 : recent.at + backOff(recent.starts).ms,
        shell.snoozedUntil == null ? 0 : DateTime.toEpochMillis(shell.snoozedUntil),
        retries.get(threadId)?.at ?? 0,
      );
      if (!isDue(at) || (yield* isBusy(threadId)) || running.size >= MAX_RUNNING) return;
      if (!isDue(yield* limitedUntil)) return;
      const sent = yield* whileUnmoved(sql)((begunAt) =>
        Effect.gen(function* () {
          const delivery = yield* claim(threadId, recent.starts);
          if (delivery === undefined) return undefined;
          following = new Set([...following, threadId]);
          return yield* send(begunAt, shell, delivery);
        }),
      );
      if (sent === undefined) return;
      if (sent) {
        retries.delete(threadId);
        running.add(threadId);
        return;
      }
      const failures = (retries.get(threadId)?.failures ?? 0) + 1;
      const retryAt = now + Math.min(MINUTE * 2 ** (failures - 1), HOUR);
      retries.set(threadId, { failures, at: retryAt });
      isDue(retryAt);
    });
    // One recipient's trouble must not keep the others waiting.
    for (const { thread_id: threadId, since } of owed)
      yield* deliverTo(threadId, Date.parse(since)).pipe(
        actingFor({ threadId }),
        Effect.catch((cause) => {
          isDue(now + MINUTE);
          return Effect.logWarning("Could not deliver goal updates", { threadId, cause });
        }),
      );

    const expired = (yield* closedWatches).filter(({ closed_at: closedAt }) =>
      isDue(Date.parse(closedAt) + WATCH_AFTER_CLOSE_MS),
    );
    if (expired.length > 0) {
      const projection = yield* readGroupProjection(sql);
      const ended = yield* Effect.filter(expired, ({ thread_id: threadId, id }) =>
        // A watch that still has true news to give ends once that is delivered.
        Effect.map(
          readGoalUpdates(sql, threadId),
          (pending) =>
            !currentUpdates(pending, projection).some(({ update }) =>
              update.watches.some((watch) => watch.id === id),
            ),
        ),
      );
      if (ended.length > 0) yield* endWatches(Effect.succeed(ended.map(({ id }) => id)));
    }
    return next;
  });
  const sweep = sweepOnce.pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not deliver goal updates", { cause }).pipe(Effect.as(MINUTE)),
    ),
    sweeps.withPermit,
    Effect.withSpan("GoalUpdateDelivery.sweep"),
    actingFor(theServer("finds which threads are owed news, for whom all else is read")),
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
            event.type === "thread.unarchived" ||
            event.type === "runtime-request.updated" ||
            (event.type === "turn-item.updated" && event.payload.type === "secret_request") ||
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
