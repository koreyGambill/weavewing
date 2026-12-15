import type { MessageId, ThreadId } from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

/**
 * Stores a user message and the run it started, as the projections hold them. By default the
 * user typed it in the web client and its run is running; `payload` adds or overrides message
 * fields, such as `attachments` or `origin`.
 */
export const storeUserMessage = Effect.fn("currentUserMessage.testkit.storeUserMessage")(function* (
  threadId: ThreadId,
  messageId: MessageId,
  text: string,
  options: {
    readonly runStatus?: string;
    readonly started?: boolean;
    readonly payload?: Record<string, unknown>;
  } = {},
) {
  const sql = yield* SqlClient.SqlClient;
  const now = DateTime.formatIso(yield* DateTime.now);
  const runId = `run-${messageId}`;
  const run = yield* encodeJson({
    userMessageId: messageId,
    startedAt: options.started === false ? null : now,
  });
  const message = yield* encodeJson({
    id: messageId,
    threadId,
    runId,
    role: "user",
    text,
    attachments: [],
    createdBy: "user",
    creationSource: "web",
    ...options.payload,
  });
  yield* sql`
    INSERT INTO orchestration_v2_projection_runs
      (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
    VALUES (${runId}, ${threadId},
      (SELECT coalesce(max(ordinal), 0) + 1 FROM orchestration_v2_projection_runs
        WHERE thread_id = ${threadId}),
      'codex', ${options.runStatus ?? "running"}, ${now}, ${run})
  `;
  yield* sql`
    INSERT INTO orchestration_v2_projection_messages
      (message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json)
    VALUES (${messageId}, ${threadId}, ${runId}, 'user', 0, ${now}, ${now}, ${message})
  `;
});
