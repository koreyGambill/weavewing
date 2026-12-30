import {
  GOAL_PHASE_PAGE,
  GroupError,
  GroupId,
  IsoDateTime,
  OrchestrationV2DelegateRole,
  RunId,
  ThreadId,
  type EnvironmentId,
  type GoalDecision,
  type GoalDecisionSources,
  type GoalDecisionSourcesInput,
  type GoalPhases as GoalPhasesPage,
  type GoalPhasesInput,
  type Group,
} from "@weave/contracts";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { makeStoreReads } from "../../profiles/homes.ts";
import { ServerEnvironmentIdentity } from "../../environment/ServerEnvironment.ts";
import { ThreadWorkspace } from "../../threadWorkspace/ThreadWorkspace.ts";
import { readDecisionSources } from "./decisionSources.ts";
import { makePlansOn, readPlanned } from "./goalPlans.ts";
import { decisionPhaseId, goalPhases, type PhaseResult, type PhaseRun } from "./phaseTimeline.ts";
import { readGoal, readGoalArc, readPhaseResults } from "./GroupStore.ts";

/** Reads a goal's phases. Apart from `GroupService` because answers live in thread workspaces. */
export class GoalPhases extends Context.Service<
  GoalPhases,
  {
    readonly read: (input: GoalPhasesInput) => Effect.Effect<GoalPhasesPage, GroupError>;
    /** What stands behind each decision that an agent recorded as the user's. */
    readonly decisionSources: (
      input: GoalDecisionSourcesInput,
    ) => Effect.Effect<GoalDecisionSources, GroupError>;
  }
>()("weave/orchestration-v2/groups/GoalPhases") {}

const isGroupError = Schema.is(GroupError);

/** More turns than any goal has had; past it the oldest are left out and the page says so. */
const RUN_LIMIT = 400;
const FINAL_TEXT_CHARS = 20_000;

const decodeRuns = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: RunId,
      threadId: ThreadId,
      title: Schema.String,
      subagent: Schema.BooleanFromBit,
      glyphSeed: Schema.NullOr(Schema.Number),
      model: Schema.NullOr(Schema.String),
      role: Schema.NullOr(OrchestrationV2DelegateRole),
      startedAt: IsoDateTime,
      completedAt: Schema.NullOr(IsoDateTime),
      status: Schema.String,
      waiting: Schema.BooleanFromBit,
      finalText: Schema.NullOr(Schema.String),
    }),
  ),
);
const decodeLinks = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      at: IsoDateTime,
      runId: Schema.NullOr(RunId),
      left: Schema.NullOr(ThreadId),
      joined: Schema.NullOr(ThreadId),
    }),
  ),
);
interface Linked {
  readonly thread: ThreadId;
  readonly from: string;
  to: string | null;
}
const encodeLinked = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({ thread: ThreadId, from: IsoDateTime, to: Schema.NullOr(IsoDateTime) }),
    ),
  ),
);
const encodeThreadIds = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(ThreadId)));
const encodeRunIds = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(RunId)));

/** When each thread was linked to the goal, and the turns that changed it, from the arc's history. */
const readLinks = Effect.fn("GoalPhases.readLinks")(function* (
  sql: SqlClient.SqlClient,
  arcId: GroupId,
  goalId: GroupId,
  environmentId: EnvironmentId,
) {
  const member = (side: "before" | "after") => sql`CASE
    WHEN json_extract(change.value, ${`$.${side}.groupId`}) = ${goalId}
      AND json_extract(change.value, ${`$.${side}.relation`}) = 'member'
      AND json_extract(change.value, ${`$.${side}.thread.environmentId`}) = ${environmentId}
    THEN json_extract(change.value, ${`$.${side}.thread.threadId`}) END`;
  const rows = yield* decodeLinks(
    yield* sql`
      SELECT event.occurred_at AS "at",
        json_extract(event.payload_json, '$.recordingTurn.runId') AS "runId",
        ${member("before")} AS "left", ${member("after")} AS joined
      FROM orchestration_initiative_history AS history
      JOIN orchestration_group_events AS event ON event.sequence = history.sequence,
        json_each(history.changes_json) AS change
      WHERE history.initiative_id = ${arcId} AND instr(history.changes_json, ${goalId}) > 0
        AND ${goalId} IN (
          json_extract(change.value, '$.before.groupId'),
          json_extract(change.value, '$.after.groupId'),
          json_extract(change.value, '$.after.id')
        )
      ORDER BY history.sequence
    `.pipe(NodeSqliteClient.readOnly),
  );
  const linked: Linked[] = [];
  const open = new Map<ThreadId, Linked>();
  const join = (thread: ThreadId, from: string) => {
    const link: Linked = { thread, from, to: null };
    open.set(thread, link);
    linked.push(link);
  };
  for (const { at, left, joined } of rows) {
    if (left !== null && left !== joined) {
      const link = open.get(left);
      if (link) link.to = at;
      open.delete(left);
    }
    if (joined !== null && !open.has(joined)) join(joined, at);
  }
  // A goal that moved here brought links whose start only its earlier arc recorded.
  const current = yield* sql<{ readonly thread: ThreadId; readonly from: string }>`
    SELECT thread_id AS thread, json_extract(payload_json, '$.createdAt') AS "from"
    FROM orchestration_group_membership_projection
    WHERE group_id = ${goalId} AND thread_environment_id = ${environmentId}
      AND json_extract(payload_json, '$.relation') = 'member'
  `.pipe(NodeSqliteClient.readOnly);
  for (const { thread, from } of current) if (!open.has(thread)) join(thread, from);
  return { linked, touched: rows.flatMap(({ runId }) => runId ?? []) };
});

/**
 * The goal's turns: those a thread worked while it was linked, and every one that reported a
 * result. A thread that helps with another goal too counts only by turns that recorded something
 * here, because nothing else says which goal a turn was for.
 */
const readRuns = Effect.fn("GoalPhases.readRuns")(function* (
  sql: SqlClient.SqlClient,
  arcId: GroupId,
  goal: Group,
  environmentId: EnvironmentId,
  results: ReadonlyArray<PhaseResult>,
) {
  const { linked, touched } = yield* readLinks(sql, arcId, goal.id, environmentId);
  const reported = results.flatMap(({ runId }) => runId ?? []);
  const rows = yield* sql`
    WITH linked AS (
      SELECT json_extract(value, '$.thread') AS thread_id, json_extract(value, '$.from') AS from_at,
        json_extract(value, '$.to') AS to_at
      FROM json_each(${yield* encodeLinked(linked)})
    ), reported AS (
      SELECT value AS run_id FROM json_each(${yield* encodeRunIds(reported)})
    ), counted AS (
      SELECT run_id FROM reported
      UNION
      SELECT run.run_id
      FROM linked JOIN orchestration_v2_projection_runs AS run ON run.thread_id = linked.thread_id
      WHERE (run.completed_at IS NULL OR run.completed_at > linked.from_at)
        AND (linked.to_at IS NULL OR run.requested_at < linked.to_at)
        AND (
          run.run_id IN (SELECT value FROM json_each(${yield* encodeRunIds(touched)}))
          OR NOT EXISTS (
            SELECT 1 FROM orchestration_group_membership_projection AS other
            JOIN orchestration_group_projection AS helped ON helped.group_id = other.group_id
            WHERE other.thread_id = run.thread_id AND helped.kind = 'goal'
              AND helped.group_id <> ${goal.id}
              AND json_extract(other.payload_json, '$.relation') = 'member'
              AND (run.completed_at IS NULL
                OR json_extract(other.payload_json, '$.createdAt') < run.completed_at)
          )
        )
    )
    SELECT run.run_id AS id, run.thread_id AS "threadId", thread.title, run.status,
      COALESCE(json_extract(thread.payload_json, '$.delegateRole'),
        json_extract(thread.payload_json, '$.delegatedFrom.role')) AS role,
      json_extract(thread.payload_json, '$.lineage.relationshipToParent') IS 'subagent'
        OR json_extract(thread.payload_json, '$.delegatedFrom') IS NOT NULL AS subagent,
      json_extract(thread.payload_json, '$.glyphSeed') AS "glyphSeed",
      json_extract(run.payload_json, '$.modelSelection.model') AS model,
      COALESCE(json_extract(run.payload_json, '$.startedAt'), run.requested_at) AS "startedAt",
      run.completed_at AS "completedAt",
      run.completed_at IS NULL AND (
        EXISTS (
          SELECT 1 FROM orchestration_v2_projection_runtime_requests AS request
          WHERE request.thread_id = run.thread_id AND request.status = 'pending'
            AND request.kind <> 'auth_refresh'
        ) OR EXISTS (
          SELECT 1 FROM orchestration_v2_projection_turn_items AS item
          WHERE item.thread_id = run.thread_id AND item.run_id = run.run_id
            AND item.type = 'secret_request' AND item.status = 'waiting'
        )
      ) AS waiting,
      CASE WHEN run.completed_at IS NOT NULL THEN (
        SELECT substr(json_extract(message.payload_json, '$.text'), 1, ${FINAL_TEXT_CHARS})
        FROM orchestration_v2_projection_messages AS message
        WHERE message.run_id = run.run_id AND message.role = 'assistant' AND message.streaming = 0
        ORDER BY message.created_at DESC, message.message_id DESC LIMIT 1
      ) END AS "finalText"
    FROM counted
    JOIN orchestration_v2_projection_runs AS run ON run.run_id = counted.run_id
    JOIN orchestration_v2_projection_threads AS thread
      ON thread.thread_id = run.thread_id AND thread.deleted_at IS NULL
    WHERE run.status NOT IN ('queued', 'rolled_back')
      AND NOT (run.status = 'cancelled' AND json_extract(run.payload_json, '$.startedAt') IS NULL)
    ORDER BY run.requested_at DESC LIMIT ${RUN_LIMIT + 1}
  `.pipe(NodeSqliteClient.readOnly);
  const runs = yield* decodeRuns(rows);
  return {
    more: runs.length > RUN_LIMIT,
    runs: runs
      .slice(0, RUN_LIMIT)
      .map(({ threadId, completedAt, status, waiting, ...run }): PhaseRun => ({
        ...run,
        thread: { environmentId, threadId },
        endedAt: completedAt,
        state:
          completedAt === null
            ? waiting
              ? "waiting"
              : "running"
            : status === "completed"
              ? "finished"
              : "stopped",
      })),
  };
});

export const layer = Layer.effect(
  GoalPhases,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const workspaces = yield* ThreadWorkspace;
    const plansOn = yield* makePlansOn;
    const environmentId = yield* (yield* ServerEnvironmentIdentity).getEnvironmentId;

    /** The saved questions of each thread that still exists. */
    const readQuestions = Effect.fn("GoalPhases.readQuestions")(function* (
      asking: ReadonlySet<ThreadId>,
    ) {
      const threadIds = new Set(asking);
      // A deleted thread's workspace can outlive it, and nothing of it may show.
      const deleted = yield* sql<{ readonly thread_id: ThreadId }>`
        SELECT thread_id FROM orchestration_v2_projection_threads
        WHERE deleted_at IS NOT NULL
          AND thread_id IN (SELECT value FROM json_each(${yield* encodeThreadIds([...asking])}))
      `.pipe(NodeSqliteClient.readOnly);
      for (const { thread_id } of deleted) threadIds.delete(thread_id);
      const read = yield* Effect.forEach(
        threadIds,
        (threadId) =>
          workspaces.readSaved(threadId).pipe(
            Effect.map(({ questions }) => questions),
            // One thread's unreadable questions must not hide the goal's other work.
            Effect.catch((cause) =>
              Effect.logWarning("Could not read a thread's answers for a goal", { cause }).pipe(
                Effect.as([]),
              ),
            ),
            Effect.map((questions) => [threadId, questions] as const),
          ),
        { concurrency: 8 },
      );
      return new Map(read);
    });

    const sourceThreads = (goal: Group) =>
      (goal.decisions ?? []).flatMap(({ source }) =>
        source?.environmentId === environmentId ? [source.threadId] : [],
      );
    const basesOf = (
      decisions: readonly GoalDecision[],
      questions: Effect.Success<ReturnType<typeof readQuestions>>,
    ) =>
      readDecisionSources({
        decisions,
        readable: (source) =>
          source.environmentId === environmentId && questions.has(source.threadId)
            ? source.threadId
            : null,
        questions: (threadId) => questions.get(threadId) ?? [],
      }).pipe(Effect.provideService(SqlClient.SqlClient, sql));
    const toGroupError = (cause: unknown) =>
      isGroupError(cause) ? cause : new GroupError({ reason: "storage", cause });

    const store = GoalPhases.of({
      read: Effect.fn("GoalPhases.read")(function* ({ goalId, limit = GOAL_PHASE_PAGE }) {
        const goal = yield* readGoal(sql, goalId);
        const arc = goal && (yield* readGoalArc(sql, goalId));
        if (!goal || !arc) return yield* new GroupError({ reason: "group-not-found" });
        const results = yield* readPhaseResults(sql, arc.id, goalId);
        const { runs, more } = yield* readRuns(sql, arc.id, goal, environmentId, results);
        const asking = new Set([
          ...runs.map(({ thread }) => thread.threadId),
          ...(arc.lead?.environmentId === environmentId ? [arc.lead.threadId] : []),
          ...sourceThreads(goal),
        ]);
        const questions = yield* readQuestions(asking);
        const answers = [...questions].flatMap(([threadId, asked]) =>
          asked
            .filter(({ targetGroupId }) => targetGroupId === goal.id)
            .map((question) => ({ thread: { environmentId, threadId }, question })),
        );
        const phases = goalPhases({ goal, runs, results, answers });
        const page = phases.slice(0, limit);
        const shown = new Set(page.map(({ id }) => id));
        const decisions = (goal.decisions ?? []).filter(({ id }) => shown.has(decisionPhaseId(id)));
        const sources = new Map(
          (yield* basesOf(decisions, questions)).map(({ decisionId, version, state }) => [
            decisionPhaseId(decisionId),
            { id: decisionId, version, source: state },
          ]),
        );
        const planned =
          goal.status !== "dropped" && (yield* plansOn) ? yield* readPlanned(sql, goal) : [];
        return {
          phases: page.map((phase) => {
            const decision = sources.get(phase.id);
            return phase.answer && decision
              ? { ...phase, answer: { ...phase.answer, decision } }
              : phase;
          }),
          ...(planned.length === 0 ? {} : { planned }),
          earlier: Math.max(0, phases.length - limit),
          more,
        };
      }, Effect.mapError(toGroupError)),
      decisionSources: Effect.fn("GoalPhases.decisionSources")(function* ({ goalId }) {
        const goal = yield* readGoal(sql, goalId);
        if (!goal) return yield* new GroupError({ reason: "group-not-found" });
        const questions = yield* readQuestions(new Set(sourceThreads(goal)));
        return { decisions: yield* basesOf(goal.decisions ?? [], questions) };
      }, Effect.mapError(toGroupError)),
    });
    const failed = (cause: unknown) => new GroupError({ reason: "storage", cause });
    return makeStoreReads(sql, failed).declareStore(store, {
      forServer: ["read", "decisionSources"],
    });
  }),
);
