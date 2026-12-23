import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ThreadId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { resolveAttachmentPathById } from "../../attachmentStore.ts";
import * as ServerConfig from "../../config.ts";
import * as GoalPictures from "./GoalPictures.ts";

const layer = GoalPictures.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "goal-pictures-" })),
  Layer.provideMerge(NodeServices.layer),
);
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const threadId = ThreadId.make("thread-a");

it.layer(layer)("GoalPictures", (it) => {
  it.effect("keeps a picture after its file is gone, once however often it is reported", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const pictures = yield* GoalPictures.GoalPictures;
      const { attachmentsDir } = yield* ServerConfig.ServerConfig;
      const folder = yield* fileSystem.makeTempDirectoryScoped();
      const file = path.join(folder, "after.png");
      yield* fileSystem.writeFile(file, png);
      const keep = pictures.keep({ threadId, paths: [file], mayRead: true });
      const {
        files: [first],
      } = yield* keep;
      const {
        files: [again],
        discard,
      } = yield* keep;
      yield* fileSystem.remove(file);
      assert.deepEqual(again, first);
      const kept = resolveAttachmentPathById({
        attachmentsDir,
        attachmentId: first!.attachmentId!,
      });
      // A refused second report takes back only what it added, which was nothing.
      yield* discard;
      assert.deepEqual(yield* fileSystem.readFile(kept!), png);
    }),
  );

  it.effect("copies nothing that is not a readable picture outside Weavewing's own files", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const pictures = yield* GoalPictures.GoalPictures;
      const { secretsDir } = yield* ServerConfig.ServerConfig;
      const folder = yield* fileSystem.makeTempDirectoryScoped();
      const picture = path.join(folder, "real.png");
      const renamed = path.join(folder, "secret.png");
      const internal = path.join(secretsDir, "inside.png");
      const linked = path.join(folder, "linked.png");
      yield* fileSystem.makeDirectory(secretsDir, { recursive: true });
      yield* fileSystem.writeFile(picture, png);
      yield* fileSystem.writeFileString(renamed, "API_KEY=1");
      yield* fileSystem.writeFile(internal, png);
      yield* fileSystem.symlink(internal, linked);
      const added = yield* pictures.keep({
        threadId: ThreadId.make("thread-b"),
        paths: [picture],
        mayRead: true,
      });
      yield* added.discard;
      const { attachmentsDir } = yield* ServerConfig.ServerConfig;
      const { attachmentId } = added.files[0]!;
      assert.isNull(resolveAttachmentPathById({ attachmentsDir, attachmentId: attachmentId! }));
      const paths = [
        "//host/share/x.png",
        renamed,
        internal,
        linked,
        path.join(folder, "missing.png"),
        "relative.png",
      ];
      const named = yield* pictures.keep({ threadId, paths, mayRead: true });
      assert.deepEqual(
        named.files,
        paths.map((file) => ({ name: path.basename(file), path: file })),
      );
      const {
        files: [supervised],
      } = yield* pictures.keep({ threadId, paths: [picture], mayRead: false });
      assert.deepEqual(supervised, { name: "real.png", path: picture });
    }),
  );
});
