import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** When a channel's mute ends: a time, 'forever' until someone ends it, or NULL while not muted. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE channels ADD COLUMN muted_until TEXT`;
});
