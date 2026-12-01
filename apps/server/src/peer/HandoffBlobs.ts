// @effect-diagnostics nodeBuiltinImport:off -- a streaming sha256 of the upload has no Effect API.
import * as NodeCrypto from "node:crypto";

import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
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
export const HANDOFF_STAGED_BYTES_PER_LINK = 1024 * 1024 * 1024;
const UPLOAD_URL_TTL_MS = 10 * 60_000;
// A staged blob waits this long for the handoff that consumes it before the sweep removes it.
const STAGED_TTL_MS = 60 * 60_000;
const SWEEP_INTERVAL_MS = 15 * 60_000;
const BLOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA256 = /^[0-9a-f]{64}$/;

const Claims = Schema.Struct({
  version: Schema.Literal(1),
  kind: Schema.Literal("handoff-blob-upload"),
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
  ]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    switch (this.reason) {
      case "invalid-request":
        return `A handoff blob needs a sha256 and a size from 1 to ${WORKSPACE_BUNDLE_MAX_BYTES} bytes.`;
      case "invalid-token":
        return "The handoff upload link is invalid or has expired.";
      case "spent":
        return "The handoff upload link was already used.";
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
    }
  }
}

/** The staged blob a handoff names, bound to the size and hash its sender declared. */
export interface HandoffBlobRef {
  readonly blobId: string;
  readonly sizeBytes: number;
  readonly sha256: string;
}

/**
 * Receives files a linked machine pushes for a handoff. Each upload link is signed, expires, is
 * bound to one size and sha256, and works once. Staged blobs live in a private directory under
 * server state until a handoff takes them or a sweep removes them.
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
     * Takes a staged blob for use, so no other handoff can take it, after checking it against
     * `blob`. Returns its path, which is removed when the caller's scope closes.
     */
    readonly take: (
      blob: HandoffBlobRef,
    ) => Effect.Effect<string, HandoffBlobError | PlatformError.PlatformError, Scope.Scope>;
  }
>()("t3/peer/HandoffBlobs") {}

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
  const reserved = new Map<string, { owner: string; sizeBytes: number; until: number }>();
  let lastSweep: number | undefined;

  const fail = (reason: HandoffBlobError["reason"]) => new HandoffBlobError({ reason });
  const stagedPath = (blobId: string) => path.join(staging, blobId);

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
      if (
        (owner !== undefined && owner !== instance) ||
        (modified !== undefined && modified.getTime() + STAGED_TTL_MS <= now)
      ) {
        yield* fileSystem.remove(file, { force: true });
        removed++;
      }
    }
    if (removed > 0) yield* Effect.logInfo("Removed expired handoff blobs.", { removed });
  });

  const issueUpload: HandoffBlobs["Service"]["issueUpload"] = Effect.fn("HandoffBlobs.issueUpload")(
    function* (input) {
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
        yield* ensureStaging.pipe(
          Effect.andThen(sweep(now)),
          Effect.catch((cause) => Effect.logWarning("Could not sweep handoff blobs.", { cause })),
        );
      }
      const blobId = yield* random.uuidV4().pipe(Effect.orDie);
      const expiresAt = now + UPLOAD_URL_TTL_MS;
      reserved.set(blobId, {
        owner: input.owner,
        sizeBytes: input.sizeBytes,
        until: expiresAt + STAGED_TTL_MS,
      });
      const payload = base64UrlEncode(
        encodeClaims({
          version: 1,
          kind: "handoff-blob-upload",
          instance,
          blobId,
          sizeBytes: input.sizeBytes,
          sha256: input.sha256,
          expiresAt,
        }),
      );
      const signature = yield* signer
        .sign(payload)
        .pipe(Effect.mapError((cause) => new HandoffBlobError({ reason: "signing-key", cause })));
      return {
        blobId,
        relativeUrl: `${HANDOFF_BLOB_ROUTE_PREFIX}/${payload}.${signature}`,
        expiresAt,
      };
    },
  );

  const validate = Effect.fn("HandoffBlobs.validate")(function* (token: string) {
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
    const claims = yield* validate(input.token);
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

  const take: HandoffBlobs["Service"]["take"] = Effect.fn("HandoffBlobs.take")(function* (blob) {
    if (!BLOB_ID.test(blob.blobId)) return yield* fail("missing");
    reserved.delete(blob.blobId);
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
    return taken;
  });

  return HandoffBlobs.of({ issueUpload, receive, take });
});

export const layer = Layer.effect(HandoffBlobs, make);
