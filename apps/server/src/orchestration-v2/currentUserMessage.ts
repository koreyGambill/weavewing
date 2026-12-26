import type { MessageId, ThreadId } from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { isIdleCompactionMessage } from "./presentedRunSql.ts";

/** The refusal when an agent records a user's outcome with no user message in its turn. */
export const NEEDS_USER_MESSAGE = "Only the user's message in this turn can settle this.";

export interface CurrentUserMessageOptions {
  /**
   * Return the message only when it is the one qualifying user message since this instant, so an
   * outcome the agent records late is not tied to a later, unrelated message.
   */
  readonly soleSince?: string;
  /** A companion message in the same turn may qualify a proposed standing instruction. */
  readonly soleInTurn?: boolean;
}

export type CorrectionPrompt =
  | {
      readonly kind: "current";
      readonly id: MessageId;
      readonly text: string;
      readonly createdAt: string;
      readonly attached: boolean;
    }
  | { readonly kind: "missing" }
  | { readonly kind: "multiple" }
  | { readonly kind: "superseded" };

/** A user message `m` the user wrote themselves, not one a thread, schedule, wake or link sent. */
const userAuthored = (sql: SqlClient.SqlClient) => sql`m.role = 'user'
    AND json_extract(m.payload_json, '$.createdBy') = 'user'
    AND coalesce(json_extract(m.payload_json, '$.origin.kind'), 'user') = 'user'
    AND json_extract(m.payload_json, '$.scheduledTaskId') IS NULL
    AND json_extract(m.payload_json, '$.senderThreadId') IS NULL
    AND json_extract(m.payload_json, '$.linkedSender') IS NULL
    AND json_extract(m.payload_json, '$.delegatedCompletion') IS NULL
    -- Stored messages from retired guest links are not the user's own.
    AND json_extract(m.payload_json, '$.context.guest') IS NULL`;

/** The messages `m` the user wrote whose turn started and was not rewound. */
const deliveredFrom = (sql: SqlClient.SqlClient) => sql`
    FROM orchestration_v2_projection_messages m
    JOIN orchestration_v2_projection_runs own
      ON own.run_id = m.run_id AND own.thread_id = m.thread_id
    -- A queued message merged into another queued run reaches the agent as that run's input.
    LEFT JOIN orchestration_v2_projection_runs merged
      ON merged.run_id = json_extract(own.payload_json, '$.mergedIntoRunId')
        AND merged.thread_id = m.thread_id
        AND m.message_id IN (
          SELECT value FROM json_each(merged.payload_json, '$.inputMessageIds'))
    JOIN orchestration_v2_projection_runs run
      ON run.run_id = coalesce(merged.run_id, own.run_id) AND run.thread_id = m.thread_id
    WHERE ${userAuthored(sql)}
      AND json_extract(m.payload_json, '$.creationSource') IN ('web', 'mobile')
      AND (merged.run_id IS NOT NULL OR json_extract(own.payload_json, '$.mergedIntoRunId') IS NULL)
      AND run.status NOT IN ('rolled_back', 'queued')
      AND json_extract(run.payload_json, '$.startedAt') IS NOT NULL
      AND NOT ${isIdleCompactionMessage(sql, "m")}`;

const carriesContext = (sql: SqlClient.SqlClient) => sql`(
  coalesce(json_array_length(m.payload_json, '$.attachments'), 0) > 0
  OR coalesce(json_array_length(m.payload_json, '$.context.records'), 0) > 0
  OR json_extract(m.payload_json, '$.context.trackedAsk') IS NOT NULL
  OR json_extract(m.payload_json, '$.context.discussAnswers') IS NOT NULL
  OR json_extract(m.payload_json, '$.context.sideChatRefresh') IS NOT NULL
)`;

/** A message the user wrote in a client, as `deliveredUserMessage` reads it. */
export interface DeliveredUserMessage {
  readonly text: string;
  /** It carries attachments, pasted text included, or context such as Discuss references. */
  readonly attached: boolean;
}

/**
 * A message the user wrote in this thread from a web or mobile client, whose turn started and was
 * not rewound, or null. Messages a thread, schedule, wake, link or guest sent never qualify, nor
 * do idle compaction prompts or prompts still queued.
 */
export const deliveredUserMessage = Effect.fnUntraced(function* (
  threadId: ThreadId,
  messageId: MessageId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly text: string | null; readonly attached: number }>`
    SELECT json_extract(m.payload_json, '$.text') AS text, ${carriesContext(sql)} AS attached
    ${deliveredFrom(sql)} AND m.thread_id = ${threadId} AND m.message_id = ${messageId}
  `;
  if (row === undefined || typeof row.text !== "string") return null;
  return { text: row.text, attached: row.attached !== 0 } satisfies DeliveredUserMessage;
});

export type CitedMessage = { readonly threadId: ThreadId } & (
  | {
      readonly author: "user";
      /** When the agent had it: the later of its sending and the start of the turn that took it. */
      readonly receivedAt: string;
      readonly text: string;
      /** The stored JSON of its references and its attachments. */
      readonly context: string | null;
      readonly attachments: string | null;
    }
  /** `unknown` is a message that was rewound or never reached the agent. */
  | { readonly author: "other" | "unknown" }
);

/** Who wrote the messages that agents named as the user's, by ID. One that is gone is left out. */
export const citedMessages = Effect.fnUntraced(function* (messageIds: ReadonlySet<MessageId>) {
  const sql = yield* SqlClient.SqlClient;
  if (messageIds.size === 0) return new Map<MessageId, CitedMessage>();
  const cited = sql`m.message_id IN ${sql.in([...messageIds])}`;
  const rows = yield* sql<{
    readonly id: MessageId;
    readonly threadId: ThreadId;
    readonly authored: number;
    readonly sentAt: string;
    readonly startedAt: string | null;
    readonly text: string | null;
    readonly context: string | null;
    readonly attachments: string | null;
  }>`
    WITH delivered AS (
      SELECT m.message_id, json_extract(run.payload_json, '$.startedAt') AS started_at
      ${deliveredFrom(sql)} AND ${cited}
    )
    SELECT m.message_id AS id, m.thread_id AS "threadId", (${userAuthored(sql)}) AS authored,
      m.created_at AS "sentAt", delivered.started_at AS "startedAt",
      json_extract(m.payload_json, '$.text') AS text,
      json_extract(m.payload_json, '$.context') AS context,
      json_extract(m.payload_json, '$.attachments') AS attachments
    FROM orchestration_v2_projection_messages m
    LEFT JOIN delivered ON delivered.message_id = m.message_id
    WHERE ${cited}
  `;
  return new Map(
    rows.map(
      ({
        id,
        threadId,
        authored,
        sentAt,
        startedAt,
        text,
        ...stored
      }): [MessageId, CitedMessage] => {
        if (authored !== 1) return [id, { threadId, author: "other" }];
        if (startedAt === null || text === null) return [id, { threadId, author: "unknown" }];
        const receivedAt = Date.parse(sentAt) > Date.parse(startedAt) ? sentAt : startedAt;
        return [id, { threadId, author: "user", receivedAt, text, ...stored }];
      },
    ),
  );
});

const readCurrentUserMessage = Effect.fnUntraced(function* (
  threadId: ThreadId,
  options: CurrentUserMessageOptions,
  strictCurrentPrompt: boolean,
) {
  const sql = yield* SqlClient.SqlClient;
  // The stored form, so the bound compares as text and the thread's created_at index can seek it.
  const anchor = options.soleSince === undefined ? Option.none() : DateTime.make(options.soleSince);
  const since = Option.isSome(anchor) ? DateTime.formatIso(anchor.value) : null;
  const qualifying = userAuthored(sql);
  const clientPrompt = sql`json_extract(m.payload_json, '$.creationSource') IN ('web', 'mobile')
    AND NOT ${isIdleCompactionMessage(sql, "m")}`;
  const [row] = yield* sql<{
    readonly current_id: string | null;
    readonly current_text: string | null;
    readonly current_created_at: string | null;
    readonly current_attached: number | null;
    readonly input_count: number;
    readonly since_count: number;
    readonly newest_since: string | null;
  }>`WITH run AS (
        SELECT run_id, payload_json FROM orchestration_v2_projection_runs
        WHERE thread_id = ${threadId} AND status IN ('starting', 'running', 'waiting')
        ORDER BY ordinal DESC LIMIT 1),
      input(message_id) AS (
        SELECT json_extract(payload_json, '$.userMessageId') FROM run
        UNION SELECT i.value FROM run, json_each(run.payload_json, '$.inputMessageIds') i),
      current AS (
        SELECT m.message_id, m.created_at, json_extract(m.payload_json, '$.text') AS text,
          CASE WHEN ${strictCurrentPrompt} THEN ${carriesContext(sql)} ELSE 0 END AS attached
        FROM input
        CROSS JOIN orchestration_v2_projection_messages m ON m.message_id = input.message_id
        WHERE m.thread_id = ${threadId}
          AND ${qualifying}
          AND (NOT ${strictCurrentPrompt} OR (
            json_extract((SELECT payload_json FROM run), '$.startedAt') IS NOT NULL
            AND ${clientPrompt}
          ))
        ORDER BY m.created_at DESC LIMIT ${options.soleInTurn || strictCurrentPrompt ? 2 : 1}),
      since AS (
        SELECT m.message_id FROM orchestration_v2_projection_messages m
        -- A correction needs the newest qualifying prompt, even if a newer one is still queued.
        WHERE m.thread_id = ${threadId}
          AND m.created_at >= CASE WHEN ${strictCurrentPrompt}
            THEN coalesce((SELECT created_at FROM current LIMIT 1), '9999')
            ELSE ${since ?? "9999"} END
          AND ${qualifying}
          AND (NOT ${strictCurrentPrompt} OR (${clientPrompt}))
        ORDER BY m.created_at DESC, m.message_id = (SELECT message_id FROM current LIMIT 1)
        LIMIT ${strictCurrentPrompt ? 1 : 2})
      SELECT (SELECT message_id FROM current LIMIT 1) AS current_id,
        (SELECT text FROM current LIMIT 1) AS current_text,
        (SELECT created_at FROM current LIMIT 1) AS current_created_at,
        (SELECT attached FROM current LIMIT 1) AS current_attached,
        (SELECT count(*) FROM current) AS input_count,
        (SELECT count(*) FROM since) AS since_count,
        (SELECT message_id FROM since LIMIT 1) AS newest_since`;
  return { row, since };
});

/** The user-authored input of the current run, as the per-turn waiting line reads it. */
export const currentUserMessage = Effect.fnUntraced(function* (
  threadId: ThreadId,
  options: CurrentUserMessageOptions = {},
) {
  const { row, since } = yield* readCurrentUserMessage(threadId, options, false);
  if (options.soleInTurn && row?.input_count !== 1) return null;
  const current = (row?.current_id ?? null) as MessageId | null;
  if (options.soleSince === undefined || current === null) return current;
  if (since === null) return null;
  return row?.newest_since === current && row.since_count === 1 ? current : null;
});

/** Corrections use the sole client prompt in the started turn and its original text. */
export const currentCorrectionPrompt = Effect.fnUntraced(function* (threadId: ThreadId) {
  const { row } = yield* readCurrentUserMessage(threadId, {}, true);
  if (row?.input_count === 2) return { kind: "multiple" } satisfies CorrectionPrompt;
  if (
    row === undefined ||
    row.current_id === null ||
    row.current_text === null ||
    row.current_created_at === null
  )
    return { kind: "missing" } satisfies CorrectionPrompt;
  if (row.newest_since !== row.current_id) return { kind: "superseded" } satisfies CorrectionPrompt;
  return {
    kind: "current",
    id: row.current_id as MessageId,
    text: row.current_text,
    createdAt: row.current_created_at,
    attached: row.current_attached === 1,
  } satisfies CorrectionPrompt;
});
