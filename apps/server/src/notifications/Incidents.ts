import {
  type ChannelBanner,
  type IncidentAuthor,
  ChannelIncident,
  MAX_CHANNEL_INCIDENTS,
  NotificationSource,
  type ProfileId,
  type ThreadId,
} from "@weave/contracts";
import { LOCAL_CLI_LABEL, plainLine, recordedSenderName } from "@weave/shared/feedSender";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

/** How long clients still hear of an incident that ended, so what recovered overnight is news. */
export const ENDED_INCIDENT_SHOWN_MS = 24 * 60 * 60 * 1000;
/** A banner has room for two lines, and its hover for a paragraph. */
const SUMMARY_LENGTH = 600;
/**
 * After this long without news, an incident that the user has seen and no agent works on is taken
 * for settled, so the next report is a new failure and rings.
 */
const FORGOTTEN_AFTER_MS = 12 * 60 * 60 * 1000;
/** After this long it ends by itself. */
const ABANDONED_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
/**
 * How many incidents one sender may have open that the user has not seen. Its further urgent alerts
 * still arrive as alerts, within the feed's hourly limit, but stand in no banner.
 */
export const MAX_OPEN_INCIDENTS_PER_SENDER = 10;
/** What the user has to do once the agent on an incident failed. */
export const WORKER_FAILED_NEED = "Continue the thread, or look at it yourself";

const ALERTS_BANNER: ChannelBanner = { size: "large", color: "red", priority: "high" };
const FEED_BANNER: ChannelBanner = { size: "off", color: "neutral", priority: "normal" };
export const defaultBanner = (alerts: boolean) => (alerts ? ALERTS_BANNER : FEED_BANNER);

export interface IncidentRow {
  readonly id: string;
  readonly channel_id: string;
  readonly channel_sequence: number;
  readonly incident_key: string;
  readonly title: string;
  readonly summary: string;
  /** The alert's source when its sender wrote last, or the agent that did. */
  readonly said_by_json: string;
  /** The profile whose agents may know of an incident in Alerts, as its post says. */
  readonly author_profile_id: ProfileId | null;
  readonly need: string | null;
  readonly need_by_json: string | null;
  readonly worker_thread_id: string | null;
  /** The failed turn of its worker that the user was called for, so no turn calls twice. */
  readonly worker_failed_run_id: string | null;
  readonly opened_at: string;
  readonly updated_at: string;
  readonly loud_at: string;
  readonly ended_at: string | null;
  readonly ended_by_json: string | null;
  /** Read from its alert, for clients only. */
  readonly seen_at?: string | null;
}

/** News of an incident. An absent field stays as it is; `need: null` says the user is not needed. */
export interface IncidentNews {
  readonly title?: string | undefined;
  readonly summary?: string | undefined;
  readonly need?: string | null | undefined;
  /** The source of whoever says this. What it leaves out keeps its own author. */
  readonly by: string;
}

/** News is loud only when the user is newly needed; everything else changes the banner quietly. */
export const isLoudNews = (open: Pick<IncidentRow, "need">, news: Pick<IncidentNews, "need">) =>
  news.need !== undefined && news.need !== null && news.need !== open.need;

/** A text has the author who wrote it last; whoever only acts is not its author. */
const authorAfter = (row: IncidentRow, news: IncidentNews) =>
  news.title === undefined && news.summary === undefined ? row.said_by_json : news.by;

export type IncidentStep = "take-on" | "news" | "end";

/**
 * Why an agent's thread may not do this to an open incident, or null when it may. The sender and the
 * worker add news and end it; anyone else first takes it on, unless its worker still works.
 */
export function incidentRefusal(input: {
  readonly step: IncidentStep;
  readonly threadId: ThreadId;
  readonly isSender: boolean;
  readonly workerThreadId: string | null;
  readonly workerWorks: boolean;
}): "incident-taken" | "not-your-incident" | null {
  const isWorker = input.workerThreadId === input.threadId;
  if (input.step === "take-on")
    return isWorker || input.workerThreadId === null || !input.workerWorks
      ? null
      : "incident-taken";
  return isWorker || input.isSender ? null : "not-your-incident";
}

// Hidden characters could turn a text around or draw over what the banner itself says.
const plain = (text: string) => plainLine(text).toWellFormed();
function cut(text: string) {
  const line = plain(text);
  return line.length <= SUMMARY_LENGTH
    ? line
    : `${line
        .slice(0, SUMMARY_LENGTH - 1)
        .trimEnd()
        .toWellFormed()}…`;
}
const decodeIncident = Schema.decodeUnknownEffect(ChannelIncident);
const decodeSource = Schema.decodeUnknownEffect(Schema.fromJsonString(NotificationSource));

const authorOf = (source: NotificationSource): IncidentAuthor => {
  if (source.kind === "agent") return { kind: "agent", threadId: source.threadId };
  if (source.kind !== "report") return { kind: "program", name: null };
  const { authorKind: kind, authorId: id } = source;
  if (kind === "user") return { kind };
  if (kind === "agent") return { kind, threadId: id };
  if (source.origin === "here" && id === LOCAL_CLI_LABEL) return { kind: "program", name: null };
  // Without an origin the guard against borrowed names applies, so none can call itself Weavewing.
  return { kind: "program", name: recordedSenderName({ author: { kind, id } }) };
};

const storedAuthor = (json: string | null) =>
  json === null ? Effect.succeed(null) : decodeSource(json).pipe(Effect.map(authorOf));

export const toIncident = Effect.fnUntraced(function* (row: IncidentRow) {
  return yield* decodeIncident({
    id: row.id,
    postId: row.channel_sequence,
    title: plain(row.title) || "Incident",
    summary: cut(row.summary),
    saidBy: yield* storedAuthor(row.said_by_json),
    need: plain(row.need ?? "") || null,
    needBy: yield* storedAuthor(row.need_by_json),
    workerThreadId: row.worker_thread_id,
    openedAt: row.opened_at,
    updatedAt: row.updated_at,
    loudAt: row.loud_at,
    seenAt: row.seen_at ?? null,
    endedAt: row.ended_at,
    endedBy: yield* storedAuthor(row.ended_by_json),
  });
});

/** Each query runs in its caller's transaction. */
export const incidentStore = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const openByKey = Effect.fnUntraced(function* (
    channelId: string,
    key: string,
    /** The profile it must have come from, when a program names it by a key of its own choice. */
    from?: { readonly home: ProfileId | undefined },
  ) {
    const [row] = yield* sql<IncidentRow>`SELECT * FROM incidents
      WHERE channel_id = ${channelId} AND incident_key = ${key} AND ended_at IS NULL
        AND ${from === undefined ? sql`1 = 1` : sql`author_profile_id IS ${from.home ?? null}`}`;
    return row;
  });

  const openByPost = Effect.fnUntraced(function* (channelId: string, postId: number) {
    const [row] = yield* sql<IncidentRow>`SELECT * FROM incidents
      WHERE channel_id = ${channelId} AND channel_sequence = ${postId} AND ended_at IS NULL`;
    return row;
  });

  const change = Effect.fnUntraced(function* (
    open: IncidentRow,
    news: IncidentNews & {
      readonly postId?: number;
      readonly workerThreadId?: ThreadId;
      readonly home?: ProfileId | null;
    },
    now: string,
    loud: boolean,
  ) {
    yield* sql`UPDATE incidents SET
      title = ${news.title ?? open.title},
      summary = ${news.summary === undefined ? open.summary : cut(news.summary)},
      said_by_json = ${authorAfter(open, news)},
      need = ${news.need === undefined ? open.need : news.need},
      need_by_json = ${news.need === undefined ? open.need_by_json : news.need === null ? null : news.by},
      channel_sequence = ${news.postId ?? open.channel_sequence},
      worker_thread_id = ${news.workerThreadId ?? open.worker_thread_id},
      author_profile_id = ${news.home === undefined ? open.author_profile_id : news.home},
      updated_at = ${now}, loud_at = ${loud ? now : open.loud_at}
      WHERE id = ${open.id}`;
  });

  const open = Effect.fnUntraced(function* (
    input: {
      readonly id: string;
      readonly channelId: string;
      readonly postId: number;
      readonly key: string;
      readonly title: string;
      readonly summary: string;
      readonly by: string;
      readonly home: ProfileId | null;
      readonly need: string | null;
    },
    now: string,
  ) {
    // A key starts with the line that names its sender.
    const sender = input.key.slice(0, input.key.indexOf("\n") + 1);
    const [count] = yield* sql<{ open: number }>`SELECT count(*) AS open FROM incidents i
      JOIN notifications n ON n.channel_id = i.channel_id AND n.channel_sequence = i.channel_sequence
      WHERE i.ended_at IS NULL AND instr(i.incident_key, ${sender}) = 1
        AND i.author_profile_id IS ${input.home}
        AND n.read_at IS NULL AND n.dismissed_at IS NULL`;
    if ((count?.open ?? 0) >= MAX_OPEN_INCIDENTS_PER_SENDER) return;
    yield* sql`INSERT INTO incidents (id, channel_id, channel_sequence, incident_key, title, summary,
        said_by_json, need, need_by_json, opened_at, updated_at, loud_at, author_profile_id)
      VALUES (${input.id}, ${input.channelId}, ${input.postId}, ${input.key}, ${input.title},
        ${cut(input.summary)}, ${input.by}, ${input.need}, ${input.need === null ? null : input.by}, ${now}, ${now}, ${now}, ${input.home})`;
  });

  /** Open incidents this thread took on. */
  const openByWorker = (threadId: ThreadId) =>
    sql<IncidentRow>`SELECT * FROM incidents
      WHERE worker_thread_id = ${threadId} AND ended_at IS NULL`;

  /**
   * The turn of its worker failed, which the app itself says. What the agent asked for before that
   * still has to be done, so it stays.
   */
  const workerFailed = (row: IncidentRow, runId: string, now: string, loud: boolean) =>
    sql`UPDATE incidents SET need = coalesce(need, ${WORKER_FAILED_NEED}),
      worker_failed_run_id = ${runId}, updated_at = ${now},
      loud_at = ${loud ? now : row.loud_at} WHERE id = ${row.id}`;

  /** Threads on open incidents, each with its latest turn that started. */
  const workerRuns = () =>
    sql<{ thread_id: string; run_id: string; status: string }>`
      SELECT r.thread_id, r.run_id, r.status FROM orchestration_v2_projection_runs r
      JOIN (SELECT DISTINCT worker_thread_id FROM incidents
        WHERE ended_at IS NULL AND worker_thread_id IS NOT NULL) i
        ON r.thread_id = i.worker_thread_id
      WHERE r.ordinal = (SELECT max(ordinal) FROM orchestration_v2_projection_runs
        WHERE thread_id = i.worker_thread_id AND status <> 'queued')`;

  /** Whether the user has seen it, no agent works on it and nobody had news for that long. */
  const isLeftAlone = Effect.fnUntraced(function* (row: IncidentRow, now: string, forMs: number) {
    if (Date.parse(now) - Date.parse(row.updated_at) < forMs) return false;
    const [waits] = yield* sql`SELECT 1 FROM notifications
      WHERE channel_id = ${row.channel_id} AND channel_sequence = ${row.channel_sequence}
        AND read_at IS NULL AND dismissed_at IS NULL`;
    if (waits !== undefined) return false;
    const [works] = yield* sql`SELECT 1 FROM orchestration_v2_projection_threads t
      WHERE t.thread_id = ${row.worker_thread_id} AND t.archived_at IS NULL AND t.deleted_at IS NULL
        AND (EXISTS (SELECT 1 FROM orchestration_v2_projection_runs r
            WHERE r.thread_id = t.thread_id
              AND r.status IN ('preparing', 'starting', 'running', 'waiting'))
          OR EXISTS (SELECT 1 FROM orchestration_v2_projection_provider_threads p
            WHERE p.thread_id = t.thread_id AND CASE WHEN json_valid(p.payload_json)
              THEN json_array_length(p.payload_json, '$.pendingBackgroundTasks') > 0 ELSE 0 END))`;
    return works === undefined;
  });
  const isForgotten = (row: IncidentRow, now: string) => isLeftAlone(row, now, FORGOTTEN_AFTER_MS);
  const abandoned = Effect.fnUntraced(function* (now: string) {
    const old = yield* sql<IncidentRow>`SELECT * FROM incidents WHERE ended_at IS NULL
      AND julianday(updated_at) <= julianday(${now}) - ${ABANDONED_AFTER_MS / 86_400_000}`;
    return yield* Effect.filter(old, (row) => isLeftAlone(row, now, ABANDONED_AFTER_MS));
  });

  const end = Effect.fnUntraced(function* (row: IncidentRow, news: IncidentNews, now: string) {
    yield* sql`UPDATE incidents SET ended_at = ${now}, ended_by_json = ${news.by},
      updated_at = ${now}, need = NULL, need_by_json = NULL,
      title = ${news.title ?? row.title},
      said_by_json = ${authorAfter(row, news)},
      summary = ${news.summary === undefined ? row.summary : cut(news.summary)}
      WHERE id = ${row.id}`;
    yield* sql`DELETE FROM incidents
      WHERE ended_at IS NOT NULL AND julianday(ended_at) < julianday(${now}) - 1`;
  });

  /** Nothing is left to tell the user, because they closed it or deleted its post. */
  const forget = (channelId: string, postId: number) =>
    sql`DELETE FROM incidents WHERE channel_id = ${channelId} AND channel_sequence = ${postId}
      RETURNING id`;

  /**
   * By channel: what is open, first what the user has not seen, then what ended lately, each newest
   * first. Says how many more are open than there is room for.
   */
  const shown = Effect.fnUntraced(function* (
    endedAfter: string,
    now: string,
    /** Which of them the reader may know; all of them for the user. */
    readable: Statement.Fragment,
  ) {
    const rows = yield* sql<IncidentRow & { readonly open_count: number }>`
      WITH shown AS (
        SELECT i.*, coalesce(n.read_at, n.dismissed_at,
          CASE WHEN julianday(n.snoozed_until) > julianday(${now}) THEN ${now} END) AS seen_at
        FROM incidents i LEFT JOIN notifications n
          ON n.channel_id = i.channel_id AND n.channel_sequence = i.channel_sequence
        WHERE (i.ended_at IS NULL OR i.ended_at > ${endedAfter}) AND ${readable}
      )
      SELECT * FROM (
        SELECT *, count(CASE WHEN ended_at IS NULL THEN 1 END) OVER (PARTITION BY channel_id)
            AS open_count,
          row_number() OVER (PARTITION BY channel_id ORDER BY ended_at IS NOT NULL,
            ended_at IS NULL AND seen_at IS NOT NULL, updated_at DESC) AS place
        FROM shown
      ) WHERE place <= ${MAX_CHANNEL_INCIDENTS} ORDER BY channel_id, place`;
    const byChannel = new Map<
      string,
      { readonly incidents: Array<ChannelIncident>; readonly leftOut: number }
    >();
    for (const row of rows) {
      const incident = yield* toIncident(row).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Skipping an incident that does not decode", {
            id: row.id,
            errorTag: error._tag,
          }).pipe(Effect.as(null)),
        ),
      );
      if (incident === null) continue;
      const channel = byChannel.get(row.channel_id);
      if (channel === undefined)
        byChannel.set(row.channel_id, {
          incidents: [incident],
          leftOut: Math.max(0, row.open_count - MAX_CHANNEL_INCIDENTS),
        });
      else channel.incidents.push(incident);
    }
    return byChannel;
  });

  return {
    openByKey,
    openByPost,
    openByWorker,
    open,
    change,
    workerFailed,
    workerRuns,
    isForgotten,
    abandoned,
    end,
    forget,
    shown,
  };
});
