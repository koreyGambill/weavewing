// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";

import type { ProjectId, ThreadId } from "@weave/contracts";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

const encodeIds = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

export interface DeletionScope {
  /** Newest first: a source deleted while its fork lives keeps the pages that fork shows. */
  readonly threads: ReadonlyArray<{
    readonly id: ThreadId;
    /** A thread of the project or the named one, or what goes along with it. */
    readonly part: "thread" | "side-chat" | "helper";
  }>;
  /**
   * Stands for the threads and all their side chats. A person confirms these. Helpers go along too,
   * but running agents start them all the time, and the question would never end.
   */
  readonly confirmed: string;
}

/**
 * What exactly goes if this deletion is confirmed. The question, the comparison with what was
 * confirmed and the deletion itself all ask here, so they can't mean different threads.
 *
 * Side chats go with their thread, wherever they are. A project takes its helpers along, but not
 * the side chats and helpers of a thread that was moved away and lives on.
 */
export const readDeletionScope = (sql: SqlClient.SqlClient) =>
  Effect.fn("deletionScope.readDeletionScope")(function* (
    target: { readonly threadId: ThreadId } | { readonly projectId: ProjectId },
  ) {
    const isProject = "projectId" in target;
    const rows = yield* sql<DeletionScope["threads"][number]>`
      WITH RECURSIVE here(thread_id, parent_id, is_own) AS MATERIALIZED (
        SELECT thread_id, json_extract(payload_json, '$.lineage.parentThreadId'),
          ${
            isProject
              ? sql`json_extract(payload_json, '$.lineage.relationshipToParent') IS NOT 'subagent'
                AND json_extract(payload_json, '$.lineage.sideChat') IS NOT 1
                AND json_extract(payload_json, '$.lineage.commentAnswerer') IS NOT 1
                AND json_extract(payload_json, '$.lineage.goalLook') IS NULL`
              : sql`1`
          }
        FROM orchestration_v2_projection_threads
        WHERE deleted_at IS NULL
          AND ${isProject ? sql`project_id = ${target.projectId}` : sql`thread_id = ${target.threadId}`}
      ), going(thread_id) AS (
        SELECT thread_id FROM here
        WHERE is_own OR NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_threads AS parent
          WHERE parent.thread_id = here.parent_id AND parent.deleted_at IS NULL
        )
        UNION
        SELECT helper.thread_id FROM going
        JOIN here AS helper ON helper.parent_id = going.thread_id AND NOT helper.is_own
        UNION
        SELECT chat.thread_id FROM going
        JOIN orchestration_v2_projection_context_transfers AS transfer
          ON transfer.source_thread_id = going.thread_id AND transfer.type = 'fork'
        JOIN orchestration_v2_projection_threads AS chat
          ON chat.thread_id = transfer.target_thread_id
        WHERE chat.deleted_at IS NULL
          AND json_extract(chat.payload_json, '$.lineage.sideChat') = 1
          AND json_extract(chat.payload_json, '$.lineage.parentThreadId') = going.thread_id
      )
      SELECT thread_id AS id, CASE
        WHEN (SELECT is_own FROM here WHERE here.thread_id = going.thread_id) THEN 'thread'
        WHEN json_extract(payload_json, '$.lineage.sideChat') = 1 THEN 'side-chat'
        ELSE 'helper'
      END AS part
      FROM going JOIN orchestration_v2_projection_threads USING (thread_id)
      ORDER BY created_at DESC, thread_id
    `.pipe(NodeSqliteClient.readOnly);
    const asked = rows.flatMap(({ id, part }) => (part === "helper" ? [] : [id]));
    const scope: DeletionScope = {
      threads: rows,
      confirmed: NodeCrypto.createHash("sha256")
        .update(encodeIds(asked.toSorted()))
        .digest("base64url"),
    };
    return scope;
  });
