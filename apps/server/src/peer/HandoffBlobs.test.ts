// @effect-diagnostics nodeBuiltinImport:off -- the test compresses and hashes what a sender would.
import * as NodeCrypto from "node:crypto";
import * as NodeZlib from "node:zlib";

import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as AssetSigner from "../assets/AssetSigner.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as HandoffBlobs from "./HandoffBlobs.ts";

// Each test gets its own service and state directory, as a fresh server process would.
const layer = HandoffBlobs.layer.pipe(
  Layer.provideMerge(AssetSigner.layer.pipe(Layer.provide(ServerSecretStore.layer))),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "weave-handoff-blobs-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCryptoLayer.layer)),
);

// Lists `vanished-*` entries first and reports each as gone when stat reaches it, as when a
// concurrent take renames a blob between the sweep's listing and its stat.
const layerVanishingEntries = HandoffBlobs.layer.pipe(
  Layer.provideMerge(AssetSigner.layer.pipe(Layer.provide(ServerSecretStore.layer))),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "weave-handoff-blobs-" })),
  Layer.provideMerge(
    Layer.effect(
      FileSystem.FileSystem,
      Effect.map(FileSystem.FileSystem, (fileSystem) => ({
        ...fileSystem,
        readDirectory: (directory: string) =>
          fileSystem
            .readDirectory(directory)
            .pipe(
              Effect.map((entries) =>
                [...entries].sort(
                  (a, b) => Number(!a.startsWith("vanished-")) - Number(!b.startsWith("vanished-")),
                ),
              ),
            ),
        stat: (file: string) =>
          file.includes("vanished-")
            ? Effect.fail(
                PlatformError.systemError({
                  _tag: "NotFound",
                  module: "FileSystem",
                  method: "stat",
                  pathOrDescriptor: file,
                }),
              )
            : fileSystem.stat(file),
      })),
    ),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCryptoLayer.layer)),
);

const plain = new TextEncoder().encode("bundle bytes");
// What travels: the sender's zstd of the file.
const bytes = new Uint8Array(NodeZlib.zstdCompressSync(plain));
const sha256 = (data: Uint8Array) => NodeCrypto.createHash("sha256").update(data).digest("hex");

const tokenOf = (relativeUrl: string) =>
  relativeUrl.slice(`${HandoffBlobs.HANDOFF_BLOB_ROUTE_PREFIX}/`.length);

const issueWith = (blobs: HandoffBlobs.HandoffBlobs["Service"], data: Uint8Array = bytes) =>
  blobs
    .issueUpload({ sizeBytes: data.byteLength, sha256: sha256(data), owner: "laptop-link" })
    .pipe(Effect.map((issued) => ({ ...issued, token: tokenOf(issued.relativeUrl) })));

const issue = (data: Uint8Array = bytes) =>
  HandoffBlobs.HandoffBlobs.pipe(Effect.flatMap((blobs) => issueWith(blobs, data)));

const uploadWith = (
  blobs: HandoffBlobs.HandoffBlobs["Service"],
  token: string,
  body: Uint8Array,
  contentLength?: string,
) => {
  // Two chunks, so the size and hash checks see a streamed body.
  const middle = Math.floor(body.byteLength / 2);
  return blobs.receive({
    token,
    contentLength,
    body: Stream.make(body.subarray(0, middle), body.subarray(middle)),
  });
};

const upload = (token: string, body: Uint8Array, contentLength?: string) =>
  HandoffBlobs.HandoffBlobs.pipe(
    Effect.flatMap((blobs) => uploadWith(blobs, token, body, contentLength)),
  );

const take = (blob: HandoffBlobs.HandoffBlobRef, maxBytes = 1024) =>
  Effect.gen(function* () {
    const blobs = yield* HandoffBlobs.HandoffBlobs;
    const fileSystem = yield* FileSystem.FileSystem;
    return yield* fileSystem.readFile(yield* blobs.take(blob, maxBytes));
  }).pipe(Effect.scoped);

const refOf = (issued: { readonly blobId: string }, data: Uint8Array = bytes) => ({
  blobId: issued.blobId,
  sizeBytes: data.byteLength,
  sha256: sha256(data),
});

const stagingDirectory = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  return path.join(config.stateDir, "handoff-blobs");
});

const failureReason = (exit: Exit.Exit<unknown, unknown>) => {
  if (Exit.isSuccess(exit)) return "succeeded";
  const reason = exit.cause.reasons[0];
  return reason?._tag === "Fail" ? (reason.error as { reason?: string }).reason : reason?._tag;
};

it.effect("takes bound records only for the uploading link and destination thread", () =>
  Effect.gen(function* () {
    const blobs = yield* HandoffBlobs.HandoffBlobs;
    const fs = yield* FileSystem.FileSystem;
    const binding = { owner: "laptop-link", targetThread: "destination-thread" };
    const issued = yield* blobs.issueUpload({
      ...binding,
      sizeBytes: bytes.length,
      sha256: sha256(bytes),
    });
    yield* upload(tokenOf(issued.relativeUrl), bytes);
    const blob = refOf(issued);
    for (const wrong of [
      undefined,
      { ...binding, owner: "other-link" },
      { ...binding, targetThread: "other-thread" },
    ]) {
      assert.strictEqual(
        failureReason(yield* Effect.exit(blobs.take(blob, 1024, wrong))),
        "missing",
      );
    }
    const file = yield* blobs.take(blob, 1024, binding);
    assert.deepEqual(yield* fs.readFile(file), plain);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("caps the bytes one link may have waiting until a handoff takes them", () =>
  Effect.gen(function* () {
    const blobs = yield* HandoffBlobs.HandoffBlobs;
    const large = (owner: string) =>
      blobs.issueUpload({ sizeBytes: 200 * 1024 * 1024, sha256: "a".repeat(64), owner });
    const issued = [];
    for (let index = 0; index < 5; index++) issued.push(yield* large("laptop-link"));
    assert.strictEqual(failureReason(yield* large("laptop-link").pipe(Effect.exit)), "quota");
    yield* large("desktop-link");
    // Taking one releases its share, even when the take finds nothing staged.
    yield* blobs
      .take(
        { blobId: issued[0]!.blobId, sizeBytes: 200 * 1024 * 1024, sha256: "a".repeat(64) },
        1024,
      )
      .pipe(Effect.scoped, Effect.exit);
    yield* large("laptop-link");
  }).pipe(Effect.provide(layer)),
);

it.effect("stages an upload that exactly one handoff can take, decompressed", () =>
  Effect.gen(function* () {
    const issued = yield* issue();
    yield* upload(issued.token, bytes, String(bytes.byteLength));

    assert.deepStrictEqual(yield* take(refOf(issued)), plain);
    assert.strictEqual(failureReason(yield* Effect.exit(take(refOf(issued)))), "missing");
  }).pipe(Effect.provide(layer)),
);

it.effect("refuses a blob that decompresses past its cap before writing the rest", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const staging = yield* stagingDirectory;
    // A few kilobytes on the wire that would expand to 128 MiB of zeros.
    const bomb = new Uint8Array(NodeZlib.zstdCompressSync(Buffer.alloc(128 * 1024 * 1024)));
    assert.isBelow(bomb.byteLength, 64 * 1024);
    const issued = yield* issue(bomb);
    yield* upload(issued.token, bomb);
    const cap = 1024 * 1024;
    let largestWritten = 0;
    const exit = yield* Effect.gen(function* () {
      const blobs = yield* HandoffBlobs.HandoffBlobs;
      return yield* blobs.take(refOf(issued, bomb), cap);
    }).pipe(
      Effect.onExit(() =>
        Effect.gen(function* () {
          for (const entry of yield* fileSystem.readDirectory(staging)) {
            const info = yield* fileSystem.stat(path.join(staging, entry));
            largestWritten = Math.max(largestWritten, Number(info.size));
          }
        }),
      ),
      Effect.scoped,
      Effect.exit,
    );

    assert.strictEqual(failureReason(exit), "too-large");
    assert.isAtMost(largestWritten, cap);
    assert.deepStrictEqual(yield* fileSystem.readDirectory(staging), []);
  }).pipe(Effect.provide(layer)),
);

it.effect("refuses a frame that asks the decoder for a window past its limit", () =>
  Effect.gen(function* () {
    // Sparse bytes over 16 MiB, compressed with a 32 MiB window the frame then declares.
    const wide = Buffer.alloc(16 * 1024 * 1024);
    for (let index = 0; index < wide.length; index += 4096) wide[index] = index % 251;
    const frame = new Uint8Array(
      NodeZlib.zstdCompressSync(wide, {
        params: { [NodeZlib.constants.ZSTD_c_windowLog]: 25 },
      }),
    );
    const issued = yield* issue(frame);
    yield* upload(issued.token, frame);
    assert.strictEqual(
      failureReason(yield* Effect.exit(take(refOf(issued, frame), wide.length))),
      "corrupt",
    );
  }).pipe(Effect.provide(layer)),
);

it.effect("refuses a blob that is not zstd data", () =>
  Effect.gen(function* () {
    const issued = yield* issue(plain);
    yield* upload(issued.token, plain);
    assert.strictEqual(failureReason(yield* Effect.exit(take(refOf(issued, plain)))), "corrupt");
  }).pipe(Effect.provide(layer)),
);

it.effect("packs what a receiver takes back unchanged", () =>
  Effect.gen(function* () {
    const blobs = yield* HandoffBlobs.HandoffBlobs;
    const fileSystem = yield* FileSystem.FileSystem;
    const text = new TextEncoder().encode("a transcript line\n".repeat(10_000));
    const packed = yield* blobs.pack(Stream.make(text.subarray(0, 100), text.subarray(100)));
    const wire = yield* fileSystem.readFile(packed.path);
    assert.strictEqual(packed.sizeBytes, wire.byteLength);
    assert.strictEqual(packed.sha256, sha256(wire));
    assert.isBelow(packed.sizeBytes, text.byteLength / 10);

    const issued = yield* issueWith(blobs, wire);
    yield* uploadWith(blobs, issued.token, wire);
    assert.deepStrictEqual(yield* take(refOf(issued, wire), text.byteLength), text);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("refuses a reused, forged or expired upload link", () =>
  Effect.gen(function* () {
    const issued = yield* issue();
    yield* upload(issued.token, bytes);
    assert.strictEqual(failureReason(yield* Effect.exit(upload(issued.token, bytes))), "spent");

    const fresh = yield* issue();
    const [payload] = fresh.token.split(".");
    const forged = `${payload}.${"A".repeat(43)}`;
    assert.strictEqual(failureReason(yield* Effect.exit(upload(forged, bytes))), "invalid-token");

    yield* TestClock.adjust("11 minutes");
    assert.strictEqual(
      failureReason(yield* Effect.exit(upload(fresh.token, bytes))),
      "invalid-token",
    );
  }).pipe(Effect.provide(layer)),
);

it.effect("refuses a link an earlier server process issued", () =>
  Effect.gen(function* () {
    const earlier = yield* issue();
    // The same signing key and state directory, as after a restart.
    const restarted = Context.get(
      yield* Layer.build(Layer.fresh(HandoffBlobs.layer)),
      HandoffBlobs.HandoffBlobs,
    );

    const exit = yield* Effect.exit(uploadWith(restarted, earlier.token, bytes));
    assert.strictEqual(failureReason(exit), "invalid-token");
    const current = yield* issueWith(restarted);
    yield* uploadWith(restarted, current.token, bytes);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("refuses an upload whose size or hash differs from its link", () =>
  Effect.gen(function* () {
    const declared = yield* issue();
    assert.strictEqual(
      failureReason(yield* Effect.exit(upload(declared.token, bytes, "3"))),
      "size-mismatch",
    );

    const short = yield* issue();
    assert.strictEqual(
      failureReason(yield* Effect.exit(upload(short.token, bytes.subarray(1)))),
      "size-mismatch",
    );

    const long = yield* issue();
    const longer = new Uint8Array([...bytes, 0x21]);
    assert.strictEqual(
      failureReason(yield* Effect.exit(upload(long.token, longer))),
      "size-mismatch",
    );

    const swapped = yield* issue();
    const other = bytes.map((byte, index) => (index === bytes.length - 1 ? byte ^ 1 : byte));
    assert.strictEqual(
      failureReason(yield* Effect.exit(upload(swapped.token, other))),
      "hash-mismatch",
    );
    assert.strictEqual(failureReason(yield* Effect.exit(take(refOf(swapped)))), "missing");
  }).pipe(Effect.provide(layer)),
);

it.effect("refuses to hand over a blob that differs from what the handoff declares", () =>
  Effect.gen(function* () {
    const issued = yield* issue();
    yield* upload(issued.token, bytes);
    const declared = { ...refOf(issued), sha256: "0".repeat(64) };
    assert.strictEqual(failureReason(yield* Effect.exit(take(declared))), "hash-mismatch");
  }).pipe(Effect.provide(layer)),
);

it.effect("sweeps blobs no handoff took within the hour but keeps one in use", () =>
  Effect.gen(function* () {
    const unused = yield* issue();
    yield* upload(unused.token, bytes);
    const inUse = yield* issue();
    yield* upload(inUse.token, bytes);
    const staging = yield* stagingDirectory;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const staged = yield* fileSystem.stat(path.join(staging, unused.blobId));
    const stagedAt = Option.getOrThrow(staged.mtime).getTime();

    yield* Effect.gen(function* () {
      const blobs = yield* HandoffBlobs.HandoffBlobs;
      const held = yield* blobs.take(refOf(inUse), 1024);
      yield* TestClock.setTime(stagedAt + 61 * 60_000);
      yield* issue();
      assert.deepStrictEqual(yield* fileSystem.readFile(held), plain);
    }).pipe(Effect.scoped);

    assert.strictEqual(failureReason(yield* Effect.exit(take(refOf(unused)))), "missing");
  }).pipe(Effect.provide(layer)),
);

it.effect("sweeps files an earlier server process left behind", () =>
  Effect.gen(function* () {
    yield* issue();
    const kept = yield* issue();
    yield* upload(kept.token, bytes);
    const staging = yield* stagingDirectory;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const abandoned = [
      "00000000-0000-4000-8000-000000000000.taken-0123abcd-11111111-2222-4333-8444-555555555555",
      "00000000-0000-4000-8000-000000000001.part-0123abcd",
    ].map((name) => path.join(staging, name));
    for (const file of abandoned) yield* fileSystem.writeFileString(file, "left behind");
    // Past the sweep interval, but well inside the hour a staged blob is kept.
    yield* TestClock.adjust("16 minutes");
    yield* issue();
    for (const file of abandoned) assert.isFalse(yield* fileSystem.exists(file));
    assert.deepStrictEqual(yield* take(refOf(kept)), plain);
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps sweeping past an entry that vanishes mid-sweep", () =>
  Effect.gen(function* () {
    yield* issue();
    const staging = yield* stagingDirectory;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fileSystem.writeFileString(path.join(staging, "vanished-blob"), "taken meanwhile");
    const abandoned = path.join(staging, "00000000-0000-4000-8000-000000000001.part-0123abcd");
    yield* fileSystem.writeFileString(abandoned, "left behind");

    yield* TestClock.adjust("16 minutes");
    yield* issue();
    assert.isFalse(yield* fileSystem.exists(abandoned));
  }).pipe(Effect.provide(layerVanishingEntries)),
);

const offer = (data: Uint8Array = bytes) =>
  Effect.gen(function* () {
    const blobs = yield* HandoffBlobs.HandoffBlobs;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = path.join(yield* fileSystem.makeTempDirectoryScoped(), "workspace.bundle");
    yield* fileSystem.writeFile(file, data);
    const offered = yield* blobs.offer({
      file,
      sizeBytes: data.byteLength,
      sha256: sha256(data),
      owner: "box-link",
    });
    return { ...offered, token: tokenOf(offered.relativeUrl) };
  }).pipe(Effect.scoped);

const download = (token: string) =>
  Effect.gen(function* () {
    const blobs = yield* HandoffBlobs.HandoffBlobs;
    const served = yield* blobs.serve(token);
    const chunks = yield* Stream.runCollect(served.stream);
    return { sizeBytes: served.sizeBytes, bytes: Buffer.concat(chunks) };
  });

it.effect("offers a copy that one download sends and then removes", () =>
  Effect.gen(function* () {
    const offered = yield* offer();
    const fileSystem = yield* FileSystem.FileSystem;
    const staging = yield* stagingDirectory;

    const first = yield* download(offered.token);
    assert.strictEqual(first.sizeBytes, bytes.byteLength);
    assert.deepStrictEqual(new Uint8Array(first.bytes), bytes);
    assert.deepStrictEqual(yield* fileSystem.readDirectory(staging), []);
    assert.strictEqual(failureReason(yield* Effect.exit(download(offered.token))), "spent");
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps upload and download links apart", () =>
  Effect.gen(function* () {
    const offered = yield* offer();
    assert.strictEqual(
      failureReason(yield* Effect.exit(upload(offered.token, bytes))),
      "invalid-token",
    );
    const issued = yield* issue();
    yield* upload(issued.token, bytes);
    assert.strictEqual(failureReason(yield* Effect.exit(download(issued.token))), "invalid-token");
    // An offered copy is not a staged upload, so no handoff can take it by its id.
    const blobId = JSON.parse(
      Buffer.from(offered.token.split(".")[0]!, "base64url").toString("utf8"),
    ).blobId;
    assert.strictEqual(
      failureReason(yield* Effect.exit(take({ ...refOf({ blobId }) }))),
      "missing",
    );
  }).pipe(Effect.provide(layer)),
);

it.effect("removes an offered copy once its download link expires", () =>
  Effect.gen(function* () {
    const offered = yield* offer();
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const staging = yield* stagingDirectory;
    const [copy] = yield* fileSystem.readDirectory(staging);
    const written = Option.getOrThrow((yield* fileSystem.stat(path.join(staging, copy!))).mtime);

    // Past the link's ten minutes and the sweep interval, but well inside a staged hour.
    yield* TestClock.setTime(written.getTime() + 16 * 60_000);
    yield* issue();
    assert.notInclude(yield* fileSystem.readDirectory(staging), copy);
    assert.strictEqual(failureReason(yield* Effect.exit(download(offered.token))), "invalid-token");
  }).pipe(Effect.provide(layer)),
);

it.effect("sweeps what an earlier process left behind as soon as it starts", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = yield* ServerConfig.ServerConfig;
    const staging = path.join(config.stateDir, "handoff-blobs");
    yield* fileSystem.makeDirectory(staging, { recursive: true });
    const abandoned = path.join(staging, "00000000-0000-4000-8000-000000000002.part-0123abcd");
    yield* fileSystem.writeFileString(abandoned, "left behind");

    yield* Layer.build(HandoffBlobs.layer.pipe(Layer.fresh));
    assert.isFalse(yield* fileSystem.exists(abandoned));
  }).pipe(Effect.scoped, Effect.provide(layer)),
);
