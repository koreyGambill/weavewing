import type { ThreadId } from "@weave/contracts";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { keepsWords } from "./shownByLiveForks.ts";

/**
 * Whether a fork that stays shows a part of these threads, which are about to be deleted. Also one
 * that was deleted without being erased, because a copy stays in it.
 */
export const readForksThatStay = (sql: SqlClient.SqlClient) =>
  Effect.fn("deletionPreview.readForksThatStay")(function* (threadIds: ReadonlyArray<ThreadId>) {
    if (threadIds.length === 0) return false;
    const [row] = yield* sql<{ readonly found: number }>`
      SELECT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_context_transfers AS transfer
        JOIN orchestration_v2_projection_threads AS fork
          ON fork.thread_id = transfer.target_thread_id
        WHERE transfer.type = 'fork'
          AND transfer.source_thread_id IN ${sql.in(threadIds)}
          AND fork.thread_id NOT IN ${sql.in(threadIds)}
          AND ${keepsWords(sql, "fork", "unerased")}
          -- A side chat goes with its thread.
          AND json_extract(fork.payload_json, '$.lineage.sideChat') IS NOT 1
      ) AS found
    `.pipe(NodeSqliteClient.readOnly);
    return row?.found === 1;
  });
