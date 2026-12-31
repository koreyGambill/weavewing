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
  // Counts every change of a home, so work that read homes earlier can tell. See profiles/moves.ts.
  yield* sql`CREATE TABLE IF NOT EXISTS profile_moves (moves INTEGER NOT NULL)`;
  yield* sql`INSERT INTO profile_moves SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM profile_moves)`;
  yield* sql`
    CREATE TRIGGER IF NOT EXISTS profile_moves_thread
    AFTER UPDATE OF payload_json ON orchestration_v2_projection_threads
    WHEN CASE WHEN EXISTS (SELECT 1 FROM profiles)
      THEN CASE WHEN json_valid(OLD.payload_json)
          THEN json_extract(OLD.payload_json, '$.homeProfileId') END
        IS NOT CASE WHEN json_valid(NEW.payload_json)
          THEN json_extract(NEW.payload_json, '$.homeProfileId') END END
    BEGIN UPDATE profile_moves SET moves = moves + 1; END
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS channel_profiles (
      channel_id TEXT NOT NULL,
      party_kind TEXT NOT NULL,
      party_id TEXT NOT NULL,
      may_post INTEGER NOT NULL DEFAULT 1,
      listener_wakes INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (channel_id, party_kind, party_id)
    )
  `;
  // A channel can have one listening thread per profile, each with its own count and permission.
  yield* sql`
    CREATE TABLE IF NOT EXISTS channel_listeners (
      channel_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      messages INTEGER NOT NULL DEFAULT 0,
      thread_messages INTEGER NOT NULL DEFAULT 0,
      hears_outside INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (channel_id, thread_id)
    )
  `;
  // An unreadable automation stays as it is and must not stop the upgrade.
  yield* sql`
    INSERT OR IGNORE INTO channel_listeners
    SELECT channel.id, task.thread_id, channel.listener_messages, channel.listener_thread_messages,
      channel.listener_outside_thread_id IS task.thread_id
    FROM scheduled_tasks AS task
    JOIN channels AS channel ON channel.id = CASE WHEN json_valid(task.schedule_json)
      THEN json_extract(task.schedule_json, '$.channelId') END
    WHERE task.thread_id IS NOT NULL AND CASE WHEN json_valid(task.schedule_json)
      THEN json_extract(task.schedule_json, '$.listen') END IS NOT NULL
  `;
  // The profile of the day, because the author can move later. Null for the first.
  for (const table of ["notifications", "channel_replies", "incidents"] as const) {
    const known = yield* sql<{ name: string }>`PRAGMA table_info(${sql.literal(table)})`;
    if (!known.some(({ name }) => name === "author_profile_id"))
      yield* sql`ALTER TABLE ${sql(table)} ADD COLUMN author_profile_id TEXT`;
  }
  // Without an id a home means the first profile, so naming another one the first moves them all.
  for (const change of ["DELETE", "UPDATE OF is_first"] as const)
    yield* sql`
      CREATE TRIGGER IF NOT EXISTS ${sql(change === "DELETE" ? "profile_moves_deleted" : "profile_moves_first")}
      AFTER ${sql.literal(change)} ON profiles
      BEGIN UPDATE profile_moves SET moves = moves + 1; END
    `;
  const columns = yield* sql<{ name: string }>`PRAGMA table_info(scheduled_tasks)`;
  if (!columns.some(({ name }) => name === "home_profile_id"))
    yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN home_profile_id TEXT`;
  // An automation goes with the thread it is bound to.
  yield* sql`
    CREATE TRIGGER IF NOT EXISTS profile_moves_task
    AFTER UPDATE OF home_profile_id ON scheduled_tasks
    WHEN OLD.home_profile_id IS NOT NEW.home_profile_id
    BEGIN UPDATE profile_moves SET moves = moves + 1; END
  `;
});
