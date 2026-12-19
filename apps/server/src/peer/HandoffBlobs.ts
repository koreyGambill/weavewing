// @effect-diagnostics nodeBuiltinImport:off -- streaming sha256 and zstd have no Effect API.
import * as NodeCrypto from "node:crypto";
import * as NodeZlib from "node:zlib";

import * as NodeStream from "@effect/platform-node/NodeStream";
import type * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as AssetSigner from "../assets/AssetSigner.ts";
import { base64UrlDecodeUtf8, base64UrlEncode } from "../auth/utils.ts";
import * as ServerConfig from "../config.ts";
import { WORKSPACE_BUNDLE_MAX_BYTES } from "./WorkspaceTransfer.ts";

export const HANDOFF_BLOB_ROUTE_PREFIX = "/api/handoff-blobs";

/** The most bytes one link may have issued or staged at once, so repeated checks cannot fill a disk. */
const HANDOFF_STAGED_BYTES_PER_LINK = 1024 * 1024 * 1024;
const UPLOAD_URL_TTL_MS = 10 * 60_000;
/**
 * The largest window, as a power of two, a received frame may ask the decoder to hold: 8 MiB.
 * `pack`'s default level uses 2 MiB, and the limit keeps a crafted frame from demanding more.
 */
const DECODER_WINDOW_LOG_MAX = 23;
// A staged blob waits this long for the handoff that consumes it before the sweep removes it.
const STAGED_TTL_MS = 60 * 60_000;
const SWEEP_INTERVAL_MS = 15 * 60_000;
const BLOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA256 = /^[0-9a-f]{64}$/;

const Claims = Schema.Struct({
  version: Schema.Literal(1),
  kind: Schema.Literals(["handoff-blob-upload", "handoff-blob-download"]),
  instance: Schema.String,
  blobId: Schema.String,
  sizeBytes: Schema.Number,
  sha256: Schema.String,
  expiresAt: Schema.Number,
});
const ClaimsJson = Schema.fromJsonString(Claims);
const decodeClaims = Schema.decodeUnknownOption(ClaimsJson);
const encodeClaims = Schema.encodeSync(ClaimsJson);

export class HandoffBlobError extends Schema.TaggedError<HandoffBlobError>()("HandoffBlobError", {
  reason: Schema.Literals([
    "invalid-request",
    "invalid-token",
    "spent",
    "size-mismatch",
    "hash-mismatch",
    "missing",
    "signing-key",
    "quota",
    "too-large",
    "corrupt",
  ]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    switch (this.reason) {
      case "invalid-request":
        return `A handoff blob needs a sha256 and a size from 1 to ${WORKSPACE_BUNDLE_MAX_BYTES} bytes.`;
      case "invalid-token":
        return "The handoff link is invalid or has expired.";
      case "spent":
        return "The handoff link was already used.";
      case "size-mismatch":
        return "The handoff upload is not the size its link was issued for.";
      case "hash-mismatch":
        return "The handoff upload does not match the sha256 its link was issued for.";
      case "missing":
        return "The handoff blob was never uploaded, was already used, or has expired.";
      case "signing-key":
        return "The handoff upload signing key could not be loaded.";
      case "quota":
        return `This link already has ${HANDOFF_STAGED_BYTES_PER_LINK} bytes of handoff uploads waiting. Finish or let them expire, then try again.`;
      case "too-large":
        return "The handoff blob decompresses to more bytes than this machine takes for it.";
      case "corrupt":
        return "The handoff blob is not valid zstd data.";
    }
  }
}

/** The staged blob a handoff names, bound to the size and hash its sender declared. */
export interface HandoffBlobRef {
  readonly blobId: string;
  readonly sizeBytes: number;
  readonly sha256: string;
}

/** A file compressed for sending, in the caller's scope, with the size and hash that travel. */
export interface PackedBlob {
  readonly path: string;
  readonly sizeBytes: number;
  readonly sha256: string;
}

/**
 * Moves zstd-compressed files between linked machines, pushed for a handoff or downloaded for a
 * pull, through signed, expiring, single-use links. A link's size and sha256 cover the compressed
 * bytes; `take` and `unpack` cap the decompressed bytes. Staged blobs stay in a private directory
 * until a handoff takes them, a download sends them, or a sweep removes them.
 */
export class HandoffBlobs extends Context.Service<
  HandoffBlobs,
  {
    /**
     * Mints an upload link for one blob; the sender POSTs the bytes to `relativeUrl`. `owner`
     * names the link asking, whose issued and staged bytes stay under a cap until taken or expired.
     */
    readonly issueUpload: (input: {
      readonly sizeBytes: number;
      readonly sha256: string;
      readonly owner: string;
      readonly targetThread?: string;
    }) => Effect.Effect<
      { readonly blobId: string; readonly relativeUrl: string; readonly expiresAt: number },
      HandoffBlobError
    >;
    /** Streams one upload to staging and checks its size and hash; the route's whole job. */
    readonly receive: <E>(input: {
      readonly token: string;
      readonly contentLength: string | undefined;
      readonly body: Stream.Stream<Uint8Array, E>;
    }) => Effect.Effect<void, HandoffBlobError | PlatformError.PlatformError | E>;
    /**
     * Takes a staged blob for use, so no other handoff can take it, after checking its compressed
     * bytes against `blob`. Returns the path of its decompressed bytes, refused past `maxBytes`,
     * which is removed when the caller's scope closes.
     */
    readonly take: (
      blob: HandoffBlobRef,
      maxBytes: number,
      binding?: { readonly owner: string; readonly targetThread: string },
    ) => Effect.Effect<string, HandoffBlobError | PlatformError.PlatformError, Scope.Scope>;
    /** Compresses `source` into a file in the caller's scope, ready to upload or offer. */
    readonly pack: <E>(
      source: Stream.Stream<Uint8Array, E>,
    ) => Effect.Effect<
      PackedBlob,
      E | PlatformError.PlatformError | Cause.UnknownError,
      Scope.Scope
    >;
    /**
     * Decompresses a received blob beside it, refusing it once it passes `maxBytes`, before the
     * rest is written. The decompressed file is removed when the caller's scope closes.
     */
    readonly unpack: (
      file: string,
      maxBytes: number,
    ) => Effect.Effect<string, HandoffBlobError | PlatformError.PlatformError, Scope.Scope>;
    /**
     * Stages a copy of `file` for `owner` to download once with a GET of `relativeUrl`. The copy
     * counts toward the owner's cap until it is downloaded or its staged lifetime ends.
     */
    readonly offer: (input: {
      readonly file: string;
      readonly sizeBytes: number;
      readonly sha256: string;
      readonly owner: string;
    }) => Effect.Effect<
      { readonly relativeUrl: string; readonly expiresAt: number },
      HandoffBlobError | PlatformError.PlatformError
    >;
    /**
     * An offered blob's bytes, for the route; the link is spent as this succeeds, and the staged
     * copy is removed once the stream ends, completed or not.
     */
    readonly serve: (token: string) => Effect.Effect<
      {
        readonly sizeBytes: number;
        readonly stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>;
      },
      HandoffBlobError | PlatformError.PlatformError
    >;
  }
>()("weave/peer/HandoffBlobs") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const signer = yield* AssetSigner.AssetSigner;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const staging = path.join(config.stateDir, "handoff-blobs");
  // Links name the process that issued them, so a restart voids every earlier link.
  const instance = (yield* random.uuidV4().pipe(Effect.orDie)).replaceAll("-", "");
  // Links used by this process.
  const spent = new Map<string, number>();
  // Files an upload is writing or a handoff holds, which the sweep must leave alone.
  const active = new Set<string>();
  // Bytes each link may still upload or have staged, until taken or past the staged lifetime.
  const reserved = new Map<
    string,
    { owner: string; sizeBytes: number; until: number; targetThread?: string }
  >();
  let lastSweep: number | undefined;

  const fail = (reason: HandoffBlobError["reason"]) => new HandoffBlobError({ reason });
  const stagedPath = (blobId: string) => path.join(staging, blobId);
  // Offered blobs carry a prefix, so `take` can never hand one to a handoff.
  const offeredPath = (blobId: string) => path.join(staging, `out-${blobId}`);

  const ensureStaging = fileSystem
    .makeDirectory(staging, { recursive: true, mode: 0o700 })
    .pipe(Effect.andThen(fileSystem.chmod(staging, 0o700)));

  const sweep = Effect.fn("HandoffBlobs.sweep")(function* (now: number) {
    for (const [blobId, expiresAt] of spent) if (expiresAt <= now) spent.delete(blobId);
    const entries = yield* fileSystem.readDirectory(staging);
    let removed = 0;
    for (const entry of entries) {
      const file = path.join(staging, entry);
      if (active.has(file)) continue;
      // An earlier process's partial upload or held blob was abandoned when it stopped.
      const owner = /\.(?:part|taken)-([0-9a-f]+)/.exec(entry)?.[1];
      // A take or an upload can move the entry away mid-sweep; that entry needs no sweeping.
      const info = yield* fileSystem.stat(file).pipe(
        Effect.asSome,
        Effect.catchIf(
          (error) => error.reason._tag === "NotFound",
          () => Effect.succeedNone,
        ),
      );
      if (Option.isNone(info)) continue;
      const modified = Option.getOrUndefined(info.value.mtime);
      // An offered copy is useless once its download link has expired.
      const lifetime =
        entry.startsWith("out-") && owner === undefined ? UPLOAD_URL_TTL_MS : STAGED_TTL_MS;
      if (
        (owner !== undefined && owner !== instance) ||
        (modified !== undefined && modified.getTime() + lifetime <= now)
      ) {
        yield* fileSystem.remove(file, { force: true });
        removed++;
      }
    }
    if (removed > 0) yield* Effect.logInfo("Removed expired handoff blobs.", { removed });
  });

  // Sweeps may overlap: each removal tolerates a file another sweep already took.
  const sweepNow = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    yield* ensureStaging.pipe(
      Effect.andThen(sweep(now)),
      Effect.catch((cause) => Effect.logWarning("Could not sweep handoff blobs.", { cause })),
    );
  });

  /** Holds `sizeBytes` of `owner`'s cap for a new blob, and names the blob. */
  const reserve = Effect.fn("HandoffBlobs.reserve")(function* (input: {
    readonly sizeBytes: number;
    readonly sha256: string;
    readonly owner: string;
    readonly targetThread?: string;
  }) {
    if (
      !Number.isInteger(input.sizeBytes) ||
      input.sizeBytes < 1 ||
      input.sizeBytes > WORKSPACE_BUNDLE_MAX_BYTES ||
      !SHA256.test(input.sha256)
    ) {
      return yield* fail("invalid-request");
    }
    const now = yield* Clock.currentTimeMillis;
    let owned = 0;
    for (const [blobId, reservation] of reserved) {
      if (reservation.until <= now) reserved.delete(blobId);
      else if (reservation.owner === input.owner) owned += reservation.sizeBytes;
    }
    if (owned + input.sizeBytes > HANDOFF_STAGED_BYTES_PER_LINK) return yield* fail("quota");
    if (lastSweep === undefined || now - lastSweep >= SWEEP_INTERVAL_MS) {
      lastSweep = now;
      yield* sweepNow;
    }
    const blobId = yield* random.uuidV4().pipe(Effect.orDie);
    const expiresAt = now + UPLOAD_URL_TTL_MS;
    reserved.set(blobId, {
      owner: input.owner,
      sizeBytes: input.sizeBytes,
      until: expiresAt + STAGED_TTL_MS,
      ...(input.targetThread !== undefined && { targetThread: input.targetThread }),
    });
    return { blobId, expiresAt };
  });

  const signLink = Effect.fn("HandoffBlobs.signLink")(function* (claims: typeof Claims.Type) {
    const payload = base64UrlEncode(encodeClaims(claims));
    const signature = yield* signer
      .sign(payload)
      .pipe(Effect.mapError((cause) => new HandoffBlobError({ reason: "signing-key", cause })));
    return `${HANDOFF_BLOB_ROUTE_PREFIX}/${payload}.${signature}`;
  });

  const issueUpload: HandoffBlobs["Service"]["issueUpload"] = Effect.fn("HandoffBlobs.issueUpload")(
    function* (input) {
      const { blobId, expiresAt } = yield* reserve(input);
      const relativeUrl = yield* signLink({
        version: 1,
        kind: "handoff-blob-upload",
        instance,
        blobId,
        sizeBytes: input.sizeBytes,
        sha256: input.sha256,
        expiresAt,
      });
      return { blobId, relativeUrl, expiresAt };
    },
  );

  const validate = Effect.fn("HandoffBlobs.validate")(function* (
    token: string,
    kind: (typeof Claims.Type)["kind"],
  ) {
    const [payload, signature, extra] = token.split(".");
    if (!payload || !signature || extra !== undefined) return yield* fail("invalid-token");
    const verified = yield* signer
      .verify(payload, signature)
      .pipe(Effect.mapError((cause) => new HandoffBlobError({ reason: "signing-key", cause })));
    if (!verified) return yield* fail("invalid-token");
    const claims = yield* Effect.try({
      try: () => Option.getOrUndefined(decodeClaims(base64UrlDecodeUtf8(payload))),
      catch: () => fail("invalid-token"),
    });
    if (
      claims === undefined ||
      claims.instance !== instance ||
      claims.kind !== kind ||
      !BLOB_ID.test(claims.blobId) ||
      claims.expiresAt <= (yield* Clock.currentTimeMillis)
    ) {
      return yield* fail("invalid-token");
    }
    return claims;
  });

  const receive: HandoffBlobs["Service"]["receive"] = Effect.fn("HandoffBlobs.receive")(function* <
    E,
  >(
    input: Parameters<HandoffBlobs["Service"]["receive"]>[0] & {
      readonly body: Stream.Stream<Uint8Array, E>;
    },
  ) {
    const claims = yield* validate(input.token, "handoff-blob-upload");
    if (
      input.contentLength !== undefined &&
      (!/^\d+$/.test(input.contentLength) || Number(input.contentLength) !== claims.sizeBytes)
    ) {
      return yield* fail("size-mismatch");
    }
    if (spent.has(claims.blobId)) return yield* fail("spent");
    spent.set(claims.blobId, claims.expiresAt);

    const partPath = `${stagedPath(claims.blobId)}.part-${instance}`;
    const hash = NodeCrypto.createHash("sha256");
    let receivedBytes = 0;
    active.add(partPath);
    yield* Effect.gen(function* () {
      yield* ensureStaging;
      yield* Stream.run(
        input.body.pipe(
          Stream.takeWhile((chunk) => {
            receivedBytes += chunk.byteLength;
            return receivedBytes <= claims.sizeBytes;
          }),
          Stream.tap((chunk) => Effect.sync(() => hash.update(chunk))),
        ),
        fileSystem.sink(partPath, { flag: "wx", mode: 0o600 }),
      );
      if (receivedBytes !== claims.sizeBytes) return yield* fail("size-mismatch");
      if (hash.digest("hex") !== claims.sha256) return yield* fail("hash-mismatch");
      yield* fileSystem.rename(partPath, stagedPath(claims.blobId));
    }).pipe(
      Effect.ensuring(
        fileSystem
          .remove(partPath, { force: true })
          .pipe(Effect.ignore, Effect.andThen(Effect.sync(() => active.delete(partPath)))),
      ),
    );
  });

  const removeWhenDone = (file: string) =>
    Effect.acquireRelease(
      Effect.sync(() => active.add(file)),
      () =>
        fileSystem
          .remove(file, { force: true })
          .pipe(Effect.ignore, Effect.andThen(Effect.sync(() => active.delete(file)))),
    );

  const pack: HandoffBlobs["Service"]["pack"] = Effect.fn("HandoffBlobs.pack")(function* <E>(
    source: Stream.Stream<Uint8Array, E>,
  ) {
    const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "weave-handoff-pack-" });
    const target = path.join(directory, "blob.zst");
    const hash = NodeCrypto.createHash("sha256");
    let sizeBytes = 0;
    yield* Stream.run(
      source.pipe(
        NodeStream.pipeThroughSimple(() => NodeZlib.createZstdCompress()),
        Stream.tap((chunk) =>
          Effect.sync(() => {
            hash.update(chunk);
            sizeBytes += chunk.byteLength;
          }),
        ),
      ),
      fileSystem.sink(target, { flag: "wx", mode: 0o600 }),
    );
    return { path: target, sizeBytes, sha256: hash.digest("hex") } satisfies PackedBlob;
  });

  const unpack: HandoffBlobs["Service"]["unpack"] = Effect.fn("HandoffBlobs.unpack")(
    function* (file, maxBytes) {
      const target = `${file}.plain`;
      yield* removeWhenDone(target);
      let written = 0;
      yield* Stream.run(
        fileSystem.stream(file).pipe(
          NodeStream.pipeThroughDuplex({
            evaluate: () =>
              NodeZlib.createZstdDecompress({
                params: { [NodeZlib.constants.ZSTD_d_windowLogMax]: DECODER_WINDOW_LOG_MAX },
              }),
            onError: () => fail("corrupt"),
          }),
          // Counted before each chunk is written, so a blob past its cap stops there.
          Stream.mapEffect((chunk) => {
            written += chunk.byteLength;
            return written > maxBytes ? Effect.fail(fail("too-large")) : Effect.succeed(chunk);
          }),
        ),
        fileSystem.sink(target, { flag: "wx", mode: 0o600 }),
      );
      return target;
    },
  );

  const take: HandoffBlobs["Service"]["take"] = Effect.fn("HandoffBlobs.take")(
    function* (blob, maxBytes, binding) {
      if (!BLOB_ID.test(blob.blobId)) return yield* fail("missing");
      const reservation = reserved.get(blob.blobId);
      if (
        binding === undefined
          ? reservation?.targetThread !== undefined
          : reservation?.owner !== binding.owner ||
            reservation.targetThread !== binding.targetThread
      )
        return yield* fail("missing");
      if (binding === undefined) reserved.delete(blob.blobId);
      const suffix = yield* random.uuidV4().pipe(Effect.orDie);
      const held = `${stagedPath(blob.blobId)}.taken-${instance}-${suffix}`;
      const taken = yield* Effect.acquireRelease(
        Effect.sync(() => active.add(held)).pipe(
          Effect.andThen(fileSystem.rename(stagedPath(blob.blobId), held)),
          Effect.as(held),
          Effect.catchIf(
            (error) => error.reason._tag === "NotFound",
            () => Effect.fail(fail("missing")),
          ),
          Effect.tapError(() => Effect.sync(() => active.delete(held))),
        ),
        (file) =>
          fileSystem
            .remove(file, { force: true })
            .pipe(Effect.ignore, Effect.andThen(Effect.sync(() => active.delete(file)))),
      );
      reserved.delete(blob.blobId);
      if (Number((yield* fileSystem.stat(taken)).size) !== blob.sizeBytes) {
        return yield* fail("size-mismatch");
      }
      const digest = yield* fileSystem.stream(taken).pipe(
        Stream.runFold(
          () => NodeCrypto.createHash("sha256"),
          (hash, chunk) => hash.update(chunk),
        ),
        Effect.map((hash) => hash.digest("hex")),
      );
      if (digest !== blob.sha256) return yield* fail("hash-mismatch");
      return yield* unpack(taken, maxBytes);
    },
  );

  const offer: HandoffBlobs["Service"]["offer"] = Effect.fn("HandoffBlobs.offer")(
    function* (input) {
      const { blobId, expiresAt } = yield* reserve(input);
      // The copy stops counting toward the cap when its link expires, as the sweep removes it then.
      reserved.set(blobId, { owner: input.owner, sizeBytes: input.sizeBytes, until: expiresAt });
      const target = offeredPath(blobId);
      const partPath = `${target}.part-${instance}`;
      active.add(partPath);
      yield* ensureStaging.pipe(
        Effect.andThen(fileSystem.copyFile(input.file, partPath)),
        Effect.andThen(fileSystem.chmod(partPath, 0o600)),
        Effect.andThen(fileSystem.rename(partPath, target)),
        Effect.tapError(() => Effect.sync(() => reserved.delete(blobId))),
        Effect.ensuring(
          fileSystem
            .remove(partPath, { force: true })
            .pipe(Effect.ignore, Effect.andThen(Effect.sync(() => active.delete(partPath)))),
        ),
      );
      const relativeUrl = yield* signLink({
        version: 1,
        kind: "handoff-blob-download",
        instance,
        blobId,
        sizeBytes: input.sizeBytes,
        sha256: input.sha256,
        expiresAt,
      });
      return { relativeUrl, expiresAt };
    },
  );

  const serve: HandoffBlobs["Service"]["serve"] = Effect.fn("HandoffBlobs.serve")(
    function* (token) {
      const claims = yield* validate(token, "handoff-blob-download");
      if (spent.has(claims.blobId)) return yield* fail("spent");
      spent.set(claims.blobId, claims.expiresAt);
      reserved.delete(claims.blobId);
      const suffix = yield* random.uuidV4().pipe(Effect.orDie);
      const held = `${offeredPath(claims.blobId)}.taken-${instance}-${suffix}`;
      const release = fileSystem
        .remove(held, { force: true })
        .pipe(Effect.ignore, Effect.andThen(Effect.sync(() => active.delete(held))));
      active.add(held);
      yield* fileSystem.rename(offeredPath(claims.blobId), held).pipe(
        Effect.catchIf(
          (error) => error.reason._tag === "NotFound",
          () => Effect.fail(fail("missing")),
        ),
        Effect.tapError(() => Effect.sync(() => active.delete(held))),
      );
      return {
        sizeBytes: claims.sizeBytes,
        stream: fileSystem.stream(held).pipe(Stream.ensuring(release)),
      };
    },
  );

  // Abandoned files go at startup and on a timer, not only when the next link is issued.
  yield* sweepNow;
  yield* Effect.forkScoped(sweepNow.pipe(Effect.repeat(Schedule.spaced(SWEEP_INTERVAL_MS))));

  return HandoffBlobs.of({ issueUpload, receive, take, pack, unpack, offer, serve });
});

export const layer = Layer.effect(HandoffBlobs, make);
