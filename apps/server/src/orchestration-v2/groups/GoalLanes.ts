import {
  ForwardCompatibleNullable,
  GoalCheck,
  GoalEvidenceReport,
  GoalPlan,
  GoalStatus,
  GroupError,
  GroupId,
  IsoDateTime,
  OrchestrationV2DelegateRole,
  RunId,
  ThreadId,
  type GoalLanes as GoalLanesPage,
} from "@weave/contracts";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import { goalStoppedAt } from "@weave/shared/goalStop";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { makeStoreReads } from "../../profiles/homes.ts";
import { ServerEnvironmentIdentity } from "../../environment/ServerEnvironment.ts";
import { userStopTime } from "../userStopTime.ts";
import { goalLane, type LaneRun } from "./goalLane.ts";
import { makePlansOn } from "./goalPlans.ts";
import { stillPlanned, type PhaseResult } from "./phaseTimeline.ts";

/** Says how far every goal is, in one read of them all. `GoalPhases` reads one goal in full. */
export class GoalLanes extends Context.Service<
  GoalLanes,
  { readonly read: Effect.Effect<GoalLanesPage, GroupError> }
>()("weave/orchestration-v2/groups/GoalLanes") {}

const decodeGoals = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: GroupId,
      kind: Schema.String,
      parentId: Schema.NullOr(GroupId),
      status: GoalStatus,
      reportedAt: Schema.NullOr(IsoDateTime),
      checks: Schema.NullOr(Schema.fromJsonString(Schema.Array(GoalCheck))),
      plan: ForwardCompatibleNullable(Schema.fromJsonString(GoalPlan)),
    }),
  ),
);
const decodeLinks = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      goalId: GroupId,
      threadId: ThreadId,
      role: Schema.NullOr(OrchestrationV2DelegateRole),
      runId: Schema.NullOr(RunId),
      endedAt: Schema.NullOr(IsoDateTime),
    }),
  ),
);
const decodeMembers = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      goalId: GroupId,
      joinedAt: IsoDateTime,
      elsewhere: Schema.Number,
      helper: Schema.NullOr(Schema.Number),
      live: Schema.Number,
      endedAt: Schema.NullOr(IsoDateTime),
      status: Schema.NullOr(Schema.String),
      stoppedAt: Schema.NullOr(Schema.String),
    }),
  ),
);
const decodeResults = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      goalId: GroupId,
      arcId: GroupId,
      sequence: Schema.Number,
      at: IsoDateTime,
      runId: Schema.NullOr(RunId),
      threadId: Schema.NullOr(ThreadId),
      startedAt: Schema.NullOr(IsoDateTime),
      completionOf: Schema.NullOr(Schema.Number),
      report: Schema.fromJsonString(GoalEvidenceReport),
    }),
  ),
);

const encodeThreadIds = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(ThreadId)));

export const layer = Layer.effect(
  GoalLanes,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const environmentId = yield* (yield* ServerEnvironmentIdentity).getEnvironmentId;
    const plansOn = yield* makePlansOn;

    const readGroups = sql`
      SELECT group_id AS id, kind, parent_id AS "parentId",
        json_extract(payload_json, '$.status') AS status,
        json_extract(payload_json, '$.reportedAt') AS "reportedAt",
        json_extract(payload_json, '$.checks') AS checks,
        json_extract(payload_json, '$.plan') AS plan
      FROM orchestration_group_projection
    `.pipe(NodeSqliteClient.readOnly, Effect.flatMap(decodeGoals));

    /** Every thread linked to a goal, and its newest turn where that began or went on since. */
    const readLinks = sql`
      SELECT link.group_id AS "goalId", link.thread_id AS "threadId",
        COALESCE(json_extract(thread.payload_json, '$.delegateRole'),
          json_extract(thread.payload_json, '$.delegatedFrom.role')) AS role,
        run.run_id AS "runId", run.completed_at AS "endedAt"
      FROM orchestration_group_membership_projection AS link
      JOIN orchestration_group_projection AS goal
        ON goal.group_id = link.group_id AND goal.kind = 'goal'
      JOIN orchestration_v2_projection_threads AS thread
        ON thread.thread_id = link.thread_id AND thread.deleted_at IS NULL
      LEFT JOIN orchestration_v2_projection_runs AS run ON run.run_id = (
        SELECT newest.run_id FROM orchestration_v2_projection_runs AS newest
        WHERE newest.thread_id = link.thread_id
          AND newest.status NOT IN ('queued', 'rolled_back')
          AND NOT (newest.status = 'cancelled'
            AND json_extract(newest.payload_json, '$.startedAt') IS NULL)
        ORDER BY newest.ordinal DESC LIMIT 1
      ) AND (run.completed_at IS NULL
        OR run.completed_at > json_extract(link.payload_json, '$.createdAt'))
      WHERE link.thread_environment_id = ${environmentId}
        AND json_extract(link.payload_json, '$.relation') = 'member'
        AND json_extract(goal.payload_json, '$.status') IS NOT 'dropped'
    `.pipe(NodeSqliteClient.readOnly, Effect.flatMap(decodeLinks));

    /** Every member with its newest turn, for whether the user stopped the goal. */
    const readMembers = sql`
      SELECT link.group_id AS "goalId", json_extract(link.payload_json, '$.createdAt') AS "joinedAt",
        link.thread_environment_id <> ${environmentId} AS elsewhere,
        json_extract(thread.payload_json, '$.lineage.relationshipToParent') IS 'subagent'
          OR json_extract(thread.payload_json, '$.delegatedFrom') IS NOT NULL AS helper,
        EXISTS (
          SELECT 1 FROM orchestration_v2_projection_runs AS waiting
          WHERE waiting.thread_id = thread.thread_id
            AND waiting.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
            AND json_extract(waiting.payload_json, '$.queueHeld') IS NOT 1
        ) AS live, run.completed_at AS "endedAt", run.status,
        ${userStopTime(sql, "run")} AS "stoppedAt"
      FROM orchestration_group_membership_projection AS link
      LEFT JOIN orchestration_v2_projection_threads AS thread
        ON thread.thread_id = link.thread_id AND link.thread_environment_id = ${environmentId}
      LEFT JOIN orchestration_v2_projection_runs AS run ON run.run_id = (
        SELECT newest.run_id FROM orchestration_v2_projection_runs AS newest
        WHERE newest.thread_id = thread.thread_id AND newest.status NOT IN ('queued', 'rolled_back')
        ORDER BY newest.ordinal DESC LIMIT 1
      )
      WHERE json_extract(link.payload_json, '$.relation') = 'member'
        AND thread.deleted_at IS NULL AND thread.archived_at IS NULL
    `.pipe(NodeSqliteClient.readOnly, Effect.flatMap(decodeMembers));

    /** What agents reported on goals that are still open, oldest first. */
    const readResults = sql`
      SELECT goal.group_id AS "goalId", history.initiative_id AS "arcId", event.sequence,
        event.occurred_at AS "at", run.run_id AS "runId",
        run.thread_id AS "threadId",
        COALESCE(json_extract(run.payload_json, '$.startedAt'), run.requested_at) AS "startedAt",
        json_extract(event.payload_json, '$.evidence.completionSequence') AS "completionOf",
        json_extract(event.payload_json, '$.evidence.report') AS report
      FROM orchestration_initiative_history AS history
      JOIN orchestration_group_events AS event ON event.sequence = history.sequence
      JOIN orchestration_group_projection AS goal
        ON goal.group_id = json_extract(event.payload_json, '$.evidence.goalId')
      LEFT JOIN orchestration_v2_projection_runs AS run
        ON run.run_id = json_extract(event.payload_json, '$.recordingTurn.runId')
      WHERE history.changes_json = '[]'
        AND COALESCE(json_extract(goal.payload_json, '$.status'), '') NOT IN ('done', 'dropped')
      ORDER BY history.sequence
    `.pipe(NodeSqliteClient.readOnly, Effect.flatMap(decodeResults));

    /** When each goal was opened again after it was done. */
    const readReopened = sql<{ readonly goalId: GroupId; readonly sequence: number }>`
      SELECT json_extract(change.value, '$.after.id') AS "goalId", history.sequence
      FROM orchestration_initiative_history AS history, json_each(history.changes_json) AS change
      WHERE instr(history.changes_json, '"status":"done"') > 0
        AND json_extract(change.value, '$.before.status') = 'done'
        AND json_extract(change.value, '$.after.status') IS NOT 'done'
    `.pipe(NodeSqliteClient.readOnly);

    /**
     * The thread that each of these helps, however many helpers are between them. A fork is a thread
     * of its own, so the walk ends there and not at the thread it was forked from.
     */
    const readTops = Effect.fnUntraced(function* (threadIds: ReadonlySet<ThreadId>) {
      return yield* sql<{ readonly id: ThreadId; readonly top: ThreadId }>`
        WITH RECURSIVE up(id, at) AS (
          SELECT value, value FROM json_each(${yield* encodeThreadIds([...threadIds])})
          UNION
          SELECT up.id, json_extract(thread.payload_json, '$.lineage.parentThreadId')
          FROM up JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = up.at
          WHERE json_extract(thread.payload_json, '$.lineage.relationshipToParent') = 'subagent'
        )
        SELECT up.id, up.at AS top
        FROM up JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = up.at
        WHERE thread.deleted_at IS NULL
          AND json_extract(thread.payload_json, '$.lineage.relationshipToParent') IS NOT 'subagent'
      `.pipe(NodeSqliteClient.readOnly);
    });

    const store = GoalLanes.of({
      read: Effect.gen(function* () {
        const [groups, links, members, results] = yield* Effect.all([
          readGroups,
          readLinks,
          readMembers,
          readResults,
        ]);
        const membersOf = Map.groupBy(members, ({ goalId }) => goalId);
        const showPlans = yield* plansOn;
        const byId = new Map(groups.map((group) => [group.id, group]));
        const arcOf = (goal: (typeof groups)[number]) => {
          let at: (typeof groups)[number] | undefined = goal;
          while (at?.kind === "goal") at = at.parentId ? byId.get(at.parentId) : undefined;
          return at?.id;
        };
        const reopened = results.some(({ completionOf }) => completionOf !== null)
          ? Map.groupBy(yield* readReopened, ({ goalId }) => goalId)
          : new Map<GroupId, { readonly sequence: number }[]>();
        const tops = new Map(
          (yield* readTops(
            new Set([...links, ...results].flatMap(({ threadId }) => threadId ?? [])),
          )).map(({ id, top }) => [id, top]),
        );
        const linksOf = Map.groupBy(links, ({ goalId }) => goalId);
        const resultsOf = Map.groupBy(results, ({ goalId }) => goalId);
        const openGoals = Map.groupBy(
          links.filter(({ goalId }) => byId.get(goalId)?.status !== "done"),
          ({ threadId }) => threadId,
        );
        return {
          goals: groups
            .filter(({ kind, status }) => kind === "goal" && status !== "dropped")
            .map((goal) => {
              const arc = arcOf(goal);
              // A goal's page tells only what its present arc knows, and the two must agree.
              const everywhere = resultsOf.get(goal.id) ?? [];
              const told = everywhere.filter(({ arcId }) => arcId === arc);
              const linked = linksOf.get(goal.id) ?? [];
              const stoppedAt = goalStoppedAt(
                { status: goal.status, ...(goal.reportedAt && { reportedAt: goal.reportedAt }) },
                (membersOf.get(goal.id) ?? []).map((member) => ({
                  ...member,
                  helper: member.helper === 1,
                  elsewhere: member.elsewhere === 1,
                  live: member.live === 1,
                  status: member.status ?? undefined,
                  stoppedAt: member.stoppedAt || null,
                })),
              );
              const phaseResult = ({
                completionOf,
                sequence,
                at,
                runId,
                startedAt,
                report,
              }: (typeof results)[number]): PhaseResult => ({
                sequence,
                at,
                runId,
                startedAt,
                report,
                thread: null,
                completion: completionOf !== null,
                outdated:
                  completionOf !== null &&
                  (reopened.get(goal.id) ?? []).some(
                    (again) => again.sequence > completionOf && again.sequence < sequence,
                  ),
              });
              const planned =
                showPlans && goal.plan !== null && goal.status !== "done"
                  ? stillPlanned(goal.plan, everywhere.map(phaseResult))
                  : [];
              return {
                goalId: goal.id,
                ...(planned.length === 0 ? {} : { planned }),
                ...goalLane({
                  status: goal.status,
                  checks: goal.checks ?? [],
                  runs: linked.flatMap(({ runId, threadId, role, endedAt }): LaneRun[] =>
                    runId === null || goal.status === "done"
                      ? []
                      : [
                          {
                            id: runId,
                            threadId,
                            role,
                            endedAt,
                            shared: (openGoals.get(threadId)?.length ?? 0) > 1,
                          },
                        ],
                  ),
                  results: told.map(phaseResult),
                }),
                roots: [
                  ...new Set(
                    [...linked, ...told].flatMap(({ threadId }) =>
                      threadId === null ? [] : (tops.get(threadId) ?? []),
                    ),
                  ),
                ],
                ...(stoppedAt === null ? {} : { stoppedAt }),
              };
            }),
        };
      }).pipe(
        Effect.mapError((cause) => new GroupError({ reason: "storage", cause })),
        Effect.withSpan("GoalLanes.read"),
      ),
    });
    const failed = (cause: unknown) => new GroupError({ reason: "storage", cause });
    return makeStoreReads(sql, failed).declareStore(store, { forServer: ["read"] });
  }),
);
