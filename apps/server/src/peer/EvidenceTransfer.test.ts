import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { type OrchestrationV2ProjectedTurnItem, ThreadId, TurnItemId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";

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

/** A home folder of its own, with the service reading `~/evidence` there. */
const withHome = <A, E>(
  body: (input: {
    readonly home: string;
    readonly evidence: EvidenceTransfer.EvidenceTransfer["Service"];
    readonly writeArchive: (bytes: Uint8Array) => Effect.Effect<string, PlatformError.PlatformError>;
  }) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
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
        EvidenceTransfer.layer.pipe(Layer.provide(Layer.succeed(HostProcess.HomeDirectory, home))),
      ),
    );
    const writeArchive = (bytes: Uint8Array) =>
      fileSystem
        .writeFile(path.join(root, "archive.bin"), bytes)
        .pipe(Effect.as(path.join(root, "archive.bin")));
    return yield* body({ home, evidence, writeArchive });
  }).pipe(Effect.scoped);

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
    it("finds evidence folders and other environments in any spelling of home", () => {
      const found = EvidenceTransfer.threadOutsideWrites({
        home: "/Users/me",
        ownEnvironments: ["2112"],
        items: itemsOf(
          { type: "command_execution", input: "tee ~/evidence/weavewing/pc/gate.log" },
          { type: "command_execution", input: 'mkdir -p "$HOME/evidence/weavewing/mobile-parity"' },
          { type: "file_change", fileName: "/Users/me/evidence/sparkwing/release/notes.md" },
          { type: "command_execution", input: "cat ~/evidence/weavewing/../../.ssh/id_rsa" },
          { type: "file_change", fileName: "/Users/me/.xwing/envs/2064/weavewing/a.ts" },
          { type: "file_change", fileName: "/Users/me/.xwing/envs/2112/weavewing/b.ts" },
          { type: "command_execution", input: "ls /tmp/evidence/other/work" },
        ),
      });
      assert.deepStrictEqual(found, {
        evidenceFolders: ["sparkwing/release", "weavewing/mobile-parity", "weavewing/pc"],
        otherEnvironments: ["2064"],
      });
    });
  });

  describe("merge", () => {
    it.effect("writes new files and keeps every file that already exists", () =>
      withHome(({ home, evidence, writeArchive }) =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const existing = path.join(home, "evidence", "weavewing", "pc", "README.md");
          yield* fileSystem.makeDirectory(path.dirname(existing), { recursive: true });
          yield* fileSystem.writeFileString(existing, "mine\n");
          const archive = yield* writeArchive(
            archiveOf([
              ["weavewing/pc/README.md", "theirs\n"],
              ["weavewing/pc/logs/gate.log", "green\n"],
            ]),
          );

          const merged = yield* evidence.merge(archive);

          assert.deepStrictEqual(merged, { merged: 1, skipped: ["weavewing/pc/README.md"] });
          assert.strictEqual(yield* fileSystem.readFileString(existing), "mine\n");
          assert.strictEqual(
            yield* fileSystem.readFileString(
              path.join(home, "evidence", "weavewing", "pc", "logs", "gate.log"),
            ),
            "green\n",
          );
        }),
      ),
    );

    for (const [name, entry] of [
      ["a parent segment", "weavewing/../../escaped.txt"],
      ["an absolute path", "/tmp/escaped.txt"],
      ["a bare file name", "escaped.txt"],
    ] as const) {
      it.effect(`refuses an archive naming ${name} before writing anything`, () =>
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

            const error = yield* evidence.merge(archive).pipe(Effect.flip);

            assert.strictEqual(error._tag, "EvidenceArchiveError");
            assert.isFalse(
              yield* fileSystem.exists(path.join(home, "evidence", "weavewing", "pc", "first.md")),
            );
            assert.isFalse(yield* fileSystem.exists(path.join(home, "escaped.txt")));
          }),
        ),
      );
    }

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

          const error = yield* evidence.merge(archive).pipe(Effect.flip);

          assert.strictEqual(error._tag, "EvidenceArchiveError");
          assert.deepStrictEqual(yield* fileSystem.readDirectory(outside), []);
        }),
      ),
    );
  });
});
