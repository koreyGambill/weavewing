import {
  type FeedMessageOrigin,
  type OrchestrationV2Run,
  type ProfileId,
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
import { belongsTo, wakesAcross } from "../profiles/channels.ts";

/** A feed's listening thread, with what decides which messages wake it. */
export interface FeedListener {
  readonly taskId: ScheduledTaskId;
  readonly threadId: string;
  /** The profile it belongs to; undefined for the first. A feed has one listener in each. */
  readonly homeProfileId: ProfileId | undefined;
  /** Null when the thread is gone. */
  readonly runtimeMode: RuntimeMode | null;
  readonly interactionMode: ProviderInteractionMode | null;
  /** It heard too many messages without a person, in this feed or in all of its feeds. */
  readonly paused: boolean;
  /** The owner lets messages from outside this machine wake it here. */
  readonly hearsOutside: boolean;
  /** Posts that agents of other profiles write in a shared feed wake it. */
  readonly hearsProfiles: boolean;
}

/** Where a message was written, and whether the post it answers came from outside. */
export interface MessageSource {
  readonly origin?: FeedMessageOrigin | undefined;
  readonly postOutside?: true | undefined;
  /** The profile it was written in, null for the first; absent when a person wrote it. */
  readonly writtenIn?: ProfileId | null | undefined;
}

/** Whether an agent, or the server, wrote this message in another profile than `home`. */
export const cameFromProfile = (
  { writtenIn }: MessageSource,
  home: ProfileId | null | undefined,
): boolean => writtenIn !== undefined && writtenIn !== (home ?? null);

export const cameFromOutside = ({ origin, postOutside }: MessageSource) =>
  origin === undefined || origin === "outside" || postOutside === true;

/**
 * Why a message may not wake the listening thread, or null when it may. Outside messages need the
 * owner's permission, and an agent here wakes only a thread it could have sent the message to. In a
 * feed shared with another profile that profile's agents wake it anyway, since the owner shared it.
 * This is the one place that decides it: when a message arrives, and again when a run takes it.
 */
export function wakeRefusal(
  source: MessageSource,
  listener: FeedListener,
): "outside" | "permissions" | "profile" | null {
  if (cameFromOutside(source)) return listener.hearsOutside ? null : "outside";
  const { origin } = source;
  const limited = typeof origin === "object" && origin.limited === true;
  if (cameFromProfile(source, listener.homeProfileId) && !limited)
    return listener.hearsProfiles ? null : "profile";
  if (origin === undefined || typeof origin === "string") return null;
  return limited ||
    listener.runtimeMode === null ||
    listener.interactionMode === null ||
    runtimeModeRank(origin.runtimeMode) < runtimeModeRank(listener.runtimeMode) ||
    interactionModeRank(origin.interactionMode) < interactionModeRank(listener.interactionMode)
    ? "permissions"
    : null;
}

/** Every feed's listening tasks, one row per feed and listening thread. */
const feedListeners = (sql: SqlClient.SqlClient): Statement<unknown> =>
  sql`SELECT task_id, thread_id, home_profile_id, json_extract(schedule_json, '$.channelId') AS channel_id
    FROM scheduled_tasks WHERE json_extract(schedule_json, '$.listen') IS NOT NULL
      AND thread_id IS NOT NULL`;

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

/** The listening threads of a feed, at most one in each profile that the feed belongs to. */
export const readFeedListeners = Effect.fn("FeedListeners.read")(function* (channelId: string) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    task_id: ScheduledTaskId;
    thread_id: string;
    home: ProfileId | null;
    runtime_mode: RuntimeMode | null;
    interaction_mode: ProviderInteractionMode | null;
    messages: number;
    thread_messages: number;
    hears_outside: number;
  }>`WITH listeners AS MATERIALIZED (${feedListeners(sql)})
    SELECT l.task_id, l.thread_id, l.home_profile_id AS home, t.runtime_mode, t.interaction_mode,
      coalesce(own.messages, 0) AS messages, coalesce(own.hears_outside, 0) AS hears_outside,
      (SELECT coalesce(sum(heard.thread_messages), 0) FROM channel_listeners heard
        WHERE heard.thread_id = l.thread_id) AS thread_messages
    FROM listeners l JOIN channels c ON c.id = l.channel_id
    LEFT JOIN channel_listeners own
      ON own.channel_id = l.channel_id AND own.thread_id = l.thread_id
    LEFT JOIN orchestration_v2_projection_threads t ON t.thread_id = l.thread_id
    WHERE l.channel_id = ${channelId} ORDER BY l.task_id`;
  const listeners = yield* Effect.forEach(rows, (row) =>
    Effect.gen(function* () {
      const home = row.home ?? undefined;
      const [reach] = yield* sql<{ reads: number; across: number }>`
        SELECT ${belongsTo(sql, sql`${channelId}`, home)} AS reads,
          ${wakesAcross(sql, sql`${channelId}`, home)} AS across`;
      if (reach?.reads !== 1) return [];
      const listener: FeedListener = {
        taskId: row.task_id,
        threadId: row.thread_id,
        homeProfileId: home,
        runtimeMode: row.runtime_mode,
        interactionMode: row.interaction_mode,
        paused:
          row.messages >= MAX_LISTENER_MESSAGES ||
          row.thread_messages >= MAX_LISTENER_THREAD_MESSAGES,
        // Outside programs and linked machines reach only the first profile.
        hearsOutside: row.hears_outside === 1 && home === undefined,
        hearsProfiles: reach.across === 1,
      };
      return [listener];
    }),
  );
  return listeners.flat();
});

/** What the user is told about a feed's listening threads. */
export const listenerStates = Effect.fn("FeedListeners.states")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    channel_id: string;
    thread_id: string;
    messages: number;
    thread_messages: number;
    hears_outside: number;
  }>`SELECT channel_id, thread_id, messages, hears_outside,
      sum(thread_messages) OVER (PARTITION BY thread_id) AS thread_messages
    FROM channel_listeners ORDER BY channel_id, thread_id`;
  const states = new Map<string, { pausedAfter?: number; outsideThreadId?: string }>();
  for (const row of rows) {
    const state = states.get(row.channel_id) ?? {};
    const pausedAfter =
      row.messages >= MAX_LISTENER_MESSAGES
        ? MAX_LISTENER_MESSAGES
        : row.thread_messages >= MAX_LISTENER_THREAD_MESSAGES
          ? MAX_LISTENER_THREAD_MESSAGES
          : undefined;
    states.set(row.channel_id, {
      ...(pausedAfter === undefined ? {} : { pausedAfter }),
      ...(row.hears_outside === 1 ? { outsideThreadId: row.thread_id } : {}),
      ...state,
    });
  }
  return states as ReadonlyMap<string, { pausedAfter?: number; outsideThreadId?: string }>;
});

/** Counts a message without a person that reached this listening thread of the feed. */
export const countListenerMessage = Effect.fn("FeedListeners.count")(function* (
  channelId: string,
  threadId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO channel_listeners (channel_id, thread_id, messages, thread_messages)
    VALUES (${channelId}, ${threadId}, 1, 1)
    ON CONFLICT DO UPDATE SET messages = messages + 1, thread_messages = thread_messages + 1`;
});

/** Lets messages from outside wake this one thread in the feed, or none. */
export const setHearsOutside = Effect.fn("FeedListeners.setHearsOutside")(function* (
  channelId: string,
  threadId: string | null,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`UPDATE channel_listeners SET hears_outside = 0 WHERE channel_id = ${channelId}`;
  if (threadId !== null)
    yield* sql`INSERT INTO channel_listeners (channel_id, thread_id, hears_outside)
      VALUES (${channelId}, ${threadId}, 1) ON CONFLICT DO UPDATE SET hears_outside = 1`;
});

/** Forgets the count and permission of threads that do not listen to the feed any more. */
export const forgetFormerListeners = Effect.fn("FeedListeners.forgetFormer")(function* (
  channelId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`WITH listeners AS MATERIALIZED (${feedListeners(sql)})
    DELETE FROM channel_listeners WHERE channel_id = ${channelId}
      AND thread_id NOT IN (SELECT thread_id FROM listeners WHERE channel_id = ${channelId})`;
});

/**
 * Switches off the listeners whose profile the feed no longer belongs to, says why, and forgets
 * what waits for them. The user set them up, so they stay, and only the user switches them on.
 */
export const stopListenersOutside = Effect.fn("FeedListeners.stopOutside")(function* (
  channelId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const listening = new Set((yield* readFeedListeners(channelId)).map(({ taskId }) => taskId));
  const all = yield* sql<{ task_id: ScheduledTaskId; feed: string; profile: string | null }>`
    SELECT l.task_id, c.name AS feed, (SELECT name FROM profiles
      WHERE CASE WHEN l.home_profile_id IS NULL THEN is_first = 1
        ELSE profile_id = l.home_profile_id END) AS profile
    FROM (${feedListeners(sql)}) AS l JOIN channels c ON c.id = l.channel_id
    WHERE l.channel_id = ${channelId}`;
  const stopped = all.filter(({ task_id }) => !listening.has(task_id));
  for (const { task_id, feed, profile } of stopped) {
    yield* sql`UPDATE scheduled_tasks SET enabled = 0, next_run_at = NULL,
        last_run_error = ${`Off, because # ${feed} no longer belongs to ${profile ?? "this profile"}`}
      WHERE task_id = ${task_id} AND enabled = 1`;
    yield* sql`DELETE FROM scheduled_task_event_subjects WHERE task_id = ${task_id}`;
    yield* sql`DELETE FROM channel_listeners WHERE channel_id = ${channelId}
      AND thread_id = (SELECT thread_id FROM scheduled_tasks WHERE task_id = ${task_id})`;
  }
  return stopped.length > 0;
});

/**
 * Starts the count over for every listening thread of this feed, and the one it shares with its
 * other feeds. Returns the other feeds where such a thread is not paused any more.
 */
export const restartListenerCount = Effect.fn("FeedListeners.restart")(function* (
  channelId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`UPDATE channel_listeners SET messages = 0 WHERE channel_id = ${channelId}`;
  const restarted = yield* sql<{ channel_id: string; thread_id: string; messages: number }>`
    WITH listeners AS MATERIALIZED (${feedListeners(sql)})
    UPDATE channel_listeners SET thread_messages = 0
    WHERE thread_id IN (SELECT thread_id FROM listeners WHERE channel_id = ${channelId})
    RETURNING channel_id, thread_id, messages`;
  return restarted.flatMap((row) =>
    row.channel_id !== channelId && row.messages < MAX_LISTENER_MESSAGES
      ? [{ channelId: row.channel_id, threadId: row.thread_id }]
      : [],
  );
});
