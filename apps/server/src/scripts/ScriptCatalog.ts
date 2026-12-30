// @effect-diagnostics nodeBuiltinImport:off -- A file's content is identified by its hash.
import * as NodeCrypto from "node:crypto";
import {
  type Script,
  ScriptError,
  type ScriptFolder,
  ScriptPath,
  ScriptRun,
  type ScriptsSnapshot,
  type ScriptsUpdateInput,
} from "@weave/contracts";
import * as HostProcess from "@weave/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { makeStoreReads } from "../profiles/homes.ts";
import { expandHomePath } from "../os-jank.ts";
import {
  DEFAULT_TIME_LIMIT_MINUTES,
  parseScriptHeader,
  type ScriptHeader,
  type ScriptLaunch,
  scriptLaunch,
} from "./scriptHeader.ts";

const MAX_FOLDERS = 20;
const MAX_FILES_PER_FOLDER = 500;
const MAX_SCRIPT_BYTES = 1024 * 1024;
const RESCAN_EVERY = "10 seconds";

/** A listed script with what it takes to start it, read from the file as it is now. */
export interface RunnableScript {
  readonly path: string;
  readonly name: string;
  /** Listed by hand, without a header. */
  readonly added: boolean;
  readonly folder: string;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly outputFile: string | null;
  readonly timeLimitMinutes: number;
  readonly fingerprint: string;
}

/** The user's script files: which folders to look in, and what is in them. */
export class ScriptCatalog extends Context.Service<
  ScriptCatalog,
  {
    /** Emits the folders now and whenever a file, a run or the user's choice changed them. */
    readonly subscribe: () => Stream.Stream<ScriptsSnapshot, ScriptError>;
    readonly update: (input: ScriptsUpdateInput) => Effect.Effect<void, ScriptError>;
    /** Only a script that is listed can be found, so nothing else can be run. */
    readonly find: (path: string) => Effect.Effect<RunnableScript, ScriptError>;
    /** Tells subscribers that a run started or ended. */
    readonly runsChanged: () => Effect.Effect<void>;
  }
>()("weave/scripts/ScriptCatalog") {}

interface ScriptFile {
  readonly header: ScriptHeader | null;
  readonly launch: ScriptLaunch;
  readonly fingerprint: string;
}

const EntryRow = Schema.Struct({
  path: Schema.String,
  name: Schema.String,
  outputFile: Schema.NullOr(Schema.String),
});
const LastRunRow = Schema.Struct({
  ...ScriptRun.fields,
  path: Schema.String,
  fingerprint: Schema.String,
});
const decodeEntries = Schema.decodeUnknownEffect(Schema.Array(EntryRow));
const decodeLastRuns = Schema.decodeUnknownEffect(Schema.Array(LastRunRow));

const isScriptPath = Schema.is(ScriptPath);
const storageError = (cause: unknown) => new ScriptError({ reason: "storage", cause });

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const home = yield* HostProcess.HomeDirectory;
  const changes = yield* PubSub.sliding<void>(1);
  // Files are looked at every few seconds while a page is open; an unchanged one is not read again.
  const known = new Map<string, { readonly version: string; readonly file: ScriptFile | null }>();

  const gitBash = Effect.gen(function* () {
    if (platform !== "win32") return undefined;
    const roots = [environment.ProgramFiles, environment.LOCALAPPDATA];
    for (const root of roots) {
      if (root === undefined) continue;
      const candidate = paths.join(
        root,
        ...(root === environment.LOCALAPPDATA ? ["Programs"] : []),
        "Git",
        "bin",
        "bash.exe",
      );
      if (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))) return candidate;
    }
    return undefined;
  });

  /** Null for a file that is no script. */
  const readScript = Effect.fnUntraced(function* (path: string, bash: string | undefined) {
    const info = yield* fs.stat(path);
    if (info.type !== "File" || info.size > MAX_SCRIPT_BYTES) return null;
    const modified = Option.match(info.mtime, { onNone: () => 0, onSome: (at) => at.getTime() });
    const version = `${modified} ${info.size}`;
    const before = known.get(path);
    if (before?.version === version) return before.file;
    const bytes = yield* fs.readFile(path);
    const text = new TextDecoder().decode(bytes);
    const launch = scriptLaunch(path, text, platform, bash);
    const file: ScriptFile | null =
      launch === null
        ? null
        : {
            header: parseScriptHeader(text),
            launch,
            fingerprint: NodeCrypto.createHash("sha256").update(bytes).digest("hex"),
          };
    known.set(path, { version, file });
    return file;
  });

  const readFolders = sql<{
    path: string;
  }>`SELECT path FROM script_folders ORDER BY added_at, path`;
  const readEntries = sql`SELECT path, name, output_file AS "outputFile" FROM script_entries`.pipe(
    Effect.flatMap(decodeEntries),
    Effect.map((rows) => new Map(rows.map((row) => [row.path, row]))),
  );
  const readLastRuns = sql`
    SELECT id, path, started_at AS "startedAt", ended_at AS "endedAt", state,
      exit_code AS "exitCode", error, fingerprint
    FROM script_runs r WHERE rowid = (
      SELECT rowid FROM script_runs WHERE path = r.path ORDER BY started_at DESC, rowid DESC LIMIT 1
    )`.pipe(
    Effect.flatMap(decodeLastRuns),
    Effect.map((rows) => new Map(rows.map((row) => [row.path, row]))),
  );

  /** A header wins over what the user gave when adding the file. */
  const describe = (
    folder: string,
    file: ScriptFile,
    entry: typeof EntryRow.Type | undefined,
  ): ScriptHeader | null => {
    const outputFile = file.header === null ? entry?.outputFile : file.header.outputFile;
    const described =
      file.header ??
      (entry === undefined
        ? null
        : { name: entry.name, timeLimitMinutes: DEFAULT_TIME_LIMIT_MINUTES });
    if (described === null) return null;
    const { outputFile: _, ...rest } = described;
    const path = outputFile ? paths.resolve(folder, outputFile) : "";
    // One path that no client accepts would take the whole page down.
    return isScriptPath(path) ? { ...rest, outputFile: path } : rest;
  };

  const snapshot = Effect.fn("ScriptCatalog.snapshot")(function* () {
    const folders = yield* readFolders;
    const entries = yield* readEntries;
    const lastRuns = yield* readLastRuns;
    const bash = yield* gitBash;
    const listFolder = Effect.fnUntraced(function* (folder: string) {
      const names = yield* fs.readDirectory(folder).pipe(Effect.orElseSucceed(() => null));
      if (names === null) {
        return {
          path: folder,
          scripts: [],
          otherFiles: [],
          problem: "This folder cannot be read.",
        } satisfies ScriptFolder;
      }
      const visible = names
        .filter((name) => !name.startsWith(".") && isScriptPath(name))
        .toSorted();
      const files = yield* Effect.forEach(
        visible.slice(0, MAX_FILES_PER_FOLDER),
        (name) => {
          const path = paths.join(folder, name);
          return readScript(path, bash).pipe(
            Effect.orElseSucceed(() => null),
            Effect.map((file) => ({ name, path, file })),
          );
        },
        { concurrency: 8 },
      );
      const scripts: Array<Script> = [];
      const otherFiles: Array<string> = [];
      for (const { name, path, file } of files) {
        if (file === null) continue;
        const described = describe(folder, file, entries.get(path));
        if (described === null) {
          otherFiles.push(name);
          continue;
        }
        const last = lastRuns.get(path);
        scripts.push({
          path,
          ...described,
          added: file.header === null,
          ...("unavailable" in file.launch ? { unavailable: file.launch.unavailable } : {}),
          changed: last !== undefined && last.fingerprint !== file.fingerprint,
          lastRun:
            last === undefined
              ? null
              : {
                  id: last.id,
                  startedAt: last.startedAt,
                  endedAt: last.endedAt,
                  state: last.state,
                  exitCode: last.exitCode,
                  error: last.error,
                },
        });
      }
      return {
        path: folder,
        scripts,
        otherFiles,
        ...(visible.length > MAX_FILES_PER_FOLDER
          ? { problem: `Only the first ${MAX_FILES_PER_FOLDER} files are looked at.` }
          : {}),
      } satisfies ScriptFolder;
    });
    return { folders: yield* Effect.forEach(folders, ({ path }) => listFolder(path)) };
  }, Effect.mapError(storageError));

  const runsChanged = () => PubSub.publish(changes, undefined).pipe(Effect.asVoid);

  const subscribe = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribed before the first read, so no change falls between the two.
        const subscription = yield* PubSub.subscribe(changes);
        return Stream.merge(Stream.fromSubscription(subscription), Stream.tick(RESCAN_EVERY)).pipe(
          Stream.mapEffect(snapshot),
          Stream.changesWith((before, now) => Equal.equals(before, now)),
        );
      }),
    );

  const find = Effect.fn("ScriptCatalog.find")(function* (path: string) {
    const folder = paths.dirname(path);
    const [chosen] = yield* sql`SELECT 1 FROM script_folders WHERE path = ${folder}`.pipe(
      Effect.mapError(storageError),
    );
    const entries = yield* readEntries.pipe(Effect.mapError(storageError));
    if (chosen === undefined) return yield* new ScriptError({ reason: "script-not-found" });
    // A file saved twice within one tick of the clock can look unchanged, and this one is about to run.
    known.delete(path);
    const file = yield* readScript(path, yield* gitBash).pipe(
      Effect.mapError((cause) => new ScriptError({ reason: "script-not-found", cause })),
    );
    const described = file === null ? null : describe(folder, file, entries.get(path));
    if (file === null || described === null) {
      return yield* new ScriptError({ reason: "script-not-found" });
    }
    if ("unavailable" in file.launch) return yield* new ScriptError({ reason: "cannot-run" });
    return {
      path,
      name: described.name,
      added: file.header === null,
      folder,
      ...file.launch,
      outputFile: described.outputFile ?? null,
      timeLimitMinutes: described.timeLimitMinutes,
      fingerprint: file.fingerprint,
    };
  });

  const addFolder = Effect.fnUntraced(function* (input: string) {
    const path = paths.resolve(
      yield* expandHomePath(input).pipe(
        Effect.provideService(Path.Path, paths),
        Effect.provideService(HostProcess.HomeDirectory, home),
      ),
    );
    const info = yield* fs.stat(path).pipe(Effect.orElseSucceed(() => null));
    if (info?.type !== "Directory") return yield* new ScriptError({ reason: "folder-not-found" });
    const [held] = yield* sql<{ count: number }>`
      SELECT count(*) AS count FROM script_folders WHERE path <> ${path}`;
    if ((held?.count ?? 0) >= MAX_FOLDERS) {
      return yield* new ScriptError({ reason: "too-many-folders" });
    }
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* sql`INSERT OR IGNORE INTO script_folders (path, added_at) VALUES (${path}, ${now})`;
  });

  const update = Effect.fn("ScriptCatalog.update")(
    function* (input: ScriptsUpdateInput) {
      switch (input._tag) {
        case "addFolder":
          yield* addFolder(input.path);
          break;
        case "removeFolder":
          yield* sql`DELETE FROM script_folders WHERE path = ${input.path}`;
          // What its scripts printed goes with it, because it can hold secrets.
          yield* sql`UPDATE script_runs SET output = NULL
            WHERE substr(path, 1, length(${paths.join(input.path, paths.sep)}))
              = ${paths.join(input.path, paths.sep)}`;
          break;
        case "addFile":
          yield* sql`INSERT OR REPLACE INTO script_entries (path, name, output_file)
            VALUES (${input.path}, ${input.name}, ${input.outputFile ?? null})`;
          break;
        case "removeFile":
          yield* sql`DELETE FROM script_entries WHERE path = ${input.path}`;
          yield* sql`UPDATE script_runs SET output = NULL WHERE path = ${input.path}`;
          break;
      }
      yield* runsChanged();
    },
    Effect.catchTags({ SqlError: (cause) => Effect.fail(storageError(cause)) }),
  );

  const store = ScriptCatalog.of({ subscribe, update, find, runsChanged });
  return makeStoreReads(sql, storageError).declareStore(store, {
    forServer: ["subscribe", "update", "find"],
    ofNobody: ["runsChanged"],
  });
});

export const layer = Layer.effect(ScriptCatalog, make);
