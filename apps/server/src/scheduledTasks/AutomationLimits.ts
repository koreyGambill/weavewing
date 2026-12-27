import {
  CommandId,
  type ModelSelection,
  OrchestratorMcpFailure,
  type OrchestrationV2DomainEvent,
  OrchestrationV2ProviderTurn,
  ProjectId,
  RunAttemptId,
  RunId,
  ScheduledTaskGrant,
  ScheduledTaskId,
  ThreadId,
  TurnTokenUsage,
} from "@weave/contracts";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Struct from "effect/Struct";
import * as SqlClient from "effect/sql/SqlClient";

import * as RuntimePolicy from "../orchestration-v2/RuntimePolicy.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../serverActivation.ts";
import * as UsageService from "../usage/UsageService.ts";
import { readOwnTurnUsage, storedUsage } from "../usage/sessionUsage.ts";
import type { PricedRecord } from "../usage/usagePricing.ts";
import * as RunHistory from "./RunHistory.ts";

/** The automation whose limits a thread runs under. */
export interface AutomationScope {
  readonly taskId: ScheduledTaskId;
  /** The automation's own thread: bound, continuous, or one a run launched. */
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly grant: ScheduledTaskGrant;
  readonly modelSelection: Pick<ModelSelection, "instanceId" | "model">;
  /**
   * The run of that thread whose limits apply. A delegated thread keeps the run that spawned it,
   * whatever the parent thread runs now.
   */
  readonly runId: RunId | null;
}

const MAX_LINEAGE_DEPTH = 16;
const SCOPE_CACHE_MS = 10_000;
const TRACKED_RUNS = 500;
const HOUR_MS = 3_600_000;

const decodeGrant = Schema.decodeUnknownOption(Schema.fromJsonString(ScheduledTaskGrant));
const decodeModel = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ instanceId: Schema.String, model: Schema.String })),
);
const decodeUsage = Schema.decodeUnknownOption(TurnTokenUsage);

/** Native subagents would bypass the subagent cap, and their spend only shows at turn end. */
const disablesNativeSubagents = (grant: ScheduledTaskGrant) =>
  grant.subagents !== undefined || grant.budget !== undefined;

const refuse = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

/** Keeps the newest `TRACKED_RUNS` keys. */
const remember = <K, V>(map: ReadonlyMap<K, V>, key: K, value: V): ReadonlyMap<K, V> => {
  const next = new Map(map);
  if (!next.has(key) && next.size >= TRACKED_RUNS) {
    const oldest = next.keys().next();
    if (!oldest.done) next.delete(oldest.value);
  }
  return next.set(key, value);
};

const AUTOMATION_THREAD_PREFIX = "automation-thread:";

/** The thread a task's run launches; its id names the task, so it is known before any message. */
export const automationThreadId = (fireKey: string) =>
  ThreadId.make(`${AUTOMATION_THREAD_PREFIX}${fireKey}`);

/** Whether `taskId` started `threadId`, rather than being bound to a thread a person started. */
export const startedByTask = (taskId: string, threadId: string) =>
  threadId.startsWith(`${AUTOMATION_THREAD_PREFIX}${taskId}:`);

interface Candidate {
  readonly threadId: ThreadId;
  /** The tasks that can run there; which one a run is under depends on who started it. */
  readonly tasks: ReadonlyArray<{
    readonly scope: Omit<AutomationScope, "runId">;
    /** The task started the thread, so every turn there is limited, a person's included. */
    readonly owned: boolean;
  }>;
  /** The delegated thread, directly under the automation's thread, that the lookup came through. */
  readonly via: ThreadId | null;
}

/**
 * Walks delegated-task lineage (not forks) up from `threadId`: the threads, nearest first, that
 * tasks with a grant started, are bound to, or ran in because it triggered them.
 */
const candidatesForThread = Effect.fn("AutomationLimits.candidatesForThread")(function* (
  threadId: ThreadId,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    thread_id: string;
    project_id: string;
    task_id: string;
    grant_json: string;
    model_selection_json: string;
    via: string | null;
  }>`WITH RECURSIVE chain(thread_id, depth, via) AS (
      SELECT ${threadId}, 0, NULL
      UNION ALL
      SELECT json_extract(t.payload_json, '$.lineage.parentThreadId'), chain.depth + 1,
        chain.thread_id
      FROM orchestration_v2_projection_threads t JOIN chain ON t.thread_id = chain.thread_id
      WHERE chain.depth < ${MAX_LINEAGE_DEPTH}
        AND json_extract(t.payload_json, '$.lineage.relationshipToParent') = 'subagent'
        AND json_extract(t.payload_json, '$.lineage.parentThreadId') IS NOT NULL
    )
    SELECT chain.thread_id, chain.via, s.project_id, s.task_id, s.grant_json,
      s.model_selection_json
    FROM chain JOIN scheduled_tasks s ON s.grant_json IS NOT NULL AND (
      s.thread_id = chain.thread_id
      OR substr(chain.thread_id, 1, length(${AUTOMATION_THREAD_PREFIX} || s.task_id || ':'))
        = ${AUTOMATION_THREAD_PREFIX} || s.task_id || ':'
      OR s.task_id IN (SELECT run.task_id FROM scheduled_task_runs run
        WHERE run.thread_id = chain.thread_id))
    ORDER BY chain.depth, s.task_id`.pipe(NodeSqliteClient.readOnly);
  const candidates = [...Map.groupBy(rows, (row) => row.thread_id)].map(
    ([thread, found]): Candidate => ({
      threadId: ThreadId.make(thread),
      tasks: found.flatMap((row) => {
        const grant = decodeGrant(row.grant_json);
        const model = decodeModel(row.model_selection_json);
        if (Option.isNone(grant) || Option.isNone(model)) return [];
        return {
          scope: {
            taskId: ScheduledTaskId.make(row.task_id),
            threadId: ThreadId.make(row.thread_id),
            projectId: ProjectId.make(row.project_id),
            grant: grant.value,
            modelSelection: model.value as AutomationScope["modelSelection"],
          },
          owned: startedByTask(row.task_id, row.thread_id),
        };
      }),
      via: found[0]!.via === null ? null : ThreadId.make(found[0]!.via),
    }),
  );
  return candidates;
});

/**
 * Whether run `r`, whose message is `m`, has limits of its own: a schedule or a person started it.
 * Every other turn belongs to the run before it: an agent's follow-up, a delegated result, a
 * background task's wake, or work that goes on after a restart. A turn that never started owns
 * nothing.
 */
const ownsLimits = (sql: SqlClient.SqlClient) => sql`(r.status <> 'queued'
  AND NOT (r.status = 'cancelled' AND json_extract(r.payload_json, '$.startedAt') IS NULL)
  AND (json_extract(m.payload_json, '$.createdBy') = 'user'
    OR json_extract(m.payload_json, '$.scheduledTaskId') IS NOT NULL))`;

/**
 * Joins message `m`, the one run `r` began with. A message sent into a running turn that restarts
 * the turn takes the first one's place in the run, but the run is still the one it was. Such a
 * message is known by its item, not its time: one that waited can be older than the run. A notice's
 * item doesn't say, so a message that starts a run of its own goes before one.
 */
const firstMessage = (sql: SqlClient.SqlClient) => sql`m.message_id = coalesce((
  SELECT first.message_id FROM orchestration_v2_projection_run_attempts restart
  JOIN orchestration_v2_projection_messages first
    ON first.run_id = restart.run_id AND first.role = 'user'
  WHERE restart.run_id = r.run_id
    AND json_extract(restart.payload_json, '$.reason') = 'steering_restart'
    AND NOT EXISTS (
      SELECT 1 FROM orchestration_v2_projection_turn_items item
      INDEXED BY orchestration_v2_projection_turn_items_message_ordinal_idx
      WHERE item.thread_id = first.thread_id
        AND json_extract(item.payload_json, '$.messageId') = first.message_id
        AND item.type IN ('user_message', 'assistant_message') AND json_valid(item.payload_json)
        AND json_extract(item.payload_json, '$.inputIntent') IN ('steer', 'promoted_queued_to_steer'))
  ORDER BY json_extract(first.payload_json, '$.createdBy') = 'user'
      OR json_extract(first.payload_json, '$.scheduledTaskId') IS NOT NULL DESC,
    first.created_at, first.rowid LIMIT 1
), json_extract(r.payload_json, '$.userMessageId'))`;

/** The run whose limits `attemptId`'s run shares, or without one the thread's latest run. */
const ownerRun = Effect.fn("AutomationLimits.ownerRun")(function* (
  threadId: ThreadId,
  attemptId: RunAttemptId | null,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ run_id: string; task_id: string | null }>`
    SELECT r.run_id, json_extract(m.payload_json, '$.scheduledTaskId') AS task_id
    FROM orchestration_v2_projection_runs r
    LEFT JOIN orchestration_v2_projection_messages m
      ON ${firstMessage(sql)}
    WHERE r.thread_id = ${threadId} AND ${ownsLimits(sql)}
      AND r.ordinal <= coalesce((
        SELECT ran.ordinal FROM orchestration_v2_projection_run_attempts a
        JOIN orchestration_v2_projection_runs ran ON ran.run_id = a.run_id
        WHERE a.attempt_id = ${attemptId}), 9e99)
    ORDER BY r.ordinal DESC LIMIT 1`.pipe(NodeSqliteClient.readOnly);
  return row === undefined ? null : { runId: RunId.make(row.run_id), taskId: row.task_id };
});

/**
 * The governing run of `childThreadId`: recorded when delegate_task created it in `threadId`, as
 * the run that spawned it, followed back to the run a schedule or person started.
 */
const spawningRun = Effect.fn("AutomationLimits.spawningRun")(function* (
  threadId: ThreadId,
  childThreadId: ThreadId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ run_id: string; task_id: string | null }>`
    SELECT r.run_id, json_extract(m.payload_json, '$.scheduledTaskId') AS task_id
    FROM orchestration_v2_projection_subagents task
    JOIN orchestration_v2_projection_runs spawn ON spawn.run_id = task.run_id
    JOIN orchestration_v2_projection_runs r
      ON r.thread_id = spawn.thread_id AND r.ordinal <= spawn.ordinal
    LEFT JOIN orchestration_v2_projection_messages m
      ON ${firstMessage(sql)}
    WHERE task.thread_id = ${threadId} AND task.child_thread_id = ${childThreadId}
      AND ${ownsLimits(sql)}
    ORDER BY spawn.ordinal, r.ordinal DESC LIMIT 1`.pipe(NodeSqliteClient.readOnly);
  return row === undefined ? null : { runId: RunId.make(row.run_id), taskId: row.task_id };
});

/**
 * A run is under the task that started it. Any other run in a thread a task started is under that
 * task; in a thread a person started it has no limits.
 */
const scopeOf = Effect.fn("AutomationLimits.scopeOf")(function* (
  candidates: ReadonlyArray<Candidate>,
  attemptId: RunAttemptId | null = null,
) {
  for (const { threadId, tasks, via } of candidates) {
    const spawned = via === null ? null : yield* spawningRun(threadId, via);
    const run = spawned ?? (yield* ownerRun(threadId, via === null ? attemptId : null));
    const task =
      tasks.find(({ scope }) => scope.taskId === run?.taskId) ?? tasks.find(({ owned }) => owned);
    if (task === undefined) continue;
    const scope: AutomationScope = { ...task.scope, runId: run?.runId ?? null };
    return scope;
  }
  return null;
});

export const automationForThread = Effect.fn("AutomationLimits.automationForThread")(function* (
  threadId: ThreadId,
) {
  return yield* scopeOf(yield* candidatesForThread(threadId));
});

/**
 * The thread's work and its delegated descendants': threads with a run in progress, and runs an
 * agent queued there.
 */
const treeWork = Effect.fn("AutomationLimits.treeWork")(function* (threadId: ThreadId) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    thread_id: string;
    project_id: string;
    run_id: string;
    status: string;
    follow_up: number;
  }>`
    WITH RECURSIVE tree(thread_id, depth) AS (
      SELECT ${threadId}, 0
      UNION ALL
      SELECT t.thread_id, tree.depth + 1 FROM orchestration_v2_projection_threads t
      JOIN tree ON json_extract(t.payload_json, '$.lineage.parentThreadId') = tree.thread_id
      WHERE tree.depth < ${MAX_LINEAGE_DEPTH}
        AND json_extract(t.payload_json, '$.lineage.relationshipToParent') = 'subagent'
    )
    SELECT t.thread_id, t.project_id, r.run_id, r.status,
      (json_extract(m.payload_json, '$.createdBy') IS NOT 'user'
        AND json_extract(m.payload_json, '$.scheduledTaskId') IS NULL) AS follow_up
    FROM tree
    JOIN orchestration_v2_projection_threads t ON t.thread_id = tree.thread_id
    JOIN orchestration_v2_projection_runs r ON r.thread_id = t.thread_id
    LEFT JOIN orchestration_v2_projection_messages m
      ON m.message_id = json_extract(r.payload_json, '$.userMessageId')
    WHERE r.status NOT IN ('completed', 'failed', 'cancelled', 'interrupted', 'rolled_back')
    ORDER BY r.ordinal`.pipe(NodeSqliteClient.readOnly);
  const active = new Map<ThreadId, { readonly projectId: ProjectId; readonly runId: RunId }>();
  const queued: Array<{ readonly threadId: ThreadId; readonly runId: RunId }> = [];
  for (const row of rows) {
    if (row.status !== "queued") {
      active.set(ThreadId.make(row.thread_id), {
        projectId: ProjectId.make(row.project_id),
        runId: RunId.make(row.run_id),
      });
    } else if (row.follow_up === 1) {
      queued.push({ threadId: ThreadId.make(row.thread_id), runId: RunId.make(row.run_id) });
    }
  }
  return { active: [...active].map(([threadId, run]) => ({ threadId, ...run })), queued };
});

const sameModel = (
  left: { readonly instanceId: string; readonly model: string },
  right: { readonly instanceId: string; readonly model: string },
) => left.instanceId === right.instanceId && left.model === right.model;

type ProviderTurnEvent = Extract<
  OrchestrationV2DomainEvent,
  { readonly type: "provider-turn.updated" }
>;

interface RequestUsage {
  /** Set from the start of a Claude request, so its later updates carry the same one. */
  readonly startedBy: string | undefined;
  readonly input: number;
  readonly cached: number;
  readonly output: number;
}

/**
 * One provider turn's spend. Mid-turn each update carries only the latest request's usage, so the
 * turn keeps one entry per request; the ledger's figures replace them when the turn ends.
 */
interface TurnSpend {
  readonly model: string;
  readonly requests: ReadonlyArray<RequestUsage>;
  readonly final: { readonly tokens: number; readonly records: ReadonlyArray<PricedRecord> } | null;
}

const turnSpendParts = (spend: TurnSpend) =>
  spend.final ?? {
    tokens: spend.requests.reduce((total, request) => total + request.input + request.output, 0),
    records: spend.requests.map((request): PricedRecord => ({
      model: spend.model,
      totals: {
        uncachedInputTokens: Math.max(0, request.input - request.cached),
        cachedInputTokens: request.cached,
        cacheCreationTokens: 0,
        outputTokens: request.output,
        reasoningTokens: 0,
      },
      speed: "standard",
      reportedCostUsd: null,
    })),
  };

const ledgerSpend = (usage: TurnTokenUsage, model: string) => {
  const used = RunHistory.turnUsage(usage, model, null);
  return {
    tokens: used === null ? 0 : used.tokens + (used.otherTokens ?? 0),
    records:
      used === null ? [] : [used.record, used.otherRecord].filter((record) => record !== null),
  };
};

/**
 * Whether a report updates the turn's last request. Codex reports each request once, though at
 * times twice with equal figures; the others report again as the output grows.
 */
const updatesRequest = (last: RequestUsage, next: RequestUsage, driver: string | undefined) => {
  if (last.input !== next.input) return false;
  if (last.startedBy !== undefined && next.startedBy !== undefined)
    return last.startedBy === next.startedBy;
  return driver !== "codex" || (last.cached === next.cached && last.output === next.output);
};

const nextTurnSpend = (
  previous: TurnSpend | undefined,
  turn: Pick<
    ProviderTurnEvent["payload"],
    "model" | "nativeTurnRef" | "tokenUsage" | "turnTokenUsage"
  >,
  fallbackModel: string,
): TurnSpend => {
  const model = turn.model ?? previous?.model ?? fallbackModel;
  const requests = previous?.requests ?? [];
  const ledger =
    turn.turnTokenUsage === undefined ? Option.none() : decodeUsage(turn.turnTokenUsage);
  if (Option.isSome(ledger)) {
    return { model, requests, final: ledgerSpend(ledger.value, model) };
  }
  // The ledger is the turn's last word; a snapshot that arrives behind it adds nothing.
  if (previous !== undefined && previous.final !== null) return previous;
  const snapshot = turn.tokenUsage;
  // A context-size update without per-request counts is not a request.
  if (snapshot?.inputTokens === undefined) return previous ?? { model, requests, final: null };
  const request: RequestUsage = {
    input: snapshot.inputTokens,
    cached: snapshot.cachedInputTokens ?? 0,
    output: snapshot.outputTokens ?? 0,
    startedBy: snapshot.promptCacheExpiresAt,
  };
  const last = requests.at(-1);
  return {
    model,
    requests:
      last !== undefined && updatesRequest(last, request, turn.nativeTurnRef?.driver)
        ? [...requests.slice(0, -1), request]
        : [...requests, request],
    final: null,
  };
};

const decodeStoredTurn = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    OrchestrationV2ProviderTurn.mapFields(
      Struct.pick(["model", "nativeTurnRef", "tokenUsage", "turnTokenUsage"]),
    ),
  ),
);

const turnKey = (threadId: string, turnId: string) => `${threadId}:${turnId}`;

/**
 * What a run has used so far, from what is on record: its turns up to the next run with limits of
 * its own, and all in the threads it delegated. A turn without ledger figures, such as one a
 * restart cut off, is put together from its events before `beforeSequence`; the event log keeps at
 * least a day.
 */
const storedSpend = Effect.fn("AutomationLimits.storedSpend")(function* (
  scope: AutomationScope,
  runId: RunId,
  beforeSequence: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    turn_id: string;
    thread_id: string;
    session_id: string;
    ordinal: number;
    usage_json: string | null;
    model: string | null;
  }>`WITH RECURSIVE
    owner AS (
      SELECT ordinal FROM orchestration_v2_projection_runs
      WHERE run_id = ${runId} AND thread_id = ${scope.threadId}
    ),
    following AS (
      SELECT MIN(r.ordinal) AS ordinal FROM orchestration_v2_projection_runs r
      LEFT JOIN orchestration_v2_projection_messages m
        ON ${firstMessage(sql)}
      WHERE r.thread_id = ${scope.threadId} AND ${ownsLimits(sql)}
        AND r.ordinal > (SELECT ordinal FROM owner)
    ),
    own_runs AS (
      SELECT run_id FROM orchestration_v2_projection_runs
      WHERE thread_id = ${scope.threadId} AND ordinal >= (SELECT ordinal FROM owner)
        AND ordinal < coalesce((SELECT ordinal FROM following), 9e99)
    ),
    limited_elsewhere AS (
      SELECT thread_id FROM scheduled_tasks WHERE grant_json IS NOT NULL AND thread_id IS NOT NULL
    ),
    tree(thread_id, depth) AS (
      SELECT child_thread_id, 1 FROM (
        SELECT task.child_thread_id, task.run_id, MIN(spawn.ordinal)
        FROM orchestration_v2_projection_subagents task
        JOIN orchestration_v2_projection_runs spawn ON spawn.run_id = task.run_id
        WHERE task.thread_id = ${scope.threadId} AND task.child_thread_id IS NOT NULL
        GROUP BY task.child_thread_id
      ) WHERE run_id IN (SELECT run_id FROM own_runs)
        AND child_thread_id NOT IN (SELECT thread_id FROM limited_elsewhere)
      UNION
      SELECT t.thread_id, tree.depth + 1 FROM orchestration_v2_projection_threads t
      JOIN tree ON json_extract(t.payload_json, '$.lineage.parentThreadId') = tree.thread_id
      WHERE tree.depth < ${MAX_LINEAGE_DEPTH}
        AND json_extract(t.payload_json, '$.lineage.relationshipToParent') = 'subagent'
        AND t.thread_id NOT IN (SELECT thread_id FROM limited_elsewhere)
    )
    SELECT t.provider_turn_id AS turn_id, t.thread_id, t.provider_thread_id AS session_id,
      t.ordinal, json_extract(t.payload_json, '$.turnTokenUsage') AS usage_json,
      json_extract(t.payload_json, '$.model') AS model
    FROM orchestration_v2_projection_provider_turns t
    WHERE t.thread_id IN (SELECT thread_id FROM tree)
      OR (t.thread_id = ${scope.threadId} AND t.run_attempt_id IN (
        SELECT attempt_id FROM orchestration_v2_projection_run_attempts
        WHERE run_id IN (SELECT run_id FROM own_runs)))`.pipe(NodeSqliteClient.readOnly);
  const spends = new Map<string, TurnSpend>();
  for (const turn of yield* readOwnTurnUsage(rows.flatMap(storedUsage))) {
    const model = turn.model ?? scope.modelSelection.model;
    spends.set(turnKey(turn.thread_id, turn.turn_id), {
      model,
      requests: [],
      final: ledgerSpend(turn.usage, model),
    });
  }
  const unsettled = Map.groupBy(
    rows.filter((turn) => !spends.has(turnKey(turn.thread_id, turn.turn_id))),
    (turn) => turn.thread_id,
  );
  for (const [threadId, turns] of unsettled) {
    const updates = yield* sql<{ turn_id: string; payload_json: string }>`
      SELECT json_extract(payload_json, '$.id') AS turn_id, payload_json FROM orchestration_events
      WHERE aggregate_kind = 'thread' AND stream_id = ${threadId} AND sequence < ${beforeSequence}
        AND event_type = 'provider-turn.updated'
        AND json_extract(payload_json, '$.id') IN ${sql.in(turns.map((turn) => turn.turn_id))}
      ORDER BY sequence`.pipe(NodeSqliteClient.readOnly);
    for (const { turn_id, payload_json } of updates) {
      const update = decodeStoredTurn(payload_json);
      if (Option.isNone(update)) continue;
      const key = turnKey(threadId, turn_id);
      spends.set(key, nextTurnSpend(spends.get(key), update.value, scope.modelSelection.model));
    }
  }
  return spends as ReadonlyMap<string, TurnSpend>;
});

const count = (tokens: number) => tokens.toLocaleString("en-US");

/** Names what the limit counted, because the run's own figures leave some of it out. */
const limitReached = (limit: string, counted: string) =>
  `Stopped at its limit of ${limit}: ${counted} counted, including helpers and work before a restart.`;

const SCHEDULING_REFUSED =
  "An agent in a limited automation can't create tasks, change limits or run tasks now. Ask the user to do it in Settings → Automations.";

export class AutomationLimits extends Context.Service<
  AutomationLimits,
  {
    readonly forThread: (threadId: ThreadId) => Effect.Effect<AutomationScope | null>;
    /** Counts new subagents against the caller's automation run, or refuses them. */
    readonly admitSubagents: (input: {
      readonly callerThreadId: ThreadId;
      readonly models: ReadonlyArray<{ readonly instanceId: string; readonly model: string }>;
    }) => Effect.Effect<void, OrchestratorMcpFailure>;
    /** Work outside the automation's threads would escape its limits. */
    readonly refuseOutside: (
      callerThreadId: ThreadId,
      action: string,
    ) => Effect.Effect<void, OrchestratorMcpFailure>;
    /** Refuses moving turns in a thread outside the automation, such as answering or queueing. */
    readonly refuseOtherThread: (input: {
      readonly callerThreadId: ThreadId;
      readonly targetThreadId: ThreadId;
      readonly action: string;
    }) => Effect.Effect<void, OrchestratorMcpFailure>;
    /** Sends start turns: outside the automation they escape its limits, inside they count. */
    readonly admitSend: (input: {
      readonly callerThreadId: ThreadId;
      readonly targetThreadId: ThreadId;
    }) => Effect.Effect<void, OrchestratorMcpFailure>;
    /** Creating tasks, changing limits and running tasks now are the user's to do. */
    readonly refuseScheduling: (
      callerThreadId: ThreadId,
    ) => Effect.Effect<void, OrchestratorMcpFailure>;
    readonly allowsNotify: (threadId: ThreadId) => Effect.Effect<boolean>;
  }
>()("weave/scheduledTasks/AutomationLimits") {}

export const layer = Layer.effect(
  AutomationLimits,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const usage = yield* Effect.serviceOption(UsageService.UsageService);
    const withSql = Effect.provideService(SqlClient.SqlClient, sql);
    const candidates = yield* Ref.make<
      ReadonlyMap<ThreadId, { readonly at: number; readonly found: ReadonlyArray<Candidate> }>
    >(new Map());
    const subagentCounts = yield* Ref.make<ReadonlyMap<string, number>>(new Map());
    const spends = yield* Ref.make<ReadonlyMap<RunId, ReadonlyMap<string, TurnSpend>>>(new Map());
    const stopped = yield* Ref.make<ReadonlyMap<RunId, string>>(new Map());
    const enforced = yield* Ref.make<ReadonlyMap<string, true>>(new Map());

    // The task and thread are cached; whose run it is in a person's thread is read each time.
    const scopeFor = Effect.fn("AutomationLimits.scopeFor")(
      function* (threadId: ThreadId, attemptId: RunAttemptId | null) {
        const now = yield* Clock.currentTimeMillis;
        const cached = (yield* Ref.get(candidates)).get(threadId);
        const found =
          cached !== undefined && now - cached.at < SCOPE_CACHE_MS
            ? cached.found
            : yield* candidatesForThread(threadId).pipe(
                withSql,
                Effect.tap((read) =>
                  Ref.update(candidates, (map) =>
                    remember(map, threadId, { at: now, found: read }),
                  ),
                ),
              );
        return yield* scopeOf(found, attemptId).pipe(withSql);
      },
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not read an automation's limits", { cause }).pipe(Effect.as(null)),
      ),
    );

    const forThread = (threadId: ThreadId) => scopeFor(threadId, null);

    const runKey = (scope: AutomationScope) => Effect.succeed(scope.runId);

    /** A run stopped at its budget; the run's history row keeps it across restarts. */
    const stopOf = Effect.fn("AutomationLimits.stopOf")(function* (key: RunId) {
      const known = (yield* Ref.get(stopped)).get(key);
      if (known !== undefined) return known;
      const [row] = yield* sql<{ error: string | null }>`SELECT error FROM scheduled_task_runs
        WHERE orchestration_run_id = ${key} AND status = 'budget_stopped'`.pipe(
        Effect.orElseSucceed(() => []),
      );
      if (row === undefined) return undefined;
      const reason = row.error ?? "Stopped at its run budget.";
      yield* Ref.update(stopped, (map) => remember(map, key, reason));
      return reason;
    });

    /** The run new work would count toward; refused when it is gone or stopped. */
    const openRun = Effect.fn("AutomationLimits.openRun")(function* (scope: AutomationScope) {
      const key = yield* runKey(scope);
      if (key === null) {
        return yield* refuse("This automation's run could not be found, so it can't add work.");
      }
      const stop = yield* stopOf(key);
      if (stop !== undefined) {
        return yield* refuse(`${stop} It continues at its next scheduled run.`);
      }
      return key;
    });

    const admitSubagents = Effect.fn("AutomationLimits.admitSubagents")(function* (input: {
      readonly callerThreadId: ThreadId;
      readonly models: ReadonlyArray<{ readonly instanceId: string; readonly model: string }>;
    }) {
      const scope = yield* forThread(input.callerThreadId);
      if (scope === null || input.models.length === 0) return;
      const limit = scope.grant.subagents;
      if (limit === undefined) {
        // A budget-only run takes no new subagents once stopped.
        if (scope.grant.budget !== undefined) yield* openRun(scope);
        return;
      }
      const allowed = limit.models.length === 0 ? [scope.modelSelection] : limit.models;
      const allowedText = allowed.map((model) => `${model.instanceId}/${model.model}`).join(", ");
      for (const { instanceId, model } of input.models) {
        if (!allowed.some((ok) => sameModel(ok, { instanceId, model }))) {
          return yield* refuse(
            `This automation allows subagents only on ${allowedText}, not ${instanceId}/${model}.`,
          );
        }
      }
      const key = yield* openRun(scope);
      // After a restart the count comes back from the run's history row.
      const stored = (yield* Ref.get(subagentCounts)).has(key)
        ? 0
        : ((yield* sql<{ subagent_count: number }>`SELECT subagent_count FROM scheduled_task_runs
              WHERE orchestration_run_id = ${key}`.pipe(Effect.orElseSucceed(() => [])))[0]
            ?.subagent_count ?? 0);
      const admitted = yield* Ref.modify(subagentCounts, (counts) => {
        const used = counts.get(key) ?? stored;
        return used + input.models.length > limit.max
          ? ([false, remember(counts, key, used)] as const)
          : ([true, remember(counts, key, used + input.models.length)] as const);
      });
      if (!admitted) {
        return yield* refuse(
          `This automation allows ${limit.max} subagent${limit.max === 1 ? "" : "s"} per run.`,
        );
      }
      yield* sql`UPDATE scheduled_task_runs SET subagent_count = subagent_count + ${input.models.length}
        WHERE orchestration_run_id = ${key}`.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not record an automation subagent", { cause }),
        ),
      );
    });

    const outsideMessage = (action: string) =>
      `This automation's limits keep its work in its own threads, so it can't ${action}. Use delegate_task for subagents.`;

    const refuseOutside = Effect.fn("AutomationLimits.refuseOutside")(function* (
      callerThreadId: ThreadId,
      action: string,
    ) {
      const scope = yield* forThread(callerThreadId);
      if (scope !== null && disablesNativeSubagents(scope.grant)) {
        return yield* refuse(outsideMessage(action));
      }
    });

    /** The caller's limited automation when `targetThreadId` is not one of its threads. */
    const outsider = Effect.fn("AutomationLimits.outsider")(function* (
      callerThreadId: ThreadId,
      targetThreadId: ThreadId,
    ) {
      const caller = yield* forThread(callerThreadId);
      if (caller === null) return { caller, outside: false };
      // Only this run's own thread and its delegated threads are inside; a thread an earlier run
      // of the same task started has a run, and a budget, of its own.
      const target = yield* forThread(targetThreadId);
      return { caller, outside: target?.threadId !== caller.threadId };
    });

    const refuseOtherThread = Effect.fn("AutomationLimits.refuseOtherThread")(function* (input: {
      readonly callerThreadId: ThreadId;
      readonly targetThreadId: ThreadId;
      readonly action: string;
    }) {
      const { caller, outside } = yield* outsider(input.callerThreadId, input.targetThreadId);
      if (caller !== null && outside && disablesNativeSubagents(caller.grant)) {
        return yield* refuse(outsideMessage(input.action));
      }
    });

    const admitSend = Effect.fn("AutomationLimits.admitSend")(function* (input: {
      readonly callerThreadId: ThreadId;
      readonly targetThreadId: ThreadId;
    }) {
      const { caller, outside } = yield* outsider(input.callerThreadId, input.targetThreadId);
      if (caller === null) return;
      if (outside) {
        if (disablesNativeSubagents(caller.grant)) {
          return yield* refuse(outsideMessage("send to threads outside it"));
        }
        return;
      }
      yield* openRun(caller);
      // Its delegated threads spend inside the run already; only the main thread starts runs.
      if (input.targetThreadId !== caller.threadId) return;
      const cap = caller.grant.maxRunsPerHour;
      if (cap === undefined) return;
      const now = yield* Clock.currentTimeMillis;
      const since = DateTime.formatIso(DateTime.makeUnsafe(now - HOUR_MS));
      const recent = yield* RunHistory.countRecentRuns(caller.taskId, since).pipe(
        withSql,
        Effect.orElseSucceed(() => 0),
      );
      if (recent >= cap) {
        return yield* refuse(`This automation allows ${cap} run${cap === 1 ? "" : "s"} per hour.`);
      }
    });

    const refuseScheduling = Effect.fn("AutomationLimits.refuseScheduling")(function* (
      callerThreadId: ThreadId,
    ) {
      if ((yield* forThread(callerThreadId)) !== null) return yield* refuse(SCHEDULING_REFUSED);
    });

    const price = (records: ReadonlyArray<PricedRecord>) =>
      Option.isSome(usage) && records.length > 0
        ? usage.value.priceRecords(records)
        : Effect.succeed(records.length === 0 ? 0 : null);

    /**
     * Interrupts run `key`'s work under `threadId` and cancels the turns agents queued there, once
     * per `tag`. Neither interrupting nor stopping a thread drops its queue, so that is done here.
     */
    const halt = Effect.fn("AutomationLimits.halt")(function* (
      key: RunId,
      threadId: ThreadId,
      tag: string,
      reason: string,
    ) {
      const first = yield* Ref.modify(enforced, (map) =>
        map.has(tag) ? ([false, map] as const) : ([true, remember(map, tag, true)] as const),
      );
      if (!first) return;
      const work = yield* treeWork(threadId).pipe(
        withSql,
        Effect.orElseSucceed(() => ({ active: [], queued: [] })),
      );
      // A later run of the thread, or another automation's, goes on.
      const isOwn = (target: { readonly threadId: ThreadId }) =>
        forThread(target.threadId).pipe(Effect.map((scope) => scope?.runId === key));
      const warn = (cause: unknown) =>
        Effect.logWarning("Could not stop work over its automation budget", { threadId, cause });
      yield* Effect.forEach(
        yield* Effect.filter(work.queued, isOwn),
        (queued) =>
          threads
            .dispatch({
              type: "queued-run.cancel",
              commandId: CommandId.make(`automation-budget:${tag}:${queued.runId}`),
              threadId: queued.threadId,
              runId: queued.runId,
            })
            .pipe(Effect.catchCause(warn)),
        { discard: true },
      );
      yield* Effect.forEach(
        yield* Effect.filter(work.active, isOwn),
        (target) =>
          threads
            .interruptThread({
              ...target,
              commandId: CommandId.make(`automation-budget:${tag}:${target.threadId}`),
              reason,
            })
            .pipe(Effect.catchCause(warn)),
        { discard: true },
      );
    });

    const stopRun = Effect.fn("AutomationLimits.stopRun")(function* (
      scope: AutomationScope,
      key: RunId,
      reason: string,
    ) {
      const first = yield* Ref.modify(stopped, (map) =>
        map.has(key) ? ([false, map] as const) : ([true, remember(map, key, reason)] as const),
      );
      if (first) {
        yield* RunHistory.markBudgetStopped(scope.threadId, key, reason).pipe(
          withSql,
          Effect.flatMap((rows) =>
            Effect.forEach(
              rows,
              ({ taskId, startedAt }) =>
                sql`UPDATE scheduled_tasks SET last_run_status = 'failed', last_run_error = ${reason}
                  WHERE task_id = ${taskId} AND last_run_at = ${startedAt}
                    AND last_run_status IN ('running', 'succeeded')`,
              { discard: true },
            ),
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not record an automation budget stop", { cause }),
          ),
        );
      }
      yield* halt(key, scope.threadId, key, reason);
    });

    const trackSpend = Effect.fnUntraced(function* (event: ProviderTurnEvent, sequence: number) {
      const scope = yield* scopeFor(event.threadId, event.payload.runAttemptId);
      const budget = scope?.grant.budget;
      if (scope === null || budget === undefined) return;
      const key = yield* runKey(scope);
      if (key === null) return;
      // Work of a stopped run that starts later, such as a child's queued turn or a delegated
      // result arriving, stops where it runs.
      const stop = yield* stopOf(key);
      if (stop !== undefined) {
        return yield* halt(
          key,
          event.threadId,
          `${key}:${event.threadId}:${event.payload.id}`,
          stop,
        );
      }
      const id = turnKey(event.threadId, event.payload.id);
      // Not known since the start, or dropped for newer runs: a restart must not hand it its
      // budget again.
      const before =
        (yield* Ref.get(spends)).get(key) ??
        (yield* storedSpend(scope, key, sequence).pipe(withSql));
      const turns = yield* Ref.modify(spends, (all) => {
        const next = new Map(before).set(
          id,
          nextTurnSpend(before.get(id), event.payload, scope.modelSelection.model),
        );
        return [next, remember(all, key, next)] as const;
      });
      const parts = [...turns.values()].map(turnSpendParts);
      const tokens = parts.reduce((total, part) => total + part.tokens, 0);
      if (budget.maxTokens !== undefined && tokens > budget.maxTokens) {
        return yield* stopRun(
          scope,
          key,
          limitReached(`${count(budget.maxTokens)} tokens`, count(tokens)),
        );
      }
      if (budget.maxCostUsd === undefined) return;
      const cost = yield* price(parts.flatMap((part) => part.records));
      if (cost !== null && cost > budget.maxCostUsd) {
        yield* stopRun(
          scope,
          key,
          limitReached(`$${budget.maxCostUsd.toFixed(2)}`, `about $${cost.toFixed(3)}`),
        );
      }
    });

    // Backstop for providers, or sessions started before the grant, that kept native subagents.
    const refuseNativeSubagent = Effect.fnUntraced(function* (
      event: Extract<OrchestrationV2DomainEvent, { readonly type: "subagent.updated" }>,
    ) {
      if (event.payload.origin !== "provider_native") return;
      const scope = yield* forThread(event.threadId);
      if (scope === null || !disablesNativeSubagents(scope.grant)) return;
      const key = yield* runKey(scope);
      if (key === null) return;
      yield* stopRun(scope, key, "Stopped: this automation's subagents must go through Weavewing.");
    });

    const events = Stream.unwrap(
      threads.latestDomainEventSequence.pipe(
        Effect.map((afterSequence) => threads.streamDomainEventsFrom({ afterSequence })),
      ),
    );
    yield* forkParked(
      Stream.runForEach(events, ({ event, sequence }) =>
        (event.type === "provider-turn.updated"
          ? trackSpend(event, sequence)
          : event.type === "subagent.updated"
            ? refuseNativeSubagent(event)
            : Effect.void
        ).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not check an automation's limits", { cause }),
          ),
        ),
      ).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Automation budget event stream failed", { cause }),
        ),
      ),
    );

    return AutomationLimits.of({
      forThread,
      admitSubagents,
      refuseOutside,
      refuseOtherThread,
      admitSend,
      refuseScheduling,
      allowsNotify: Effect.fn("AutomationLimits.allowsNotify")(function* (threadId: ThreadId) {
        return (yield* forThread(threadId))?.grant.notify !== false;
      }),
    });
  }),
);

/** Lays an automation's native-subagent switch over another runtime policy. */
export const runtimePolicyLayer: Layer.Layer<
  RuntimePolicy.RuntimePolicyV2,
  never,
  RuntimePolicy.RuntimePolicyV2 | SqlClient.SqlClient
> = Layer.effect(
  RuntimePolicy.RuntimePolicyV2,
  Effect.gen(function* () {
    const base = yield* RuntimePolicy.RuntimePolicyV2;
    const sql = yield* SqlClient.SqlClient;
    return RuntimePolicy.RuntimePolicyV2.of({
      resolve: Effect.fn("RuntimePolicyV2.resolveWithAutomationLimits")(function* (input) {
        const policy = yield* base.resolve(input);
        const scope = yield* automationForThread(input.thread.id).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not read an automation's limits", { cause }).pipe(
              Effect.as(null),
            ),
          ),
        );
        return scope !== null && disablesNativeSubagents(scope.grant)
          ? { ...policy, disableNativeSubagents: true as const }
          : policy;
      }),
    });
  }),
);
