import {
  type ChannelBanner,
  ChannelIncident,
  MAX_CHANNEL_INCIDENTS,
  NotificationSource,
  type ThreadId,
} from "@weave/contracts";
import { LOCAL_CLI_LABEL, recordedSenderName } from "@weave/shared/feedSender";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

/** How long clients still hear of an incident that ended, so what recovered overnight is news. */
export const ENDED_INCIDENT_SHOWN_MS = 24 * 60 * 60 * 1000;
/** A banner has room for two lines, and its hover for a paragraph. */
const SUMMARY_LENGTH = 600;
/**
 * How many incidents one sender may have open. Its further urgent alerts still arrive as alerts,
 * within the feed's hourly limit, but stand in no banner.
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
  readonly need: string | null;
  readonly worker_thread_id: string | null;
  readonly opened_at: string;
  readonly updated_at: string;
  readonly loud_at: string;
  readonly ended_at: string | null;
  /** Read from its alert, for clients only. */
  readonly seen_at?: string | null;
}

/** News of an incident. An absent field stays as it is; `need: null` says the user is not needed. */
export interface IncidentNews {
  readonly title?: string | undefined;
  readonly summary?: string | undefined;
  readonly need?: string | null | undefined;
}

/** News is loud only when the user is newly needed; everything else changes the banner quietly. */
export const isLoudNews = (open: Pick<IncidentRow, "need">, news: IncidentNews) =>
  news.need !== undefined && news.need !== null && news.need !== open.need;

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

/**
 * One line of plain words. Hidden characters go, because they could turn the text around or draw
 * over what the banner itself says.
 */
const plain = (text: string) =>
  text
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, " ")
    .trim()
    .toWellFormed();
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

const saidBy = (source: NotificationSource): ChannelIncident["saidBy"] => {
  if (source.kind === "agent") return { kind: "agent", threadId: source.threadId };
  if (source.kind !== "report") return { kind: "program", name: null };
  const { authorKind: kind, authorId: id } = source;
  if (kind === "user") return { kind };
  if (kind === "agent") return { kind, threadId: id };
  if (source.origin === "here" && id === LOCAL_CLI_LABEL) return { kind: "program", name: null };
  // Without an origin the guard against borrowed names applies, so none can call itself Weavewing.
  return { kind: "program", name: recordedSenderName({ author: { kind, id } }) };
};

export const toIncident = Effect.fnUntraced(function* (row: IncidentRow) {
  return yield* decodeIncident({
    id: row.id,
    postId: row.channel_sequence,
    title: plain(row.title) || "Incident",
    summary: cut(row.summary),
    saidBy: saidBy(yield* decodeSource(row.said_by_json)),
    need: row.need,
    workerThreadId: row.worker_thread_id,
    openedAt: row.opened_at,
    updatedAt: row.updated_at,
    loudAt: row.loud_at,
    seenAt: row.seen_at ?? null,
    endedAt: row.ended_at,
  });
});

/** Each query runs in its caller's transaction. */
export const incidentStore = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const openByKey = Effect.fnUntraced(function* (channelId: string, key: string) {
    const [row] = yield* sql<IncidentRow>`SELECT * FROM incidents
      WHERE channel_id = ${channelId} AND incident_key = ${key} AND ended_at IS NULL`;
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
      readonly saidBy?: string | undefined;
      readonly postId?: number;
      readonly workerThreadId?: ThreadId;
    },
    now: string,
  ) {
    const loud = isLoudNews(open, news);
    yield* sql`UPDATE incidents SET
      title = ${news.title ?? open.title},
      summary = ${news.summary === undefined ? open.summary : cut(news.summary)},
      need = ${news.need === undefined ? open.need : news.need},
      said_by_json = ${news.saidBy ?? open.said_by_json},
      channel_sequence = ${news.postId ?? open.channel_sequence},
      worker_thread_id = ${news.workerThreadId ?? open.worker_thread_id},
      updated_at = ${now}, loud_at = ${loud ? now : open.loud_at}
      WHERE id = ${open.id}`;
    return { loud };
  });

  const open = Effect.fnUntraced(function* (
    input: {
      readonly id: string;
      readonly channelId: string;
      readonly postId: number;
      readonly key: string;
      readonly title: string;
      readonly summary: string;
      readonly saidBy: string;
      readonly need: string | null;
    },
    now: string,
  ) {
    // A key starts with the line that names its sender.
    const sender = input.key.slice(0, input.key.indexOf("\n") + 1);
    const [count] = yield* sql<{ open: number }>`SELECT count(*) AS open FROM incidents
      WHERE ended_at IS NULL AND instr(incident_key, ${sender}) = 1`;
    if ((count?.open ?? 0) >= MAX_OPEN_INCIDENTS_PER_SENDER) return;
    yield* sql`INSERT INTO incidents (id, channel_id, channel_sequence, incident_key, title, summary,
        said_by_json, need, opened_at, updated_at, loud_at)
      VALUES (${input.id}, ${input.channelId}, ${input.postId}, ${input.key}, ${input.title},
        ${cut(input.summary)}, ${input.saidBy}, ${input.need}, ${now}, ${now}, ${now})`;
  });

  /** Open incidents this thread took on. */
  const openByWorker = (threadId: ThreadId) =>
    sql<IncidentRow>`SELECT * FROM incidents
      WHERE worker_thread_id = ${threadId} AND ended_at IS NULL`;

  /** Calls the user although nobody wrote anything new. */
  const ring = (id: string, need: string, now: string) =>
    sql`UPDATE incidents SET need = ${need}, updated_at = ${now}, loud_at = ${now} WHERE id = ${id}`;

  const end = Effect.fnUntraced(function* (
    row: IncidentRow,
    news: IncidentNews & { readonly saidBy?: string | undefined },
    now: string,
  ) {
    yield* sql`UPDATE incidents SET ended_at = ${now}, updated_at = ${now}, need = NULL,
      title = ${news.title ?? row.title},
      said_by_json = ${news.saidBy ?? row.said_by_json},
      summary = ${news.summary === undefined ? row.summary : cut(news.summary)}
      WHERE id = ${row.id}`;
    yield* sql`DELETE FROM incidents
      WHERE ended_at IS NOT NULL AND julianday(ended_at) < julianday(${now}) - 1`;
  });

  /** The user closed it or deleted its post, so there is nothing left to tell them. */
  const forget = (channelId: string, postId: number) =>
    sql`DELETE FROM incidents WHERE channel_id = ${channelId} AND channel_sequence = ${postId}`;

  /** By channel: what is open, then what ended lately, each newest first. */
  const shown = Effect.fnUntraced(function* (endedAfter: string, now: string) {
    const rows = yield* sql<IncidentRow>`SELECT * FROM (
        SELECT i.*, coalesce(n.read_at, n.dismissed_at,
          CASE WHEN julianday(n.snoozed_until) > julianday(${now}) THEN ${now} END) AS seen_at,
          row_number() OVER (
            PARTITION BY i.channel_id ORDER BY i.ended_at IS NOT NULL, i.updated_at DESC
          ) AS place
        FROM incidents i LEFT JOIN notifications n
          ON n.channel_id = i.channel_id AND n.channel_sequence = i.channel_sequence
        WHERE i.ended_at IS NULL OR i.ended_at > ${endedAfter}
      ) WHERE place <= ${MAX_CHANNEL_INCIDENTS} ORDER BY channel_id, place`;
    const byChannel = new Map<string, Array<ChannelIncident>>();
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
      const incidents = byChannel.get(row.channel_id);
      if (incidents === undefined) byChannel.set(row.channel_id, [incident]);
      else incidents.push(incident);
    }
    return byChannel;
  });

  return { openByKey, openByPost, openByWorker, open, change, ring, end, forget, shown };
});
