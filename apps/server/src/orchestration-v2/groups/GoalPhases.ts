import {
  GoalEvidenceReport,
  GroupError,
  GroupHistoryActor,
  GroupId,
  IsoDateTime,
  OrchestrationV2DelegateRole,
  RunId,
  ScopedThreadRef,
  ThreadId,
  type EnvironmentId,
  type GoalPhases as GoalPhasesPage,
  type Group,
} from "@weave/contracts";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { ServerEnvironmentIdentity } from "../../environment/ServerEnvironment.ts";
import { ThreadWorkspace } from "../../threadWorkspace/ThreadWorkspace.ts";
import { goalPhases, type PhaseResult, type PhaseRun } from "./phaseTimeline.ts";
import { readGoal } from "./GroupStore.ts";

/** Reads a goal's phases. Apart from `GroupService` because answers live in thread workspaces. */
export class GoalPhases extends Context.Service<
  GoalPhases,
  { readonly read: (goalId: GroupId) => Effect.Effect<GoalPhasesPage, GroupError> }
>()("weave/orchestration-v2/groups/GoalPhases") {}

/** More turns than any goal has had; past it the oldest are left out and the page says so. */
const RUN_LIMIT = 400;
const RESULT_LIMIT = 200;
/** How many of the arc's changes are searched for turns that touched the goal. */
const HISTORY_LIMIT = 500;
const FINAL_TEXT_CHARS = 20_000;

const decodeArc = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: GroupId,
      lead: Schema.NullOr(Schema.fromJsonString(ScopedThreadRef)),
    }),
  ),
);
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
      finalText: Schema.NullOr(Schema.String),
    }),
  ),
);
const decodeResults = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      sequence: Schema.Number,
      at: IsoDateTime,
      actor: Schema.fromJsonString(GroupHistoryActor),
      runId: Schema.NullOr(RunId),
      report: Schema.fromJsonString(GoalEvidenceReport),
    }),
  ),
);

/** The arc a goal is in, through any goals above it. */
const readArc = Effect.fn("GoalPhases.readArc")(function* (
  sql: SqlClient.SqlClient,
  goalId: GroupId,
) {
  const rows = yield* sql`
    WITH RECURSIVE chain(group_id, parent_id, kind, payload_json, depth) AS (
      SELECT group_id, parent_id, kind, payload_json, 0
      FROM orchestration_group_projection WHERE group_id = ${goalId}
      UNION ALL
      SELECT parent.group_id, parent.parent_id, parent.kind, parent.payload_json, chain.depth + 1
      FROM orchestration_group_projection AS parent
      JOIN chain ON parent.group_id = chain.parent_id
      WHERE chain.depth < 64
    )
    SELECT group_id AS id, json_extract(payload_json, '$.leadThread') AS lead
    FROM chain WHERE kind = 'initiative' ORDER BY depth LIMIT 1
  `.pipe(NodeSqliteClient.readOnly);
  return (yield* decodeArc(rows))[0];
});

const readResults = Effect.fn("GoalPhases.readResults")(function* (
  sql: SqlClient.SqlClient,
  arcId: GroupId,
  goalId: GroupId,
) {
  const rows = yield* sql`
    SELECT event.sequence, event.occurred_at AS "at", event.actor_json AS actor,
      json_extract(event.payload_json, '$.recordingTurn.runId') AS "runId",
      json_extract(event.payload_json, '$.evidence.report') AS report
    FROM orchestration_initiative_history AS history
    JOIN orchestration_group_events AS event ON event.sequence = history.sequence
    WHERE history.initiative_id = ${arcId} AND history.changes_json = '[]'
      AND json_extract(event.payload_json, '$.evidence.goalId') = ${goalId}
    ORDER BY history.sequence DESC LIMIT ${RESULT_LIMIT}
  `.pipe(NodeSqliteClient.readOnly);
  return (yield* decodeResults(rows)).toReversed().map(({ actor, ...result }): PhaseResult => ({
    ...result,
    thread:
      actor.kind === "thread"
        ? { environmentId: actor.environmentId, threadId: actor.threadId }
        : null,
  }));
});

/**
 * Turns of the goal's member threads. A helper was started for the goal, so all its turns count. A
 * thread the user talks to counts from when it joined, and when it helps with several goals only by
 * the turns that changed this one or reported on it.
 */
const readRuns = Effect.fn("GoalPhases.readRuns")(function* (
  sql: SqlClient.SqlClient,
  arcId: GroupId,
  goal: Group,
  environmentId: EnvironmentId,
) {
  const rows = yield* sql`
    WITH members AS (
      SELECT thread.thread_id, thread.title,
        json_extract(thread.payload_json, '$.glyphSeed') AS glyph_seed,
        json_extract(membership.payload_json, '$.createdAt') AS joined_at,
        COALESCE(json_extract(thread.payload_json, '$.delegateRole'),
          json_extract(thread.payload_json, '$.delegatedFrom.role')) AS role,
        json_extract(thread.payload_json, '$.lineage.relationshipToParent') IS 'subagent'
          OR json_extract(thread.payload_json, '$.delegatedFrom') IS NOT NULL AS helper,
        (SELECT COUNT(*) FROM orchestration_group_membership_projection AS other
          JOIN orchestration_group_projection AS goal ON goal.group_id = other.group_id
          WHERE other.thread_id = thread.thread_id AND goal.kind = 'goal'
            AND json_extract(other.payload_json, '$.relation') = 'member') > 1 AS shared
      FROM orchestration_group_membership_projection AS membership
      JOIN orchestration_v2_projection_threads AS thread
        ON thread.thread_id = membership.thread_id AND thread.deleted_at IS NULL
      WHERE membership.group_id = ${goal.id}
        AND membership.thread_environment_id = ${environmentId}
        AND json_extract(membership.payload_json, '$.relation') = 'member'
    ), touched AS (
      SELECT DISTINCT json_extract(event.payload_json, '$.recordingTurn.runId') AS run_id
      FROM (
        SELECT sequence, changes_json FROM orchestration_initiative_history
        WHERE initiative_id = ${arcId} AND EXISTS (SELECT 1 FROM members WHERE shared AND NOT helper)
        ORDER BY sequence DESC LIMIT ${HISTORY_LIMIT}
      ) AS history
      JOIN orchestration_group_events AS event ON event.sequence = history.sequence
      WHERE json_extract(event.payload_json, '$.evidence.goalId') = ${goal.id}
        OR EXISTS (
          SELECT 1 FROM json_each(history.changes_json) AS change
          WHERE COALESCE(json_extract(change.value, '$.after.groupId'),
            json_extract(change.value, '$.after.id')) = ${goal.id}
        )
    )
    SELECT run.run_id AS id, run.thread_id AS "threadId", members.title, members.role, run.status,
      members.helper AS subagent, members.glyph_seed AS "glyphSeed",
      json_extract(run.payload_json, '$.modelSelection.model') AS model,
      COALESCE(json_extract(run.payload_json, '$.startedAt'), run.requested_at) AS "startedAt",
      run.completed_at AS "completedAt",
      CASE WHEN run.completed_at IS NOT NULL THEN (
        SELECT substr(json_extract(message.payload_json, '$.text'), 1, ${FINAL_TEXT_CHARS})
        FROM orchestration_v2_projection_messages AS message
        WHERE message.run_id = run.run_id AND message.role = 'assistant' AND message.streaming = 0
        ORDER BY message.created_at DESC, message.message_id DESC LIMIT 1
      ) END AS "finalText"
    FROM members
    JOIN orchestration_v2_projection_runs AS run ON run.thread_id = members.thread_id
    WHERE run.status NOT IN ('queued', 'rolled_back')
      AND NOT (run.status = 'cancelled' AND json_extract(run.payload_json, '$.startedAt') IS NULL)
      AND (helper OR (
        (run.completed_at IS NULL OR run.completed_at > members.joined_at)
        AND (NOT shared OR run.run_id IN (SELECT run_id FROM touched))
      ))
    ORDER BY run.requested_at DESC LIMIT ${RUN_LIMIT + 1}
  `.pipe(NodeSqliteClient.readOnly);
  const runs = yield* decodeRuns(rows);
  return {
    more: runs.length > RUN_LIMIT,
    runs: runs.slice(0, RUN_LIMIT).map(({ threadId, completedAt, status, ...run }): PhaseRun => ({
      ...run,
      thread: { environmentId, threadId },
      endedAt: completedAt,
      state: completedAt === null ? "running" : status === "completed" ? "finished" : "stopped",
    })),
  };
});

export const layer = Layer.effect(
  GoalPhases,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const workspaces = yield* ThreadWorkspace;
    const environmentId = yield* (yield* ServerEnvironmentIdentity).getEnvironmentId;

    const readAnswers = Effect.fn("GoalPhases.readAnswers")(function* (
      goal: Group,
      threadIds: ReadonlySet<ThreadId>,
    ) {
      const answers = yield* Effect.forEach(
        threadIds,
        (threadId) =>
          workspaces.readSaved(threadId).pipe(
            Effect.map(({ questions }) =>
              questions
                .filter(({ targetGroupId }) => targetGroupId === goal.id)
                .map((question) => ({ thread: { environmentId, threadId }, question })),
            ),
            // One thread's unreadable questions must not hide the goal's other work.
            Effect.catch((cause) =>
              Effect.logWarning("Could not read a thread's answers for a goal", { cause }).pipe(
                Effect.as([]),
              ),
            ),
          ),
        { concurrency: 8 },
      );
      return answers.flat();
    });

    return GoalPhases.of({
      read: Effect.fn("GoalPhases.read")(
        function* (goalId) {
          const goal = yield* readGoal(sql, goalId);
          const arc = goal && (yield* readArc(sql, goalId));
          if (!goal || !arc) return yield* new GroupError({ reason: "group-not-found" });
          const [{ runs, more }, results] = yield* Effect.all([
            readRuns(sql, arc.id, goal, environmentId),
            readResults(sql, arc.id, goalId),
          ]);
          const asking = new Set([
            ...runs.map(({ thread }) => thread.threadId),
            ...(arc.lead?.environmentId === environmentId ? [arc.lead.threadId] : []),
            ...(goal.decisions ?? []).flatMap(({ source }) =>
              source?.environmentId === environmentId ? [source.threadId] : [],
            ),
          ]);
          const answers = yield* readAnswers(goal, asking);
          return { phases: goalPhases({ goal, runs, results, answers }), more };
        },
        Effect.mapError((cause) =>
          cause._tag === "GroupError" ? cause : new GroupError({ reason: "storage", cause }),
        ),
      ),
    });
  }),
);
