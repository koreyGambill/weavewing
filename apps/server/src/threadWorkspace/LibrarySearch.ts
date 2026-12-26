import {
  LibraryError,
  type LibraryEntry,
  type LibraryKind,
  type LibraryPlaceInput,
  type LibraryPlaceResult,
  type LibrarySearchInput,
  type LibrarySearchResult,
  type LinkEntry,
  type LinkKind,
  MessageId,
  ThreadId,
} from "@weave/contracts";
import { attachmentOwnerSegments, threadSegmentOfAttachmentId } from "@weave/shared/attachmentIds";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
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

const WORKSPACE_FILE = /^[a-f0-9]{64}\.json$/;
const PAGE_FILE = /-html\.html$/;

const WEB_KINDS: ReadonlyArray<LinkKind> = ["github", "linear", "slack", "notion", "web"];

export class LibrarySearch extends Context.Service<
  LibrarySearch,
  {
    /**
     * What agents made or pointed to in any thread the connection may read, newest first.
     * Documents and rendered pages come from their files, pictures, files and links from the
     * links index, which leaves helper threads and side chats out.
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
    /** The last document or page already returned. */
    made: Schema.NullOr(Schema.Struct({ at: Schema.String, key: Schema.String })),
    /** The links page being read, how much of it was returned, or null once links ran out. */
    links: Schema.NullOr(
      Schema.Struct({ cursor: Schema.NullOr(Schema.String), used: Schema.Number }),
    ),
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

/** A file goes by its folder too, since names such as index.ts repeat; a link leaves its protocol out. */
const linkTitle = ({ file, label, target }: LinkEntry) =>
  file === undefined
    ? label.replace(/^https?:\/\/(?:www\.)?/, "").replace(/\/$/, "")
    : LinkIndex.isPicturePath(target)
      ? file.basename
      : target.split(/[\\/]/).filter(Boolean).slice(-2).join("/");

const linkEntry = (entry: LinkEntry): LibraryEntry => ({
  key: entry.key,
  kind:
    entry.kind === "file" ? (LinkIndex.isPicturePath(entry.target) ? "picture" : "file") : "link",
  title: linkTitle(entry),
  at: entry.lastSeenAt,
  threadId: entry.latest.threadId,
  threadTitle: entry.latest.threadTitle,
  messageId: entry.latest.messageId,
  target: entry.target,
  ...(entry.file?.ranges[0] === undefined ? {} : { range: entry.file.ranges[0] }),
});

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const sql = yield* SqlClient.SqlClient;
  const links = yield* LinkIndex.LinkIndex;
  const workspacesDir = path.join(config.stateDir, "thread-workspaces");
  // One reader fills the cache, so searches typed in a row never read the same files twice.
  const filling = yield* Semaphore.make(1);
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

  /** Reads what is new or changed in one folder and forgets what is gone. */
  const refresh = Effect.fn("LibrarySearch.refresh")(function* (
    directory: string,
    pattern: RegExp,
    read: (
      file: string,
      at: string,
    ) => Effect.Effect<ReadonlyArray<MadeItem>, PlatformError.PlatformError | Schema.SchemaError>,
  ) {
    const names = yield* fs.readDirectory(directory).pipe(Effect.orElseSucceed(() => []));
    const present = new Set(
      names.filter((name) => pattern.test(name)).map((name) => path.join(directory, name)),
    );
    for (const file of files.keys())
      if (path.dirname(file) === directory && !present.has(file)) files.delete(file);
    yield* Effect.forEach(
      present,
      Effect.fnUntraced(function* (file) {
        const info = yield* fs.stat(file).pipe(Effect.option);
        if (Option.isNone(info)) return;
        const modified = Option.match(info.value.mtime, {
          onNone: () => DateTime.makeUnsafe(0),
          onSome: DateTime.fromDateUnsafe,
        });
        const stamp = `${modified.epochMilliseconds}:${info.value.size}`;
        if (files.get(file)?.stamp === stamp) return;
        const leaveOut = (cause: unknown) =>
          Effect.as(
            Effect.logWarning("Left an unreadable file out of the library.", { file, cause }),
            [],
          );
        // Not every cause: an interrupted search must not remember the file as empty.
        const items = yield* read(file, DateTime.formatIso(modified)).pipe(
          Effect.catch(leaveOut),
          Effect.catchDefect(leaveOut),
        );
        files.set(file, { stamp, items });
      }),
      { concurrency: READ_CONCURRENCY, discard: true },
    );
  });

  /** Names the thread of each page. Older ids that several threads share name none. */
  const resolveSegments = Effect.fn("LibrarySearch.resolveSegments")(function* (
    segments: ReadonlySet<string>,
  ) {
    const unknown = new Set([...segments].filter((segment) => !threadsBySegment.has(segment)));
    if (unknown.size === 0) return;
    const rows = yield* sql<{ readonly id: string }>`
      SELECT thread_id AS id FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL
    `.pipe(NodeSqliteClient.readOnly);
    const owners = new Map<string, Set<string>>();
    for (const { id } of rows)
      for (const segment of attachmentOwnerSegments(id))
        if (segment !== null && unknown.has(segment))
          owners.set(segment, (owners.get(segment) ?? new Set()).add(id));
    for (const segment of unknown) {
      const [owner, ...others] = owners.get(segment) ?? [];
      threadsBySegment.set(segment, owner === undefined || others.length > 0 ? null : owner);
    }
  });

  const threadsById = Effect.fn("LibrarySearch.threadsById")(function* (
    ids: ReadonlyArray<string>,
  ) {
    const rows = yield* Effect.forEach(Arr.chunksOf([...new Set(ids)], LOOKUP_ROWS), (chunk) =>
      sql<{ readonly id: string; readonly title: string; readonly glyphSeed: number | null }>`
        SELECT threads.thread_id AS id, threads.title,
          json_extract(threads.payload_json, '$.glyphSeed') AS "glyphSeed"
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
  ) {
    if (!kinds.has("artifact") && !kinds.has("page")) return [];
    yield* Effect.gen(function* () {
      if (kinds.has("artifact")) yield* refresh(workspacesDir, WORKSPACE_FILE, readArtifacts);
      if (kinds.has("page")) yield* refresh(config.attachmentsDir, PAGE_FILE, readPage);
    }).pipe(filling.withPermits(1));
    const items = [...files.values()]
      .flatMap((file) => file.items)
      .filter((item) => kinds.has(item.kind));
    const segmentOf = (item: MadeItem) =>
      item.attachmentId === undefined ? null : threadSegmentOfAttachmentId(item.attachmentId);
    yield* resolveSegments(new Set(items.flatMap((item) => segmentOf(item) ?? [])));
    const owned = items.flatMap((item) => {
      const threadId = item.threadId ?? threadsBySegment.get(segmentOf(item) ?? "") ?? null;
      return threadId === null ? [] : [{ item, threadId }];
    });
    const threads = yield* threadsById(owned.map(({ threadId }) => threadId));
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return owned
      .flatMap(({ item, threadId }): ReadonlyArray<LibraryEntry> => {
        const thread = threads.get(threadId);
        if (thread === undefined) return [];
        const threadTitle = thread.title.toLowerCase();
        return words.every((word) => item.text.includes(word) || threadTitle.includes(word))
          ? [
              {
                key: item.key,
                kind: item.kind,
                title: item.title,
                at: item.at,
                threadId: ThreadId.make(threadId),
                threadTitle: thread.title,
                ...(item.artifactId === undefined ? {} : { artifactId: item.artifactId }),
                ...(item.attachmentId === undefined ? {} : { attachmentId: item.attachmentId }),
              },
            ]
          : [];
      })
      .toSorted(newestFirst);
  });

  const search: LibrarySearch["Service"]["search"] = Effect.fn("LibrarySearch.search")(
    function* (input) {
      const query = input.query?.trim() ?? "";
      const kinds = new Set<LibraryKind>(
        input.kinds ?? ["artifact", "page", "picture", "file", "link"],
      );
      const limit = input.limit ?? DEFAULT_LIMIT;
      const filter = [...[...kinds].toSorted(), query].join("\n");
      const wantsFiles = kinds.has("picture") || kinds.has("file");
      const linkKinds: ReadonlyArray<LinkKind> = [
        ...(wantsFiles ? (["file"] as const) : []),
        ...(kinds.has("link") ? WEB_KINDS : []),
      ];
      let from: Pick<Cursor, "made" | "links"> = {
        made: null,
        links: linkKinds.length > 0 ? { cursor: null, used: 0 } : null,
      };
      if (input.cursor !== undefined) {
        const decoded = decodeCursor(Buffer.from(input.cursor, "base64url").toString("utf8"));
        if (Option.isNone(decoded) || decoded.value.filter !== filter)
          return yield* new LibraryError({ reason: "invalid-cursor" });
        from = decoded.value;
      }
      const { made: after, links: linksFrom } = from;
      const made = (yield* madeItems(kinds, query)).filter(
        (entry) => after === null || newestFirst(entry, after) > 0,
      );
      const linksPage =
        linksFrom === null
          ? null
          : yield* links.search({
              scope: { _tag: "all" },
              order: "newest",
              limit,
              kinds: linkKinds,
              ...(wantsFiles && kinds.has("picture") !== kinds.has("file")
                ? { files: kinds.has("picture") ? ("pictures" as const) : ("others" as const) }
                : {}),
              ...(query === "" ? {} : { query }),
              ...(linksFrom.cursor === null ? {} : { cursor: linksFrom.cursor }),
            });
      const linkEntries = (linksPage?.entries ?? []).slice(linksFrom?.used ?? 0).map(linkEntry);

      // Both lists are newest first. Links stop at their page's end, so nothing older may pass it.
      const entries: LibraryEntry[] = [];
      let madeUsed = 0;
      let linksUsed = 0;
      while (entries.length < limit) {
        const nextMade = made[madeUsed];
        const nextLink = linkEntries[linksUsed];
        if (nextLink === undefined && linksPage?.nextCursor != null) break;
        if (nextMade === undefined && nextLink === undefined) break;
        if (nextLink === undefined || (nextMade && newestFirst(nextMade, nextLink) < 0)) {
          entries.push(nextMade!);
          madeUsed += 1;
        } else {
          entries.push(nextLink);
          linksUsed += 1;
        }
      }
      const lastMade = madeUsed > 0 ? made[madeUsed - 1]! : null;
      const linksNext: Cursor["links"] =
        linksFrom === null || linksPage === null
          ? null
          : linksUsed < linkEntries.length
            ? { cursor: linksFrom.cursor, used: linksFrom.used + linksUsed }
            : linksPage.nextCursor === null
              ? null
              : { cursor: linksPage.nextCursor, used: 0 };
      const more = madeUsed < made.length || linksNext !== null;
      const threads = yield* threadsById(entries.map((entry) => entry.threadId));
      return {
        entries: entries.map((entry) => {
          const glyphSeed = threads.get(entry.threadId)?.glyphSeed ?? null;
          return glyphSeed === null ? entry : { ...entry, glyphSeed };
        }),
        nextCursor: more
          ? Buffer.from(
              encodeCursor({
                filter,
                made: lastMade === null ? after : { at: lastMade.at, key: lastMade.key },
                links: linksNext,
              }),
              "utf8",
            ).toString("base64url")
          : null,
        indexing: linksPage?.indexing ?? false,
      };
    },
    Effect.catchTags({
      SqlError: (cause) => Effect.fail(new LibraryError({ reason: "query", cause })),
      LinksError: (cause) =>
        Effect.fail(
          new LibraryError({
            reason: cause.reason === "invalid-cursor" ? "invalid-cursor" : "query",
            cause,
          }),
        ),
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
