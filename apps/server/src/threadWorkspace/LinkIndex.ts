import {
  type ApplicationStoredEvent,
  LinksError,
  type LinkEntry,
  type LinkKind,
  type LinkLineRange,
  type LinkSource,
  type LinksOccurrencesInput,
  type LinksOccurrencesResult,
  type LinksSearchInput,
  type LinksSearchResult,
  MessageId,
  RunId,
  ThreadId,
} from "@weave/contracts";
import { attachmentBelongsToThread } from "@weave/shared/attachmentIds";
import { messageLinkMentions, type MessageLinkMention } from "@weave/shared/messageLinks";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import { fileBasename } from "@weave/shared/path";
import * as Arr from "effect/Array";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import * as Stream from "effect/Stream";

import { makeStoreReads } from "../profiles/homes.ts";
import { forkParked } from "../serverActivation.ts";
import { unreachableRunMessageCondition } from "../orchestration-v2/messageSearchIndex.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";

/** Bump when extraction changes, so the indexer clears the index and backfills it again. */
export const EXTRACTOR_VERSION = 3;
// Messages read, parsed and written per transaction, so a backfill never holds the writer long.
const BACKFILL_BATCH_SIZE = 25;
const PENDING_BATCH_SIZE = 200;
const RESET_ROWS = 400;
// Mention rows per INSERT: 12 bound values each stays under SQLite's 32,766-variable limit even
// for one message that names thousands of links.
const INSERT_ROWS = 500;
const DEFAULT_LIMIT = 50;
export const ATTACHED_PICTURE_KIND = "attached-picture";

const decodeAttachments = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Array(Schema.Struct({ type: Schema.String, id: Schema.String, name: Schema.String })),
  ),
);

export class LinkIndex extends Context.Service<
  LinkIndex,
  {
    readonly search: (input: LinksSearchInput) => Effect.Effect<LinksSearchResult, LinksError>;
    readonly occurrences: (
      input: LinksOccurrencesInput,
    ) => Effect.Effect<LinksOccurrencesResult, LinksError>;
    /**
     * Indexes every message the index is missing: the backfill after a new extractor version,
     * then messages queued since. Returns once nothing is left.
     */
    readonly catchUp: Effect.Effect<void, SqlError.SqlError>;
    /** Whether history is still being indexed, not counting messages that just settled. */
    readonly isBackfilling: Effect.Effect<boolean, SqlError.SqlError>;
  }
>()("weave/threadWorkspace/LinkIndex") {}

interface SourceRow {
  readonly messageId: string;
  readonly threadId: string;
  readonly runId: string | null;
  readonly projectId: string | null;
  readonly role: string;
  readonly createdBy: string | null;
  readonly streaming: number;
  readonly createdAt: string;
  readonly text: string | null;
  readonly attachments: string | null;
  readonly cwd: string | null;
}

type MentionRow = {
  readonly message_id: string;
  readonly thread_id: string;
  readonly run_id: string | null;
  readonly role: string;
  readonly ordinal: number;
  readonly kind: string;
  readonly target: string;
  readonly label: string | null;
  readonly link_key: string;
  readonly line: number | null;
  readonly end_line: number | null;
  readonly occurred_at: string;
};

// The fields a mention derives from; a message whose fields changed since it was read is left
// queued for the next pass instead of being written stale. A message the index skips has no
// mentions whatever its text, so streaming deltas never keep it queued.
const sourceFingerprint = (row: SourceRow) =>
  JSON.stringify(
    isIndexed(row)
      ? [
          row.threadId,
          row.runId,
          row.projectId,
          row.cwd,
          row.role,
          row.createdBy,
          row.createdAt,
          row.text,
          row.attachments,
        ]
      : null,
  );

/** Workspace-relative files are qualified by project, so equal paths in two repos stay apart. */
const linkKey = (mention: MessageLinkMention, projectId: string | null) =>
  mention.kind === "file"
    ? `file:${mention.workspaceRelative ? (projectId ?? "") : ""}:${mention.identity}`
    : mention.kind === "ticket"
      ? `ticket:${mention.identity}`
      : `url:${mention.identity}`;

/**
 * The messages thread search reads: settled replies and prompts a person wrote, not generated
 * notices posted as prompts, or answers that show only inside an agent's question card.
 */
const isIndexed = (row: SourceRow) =>
  row.streaming === 0 &&
  row.text !== null &&
  (row.role === "assistant" || (row.role === "user" && (row.createdBy ?? "user") === "user")) &&
  !row.messageId.startsWith("async-answer:");

function mentionRows(row: SourceRow): ReadonlyArray<MentionRow> {
  if (!isIndexed(row) || row.text === null) return [];
  const source = {
    message_id: row.messageId,
    thread_id: row.threadId,
    run_id: row.runId,
    role: row.role,
    occurred_at: row.createdAt,
  };
  const mentions = messageLinkMentions(row.text, {
    cwd: row.cwd ?? undefined,
    userMessage: row.role === "user",
  }).map((mention, ordinal): MentionRow => ({
    ...source,
    ordinal,
    kind: mention.kind,
    target: mention.target,
    label: mention.label ?? null,
    link_key: linkKey(mention, row.projectId),
    line: mention.line ?? null,
    end_line: mention.endLine ?? null,
  }));
  const attachments =
    row.attachments === null || row.attachments === "[]"
      ? []
      : Option.getOrElse(decodeAttachments(row.attachments), () => []);
  for (const attachment of attachments) {
    if (attachment.type === "image" && attachmentBelongsToThread(attachment.id, row.threadId)) {
      mentions.push({
        ...source,
        ordinal: mentions.length,
        kind: ATTACHED_PICTURE_KIND,
        target: attachment.id,
        label: attachment.name,
        link_key: `attachment:${attachment.id}`,
        line: null,
        end_line: null,
      });
    }
  }
  return mentions;
}

const mentionsSignature = (rows: ReadonlyArray<MentionRow>) =>
  JSON.stringify(
    rows
      .toSorted((left, right) => left.ordinal - right.ordinal)
      .map((row) => [
        row.thread_id,
        row.run_id,
        row.role,
        row.ordinal,
        row.kind,
        row.target,
        row.label,
        row.link_key,
        row.line,
        row.end_line,
        row.occurred_at,
      ]),
  );

const Cursor = Schema.fromJsonString(
  Schema.Struct({
    filter: Schema.String,
    asOf: Schema.Number,
    at: Schema.String,
    after: Schema.String,
  }),
);
const decodeCursor = Schema.decodeUnknownOption(Cursor);
const encodeCursor = Schema.encodeSync(Cursor);

/** A date bound as mentions store their times, absent as given, or none when it is no date. */
export const normalizeBound = (value: string | undefined) =>
  value === undefined
    ? Option.some(undefined)
    : Option.map(DateTime.make(value), (date) => DateTime.formatIso(date));

type Filter = Omit<LinksSearchInput, "cursor" | "limit"> & { readonly key?: string };

/** What a cursor must have been issued under: every field but the cursor and page size. */
const filterFingerprint = (input: Filter, since: string | undefined, until: string | undefined) =>
  JSON.stringify([
    input.scope,
    input.query?.trim() ?? "",
    input.kinds === undefined ? null : [...new Set(input.kinds)].toSorted(),
    since ?? null,
    until ?? null,
    input.order,
    input.key ?? null,
  ]);

const likePattern = (query: string) =>
  `%${query.toLowerCase().replace(/[\\%_]/g, (char) => `\\${char}`)}%`;

const sortRanges = (ranges: ReadonlyArray<LinkLineRange>) =>
  ranges.toSorted(
    (left, right) => left.line - right.line || (left.endLine ?? 0) - (right.endLine ?? 0),
  );

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const indexing = yield* Semaphore.make(1);

  const readSources = (messageIds: ReadonlyArray<string>) => sql<SourceRow>`
    SELECT
      messages.message_id AS "messageId",
      messages.thread_id AS "threadId",
      messages.run_id AS "runId",
      threads.project_id AS "projectId",
      messages.role AS role,
      CASE WHEN json_valid(messages.payload_json)
        THEN json_extract(messages.payload_json, '$.createdBy') END AS "createdBy",
      messages.streaming AS streaming,
      messages.created_at AS "createdAt",
      CASE WHEN json_valid(messages.payload_json)
        THEN json_extract(messages.payload_json, '$.text') END AS text,
      CASE WHEN messages.role = 'user' AND json_valid(messages.payload_json)
        THEN json_extract(messages.payload_json, '$.attachments') END AS attachments,
      COALESCE(
        CASE WHEN json_valid(threads.payload_json)
          THEN json_extract(threads.payload_json, '$.worktreePath') END,
        projects.workspace_root
      ) AS cwd
    FROM orchestration_v2_projection_messages AS messages
    LEFT JOIN orchestration_v2_projection_threads AS threads
      ON threads.thread_id = messages.thread_id
    LEFT JOIN projection_projects AS projects ON projects.project_id = threads.project_id
    WHERE messages.message_id IN ${sql.in(messageIds)}
  `;

  /**
   * Replaces the mentions of `messageIds` with what their current text names. Parsing runs
   * outside the transaction; a message that changed meanwhile stays queued for the next pass.
   * Unchanged mentions keep their ids, so a repeat pass leaves open pages intact.
   */
  const indexMessages = Effect.fn("LinkIndex.indexMessages")(function* (
    messageIds: ReadonlyArray<string>,
    afterWrite: Effect.Effect<void, SqlError.SqlError> = Effect.void,
  ) {
    const parsed = new Map<string, { fingerprint: string; rows: ReadonlyArray<MentionRow> }>();
    for (const row of yield* readSources(messageIds).pipe(NodeSqliteClient.readOnly)) {
      // A message the parser throws on is indexed without links rather than wedging its batch.
      const rows = yield* Effect.sync(() => mentionRows(row)).pipe(
        Effect.catchDefect((cause) =>
          Effect.as(
            Effect.logWarning("Could not read the links of a message", {
              messageId: row.messageId,
              cause,
            }),
            [],
          ),
        ),
      );
      parsed.set(row.messageId, { fingerprint: sourceFingerprint(row), rows });
      // Markdown parsing is synchronous, so yield between messages to keep the server responsive.
      yield* Effect.yieldNow;
    }
    yield* sql.withTransaction(
      Effect.gen(function* () {
        const current = new Map(
          (yield* readSources(messageIds)).map((row) => [row.messageId, sourceFingerprint(row)]),
        );
        const existing = Map.groupBy(
          yield* sql<MentionRow>`
            SELECT message_id, thread_id, run_id, role, ordinal, kind, target, label, link_key, line,
              end_line, occurred_at
            FROM link_mentions WHERE message_id IN ${sql.in(messageIds)}
          `,
          (row) => row.message_id,
        );
        const settled: string[] = [];
        const rewrite: string[] = [];
        const inserts: MentionRow[] = [];
        for (const messageId of messageIds) {
          const next = parsed.get(messageId);
          const fingerprint = current.get(messageId);
          // Read before the message existed, or changed since: its trigger queued it again.
          if (fingerprint !== next?.fingerprint) {
            if (fingerprint === undefined) {
              settled.push(messageId);
              rewrite.push(messageId);
            }
            continue;
          }
          settled.push(messageId);
          const rows = next?.rows ?? [];
          if (mentionsSignature(existing.get(messageId) ?? []) === mentionsSignature(rows))
            continue;
          rewrite.push(messageId);
          inserts.push(...rows);
        }
        if (rewrite.length > 0) {
          yield* sql`DELETE FROM link_mentions WHERE message_id IN ${sql.in(rewrite)}`;
        }
        for (const [first, ...rest] of Arr.chunksOf(inserts, INSERT_ROWS)) {
          yield* sql`INSERT INTO link_mentions ${sql.insert([first, ...rest])}`;
        }
        if (settled.length > 0) {
          yield* sql`DELETE FROM link_index_pending WHERE message_id IN ${sql.in(settled)}`;
        }
        yield* afterWrite;
      }),
    );
  });

  const readState = sql<{ readonly version: number; readonly backfillAfter: string | null }>`
    SELECT version, backfill_after AS "backfillAfter" FROM link_index_state WHERE id = 1
  `.pipe(Effect.map((rows) => rows[0] ?? { version: 0, backfillAfter: "" }));

  const backfill = Effect.fn("LinkIndex.backfill")(function* () {
    let state = yield* readState;
    if (state.version !== EXTRACTOR_VERSION) {
      // Removed rows stay removed on restart. Readers skip the old index until this pass is done.
      while (true) {
        const remaining = yield* sql<{ readonly mention_id: number }>`
          DELETE FROM link_mentions WHERE mention_id IN (
            SELECT mention_id FROM link_mentions ORDER BY mention_id LIMIT ${RESET_ROWS}
          ) RETURNING mention_id
        `;
        if (remaining.length < RESET_ROWS) break;
        yield* Effect.yieldNow;
      }
      yield* sql`
        INSERT INTO link_index_state (id, version, backfill_after)
        VALUES (1, ${EXTRACTOR_VERSION}, '')
        ON CONFLICT(id) DO UPDATE SET version = excluded.version, backfill_after = ''
      `;
      state = { version: EXTRACTOR_VERSION, backfillAfter: "" };
    }
    // Message ids, unlike rowids, survive VACUUM and database copies, so the cursor stays valid.
    let after = state.backfillAfter;
    while (after !== null) {
      const batch = yield* sql<{ readonly messageId: string }>`
        SELECT message_id AS "messageId" FROM orchestration_v2_projection_messages
        WHERE message_id > ${after}
        ORDER BY message_id
        LIMIT ${BACKFILL_BATCH_SIZE}
      `.pipe(NodeSqliteClient.readOnly);
      const last = batch.at(-1)?.messageId ?? null;
      if (last === null) {
        yield* sql`UPDATE link_index_state SET backfill_after = NULL WHERE id = 1`;
      } else {
        yield* indexMessages(
          batch.map((row) => row.messageId),
          sql`UPDATE link_index_state SET backfill_after = ${last} WHERE id = 1`.pipe(
            Effect.asVoid,
          ),
        );
        yield* Effect.yieldNow;
      }
      after = last;
    }
  });

  const drainPending = Effect.fn("LinkIndex.drainPending")(function* () {
    while (true) {
      const batch = yield* sql<{ readonly messageId: string }>`
        SELECT message_id AS "messageId" FROM link_index_pending LIMIT ${PENDING_BATCH_SIZE}
      `.pipe(NodeSqliteClient.readOnly);
      if (batch.length === 0) return;
      yield* indexMessages(batch.map((row) => row.messageId));
    }
  });

  const catchUp = Effect.gen(function* () {
    yield* backfill();
    yield* drainPending();
  }).pipe(indexing.withPermits(1), Effect.withSpan("LinkIndex.catchUp"));

  // Queued messages count, so a search right after a turn settles never claims to be complete.
  const isIndexing = sql<{ readonly indexing: number }>`
    SELECT
      COALESCE((SELECT version IS NOT ${EXTRACTOR_VERSION} OR backfill_after IS NOT NULL
        FROM link_index_state WHERE id = 1), 1)
      OR EXISTS (SELECT 1 FROM link_index_pending) AS indexing
  `.pipe(Effect.map((rows) => rows[0]?.indexing === 1));

  // Each page reads one snapshot, so a concurrent rebuild never tears its counts from its ranges.
  const readSnapshot = <A, R>(effect: Effect.Effect<A, LinksError | SqlError.SqlError, R>) =>
    sql.withTransaction(effect).pipe(
      NodeSqliteClient.readOnly,
      Effect.catchTags({
        SqlError: (cause) => Effect.fail(new LinksError({ reason: "query", cause })),
      }),
    );

  const prepare = Effect.fn("LinkIndex.prepare")(function* (
    input: Filter & Pick<LinksSearchInput, "cursor">,
  ) {
    const since = normalizeBound(input.since);
    const until = normalizeBound(input.until);
    if (Option.isNone(since) || Option.isNone(until)) {
      return yield* new LinksError({ reason: "invalid-date" });
    }
    const filter = filterFingerprint(input, since.value, until.value);
    if (input.scope._tag === "thread") {
      const thread = yield* sql`
        SELECT 1 FROM orchestration_v2_projection_threads AS threads
        JOIN projection_projects AS projects ON projects.project_id = threads.project_id
        WHERE threads.thread_id = ${input.scope.threadId}
          AND threads.deleted_at IS NULL
          AND projects.deleted_at IS NULL
      `;
      if (thread.length === 0) return yield* new LinksError({ reason: "thread-not-found" });
    }
    let cursor: { readonly asOf: number; readonly at: string; readonly after: string } | null =
      null;
    if (input.cursor !== undefined) {
      const decoded = decodeCursor(Buffer.from(input.cursor, "base64url").toString("utf8"));
      if (
        Option.isNone(decoded) ||
        decoded.value.filter !== filter ||
        // Occurrence pages continue after a mention id.
        (input.key !== undefined && !/^\d+$/.test(decoded.value.after))
      ) {
        return yield* new LinksError({ reason: "invalid-cursor" });
      }
      cursor = decoded.value;
    }
    const asOf =
      cursor?.asOf ??
      (yield* sql<{ readonly asOf: number }>`
        SELECT COALESCE(MAX(mention_id), 0) AS "asOf" FROM link_mentions
      `.pipe(Effect.map((rows) => rows[0]?.asOf ?? 0)));
    const query = input.query?.trim() ?? "";
    // Mentions the connection may see under the filter: none from deleted threads or projects,
    // or from turns no view reaches. Environment-wide, hidden subagent threads and side chats
    // stay out, as in thread search. Threads are filtered once, not per mention. Hits stay
    // unmaterialized so a lookup by link key seeks the key index instead of scanning them all.
    const ctes = sql`
      visible_threads AS MATERIALIZED (
        SELECT threads.thread_id, threads.title
        FROM orchestration_v2_projection_threads AS threads
        JOIN projection_projects AS projects ON projects.project_id = threads.project_id
        WHERE threads.deleted_at IS NULL
          AND projects.deleted_at IS NULL
          AND ${
            input.scope._tag === "thread"
              ? sql`threads.thread_id = ${input.scope.threadId}`
              : sql`json_extract(threads.payload_json, '$.lineage.relationshipToParent') IS NOT 'subagent'
                  AND json_extract(threads.payload_json, '$.lineage.sideChat') IS NOT 1`
          }
      ),
      hits AS NOT MATERIALIZED (
        SELECT
          mentions.mention_id,
          mentions.link_key,
          mentions.kind,
          mentions.target,
          mentions.line,
          mentions.end_line,
          mentions.occurred_at,
          mentions.thread_id,
          mentions.message_id,
          mentions.role,
          mentions.run_id,
          visible_threads.title
        FROM link_mentions AS mentions
        JOIN visible_threads ON visible_threads.thread_id = mentions.thread_id
        WHERE ${sql.and([
          sql`mentions.mention_id <= ${asOf}`,
          sql`EXISTS (SELECT 1 FROM link_index_state WHERE id = 1 AND version = ${EXTRACTOR_VERSION})`,
          sql`mentions.kind != ${ATTACHED_PICTURE_KIND}`,
          // Lets the planner seek one thread's mentions instead of scanning by key.
          ...(input.scope._tag === "thread"
            ? [sql`mentions.thread_id = ${input.scope.threadId}`]
            : []),
          sql`NOT ${unreachableRunMessageCondition(sql, "mentions")}`,
          ...(since.value === undefined ? [] : [sql`mentions.occurred_at >= ${since.value}`]),
          ...(until.value === undefined ? [] : [sql`mentions.occurred_at < ${until.value}`]),
          ...(input.kinds === undefined
            ? []
            : input.kinds.length === 0
              ? [sql`0`]
              : [sql.in("mentions.kind", input.kinds)]),
          ...(query === ""
            ? []
            : [
                sql`(lower(mentions.target) LIKE ${likePattern(query)} ESCAPE '\\'
                OR lower(mentions.label) LIKE ${likePattern(query)} ESCAPE '\\')`,
              ]),
          ...(input.key === undefined ? [] : [sql`mentions.link_key = ${input.key}`]),
        ])}
      )
    `;
    const nextCursor = (at: string, after: string) =>
      Buffer.from(encodeCursor({ filter, asOf, at, after }), "utf8").toString("base64url");
    return { ctes, cursor, nextCursor };
  });

  const toSource = (row: {
    readonly thread_id: string;
    readonly title: string;
    readonly message_id: string;
    readonly run_id: string | null;
    readonly role: string;
    readonly occurred_at: string;
  }): LinkSource => ({
    threadId: ThreadId.make(row.thread_id),
    threadTitle: row.title,
    messageId: MessageId.make(row.message_id),
    runId: row.run_id === null ? null : RunId.make(row.run_id),
    role: row.role === "user" ? "user" : "assistant",
    occurredAt: row.occurred_at,
  });

  const search: LinkIndex["Service"]["search"] = Effect.fn("LinkIndex.search")(function* (input) {
    const { ctes, cursor, nextCursor } = yield* prepare(input);
    const limit = input.limit ?? DEFAULT_LIMIT;
    const newest = input.order === "newest";
    // Groups read only the narrow columns; the latest occurrence and ranges are looked up by
    // key for the page alone.
    const rows = yield* sql<{
      readonly link_key: string;
      readonly first_seen: string;
      readonly last_seen: string;
      readonly occurrences: number;
      readonly threads: number;
      readonly kind: string;
      readonly target: string;
      readonly label: string | null;
      readonly thread_id: string;
      readonly title: string;
      readonly message_id: string;
      readonly run_id: string | null;
      readonly role: string;
      readonly occurred_at: string;
    }>`
      WITH ${ctes},
      groups AS (
        SELECT
          link_key,
          MIN(occurred_at) AS first_seen,
          MAX(occurred_at) AS last_seen,
          COUNT(*) AS occurrences,
          COUNT(DISTINCT thread_id) AS threads
        FROM hits
        GROUP BY link_key
      ),
      page AS MATERIALIZED (
        SELECT * FROM groups
        WHERE ${
          cursor === null
            ? sql`1`
            : newest
              ? sql`(last_seen, link_key) < (${cursor.at}, ${cursor.after})`
              : sql`(first_seen, link_key) > (${cursor.at}, ${cursor.after})`
        }
        ORDER BY ${newest ? sql`last_seen DESC, link_key DESC` : sql`first_seen ASC, link_key ASC`}
        LIMIT ${limit + 1}
      ),
      latest AS MATERIALIZED (
        SELECT
          page.link_key,
          (
            SELECT hits.mention_id FROM hits
            WHERE hits.link_key = page.link_key
            ORDER BY hits.occurred_at DESC, hits.mention_id DESC
            LIMIT 1
          ) AS mention_id
        FROM page
      )
      SELECT
        page.link_key, page.first_seen, page.last_seen, page.occurrences, page.threads,
        mentions.kind, mentions.target, mentions.label, mentions.thread_id, visible_threads.title,
        mentions.message_id, mentions.run_id, mentions.role, mentions.occurred_at
      FROM page
      JOIN latest ON latest.link_key = page.link_key
      JOIN link_mentions AS mentions ON mentions.mention_id = latest.mention_id
      JOIN visible_threads ON visible_threads.thread_id = mentions.thread_id
      ORDER BY ${newest ? sql`page.last_seen DESC, page.link_key DESC` : sql`page.first_seen ASC, page.link_key ASC`}
    `;
    const page = rows.slice(0, limit);
    const fileKeys = page.filter((row) => row.kind === "file").map((row) => row.link_key);
    const ranges =
      fileKeys.length === 0
        ? new Map<
            string,
            ReadonlyArray<{ readonly line: number; readonly end_line: number | null }>
          >()
        : Map.groupBy(
            yield* sql<{
              readonly link_key: string;
              readonly line: number;
              readonly end_line: number | null;
            }>`
              WITH ${ctes}
              SELECT DISTINCT link_key, line, end_line FROM hits
              WHERE line IS NOT NULL AND link_key IN ${sql.in(fileKeys)}
            `,
            (row) => row.link_key,
          );
    const entries = page.map((row): LinkEntry => ({
      key: row.link_key,
      kind: row.kind as LinkKind,
      target: row.target,
      label: row.label ?? row.target,
      ...(row.kind === "file"
        ? {
            file: {
              panelPath: row.target,
              basename: fileBasename(row.target),
              ranges: sortRanges(
                (ranges.get(row.link_key) ?? []).map((range) => ({
                  line: range.line,
                  ...(range.end_line === null ? {} : { endLine: range.end_line }),
                })),
              ),
            },
          }
        : {}),
      firstSeenAt: row.first_seen,
      lastSeenAt: row.last_seen,
      occurrenceCount: row.occurrences,
      threadCount: row.threads,
      latest: toSource(row),
    }));
    const last = page.at(-1);
    return {
      entries,
      nextCursor:
        rows.length > limit && last !== undefined
          ? nextCursor(newest ? last.last_seen : last.first_seen, last.link_key)
          : null,
      indexing: yield* isIndexing,
    };
  }, readSnapshot);

  const occurrences: LinkIndex["Service"]["occurrences"] = Effect.fn("LinkIndex.occurrences")(
    function* (input) {
      const { ctes, cursor, nextCursor } = yield* prepare(input);
      const limit = input.limit ?? DEFAULT_LIMIT;
      const newest = input.order === "newest";
      const rows = yield* sql<{
        readonly mention_id: number;
        readonly line: number | null;
        readonly end_line: number | null;
        readonly thread_id: string;
        readonly title: string;
        readonly message_id: string;
        readonly run_id: string | null;
        readonly role: string;
        readonly occurred_at: string;
      }>`
        WITH ${ctes}
        SELECT mention_id, line, end_line, thread_id, title, message_id, run_id, role, occurred_at
        FROM hits
        WHERE ${
          cursor === null
            ? sql`1`
            : newest
              ? sql`(occurred_at, mention_id) < (${cursor.at}, ${Number(cursor.after)})`
              : sql`(occurred_at, mention_id) > (${cursor.at}, ${Number(cursor.after)})`
        }
        ORDER BY ${newest ? sql`occurred_at DESC, mention_id DESC` : sql`occurred_at ASC, mention_id ASC`}
        LIMIT ${limit + 1}
      `;
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        occurrences: page.map((row) => ({
          source: toSource(row),
          ...(row.line === null
            ? {}
            : {
                range: {
                  line: row.line,
                  ...(row.end_line === null ? {} : { endLine: row.end_line }),
                },
              }),
        })),
        nextCursor:
          rows.length > limit && last !== undefined
            ? nextCursor(last.occurred_at, String(last.mention_id))
            : null,
        indexing: yield* isIndexing,
      };
    },
    readSnapshot,
  );

  const store = LinkIndex.of({
    search,
    occurrences,
    catchUp,
    isBackfilling: readState.pipe(
      Effect.map((state) => state.version !== EXTRACTOR_VERSION || state.backfillAfter !== null),
      NodeSqliteClient.readOnly,
    ),
  });
  const failed = (cause: unknown) => new LinksError({ reason: "query", cause });
  return makeStoreReads(sql, failed).declareStore(store, {
    forServer: ["search", "occurrences"],
    ofNobody: ["catchUp", "isBackfilling"],
  });
});

export const layer = Layer.effect(LinkIndex, make);

// Bounded so a broken database or event store is retried quietly rather than in a tight loop.
const retryBackoff = Schedule.exponential("1 second").pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, Duration.minutes(1))),
  ),
);

/**
 * Backfills the index once the server is up, then catches up whenever a message settles or
 * starts streaming again, or a thread or project moves its workspace.
 */
export const layerWorker = Layer.effectDiscard(
  Effect.gen(function* () {
    const index = yield* LinkIndex;
    const events = yield* OrchestrationEventStore.OrchestrationEventStore;
    // Holds at most one wake, so a burst of events runs one catch-up and the event stream never
    // waits on the indexer.
    const wakes = yield* Queue.sliding<void>(1);
    const wake = Queue.offer(wakes, undefined);
    // Messages last seen streaming, so a message wakes the indexer once when it starts streaming
    // and once when it settles, not on every delta.
    const streaming = new Set<string>();
    const wakesIndexer = (stored: ApplicationStoredEvent) => {
      if (!("event" in stored)) {
        return stored.type === "project.meta-updated" && stored.payload.workspaceRoot !== undefined;
      }
      const { event } = stored;
      if (event.type === "message.updated") {
        if (!event.payload.streaming) {
          streaming.delete(event.payload.id);
          return true;
        }
        if (streaming.has(event.payload.id)) return false;
        streaming.add(event.payload.id);
        return true;
      }
      // Thread events carry the whole thread, so any of them may move its worktree or project.
      return event.type.startsWith("thread.");
    };
    yield* forkParked(
      Stream.unwrap(
        Effect.gen(function* () {
          // A message may have settled while disconnected, without a matching event here.
          streaming.clear();
          // Read before the catch-up it wakes, so an event committed meanwhile still wakes it.
          const afterSequence = yield* events.latestApplicationSequence;
          yield* wake;
          return events.streamApplicationEvents({ afterSequence });
        }),
      ).pipe(
        Stream.filter(wakesIndexer),
        Stream.tapCause((cause) => Effect.logWarning("links index event stream failed", { cause })),
        // Resubscribing wakes a catch-up, which indexes whatever was queued while disconnected.
        Stream.retry(retryBackoff),
        Stream.runForEach(() => wake),
      ),
    );
    // A failed pass leaves its messages queued, and retries without waiting for another event.
    const catchUp = index.catchUp.pipe(
      Effect.sandbox,
      Effect.tapError((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logWarning("Failed to update the links index", { cause }),
      ),
      Effect.retry({ schedule: retryBackoff, while: (cause) => !Cause.hasInterruptsOnly(cause) }),
      Effect.catch(Effect.failCause),
    );
    yield* forkParked(Effect.forever(Effect.andThen(Queue.take(wakes), catchUp)));
  }),
);
