import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";
import closeEndedReplyRequests from "./154_CloseEndedReplyRequests.ts";

it.effect("closes only requests whose reading turn ended before the update", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations();
    const turns = [
      { id: "answered", status: "completed", endedMinutesAgo: 1 },
      { id: "failed", status: "failed", endedMinutesAgo: 1 },
      { id: "stopped-long-ago", status: "cancelled", endedMinutesAgo: 60 },
      { id: "cut-by-the-update", status: "cancelled", endedMinutesAgo: 1 },
      { id: "running", status: "running", endedMinutesAgo: null },
    ];
    for (const [ordinal, { id, status, endedMinutesAgo }] of turns.entries()) {
      yield* sql`
        INSERT INTO orchestration_v2_projection_runs
          (run_id, thread_id, ordinal, provider, status, requested_at, completed_at, payload_json)
        VALUES (${id}, 'lead', ${ordinal}, 'codex', ${status}, '2026-12-25T00:00:00.000Z',
          strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ${endedMinutesAgo === null ? null : `-${endedMinutesAgo} minutes`}),
          '{}')
      `;
      yield* sql`
        INSERT INTO orchestration_v2_projection_messages
          (message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json)
        VALUES (${id}, 'lead', ${id}, 'user', 0, '2026-12-25', '2026-12-25', '{}')
      `;
      yield* sql`
        INSERT INTO thread_reply_requests
          (message_id, sender_thread_id, target_thread_id, created_at)
        VALUES (${id}, 'helper', 'lead', '2026-12-25T00:00:00.000Z')
      `;
    }

    yield* closeEndedReplyRequests;

    expect(
      yield* sql`
        SELECT message_id FROM thread_reply_requests WHERE delivered_at IS NULL ORDER BY message_id
      `,
    ).toEqual([{ message_id: "cut-by-the-update" }, { message_id: "running" }]);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
