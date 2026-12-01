// @effect-diagnostics nodeBuiltinImport:off -- a streaming sha256 of the archive has no Effect API.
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
import * as Stream from "effect/Stream";

import { WORKSPACE_BUNDLE_MAX_BYTES } from "./WorkspaceTransfer.ts";

/** A larger evidence file stays behind: it is a recording or build output, and rebuildable. */
export const EVIDENCE_FILE_MAX_BYTES = 25 * 1024 * 1024;
/** The archive travels through the same upload route as the bundle, so it has the same cap. */
const EVIDENCE_ARCHIVE_MAX_BYTES = WORKSPACE_BUNDLE_MAX_BYTES;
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
/** App bundles are directories; nothing inside one travels. */
const EXCLUDED_DIRECTORY = /\.app$/i;
// Ignored dev fixtures hold signing keys and seeded real data.
const NEVER_CARRIED_SEGMENT = ".t3";

const EVIDENCE_ROOT_NAME = "evidence";
const ARCHIVE_MAGIC = new TextEncoder().encode("T3EVIDENCE1\n");
const ENTRY_PATH_MAX_BYTES = 4096;
const COPY_CHUNK_BYTES = 1024 * 1024;
const LISTED_PATHS_MAX = 200;
const COMMAND_TEXT_MAX = 64 * 1024;
// A segment of a path an agent wrote: no separators, quotes, globs or shell syntax.
const SEGMENT = String.raw`[^\s/'"\x60$;|&<>()*?{}\[\]\\]+`;

export class EvidenceArchiveError extends Schema.TaggedError<EvidenceArchiveError>()(
  "EvidenceArchiveError",
  { reason: Schema.Literals(["malformed", "unsafe-path"]) },
) {
  override get message(): string {
    return this.reason === "unsafe-path"
      ? "The evidence archive named a path outside the evidence folder, so nothing was merged."
      : "The evidence archive is damaged, so nothing was merged.";
  }
}

/** Where a thread wrote outside its checkout, as its own tool calls name it. */
export interface ThreadOutsideWrites {
  /** `<project>/<work>` folders under `~/evidence`. */
  readonly evidenceFolders: ReadonlyArray<string>;
  /** Xwing environments other than the thread's own. */
  readonly otherEnvironments: ReadonlyArray<string>;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const validSegment = (segment: string) =>
  segment !== "" && segment !== "." && segment !== ".." && !segment.includes("\0");

/**
 * The evidence folders and other Xwing environments named by a thread's file changes and
 * commands. A path counts in any spelling of the home folder: `~`, `$HOME`, `${HOME}` or its
 * absolute path.
 */
export function threadOutsideWrites(input: {
  readonly items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
  readonly home: string;
  readonly ownEnvironments: ReadonlyArray<string>;
}): ThreadOutsideWrites {
  const home = `(?:~|\\$HOME|\\$\\{HOME\\}|${escapeRegExp(input.home.replace(/\/+$/, ""))})`;
  const evidence = new RegExp(`${home}/${EVIDENCE_ROOT_NAME}/(${SEGMENT})/(${SEGMENT})`, "g");
  const environment = new RegExp(`${home}/\\.xwing/envs/([A-Za-z0-9_-]+)/`, "g");
  const texts = input.items.flatMap(({ item }) =>
    item.type === "file_change"
      ? [
          item.fileName,
          ...(item.changes ?? []).flatMap((change) => [change.path, change.oldPath ?? ""]),
        ]
      : item.type === "command_execution"
        ? [item.input.slice(0, COMMAND_TEXT_MAX)]
        : [],
  );
  const folders = new Set<string>();
  const environments = new Set<string>();
  for (const text of texts) {
    for (const [, project, work] of text.matchAll(evidence)) {
      if (validSegment(project!) && validSegment(work!)) folders.add(`${project}/${work}`);
    }
    for (const [, id] of text.matchAll(environment)) environments.add(id!);
  }
  for (const own of input.ownEnvironments) environments.delete(own);
  return { evidenceFolders: [...folders].sort(), otherEnvironments: [...environments].sort() };
}

/** Caps a path list at what the receipt carries, ending with how many more there were. */
export const listedPaths = (paths: ReadonlyArray<string>) =>
  paths.length <= LISTED_PATHS_MAX
    ? paths
    : [...paths.slice(0, LISTED_PATHS_MAX - 1), `and ${paths.length - LISTED_PATHS_MAX + 1} more`];

/** A packed archive in the caller's scope, with the evidence paths it left out and why. */
export interface PackedEvidence {
  readonly path: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly files: number;
  readonly filtered: ReadonlyArray<string>;
}

/**
 * Carries a thread's evidence folders between machines. The source packs each
 * `~/evidence/<project>/<work>/` folder, leaving out database copies, app builds and large files;
 * the destination merges the archive into its own `~/evidence` without replacing any file.
 */
export class EvidenceTransfer extends Context.Service<
  EvidenceTransfer,
  {
    /** Packs `folders` (`<project>/<work>`), or returns null when no file would travel. */
    readonly pack: (
      folders: ReadonlyArray<string>,
    ) => Effect.Effect<PackedEvidence | null, PlatformError.PlatformError, Scope.Scope>;
    /**
     * Merges an archive into `~/evidence`. Every path is checked before any file is written, and
     * an existing file is kept and listed as skipped.
     */
    readonly merge: (
      archivePath: string,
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

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const evidenceRoot = path.join(yield* HostProcess.HomeDirectory, EVIDENCE_ROOT_NAME);

  const lstatOption = (file: string) =>
    fileSystem.lstat(file).pipe(
      Effect.asSome,
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeedNone,
      ),
    );

  /** Every regular file under `relative`, with what is left out and why; symlinks never travel. */
  const walk = Effect.fn("EvidenceTransfer.walk")(function* (relative: string) {
    const files: Array<{ relative: string; sizeBytes: number }> = [];
    const filtered: Array<string> = [];
    // One call per directory, all inside walk's span.
    const visit: (current: string) => Effect.Effect<void, PlatformError.PlatformError> =
      Effect.fnUntraced(function* (current: string) {
        for (const name of (yield* fileSystem.readDirectory(
          path.join(evidenceRoot, current),
        )).sort()) {
          const child = `${current}/${name}`;
          const info = yield* lstatOption(path.join(evidenceRoot, child));
          if (Option.isNone(info)) continue;
          if (name === NEVER_CARRIED_SEGMENT) continue;
          if (info.value.type === "Directory") {
            if (EXCLUDED_DIRECTORY.test(name)) filtered.push(`${child}/ (app build)`);
            else yield* visit(child);
          } else if (info.value.type === "File") {
            const sizeBytes = Number(info.value.size);
            if (EVIDENCE_EXCLUDED_FILE_PATTERNS.some((pattern) => pattern.test(name))) {
              filtered.push(`${child} (database copy or app build)`);
            } else if (sizeBytes > EVIDENCE_FILE_MAX_BYTES) {
              filtered.push(`${child} (over ${EVIDENCE_FILE_MAX_BYTES / (1024 * 1024)} MiB)`);
            } else {
              files.push({ relative: child, sizeBytes });
            }
          }
        }
      });
    const root = yield* lstatOption(path.join(evidenceRoot, relative));
    if (Option.isSome(root) && root.value.type === "Directory") yield* visit(relative);
    return { files, filtered };
  });

  const pack: EvidenceTransfer["Service"]["pack"] = Effect.fn("EvidenceTransfer.pack")(
    function* (folders) {
      const files: Array<{ relative: string; sizeBytes: number }> = [];
      const filtered: Array<string> = [];
      for (const folder of folders) {
        if (!folder.split("/").every(validSegment) || folder.split("/").length !== 2) continue;
        const walked = yield* walk(folder);
        files.push(...walked.files);
        filtered.push(...walked.filtered);
      }
      const archived: Array<{ relative: string; sizeBytes: number; path: Uint8Array }> = [];
      let total = ARCHIVE_MAGIC.byteLength;
      for (const file of files) {
        const encoded = new TextEncoder().encode(file.relative);
        const entryBytes = 4 + encoded.byteLength + 8 + file.sizeBytes;
        if (encoded.byteLength > ENTRY_PATH_MAX_BYTES) {
          filtered.push(`${file.relative} (path too long)`);
        } else if (total + entryBytes > EVIDENCE_ARCHIVE_MAX_BYTES) {
          filtered.push(`${file.relative} (over the handoff's total limit)`);
        } else {
          total += entryBytes;
          archived.push({ ...file, path: encoded });
        }
      }
      if (archived.length === 0) return null;

      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-evidence-" });
      const archivePath = path.join(directory, "evidence.bin");
      const hash = NodeCrypto.createHash("sha256");
      let sizeBytes = 0;
      yield* Effect.scoped(
        Effect.gen(function* () {
          const out = yield* fileSystem.open(archivePath, { flag: "wx", mode: 0o600 });
          const write = (bytes: Uint8Array) =>
            out.writeAll(bytes).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  hash.update(bytes);
                  sizeBytes += bytes.byteLength;
                }),
              ),
            );
          yield* write(ARCHIVE_MAGIC);
          for (const file of archived) {
            yield* write(u32(file.path.byteLength));
            yield* write(file.path);
            yield* write(u64(file.sizeBytes));
            let copied = 0;
            yield* fileSystem.stream(path.join(evidenceRoot, file.relative)).pipe(
              // A file that grew since it was listed keeps the size its header declares.
              Stream.map((chunk) => chunk.subarray(0, Math.max(0, file.sizeBytes - copied))),
              Stream.runForEach((chunk) => {
                copied += chunk.byteLength;
                return chunk.byteLength === 0 ? Effect.void : write(chunk);
              }),
            );
            // A file that shrank is padded, so the archive stays parseable.
            if (copied < file.sizeBytes) yield* write(new Uint8Array(file.sizeBytes - copied));
          }
        }),
      );
      return {
        path: archivePath,
        sizeBytes,
        sha256: hash.digest("hex"),
        files: archived.length,
        filtered,
      } satisfies PackedEvidence;
    },
  );

  /** The relative path an entry names, or null when it would leave the evidence folder. */
  const safeRelative = (raw: string) => {
    if (raw.startsWith("/") || raw.includes("\\") || raw.includes("\0")) return null;
    const segments = raw.split("/");
    if (segments.length < 3 || !segments.every(validSegment)) return null;
    return segments;
  };

  const merge: EvidenceTransfer["Service"]["merge"] = Effect.fn("EvidenceTransfer.merge")(
    function* (archivePath) {
      const malformed = () => new EvidenceArchiveError({ reason: "malformed" });
      return yield* Effect.scoped(
        Effect.gen(function* () {
          const archive = yield* fileSystem.open(archivePath, { flag: "r" });
          const length = Number((yield* archive.stat).size);
          const readExact = Effect.fn("EvidenceTransfer.readExact")(function* (
            size: number,
            position: number,
          ) {
            if (position + size > length) return yield* malformed();
            const bytes = new Uint8Array(size);
            let filled = 0;
            while (filled < size) {
              const read = yield* archive.read(bytes.subarray(filled), {
                position: BigInt(position + filled),
              });
              if (read === 0) return yield* malformed();
              filled += read;
            }
            return bytes;
          });

          // Read every header first, so an unsafe entry stops the merge before any write.
          const magic = yield* readExact(ARCHIVE_MAGIC.byteLength, 0);
          if (!magic.every((byte, index) => byte === ARCHIVE_MAGIC[index])) {
            return yield* malformed();
          }
          const entries: Array<{ segments: Array<string>; offset: number; sizeBytes: number }> = [];
          let position = ARCHIVE_MAGIC.byteLength;
          while (position < length) {
            const pathLength = new DataView((yield* readExact(4, position)).buffer).getUint32(0);
            if (pathLength === 0 || pathLength > ENTRY_PATH_MAX_BYTES) return yield* malformed();
            const raw = new TextDecoder("utf-8", { fatal: true }).decode(
              yield* readExact(pathLength, position + 4),
            );
            const segments = safeRelative(raw);
            if (segments === null) {
              return yield* new EvidenceArchiveError({ reason: "unsafe-path" });
            }
            const size = new DataView(
              (yield* readExact(8, position + 4 + pathLength)).buffer,
            ).getBigUint64(0);
            if (size > BigInt(EVIDENCE_FILE_MAX_BYTES)) return yield* malformed();
            const offset = position + 4 + pathLength + 8;
            entries.push({ segments, offset, sizeBytes: Number(size) });
            position = offset + Number(size);
          }
          if (position !== length) return yield* malformed();

          yield* fileSystem.makeDirectory(evidenceRoot, { recursive: true });
          const realRoot = yield* fileSystem.realPath(evidenceRoot);
          let merged = 0;
          const skipped: Array<string> = [];
          for (const entry of entries) {
            const relative = entry.segments.join("/");
            const parent = path.join(evidenceRoot, ...entry.segments.slice(0, -1));
            yield* fileSystem.makeDirectory(parent, { recursive: true });
            // A symlinked folder here would lead the write outside the evidence folder.
            const realParent = yield* fileSystem.realPath(parent);
            if (realParent !== realRoot && !realParent.startsWith(`${realRoot}${path.sep}`)) {
              return yield* new EvidenceArchiveError({ reason: "unsafe-path" });
            }
            const target = path.join(realParent, entry.segments.at(-1)!);
            // One file open at a time, however many the archive holds.
            const wrote = yield* Effect.scoped(
              Effect.gen(function* () {
                const opened = yield* fileSystem
                  .open(target, { flag: "wx", mode: 0o644, noFollow: true })
                  .pipe(
                    Effect.asSome,
                    Effect.catchIf(
                      (error) => error.reason._tag === "AlreadyExists",
                      () => Effect.succeedNone,
                    ),
                  );
                if (Option.isNone(opened)) return false;
                let copied = 0;
                while (copied < entry.sizeBytes) {
                  const chunk = yield* readExact(
                    Math.min(COPY_CHUNK_BYTES, entry.sizeBytes - copied),
                    entry.offset + copied,
                  );
                  yield* opened.value.writeAll(chunk);
                  copied += chunk.byteLength;
                }
                return true;
              }),
            );
            if (wrote) merged++;
            else skipped.push(relative);
          }
          return { merged, skipped };
        }),
      );
    },
  );

  return EvidenceTransfer.of({ pack, merge });
});

export const layer = Layer.effect(EvidenceTransfer, make);
