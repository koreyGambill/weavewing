// @effect-diagnostics nodeBuiltinImport:off -- streaming sha256 and zstd have no Effect API.
import * as NodeCrypto from "node:crypto";
import * as NodeZlib from "node:zlib";

import type { ThreadHandoffNativeSessionFileRole } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

/** The drivers whose native session a handoff carries and this build can import. */
export const NATIVE_SESSION_DRIVERS = ["claudeAgent", "codex"] as const;
export type NativeSessionDriver = (typeof NATIVE_SESSION_DRIVERS)[number];
export const isNativeSessionDriver = (driver: string): driver is NativeSessionDriver =>
  (NATIVE_SESSION_DRIVERS as ReadonlyArray<string>).includes(driver);

/** All of one session's files together. Provisional until real sessions are measured. */
export const NATIVE_SESSION_MAX_BYTES = 100 * 1024 * 1024;
export const NATIVE_SESSION_FILE_MAX_BYTES = 64 * 1024 * 1024;
/** Mirrors the wire limit on a session's files. */
export const NATIVE_SESSION_FILES_MAX = 500;

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// One path segment Claude itself would write, such as `agent-a9dc7.jsonl` or `bktqhoth2.txt`.
const SIDECAR_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const CODEX_ROLLOUT_NAME =
  /^rollout-(\d{4})-(\d{2})-(\d{2})T\d{2}-\d{2}-\d{2}-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;
// Claude Code shortens longer project folder names with a hash this code does not reproduce.
const CLAUDE_PROJECT_NAME_MAX = 200;
const CLAUDE_SIDECAR_FOLDERS = [
  { folder: "subagents", role: "subagent" },
  { folder: "tool-results", role: "tool-result" },
] as const;

export class NativeSessionImportError extends Schema.TaggedError<NativeSessionImportError>()(
  "NativeSessionImportError",
  {
    reason: Schema.Literals(["invalid", "exists", "unsupported", "write-failed"]),
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

/** One file of a session, staged locally, with what it is. */
export interface NativeSessionFile {
  readonly role: ThreadHandoffNativeSessionFileRole;
  /** The provider's own file name, where the destination needs it; never a path. */
  readonly name?: string;
  readonly path: string;
}

export interface CollectedNativeSession {
  readonly files: ReadonlyArray<
    NativeSessionFile & { readonly sizeBytes: number; readonly sha256: string }
  >;
}

export class NativeSessionTransfer extends Context.Service<
  NativeSessionTransfer,
  {
    /**
     * Finds a session's files in the provider's home here, or says why it stays. A compressed
     * Codex rollout is decompressed into this call's scope.
     */
    readonly collect: (input: {
      readonly driver: NativeSessionDriver;
      readonly home: string;
      readonly nativeId: string;
      /** The thread's checkout, which names Claude's project folder. */
      readonly cwd: string;
    }) => Effect.Effect<
      CollectedNativeSession | { readonly skipped: string },
      PlatformError.PlatformError,
      Scope.Scope
    >;
    /**
     * Checks a session from another machine and writes it into the provider's home here, under
     * the folder that `worktreePath` names. Every path comes from this machine: the home, the
     * checkout and the validated id. Refuses an id the home already holds, and writes nothing
     * then. The records' working directory becomes `worktreePath`.
     */
    readonly install: (input: {
      readonly driver: NativeSessionDriver;
      readonly home: string;
      readonly nativeId: string;
      readonly worktreePath: string;
      readonly files: ReadonlyArray<NativeSessionFile>;
    }) => Effect.Effect<void, NativeSessionImportError>;
  }
>()("t3/peer/NativeSessionTransfer") {}

const invalid = (detail: string) => new NativeSessionImportError({ reason: "invalid", detail });
const isImportError = Schema.is(NativeSessionImportError);

/** The folder Claude Code keeps a checkout's sessions in, under its `projects` folder. */
const claudeProjectFolder = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, "-");

const parseRecord = (line: string) => {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
};

/**
 * A Claude transcript with every record's working directory moved to `cwd`. Each line must be a
 * JSON object, and every session id it names must be `nativeId`. Message content is history, so
 * paths inside it stay as they were.
 */
function rewriteClaudeTranscript(text: string, nativeId: string, cwd: string, what: string) {
  let named = false;
  const lines = text.split("\n").map((line, index) => {
    if (line.trim() === "") return line;
    const record = parseRecord(line);
    if (record === undefined)
      throw invalid(`Line ${index + 1} of the ${what} is not a JSON object.`);
    if ("sessionId" in record) {
      if (record.sessionId !== nativeId) {
        throw invalid(`The ${what} names another session on line ${index + 1}.`);
      }
      named = true;
    }
    return typeof record.cwd === "string" ? JSON.stringify({ ...record, cwd }) : line;
  });
  if (!named) throw invalid(`The ${what} names no session.`);
  return lines.join("\n");
}

/** A Codex rollout whose session record names `nativeId`, with its working directory moved. */
function rewriteCodexRollout(text: string, nativeId: string, cwd: string) {
  let meta = false;
  const lines = text.split("\n").map((line, index) => {
    if (line.trim() === "") return line;
    const record = parseRecord(line);
    if (record === undefined)
      throw invalid(`Line ${index + 1} of the rollout is not a JSON object.`);
    if (record.type !== "session_meta") return line;
    const payload = record.payload;
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
      throw invalid("The rollout's session record has no payload.");
    }
    if ((payload as Record<string, unknown>).id !== nativeId) {
      throw invalid("The rollout belongs to another session.");
    }
    meta = true;
    return JSON.stringify({ ...record, payload: { ...payload, cwd } });
  });
  if (!meta) throw invalid("The rollout has no session record.");
  return lines.join("\n");
}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const exists = (file: string) => fileSystem.exists(file).pipe(Effect.orElseSucceed(() => false));
  const listOrEmpty = (directory: string) =>
    fileSystem.readDirectory(directory).pipe(Effect.orElseSucceed((): Array<string> => []));
  const isFile = (file: string) =>
    fileSystem.stat(file).pipe(
      Effect.map((info) => info.type === "File"),
      Effect.orElseSucceed(() => false),
    );

  const sha256File = (file: string) =>
    fileSystem.stream(file).pipe(
      Stream.runFold(
        () => NodeCrypto.createHash("sha256"),
        (hash, chunk) => hash.update(chunk),
      ),
      Effect.map((hash) => hash.digest("hex")),
    );

  /** The Claude transcripts with this id, in the cwd's folder first. */
  const claudeTranscripts = Effect.fn("NativeSessionTransfer.claudeTranscripts")(function* (
    home: string,
    nativeId: string,
    cwd: string | null,
  ) {
    const projects = path.join(home, "projects");
    const preferred = cwd === null ? null : claudeProjectFolder(cwd);
    const found: Array<string> = [];
    for (const folder of yield* listOrEmpty(projects)) {
      const transcript = path.join(projects, folder, `${nativeId}.jsonl`);
      if (!(yield* exists(transcript))) continue;
      if (folder === preferred) found.unshift(transcript);
      else found.push(transcript);
    }
    return found;
  });

  /** The Codex rollouts for this id under `sessions`, at any depth Codex uses. */
  const codexRollouts = Effect.fn("NativeSessionTransfer.codexRollouts")(function* (
    home: string,
    nativeId: string,
  ) {
    const found: Array<string> = [];
    const suffixes = [`-${nativeId}.jsonl`, `-${nativeId}.jsonl.zst`];
    // Untraced because codexRollouts already owns the span.
    const walk: (directory: string, depth: number) => Effect.Effect<void> = Effect.fnUntraced(
      function* (directory, depth) {
        for (const entry of yield* listOrEmpty(directory)) {
          const entryPath = path.join(directory, entry);
          if (entry.startsWith("rollout-") && suffixes.some((suffix) => entry.endsWith(suffix))) {
            found.push(entryPath);
          } else if (depth < 3 && /^\d+$/.test(entry)) {
            yield* walk(entryPath, depth + 1);
          }
        }
      },
    );
    yield* walk(path.join(home, "sessions"), 0);
    return found;
  });

  const collect: NativeSessionTransfer["Service"]["collect"] = Effect.fn(
    "NativeSessionTransfer.collect",
  )(function* (input) {
    if (!SESSION_ID.test(input.nativeId)) return { skipped: "its session id is not a UUID" };
    const files: Array<NativeSessionFile> = [];
    if (input.driver === "claudeAgent") {
      const transcripts = yield* claudeTranscripts(input.home, input.nativeId, input.cwd);
      const transcript = transcripts[0];
      if (transcript === undefined) return { skipped: "its transcript was not found" };
      // Copies in other folders leave the session Claude resumes ambiguous, so its own is used.
      files.push({ role: "transcript", path: transcript });
      const sessionFolder = path.join(path.dirname(transcript), input.nativeId);
      for (const { folder, role } of CLAUDE_SIDECAR_FOLDERS) {
        const directory = path.join(sessionFolder, folder);
        for (const name of (yield* listOrEmpty(directory)).toSorted()) {
          const file = path.join(directory, name);
          if (SIDECAR_NAME.test(name) && (yield* isFile(file)))
            files.push({ role, name, path: file });
        }
      }
    } else {
      const rollouts = yield* codexRollouts(input.home, input.nativeId);
      const [rollout] = rollouts;
      if (rollouts.length !== 1 || rollout === undefined) {
        return {
          skipped: rollouts.length === 0 ? "its rollout was not found" : "it has several rollouts",
        };
      }
      const name = path.basename(rollout).replace(/\.zst$/, "");
      if (!CODEX_ROLLOUT_NAME.test(name)) return { skipped: "its rollout has an unexpected name" };
      let plain = rollout;
      if (rollout.endsWith(".zst")) {
        const info = yield* fileSystem.stat(rollout);
        if (Number(info.size) > NATIVE_SESSION_FILE_MAX_BYTES)
          return { skipped: "it is too large" };
        const scratch = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-native-session-" });
        plain = path.join(scratch, name);
        const compressed = yield* fileSystem.readFile(rollout);
        const decompressed = yield* Effect.try({
          try: () =>
            NodeZlib.zstdDecompressSync(compressed, {
              maxOutputLength: NATIVE_SESSION_FILE_MAX_BYTES + 1,
            }),
          catch: () => undefined,
        }).pipe(Effect.orElseSucceed(() => undefined));
        if (decompressed === undefined || decompressed.byteLength > NATIVE_SESSION_FILE_MAX_BYTES) {
          return { skipped: "its rollout could not be decompressed within the size limit" };
        }
        yield* fileSystem.writeFile(plain, decompressed, { mode: 0o600 });
      }
      files.push({ role: "transcript", name, path: plain });
    }
    if (files.length > NATIVE_SESSION_FILES_MAX) return { skipped: "it has too many files" };
    const described: Array<CollectedNativeSession["files"][number]> = [];
    let total = 0;
    for (const file of files) {
      const sizeBytes = Number((yield* fileSystem.stat(file.path)).size);
      total += sizeBytes;
      if (sizeBytes > NATIVE_SESSION_FILE_MAX_BYTES || total > NATIVE_SESSION_MAX_BYTES) {
        return { skipped: "it is too large" };
      }
      described.push({ ...file, sizeBytes, sha256: yield* sha256File(file.path) });
    }
    return { files: described };
  });

  /** The files to write, each with its contents and final path, or why the session is refused. */
  const plan = Effect.fn("NativeSessionTransfer.plan")(function* (
    input: Parameters<NativeSessionTransfer["Service"]["install"]>[0],
  ) {
    if (!SESSION_ID.test(input.nativeId)) return yield* invalid("The session id is not a UUID.");
    const transcripts = input.files.filter((file) => file.role === "transcript");
    if (transcripts.length !== 1) return yield* invalid("A session needs exactly one transcript.");
    // Checked here as well as when upload links are issued, since files are read whole below.
    let total = 0;
    for (const file of input.files) {
      const size = yield* fileSystem.stat(file.path).pipe(
        Effect.map((info) => Number(info.size)),
        Effect.mapError(() => invalid("A session file could not be read.")),
      );
      total += size;
      if (
        input.files.length > NATIVE_SESSION_FILES_MAX ||
        size > NATIVE_SESSION_FILE_MAX_BYTES ||
        total > NATIVE_SESSION_MAX_BYTES
      ) {
        return yield* invalid("The session is larger than this machine takes.");
      }
    }
    const read = (file: NativeSessionFile) =>
      fileSystem
        .readFileString(file.path)
        .pipe(Effect.mapError(() => invalid("A session file could not be read.")));
    const rewrite = <A>(run: () => A) =>
      Effect.try({
        try: run,
        catch: (error) => (isImportError(error) ? error : invalid("A session file is invalid.")),
      });

    if (input.driver === "codex") {
      const [transcript] = transcripts;
      const match =
        transcript?.name === undefined ? null : CODEX_ROLLOUT_NAME.exec(transcript.name);
      if (transcript === undefined || match === null || input.files.length !== 1) {
        return yield* invalid("A Codex session is one rollout with Codex's own name.");
      }
      if (match[4]?.toLowerCase() !== input.nativeId.toLowerCase()) {
        return yield* invalid("The rollout's name belongs to another session.");
      }
      const sessions = path.join(input.home, "sessions");
      if ((yield* codexRollouts(input.home, input.nativeId)).length > 0) {
        return yield* new NativeSessionImportError({
          reason: "exists",
          detail: "Codex here already has this session.",
        });
      }
      const text = yield* read(transcript);
      const contents = yield* rewrite(() =>
        rewriteCodexRollout(text, input.nativeId, input.worktreePath),
      );
      return [
        {
          path: path.join(sessions, match[1]!, match[2]!, match[3]!, transcript.name!),
          contents,
        },
      ];
    }

    const folder = claudeProjectFolder(input.worktreePath);
    if (folder.length > CLAUDE_PROJECT_NAME_MAX) {
      return yield* new NativeSessionImportError({
        reason: "unsupported",
        detail: "The checkout's path is too long for Claude's project folder.",
      });
    }
    if ((yield* claudeTranscripts(input.home, input.nativeId, null)).length > 0) {
      return yield* new NativeSessionImportError({
        reason: "exists",
        detail: "Claude here already has this session.",
      });
    }
    const projectFolder = path.join(input.home, "projects", folder);
    const sessionFolder = path.join(projectFolder, input.nativeId);
    if (yield* exists(sessionFolder)) {
      return yield* new NativeSessionImportError({
        reason: "exists",
        detail: "Claude here already has files for this session.",
      });
    }
    const planned: Array<{ readonly path: string; readonly contents: string | Uint8Array }> = [];
    const names = new Set<string>();
    for (const file of input.files) {
      if (file.role === "transcript") {
        if (file.name !== undefined) return yield* invalid("A Claude transcript has no name.");
        const text = yield* read(file);
        planned.push({
          path: path.join(projectFolder, `${input.nativeId}.jsonl`),
          contents: yield* rewrite(() =>
            rewriteClaudeTranscript(text, input.nativeId, input.worktreePath, "transcript"),
          ),
        });
        continue;
      }
      const sidecar = CLAUDE_SIDECAR_FOLDERS.find(({ role }) => role === file.role)!;
      if (file.name === undefined || !SIDECAR_NAME.test(file.name)) {
        return yield* invalid("A session file has a name Claude would not write.");
      }
      const target = path.join(sessionFolder, sidecar.folder, file.name);
      if (names.has(target)) return yield* invalid("Two session files have the same name.");
      names.add(target);
      if (file.role === "subagent" && file.name.endsWith(".jsonl")) {
        const text = yield* read(file);
        planned.push({
          path: target,
          contents: yield* rewrite(() =>
            rewriteClaudeTranscript(
              text,
              input.nativeId,
              input.worktreePath,
              "subagent transcript",
            ),
          ),
        });
      } else {
        planned.push({
          path: target,
          contents: yield* fileSystem
            .readFile(file.path)
            .pipe(Effect.mapError(() => invalid("A session file could not be read."))),
        });
      }
    }
    // The transcript goes last, so a resume never finds it without the files it refers to.
    const transcriptPath = path.join(projectFolder, `${input.nativeId}.jsonl`);
    return [
      ...planned.filter((file) => file.path !== transcriptPath),
      ...planned.filter((file) => file.path === transcriptPath),
    ];
  });

  const install: NativeSessionTransfer["Service"]["install"] = Effect.fn(
    "NativeSessionTransfer.install",
  )(function* (input) {
    const files = yield* plan(input);
    const written: Array<string> = [];
    const failed = () =>
      new NativeSessionImportError({
        reason: "write-failed",
        detail: "The session could not be written into the provider's folder.",
      });
    const writeOne = Effect.fn("NativeSessionTransfer.writeOne")(function* (file: {
      readonly path: string;
      readonly contents: string | Uint8Array;
    }) {
      yield* fileSystem.makeDirectory(path.dirname(file.path), { recursive: true, mode: 0o700 });
      const partial = `${file.path}.${NodeCrypto.randomBytes(6).toString("hex")}.part`;
      const bytes =
        typeof file.contents === "string" ? new TextEncoder().encode(file.contents) : file.contents;
      // A hard link fails on an existing name, so no file anyone else wrote is replaced.
      yield* fileSystem
        .writeFile(partial, bytes, { flag: "wx", mode: 0o600 })
        .pipe(
          Effect.andThen(fileSystem.link(partial, file.path)),
          Effect.ensuring(fileSystem.remove(partial, { force: true }).pipe(Effect.ignore)),
        );
      written.push(file.path);
    });
    yield* Effect.forEach(files, writeOne, { discard: true }).pipe(
      Effect.mapError(failed),
      Effect.tapError(() =>
        Effect.forEach(written, (file) =>
          fileSystem.remove(file, { force: true }).pipe(Effect.ignore),
        ),
      ),
    );
  });

  return NativeSessionTransfer.of({ collect, install });
});

export const layer = Layer.effect(NativeSessionTransfer, make);
