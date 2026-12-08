// @effect-diagnostics nodeBuiltinImport:off -- a record's file name is a sha256 of its thread id.
import * as NodeCrypto from "node:crypto";

import {
  ProviderDriverKind,
  ThreadHandoffEvidenceReceipt,
  ThreadHandoffRecordsReceipt,
  ThreadHandoffScratchReceipt,
  ThreadHandoffWorkspaceReceipt,
  type ThreadId,
  XwingEnvironmentPullResult,
} from "@weave/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";

/**
 * Everything a source sent that decides what lands: a retry may replay or resume only when all
 * of it matches, including an evidence archive's absence and the link that sent it.
 */
const HandoffPayload = Schema.Struct({
  tip: Schema.String,
  branch: Schema.NullOr(Schema.String),
  snapshot: Schema.Boolean,
  evidenceSha256: Schema.NullOr(Schema.String),
  /** Digest of the sent `.scratch/` archive, or null when none was sent. */
  scratchSha256: Schema.NullOr(Schema.String).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
  ),
  /** A digest of the provider session sent, or null when none was. */
  nativeSessionSha256: Schema.NullOr(Schema.String).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
  ),
  sessionId: Schema.String,
});
export type HandoffPayload = typeof HandoffPayload.Type;

const Notice = Schema.Struct({
  message: Schema.String,
  level: Schema.Literals(["info", "warning"]),
});

const HandoffImportRecord = Schema.Struct({
  version: Schema.Literal(1),
  payload: HandoffPayload,
  /** Where the import planned the checkout, so a binding can be matched to this import. */
  plan: Schema.Struct({
    branch: Schema.String,
    commit: Schema.String,
    restoreSnapshot: Schema.NullOr(Schema.String),
    renamedFrom: Schema.NullOr(Schema.String),
    /**
     * The marker that ends the name of the Xwing environment this import's launch creates, so a
     * binding that launch made can be told from one chosen by hand.
     */
    environmentMarker: Schema.String,
  }),
  /**
   * `imported`: nothing is bound or published, so a changed payload may import again.
   * `bound`: the checkout is bound and evidence is not fully published; only this payload goes on.
   * `complete`: everything sent has landed; a retry with this payload replays the outcome.
   */
  stage: Schema.Literals(["imported", "bound", "complete"]),
  receipt: Schema.optionalKey(ThreadHandoffWorkspaceReceipt),
  /** Root directory of the destination Xwing environment, when known, for `.scratch/` and notices. */
  environmentRootPath: Schema.optionalKey(Schema.String),
  evidence: Schema.optionalKey(ThreadHandoffEvidenceReceipt),
  scratch: Schema.optionalKey(ThreadHandoffScratchReceipt),
  /**
   * The provider session's one import attempt: the driver the next turn resumes, or null and why
   * the thread continues from text. Absent until the checkout is bound and the attempt ran.
   */
  nativeSession: Schema.optionalKey(
    Schema.Struct({
      receipt: Schema.NullOr(Schema.Struct({ driver: ProviderDriverKind })),
      problem: Schema.NullOr(Schema.String),
    }),
  ),
  /**
   * What landed of each sibling environment sent once the checkout was bound, by a key naming
   * the commits sent for it. A retry with the same commits keeps an outcome that landed and
   * finishes one that did not, never rebuilding landed work in a second environment.
   */
  siblings: Schema.optionalKey(
    Schema.Array(Schema.Struct({ key: Schema.String, result: XwingEnvironmentPullResult })),
  ),
  /** The notice the thread shows for this import, kept with the outcome it describes. */
  notice: Schema.NullOr(Notice),
});
export type HandoffImportRecord = typeof HandoffImportRecord.Type;
const RecordJson = Schema.fromJsonString(HandoffImportRecord);
const decodeRecord = Schema.decodeUnknownOption(RecordJson);
const encodeRecord = Schema.encodeSync(RecordJson);
const ReceiptJson = Schema.fromJsonString(ThreadHandoffRecordsReceipt);
const decodeReceipt = Schema.decodeUnknownOption(ReceiptJson);
const encodeReceipt = Schema.encodeSync(ReceiptJson);

/**
 * The workspace a destination imported for a handed-off thread, and what it applied. A record
 * exists before any evidence is written, so a retry always finds who wrote it.
 */
export class HandoffImportRecords extends Context.Service<
  HandoffImportRecords,
  {
    readonly read: (
      threadId: ThreadId,
    ) => Effect.Effect<HandoffImportRecord | null, PlatformError.PlatformError>;
    /** Replaces the thread's record; a reader sees the old record or the new one, never part. */
    readonly write: (
      threadId: ThreadId,
      record: HandoffImportRecord,
    ) => Effect.Effect<void, PlatformError.PlatformError>;
    /**
     * The thread's records a handoff imported, with the digest of what was accepted, whether or
     * not a workspace came with them. Written once they are all saved, and never replaced.
     */
    readonly readRecords: (
      threadId: ThreadId,
    ) => Effect.Effect<ThreadHandoffRecordsReceipt | null, PlatformError.PlatformError>;
    readonly writeRecords: (
      threadId: ThreadId,
      receipt: ThreadHandoffRecordsReceipt,
    ) => Effect.Effect<void, PlatformError.PlatformError>;
  }
>()("weave/peer/HandoffImportRecords") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(config.stateDir, "handoff-imports");
  const fileOf = (threadId: ThreadId, suffix: string) =>
    path.join(
      directory,
      `${NodeCrypto.createHash("sha256").update(threadId).digest("hex")}${suffix}.json`,
    );

  const readText = Effect.fn("HandoffImportRecords.readText")(function* (file: string) {
    const text = yield* fileSystem.readFileString(file).pipe(
      Effect.asSome,
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeedNone,
      ),
    );
    return Option.getOrNull(text);
  });

  // Written whole and renamed into place, so a reader sees the old file or the new one.
  const writeText = Effect.fn("HandoffImportRecords.writeText")(function* (
    file: string,
    text: string,
  ) {
    yield* fileSystem.makeDirectory(directory, { recursive: true, mode: 0o700 });
    const partial = `${file}.${NodeCrypto.randomBytes(6).toString("hex")}.part`;
    yield* fileSystem
      .writeFileString(partial, text, { mode: 0o600 })
      .pipe(
        Effect.andThen(fileSystem.rename(partial, file)),
        Effect.ensuring(fileSystem.remove(partial, { force: true }).pipe(Effect.ignore)),
      );
  });

  const read: HandoffImportRecords["Service"]["read"] = Effect.fn("HandoffImportRecords.read")(
    function* (threadId) {
      const text = yield* readText(fileOf(threadId, ""));
      return text === null ? null : Option.getOrNull(decodeRecord(text));
    },
  );

  const write: HandoffImportRecords["Service"]["write"] = (threadId, record) =>
    writeText(fileOf(threadId, ""), encodeRecord(record));

  const readRecords: HandoffImportRecords["Service"]["readRecords"] = Effect.fn(
    "HandoffImportRecords.readRecords",
  )(function* (threadId) {
    const text = yield* readText(fileOf(threadId, ".records"));
    return text === null ? null : Option.getOrNull(decodeReceipt(text));
  });

  const writeRecords: HandoffImportRecords["Service"]["writeRecords"] = (threadId, receipt) =>
    writeText(fileOf(threadId, ".records"), encodeReceipt(receipt));

  return HandoffImportRecords.of({ read, write, readRecords, writeRecords });
});

export const layer = Layer.effect(HandoffImportRecords, make);
