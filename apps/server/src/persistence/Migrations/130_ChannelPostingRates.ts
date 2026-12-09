import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE channels ADD COLUMN posts_per_hour INTEGER NOT NULL DEFAULT 60`;
  yield* sql`UPDATE channels SET posts_per_hour = 10 WHERE slug = 'alerts'`;
});
