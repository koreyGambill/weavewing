import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as Sqlite from "../persistence/Sqlite.ts";
import { THREAD_ERASURE } from "./threadErasure.ts";

const readTables = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly table: string; readonly column: string }>`
    SELECT tables.name AS "table", columns.name AS "column"
    FROM sqlite_master AS tables, pragma_table_info(tables.name) AS columns
    WHERE tables.type = 'table'`;
  return Map.groupBy(rows, ({ table }) => table);
});

it.effect("says of every table whether erasing a thread reaches it", () =>
  Effect.gen(function* () {
    const tables = yield* readTables;
    assert.deepEqual([...tables.keys()].toSorted(), Object.keys(THREAD_ERASURE).toSorted());
    for (const [table, fate] of Object.entries(THREAD_ERASURE)) {
      const columns = tables.get(table)!.map(({ column }) => column);
      const named =
        "erased" in fate ? [fate.erased].flat() : "emptied" in fate ? [fate.emptied] : [];
      assert.includeMembers(columns, named, table);
      if ("follows" in fate) assert.property(THREAD_ERASURE, fate.follows, table);
    }
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

/** Not a provider's own id for its side of the conversation. */
const OUR_THREAD = /(?<!provider_|native_)thread_id$/;
/** Tables that name a thread and still keep their rows, each for the reason in the list. */
const NAMES_A_THREAD_AND_STAYS = [
  "channel_listeners",
  "channels",
  "decisions",
  "incidents",
  "notifications",
  "orchestration_group_membership_projection",
  "orchestration_v2_command_receipts",
  "orchestration_v2_legacy_imports",
  "orchestration_v2_projection_checkpoint_scopes",
  "scheduled_task_runs",
  "scheduled_tasks",
  "thread_reply_requests",
];

it.effect("keeps rows that name a thread only where that was decided", () =>
  Effect.gen(function* () {
    const staying = [...(yield* readTables)].flatMap(([table, rows]) =>
      "stays" in THREAD_ERASURE[table]! && rows.some(({ column }) => OUR_THREAD.test(column))
        ? [table]
        : [],
    );
    assert.deepEqual(staying.toSorted(), NAMES_A_THREAD_AND_STAYS);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);
