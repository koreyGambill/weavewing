import {
  LibraryError,
  type LibraryEntry,
  type LibraryKind,
  type LibraryPlaceInput,
  type LibraryPlaceResult,
  type LibrarySearchInput,
  type LibrarySearchResult,
  MessageId,
  ThreadId,
} from "@weave/contracts";
import { attachmentOwnerSegments, threadSegmentOfAttachmentId } from "@weave/shared/attachmentIds";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import { fileBasename } from "@weave/shared/path";
import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import { readPageText } from "../htmlRender/pageText.ts";
import { unreachableRunMessageCondition } from "../orchestration-v2/messageSearchIndex.ts";
import * as LinkIndex from "./LinkIndex.ts";

const DEFAULT_LIMIT = 50;
/** Searchable text kept per document or page. */
const MAX_TEXT_CHARS = 20_000;
const READ_CONCURRENCY = 8;
/** Bound values per lookup, well under SQLite's limit. */
const LOOKUP_ROWS = 500;
/** Mentions read at a time while walking back through them. */
const MENTION_ROWS = 1_000;
/** How long a search waits for files still being read before it answers with what it has. */
const ANSWER_WITHIN = "150 millis";
/** Thread ids worked through before other requests get a turn. */
const SEGMENT_ROWS = 250;

const WORKSPACE_FILE = /^[a-f0-9]{64}\.json$/;
const PAGE_FILE = /-html\.html$/;

const WEB_KINDS = ["github", "linear", "slack", "notion", "web"];
const PICTURE_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp", "avif", "svg"];

const isPicturePath = (target: string) =>
  PICTURE_EXTENSIONS.some((extension) => target.toLowerCase().endsWith(`.${extension}`));

export class LibrarySearch extends Context.Service<
  LibrarySearch,
  {
    /**
     * What agents made or pointed to in any thread the connection may read, newest first.
     * Documents and rendered pages come from their files, pictures, files and links from the
     * links index, without those only a subagent or side chat mentioned. It answers with what it
     * has while older files are still being read, and says so.
     */
    readonly search: (
      input: LibrarySearchInput,
    ) => Effect.Effect<LibrarySearchResult, LibraryError>;
    readonly place: (input: LibraryPlaceInput) => Effect.Effect<LibraryPlaceResult, LibraryError>;
  }
>()("weave/threadWorkspace/LibrarySearch") {}

/** A document or page as its file holds it, before its thread is known to be readable. */
interface MadeItem {
  readonly key: string;
  readonly kind: "artifact" | "page";
  readonly title: string;
  readonly at: string;
  /** Lowercase title and text. */
  readonly text: string;
  readonly threadId?: string;
  readonly artifactId?: string;
  readonly attachmentId?: string;
}

interface CachedFile {
  readonly stamp: string;
  readonly items: ReadonlyArray<MadeItem>;
}

const StoredArtifacts = Schema.fromJsonString(
  Schema.Struct({
    workspace: Schema.Struct({
      threadId: Schema.String,
      artifacts: Schema.optional(
        Schema.Array(
          Schema.Struct({
            id: Schema.String,
            versions: Schema.Array(
              Schema.Struct({
                title: Schema.String,
                content: Schema.String,
                createdAt: Schema.String,
              }),
            ),
          }),
        ),
      ),
    }),
  }),
);
const decodeStoredArtifacts = Schema.decodeUnknownEffect(StoredArtifacts);

const Cursor = Schema.fromJsonString(
  Schema.Struct({
    filter: Schema.String,
    /** The newest mention when the first page was read, so later ones never shift a page. */
    asOf: Schema.Number,
    /** The last document or page already returned. */
    made: Schema.NullOr(Schema.Struct({ at: Schema.String, key: Schema.String })),
    /** The last mention already returned. */
    mention: Schema.NullOr(Schema.Struct({ at: Schema.String, id: Schema.Number })),
  }),
);
type Cursor = typeof Cursor.Type;
const decodeCursor = Schema.decodeUnknownOption(Cursor);
const encodeCursor = Schema.encodeSync(Cursor);

const newestFirst = (
  left: { readonly at: string; readonly key: string },
  right: { readonly at: string; readonly key: string },
) =>
  left.at === right.at
    ? left.key < right.key
      ? 1
      : left.key > right.key
        ? -1
        : 0
    : left.at < right.at
      ? 1
      : -1;

interface Mention {
  readonly id: number;
  readonly key: string;
  readonly kind: string;
  readonly target: string;
  readonly line: number | null;
  readonly endLine: number | null;
  readonly at: string;
  readonly threadId: string;
  readonly messageId: string;
}

interface ThreadRow {
  readonly id: string;
  readonly title: string;
  readonly glyphSeed: number | null;
  /** A subagent thread or side chat, whose own mentions stay out as in Links. */
  readonly hidden: number;
}

/** A file goes by its folder too, since names such as index.ts repeat; a link leaves its protocol out. */
const mentionTitle = ({ kind, target }: Mention) =>
  kind !== "file"
    ? target.replace(/^https?:\/\/(?:www\.)?/, "").replace(/\/$/, "")
    : isPicturePath(target)
      ? fileBasename(target)
      : target.split(/[\\/]/).filter(Boolean).slice(-2).join("/");

const mentionEntry = (mention: Mention, thread: ThreadRow): LibraryEntry => ({
  key: mention.key,
  kind: mention.kind !== "file" ? "link" : isPicturePath(mention.target) ? "picture" : "file",
  title: mentionTitle(mention),
  at: mention.at,
  threadId: ThreadId.make(mention.threadId),
  threadTitle: thread.title,
  messageId: MessageId.make(mention.messageId),
  target: mention.target,
  ...(mention.line === null
    ? {}
    : {
        range: {
          line: mention.line,
          ...(mention.endLine === null ? {} : { endLine: mention.endLine }),
        },
      }),
});

const likePattern = (query: string) =>
  `%${query.toLowerCase().replace(/[\\%_]/g, (char) => `\\${char}`)}%`;

const segmentOf = (item: MadeItem) =>
  item.attachmentId === undefined ? null : threadSegmentOfAttachmentId(item.attachmentId);

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const sql = yield* SqlClient.SqlClient;
  const links = yield* LinkIndex.LinkIndex;
  const workspacesDir = path.join(config.stateDir, "thread-workspaces");
  const files = new Map<string, CachedFile>();
  const threadsBySegment = new Map<string, string | null>();

  const readArtifacts = Effect.fn("LibrarySearch.readArtifacts")(function* (file: string) {
    const { workspace } = yield* fs
      .readFileString(file)
      .pipe(Effect.flatMap(decodeStoredArtifacts));
    return (workspace.artifacts ?? []).flatMap((artifact): ReadonlyArray<MadeItem> => {
      const latest = artifact.versions.at(-1);
      return latest === undefined
        ? []
        : [
            {
              key: `artifact:${workspace.threadId}:${artifact.id}`,
              kind: "artifact",
              title: latest.title,
              at: latest.createdAt,
              text: `${latest.title}\n${latest.content.slice(0, MAX_TEXT_CHARS)}`.toLowerCase(),
              threadId: workspace.threadId,
              artifactId: artifact.id,
            },
          ];
    });
  });

  const readPage = Effect.fn("LibrarySearch.readPage")(function* (file: string, at: string) {
    const attachmentId = path.basename(file, ".html");
    const page = readPageText(yield* fs.readFileString(file));
    return [
      {
        key: `page:${attachmentId}`,
        kind: "page",
        title: page.title,
        at,
        text: `${page.title}\n${page.text.slice(0, MAX_TEXT_CHARS)}`.toLowerCase(),
        attachmentId,
      },
    ] satisfies ReadonlyArray<MadeItem>;
  });

  /** Reads what is new or changed, the newest file first, and forgets what is gone. */
  const refresh = Effect.fn("LibrarySearch.refresh")(function* () {
    const folders = [
      { directory: workspacesDir, pattern: WORKSPACE_FILE, read: readArtifacts },
      { directory: config.attachmentsDir, pattern: PAGE_FILE, read: readPage },
    ];
    const found = yield* Effect.forEach(folders, ({ directory, pattern, read }) =>
      fs.readDirectory(directory).pipe(
        Effect.orElseSucceed(() => []),
        Effect.map((names) =>
          names
            .filter((name) => pattern.test(name))
            .map((name) => ({ file: path.join(directory, name), read })),
        ),
      ),
    ).pipe(Effect.map((lists) => lists.flat()));
    const present = new Set(found.map(({ file }) => file));
    for (const file of files.keys()) if (!present.has(file)) files.delete(file);
    const changed = (yield* Effect.forEach(
      found,
      Effect.fnUntraced(function* ({ file, read }) {
        const info = yield* fs.stat(file).pipe(Effect.option);
        if (Option.isNone(info)) return [];
        const modified = Option.match(info.value.mtime, {
          onNone: () => DateTime.makeUnsafe(0),
          onSome: DateTime.fromDateUnsafe,
        });
        const stamp = `${modified.epochMilliseconds}:${info.value.size}`;
        return files.get(file)?.stamp === stamp ? [] : [{ file, read, modified, stamp }];
      }),
      { concurrency: READ_CONCURRENCY },
    ))
      .flat()
      .toSorted(
        (left, right) => right.modified.epochMilliseconds - left.modified.epochMilliseconds,
      );
    yield* Effect.forEach(
      changed,
      ({ file, read, modified, stamp }) => {
        const leaveOut = (cause: unknown) =>
          Effect.as(
            Effect.logWarning("Left an unreadable file out of the library.", { file, cause }),
            [],
          );
        // Not every cause: an interrupted read must not remember the file as empty.
        return read(file, DateTime.formatIso(modified)).pipe(
          Effect.catch(leaveOut),
          Effect.catchDefect(leaveOut),
          Effect.tap((items) => Effect.sync(() => files.set(file, { stamp, items }))),
        );
      },
      { concurrency: READ_CONCURRENCY, discard: true },
    );
  });

  /** Names the thread of each page. Older ids that several threads share name none. */
  const resolveSegments = Effect.fn("LibrarySearch.resolveSegments")(function* () {
    const unknown = new Set(
      [...files.values()]
        .flatMap((file) => file.items)
        .flatMap((item) => segmentOf(item) ?? [])
        .filter((segment) => !threadsBySegment.has(segment)),
    );
    if (unknown.size === 0) return;
    const rows = yield* sql<{ readonly id: string }>`
      SELECT thread_id AS id FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL
    `.pipe(NodeSqliteClient.readOnly);
    const owners = new Map<string, Set<string>>();
    for (const chunk of Arr.chunksOf(rows, SEGMENT_ROWS)) {
      for (const { id } of chunk)
        for (const segment of attachmentOwnerSegments(id))
          if (segment !== null && unknown.has(segment))
            owners.set(segment, (owners.get(segment) ?? new Set()).add(id));
      yield* Effect.yieldNow;
    }
    for (const segment of unknown) {
      const [owner, ...others] = owners.get(segment) ?? [];
      threadsBySegment.set(segment, owner === undefined || others.length > 0 ? null : owner);
    }
  });

  /** One at a time: a search joins the reading under way instead of starting its own. */
  const reading = yield* Ref.make<Deferred.Deferred<void> | null>(null);
  let readOnce = false;
  const scope = yield* Effect.scope;
  const readFiles = Effect.uninterruptible(
    Effect.gen(function* () {
      const done = yield* Deferred.make<void>();
      const running = yield* Ref.modify(reading, (current) =>
        current === null ? [null, done] : [current, current],
      );
      if (running !== null) return running;
      yield* refresh().pipe(
        Effect.andThen(resolveSegments()),
        Effect.andThen(Effect.sync(() => (readOnce = true))),
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not read the library's files.", { cause }),
        ),
        Effect.ensuring(
          Ref.set(reading, null).pipe(Effect.andThen(Deferred.succeed(done, undefined))),
        ),
        Effect.interruptible,
        Effect.forkIn(scope),
      );
      return done;
    }),
  );

  /** The threads among `ids` that the connection may read. */
  const threadsById = Effect.fn("LibrarySearch.threadsById")(function* (
    ids: ReadonlyArray<string>,
  ) {
    const rows = yield* Effect.forEach(Arr.chunksOf([...new Set(ids)], LOOKUP_ROWS), (chunk) =>
      sql<ThreadRow>`
        SELECT threads.thread_id AS id, threads.title,
          json_extract(threads.payload_json, '$.glyphSeed') AS "glyphSeed",
          (json_extract(threads.payload_json, '$.lineage.relationshipToParent') IS 'subagent'
            OR json_extract(threads.payload_json, '$.lineage.sideChat') IS 1) AS hidden
        FROM orchestration_v2_projection_threads AS threads
        JOIN projection_projects AS projects ON projects.project_id = threads.project_id
        WHERE threads.thread_id IN ${sql.in(chunk)}
          AND threads.deleted_at IS NULL
          AND projects.deleted_at IS NULL
      `.pipe(NodeSqliteClient.readOnly),
    );
    return new Map(rows.flat().map((row) => [row.id, row]));
  });

  const madeItems = Effect.fn("LibrarySearch.madeItems")(function* (
    kinds: ReadonlySet<LibraryKind>,
    query: string,
    after: Cursor["made"],
    limit: number,
  ) {
    if (!kinds.has("artifact") && !kinds.has("page")) return { entries: [], looking: false };
    const done = yield* readFiles;
    yield* Deferred.await(done).pipe(Effect.timeoutOption(ANSWER_WITHIN));
    // Later readings only pick up what is new, so they leave nothing old out.
    const looking = !readOnce;
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const candidates = [...files.values()]
      .flatMap((file) => file.items)
      .flatMap((item) => {
        const threadId = item.threadId ?? threadsBySegment.get(segmentOf(item) ?? "") ?? null;
        return threadId === null ||
          !kinds.has(item.kind) ||
          (after !== null && newestFirst(item, after) <= 0)
          ? []
          : [{ ...item, threadId }];
      })
      .toSorted(newestFirst);
    const entries: LibraryEntry[] = [];
    // One more than fits, which tells whether there is a next page.
    for (const chunk of Arr.chunksOf(candidates, LOOKUP_ROWS)) {
      const threads = yield* threadsById(chunk.map(({ threadId }) => threadId));
      for (const item of chunk) {
        const thread = threads.get(item.threadId);
        if (thread === undefined) continue;
        const threadTitle = thread.title.toLowerCase();
        if (!words.every((word) => item.text.includes(word) || threadTitle.includes(word)))
          continue;
        entries.push({
          key: item.key,
          kind: item.kind,
          title: item.title,
          at: item.at,
          threadId: ThreadId.make(item.threadId),
          threadTitle: thread.title,
          ...(thread.glyphSeed === null ? {} : { glyphSeed: thread.glyphSeed }),
          ...(item.artifactId === undefined ? {} : { artifactId: item.artifactId }),
          ...(item.attachmentId === undefined ? {} : { attachmentId: item.attachmentId }),
        });
        if (entries.length > limit) return { entries, looking };
      }
    }
    return { entries, looking };
  });

  /**
   * The newest mention of each file or link, newest first. It walks back from the last one
   * returned and stops at a full page, so it never counts or groups what nobody has asked for.
   */
  const mentioned = Effect.fn("LibrarySearch.mentioned")(function* (
    kinds: ReadonlySet<LibraryKind>,
    query: string,
    asOf: number,
    after: Cursor["mention"],
    limit: number,
  ) {
    const wanted = [
      ...(kinds.has("picture") || kinds.has("file") ? ["file"] : []),
      ...(kinds.has("link") ? WEB_KINDS : []),
    ];
    const entries: Array<{ readonly entry: LibraryEntry; readonly id: number }> = [];
    if (wanted.length === 0) return entries;
    const isPicture = sql.or(
      PICTURE_EXTENSIONS.map((extension) => sql`lower(target) LIKE ${`%.${extension}`}`),
    );
    const filters = [
      sql`mention_id <= ${asOf}`,
      sql.in("kind", wanted),
      ...(kinds.has("picture") === kinds.has("file") || !wanted.includes("file")
        ? []
        : [
            kinds.has("picture")
              ? sql`(kind <> 'file' OR ${isPicture})`
              : sql`(kind <> 'file' OR NOT ${isPicture})`,
          ]),
      ...(query === "" ? [] : [sql`lower(target) LIKE ${likePattern(query)} ESCAPE '\\'`]),
    ];
    // Few rows match a text or a rarer kind, so one pass over the small table finds them sooner
    // than following the time index to every row. The plus keeps SQLite from that index.
    const at = query !== "" || !kinds.has("file") ? sql`+occurred_at` : sql`occurred_at`;
    const threads = new Map<string, ThreadRow | null>();
    const lookUp = Effect.fnUntraced(function* (ids: ReadonlyArray<string>) {
      const unknown = ids.filter((id) => !threads.has(id));
      if (unknown.length === 0) return;
      const found = yield* threadsById(unknown);
      for (const id of unknown) threads.set(id, found.get(id) ?? null);
    });
    const visible = (id: string) => {
      const thread = threads.get(id);
      return thread === undefined || thread === null || thread.hidden === 1 ? undefined : thread;
    };
    const seen = new Set<string>();
    let from = after;
    while (true) {
      // Whether a turn was rolled back is looked up for these rows alone, not for every match.
      const rows = yield* sql<Mention & { readonly gone: number }>`
        WITH matching AS MATERIALIZED (
          SELECT * FROM link_mentions
          WHERE ${sql.and([
            ...filters,
            ...(from === null ? [] : [sql`(${at}, mention_id) < (${from.at}, ${from.id})`]),
          ])}
          ORDER BY ${at} DESC, mention_id DESC
          LIMIT ${MENTION_ROWS}
        )
        SELECT mention_id AS id, link_key AS key, kind, target, line, end_line AS "endLine",
          occurred_at AS at, thread_id AS "threadId", message_id AS "messageId",
          ${unreachableRunMessageCondition(sql, "matching")} AS gone
        FROM matching
        ORDER BY occurred_at DESC, mention_id DESC
      `.pipe(NodeSqliteClient.readOnly);
      yield* lookUp([...new Set(rows.map((row) => row.threadId))]);
      const fresh: Mention[] = [];
      let full = false;
      for (const row of rows) {
        if (row.gone === 1 || visible(row.threadId) === undefined || seen.has(row.key)) continue;
        seen.add(row.key);
        fresh.push(row);
        full = entries.length + fresh.length > limit;
        if (full) break;
      }
      // An earlier page already showed what was mentioned again after this page's start.
      const shown = new Set<string>();
      if (after !== null && fresh.length > 0) {
        const later = yield* sql<{ readonly key: string; readonly threadId: string }>`
          SELECT DISTINCT link_key AS key, thread_id AS "threadId"
          FROM link_mentions AS mentions
          WHERE ${sql.in(
            "link_key",
            fresh.map((row) => row.key),
          )}
            AND mention_id <= ${asOf}
            AND (occurred_at, mention_id) >= (${after.at}, ${after.id})
            AND NOT ${unreachableRunMessageCondition(sql, "mentions")}
        `.pipe(NodeSqliteClient.readOnly);
        yield* lookUp([...new Set(later.map((row) => row.threadId))]);
        for (const row of later) if (visible(row.threadId) !== undefined) shown.add(row.key);
      }
      for (const row of fresh) {
        const thread = visible(row.threadId);
        if (thread === undefined || shown.has(row.key)) continue;
        entries.push({
          id: row.id,
          entry: {
            ...mentionEntry(row, thread),
            ...(thread.glyphSeed === null ? {} : { glyphSeed: thread.glyphSeed }),
          },
        });
      }
      // Full, unless an earlier page showed some of it: then go on from the last row looked at.
      const last = full ? fresh.at(-1) : rows.at(-1);
      if (entries.length > limit || last === undefined || (!full && rows.length < MENTION_ROWS))
        return entries;
      from = { at: last.at, id: last.id };
    }
  });

  const search: LibrarySearch["Service"]["search"] = Effect.fn("LibrarySearch.search")(
    function* (input) {
      const query = input.query?.trim() ?? "";
      const kinds = new Set<LibraryKind>(
        input.kinds ?? ["artifact", "page", "picture", "file", "link"],
      );
      const limit = input.limit ?? DEFAULT_LIMIT;
      const filter = [...[...kinds].toSorted(), query].join("\n");
      let from: Omit<Cursor, "filter">;
      if (input.cursor === undefined) {
        const [newest] = yield* sql<{ readonly id: number | null }>`
          SELECT MAX(mention_id) AS id FROM link_mentions
        `.pipe(NodeSqliteClient.readOnly);
        from = { asOf: newest?.id ?? 0, made: null, mention: null };
      } else {
        const decoded = decodeCursor(Buffer.from(input.cursor, "base64url").toString("utf8"));
        if (Option.isNone(decoded) || decoded.value.filter !== filter)
          return yield* new LibraryError({ reason: "invalid-cursor" });
        from = decoded.value;
      }
      const [made, mentions, backfilling] = yield* Effect.all(
        [
          madeItems(kinds, query, from.made, limit),
          mentioned(kinds, query, from.asOf, from.mention, limit),
          links.isBackfilling,
        ],
        { concurrency: "unbounded" },
      );
      const entries: LibraryEntry[] = [];
      let madeUsed = 0;
      let mentionsUsed = 0;
      while (entries.length < limit) {
        const nextMade = made.entries[madeUsed];
        const nextMention = mentions[mentionsUsed];
        if (nextMade !== undefined && !(nextMention && nextMention.entry.at > nextMade.at)) {
          entries.push(nextMade);
          madeUsed += 1;
        } else if (nextMention !== undefined) {
          entries.push(nextMention.entry);
          mentionsUsed += 1;
        } else break;
      }
      const lastMade = made.entries[madeUsed - 1];
      const lastMention = mentions[mentionsUsed - 1];
      return {
        entries,
        nextCursor:
          madeUsed < made.entries.length || mentionsUsed < mentions.length
            ? Buffer.from(
                encodeCursor({
                  filter,
                  asOf: from.asOf,
                  made: lastMade === undefined ? from.made : { at: lastMade.at, key: lastMade.key },
                  mention:
                    lastMention === undefined
                      ? from.mention
                      : { at: lastMention.entry.at, id: lastMention.id },
                }),
                "utf8",
              ).toString("base64url")
            : null,
        looking: made.looking || backfilling,
      };
    },
    Effect.catchTags({
      SqlError: (cause) => Effect.fail(new LibraryError({ reason: "query", cause })),
    }),
  );

  const place: LibrarySearch["Service"]["place"] = Effect.fn("LibrarySearch.place")(
    function* (input) {
      const at = Option.map(DateTime.make(input.at), DateTime.formatIso);
      if (Option.isNone(at)) return { messageId: null };
      const rows = yield* sql<{ readonly messageId: string }>`
        SELECT messages.message_id AS "messageId"
        FROM orchestration_v2_projection_messages AS messages
        JOIN orchestration_v2_projection_threads AS threads
          ON threads.thread_id = messages.thread_id
        JOIN projection_projects AS projects ON projects.project_id = threads.project_id
        WHERE messages.thread_id = ${input.threadId}
          AND messages.created_at <= ${at.value}
          AND threads.deleted_at IS NULL
          AND projects.deleted_at IS NULL
          AND NOT ${unreachableRunMessageCondition(sql)}
        ORDER BY messages.created_at DESC, messages.message_id DESC
        LIMIT 1
      `.pipe(NodeSqliteClient.readOnly);
      const [row] = rows;
      return { messageId: row === undefined ? null : MessageId.make(row.messageId) };
    },
    Effect.catchTags({
      SqlError: (cause) => Effect.fail(new LibraryError({ reason: "query", cause })),
    }),
  );

  return LibrarySearch.of({ search, place });
});

export const layer = Layer.effect(LibrarySearch, make);
