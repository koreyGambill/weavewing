import { filedTasksFromToolItem } from "@weave/shared/toolOutput";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

const encodeIds = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const candidates = yield* sql<{
    readonly turn_item_id: string;
    readonly tool_name: string | null;
    readonly output_json: string | null;
  }>`
    SELECT turn_item_id, json_extract(payload_json, '$.toolName') AS tool_name,
      payload_json -> '$.output' AS output_json
    FROM orchestration_v2_projection_turn_items
    WHERE type = 'dynamic_tool' AND status = 'completed'
      AND json_valid(payload_json)
      AND inline_work_output = 0 AND instr(payload_json, 'filedTasks') > 0
  `;
  const ids = candidates
    .filter(
      (row) =>
        row.output_json !== null &&
        filedTasksFromToolItem({ toolName: row.tool_name, output: JSON.parse(row.output_json) })
          .length > 0,
    )
    .map((row) => row.turn_item_id);
  if (ids.length === 0) return;
  const idsJson = yield* encodeIds(ids);
  yield* sql`
    UPDATE orchestration_v2_projection_turn_items
    SET inline_work_output = 1
    WHERE turn_item_id IN (SELECT value FROM json_each(${idsJson}))
  `;
});
