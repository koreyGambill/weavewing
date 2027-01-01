import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { type OrchestrationV2ProjectedTurnItem, ThreadId, TurnItemId } from "@weave/contracts";
import * as HostProcess from "@weave/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import type * as Scope from "effect/Scope";

import * as EvidenceTransfer from "./EvidenceTransfer.ts";

/** An archive with these entries, framed as `pack` writes them. */
const archiveOf = (entries: ReadonlyArray<readonly [string, string]>, magic = "T3EVIDENCE2\n") => {
  const encoder = new TextEncoder();
  const parts: Array<Uint8Array> = [encoder.encode(magic)];
  for (const [name, contents] of entries) {
    const path = encoder.encode(name);
    const body = encoder.encode(contents);
    const header = new Uint8Array(4 + path.byteLength + 8);
    const view = new DataView(header.buffer);
    view.setUint32(0, path.byteLength);
    header.set(path, 4);
    view.setBigUint64(4 + path.byteLength, BigInt(body.byteLength));
    parts.push(header, body);
  }
  const bytes = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return bytes;
};

/** The entries of an archive, as a receiver reads them. */
const entriesOf = (bytes: Uint8Array) => {
  const decoder = new TextDecoder();
  const entries: Array<[string, string]> = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let position = 12;
  while (position < bytes.byteLength) {
    const length = view.getUint32(position);
    const name = decoder.decode(bytes.subarray(position + 4, position + 4 + length));
    const size = Number(view.getBigUint64(position + 4 + length));
    const start = position + 4 + length + 8;
    entries.push([name, decoder.decode(bytes.subarray(start, start + size))]);
    position = start + size;
  }
  return entries;
};

type Fixture = {
  readonly home: string;
  readonly evidence: EvidenceTransfer.EvidenceTransfer["Service"];
  readonly writeArchive: (bytes: Uint8Array) => Effect.Effect<string, PlatformError.PlatformError>;
  readonly write: (
    relative: string,
    contents: string,
  ) => Effect.Effect<void, PlatformError.PlatformError>;
};

/** A home folder of its own, with the service reading `~/.xwing/evidence` there. */
/** The file limit of the tests that reach it. */
const FEW_FILES = 20;

const withHome = <A, E>(
  body: (fixture: Fixture) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>,
  fileSystemFor?: (real: FileSystem.FileSystem) => FileSystem.FileSystem,
  maxFiles = EvidenceTransfer.EVIDENCE_ARCHIVE_MAX_FILES,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fileSystem.realPath(
      yield* fileSystem.makeTempDirectoryScoped({ prefix: "weave-evidence-" }),
    );
    const home = path.join(root, "home");
    yield* fileSystem.makeDirectory(home);
    const evidence = yield* EvidenceTransfer.EvidenceTransfer.pipe(
      Effect.provide(
        EvidenceTransfer.layer.pipe(
          Layer.provide(Layer.succeed(HostProcess.HomeDirectory, home)),
          Layer.provide(Layer.succeed(EvidenceTransfer.EvidenceArchiveMaxFiles, maxFiles)),
          Layer.provide(
            Layer.succeed(
              FileSystem.FileSystem,
              fileSystemFor === undefined ? fileSystem : fileSystemFor(fileSystem),
            ),
          ),
        ),
      ),
    );
    const writeArchive = (bytes: Uint8Array) =>
      fileSystem
        .writeFile(path.join(root, "archive.bin"), bytes)
        .pipe(Effect.as(path.join(root, "archive.bin")));
    const write = (relative: string, contents: string) =>
      fileSystem
        .makeDirectory(path.dirname(path.join(home, relative)), { recursive: true })
        .pipe(Effect.andThen(fileSystem.writeFileString(path.join(home, relative), contents)));
    return yield* body({ home, evidence, writeArchive, write });
  }).pipe(Effect.scoped);

const merge = (evidence: EvidenceTransfer.EvidenceTransfer["Service"], archive: string) =>
  evidence.stage(archive).pipe(Effect.flatMap(evidence.publish));

const packedEntries = (
  evidence: EvidenceTransfer.EvidenceTransfer["Service"],
  folders: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const packed = yield* evidence.pack(folders);
    return {
      entries: packed?.path == null ? [] : entriesOf(yield* fileSystem.readFile(packed.path)),
      filtered: packed?.filtered ?? [],
      skipped: packed?.skipped ?? [],
    };
  });

const itemsOf = (
  ...items: ReadonlyArray<
    | { readonly type: "command_execution"; readonly input: string }
    | { readonly type: "file_change"; readonly fileName: string }
  >
): ReadonlyArray<OrchestrationV2ProjectedTurnItem> =>
  items.map(
    (item, index) =>
      ({
        item: {
          id: TurnItemId.make(`item:${index}`),
          threadId: ThreadId.make("thread"),
          runId: null,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: index + 1,
          status: "completed",
          title: null,
          startedAt: DateTime.makeUnsafe(0),
          completedAt: DateTime.makeUnsafe(0),
          updatedAt: DateTime.makeUnsafe(0),
          ...item,
        },
      }) as unknown as OrchestrationV2ProjectedTurnItem,
  );

it.layer(NodeServices.layer)("EvidenceTransfer", (it) => {
  describe("threadOutsideWrites", () => {
    it("counts only the folders a thread's edits and commands write, in any spelling of home", () => {
      const found = EvidenceTransfer.threadOutsideWrites({
        home: "/Users/me",
        ownEnvironments: ["2112"],
        items: itemsOf(
          {
            type: "command_execution",
            input: "pnpm test 2>&1 | tee ~/.xwing/evidence/projects/weavewing/pc/gate.log",
          },
          {
            type: "command_execution",
            input: 'mkdir -p "$HOME/.xwing/evidence/projects/weavewing/mobile-parity"',
          },
          {
            type: "command_execution",
            input: "echo ok > ${HOME}/.xwing/evidence/projects/weavewing/redirected/out.log",
          },
          {
            type: "command_execution",
            input:
              "cp ~/.xwing/evidence/projects/weavewing/read-from/a.png ~/.xwing/evidence/projects/weavewing/copied-to/",
          },
          {
            type: "file_change",
            fileName: "/Users/me/.xwing/evidence/projects/sparkwing/release/notes.md",
          },
          {
            type: "command_execution",
            input: "cat ~/.xwing/evidence/projects/weavewing/only-read/README.md",
          },
          {
            type: "command_execution",
            input: "rg TODO ~/.xwing/evidence/projects/weavewing/only-searched",
          },
          {
            type: "command_execution",
            input: "tee ~/.xwing/evidence/projects/weavewing/../../.ssh/id_rsa",
          },
          { type: "file_change", fileName: "/Users/me/.xwing/envs/2064/weavewing/a.ts" },
          { type: "file_change", fileName: "/Users/me/.xwing/envs/2112/weavewing/b.ts" },
          { type: "command_execution", input: "cat /Users/me/.xwing/envs/2090/weavewing/c.ts" },
          { type: "command_execution", input: "mkdir -p /tmp/evidence/other/work" },
          {
            type: "command_execution",
            input:
              'echo ok > "$HOME/.xwing/evidence/projects/weavewing/double-quoted/gate log.txt"',
          },
          {
            type: "command_execution",
            input:
              "pnpm lint | tee ~/.xwing/evidence/projects/weavewing/escaped\\ space/lint\\ log.txt",
          },
          {
            type: "command_execution",
            input: "cp report.md '/Users/me/.xwing/evidence/projects/weavewing/single quoted/'",
          },
          {
            type: "command_execution",
            input:
              "python3 -c \"open('/Users/me/.xwing/evidence/projects/weavewing/scripted/out.txt', 'w')\"",
          },
          {
            type: "command_execution",
            input:
              "cat > ~/.xwing/evidence/projects/weavewing/heredoc/notes.md <<'EOF'\nnotes\nEOF",
          },
          {
            type: "command_execution",
            input: `cat > "$HOME/.xwing/evidence/projects/weavewing/gate logs/out.txt" <<'EOF'\nok\nEOF`,
          },
          {
            type: "command_execution",
            input: `python3 -c "open('/Users/me/.xwing/evidence/projects/weavewing/scripted logs/out.txt', 'w')"`,
          },
        ),
      });
      assert.deepStrictEqual(found, {
        evidenceFolders: [
          "xwing/projects/sparkwing/release",
          "xwing/projects/weavewing/copied-to",
          "xwing/projects/weavewing/double-quoted",
          "xwing/projects/weavewing/escaped space",
          "xwing/projects/weavewing/gate logs",
          "xwing/projects/weavewing/heredoc",
          "xwing/projects/weavewing/mobile-parity",
          "xwing/projects/weavewing/pc",
          "xwing/projects/weavewing/redirected",
          "xwing/projects/weavewing/scripted",
          "xwing/projects/weavewing/scripted logs",
          "xwing/projects/weavewing/single quoted",
        ],
        otherEnvironments: ["2064", "2090"],
      });
    });

    it("counts an environment a command works in through cd, git -C, env -C or a path", () => {
      const home = "/home/bombuntu";
      const found = EvidenceTransfer.threadOutsideWrites({
        home,
        ownEnvironments: [],
        items: itemsOf(
          {
            type: "command_execution",
            input: `cd ${home}/.xwing/envs/970/weavewing && git add -A && git commit -m "fold interim text"`,
          },
          { type: "command_execution", input: "git -C ~/.xwing/envs/971/weavewing log -1" },
          { type: "command_execution", input: "env -C $HOME/.xwing/envs/972 vp run typecheck" },
          {
            type: "command_execution",
            input: `bash -lc "cd ${home}/.xwing/envs/973/weavewing && vp i"`,
          },
          { type: "command_execution", input: `git --git-dir=${home}/.xwing/envs/974/w/.git log` },
          { type: "command_execution", input: `ls ${home}/.xwing/envs/9750/weavewing` },
          { type: "command_execution", input: `ls ${home}/.xwing/envs-archive/976/weavewing` },
        ),
      });
      assert.deepStrictEqual(found.otherEnvironments, ["970", "971", "972", "973", "974", "9750"]);
    });

    it("rejects overlong segments, whitespace runs and sentence punctuation as candidate folders", () => {
      const paragraph =
        "implementer-heavy.lock and released immediately after the one command so two heavy runs never collide on the same machine while building the desktop bundle and running the changed-files gate across every package in the repository without exhausting available memory or CPU.";
      const maxLengthName = "a".repeat(255);
      const found = EvidenceTransfer.threadOutsideWrites({
        home: "/Users/me",
        ownEnvironments: [],
        items: itemsOf(
          {
            type: "command_execution",
            input: `bash -c 'echo "Hold ~/.xwing/evidence/projects/weavewing/${paragraph}"'`,
          },
          {
            type: "command_execution",
            input: `bash -c 'echo "See ~/.xwing/evidence/projects/weavewing/${"é".repeat(128)}/out.log"'`,
          },
          {
            type: "command_execution",
            input: `bash -c 'echo "See ~/.xwing/evidence/projects/weavewing/two  spaces/out.log"'`,
          },
          {
            type: "command_execution",
            input: `bash -c 'echo "See ~/.xwing/evidence/projects/weavewing/notes, updated."'`,
          },
          {
            type: "command_execution",
            input: `bash -c 'echo "See ~/.xwing/evidence/projects/weavewing/pc (copy)"'`,
          },
          {
            type: "command_execution",
            input: `bash -c 'echo "See ~/.xwing/evidence/projects/weavewing/pc; next"'`,
          },
          {
            type: "command_execution",
            input: `bash -c 'echo "See ~/.xwing/evidence/projects/weavewing/pc?"'`,
          },
          {
            type: "command_execution",
            input: `bash -c 'cp ~/.xwing/evidence/projects/weavewing/trailing /tmp/out'`,
          },
          {
            type: "command_execution",
            input: `python3 -c "open('/Users/me/.xwing/evidence/projects/weavewing/${maxLengthName}/out.txt', 'w')"`,
          },
          {
            type: "command_execution",
            input: `python3 -c "open('/Users/me/.xwing/evidence/projects/weavewing/v1.2/out.txt', 'w')"`,
          },
        ),
      });
      assert.deepStrictEqual(found.evidenceFolders, [
        `xwing/projects/weavewing/${maxLengthName}`,
        "xwing/projects/weavewing/v1.2",
      ]);
    });

    it("keeps confirmed file changes and parsed write targets with punctuation or repeated spaces, while rejecting segments over 255 bytes", () => {
      const found = EvidenceTransfer.threadOutsideWrites({
        home: "/Users/me",
        ownEnvironments: [],
        items: itemsOf(
          {
            type: "file_change",
            fileName: "/Users/me/.xwing/evidence/projects/weavewing/pc (copy)/notes.md",
          },
          {
            type: "file_change",
            fileName: "/Users/me/.xwing/evidence/projects/weavewing/two  spaces/notes.md",
          },
          {
            type: "command_execution",
            input: 'mkdir -p "$HOME/.xwing/evidence/projects/weavewing/v1.2. notes"',
          },
          {
            type: "command_execution",
            input: "echo ok > '/Users/me/.xwing/evidence/projects/weavewing/release./out.log'",
          },
          {
            type: "file_change",
            fileName: `/Users/me/.xwing/evidence/projects/weavewing/${"a".repeat(256)}/out.log`,
          },
          {
            type: "command_execution",
            input: `mkdir -p "$HOME/.xwing/evidence/projects/weavewing/${"é".repeat(128)}"`,
          },
        ),
      });
      assert.deepStrictEqual(found.evidenceFolders, [
        "xwing/projects/weavewing/pc (copy)",
        "xwing/projects/weavewing/release.",
        "xwing/projects/weavewing/two  spaces",
        "xwing/projects/weavewing/v1.2. notes",
      ]);
    });
  });

  describe("pack", () => {
    it.effect("never follows a symlinked project or work folder out of the evidence folder", () =>
      withHome(({ home, evidence, write }) =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          yield* write(".ssh/id_ed25519", "private key\n");
          yield* write(".ssh/config", "Host box\n");
          yield* write("projects/real/notes.md", "outside the evidence folder\n");
          yield* fileSystem.makeDirectory(
            path.join(home, ".xwing", "evidence", "projects", "real"),
            { recursive: true },
          );
          yield* fileSystem.symlink(
            home,
            path.join(home, ".xwing", "evidence", "projects", "home"),
          );
          yield* fileSystem.symlink(
            path.join(home, "projects", "real"),
            path.join(home, ".xwing", "evidence", "projects", "real", "work"),
          );

          const packed = yield* packedEntries(evidence, [
            "xwing/projects/home/.ssh",
            "xwing/projects/home/projects",
            "xwing/projects/real/work",
          ]);

          assert.deepStrictEqual(packed.entries, []);
        }),
      ),
    );

    it.effect("leaves out secret-like files and repository internals, and says which", () =>
      withHome(({ evidence, write }) =>
        Effect.gen(function* () {
          yield* write(".xwing/evidence/projects/weavewing/pc/notes.md", "notes\n");
          for (const name of [
            ".env",
            ".env.local",
            "server.pem",
            "tls.key",
            "id_rsa.pub",
            ".npmrc",
          ]) {
            yield* write(`.xwing/evidence/projects/weavewing/pc/${name}`, "secret\n");
          }
          yield* write(".xwing/evidence/projects/weavewing/pc/.git/config", "[core]\n");
          yield* write(".xwing/evidence/projects/weavewing/pc/.Weave/state.json", "{}\n");

          const packed = yield* packedEntries(evidence, ["xwing/projects/weavewing/pc"]);

          assert.deepStrictEqual(packed.entries, [
            ["xwing/projects/weavewing/pc/notes.md", "notes\n"],
          ]);
          assert.deepStrictEqual(
            packed.filtered.filter((entry) => entry.endsWith("(secret-like file)")).length,
            6,
          );
        }),
      ),
    );

    it.effect("leaves out a hard link, which can bring a file from outside the folder", () =>
      withHome(({ home, evidence, write }) =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          yield* write(".ssh/id_ed25519", "private key\n");
          yield* write(".xwing/evidence/projects/weavewing/pc/notes.md", "notes\n");
          yield* fileSystem.link(
            path.join(home, ".ssh", "id_ed25519"),
            path.join(
              home,
              ".xwing",
              "evidence",
              "projects",
              "weavewing",
              "pc",
              "looks-harmless.txt",
            ),
          );

          const packed = yield* packedEntries(evidence, ["xwing/projects/weavewing/pc"]);

          assert.deepStrictEqual(packed.entries, [
            ["xwing/projects/weavewing/pc/notes.md", "notes\n"],
          ]);
          assert.include(packed.filtered, "projects/weavewing/pc/looks-harmless.txt (hard link)");
        }),
      ),
    );

    it.effect("leaves out a file that changes while it is packed instead of padding it", () =>
      withHome(
        ({ evidence, write }) =>
          Effect.gen(function* () {
            yield* write(".xwing/evidence/projects/weavewing/pc/stable.log", "stable\n");
            yield* write(
              ".xwing/evidence/projects/weavewing/pc/shrinks.log",
              "a log that is being rotated\n",
            );

            const packed = yield* packedEntries(evidence, ["xwing/projects/weavewing/pc"]);

            assert.deepStrictEqual(packed.entries, [
              ["xwing/projects/weavewing/pc/stable.log", "stable\n"],
            ]);
            assert.include(
              packed.filtered,
              "projects/weavewing/pc/shrinks.log (changed while it was packed)",
            );
          }),
        // A log rotation between the listing and the read.
        (real) => ({
          ...real,
          open: (file, options) =>
            (file.endsWith("shrinks.log") && options?.flag === "r"
              ? real.truncate(file, 1)
              : Effect.void
            ).pipe(Effect.andThen(real.open(file, options))),
        }),
      ),
    );

    it.effect("skips a candidate folder whose lookup fails and still packs sibling folders", () =>
      withHome(
        ({ home, evidence, write }) =>
          Effect.gen(function* () {
            const fileSystem = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            yield* write(".xwing/evidence/projects/weavewing/pc/notes.md", "notes\n");
            yield* fileSystem.makeDirectory(
              path.join(home, ".xwing", "evidence", "projects", "locked"),
              {
                recursive: true,
              },
            );
            const tooLong = `xwing/projects/weavewing/${"a".repeat(260)}`;

            const packed = yield* packedEntries(evidence, [
              tooLong,
              "xwing/projects/locked/unreadable",
              "xwing/projects/weavewing/pc",
            ]);

            assert.deepStrictEqual(packed.entries, [
              ["xwing/projects/weavewing/pc/notes.md", "notes\n"],
            ]);
            assert.deepStrictEqual(packed.skipped, [
              `${tooLong}/ (path too long)`,
              "xwing/projects/locked/unreadable/ (permission denied)",
            ]);

            const onlySkipped = yield* evidence.pack([tooLong, "xwing/projects/locked/unreadable"]);
            assert.strictEqual(onlySkipped?.path ?? null, null);
            assert.strictEqual(onlySkipped?.files ?? 0, 0);
            assert.deepStrictEqual(onlySkipped?.skipped, [
              `${tooLong}/ (path too long)`,
              "xwing/projects/locked/unreadable/ (permission denied)",
            ]);
          }),
        (real) => ({
          ...real,
          lstat: (file) =>
            file.endsWith("/locked/unreadable")
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag: "PermissionDenied",
                    module: "FileSystem",
                    method: "lstat",
                    pathOrDescriptor: file,
                  }),
                )
              : real.lstat(file),
        }),
      ),
    );

    it.effect("still fails when reading an existing folder that should travel fails", () =>
      withHome(
        ({ evidence, write }) =>
          Effect.gen(function* () {
            yield* write(".xwing/evidence/projects/weavewing/broken/notes.md", "notes\n");

            const error = yield* evidence
              .pack(["xwing/projects/weavewing/broken"])
              .pipe(Effect.flip);

            assert.strictEqual(error.reason._tag, "PermissionDenied");
          }),
        (real) => ({
          ...real,
          readDirectory: (directory, options) =>
            directory.endsWith("/weavewing/broken")
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag: "PermissionDenied",
                    module: "FileSystem",
                    method: "readDirectory",
                    pathOrDescriptor: directory,
                  }),
                )
              : real.readDirectory(directory, options),
        }),
      ),
    );

    it.effect(
      "skips folders and file entries with names the receiver rejects so valid folders travel and stage cleanly",
      () =>
        withHome(({ home, evidence, write }) =>
          Effect.gen(function* () {
            const validFolders = [
              "weavewing/pc (copy)",
              "weavewing/release.",
              "weavewing/two  spaces",
              "weavewing/v1.2. notes",
            ];
            for (const folder of validFolders) {
              yield* write(`.xwing/evidence/projects/${folder}/notes.md`, `${folder}\n`);
            }
            yield* write(
              ".xwing/evidence/projects/weavewing/back\\slash/notes.md",
              "invalid folder\n",
            );
            yield* write(
              ".xwing/evidence/projects/weavewing/pc (copy)/bad\\file.txt",
              "invalid file\n",
            );

            const detected = EvidenceTransfer.threadOutsideWrites({
              home,
              ownEnvironments: [],
              items: itemsOf(
                ...validFolders.map((folder) => ({
                  type: "file_change" as const,
                  fileName: `${home}/.xwing/evidence/projects/${folder}/notes.md`,
                })),
                {
                  type: "file_change",
                  fileName: `${home}/.xwing/evidence/projects/weavewing/back\\slash/notes.md`,
                },
              ),
            });

            const packed = yield* evidence.pack(detected.evidenceFolders);

            assert.isNotNull(packed.path);
            assert.strictEqual(packed.files, validFolders.length);
            assert.deepStrictEqual(packed.skipped, [
              "xwing/projects/weavewing/back\\slash/ (path contains backslash)",
              "projects/weavewing/pc (copy)/bad\\file.txt (path contains backslash)",
            ]);

            // The receiver accepts the packed archive without rejecting it as unsafe.
            const staged = yield* evidence.stage(packed.path);
            assert.strictEqual(staged.entries.length + staged.skipped.length, validFolders.length);
          }),
        ),
    );

    it.effect("round-trips a folder name that starts with a byte order mark", () =>
      withHome(({ home, evidence, write }) =>
        Effect.gen(function* () {
          const folder = "\uFEFFweavewing/bom";
          yield* write(`.xwing/evidence/projects/${folder}/notes.md`, "bom\n");
          const detected = EvidenceTransfer.threadOutsideWrites({
            home,
            ownEnvironments: [],
            items: itemsOf({
              type: "file_change",
              fileName: `${home}/.xwing/evidence/projects/${folder}/notes.md`,
            }),
          });
          const packed = yield* evidence.pack(detected.evidenceFolders);
          assert.isNotNull(packed.path);
          assert.strictEqual(packed.files, 1);
          const staged = yield* evidence.stage(packed.path);
          // Same home on both ends, so the exact name already exists and stages as skipped.
          assert.deepStrictEqual(
            [...staged.entries.map((entry) => entry.segments.join("/")), ...staged.skipped],
            ["projects/\uFEFFweavewing/bom/notes.md"],
          );
        }),
      ),
    );

    it.effect(
      "carries files up to the file limit, stops walking early, and reports what stayed behind",
      () => {
        const readDirectories: Array<string> = [];
        const lstatCalls: Array<string> = [];
        return withHome(
          ({ home, evidence, write }) =>
            Effect.gen(function* () {
              const fileSystem = yield* FileSystem.FileSystem;
              const path = yield* Path.Path;
              const firstSubdir = path.join(
                home,
                ".xwing",
                "evidence",
                "projects",
                "weavewing",
                "many",
                "a",
              );
              yield* fileSystem.makeDirectory(firstSubdir, { recursive: true });
              const extraFiles = 5;
              yield* Effect.forEach(
                Array.from({ length: FEW_FILES + extraFiles }, (_, index) => index),
                (index) =>
                  fileSystem.writeFileString(
                    path.join(firstSubdir, `${String(index).padStart(5, "0")}.log`),
                    "",
                  ),
                { concurrency: 64 },
              );
              yield* write(
                ".xwing/evidence/projects/weavewing/many/z/never-visited.log",
                "too far\n",
              );
              yield* write(".xwing/evidence/projects/weavewing/second/after.log", "after\n");

              const packed = yield* evidence.pack([
                "xwing/projects/weavewing/many",
                "xwing/projects/weavewing/second",
              ]);

              assert.isNotNull(packed.path);
              assert.strictEqual(packed.files, FEW_FILES);
              assert.deepStrictEqual(packed.skipped, [
                `xwing/projects/weavewing/many/ (remainder over the ${FEW_FILES}-file limit)`,
                `xwing/projects/weavewing/second/ (over the ${FEW_FILES}-file limit)`,
              ]);
              assert.isFalse(
                readDirectories.some((directory) => directory.endsWith("/weavewing/many/z")),
              );
              assert.isFalse(
                lstatCalls.some((file) => file.endsWith("/weavewing/many/a/00024.log")),
              );
            }),
          (real) => ({
            ...real,
            readDirectory: (directory, options) => {
              readDirectories.push(directory);
              return real.readDirectory(directory, options);
            },
            lstat: (file) => {
              lstatCalls.push(file);
              return real.lstat(file);
            },
          }),
          FEW_FILES,
        );
      },
    );

    it.effect(
      "filters overlong archive paths before counting files toward the archive file limit",
      () => {
        const deepDirSegment = "d".repeat(220);
        const deepDepth = 20;
        const deepSegments = Array.from({ length: deepDepth }, (_, index) =>
          index === 0 ? "a" : deepDirSegment,
        );
        return withHome(
          ({ home, evidence }) =>
            Effect.gen(function* () {
              const fileSystem = yield* FileSystem.FileSystem;
              const path = yield* Path.Path;
              const folder = path.join(
                home,
                ".xwing",
                "evidence",
                "projects",
                "weavewing",
                "filtered-first",
                "b",
              );
              yield* fileSystem.makeDirectory(folder, { recursive: true });
              yield* Effect.forEach(
                Array.from({ length: FEW_FILES }, (_, index) => index),
                (index) =>
                  fileSystem.writeFileString(
                    path.join(folder, `${String(index).padStart(5, "0")}.log`),
                    "",
                  ),
                { concurrency: 64 },
              );

              const packed = yield* evidence.pack(["xwing/projects/weavewing/filtered-first"]);

              assert.strictEqual(packed.files, FEW_FILES);
              assert.deepStrictEqual(packed.skipped, []);
              assert.strictEqual(packed.filtered.length, 1);
              assert.include(packed.filtered[0]!, "(path too long)");
            }),
          (real) => {
            const marker = "/.xwing/evidence/projects/weavewing/filtered-first";
            return {
              ...real,
              readDirectory: (directory, options) => {
                const index = directory.indexOf(marker);
                if (index === -1) return real.readDirectory(directory, options);
                const suffix = directory.slice(index + marker.length);
                if (suffix === "") {
                  return real
                    .readDirectory(directory, options)
                    .pipe(Effect.map((entries) => ["a", ...entries]));
                }
                const parts = suffix.slice(1).split("/");
                if (parts[0] !== "a") return real.readDirectory(directory, options);
                if (parts.length < deepSegments.length) {
                  return Effect.succeed([deepSegments[parts.length]!]);
                }
                return Effect.succeed(["deep.log"]);
              },
              lstat: (file) => {
                const index = file.indexOf(marker);
                if (index === -1) return real.lstat(file);
                const suffix = file.slice(index + marker.length);
                if (!suffix.startsWith("/a")) return real.lstat(file);
                const parts = suffix.slice(1).split("/");
                const rootDir = file.slice(0, index + marker.length);
                return parts.length <= deepSegments.length
                  ? real.lstat(rootDir)
                  : real.lstat(`${rootDir}/b/00000.log`);
              },
            };
          },
          FEW_FILES,
        );
      },
    );
  });

  describe("stage and publish", () => {
    it.effect("writes new files and keeps every file that already exists", () =>
      withHome(({ home, evidence, writeArchive, write }) =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          yield* write(".xwing/evidence/projects/weavewing/pc/README.md", "mine\n");
          const archive = yield* writeArchive(
            archiveOf([
              ["xwing/projects/weavewing/pc/README.md", "theirs\n"],
              ["xwing/projects/weavewing/pc/logs/gate.log", "green\n"],
            ]),
          );

          const merged = yield* merge(evidence, archive);

          assert.deepStrictEqual(merged, {
            merged: 1,
            skipped: ["projects/weavewing/pc/README.md"],
          });
          const pc = path.join(home, ".xwing", "evidence", "projects", "weavewing", "pc");
          assert.strictEqual(
            yield* fileSystem.readFileString(path.join(pc, "README.md")),
            "mine\n",
          );
          assert.strictEqual(
            yield* fileSystem.readFileString(path.join(pc, "logs", "gate.log")),
            "green\n",
          );
          assert.deepStrictEqual(yield* fileSystem.readDirectory(path.join(pc, "logs")), [
            "gate.log",
          ]);
        }),
      ),
    );

    it.effect("keeps a file that appeared after the archive was checked", () =>
      withHome(({ home, evidence, writeArchive, write }) =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          yield* write(".xwing/evidence/projects/weavewing/pc/first.md", "first\n");
          const staged = yield* evidence.stage(
            yield* writeArchive(archiveOf([["xwing/projects/weavewing/pc/README.md", "theirs\n"]])),
          );
          yield* write(".xwing/evidence/projects/weavewing/pc/README.md", "mine\n");

          const published = yield* evidence.publish(staged);

          assert.deepStrictEqual(published, {
            merged: 0,
            skipped: ["projects/weavewing/pc/README.md"],
          });
          const pc = path.join(home, ".xwing", "evidence", "projects", "weavewing", "pc");
          assert.strictEqual(
            yield* fileSystem.readFileString(path.join(pc, "README.md")),
            "mine\n",
          );
        }),
      ),
    );

    it.effect("merges an archive framed with the Weave magic as well as the older T3 one", () =>
      withHome(({ home, evidence, writeArchive }) =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const archive = yield* writeArchive(
            archiveOf([["xwing/projects/weavewing/pc/notes.md", "weave\n"]], "WEAVEEVIDENCE2\n"),
          );

          const merged = yield* merge(evidence, archive);

          assert.deepStrictEqual(merged, { merged: 1, skipped: [] });
          assert.strictEqual(
            yield* fileSystem.readFileString(
              path.join(home, ".xwing", "evidence", "projects", "weavewing", "pc", "notes.md"),
            ),
            "weave\n",
          );
        }),
      ),
    );

    it.effect.each([
      ["a parent segment", "xwing/projects/weavewing/../../escaped.txt"],
      ["an absolute path", "/tmp/escaped.txt"],
      ["a bare file name", "escaped.txt"],
      ["a repository's internals", "xwing/projects/weavewing/pc/.git/hooks/post-checkout"],
      ["dev fixtures in any case", "xwing/projects/weavewing/pc/.Weave/secrets/key.bin"],
      ["older dev fixtures in any case", "xwing/projects/weavewing/pc/.T3/secrets/key.bin"],
    ] as const)("refuses an archive naming %s before writing anything", ([, entry]) =>
      withHome(({ home, evidence, writeArchive }) =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const archive = yield* writeArchive(
            archiveOf([
              ["xwing/projects/weavewing/pc/first.md", "written only if every entry is safe\n"],
              [entry, "outside\n"],
            ]),
          );

          const error = yield* evidence.stage(archive).pipe(Effect.flip);

          assert.strictEqual(error._tag, "EvidenceArchiveError");
          assert.isFalse(yield* fileSystem.exists(path.join(home, ".xwing", "evidence")));
          assert.isFalse(yield* fileSystem.exists(path.join(home, "escaped.txt")));
        }),
      ),
    );

    it.effect("publishes a file whose name is as long as a file system allows", () =>
      withHome(({ home, evidence, writeArchive }) =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const name = `${"n".repeat(251)}.log`;
          const archive = yield* writeArchive(
            archiveOf([[`xwing/projects/weavewing/pc/${name}`, "long\n"]]),
          );

          const merged = yield* merge(evidence, archive);

          assert.strictEqual(merged.merged, 1);
          assert.strictEqual(
            yield* fileSystem.readFileString(
              path.join(home, ".xwing", "evidence", "projects", "weavewing", "pc", name),
            ),
            "long\n",
          );
        }),
      ),
    );

    it.effect("refuses an archive naming a file longer than a file system allows", () =>
      withHome(({ home, evidence, writeArchive }) =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const archive = yield* writeArchive(
            archiveOf([[`xwing/projects/weavewing/pc/${"n".repeat(256)}`, "too long\n"]]),
          );

          const error = yield* evidence.stage(archive).pipe(Effect.flip);

          assert.strictEqual(error._tag, "EvidenceArchiveError");
          assert.isFalse(yield* fileSystem.exists(path.join(home, ".xwing", "evidence")));
        }),
      ),
    );

    it.effect("refuses an archive over the file limit while reading its headers", () =>
      withHome(
        ({ home, evidence, writeArchive }) =>
          Effect.gen(function* () {
            const fileSystem = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const archive = yield* writeArchive(
              archiveOf(
                Array.from(
                  { length: FEW_FILES + 1 },
                  (_, index) => [`xwing/projects/weavewing/many/${index}.log`, ""] as const,
                ),
              ),
            );

            const error = yield* evidence.stage(archive).pipe(Effect.flip);

            assert.strictEqual(
              error._tag === "EvidenceArchiveError" && error.reason,
              "too-many-files",
            );
            assert.isFalse(yield* fileSystem.exists(path.join(home, ".xwing", "evidence")));
          }),
        undefined,
        FEW_FILES,
      ),
    );

    it.effect("carries 10,000 files where nothing lowers the limit", () =>
      Effect.map(EvidenceTransfer.EvidenceArchiveMaxFiles, (files) =>
        assert.strictEqual(files, 10_000),
      ),
    );

    it.effect("skips secret-like files and app builds a sender included", () =>
      withHome(({ home, evidence, writeArchive }) =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const archive = yield* writeArchive(
            archiveOf([
              ["xwing/projects/weavewing/pc/.env", "TOKEN=x\n"],
              ["xwing/projects/weavewing/pc/Weavewing.app/Contents/Info.plist", "signed\n"],
              ["xwing/projects/weavewing/pc/state.sqlite", "rows\n"],
              ["xwing/projects/weavewing/pc/notes.md", "notes\n"],
            ]),
          );

          const staged = yield* evidence.stage(archive);
          const merged = yield* evidence.publish(staged);

          assert.strictEqual(merged.merged, 1);
          assert.deepStrictEqual(staged.filtered, [
            "projects/weavewing/pc/.env (secret-like file)",
            "projects/weavewing/pc/Weavewing.app/Contents/Info.plist (app build)",
            "projects/weavewing/pc/state.sqlite (database copy or app build)",
          ]);
          assert.deepStrictEqual(
            yield* fileSystem.readDirectory(
              path.join(home, ".xwing", "evidence", "projects", "weavewing", "pc"),
            ),
            ["notes.md"],
          );
        }),
      ),
    );

    it.effect("fails, and claims no file, when a folder changes while files are copied", () =>
      withHome(
        ({ home, evidence, writeArchive }) =>
          Effect.gen(function* () {
            const fileSystem = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const archive = yield* writeArchive(
              archiveOf([["xwing/projects/weavewing/pc/notes.md", "notes\n"]]),
            );
            const staged = yield* evidence.stage(archive);

            const error = yield* evidence.publish(staged).pipe(Effect.flip);

            assert.strictEqual(
              error._tag === "EvidenceArchiveError" && error.reason,
              "folder-changed",
            );
            assert.deepStrictEqual(yield* fileSystem.readDirectory(path.join(home, "outside")), []);
          }),
        // The folder is swapped for a symlink just as its file is about to be written.
        (real) => ({
          ...real,
          open: (file, options) =>
            (file.includes(".weave-partial-")
              ? Effect.gen(function* () {
                  const folder = file.slice(0, file.lastIndexOf("/"));
                  const outside = `${folder.slice(0, folder.lastIndexOf("/.xwing/"))}/outside`;
                  yield* real.makeDirectory(outside, { recursive: true });
                  yield* real.remove(folder, { recursive: true });
                  yield* real.symlink(outside, folder);
                })
              : Effect.void
            ).pipe(Effect.andThen(real.open(file, options))),
        }),
      ),
    );

    it.effect("never leaves a partly written file when publishing stops", () =>
      withHome(({ home, evidence, writeArchive }) =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const archive = yield* writeArchive(
            archiveOf([["xwing/projects/weavewing/pc/recording.log", "x".repeat(4096)]]),
          );
          const staged = yield* evidence.stage(archive);
          // The staged archive loses its tail, as when a disk fills or a process dies mid-copy.
          yield* fileSystem.truncate(archive, 1024);

          const exit = yield* evidence.publish(staged).pipe(Effect.exit);

          assert.isTrue(Exit.isFailure(exit));
          assert.deepStrictEqual(
            yield* fileSystem.readDirectory(
              path.join(home, ".xwing", "evidence", "projects", "weavewing", "pc"),
            ),
            [],
          );
        }),
      ),
    );

    it.effect("refuses to write through a symlinked folder that leaves the evidence folder", () =>
      withHome(({ home, evidence, writeArchive }) =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const outside = path.join(home, "outside");
          yield* fileSystem.makeDirectory(outside);
          yield* fileSystem.makeDirectory(
            path.join(home, ".xwing", "evidence", "projects", "weavewing"),
            {
              recursive: true,
            },
          );
          yield* fileSystem.symlink(
            outside,
            path.join(home, ".xwing", "evidence", "projects", "weavewing", "pc"),
          );
          const archive = yield* writeArchive(
            archiveOf([["xwing/projects/weavewing/pc/notes.md", "x\n"]]),
          );

          const error = yield* evidence.stage(archive).pipe(Effect.flip);

          assert.strictEqual(error._tag, "EvidenceArchiveError");
          assert.deepStrictEqual(yield* fileSystem.readDirectory(outside), []);
        }),
      ),
    );

    it("discovers consolidated ~/.xwing/evidence project, nested run, root file, env, and .evidence alias folders and ignores legacy ~/evidence", () => {
      const found = EvidenceTransfer.threadOutsideWrites({
        home: "/Users/me",
        ownEnvironments: ["2247"],
        items: itemsOf(
          {
            type: "command_execution",
            input: "pnpm test 2>&1 | tee ~/.xwing/evidence/projects/weavewing/pc/gate.log",
          },
          {
            type: "command_execution",
            input:
              "tee ~/.xwing/evidence/projects/weavewing/sparkwing/runs/release/run-42/release.json",
          },
          {
            type: "file_change",
            fileName: "/Users/me/.xwing/evidence/projects/sparkwing/LEAD-RUNBOOK.md",
          },
          {
            type: "file_change",
            fileName: "/Users/me/.xwing/evidence/envs/5afaefd687a0ce54/report.md",
          },
          {
            type: "command_execution",
            input: "tee ~/.xwing/envs/2247/.evidence/summary.md",
          },
          {
            type: "command_execution",
            input: "echo legacy > ~/evidence/sparkwing/old-run/notes.md",
          },
        ),
      });
      assert.deepStrictEqual(found, {
        evidenceFolders: [
          "xwing/env-link/2247",
          "xwing/envs/5afaefd687a0ce54",
          "xwing/projects/sparkwing/LEAD-RUNBOOK.md",
          "xwing/projects/weavewing/pc",
          "xwing/projects/weavewing/sparkwing/runs/release/run-42",
        ],
        otherEnvironments: [],
      });
    });

    it.effect(
      "packs, stages, and publishes consolidated project scopes, root files, and numbered .evidence aliases without copying sibling runs",
      () =>
        withHome(({ home, evidence, write }) =>
          Effect.gen(function* () {
            const fileSystem = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            yield* write(
              ".xwing/evidence/projects/weavewing/sparkwing/runs/release/run-42/release.json",
              "{}\n",
            );
            yield* write(
              ".xwing/evidence/projects/weavewing/sparkwing/runs/release/run-41/other.json",
              "sibling\n",
            );
            yield* write(".xwing/evidence/projects/sparkwing/LEAD-RUNBOOK.md", "runbook\n");
            yield* write(".xwing/evidence/projects/sparkwing/unrelated/keep-out.txt", "nope\n");
            yield* write(".xwing/evidence/envs/5afaefd687a0ce54/summary.md", "ok\n");
            yield* fileSystem.makeDirectory(path.join(home, ".xwing", "envs", "2247"), {
              recursive: true,
            });
            yield* fileSystem.symlink(
              path.join(home, ".xwing", "evidence", "envs", "5afaefd687a0ce54"),
              path.join(home, ".xwing", "envs", "2247", ".evidence"),
            );

            const packed = yield* evidence.pack([
              "xwing/projects/weavewing/sparkwing/runs/release/run-42",
              "xwing/projects/sparkwing/LEAD-RUNBOOK.md",
              "xwing/env-link/2247",
            ]);
            assert.isNotNull(packed.path);
            assert.strictEqual(packed.files, 3);

            // Destination machine with empty home receives every file under ~/.xwing/evidence.
            const destHome = path.join(path.dirname(home), "dest-home");
            yield* fileSystem.makeDirectory(destHome);
            const destEvidence = yield* EvidenceTransfer.EvidenceTransfer.pipe(
              Effect.provide(
                EvidenceTransfer.layer.pipe(
                  Layer.provide(Layer.succeed(HostProcess.HomeDirectory, destHome)),
                ),
              ),
            );

            const published = yield* merge(destEvidence, packed.path!);
            assert.strictEqual(published.merged, 3);
            assert.strictEqual(
              yield* fileSystem.readFileString(
                path.join(
                  destHome,
                  ".xwing",
                  "evidence",
                  "projects",
                  "weavewing",
                  "sparkwing",
                  "runs",
                  "release",
                  "run-42",
                  "release.json",
                ),
              ),
              "{}\n",
            );
            assert.strictEqual(
              yield* fileSystem.readFileString(
                path.join(
                  destHome,
                  ".xwing",
                  "evidence",
                  "projects",
                  "sparkwing",
                  "LEAD-RUNBOOK.md",
                ),
              ),
              "runbook\n",
            );
            assert.strictEqual(
              yield* fileSystem.readFileString(
                path.join(destHome, ".xwing", "evidence", "envs", "5afaefd687a0ce54", "summary.md"),
              ),
              "ok\n",
            );
            // Sibling run and unrelated project subdir were never copied.
            assert.isFalse(
              yield* fileSystem.exists(
                path.join(
                  destHome,
                  ".xwing",
                  "evidence",
                  "projects",
                  "weavewing",
                  "sparkwing",
                  "runs",
                  "release",
                  "run-41",
                ),
              ),
            );
            assert.isFalse(
              yield* fileSystem.exists(
                path.join(destHome, ".xwing", "evidence", "projects", "sparkwing", "unrelated"),
              ),
            );
          }),
        ),
    );

    it.effect(
      "refuses symlinked ~/.xwing/evidence roots on stage and root swaps before publish",
      () =>
        withHome(({ home, evidence, writeArchive }) =>
          Effect.gen(function* () {
            const fileSystem = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const outside = path.join(path.dirname(home), "outside-root");
            yield* fileSystem.makeDirectory(outside, { recursive: true });
            yield* fileSystem.makeDirectory(path.join(home, ".xwing"), { recursive: true });
            yield* fileSystem.symlink(outside, path.join(home, ".xwing", "evidence"));
            const archive = yield* writeArchive(
              archiveOf([["xwing/projects/weavewing/pc/notes.md", "escape\n"]]),
            );
            const stageErr = yield* evidence.stage(archive).pipe(Effect.flip);
            assert.strictEqual(stageErr._tag, "EvidenceArchiveError");
            assert.strictEqual(stageErr.reason, "unsafe-path");

            // Remove bad symlink, stage cleanly, then swap root to a symlink before publish.
            yield* fileSystem.remove(path.join(home, ".xwing", "evidence"));
            const staged = yield* evidence.stage(archive);
            yield* fileSystem.symlink(outside, path.join(home, ".xwing", "evidence"));
            const pubErr = yield* evidence.publish(staged).pipe(Effect.flip);
            assert.strictEqual(pubErr._tag, "EvidenceArchiveError");
            assert.strictEqual(pubErr.reason, "folder-changed");
            assert.deepStrictEqual(yield* fileSystem.readDirectory(outside), []);
          }),
        ),
    );

    it.effect(
      "remaps owned env evidence to the destination session ID while keeping unowned envs and projects intact",
      () =>
        withHome(({ home, evidence, write }) =>
          Effect.gen(function* () {
            const fileSystem = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            yield* write(".xwing/evidence/envs/5afaefd687a0ce54/summary.md", "owned env\n");
            yield* write(".xwing/evidence/envs/5afaefd687a0ce54/existing.md", "from source\n");
            yield* write(".xwing/evidence/envs/9999other/report.md", "other env\n");
            yield* write(".xwing/evidence/projects/weavewing/pc/notes.md", "project\n");
            yield* fileSystem.makeDirectory(path.join(home, ".xwing", "envs", "2247"), {
              recursive: true,
            });
            yield* fileSystem.symlink(
              path.join(home, ".xwing", "evidence", "envs", "5afaefd687a0ce54"),
              path.join(home, ".xwing", "envs", "2247", ".evidence"),
            );

            assert.strictEqual(yield* evidence.resolveEnvSessionId("2247"), "5afaefd687a0ce54");
            assert.isNull(yield* evidence.resolveEnvSessionId("missing-env"));

            const packed = yield* evidence.pack([
              "xwing/env-link/2247",
              "xwing/envs/9999other",
              "xwing/projects/weavewing/pc",
            ]);
            assert.isNotNull(packed.path);
            assert.strictEqual(packed.files, 4);

            const destHome = path.join(path.dirname(home), "dest-remap-home");
            yield* fileSystem.makeDirectory(
              path.join(destHome, ".xwing", "evidence", "envs", "dest111122223333"),
              { recursive: true },
            );
            yield* fileSystem.writeFileString(
              path.join(destHome, ".xwing", "evidence", "envs", "dest111122223333", "existing.md"),
              "already here\n",
            );
            const destEvidence = yield* EvidenceTransfer.EvidenceTransfer.pipe(
              Effect.provide(
                EvidenceTransfer.layer.pipe(
                  Layer.provide(Layer.succeed(HostProcess.HomeDirectory, destHome)),
                ),
              ),
            );

            const staged = yield* destEvidence.stage(packed.path, {
              envIdRemap: new Map([["5afaefd687a0ce54", "dest111122223333"]]),
            });
            const published = yield* destEvidence.publish(staged);

            assert.strictEqual(published.merged, 3);
            assert.deepStrictEqual(published.skipped, ["envs/dest111122223333/existing.md"]);
            assert.strictEqual(
              yield* fileSystem.readFileString(
                path.join(destHome, ".xwing", "evidence", "envs", "dest111122223333", "summary.md"),
              ),
              "owned env\n",
            );
            assert.strictEqual(
              yield* fileSystem.readFileString(
                path.join(
                  destHome,
                  ".xwing",
                  "evidence",
                  "envs",
                  "dest111122223333",
                  "existing.md",
                ),
              ),
              "already here\n",
            );
            assert.isFalse(
              yield* fileSystem.exists(
                path.join(destHome, ".xwing", "evidence", "envs", "5afaefd687a0ce54"),
              ),
            );
            assert.strictEqual(
              yield* fileSystem.readFileString(
                path.join(destHome, ".xwing", "evidence", "envs", "9999other", "report.md"),
              ),
              "other env\n",
            );
            assert.strictEqual(
              yield* fileSystem.readFileString(
                path.join(
                  destHome,
                  ".xwing",
                  "evidence",
                  "projects",
                  "weavewing",
                  "pc",
                  "notes.md",
                ),
              ),
              "project\n",
            );

            const badRemap = yield* destEvidence
              .stage(packed.path, { envIdRemap: new Map([["5afaefd687a0ce54", "../escape"]]) })
              .pipe(Effect.flip);
            assert.strictEqual(badRemap._tag, "EvidenceArchiveError");
            assert.strictEqual(badRemap.reason, "unsafe-path");
          }),
        ),
    );
  });

  describe("scratch transfer", () => {
    it.effect(
      "packs, filters, stages, and publishes real env .scratch directories without overwriting",
      () =>
        withHome(({ home, evidence, write }) =>
          Effect.gen(function* () {
            const fileSystem = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const sourceEnv = path.join(home, ".xwing", "envs", "2247");
            const destEnv = path.join(home, ".xwing", "envs", "2248");
            yield* write(".xwing/envs/2247/.scratch/probe.py", "print('ok')\n");
            yield* write(".xwing/envs/2247/.scratch/sub/existing.txt", "from source\n");
            yield* write(".xwing/envs/2247/.scratch/.env", "SECRET=1\n");
            yield* write(".xwing/envs/2247/.scratch/state.sqlite", "db\n");
            yield* write(".xwing/envs/2247/.scratch/Build.app/Info.plist", "app\n");
            yield* write(".xwing/envs/2247/.scratch/.git/config", "[core]\n");
            yield* write(".ssh/id_ed25519", "private\n");
            yield* fileSystem.link(
              path.join(home, ".ssh", "id_ed25519"),
              path.join(sourceEnv, ".scratch", "linked.txt"),
            );
            yield* fileSystem.symlink(
              path.join(home, ".ssh"),
              path.join(sourceEnv, ".scratch", "ssh-link"),
            );

            const packed = yield* evidence.packScratch(sourceEnv);
            assert.isNotNull(packed.path);
            assert.strictEqual(packed.files, 2);
            assert.include(packed.filtered, ".env (secret-like file)");
            assert.include(packed.filtered, "state.sqlite (database copy or app build)");
            assert.include(packed.filtered, "Build.app/ (app build)");
            assert.include(packed.filtered, "linked.txt (hard link)");

            // Cross-type magic check: scratch archive must not stage as evidence.
            const wrongType = yield* evidence.stage(packed.path).pipe(Effect.flip);
            assert.strictEqual(wrongType._tag, "EvidenceArchiveError");
            assert.strictEqual(wrongType.reason, "malformed");

            yield* fileSystem.makeDirectory(path.join(destEnv, ".scratch", "sub"), {
              recursive: true,
            });
            yield* fileSystem.writeFileString(
              path.join(destEnv, ".scratch", "sub", "existing.txt"),
              "keep local\n",
            );
            const staged = yield* evidence.stageScratch(packed.path, destEnv);
            const published = yield* evidence.publishScratch(staged);

            assert.strictEqual(published.merged, 1);
            assert.deepStrictEqual(published.skipped, ["sub/existing.txt"]);
            assert.strictEqual(
              yield* fileSystem.readFileString(path.join(destEnv, ".scratch", "probe.py")),
              "print('ok')\n",
            );
            assert.strictEqual(
              yield* fileSystem.readFileString(
                path.join(destEnv, ".scratch", "sub", "existing.txt"),
              ),
              "keep local\n",
            );
            assert.isFalse(yield* fileSystem.exists(path.join(destEnv, ".scratch", "ssh-link")));
          }),
        ),
    );

    it.effect("refuses symlinked .scratch on pack, stage, and publish root swap", () =>
      withHome(({ home, evidence, write }) =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const outside = path.join(path.dirname(home), "outside-scratch");
          yield* fileSystem.makeDirectory(outside, { recursive: true });
          const sourceEnv = path.join(home, ".xwing", "envs", "2250");
          const symlinkEnv = path.join(home, ".xwing", "envs", "2251");
          const destEnv = path.join(home, ".xwing", "envs", "2252");
          yield* write(".xwing/envs/2250/.scratch/note.txt", "safe\n");
          yield* fileSystem.makeDirectory(symlinkEnv, { recursive: true });
          yield* fileSystem.symlink(outside, path.join(symlinkEnv, ".scratch"));

          const refusedPack = yield* evidence.packScratch(symlinkEnv);
          assert.isNull(refusedPack.path);
          assert.deepStrictEqual(refusedPack.skipped, [".scratch/ (not a real directory)"]);

          const packed = yield* evidence.packScratch(sourceEnv);
          assert.isNotNull(packed.path);

          yield* fileSystem.makeDirectory(destEnv, { recursive: true });
          yield* fileSystem.symlink(outside, path.join(destEnv, ".scratch"));
          const stageErr = yield* evidence.stageScratch(packed.path, destEnv).pipe(Effect.flip);
          assert.strictEqual(stageErr._tag, "EvidenceArchiveError");
          assert.strictEqual(stageErr.reason, "unsafe-path");

          // Remove symlink, stage cleanly, then swap .scratch to symlink before publish.
          yield* fileSystem.remove(path.join(destEnv, ".scratch"));
          const staged = yield* evidence.stageScratch(packed.path, destEnv);
          yield* fileSystem.symlink(outside, path.join(destEnv, ".scratch"));
          const pubErr = yield* evidence.publishScratch(staged).pipe(Effect.flip);
          assert.strictEqual(pubErr._tag, "EvidenceArchiveError");
          assert.strictEqual(pubErr.reason, "folder-changed");
          assert.deepStrictEqual(yield* fileSystem.readDirectory(outside), []);
        }),
      ),
    );
  });
});
