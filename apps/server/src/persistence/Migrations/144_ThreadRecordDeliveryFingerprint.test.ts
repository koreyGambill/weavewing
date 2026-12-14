import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))(
  "144_ThreadRecordDeliveryFingerprint",
  (it) => {
    it.effect(
      "keeps existing deliveries without a fingerprint and accepts writes that omit it",
      () =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* runMigrations({ toMigrationInclusive: 143 });
          yield* sql`
          INSERT INTO thread_record_prompt_deliveries
            (provider_thread_id, native_thread_id, compaction_ordinal)
          VALUES ('before', 'native', 3)
        `;
          yield* runMigrations();
          // The write a build without the column still makes.
          yield* sql`
          INSERT INTO thread_record_prompt_deliveries
            (provider_thread_id, native_thread_id, compaction_ordinal)
          VALUES ('older-build', 'native', 5)
          ON CONFLICT (provider_thread_id, native_thread_id) DO UPDATE SET
            compaction_ordinal = MAX(COALESCE(compaction_ordinal, 0), excluded.compaction_ordinal)
        `;
          const rows = yield* sql<{
            provider_thread_id: string;
            compaction_ordinal: number;
            record_fingerprint: string | null;
          }>`
          SELECT provider_thread_id, compaction_ordinal, record_fingerprint
          FROM thread_record_prompt_deliveries ORDER BY provider_thread_id
        `;
          assert.deepStrictEqual(rows, [
            { provider_thread_id: "before", compaction_ordinal: 3, record_fingerprint: null },
            { provider_thread_id: "older-build", compaction_ordinal: 5, record_fingerprint: null },
          ]);
        }),
    );
  },
);
