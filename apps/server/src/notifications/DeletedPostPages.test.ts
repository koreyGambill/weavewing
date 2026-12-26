import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as DeletedPostPages from "./DeletedPostPages.ts";
import * as NotificationService from "./NotificationService.ts";

class Removed extends Context.Service<Removed, Queue.Queue<string>>()(
  "weave/notifications/DeletedPostPages.test/Removed",
) {}

/** The real file system, naming each file it removed. */
const layerFiles = Layer.unwrap(
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const removed = yield* Queue.unbounded<string>();
    return Layer.merge(
      Layer.succeed(Removed, removed),
      Layer.succeed(FileSystem.FileSystem, {
        ...fileSystem,
        remove: (path, options) =>
          fileSystem.remove(path, options).pipe(Effect.tap(() => Queue.offer(removed, path))),
      }),
    );
  }),
);
const testLayer = DeletedPostPages.layer.pipe(
  Layer.provideMerge(NotificationService.layer),
  Layer.provideMerge(Layer.merge(Sqlite.layerMemory, layerFiles)),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "weave-post-pages-" })),
  Layer.provideMerge(Layer.merge(NodeCrypto.layer, NodeServices.layer)),
);
const owner = { kind: "user", id: "local-user" } as const;

it.effect("removes a page's file with its post, its feed or its age, and no other", () =>
  Effect.gen(function* () {
    const service = yield* NotificationService.NotificationService;
    const fileSystem = yield* FileSystem.FileSystem;
    const { attachmentsDir } = yield* ServerConfig.ServerConfig;
    const sql = yield* SqlClient.SqlClient;
    const removed = yield* Removed;
    yield* fileSystem.makeDirectory(attachmentsDir, { recursive: true });
    const postPage = Effect.fnUntraced(function* (name: string, digit: string) {
      const attachmentId = `feed_page-${digit}0000000-0000-4000-8000-000000000000-html`;
      const file = `${attachmentsDir}/${attachmentId}.html`;
      yield* fileSystem.writeFileString(file, "<p>Chart</p>");
      const post = yield* service.postChannel(
        { name, title: digit, body: "Chart as text" },
        owner,
        {
          page: { attachmentId, height: 200 },
        },
      );
      return { file, post };
    });
    const deleted = yield* postPage("Reports", "1");
    const kept = yield* postPage("Reports", "2");
    const expired = yield* postPage("Reports", "3");
    const elsewhere = yield* postPage("Charts", "4");

    yield* service.dispatchChannel(
      {
        type: "channel.post-action",
        channelId: deleted.post.channelId,
        postId: deleted.post.id,
        action: { type: "delete" },
      },
      owner,
    );
    assert.strictEqual(yield* Queue.take(removed), deleted.file);
    yield* service.dispatchChannel(
      { type: "channel.delete", channelId: elsewhere.post.channelId },
      owner,
    );
    assert.strictEqual(yield* Queue.take(removed), elsewhere.file);
    yield* sql`UPDATE notifications SET created_at = '1960-01-01T00:00:00.000Z' WHERE title = '3'`;
    yield* service.postChannel({ name: "Reports", title: "Next report" }, owner);
    assert.strictEqual(yield* Queue.take(removed), expired.file);
    assert.isTrue(yield* fileSystem.exists(kept.file));

    // A damaged reference names no file, and must not keep its post, or later posts, from going.
    for (const damaged of ["{", "{}", '{"attachmentId":null}', "[]"]) {
      const { post } = yield* postPage("Reports", "5");
      yield* sql`UPDATE notifications SET page_json = ${damaged} WHERE title = '5'`;
      yield* service.dispatchChannel(
        {
          type: "channel.post-action",
          channelId: post.channelId,
          postId: post.id,
          action: { type: "delete" },
        },
        owner,
      );
    }
    assert.deepStrictEqual(
      (yield* service.pageChannel({ channelId: kept.post.channelId })).posts.map(
        ({ title }) => title,
      ),
      ["Next report", "2"],
    );
  }).pipe(Effect.provide(testLayer)),
);
