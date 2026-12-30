import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Every worktree that cleanup deleted. Rows stay, so its work can be found again at any time.
 * `state` is `pending` before the folder moves to `aside_path`, `deleting` once its checks passed
 * there, and `completed` when it is gone. `interrupted` says that what is there never passed them.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS storage_cleanup_removals (
      removal_id INTEGER PRIMARY KEY AUTOINCREMENT,
      removed_at TEXT NOT NULL,
      state TEXT NOT NULL,
      path TEXT NOT NULL,
      aside_path TEXT NOT NULL,
      git_directory TEXT NOT NULL,
      project_path TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      thread_title TEXT NOT NULL,
      branch TEXT NOT NULL,
      commit_sha TEXT NOT NULL,
      detached INTEGER NOT NULL,
      bytes INTEGER,
      reason TEXT NOT NULL
    )
  `;
});
