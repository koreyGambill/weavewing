import {
  GoalCheck,
  GoalEvidence,
  GoalEvidenceReport,
  GoalKeepChecking,
  Group,
  GroupError,
  GroupHistoryActor,
  GroupHistoryChange,
  GroupHistoryRecordingTurn,
  GroupOpenGoals,
  GroupId,
  GroupMembership,
  type GroupMembershipActor,
  GroupMembershipId,
  GroupProjection,
  GroupTrackerLinkId,
  IsoDateTime,
  isCompletionReportKind,
  isDelegatedAppThread,
  NonNegativeInt,
  OpenGoalReview,
  OrchestrationV2AppThread,
  PositiveInt,
  type CommandId,
  type EnvironmentId,
  type GoalCompletionRef,
  type GroupHistoryInput,
  type GroupSearchInput,
  MAX_GROUP_SEARCH_HITS,
  type GroupThreadSource,
  type OrchestrationV2DomainEvent,
  RunId,
  ScopedThreadRef,
  type ThreadId,
} from "@weave/contracts";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import { searchExcerpt, searchLine } from "@weave/shared/searchExcerpt";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type * as SqlClient from "effect/sql/SqlClient";
import { presentedShellRunId } from "../presentedRunSql.ts";
import { isCursorKnown, isGapComplete } from "../resumeCursor.ts";
import { GroupDecision, type GroupThreadAccess } from "./GroupDecision.ts";
import { GoalReviewEntry, type GOAL_REVIEW_EVENT } from "./goalReviews.ts";
import {
  checkingChange,
  GoalCheckingEntry,
  GOAL_CHECKING_EVENT,
  isShownChange,
  CheckingNews,
  plainLine,
  type CheckingStep,
} from "./keepChecking.ts";
import { numberedFindings, type PhaseResult } from "./phaseTimeline.ts";
import { countMove } from "../../profiles/moves.ts";
import type { HelperActivity, InventoryGoal } from "./goalCurationContext.ts";

const readSnapshot = Schema.decodeUnknownEffect(
  Schema.Struct({
    sequence: NonNegativeInt,
    groups: Schema.fromJsonString(Schema.Array(Group)),
    memberships: Schema.fromJsonString(Schema.Array(GroupMembership)),
  }),
);

const GroupChange = Schema.Struct({
  groups: Schema.Array(Group),
  memberships: Schema.Array(GroupMembership),
  deletedGroupIds: Schema.Array(GroupId),
  deletedMembershipIds: Schema.Array(GroupMembershipId),
  deletedTrackerLinkIds: Schema.Array(GroupTrackerLinkId),
});
type GroupChange = typeof GroupChange.Type;

const encodeActor = Schema.encodeEffect(Schema.fromJsonString(GroupHistoryActor));
const encodeHistory = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(GroupHistoryChange)));
const decodeHistory = Schema.decodeUnknownEffect(
  Schema.Struct({
    sequence: NonNegativeInt,
    occurredAt: IsoDateTime,
    actor: Schema.fromJsonString(GroupHistoryActor),
    recordingTurn: Schema.optionalKey(Schema.fromJsonString(GroupHistoryRecordingTurn)),
    changes: Schema.fromJsonString(Schema.Array(GroupHistoryChange)),
    check: Schema.optionalKey(Schema.fromJsonString(GoalCheck)),
    evidence: Schema.optionalKey(Schema.fromJsonString(GoalEvidence)),
    correctedBySequence: Schema.optionalKey(Schema.NullOr(PositiveInt)),
  }),
);
const isRecordingTurn = Schema.is(GroupHistoryRecordingTurn);
const decodeOpenGoals = Schema.decodeUnknownEffect(Schema.fromJsonString(GroupOpenGoals));

const encodeIds = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));
const encodeChange = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      ...GroupChange.fields,
      evidence: Schema.optionalKey(GoalEvidence),
      review: Schema.optionalKey(GoalReviewEntry),
      checking: Schema.optionalKey(GoalCheckingEntry),
      recordingTurn: Schema.optionalKey(GroupHistoryRecordingTurn),
      checkReporting: Schema.optionalKey(Schema.String),
    }),
  ),
);
const encodeGroup = Schema.encodeEffect(Schema.fromJsonString(Group));
const encodeOpenReviews = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(OpenGoalReview)));
const encodeKeepChecking = Schema.encodeEffect(Schema.fromJsonString(GoalKeepChecking));
const decodeGoal = Schema.decodeUnknownEffect(Schema.fromJsonString(Group));
const encodeMembership = Schema.encodeEffect(Schema.fromJsonString(GroupMembership));

export const readGoal = Effect.fn("GroupStore.readGoal")(function* (
  sql: SqlClient.SqlClient,
  goalId: GroupId,
) {
  const [row] = yield* sql<{ payload_json: string }>`
    SELECT payload_json FROM orchestration_group_projection
    WHERE group_id = ${goalId} AND kind = 'goal'
  `.pipe(NodeSqliteClient.readOnly);
  return row ? yield* decodeGoal(row.payload_json) : undefined;
});

/** Read one consistent snapshot. A thread filter includes only its groups and memberships. */
export const readGroupProjection = Effect.fn("GroupStore.readProjection")(function* (
  sql: SqlClient.SqlClient,
  thread?: ScopedThreadRef,
  includeAncestors = false,
) {
  const memberFilter =
    thread === undefined
      ? sql`1`
      : sql`thread_id = ${thread.threadId} AND thread_environment_id = ${thread.environmentId}`;
  const groupFilter =
    thread === undefined
      ? sql`1`
      : includeAncestors
        ? sql`group_id IN (
          WITH RECURSIVE ancestors(group_id) AS (
            SELECT group_id FROM orchestration_group_membership_projection WHERE ${memberFilter}
            UNION
            SELECT json_extract(groups.payload_json, '$.parentId')
            FROM ancestors JOIN orchestration_group_projection AS groups USING (group_id)
            WHERE json_extract(groups.payload_json, '$.parentId') IS NOT NULL
          )
          SELECT group_id FROM ancestors
        )`
        : sql`group_id IN (
          SELECT group_id FROM orchestration_group_membership_projection WHERE ${memberFilter}
        )`;
  const [snapshot] = yield* sql`
    SELECT
      COALESCE((SELECT MAX(sequence) FROM orchestration_group_events), 0) AS sequence,
      (SELECT json_group_array(json(payload_json) ORDER BY rowid) FROM orchestration_group_projection
        WHERE ${groupFilter}) AS groups,
      (SELECT json_group_array(json(payload_json) ORDER BY rowid) FROM orchestration_group_membership_projection
        WHERE ${memberFilter}) AS memberships
  `.pipe(NodeSqliteClient.readOnly);
  return yield* readSnapshot(snapshot);
});

/** Beyond this many events the full list costs less than working out what changed. */
const MAX_CHANGE_EVENTS = 1_000;

const readChangeRow = Schema.decodeUnknownEffect(
  Schema.Struct({
    sequence: NonNegativeInt,
    events: NonNegativeInt,
    recreated: Schema.Int,
    groups: Schema.fromJsonString(Schema.Array(Group)),
    memberships: Schema.fromJsonString(Schema.Array(GroupMembership)),
    removedGroupIds: Schema.fromJsonString(Schema.Array(GroupId)),
    removedMembershipIds: Schema.fromJsonString(Schema.Array(GroupMembershipId)),
  }),
);

/** How far the events go, and whether a client at `afterSequence` can get along with changes. */
export const readGroupCursor = Effect.fn("GroupStore.readCursor")(function* (
  sql: SqlClient.SqlClient,
  afterSequence: number,
) {
  const [row] = yield* sql<{ readonly through: number; readonly events: number }>`
    SELECT COALESCE(MAX(sequence), 0) AS through,
      (SELECT COUNT(*) FROM orchestration_group_events WHERE sequence > ${afterSequence}) AS events
    FROM orchestration_group_events
  `.pipe(NodeSqliteClient.readOnly);
  const { through, events } = row!;
  return { through, canContinue: canContinue(afterSequence, through, events) };
});

const canContinue = (afterSequence: number, through: number, events: number) =>
  events <= MAX_CHANGE_EVENTS &&
  isCursorKnown(afterSequence, through) &&
  isGapComplete(afterSequence, through, events);

/**
 * The rows that the events after `afterSequence` name, as they are now, or null when only the full
 * list will do. Evidence, a review and a daily check change a goal that their event names apart.
 */
export const readGroupChanges = Effect.fn("GroupStore.readChanges")(function* (
  sql: SqlClient.SqlClient,
  afterSequence: number,
) {
  const [found] = yield* sql`
    WITH missed AS MATERIALIZED (
      SELECT payload_json AS payload FROM orchestration_group_events
      WHERE sequence > ${afterSequence} ORDER BY sequence LIMIT ${MAX_CHANGE_EVENTS + 1}
    ), changed_groups(id) AS MATERIALIZED (
      SELECT json_extract(value, '$.id') FROM missed, json_each(payload, '$.groups')
      UNION SELECT value FROM missed, json_each(payload, '$.deletedGroupIds')
      UNION SELECT json_extract(payload, '$.evidence.goalId') FROM missed
      UNION SELECT json_extract(payload, '$.review.goalId') FROM missed
      UNION SELECT json_extract(payload, '$.checking.goalId') FROM missed
    ), changed_memberships(id) AS MATERIALIZED (
      SELECT json_extract(value, '$.id') FROM missed, json_each(payload, '$.memberships')
      UNION SELECT value FROM missed, json_each(payload, '$.deletedMembershipIds')
    )
    SELECT
      COALESCE((SELECT MAX(sequence) FROM orchestration_group_events), 0) AS sequence,
      (SELECT COUNT(*) FROM missed) AS events,
      -- Deleted and created again under the same id: it stands elsewhere now than in the client's list.
      EXISTS (SELECT 1 FROM missed, json_each(payload, '$.deletedGroupIds') AS deleted
        JOIN orchestration_group_projection ON group_id = deleted.value) AS recreated,
      (SELECT json_group_array(json(payload_json) ORDER BY rowid) FROM orchestration_group_projection
        WHERE group_id IN (SELECT id FROM changed_groups)) AS groups,
      (SELECT json_group_array(json(payload_json) ORDER BY rowid) FROM orchestration_group_membership_projection
        WHERE membership_id IN (SELECT id FROM changed_memberships)) AS memberships,
      (SELECT json_group_array(id) FROM changed_groups
        WHERE id IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM orchestration_group_projection WHERE group_id = id)) AS "removedGroupIds",
      (SELECT json_group_array(id) FROM changed_memberships
        WHERE id IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM orchestration_group_membership_projection
          WHERE membership_id = id)) AS "removedMembershipIds"
  `.pipe(NodeSqliteClient.readOnly);
  const { events, recreated, ...changes } = yield* readChangeRow(found);
  if (recreated !== 0 || !canContinue(afterSequence, changes.sequence, events)) return null;
  return { kind: "changes" as const, afterSequence, ...changes };
});

const matchesCompletion = (sql: SqlClient.SqlClient, ref: GoalCompletionRef) => sql`
  json_extract(event.payload_json, '$.evidence.goalId') = ${ref.goalId}
  AND json_extract(event.payload_json, '$.evidence.completionSequence') = ${ref.completionSequence}
`;

const correctionSequence = (sql: SqlClient.SqlClient) => sql`(
  SELECT later.sequence
  FROM orchestration_initiative_history AS later
  JOIN orchestration_group_events AS correction ON correction.sequence = later.sequence
  WHERE later.initiative_id = history.initiative_id AND later.sequence > history.sequence AND later.changes_json = '[]'
    AND json_extract(correction.payload_json, '$.evidence.report.correctsSequence') = history.sequence
  LIMIT 1
)`;

const readCheckHistoryRows = (
  sql: SqlClient.SqlClient,
  input: GroupHistoryInput,
  { goalId, checkId }: NonNullable<GroupHistoryInput["checkFor"]>,
  limit: number,
) =>
  sql`
    WITH RECURSIVE ancestors(id, kind, parentId) AS (
      SELECT group_id, json_extract(payload_json, '$.kind'), json_extract(payload_json, '$.parentId')
      FROM orchestration_group_projection
      WHERE group_id = ${goalId} AND json_extract(payload_json, '$.kind') = 'goal'
      UNION
      SELECT groups.group_id, json_extract(groups.payload_json, '$.kind'),
        json_extract(groups.payload_json, '$.parentId')
      FROM ancestors JOIN orchestration_group_projection AS groups ON groups.group_id = ancestors.parentId
    ), versions AS (
      SELECT DISTINCT history.sequence, recorded.value AS version
      FROM orchestration_initiative_history AS history,
        json_each(history.changes_json) AS change,
        json_each(change.value, '$.after.checks') AS recorded
      WHERE EXISTS (SELECT 1 FROM ancestors WHERE id = ${input.initiativeId} AND kind = 'initiative')
        ${input.beforeSequence === undefined ? sql`` : sql`AND history.sequence < ${input.beforeSequence}`}
        AND json_extract(change.value, '$.entity') = 'group'
        AND json_extract(change.value, '$.after.id') = ${goalId}
        AND json_extract(recorded.value, '$.id') = ${checkId}
        AND (json_type(change.value, '$.before') <> 'null' OR json_extract(recorded.value, '$.version') = 1)
        AND NOT EXISTS (
          SELECT 1 FROM json_each(change.value, '$.before.checks') AS previous
          WHERE json_extract(previous.value, '$.id') = ${checkId}
            AND json_extract(previous.value, '$.version') = json_extract(recorded.value, '$.version')
        )
      ORDER BY history.sequence DESC LIMIT ${limit}
    )
    SELECT event.sequence, event.occurred_at AS "occurredAt", event.actor_json AS actor,
      json_extract(event.payload_json, '$.recordingTurn') AS "recordingTurn",
      versions.version AS "check", '[]' AS changes
    FROM versions JOIN orchestration_group_events AS event ON event.sequence = versions.sequence
    ORDER BY versions.sequence DESC
  `.pipe(NodeSqliteClient.readOnly);

const REPORTS_LIMIT = 100;
const REPORTS_DAYS = 90;
const readNewestReports = (sql: SqlClient.SqlClient, arcId: GroupId, since: string) =>
  sql`
    WITH reports AS MATERIALIZED (
      SELECT event.sequence, event.occurred_at, event.actor_json,
        json_extract(event.payload_json, '$.evidence') AS evidence
      FROM orchestration_initiative_history AS history
      JOIN orchestration_group_events AS event ON event.sequence = history.sequence
      WHERE history.initiative_id = ${arcId} AND history.changes_json = '[]'
        AND event.occurred_at > ${since}
        AND json_type(event.payload_json, '$.evidence.report') = 'object'
    )
    SELECT max(sequence) AS sequence, occurred_at AS "occurredAt", actor_json AS actor,
      NULL AS "recordingTurn", '[]' AS changes,
      json_remove(
        json_set(evidence, '$.report.summary',
          rtrim(substr(evidence ->> '$.report.summary', 1, 1000), ' ' || char(9, 10, 13))),
        '$.report.name', '$.report.revision', '$.report.destination', '$.report.url',
        '$.report.findings', '$.report.fixes', '$.report.rechecked', '$.report.files',
        '$.report.correctsSequence') AS evidence
    FROM reports
    WHERE sequence NOT IN (
      SELECT evidence ->> '$.report.correctsSequence' FROM reports
      WHERE evidence ->> '$.report.correctsSequence' IS NOT NULL
    )
    GROUP BY evidence ->> '$.goalId', evidence ->> '$.report.kind',
      evidence ->> '$.report.result', lower(evidence ->> '$.report.subject')
    ORDER BY sequence DESC LIMIT ${REPORTS_LIMIT + 1}
  `.pipe(NodeSqliteClient.readOnly);

/** Read the newest changes first, including after the initiative itself has been deleted. */
export const readGroupHistory = Effect.fn("GroupStore.readHistory")(function* (
  sql: SqlClient.SqlClient,
  input: GroupHistoryInput,
) {
  const oldest = DateTime.formatIso(DateTime.subtract(yield* DateTime.now, { days: REPORTS_DAYS }));
  const reportsSince =
    input.reportsSince && (input.reportsSince > oldest ? input.reportsSince : oldest);
  const limit = reportsSince === undefined ? (input.limit ?? 30) : REPORTS_LIMIT;
  const rows = yield* reportsSince !== undefined
    ? readNewestReports(sql, input.initiativeId, reportsSince)
    : input.checkFor !== undefined && input.evidenceFor === undefined
      ? readCheckHistoryRows(sql, input, input.checkFor, limit + 1)
      : sql`
    SELECT event.sequence, event.occurred_at AS "occurredAt", event.actor_json AS actor,
      json_extract(event.payload_json, '$.recordingTurn') AS "recordingTurn",
      history.changes_json AS changes
      ${input.evidenceFor === undefined ? sql`` : sql`, json_extract(event.payload_json, '$.evidence') AS evidence, ${correctionSequence(sql)} AS correctedBySequence`}
    FROM orchestration_initiative_history AS history
    JOIN orchestration_group_events AS event ON event.sequence = history.sequence
    WHERE history.initiative_id = ${input.initiativeId}
      ${input.beforeSequence === undefined ? sql`` : sql`AND history.sequence < ${input.beforeSequence}`}
      ${
        input.evidenceFor === undefined
          ? sql`AND history.changes_json <> '[]'`
          : sql`AND history.changes_json = '[]' AND ${matchesCompletion(sql, input.evidenceFor)}`
      }
    ORDER BY history.sequence DESC LIMIT ${limit + 1}
  `.pipe(NodeSqliteClient.readOnly);
  const entries = yield* Effect.forEach(rows.slice(0, limit), ({ recordingTurn, ...row }) =>
    decodeHistory(recordingTurn === null ? row : { ...row, recordingTurn }),
  );
  return {
    ...(input.evidenceFor === undefined ? {} : { evidenceFor: input.evidenceFor }),
    ...(reportsSince === undefined ? {} : { reportsSince }),
    entries,
    nextBeforeSequence: rows.length > limit ? (entries.at(-1)?.sequence ?? null) : null,
  };
});

const decodeFoundReport = Schema.decodeUnknownEffect(Schema.fromJsonString(GoalEvidenceReport));

/**
 * The newest report on each goal that holds the text, unless a later one corrected it. The events
 * are read once: goals are few, and an index of every report would cost each write.
 */
export const searchGoalEvidence = Effect.fn("GroupStore.searchGoalEvidence")(function* (
  sql: SqlClient.SqlClient,
  { query }: GroupSearchInput,
  /** Reports already logged as unreadable; a search runs too often to repeat them. */
  loggedUnreadable: Set<number>,
) {
  const text = query.toLowerCase();
  const pattern = `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
  const rows = yield* sql<{
    readonly goalId: string;
    readonly report: string;
    readonly newest: number;
  }>`
    WITH evidence AS MATERIALIZED (
      SELECT sequence, json_extract(payload_json, '$.evidence.goalId') AS goal_id,
        json_extract(payload_json, '$.evidence.report') AS report
      FROM orchestration_group_events
      WHERE json_type(payload_json, '$.evidence.report') = 'object'
    )
    SELECT goal_id AS "goalId", report, max(sequence) AS newest FROM evidence
    WHERE lower(coalesce(report ->> 'summary', '') || char(10) || coalesce(report ->> 'subject', '')
        || char(10) || coalesce(report ->> 'name', '') || char(10) || coalesce(report ->> 'revision', '')
        || char(10) || coalesce(report ->> 'destination', '') || char(10) || coalesce(report ->> 'url', '')) LIKE ${pattern} ESCAPE '\\'
      AND sequence NOT IN (
        SELECT report ->> 'correctsSequence' FROM evidence
        WHERE report ->> 'correctsSequence' IS NOT NULL
      )
      AND goal_id IN (SELECT group_id FROM orchestration_group_projection WHERE kind = 'goal')
    GROUP BY goal_id ORDER BY newest DESC LIMIT ${MAX_GROUP_SEARCH_HITS}
  `.pipe(NodeSqliteClient.readOnly);
  const hits = yield* Effect.forEach(rows, ({ goalId, report, newest }) =>
    decodeFoundReport(report).pipe(
      Effect.map((found) => [{ goalId: GroupId.make(goalId), line: evidenceLine(found, text) }]),
      Effect.catch(() => {
        if (loggedUnreadable.has(newest)) return Effect.succeed([]);
        loggedUnreadable.add(newest);
        return Effect.logWarning("Search skips an unreadable evidence report", {
          goalId,
          sequence: newest,
        }).pipe(Effect.as([]));
      }),
    ),
  );
  return hits.flat();
});

/** What was found, first the part that holds the text, so a cut end still shows it. */
function evidenceLine(report: GoalEvidenceReport, text: string) {
  const has = (value: string | undefined) => value?.toLowerCase().includes(text) === true;
  const { summary, subject, name, revision, destination, url } = report;
  const words = has(summary)
    ? searchExcerpt(summary, text)
    : has(revision)
      ? `revision ${revision}, ${summary}`
      : `${[subject, name, destination, url].find(has) ?? report.kind}, ${summary}`;
  const line = searchLine(`Evidence: ${words}`);
  return line.length > 240 ? `${line.slice(0, 239).toWellFormed().trimEnd()}…` : line;
}

/**
 * The turn of a local thread's own run, by primary key. Undefined when the run is unknown here or
 * belongs to another thread, so the history falls back to the thread.
 */
export const readRecordingTurn = Effect.fn("GroupStore.readRecordingTurn")(function* (
  sql: SqlClient.SqlClient,
  thread: ScopedThreadRef,
  runId: RunId,
  environmentId: EnvironmentId,
) {
  if (thread.environmentId !== environmentId) return undefined;
  const [run] = yield* sql<{ readonly userMessageId: unknown }>`
    SELECT json_extract(payload_json, '$.userMessageId') AS "userMessageId"
    FROM orchestration_v2_projection_runs
    WHERE run_id = ${runId} AND thread_id = ${thread.threadId}
  `;
  const turn = { runId, userMessageId: run?.userMessageId };
  return isRecordingTurn(turn) ? turn : undefined;
});

/** Validate against the completion snapshot and serialize corrections with the append. */
export const validateGoalEvidence = Effect.fn("GroupStore.validateGoalEvidence")(function* (
  sql: SqlClient.SqlClient,
  initiativeId: GroupId,
  evidence: GoalEvidence,
  environmentId: EnvironmentId,
  results: ReadonlyArray<PhaseResult>,
) {
  const { goalId, completionSequence, report } = evidence;
  if (report.findings?.length && report.kind !== "review" && report.kind !== "test")
    return yield* new GroupError({ reason: "finding-needs-check" });
  if (report.fixes?.length) {
    const known = new Set(numberedFindings(results).map(({ number }) => number));
    if (report.fixes.some(({ finding }) => !known.has(finding)))
      return yield* new GroupError({ reason: "finding-not-found" });
  }
  if (completionSequence === undefined) {
    if (report.correctsSequence !== undefined)
      return yield* new GroupError({ reason: "evidence-conflict" });
    return;
  }
  if (!isCompletionReportKind(report.kind))
    return yield* new GroupError({ reason: "evidence-conflict" });
  const [completion] = yield* sql<{ readonly parentId: GroupId | null }>`
    SELECT json_extract(change.value, '$.after.parentId') AS parentId
    FROM orchestration_initiative_history AS history, json_each(history.changes_json) AS change
    WHERE history.initiative_id = ${initiativeId} AND history.sequence = ${completionSequence}
      AND json_extract(change.value, '$.entity') = 'group'
      AND json_extract(change.value, '$.before.id') = ${goalId}
      AND json_extract(change.value, '$.before.status') IS NOT 'done'
      AND json_extract(change.value, '$.after.id') = ${goalId}
      AND json_extract(change.value, '$.after.kind') = 'goal'
      AND json_extract(change.value, '$.after.status') = 'done'
      AND json_extract(change.value, '$.after.homeProject.environmentId') = ${environmentId}
    LIMIT 1
  `;
  // History includes both sides of a move. Resolve the initiative on the completed side.
  let parentId = completion?.parentId ?? null;
  while (parentId !== null && parentId !== initiativeId) {
    const parents = yield* sql<{ readonly kind: Group["kind"]; readonly parentId: GroupId | null }>`
      SELECT json_extract(parent.value, '$.kind') AS kind,
        json_extract(parent.value, '$.parentId') AS parentId
      FROM orchestration_group_events AS event, json_each(event.payload_json, '$.groups') AS parent
      WHERE event.sequence <= ${completionSequence}
        AND json_extract(parent.value, '$.id') = ${parentId}
      ORDER BY event.sequence DESC LIMIT 1
    `;
    const [parent] = parents;
    if (parent?.kind === "initiative") break;
    parentId = parent?.parentId ?? null;
  }
  if (parentId !== initiativeId) return yield* new GroupError({ reason: "completion-not-found" });

  const { correctsSequence } = report;
  if (correctsSequence === undefined) return;
  const [prior] = yield* sql`
    SELECT 1
    FROM orchestration_initiative_history AS history
    JOIN orchestration_group_events AS event ON event.sequence = history.sequence
    WHERE history.initiative_id = ${initiativeId}
      AND history.sequence = ${correctsSequence}
      AND ${matchesCompletion(sql, { goalId, completionSequence })}
      AND ${correctionSequence(sql)} IS NULL
  `;
  if (prior === undefined) return yield* new GroupError({ reason: "evidence-conflict" });
});

const decodeArc = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: GroupId,
      lead: Schema.NullOr(Schema.fromJsonString(ScopedThreadRef)),
    }),
  ),
);
/** The arc a goal is in, through any goals above it. */
export const readGoalArc = Effect.fn("GroupStore.readGoalArc")(function* (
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

const decodePhaseResults = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      sequence: Schema.Number,
      at: IsoDateTime,
      actor: Schema.fromJsonString(GroupHistoryActor),
      runId: Schema.NullOr(RunId),
      startedAt: Schema.NullOr(IsoDateTime),
      completion: Schema.BooleanFromBit,
      outdated: Schema.BooleanFromBit,
      report: Schema.fromJsonString(GoalEvidenceReport),
    }),
  ),
);

/** What agents reported about their phases of a goal, oldest first. */
export const readPhaseResults = Effect.fn("GroupStore.readPhaseResults")(function* (
  sql: SqlClient.SqlClient,
  /** Null reads what was reported in every arc the goal was in. */
  arcId: GroupId | null,
  goalId: GroupId,
) {
  // Read once: looking for it again for every report took a second on a long history.
  const rows = yield* sql`
    WITH reopened AS MATERIALIZED (
      SELECT since.sequence
      FROM orchestration_initiative_history AS since, json_each(since.changes_json) AS change
      WHERE ${arcId === null ? sql`1` : sql`since.initiative_id = ${arcId}`} AND instr(since.changes_json, ${goalId}) > 0
        AND json_extract(change.value, '$.after.id') = ${goalId}
        AND json_extract(change.value, '$.before.status') = 'done'
        AND json_extract(change.value, '$.after.status') IS NOT 'done'
    )
    SELECT event.sequence, event.occurred_at AS "at", event.actor_json AS actor,
      json_extract(event.payload_json, '$.recordingTurn.runId') AS "runId",
      COALESCE(json_extract(run.payload_json, '$.startedAt'), run.requested_at) AS "startedAt",
      json_extract(event.payload_json, '$.evidence.completionSequence') IS NOT NULL AS completion,
      EXISTS (
        SELECT 1 FROM reopened WHERE reopened.sequence < history.sequence
          AND reopened.sequence > json_extract(event.payload_json, '$.evidence.completionSequence')
      ) AS outdated,
      json_extract(event.payload_json, '$.evidence.report') AS report
    FROM orchestration_initiative_history AS history
    JOIN orchestration_group_events AS event ON event.sequence = history.sequence
    LEFT JOIN orchestration_v2_projection_runs AS run
      ON run.run_id = json_extract(event.payload_json, '$.recordingTurn.runId')
    WHERE ${arcId === null ? sql`1` : sql`history.initiative_id = ${arcId}`}
      AND history.changes_json = '[]'
      AND json_extract(event.payload_json, '$.evidence.goalId') = ${goalId}
    ORDER BY history.sequence
  `.pipe(NodeSqliteClient.readOnly);
  return (yield* decodePhaseResults(rows)).map(({ actor, ...result }): PhaseResult => ({
    ...result,
    thread:
      actor.kind === "thread"
        ? { environmentId: actor.environmentId, threadId: actor.threadId }
        : null,
  }));
});

/** The highest finding number a goal ever gave, also in arcs it was in before. */
export const readHighestFinding = Effect.fn("GroupStore.readHighestFinding")(function* (
  sql: SqlClient.SqlClient,
  goalId: GroupId,
) {
  const [row] = yield* sql<{ readonly highest: number | null }>`
    SELECT MAX(json_extract(finding.value, '$.number')) AS highest
    FROM orchestration_group_events AS event,
      json_each(event.payload_json, '$.evidence.report.findings') AS finding
    WHERE json_extract(event.payload_json, '$.evidence.goalId') = ${goalId}
  `;
  return row?.highest ?? 0;
});

const decodeHelpedGoals = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: GroupId,
      name: Schema.String,
      arcId: GroupId,
      leads: Schema.BooleanFromBit,
    }),
  ),
);

/** The open goals a thread helps with, the one it joined last first, and whether their notes are its job. */
export const readHelpedGoals = Effect.fn("GroupStore.readHelpedGoals")(function* (
  sql: SqlClient.SqlClient,
  thread: ScopedThreadRef,
) {
  const rows = yield* sql`
    WITH RECURSIVE chain(goal_id, name, joined_at, group_id, parent_id, kind, payload_json) AS (
      SELECT goal.group_id, json_extract(goal.payload_json, '$.name'),
        json_extract(membership.payload_json, '$.createdAt'),
        goal.group_id, goal.parent_id, goal.kind, goal.payload_json
      FROM orchestration_group_membership_projection AS membership
      JOIN orchestration_group_projection AS goal ON goal.group_id = membership.group_id
      WHERE membership.thread_id = ${thread.threadId}
        AND membership.thread_environment_id = ${thread.environmentId}
        AND json_extract(membership.payload_json, '$.relation') = 'member'
        AND goal.kind = 'goal'
        AND COALESCE(json_extract(goal.payload_json, '$.status'), 'active')
          NOT IN ('paused', 'done', 'dropped')
      UNION
      SELECT chain.goal_id, chain.name, chain.joined_at,
        parent.group_id, parent.parent_id, parent.kind, parent.payload_json
      FROM chain JOIN orchestration_group_projection AS parent ON parent.group_id = chain.parent_id
      WHERE chain.kind = 'goal'
    )
    SELECT goal_id AS id, name, group_id AS "arcId",
      json_extract(payload_json, '$.leadThread') IS NULL
        OR json_extract(payload_json, '$.leadThread.threadId') IS ${thread.threadId}
        AND json_extract(payload_json, '$.leadThread.environmentId') IS ${thread.environmentId}
        AS leads
    FROM chain
    WHERE kind = 'initiative'
      AND COALESCE(json_extract(payload_json, '$.status'), 'active') NOT IN ('paused', 'done', 'dropped')
    ORDER BY joined_at DESC, goal_id
  `.pipe(NodeSqliteClient.readOnly);
  return yield* decodeHelpedGoals(rows);
});

/** Whether a thread was started to review or test, or by an agent that did not say for what. */
export const mayCheck = Effect.fn("GroupStore.mayCheck")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
) {
  const rows = yield* sql`
    SELECT 1 FROM orchestration_v2_projection_threads
    WHERE thread_id = ${threadId}
      AND (json_extract(payload_json, '$.lineage.relationshipToParent') IS 'subagent'
        OR json_extract(payload_json, '$.delegatedFrom') IS NOT NULL)
      AND COALESCE(json_extract(payload_json, '$.delegateRole'),
        json_extract(payload_json, '$.delegatedFrom.role'), 'review') IN ('review', 'test')
  `.pipe(NodeSqliteClient.readOnly);
  return rows.length > 0;
});

const decodeThreadAccess = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      runtimeMode: OrchestrationV2AppThread.fields.runtimeMode,
      interactionMode: OrchestrationV2AppThread.fields.interactionMode,
      lineage: OrchestrationV2AppThread.fields.lineage,
      linkOrigin: OrchestrationV2AppThread.fields.linkOrigin,
      delegatedFrom: OrchestrationV2AppThread.fields.delegatedFrom,
    }),
  ),
);

/** Read in the commit's transaction, so a mode change cannot slip between the check and the write. */
export const readThreadAccess = Effect.fn("GroupStore.readThreadAccess")(function* (
  sql: SqlClient.SqlClient,
  threadIds: ReadonlyArray<ScopedThreadRef["threadId"]>,
) {
  const rows = yield* sql<{
    readonly thread_id: ScopedThreadRef["threadId"];
    readonly payload_json: string;
  }>`
    SELECT thread_id, payload_json FROM orchestration_v2_projection_threads
    WHERE deleted_at IS NULL
      AND thread_id IN (SELECT value FROM json_each(${yield* encodeIds(threadIds)}))
  `;
  return new Map(
    yield* Effect.forEach(rows, ({ thread_id, payload_json }) =>
      decodeThreadAccess(payload_json).pipe(
        Effect.map((thread): readonly [ScopedThreadRef["threadId"], GroupThreadAccess] => [
          thread_id,
          {
            runtimeMode: thread.runtimeMode,
            interactionMode: thread.interactionMode,
            linked: thread.linkOrigin != null,
            delegated: isDelegatedAppThread(thread),
          },
        ]),
      ),
    ),
  );
});

/** Standalone forks are listed threads. Side chats, archives, and delegated work are not leads. */
export const initiativeLeadPredicate = (sql: SqlClient.SqlClient) => sql`
  json_extract(payload_json, '$.lineage.relationshipToParent') IS NOT 'subagent'
  AND json_extract(payload_json, '$.lineage.sideChat') IS NOT 1
  AND json_extract(payload_json, '$.lineage.contextArchive') IS NULL
  AND json_extract(payload_json, '$.delegatedFrom') IS NULL
`;

/** Indexed lookup of the lead's open goals, subgoals after their parent, and their links. */
export const readOpenGoals = Effect.fn("GroupStore.readOpenGoals")(function* (
  sql: SqlClient.SqlClient,
  lead: ScopedThreadRef,
) {
  const [row] = yield* sql<{ readonly goals: string }>`
    WITH RECURSIVE tree (group_id, payload_json, path) AS (
      SELECT goal.group_id, goal.payload_json,
        printf('%010d %s/%010d %s', json_extract(initiative.payload_json, '$.order'),
          initiative.group_id, json_extract(goal.payload_json, '$.order'), goal.group_id)
      FROM orchestration_group_projection AS initiative
      JOIN orchestration_group_projection AS goal ON goal.parent_id = initiative.group_id
      WHERE initiative.kind = 'initiative'
        AND initiative.lead_thread_id = ${lead.threadId}
        AND initiative.lead_environment_id = ${lead.environmentId}
        AND goal.kind = 'goal'
      UNION ALL
      SELECT child.group_id, child.payload_json,
        tree.path || printf('/%010d %s', json_extract(child.payload_json, '$.order'), child.group_id)
      FROM tree
      JOIN orchestration_group_projection AS child ON child.parent_id = tree.group_id
      WHERE child.kind = 'goal'
    )
    SELECT json_group_array(json_object(
      'goal', json_remove(goal.payload_json, '$.checks', '$.sourceCheckSnapshots'),
      'memberships', json((
        SELECT json_group_array(json(membership.payload_json)
          ORDER BY json_extract(membership.payload_json, '$.order'), membership.membership_id)
        FROM orchestration_group_membership_projection AS membership
        WHERE membership.group_id = goal.group_id
      ))
    ) ORDER BY goal.path) AS goals
    FROM tree AS goal
    WHERE COALESCE(json_extract(goal.payload_json, '$.status'), 'active') NOT IN ('done', 'dropped')
      AND EXISTS (
        SELECT 1 FROM orchestration_v2_projection_threads
        WHERE thread_id = ${lead.threadId}
          AND deleted_at IS NULL
          AND ${initiativeLeadPredicate(sql)}
      )
  `.pipe(NodeSqliteClient.readOnly);
  return yield* decodeOpenGoals(row!.goals);
});

const decodeGoalInventory = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        initiative: Schema.String,
        parent: Schema.NullOr(Schema.Struct({ id: Schema.String, name: Schema.String })),
        goal: Group,
        openChecks: Schema.Struct({
          count: Schema.Number,
          total: Schema.Number,
          latestAt: Schema.NullOr(Schema.String),
        }),
        status: Schema.NullOr(Schema.String),
        lastEdit: Schema.NullOr(
          Schema.fromJsonString(Schema.Struct({ actor: GroupHistoryActor, at: Schema.String })),
        ),
        helpers: Schema.Array(
          Schema.Struct({
            title: Schema.String,
            status: Schema.NullOr(Schema.String),
            requestedAt: Schema.NullOr(Schema.String),
            completedAt: Schema.NullOr(Schema.String),
            pendingSince: Schema.NullOr(Schema.String),
          }),
        ),
      }),
    ),
  ),
);

/**
 * How far back the inventory looks for each goal's latest editor. A goal whose last edit is older
 * than this many initiative changes reads as last edited by the lead.
 */
const HISTORY_SCAN_LIMIT = 500;

function isLead(actor: GroupHistoryActor, lead: ScopedThreadRef): boolean {
  return (
    actor.kind === "thread" &&
    actor.threadId === lead.threadId &&
    actor.environmentId === lead.environmentId
  );
}

/** A history change to a goal's own fields, as opposed to a reorder that only moved it. */
const substantiveGoalChange = (sql: SqlClient.SqlClient) =>
  sql`(${sql.join(
    " OR ",
    false,
  )(
    ["name", "purpose", "notes", "status", "statusReason", "parentId", "confirmed"].map(
      (field) =>
        sql`json_extract(change.value, ${`$.before.${field}`}) IS NOT json_extract(change.value, ${`$.after.${field}`})`,
    ),
  )})`;

/** A run's activity; waiting on someone comes from pending requests and secret or link asks. */
function helperActivity(status: string | null): HelperActivity {
  switch (status) {
    case null:
      return "idle";
    case "completed":
      return "finished";
    case "interrupted":
    case "failed":
    case "cancelled":
    case "rolled_back":
      return "stopped";
    default:
      return "running";
  }
}

/**
 * The lead's open goals in open initiatives, in tree order, with each local helper's presented
 * run and pending requests and the goal's latest substantive editor. Other environments' runs
 * are not in this database, the lead's own runs are not news to it, and a helper that is in
 * another profile is left out.
 */
export const readGoalInventory = Effect.fn("GroupStore.readGoalInventory")(function* (
  sql: SqlClient.SqlClient,
  lead: ScopedThreadRef,
) {
  const [row] = yield* sql<{ readonly goals: string }>`
    WITH RECURSIVE tree (group_id, payload_json, initiative_id, initiative_name, path, checks_suspended) AS (
      SELECT goal.group_id, goal.payload_json, initiative.group_id,
        json_extract(initiative.payload_json, '$.name'),
        printf('%010d %s/%010d %s', json_extract(initiative.payload_json, '$.order'),
          initiative.group_id, json_extract(goal.payload_json, '$.order'), goal.group_id),
        COALESCE(json_extract(initiative.payload_json, '$.status'), 'active') = 'paused'
          OR COALESCE(json_extract(goal.payload_json, '$.status'), 'active') = 'paused'
      FROM orchestration_group_projection AS initiative
      JOIN orchestration_group_projection AS goal ON goal.parent_id = initiative.group_id
      WHERE initiative.kind = 'initiative'
        AND initiative.lead_thread_id = ${lead.threadId}
        AND initiative.lead_environment_id = ${lead.environmentId}
        AND COALESCE(json_extract(initiative.payload_json, '$.status'), 'active')
          NOT IN ('done', 'dropped')
        AND goal.kind = 'goal'
      UNION ALL
      SELECT child.group_id, child.payload_json, tree.initiative_id, tree.initiative_name,
        tree.path || printf('/%010d %s', json_extract(child.payload_json, '$.order'), child.group_id),
        tree.checks_suspended OR COALESCE(json_extract(child.payload_json, '$.status'), 'active')
          IN ('paused', 'done', 'dropped')
          OR COALESCE(json_extract(tree.payload_json, '$.status'), 'active') IN ('done', 'dropped')
      FROM tree
      JOIN orchestration_group_projection AS child ON child.parent_id = tree.group_id
      WHERE child.kind = 'goal'
    )
    SELECT json_group_array(json_object(
      'initiative', goal.initiative_name,
      'parent', CASE WHEN json_extract(goal.payload_json, '$.parentId') = goal.initiative_id
        THEN NULL ELSE json_object(
        'id', json_extract(goal.payload_json, '$.parentId'),
        'name', (
          SELECT json_extract(parent.payload_json, '$.name')
          FROM orchestration_group_projection AS parent
          WHERE parent.group_id = json_extract(goal.payload_json, '$.parentId')
        )
      ) END,
      'goal', json_remove(goal.payload_json, '$.checks', '$.sourceCheckSnapshots'),
      'status', json_extract(goal.payload_json, '$.status'),
      'openChecks', json((
        SELECT json_object(
          'total', COUNT(*),
          'count', COUNT(*) FILTER (WHERE json_extract(step.value, '$.status') IN ('pending', 'running')),
          'latestAt', MAX(json_extract(step.value, '$.recordedAt'))
            FILTER (WHERE json_extract(step.value, '$.status') IN ('pending', 'running'))
        )
        FROM json_each(goal.payload_json, '$.checks') AS step
        WHERE NOT goal.checks_suspended AND json_extract(step.value, '$.withdrawn') = 0
      )),
      'lastEdit', (
        SELECT json_object('actor', json(event.actor_json), 'at', event.occurred_at)
        FROM (
          SELECT sequence, changes_json FROM orchestration_initiative_history
          WHERE initiative_id = goal.initiative_id AND changes_json <> '[]'
          ORDER BY sequence DESC LIMIT ${HISTORY_SCAN_LIMIT}
        ) AS history
        JOIN orchestration_group_events AS event ON event.sequence = history.sequence
        WHERE EXISTS (
          SELECT 1 FROM json_each(history.changes_json) AS change
          WHERE json_extract(change.value, '$.entity') = 'group'
            AND COALESCE(json_extract(change.value, '$.after.id'),
              json_extract(change.value, '$.before.id')) = goal.group_id
            AND (
              json_type(change.value, '$.before') IS NOT 'object'
              OR json_type(change.value, '$.after') IS NOT 'object'
              OR ${substantiveGoalChange(sql)}
            )
        )
        ORDER BY history.sequence DESC LIMIT 1
      ),
      'helpers', json((
        SELECT json_group_array(json_object(
          'title', thread.title,
          'status', run.status,
          'requestedAt', run.requested_at,
          'completedAt', run.completed_at,
          'pendingSince', (
            SELECT MAX(at) FROM (
              SELECT request.created_at AS at
              FROM orchestration_v2_projection_runtime_requests AS request
              WHERE request.thread_id = thread.thread_id AND request.status = 'pending'
              UNION ALL
              SELECT item.updated_at
              FROM orchestration_v2_projection_turn_items AS item
              JOIN orchestration_v2_projection_runs AS live
                ON live.run_id = item.run_id
                AND live.status IN ('preparing', 'starting', 'running', 'waiting')
              WHERE item.thread_id = thread.thread_id
                AND item.type = 'secret_request' AND item.status = 'waiting'
              UNION ALL
              SELECT item.updated_at
              FROM orchestration_v2_projection_turn_items AS item
              WHERE item.thread_id = thread.thread_id
                AND item.type = 'link_request' AND item.status = 'waiting'
            )
          )
        ) ORDER BY json_extract(membership.payload_json, '$.order'), membership.membership_id)
        FROM orchestration_group_membership_projection AS membership
        JOIN orchestration_v2_projection_threads AS thread
          ON thread.thread_id = membership.thread_id AND thread.deleted_at IS NULL
        LEFT JOIN orchestration_v2_projection_runs AS run
          ON run.run_id = ${presentedShellRunId(sql, sql`thread.thread_id`)}
        WHERE membership.group_id = goal.group_id
          AND json_extract(membership.payload_json, '$.relation') = 'member'
          AND membership.thread_environment_id = ${lead.environmentId}
          AND membership.thread_id <> ${lead.threadId}
          AND (NOT EXISTS (SELECT 1 FROM profiles)
            OR json_extract(thread.payload_json, '$.homeProfileId') IS (
              SELECT json_extract(own.payload_json, '$.homeProfileId')
              FROM orchestration_v2_projection_threads AS own
              WHERE own.thread_id = ${lead.threadId}
            ))
      ))
    ) ORDER BY goal.path) AS goals
    FROM tree AS goal
    WHERE COALESCE(json_extract(goal.payload_json, '$.status'), 'active') NOT IN ('done', 'dropped')
      AND EXISTS (
        SELECT 1 FROM orchestration_v2_projection_threads
        WHERE thread_id = ${lead.threadId}
          AND deleted_at IS NULL
          AND ${initiativeLeadPredicate(sql)}
      )
  `.pipe(NodeSqliteClient.readOnly);
  const goals = yield* decodeGoalInventory(row!.goals);
  return goals.map(
    ({ initiative, parent, goal, status, lastEdit, helpers, openChecks }): InventoryGoal => {
      const byLead = lastEdit !== null && isLead(lastEdit.actor, lead);
      return {
        initiative,
        parent,
        hasChecks: openChecks.total > 0,
        openCheckCount: openChecks.count,
        latestOpenCheckAt: openChecks.latestAt,
        outsideEdit: lastEdit === null || byLead ? null : lastEdit.actor.kind,
        leadEditedAt: byLead ? lastEdit.at : null,
        goal: { ...goal, status, reason: goal.statusReason ?? null },
        helpers: helpers.map((helper) => {
          const activity = helper.pendingSince === null ? helperActivity(helper.status) : "waiting";
          return {
            title: helper.title,
            activity,
            at:
              activity === "waiting"
                ? helper.pendingSince
                : activity === "running"
                  ? helper.requestedAt
                  : helper.completedAt,
          };
        }),
      };
    },
  );
});

/** Preflight and commit both require an open goal in the local projection. */
export const requireOpenGoal = Effect.fn("GroupStore.requireOpenGoal")(function* (
  sql: SqlClient.SqlClient,
  goalId: GroupId,
) {
  const rows = yield* sql`
    SELECT 1 FROM orchestration_group_projection
    WHERE group_id = ${goalId} AND kind = 'goal'
      AND COALESCE(json_extract(payload_json, '$.status'), 'active') NOT IN ('done', 'dropped')
  `.pipe(NodeSqliteClient.readOnly);
  if (rows.length === 0) return yield* new GroupError({ reason: "goal-not-open" });
});

/**
 * Fails with `group-not-found` alike for a missing, closed, or non-initiative, non-goal group, and
 * for a goal whose initiative is closed or missing. A finished parent goal does not close its
 * open children; only the initiative at the top does.
 */
export const requireOpenQuestionTarget = Effect.fn("GroupStore.requireOpenQuestionTarget")(
  function* (sql: SqlClient.SqlClient, groupId: GroupId) {
    const chain = yield* sql<{ kind: string | null; closed: number }>`
      WITH RECURSIVE chain(group_id, parent_id, kind, closed, depth) AS (
        SELECT group_id, parent_id, kind,
          COALESCE(json_extract(payload_json, '$.status'), 'active') IN ('done', 'dropped'), 0
        FROM orchestration_group_projection WHERE group_id = ${groupId}
        UNION ALL
        SELECT parent.group_id, parent.parent_id, parent.kind,
          COALESCE(json_extract(parent.payload_json, '$.status'), 'active') IN ('done', 'dropped'),
          chain.depth + 1
        FROM orchestration_group_projection parent
        JOIN chain ON parent.group_id = chain.parent_id
        WHERE chain.depth < 64
      )
      SELECT kind, closed FROM chain ORDER BY depth
    `.pipe(NodeSqliteClient.readOnly);
    const [target] = chain;
    const initiative = chain.find((group) => group.kind === "initiative");
    const open =
      target !== undefined &&
      (target.kind === "initiative" || target.kind === "goal") &&
      !target.closed &&
      initiative !== undefined &&
      !initiative.closed;
    if (!open) return yield* new GroupError({ reason: "group-not-found" });
  },
);

function initiativeHistory(
  before: GroupProjection,
  after: Pick<GroupProjection, "groups" | "memberships">,
  change: GroupChange,
) {
  const previousGroups = new Map(before.groups.map((group) => [group.id, group]));
  const previousMembers = new Map(before.memberships.map((member) => [member.id, member]));
  const nextGroups = new Map(after.groups.map((group) => [group.id, group]));
  const entries: Record<string, GroupHistoryChange[]> = {};
  function addAncestors(
    id: GroupId | undefined,
    groups: ReadonlyMap<GroupId, Group>,
    initiatives: Set<GroupId>,
  ) {
    for (
      let group = id === undefined ? undefined : groups.get(id);
      group !== undefined;
      group = group.parentId === null ? undefined : groups.get(group.parentId)
    ) {
      if (group.kind === "initiative") initiatives.add(group.id);
    }
  }
  function add(entry: GroupHistoryChange) {
    const initiatives = new Set<GroupId>();
    const beforeId = entry.entity === "group" ? entry.before?.id : entry.before?.groupId;
    const afterId = entry.entity === "group" ? entry.after?.id : entry.after?.groupId;
    addAncestors(beforeId, previousGroups, initiatives);
    addAncestors(afterId, nextGroups, initiatives);
    for (const id of initiatives) (entries[id] ??= []).push(entry);
  }
  // Source snapshots and the daily check belong to the goal, not each edit in its local history.
  function localHistory(group: Group | undefined) {
    if (group === undefined) return null;
    const { sourceCheckSnapshots: _snapshots, keepChecking: _keepChecking, ...local } = group;
    return local;
  }
  for (const group of change.groups)
    add({
      entity: "group",
      before: localHistory(previousGroups.get(group.id)),
      after: localHistory(group),
    });
  for (const id of change.deletedGroupIds)
    add({ entity: "group", before: localHistory(previousGroups.get(id)), after: null });
  for (const member of change.memberships)
    add({ entity: "membership", before: previousMembers.get(member.id) ?? null, after: member });
  for (const id of change.deletedMembershipIds)
    add({ entity: "membership", before: previousMembers.get(id)!, after: null });
  return entries;
}

function groupChange(
  before: GroupProjection,
  after: Pick<GroupProjection, "groups" | "memberships">,
): GroupChange {
  const previousGroups = new Set(before.groups);
  const previousMemberships = new Set(before.memberships);
  const groupIds = new Set(after.groups.map((group) => group.id));
  const membershipIds = new Set(after.memberships.map((member) => member.id));
  const nextLinks = new Set(
    after.groups.flatMap((group) => group.trackerLinks.map((link) => link.id)),
  );
  return {
    groups: after.groups.filter((group) => !previousGroups.has(group)),
    memberships: after.memberships.filter((membership) => !previousMemberships.has(membership)),
    deletedGroupIds: before.groups
      .filter((group) => !groupIds.has(group.id))
      .map((group) => group.id),
    deletedMembershipIds: before.memberships
      .filter((member) => !membershipIds.has(member.id))
      .map((member) => member.id),
    deletedTrackerLinkIds: before.groups.flatMap((group) =>
      group.trackerLinks.filter((link) => !nextLinks.has(link.id)).map((link) => link.id),
    ),
  };
}

/** Apply exactly the records named by the event in the same transaction as its append. */
/** A group with everything it sits in, nearest first. */
export function lineage(groups: ReadonlyArray<Group>, id: GroupId) {
  const byId = new Map(groups.map((group) => [group.id, group]));
  const path: Group[] = [];
  for (let group = byId.get(id); group !== undefined;) {
    path.push(group);
    group = group.parentId === null ? undefined : byId.get(group.parentId);
  }
  return path;
}

/** The profile of a group, which is the one its outermost container belongs to. */
export const homeOf = (groups: ReadonlyArray<Group>, id: GroupId) =>
  lineage(groups, id).at(-1)?.homeProfileId;

/** Whether a group that stays now belongs to another profile. */
const movesGroups = (before: ReadonlyArray<Group>, after: ReadonlyArray<Group>) => {
  if (
    !before.some(({ homeProfileId }) => homeProfileId !== undefined) &&
    !after.some(({ homeProfileId }) => homeProfileId !== undefined)
  )
    return false;
  const known = new Set(after.map(({ id }) => id));
  return before.some(({ id }) => known.has(id) && homeOf(before, id) !== homeOf(after, id));
};

const applyChange = Effect.fn("GroupStore.applyChange")(function* (
  sql: SqlClient.SqlClient,
  change: GroupChange,
) {
  // Moves and inserts can reuse a slot vacated elsewhere in the same batch.
  const replacedMembershipIds = [
    ...change.deletedMembershipIds,
    ...change.memberships.map(({ id }) => id),
  ];
  if (replacedMembershipIds.length > 0) {
    yield* sql`DELETE FROM orchestration_group_membership_projection WHERE membership_id IN (
      SELECT value FROM json_each(${yield* encodeIds(replacedMembershipIds)})
    )`;
  }
  if (change.deletedGroupIds.length > 0) {
    yield* sql`DELETE FROM orchestration_group_projection WHERE group_id IN (
      SELECT value FROM json_each(${yield* encodeIds(change.deletedGroupIds)})
    )`;
  }
  for (const group of change.groups) {
    yield* sql`
      INSERT INTO orchestration_group_projection (group_id, payload_json)
      VALUES (${group.id}, ${yield* encodeGroup(group)})
      ON CONFLICT(group_id) DO UPDATE SET payload_json = excluded.payload_json
    `;
  }
  for (const member of change.memberships) {
    yield* sql`
      INSERT INTO orchestration_group_membership_projection
        (membership_id, group_id, thread_id, thread_environment_id, payload_json)
      VALUES
        (${member.id}, ${member.groupId}, ${member.thread.threadId}, ${member.thread.environmentId},
         ${yield* encodeMembership(member)})
    `;
  }
});

/** Commit a durable decision and its projection. The caller provides the transaction. */
export const recordGroupChange = Effect.fn("GroupStore.recordChange")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly type:
      | "groups.dispatched"
      | "groups.imported"
      | "memberships.inherited"
      | "memberships.thread-deleted"
      | "watches.ended"
      | typeof GOAL_REVIEW_EVENT
      | typeof GOAL_CHECKING_EVENT;
    readonly command?: { readonly id: CommandId; readonly requestDigest: string };
    readonly before: GroupProjection;
    readonly after: Pick<GroupProjection, "groups" | "memberships">;
    readonly now: string;
    readonly actor: GroupHistoryActor;
    readonly evidence?: { readonly initiativeId: GroupId; readonly entry: GoalEvidence };
    readonly review?: {
      readonly initiativeId: GroupId;
      readonly entry: GoalReviewEntry;
      readonly open: Group["openReviews"] & {};
    };
    readonly checking?: Omit<CheckingStep, "news"> & {
      readonly goalId: GroupId;
      readonly news?: CheckingNews;
    };
    readonly recordingTurn?: GroupHistoryRecordingTurn;
    readonly checkReporting?: string;
  },
) {
  // Older apps list every change of an arc, so what they cannot read is kept out of that list.
  const apart = input.evidence ?? input.review;
  const { checking } = input;
  const change =
    apart === undefined && checking === undefined
      ? groupChange(input.before, input.after)
      : {
          groups: [],
          memberships: [],
          deletedGroupIds: [],
          deletedMembershipIds: [],
          deletedTrackerLinkIds: [],
        };
  if (
    checking === undefined &&
    input.command === undefined &&
    Object.values(change).every((records) => records.length === 0)
  ) {
    return input.before.sequence;
  }
  const [row] = yield* sql<{ readonly sequence: number }>`
    INSERT INTO orchestration_group_events
      (event_id, event_type, command_id, request_digest, occurred_at, actor_json, payload_json)
    VALUES (${SecureRandom.uuidV4Unsafe()}, ${input.type}, ${input.command?.id ?? null},
      ${input.command?.requestDigest ?? null}, ${input.now}, ${yield* encodeActor(input.actor)},
      ${yield* encodeChange({
        ...change,
        ...(input.evidence === undefined ? {} : { evidence: input.evidence.entry }),
        ...(input.review === undefined ? {} : { review: input.review.entry }),
        ...(checking === undefined
          ? {}
          : {
              checking: {
                goalId: checking.goalId,
                step: checking.step,
                ...(checking.news === undefined ? {} : { news: checking.news }),
                change: checkingChange(
                  input.before.groups.find(({ id }) => id === checking.goalId)?.keepChecking,
                  checking.after,
                ),
              },
            }),
        ...(input.recordingTurn === undefined ? {} : { recordingTurn: input.recordingTurn }),
        ...(input.checkReporting === undefined ? {} : { checkReporting: input.checkReporting }),
      })})
    RETURNING sequence
  `;
  const history =
    apart === undefined
      ? initiativeHistory(input.before, input.after, change)
      : { [apart.initiativeId]: [] };
  for (const [initiativeId, changes] of Object.entries(history)) {
    yield* sql`INSERT INTO orchestration_initiative_history (initiative_id, sequence, changes_json)
      VALUES (${initiativeId}, ${row!.sequence}, ${yield* encodeHistory(changes)})`;
  }
  if (input.review !== undefined)
    yield* sql`UPDATE orchestration_group_projection
      SET payload_json = json_set(payload_json, '$.openReviews',
        json(${yield* encodeOpenReviews(input.review.open)}))
      WHERE group_id = ${input.review.entry.goalId}`;
  else if (checking !== undefined) {
    const { goalId, after } = checking;
    yield* sql`UPDATE orchestration_group_projection
      SET payload_json = ${
        after === null
          ? sql`json_remove(payload_json, '$.keepChecking')`
          : sql`json_set(payload_json, '$.keepChecking', json(${yield* encodeKeepChecking(after)}))`
      }
      WHERE group_id = ${goalId}`;
  } else if (input.evidence === undefined) {
    yield* applyChange(sql, change);
    if (movesGroups(input.before.groups, input.after.groups)) yield* countMove(sql);
  } else
    yield* sql`UPDATE orchestration_group_projection
      SET payload_json = json_set(payload_json, '$.reportedSequence', ${row!.sequence},
        '$.reportedAt', ${input.now})
      WHERE group_id = ${input.evidence.entry.goalId}`;
  return row!.sequence;
});

const groupsAbove = (groups: ReadonlyArray<Group>, group: Group): Group[] => {
  const parent = groups.find(({ id }) => id === group.parentId);
  return parent === undefined ? [] : [parent, ...groupsAbove(groups, parent)];
};

const decodeOwedNews = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      sequence: PositiveInt,
      goalId: GroupId,
      news: Schema.fromJsonString(CheckingNews),
    }),
  ),
);
const toldCommandId = (sequence: number) => `goal-checking-told:${sequence}`;
/** News of daily checks after `sequence` that is not in the Feed yet, oldest first. */
export const readOwedCheckingNews = Effect.fn("GroupStore.readOwedCheckingNews")(function* (
  sql: SqlClient.SqlClient,
  after: number,
) {
  return yield* decodeOwedNews(
    yield* sql`
      SELECT sequence, json_extract(payload_json, '$.checking.goalId') AS "goalId",
        json_extract(payload_json, '$.checking.news') AS news
      FROM orchestration_group_events AS event
      WHERE event_type = ${GOAL_CHECKING_EVENT} AND sequence > ${after}
        AND json_type(payload_json, '$.checking.news') IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM orchestration_group_events
          WHERE command_id = ${toldCommandId(0).slice(0, -1)} || event.sequence
        )
      ORDER BY sequence
    `.pipe(NodeSqliteClient.readOnly),
  );
});

/** Marks that news as told. False when it already was, so call it where the post is stored. */
export const claimCheckingNews = Effect.fn("GroupStore.claimCheckingNews")(function* (
  sql: SqlClient.SqlClient,
  { sequence, goalId }: { readonly sequence: number; readonly goalId: GroupId },
  now: string,
) {
  const claimed = yield* sql`
    INSERT INTO orchestration_group_events
      (event_id, event_type, command_id, occurred_at, actor_json, payload_json)
    VALUES (${SecureRandom.uuidV4Unsafe()}, ${GOAL_CHECKING_EVENT}, ${toldCommandId(sequence)},
      ${now}, '{"kind":"system"}', json_object('checking',
        json_object('goalId', ${goalId}, 'step', 'told', 'change', json_object())))
    ON CONFLICT (command_id) DO NOTHING RETURNING sequence
  `;
  return claimed.length > 0;
});

/** Whether the goal still waits for the look of this thread, in the project the user meant. */
export const isLookAwaited = Effect.fn("GroupStore.isLookAwaited")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
) {
  const awaited = yield* sql`
    SELECT 1 FROM orchestration_v2_projection_threads AS thread
    JOIN orchestration_group_projection AS goal
      ON goal.group_id = json_extract(thread.payload_json, '$.lineage.goalLook.goalId')
    WHERE thread.thread_id = ${threadId}
      AND json_extract(goal.payload_json, '$.status') = 'done'
      AND json_extract(goal.payload_json, '$.keepChecking.pending.id')
        = json_extract(thread.payload_json, '$.lineage.goalLook.lookId')
      AND (json_extract(goal.payload_json, '$.keepChecking.projectPath') IS NULL
        OR json_extract(goal.payload_json, '$.keepChecking.projectPath') = (
          SELECT workspace_root FROM projection_projects WHERE project_id = thread.project_id))
  `;
  return awaited.length > 0;
});

/** Stores one step of a goal's daily check. `committed` is whether clients have to hear of it. */
export const recordCheckingStep = Effect.fn("GroupStore.recordCheckingStep")(function* (
  sql: SqlClient.SqlClient,
  {
    goal,
    step,
    after,
    news,
    ...input
  }: CheckingStep & {
    readonly goal: Group;
  } & Pick<
      Parameters<typeof recordGroupChange>[1],
      "before" | "now" | "actor" | "command" | "recordingTurn"
    >,
) {
  const above = groupsAbove(input.before.groups, goal);
  const sequence = yield* recordGroupChange(sql, {
    ...input,
    type: GOAL_CHECKING_EVENT,
    after: input.before,
    checking: {
      goalId: goal.id,
      step,
      after,
      ...(news === undefined
        ? {}
        : {
            news: {
              ...news,
              goal: goal.keepChecking?.goalName ?? plainLine(goal.name),
              arcId: above.find(({ kind }) => kind === "initiative")?.id ?? null,
              above: above.map(({ id }) => id),
              projectId: goal.homeProject.projectId,
            },
          }),
    },
  });
  // Whoever asked for a step waits to see it, whatever it changed.
  const isShown =
    input.command !== undefined || isShownChange(checkingChange(goal.keepChecking, after));
  return { committed: isShown, sequence };
});

/** An explicit group start, a goal assigned by a delegating thread, or the initiative of a fork. */
export type GroupCreationMembership = { readonly environmentId: EnvironmentId } & (
  | GroupThreadSource
  | { readonly goalId: GroupId; readonly parentThreadId: ScopedThreadRef["threadId"] }
  | { readonly forkInitiativeId: GroupId }
);

/**
 * Decide membership changes at the commit point, where group and thread writes serialize. A helper
 * with a goal joins only that goal, because membership of the initiative also lets it change the
 * initiative's documents. Any other thread started from a parent joins one initiative at most, and
 * only one its parent is a full member of, so it never gains access its parent lacks.
 */
export const recordThreadGroupChanges = Effect.fn("GroupStore.recordThreadChanges")(function* (
  sql: SqlClient.SqlClient,
  event: OrchestrationV2DomainEvent,
  environmentId: EnvironmentId,
  creation?: GroupCreationMembership,
) {
  if (event.type !== "thread.created" && event.type !== "thread.deleted") return false;
  const created = event.type === "thread.created";
  const source = creation !== undefined && "groupId" in creation ? creation : undefined;
  const assignment = creation !== undefined && "goalId" in creation ? creation : undefined;
  const fork = creation !== undefined && "forkInitiativeId" in creation ? creation : undefined;
  // Rewind archives are internal copies of a transcript, invisible as new work.
  const parentId =
    created && event.payload.lineage.contextArchive === undefined
      ? (source?.parentThreadId ?? event.payload.lineage.parentThreadId)
      : null;
  const memberOf = created ? parentId : event.threadId;
  if (memberOf === null && creation === undefined) return false;
  if (creation === undefined) {
    const rows = yield* sql`
      SELECT 1 FROM orchestration_group_membership_projection
      WHERE thread_id = ${memberOf} AND thread_environment_id = ${environmentId} LIMIT 1
    `;
    if (rows.length === 0) return false;
  }

  const before = yield* readGroupProjection(sql);
  const now = DateTime.formatIso(event.occurredAt);
  const decision = new GroupDecision(before, now);
  let actor: GroupHistoryActor = { kind: "system" };
  if (created) {
    if (source !== undefined && !before.groups.some((group) => group.id === source.groupId)) {
      return yield* new GroupError({ reason: "group-not-found" });
    }
    if (source?.parentThreadId !== undefined) {
      const rows = yield* sql`
        SELECT 1 FROM orchestration_v2_projection_threads
        WHERE thread_id = ${source.parentThreadId} AND deleted_at IS NULL
      `;
      if (rows.length === 0) return yield* new GroupError({ reason: "thread-not-found" });
    }
    const thread = { environmentId, threadId: event.threadId };
    const join = (groupId: GroupId, addedBy: GroupMembershipActor) =>
      decision.addMember(
        groupId,
        thread,
        GroupMembershipId.make(SecureRandom.uuidV4Unsafe()),
        addedBy,
      );
    if (assignment !== undefined) {
      yield* requireOpenGoal(sql, assignment.goalId);
      const delegator = {
        kind: "thread" as const,
        environmentId,
        threadId: assignment.parentThreadId,
      };
      actor = delegator;
      join(assignment.goalId, delegator);
    } else if (parentId !== null) {
      const parent = { environmentId, threadId: parentId };
      const addedBy = { kind: "thread" as const, ...parent };
      const parentGroupIds = new Set(
        before.memberships.flatMap(({ groupId, relation, thread: member }) =>
          relation === "member" &&
          member.threadId === parentId &&
          member.environmentId === environmentId
            ? [groupId]
            : [],
        ),
      );
      const parentGroups = before.groups.filter(({ id }) => parentGroupIds.has(id));
      const named = before.groups.find(({ id }) => id === source?.groupId);
      if (named === undefined || named.kind === "group") {
        const initiatives = parentGroups.filter(({ kind }) => kind === "initiative");
        const open = initiatives.filter(({ status }) => status !== "done" && status !== "dropped");
        const initiative =
          initiatives.find(({ id }) => id === fork?.forkInitiativeId) ??
          (open.length === 1 ? open[0] : undefined);
        if (initiative !== undefined) join(initiative.id, addedBy);
      }
      // Plain groups are the user's sidebar folders, where a fork is listed beside its source.
      if (event.payload.lineage.relationshipToParent !== "subagent") {
        for (const { id, kind } of parentGroups) if (kind === "group") join(id, addedBy);
      }
    }
    if (source !== undefined) {
      actor =
        source.parentThreadId === undefined
          ? { kind: "user" }
          : {
              kind: "thread",
              environmentId: source.environmentId,
              threadId: source.parentThreadId,
            };
      join(source.groupId, actor);
      // A user's first top-level thread in an initiative without a lead becomes its lead.
      if (
        parentId === null &&
        event.payload.lineage.sideChat !== true &&
        event.payload.lineage.contextArchive === undefined &&
        event.payload.lineage.relationshipToParent !== "subagent" &&
        event.payload.delegatedFrom == null
      )
        decision.leadIfNone(source.groupId, thread);
    }
  } else {
    decision.removeThread({ environmentId, threadId: event.threadId });
  }
  const sequence = yield* recordGroupChange(sql, {
    type: created ? "memberships.inherited" : "memberships.thread-deleted",
    before,
    after: decision.snapshot(),
    now,
    actor,
  });
  return sequence !== before.sequence;
});
