import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

it.effect("adds the search index without rejecting existing or new malformed items", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 117 });
    yield* sql`
      INSERT INTO orchestration_v2_projection_turn_items
        (turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json)
      VALUES
        ('bad', 'thread', 'run', 1, 'user_message', 'completed', '2026-11-01', '{bad'),
        ('valid', 'thread', 'run', 2, 'assistant_message', 'completed', '2026-11-01',
          '{"messageId":"visible"}')
    `;

    assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 118 }), [
      [118, "TurnItemSearchMessageIndex"],
    ]);
    yield* sql`
      UPDATE orchestration_v2_projection_turn_items SET payload_json = '{still bad'
      WHERE turn_item_id = 'valid'
    `;
    assert.deepStrictEqual(
      yield* sql`
        SELECT payload_json FROM orchestration_v2_projection_turn_items ORDER BY ordinal
      `,
      [{ payload_json: "{bad" }, { payload_json: "{still bad" }],
    );
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
