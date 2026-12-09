import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE orchestration_group_events (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL UNIQUE,
      command_id TEXT UNIQUE,
      request_digest TEXT,
      event_type TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      actor_json TEXT NOT NULL,
      payload_json TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE orchestration_initiative_history (
      initiative_id TEXT NOT NULL,
      sequence INTEGER NOT NULL REFERENCES orchestration_group_events(sequence),
      changes_json TEXT NOT NULL,
      PRIMARY KEY (initiative_id, sequence)
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE TABLE orchestration_group_projection (
      group_id TEXT PRIMARY KEY,
      payload_json TEXT NOT NULL,
      kind TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.kind')) VIRTUAL,
      parent_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.parentId')) VIRTUAL,
      lead_thread_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.leadThread.threadId')) VIRTUAL,
      lead_environment_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.leadThread.environmentId')) VIRTUAL
    )
  `;
  yield* sql`
    CREATE INDEX idx_orchestration_group_projection_lead
      ON orchestration_group_projection (lead_environment_id, lead_thread_id)
      WHERE kind = 'initiative'
  `;
  yield* sql`
    CREATE INDEX idx_orchestration_group_projection_goals
      ON orchestration_group_projection (parent_id)
      WHERE kind = 'goal'
  `;
  yield* sql`
    CREATE TABLE orchestration_group_membership_projection (
      membership_id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      thread_environment_id TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      UNIQUE (group_id, thread_environment_id, thread_id)
    )
  `;
  yield* sql`
    CREATE INDEX idx_orchestration_group_memberships_thread
      ON orchestration_group_membership_projection (thread_id)
  `;
});
