import {
  type FeedMessageOrigin,
  type OrchestrationV2Run,
  MAX_LISTENER_MESSAGES,
  MAX_LISTENER_THREAD_MESSAGES,
  type ProviderInteractionMode,
  type RuntimeMode,
  type ScheduledTaskId,
} from "@weave/contracts";
import { latestExecutedRun } from "@weave/shared/orchestrationV2ThreadError";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import type { Statement } from "effect/sql/Statement";

import { interactionModeRank, runtimeModeRank } from "../mcp/delegatedTaskModes.ts";

/** A feed's listening thread, with what decides which messages wake it. */
export interface FeedListener {
  readonly taskId: ScheduledTaskId;
  readonly threadId: string;
  /** Null when the thread is gone. */
  readonly runtimeMode: RuntimeMode | null;
  readonly interactionMode: ProviderInteractionMode | null;
  /** It heard too many messages without a person, in this feed or in all of its feeds. */
  readonly paused: boolean;
  /** The owner lets messages from outside this machine wake it here. */
  readonly hearsOutside: boolean;
}

/** Where a message was written, and whether the post it answers came from outside. */
export interface MessageSource {
  readonly origin?: FeedMessageOrigin | undefined;
  readonly postOutside?: true | undefined;
}

export const cameFromOutside = ({ origin, postOutside }: MessageSource) =>
  origin === undefined || origin === "outside" || postOutside === true;

/**
 * Why a message may not wake the listening thread, or null when it may. Outside messages need the
 * owner's permission, and an agent here wakes only a thread it could have sent the message to. This
 * is the one place that decides it: when a message arrives, and again when a run takes it.
 */
export function wakeRefusal(
  source: MessageSource,
  listener: FeedListener,
): "outside" | "permissions" | null {
  if (cameFromOutside(source)) return listener.hearsOutside ? null : "outside";
  const { origin } = source;
  if (origin === undefined || typeof origin === "string") return null;
  return origin.limited === true ||
    listener.runtimeMode === null ||
    listener.interactionMode === null ||
    runtimeModeRank(origin.runtimeMode) < runtimeModeRank(listener.runtimeMode) ||
    interactionModeRank(origin.interactionMode) < interactionModeRank(listener.interactionMode)
    ? "permissions"
    : null;
}

/** Every feed's listening task, one row per feed. */
export const feedListeners = (sql: SqlClient.SqlClient): Statement<unknown> =>
  sql`SELECT task_id, thread_id, json_extract(schedule_json, '$.channelId') AS channel_id
    FROM scheduled_tasks WHERE json_extract(schedule_json, '$.listen') IS NOT NULL
      AND thread_id IS NOT NULL`;

/** Messages the feed's listening thread heard without a person in all of its feeds together. */
export const threadMessages = (sql: SqlClient.SqlClient, channelId: Statement<unknown>) =>
  sql`(SELECT COALESCE(SUM(heard.listener_thread_messages), 0)
    FROM listeners mine JOIN listeners every ON every.thread_id = mine.thread_id
    JOIN channels heard ON heard.id = every.channel_id
    WHERE mine.channel_id = ${channelId})`;

/**
 * Feeds whose messages wait because their listening thread's folder could not be set up, with that
 * thread. The orchestrator starts no turn there until it has one, while a thread that merely works
 * takes them when its turn ends. Reads runs only for threads that messages wait for.
 */
export const feedsWithoutFolder = Effect.fn("FeedListeners.withoutFolder")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const waiting = yield* sql<{ channel_id: string; thread_id: string }>`
    WITH listeners AS MATERIALIZED (${feedListeners(sql)})
    SELECT l.channel_id, l.thread_id FROM listeners l
    JOIN scheduled_task_event_subjects s ON s.task_id = l.task_id
      AND s.subject = 'channel:' || l.channel_id AND s.event_json IS NOT NULL
    JOIN orchestration_v2_projection_threads t ON t.thread_id = l.thread_id
    WHERE json_extract(t.payload_json, '$.worktreePath') IS NULL`;
  const feeds = new Map<string, string>();
  for (const { channel_id, thread_id } of waiting) {
    const runs = yield* sql<{
      status: OrchestrationV2Run["status"];
      ordinal: number;
      started_at: string | null;
      completed_at: string | null;
      preparation: string | null;
    }>`SELECT status, ordinal, json_extract(payload_json, '$.startedAt') AS started_at,
        json_extract(payload_json, '$.completedAt') AS completed_at,
        json_extract(payload_json, '$.workspacePreparation.type') AS preparation
      FROM orchestration_v2_projection_runs WHERE thread_id = ${thread_id}`;
    const time = (at: string | null) => (at === null ? null : DateTime.makeUnsafe(at));
    const latest = latestExecutedRun(
      runs.map((run) => ({
        ...run,
        startedAt: time(run.started_at),
        completedAt: time(run.completed_at),
      })),
    );
    if (
      (latest?.status === "failed" || latest?.status === "interrupted") &&
      latest.preparation === "worktree"
    ) {
      feeds.set(channel_id, thread_id);
    }
  }
  return feeds as ReadonlyMap<string, string>;
});

export const readFeedListener = Effect.fn("FeedListeners.read")(function* (channelId: string) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    task_id: ScheduledTaskId;
    thread_id: string;
    runtime_mode: RuntimeMode | null;
    interaction_mode: ProviderInteractionMode | null;
    messages: number;
    thread_messages: number;
    outside_thread_id: string | null;
  }>`WITH listeners AS MATERIALIZED (${feedListeners(sql)})
    SELECT l.task_id, l.thread_id, t.runtime_mode, t.interaction_mode,
      c.listener_messages AS messages, c.listener_outside_thread_id AS outside_thread_id,
      ${threadMessages(sql, sql`c.id`)} AS thread_messages
    FROM listeners l JOIN channels c ON c.id = l.channel_id
    LEFT JOIN orchestration_v2_projection_threads t ON t.thread_id = l.thread_id
    WHERE l.channel_id = ${channelId}`;
  if (row === undefined) return null;
  const listener: FeedListener = {
    taskId: row.task_id,
    threadId: row.thread_id,
    runtimeMode: row.runtime_mode,
    interactionMode: row.interaction_mode,
    paused:
      row.messages >= MAX_LISTENER_MESSAGES || row.thread_messages >= MAX_LISTENER_THREAD_MESSAGES,
    hearsOutside: row.outside_thread_id === row.thread_id,
  };
  return listener;
});

/** Counts a message without a person that reached the feed's listening thread. */
export const countListenerMessage = Effect.fn("FeedListeners.count")(function* (channelId: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`UPDATE channels SET listener_messages = listener_messages + 1,
    listener_thread_messages = listener_thread_messages + 1 WHERE id = ${channelId}`;
});

/**
 * Starts the count over in this feed, and the shared one in every feed of its listening thread.
 * Returns the feeds that are not paused any more, this one among them.
 */
export const restartListenerCount = Effect.fn("FeedListeners.restart")(function* (
  channelId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`UPDATE channels SET listener_messages = 0 WHERE id = ${channelId}`;
  return yield* sql<{ id: string }>`WITH listeners AS MATERIALIZED (${feedListeners(sql)})
    UPDATE channels SET listener_thread_messages = 0
    WHERE id = ${channelId} OR id IN (
      SELECT every.channel_id FROM listeners mine
      JOIN listeners every ON every.thread_id = mine.thread_id
      WHERE mine.channel_id = ${channelId})
    RETURNING id, listener_messages`.pipe(
    Effect.map((rows) =>
      (rows as ReadonlyArray<{ id: string; listener_messages: number }>)
        .filter((row) => row.listener_messages < MAX_LISTENER_MESSAGES)
        .map((row) => row.id),
    ),
  );
});
