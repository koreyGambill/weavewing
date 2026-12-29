import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ScheduledTaskId } from "@weave/contracts";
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

it.effect(
  "renews an automation's post in place, keeps it past its feed's age, and lets it go",
  () =>
    Effect.gen(function* () {
      const service = yield* NotificationService.NotificationService;
      const fileSystem = yield* FileSystem.FileSystem;
      const { attachmentsDir } = yield* ServerConfig.ServerConfig;
      const sql = yield* SqlClient.SqlClient;
      const removed = yield* Removed;
      yield* fileSystem.makeDirectory(attachmentsDir, { recursive: true });
      const taskId = ScheduledTaskId.make("open-prs");
      yield* sql`INSERT INTO scheduled_tasks ${sql.insert({
        task_id: taskId,
        title: "Open pull requests",
        prompt: "a.sh",
        enabled: 1,
        schedule_json: "{}",
        project_id: "none",
        workspace_strategy_json: "{}",
        model_selection_json: "{}",
        runtime_mode: "",
        interaction_mode: "",
        created_by: "user",
        creation_source: "web",
        created_at: "",
        updated_at: "",
        last_run_status: "never",
        run_count: 0,
      })}`;
      const { channelId } = yield* service.postChannel({ name: "Open PRs", title: "First" }, owner);
      const keep = Effect.fnUntraced(function* (digit: string) {
        const attachmentId = `feed_page-${digit}0000000-0000-4000-8000-000000000000-html`;
        const file = `${attachmentsDir}/${attachmentId}.html`;
        yield* fileSystem.writeFileString(file, "<p>List</p>");
        const page = { attachmentId, height: 200 };
        yield* service.keepPost({
          taskId,
          channelId,
          scriptName: "PRs",
          title: "Open",
          body: `${digit} open`,
          page,
        });
        return file;
      });
      const posts = service.pageChannel({ channelId }).pipe(Effect.map((all) => all.posts));
      const first = yield* keep("1");
      const [before] = yield* posts;
      yield* service.dispatchChannel(
        { type: "channel.mark-read", channelId, postId: before!.id },
        owner,
      );
      yield* service.keptPostFailed(taskId, "The script printed nothing.");
      assert.equal((yield* posts)[0]?.kept?.problem, "The script printed nothing.");
      const second = yield* keep("2");
      assert.strictEqual(yield* Queue.take(removed), first);
      const [renewed] = yield* posts;
      assert.deepInclude(renewed, {
        id: before!.id,
        body: "2 open",
        author: { kind: "system", id: "PRs" },
        origin: "outside",
        script: true,
      });
      assert.isUndefined(renewed?.kept?.failedAt);
      const unread = (yield* service.listChannels()).find(
        ({ id }) => id === channelId,
      )?.unreadCount;
      assert.strictEqual(unread, 0);

      yield* sql`UPDATE notifications SET created_at = '1960-01-01T00:00:00.000Z'`;
      yield* service.postChannel({ name: "Open PRs", title: "Next" }, owner);
      assert.deepStrictEqual(
        (yield* posts).map(({ title }) => title),
        ["Next", "Open"],
      );
      yield* sql`DELETE FROM scheduled_tasks WHERE task_id = ${taskId}`;
      yield* service.postChannel({ name: "Open PRs", title: "Last" }, owner);
      assert.strictEqual(yield* Queue.take(removed), second);
    }).pipe(Effect.provide(testLayer)),
);

it.effect("lets no sender mark a post as written by the user's own script", () =>
  Effect.gen(function* () {
    const service = yield* NotificationService.NotificationService;
    const claim = { script: true, origin: "here" };
    for (const author of [
      owner,
      { kind: "agent", id: "thread-1" },
      { kind: "system", id: "Open pull requests" },
    ] as const) {
      const post = yield* service.postChannel(
        { name: "Lists", title: author.kind, ...claim },
        { ...author, ...claim },
        { ...claim, origin: "outside" },
      );
      assert.isUndefined(post.script);
      const { posts } = yield* service.pageChannel({ channelId: post.channelId });
      assert.isTrue(posts.every(({ script }) => script === undefined));
    }
  }).pipe(Effect.provide(testLayer)),
);
