import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Sessions stored before this keep the fixed lifetime they were issued with.
  const sessionColumns = yield* sql<{ readonly name: string }>`
    PRAGMA table_info(auth_sessions)
  `;
  if (!sessionColumns.some((column) => column.name === "extends_on_use")) {
    yield* sql`
      ALTER TABLE auth_sessions ADD COLUMN extends_on_use INTEGER NOT NULL DEFAULT 0
    `;
  }

  // The lifetime the peer granted; links stored before this have none and keep their expiry.
  const linkColumns = yield* sql<{ readonly name: string }>`
    PRAGMA table_info(peer_environment_links)
  `;
  if (!linkColumns.some((column) => column.name === "lifetime_seconds")) {
    yield* sql`
      ALTER TABLE peer_environment_links ADD COLUMN lifetime_seconds INTEGER
    `;
  }
});
