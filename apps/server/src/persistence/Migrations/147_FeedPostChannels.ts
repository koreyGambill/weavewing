import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * The feeds a Post-to-feeds grant may post to, as a JSON array of channel slugs: on the pairing
 * code that grants it, then on the session that code signs in. NULL at every other level.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  for (const table of ["auth_pairing_links", "auth_sessions"] as const) {
    const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(${sql(table)})`;
    if (!columns.some((column) => column.name === "feed_channels")) {
      yield* sql`ALTER TABLE ${sql(table)} ADD COLUMN feed_channels TEXT`;
    }
  }
});
