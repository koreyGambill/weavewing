import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // A decision whose replacement took effect is replaced, as the service now records it on
  // confirm, even when it had been withdrawn first. A withdrawn or expired replacement took effect
  // before it ended; proposals that never took effect replace nothing. When several replacements
  // name one decision, the first recorded retired it.
  yield* sql`
    WITH successors AS (
      SELECT
        CAST(substr(json_extract(payload_json, '$.replaces'), 3) AS INTEGER) AS replaced_number,
        MIN(number) AS by_number
      FROM decisions
      WHERE state IN ('confirmed', 'replaced', 'withdrawn', 'expired')
        AND json_valid(payload_json)
        AND json_extract(payload_json, '$.replaces') IS NOT NULL
      GROUP BY replaced_number
    )
    UPDATE decisions
    SET
      state = 'replaced',
      payload_json = json_set(
        payload_json,
        '$.state', 'replaced',
        '$.replacedBy', 'D-' || (
          SELECT by_number FROM successors WHERE replaced_number = decisions.number
        ),
        '$.updatedAt', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      )
    WHERE state IN ('confirmed', 'expired', 'withdrawn')
      AND json_valid(payload_json)
      AND number IN (SELECT replaced_number FROM successors)
  `;
});
