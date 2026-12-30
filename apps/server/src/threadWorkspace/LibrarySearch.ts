// @effect-diagnostics-next-line nodeBuiltinImport:off -- Workspace files are named by this hash.
import * as NodeCrypto from "node:crypto";
import {
  LibraryError,
  type LibraryCounts,
  type LibraryCountsInput,
  type LibraryEntry,
  type LibraryKind,
  type LibraryPin,
  type LibraryPinnedThing,
  type LibrarySearchInput,
  type LibrarySearchResult,
  MessageId,
  NonNegativeInt,
  PositiveInt,
  ThreadArtifactVersion,
  ThreadId,
  ThreadPullRequestLink,
} from "@weave/contracts";
import { attachmentOwnerSegments, threadSegmentOfAttachmentId } from "@weave/shared/attachmentIds";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import {
  indexedLinkTitle,
  isPictureLinkPath,
  PICTURE_LINK_EXTENSIONS,
} from "@weave/shared/messageLinks";
import { changeRequestIdentity } from "@weave/source-control-definitions/registry";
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

import { makeStoreReads } from "../profiles/homes.ts";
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
/** Mentions one request looks back over, matching or not, so it never holds a reader for long. */
export const MentionsPerRequest = Context.Reference(
  "weave/threadWorkspace/LibrarySearch/MentionsPerRequest",
  { defaultValue: () => 2_000 },
);
/** Matching mentions looked up per request at most. */
const MATCH_ROWS = 1_000;
/** How long a search waits for files still being read before it answers with what it has. */
const ANSWER_WITHIN = "150 millis";
/** Thread ids worked through before other requests get a turn. */
const SEGMENT_ROWS = 250;

const WORKSPACE_FILE = /^[a-f0-9]{64}\.json$/;
const PAGE_FILE = /-html\.html$/;

const WEB_KINDS = ["github", "linear", "slack", "notion", "web"];

const OLDER_CLIENT_KINDS: ReadonlyArray<LibraryKind> = [
  "artifact",
  "page",
  "picture",
  "file",
  "link",
];
const ALL_KINDS: ReadonlyArray<LibraryKind> = [...OLDER_CLIENT_KINDS, "pull-request", "ticket"];

/** What an address of a pull request holds on any host; `changeRequestIdentity` decides. */
const PULL_REQUEST_PATHS = [
  "%/pull/%",
  "%/pulls/%",
  "%/merge_requests/%",
  "%/pull-requests/%",
  "%/pullrequest/%",
];
/** What a search is limited to, beside its words and kinds. */
interface Within {
  readonly threadId: string | null;
  readonly since: string | undefined;
  readonly until: string | undefined;
  readonly oldest: boolean;
}

export class LibrarySearch extends Context.Service<
  LibrarySearch,
  {
    /**
     * What agents made or pointed to in any thread the connection may read, newest first, without
     * mentions only a subagent or side chat made. It answers before every file is read, and says so.
     * One request looks back over a limited number of mentions, and the next may repeat a key.
     */
    readonly search: (
      input: LibrarySearchInput,
    ) => Effect.Effect<LibrarySearchResult, LibraryError>;
    /** How many things a search without words finds of each kind. */
    readonly counts: (input: LibraryCountsInput) => Effect.Effect<LibraryCounts, LibraryError>;
    /**
     * These things as they are now, with a document's latest version and a pull request's state,
     * and which cannot be opened any more. A document that could not be read does not count as gone.
     */
    readonly current: (
      things: ReadonlyArray<LibraryPinnedThing>,
    ) => Effect.Effect<ReadonlyArray<CurrentThing>, LibraryError>;
  }
>()("weave/threadWorkspace/LibrarySearch") {}

export type CurrentThing = Pick<LibraryPin, "gone"> &
  Omit<LibraryPin, "pinId" | "pinnedIn" | "pinnedAt" | "gone">;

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
  readonly format?: ThreadArtifactVersion["format"];
  readonly version?: number;
  readonly unansweredQuestions?: number;
}

interface FileChange {
  readonly file: string;
  readonly read: (
    file: string,
    at: string,
  ) => Effect.Effect<ReadonlyArray<MadeItem>, { readonly _tag: string }>;
  readonly modified: DateTime.Utc;
  readonly stamp: string;
}

interface CachedFile {
  readonly stamp: string;
  readonly items: ReadonlyArray<MadeItem>;
  /** It holds something that could not be read. */
  readonly broken?: boolean;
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
                version: Schema.optional(PositiveInt),
                format: Schema.optional(ThreadArtifactVersion.fields.format),
                questions: Schema.optional(Schema.Array(Schema.Struct({ id: Schema.String }))),
                answers: Schema.optional(
                  Schema.Record(
                    Schema.String,
                    Schema.Struct({ submittedAt: Schema.optional(Schema.NullOr(Schema.String)) }),
                  ),
                ),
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
    /** Everything newer was returned or passed over, and so were documents and pages of this time. */
    at: Schema.String,
    /** The last mention of this time that was. */
    id: Schema.Number,
  }),
);
type Cursor = typeof Cursor.Type;
const decodeCursor = Schema.decodeUnknownOption(Cursor);
const encodeCursor = Schema.encodeSync(Cursor);

const decodePullRequests = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(ThreadPullRequestLink)),
);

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
  readonly label: string | null;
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
  /** A subagent thread or side chat, whose own mentions show only in a search of that thread. */
  readonly hidden: number;
  readonly pullRequests: string | null;
}

/** A pull request as `thread` last saw it, where that thread linked it. */
const pullRequestSeen = (
  { host, repository, number }: NonNullable<ReturnType<typeof changeRequestIdentity>>,
  thread: ThreadRow,
): NonNullable<LibraryEntry["pullRequest"]> => {
  const seen = Option.getOrElse(decodePullRequests(thread.pullRequests), () => []).find(
    (link) =>
      link.number === number &&
      link.host.toLowerCase() === host.toLowerCase() &&
      link.repository.toLowerCase() === repository.toLowerCase(),
  )?.snapshot;
  return {
    host,
    repository,
    number,
    ...(seen ? { title: seen.title, state: seen.state, headBranch: seen.headBranch } : {}),
  };
};

const mentionKind = (mention: Mention): LibraryKind =>
  mention.kind === LinkIndex.ATTACHED_PICTURE_KIND
    ? "picture"
    : mention.kind === "ticket"
      ? "ticket"
      : mention.kind !== "file"
        ? "link"
        : isPictureLinkPath(mention.target)
          ? "picture"
          : "file";

const pullRequestEntry = (
  mention: Mention,
  thread: ThreadRow,
  found: NonNullable<ReturnType<typeof changeRequestIdentity>>,
): LibraryEntry => {
  const pullRequest = pullRequestSeen(found, thread);
  const { repository, number } = pullRequest;
  const name = pullRequest.title ?? mention.label;
  return {
    ...mentionEntry({ ...mention, target: found.url }, thread),
    key: `pull-request:${found.key}`,
    kind: "pull-request",
    title:
      name === null
        ? `${repository}#${number}`
        : name.includes(`#${number}`)
          ? name
          : `${name} #${number}`,
    pullRequest,
  };
};

const mentionEntry = (mention: Mention, thread: ThreadRow): LibraryEntry => ({
  key: mention.key,
  kind: mentionKind(mention),
  linkKeys: [mention.key],
  title: mention.label ?? indexedLinkTitle(mention.kind, mention.target),
  at: mention.at,
  threadId: ThreadId.make(mention.threadId),
  threadTitle: thread.title,
  messageId: MessageId.make(mention.messageId),
  ...(mention.kind === LinkIndex.ATTACHED_PICTURE_KIND
    ? { attachmentId: mention.target }
    : { target: mention.target }),
  ...(mention.line === null
    ? {}
    : {
        range: {
          line: mention.line,
          ...(mention.endLine === null ? {} : { endLine: mention.endLine }),
        },
      }),
  ...(thread.glyphSeed === null ? {} : { glyphSeed: thread.glyphSeed }),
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
              ...(latest.format === undefined ? {} : { format: latest.format }),
              version: latest.version ?? artifact.versions.length,
              unansweredQuestions: (latest.questions ?? []).filter(
                ({ id }) => !latest.answers?.[id]?.submittedAt,
              ).length,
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

  /** What to read of a file, unless it is as it was; `missing` if there is none. */
  const changeOf = Effect.fnUntraced(function* (file: string, read: FileChange["read"]) {
    const info = yield* fs.stat(file).pipe(Effect.option);
    if (Option.isNone(info)) return "missing" as const;
    const modified = Option.match(info.value.mtime, {
      onNone: () => DateTime.makeUnsafe(0),
      onSome: DateTime.fromDateUnsafe,
    });
    const stamp = `${modified.epochMilliseconds}:${info.value.size}`;
    return files.get(file)?.stamp === stamp ? null : { file, read, modified, stamp };
  });

  const readChange = ({ file, read, modified, stamp }: FileChange) => {
    const leaveOut = (cause: unknown) =>
      Effect.logWarning("Left an unreadable file out of the library.", { file, cause }).pipe(
        Effect.andThen(Effect.sync(() => files.set(file, { stamp, items: [], broken: true }))),
      );
    // Not every cause: an interrupted read must not remember the file as empty.
    return read(file, DateTime.formatIso(modified)).pipe(
      Effect.tap((items) => Effect.sync(() => files.set(file, { stamp, items }))),
      Effect.catch(leaveOut),
      Effect.catchDefect(leaveOut),
    );
  };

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
    const changed = (yield* Effect.forEach(found, ({ file, read }) => changeOf(file, read), {
      concurrency: READ_CONCURRENCY,
    }))
      .filter((change) => change !== null && change !== "missing")
      .toSorted(
        (left, right) => right.modified.epochMilliseconds - left.modified.epochMilliseconds,
      );
    yield* Effect.forEach(changed, readChange, { concurrency: READ_CONCURRENCY, discard: true });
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
  const reading = yield* Ref.make<Deferred.Deferred<void, LibraryError> | null>(null);
  let readOnce = false;
  /** A search was told to ask again, and whether a reading has finished for it since. */
  let owed: "no" | "reading" | "ready" = "no";
  const scope = yield* Effect.scope;
  const readFiles = Effect.uninterruptible(
    Effect.gen(function* () {
      const done = yield* Deferred.make<void, LibraryError>();
      const running = yield* Ref.modify(reading, (current) =>
        current === null ? [null, done] : [current, current],
      );
      if (running !== null) return running;
      yield* refresh().pipe(
        Effect.andThen(resolveSegments()),
        Effect.map(() => {
          readOnce = true;
          if (owed === "reading") owed = "ready";
        }),
        Effect.tapCause((cause) =>
          Effect.logWarning("Could not read the library's files.", { cause }),
        ),
        Effect.mapError((cause) => new LibraryError({ reason: "query", cause })),
        Effect.onExit((exit) =>
          Ref.set(reading, null).pipe(Effect.andThen(Deferred.done(done, exit))),
        ),
        Effect.interruptible,
        Effect.forkIn(scope),
      );
      return done;
    }),
  );

  /** Whether a first page has every file. Later pages go on with what the first one had. */
  const filesRead = Effect.fn("LibrarySearch.filesRead")(function* (firstPage: boolean) {
    if (!firstPage && readOnce) return true;
    // On a slow disk each new reading would come too late again, so the one that was owed counts.
    const ready = owed === "ready";
    const done = yield* readFiles;
    if (!firstPage) return yield* Effect.as(Deferred.await(done), true);
    const inTime = Option.isSome(
      yield* Deferred.await(done).pipe(Effect.timeoutOption(ANSWER_WITHIN)),
    );
    owed = inTime || ready ? "no" : "reading";
    return inTime || ready;
  });

  /** The threads among `ids` that the connection may read. */
  const threadsById = Effect.fn("LibrarySearch.threadsById")(function* (
    ids: ReadonlyArray<string>,
  ) {
    const rows = yield* Effect.forEach(Arr.chunksOf([...new Set(ids)], LOOKUP_ROWS), (chunk) =>
      sql<ThreadRow>`
        SELECT threads.thread_id AS id, threads.title,
          json_extract(threads.payload_json, '$.glyphSeed') AS "glyphSeed",
          (json_extract(threads.payload_json, '$.lineage.relationshipToParent') IS 'subagent'
            OR json_extract(threads.payload_json, '$.lineage.sideChat') IS 1) AS hidden,
          json_extract(threads.payload_json, '$.pullRequests') AS "pullRequests"
        FROM orchestration_v2_projection_threads AS threads
        JOIN projection_projects AS projects ON projects.project_id = threads.project_id
        WHERE threads.thread_id IN ${sql.in(chunk)}
          AND threads.deleted_at IS NULL
          AND projects.deleted_at IS NULL
      `.pipe(NodeSqliteClient.readOnly),
    );
    return new Map(rows.flat().map((row) => [row.id, row]));
  });

  /** Every document and page whose thread is known, of one thread if it is given. */
  const madeIn = (threadId: string | null) =>
    [...files.values()]
      .flatMap((file) => file.items)
      .flatMap((item) => {
        const owner = item.threadId ?? threadsBySegment.get(segmentOf(item) ?? "") ?? null;
        return owner === null || (threadId !== null && owner !== threadId)
          ? []
          : [{ ...item, threadId: owner }];
      });

  /** Documents and pages that come after `after`, up to `end`; `more` if some did not fit. */
  const madeItems = Effect.fn("LibrarySearch.madeItems")(function* (
    kinds: ReadonlySet<LibraryKind>,
    query: string,
    within: Within & { readonly unanswered: boolean },
    after: string | null,
    end: string | null,
    limit: number,
  ) {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const isLater = (left: string, right: string) => (within.oldest ? left > right : left < right);
    const candidates = madeIn(within.threadId)
      .filter(
        (item) =>
          kinds.has(item.kind) &&
          (!within.unanswered || (item.unansweredQuestions ?? 0) > 0) &&
          (within.since === undefined || item.at >= within.since) &&
          (within.until === undefined || item.at < within.until) &&
          (end === null || !isLater(item.at, end)) &&
          (after === null || isLater(item.at, after)),
      )
      .toSorted(within.oldest ? (left, right) => newestFirst(right, left) : newestFirst);
    const entries: LibraryEntry[] = [];
    for (const chunk of Arr.chunksOf(candidates, LOOKUP_ROWS)) {
      const threads = yield* threadsById(chunk.map(({ threadId }) => threadId));
      for (const item of chunk) {
        const thread = threads.get(item.threadId);
        if (thread === undefined) continue;
        // A page never ends between two of the same time.
        if (entries.length > limit && entries.at(-1)?.at !== item.at)
          return { entries, more: true };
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
          ...(item.format === undefined ? {} : { format: item.format }),
          ...(item.version === undefined ? {} : { version: PositiveInt.make(item.version) }),
          ...(item.unansweredQuestions === undefined
            ? {}
            : { unansweredQuestions: NonNegativeInt.make(item.unansweredQuestions) }),
        });
      }
    }
    return { entries, more: false };
  });

  const unansweredIn = Effect.fn("LibrarySearch.unansweredIn")(function* (threadId: string | null) {
    const asking = madeIn(threadId).flatMap(({ threadId, unansweredQuestions = 0 }) =>
      unansweredQuestions > 0 ? [{ threadId, unansweredQuestions }] : [],
    );
    const threads = yield* threadsById(asking.map(({ threadId }) => threadId));
    const readable = asking.filter(({ threadId }) => threads.has(threadId));
    return {
      documents: NonNegativeInt.make(readable.length),
      questions: NonNegativeInt.make(
        readable.reduce((total, { unansweredQuestions }) => total + unansweredQuestions, 0),
      ),
    };
  });

  const isPicture = sql.or(
    PICTURE_LINK_EXTENSIONS.map((extension) => sql`lower(target) LIKE ${`%.${extension}`}`),
  );
  const mayBePullRequest = sql.and([
    sql.in("kind", WEB_KINDS),
    sql.or(PULL_REQUEST_PATHS.map((path) => sql`lower(target) LIKE ${path}`)),
  ]);

  /** Adds how often each entry is mentioned, counted as `links.occurrences` lists it. */
  const withMentionCounts = Effect.fn("LibrarySearch.withMentionCounts")(function* (
    entries: ReadonlyArray<LibraryEntry>,
    within: Within,
  ) {
    const requests = new Set(
      entries.flatMap(({ kind, key }) => (kind === "pull-request" ? [key] : [])),
    );
    // Any of a request's addresses may name it, in any case, so the web addresses are read and told
    // apart by its identity. They are few beside the files and tickets.
    const addresses =
      requests.size === 0
        ? []
        : yield* sql<{ readonly key: string; readonly target: string }>`
            SELECT DISTINCT link_key AS key, target FROM link_mentions
            WHERE link_key >= 'url:' AND link_key < 'url;' AND ${mayBePullRequest}
          `.pipe(NodeSqliteClient.readOnly);
    const requestOfKey = new Map(
      addresses.flatMap(({ key, target }) => {
        const found = changeRequestIdentity(target);
        const request = found && `pull-request:${found.key}`;
        return request && requests.has(request) ? [[key, request] as const] : [];
      }),
    );
    const keys = [
      ...new Set([...entries.flatMap(({ linkKeys }) => linkKeys ?? []), ...requestOfKey.keys()]),
    ];
    if (keys.length === 0) return entries;
    const rows = yield* sql<{
      readonly key: string;
      readonly mentions: number;
    }>`
      SELECT mentions.link_key AS key, COUNT(*) AS mentions
      FROM link_mentions AS mentions
      JOIN orchestration_v2_projection_threads AS threads ON threads.thread_id = mentions.thread_id
      JOIN projection_projects AS projects ON projects.project_id = threads.project_id
      WHERE ${sql.and([
        sql.in("mentions.link_key", keys),
        sql`threads.deleted_at IS NULL AND projects.deleted_at IS NULL`,
        within.threadId === null
          ? sql`json_extract(threads.payload_json, '$.lineage.relationshipToParent') IS NOT 'subagent'
              AND json_extract(threads.payload_json, '$.lineage.sideChat') IS NOT 1`
          : sql`mentions.thread_id = ${within.threadId}`,
        ...(within.since === undefined ? [] : [sql`mentions.occurred_at >= ${within.since}`]),
        ...(within.until === undefined ? [] : [sql`mentions.occurred_at < ${within.until}`]),
        sql`NOT ${unreachableRunMessageCondition(sql, "mentions")}`,
      ])}
      GROUP BY mentions.link_key
    `.pipe(NodeSqliteClient.readOnly);
    const byThing = Map.groupBy(rows, ({ key }) => requestOfKey.get(key) ?? key);
    return entries.map((entry) => {
      const mentioned =
        byThing.get(entry.kind === "pull-request" ? entry.key : (entry.linkKeys?.[0] ?? "")) ?? [];
      return mentioned.length === 0
        ? entry
        : {
            ...entry,
            linkKeys: mentioned.map(({ key }) => key),
            mentions: PositiveInt.make(
              mentioned.reduce((total, { mentions }) => total + mentions, 0),
            ),
          };
    });
  });

  /** The matches among the next mentions after `after`, and the last one looked at if more follow. */
  const mentioned = Effect.fn("LibrarySearch.mentioned")(function* (
    kinds: ReadonlySet<LibraryKind>,
    query: string,
    within: Within & { readonly pullRequestsApart: boolean },
    after: Cursor | null,
  ) {
    const wanted = [
      ...(kinds.has("link") ? [sql.in("kind", WEB_KINDS)] : []),
      ...(kinds.has("pull-request") ? [mayBePullRequest] : []),
      ...(kinds.has("ticket") ? [sql`kind = 'ticket'`] : []),
      ...(kinds.has("picture")
        ? [sql`(kind = ${LinkIndex.ATTACHED_PICTURE_KIND} OR (kind = 'file' AND ${isPicture}))`]
        : []),
      ...(kinds.has("file") ? [sql`(kind = 'file' AND NOT ${isPicture})`] : []),
    ];
    if (wanted.length === 0) return { found: [], end: null, backfilling: false };
    const size = yield* MentionsPerRequest;
    const inOrder = within.oldest
      ? sql`ORDER BY occurred_at ASC, mention_id ASC`
      : sql`ORDER BY occurred_at DESC, mention_id DESC`;
    const next = sql`
      SELECT * FROM link_mentions
      WHERE EXISTS (SELECT 1 FROM link_index_state WHERE id = 1 AND version = ${LinkIndex.EXTRACTOR_VERSION})
      ${within.threadId === null ? sql`` : sql`AND thread_id = ${within.threadId}`}
      ${within.since === undefined ? sql`` : sql`AND occurred_at >= ${within.since}`}
      ${within.until === undefined ? sql`` : sql`AND occurred_at < ${within.until}`}
      ${
        after === null
          ? sql``
          : within.oldest
            ? sql`AND (occurred_at, mention_id) > (${after.at}, ${after.id})`
            : sql`AND (occurred_at, mention_id) < (${after.at}, ${after.id})`
      }
      ${inOrder}
    `;
    const [rows, [last], backfilling] = yield* sql
      .withTransaction(
        Effect.all([
          sql<Mention & { readonly gone: number }>`
            WITH looked_at AS MATERIALIZED (${next} LIMIT ${size}),
            matching AS MATERIALIZED (
              SELECT * FROM looked_at
              WHERE ${sql.or(wanted)}
                ${
                  query === ""
                    ? sql``
                    : sql`AND (lower(target) LIKE ${likePattern(query)} ESCAPE '\\'
                  OR lower(label) LIKE ${likePattern(query)} ESCAPE '\\')`
                }
              ${inOrder}
              LIMIT ${MATCH_ROWS}
            )
            SELECT mention_id AS id, link_key AS key, kind, target, label, line, end_line AS "endLine",
              occurred_at AS at, thread_id AS "threadId", message_id AS "messageId",
              ${unreachableRunMessageCondition(sql, "matching")} AS gone
            FROM matching
            ${inOrder}
          `,
          sql<Cursor>`
            SELECT occurred_at AS at, mention_id AS id FROM (${next} LIMIT 1 OFFSET ${size - 1})
          `,
          links.isBackfilling,
        ]),
      )
      .pipe(NodeSqliteClient.readOnly);
    const threads = yield* threadsById(rows.map((row) => row.threadId));
    const first = new Map<string, { readonly entry: LibraryEntry; readonly id: number }>();
    for (const row of rows) {
      const thread = threads.get(row.threadId);
      if (row.gone === 1 || thread === undefined) continue;
      if (thread.hidden === 1 && within.threadId === null) continue;
      const pullRequest =
        within.pullRequestsApart && WEB_KINDS.includes(row.kind)
          ? changeRequestIdentity(row.target)
          : null;
      const entry = pullRequest
        ? pullRequestEntry(row, thread, pullRequest)
        : mentionEntry(row, thread);
      if (kinds.has(entry.kind) && !first.has(entry.key))
        first.set(entry.key, { id: row.id, entry });
    }
    return {
      found: [...first.values()],
      end: (rows.length === MATCH_ROWS ? rows.at(-1) : last) ?? null,
      backfilling,
    };
  });

  const search: LibrarySearch["Service"]["search"] = Effect.fn("LibrarySearch.search")(
    function* (input) {
      const query = input.query?.trim() ?? "";
      const pullRequestsApart = input.pullRequestsApart === true;
      const unanswered = input.unanswered === true;
      const kinds = new Set<LibraryKind>(
        unanswered ? ["artifact"] : (input.kinds ?? OLDER_CLIENT_KINDS),
      );
      const since = LinkIndex.normalizeBound(input.since);
      const until = LinkIndex.normalizeBound(input.until);
      if (Option.isNone(since) || Option.isNone(until))
        return yield* new LibraryError({ reason: "invalid-date" });
      const oldest = input.order === "oldest";
      const within: Within = {
        threadId: input.threadId ?? null,
        since: since.value,
        until: until.value,
        oldest,
      };
      const limit = input.limit ?? DEFAULT_LIMIT;
      const firstPage = input.cursor === undefined;
      const from = firstPage
        ? Option.some(null)
        : decodeCursor(Buffer.from(input.cursor, "base64url").toString("utf8"));
      if (Option.isNone(from)) return yield* new LibraryError({ reason: "invalid-cursor" });
      const after = from.value;
      const wantsMade = kinds.has("artifact") || kinds.has("page");
      const [finished, { found, end, backfilling }] = yield* Effect.all(
        [
          // The count of open questions needs the documents, whatever kinds are listed.
          wantsMade || firstPage ? filesRead(firstPage) : Effect.succeed(true),
          mentioned(kinds, query, { ...within, pullRequestsApart }, after),
        ],
        { concurrency: "unbounded" },
      );
      // Only as far as the mentions: the next ones may belong before anything further.
      const { entries: made, more } = wantsMade
        ? yield* madeItems(
            kinds,
            query,
            { ...within, unanswered },
            after?.at ?? null,
            end?.at ?? null,
            limit,
          )
        : { entries: [], more: false };
      const comesBefore = (mention: LibraryEntry, document: LibraryEntry) =>
        oldest ? mention.at < document.at : mention.at > document.at;
      const entries: LibraryEntry[] = [];
      let cursor: Cursor | null = null;
      let madeUsed = 0;
      let foundUsed = 0;
      while (madeUsed < made.length || foundUsed < found.length) {
        const nextMade = made[madeUsed];
        const mention = found[foundUsed];
        // Of the same time, documents and pages come first, and all of them on one page.
        if (nextMade !== undefined && !(mention && comesBefore(mention.entry, nextMade))) {
          if (entries.length >= limit && nextMade.at !== cursor?.at) break;
          entries.push(nextMade);
          madeUsed += 1;
          cursor = { at: nextMade.at, id: oldest ? -1 : Number.MAX_SAFE_INTEGER };
        } else if (mention !== undefined) {
          if (entries.length >= limit) break;
          entries.push(mention.entry);
          foundUsed += 1;
          cursor = { at: mention.entry.at, id: mention.id };
        }
      }
      if (madeUsed === made.length && foundUsed === found.length && !more)
        cursor = end === null ? null : { at: end.at, id: end.id };
      return {
        entries: yield* withMentionCounts(entries, within),
        nextCursor:
          cursor === null ? null : Buffer.from(encodeCursor(cursor), "utf8").toString("base64url"),
        reached: cursor?.at ?? null,
        looking: firstPage && (!finished || backfilling),
        ...(firstPage ? { unanswered: yield* unansweredIn(within.threadId) } : {}),
      };
    },
    Effect.catchTags({
      SqlError: (cause) => Effect.fail(new LibraryError({ reason: "query", cause })),
    }),
  );

  const counts: LibrarySearch["Service"]["counts"] = Effect.fn("LibrarySearch.counts")(
    function* (input) {
      const threadId = input.threadId ?? null;
      yield* filesRead(true);
      const counted = Object.fromEntries(ALL_KINDS.map((kind) => [kind, 0])) as Record<
        LibraryKind,
        number
      >;
      const made = madeIn(threadId);
      const threads = yield* threadsById(made.map((item) => item.threadId));
      for (const item of made) if (threads.has(item.threadId)) counted[item.kind] += 1;
      const visible = sql`
        SELECT kind, target, link_key FROM link_mentions AS mentions
        JOIN orchestration_v2_projection_threads AS threads
          ON threads.thread_id = mentions.thread_id AND threads.deleted_at IS NULL
        JOIN projection_projects AS projects
          ON projects.project_id = threads.project_id AND projects.deleted_at IS NULL
        WHERE ${
          threadId === null
            ? sql`json_extract(threads.payload_json, '$.lineage.relationshipToParent') IS NOT 'subagent'
                AND json_extract(threads.payload_json, '$.lineage.sideChat') IS NOT 1`
            : sql`mentions.thread_id = ${threadId}`
        }
          AND EXISTS (SELECT 1 FROM link_index_state WHERE id = 1 AND version = ${LinkIndex.EXTRACTOR_VERSION})
          AND NOT ${unreachableRunMessageCondition(sql, "mentions")}
      `;
      const rows = yield* sql<{ readonly kind: "picture" | "file"; readonly things: number }>`
        SELECT CASE WHEN kind = 'file' AND NOT ${isPicture} THEN 'file' ELSE 'picture' END AS kind,
          COUNT(DISTINCT link_key) AS things
        FROM (${visible}) WHERE kind IN ('file', ${LinkIndex.ATTACHED_PICTURE_KIND})
        GROUP BY 1
      `.pipe(NodeSqliteClient.readOnly);
      for (const { kind, things } of rows) counted[kind] = things;
      const named = yield* sql<{ readonly kind: string; readonly target: string }>`
        SELECT kind, MIN(target) AS target FROM (${visible})
        WHERE kind NOT IN ('file', ${LinkIndex.ATTACHED_PICTURE_KIND})
        GROUP BY link_key
      `.pipe(NodeSqliteClient.readOnly);
      const things = {
        "pull-request": new Set<string>(),
        ticket: new Set<string>(),
        link: new Set<string>(),
      };
      for (const { kind, target } of [...named, ...(input.also ?? [])]) {
        const found = kind === "ticket" ? null : changeRequestIdentity(target);
        if (found) things["pull-request"].add(found.key);
        else things[kind === "ticket" ? "ticket" : "link"].add(target.replace(/\/+$/u, ""));
      }
      for (const kind of ["pull-request", "ticket", "link"] as const)
        counted[kind] = things[kind].size;
      return counted;
    },
    Effect.catchTags({
      SqlError: (cause) => Effect.fail(new LibraryError({ reason: "query", cause })),
    }),
  );

  const current: LibrarySearch["Service"]["current"] = Effect.fn("LibrarySearch.current")(
    function* (things) {
      if (things.length === 0) return [];
      // Only the files these are in, as a search may not have read any yet.
      const fileOf = ({ kind, threadId, attachmentId }: LibraryPinnedThing) =>
        kind === "artifact"
          ? path.join(
              workspacesDir,
              `${NodeCrypto.createHash("sha256").update(threadId).digest("hex")}.json`,
            )
          : kind === "page" && attachmentId !== undefined
            ? path.join(config.attachmentsDir, `${path.basename(attachmentId)}.html`)
            : null;
      const missing = new Set<string>();
      yield* Effect.forEach(
        new Set(things.flatMap((thing) => fileOf(thing) ?? [])),
        Effect.fnUntraced(function* (file) {
          const change = yield* changeOf(file, file.endsWith(".json") ? readArtifacts : readPage);
          if (change === "missing") missing.add(file);
          else if (change !== null) yield* readChange(change);
        }),
        { concurrency: READ_CONCURRENCY, discard: true },
      );
      const threads = yield* threadsById(things.map(({ threadId }) => threadId));
      return things.map((thing): CurrentThing => {
        const thread = threads.get(thing.threadId);
        const file = fileOf(thing);
        const holder = file === null || missing.has(file) ? undefined : files.get(file);
        const document = holder?.items.find(({ key }) => key === thing.key);
        const found =
          thing.kind === "pull-request" && thing.target !== undefined && thread !== undefined
            ? changeRequestIdentity(thing.target)
            : null;
        const pullRequest = found && thread ? pullRequestSeen(found, thread) : undefined;
        // An address and a ticket outlive the thread that named them.
        const needsThread = !["link", "pull-request", "ticket"].includes(thing.kind);
        const gone =
          thread === undefined && needsThread
            ? "thread"
            : file !== null && document === undefined && holder?.broken !== true
              ? "thing"
              : undefined;
        return {
          ...thing,
          title:
            document?.title ??
            (thing.kind === "thread" ? thread?.title : undefined) ??
            (pullRequest?.title ? `${pullRequest.title} #${pullRequest.number}` : thing.title),
          threadTitle: thread?.title ?? "",
          ...(thread?.glyphSeed == null ? {} : { glyphSeed: thread.glyphSeed }),
          ...(document?.format === undefined ? {} : { format: document.format }),
          ...(document?.version === undefined
            ? {}
            : { version: PositiveInt.make(document.version) }),
          ...(document?.unansweredQuestions === undefined
            ? {}
            : { unansweredQuestions: NonNegativeInt.make(document.unansweredQuestions) }),
          ...(pullRequest === undefined ? {} : { pullRequest }),
          ...(gone === undefined ? {} : { gone }),
        };
      });
    },
    Effect.catchTags({
      SqlError: (cause) => Effect.fail(new LibraryError({ reason: "query", cause })),
    }),
  );

  const store = LibrarySearch.of({ search, counts, current });
  const failed = (cause: unknown) => new LibraryError({ reason: "query", cause });
  return makeStoreReads(sql, failed).declareStore(store, {
    forServer: ["search", "counts", "current"],
  });
});

export const layer = Layer.effect(LibrarySearch, make);
