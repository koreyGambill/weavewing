import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** What the user keeps at the top of the Library, in one thread or, with '' as its place, everywhere. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS library_pins (
      pin_id TEXT PRIMARY KEY,
      pinned_in TEXT NOT NULL,
      pinned_at TEXT NOT NULL,
      item_key TEXT NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      item_at TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      message_id TEXT,
      artifact_id TEXT,
      attachment_id TEXT,
      target TEXT,
      line INTEGER,
      end_line INTEGER
    )
  `;
  // A thing is pinned once in a place, and changing its place finds its other pins.
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS library_pins_identity_idx ON library_pins(item_key, pinned_in)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS library_pins_place_idx ON library_pins(pinned_in, pinned_at)
  `;
});
