import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * The user's profiles, such as Work and Personal. The table stays empty until a second one exists.
 * A thread, arc, folder or automation without a home profile belongs to the first.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS profiles (
      profile_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      symbol TEXT NOT NULL,
      color TEXT NOT NULL,
      sort_order INTEGER NOT NULL,
      is_first INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS profiles_first_idx ON profiles(is_first) WHERE is_first = 1
  `;
  // Only threads outside the first profile are in it, so it costs nothing without profiles.
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_threads_home_profile_idx
    ON orchestration_v2_projection_threads(json_extract(payload_json, '$.homeProfileId'))
    WHERE json_extract(payload_json, '$.homeProfileId') IS NOT NULL
  `;
  const columns = yield* sql<{ name: string }>`PRAGMA table_info(scheduled_tasks)`;
  if (!columns.some(({ name }) => name === "home_profile_id"))
    yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN home_profile_id TEXT`;
});
