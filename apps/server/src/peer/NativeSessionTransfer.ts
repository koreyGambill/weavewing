// @effect-diagnostics nodeBuiltinImport:off -- streaming sha256 and zstd have no Effect API.
import * as NodeCrypto from "node:crypto";
import * as NodeZlib from "node:zlib";

import type { ThreadHandoffNativeSessionFileRole } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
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

// Lowercase only: providers write lowercase ids, and a case variant could name a local session.
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// One path segment Claude itself would write, such as `agent-a9dc7.jsonl` or `bktqhoth2.txt`.
const SIDECAR_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const CODEX_ROLLOUT_NAME =
  /^rollout-(\d{4})-(\d{2})-(\d{2})T\d{2}-\d{2}-\d{2}-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/;
const CLAUDE_SIDECAR_FOLDERS = [
  { folder: "subagents", role: "subagent" },
  { folder: "tool-results", role: "tool-result" },
] as const;
/**
 * The Claude records a resume reads: the message chain, kept as Claude Code's own transcript
 * reader keeps it (`user`, `assistant`, `system`, `attachment`, `progress`), and the summaries
 * that name it. Every other record, such as a mode, a session owner, a bridge or file history,
 * describes the source machine and is left out.
 */
const CLAUDE_KEPT_RECORDS: ReadonlySet<unknown> = new Set([
  "user",
  "assistant",
  "system",
  "attachment",
  "progress",
  "summary",
]);
/**
 * The attachments that are conversation content: files and folders the user brought in, edits
 * and diagnostics the agent saw, a message queued mid-turn, task state and a fork's briefing.
 * Attachments about the source machine, such as its session context, account, instructions,
 * MCP and skill listings and hook output, are left out.
 */
const CLAUDE_KEPT_ATTACHMENTS: ReadonlySet<unknown> = new Set([
  "file",
  "directory",
  "compact_file_reference",
  "edited_text_file",
  "queued_command",
  "structured_output",
  "diagnostics",
  "task_status",
  "task_reminder",
  "fork_briefing",
]);
/** The Codex rollout records a resume reads; settings, world state and usage are left out. */
const CODEX_KEPT_RECORDS: ReadonlySet<unknown> = new Set([
  "session_meta",
  "turn_context",
  "response_item",
  "event_msg",
  "compacted",
]);
/** The conversation items a resumed Codex thread replays to the model. */
const CODEX_KEPT_ITEMS: ReadonlySet<unknown> = new Set([
  "message",
  "reasoning",
  "function_call",
  "function_call_output",
  "custom_tool_call",
  "custom_tool_call_output",
  "local_shell_call",
  "web_search_call",
  "agent_message",
  "compaction",
]);
/** The turn events that mark turns and their items; applied settings are not among them. */
const CODEX_KEPT_EVENTS: ReadonlySet<unknown> = new Set([
  "task_started",
  "task_complete",
  "turn_aborted",
  "item_completed",
  "token_count",
  "user_message",
  "agent_message",
  "agent_reasoning",
]);
/** The roles a carried conversation message may have; every other one is dropped. */
const CODEX_KEPT_ROLES: ReadonlySet<unknown> = new Set(["user", "assistant"]);
/**
 * What a session record keeps. Its provider, instructions, tools, workspace and capability
 * roots, memory and the like come from this machine, so they are left out.
 */
const CODEX_KEPT_SESSION_META = [
  "id",
  "session_id",
  "timestamp",
  "cwd",
  "originator",
  "cli_version",
  "source",
  "history_mode",
  "context_window",
  "git",
] as const;
/**
 * The source a carried session resumes as: the one Codex's app server records for T3's own
 * threads, whatever kind of thread it was on the other machine.
 */
const CODEX_CARRIED_SOURCE = "vscode";
/** What a session record's git details keep. */
const CODEX_KEPT_GIT = ["commit_hash", "branch", "repository_url"] as const;
/** What a compacted record keeps: its summary and the history that replaces earlier turns. */
const CODEX_KEPT_COMPACTED = ["message", "replacement_history"] as const;
/** What a turn context keeps; its model, effort, permissions and instructions come from here. */
const CODEX_KEPT_TURN_CONTEXT = [
  "turn_id",
  "root_turn_id",
  "summary",
  "multi_agent_version",
  "realtime_active",
  "comp_hash",
] as const;
// Claude Code shortens a longer project folder name and appends a hash of the path.
const CLAUDE_PROJECT_NAME_MAX = 200;

export class NativeSessionImportError extends Schema.TaggedError<NativeSessionImportError>()(
  "NativeSessionImportError",
  {
    reason: Schema.Literals(["invalid", "exists", "write-failed"]),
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

/** What an install created, so a session that cannot be bound can be removed again. */
export interface InstalledNativeSession {
  readonly files: ReadonlyArray<string>;
  /** Folders the install made, deepest first. */
  readonly directories: ReadonlyArray<string>;
}

export class NativeSessionTransfer extends Context.Service<
  NativeSessionTransfer,
  {
    /**
     * Finds a session's files in the provider's home here, or says why it stays. A compressed
     * Codex rollout is decompressed into this call's scope. Symlinks are never followed.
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
     * Writes a session from another machine under the folder `worktreePath` names, at paths this
     * machine derives. Refuses an id the home holds in any letter case, writing nothing. Drops
     * records that would set permissions or instructions; moves the working directory.
     */
    readonly install: (input: {
      readonly driver: NativeSessionDriver;
      readonly home: string;
      readonly nativeId: string;
      readonly worktreePath: string;
      readonly files: ReadonlyArray<NativeSessionFile>;
    }) => Effect.Effect<InstalledNativeSession, NativeSessionImportError>;
    /** Removes what an install created; anything written there since stays. */
    readonly uninstall: (installed: InstalledNativeSession) => Effect.Effect<void>;
  }
>()("t3/peer/NativeSessionTransfer") {}

const invalid = (detail: string) => new NativeSessionImportError({ reason: "invalid", detail });
const isImportError = Schema.is(NativeSessionImportError);
const exists = (detail: string) => new NativeSessionImportError({ reason: "exists", detail });

/** The folder Claude Code keeps a checkout's sessions in, from its canonical path. */
function claudeProjectFolder(canonicalCwd: string) {
  const name = canonicalCwd.replace(/[^a-zA-Z0-9]/g, "-");
  if (name.length <= CLAUDE_PROJECT_NAME_MAX) return name;
  let hash = 0;
  for (let index = 0; index < canonicalCwd.length; index++) {
    hash = (hash << 5) - hash + canonicalCwd.charCodeAt(index);
    hash |= 0;
  }
  return `${name.slice(0, CLAUDE_PROJECT_NAME_MAX)}-${Math.abs(hash).toString(36)}`;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parseRecord = (line: string) => {
  try {
    const value: unknown = JSON.parse(line);
    return isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
};

/** Whether Claude's record carries over: a kept record type, and only a kept attachment. */
const isKeptClaudeRecord = (record: Record<string, unknown>) =>
  CLAUDE_KEPT_RECORDS.has(record.type) &&
  (record.type !== "attachment" ||
    (isObject(record.attachment) && CLAUDE_KEPT_ATTACHMENTS.has(record.attachment.type)));

/**
 * A Claude transcript with every record's working directory moved to `cwd`, holding only kept
 * records. Each line must be a JSON object, and every session id it names must be `nativeId`.
 * Records link to their parent by uuid, so a record whose parent was left out links to the
 * nearest kept ancestor instead. Message content is history, so paths in it stay as they were.
 */
function rewriteClaudeTranscript(text: string, nativeId: string, cwd: string, what: string) {
  let named = false;
  const records = text.split("\n").map((line, index) => {
    if (line.trim() === "") return null;
    const record = parseRecord(line);
    if (record === undefined)
      throw invalid(`Line ${index + 1} of the ${what} is not a JSON object.`);
    if ("sessionId" in record) {
      if (record.sessionId !== nativeId) {
        throw invalid(`The ${what} names another session on line ${index + 1}.`);
      }
      named = true;
    }
    return { line, record, kept: isKeptClaudeRecord(record) };
  });
  if (!named) throw invalid(`The ${what} names no session.`);
  const droppedParents = new Map<string, unknown>();
  for (const entry of records) {
    if (entry !== null && !entry.kept && typeof entry.record.uuid === "string") {
      droppedParents.set(entry.record.uuid, entry.record.parentUuid ?? null);
    }
  }
  const keptAncestor = (parent: unknown) => {
    const seen = new Set<unknown>();
    let current = parent;
    while (typeof current === "string" && droppedParents.has(current) && !seen.has(current)) {
      seen.add(current);
      current = droppedParents.get(current);
    }
    return typeof current === "string" && droppedParents.has(current) ? null : current;
  };
  return records
    .flatMap((entry) => {
      if (entry === null) return [""];
      if (!entry.kept) return [];
      const { record } = entry;
      const relinked = Object.fromEntries(
        (["parentUuid", "logicalParentUuid"] as const).flatMap((key) =>
          typeof record[key] === "string" && droppedParents.has(record[key])
            ? [[key, keptAncestor(record[key])]]
            : [],
        ),
      );
      const changed = typeof record.cwd === "string" || Object.keys(relinked).length > 0;
      return [
        changed
          ? JSON.stringify({
              ...record,
              ...relinked,
              ...(typeof record.cwd === "string" && { cwd }),
            })
          : entry.line,
      ];
    })
    .join("\n");
}

/** Why a rollout cannot be carried as its own session, from its session record, or null. */
function codexSessionProblem(meta: Record<string, unknown>, nativeId: string) {
  if (meta.id !== nativeId) return "The rollout belongs to another session.";
  // A fork's history starts in its parent's rollout, which does not travel.
  if (meta.history_base != null) return "The rollout continues another session.";
  return null;
}

/**
 * A conversation item another machine's settings could not have added: a message from the user
 * or the assistant, or a kept item that has no role at all.
 */
const isCodexConversationItem = (item: unknown) =>
  isObject(item) &&
  CODEX_KEPT_ITEMS.has(item.type) &&
  (item.type === "message" ? CODEX_KEPT_ROLES.has(item.role) : !("role" in item));

/** Only `keys` of `record`, in that order, leaving out any it lacks. */
const picked = (record: Record<string, unknown>, keys: ReadonlyArray<string>) =>
  Object.fromEntries(keys.flatMap((key) => (key in record ? [[key, record[key]]] : [])));

/** A compacted record with only its kept keys and the conversation items of its history. */
function codexCompacted(payload: Record<string, unknown>) {
  const kept = picked(payload, CODEX_KEPT_COMPACTED);
  return Array.isArray(kept.replacement_history)
    ? { ...kept, replacement_history: kept.replacement_history.filter(isCodexConversationItem) }
    : kept;
}

/**
 * A Codex rollout for `nativeId` holding only what a resume reads, so the session runs on this
 * machine's settings in `cwd`: no developer messages or tool lists, no applied settings, no
 * instructions, model, effort or permissions in turn contexts, and no workspace roots. A fork of
 * another session is refused.
 */
function rewriteCodexRollout(text: string, nativeId: string, cwd: string) {
  let meta = false;
  const lines = text.split("\n").flatMap((line, index) => {
    if (line.trim() === "") return [line];
    const record = parseRecord(line);
    if (record === undefined)
      throw invalid(`Line ${index + 1} of the rollout is not a JSON object.`);
    const payload = record.payload;
    if (!CODEX_KEPT_RECORDS.has(record.type) || !isObject(payload)) return [];
    const withPayload = (next: Record<string, unknown>) => [
      JSON.stringify({ ...record, payload: next }),
    ];
    switch (record.type) {
      case "session_meta": {
        const problem = codexSessionProblem(payload, nativeId);
        if (problem !== null) throw invalid(problem);
        meta = true;
        const kept = picked(payload, CODEX_KEPT_SESSION_META);
        return withPayload({
          ...kept,
          cwd,
          // An object source turns the resumed thread into a subagent or review thread.
          ...(kept.source !== undefined && { source: CODEX_CARRIED_SOURCE }),
          ...(isObject(kept.git) && { git: picked(kept.git, CODEX_KEPT_GIT) }),
        });
      }
      case "turn_context":
        return withPayload({ ...picked(payload, CODEX_KEPT_TURN_CONTEXT), cwd });
      case "response_item":
        return isCodexConversationItem(payload) ? [line] : [];
      case "event_msg":
        return CODEX_KEPT_EVENTS.has(payload.type) ? [line] : [];
      default:
        return withPayload(codexCompacted(payload));
    }
  });
  if (!meta) throw invalid("The rollout has no session record.");
  return lines.join("\n");
}

/** Whether `year`-`month`-`day` is a real calendar day no later than `now`'s. */
function isPastDay(year: string, month: string, day: string, now: DateTime.Utc) {
  const named = `${year}-${month}-${day}`;
  const date = DateTime.make(`${named}T00:00:00Z`);
  return (
    Option.isSome(date) &&
    // A date past the month's end rolls over, so it no longer reads the same.
    DateTime.formatIsoDateUtc(date.value) === named &&
    // A rollout is named in local time, so its day may run ahead of UTC.
    DateTime.isLessThanOrEqualTo(date.value, DateTime.add(now, { days: 1 }))
  );
}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;

  const pathExists = (file: string) =>
    fileSystem.exists(file).pipe(Effect.orElseSucceed(() => false));
  const listOrEmpty = (directory: string) =>
    fileSystem.readDirectory(directory).pipe(Effect.orElseSucceed((): Array<string> => []));
  /** The entry's own type, never what a symlink points at. */
  const entryType = (file: string) =>
    fileSystem.lstat(file).pipe(
      Effect.map((info) => info.type),
      Effect.orElseSucceed(() => undefined),
    );

  const sha256File = (file: string) =>
    fileSystem.stream(file).pipe(
      Stream.runFold(
        () => NodeCrypto.createHash("sha256"),
        (hash, chunk) => hash.update(chunk),
      ),
      Effect.map((hash) => hash.digest("hex")),
    );

  /** The path Claude Code names a checkout by: symlinks resolved, and NFC on macOS. */
  const canonicalCheckout = Effect.fn("NativeSessionTransfer.canonicalCheckout")(function* (
    cwd: string,
  ) {
    const resolved =
      platform === "linux"
        ? cwd
        : yield* fileSystem.realPath(cwd).pipe(Effect.orElseSucceed(() => cwd));
    return platform === "darwin" ? resolved.normalize("NFC") : resolved;
  });

  /**
   * Claude transcripts and session folders for this id in any project folder, compared without
   * letter case. The cwd's own folder comes first.
   */
  const claudeSessions = Effect.fn("NativeSessionTransfer.claudeSessions")(function* (
    home: string,
    nativeId: string,
    preferredFolder: string | null,
  ) {
    const projects = path.join(home, "projects");
    const transcriptName = `${nativeId.toLowerCase()}.jsonl`;
    const transcripts: Array<string> = [];
    let folders = 0;
    for (const folder of yield* listOrEmpty(projects)) {
      for (const entry of yield* listOrEmpty(path.join(projects, folder))) {
        const lower = entry.toLowerCase();
        if (lower === nativeId.toLowerCase()) folders += 1;
        if (lower !== transcriptName) continue;
        const transcript = path.join(projects, folder, entry);
        if (folder === preferredFolder) transcripts.unshift(transcript);
        else transcripts.push(transcript);
      }
    }
    return { transcripts, folders };
  });

  /**
   * The Codex rollouts for this id under the home's `folders`, at any depth Codex uses, in any
   * letter case.
   */
  const codexRollouts = Effect.fn("NativeSessionTransfer.codexRollouts")(function* (
    home: string,
    nativeId: string,
    folders: ReadonlyArray<string>,
  ) {
    const found: Array<string> = [];
    const suffixes = [`-${nativeId}.jsonl`, `-${nativeId}.jsonl.zst`].map((suffix) =>
      suffix.toLowerCase(),
    );
    // Untraced because codexRollouts already owns the span.
    const walk: (directory: string, depth: number) => Effect.Effect<void> = Effect.fnUntraced(
      function* (directory, depth) {
        for (const entry of yield* listOrEmpty(directory)) {
          const entryPath = path.join(directory, entry);
          const lower = entry.toLowerCase();
          if (lower.startsWith("rollout-") && suffixes.some((suffix) => lower.endsWith(suffix))) {
            found.push(entryPath);
          } else if (depth < 3 && /^\d+$/.test(entry)) {
            yield* walk(entryPath, depth + 1);
          }
        }
      },
    );
    for (const folder of folders) yield* walk(path.join(home, folder), 0);
    return found;
  });

  const collect: NativeSessionTransfer["Service"]["collect"] = Effect.fn(
    "NativeSessionTransfer.collect",
  )(function* (input) {
    if (!SESSION_ID.test(input.nativeId)) return { skipped: "its session id is not a UUID" };
    const files: Array<NativeSessionFile> = [];
    if (input.driver === "claudeAgent") {
      const preferred = claudeProjectFolder(yield* canonicalCheckout(input.cwd));
      const { transcripts } = yield* claudeSessions(input.home, input.nativeId, preferred);
      const transcript = transcripts[0];
      if (
        transcript === undefined ||
        path.basename(transcript) !== `${input.nativeId}.jsonl` ||
        (yield* entryType(transcript)) !== "File"
      ) {
        return { skipped: "its transcript was not found" };
      }
      // Copies in other folders leave the session Claude resumes ambiguous, so its own is used.
      files.push({ role: "transcript", path: transcript });
      const sessionFolder = path.join(path.dirname(transcript), input.nativeId);
      for (const { folder, role } of CLAUDE_SIDECAR_FOLDERS) {
        const directory = path.join(sessionFolder, folder);
        if ((yield* entryType(directory)) !== "Directory") continue;
        for (const name of (yield* listOrEmpty(directory)).toSorted()) {
          const file = path.join(directory, name);
          if (SIDECAR_NAME.test(name) && (yield* entryType(file)) === "File") {
            files.push({ role, name, path: file });
          }
        }
      }
    } else {
      const rollouts = yield* codexRollouts(input.home, input.nativeId, ["sessions"]);
      const [rollout] = rollouts;
      if (rollouts.length !== 1 || rollout === undefined) {
        return {
          skipped: rollouts.length === 0 ? "its rollout was not found" : "it has several rollouts",
        };
      }
      if ((yield* entryType(rollout)) !== "File") return { skipped: "its rollout was not found" };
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
      const firstLine = (yield* fileSystem.readFileString(plain)).split("\n", 1)[0] ?? "";
      const meta = parseRecord(firstLine);
      const problem =
        meta?.type === "session_meta" && isObject(meta.payload)
          ? codexSessionProblem(meta.payload, input.nativeId)
          : "The rollout has no session record.";
      if (problem !== null) return { skipped: problem };
      files.push({ role: "transcript", name, path: plain });
    }
    if (files.length > NATIVE_SESSION_FILES_MAX) return { skipped: "it has too many files" };
    // The receiver filters again, but what it would drop (account ids, instructions, private
    // attachments) never needs to leave this machine.
    const filter = (file: NativeSessionFile) => {
      if (input.driver === "codex") {
        return (text: string) => rewriteCodexRollout(text, input.nativeId, input.cwd);
      }
      if (file.role === "transcript") {
        return (text: string) =>
          rewriteClaudeTranscript(text, input.nativeId, input.cwd, "transcript");
      }
      return file.role === "subagent" && file.name?.endsWith(".jsonl")
        ? (text: string) =>
            rewriteClaudeTranscript(text, input.nativeId, input.cwd, "subagent transcript")
        : null;
    };
    const filtered = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-native-session-" });
    for (const [index, file] of files.entries()) {
      const rewrite = filter(file);
      if (rewrite === null) continue;
      if (Number((yield* fileSystem.stat(file.path)).size) > NATIVE_SESSION_FILE_MAX_BYTES) {
        return { skipped: "it is too large" };
      }
      const text = yield* fileSystem.readFileString(file.path);
      const kept = yield* Effect.try({ try: () => rewrite(text), catch: () => undefined }).pipe(
        Effect.orElseSucceed(() => undefined),
      );
      if (kept === undefined) return { skipped: "its session files could not be read" };
      const copy = path.join(filtered, `${index}`);
      yield* fileSystem.writeFileString(copy, kept, { mode: 0o600 });
      files[index] = { ...file, path: copy };
    }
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
      const [year, month, day, id] = [match[1]!, match[2]!, match[3]!, match[4]!];
      if (id !== input.nativeId) {
        return yield* invalid("The rollout's name belongs to another session.");
      }
      if (!isPastDay(year, month, day, yield* DateTime.now)) {
        return yield* invalid("The rollout's name has a date that is not a real past day.");
      }
      // An archived session is still this machine's; unarchiving it must not find a stranger's.
      const existing = yield* codexRollouts(input.home, input.nativeId, [
        "sessions",
        "archived_sessions",
      ]);
      if (existing.length > 0) {
        return yield* exists("Codex here already has this session.");
      }
      const text = yield* read(transcript);
      const contents = yield* rewrite(() =>
        rewriteCodexRollout(text, input.nativeId, input.worktreePath),
      );
      return [
        { path: path.join(input.home, "sessions", year, month, day, transcript.name!), contents },
      ];
    }

    const cwd = yield* canonicalCheckout(input.worktreePath);
    const existing = yield* claudeSessions(input.home, input.nativeId, null);
    if (existing.transcripts.length > 0)
      return yield* exists("Claude here already has this session.");
    if (existing.folders > 0)
      return yield* exists("Claude here already has files for this session.");
    const projectFolder = path.join(input.home, "projects", claudeProjectFolder(cwd));
    const sessionFolder = path.join(projectFolder, input.nativeId);
    const transcriptPath = path.join(projectFolder, `${input.nativeId}.jsonl`);
    const planned: Array<{ readonly path: string; readonly contents: string | Uint8Array }> = [];
    const names = new Set<string>();
    for (const file of input.files) {
      if (file.role === "transcript") {
        if (file.name !== undefined) return yield* invalid("A Claude transcript has no name.");
        const text = yield* read(file);
        planned.push({
          path: transcriptPath,
          contents: yield* rewrite(() =>
            rewriteClaudeTranscript(text, input.nativeId, cwd, "transcript"),
          ),
        });
        continue;
      }
      const sidecar = CLAUDE_SIDECAR_FOLDERS.find(({ role }) => role === file.role)!;
      if (file.name === undefined || !SIDECAR_NAME.test(file.name)) {
        return yield* invalid("A session file has a name Claude would not write.");
      }
      const target = path.join(sessionFolder, sidecar.folder, file.name);
      if (names.has(target.toLowerCase())) {
        return yield* invalid("Two session files have the same name.");
      }
      names.add(target.toLowerCase());
      if (file.role === "subagent" && file.name.endsWith(".jsonl")) {
        const text = yield* read(file);
        planned.push({
          path: target,
          contents: yield* rewrite(() =>
            rewriteClaudeTranscript(text, input.nativeId, cwd, "subagent transcript"),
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
    return [
      ...planned.filter((file) => file.path !== transcriptPath),
      ...planned.filter((file) => file.path === transcriptPath),
    ];
  });

  const uninstall: NativeSessionTransfer["Service"]["uninstall"] = Effect.fn(
    "NativeSessionTransfer.uninstall",
  )(function* (installed) {
    for (const file of installed.files) {
      yield* fileSystem.remove(file, { force: true }).pipe(Effect.ignore);
    }
    // Only an empty folder goes, so one that gained other files since stays.
    for (const directory of installed.directories) {
      const entries = yield* listOrEmpty(directory);
      if (entries.length === 0) {
        yield* fileSystem.remove(directory, { recursive: true }).pipe(Effect.ignore);
      }
    }
  });

  const install: NativeSessionTransfer["Service"]["install"] = Effect.fn(
    "NativeSessionTransfer.install",
  )(function* (input) {
    const files = yield* plan(input);
    const written: Array<string> = [];
    const created: Array<string> = [];
    const failed = () =>
      new NativeSessionImportError({
        reason: "write-failed",
        detail: "The session could not be written into the provider's folder.",
      });
    /** Makes `directory` and records each folder it had to create, outermost first. */
    const makeDirectory = Effect.fn("NativeSessionTransfer.makeDirectory")(function* (
      directory: string,
    ) {
      const missing: Array<string> = [];
      for (let current = directory; !(yield* pathExists(current));) {
        missing.unshift(current);
        const parent = path.dirname(current);
        if (parent === current) break;
        current = parent;
      }
      for (const folder of missing) {
        yield* fileSystem.makeDirectory(folder, { mode: 0o700 });
        created.push(folder);
      }
    });
    const writeOne = Effect.fn("NativeSessionTransfer.writeOne")(function* (file: {
      readonly path: string;
      readonly contents: string | Uint8Array;
    }) {
      yield* makeDirectory(path.dirname(file.path));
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
    const installed = () => ({ files: [...written], directories: created.toReversed() });
    yield* Effect.forEach(files, writeOne, { discard: true }).pipe(
      Effect.mapError(failed),
      Effect.tapError(() => uninstall(installed())),
    );
    return installed();
  });

  return NativeSessionTransfer.of({ collect, install, uninstall });
});

export const layer = Layer.effect(NativeSessionTransfer, make);
