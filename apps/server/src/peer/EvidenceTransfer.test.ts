import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { type OrchestrationV2ProjectedTurnItem, ThreadId, TurnItemId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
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
const archiveOf = (entries: ReadonlyArray<readonly [string, string]>) => {
  const encoder = new TextEncoder();
  const parts: Array<Uint8Array> = [encoder.encode("T3EVIDENCE1\n")];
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

/** A home folder of its own, with the service reading `~/evidence` there. */
const withHome = <A, E>(
  body: (fixture: Fixture) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>,
  fileSystemFor?: (real: FileSystem.FileSystem) => FileSystem.FileSystem,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fileSystem.realPath(
      yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-evidence-" }),
    );
    const home = path.join(root, "home");
    yield* fileSystem.makeDirectory(home);
    const evidence = yield* EvidenceTransfer.EvidenceTransfer.pipe(
      Effect.provide(
        EvidenceTransfer.layer.pipe(
          Layer.provide(Layer.succeed(HostProcess.HomeDirectory, home)),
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
            input: "pnpm test 2>&1 | tee ~/evidence/weavewing/pc/gate.log",
          },
          { type: "command_execution", input: 'mkdir -p "$HOME/evidence/weavewing/mobile-parity"' },
          {
            type: "command_execution",
            input: "echo ok > ${HOME}/evidence/weavewing/redirected/out.log",
          },
          {
            type: "command_execution",
            input: "cp ~/evidence/weavewing/read-from/a.png ~/evidence/weavewing/copied-to/",
          },
          { type: "file_change", fileName: "/Users/me/evidence/sparkwing/release/notes.md" },
          { type: "command_execution", input: "cat ~/evidence/weavewing/only-read/README.md" },
          { type: "command_execution", input: "rg TODO ~/evidence/weavewing/only-searched" },
          { type: "command_execution", input: "tee ~/evidence/weavewing/../../.ssh/id_rsa" },
          { type: "file_change", fileName: "/Users/me/.xwing/envs/2064/weavewing/a.ts" },
          { type: "file_change", fileName: "/Users/me/.xwing/envs/2112/weavewing/b.ts" },
          { type: "command_execution", input: "cat /Users/me/.xwing/envs/2090/weavewing/c.ts" },
          { type: "command_execution", input: "mkdir -p /tmp/evidence/other/work" },
          {
            type: "command_execution",
            input: 'echo ok > "$HOME/evidence/weavewing/double-quoted/gate log.txt"',
          },
          {
            type: "command_execution",
            input: "pnpm lint | tee ~/evidence/weavewing/escaped\\ space/lint\\ log.txt",
          },
          {
            type: "command_execution",
            input: "cp report.md '/Users/me/evidence/weavewing/single quoted/'",
          },
          {
            type: "command_execution",
            input: "python3 -c \"open('/Users/me/evidence/weavewing/scripted/out.txt', 'w')\"",
          },
          {
            type: "command_execution",
            input: "cat > ~/evidence/weavewing/heredoc/notes.md <<'EOF'\nnotes\nEOF",
          },
          {
            type: "command_execution",
            input: `cat > "$HOME/evidence/weavewing/gate logs/out.txt" <<'EOF'\nok\nEOF`,
          },
          {
            type: "command_execution",
            input: `python3 -c "open('/Users/me/evidence/weavewing/scripted logs/out.txt', 'w')"`,
          },
        ),
      });
      assert.deepStrictEqual(found, {
        evidenceFolders: [
          "sparkwing/release",
          "weavewing/copied-to",
          "weavewing/double-quoted",
          "weavewing/escaped space",
          "weavewing/gate logs",
          "weavewing/heredoc",
          "weavewing/mobile-parity",
          "weavewing/pc",
          "weavewing/redirected",
          "weavewing/scripted",
          "weavewing/scripted logs",
          "weavewing/single quoted",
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
            input: `bash -c 'echo "Hold ~/evidence/weavewing/${paragraph}"'`,
          },
          {
            type: "command_execution",
            input: `bash -c 'echo "See ~/evidence/weavewing/${"é".repeat(128)}/out.log"'`,
          },
          {
            type: "command_execution",
            input: `bash -c 'echo "See ~/evidence/weavewing/two  spaces/out.log"'`,
          },
          {
            type: "command_execution",
            input: `bash -c 'echo "See ~/evidence/weavewing/notes, updated."'`,
          },
          {
            type: "command_execution",
            input: `bash -c 'echo "See ~/evidence/weavewing/pc (copy)"'`,
          },
          {
            type: "command_execution",
            input: `bash -c 'echo "See ~/evidence/weavewing/pc; next"'`,
          },
          {
            type: "command_execution",
            input: `bash -c 'echo "See ~/evidence/weavewing/pc?"'`,
          },
          {
            type: "command_execution",
            input: `bash -c 'cp ~/evidence/weavewing/trailing /tmp/out'`,
          },
          {
            type: "command_execution",
            input: `python3 -c "open('/Users/me/evidence/weavewing/${maxLengthName}/out.txt', 'w')"`,
          },
          {
            type: "command_execution",
            input: `python3 -c "open('/Users/me/evidence/weavewing/v1.2/out.txt', 'w')"`,
          },
        ),
      });
      assert.deepStrictEqual(found.evidenceFolders, [
        `weavewing/${maxLengthName}`,
        "weavewing/v1.2",
      ]);
    });

    it("keeps confirmed file changes and parsed write targets with punctuation or repeated spaces, while rejecting segments over 255 bytes", () => {
      const found = EvidenceTransfer.threadOutsideWrites({
        home: "/Users/me",
        ownEnvironments: [],
        items: itemsOf(
          { type: "file_change", fileName: "/Users/me/evidence/weavewing/pc (copy)/notes.md" },
          { type: "file_change", fileName: "/Users/me/evidence/weavewing/two  spaces/notes.md" },
          {
            type: "command_execution",
            input: 'mkdir -p "$HOME/evidence/weavewing/v1.2. notes"',
          },
          {
            type: "command_execution",
            input: "echo ok > '/Users/me/evidence/weavewing/release./out.log'",
          },
          {
            type: "file_change",
            fileName: `/Users/me/evidence/weavewing/${"a".repeat(256)}/out.log`,
          },
          {
            type: "command_execution",
            input: `mkdir -p "$HOME/evidence/weavewing/${"é".repeat(128)}"`,
          },
        ),
      });
      assert.deepStrictEqual(found.evidenceFolders, [
        "weavewing/pc (copy)",
        "weavewing/release.",
        "weavewing/two  spaces",
        "weavewing/v1.2. notes",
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
          yield* fileSystem.makeDirectory(path.join(home, "evidence", "real"), { recursive: true });
          // `~/evidence/home` leads to the whole home folder, `real/work` to a folder outside.
          yield* fileSystem.symlink(home, path.join(home, "evidence", "home"));
          yield* fileSystem.symlink(
            path.join(home, "projects", "real"),
            path.join(home, "evidence", "real", "work"),
          );

          const packed = yield* packedEntries(evidence, [
            "home/.ssh",
            "home/projects",
            "real/work",
          ]);

          assert.deepStrictEqual(packed.entries, []);
        }),
      ),
    );

    it.effect("leaves out secret-like files and repository internals, and says which", () =>
      withHome(({ evidence, write }) =>
        Effect.gen(function* () {
          yield* write("evidence/weavewing/pc/notes.md", "notes\n");
          for (const name of [
            ".env",
            ".env.local",
            "server.pem",
            "tls.key",
            "id_rsa.pub",
            ".npmrc",
          ]) {
            yield* write(`evidence/weavewing/pc/${name}`, "secret\n");
          }
          yield* write("evidence/weavewing/pc/.git/config", "[core]\n");
          yield* write("evidence/weavewing/pc/.T3/state.json", "{}\n");

          const packed = yield* packedEntries(evidence, ["weavewing/pc"]);

          assert.deepStrictEqual(packed.entries, [["weavewing/pc/notes.md", "notes\n"]]);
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
          yield* write("evidence/weavewing/pc/notes.md", "notes\n");
          yield* fileSystem.link(
            path.join(home, ".ssh", "id_ed25519"),
            path.join(home, "evidence", "weavewing", "pc", "looks-harmless.txt"),
          );

          const packed = yield* packedEntries(evidence, ["weavewing/pc"]);

          assert.deepStrictEqual(packed.entries, [["weavewing/pc/notes.md", "notes\n"]]);
          assert.include(packed.filtered, "weavewing/pc/looks-harmless.txt (hard link)");
        }),
      ),
    );

    it.effect("leaves out a file that changes while it is packed instead of padding it", () =>
      withHome(
        ({ evidence, write }) =>
          Effect.gen(function* () {
            yield* write("evidence/weavewing/pc/stable.log", "stable\n");
            yield* write("evidence/weavewing/pc/shrinks.log", "a log that is being rotated\n");

            const packed = yield* packedEntries(evidence, ["weavewing/pc"]);

            assert.deepStrictEqual(packed.entries, [["weavewing/pc/stable.log", "stable\n"]]);
            assert.include(
              packed.filtered,
              "weavewing/pc/shrinks.log (changed while it was packed)",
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
            yield* write("evidence/weavewing/pc/notes.md", "notes\n");
            yield* fileSystem.makeDirectory(path.join(home, "evidence", "locked"), {
              recursive: true,
            });
            const tooLong = `weavewing/${"a".repeat(260)}`;

            const packed = yield* packedEntries(evidence, [
              tooLong,
              "locked/unreadable",
              "weavewing/pc",
            ]);

            assert.deepStrictEqual(packed.entries, [["weavewing/pc/notes.md", "notes\n"]]);
            assert.deepStrictEqual(packed.skipped, [
              `${tooLong}/ (path too long)`,
              "locked/unreadable/ (permission denied)",
            ]);

            const onlySkipped = yield* evidence.pack([tooLong, "locked/unreadable"]);
            assert.strictEqual(onlySkipped?.path ?? null, null);
            assert.strictEqual(onlySkipped?.files ?? 0, 0);
            assert.deepStrictEqual(onlySkipped?.skipped, [
              `${tooLong}/ (path too long)`,
              "locked/unreadable/ (permission denied)",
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
            yield* write("evidence/weavewing/broken/notes.md", "notes\n");

            const error = yield* evidence.pack(["weavewing/broken"]).pipe(Effect.flip);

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
              yield* write(`evidence/${folder}/notes.md`, `${folder}\n`);
            }
            yield* write("evidence/weavewing/back\\slash/notes.md", "invalid folder\n");
            yield* write("evidence/weavewing/pc (copy)/bad\\file.txt", "invalid file\n");

            const detected = EvidenceTransfer.threadOutsideWrites({
              home,
              ownEnvironments: [],
              items: itemsOf(
                ...validFolders.map((folder) => ({
                  type: "file_change" as const,
                  fileName: `${home}/evidence/${folder}/notes.md`,
                })),
                {
                  type: "file_change",
                  fileName: `${home}/evidence/weavewing/back\\slash/notes.md`,
                },
              ),
            });

            const packed = yield* evidence.pack(detected.evidenceFolders);

            assert.isNotNull(packed.path);
            assert.strictEqual(packed.files, validFolders.length);
            assert.deepStrictEqual(packed.skipped, [
              "weavewing/back\\slash/ (path contains backslash)",
              "weavewing/pc (copy)/bad\\file.txt (path contains backslash)",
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
          yield* write(`evidence/${folder}/notes.md`, "bom\n");
          const detected = EvidenceTransfer.threadOutsideWrites({
            home,
            ownEnvironments: [],
            items: itemsOf({
              type: "file_change",
              fileName: `${home}/evidence/${folder}/notes.md`,
            }),
          });
          const packed = yield* evidence.pack(detected.evidenceFolders);
          assert.isNotNull(packed.path);
          assert.strictEqual(packed.files, 1);
          const staged = yield* evidence.stage(packed.path);
          // Same home on both ends, so the exact name already exists and stages as skipped.
          assert.deepStrictEqual(
            [...staged.entries.map((entry) => entry.segments.join("/")), ...staged.skipped],
            ["\uFEFFweavewing/bom/notes.md"],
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
              const firstSubdir = path.join(home, "evidence", "weavewing", "many", "a");
              yield* fileSystem.makeDirectory(firstSubdir, { recursive: true });
              const extraFiles = 5;
              yield* Effect.forEach(
                Array.from(
                  { length: EvidenceTransfer.EVIDENCE_ARCHIVE_MAX_FILES + extraFiles },
                  (_, index) => index,
                ),
                (index) =>
                  fileSystem.writeFileString(
                    path.join(firstSubdir, `${String(index).padStart(5, "0")}.log`),
                    "",
                  ),
                { concurrency: 64 },
              );
              yield* write("evidence/weavewing/many/z/never-visited.log", "too far\n");
              yield* write("evidence/weavewing/second/after.log", "after\n");

              const packed = yield* evidence.pack(["weavewing/many", "weavewing/second"]);

              assert.isNotNull(packed.path);
              assert.strictEqual(packed.files, EvidenceTransfer.EVIDENCE_ARCHIVE_MAX_FILES);
              assert.deepStrictEqual(packed.skipped, [
                `weavewing/many/ (remainder over the ${EvidenceTransfer.EVIDENCE_ARCHIVE_MAX_FILES}-file limit)`,
                `weavewing/second/ (over the ${EvidenceTransfer.EVIDENCE_ARCHIVE_MAX_FILES}-file limit)`,
              ]);
              assert.isFalse(
                readDirectories.some((directory) => directory.endsWith("/weavewing/many/z")),
              );
              assert.isFalse(
                lstatCalls.some((file) => file.endsWith("/weavewing/many/a/10004.log")),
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
              const folder = path.join(home, "evidence", "weavewing", "filtered-first", "b");
              yield* fileSystem.makeDirectory(folder, { recursive: true });
              yield* Effect.forEach(
                Array.from(
                  { length: EvidenceTransfer.EVIDENCE_ARCHIVE_MAX_FILES },
                  (_, index) => index,
                ),
                (index) =>
                  fileSystem.writeFileString(
                    path.join(folder, `${String(index).padStart(5, "0")}.log`),
                    "",
                  ),
                { concurrency: 64 },
              );

              const packed = yield* evidence.pack(["weavewing/filtered-first"]);

              assert.strictEqual(packed.files, EvidenceTransfer.EVIDENCE_ARCHIVE_MAX_FILES);
              assert.deepStrictEqual(packed.skipped, []);
              assert.strictEqual(packed.filtered.length, 1);
              assert.include(packed.filtered[0]!, "(path too long)");
            }),
          (real) => {
            const marker = "/evidence/weavewing/filtered-first";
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
          yield* write("evidence/weavewing/pc/README.md", "mine\n");
          const archive = yield* writeArchive(
            archiveOf([
              ["weavewing/pc/README.md", "theirs\n"],
              ["weavewing/pc/logs/gate.log", "green\n"],
            ]),
          );

          const merged = yield* merge(evidence, archive);

          assert.deepStrictEqual(merged, { merged: 1, skipped: ["weavewing/pc/README.md"] });
          const pc = path.join(home, "evidence", "weavewing", "pc");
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

    it.effect.each([
      ["a parent segment", "weavewing/../../escaped.txt"],
      ["an absolute path", "/tmp/escaped.txt"],
      ["a bare file name", "escaped.txt"],
      ["a repository's internals", "weavewing/pc/.git/hooks/post-checkout"],
      ["dev fixtures in any case", "weavewing/pc/.T3/secrets/key.bin"],
    ] as const)("refuses an archive naming %s before writing anything", ([, entry]) =>
      withHome(({ home, evidence, writeArchive }) =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const archive = yield* writeArchive(
            archiveOf([
              ["weavewing/pc/first.md", "written only if every entry is safe\n"],
              [entry, "outside\n"],
            ]),
          );

          const error = yield* evidence.stage(archive).pipe(Effect.flip);

          assert.strictEqual(error._tag, "EvidenceArchiveError");
          assert.isFalse(yield* fileSystem.exists(path.join(home, "evidence")));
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
          const archive = yield* writeArchive(archiveOf([[`weavewing/pc/${name}`, "long\n"]]));

          const merged = yield* merge(evidence, archive);

          assert.strictEqual(merged.merged, 1);
          assert.strictEqual(
            yield* fileSystem.readFileString(path.join(home, "evidence", "weavewing", "pc", name)),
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
            archiveOf([[`weavewing/pc/${"n".repeat(256)}`, "too long\n"]]),
          );

          const error = yield* evidence.stage(archive).pipe(Effect.flip);

          assert.strictEqual(error._tag, "EvidenceArchiveError");
          assert.isFalse(yield* fileSystem.exists(path.join(home, "evidence")));
        }),
      ),
    );

    it.effect("refuses an archive over the file limit while reading its headers", () =>
      withHome(({ home, evidence, writeArchive }) =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const archive = yield* writeArchive(
            archiveOf(
              Array.from(
                { length: EvidenceTransfer.EVIDENCE_ARCHIVE_MAX_FILES + 1 },
                (_, index) => [`weavewing/many/${index}.log`, ""] as const,
              ),
            ),
          );

          const error = yield* evidence.stage(archive).pipe(Effect.flip);

          assert.strictEqual(
            error._tag === "EvidenceArchiveError" && error.reason,
            "too-many-files",
          );
          assert.isFalse(yield* fileSystem.exists(path.join(home, "evidence")));
        }),
      ),
    );

    it.effect("skips secret-like files and app builds a sender included", () =>
      withHome(({ home, evidence, writeArchive }) =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const archive = yield* writeArchive(
            archiveOf([
              ["weavewing/pc/.env", "TOKEN=x\n"],
              ["weavewing/pc/Weavewing.app/Contents/Info.plist", "signed\n"],
              ["weavewing/pc/state.sqlite", "rows\n"],
              ["weavewing/pc/notes.md", "notes\n"],
            ]),
          );

          const staged = yield* evidence.stage(archive);
          const merged = yield* evidence.publish(staged);

          assert.strictEqual(merged.merged, 1);
          assert.deepStrictEqual(staged.filtered, [
            "weavewing/pc/.env (secret-like file)",
            "weavewing/pc/Weavewing.app/Contents/Info.plist (app build)",
            "weavewing/pc/state.sqlite (database copy or app build)",
          ]);
          assert.deepStrictEqual(
            yield* fileSystem.readDirectory(path.join(home, "evidence", "weavewing", "pc")),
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
            const archive = yield* writeArchive(archiveOf([["weavewing/pc/notes.md", "notes\n"]]));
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
            (file.includes(".t3-partial-")
              ? Effect.gen(function* () {
                  const folder = file.slice(0, file.lastIndexOf("/"));
                  const outside = `${folder.slice(0, folder.indexOf("/evidence/"))}/outside`;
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
            archiveOf([["weavewing/pc/recording.log", "x".repeat(4096)]]),
          );
          const staged = yield* evidence.stage(archive);
          // The staged archive loses its tail, as when a disk fills or a process dies mid-copy.
          yield* fileSystem.truncate(archive, 1024);

          const exit = yield* evidence.publish(staged).pipe(Effect.exit);

          assert.isTrue(Exit.isFailure(exit));
          assert.deepStrictEqual(
            yield* fileSystem.readDirectory(path.join(home, "evidence", "weavewing", "pc")),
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
          yield* fileSystem.makeDirectory(path.join(home, "evidence", "weavewing"), {
            recursive: true,
          });
          yield* fileSystem.symlink(outside, path.join(home, "evidence", "weavewing", "pc"));
          const archive = yield* writeArchive(archiveOf([["weavewing/pc/notes.md", "x\n"]]));

          const error = yield* evidence.stage(archive).pipe(Effect.flip);

          assert.strictEqual(error._tag, "EvidenceArchiveError");
          assert.deepStrictEqual(yield* fileSystem.readDirectory(outside), []);
        }),
      ),
    );
  });
});
