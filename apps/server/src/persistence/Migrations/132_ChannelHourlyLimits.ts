import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// posts_per_hour now limits every post to a channel rather than each sender. Channels still on the
// old per-sender defaults move to the new per-channel ones; a value the owner chose carries over.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`UPDATE channels SET posts_per_hour = CASE WHEN slug = 'alerts' THEN 20 ELSE 100 END
    WHERE posts_per_hour = CASE WHEN slug = 'alerts' THEN 10 ELSE 60 END`;
});
