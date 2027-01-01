import { ProjectId, ThreadId } from "@weave/contracts";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

/** A side chat or helper that goes along when its thread gets another project. */
export interface MovesAlong {
  readonly id: ThreadId;
  readonly title: string;
  readonly isSideChat: boolean;
  /** Where it keeps working, or null if that is the thread's own folder, which changes for both. */
  readonly ownFolder: string | null;
  /** Whether a run or a request is open. Background work and terminals are known elsewhere. */
  readonly isWorking: boolean;
}

/**
 * What a move to another project takes along, parents first. One that somebody put in a third project
 * or another profile stays, with all below it: no agent there may get a folder that nobody chose.
 */
export const readMoveScope = (sql: SqlClient.SqlClient) =>
  Effect.fn("moveScope.readMoveScope")(function* (
    threadId: ThreadId,
    /** Where the thread goes, null for a project to come. Nothing goes along if it is there already. */
    destination: ProjectId | null,
  ) {
    const rows = yield* sql<{
      readonly id: ThreadId;
      readonly title: string;
      readonly is_side_chat: number;
      readonly own_folder: string | null;
      readonly is_working: number;
    }>`
      WITH RECURSIVE thread AS MATERIALIZED (
        SELECT thread_id AS id, title, project_id,
          json_extract(payload_json, '$.lineage.parentThreadId') AS parent_id,
          json_extract(payload_json, '$.lineage.sideChat') IS 1 AS is_side_chat,
          json_extract(payload_json, '$.homeProfileId') AS home,
          COALESCE(
            json_extract(payload_json, '$.worktreePath'),
            (SELECT workspace_root FROM projection_projects AS project
              WHERE project.project_id = thread.project_id AND project.deleted_at IS NULL)
          ) AS folder,
          NOT EXISTS (
            SELECT 1 FROM projection_projects AS project
            WHERE project.project_id = thread.project_id AND project.deleted_at IS NULL
          ) AS is_stranded
        FROM orchestration_v2_projection_threads AS thread
        -- Children share the root of their parent, and an index finds them by it.
        WHERE CASE WHEN json_valid(payload_json)
            THEN json_extract(payload_json, '$.lineage.rootThreadId') END = (
              SELECT json_extract(payload_json, '$.lineage.rootThreadId')
              FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}
            )
          AND (thread_id = ${threadId} OR (deleted_at IS NULL AND (
            json_extract(payload_json, '$.lineage.sideChat') = 1
            OR json_extract(payload_json, '$.lineage.relationshipToParent') = 'subagent'
          )))
      ), along(id, depth) AS (
        SELECT id, 0 FROM thread WHERE id = ${threadId} AND project_id IS NOT ${destination}
        UNION
        SELECT child.id, along.depth + 1
        FROM along
        JOIN thread AS child ON child.parent_id = along.id
        JOIN thread AS moved ON moved.id = ${threadId}
        WHERE child.home IS moved.home
          AND (child.project_id = moved.project_id OR child.is_stranded)
      )
      SELECT thread.id, thread.title, thread.is_side_chat,
        NULLIF(thread.folder, moved.folder) AS own_folder,
        EXISTS (
          SELECT 1 FROM orchestration_v2_projection_runs AS run
          WHERE run.thread_id = thread.id
            AND run.status NOT IN ('completed', 'failed', 'cancelled', 'interrupted', 'rolled_back')
        ) OR EXISTS (
          SELECT 1 FROM orchestration_v2_projection_runtime_requests AS request
          WHERE request.thread_id = thread.id AND request.status = 'pending'
        ) AS is_working
      FROM along JOIN thread USING (id) JOIN thread AS moved ON moved.id = ${threadId}
      WHERE along.depth > 0
      ORDER BY along.depth, thread.id
    `.pipe(NodeSqliteClient.readOnly);
    return rows.map((row): MovesAlong => ({
      id: row.id,
      title: row.title,
      isSideChat: row.is_side_chat === 1,
      ownFolder: row.own_folder,
      isWorking: row.is_working === 1,
    }));
  });
