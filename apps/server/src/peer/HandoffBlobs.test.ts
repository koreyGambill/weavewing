// @effect-diagnostics nodeBuiltinImport:off -- the test computes the sha256 a sender would declare.
import * as NodeCrypto from "node:crypto";

import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as AssetSigner from "../assets/AssetSigner.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as HandoffBlobs from "./HandoffBlobs.ts";

const layerConfig = ServerConfig.layerTest(process.cwd(), { prefix: "t3-handoff-blobs-" });
const layer = HandoffBlobs.layer.pipe(
  Layer.provide(AssetSigner.layer.pipe(Layer.provide(ServerSecretStore.layer))),
  Layer.provideMerge(layerConfig),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCryptoLayer.layer)),
);

const bytes = new TextEncoder().encode("bundle bytes");
const sha256 = (data: Uint8Array) => NodeCrypto.createHash("sha256").update(data).digest("hex");

const tokenOf = (relativeUrl: string) =>
  relativeUrl.slice(`${HandoffBlobs.HANDOFF_BLOB_ROUTE_PREFIX}/`.length);

const issue = (data: Uint8Array = bytes) =>
  Effect.gen(function* () {
    const blobs = yield* HandoffBlobs.HandoffBlobs;
    const issued = yield* blobs.issueUpload({ sizeBytes: data.byteLength, sha256: sha256(data) });
    return { ...issued, token: tokenOf(issued.relativeUrl), sha256: sha256(data) };
  });

const upload = (token: string, body: Uint8Array, contentLength?: string) =>
  Effect.gen(function* () {
    const blobs = yield* HandoffBlobs.HandoffBlobs;
    // Two chunks, so the size and hash checks see a streamed body.
    const middle = Math.floor(body.byteLength / 2);
    yield* blobs.receive({
      token,
      contentLength,
      body: Stream.make(body.subarray(0, middle), body.subarray(middle)),
    });
  });

const take = (blob: HandoffBlobs.HandoffBlobRef) =>
  Effect.gen(function* () {
    const blobs = yield* HandoffBlobs.HandoffBlobs;
    const fileSystem = yield* FileSystem.FileSystem;
    return yield* fileSystem.readFile(yield* blobs.take(blob));
  }).pipe(Effect.scoped);

const failureReason = (exit: Exit.Exit<unknown, unknown>) => {
  if (Exit.isSuccess(exit)) return "succeeded";
  const reason = exit.cause.reasons[0];
  return reason?._tag === "Fail" ? (reason.error as { reason?: string }).reason : reason?._tag;
};

it.layer(layer)("HandoffBlobs", (it) => {
  it.effect("stages an upload that exactly one handoff can take", () =>
    Effect.gen(function* () {
      const issued = yield* issue();
      yield* upload(issued.token, bytes, String(bytes.byteLength));
      const blob = { blobId: issued.blobId, sizeBytes: bytes.byteLength, sha256: issued.sha256 };

      assert.deepStrictEqual(yield* take(blob), bytes);
      assert.strictEqual(failureReason(yield* Effect.exit(take(blob))), "missing");
    }),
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
    }),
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
      const other = new TextEncoder().encode("bundle BYTES");
      assert.strictEqual(
        failureReason(yield* Effect.exit(upload(swapped.token, other))),
        "hash-mismatch",
      );
      const blob = { blobId: swapped.blobId, sizeBytes: bytes.byteLength, sha256: swapped.sha256 };
      assert.strictEqual(failureReason(yield* Effect.exit(take(blob))), "missing");
    }),
  );

  it.effect("refuses to hand over a blob that differs from what the handoff declares", () =>
    Effect.gen(function* () {
      const issued = yield* issue();
      yield* upload(issued.token, bytes);
      const declared = {
        blobId: issued.blobId,
        sizeBytes: bytes.byteLength,
        sha256: "0".repeat(64),
      };
      assert.strictEqual(failureReason(yield* Effect.exit(take(declared))), "hash-mismatch");
    }),
  );

  it.effect("sweeps blobs no handoff took within the hour", () =>
    Effect.gen(function* () {
      const issued = yield* issue();
      yield* upload(issued.token, bytes);
      const config = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const staged = yield* fileSystem.stat(`${config.stateDir}/handoff-blobs/${issued.blobId}`);
      const stagedAt = Option.getOrThrow(staged.mtime).getTime();

      yield* TestClock.setTime(stagedAt + 61 * 60_000);
      yield* issue();
      const blob = { blobId: issued.blobId, sizeBytes: bytes.byteLength, sha256: issued.sha256 };
      assert.strictEqual(failureReason(yield* Effect.exit(take(blob))), "missing");
    }),
  );
});
