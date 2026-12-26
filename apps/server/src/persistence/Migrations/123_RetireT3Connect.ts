import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// T3 Connect, its webhook relay and guest links were removed. Their tables go, and
// credentials only the relay could use stop working. The pairing-link columns from
// migrations 105 and 106 stay, unused, because SQLite drops columns by rebuilding tables.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`DROP TABLE IF EXISTS scheduled_task_webhook_relay_deliveries`;
  yield* sql`DROP TABLE IF EXISTS auth_connect_devices`;

  yield* sql`
    UPDATE auth_pairing_links
    SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE revoked_at IS NULL
      AND (requires_connect_approval = 1 OR subject = 'cloud-connect')
  `;
  yield* sql`
    UPDATE auth_sessions
    SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE revoked_at IS NULL AND subject = 'cloud-connect'
  `;

  yield* sql`
    UPDATE orchestration_v2_projection_threads
    SET payload_json = json_remove(payload_json, '$.guestShare')
    WHERE json_valid(payload_json)
      AND json_type(payload_json, '$.guestShare') IS NOT NULL
  `;
});
