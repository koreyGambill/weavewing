import type { GoalResultFile, GoalReviewFile, ThreadId } from "@weave/contracts";
import { isNetworkPath } from "@weave/shared/path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";

import { openMediaFile, readMediaFileHeader } from "../../assets/MediaFile.ts";
import { resolveAttachmentRelativePath } from "../../attachmentPaths.ts";
import {
  createDeterministicAttachmentId,
  resolveAttachmentPathById,
} from "../../attachmentStore.ts";
import { makeIsServerInternalPath } from "../../auth/serverInternalPaths.ts";
import * as ServerConfig from "../../config.ts";
import { isImageBytes } from "../../htmlRender/imageBytes.ts";
import type { ThreadWorkspace } from "../../threadWorkspace/ThreadWorkspace.ts";

const PICTURE = /\.(?:png|jpe?g|gif|webp|avif)$/i;
const MAX_PICTURE_BYTES = 10 * 1024 * 1024;

/** Keeps a copy of the pictures an agent names, so a phase still shows them once its folder is gone. */
export class GoalPictures extends Context.Service<
  GoalPictures,
  {
    /**
     * Adds the kept copy to each picture named by its path. The server reads the pictures for the
     * caller, so `mayRead` is only for a thread that reads files without asking.
     */
    readonly keep: (input: {
      readonly threadId: ThreadId;
      readonly files: ReadonlyArray<GoalResultFile>;
      readonly mayRead: boolean;
    }) => Effect.Effect<ReadonlyArray<GoalResultFile>>;
    /** Adds the digest of each file's content, where the caller may read it and it is at hand. */
    readonly identify: (input: {
      readonly files: ReadonlyArray<GoalResultFile>;
      readonly mayRead: boolean;
    }) => Effect.Effect<ReadonlyArray<GoalReviewFile>>;
    readonly digestText: (text: string) => Effect.Effect<string>;
  }
>()("weave/orchestration-v2/groups/GoalPictures") {}

/**
 * Notes what every file of a review holds now, an artifact's text included, which is read from the
 * thread that owns it.
 */
export const identifyReviewFiles =
  (
    pictures: GoalPictures["Service"],
    workspace: Pick<ThreadWorkspace["Service"], "artifactRead">,
    mayRead: boolean,
  ) =>
  (files: ReadonlyArray<GoalReviewFile>): Effect.Effect<ReadonlyArray<GoalReviewFile>> =>
    pictures.identify({ files, mayRead }).pipe(
      Effect.flatMap(
        Effect.forEach((file) =>
          file.artifactId === undefined || file.thread === undefined
            ? Effect.succeed(file)
            : workspace.artifactRead({ threadId: file.thread.threadId, id: file.artifactId }).pipe(
                Effect.flatMap(({ content }) => pictures.digestText(content)),
                Effect.map((digest) => ({ ...file, digest })),
                Effect.orElseSucceed(() => file),
              ),
        ),
      ),
    );

export const layer = Layer.effect(
  GoalPictures,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const digest = yield* Digest.Digest;
    const { attachmentsDir } = yield* ServerConfig.ServerConfig;
    const isServerInternalPath = yield* makeIsServerInternalPath;

    const copy = Effect.fn("GoalPictures.copy")(function* (threadId: ThreadId, source: string) {
      const file = yield* fileSystem.realPath(source);
      if (yield* isServerInternalPath(file)) return undefined;
      const opened = yield* openMediaFile(file);
      if (!opened || opened.info.size > BigInt(MAX_PICTURE_BYTES)) return undefined;
      const bytes = yield* readMediaFileHeader(file, opened, Number(opened.info.size));
      if (!isImageBytes(bytes)) return undefined;
      // Named by its bytes, so a retried report stores the picture once and reads the same.
      const hash = Hex.encode(yield* digest.digest(Digest.sha256, bytes));
      const attachmentId = createDeterministicAttachmentId(threadId, `goal-picture:${hash}`);
      const target =
        attachmentId === null
          ? null
          : resolveAttachmentRelativePath({
              attachmentsDir,
              relativePath: `${attachmentId}${path.extname(source).toLowerCase()}`,
            });
      if (attachmentId === null || target === null) return undefined;
      if (!(yield* fileSystem.exists(target))) yield* fileSystem.writeFile(target, bytes);
      return attachmentId;
    }, Effect.scoped);

    const sha256 = (bytes: Uint8Array) =>
      digest.digest(Digest.sha256, bytes).pipe(Effect.map(Hex.encode));
    /** `file` is a resolved path, so what was checked is what is read. */
    const digestOf = Effect.fn("GoalPictures.digestOf")(function* (file: string) {
      const opened = yield* openMediaFile(file);
      if (!opened || opened.info.size > BigInt(MAX_PICTURE_BYTES)) return undefined;
      return yield* sha256(yield* readMediaFileHeader(file, opened, Number(opened.info.size)));
    }, Effect.scoped);
    /** Where a file's content is: the kept copy, or its own place when the caller may read that. */
    const contentOf = Effect.fn("GoalPictures.contentOf")(function* (
      { attachmentId, path: named }: GoalResultFile,
      mayRead: boolean,
    ) {
      const kept =
        attachmentId === undefined
          ? null
          : resolveAttachmentPathById({ attachmentsDir, attachmentId });
      if (kept !== null) return yield* fileSystem.realPath(kept);
      if (!mayRead || named === undefined || !path.isAbsolute(named) || isNetworkPath(named))
        return undefined;
      const file = yield* fileSystem.realPath(named);
      return (yield* isServerInternalPath(file)) ? undefined : file;
    });

    return GoalPictures.of({
      digestText: Effect.fn("GoalPictures.digestText")((text: string) =>
        sha256(new TextEncoder().encode(text)).pipe(Effect.orDie),
      ),
      identify: Effect.fn("GoalPictures.identify")(({ files, mayRead }) =>
        Effect.forEach(
          files,
          (file) =>
            contentOf(file, mayRead).pipe(
              Effect.flatMap((content) =>
                content === undefined ? Effect.undefined : digestOf(content),
              ),
              Effect.map((known) => (known === undefined ? file : { ...file, digest: known })),
              // A file that is gone or unreadable is still offered, only without its digest.
              Effect.orElseSucceed(() => file),
            ),
          { concurrency: 4 },
        ),
      ),
      keep: Effect.fn("GoalPictures.keep")(({ threadId, files, mayRead }) =>
        Effect.forEach(
          files,
          (file) => {
            const source = file.path;
            if (
              !mayRead ||
              file.attachmentId !== undefined ||
              source === undefined ||
              !path.isAbsolute(source) ||
              isNetworkPath(source) ||
              !PICTURE.test(source)
            )
              return Effect.succeed(file);
            return copy(threadId, source).pipe(
              Effect.map((attachmentId): GoalResultFile =>
                attachmentId === undefined ? file : { ...file, attachmentId },
              ),
              Effect.catch((cause) =>
                Effect.logWarning("Could not keep a goal picture", { cause }).pipe(Effect.as(file)),
              ),
            );
          },
          { concurrency: 4 },
        ),
      ),
    });
  }),
).pipe(Layer.provide(Digest.layerWebCrypto));
