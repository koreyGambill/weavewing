#!/usr/bin/env node

// @effect-diagnostics-next-line nodeBuiltinImport:off -- The dev CLI uses the workspace filename hash and generates a local environment ID.
import * as NodeCrypto from "node:crypto";
import { ThreadWorkspace, type ThreadDesignOption } from "@weave/contracts";
import { attachmentBelongsToThread } from "@weave/shared/attachmentIds";
import { parseAttachmentFileExtension } from "../src/attachmentStore.ts";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- The default home is picked with a synchronous exists check.
import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";
import * as HostProcess from "@weave/shared/HostProcess";
import { resolveWorktreeWeaveHome } from "@weave/shared/devHome";
import { defaultHomeDirName } from "@weave/shared/weaveHome";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { Command, Flag } from "effect/cli";

import { TEST_COPY_MARKER } from "../src/environment/ServerEnvironmentLabel.ts";
import * as ProjectionStore from "../src/orchestration-v2/ProjectionStore.ts";
import { initiativeLeadPredicate } from "../src/orchestration-v2/groups/GroupStore.ts";
import { rebuildMessageSearch } from "../src/orchestration-v2/messageSearchIndex.ts";
import { runMigrations } from "../src/persistence/Migrations.ts";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";

export class MigrateDevDbNotInWorktreeError extends Schema.TaggedError<MigrateDevDbNotInWorktreeError>()(
  "MigrateDevDbNotInWorktreeError",
  {},
) {
  override get message(): string {
    return "Not inside a linked git worktree. Pass --base-dir to target an isolated .weave directory.";
  }
}

export class MigrateDevDbSharedHomeError extends Schema.TaggedError<MigrateDevDbSharedHomeError>()(
  "MigrateDevDbSharedHomeError",
  {},
) {
  override get message(): string {
    return "Refusing to rebuild the shared ~/.weave database. Use an isolated --base-dir.";
  }
}

export class MigrateDevDbSourceMissingError extends Schema.TaggedError<MigrateDevDbSourceMissingError>()(
  "MigrateDevDbSourceMissingError",
  {
    sourcePath: Schema.String,
  },
) {
  override get message(): string {
    return `Source database does not exist at '${this.sourcePath}'.`;
  }
}

export class MigrateDevDbSourceIsDestinationError extends Schema.TaggedError<MigrateDevDbSourceIsDestinationError>()(
  "MigrateDevDbSourceIsDestinationError",
  {
    sourcePath: Schema.String,
  },
) {
  override get message(): string {
    return `Source database '${this.sourcePath}' resolves to a path this command rewrites. Pick a different --source or --base-dir.`;
  }
}

export class MigrateDevDbLegacySourceError extends Schema.TaggedError<MigrateDevDbLegacySourceError>()(
  "MigrateDevDbLegacySourceError",
  {
    sourcePath: Schema.String,
    legacyThreads: Schema.Number,
  },
) {
  override get message(): string {
    return `Source database '${this.sourcePath}' holds ${this.legacyThreads} legacy threads the server has not imported into V2 yet, which this command cannot carry over. Start a server once on a Weave home holding a copy of it so it imports them, then pass the userdata/statev2.sqlite that server leaves behind as --source.`;
  }
}

export class MigrateDevDbServerRunningError extends Schema.TaggedError<MigrateDevDbServerRunningError>()(
  "MigrateDevDbServerRunningError",
  {
    databasePath: Schema.String,
    pid: Schema.Number,
  },
) {
  override get message(): string {
    return `Dev database at '${this.databasePath}' is open by a running server (pid ${this.pid} per server-runtime.json). Stop that server first; if that pid is not actually a Weave server (stale descriptor, reused pid), delete the server-runtime.json next to the database and retry.`;
  }
}

export class MigrateDevDbDestinationBusyError extends Schema.TaggedError<MigrateDevDbDestinationBusyError>()(
  "MigrateDevDbDestinationBusyError",
  {
    databasePath: Schema.String,
    reason: Schema.Literals(["write-locked", "wal-held"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    const detail =
      this.reason === "write-locked"
        ? "the database is write-locked"
        : "another connection is holding its WAL";
    return `Dev database at '${this.databasePath}' looks in use (${detail}). Stop the dev server first; if none is running, delete the -wal/-shm files next to it.`;
  }
}

export class MigrateDevDbPhaseError extends Schema.TaggedError<MigrateDevDbPhaseError>()(
  "MigrateDevDbPhaseError",
  {
    phase: Schema.Literals(["snapshot", "prune", "compact", "migrate"]),
    databasePath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `migrate-dev-db failed during ${this.phase} on '${this.databasePath}'.`;
  }
}

export class MigrateDevDbLeadError extends Schema.TaggedError<MigrateDevDbLeadError>()(
  "MigrateDevDbLeadError",
  {
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Cannot keep the lead: ${this.reason}`;
  }
}

const isLeadError = Schema.is(MigrateDevDbLeadError);

const leadError = (reason: string) => (cause?: unknown) =>
  new MigrateDevDbLeadError({ reason, cause });

export interface RunMigrateDevDbInput {
  readonly baseDir?: string | undefined;
  readonly source?: string | undefined;
  readonly keepLead?: string | undefined;
  readonly projects: number;
  readonly threadsPerProject: number;
}

export interface RunMigrateDevDbOptions {
  /** Test override for the directory writes must never target. */
  readonly sharedHome?: string | undefined;
}

interface KeptProject {
  readonly title: string;
  readonly threads: number;
}

const removeDatabaseFiles = Effect.fn("removeDatabaseFiles")(function* (databasePath: string) {
  const fs = yield* FileSystem.FileSystem;
  for (const suffix of ["", "-wal", "-shm"]) {
    yield* fs.remove(`${databasePath}${suffix}`).pipe(Effect.orElseSucceed(() => undefined));
  }
});

const ServerRuntimeState = Schema.fromJsonString(Schema.Struct({ pid: Schema.Number }));
const decodeServerRuntimeState = Schema.decodeEffect(ServerRuntimeState);

const isProcessAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

// The runtime PID catches idle servers; leftover -shm files can come from read-only connections.
const ensureNotInUse = Effect.fn("ensureDevDbNotInUse")(function* (databasePath: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const runtimeStatePath = path.join(path.dirname(databasePath), "server-runtime.json");
  const runtimeState = yield* fs
    .readFileString(runtimeStatePath)
    .pipe(Effect.flatMap(decodeServerRuntimeState), Effect.option);
  if (Option.isSome(runtimeState) && isProcessAlive(runtimeState.value.pid)) {
    return yield* new MigrateDevDbServerRunningError({
      databasePath,
      pid: runtimeState.value.pid,
    });
  }

  if (!(yield* fs.exists(databasePath))) {
    return;
  }
  const checkpoint = yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql.unsafe("PRAGMA busy_timeout = 0").unprepared;
    yield* sql.unsafe("BEGIN IMMEDIATE").unprepared;
    yield* sql.unsafe("ROLLBACK").unprepared;
    return yield* sql.unsafe<{ busy: number }>("PRAGMA wal_checkpoint(TRUNCATE)").unprepared;
  }).pipe(
    Effect.provide(NodeSqliteClient.layer({ filename: databasePath })),
    Effect.mapError(
      (cause) =>
        new MigrateDevDbDestinationBusyError({
          databasePath,
          reason: "write-locked",
          cause,
        }),
    ),
  );
  if (checkpoint[0] !== undefined && Number(checkpoint[0].busy) !== 0) {
    return yield* new MigrateDevDbDestinationBusyError({
      databasePath,
      reason: "wal-held",
    });
  }
});

const RECOVERY_KINDS: ReadonlyArray<ProjectionStore.ProjectionRecoveryKind> = [
  "queued-runs",
  "runtime",
  "subagent-results",
  "delegated-completions",
];

const CLEARED_TABLES: ReadonlyArray<string> = [
  "scheduled_tasks",
  "orchestration_v2_effect_outbox",
  "orchestration_v2_thread_launch_workflows",
  "orchestration_command_receipts",
  "provider_session_runtime",
  "auth_sessions",
  "auth_pairing_links",
  "peer_environment_links",
  "connection_attempts",
  // Undelivered replies resume at boot and would start turns on copied threads.
  "thread_reply_requests",
  "orchestration_goal_updates",
  "orchestration_goal_update_deliveries",
];

const PROVIDER_SESSIONS_TABLE = "orchestration_v2_projection_provider_sessions";
/** Its marks on channel posts name a channel in `thread_id`, and channels are copied whole. */
const MARKS_TABLE = "message_bookmarks";
const ON_CHANNEL = "thread_id GLOB 'channel:*'";
const FTS5_SHADOW_SUFFIXES = ["_data", "_idx", "_content", "_docsize", "_config"];

// Settled threads stay: they are most of real history, and the UI shows them.
const rootIsVisible = (sql: SqlClient.SqlClient) => sql`
  root.deleted_at IS NULL
  AND json_extract(root.payload_json, '$.deletedAt') IS NULL
  AND json_extract(root.payload_json, '$.archivedAt') IS NULL`;

// One read transaction keeps the copy, and its legacy-thread guard, consistent with concurrent
// server writes. The server imports V1 threads at boot, and the copy keeps only threads with V2
// rows, so unimported ones would vanish silently (see LegacyV1ThreadImporter.pendingThreadCount).
const copySourceSlice = Effect.fn("copyDevDbSourceSlice")(function* (
  sourcePath: string,
  keepLead: string | undefined,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ATTACH DATABASE ${`${NodeURL.pathToFileURL(sourcePath).href}?mode=ro`} AS src`;

  yield* sql.withTransaction(
    Effect.gen(function* () {
      const schema = yield* sql<{ type: string; name: string; sql: string }>`
        SELECT type, name, sql FROM src.sqlite_master
        WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'`;
      // table_info leaves out generated columns, which INSERT cannot write but SELECT * returns.
      const storedColumns = yield* sql<{ name: string; column: string; notnull: number }>`
        SELECT m.name, c.name AS "column", c."notnull"
        FROM src.sqlite_master m, pragma_table_info(m.name, 'src') c
        WHERE m.type = 'table'
        ORDER BY m.name, c.cid`;
      const columnLists = new Map<string, string>();
      const threadIdNullable = new Map<string, boolean>();
      for (const { name, column, notnull } of storedColumns) {
        const quoted = `"${column.replaceAll('"', '""')}"`;
        const list = columnLists.get(name);
        columnLists.set(name, list === undefined ? quoted : `${list}, ${quoted}`);
        if (column === "thread_id") threadIdNullable.set(name, notnull === 0);
      }
      // FTS5 makes its own shadow tables and contentless rows cannot be copied:
      // create the virtual table, skip its shadow tables and rows, and rebuild the
      // index once the messages and triggers are in.
      const virtualTables = schema
        .filter((entry) => entry.type === "table" && /^CREATE VIRTUAL TABLE/i.test(entry.sql))
        .map((entry) => entry.name);
      const isShadowTable = (name: string) =>
        virtualTables.some((virtual) =>
          FTS5_SHADOW_SUFFIXES.some((suffix) => name === `${virtual}${suffix}`),
        );
      const tables = schema.filter((entry) => entry.type === "table" && !isShadowTable(entry.name));
      const filtered = tables.some((table) => table.name === "orchestration_v2_projection_threads");
      // A row that points into a cleared table cannot be copied, so whatever references one is
      // cleared with it, however far down the chain a newer migration added it.
      const references = yield* sql<{ name: string; parent: string }>`
        SELECT m.name, f."table" AS parent FROM src.sqlite_master m, pragma_foreign_key_list(m.name, 'src') f
        WHERE m.type = 'table'`;
      const cleared = new Set(CLEARED_TABLES);
      for (let grew = true; grew;) {
        grew = false;
        for (const { name, parent } of references) {
          if (cleared.has(parent) && !cleared.has(name)) {
            cleared.add(name);
            grew = true;
          }
        }
      }

      if (tables.some((table) => table.name === "projection_threads")) {
        // The V2 tables, application_event_version, and the partial index arrive in
        // the same migration. Without the hint SQLite scans each thread's stream.
        const [pending] = filtered
          ? yield* sql<{ count: number }>`
              SELECT COUNT(*) AS count FROM src.projection_threads AS thread
              WHERE NOT EXISTS (
                SELECT 1
                FROM src.orchestration_events AS event INDEXED BY orchestration_events_v2_created_threads_idx
                WHERE event.application_event_version = 2
                  AND event.aggregate_kind = 'thread'
                  AND event.stream_id = thread.thread_id
                  AND event.event_type = 'thread.created'
              )`
          : yield* sql<{ count: number }>`SELECT COUNT(*) AS count FROM src.projection_threads`;
        const legacyThreads = Number(pending?.count ?? 0);
        if (legacyThreads > 0) {
          return yield* new MigrateDevDbLegacySourceError({ sourcePath, legacyThreads });
        }
      }

      for (const table of tables) yield* sql.unsafe(table.sql).unprepared;
      if (filtered) {
        yield* sql`CREATE TEMP TABLE copied_threads (thread_id TEXT PRIMARY KEY)`;
        yield* sql`INSERT OR IGNORE INTO copied_threads
          SELECT family.thread_id FROM src.orchestration_v2_projection_threads family
          JOIN src.orchestration_v2_projection_threads root ON root.thread_id =
            COALESCE(json_extract(family.payload_json, '$.lineage.rootThreadId'), family.thread_id)
          WHERE ${rootIsVisible(sql)}`;
        // A standalone fork can lead after its original root is archived.
        yield* sql`INSERT OR IGNORE INTO copied_threads
          SELECT thread_id FROM src.orchestration_v2_projection_threads
          WHERE thread_id = ${keepLead ?? null}`;
      }
      for (const { name } of tables) {
        if (cleared.has(name) || virtualTables.includes(name)) continue;
        const nullable = threadIdNullable.get(name);
        const filter = !filtered
          ? ""
          : name === "orchestration_events"
            ? // Two ranges let SQLite seek the (aggregate_kind, stream_id) index instead of scanning.
              `WHERE (aggregate_kind = 'thread' AND stream_id IN (SELECT thread_id FROM copied_threads))
                OR aggregate_kind < 'thread' OR aggregate_kind > 'thread'`
            : nullable === undefined || name === PROVIDER_SESSIONS_TABLE
              ? ""
              : `WHERE thread_id IN (SELECT thread_id FROM copied_threads)${nullable ? " OR thread_id IS NULL" : ""}${name === MARKS_TABLE ? ` OR ${ON_CHANNEL}` : ""}`;
        const columns = columnLists.get(name);
        yield* sql.unsafe(
          `INSERT INTO main."${name}" (${columns}) SELECT ${columns} FROM src."${name}" ${filter}`,
        ).unprepared;
      }
      yield* sql`DELETE FROM main.sqlite_sequence`;
      yield* sql`INSERT INTO main.sqlite_sequence SELECT name, seq FROM src.sqlite_sequence`;
      for (const entry of schema) {
        if (entry.type !== "table") yield* sql.unsafe(entry.sql).unprepared;
      }
      yield* rebuildMessageSearch(sql);
    }),
  );
  yield* sql`DETACH DATABASE src`;
});

const isLink = Effect.fn("isLink")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readLink(file).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
});

interface LeadFile {
  readonly relative: string;
  readonly contents: string;
}

const LeadWorkspaceFormat = Schema.fromJsonString(Schema.Struct({ formatVersion: Schema.Number }));

const LeadWorkspaceJson = Schema.fromJsonString(
  Schema.Struct({
    formatVersion: Schema.Literal(3),
    workspace: Schema.Struct({
      threadId: ThreadWorkspace.fields.threadId,
      revision: ThreadWorkspace.fields.revision,
      questions: ThreadWorkspace.fields.questions,
      designGroups: ThreadWorkspace.fields.designGroups,
      updatedAt: ThreadWorkspace.fields.updatedAt,
    }),
  }),
);

const decodeLeadWorkspaceFormat = Schema.decodeEffect(LeadWorkspaceFormat);
const decodeLeadWorkspace = Schema.decodeEffect(LeadWorkspaceJson);
const encodeThreadWorkspace = Schema.encodeEffect(Schema.fromJsonString(ThreadWorkspace));

const readLeadWorkspace = Effect.fn("readLeadWorkspace")(function* (
  sourceDir: string,
  threadId: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const name = `${NodeCrypto.createHash("sha256").update(threadId).digest("hex")}.json`;
  const workspacePath = path.join("thread-workspaces", name);
  const readSourceFile = Effect.fn("readLeadSourceFile")(function* (relative: string) {
    const file = path.join(sourceDir, relative);
    if (yield* isLink(file)) {
      return yield* leadError(`'${file}' is linked; copy only local fixture data.`)();
    }
    if (!(yield* fs.exists(file))) return undefined;
    if ((yield* fs.realPath(file)) !== file) {
      return yield* leadError(`'${file}' is linked; copy only local fixture data.`)();
    }
    return yield* fs.readFileString(file);
  });

  const source = yield* readSourceFile(workspacePath);
  if (source === undefined) return undefined;
  const unreadable = leadError(`'${workspacePath}' is not a readable thread workspace.`);
  const { formatVersion } = yield* decodeLeadWorkspaceFormat(source).pipe(
    Effect.mapError(unreadable),
  );
  if (formatVersion !== 3) {
    return yield* leadError(
      `'${workspacePath}' uses workspace format ${formatVersion}; open the lead in a current Weave once so it is rewritten.`,
    )();
  }
  const { workspace } = yield* decodeLeadWorkspace(source).pipe(Effect.mapError(unreadable));
  if (workspace.threadId !== threadId) {
    return yield* leadError("its workspace belongs to a different thread.")();
  }

  const mocks: Array<LeadFile> = [];
  const copied = new Set<string>();
  // A pending question needs its pages; a settled one only shows "No picture" without them.
  const copyMock = Effect.fn("copyLeadMock")(function* (id: string | undefined, required: boolean) {
    if (id === undefined || copied.has(id)) return id;
    if (
      !/^[a-zA-Z0-9_-]+$/.test(id) ||
      !attachmentBelongsToThread(id, threadId) ||
      parseAttachmentFileExtension(id) !== "html"
    ) {
      return undefined;
    }
    const relative = path.join("attachments", `${id}.html`);
    const contents = yield* readSourceFile(relative);
    if (contents === undefined) {
      if (!required) return undefined;
      return yield* leadError(`an open question's mock is missing at '${relative}'.`)();
    }
    mocks.push({ relative, contents });
    copied.add(id);
    return id;
  });
  const copyOptions = Effect.fn("copyLeadMockOptions")(function* <
    T extends { readonly options: ReadonlyArray<ThreadDesignOption> },
  >(choice: T | undefined, required: boolean) {
    if (choice === undefined) return undefined;
    const options = yield* Effect.forEach(choice.options, ({ mockAttachmentId, ...option }) =>
      copyMock(mockAttachmentId, required).pipe(
        Effect.map((id) => (id === undefined ? option : { ...option, mockAttachmentId: id })),
      ),
    );
    return { ...choice, options };
  });
  const questions = yield* Effect.forEach(
    workspace.questions,
    Effect.fn(function* ({
      snooze: _snooze,
      sentInMessageId: _sent,
      discussedInMessageId: _discussion,
      settledFromMessageId: _settled,
      visual,
      design,
      ...question
    }) {
      const pending = question.state === "open" || question.state === "deferred";
      const copiedVisual = yield* copyOptions(visual, pending);
      const copiedDesign = yield* copyOptions(design, pending);
      return {
        ...question,
        ...(copiedVisual === undefined ? {} : { visual: copiedVisual }),
        ...(copiedDesign === undefined ? {} : { design: copiedDesign }),
      };
    }),
  );
  const lead: LeadWorkspace = {
    mocks,
    relative: workspacePath,
    workspace: {
      ...workspace,
      questions,
      items: [],
      artifacts: [],
      summaryNotes: "",
      childPreamble: "",
    },
  };
  // Encoded now as well, so a workspace that cannot be rewritten is refused before any change.
  yield* leadWorkspaceFiles(lead, undefined);
  return lead;
});

interface LeadWorkspace {
  readonly mocks: ReadonlyArray<LeadFile>;
  readonly relative: string;
  readonly workspace: ThreadWorkspace;
}

/**
 * The lead's files, mocks before the workspace that names them. A question keeps its initiative
 * or goal tag only when `keptGroupIds` kept that group; without them every tag is kept.
 */
const leadWorkspaceFiles = Effect.fn("leadWorkspaceFiles")(function* (
  lead: LeadWorkspace,
  keptGroupIds: ReadonlySet<string> | undefined,
) {
  const questions = lead.workspace.questions.map(({ targetGroupId, ...question }) =>
    targetGroupId === undefined || (keptGroupIds !== undefined && !keptGroupIds.has(targetGroupId))
      ? question
      : { ...question, targetGroupId },
  );
  const encoded = yield* encodeThreadWorkspace({ ...lead.workspace, questions }).pipe(
    Effect.mapError(leadError("its workspace could not be rewritten.")),
  );
  return [
    ...lead.mocks,
    { relative: lead.relative, contents: `{"formatVersion":3,"workspace":${encoded}}` },
  ];
});

const writeLeadWorkspace = Effect.fn("writeLeadWorkspace")(function* (
  stateDir: string,
  files: ReadonlyArray<LeadFile>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const writeStateFile = Effect.fn("writeLeadStateFile")(function* ({
    relative,
    contents,
  }: LeadFile) {
    const dir = path.join(stateDir, path.dirname(relative));
    yield* fs.makeDirectory(dir, { recursive: true });
    if ((yield* fs.realPath(dir)) !== dir) {
      return yield* leadError(`'${dir}' is linked; write only local fixture data.`)();
    }
    const staging = yield* fs.makeTempFileScoped({ directory: dir });
    yield* fs.writeFileString(staging, contents, { mode: 0o600 });
    yield* fs.rename(staging, path.join(stateDir, relative));
  }, Effect.scoped);
  yield* Effect.forEach(files, writeStateFile, { discard: true });
});

interface LeadFixture {
  readonly threadId: string;
  readonly sourceId: string;
  readonly destinationId: string;
}

const pruneLeadGroups = Effect.fn("pruneLeadGroups")(function* (lead: LeadFixture) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TEMP TABLE lead_initiatives AS
    SELECT group_id FROM orchestration_group_projection
    WHERE kind = 'initiative' AND lead_thread_id = ${lead.threadId}
      AND lead_environment_id = ${lead.sourceId}`;
  // Goals at any depth under a kept initiative, each with the initiative it belongs to.
  yield* sql`CREATE TEMP TABLE lead_goals AS
    WITH RECURSIVE tree (group_id, initiative_id) AS (
      SELECT goal.group_id, goal.parent_id FROM orchestration_group_projection AS goal
      WHERE goal.kind = 'goal' AND goal.parent_id IN (SELECT group_id FROM lead_initiatives)
      UNION ALL
      SELECT child.group_id, tree.initiative_id FROM orchestration_group_projection AS child
      JOIN tree ON child.parent_id = tree.group_id
      WHERE child.kind = 'goal'
    )
    SELECT group_id, initiative_id FROM tree`;
  yield* sql`DELETE FROM orchestration_group_projection
    WHERE group_id NOT IN (SELECT group_id FROM lead_initiatives)
      AND group_id NOT IN (SELECT group_id FROM lead_goals)`;
  yield* sql`DELETE FROM orchestration_group_membership_projection
    WHERE group_id NOT IN (SELECT group_id FROM orchestration_group_projection)
      OR thread_environment_id <> ${lead.sourceId} OR thread_id <> ${lead.threadId}`;
  yield* sql`DELETE FROM orchestration_initiative_history`;
  yield* sql`DELETE FROM orchestration_group_events`;
  yield* sql`UPDATE orchestration_group_membership_projection SET thread_environment_id = ${lead.destinationId}`;
  // Their parent folders are gone, and their home project may be pruned or on another machine.
  yield* sql`UPDATE orchestration_group_projection SET payload_json = json_set(payload_json, '$.parentId', NULL)
    WHERE kind = 'initiative' AND parent_id NOT IN (SELECT group_id FROM lead_initiatives)`;
  yield* sql`UPDATE orchestration_group_projection SET payload_json = json_set(payload_json,
      '$.homeProject', json_object('environmentId', ${lead.sourceId}, 'projectId',
        (SELECT project_id FROM orchestration_v2_projection_threads WHERE thread_id = ${lead.threadId})))
    WHERE kind = 'initiative' AND (
      json_extract(payload_json, '$.homeProject.environmentId') IS NOT ${lead.sourceId}
      OR json_extract(payload_json, '$.homeProject.projectId') NOT IN (
        SELECT project_id FROM projection_projects))`;
  yield* sql`UPDATE orchestration_group_projection AS goal SET payload_json = json_set(goal.payload_json,
      '$.homeProject', json_extract(initiative.payload_json, '$.homeProject'))
    FROM lead_goals JOIN orchestration_group_projection AS initiative
      ON initiative.group_id = lead_goals.initiative_id
    WHERE goal.group_id = lead_goals.group_id`;
  for (const [table, fields] of [
    ["orchestration_group_projection", ["leadThread", "homeProject", "confirmed.by"]],
    ["orchestration_group_membership_projection", ["thread", "addedBy"]],
  ] as const) {
    for (const field of fields) {
      const key = `$.${field}.environmentId`;
      yield* sql`UPDATE ${sql(table)} SET payload_json = json_set(payload_json, ${key}, ${lead.destinationId})
        WHERE json_extract(payload_json, ${key}) = ${lead.sourceId}`;
    }
  }
  // Other threads and machines are not in the fixture. A confirmation is optional and shown
  // with its author, so it goes; a membership needs an author, and nothing shows it.
  const otherThread = (
    field: string,
  ) => sql`json_extract(payload_json, ${`${field}.kind`}) = 'thread'
    AND (json_extract(payload_json, ${`${field}.threadId`}) IS NOT ${lead.threadId}
      OR json_extract(payload_json, ${`${field}.environmentId`}) IS NOT ${lead.destinationId})`;
  yield* sql`UPDATE orchestration_group_projection SET payload_json = json_remove(payload_json, '$.confirmed')
    WHERE ${otherThread("$.confirmed.by")}`;
  yield* sql`UPDATE orchestration_group_membership_projection
    SET payload_json = json_set(payload_json, '$.addedBy', json('{"kind":"user"}'))
    WHERE ${otherThread("$.addedBy")}`;
  yield* sql`UPDATE orchestration_group_projection SET payload_json = json_set(payload_json, '$.leadThread', NULL)
    WHERE kind = 'goal' AND json_extract(payload_json, '$.leadThread') IS NOT NULL`;
  // A copy must not start agents that look at the real goals.
  yield* sql`UPDATE orchestration_group_projection
    SET payload_json = json_remove(payload_json, '$.keepChecking')`;
});

const pruneSnapshot = Effect.fn("pruneDevDbSnapshot")(function* (
  input: RunMigrateDevDbInput,
  lead?: LeadFixture,
) {
  const sql = yield* SqlClient.SqlClient;

  // Usage-limit recovery also depends on settings; exclude latest-run failures and recovery choices.
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const recoveryThreadIds = yield* Effect.forEach(RECOVERY_KINDS, (kind) =>
    projections.getRecoveryThreadIds(kind),
  );
  yield* sql`CREATE TEMP TABLE live_threads (thread_id TEXT PRIMARY KEY)`;
  for (const threadId of new Set(recoveryThreadIds.flat())) {
    yield* sql`INSERT INTO live_threads (thread_id) VALUES (${threadId})`;
  }
  yield* sql`INSERT OR IGNORE INTO live_threads (thread_id)
    SELECT r.thread_id FROM orchestration_v2_projection_runs r
    WHERE r.status = 'failed' AND r.ordinal = (
      SELECT MAX(latest.ordinal) FROM orchestration_v2_projection_runs latest
      WHERE latest.thread_id = r.thread_id)
    UNION
    SELECT thread_id FROM orchestration_v2_projection_threads
    WHERE json_extract(payload_json, '$.limitRecovery') IS NOT NULL`;

  // Clone or drop whole thread families to preserve fork and subagent lineage reads.
  yield* sql`CREATE TEMP TABLE thread_families AS
    SELECT thread_id, updated_at,
      COALESCE(json_extract(payload_json, '$.lineage.rootThreadId'), thread_id) AS root_id
    FROM orchestration_v2_projection_threads`;

  yield* sql`CREATE TEMP TABLE stopped_families AS
    SELECT f.root_id, root.project_id, MAX(f.updated_at) AS updated_at, COUNT(*) AS size
    FROM thread_families f
    JOIN orchestration_v2_projection_threads root ON root.thread_id = f.root_id
    WHERE ${rootIsVisible(sql)}
    GROUP BY f.root_id, root.project_id
    HAVING SUM(f.thread_id IN (SELECT thread_id FROM live_threads)) = 0`;

  if (lead !== undefined) {
    const [thread] = yield* sql`SELECT root.thread_id
      FROM orchestration_v2_projection_threads root JOIN projection_projects p USING (project_id)
      WHERE root.thread_id = ${lead.threadId} AND p.deleted_at IS NULL AND ${rootIsVisible(sql)}
        AND ${initiativeLeadPredicate(sql)}`;
    if (thread === undefined) {
      return yield* leadError(
        `thread '${lead.threadId}' is missing, archived, deleted, or not a lead (a subagent, side chat, or delegated thread).`,
      )();
    }
  }

  yield* sql`CREATE TEMP TABLE kept_projects AS
    SELECT p.project_id
    FROM projection_projects p
    LEFT JOIN (
      SELECT project_id, MAX(updated_at) AS last_stopped_at
      FROM stopped_families
      GROUP BY project_id
    ) q ON q.project_id = p.project_id
    WHERE p.deleted_at IS NULL
    ORDER BY (p.project_id IS (SELECT project_id FROM orchestration_v2_projection_threads
      WHERE thread_id = ${lead?.threadId ?? null})) DESC, (q.last_stopped_at IS NULL) ASC,
      COALESCE(q.last_stopped_at, p.updated_at) DESC
    LIMIT ${input.projects}`;

  yield* sql`CREATE TEMP TABLE kept_threads AS
    SELECT f.thread_id FROM thread_families f
    WHERE f.root_id IN (
      SELECT root_id FROM (
        SELECT
          sf.root_id,
          ROW_NUMBER() OVER (
            PARTITION BY sf.project_id
            ORDER BY sf.updated_at DESC
          ) AS recency_rank
        FROM stopped_families sf
        JOIN kept_projects kp ON kp.project_id = sf.project_id
        -- One orchestrator family can hold hundreds of subagents and most of
        -- the database, so a family larger than the limit is skipped.
        WHERE sf.size <= ${input.threadsPerProject}
      )
      WHERE recency_rank <= ${input.threadsPerProject}
    )`;

  if (lead !== undefined) {
    // The lead is re-rooted without history, so the family it came from would point at it.
    yield* sql`DELETE FROM kept_threads WHERE thread_id IN (
      SELECT thread_id FROM thread_families WHERE root_id = (
        SELECT root_id FROM thread_families WHERE thread_id = ${lead.threadId}))`;
    yield* sql`INSERT INTO kept_threads VALUES (${lead.threadId})`;
  }

  const threadTables = yield* sql<{ name: string }>`
    SELECT m.name FROM sqlite_master m, pragma_table_info(m.name) c
    WHERE m.type = 'table' AND c.name = 'thread_id'
      AND m.name <> ${PROVIDER_SESSIONS_TABLE}`;

  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`DELETE FROM projection_projects
        WHERE project_id NOT IN (SELECT project_id FROM kept_projects)`;
      yield* sql`DELETE FROM ${sql(PROVIDER_SESSIONS_TABLE)}
        WHERE COALESCE(thread_id, '') NOT IN (SELECT thread_id FROM kept_threads)
          AND provider_session_id NOT IN (
            SELECT provider_session_id FROM orchestration_v2_projection_provider_session_bindings
            WHERE thread_id IN (SELECT thread_id FROM kept_threads)
          )`;
      for (const { name } of threadTables) {
        yield* sql.unsafe(
          `DELETE FROM "${name}" WHERE thread_id NOT IN (SELECT thread_id FROM kept_threads)${name === MARKS_TABLE ? ` AND NOT ${ON_CHANNEL}` : ""}`,
        ).unprepared;
      }
      yield* sql`DELETE FROM orchestration_v2_projection_context_transfers
        WHERE source_thread_id NOT IN (SELECT thread_id FROM kept_threads)
           OR target_thread_id NOT IN (SELECT thread_id FROM kept_threads)`;
      yield* sql`DELETE FROM orchestration_events
        WHERE (aggregate_kind = 'thread'
            AND stream_id NOT IN (SELECT thread_id FROM kept_threads))
           OR (aggregate_kind = 'project'
            AND stream_id NOT IN (SELECT project_id FROM kept_projects))`;
      yield* sql`UPDATE orchestration_v2_projection_threads
        SET payload_json = json_set(payload_json, '$.pullRequests', json((
          SELECT json_group_array(json_remove(link.value, '$.watch') ORDER BY link.key)
          FROM json_each(payload_json, '$.pullRequests') AS link)))
        WHERE EXISTS (
          SELECT 1 FROM json_each(payload_json, '$.pullRequests') AS link
          WHERE json_extract(link.value, '$.watch') IS NOT NULL)`;
      // A watch would start turns on copied threads.
      yield* sql`UPDATE orchestration_group_membership_projection
        SET payload_json = json_remove(payload_json, '$.watch')
        WHERE json_extract(payload_json, '$.watch') IS NOT NULL`;
      // Copied threads keep their real worktree paths, where a settle script would run.
      yield* sql`UPDATE projection_projects
        SET scripts_json = (
          SELECT json_group_array(json_remove(script.value, '$.runOnSettle') ORDER BY script.key)
          FROM json_each(scripts_json) AS script)
        WHERE EXISTS (
          SELECT 1 FROM json_each(scripts_json) AS script
          WHERE json_extract(script.value, '$.runOnSettle') IS NOT NULL)`;
      if (lead !== undefined) {
        // Keep a reviewable thread shell without the provider state that boot recovery consumes.
        // Sessions another kept thread is bound to stay with that thread.
        yield* sql`DELETE FROM ${sql(PROVIDER_SESSIONS_TABLE)}
          WHERE (thread_id = ${lead.threadId} OR provider_session_id IN (
              SELECT provider_session_id FROM orchestration_v2_projection_provider_session_bindings
              WHERE thread_id = ${lead.threadId}))
            AND provider_session_id NOT IN (
              SELECT provider_session_id FROM orchestration_v2_projection_provider_session_bindings
              WHERE thread_id <> ${lead.threadId})`;
        for (const { name } of threadTables) {
          if (
            name === "orchestration_v2_projection_threads" ||
            name === "orchestration_group_membership_projection"
          )
            continue;
          yield* sql`DELETE FROM ${sql(name)} WHERE thread_id = ${lead.threadId}`;
        }
        yield* sql`DELETE FROM orchestration_v2_projection_context_transfers
          WHERE source_thread_id = ${lead.threadId} OR target_thread_id = ${lead.threadId}`;
        yield* sql`DELETE FROM orchestration_events WHERE aggregate_kind = 'thread'
          AND stream_id = ${lead.threadId} AND event_type <> 'thread.created'`;
        yield* sql`UPDATE orchestration_v2_projection_threads
          SET active_provider_thread_id = NULL,
            payload_json = json_set(json_remove(payload_json, '$.limitRecovery',
                '$.pendingContextCarry', '$.contextRewind', '$.contextSplit', '$.linkOrigin',
                '$.continuedFrom', '$.continuedOn', '$.trackedAsks', '$.waitingAnswers', '$.waitingFlags',
                '$.titleRegeneration', '$.rollbackRequestId', '$.developmentEnvironment',
                '$.linkedDevelopmentEnvironments', '$.unlinkedDevelopmentEnvironmentIds',
                '$.recordDraftCount', '$.trackedAnswersRevision', '$.waiting', '$.waitingCounts'),
              '$.autoSettleDisabledAt', COALESCE(json_extract(payload_json, '$.autoSettleDisabledAt'),
                strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
              '$.activeProviderThreadId', NULL,
              '$.forkedFrom', NULL,
              '$.lineage', json_object(
                'rootThreadId', thread_id,
                'parentThreadId', NULL,
                'relationshipToParent', NULL))
          WHERE thread_id = ${lead.threadId}`;
        yield* pruneLeadGroups(lead);
      }
      for (const table of CLEARED_TABLES) {
        yield* sql`DELETE FROM ${sql(table)}`;
      }
    }),
  );

  const keptProjects = yield* sql<{ title: string; threads: number }>`
    SELECT
      p.title,
      (SELECT COUNT(*) FROM orchestration_v2_projection_threads t
        WHERE t.project_id = p.project_id) AS threads
    FROM projection_projects p
    ORDER BY p.updated_at DESC`;
  const [events] = yield* sql<{ count: number }>`
    SELECT COUNT(*) AS count FROM orchestration_events`;
  const groups = yield* sql<{ group_id: string }>`
    SELECT group_id FROM orchestration_group_projection`;

  return {
    projects: keptProjects as ReadonlyArray<KeptProject>,
    eventCount: events?.count ?? 0,
    groupIds: new Set(groups.map((group) => group.group_id)),
  };
});

// Peer links preview builds recorded 68-70 before main took those slots for other migrations.
// A snapshot with exactly that history drops the preview's schema so main's 68+ can run.
const PEER_LINKS_PREVIEW_HISTORY = [
  "68:PeerLinks",
  "69:PeerLinkFence",
  "70:WaitingLinkRequestIndex",
];

const forgetPeerLinksPreviewHistory = Effect.fn("forgetPeerLinksPreviewHistory")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'`;
  if (tables.length === 0) return;
  const tail = yield* sql<{ migration_id: number; name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations WHERE migration_id >= 68
    ORDER BY migration_id`;
  const history = tail.map((row) => `${row.migration_id}:${row.name}`);
  if (history.join() !== PEER_LINKS_PREVIEW_HISTORY.join()) return;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`DROP INDEX IF EXISTS orchestration_v2_projection_turn_items_waiting_link_idx`;
      yield* sql`DROP TABLE IF EXISTS peer_environment_links`;
      yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id >= 68`;
    }),
  );
});

export const runMigrateDevDb = Effect.fn("runMigrateDevDb")(function* (
  input: RunMigrateDevDbInput,
  options: RunMigrateDevDbOptions = {},
) {
  // Negative SQLite LIMITs mean unlimited; validate direct callers as well as CLI flags.
  if (input.projects < 1 || input.threadsPerProject < 0) {
    return yield* Effect.die("projects must be >= 1 and threadsPerProject >= 0");
  }
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const home = yield* HostProcess.HomeDirectory;
  const sharedHome = path.resolve(
    options.sharedHome ??
      path.join(
        home,
        defaultHomeDirName((relative) => NodeFS.existsSync(path.join(home, relative))),
      ),
  );
  const sourcePath = path.resolve(
    input.source ?? path.join(sharedHome, "userdata", "statev2.sqlite"),
  );

  const baseDir =
    input.baseDir !== undefined
      ? path.resolve(input.baseDir)
      : yield* resolveWorktreeWeaveHome(process.cwd());
  if (baseDir === undefined) {
    return yield* new MigrateDevDbNotInWorktreeError();
  }
  const stateDir = path.join(baseDir, "userdata");
  const databasePath = path.join(stateDir, "statev2.sqlite");
  const snapshotPath = `${databasePath}.migrate-dev-db-tmp`;

  if (!(yield* fs.exists(sourcePath))) {
    return yield* new MigrateDevDbSourceMissingError({ sourcePath });
  }
  const [canonicalBaseDir, canonicalSharedHome] = yield* Effect.all([
    fs.realPath(baseDir).pipe(Effect.orElseSucceed(() => baseDir)),
    fs.realPath(sharedHome).pipe(Effect.orElseSucceed(() => sharedHome)),
  ]);
  if (canonicalBaseDir === canonicalSharedHome) {
    return yield* new MigrateDevDbSharedHomeError();
  }
  // Both destination and snapshot are deleted below; reject sources resolving to either.
  const canonicalSourcePath = yield* fs
    .realPath(sourcePath)
    .pipe(Effect.orElseSucceed(() => sourcePath));
  for (const destination of [databasePath, snapshotPath]) {
    const canonicalDestination = yield* fs
      .realPath(destination)
      .pipe(Effect.orElseSucceed(() => destination));
    if (canonicalSourcePath === canonicalDestination) {
      return yield* new MigrateDevDbSourceIsDestinationError({ sourcePath });
    }
  }

  yield* fs.makeDirectory(stateDir, { recursive: true });

  const sourceStateDir = path.dirname(canonicalSourcePath);
  // A link would read or write state outside the directories this command owns.
  const readLocalId = Effect.fn("readLocalEnvironmentId")(function* (file: string) {
    if (yield* isLink(file)) {
      return yield* leadError(`'${file}' is linked; use a local environment ID.`)();
    }
    if (!(yield* fs.exists(file))) return undefined;
    return (yield* fs.readFileString(file)).trim();
  });
  const lead = yield* Effect.gen(function* () {
    if (input.keepLead === undefined) return undefined;
    // Resolved after creation so a linked ancestor, such as macOS /tmp, compares equal.
    const canonicalStateDir = path.join(yield* fs.realPath(baseDir), "userdata");
    if ((yield* fs.realPath(stateDir)) !== canonicalStateDir) {
      return yield* leadError("the dev userdata directory must be local to the base directory.")();
    }
    const sourceIdPath = path.join(sourceStateDir, "environment-id");
    const sourceId = yield* readLocalId(sourceIdPath);
    if (!sourceId) {
      return yield* leadError(`the source has no environment ID at '${sourceIdPath}'.`)();
    }
    const destinationIdPath = path.join(canonicalStateDir, "environment-id");
    const existingId = yield* readLocalId(destinationIdPath);
    if (existingId === "") {
      return yield* leadError(`'${destinationIdPath}' is empty.`)();
    }
    const destinationId = existingId ?? NodeCrypto.randomUUID();
    if (sourceId === destinationId) {
      return yield* leadError("the source and dev environment IDs must differ.")();
    }
    // The server reads every workspace in the directory, so earlier ones would mix into this lead.
    for (const dir of ["thread-workspaces", "attachments"]) {
      const target = path.join(canonicalStateDir, dir);
      const used =
        (yield* isLink(target)) ||
        ((yield* fs.exists(target)) && (yield* fs.readDirectory(target)).length > 0);
      if (used) {
        return yield* leadError(
          `'${target}' already holds data; pass a fresh --base-dir for the lead fixture.`,
        )();
      }
    }
    const workspace = yield* readLeadWorkspace(sourceStateDir, input.keepLead);
    return {
      threadId: input.keepLead,
      sourceId,
      destinationId,
      stateDir: canonicalStateDir,
      // Written only once every check has passed, so a refused run leaves the directory as it was.
      newIdPath: existingId === undefined ? destinationIdPath : undefined,
      workspace,
    };
  }).pipe(
    Effect.catchTags({
      PlatformError: (cause) =>
        Effect.fail(
          new MigrateDevDbLeadError({ reason: "its fixture files are unreadable.", cause }),
        ),
    }),
  );

  const wrapPhase =
    (phase: MigrateDevDbPhaseError["phase"], phaseDatabasePath: string) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.mapError(
          (cause) => new MigrateDevDbPhaseError({ phase, databasePath: phaseDatabasePath, cause }),
        ),
      );

  yield* removeDatabaseFiles(snapshotPath);
  const { executedMigrations, pruned } = yield* Effect.gen(function* () {
    yield* Console.log(`Copying visible threads from ${sourcePath} (read-only)...`);
    yield* copySourceSlice(sourcePath, lead?.threadId).pipe(
      Effect.provide(NodeSqliteClient.layer({ filename: snapshotPath })),
      Effect.catchTags({
        SqlError: (cause) =>
          Effect.fail(
            new MigrateDevDbPhaseError({ phase: "snapshot", databasePath: sourcePath, cause }),
          ),
      }),
    );
    // Checkpoints the destination, so it runs after the copy's legacy guard.
    yield* ensureNotInUse(databasePath);

    // Migrate first so prune queries can use columns missing from older sources.
    yield* Console.log("Running migrations on the snapshot...");
    const executed = yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql.unsafe("PRAGMA foreign_keys = ON").unprepared;
      yield* forgetPeerLinksPreviewHistory();
      return yield* runMigrations();
    }).pipe(
      Effect.provide(NodeSqliteClient.layer({ filename: snapshotPath })),
      wrapPhase("migrate", snapshotPath),
    );

    yield* Console.log(
      `Pruning to ${input.projects} projects, ${input.threadsPerProject} stopped threads each...`,
    );
    const result = yield* pruneSnapshot(input, lead).pipe(
      Effect.provide(
        ProjectionStore.layer.pipe(
          Layer.provideMerge(NodeSqliteClient.layer({ filename: snapshotPath })),
        ),
      ),
      Effect.mapError((cause) =>
        isLeadError(cause)
          ? cause
          : new MigrateDevDbPhaseError({ phase: "prune", databasePath: snapshotPath, cause }),
      ),
    );

    yield* Console.log(`Compacting into ${databasePath}...`);
    // A server may have started during pruning; re-check before replacing its database.
    yield* ensureNotInUse(databasePath);
    if (lead?.newIdPath !== undefined) {
      yield* fs
        .writeFileString(lead.newIdPath, `${lead.destinationId}\n`, { flag: "wx", mode: 0o600 })
        .pipe(wrapPhase("compact", databasePath));
    }
    yield* fs
      .writeFileString(path.join(stateDir, TEST_COPY_MARKER), "")
      .pipe(wrapPhase("compact", databasePath));
    yield* removeDatabaseFiles(databasePath);
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`VACUUM INTO ${databasePath}`;
    }).pipe(
      Effect.provide(NodeSqliteClient.layer({ filename: snapshotPath })),
      wrapPhase("compact", databasePath),
    );
    return { executedMigrations: executed, pruned: result };
  }).pipe(Effect.ensuring(removeDatabaseFiles(snapshotPath)));
  yield* fs.chmod(databasePath, 0o600);

  yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // VACUUM INTO loses WAL mode; restore the server boot setting.
    yield* sql.unsafe("PRAGMA journal_mode = WAL").unprepared;
  }).pipe(
    Effect.provide(NodeSqliteClient.layer({ filename: databasePath })),
    wrapPhase("compact", databasePath),
  );
  if (lead?.workspace !== undefined) {
    const files = yield* leadWorkspaceFiles(lead.workspace, pruned.groupIds);
    yield* writeLeadWorkspace(lead.stateDir, files).pipe(
      Effect.catchTags({
        PlatformError: (cause) =>
          Effect.fail(
            new MigrateDevDbLeadError({ reason: "its workspace could not be written.", cause }),
          ),
      }),
    );
  }

  const size = (yield* fs.stat(databasePath)).size;
  return {
    databasePath,
    sizeBytes: Number(size),
    projects: pruned.projects,
    eventCount: pruned.eventCount,
    executedMigrations: executedMigrations.map(([id, name]) => `${id}_${name}`),
  };
});

const formatSize = (bytes: number): string =>
  bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${(bytes / 1024).toFixed(0)} KB`;

export const migrateDevDbCommand = Command.make(
  "migrate-dev-db",
  {
    projects: Flag.Int("projects").pipe(
      Flag.withDefault(5),
      Flag.withDescription("How many recently updated projects to keep."),
    ),
    threadsPerProject: Flag.Int("threads-per-project").pipe(
      Flag.withDefault(10),
      Flag.withDescription(
        "How many recent stopped threads, with their forks and subagents, to keep per project. A family with more threads than this is skipped.",
      ),
    ),
    keepLead: Flag.String("keep-lead").pipe(
      Flag.optional,
      Flag.withDescription("Keep this thread ID as an inactive lead with its arcs and questions."),
    ),
    baseDir: Flag.String("base-dir").pipe(
      Flag.optional,
      Flag.withDescription("Isolated .weave directory. Defaults to the current worktree's .weave."),
    ),
    source: Flag.String("source").pipe(
      Flag.optional,
      Flag.withDescription("Source database. Defaults to ~/.weave/userdata/statev2.sqlite."),
    ),
  },
  ({ projects, threadsPerProject, baseDir, source, keepLead }) =>
    Effect.gen(function* () {
      const result = yield* runMigrateDevDb({
        projects,
        threadsPerProject,
        baseDir: Option.getOrUndefined(baseDir),
        source: Option.getOrUndefined(source),
        keepLead: Option.getOrUndefined(keepLead),
      });
      yield* Console.log("");
      yield* Console.log(
        `Dev database ready: ${result.databasePath} (${formatSize(result.sizeBytes)})`,
      );
      for (const project of result.projects) {
        yield* Console.log(`  ${project.title}: ${project.threads} threads`);
      }
      yield* Console.log(`  ${result.eventCount} orchestration events kept`);
      yield* Console.log(
        result.executedMigrations.length === 0
          ? "  Migrations: already current (no new migrations in this checkout)"
          : `  Migrations applied: ${result.executedMigrations.join(", ")}`,
      );
    }),
).pipe(
  Command.withDescription(
    "Rebuild the worktree dev database from a pruned snapshot of the real ~/.weave data, then run migrations.",
  ),
);

if (import.meta.main) {
  Command.run(migrateDevDbCommand, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
