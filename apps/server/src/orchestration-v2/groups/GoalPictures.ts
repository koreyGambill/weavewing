import type { GoalResultFile, ThreadId } from "@weave/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";

import { openMediaFile, readMediaFileHeader } from "../../assets/MediaFile.ts";
import { resolveAttachmentRelativePath } from "../../attachmentPaths.ts";
import { createDeterministicAttachmentId } from "../../attachmentStore.ts";
import { makeIsServerInternalPath } from "../../auth/serverInternalPaths.ts";
import * as ServerConfig from "../../config.ts";
import { isImageBytes } from "../../htmlRender/imageBytes.ts";

const PICTURE = /\.(?:png|jpe?g|gif|webp|avif)$/i;
const MAX_PICTURE_BYTES = 10 * 1024 * 1024;

/** Keeps a copy of the pictures an agent names, so a phase still shows them once its folder is gone. */
export class GoalPictures extends Context.Service<
  GoalPictures,
  {
    /**
     * Names each file, with the kept copy for a picture and the path alone for anything else. The
     * server reads the pictures for the caller, so `mayRead` is only for a thread that reads files
     * without asking.
     */
    readonly keep: (input: {
      readonly threadId: ThreadId;
      readonly paths: ReadonlyArray<string>;
      readonly mayRead: boolean;
    }) => Effect.Effect<ReadonlyArray<GoalResultFile>>;
  }
>()("weave/orchestration-v2/groups/GoalPictures") {}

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

    return GoalPictures.of({
      keep: Effect.fn("GoalPictures.keep")(({ threadId, paths, mayRead }) =>
        Effect.forEach(
          paths,
          (source) => {
            const name = path.basename(source).slice(0, 255) || "File";
            const named: GoalResultFile = { name, path: source };
            if (!mayRead || !path.isAbsolute(source) || !PICTURE.test(source))
              return Effect.succeed(named);
            return copy(threadId, source).pipe(
              Effect.map((attachmentId): GoalResultFile =>
                attachmentId === undefined ? named : { name, attachmentId, path: source },
              ),
              Effect.catch((cause) =>
                Effect.logWarning("Could not keep a goal picture", { cause }).pipe(
                  Effect.as(named),
                ),
              ),
            );
          },
          { concurrency: 4 },
        ),
      ),
    });
  }),
).pipe(Layer.provide(Digest.layerWebCrypto));
