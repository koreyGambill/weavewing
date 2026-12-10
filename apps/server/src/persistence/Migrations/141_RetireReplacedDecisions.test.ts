import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";
import RetireReplacedDecisions from "./141_RetireReplacedDecisions.ts";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";

const layer = it.layer(Layer.mergeAll(NodeSqliteClient.layer({ filename: ":memory:" })));

const payload = (number: number, state: string, fields: Record<string, string> = {}) =>
  JSON.stringify({
    id: `D-${number}`,
    text: `Decision ${number}`,
    scope: { kind: "thread" },
    expiry: { kind: "replaced" },
    source: { threadId: "thread-1" },
    state,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...fields,
  });

layer("141_RetireReplacedDecisions", (it) => {
  it.effect("marks replaced what a replacement in effect names, and nothing else", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 138 });
      const rows: ReadonlyArray<readonly [number, string, Record<string, string>?]> = [
        [1, "withdrawn"],
        [2, "confirmed", { replaces: "D-1" }],
        [3, "withdrawn"],
        [4, "awaiting", { replaces: "D-3" }],
        [5, "confirmed"],
        [6, "discarded", { replaces: "D-5" }],
        [7, "replaced", { replacedBy: "D-8" }],
        [8, "replaced", { replaces: "D-7", replacedBy: "D-9" }],
        [9, "confirmed", { replaces: "D-8" }],
        [10, "withdrawn"],
        [11, "withdrawn", { replaces: "D-10" }],
        [12, "confirmed", { replaces: "D-11" }],
        [13, "withdrawn"],
        [14, "withdrawn", { replaces: "D-13" }],
      ];
      for (const [number, state, fields] of rows)
        yield* sql`
          INSERT INTO decisions (number, source_thread_id, state, scope_kind, payload_json)
          VALUES (${number}, 'thread-1', ${state}, 'thread', ${payload(number, state, fields)})
        `;

      yield* runMigrations({ toMigrationInclusive: 141 });

      const after = yield* sql<{ number: number; state: string; payload_json: string }>`
        SELECT number, state, payload_json FROM decisions ORDER BY number
      `;
      const read = after.map(({ number, state, payload_json }) => {
        const stored = JSON.parse(payload_json);
        return [number, state, stored.state, stored.replacedBy ?? null];
      });
      assert.deepStrictEqual(read, [
        [1, "replaced", "replaced", "D-2"],
        [2, "confirmed", "confirmed", null],
        [3, "withdrawn", "withdrawn", null],
        [4, "awaiting", "awaiting", null],
        [5, "confirmed", "confirmed", null],
        [6, "discarded", "discarded", null],
        [7, "replaced", "replaced", "D-8"],
        [8, "replaced", "replaced", "D-9"],
        [9, "confirmed", "confirmed", null],
        [10, "replaced", "replaced", "D-11"],
        [11, "replaced", "replaced", "D-12"],
        [12, "confirmed", "confirmed", null],
        [13, "replaced", "replaced", "D-14"],
        [14, "withdrawn", "withdrawn", null],
      ]);
      const untouched = [3, 5, 7, 8].map((number) => after[number - 1]!.payload_json);
      assert.deepStrictEqual(untouched, [
        payload(3, "withdrawn"),
        payload(5, "confirmed"),
        payload(7, "replaced", { replacedBy: "D-8" }),
        payload(8, "replaced", { replaces: "D-7", replacedBy: "D-9" }),
      ]);

      yield* RetireReplacedDecisions;
      const again = yield* sql<{ payload_json: string }>`
        SELECT payload_json FROM decisions ORDER BY number
      `;
      assert.deepStrictEqual(
        again.map((row) => row.payload_json),
        after.map((row) => row.payload_json),
      );
    }),
  );
});
