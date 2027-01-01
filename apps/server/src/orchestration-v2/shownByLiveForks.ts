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
 * Whether a thread shows the history of the one it was forked from. A side chat shows only its own,
 * except for an "Earlier conversation", which a rewind leaves behind.
 */
export const showsItsSource = (sql: SqlClient.SqlClient, row: string) =>
  sql.literal(`(json_extract(${row}.payload_json, '$.forkedFrom.type') = 'run'
    AND (json_extract(${row}.payload_json, '$.lineage.sideChat') IS NOT 1
      OR json_extract(${row}.payload_json, '$.lineage.contextArchive') IS NOT NULL))`);

/**
 * Defines `showing`: every thread that shows a part of `sources`, and through which run. A run fork
 * shows its source's history without copying it, and every run fork below it shows that too. The
 * question before deleting and the eraser both go by this, so they can't disagree.
 */
const showing = (sql: SqlClient.SqlClient, sources: Statement.Fragment, keeping: Keeping) => sql`
  showing(thread_id, keeps, through) AS (
    SELECT fork.thread_id, ${keepsWords(sql, "fork", keeping)}, fork_run.ordinal
    FROM orchestration_v2_projection_context_transfers AS transfer
    JOIN orchestration_v2_projection_threads AS fork
      ON fork.thread_id = transfer.target_thread_id
    JOIN orchestration_v2_projection_runs AS fork_run
      ON fork_run.run_id = json_extract(fork.payload_json, '$.forkedFrom.runId')
    WHERE transfer.source_thread_id IN ${sources}
      AND transfer.type = 'fork'
      AND fork_run.thread_id = transfer.source_thread_id
      AND json_extract(fork.payload_json, '$.forkedFrom.threadId') = transfer.source_thread_id
      AND ${showsItsSource(sql, "fork")}
    UNION
    SELECT child.thread_id, ${keepsWords(sql, "child", keeping)}, showing.through
    FROM showing
    JOIN orchestration_v2_projection_context_transfers AS transfer
      ON transfer.source_thread_id = showing.thread_id AND transfer.type = 'fork'
    JOIN orchestration_v2_projection_threads AS child
      ON child.thread_id = transfer.target_thread_id
    WHERE json_extract(child.payload_json, '$.forkedFrom.threadId') = showing.thread_id
      AND ${showsItsSource(sql, "child")}
  )`;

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

/** A copy gets its context from its source with its first turn, which may never come. */
const awaitedBy = (sql: SqlClient.SqlClient, sources: Statement.Fragment) => sql`
  SELECT target.thread_id FROM orchestration_v2_projection_context_transfers AS transfer
  JOIN orchestration_v2_projection_threads AS target
    ON target.thread_id = transfer.target_thread_id
  WHERE transfer.source_thread_id IN ${sources}
    AND transfer.status = 'pending'
    AND target.deleted_at IS NULL`;

export const isAwaitedByCopy = (sql: SqlClient.SqlClient) => (threadId: ThreadId) =>
  sql`SELECT EXISTS (${awaitedBy(sql, sql`(${threadId})`)}) AS awaited`.pipe(
    NodeSqliteClient.readOnly,
    Effect.map((rows) => rows[0]?.awaited === 1),
  );

/**
 * What the question before deleting these threads says: whether their side chats go along, and
 * whether a part of any of them stays in a fork.
 */
export const readDeletionReach = (sql: SqlClient.SqlClient) =>
  Effect.fn("shownByLiveForks.readDeletionReach")(function* (threadIds: ReadonlyArray<ThreadId>) {
    const leaving = sql`(SELECT thread_id FROM leaving)`;
    const [row] = yield* sql<{ readonly side_chats: number; readonly stays: number }>`
      WITH RECURSIVE leaving(thread_id, is_side_chat) AS (
        SELECT value, 0 FROM json_each(${encodeIds(threadIds)})
        UNION
        SELECT chat.thread_id, 1 FROM leaving
        JOIN orchestration_v2_projection_context_transfers AS transfer
          ON transfer.source_thread_id = leaving.thread_id AND transfer.type = 'fork'
        JOIN orchestration_v2_projection_threads AS chat
          ON chat.thread_id = transfer.target_thread_id
        WHERE chat.deleted_at IS NULL
          AND json_extract(chat.payload_json, '$.lineage.sideChat') = 1
          AND json_extract(chat.payload_json, '$.lineage.parentThreadId') = leaving.thread_id
      ), ${showing(sql, leaving, "unerased")}
      SELECT EXISTS (
        SELECT 1 FROM leaving WHERE is_side_chat = 1
          AND thread_id NOT IN (SELECT thread_id FROM leaving WHERE is_side_chat = 0)
      ) AS side_chats,
      EXISTS (
        SELECT 1 FROM showing WHERE keeps AND thread_id NOT IN ${leaving}
      ) OR EXISTS (
        SELECT 1 FROM (${awaitedBy(sql, leaving)}) WHERE thread_id NOT IN ${leaving}
      ) AS stays
    `.pipe(NodeSqliteClient.readOnly);
    return { hasSideChats: row?.side_chats === 1, hasForks: row?.stays === 1 };
  });
