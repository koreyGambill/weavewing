// @effect-diagnostics nodeBuiltinImport:off -- random temporary names have no Effect API.
import * as NodeCrypto from "node:crypto";

import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

import { WORKSPACE_BUNDLE_MAX_BYTES } from "./WorkspaceTransfer.ts";

/** A larger evidence file stays behind: it is a recording or build output, and rebuildable. */
export const EVIDENCE_FILE_MAX_BYTES = 25 * 1024 * 1024;
/** The most files one archive carries; once full, walking stops and any remainder stays behind. */
export const EVIDENCE_ARCHIVE_MAX_FILES = 10_000;
/** The archive travels through the same upload route as the bundle, so it has the same cap. */
export const EVIDENCE_ARCHIVE_MAX_BYTES = WORKSPACE_BUNDLE_MAX_BYTES;
/** Database copies can hold real user data, and app builds are signed; neither travels. */
const EVIDENCE_EXCLUDED_FILE_PATTERNS: ReadonlyArray<RegExp> = [
  /\.sqlite/i,
  /\.db$/i,
  /-wal$/i,
  /-shm$/i,
  /\.ipa$/i,
  /\.dmg$/i,
  /\.apk$/i,
  /\.aab$/i,
];
/** File names that usually hold credentials; neither side carries them. */
const EVIDENCE_SECRET_FILE_PATTERNS: ReadonlyArray<RegExp> = [
  /^\.env$/i,
  /^\.env\./i,
  /\.pem$/i,
  /\.key$/i,
  /^id_rsa/i,
  /^id_ed25519/i,
  /\.p12$/i,
  /^\.npmrc$/i,
  /^\.netrc$/i,
];
/** App bundles are directories; nothing inside one travels. */
const EXCLUDED_DIRECTORY = /\.app$/i;
// Repository internals and ignored dev fixtures, which hold signing keys and seeded real data.
const NEVER_CARRIED_SEGMENTS = new Set([".git", ".t3"]);

const EVIDENCE_ROOT_NAME = "evidence";
const UTF8_ENCODER = new TextEncoder();
const ARCHIVE_MAGIC = UTF8_ENCODER.encode("T3EVIDENCE1\n");
const ENTRY_PATH_MAX_BYTES = 4096;
// The longest file or folder name common file systems accept.
const NAME_MAX_BYTES = 255;
const COPY_CHUNK_BYTES = 1024 * 1024;
const LISTED_PATHS_MAX = 200;
const COMMAND_TEXT_MAX = 64 * 1024;

export class EvidenceArchiveError extends Schema.TaggedError<EvidenceArchiveError>()(
  "EvidenceArchiveError",
  { reason: Schema.Literals(["malformed", "unsafe-path", "too-many-files", "folder-changed"]) },
) {
  override get message(): string {
    switch (this.reason) {
      case "unsafe-path":
        return "The evidence archive named a path outside the evidence folder or inside a repository's internals, so nothing was merged.";
      case "folder-changed":
        return "A folder inside the evidence folder changed while files were being copied into it, so copying stopped. Files copied before that are complete.";
      case "too-many-files":
        return `The evidence archive holds more than ${EVIDENCE_ARCHIVE_MAX_FILES} files, so nothing was merged.`;
      case "malformed":
        return "The evidence archive is damaged, so nothing was merged.";
    }
  }
}

/** Where a thread wrote outside its checkout, as its own tool calls name it. */
export interface ThreadOutsideWrites {
  /** `<project>/<work>` folders under `~/evidence`. */
  readonly evidenceFolders: ReadonlyArray<string>;
  /** Xwing environments other than the thread's own that its commands or file changes name. */
  readonly otherEnvironments: ReadonlyArray<string>;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const validSegment = (segment: string) =>
  segment !== "" && segment !== "." && segment !== ".." && !segment.includes("\0");
const validFolderSegment = (segment: string) =>
  validSegment(segment) && UTF8_ENCODER.encode(segment).byteLength <= NAME_MAX_BYTES;
// Control characters, non-space whitespace, whitespace runs, leading/trailing space, backslashes,
// quotes/backticks, grouping/shell/glob characters, and sentence punctuation.
const IMPLAUSIBLE_SEGMENT = /[\p{Cc}\\'"`()[\]{}<>,;:!?…*$|&=~“”‘’]|[^\S ]| {2,}|^ | $|\.\s|\.$/u;
const plausibleSegment = (segment: string) =>
  validFolderSegment(segment) && !IMPLAUSIBLE_SEGMENT.test(segment);

const lookupFailureReason = (error: PlatformError.PlatformError): string => {
  const code =
    typeof error.reason.cause === "object" &&
    error.reason.cause !== null &&
    "code" in error.reason.cause &&
    typeof error.reason.cause.code === "string"
      ? error.reason.cause.code
      : null;
  if (code === "ENAMETOOLONG") return "path too long";
  if (error.reason._tag === "PermissionDenied" || code === "EACCES" || code === "EPERM") {
    return "permission denied";
  }
  return code !== null ? `could not look up (${code})` : "could not look up";
};

/** Why a file of this name never travels, or null when it may. */
const excludedFileReason = (name: string) =>
  EVIDENCE_EXCLUDED_FILE_PATTERNS.some((pattern) => pattern.test(name))
    ? "database copy or app build"
    : EVIDENCE_SECRET_FILE_PATTERNS.some((pattern) => pattern.test(name))
      ? "secret-like file"
      : null;

type SafeEvidencePathResult =
  | { readonly ok: true; readonly segments: ReadonlyArray<string> }
  | { readonly ok: false; readonly reason: string };

/**
 * Validates an evidence-relative path against the archive rules shared by sender and receiver:
 * relative, no backslashes or NULs, at least `minSegments` non-dot segments, no repository
 * internals, and every segment within `NAME_MAX_BYTES` UTF-8 bytes.
 */
const safeEvidencePath = (raw: string, minSegments = 3): SafeEvidencePathResult => {
  if (raw.startsWith("/") || raw.includes("\0")) {
    return { ok: false, reason: "unsafe path" };
  }
  if (raw.includes("\\")) {
    return { ok: false, reason: "path contains backslash" };
  }
  const segments = raw.split("/");
  if (segments.length < minSegments || !segments.every(validSegment)) {
    return { ok: false, reason: "unsafe path" };
  }
  if (segments.some(neverCarried)) {
    return { ok: false, reason: "repository internals" };
  }
  if (segments.some((segment) => UTF8_ENCODER.encode(segment).byteLength > NAME_MAX_BYTES)) {
    return { ok: false, reason: "path too long" };
  }
  return { ok: true, segments };
};

const neverCarried = (segment: string) => NEVER_CARRIED_SEGMENTS.has(segment.toLowerCase());

type ShellToken =
  | { readonly kind: "word"; readonly text: string }
  | { readonly kind: "operator"; readonly text: string };

const SHELL_OPERATORS = ["&&", "||", ">>", ">&", "<<", ";", "|", "&", ">", "<"];
const COMMAND_SEPARATORS = new Set(["&&", "||", ";", "|", "&"]);
// Programs that run a script of their own, whose writes a reading of the command cannot see.
const SCRIPT_RUNNERS = new Set([
  "bash",
  "sh",
  "zsh",
  "python",
  "python3",
  "node",
  "perl",
  "ruby",
  "eval",
  "xargs",
]);
// Words before a program that leave the program in charge of what it writes.
const PROGRAM_PREFIXES = new Set(["sudo", "command", "nice", "time"]);

/**
 * A command's words and operators with POSIX quoting and backslash escapes applied, or null when
 * its quoting does not close. Expansions such as `$HOME` stay as written.
 */
function shellTokens(
  command: string,
  options: { readonly lenient?: boolean } = {},
): ReadonlyArray<ShellToken> | null {
  // Leniently, quoting that does not close runs to the end of the command.
  const unclosed = options.lenient === true ? command.length : -1;
  const tokens: Array<ShellToken> = [];
  let word = "";
  let inWord = false;
  const flush = () => {
    if (inWord) tokens.push({ kind: "word", text: word });
    word = "";
    inWord = false;
  };
  for (let index = 0; index < command.length; index++) {
    const char = command[index]!;
    if (char === "\\") {
      if (index + 1 >= command.length) {
        if (unclosed === -1) return null;
        break;
      }
      const next = command[++index]!;
      if (next !== "\n") {
        word += next;
        inWord = true;
      }
    } else if (char === "'") {
      const found = command.indexOf("'", index + 1);
      const end = found === -1 ? unclosed : found;
      if (end === -1) return null;
      word += command.slice(index + 1, end);
      inWord = true;
      index = end;
    } else if (char === '"') {
      let cursor = index + 1;
      for (; cursor < command.length && command[cursor] !== '"'; cursor++) {
        const inner = command[cursor]!;
        if (inner === "\\" && '"\\$`\n'.includes(command[cursor + 1] ?? "")) {
          cursor++;
          if (command[cursor] !== "\n") word += command[cursor];
        } else {
          word += inner;
        }
      }
      if (cursor >= command.length && unclosed === -1) return null;
      inWord = true;
      index = cursor;
    } else if (/\s/.test(char)) {
      flush();
      if (char === "\n") tokens.push({ kind: "operator", text: ";" });
    } else {
      // A file descriptor number directly before a redirection belongs to it, as in `2>`.
      const descriptor = inWord ? null : /^\d+(?=[<>])/.exec(command.slice(index));
      const at = index + (descriptor?.[0].length ?? 0);
      const operator = SHELL_OPERATORS.find((candidate) => command.startsWith(candidate, at));
      if (operator === undefined) {
        word += char;
        inWord = true;
        continue;
      }
      flush();
      tokens.push({ kind: "operator", text: operator });
      index = at + operator.length - 1;
    }
  }
  flush();
  return tokens;
}

/**
 * The paths a shell command writes: redirection targets, `tee`, `mkdir`, and `cp` or `mv`
 * destinations. `confident` is false when the command runs a script, substitutes a command, holds
 * a heredoc or does not parse, so no reading of it can be trusted; its words then come decoded as
 * far as quoting allows, for a caller to search.
 */
function commandWriteTargets(command: string): {
  readonly targets: ReadonlyArray<string>;
  readonly confident: boolean;
  readonly words: ReadonlyArray<string>;
} {
  const strict = shellTokens(command);
  const tokens = strict ?? shellTokens(command, { lenient: true }) ?? [];
  let confident =
    strict !== null &&
    !/\$\(|`/.test(command) &&
    !tokens.some((token) => token.kind === "operator" && token.text === "<<");
  const targets: Array<string> = [];
  const segments: Array<Array<ShellToken>> = [[]];
  for (const token of tokens) {
    if (token.kind === "operator" && COMMAND_SEPARATORS.has(token.text)) segments.push([]);
    else segments.at(-1)!.push(token);
  }
  for (const segment of segments) {
    const words: Array<string> = [];
    for (let index = 0; index < segment.length; index++) {
      const token = segment[index]!;
      if (token.kind === "word") {
        words.push(token.text);
        continue;
      }
      const operand = segment[index + 1];
      if (operand?.kind !== "word") continue;
      index++;
      if (token.text === ">" || token.text === ">>") targets.push(operand.text);
    }
    let start = 0;
    while (
      start < words.length &&
      (PROGRAM_PREFIXES.has(words[start]!) || /^\w+=/.test(words[start]!))
    ) {
      start++;
    }
    const [program, ...rest] = words.slice(start);
    if (program !== undefined && SCRIPT_RUNNERS.has(program)) confident = false;
    const operands = rest.filter((word) => !word.startsWith("-"));
    if (program === "tee" || program === "mkdir") targets.push(...operands);
    else if ((program === "cp" || program === "mv") && operands.length >= 2) {
      targets.push(operands.at(-1)!);
    }
  }
  return {
    targets,
    confident,
    words: tokens.flatMap((token) => (token.kind === "word" ? [token.text] : [])),
  };
}

/**
 * The evidence folders a thread's file changes and commands wrote to, never ones it only read, and
 * the other Xwing environments any file change or command names a path in, as `cd` or `git -C` do.
 * A path counts in any spelling of home: `~`, `$HOME`, `${HOME}` or its absolute path.
 */
export function threadOutsideWrites(input: {
  readonly items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
  readonly home: string;
  readonly ownEnvironments: ReadonlyArray<string>;
}): ThreadOutsideWrites {
  const home = `(?:~|\\$HOME|\\$\\{HOME\\}|${escapeRegExp(input.home.replace(/\/+$/, ""))})`;
  const evidence = new RegExp(`^${home}/${EVIDENCE_ROOT_NAME}/([^/]+)/([^/]+)`);
  const environment = new RegExp(`^${home}/\\.xwing/envs/([A-Za-z0-9_-]+)(?:/|$)`);
  // Anywhere in a command's decoded words, so `--git-dir=<path>` and `bash -c "cd <path> && ..."`
  // count too.
  const environmentInWord = new RegExp(
    `${home}/\\.xwing/envs/([A-Za-z0-9_-]+)(?![A-Za-z0-9_-])`,
    "g",
  );
  // Every evidence path a command names, for commands no reading can be trusted on, found in its
  // words once quotes and escapes are decoded, so a folder may hold spaces.
  const namedInWord = new RegExp(
    `${home}/${EVIDENCE_ROOT_NAME}/([^/'"\\r\\n]+)/([^/'"\\r\\n]+)`,
    "g",
  );
  const folders = new Set<string>();
  const environments = new Set<string>();
  const addFolder = (
    project: string | undefined,
    work: string | undefined,
    accept: (segment: string) => boolean,
  ) => {
    if (project !== undefined && work !== undefined && accept(project) && accept(work)) {
      folders.add(`${project}/${work}`);
    }
  };
  const addWritten = (path: string) => {
    const [, project, work] = evidence.exec(path) ?? [];
    addFolder(project, work, validFolderSegment);
    const id = environment.exec(path)?.[1];
    if (id !== undefined) environments.add(id);
  };
  for (const { item } of input.items) {
    if (item.type === "file_change") {
      addWritten(item.fileName);
      for (const change of item.changes ?? []) {
        addWritten(change.path);
        if (change.oldPath !== undefined) addWritten(change.oldPath);
      }
    } else if (item.type === "command_execution") {
      const command = item.input.slice(0, COMMAND_TEXT_MAX);
      const read = commandWriteTargets(command);
      for (const target of read.targets) addWritten(target);
      for (const word of read.words) {
        for (const [, id] of word.matchAll(environmentInWord)) environments.add(id!);
      }
      // Missing a folder the thread wrote is worse than carrying one it only named.
      if (!read.confident) {
        for (const word of read.words) {
          for (const [, project, work] of word.matchAll(namedInWord)) {
            addFolder(project, work, plausibleSegment);
          }
        }
      }
    }
  }
  for (const own of input.ownEnvironments) environments.delete(own);
  return { evidenceFolders: [...folders].sort(), otherEnvironments: [...environments].sort() };
}

/** Caps a path list at what the receipt carries, ending with how many more there were. */
export const listedPaths = (paths: ReadonlyArray<string>) =>
  paths.length <= LISTED_PATHS_MAX
    ? paths
    : [...paths.slice(0, LISTED_PATHS_MAX - 1), `and ${paths.length - LISTED_PATHS_MAX + 1} more`];

/**
 * A packed archive in the caller's scope, with the evidence paths and folders it left out and why.
 * `path` is null when no file traveled.
 */
export interface PackedEvidence {
  readonly path: string | null;
  readonly files: number;
  readonly filtered: ReadonlyArray<string>;
  readonly skipped: ReadonlyArray<string>;
}

/**
 * A received archive whose every entry was checked, with every existing folder on each entry's
 * way confirmed to be a real directory inside `~/evidence`. Publishing it writes the files.
 */
export interface StagedEvidence {
  readonly archivePath: string;
  readonly entries: ReadonlyArray<{
    readonly segments: ReadonlyArray<string>;
    readonly offset: number;
    readonly sizeBytes: number;
  }>;
  /** Entries this machine already has, which publishing leaves alone. */
  readonly skipped: ReadonlyArray<string>;
  /** Entries this machine never takes, with why. */
  readonly filtered: ReadonlyArray<string>;
}

/**
 * Carries a thread's evidence folders between machines. The source packs each
 * `~/evidence/<project>/<work>/` folder, leaving out database copies, app builds, secret-like
 * files and large files; the destination stages the archive, then publishes it into its own
 * `~/evidence` without replacing any file.
 */
export class EvidenceTransfer extends Context.Service<
  EvidenceTransfer,
  {
    /**
     * Packs `folders` (`<project>/<work>`). Symlinks are never followed, candidate folders whose
     * lookup fails or whose files exceed the archive limit are skipped with a reason, and a file
     * that changes while it is read is left out.
     */
    readonly pack: (
      folders: ReadonlyArray<string>,
    ) => Effect.Effect<PackedEvidence, PlatformError.PlatformError, Scope.Scope>;
    /** Checks every entry of an archive and every folder on its way, without writing anything. */
    readonly stage: (
      archivePath: string,
    ) => Effect.Effect<StagedEvidence, EvidenceArchiveError | PlatformError.PlatformError>;
    /**
     * Writes a staged archive's new files, each fully copied to a private temporary file before it
     * appears under its name, and never over an existing file.
     */
    readonly publish: (
      staged: StagedEvidence,
    ) => Effect.Effect<
      { readonly merged: number; readonly skipped: ReadonlyArray<string> },
      EvidenceArchiveError | PlatformError.PlatformError
    >;
  }
>()("t3/peer/EvidenceTransfer") {}

const u32 = (value: number) => {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value);
  return bytes;
};
const u64 = (value: number) => {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, BigInt(value));
  return bytes;
};

const hardLinked = (info: { readonly nlink: Option.Option<bigint> }) =>
  Option.isSome(info.nlink) && info.nlink.value > 1n;

const sameIno = (left: Option.Option<bigint>, right: Option.Option<bigint>) =>
  Option.isNone(left) || Option.isNone(right) || left.value === right.value;

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const evidenceRoot = path.join(home, EVIDENCE_ROOT_NAME);

  const lstatOption = (file: string) =>
    fileSystem.lstat(file).pipe(
      Effect.asSome,
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeedNone,
      ),
    );

  /** `~/evidence` with symlinks resolved, or null when this machine has none yet. */
  const realEvidenceRoot = Effect.gen(function* () {
    if (Option.isNone(yield* lstatOption(evidenceRoot))) return null;
    return yield* fileSystem.realPath(evidenceRoot);
  });

  /** Whether `file` is a directory itself, not a symlink to one. */
  const isRealDirectory = (file: string) =>
    lstatOption(file).pipe(
      Effect.map((info) => Option.isSome(info) && info.value.type === "Directory"),
    );

  /**
   * Confirms a candidate `<project>/<work>` folder is a real directory under `root`, distinguishing
   * missing or non-directory paths from lookup failures such as `ENAMETOOLONG` or `EACCES`.
   */
  const inspectCandidate = Effect.fnUntraced(function* (
    root: string,
    project: string,
    work: string,
  ) {
    const projectPath = path.join(root, project);
    const workPath = path.join(root, project, work);
    return yield* Effect.gen(function* () {
      const projectInfo = yield* lstatOption(projectPath);
      if (Option.isNone(projectInfo) || projectInfo.value.type !== "Directory") {
        return "missing" as const;
      }
      const workInfo = yield* lstatOption(workPath);
      if (Option.isNone(workInfo) || workInfo.value.type !== "Directory") {
        return "missing" as const;
      }
      const real = yield* fileSystem.realPath(workPath).pipe(
        Effect.asSome,
        Effect.catchIf(
          (error) => error.reason._tag === "NotFound",
          () => Effect.succeedNone,
        ),
      );
      if (Option.isNone(real) || real.value !== workPath) return "missing" as const;
      return "ready" as const;
    }).pipe(Effect.catch((error) => Effect.succeed({ skipped: lookupFailureReason(error) })));
  });

  /**
   * Walks `relative`, collecting entries that fit within the archive's path-length, byte and file
   * limits and stopping as soon as another fitting file would pass `EVIDENCE_ARCHIVE_MAX_FILES`.
   * It never follows a symlink, so it stays under `root`.
   */
  const walk = Effect.fn("EvidenceTransfer.walk")(function* (
    root: string,
    relative: string,
    state: {
      readonly archived: Array<{
        relative: string;
        sizeBytes: number;
        ino: Option.Option<bigint>;
        path: Uint8Array;
      }>;
      readonly filtered: Array<string>;
      readonly skipped: Array<string>;
      totalBytes: number;
    },
  ) {
    const startedWith = state.archived.length;
    let truncated = false;
    // One call per directory, all inside walk's span.
    const visit: (current: string) => Effect.Effect<void, PlatformError.PlatformError> =
      Effect.fnUntraced(function* (current: string) {
        if (truncated) return;
        for (const name of (yield* fileSystem.readDirectory(path.join(root, current))).sort()) {
          if (truncated) return;
          if (neverCarried(name)) continue;
          const child = `${current}/${name}`;
          const checked = safeEvidencePath(child);
          if (!checked.ok) {
            const info = yield* lstatOption(path.join(root, child)).pipe(
              Effect.orElseSucceed(() => Option.none()),
            );
            const suffix = Option.isSome(info) && info.value.type === "Directory" ? "/" : "";
            state.skipped.push(`${child}${suffix} (${checked.reason})`);
            continue;
          }
          const info = yield* lstatOption(path.join(root, child));
          if (Option.isNone(info)) continue;
          if (info.value.type === "Directory") {
            if (EXCLUDED_DIRECTORY.test(name)) state.filtered.push(`${child}/ (app build)`);
            else yield* visit(child);
          } else if (info.value.type === "File") {
            const sizeBytes = Number(info.value.size);
            const excluded = excludedFileReason(name);
            if (excluded !== null) {
              state.filtered.push(`${child} (${excluded})`);
            } else if (hardLinked(info.value)) {
              // A second name for a file can bring one from outside the folder inside it.
              state.filtered.push(`${child} (hard link)`);
            } else if (sizeBytes > EVIDENCE_FILE_MAX_BYTES) {
              state.filtered.push(`${child} (over ${EVIDENCE_FILE_MAX_BYTES / (1024 * 1024)} MiB)`);
            } else {
              const encoded = UTF8_ENCODER.encode(child);
              const entryBytes = 4 + encoded.byteLength + 8 + sizeBytes;
              if (encoded.byteLength > ENTRY_PATH_MAX_BYTES) {
                state.filtered.push(`${child} (path too long)`);
              } else if (state.totalBytes + entryBytes > EVIDENCE_ARCHIVE_MAX_BYTES) {
                state.filtered.push(`${child} (over the handoff's total limit)`);
              } else if (state.archived.length >= EVIDENCE_ARCHIVE_MAX_FILES) {
                truncated = true;
                return;
              } else {
                state.totalBytes += entryBytes;
                state.archived.push({
                  relative: child,
                  sizeBytes,
                  ino: info.value.ino,
                  path: encoded,
                });
              }
            }
          }
        }
      });
    yield* visit(relative);
    return { truncated, added: state.archived.length - startedWith };
  });

  /** A file's bytes, or null when it is not the file the listing saw or changed while read. */
  const readListed = Effect.fn("EvidenceTransfer.readListed")(function* (
    file: string,
    listed: { readonly sizeBytes: number; readonly ino: Option.Option<bigint> },
  ) {
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* fileSystem.open(file, { flag: "r", noFollow: true });
        const before = yield* handle.stat;
        // A folder swapped for a symlink since the listing would have led the open elsewhere.
        if ((yield* fileSystem.realPath(path.dirname(file))) !== path.dirname(file)) return null;
        if (
          before.type !== "File" ||
          hardLinked(before) ||
          Number(before.size) !== listed.sizeBytes ||
          !sameIno(before.ino, listed.ino)
        ) {
          return null;
        }
        // One byte more than expected shows a file that grew while it was read.
        const bytes = new Uint8Array(listed.sizeBytes + 1);
        let filled = 0;
        while (filled < bytes.byteLength) {
          const read = yield* handle.read(bytes.subarray(filled));
          if (read === 0) break;
          filled += read;
        }
        const after = yield* handle.stat;
        return filled === listed.sizeBytes && Number(after.size) === listed.sizeBytes
          ? bytes.subarray(0, filled)
          : null;
      }),
    ).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed(null),
      ),
    );
  });

  const pack: EvidenceTransfer["Service"]["pack"] = Effect.fn("EvidenceTransfer.pack")(
    function* (folders) {
      const root = yield* realEvidenceRoot;
      if (root === null) {
        return { path: null, files: 0, filtered: [], skipped: [] } satisfies PackedEvidence;
      }
      const state = {
        archived: [] as Array<{
          relative: string;
          sizeBytes: number;
          ino: Option.Option<bigint>;
          path: Uint8Array;
        }>,
        filtered: [] as Array<string>,
        skipped: [] as Array<string>,
        totalBytes: ARCHIVE_MAGIC.byteLength,
      };
      for (const folder of folders) {
        const segments = folder.split("/");
        if (segments.length !== 2 || !segments.every(validSegment) || segments.some(neverCarried)) {
          continue;
        }
        const checked = safeEvidencePath(folder, 2);
        if (!checked.ok) {
          state.skipped.push(`${folder}/ (${checked.reason})`);
          continue;
        }
        const [project, work] = checked.segments as [string, string];
        // Each folder must be a directory of its own, so the walk never leaves `~/evidence`.
        const inspected = yield* inspectCandidate(root, project, work);
        if (inspected === "missing") continue;
        if (inspected !== "ready") {
          state.skipped.push(`${folder}/ (${inspected.skipped})`);
          continue;
        }
        const walked = yield* walk(root, folder, state);
        if (walked.truncated) {
          state.skipped.push(
            walked.added > 0
              ? `${folder}/ (remainder over the ${EVIDENCE_ARCHIVE_MAX_FILES}-file limit)`
              : `${folder}/ (over the ${EVIDENCE_ARCHIVE_MAX_FILES}-file limit)`,
          );
        }
      }
      const { archived, filtered, skipped } = state;
      if (archived.length === 0) {
        return { path: null, files: 0, filtered, skipped } satisfies PackedEvidence;
      }

      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-evidence-" });
      const archivePath = path.join(directory, "evidence.bin");
      let written = 0;
      yield* Effect.scoped(
        Effect.gen(function* () {
          const out = yield* fileSystem.open(archivePath, { flag: "wx", mode: 0o600 });
          const write = (bytes: Uint8Array) => out.writeAll(bytes);
          yield* write(ARCHIVE_MAGIC);
          for (const file of archived) {
            const bytes = yield* readListed(path.join(root, file.relative), file);
            if (bytes === null) {
              filtered.push(`${file.relative} (changed while it was packed)`);
              continue;
            }
            yield* write(u32(file.path.byteLength));
            yield* write(file.path);
            yield* write(u64(bytes.byteLength));
            yield* write(bytes);
            written++;
          }
        }),
      );
      if (written === 0) {
        return { path: null, files: 0, filtered, skipped } satisfies PackedEvidence;
      }
      return {
        path: archivePath,
        files: written,
        filtered,
        skipped,
      } satisfies PackedEvidence;
    },
  );

  /** Reads exactly `size` bytes at `position`, or fails as a damaged archive. */
  // Called per header field and per copied chunk, inside stage's or publish's span.
  const readExact = Effect.fnUntraced(function* (
    archive: FileSystem.File,
    length: number,
    size: number,
    position: number,
  ) {
    if (position + size > length) {
      return yield* new EvidenceArchiveError({ reason: "malformed" });
    }
    const bytes = new Uint8Array(size);
    let filled = 0;
    while (filled < size) {
      const read = yield* archive.read(bytes.subarray(filled), {
        position: BigInt(position + filled),
      });
      if (read === 0) return yield* new EvidenceArchiveError({ reason: "malformed" });
      filled += read;
    }
    return bytes;
  });

  const stage: EvidenceTransfer["Service"]["stage"] = Effect.fn("EvidenceTransfer.stage")(
    function* (archivePath) {
      const malformed = () => new EvidenceArchiveError({ reason: "malformed" });
      const unsafe = () => new EvidenceArchiveError({ reason: "unsafe-path" });
      const headers = yield* Effect.scoped(
        Effect.gen(function* () {
          const archive = yield* fileSystem.open(archivePath, { flag: "r" });
          const length = Number((yield* archive.stat).size);
          const magic = yield* readExact(archive, length, ARCHIVE_MAGIC.byteLength, 0);
          if (!magic.every((byte, index) => byte === ARCHIVE_MAGIC[index])) {
            return yield* malformed();
          }
          const entries: Array<{
            segments: ReadonlyArray<string>;
            offset: number;
            sizeBytes: number;
          }> = [];
          let position = ARCHIVE_MAGIC.byteLength;
          while (position < length) {
            if (entries.length >= EVIDENCE_ARCHIVE_MAX_FILES) {
              return yield* new EvidenceArchiveError({ reason: "too-many-files" });
            }
            const pathLength = new DataView(
              (yield* readExact(archive, length, 4, position)).buffer,
            ).getUint32(0);
            if (pathLength === 0 || pathLength > ENTRY_PATH_MAX_BYTES) return yield* malformed();
            const rawBytes = yield* readExact(archive, length, pathLength, position + 4);
            const raw = yield* Effect.try({
              try: () =>
                new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(rawBytes),
              catch: malformed,
            });
            const checked = safeEvidencePath(raw);
            if (!checked.ok) return yield* unsafe();
            const size = new DataView(
              (yield* readExact(archive, length, 8, position + 4 + pathLength)).buffer,
            ).getBigUint64(0);
            if (size > BigInt(EVIDENCE_FILE_MAX_BYTES)) return yield* malformed();
            const offset = position + 4 + pathLength + 8;
            entries.push({ segments: checked.segments, offset, sizeBytes: Number(size) });
            position = offset + Number(size);
          }
          if (position !== length) return yield* malformed();
          return entries;
        }),
      );

      // Every folder that already exists on an entry's way must be a real directory under the
      // evidence folder; a symlink there would lead a later write outside it.
      const root =
        (yield* realEvidenceRoot) ??
        path.join(yield* fileSystem.realPath(home), EVIDENCE_ROOT_NAME);
      const folders = new Map<string, boolean>();
      const entries: Array<StagedEvidence["entries"][number]> = [];
      const skipped: Array<string> = [];
      const filtered: Array<string> = [];
      for (const entry of headers) {
        const relative = entry.segments.join("/");
        const name = entry.segments.at(-1)!;
        const excluded =
          excludedFileReason(name) ??
          (entry.segments.slice(0, -1).some((segment) => EXCLUDED_DIRECTORY.test(segment))
            ? "app build"
            : null);
        if (excluded !== null) {
          filtered.push(`${relative} (${excluded})`);
          continue;
        }
        for (let depth = 1; depth < entry.segments.length; depth++) {
          const folder = path.join(root, ...entry.segments.slice(0, depth));
          let known = folders.get(folder);
          if (known === undefined) {
            const info = yield* lstatOption(folder);
            if (Option.isSome(info) && info.value.type !== "Directory") return yield* unsafe();
            known = Option.isSome(info);
            folders.set(folder, known);
          }
          if (!known) break;
        }
        if (Option.isSome(yield* lstatOption(path.join(root, ...entry.segments)))) {
          skipped.push(relative);
        } else {
          entries.push(entry);
        }
      }
      return { archivePath, entries, skipped, filtered } satisfies StagedEvidence;
    },
  );

  const publish: EvidenceTransfer["Service"]["publish"] = Effect.fn("EvidenceTransfer.publish")(
    function* (staged) {
      if (staged.entries.length === 0) return { merged: 0, skipped: staged.skipped };
      yield* fileSystem.makeDirectory(evidenceRoot, { recursive: true });
      const root = yield* fileSystem.realPath(evidenceRoot);
      const skipped = [...staged.skipped];
      const folderChanged = () =>
        Effect.fail(new EvidenceArchiveError({ reason: "folder-changed" }));
      let merged = 0;
      yield* Effect.scoped(
        Effect.gen(function* () {
          const archive = yield* fileSystem.open(staged.archivePath, { flag: "r" });
          const length = Number((yield* archive.stat).size);
          for (const entry of staged.entries) {
            const relative = entry.segments.join("/");
            let folder = root;
            for (const segment of entry.segments.slice(0, -1)) {
              folder = path.join(folder, segment);
              yield* fileSystem.makeDirectory(folder).pipe(
                Effect.catchIf(
                  (error) => error.reason._tag === "AlreadyExists",
                  () => Effect.void,
                ),
              );
              // A folder swapped for a symlink since staging is never written through.
              if (!(yield* isRealDirectory(folder))) return yield* folderChanged();
            }
            const target = path.join(folder, entry.segments.at(-1)!);
            // A fixed-length name, so any name the archive may carry still fits beside it.
            const partial = path.join(
              folder,
              `.t3-partial-${NodeCrypto.randomBytes(8).toString("hex")}`,
            );
            const published = yield* Effect.scoped(
              Effect.gen(function* () {
                const out = yield* fileSystem.open(partial, {
                  flag: "wx",
                  mode: 0o600,
                  noFollow: true,
                });
                let copied = 0;
                while (copied < entry.sizeBytes) {
                  const chunk = yield* readExact(
                    archive,
                    length,
                    Math.min(COPY_CHUNK_BYTES, entry.sizeBytes - copied),
                    entry.offset + copied,
                  ).pipe(Effect.orDie);
                  yield* out.writeAll(chunk);
                  copied += chunk.byteLength;
                }
                yield* out.sync;
              }).pipe(
                // The folder must still be where it was made, not a symlink swapped in since.
                Effect.andThen(fileSystem.realPath(folder)),
                Effect.flatMap(
                  (
                    real,
                  ): Effect.Effect<boolean, EvidenceArchiveError | PlatformError.PlatformError> =>
                    real === folder
                      ? // A hard link appears only complete and never replaces a file that exists.
                        fileSystem.link(partial, target).pipe(
                          Effect.as(true),
                          // Only a file already at the target counts as kept.
                          Effect.catchIf(
                            (error) => error.reason._tag === "AlreadyExists",
                            () => Effect.succeed(false),
                          ),
                        )
                      : folderChanged(),
                ),
                Effect.ensuring(fileSystem.remove(partial, { force: true }).pipe(Effect.ignore)),
              ),
            );
            if (published) merged++;
            else skipped.push(relative);
          }
        }),
      );
      return { merged, skipped };
    },
  );

  return EvidenceTransfer.of({ pack, stage, publish });
});

export const layer = Layer.effect(EvidenceTransfer, make);
