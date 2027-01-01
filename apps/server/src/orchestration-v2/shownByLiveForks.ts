import type { ThreadId } from "@weave/contracts";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

const encodeIds = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

/**
 * Which forks keep what they show. Erasing asks for `unerased`: a fork that was deleted without the
 * mark keeps its words, and the part it shows of its source is among them.
 */
type Keeping = "living" | "unerased";

/** Whether a thread keeps its words, for a row of the threads' table. */
const keepsWords = (sql: SqlClient.SqlClient, row: string, keeping: Keeping) =>
  sql.literal(
    keeping === "living"
      ? `${row}.deleted_at IS NULL`
      : `(${row}.deleted_at IS NULL
          OR json_extract(${row}.payload_json, '$.eraseRequestedAt') IS NULL)`,
  );

/**
 * The thread whose history a thread shows or was started with, and the last run of it, as a pair of
 * expressions over a row of the threads' table and its `transfer`. A side chat shows only its own,
 * except for an "Earlier conversation", which a rewind leaves behind. A helper names its source
 * only in the transfer, and takes that history into every new session.
 */
const sourceOf = (sql: SqlClient.SqlClient, row: string) => {
  const isFork = `json_extract(${row}.payload_json, '$.forkedFrom.type') = 'run'
    AND (json_extract(${row}.payload_json, '$.lineage.sideChat') IS NOT 1
      OR json_extract(${row}.payload_json, '$.lineage.contextArchive') IS NOT NULL)`;
  const isHelper = `json_extract(${row}.payload_json, '$.forkedFrom.type') = 'node'
    AND json_extract(${row}.payload_json, '$.lineage.sideChat') IS NOT 1
    AND transfer.status NOT IN ('failed', 'superseded')`;
  const either = (fork: string, helper: string) =>
    sql.literal(`CASE WHEN ${isFork} THEN json_extract(${row}.payload_json, '${fork}')
      WHEN ${isHelper} THEN ${helper} END`);
  return {
    threadId: either("$.forkedFrom.threadId", "transfer.source_thread_id"),
    runId: either(
      "$.forkedFrom.runId",
      "json_extract(transfer.payload_json, '$.sourcePoint.runId')",
    ),
  };
};

/**
 * Every thread whose history `threadId` shows, as long as the ones in between are deleted. Its
 * files may go once `threadId` leaves.
 */
export const readDeletedSources = (sql: SqlClient.SqlClient) => (threadId: ThreadId) => {
  const { threadId: source } = sourceOf(sql, "thread");
  return sql<{ readonly thread_id: ThreadId }>`
    WITH RECURSIVE source(thread_id) AS (
      SELECT ${threadId}
      UNION
      SELECT ${source}
      FROM source
      JOIN orchestration_v2_projection_threads AS thread USING (thread_id)
      JOIN orchestration_v2_projection_context_transfers AS transfer
        ON transfer.target_thread_id = thread.thread_id AND transfer.type = 'fork'
      WHERE (thread.deleted_at IS NOT NULL OR thread.thread_id = ${threadId})
        AND ${source} IS NOT NULL
    )
    SELECT thread.thread_id
    FROM source
    JOIN orchestration_v2_projection_threads AS thread USING (thread_id)
    WHERE thread.deleted_at IS NOT NULL AND thread.thread_id <> ${threadId}
  `;
};

/**
 * Defines `showing`: every thread that shows a part of `sources`, and through which run. A run fork
 * shows its source's history without copying it, and every run fork below it shows that too. The
 * question before deleting and the eraser both go by this, so they can't disagree.
 */
const showing = (sql: SqlClient.SqlClient, sources: Statement.Fragment, keeping: Keeping) => {
  const fork = sourceOf(sql, "fork");
  const child = sourceOf(sql, "child");
  return sql`
  showing(thread_id, keeps, through) AS (
    SELECT fork.thread_id, ${keepsWords(sql, "fork", keeping)}, fork_run.ordinal
    FROM orchestration_v2_projection_context_transfers AS transfer
    JOIN orchestration_v2_projection_threads AS fork
      ON fork.thread_id = transfer.target_thread_id
    JOIN orchestration_v2_projection_runs AS fork_run ON fork_run.run_id = ${fork.runId}
    WHERE transfer.source_thread_id IN ${sources}
      AND transfer.type = 'fork'
      AND fork_run.thread_id = transfer.source_thread_id
      AND ${fork.threadId} = transfer.source_thread_id
    UNION
    SELECT child.thread_id, ${keepsWords(sql, "child", keeping)}, showing.through
    FROM showing
    JOIN orchestration_v2_projection_context_transfers AS transfer
      ON transfer.source_thread_id = showing.thread_id AND transfer.type = 'fork'
    JOIN orchestration_v2_projection_threads AS child
      ON child.thread_id = transfer.target_thread_id
    WHERE ${child.threadId} = showing.thread_id
  )`;
};

/** Returns the last run of a thread that forks show, with and without `leavingForkId`. */
export const lastRunsShown =
  (sql: SqlClient.SqlClient, keeping: Keeping = "living") =>
  (threadId: ThreadId, leavingForkId: ThreadId) =>
    sql<{ with_fork: number | null; without_fork: number | null }>`
    WITH RECURSIVE ${showing(sql, sql`(${threadId})`, keeping)}
    SELECT
      MAX(through) AS with_fork,
      MAX(CASE WHEN thread_id <> ${leavingForkId} THEN through END) AS without_fork
    FROM showing
    WHERE keeps
  `.pipe(Effect.map((rows) => rows[0] ?? { with_fork: null, without_fork: null }));

/**
 * Who still has to take something over from `sources`. A copy gets its context with its first turn,
 * which may never come. What "Bring back" names is read only when it is delivered, which a failed
 * turn leaves to the next one. The part that a fork shows stays anyway, delivered or not.
 */
const awaitedBy = (sql: SqlClient.SqlClient, sources: Statement.Fragment) => sql`
  SELECT target.thread_id FROM orchestration_v2_projection_context_transfers AS transfer
  JOIN orchestration_v2_projection_threads AS target
    ON target.thread_id = transfer.target_thread_id
  WHERE transfer.source_thread_id IN ${sources}
    AND (transfer.status = 'pending' OR (transfer.type = 'merge_back' AND EXISTS (
      SELECT 1 FROM orchestration_v2_projection_context_handoffs AS handoff
      JOIN orchestration_v2_projection_runs AS target_run
        ON target_run.run_id = handoff.target_run_id
      WHERE handoff.thread_id = transfer.target_thread_id
        AND json_extract(handoff.payload_json, '$.transferId') = transfer.context_transfer_id
        AND handoff.status = 'ready'
        AND COALESCE(json_extract(handoff.payload_json, '$.delivery.status'), 'pending') = 'pending'
        -- Older records don't say that they were delivered.
        AND NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_runs AS later
          WHERE later.thread_id = handoff.thread_id AND later.status = 'completed'
            AND later.ordinal > target_run.ordinal
        )
    )))
    AND target.deleted_at IS NULL`;

export const isAwaitedByCopy = (sql: SqlClient.SqlClient) => (threadId: ThreadId) =>
  sql`SELECT EXISTS (${awaitedBy(sql, sql`(${threadId})`)}) AS awaited`.pipe(
    NodeSqliteClient.readOnly,
    Effect.map((rows) => rows[0]?.awaited === 1),
  );

/** Whether a part of these threads, which are about to be deleted, stays in a fork. */
export const staysInForks = (sql: SqlClient.SqlClient) => (threadIds: ReadonlyArray<ThreadId>) => {
  const leaving = sql`(SELECT value FROM json_each(${encodeIds(threadIds)}))`;
  return sql<{ readonly stays: number }>`
    WITH RECURSIVE ${showing(sql, leaving, "unerased")}
    SELECT EXISTS (
      SELECT 1 FROM showing WHERE keeps AND thread_id NOT IN ${leaving}
    ) OR EXISTS (
      SELECT 1 FROM (${awaitedBy(sql, leaving)}) WHERE thread_id NOT IN ${leaving}
    ) AS stays
  `.pipe(
    NodeSqliteClient.readOnly,
    Effect.map((rows) => rows[0]?.stays === 1),
  );
};
